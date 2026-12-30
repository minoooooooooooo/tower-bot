import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { addTickets } from './lottery.js';
import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { parseColor } from '../commands/general/color.js';
import { recordCoinTransaction } from './coin-ledger.js';
import { repayCoinDebtInTransaction } from './coin-debt.js';
import { logPurchase } from './economy-log.js';
import {
  grantRental,
  rentDays,
  rentDurationMs,
  rentPrice,
  rentable,
  rentalFor,
  renewalPrice,
  syncRentalRole,
} from './rentals.js';
import { ensureRoomAccess } from './room-rentals.js';
import { rotationQuote, activeShelf, isItemVisible } from './store-rotation.js';
import { pricePercent, scalePrice } from './price-models.js';
import {
  MAX_EMOJI_BYTES,
  EMOJI_NAME_PATTERN,
  applyRoomOverrides,
  backgroundIdFromKey,
  baseStoreItems,
} from './store-catalog.js';
import {
  MAX_TITLE_LENGTH,
  POINTS_PER_XP,
  addProfilePoints,
  getProfile,
  setProfileTitle,
  settleProfile,
} from './profile-store.js';

export { backgroundIdFromKey, designItemKey } from './store-catalog.js';

const logger = createLogger('store');

const FULFILLED = 'fulfilled';
const REFUNDED = 'refunded';
const PENDING = 'pending';

// Discord's emoji capacity by boost tier (tier 0–3).
const STATIC_EMOJI_SLOTS = [50, 100, 150, 250];
const ANIMATED_EMOJI_SLOTS = [0, 0, 50, 100];

const EMOJI_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);

/** Upper bound for one stackable purchase, so a typo cannot drain a wallet. */
export const MAX_STACK = 100;

function db() {
  return getDb();
}

function parseDetail(row) {
  if (!row?.detail) return null;

  try {
    return JSON.parse(row.detail);
  } catch {
    return null;
  }
}

/* ── Catalogue ────────────────────────────────────────────────────────────── */

function overrideRow(guildId, key) {
  return (
    db()
      .prepare('SELECT price, enabled, rent_price FROM store_items WHERE guild_id = ? AND item_key = ?')
      .get(guildId, key) ?? null
  );
}

/** The code catalogue plus this guild's price and visibility changes. */
export function storeCatalog(guildId) {
  // The active price model scales every code price once here, so the shop,
  // rent, renewals, rotations and the Activity all read the same number. A
  // manual override is a deliberate number and is left alone.
  const percent = pricePercent(guildId);

  return baseStoreItems().map((base) => {
    const item = applyRoomOverrides(guildId, base);
    const row = overrideRow(guildId, item.key);
    const modelPrice = scalePrice(item.price, percent);

    return {
      ...item,
      listPrice: item.price,
      defaultPrice: modelPrice,
      price: row && row.price !== null ? Number(row.price) : modelPrice,
      priceOverridden: Boolean(row && row.price !== null),
      rentPrice:
        row && row.rent_price !== null && row.rent_price !== undefined
          ? Number(row.rent_price)
          : null,
      rentPriceOverridden: Boolean(row && row.rent_price !== null && row.rent_price !== undefined),
      enabled: row && row.enabled !== null ? row.enabled !== 0 : true,
      enabledOverridden: Boolean(row && row.enabled !== null),
      overridden: Boolean(row),
    };
  });
}

/**
 * Background designs that have been put up for auction in this guild. They
 * leave the store for good: no rotation pick, no shop listing, no purchase.
 */
export function auctionedBackgroundKeys(guildId) {
  const rows = db()
    .prepare(
      `SELECT DISTINCT item_key FROM auction_lots
        WHERE guild_id = ? AND lot_type = 'catalog' AND item_key LIKE 'design:%'`,
    )
    .all(String(guildId));

  return new Set(rows.map((row) => row.item_key));
}

export function storeItem(guildId, key) {
  return storeCatalog(guildId).find((item) => item.key === key) ?? null;
}

/**
 * Finds an item by key, design id or name. Exact keys win, then a key fragment,
 * then a name fragment, so `tier-20`, `design:tier-20` and `amethyst` all work.
 */
