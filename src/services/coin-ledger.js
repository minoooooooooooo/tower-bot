import { getDb } from '../lib/db.js';

/**
 * The coin ledger. Every signed balance movement writes one row in the same
 * transaction as the `profiles.coins` update, including the balance after it, so
 * `/coin-log` can show history without replaying the database.
 */

export const COIN_PAGE_SIZE = 8;

export const COIN_TYPE_LABELS = {
  earn: 'مكافأة مستوى',
  backfill: 'رصيد افتتاحي',
  transfer_in: 'تحويل داخل',
  transfer_out: 'تحويل خارج',
  transfer_fee: 'رسوم تحويل',
  purchase: 'شراء',
  purchase_hold: 'حجز شراء شخصية',
  purchase_release: 'استرجاع حجز شخصية',
  refund: 'استرجاع',
  auction_hold: 'حجز مزاد',
  auction_release: 'استرجاع حجز',
  admin_add: 'إضافة مشرف',
  admin_remove: 'خصم مشرف',
  adjust: 'تعديل',
  daily: 'مكافأة يومية',
  activity: 'دخل النشاط',
  weekly_top: 'جائزة الأسبوع',
  mission: 'مهمة أسبوعية',
  birthday: 'هدية عيد ميلاد',
  behavior: 'سلوك حسن',
  event: 'جائزة فعالية',
  lottery: 'جائزة اليانصيب',
  quiz_reward: 'مكافأة الكويز',
  quiz_penalty: 'خصم الكويز',
  graveyard_revive: 'إحياء من المقبرة',
  debt_repay: 'سداد دين',
};

/** Every income type besides level rewards (see services/earnings.js). */
export const INCOME_TYPES = ['earn', 'daily', 'activity', 'weekly_top', 'mission', 'birthday', 'behavior', 'event', 'lottery', 'quiz_reward'];

export const COIN_FILTERS = [
  'all',
  'earn',
  'transfer',
  'purchase',
  'auction',
  'refund',
  'admin',
  'backfill',
];

export const COIN_FILTER_LABELS = {
  all: 'كل الحركة',
  earn: 'المكافآت والدخل',
  transfer: 'التحويلات',
  purchase: 'المشتريات',
  auction: 'المزاد',
  refund: 'الاسترجاعات',
  admin: 'تعديلات المشرفين',
  backfill: 'الأرصدة الافتتاحية',
};

function filterTypes(filter) {
  switch (String(filter ?? 'all').toLowerCase()) {
    case 'earn':
      return INCOME_TYPES;
    case 'transfer':
      return ['transfer_in', 'transfer_out', 'transfer_fee'];
    case 'purchase':
      return ['purchase', 'purchase_hold', 'purchase_release'];
    case 'auction':
      return ['auction_hold', 'auction_release'];
    case 'refund':
      return ['refund'];
    case 'admin':
      return ['admin_add', 'admin_remove', 'adjust'];
    case 'backfill':
    case 'opening':
      return ['backfill'];
    default:
      return null;
  }
}

/** Hand-written adjustments; only these can be removed from the log. */
const ADMIN_TYPES = ['admin_add', 'admin_remove', 'adjust'];

function mapRow(row) {
  let detail = null;

  if (row.detail) {
    try {
      detail = JSON.parse(row.detail);
    } catch {
      detail = null;
    }
  }

  return { ...row, detail };
}

function whereFor(guildId, userId, filter) {
  const clauses = ['guild_id = ?'];
  const args = [guildId];

  if (userId) {
    clauses.push('user_id = ?');
    args.push(userId);
  }

  const types = filterTypes(filter);

  if (types) {
    clauses.push(`type IN (${types.map(() => '?').join(', ')})`);
    args.push(...types);
  }

  return { where: clauses.join(' AND '), args };
}

/**
 * Low-level insert. The caller owns the surrounding transaction, so a purchase
 * or transfer cannot commit without its ledger row (or fail without rolling
 * back the coins too).
 */
