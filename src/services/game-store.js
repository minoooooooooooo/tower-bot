import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { recordCoinTransaction } from './coin-ledger.js';
import { repayCoinDebtInTransaction } from './coin-debt.js';
import { ensureCoinBackfill, settleProfile } from './profile-store.js';
import { guildPrice } from './price-models.js';
import {
  GAME_STORE_ITEMS,
  GAME_STORE_LOG_CHANNEL_ID,
  baseGameStoreItem,
  matchGameStoreItem,
} from './game-store-catalog.js';

/**
 * The game shop engine (`/game-store`).
 *
 * Unlike the cosmetic store, nothing here is delivered by the bot: the effect
 * (hint, door, revive, …) happens inside a team challenge and a moderator runs
 * it. So a purchase is "charge the coins, then post the order in the staff
 * room", and the room message is the receipt staff act on.
 *
 * Rows reuse `store_purchases` with a `game:` prefix so `/spending`, the coin
 * ledger and the economy report count them as normal spending, while
 * `memberPurchases()` keeps them out of `/store owned` and the Activity.
 */

const logger = createLogger('game-store');

export const GAME_ITEM_PREFIX = 'game:';
const PENDING = 'pending';
const FULFILLED = 'fulfilled';
const REFUNDED = 'refunded';

function db() {
  return getDb();
}

/* ── Switch ───────────────────────────────────────────────────────────────── */

/** On by default, so an existing server keeps the shop until a manager turns it off. */
export function gameStoreEnabled(guildId) {
  if (!guildId) return true;

  try {
    const row = db()
      .prepare('SELECT game_store_enabled FROM store_settings WHERE guild_id = ?')
      .get(guildId);

    return row?.game_store_enabled === undefined || row?.game_store_enabled === null
      ? true
      : Number(row.game_store_enabled) === 1;
  } catch {
    return true;
  }
}

