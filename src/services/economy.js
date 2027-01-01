import { config } from '../config.js';
import { getDb } from '../lib/db.js';
import { arabicMonthName, isValidTimeZone, zonedDate, zonedMidnightUnix } from '../lib/dates.js';

/** Income a member earns by taking part (not staff grants or the opening balance). */
const INCOME_TYPES = ['earn', 'daily', 'activity', 'weekly_top', 'mission', 'birthday', 'behavior', 'event', 'lottery', 'quiz_reward'];

/**
 * The coin economy's numbers, and where its two public surfaces post.
 *
 * Everything here reads `coin_transactions` and `profiles`, which already exist:
 * Phase 0 of the economy plan is measurement, so no new ledger is introduced.
 * "Minted" is every coin created (level rewards, the one-time opening balance,
 * staff additions); "burned" is every coin destroyed (purchases, transfer fees,
 * staff removals, minus refunds, because a refund un-burns a purchase).
 */

export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;

export const DEFAULT_PERIOD = '30d';
export const PERIODS = ['day', 'week', '30d', 'month', 'all'];

export const PERIOD_LABELS = {
  day: 'آخر يوم',
  week: 'آخر أسبوع',
  '30d': 'آخر 30 يومًا',
  month: 'الشهر الماضي',
  all: 'كل الفترات',
};

const EMPTY_SETTINGS = {
  logChannelId: null,
  reportChannelId: null,
  lastReportMonth: null,
  autoReportEnabled: true,
};

/**
 * The guild's own time zone, so "last month" starts and ends at local midnight.
 * Read straight from `guild_settings` instead of the birthday store: this
 * module must stay importable from the ledger hooks without a cycle.
 */
export function economyTimeZone(guildId) {
  try {
    const row = getDb()
      .prepare('SELECT timezone FROM guild_settings WHERE guild_id = ?')
      .get(guildId);

    const zone = row?.timezone;

    return zone && isValidTimeZone(zone) ? zone : config.timezone;
  } catch {
    return config.timezone;
  }
}

/* ── Settings ────────────────────────────────────────────────────────────── */

function ensureSettingsRow(guildId, now = Date.now()) {
  getDb()
    .prepare(
      `INSERT INTO economy_settings (guild_id, updated_at)
       VALUES (?, ?)
       ON CONFLICT (guild_id) DO NOTHING`,
    )
    .run(guildId, now);
}

export function getEconomySettings(guildId) {
  const row = getDb()
    .prepare(
      `SELECT log_channel_id, report_channel_id, last_report_month, auto_report_enabled
         FROM economy_settings
        WHERE guild_id = ?`,
    )
    .get(guildId);

  if (!row) return { ...EMPTY_SETTINGS };

  return {
    logChannelId: row.log_channel_id ?? null,
    reportChannelId: row.report_channel_id ?? null,
    lastReportMonth: row.last_report_month ?? null,
    autoReportEnabled: row.auto_report_enabled === null || row.auto_report_enabled === undefined
      ? true
      : Boolean(row.auto_report_enabled),
  };
}

/** Turns the automatic monthly report on or off (`/economy auto`). */
export function setAutoReport(guildId, enabled) {
  const now = Date.now();

  ensureSettingsRow(guildId, now);

  getDb()
    .prepare('UPDATE economy_settings SET auto_report_enabled = ?, updated_at = ? WHERE guild_id = ?')
    .run(enabled ? 1 : 0, now, guildId);

  return getEconomySettings(guildId);
}

/** Sets the public log (`log`) or the monthly report (`report`) channel. */
export function setEconomyChannel(guildId, kind, channelId) {
  const column = kind === 'report' ? 'report_channel_id' : 'log_channel_id';
  const now = Date.now();

  ensureSettingsRow(guildId, now);

  getDb()
    .prepare(`UPDATE economy_settings SET ${column} = ?, updated_at = ? WHERE guild_id = ?`)
    .run(channelId ?? null, now, guildId);

  return getEconomySettings(guildId);
}