export function recordCoinTransaction({
  guildId,
  userId,
  amount,
  balanceAfter,
  type = 'adjust',
  actorId = null,
  detail = null,
  createdAt = null,
}) {
  const value = Math.trunc(Number(amount) || 0);

  if (!value) return null;

  let kind = String(type || 'adjust');
  if (kind === 'admin') kind = value > 0 ? 'admin_add' : 'admin_remove';

  const info = getDb()
    .prepare(
      `INSERT INTO coin_transactions
         (guild_id, user_id, amount, balance_after, type, actor_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      guildId,
      userId,
      value,
      Math.max(0, Math.trunc(Number(balanceAfter) || 0)),
      kind,
      actorId ?? null,
      detail === null || detail === undefined ? null : JSON.stringify(detail),
      Number(createdAt) || Date.now(),
    );

  return Number(info.lastInsertRowid);
}

/**
 * Gives a member with no ledger rows a starting point at their current balance.
 * The existing history predates the ledger, so this is marked as an opening
 * balance rather than invented income.
 */
export function ensureOpeningBalance(guildId, userId, balance) {
  const coins = Math.max(0, Math.trunc(Number(balance) || 0));

  if (coins <= 0) return null;

  const row = getDb()
    .prepare(
      'SELECT COUNT(*) AS count FROM coin_transactions WHERE guild_id = ? AND user_id = ?',
    )
    .get(guildId, userId);

  if (Number(row?.count) > 0) return null;

  return recordCoinTransaction({
    guildId,
    userId,
    amount: coins,
    balanceAfter: coins,
    type: 'backfill',
    detail: { source: 'ledger started' },
  });
}

export function coinHistory(guildId, userId, { filter = 'all', limit = COIN_PAGE_SIZE, offset = 0 } = {}) {
  return queryHistory(guildId, userId, { filter, limit, offset });
}

/** The same history for every member in the guild (Manage Server only). */
export function guildCoinHistory(guildId, { filter = 'all', limit = COIN_PAGE_SIZE, offset = 0 } = {}) {
  return queryHistory(guildId, null, { filter, limit, offset });
}

function queryHistory(guildId, userId, { filter = 'all', limit = COIN_PAGE_SIZE, offset = 0 } = {}) {
  const { where, args } = whereFor(guildId, userId, filter);
  const rows = getDb()
    .prepare(
      `SELECT id, user_id, amount, balance_after, type, actor_id, detail, created_at
         FROM coin_transactions
        WHERE ${where}
        ORDER BY id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...args, Math.max(1, Math.trunc(limit)), Math.max(0, Math.trunc(offset)));

  return rows.map(mapRow);
}

/** Hand-written adjustments, newest first, optionally for one member. */
export function adminTransactions(guildId, { userId = null, limit = 15, offset = 0 } = {}) {
  const clauses = [`guild_id = ?`, `type IN (${ADMIN_TYPES.map(() => '?').join(', ')})`];
  const args = [guildId, ...ADMIN_TYPES];

  if (userId) {
    clauses.push('user_id = ?');
    args.push(userId);
  }

  const rows = getDb()
    .prepare(
      `SELECT id, user_id, amount, balance_after, type, actor_id, detail, created_at
         FROM coin_transactions
        WHERE ${clauses.join(' AND ')}
        ORDER BY id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...args, Math.max(1, Math.trunc(limit)), Math.max(0, Math.trunc(offset)));

  return rows.map(mapRow);
}

export function countAdminTransactions(guildId, { userId = null } = {}) {
  const clauses = [`guild_id = ?`, `type IN (${ADMIN_TYPES.map(() => '?').join(', ')})`];
  const args = [guildId, ...ADMIN_TYPES];

  if (userId) {
    clauses.push('user_id = ?');
    args.push(userId);
  }

  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count
         FROM coin_transactions
        WHERE ${clauses.join(' AND ')}`,
    )
    .get(...args);

  return Number(row?.count) || 0;
}

export function coinTransaction(guildId, id) {
  const row = getDb()
    .prepare(
      `SELECT id, user_id, amount, balance_after, type, actor_id, detail, created_at
         FROM coin_transactions
        WHERE guild_id = ? AND id = ?`,
    )
    .get(guildId, Math.trunc(Number(id) || 0));

  return row ? mapRow(row) : null;
}

/**
 * Removes one hand-written adjustment. The current balance is left alone: this
 * deletes history, not coins. Later rows for the same member are re-based by
 * the removed amount so their "balance after" still follows.
 */