export function findStoreItem(guildId, query) {
  const raw = String(query ?? '').trim().toLowerCase();
  if (!raw) return null;

  const items = storeCatalog(guildId);
  const design = backgroundIdFromKey(raw) ?? raw;

  return (
    items.find((item) => item.key.toLowerCase() === raw) ??
    items.find((item) => item.type === 'background' && item.backgroundId === design) ??
    items.find((item) => item.key.toLowerCase().includes(raw)) ??
    items.find((item) => item.name.toLowerCase() === raw) ??
    items.find((item) => item.name.toLowerCase().includes(raw)) ??
    null
  );
}

/** Sets one guild's price and/or visibility. Missing fields keep their value. */
export function setStoreOverride(guildId, key, patch = {}) {
  const current = overrideRow(guildId, key);
  const price = 'price' in patch ? patch.price : (current?.price ?? null);
  const enabled = 'enabled' in patch ? patch.enabled : (current?.enabled ?? null);
  const rentPrice = 'rentPrice' in patch ? patch.rentPrice : (current?.rent_price ?? null);

  db()
    .prepare(
      `INSERT INTO store_items (guild_id, item_key, price, enabled, rent_price, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, item_key) DO UPDATE SET
         price = excluded.price,
         enabled = excluded.enabled,
         rent_price = excluded.rent_price,
         updated_at = excluded.updated_at`,
    )
    .run(
      guildId,
      key,
      price === null || price === undefined ? null : Math.max(0, Math.trunc(Number(price) || 0)),
      enabled === null || enabled === undefined ? null : enabled ? 1 : 0,
      rentPrice === null || rentPrice === undefined
        ? null
        : Math.max(0, Math.trunc(Number(rentPrice) || 0)),
      Date.now(),
    );

  return storeItem(guildId, key);
}

export function clearStoreOverride(guildId, key) {
  db().prepare('DELETE FROM store_items WHERE guild_id = ? AND item_key = ?').run(guildId, key);
  return storeItem(guildId, key);
}

/** Fulfilled sales per item, for `/store-config list`. */
export function storeSales(guildId) {
  const rows = db()
    .prepare(
      `SELECT item_key, COUNT(*) AS count, SUM(price) AS coins
         FROM store_purchases
        WHERE guild_id = ? AND status = ? AND item_key NOT LIKE 'game:%'
        GROUP BY item_key`,
    )
    .all(guildId, FULFILLED);

  return new Map(
    rows.map((row) => [row.item_key, { count: Number(row.count), coins: Number(row.coins) || 0 }]),
  );
}

/* ── Purchases ───────────────────────────────────────────────────────────── */

/**
 * How many of an item this member owns, counting a live rental as one. A
 * renewal writes another purchase row, so counting purchases would make a
 * renewal look like a second copy and trip the limit.
 */
function entitlementCount(guildId, userId, key, now = Date.now()) {
  const permanent = db()
    .prepare(
      `SELECT COUNT(*) AS count FROM store_purchases
        WHERE guild_id = ? AND user_id = ? AND item_key = ? AND status = ? AND mode = 'permanent'`,
    )
    .get(guildId, userId, key, FULFILLED);

  const rented = db()
    .prepare(
      `SELECT COUNT(*) AS count FROM store_rentals
        WHERE guild_id = ? AND user_id = ? AND item_key = ? AND status = 'active' AND expires_at > ?`,
    )
    .get(guildId, userId, key, now);

  return (Number(permanent?.count) || 0) + (Number(rented?.count) || 0);
}

/** Everything one member owns, newest first. Rentals carry their deadline. */
export function memberPurchases(guildId, userId) {
  const rows = db()
    .prepare(
      `SELECT p.id, p.item_key, p.price, p.detail, p.created_at, p.mode,
              r.expires_at, r.status AS rental_status
         FROM store_purchases p
         LEFT JOIN store_rentals r
           ON r.guild_id = p.guild_id AND r.user_id = p.user_id AND r.item_key = p.item_key
        WHERE p.guild_id = ? AND p.user_id = ? AND p.status = ?
          AND p.item_key NOT LIKE 'game:%'
        ORDER BY p.created_at DESC, p.id DESC`,
    )
    .all(guildId, userId, FULFILLED);

  // A renewal writes a purchase row too; the owned view shows one line per
  // rental (the newest), not the whole renewal chain.
  const seenRentals = new Set();

  return rows
    .filter((row) => {
      if (row.mode !== 'rent') return true;
      if (seenRentals.has(row.item_key)) return false;

      seenRentals.add(row.item_key);
      return true;
    })
    .map((row) => ({
      ...row,
      detail: parseDetail(row),
      expiresAt: row.expires_at === null ? null : Number(row.expires_at),
    }));
}