/** Records the local month already published, so the scheduler never repeats it. */
export function markReportPosted(guildId, monthKey) {
  const now = Date.now();

  ensureSettingsRow(guildId, now);

  getDb()
    .prepare(
      'UPDATE economy_settings SET last_report_month = ?, updated_at = ? WHERE guild_id = ?',
    )
    .run(monthKey, now, guildId);
}

/** Guilds with an enabled automatic monthly report, for the scheduler. */
export function reportGuilds() {
  return getDb()
    .prepare(
      `SELECT guild_id, report_channel_id, last_report_month
         FROM economy_settings
        WHERE report_channel_id IS NOT NULL
          AND COALESCE(auto_report_enabled, 1) = 1`,
    )
    .all()
    .map((row) => ({
      guildId: row.guild_id,
      reportChannelId: row.report_channel_id,
      lastReportMonth: row.last_report_month ?? null,
    }));
}

/* ── Periods ─────────────────────────────────────────────────────────────── */

/**
 * The calendar month before `date`, in the guild's zone. Returns the local
 * month key and the two half-open boundaries (in ms).
 */
export function previousMonth(date = new Date(), timeZone = config.timezone) {
  const { year, month } = zonedDate(date, timeZone);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;

  return {
    year: prevYear,
    month: prevMonth,
    key: `${prevYear}-${String(prevMonth).padStart(2, '0')}`,
    since: zonedMidnightUnix(prevYear, prevMonth, 1, timeZone) * 1000,
    until: zonedMidnightUnix(year, month, 1, timeZone) * 1000,
    label: `${arabicMonthName(prevMonth)} ${prevYear}`,
  };
}

/**
 * `day`, `week`, `30d` (rolling), `month` (the calendar month that just ended,
 * which is what the automatic monthly report covers) or `all` (from the start).
 */
export function resolvePeriod(period = DEFAULT_PERIOD, { now = Date.now(), timeZone = config.timezone } = {}) {
  const key = String(period ?? '').toLowerCase();

  if (key === 'month') {
    return { ...previousMonth(new Date(now), timeZone), period: 'month' };
  }

  if (key === 'all') {
    return { key: null, since: 0, until: now, label: PERIOD_LABELS.all, period: 'all' };
  }

  if (key === 'day' || key === 'week') {
    const span = key === 'day' ? DAY_MS : WEEK_MS;

    return {
      key: null,
      since: now - span,
      until: now,
      label: PERIOD_LABELS[key],
      period: key,
    };
  }

  return {
    key: null,
    since: now - 30 * DAY_MS,
    until: now,
    label: PERIOD_LABELS['30d'],
    period: '30d',
  };
}

/* ── Numbers ─────────────────────────────────────────────────────────────── */

export function medianOf(values) {
  const list = values
    .map((value) => Number(value) || 0)
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);

  if (list.length === 0) return 0;

  const middle = Math.floor(list.length / 2);

  return list.length % 2 === 1 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
}

function share(value, total) {
  return total > 0 ? value / total : null;
}

function periodNotes({ minted, burned, burnRatio, refunded, grossBurned, auctionHolds, top10Share, median, holders, earners, medianWeekly }) {
  const notes = [];

  if (minted > 0 && burnRatio !== null && burnRatio < 0.7) {
    notes.push('الحرق أقل من 70% من المطبوع — المصارف أضعف من المصادر.');
  }

  if (top10Share !== null && top10Share > 0.5) {
    notes.push('أغنى 10% يملكون أكثر من نصف العملة المتداولة.');
  }

  if (earners === 0) {
    notes.push('ما فيه مكافآت مستويات في المدة، فالدخل صفر.');
  } else if (medianWeekly < 1) {
    notes.push('دخل الأسبوع الوسيط أقل من عملة وحدة.');
  }

  if (holders > 0 && median < 1) {
    notes.push('نصف الأعضاء اللي عندهم رصيد أقرب للصفر.');
  }

  if (refunded > 0 && grossBurned > 0) {
    notes.push('الاسترجاعات شالت جزء من الحرق.');
  }

  if (auctionHolds > 0) {
    notes.push(
      `المزاد سحب **${Number(auctionHolds).toLocaleString('en-US')}** عملة كحجوزات، ` +
        'وترجع كاملة إذا انزايد على صاحبها.',
    );
  }

  return notes;
}