export function removeAdminTransaction(guildId, id) {
  const numeric = Math.trunc(Number(id) || 0);

  if (numeric <= 0) return { ok: false, reason: 'id' };

  const db = getDb();
  const row = coinTransaction(guildId, numeric);

  if (!row) return { ok: false, reason: 'missing' };
  if (!ADMIN_TYPES.includes(String(row.type))) return { ok: false, reason: 'type', row };

  db.exec('BEGIN');

  try {
    db.prepare('DELETE FROM coin_transactions WHERE guild_id = ? AND id = ?').run(guildId, numeric);
    db.prepare(
      `UPDATE coin_transactions
          SET balance_after = MAX(0, balance_after - ?)
        WHERE guild_id = ? AND user_id = ? AND id > ?`,
    ).run(Math.trunc(Number(row.amount) || 0), guildId, row.user_id, numeric);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return { ok: true, row };
}

export function coinTotals(guildId, userId, { filter = 'all' } = {}) {
  return queryTotals(guildId, userId, filter);
}

/* ── Spending ─────────────────────────────────────────────────────────────── */

/**
 * The types that take coins *out* of a member's balance. Admin deductions and
 * negative adjustments are deliberately absent: they are corrections, not
 * spending, and counting them would make a penalized member look like a big
 * spender.
 */
export const SPEND_TYPES = ['purchase', 'transfer_out', 'transfer_fee', 'auction_hold'];

/** Money that came back, so a refunded purchase does not count as spending. */
const RETURN_TYPES = ['refund', 'auction_release'];

function sinceClause(clauses, args, since) {
  if (since === null || since === undefined) return;

  clauses.push('created_at >= ?');
  args.push(Math.trunc(Number(since) || 0));
}

/**
 * One row per relevant type. The command turns these signed sums into the
 * summary: gross outflow per category, returns, and the net that really left.
 */
export function spendingTotals(guildId, userId, { since = null } = {}) {
  const clauses = ['guild_id = ?', 'user_id = ?'];
  const args = [guildId, userId];

  sinceClause(clauses, args, since);

  const types = [...SPEND_TYPES, ...RETURN_TYPES, 'admin_remove', 'adjust'];
  clauses.push(`type IN (${types.map(() => '?').join(', ')})`);
  args.push(...types);

  const rows = getDb()
    .prepare(
      `SELECT type, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total,
              COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0) AS cut
         FROM coin_transactions
        WHERE ${clauses.join(' AND ')}
        GROUP BY type`,
    )
    .all(...args);

  const sums = new Map(rows.map((row) => [row.type, row]));

  const totalOf = (type) => {
    const row = sums.get(type);
    return {
      count: Number(row?.count) || 0,
      total: Number(row?.total) || 0,
      cut: Number(row?.cut) || 0,
    };
  };

  const purchases = -totalOf('purchase').total;
  // The burned transfer fee is part of what sending cost the member.
  const transfers = -totalOf('transfer_out').total - totalOf('transfer_fee').total;
  const holds = -totalOf('auction_hold').total;
  const releases = totalOf('auction_release').total;
  const refunds = totalOf('refund').total;
  const adminRow = totalOf('admin_remove');
  const adjustRow = totalOf('adjust');
  // A positive adjustment is a staff credit, so only the negative rows count as
  // a cut. The grouped sum alone would let a credit hide a deduction.
  const adminCut = adminRow.cut + adjustRow.cut;

  const countClauses = [
    'guild_id = ?',
    'user_id = ?',
    'amount < 0',
    `type IN (${SPEND_TYPES.map(() => '?').join(', ')})`,
  ];
  const countArgs = [guildId, userId, ...SPEND_TYPES];

  sinceClause(countClauses, countArgs, since);

  const countRow = getDb()
    .prepare(`SELECT COUNT(*) AS count FROM coin_transactions WHERE ${countClauses.join(' AND ')}`)
    .get(...countArgs);

  return {
    purchases,
    transfers,
    holds,
    releases,
    refunds,
    auctionNet: holds - releases,
    returned: refunds + releases,
    adminCut: Math.max(0, adminCut),
    net: purchases + transfers + holds - refunds - releases,
    count: Number(countRow?.count) || 0,
  };
}

/** The spend log itself: negative rows only, newest first. */
export function spendingHistory(
  guildId,
  userId,
  { since = null, limit = COIN_PAGE_SIZE, offset = 0 } = {},
) {
  const clauses = [
    'guild_id = ?',
    'user_id = ?',
    'amount < 0',
    `type IN (${SPEND_TYPES.map(() => '?').join(', ')})`,
  ];
  const args = [guildId, userId, ...SPEND_TYPES];

  sinceClause(clauses, args, since);

  const rows = getDb()
    .prepare(
      `SELECT id, user_id, amount, balance_after, type, actor_id, detail, created_at
         FROM coin_transactions
        WHERE ${clauses.join(' AND ')}
        ORDER BY id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...args, Math.max(1, Math.trunc(limit)), Math.max(0, Math.trunc(offset)));

  return rows.map(mapRow);
}

/** Guild-wide totals, including the number of distinct members with rows. */
export function guildCoinTotals(guildId, { filter = 'all' } = {}) {
  return queryTotals(guildId, null, filter);
}

function queryTotals(guildId, userId, filter) {
  const { where, args } = whereFor(guildId, userId, filter);
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count,
              COUNT(DISTINCT user_id) AS members,
              COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS earned,
              COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0) AS spent
         FROM coin_transactions
        WHERE ${where}`,
    )
    .get(...args);

  return {
    count: Number(row?.count) || 0,
    members: Number(row?.members) || 0,
    earned: Number(row?.earned) || 0,
    spent: Number(row?.spent) || 0,
  };
}