/** Design ids this member owns or currently rents. */
export function ownedBackgroundIds(guildId, userId, now = Date.now()) {
  const rows = db()
    .prepare(
      `SELECT item_key FROM store_purchases
        WHERE guild_id = ? AND user_id = ? AND status = ? AND mode = 'permanent'
          AND item_key LIKE 'design:%'
       UNION
       SELECT item_key FROM store_rentals
        WHERE guild_id = ? AND user_id = ? AND status = 'active' AND expires_at > ?
          AND item_key LIKE 'design:%'`,
    )
    .all(guildId, userId, FULFILLED, guildId, userId, now);

  const ids = new Set();

  for (const row of rows) {
    const id = backgroundIdFromKey(row.item_key);
    if (id) ids.add(id);
  }

  return ids;
}

/* ── Delivery checks ─────────────────────────────────────────────────────── */

function emojiCapacity(guild) {
  const tier = Math.min(3, Math.max(0, Number(guild?.premiumTier) || 0));

  return {
    static: STATIC_EMOJI_SLOTS[tier],
    animated: ANIMATED_EMOJI_SLOTS[tier],
  };
}

function attachmentKind(attachment) {
  const type = String(attachment?.contentType ?? '').toLowerCase();

  if (type) return type;

  const name = String(attachment?.name ?? attachment?.url ?? '').toLowerCase();

  if (/\.jpe?g$/.test(name)) return 'image/jpeg';
  if (/\.webp$/.test(name)) return 'image/webp';
  if (/\.gif$/.test(name)) return 'image/gif';

  return 'image/png';
}

function cleanRoleName(value) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^@+/, '');

  if (!text) return null;
  if (/^(everyone|here)$/i.test(text)) return null;

  return text.slice(0, 32);
}

function cleanTitle(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_LENGTH) || null;
}

function canManageRoles(guild) {
  const me = guild?.members?.me;

  return Boolean(me?.permissions?.has?.(PermissionFlagsBits.ManageRoles));
}

function canManageEmojis(guild) {
  const me = guild?.members?.me;
  const flag =
    PermissionFlagsBits.ManageGuildExpressions ?? PermissionFlagsBits.ManageEmojisAndStickers;

  return Boolean(me?.permissions?.has?.(flag));
}

function hasFreeEmojiSlot(guild, animated) {
  const capacity = emojiCapacity(guild);
  const emojis = guild?.emojis?.cache;

  if (!emojis) return true;

  const used = emojis.filter((emoji) => Boolean(emoji.animated)).size;
  const usedStatic = emojis.size - used;

  if (animated) {
    return capacity.animated > 0 && used < capacity.animated;
  }

  return usedStatic < capacity.static;
}

/* ── Delivery ────────────────────────────────────────────────────────────── */

const PRIVATE_ROOMS = 'الغرف الخاصة';

/** The category private rooms go into; created on the first sale. */
async function privateRoomsCategory(guild) {
  const existing = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && channel.name === PRIVATE_ROOMS,
  );

  if (existing) return existing;

  return guild.channels
    .create({ name: PRIVATE_ROOMS, type: ChannelType.GuildCategory, reason: 'غرف المتجر الخاصة' })
    .catch(() => null);
}