/**
 * The same numbers for every surface, one metric per line with the label
 * first. Discord lays inline fields out left-to-right even in Arabic, so a
 * three-column grid of label/number pairs scrambles the reading order; stacked
 * lines never do.
 */
export function snapshotFields(snapshot, { notes = true } = {}) {
  const line = (label, value) => `${label} **${value}**`;
  const percent = (value) =>
    value === null || value === undefined || !Number.isFinite(Number(value))
      ? '—'
      : `${Math.round(Number(value) * 100)}%`;
  const decimal = (value) =>
    (Number(value) || 0).toLocaleString('en-US', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  const count = (value) => (Number(value) || 0).toLocaleString('en-US');

  const fields = [
    {
      name: '🪙 العرض',
      value: [
        line('المتداول', count(snapshot.circulating)),
        line('أعضاء عندهم رصيد', count(snapshot.holders)),
        line('الوسيط', count(snapshot.median)),
      ].join('\n'),
    },
    {
      name: '🔁 الحركة',
      value: [
        line('المطبوع', count(snapshot.minted)),
        line('المحروق', count(snapshot.burned)),
        line('خصم ممنوح (مو محروق)', count(snapshot.discountGranted)),
        line('نسبة الحرق', percent(snapshot.burnRatio)),
        line('التحويلات', count(snapshot.transferVolume)),
        line('حركات التحويل', count(snapshot.transferCount)),
      ].join('\n'),
    },
    {
      name: '📊 الدخل',
      value: [
        line('دخل الأسبوع الوسيط', decimal(snapshot.medianWeekly)),
        line('مشترون', count(snapshot.buyers)),
        line('أغنى 10%', percent(snapshot.top10Share)),
      ].join('\n'),
    },
  ];

  if (notes && snapshot.notes?.length) {
    fields.push({
      name: '📝 قراءة',
      value: snapshot.notes.slice(0, 3).map((note) => `• ${note}`).join('\n'),
    });
  }

  return fields;
}

/**
 * One snapshot for one window. Every field is a plain number so the embed and
 * the card read the same object.
 */
export function economySnapshot(guildId, { since, until } = {}) {
  const db = getDb();
  const end = Number(until) || Date.now();
  const start = Number(since) || end - 30 * DAY_MS;

  const balances = db
    .prepare('SELECT coins FROM wallets WHERE coins > 0 ORDER BY coins DESC')
    .all()
    .map((row) => Number(row.coins) || 0);

  const circulating = balances.reduce((total, value) => total + value, 0);
  const holders = balances.length;
  const top10Count = holders ? Math.max(1, Math.ceil(holders * 0.1)) : 0;
  const top10Sum = balances.slice(0, top10Count).reduce((total, value) => total + value, 0);

  const rows = db
    .prepare(
      `SELECT type, COUNT(*) AS row_count, COALESCE(SUM(amount), 0) AS total
         FROM coin_transactions
        WHERE guild_id = ? AND created_at >= ? AND created_at < ?
        GROUP BY type`,
    )
    .all(guildId, start, end);

  let minted = 0;
  let grossBurned = 0;
  let refunded = 0;
  let auctionHolds = 0;
  let transferVolume = 0;
  let transferCount = 0;
  let purchases = 0;
  let transactions = 0;
  let earnedIncome = 0;
  let events = 0;
  let staff = 0;
  let opening = 0;

  for (const row of rows) {
    const total = Number(row.total) || 0;
    const count = Number(row.row_count) || 0;

    transactions += count;

    switch (row.type) {
      case 'earn':
      case 'daily':
      case 'activity':
      case 'weekly_top':
      case 'mission':
      case 'birthday':
      case 'behavior':
      case 'lottery':
      case 'quiz_reward':
        minted += total;
        earnedIncome += total;
        break;
      case 'event':
        minted += total;
        events += total;
        break;
      case 'backfill':
      case 'admin_add':
        minted += total;
        if (row.type === 'admin_add') staff += total;
        else opening += total;
        break;
      case 'purchase':
        grossBurned += -total;
        purchases += count;
        break;
      // A bid is held out of the bidder's balance the moment it is placed, so
      // it is removed from circulation exactly like a purchase until an outbid
      // or a cancellation returns it (a release is a refund).
      case 'auction_hold':
        grossBurned += -total;
        auctionHolds += -total;
        break;
      case 'auction_release':
        refunded += total;
        break;
      // A character order holds the price before delivery. It is not a final
      // purchase yet: the row becomes `purchase` on confirmation and a cancel
      // writes a matching `purchase_release`, so the two net to zero here.
      case 'purchase_hold':
        grossBurned += -total;
        break;
      case 'purchase_release':
        refunded += total;
        break;
      case 'admin_remove':
        grossBurned += -total;
        break;
      // The transfer fee goes to nobody, so it is a burn like a purchase.
      case 'transfer_fee':
        grossBurned += -total;
        break;
      case 'graveyard_revive':
      case 'debt_repay':
      case 'quiz_penalty':
        grossBurned += -total;
        break;
      case 'refund':
        refunded += total;
        break;
      case 'transfer_out':
        transferVolume += -total;
        transferCount += count;
        break;
      case 'adjust':
        if (total > 0) minted += total;
        else grossBurned += -total;
        break;
      default:
        break;
    }
  }

  const burned = Math.max(0, grossBurned - refunded);

  const income = db
    .prepare(
      `SELECT user_id, SUM(amount) AS total
         FROM coin_transactions
        WHERE guild_id = ? AND type IN (${INCOME_TYPES.map(() => '?').join(', ')})
          AND created_at >= ? AND created_at < ?
        GROUP BY user_id`,
    )
    .all(guildId, ...INCOME_TYPES, start, end);

  const weeks = Math.max(1, (end - start) / WEEK_MS);
  const weekly = income
    .map((row) => (Number(row.total) || 0) / weeks)
    .filter((value) => value > 0);

  const buyers = db
    .prepare(
      `SELECT COUNT(DISTINCT user_id) AS buyers
         FROM coin_transactions
        WHERE guild_id = ? AND type = 'purchase' AND created_at >= ? AND created_at < ?`,
    )
    .get(guildId, start, end);

  // What the rotation gave away by charging less than the list price. These
  // coins never left the member's balance, so the number is reported beside
  // "burned" rather than inside it. Refunded purchases are excluded.
  const discount = db
    .prepare(
      `SELECT COALESCE(SUM(list_price - price), 0) AS total
         FROM store_purchases
        WHERE guild_id = ? AND status = 'fulfilled' AND list_price IS NOT NULL
          AND list_price > price AND created_at >= ? AND created_at < ?`,
    )
    .get(guildId, start, end);

  const snapshot = {
    since: start,
    until: end,
    days: Math.max(1, Math.round((end - start) / DAY_MS)),
    circulating,
    holders,
    median: medianOf(balances),
    top10Count,
    top10Sum,
    top10Share: share(top10Sum, circulating),
    minted,
    burned,
    grossBurned,
    refunded,
    burnRatio: minted > 0 ? burned / minted : null,
    transferVolume,
    transferCount,
    purchases,
    auctionHolds,
    discountGranted: Number(discount?.total) || 0,
    transactions,
    income: earnedIncome,
    events,
    staff,
    opening,
    earners: weekly.length,
    medianWeekly: medianOf(weekly),
    buyers: Number(buyers?.buyers) || 0,
  };

  snapshot.notes = periodNotes(snapshot);

  return snapshot;
}
