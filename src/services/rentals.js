import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { logRentalReminder } from './economy-log.js';
import { setProfileTitle } from './profile-store.js';
import { baseStoreItem } from './store-catalog.js';
import { revokeRoomAccess } from './room-rentals.js';

/**
 * Rentals: the recurring sink.
 *
 * A rental is one row per (member, item). Buying grants the entitlement for a
 * period, renewing pushes `expires_at` forward (stacking, never resetting), and
 * the scheduler revokes the entitlement at the deadline. The money history
 * stays in `store_purchases`; this table only answers "what is live, and until
 * when".
 *
 * Existing purchases are permanent: `store_purchases.mode` defaults to
 * 'permanent', so nobody who bought before this shipped is ever charged.
 */

const logger = createLogger('rentals');

export const RENTAL_TYPES = new Set(['background', 'title', 'role', 'emoji', 'voice', 'room']);

/** Cosmetics turn over weekly; the emoji slot is a 30-day commitment. */
export const RENTAL_DAYS = {
  background: 7,
  title: 7,
  role: 7,
  voice: 7,
  emoji: 30,
};

// A week of rent is 1/12 of the price (owning pays off after ~3 months), and
// a month of the emoji slot is 1/4 of it. Cheaper rents made buying pointless.
const WEEKLY_DIVISOR = 12;
const MONTHLY_DIVISOR = 4;
const RENEWAL_DISCOUNT = 0.9;


export function rentable(item) {
  return Boolean(item) && RENTAL_TYPES.has(item.type);
}

/** Permanent-only items (XP, behaviour, …) cannot be rented. */
export function rentOnly(item) {
  return Boolean(item) && (item.type === 'role' || item.type === 'room');
}

export function rentDays(item) {
  return RENTAL_DAYS[item?.type] ?? 30;
}

/** Rent period in hours for rooms (rooms are rented by the hour, not by the week). */
export function rentHours(item) {
  return Math.max(1, Math.trunc(Number(item?.rentHours) || 24));
}

/** Rental period in milliseconds; rooms use hours, everything else whole days. */
export function rentDurationMs(item, { monthly = false } = {}) {
  if (item?.type === 'room') return rentHours(item) * 3_600_000;

  return rentDays(item) * 86_400_000 * (monthly ? 4 : 1);
}

/**
 * Weekly cosmetics are priced at permanent ÷ 12, the emoji slot at permanent ÷ 4
 * per month, and the rent-only role the same way from its list price (180 → 15
 * a week). Because the price already carries the guild's price model, rent
 * follows it too. A guild override (`store_items.rent_price`) always wins.
 */
export function rentPrice(item) {
  if (!rentable(item)) return null;

  const override = Number(item.rentPrice);

  if (Number.isFinite(override) && override > 0) return Math.trunc(override);

  // A room's listed price is its rental price for one period.
  if (item.type === 'room') return Math.max(1, Math.trunc(Number(item.price) || 0));

  const base = Math.max(1, Number(item.price) || 0);
  const divisor = rentDays(item) === 7 ? WEEKLY_DIVISOR : MONTHLY_DIVISOR;

  return Math.max(1, Math.ceil(base / divisor));
}

export function renewalPrice(item) {
  const price = rentPrice(item);

  if (price === null) return null;

  // Room renewals cost the same as a fresh rental (no weekly loyalty discount).
  if (item?.type === 'room') return price;

  return Math.max(1, Math.ceil(price * RENEWAL_DISCOUNT));
}

/* ── Settings ────────────────────────────────────────────────────────────── */

export function rentalRoleId(guildId) {
  const row = getDb()
    .prepare('SELECT rental_role_id FROM store_settings WHERE guild_id = ?')
    .get(guildId);

  return row?.rental_role_id ?? null;
}