export function setGameStoreEnabled(guildId, enabled, now = Date.now()) {
  if (!guildId) return true;

  db()
    .prepare(
      `INSERT INTO store_settings (guild_id, game_store_enabled, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         game_store_enabled = excluded.game_store_enabled,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, enabled ? 1 : 0, now);

  return gameStoreEnabled(guildId);
}

/* ── Catalogue ────────────────────────────────────────────────────────────── */

/**
 * The game catalogue for one guild: the code list with this guild's price model
 * applied. These items never carry a shelf discount, so the price model is the
 * only thing that moves them.
 */
export function gameStoreCatalog(guildId) {
  return GAME_STORE_ITEMS.map((item) => ({
    ...item,
    basePrice: item.price,
    price: Math.max(1, guildPrice(guildId, item.price)),
  }));
}

export function findGameStoreItem(guildId, query) {
  const base = matchGameStoreItem(query);

  if (!base) return null;

  return gameStoreCatalog(guildId).find((item) => item.key === base.key) ?? null;
}

/** How many times this member bought each game item. */
export function gamePurchaseCounts(guildId, userId) {
  const rows = db()
    .prepare(
      `SELECT item_key, COUNT(*) AS count
         FROM store_purchases
        WHERE guild_id = ? AND user_id = ? AND status = ? AND item_key LIKE ?
        GROUP BY item_key`,
    )
    .all(guildId, userId, FULFILLED, `${GAME_ITEM_PREFIX}%`);

  return new Map(rows.map((row) => [row.item_key, Number(row.count) || 0]));
}

/** This member's game orders, newest first. */
export function gamePurchases(guildId, userId) {
  return db()
    .prepare(
      `SELECT id, item_key, price, detail, created_at
         FROM store_purchases
        WHERE guild_id = ? AND user_id = ? AND status = ? AND item_key LIKE ?
        ORDER BY created_at DESC, id DESC`,
    )
    .all(guildId, userId, FULFILLED, `${GAME_ITEM_PREFIX}%`)
    .map((row) => {
      let detail = null;

      try {
        detail = row.detail ? JSON.parse(row.detail) : null;
      } catch {
        detail = null;
      }

      return { ...row, detail };
    });
}

/* ── Staff room ───────────────────────────────────────────────────────────── */

/** The room that receives every order; null when the bot cannot see it. */
export async function gameStoreChannel(guild) {
  if (!guild) return null;

  const cached = guild.channels?.cache?.get?.(GAME_STORE_LOG_CHANNEL_ID);

  if (cached?.isTextBased?.()) return cached;

  const fetched = await guild.channels
    .fetch(GAME_STORE_LOG_CHANNEL_ID)
    .catch(() => null);

  return fetched?.isTextBased?.() ? fetched : null;
}

/* ── Buying ───────────────────────────────────────────────────────────────── */

function refund(guildId, userId, purchaseId, price) {
  const now = Date.now();
  const amount = Math.max(0, Math.trunc(Number(price) || 0));
  const balanceRow = db()
    .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);

  db().exec('BEGIN');

  try {
    db()
      .prepare('UPDATE profiles SET coins = coins + ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
      .run(amount, now, guildId, userId);
    db()
      .prepare('UPDATE store_purchases SET status = ?, updated_at = ? WHERE id = ?')
      .run(REFUNDED, now, purchaseId);

    const after = (Number(balanceRow?.coins) || 0) + amount;

    if (amount > 0) {
      recordCoinTransaction({
        guildId,
        userId,
        amount,
        balanceAfter: after,
        type: 'refund',
        actorId: userId,
        detail: { purchaseId },
      });

      repayCoinDebtInTransaction(db(), guildId, userId, { now, detail: { source: 'refund', purchaseId } });
    }

    db().exec('COMMIT');
  } catch (error) {
    db().exec('ROLLBACK');
    throw error;
  }
}

function orderMessage({ item, member, userId, price, balance }) {
  const role = member?.roles?.highest ?? null;
  // `roles.highest` falls back to @everyone, whose id is the guild id.
  const hasRole = Boolean(role && role.id !== member?.guild?.id);

  return {
    content:
      `<@${userId}>` +
      (hasRole ? ` — <@&${role.id}>` : ' — بدون رتبة') +
      `\n**${item.emoji ?? '•'} ${item.name}** · ${price} عملة · رصيده بعدها ${balance}` +
      // The description travels with the order so the staff knows exactly what
      // the member paid for, without opening the shop.
      `\n> ${item.summary}`,
    allowedMentions: {
      parse: [],
      users: [userId],
      roles: hasRole ? [role.id] : [],
    },
  };
}

/** A balance read that settles linked points first, like `/coins` does. */
export function gameStoreBalance(guildId, userId, linked = null) {
  try {
    ensureCoinBackfill(guildId, linked);
  } catch {
    // A failed one-time import must never block the shop.
  }

  const profile = settleProfile(guildId, userId, linked);

  return Number(profile?.coins) || 0;
}

/**
 * Charges the coins and posts the order in the staff room.
 *
 * The charge and a `pending` row commit together, so a crash can never take
 * coins without a record. If the room refuses the message the coins come back
 * and the row turns `refunded`, exactly like the cosmetic store.
 *
 * Returns `{ ok: true, … }` or `{ ok: false, reason, … }`.
 */
export async function buyGameStoreItem({
  guild = null,
  guildId,
  userId,
  member = null,
  key,
  linked = null,
}) {
  const item = findGameStoreItem(guildId, key);

  if (!item) return { ok: false, reason: 'unknown', query: key };

  const channel = await gameStoreChannel(guild);

  if (!channel) return { ok: false, reason: 'channel', item };

  // Settle with the linked VEX/Nightmare points, exactly like `/coins` and the
  // storefront. Without them a member whose level comes from a linked bot reads
  // a stale, much smaller balance and is refused a purchase they can afford.
  try {
    ensureCoinBackfill(guildId, linked);
  } catch {
    // A failed one-time import must never block a purchase.
  }

  settleProfile(guildId, userId, linked);

  const now = Date.now();
  let purchaseId = 0;
  let balance = 0;

  db().exec('BEGIN');

  try {
    const row = db()
      .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
      .get(guildId, userId);

    balance = Number(row?.coins) || 0;

    if (balance < item.price) {
      db().exec('ROLLBACK');
      return { ok: false, reason: 'funds', item, balance };
    }

    db()
      .prepare('UPDATE profiles SET coins = coins - ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
      .run(item.price, now, guildId, userId);

    const info = db()
      .prepare(
        `INSERT INTO store_purchases
           (guild_id, user_id, item_key, price, list_price, discount, status, mode, detail,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, 'permanent', NULL, ?, ?)`,
      )
      .run(guildId, userId, item.key, item.price, item.price, PENDING, now, now);

    purchaseId = Number(info.lastInsertRowid);
    balance -= item.price;

    recordCoinTransaction({
      guildId,
      userId,
      amount: -item.price,
      balanceAfter: balance,
      type: 'purchase',
      actorId: userId,
      detail: {
        purchaseId,
        itemKey: item.key,
        itemName: item.name,
        itemType: 'game',
        quantity: 1,
        unitPrice: item.price,
        mode: 'permanent',
      },
    });

    db().exec('COMMIT');
  } catch (error) {
    db().exec('ROLLBACK');
    logger.error(`Could not charge ${userId} for ${item.key}`, error);
    return { ok: false, reason: 'database', item };
  }

  let message = null;

  try {
    message = await channel.send(orderMessage({ item, member, userId, price: item.price, balance }));
  } catch (error) {
    logger.warn(`Game store order ${purchaseId} could not be posted: ${error?.message ?? error}`);

    try {
      refund(guildId, userId, purchaseId, item.price);
      balance += item.price;
    } catch (refundError) {
      logger.error(`Could not refund game order ${purchaseId}`, refundError);
    }

    return { ok: false, reason: 'delivery', item, refunded: true };
  }

  const detail = {
    channelId: channel.id,
    messageId: message?.id ?? null,
    roleId: member?.roles?.highest?.id ?? null,
    roleName: member?.roles?.highest?.name ?? null,
    orderedAt: now,
  };

  db()
    .prepare('UPDATE store_purchases SET status = ?, detail = ?, updated_at = ? WHERE id = ?')
    .run(FULFILLED, JSON.stringify(detail), Date.now(), purchaseId);

  logger.info(`Game store: ${userId} bought ${item.key} for ${item.price} coins in ${guildId}`);

  return {
    ok: true,
    item,
    purchaseId,
    price: item.price,
    balance,
    channelId: channel.id,
    messageId: message?.id ?? null,
    detail,
  };
}

/** A refund for one order, used by staff cleanup tools. */
export function refundGamePurchase(guildId, userId, purchaseId) {
  const row = db()
    .prepare('SELECT id, user_id, price, status FROM store_purchases WHERE id = ? AND guild_id = ?')
    .get(purchaseId, guildId);

  if (!row || row.status !== FULFILLED) return { ok: false, reason: 'unknown' };

  refund(guildId, row.user_id, row.id, row.price);
  return { ok: true, refund: Number(row.price) || 0 };
}

export { baseGameStoreItem };
