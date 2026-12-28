import { config } from '../config.js';
import { getDb } from '../lib/db.js';
import { formatNumber } from '../lib/activity-format.js';
import { embed } from '../lib/embeds.js';
import { createLogger } from '../lib/logger.js';
import { characterArtUrl, characterById, characterItemKey, ownedCharacterIds } from './character-store.js';
import { recordCoinTransaction } from './coin-ledger.js';
import { repayCoinDebtInTransaction } from './coin-debt.js';
import { setProfileTitle, settleProfile } from './profile-store.js';
import { backgroundArtUrl } from './profile-backgrounds.js';
import { syncRentalRole } from './rentals.js';
import { backgroundIdFromKey, baseStoreItem } from './store-catalog.js';
import { findStoreItem } from './store.js';

const logger = createLogger('auction');

/**
 * Auctions, kept deliberately small: one live lot per server, bids typed as a
 * number in a dedicated channel, money held the moment a bid is placed.
 *
 * The hold is a real balance movement (`auction_hold`), so a member cannot
 * spend escrowed coins in the store or transfers. An outbid hold is returned
 * (`auction_release`); the winner's hold is already out of the balance when the
 * lot settles, which means settlement cannot half-charge anyone.
 */

export const AUCTION_HOUR_MS = 60 * 60 * 1000;
export const DEFAULT_DURATION_HOURS = 12;
export const MIN_DURATION_HOURS = 1;
export const MAX_DURATION_HOURS = 48;

/** A bid this close to the end moves the clock instead of ending the lot. */
export const ANTI_SNIPE_WINDOW_MS = 10 * 60 * 1000;
export const ANTI_SNIPE_EXTEND_MS = 10 * 60 * 1000;
export const ANTI_SNIPE_CAP_MS = 60 * 60 * 1000;

export const MAX_BID = 1_000_000_000;

export const LOT_STATUS_LABELS = {
  live: 'شغّال',
  settling: 'يتسكّر',
  sold: 'منباع',
  unsold: 'ما انباع',
  cancelled: 'ملغي',
  failed: 'فشل التسليم',
  refunded: 'مسترجع',
};

const LOT_TYPE_LABELS = {
  custom: 'قطعة خاصة',
  catalog: 'منتج من المتجر',
  character: 'شخصية',
};

/** Catalogue items the bot can hand over without a member's input. */
const AUTO_DELIVERY = new Set(['background', 'title']);

const GOLD = 0xffc35a;

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/* ── Rows ─────────────────────────────────────────────────────────────────── */

function db() {
  return getDb();
}