export function setRentalRole(guildId, roleId) {
  const now = Date.now();

  getDb()
    .prepare(
      `INSERT INTO store_settings (guild_id, rental_role_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         rental_role_id = excluded.rental_role_id,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, roleId ?? null, now);

  return rentalRoleId(guildId);
}

/* ── Rows ────────────────────────────────────────────────────────────────── */

function parseJson(text) {
  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function toRental(row) {
  if (!row) return null;

  return {
    guildId: row.guild_id,
    userId: row.user_id,
    itemKey: row.item_key,
    purchaseId: row.purchase_id,
    detail: parseJson(row.detail),
    startedAt: Number(row.started_at) || 0,
    expiresAt: Number(row.expires_at) || 0,
    reminders: parseJson(row.reminders),
    status: row.status,
    updatedAt: Number(row.updated_at) || 0,
  };
}

export function rentalFor(guildId, userId, itemKey) {
  return toRental(
    getDb()
      .prepare(
        'SELECT * FROM store_rentals WHERE guild_id = ? AND user_id = ? AND item_key = ?',
      )
      .get(guildId, userId, itemKey),
  );
}

/** Every live rental for one member, soonest deadline first. */
export function activeRentals(guildId, userId, now = Date.now()) {
  return getDb()
    .prepare(
      `SELECT * FROM store_rentals
        WHERE guild_id = ? AND user_id = ? AND status = 'active' AND expires_at > ?
        ORDER BY expires_at ASC`,
    )
    .all(guildId, userId, now)
    .map(toRental);
}

export function memberHasRental(guildId, userId, now = Date.now()) {
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 AS live FROM store_rentals
          WHERE guild_id = ? AND user_id = ? AND status = 'active' AND expires_at > ?
          LIMIT 1`,
      )
      .get(guildId, userId, now),
  );
}

/**
 * Starts or extends a rental. Renewing adds the period to the current deadline
 * (stacking, per the store's rule) instead of restarting the clock.
 */
export function grantRental({ guildId, userId, itemKey, purchaseId, detail, days, durationMs, now = Date.now() }) {
  const db = getDb();
  const customMs = Number(durationMs);
  const period =
    Number.isFinite(customMs) && customMs > 0
      ? Math.max(60_000, Math.trunc(customMs))
      : Math.max(1, Math.trunc(Number(days) || 7)) * 86_400_000;
  const current = rentalFor(guildId, userId, itemKey);
  const base = current && current.status === 'active' ? Math.max(current.expiresAt, now) : now;
  const expiresAt = base + period;

  db.prepare(
    `INSERT INTO store_rentals
       (guild_id, user_id, item_key, purchase_id, detail, started_at, expires_at, reminders, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'active', ?)
     ON CONFLICT (guild_id, user_id, item_key) DO UPDATE SET
       purchase_id = excluded.purchase_id,
       detail = excluded.detail,
       expires_at = excluded.expires_at,
       reminders = NULL,
       status = 'active',
       updated_at = excluded.updated_at`,
  ).run(
    guildId,
    userId,
    itemKey,
    purchaseId ?? null,
    JSON.stringify(detail ?? {}),
    current?.startedAt || now,
    expiresAt,
    now,
  );

  return { expiresAt, renewed: Boolean(current) };
}

/** Live rental keys, used by `/background` and the card. */
export function rentedItemKeys(guildId, userId, now = Date.now()) {
  return new Set(
    getDb()
      .prepare(
        `SELECT item_key FROM store_rentals
          WHERE guild_id = ? AND user_id = ? AND status = 'active' AND expires_at > ?`,
      )
      .all(guildId, userId, now)
      .map((row) => row.item_key),
  );
}

/* ── The renter role ─────────────────────────────────────────────────────── */

/**
 * Grants the configured role while the member has at least one live rental and
 * removes it when the last one lapses. A missing role or permission is logged,
 * never thrown: it must not block a purchase.
 */
export async function syncRentalRole(client, guildId, userId) {
  const roleId = rentalRoleId(guildId);

  if (!roleId || !client) return;

  try {
    const guild =
      client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));

    if (!guild) return;

    const role = guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId).catch(() => null));

    if (!role) {
      logger.warn(`Rental role ${roleId} is missing in ${guildId}`);
      return;
    }

    const member =
      guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));

    if (!member) return;

    const shouldHave = memberHasRental(guildId, userId);

    if (shouldHave && !member.roles.cache.has(roleId)) {
      await member.roles.add(role, 'إيجار من المتجر');
    } else if (!shouldHave && member.roles.cache.has(roleId)) {
      await member.roles.remove(role, 'انتهى آخر إيجار');
    }
  } catch (error) {
    logger.warn(`Could not sync the rental role for ${userId}: ${error.message}`);
  }
}