async function deliver({ item, guild, guildId, userId, member, name, color, attachment, quantity = 1, paid = 0 }) {
  switch (item.type) {
    case 'xp': {
      const xp = Math.max(1, Math.trunc(Number(item.amount) || 1)) * quantity;
      const points = xp * POINTS_PER_XP;

      addProfilePoints(guildId, userId, { nightmare: points });
      return { xp, points, quantity };
    }

    case 'behavior': {
      const points = Math.max(1, Math.trunc(Number(item.amount) || 1)) * quantity;

      addProfilePoints(guildId, userId, { goodBehavior: points });
      return { points, quantity };
    }

    case 'title': {
      const title = cleanTitle(name);

      setProfileTitle(guildId, userId, title);
      return { title };
    }

    case 'background':
      return { backgroundId: item.backgroundId };

    case 'role': {
      const parsed = color ? parseColor(color) : null;
      const role = await guild.roles.create({
        name,
        color: parsed?.value,
        hoist: false,
        mentionable: false,
        reason: `شراء من المتجر بواسطة ${userId}`,
      });

      try {
        const target = member ?? (await guild.members.fetch(userId));
        await target.roles.add(role, 'شراء من المتجر');
      } catch (error) {
        await role.delete('ما قدرنا نعطي رتبة الشراء').catch(() => null);
        throw error;
      }

      return { roleId: role.id, name: role.name, color: parsed?.hex ?? null };
    }

    case 'emoji': {
      const emoji = await guild.emojis.create({
        attachment: attachment.buffer ?? attachment.url,
        name,
        reason: `شراء من المتجر بواسطة ${userId}`,
      });

      return { emojiId: emoji.id, name: emoji.name, animated: Boolean(emoji.animated) };
    }

    case 'nickname': {
      const target = member ?? (await guild.members.fetch(userId));
      const previous = target.nickname ?? null;

      await target.setNickname(name, 'شراء من المتجر');
      return { nickname: name, previous };
    }

    case 'voice': {
      const category = await privateRoomsCategory(guild);
      const channel = await guild.channels.create({
        name,
        type: ChannelType.GuildVoice,
        parent: category?.id ?? null,
        reason: 'غرفة خاصة من المتجر',
        permissionOverwrites: [
          {
            id: userId,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.MoveMembers,
              PermissionFlagsBits.MuteMembers,
            ],
          },
        ],
      });

      return { channelId: channel.id, name: channel.name };
    }

    case 'lottery': {
      // The pot is built from what was actually paid, so a discounted ticket
      // does not pay out more than it burned.
      const status = addTickets(guildId, userId, quantity, Math.max(0, Math.trunc(Number(paid) || 0)));
      return { tickets: quantity, ...status };
    }

    case 'room':
      return ensureRoomAccess({ guild, guildId, userId, member, item });

    default:
      throw new Error('No delivery handler for item type "' + item.type + '".');
  }
}