function parseJson(value, fallback = {}) {
  if (!value) return fallback;

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function rowToLot(row) {
  if (!row) return null;

  return {
    id: Number(row.id),
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    lotType: row.lot_type,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    itemKey: row.item_key,
    characterId: row.character_id,
    startPrice: Number(row.start_price) || 0,
    reservePrice: row.reserve_price === null ? null : Number(row.reserve_price),
    status: row.status,
    winnerId: row.winner_id,
    winningBid: row.winning_bid === null ? null : Number(row.winning_bid),
    purchaseId: row.purchase_id === null ? null : Number(row.purchase_id),
    reminders: parseJson(row.reminders),
    endsAt: Number(row.ends_at) || 0,
    endCap: Number(row.end_cap) || 0,
    extendedMs: Number(row.extended_ms) || 0,
    createdBy: row.created_by,
    createdAt: Number(row.created_at) || 0,
    soldAt: row.sold_at === null ? null : Number(row.sold_at),
    deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
    closeReason: row.close_reason ?? null,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function rowToBid(row) {
  if (!row) return null;

  return {
    id: Number(row.id),
    lotId: Number(row.lot_id),
    guildId: row.guild_id,
    userId: row.user_id,
    userName: row.user_name,
    amount: Number(row.amount) || 0,
    status: row.status,
    createdAt: Number(row.created_at) || 0,
  };
}

export function lotById(guildId, id) {
  return rowToLot(
    db()
      .prepare('SELECT * FROM auction_lots WHERE guild_id = ? AND id = ?')
      .get(guildId, Number(id) || 0),
  );
}

/** The one live lot, newest first. */
export function liveLot(guildId) {
  return rowToLot(
    db()
      .prepare(
        `SELECT * FROM auction_lots
          WHERE guild_id = ? AND status = 'live'
          ORDER BY id DESC LIMIT 1`,
      )
      .get(guildId),
  );
}

/** The single bid whose coins are currently held. */
export function topBid(lotId) {
  return rowToBid(
    db()
      .prepare(
        `SELECT * FROM auction_bids
          WHERE lot_id = ? AND status = 'held'
          ORDER BY amount DESC, id DESC LIMIT 1`,
      )
      .get(Number(lotId) || 0),
  );
}

export function heldBidFor(lotId, userId) {
  return rowToBid(
    db()
      .prepare(
        `SELECT * FROM auction_bids
          WHERE lot_id = ? AND user_id = ? AND status = 'held'
          ORDER BY amount DESC, id DESC LIMIT 1`,
      )
      .get(Number(lotId) || 0, String(userId)),
  );
}

export function bidCount(lotId) {
  const row = db()
    .prepare('SELECT COUNT(*) AS count FROM auction_bids WHERE lot_id = ?')
    .get(Number(lotId) || 0);

  return Number(row?.count) || 0;
}

/* ── Settings ─────────────────────────────────────────────────────────────── */

export function auctionSettings(guildId) {
  const row = db()
    .prepare('SELECT * FROM auction_settings WHERE guild_id = ?')
    .get(String(guildId));

  return { channelId: row?.channel_id ?? null };
}

export function auctionChannelId(guildId) {
  return auctionSettings(guildId).channelId;
}

export function setAuctionChannel(guildId, channelId) {
  const now = Date.now();

  db()
    .prepare(
      `INSERT INTO auction_settings (guild_id, channel_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         channel_id = excluded.channel_id,
         updated_at = excluded.updated_at`,
    )
    .run(String(guildId), channelId ? String(channelId) : null, now);

  return auctionSettings(guildId);
}

/* ── Parsing ──────────────────────────────────────────────────────────────── */

/**
 * Reads a bid from a chat message. Only a bare whole number counts, with
 * Arabic-Indic or Persian digits and thousands separators accepted; anything
 * with words in it is ordinary chat.
 */
export function parseBidAmount(text) {
  const raw = String(text ?? '').trim();

  if (!raw || raw.length > 32) return null;

  const normalized = raw
    .replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String(PERSIAN_DIGITS.indexOf(digit)))
    .replace(/[,\u066C_\s]/g, '');

  if (!/^\d+$/.test(normalized)) return null;

  const value = Number(normalized);

  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/* ── Starting price ───────────────────────────────────────────────────────── */

/**
 * Half the shop price, rounded up. Only offered when the lot is something the
 * shop already prices; a custom lot has no reference and needs a real number.
 */
export function suggestStart(guildId, { itemKey = null, characterId = null } = {}) {
  if (itemKey) {
    const item = findStoreItem(guildId, itemKey);

    if (item && item.price > 0) {
      return { price: item.price, suggested: Math.max(1, Math.ceil(item.price / 2)) };
    }
  }

  if (characterId) {
    const character = characterById(characterId);

    if (character && Number(character.price) > 0) {
      return {
        price: Number(character.price),
        suggested: Math.max(1, Math.ceil(Number(character.price) / 2)),
      };
    }
  }

  return null;
}

/* ── Creating a lot ───────────────────────────────────────────────────────── */

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** The largest coin balance in the guild: the most any single bid can be. */
export function richestBalance(guildId) {
  const row = db()
    .prepare('SELECT COALESCE(MAX(coins), 0) AS coins FROM profiles WHERE guild_id = ?')
    .get(guildId);

  return Number(row?.coins) || 0;
}

function prepareLot({
  guildId,
  lotType = 'custom',
  title = null,
  description = null,
  imageUrl = null,
  itemKey = null,
  characterId = null,
  startPrice,
  reservePrice = null,
  durationHours = DEFAULT_DURATION_HOURS,
  now = Date.now(),
}) {
  const type = ['custom', 'catalog', 'character'].includes(lotType) ? lotType : 'custom';

  const hours = Math.trunc(Number(durationHours) || DEFAULT_DURATION_HOURS);

  if (hours < MIN_DURATION_HOURS || hours > MAX_DURATION_HOURS) {
    return { ok: false, reason: 'duration', min: MIN_DURATION_HOURS, max: MAX_DURATION_HOURS };
  }

  let resolvedTitle = cleanText(title, 80);
  let item = null;
  let character = null;

  if (type === 'catalog') {
    item = findStoreItem(guildId, itemKey);

    if (!item) return { ok: false, reason: 'unknown-item' };
    if (!item.enabled) return { ok: false, reason: 'disabled-item', item };
    if (!AUTO_DELIVERY.has(item.type)) return { ok: false, reason: 'manual-item', item };

    if (!resolvedTitle) resolvedTitle = cleanText(item.name, 80);
  }

  if (type === 'character') {
    character = characterById(characterId);

    if (!character) return { ok: false, reason: 'unknown-character' };

    if (!resolvedTitle) resolvedTitle = cleanText(character.name, 80);
  }

  if (!resolvedTitle) return { ok: false, reason: 'title' };

  const start = Math.trunc(Number(startPrice) || 0);

  if (start < 1 || start > MAX_BID) return { ok: false, reason: 'start' };

  const reserve = reservePrice === null || reservePrice === undefined
    ? null
    : Math.trunc(Number(reservePrice) || 0);

  if (reserve !== null && (reserve < start || reserve > MAX_BID)) {
    return { ok: false, reason: 'reserve', start };
  }

  // A reserve (or a start) above every balance in the guild can never sell:
  // the lot just holds bids and releases them all. Refuse it up front.
  const richest = richestBalance(guildId);

  if (reserve !== null && reserve > richest) {
    return { ok: false, reason: 'reserve-unreachable', richest };
  }

  if (start > richest) {
    return { ok: false, reason: 'start-unreachable', richest };
  }

  const image = String(imageUrl ?? '').trim();

  if (image && !/^https?:\/\/\S+$/i.test(image)) return { ok: false, reason: 'image' };

  return {
    ok: true,
    type,
    hours,
    title: resolvedTitle,
    description: description ? cleanText(description, 500) : null,
    image: image || null,
    itemKey: item?.key ?? null,
    characterId: character?.id ?? null,
    start,
    reserve,
    endsAt: now + hours * AUCTION_HOUR_MS,
    suggested: suggestStart(guildId, { itemKey: item?.key, characterId: character?.id }),
  };
}

export function createLot(input) {
  const { guildId, createdBy, now = Date.now() } = input;

  if (liveLot(guildId)) return { ok: false, reason: 'busy', lot: liveLot(guildId) };

  const prepared = prepareLot({ ...input, now });

  if (!prepared.ok) return prepared;

  const endsAt = prepared.endsAt;

  const info = db()
    .prepare(
      `INSERT INTO auction_lots
         (guild_id, lot_type, title, description, image_url, item_key, character_id,
          start_price, reserve_price, status, ends_at, end_cap, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', ?, ?, ?, ?, ?)`,
    )
    .run(
      String(guildId),
      prepared.type,
      prepared.title,
      prepared.description,
      prepared.image,
      prepared.itemKey,
      prepared.characterId,
      prepared.start,
      prepared.reserve,
      endsAt,
      endsAt + ANTI_SNIPE_CAP_MS,
      String(createdBy),
      now,
      now,
    );

  logger.info(
    `Auction: ${createdBy} dropped #${info.lastInsertRowid} (${prepared.type}) ` +
      `at ${prepared.start} for ${prepared.hours}h in ${guildId}`,
  );

  return {
    ok: true,
    lot: lotById(guildId, Number(info.lastInsertRowid)),
    hours: prepared.hours,
    suggested: prepared.suggested,
  };
}

/**
 * The same checks as `createLot`, without writing a row: what the lot would
 * look like if it were posted now. Used by the ephemeral preview.
 */
export function previewLot(input) {
  const { guildId, now = Date.now() } = input;

  if (liveLot(guildId)) return { ok: false, reason: 'busy', lot: liveLot(guildId) };

  const prepared = prepareLot({ ...input, now });

  if (!prepared.ok) return prepared;

  return {
    ok: true,
    hours: prepared.hours,
    suggested: prepared.suggested,
    lot: {
      id: null,
      guildId: String(guildId),
      channelId: null,
      messageId: null,
      lotType: prepared.type,
      title: prepared.title,
      description: prepared.description,
      imageUrl: prepared.image,
      itemKey: prepared.itemKey,
      characterId: prepared.characterId,
      startPrice: prepared.start,
      reservePrice: prepared.reserve,
      status: 'live',
      winnerId: null,
      winningBid: null,
      purchaseId: null,
      reminders: {},
      endsAt: prepared.endsAt,
      endCap: prepared.endsAt + ANTI_SNIPE_CAP_MS,
      extendedMs: 0,
      createdBy: null,
      createdAt: now,
      soldAt: null,
      deliveredAt: null,
      closeReason: null,
      updatedAt: now,
    },
  };
}

/** Stores where the announcement embed lives, after the channel accepted it. */
export function attachLotMessage(guildId, lotId, channelId, messageId) {
  db()
    .prepare(
      `UPDATE auction_lots SET channel_id = ?, message_id = ?, updated_at = ?
        WHERE guild_id = ? AND id = ?`,
    )
    .run(String(channelId), String(messageId), Date.now(), String(guildId), Number(lotId));
}

/* ── Bidding ──────────────────────────────────────────────────────────────── */

function balanceOf(guildId, userId) {
  const row = db()
    .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
    .get(String(guildId), String(userId));

  return Number(row?.coins) || 0;
}

function ownsLotItem(lot, userId) {
  if (lot.lotType === 'character') {
    return Boolean(lot.characterId) && ownedCharacterIds(lot.guildId, userId).has(lot.characterId);
  }

  if (lot.lotType === 'catalog') {
    const item = baseStoreItem(lot.itemKey);

    // Titles are repeatable; a background is a one-off entitlement.
    if (item?.type !== 'background') return false;

    const row = db()
      .prepare(
        `SELECT 1 AS owned FROM store_purchases
          WHERE guild_id = ? AND user_id = ? AND item_key = ? AND status = 'fulfilled'
            AND mode = 'permanent'
          LIMIT 1`,
      )
      .get(lot.guildId, String(userId), lot.itemKey);

    return Boolean(row);
  }

  return false;
}

/** Read-only checks shared by the chat prompt and the Activity sheet. */
export function checkBid({ lot, top = null, userId, amount, balance, now = Date.now() }) {
  const value = Math.trunc(Number(amount) || 0);

  if (value < 1 || value > MAX_BID) return { ok: false, reason: 'amount' };
  if (!lot || lot.status !== 'live') return { ok: false, reason: 'not-live' };
  if (now >= lot.endsAt) return { ok: false, reason: 'ended' };
  if (top && top.userId === String(userId)) return { ok: false, reason: 'self', current: top.amount };
  if (top && value <= top.amount) {
    return { ok: false, reason: 'low', current: top.amount, minimum: top.amount + 1 };
  }
  if (!top && value < lot.startPrice) {
    return { ok: false, reason: 'start', minimum: lot.startPrice };
  }
  if (ownsLotItem(lot, userId)) return { ok: false, reason: 'owned' };
  if (balance < value) return { ok: false, reason: 'funds', balance, amount: value };

  return { ok: true };
}

/** Escrows a bid: the amount leaves the balance now and an outbid is refunded. */
export function placeBid({
  guildId,
  lotId,
  userId,
  userName = null,
  amount,
  now = Date.now(),
}) {
  const value = Math.trunc(Number(amount) || 0);

  if (value < 1 || value > MAX_BID) return { ok: false, reason: 'amount' };

  // Level income and penalties are applied lazily; settle before reading coins.
  settleProfile(guildId, userId);

  db().exec('BEGIN');

  try {
    const row = db()
      .prepare('SELECT * FROM auction_lots WHERE guild_id = ? AND id = ?')
      .get(String(guildId), Number(lotId) || 0);
    const lot = rowToLot(row);

    if (!lot || lot.status !== 'live') {
      db().exec('ROLLBACK');
      return { ok: false, reason: 'not-live', lot };
    }

    const top = topBid(lot.id);
    const balance = balanceOf(guildId, userId);
    const check = checkBid({ lot, top, userId, amount: value, balance, now });

    if (!check.ok) {
      db().exec('ROLLBACK');
      return { ...check, lot, top };
    }

    const bidInfo = db()
      .prepare(
        `INSERT INTO auction_bids
           (lot_id, guild_id, user_id, user_name, amount, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'held', ?, ?)`,
      )
      .run(lot.id, String(guildId), String(userId), userName ? cleanText(userName, 64) : null, value, now, now);
    const bidId = Number(bidInfo.lastInsertRowid);

    let after = balance - value;

    db()
      .prepare('UPDATE profiles SET coins = coins - ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
      .run(value, now, String(guildId), String(userId));

    recordCoinTransaction({
      guildId,
      userId,
      amount: -value,
      balanceAfter: after,
      type: 'auction_hold',
      actorId: userId,
      detail: { auctionId: lot.id, bidId, lotTitle: lot.title },
      createdAt: now,
    });

    if (top) {
      const topBalance = balanceOf(guildId, top.userId) + top.amount;

      db()
        .prepare('UPDATE profiles SET coins = coins + ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
        .run(top.amount, now, String(guildId), top.userId);

      recordCoinTransaction({
        guildId,
        userId: top.userId,
        amount: top.amount,
        balanceAfter: topBalance,
        type: 'auction_release',
        actorId: top.userId,
        detail: { auctionId: lot.id, bidId: top.id, lotTitle: lot.title, outbid: true },
        createdAt: now,
      });

      repayCoinDebtInTransaction(db(), String(guildId), top.userId, {
        now,
        detail: { source: 'auction_release', auctionId: lot.id },
      });

      db()
        .prepare("UPDATE auction_bids SET status = 'outbid', updated_at = ? WHERE id = ?")
        .run(now, top.id);
    }

    // Anti-snipe: a bid inside the closing window moves the end to ten minutes
    // after the bid, capped at one hour past the original end.
    let endsAt = lot.endsAt;
    let extendedMs = lot.extendedMs;

    if (endsAt - now <= ANTI_SNIPE_WINDOW_MS) {
      const next = Math.min(lot.endCap, Math.max(endsAt, now + ANTI_SNIPE_EXTEND_MS));

      if (next > endsAt) {
        extendedMs += next - endsAt;
        endsAt = next;
      }
    }

    db()
      .prepare(
        `UPDATE auction_lots SET ends_at = ?, extended_ms = ?, updated_at = ?
          WHERE guild_id = ? AND id = ?`,
      )
      .run(endsAt, extendedMs, now, String(guildId), lot.id);

    db().exec('COMMIT');

    logger.info(`Auction: ${userId} bid ${value} on #${lot.id} in ${guildId}`);

    return {
      ok: true,
      lot: { ...lot, endsAt, extendedMs },
      bid: { id: bidId, amount: value, userId: String(userId), userName },
      top,
      previous: top,
      extended: endsAt > lot.endsAt,
      endsAt,
      balance: after,
    };
  } catch (error) {
    db().exec('ROLLBACK');
    logger.error(`Could not place a bid for ${userId} on #${lotId}`, error);
    return { ok: false, reason: 'database' };
  }
}

/* ── Settlement ───────────────────────────────────────────────────────────── */

function refundBid(bid, { reason, now = Date.now() } = {}) {
  if (!bid || (bid.status !== 'held' && bid.status !== 'won')) return 0;

  db().exec('BEGIN');

  try {
    // Guard the status change first: a settlement retried after a crash must
    // not return the same coins twice.
    const locked = db()
      .prepare(
        `UPDATE auction_bids SET status = 'refunded', updated_at = ?
          WHERE id = ? AND status IN ('held', 'won')`,
      )
      .run(now, bid.id);

    if (Number(locked.changes) !== 1) {
      db().exec('ROLLBACK');
      return 0;
    }

    const balance = balanceOf(bid.guildId, bid.userId);
    const after = balance + bid.amount;

    db()
      .prepare('UPDATE profiles SET coins = coins + ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
      .run(bid.amount, now, bid.guildId, bid.userId);

    recordCoinTransaction({
      guildId: bid.guildId,
      userId: bid.userId,
      amount: bid.amount,
      balanceAfter: after,
      type: 'auction_release',
      actorId: bid.userId,
      detail: { auctionId: bid.lotId, bidId: bid.id, reason },
      createdAt: now,
    });

    repayCoinDebtInTransaction(db(), bid.guildId, bid.userId, {
      now,
      detail: { source: 'auction_release', auctionId: bid.lotId },
    });

    db().exec('COMMIT');

    return bid.amount;
  } catch (error) {
    db().exec('ROLLBACK');
    logger.error(`Could not refund bid #${bid.id}`, error);
    return 0;
  }
}

function insertWinPurchase(lot, bid, detail) {
  const now = Date.now();
  const info = db()
    .prepare(
      `INSERT OR IGNORE INTO store_purchases
         (guild_id, user_id, item_key, price, status, mode, detail, created_at, updated_at, auction_id)
       VALUES (?, ?, ?, ?, 'fulfilled', 'permanent', ?, ?, ?, ?)`,
    )
    .run(
      lot.guildId,
      String(lot.winnerId),
      detail.itemKey,
      bid.amount,
      JSON.stringify(detail),
      now,
      now,
      lot.id,
    );

  if (Number(info.changes) === 1) {
    // A character auction win counts as a new post-rollback sale, so protect it
    // from the one-time legacy character rollback on the next boot.
    if (detail.itemType === 'character') {
      db()
        .prepare(
          `INSERT INTO store_settings (guild_id, character_orders_migrated, updated_at)
           VALUES (?, 1, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             character_orders_migrated = 1,
             updated_at = excluded.updated_at`,
        )
        .run(lot.guildId, now);
    }

    return Number(info.lastInsertRowid);
  }

  const existing = db()
    .prepare('SELECT id FROM store_purchases WHERE auction_id = ?')
    .get(lot.id);

  return existing ? Number(existing.id) : null;
}

/**
 * Hands the lot over. Catalogue and character deliveries are database writes,
 * so they are safe to repeat: the unique index on `store_purchases.auction_id`
 * turns a retry into a no-op.
 */
function deliverLot(lot, bid) {
  if (lot.lotType === 'custom') return { awaiting: true };

  if (lot.lotType === 'character') {
    const character = characterById(lot.characterId);

    if (!character) return { error: 'unknown-character' };

    const purchaseId = insertWinPurchase(lot, bid, {
      auctionId: lot.id,
      itemKey: characterItemKey(character.id),
      itemName: character.name,
      itemType: 'character',
      characterId: character.id,
      characterName: character.name,
      unitPrice: bid.amount,
      quantity: 1,
    });

    return { purchaseId };
  }

  const item = baseStoreItem(lot.itemKey);

  if (!item) return { error: 'unknown-item' };

  // A live rental of the same item stops being a clock: the win makes the
  // entitlement permanent, and a lapsed rental would otherwise revoke it.
  const retireRental = () =>
    Number(
      db()
        .prepare(
          `UPDATE store_rentals SET status = 'expired', updated_at = ?
            WHERE guild_id = ? AND user_id = ? AND item_key = ? AND status = 'active'`,
        )
        .run(Date.now(), lot.guildId, String(lot.winnerId), item.key).changes,
    ) > 0;

  if (item.type === 'background') {
    const backgroundId = item.backgroundId ?? backgroundIdFromKey(item.key);

    if (!backgroundId) return { error: 'unknown-item' };

    const purchaseId = insertWinPurchase(lot, bid, {
      auctionId: lot.id,
      itemKey: item.key,
      itemName: item.name,
      itemType: 'background',
      backgroundId,
      unitPrice: bid.amount,
      quantity: 1,
    });

    const rentalRetired = retireRental();

    return { purchaseId, backgroundId, rentalRetired };
  }

  if (item.type === 'title') {
    const title = cleanText(lot.title, 32);
    const purchaseId = insertWinPurchase(lot, bid, {
      auctionId: lot.id,
      itemKey: item.key,
      itemName: item.name,
      itemType: 'title',
      title,
      unitPrice: bid.amount,
      quantity: 1,
    });

    setProfileTitle(lot.guildId, String(lot.winnerId), title);

    return { purchaseId, title, rentalRetired: retireRental() };
  }

  return { error: 'manual-item' };
}

/**
 * Finishes a lot already marked `settling`: picks the winner, hands the item
 * over and closes the row. Safe to call twice after a crash.
 */
async function finishSettlement(lot, { client = null, now = Date.now() } = {}) {
  const bid = rowToBid(
    db()
      .prepare(
        `SELECT * FROM auction_bids
          WHERE lot_id = ? AND status = 'won'
          ORDER BY amount DESC, id DESC LIMIT 1`,
      )
      .get(lot.id),
  );

  if (!bid) {
    // A settling row with no winner means the crash landed before the bid was
    // marked; fall back to the held bid.
    const held = topBid(lot.id);

    if (!held) {
      db()
        .prepare(
          "UPDATE auction_lots SET status = 'unsold', close_reason = 'no-bids', updated_at = ? WHERE id = ?",
        )
        .run(now, lot.id);
      return { ok: true, outcome: 'unsold', lot: lotById(lot.guildId, lot.id) };
    }

    db()
      .prepare("UPDATE auction_bids SET status = 'won', updated_at = ? WHERE id = ?")
      .run(now, held.id);
    db()
      .prepare('UPDATE auction_lots SET winner_id = ?, winning_bid = ? WHERE id = ?')
      .run(held.userId, held.amount, lot.id);

    return finishSettlement(lotById(lot.guildId, lot.id), { client, now });
  }

  const winnerId = lot.winnerId ?? bid.userId;

  if (!lot.winnerId || lot.winningBid === null) {
    db()
      .prepare('UPDATE auction_lots SET winner_id = ?, winning_bid = ?, updated_at = ? WHERE id = ?')
      .run(winnerId, bid.amount, now, lot.id);
  }

  if (ownsLotItem(lot, winnerId)) {
    refundBid(bid, { reason: 'owned', now });
    db()
      .prepare(
        "UPDATE auction_lots SET status = 'refunded', close_reason = 'owned', updated_at = ? WHERE id = ?",
      )
      .run(now, lot.id);

    return {
      ok: true,
      outcome: 'refunded',
      reason: 'owned',
      lot: lotById(lot.guildId, lot.id),
      winnerId,
      amount: bid.amount,
    };
  }

  let delivery;

  try {
    delivery = deliverLot(lot, bid);
  } catch (error) {
    logger.error(`Auction #${lot.id} delivery failed`, error);
    delivery = { error: 'delivery' };
  }

  if (delivery.error) {
    refundBid(bid, { reason: delivery.error, now });
    db()
      .prepare(
        "UPDATE auction_lots SET status = 'failed', close_reason = 'delivery', updated_at = ? WHERE id = ?",
      )
      .run(now, lot.id);

    return {
      ok: true,
      outcome: 'failed',
      reason: delivery.error,
      lot: lotById(lot.guildId, lot.id),
      winnerId,
      amount: bid.amount,
    };
  }

  db()
    .prepare(
      `UPDATE auction_lots
          SET status = 'sold', purchase_id = ?, delivered_at = ?, close_reason = 'sold', updated_at = ?
        WHERE id = ?`,
    )
    .run(delivery.purchaseId ?? null, delivery.awaiting ? null : now, now, lot.id);

  if (delivery.rentalRetired && client) {
    await syncRentalRole(client, lot.guildId, winnerId).catch((error) =>
      logger.warn(`Could not sync the rental role after auction #${lot.id}: ${error.message}`),
    );
  }

  return {
    ok: true,
    outcome: delivery.awaiting ? 'awaiting' : 'sold',
    lot: lotById(lot.guildId, lot.id),
    winnerId,
    amount: bid.amount,
    awaiting: Boolean(delivery.awaiting),
  };
}

/**
 * Closes a lot. `force` ends it early (staff `/auction close`); otherwise the
 * clock must be up. Returns one outcome per call, and doing it twice is safe.
 */
export async function settleLot(lotId, { client = null, now = Date.now(), force = false } = {}) {
  const lot = rowToLot(
    db().prepare('SELECT * FROM auction_lots WHERE id = ?').get(Number(lotId) || 0),
  );

  if (!lot) return { ok: false, reason: 'unknown' };
  if (lot.status === 'settling') return finishSettlement(lot, { client, now });
  if (lot.status !== 'live') return { ok: false, reason: 'not-live', lot };
  if (!force && now < lot.endsAt) return { ok: false, reason: 'early', lot };

  const locked = db()
    .prepare(
      `UPDATE auction_lots SET status = 'settling', sold_at = ?, updated_at = ?
        WHERE id = ? AND status = 'live'`,
    )
    .run(now, now, lot.id);

  if (Number(locked.changes) !== 1) {
    const current = lotById(lot.guildId, lot.id);

    if (current?.status === 'settling') return finishSettlement(current, { client, now });

    return { ok: false, reason: 'raced', lot: current };
  }

  const top = topBid(lot.id);

  if (!top) {
    db()
      .prepare(
        "UPDATE auction_lots SET status = 'unsold', close_reason = 'no-bids', updated_at = ? WHERE id = ?",
      )
      .run(now, lot.id);

    return { ok: true, outcome: 'unsold', lot: lotById(lot.guildId, lot.id) };
  }

  if (lot.reservePrice !== null && top.amount < lot.reservePrice) {
    refundBid(top, { reason: 'reserve', now });
    db()
      .prepare(
        "UPDATE auction_lots SET status = 'unsold', close_reason = 'reserve', updated_at = ? WHERE id = ?",
      )
      .run(now, lot.id);

    return {
      ok: true,
      outcome: 'unsold',
      reason: 'reserve',
      lot: lotById(lot.guildId, lot.id),
      winnerId: top.userId,
      amount: top.amount,
    };
  }

  db()
    .prepare(
      "UPDATE auction_bids SET status = 'won', updated_at = ? WHERE id = ? AND status = 'held'",
    )
    .run(now, top.id);
  db()
    .prepare('UPDATE auction_lots SET winner_id = ?, winning_bid = ?, updated_at = ? WHERE id = ?')
    .run(top.userId, top.amount, now, lot.id);

  return finishSettlement(lotById(lot.guildId, lot.id), { client, now });
}

/** Cancels a live lot and returns the held bid. */
export function cancelLot(guildId, lotId, { now = Date.now() } = {}) {
  const lot = lotById(guildId, lotId);

  if (!lot) return { ok: false, reason: 'unknown' };
  if (lot.status !== 'live') return { ok: false, reason: 'not-live', lot };

  const locked = db()
    .prepare(
      `UPDATE auction_lots SET status = 'cancelled', close_reason = 'cancelled', updated_at = ?
        WHERE guild_id = ? AND id = ? AND status = 'live'`,
    )
    .run(now, String(guildId), lot.id);

  if (Number(locked.changes) !== 1) return { ok: false, reason: 'raced' };

  const top = topBid(lot.id);
  const refunded = top ? refundBid(top, { reason: 'cancelled', now }) : 0;

  return { ok: true, lot: lotById(guildId, lot.id), refunded, bidderId: top?.userId ?? null };
}

/** Staff confirms a custom lot was handed over. */
export function markDelivered(guildId, lotId, { now = Date.now() } = {}) {
  const lot = lotById(guildId, lotId);

  if (!lot) return { ok: false, reason: 'unknown' };
  if (lot.status !== 'sold') return { ok: false, reason: 'not-sold', lot };
  if (lot.deliveredAt) return { ok: true, lot };

  db()
    .prepare('UPDATE auction_lots SET delivered_at = ?, updated_at = ? WHERE id = ?')
    .run(now, now, lot.id);

  return { ok: true, lot: lotById(guildId, lot.id) };
}

/** Returns a sold lot that could not be delivered. */
export function refundSoldLot(guildId, lotId, { now = Date.now() } = {}) {
  const lot = lotById(guildId, lotId);

  if (!lot) return { ok: false, reason: 'unknown' };
  if (lot.status !== 'sold') {
    return { ok: false, reason: 'not-sold', lot };
  }
  if (lot.deliveredAt) return { ok: false, reason: 'delivered', lot };

  const bid = rowToBid(
    db()
      .prepare(
        `SELECT * FROM auction_bids
          WHERE lot_id = ? AND user_id = ? AND status = 'won'
          ORDER BY id DESC LIMIT 1`,
      )
      .get(lot.id, lot.winnerId),
  );

  const refunded = bid ? refundBid(bid, { reason: 'staff-refund', now }) : 0;

  db()
    .prepare(
      "UPDATE auction_lots SET status = 'refunded', close_reason = 'staff-refund', updated_at = ? WHERE id = ?",
    )
    .run(now, lot.id);

  return { ok: true, lot: lotById(guildId, lot.id), refunded, winnerId: lot.winnerId };
}

/** Lots whose clock ran out; used by the 30-second scheduler. */
export function dueLots(now = Date.now()) {
  return db()
    .prepare(
      `SELECT id, guild_id FROM auction_lots
        WHERE status = 'live' AND ends_at <= ?
        ORDER BY ends_at ASC`,
    )
    .all(now);
}

/** A settlement that was interrupted by a restart. */
export function unfinishedLots() {
  return db()
    .prepare("SELECT id, guild_id FROM auction_lots WHERE status = 'settling'")
    .all();
}

export function recentLots(guildId, limit = 10) {
  return db()
    .prepare(
      `SELECT * FROM auction_lots
        WHERE guild_id = ?
        ORDER BY id DESC LIMIT ?`,
    )
    .all(String(guildId), Math.max(1, Math.trunc(Number(limit) || 10)))
    .map(rowToLot);
}

export function soldHistory(guildId, limit = 10) {
  return db()
    .prepare(
      `SELECT * FROM auction_lots
        WHERE guild_id = ? AND status = 'sold' AND winner_id IS NOT NULL
        ORDER BY sold_at DESC, id DESC LIMIT ?`,
    )
    .all(String(guildId), Math.max(1, Math.trunc(Number(limit) || 10)))
    .map(rowToLot);
}

export function lotsAwaitingDelivery(guildId, limit = 10) {
  return db()
    .prepare(
      `SELECT * FROM auction_lots
        WHERE guild_id = ? AND status = 'sold' AND delivered_at IS NULL
        ORDER BY id DESC LIMIT ?`,
    )
    .all(String(guildId), Math.max(1, Math.trunc(Number(limit) || 10)))
    .map(rowToLot);
}

/* ── Embed / Activity shapes ──────────────────────────────────────────────── */

export function publicArtUrl(relative) {
  const path = String(relative ?? '');
  const base = config.activity?.publicUrl;

  if (!path || !base) return null;

  return `${String(base).replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

/** The art to show for a lot, if the catalogue has one. */
export function lotArt(lot) {
  if (!lot) return null;
  if (lot.imageUrl) return lot.imageUrl;

  if (lot.lotType === 'character' && lot.characterId) {
    const character = characterById(lot.characterId);

    if (character) return characterArtUrl(character.id);
  }

  if (lot.lotType === 'catalog') {
    const item = baseStoreItem(lot.itemKey);

    if (item?.type === 'background') {
      const id = item.backgroundId ?? backgroundIdFromKey(item.key);

      if (id) return backgroundArtUrl(id);
    }
  }

  return null;
}

export function lotEmbed(lot) {
  const top = lot ? topBid(lot.id) : null;
  const count = lot ? bidCount(lot.id) : 0;
  const art = lot ? lotArt(lot) : null;
  const fields = [
    {
      name: 'أعلى مزايدة',
      value: top ? `${formatNumber(top.amount)} عملة — <@${top.userId}>` : 'ما فيه مزايدة بعد',
      inline: true,
    },
    { name: 'المزايدات', value: String(count), inline: true },
    { name: 'ينتهي', value: `<t:${Math.floor(lot.endsAt / 1000)}:R>`, inline: true },
  ];

  const lines = [
    lot.description,
    lot.lotType === 'custom' ? null : `النوع: ${LOT_TYPE_LABELS[lot.lotType] ?? lot.lotType}`,
    `أقل مزايدة: **${formatNumber(top ? top.amount + 1 : lot.startPrice)}** عملة.`,
    lot.lotType === 'custom' ? 'التسليم يدوي من الإدارة بعد المزاد.' : null,
  ].filter(Boolean);

  return embed({
    title: `🔨 مزاد · ${lot.title}`,
    description: lines.join('\n'),
    color: GOLD,
    fields,
    image: /^https?:\/\//i.test(art ?? '') ? art : publicArtUrl(art),
    footer: lot.id ? `مزاد #${lot.id}` : 'معاينة · ما اننشر بعد',
  });
}

/** The closing card, replacing the live one when a lot settles. */
export function resultEmbed(lot) {
  const art = lotArt(lot);
  const count = bidCount(lot.id);
  const ended = lot.soldAt ?? lot.updatedAt;

  const lines = {
    sold: lot.deliveredAt
      ? `فاز <@${lot.winnerId}> بـ **${formatNumber(lot.winningBid)}** عملة.`
      : `فاز <@${lot.winnerId}> بـ **${formatNumber(lot.winningBid)}** عملة.\nالتسليم يدوي من الإدارة.`,
    unsold: lot.closeReason === 'reserve'
      ? 'ما وصل السعر الاحتياطي، فانرجعت المزايدة.'
      : 'انتهى المزاد بدون مزايدات.',
    cancelled: 'انلغى المزاد وانرجعت المزايدة.',
    refunded: `انرجعت عملات الفائز <@${lot.winnerId}> لأن التسليم ما صار.`,
    failed: `تعذّر التسليم، فانرجعت عملات الفائز <@${lot.winnerId}>.`,
  }[lot.status] ?? LOT_STATUS_LABELS[lot.status] ?? lot.status;

  return embed({
    title: `🏁 مزاد · ${lot.title}`,
    description: lines,
    color: lot.status === 'sold' ? 0x57f287 : 0x99aab5,
    fields: [
      { name: 'آخر مزايدة', value: lot.winningBid ? `${formatNumber(lot.winningBid)} عملة` : '—', inline: true },
      { name: 'المزايدات', value: String(count), inline: true },
      { name: 'انتهى', value: `<t:${Math.floor(ended / 1000)}:R>`, inline: true },
    ],
    image: /^https?:\/\//i.test(art ?? '') ? art : publicArtUrl(art),
    footer: `مزاد #${lot.id}`,
  });
}

/** The shape the Activity storefront renders. */
export function auctionShape(guildId, userId) {
  const lot = liveLot(guildId);

  if (!lot) return null;

  const top = topBid(lot.id);
  const mine = heldBidFor(lot.id, userId);
  const art = lotArt(lot);

  return {
    id: lot.id,
    title: lot.title,
    description: lot.description,
    type: lot.lotType,
    typeLabel: LOT_TYPE_LABELS[lot.lotType] ?? lot.lotType,
    art,
    startPrice: lot.startPrice,
    currentBid: top?.amount ?? null,
    bidderName: top?.userName ?? null,
    topBidderId: top?.userId ?? null,
    mine: mine?.amount ?? null,
    bidCount: bidCount(lot.id),
    minNext: top ? top.amount + 1 : lot.startPrice,
    endsAt: lot.endsAt,
    extended: lot.extendedMs > 0,
    custom: lot.lotType === 'custom',
  };
}

/* ── Discord message upkeep ───────────────────────────────────────────────── */

export async function resolveChannel(client, channelId) {
  if (!client || !channelId) return null;

  const cached = client.channels?.cache?.get(String(channelId));
  if (cached) return cached;

  return client.channels.fetch(String(channelId)).catch(() => null);
}

/** Re-renders the pinned lot message with the current bid and clock. */
export async function refreshLotMessage(client, lotId) {
  const lot = rowToLot(
    db().prepare('SELECT * FROM auction_lots WHERE id = ?').get(Number(lotId) || 0),
  );

  if (!lot?.messageId) return;

  const channel = await resolveChannel(client, lot.channelId ?? auctionChannelId(lot.guildId));

  if (!channel?.isTextBased?.()) return;

  const message = await channel.messages.fetch(lot.messageId).catch(() => null);

  if (!message) return;

  const card = lot.status === 'live' ? lotEmbed(lot) : resultEmbed(lot);

  await message.edit({ embeds: [card] }).catch((error) =>
    logger.warn(`Could not refresh auction #${lot.id}: ${error.message}`),
  );
}

/**
 * The public one-liner posted in the bid channel when a bid is escrowed. Both
 * the Activity and a typed number in the channel leave the same lasting record.
 */
export function bidAnnouncement({ userId, amount, lot, source = 'activity' }) {
  const via = source === 'channel' ? ' (من قناة المزاد)' : ' (من متجر الأكتفتي)';

  return `🔨 <@${userId}> زايد **${formatNumber(amount)}** عملة على **${lot.title}**${via}.`;
}

/** Posts a one-line announcement in the auction channel, if one is set. */
export async function announce(client, guildId, content) {
  const channelId = auctionChannelId(guildId);

  if (!channelId) return;

  const channel = await resolveChannel(client, channelId);

  if (!channel?.isTextBased?.()) return;

  await channel
    .send({ content, allowedMentions: { parse: [] } })
    .catch((error) => logger.warn(`Could not announce the auction in ${guildId}: ${error.message}`));
}

/* ── Reminders ────────────────────────────────────────────────────────────── */

export const REMINDER_STAGES = [
  { key: '1h', ms: 60 * 60 * 1000, text: 'باقي ساعة على نهاية المزاد' },
  { key: '10m', ms: 10 * 60 * 1000, text: 'باقي 10 دقائق على نهاية المزاد' },
];

/**
 * Sends the one-hour and ten-minute notices once. Only lots with a live bid are
 * announced; an empty lot is not worth a ping.
 */
export async function sendReminders(client, now = Date.now()) {
  const rows = db()
    .prepare(
      `SELECT * FROM auction_lots
        WHERE status = 'live' AND ends_at > ? AND ends_at - ? <= ?
        ORDER BY ends_at ASC`,
    )
    .all(now, now, REMINDER_STAGES[0].ms);

  for (const row of rows) {
    const lot = rowToLot(row);
    const top = topBid(lot.id);

    if (!top) continue;

    const remaining = lot.endsAt - now;
    const stage = remaining <= REMINDER_STAGES[1].ms ? REMINDER_STAGES[1] : REMINDER_STAGES[0];

    if (lot.reminders[stage.key]) continue;

    const channelId = lot.channelId ?? auctionChannelId(lot.guildId);
    const channel = await resolveChannel(client, channelId);

    if (channel?.isTextBased?.()) {
      const extended = lot.extendedMs > 0 ? '\n⏱️ المزاد انمدّد بسبب مزايدة قريبة من النهاية.' : '';

      await channel
        .send({
          content:
            `⏳ **${stage.text}**\n` +
            `**${lot.title}** — أعلى مزايدة **${formatNumber(top.amount)}** عملة ` +
            `من <@${top.userId}>.${extended}`,
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    }

    const reminders = { ...lot.reminders, [stage.key]: now };

    db()
      .prepare('UPDATE auction_lots SET reminders = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(reminders), now, lot.id);
  }
}