/** Members with at least one live rental. */
export function activeRenterIds(guildId, now = Date.now()) {
  return getDb()
    .prepare(
      `SELECT DISTINCT user_id FROM store_rentals
        WHERE guild_id = ? AND status = 'active' AND expires_at > ?`,
    )
    .all(guildId, now)
    .map((row) => row.user_id);
}

/**
 * Applies the renter role to everyone who is already renting, so setting the
 * role after rentals exist still shows the badge.
 */
export async function syncGuildRentalRole(client, guildId) {
  const ids = activeRenterIds(guildId);

  await Promise.allSettled(ids.map((userId) => syncRentalRole(client, guildId, userId)));
}

/** Clears the setting and strips the old role from current renters. */
export async function clearRentalRole(client, guildId) {
  const previous = rentalRoleId(guildId);

  setRentalRole(guildId, null);

  if (!previous || !client) return;

  try {
    const guild =
      client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));

    if (!guild) return;

    const role = guild.roles.cache.get(previous) ?? (await guild.roles.fetch(previous).catch(() => null));

    if (!role) return;

    for (const userId of activeRenterIds(guildId)) {
      const member =
        guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));

      if (member?.roles.cache.has(previous)) {
        await member.roles.remove(role, 'ألغيت رتبة المستأجرين').catch(() => null);
      }
    }
  } catch (error) {
    logger.warn(`Could not clear the rental role in ${guildId}: ${error.message}`);
  }
}

/* ── Expiry and reminders ────────────────────────────────────────────────── */

async function revoke(client, rental) {
  const { guildId, userId, itemKey, detail } = rental;

  try {
    const guild =
      client?.guilds?.cache?.get(guildId) ??
      (await client?.guilds?.fetch(guildId).catch(() => null));

    // Deliveries never stored their type, so read it from the item key.
    const type =
      detail.type ?? (String(itemKey).startsWith('design:') ? 'background' : baseStoreItem(itemKey)?.type);

    switch (type) {
      case 'voice': {
        const channel =
          guild?.channels?.cache?.get(detail.channelId) ??
          (await guild?.channels?.fetch(detail.channelId).catch(() => null));
        if (channel) await channel.delete('انتهى إيجار الغرفة الصوتية').catch(() => null);
        break;
      }

      case 'role': {
        const role = guild?.roles?.cache?.get(detail.roleId);
        if (role) await role.delete('انتهى إيجار الرتبة').catch(() => null);
        break;
      }

      case 'emoji': {
        const emoji = guild?.emojis?.cache?.get(detail.emojiId);
        if (emoji) await emoji.delete('انتهى إيجار الإيموجي').catch(() => null);
        break;
      }

      case 'title': {
        const db = getDb();
        const row = db
          .prepare('SELECT title FROM profiles WHERE guild_id = ? AND user_id = ?')
          .get(guildId, userId);

        if (row?.title && row.title === detail.title) setProfileTitle(guildId, userId, null);
        break;
      }

      case 'background': {
        const db = getDb();
        const row = db
          .prepare('SELECT background FROM profiles WHERE guild_id = ? AND user_id = ?')
          .get(guildId, userId);

        if (row?.background && row.background === detail.backgroundId) {
          db.prepare(
            'UPDATE profiles SET background = NULL, updated_at = ? WHERE guild_id = ? AND user_id = ?',
          ).run(Date.now(), guildId, userId);
        }
        break;
      }

      case 'room': {
        await revokeRoomAccess({ guild, guildId, userId, itemKey, detail });
        break;
      }

      default:
        break;
    }
  } catch (error) {
    logger.warn(`Could not revoke ${itemKey} from ${userId}: ${error.message}`);
  }
}