function refundPurchase(guildId, userId, purchaseId, price) {
  const now = Date.now();
  const refund = Math.max(0, Math.trunc(Number(price) || 0));
  const purchase = db()
    .prepare('SELECT item_key FROM store_purchases WHERE id = ?')
    .get(purchaseId);

  db().exec('BEGIN');

  try {
    db()
      .prepare('UPDATE profiles SET coins = coins + ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
      .run(refund, now, guildId, userId);
    db()
      .prepare('UPDATE store_purchases SET status = ?, updated_at = ? WHERE id = ?')
      .run(REFUNDED, now, purchaseId);

    if (refund > 0) {
      const balance = db()
        .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
        .get(guildId, userId);
      const after = Number(balance?.coins) || 0;

      recordCoinTransaction({
        guildId,
        userId,
        amount: refund,
        balanceAfter: after,
        type: 'refund',
        actorId: userId,
        detail: { purchaseId, itemKey: purchase?.item_key ?? null },
      });

      repayCoinDebtInTransaction(db(), guildId, userId, {
        now,
        detail: { source: 'refund', purchaseId },
      });
    }

    db().exec('COMMIT');
  } catch (error) {
    db().exec('ROLLBACK');
    throw error;
  }
}

/** Turns a Discord failure into something a member can act on. */
function deliveryMessage(error) {
  const code = Number(error?.code);

  if (code === 50013) return 'ناقصني صلاحية لهذي. قول لمشرف.';
  if (code === 30008) return 'ما فيه خانات إيموجي فاضية في السيرفر. قول لمشرف.';
  if (code === 50035) return 'ديسكورد رفض الاسم أو الصورة. جرّب غيرها.';

  return 'ديسكورد رفضها، فانرجعت عملاتك.';
}

/* ── Buying ──────────────────────────────────────────────────────────────── */

/**
 * Validates, charges and delivers one purchase.
 *
 * The coins are taken and a `pending` row is written in one transaction, so a
 * crash can never leave a member charged without a record. Delivery runs after
 * that; if it fails, the coins are returned and the row becomes `refunded`.
 *
 * Returns `{ ok: true, ... }` or `{ ok: false, reason, ... }`.
 */
export const MONTHLY_RENT_FACTOR = 3.5;
export const RENT_TO_OWN_SHARE = 0.5;
const RENT_TO_OWN_PAYMENTS = 4;

/**
 * The discount a member gets on buying an item for good after renting it:
 * half of the rent paid since their last permanent purchase of the same
 * item, from the last four rent payments, and never more than half the price.
 */
export function rentToOwnCredit(guildId, userId, itemKey, price) {
  const lastOwned =
    Number(
      db()
        .prepare(
          `SELECT MAX(created_at) AS at FROM store_purchases
            WHERE guild_id = ? AND user_id = ? AND item_key = ? AND mode = 'permanent' AND status = ?`,
        )
        .get(guildId, userId, itemKey, FULFILLED)?.at,
    ) || 0;
  const paid = db()
    .prepare(
      `SELECT price FROM store_purchases
        WHERE guild_id = ? AND user_id = ? AND item_key = ? AND mode = 'rent' AND status = ? AND created_at > ?
        ORDER BY created_at DESC LIMIT ?`,
    )
    .all(guildId, userId, itemKey, FULFILLED, lastOwned, RENT_TO_OWN_PAYMENTS)
    .reduce((sum, row) => sum + (Number(row.price) || 0), 0);

  return Math.min(Math.floor(paid * RENT_TO_OWN_SHARE), Math.floor(Math.max(0, price) / 2));
}

export async function buyStoreItem({
  guild = null,
  guildId,
  userId,
  member = null,
  key,
  name = null,
  color = null,
  attachment = null,
  quantity = 1,
  mode = 'permanent',
}) {
  const item = findStoreItem(guildId, key);
  const id = guildId;

  if (!item) return { ok: false, reason: 'unknown', query: key };
  if (!item.enabled) return { ok: false, reason: 'disabled', item };
  if (item.price < 0) return { ok: false, reason: 'unpriced', item };

  // The custom role and rooms are rent-only by design; everything else
  // defaults to a permanent purchase and opts into rent with `mode`.
  const rentalMode =
    item.type === 'role' || item.type === 'room' || mode === 'rent' || mode === 'rent-month';
  // A month of a weekly rental: four weeks for the price of three and a half.
  const monthly = rentalMode && mode === 'rent-month' && rentDays(item) === 7;

  if (rentalMode && !rentable(item)) {
    return { ok: false, reason: 'no-rent', item };
  }

  const liveRental = rentalMode ? rentalFor(id, userId, item.key) : null;
  const renewal = Boolean(
    liveRental && liveRental.status === 'active' && liveRental.expiresAt > Date.now(),
  );

  // Auctioned backgrounds are not sold in the store. An existing rental may
  // still renew; nothing can be bought or newly rented after the auction.
  if (item.type === 'background' && !renewal && auctionedBackgroundKeys(id).has(item.key)) {
    return { ok: false, reason: 'hidden', item };
  }

  // Renting something already owned permanently would burn coins for nothing.
  if (rentalMode && !renewal) {
    const permanent = db()
      .prepare(
        `SELECT 1 AS owned FROM store_purchases
          WHERE guild_id = ? AND user_id = ? AND item_key = ? AND status = ? AND mode = 'permanent'
          LIMIT 1`,
      )
      .get(id, userId, item.key, FULFILLED);

    if (permanent) return { ok: false, reason: 'owned', item };
  }

  // This week's shelf decides what is on sale. Owned and rented things always
  // pass, so a renewal or a permanent upgrade never disappears with the shelf.
  const held = entitlementCount(id, userId, item.key) > 0;

  if (
    !isItemVisible(activeShelf(id), {
      key: item.key,
      type: item.type,
      owned: held,
      rented: renewal,
    })
  ) {
    return { ok: false, reason: 'hidden', item };
  }

  // Only stackable items honour a quantity; everything else is one per buy.
  const qty = item.stackable && !rentalMode
    ? Math.min(MAX_STACK, Math.max(1, Math.trunc(Number(quantity) || 1)))
    : 1;
  const quote = rotationQuote(id, item, {
    mode: rentalMode ? 'rent' : 'permanent',
    renewal,
  });
  const unitPrice = quote.unitPrice;

  if (unitPrice === null) return { ok: false, reason: 'no-rent', item };

  const periodPrice = monthly ? Math.max(1, Math.round(unitPrice * MONTHLY_RENT_FACTOR)) : unitPrice;
  const periodList = monthly
    ? Math.max(1, Math.round((quote.listPrice ?? unitPrice) * MONTHLY_RENT_FACTOR))
    : (quote.listPrice ?? unitPrice);
  // Rent-to-own: half of what was paid in rent since the last permanent buy
  // (at most the last four payments) comes off the permanent price.
  const ownCredit = !rentalMode && rentable(item) ? rentToOwnCredit(id, userId, item.key, periodPrice) : 0;
  const totalPrice = Math.max(0, (periodPrice - ownCredit) * qty);
  // The list price is the same base before this week's shelf discount, so the
  // ledger can report exactly what the discount gave away.
  const listPrice = Math.max(0, (periodList - ownCredit) * qty);
  const discountPercent = quote.percent;
  const discountAmount = Math.max(0, listPrice - totalPrice);
  const rentalDays = rentalMode ? rentDays(item) * (monthly ? 4 : 1) : 0;
  const rentalDurationMs = rentalMode ? rentDurationMs(item, { monthly }) : null;

  // A renewal extends the same entitlement, so it never trips the limit.
  // Buying a one-per-member item for good while renting it converts the
  // rental (rent-to-own), so the live rental does not count against the limit.
  const converting = !rentalMode && item.limit === 1 && rentalFor(id, userId, item.key)?.status === 'active';

  if (!renewal && !converting && item.limit > 0 && entitlementCount(id, userId, item.key) >= item.limit) {
    return { ok: false, reason: 'limit', item, limit: item.limit };
  }

  let roleName = null;
  let emojiName = null;
  let emojiKind = 'image/png';
  let title = null;

  if (item.type === 'role' && !renewal) {
    roleName = cleanRoleName(name);

    if (!roleName) {
      return {
        ok: false,
        reason: 'name',
        item,
        message: 'اكتب اسم الرتبة (1–32 حرف، مو `@everyone`).',
      };
    }

    if (color && !parseColor(color)) {
      return {
        ok: false,
        reason: 'color',
        item,
        message: 'استخدم كود لون مثل `#ff8800` أو اسم مثل `red`.',
      };
    }

    if (!guild) return { ok: false, reason: 'guild', item };
    if (!canManageRoles(guild)) {
      return {
        ok: false,
        reason: 'permission',
        item,
        message: 'أحتاج **إدارة الرتب** قبل ما أقدر أنشئ رتبتك.',
      };
    }
  }

  if (item.type === 'emoji' && !renewal) {
    emojiName = String(name ?? '').trim();

    if (!EMOJI_NAME_PATTERN.test(emojiName)) {
      return {
        ok: false,
        reason: 'name',
        item,
        message: 'أسماء الإيموجي حروف وأرقام و`_` من 2 إلى 32، مثل `tower_star`.',
      };
    }

    if (!attachment?.url) {
      return {
        ok: false,
        reason: 'image',
        item,
        message: 'ارفق صورة الإيموجي (PNG أو JPEG أو WebP أو GIF).',
      };
    }

    emojiKind = attachmentKind(attachment);

    if (!EMOJI_TYPES.has(emojiKind)) {
      return {
        ok: false,
        reason: 'image',
        item,
        message: 'الإيموجي لازم يكون صورة PNG أو JPEG أو WebP أو GIF.',
      };
    }

    if (Number(attachment.size) > MAX_EMOJI_BYTES) {
      return {
        ok: false,
        reason: 'size',
        item,
        message: `الصورة حجمها ${Math.ceil(Number(attachment.size) / 1024)} كيلوبايت؛ الحد 256 كيلوبايت.`,
      };
    }

    if (!guild) return { ok: false, reason: 'guild', item };

    if (!canManageEmojis(guild)) {
      return {
        ok: false,
        reason: 'permission',
        item,
        message: 'أحتاج **إدارة التعبيرات** قبل ما أقدر أرفع إيموجي.',
      };
    }

    const animated = emojiKind === 'image/gif';

    if (!hasFreeEmojiSlot(guild, animated)) {
      return {
        ok: false,
        reason: 'slots',
        item,
        message: animated
          ? 'ما فيه خانات إيموجي متحركة فاضية في السيرفر.'
          : 'ما فيه خانات إيموجي فاضية في السيرفر.',
      };
    }
  }

  if (item.type === 'title' && !renewal) {
    title = cleanTitle(name);

    if (!title) {
      return {
        ok: false,
        reason: 'name',
        item,
        message: 'اكتب اللقب اللي تبيه (حتى 32 حرف).',
      };
    }
  }

  if ((item.type === 'nickname' || item.type === 'voice') && !renewal) {
    title = cleanTitle(name);

    if (!title) {
      return {
        ok: false,
        reason: 'name',
        item,
        message: item.type === 'nickname' ? 'اكتب اسمك الجديد (حتى 32 حرف).' : 'اكتب اسم الغرفة (حتى 32 حرف).',
      };
    }

    if (!guild) return { ok: false, reason: 'guild', item };
  }

  // A level reached since the last read may already have paid coins.
  settleProfile(id, userId);

  const now = Date.now();
  let purchaseId = 0;
  let balance = 0;

  db().exec('BEGIN');

  try {
    const row = db()
      .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
      .get(id, userId);

    balance = Number(row?.coins) || 0;

    if (balance < totalPrice) {
      db().exec('ROLLBACK');
      return { ok: false, reason: 'funds', item, balance, quantity: qty, totalPrice };
    }

    db()
      .prepare('UPDATE profiles SET coins = coins - ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
      .run(totalPrice, now, id, userId);

    const info = db()
      .prepare(
        `INSERT INTO store_purchases
           (guild_id, user_id, item_key, price, list_price, discount, status, mode, detail,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        userId,
        item.key,
        totalPrice,
        listPrice,
        discountPercent,
        PENDING,
        rentalMode ? 'rent' : 'permanent',
        now,
        now,
      );

    purchaseId = Number(info.lastInsertRowid);
    balance -= totalPrice;

    recordCoinTransaction({
      guildId: id,
      userId,
      amount: -totalPrice,
      balanceAfter: balance,
      type: 'purchase',
      actorId: userId,
      detail: {
        purchaseId,
        itemKey: item.key,
        itemName: item.name,
        itemType: item.type,
        quantity: qty,
        unitPrice: periodPrice,
        listUnitPrice: periodList,
        discountPercent,
        discountAmount,
        mode: rentalMode ? 'rent' : 'permanent',
        renewal,
        monthly: monthly || undefined,
        ownCredit: ownCredit || undefined,
      },
    });

    db().exec('COMMIT');
  } catch (error) {
    db().exec('ROLLBACK');
    logger.error(`Could not charge ${userId} for ${item.key}`, error);
    return { ok: false, reason: 'database', item };
  }

  let detail = renewal ? liveRental.detail : undefined;

  try {
    if (renewal && item.type === 'room') {
      // Renewing keeps the same deadline stack, but makes sure the member still
      // holds the access roles (they may have lost one in the meantime).
      const fresh = await deliver({
        item,
        guild,
        guildId: id,
        userId,
        member,
        name: null,
        color: null,
        attachment: null,
        quantity: 1,
        paid: totalPrice,
      });
      detail = {
        ...liveRental.detail,
        ...fresh,
        roleIds: [...new Set([...(liveRental.detail.roleIds ?? []), ...(fresh.roleIds ?? [])])],
        channelIds: [
          ...new Set([...(liveRental.detail.channelIds ?? []), ...(fresh.channelIds ?? [])]),
        ],
        addedRoleIds: [
          ...new Set([...(liveRental.detail.addedRoleIds ?? []), ...(fresh.addedRoleIds ?? [])]),
        ],
      };
    } else if (!renewal) {
      detail = await deliver({
        item,
        guild,
        guildId: id,
        userId,
        member,
        name: item.type === 'role' ? roleName : item.type === 'emoji' ? emojiName : title,
        color,
        attachment,
        quantity: qty,
        paid: totalPrice,
      });
    }
  } catch (error) {
    logger.warn(`Delivery failed for ${item.key} to ${userId}: ${error?.message ?? error}`);

    try {
      refundPurchase(id, userId, purchaseId, totalPrice);
    } catch (refundError) {
      logger.error(`Could not refund purchase ${purchaseId}`, refundError);
    }

    return {
      ok: false,
      reason: 'delivery',
      item,
      message: deliveryMessage(error),
      refunded: true,
    };
  }

  let expiresAt = null;
  let renewed = false;
  let retired = false;

  try {
    if (rentalMode) {
      const granted = grantRental({
        guildId: id,
        userId,
        itemKey: item.key,
        purchaseId,
        detail,
        days: rentalDays,
        durationMs: rentalDurationMs,
      });

      expiresAt = granted.expiresAt;
      renewed = granted.renewed;
    } else {
      // Buying the permanent version retires any live rental without revoking:
      // the entitlement stays, only the clock stops.
      const live = rentalFor(id, userId, item.key);

      if (live && live.status === 'active') {
        retired = true;
        db()
          .prepare(
            `UPDATE store_rentals SET status = 'expired', updated_at = ?
              WHERE guild_id = ? AND user_id = ? AND item_key = ?`,
          )
          .run(Date.now(), id, userId, item.key);
      }
    }

    db()
      .prepare('UPDATE store_purchases SET status = ?, detail = ?, updated_at = ? WHERE id = ?')
      .run(FULFILLED, JSON.stringify(detail ?? {}), Date.now(), purchaseId);
  } catch (error) {
    logger.error(`Could not finish purchase ${purchaseId}`, error);
  }

  // A rental is only useful if the badge that marks renters follows it.
  if (rentalMode || retired) {
    await syncRentalRole(guild?.client ?? null, id, userId);
  }

  logger.info(
    `Store: ${userId} ${renewal ? 'renewed' : 'bought'} ${item.key} ` +
      `(${rentalMode ? 'rent' : 'permanent'}) for ${totalPrice} coins in ${id}`,
  );

  // Public record of the burn. Best-effort: the purchase is already committed.
  void logPurchase({
    guildId: id,
    userId,
    itemName: item.name,
    itemKey: item.key,
    price: totalPrice,
    quantity: qty,
    balance,
  });

  return {
    ok: true,
    item,
    purchaseId,
    price: totalPrice,
    listPrice,
    discountPercent,
    discountAmount,
    unitPrice: periodPrice,
    ownCredit,
    monthly,
    quantity: qty,
    balance,
    mode: rentalMode ? 'rent' : 'permanent',
    renewal,
    renewed,
    rentalDays,
    rentalHours: item.type === 'room' ? Math.round(rentalDurationMs / 3_600_000) : undefined,
    expiresAt,
    detail: detail ?? {},
  };
}

/** Renews a live rental. Renewal stacks the period onto the current deadline. */
export async function renewStoreRental({ guild = null, guildId, userId, member = null, key }) {
  const item = findStoreItem(guildId, key);

  if (!item) return { ok: false, reason: 'unknown', query: key };
  if (!rentable(item)) return { ok: false, reason: 'no-rent', item };

  const rental = rentalFor(guildId, userId, item.key);

  if (!rental || rental.status !== 'active' || rental.expiresAt <= Date.now()) {
    return { ok: false, reason: 'not-rented', item };
  }

  return buyStoreItem({ guild, guildId, userId, member, key: item.key, mode: 'rent' });
}

/** Marks a member's fulfilled purchases as void so they can buy again. */
export function voidMemberPurchases(guildId, userId, key = null) {
  const now = Date.now();
  const sql = key
    ? `UPDATE store_purchases SET status = 'void', updated_at = ?
        WHERE guild_id = ? AND user_id = ? AND item_key = ? AND status = ?`
    : `UPDATE store_purchases SET status = 'void', updated_at = ?
        WHERE guild_id = ? AND user_id = ? AND status = ?`;
  const args = key
    ? [now, guildId, userId, key, FULFILLED]
    : [now, guildId, userId, FULFILLED];

  const result = db().prepare(sql).run(...args);
  return Number(result.changes) || 0;
}

/** A balance read that does not forget a level reached since the last check. */
export function storeBalance(guildId, userId) {
  settleProfile(guildId, userId);
  return getProfile(guildId, userId).coins;
}