/** Marks every lapsed rental expired and revokes what it granted. */
export async function expireDueRentals(client, now = Date.now()) {
  const due = getDb()
    .prepare(
      `SELECT * FROM store_rentals
        WHERE status = 'active' AND expires_at <= ?
        ORDER BY expires_at ASC
        LIMIT 100`,
    )
    .all(now)
    .map(toRental);

  if (due.length === 0) return 0;

  const mark = getDb().prepare(
    `UPDATE store_rentals SET status = 'expired', updated_at = ? WHERE guild_id = ? AND user_id = ? AND item_key = ?`,
  );

  for (const rental of due) {
    await revoke(client, rental);
    mark.run(now, rental.guildId, rental.userId, rental.itemKey);
    await syncRentalRole(client, rental.guildId, rental.userId);

    logger.info(`Rental expired: ${rental.itemKey} for ${rental.userId} in ${rental.guildId}`);
  }

  return due.length;
}

const REMINDER_STAGES = [
  { key: '2d', beforeMs: 2 * 86_400_000, text: 'باقي **يومان**' },
  { key: '12h', beforeMs: 12 * 60 * 60 * 1000, text: 'باقي **12 ساعة**' },
];

const ROOM_REMINDER_STAGES = [
  { key: '1h', beforeMs: 60 * 60 * 1000, text: 'باقي **ساعة**' },
  { key: '10m', beforeMs: 10 * 60 * 1000, text: 'باقي **10 دقائق**' },
];

/**
 * DMs a reminder once per stage. A closed DM is skipped silently: the rental
 * still expires, and `/store owned` is the authoritative view.
 */
export async function sendRentalReminders(client, now = Date.now()) {
  const horizon = now + 2 * 86_400_000 + 60_000;
  const rows = getDb()
    .prepare(
      `SELECT * FROM store_rentals
        WHERE status = 'active' AND expires_at > ? AND expires_at <= ?
        ORDER BY expires_at ASC
        LIMIT 100`,
    )
    .all(now, horizon)
    .map(toRental);

  for (const rental of rows) {
    const remaining = rental.expiresAt - now;
    const isRoom = rental.detail?.type === 'room';
    const stages = isRoom ? ROOM_REMINDER_STAGES : REMINDER_STAGES;
    const stage = stages.find(
      (entry) => remaining <= entry.beforeMs && !rental.reminders?.[entry.key],
    );

    if (!stage) continue;

    const dmSent = await remind(client, rental, stage);
    const logPosted = Boolean(
      await logRentalReminder({
        guildId: rental.guildId,
        userId: rental.userId,
        itemName: rental.detail.name,
        itemKey: rental.itemKey,
        expiresAt: rental.expiresAt,
        stageText: stage.text,
      }),
    );

    if (!dmSent && !logPosted) continue;

    const reminders = { ...rental.reminders };

    // Mark every stage already reached as done, so coming back online late
    // sends one reminder instead of a burst of older ones.
    for (const entry of stages) {
      if (remaining <= entry.beforeMs) reminders[entry.key] = now;
    }

    getDb()
      .prepare(
        'UPDATE store_rentals SET reminders = ?, updated_at = ? WHERE guild_id = ? AND user_id = ? AND item_key = ?',
      )
      .run(JSON.stringify(reminders), now, rental.guildId, rental.userId, rental.itemKey);
  }
}

async function remind(client, rental, stage) {
  try {
    const user = await client.users.fetch(rental.userId).catch(() => null);

    if (!user) return false;

    const name = rental.detail.name || rental.itemKey;
    const until = new Date(rental.expiresAt).toLocaleString('ar', {
      day: 'numeric',
      month: 'long',
      hour: 'numeric',
      minute: '2-digit',
    });
    const renewHint =
      rental.detail.type === 'room'
        ? 'جدده من المتجر (افتحه من زر **افتح المتجر** في `/store`).'
        : 'جدده من `/store owned` قبل ما ينشال.';

    await user.send(
      `⏳ **إيجارك ينتهي قريبًا**\n` +
        `**${name}** — ${stage.text} (ينتهي ${until}).\n` +
        renewHint,
    );

    return true;
  } catch {
    return false;
  }
}

/** Active rentals across the guild, for the "expiring soon" admin view. */
export function rentalsExpiring(guildId, withinDays = 7, now = Date.now()) {
  return getDb()
    .prepare(
      `SELECT * FROM store_rentals
        WHERE guild_id = ? AND status = 'active' AND expires_at > ? AND expires_at <= ?
        ORDER BY expires_at ASC`,
    )
    .all(guildId, now, now + withinDays * 86_400_000)
    .map(toRental);
}
