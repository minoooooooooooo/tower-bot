import { randomUUID } from 'node:crypto';
import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { activityDay } from './activity-store.js';
import { recordCoinTransaction } from './coin-ledger.js';
import { repayCoinDebtInTransaction } from './coin-debt.js';
import { economyTimeZone, previousMonth } from './economy.js';
import { isBirthdayToday, zonedDate, zonedMidnightUnix } from '../lib/dates.js';
import { rotationPeriod } from './store-rotation.js';

/**
 * Every way a member earns coins besides levels: the daily reward and its
 * streak, activity income (messages and voice), the weekly leaderboard prize,
 * weekly missions, the birthday gift, the monthly good-behaviour bonus and
 * staff event prizes.
 *
 * Each payout is written twice: a ledger row (`coin_transactions`, typed so the
 * economy report can count it as minted income) and a claim row in
 * `economy_rewards`, keyed by member, kind and period. The claim row is what
 * makes every scheduled payout idempotent: a restart, a second tick or a
 * second click can never pay the same period twice.
 */

const logger = createLogger('earnings');

const DAY_MS = 86_400_000;

/** Ledger types created here, in the order the wallet lists them. */
export const EARN_TYPES = ['daily', 'activity', 'weekly_top', 'mission', 'birthday', 'behavior', 'event', 'lottery', 'quiz_reward'];

export const EARN_TYPE_LABELS = {
  daily: 'مكافأة يومية',
  activity: 'دخل النشاط',
  weekly_top: 'جائزة الأسبوع',
  mission: 'مهمة أسبوعية',
  birthday: 'هدية عيد ميلاد',
  behavior: 'سلوك حسن',
  event: 'جائزة فعالية',
  lottery: 'جائزة اليانصيب',
  quiz_reward: 'مكافأة الكويز',
};

/**
 * The shipped numbers. The daily reward and the activity caps start at about
 * half of the plan's target so staff can raise them after reading a monthly
 * report, instead of having to take coins back.
 */
export const EARN_DEFAULTS = Object.freeze({
  enabled: true,
  dailyBase: 1,
  dailyStep: 1,
  dailyMax: 3,
  msgPerCoin: 20,
  msgDailyCap: 3,
  voiceMinutesPerCoin: 30,
  voiceDailyCap: 3,
  weeklyTop: [30, 20, 10],
  missionReward: 10,
  missionBonus: 10,
  missionMessages: 100,
  missionVoiceMinutes: 120,
  missionDailyClaims: 5,
  birthday: 50,
  behavior: 15,
  behaviorMinMessages: 50,
  eventTiers: [10, 25, 50],
  eventBudget: 300,
  minAccountDays: 30,
});

/** The fields staff may edit from the panel, with their limits. */
export const EARN_FIELDS = {
  dailyBase: { label: 'المكافأة اليومية (أول يوم)', min: 0, max: 50 },
  dailyMax: { label: 'أعلى مكافأة يومية (مع السلسلة)', min: 0, max: 100 },
  msgDailyCap: { label: 'حد دخل الرسائل في اليوم', min: 0, max: 50 },
  voiceDailyCap: { label: 'حد دخل الصوت في اليوم', min: 0, max: 50 },
  missionReward: { label: 'جائزة كل مهمة أسبوعية', min: 0, max: 200 },
  birthday: { label: 'هدية عيد الميلاد', min: 0, max: 500 },
  behavior: { label: 'مكافأة شهر بلا عقوبات', min: 0, max: 200 },
  eventBudget: { label: 'ميزانية الفعاليات في الشهر', min: 0, max: 100000 },
};

const ensured = { done: false };

/** The tables live here so the feature stays one self-contained module. */
function ensureTables() {
  if (ensured.done) return;

  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS economy_rewards (
      guild_id   TEXT    NOT NULL,
      user_id    TEXT    NOT NULL,
      kind       TEXT    NOT NULL,
      period     TEXT    NOT NULL,
      amount     INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id, kind, period)
    );

    CREATE TABLE IF NOT EXISTS economy_members (
      guild_id        TEXT NOT NULL,
      user_id         TEXT NOT NULL,
      daily_last      TEXT,
      daily_streak    INTEGER NOT NULL DEFAULT 0,
      punish_snapshot INTEGER,
      updated_at      INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS economy_earn_settings (
      guild_id   TEXT PRIMARY KEY,
      config     TEXT,
      updated_at INTEGER NOT NULL
    );
  `);

  ensured.done = true;
}

function db() {
  ensureTables();
  return getDb();
}

/* ── Settings ────────────────────────────────────────────────────────────── */

export function earnSettings(guildId) {
  const row = db().prepare('SELECT config FROM economy_earn_settings WHERE guild_id = ?').get(guildId);
  let stored = {};

  try {
    stored = row?.config ? JSON.parse(row.config) : {};
  } catch {
    stored = {};
  }

  const merged = { ...EARN_DEFAULTS, ...stored };

  for (const [key, field] of Object.entries(EARN_FIELDS)) {
    const value = Math.trunc(Number(merged[key]));
    merged[key] = Number.isFinite(value) ? Math.min(field.max, Math.max(field.min, value)) : EARN_DEFAULTS[key];
  }

  merged.enabled = merged.enabled !== false;
  if (merged.dailyMax < merged.dailyBase) merged.dailyMax = merged.dailyBase;

  return merged;
}

export function setEarnSetting(guildId, key, value) {
  const current = earnSettings(guildId);

  if (key === 'enabled') {
    current.enabled = Boolean(value);
  } else {
    const field = EARN_FIELDS[key];
    const number = Math.trunc(Number(value));

    if (!field) return { ok: false, reason: 'field' };
    if (!Number.isFinite(number) || number < field.min || number > field.max) {
      return { ok: false, reason: 'range', min: field.min, max: field.max };
    }

    current[key] = number;
  }

  const now = Date.now();
  const stored = {};

  for (const key of [...Object.keys(EARN_FIELDS), 'enabled']) stored[key] = current[key];

  db()
    .prepare(
      `INSERT INTO economy_earn_settings (guild_id, config, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`,
    )
    .run(guildId, JSON.stringify(stored), now);

  return { ok: true, settings: earnSettings(guildId) };
}

/* ── Paying ──────────────────────────────────────────────────────────────── */

/**
 * Adds coins to one member with a ledger row, in one transaction. Callers that
 * pay a period check and write the claim row inside `extra`, so the claim and
 * the coins commit (or roll back) together.
 */
export function grantCoins(guildId, userId, amount, type, { detail = null, actorId = null, extra = null } = {}) {
  const value = Math.trunc(Number(amount) || 0);
  const database = db();
  const now = Date.now();

  database.exec('BEGIN');

  try {
    if (extra && extra(database, now) === false) {
      database.exec('ROLLBACK');
      return { ok: false, reason: 'claimed' };
    }

    let balance = null;

    if (value > 0) {
      database
        .prepare(
          `INSERT INTO profiles (guild_id, user_id, created_at, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (guild_id, user_id) DO NOTHING`,
        )
        .run(guildId, userId, now, now);
      database
        .prepare('UPDATE profiles SET coins = coins + ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
        .run(value, now, guildId, userId);
      balance = Number(
        database.prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?').get(guildId, userId)?.coins,
      ) || 0;

      recordCoinTransaction({ guildId, userId, amount: value, balanceAfter: balance, type, actorId, detail });
    }

    // Any credit (including the activity path paid inside `extra`) settles an
    // outstanding debt before the member can spend the new coins.
    const debt = repayCoinDebtInTransaction(database, guildId, userId, { now });

    if (debt.repaid > 0) {
      balance =
        Number(
          database
            .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
            .get(guildId, userId)?.coins,
        ) || 0;
    }

    database.exec('COMMIT');
    return { ok: true, amount: value, balance, debtRepaid: debt.repaid };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Applies one quiz session's coin result exactly once. Rewards use the normal
 * credit path (including outstanding-debt repayment); penalties take only what
 * the current balance holds, never going negative and never creating debt. The
 * `quiz` claim row keyed by session id makes a retry or restart harmless.
 */
export function settleQuizCoins(guildId, userId, { sessionId, amount, detail = null } = {}) {
  const signed = Math.trunc(Number(amount) || 0);
  const period = String(sessionId ?? '').trim();

  if (!period || signed === 0) return { ok: false, reason: 'invalid' };

  const coinDetail = { source: 'quiz', sessionId: period, ...(detail ?? {}) };

  if (signed > 0) {
    const result = grantCoins(guildId, userId, signed, 'quiz_reward', {
      detail: coinDetail,
      extra: (database, now) => {
        if (claimRow(database, guildId, userId, 'quiz', period)) return false;
        writeClaim(database, guildId, userId, 'quiz', period, signed, now);
        return true;
      },
    });

    return result.ok ? { ...result, applied: signed, shortfall: 0 } : result;
  }

  const cost = -signed;
  const database = db();
  const now = Date.now();

  database.exec('BEGIN');

  try {
    if (claimRow(database, guildId, userId, 'quiz', period)) {
      database.exec('ROLLBACK');
      return { ok: false, reason: 'claimed' };
    }

    database
      .prepare(
        `INSERT INTO profiles (guild_id, user_id, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO NOTHING`,
      )
      .run(guildId, userId, now, now);

    const balance =
      Number(
        database
          .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
          .get(guildId, userId)?.coins,
      ) || 0;
    const paid = Math.min(balance, cost);
    const shortfall = cost - paid;

    if (paid > 0) {
      database
        .prepare('UPDATE profiles SET coins = coins - ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
        .run(paid, now, guildId, userId);
      recordCoinTransaction({
        guildId,
        userId,
        amount: -paid,
        balanceAfter: balance - paid,
        type: 'quiz_penalty',
        detail: { ...coinDetail, cost, paid, shortfall },
        createdAt: now,
      });
    }

    writeClaim(database, guildId, userId, 'quiz', period, -paid, now);
    database.exec('COMMIT');

    return {
      ok: true,
      amount: signed,
      applied: -paid,
      paid,
      shortfall,
      balance: balance - paid,
      debtRepaid: 0,
    };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function claimRow(database, guildId, userId, kind, period) {
  return database
    .prepare('SELECT amount FROM economy_rewards WHERE guild_id = ? AND user_id = ? AND kind = ? AND period = ?')
    .get(guildId, userId, kind, period);
}

function writeClaim(database, guildId, userId, kind, period, amount, now) {
  database
    .prepare(
      `INSERT INTO economy_rewards (guild_id, user_id, kind, period, amount, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, user_id, kind, period) DO UPDATE SET
         amount = excluded.amount, updated_at = excluded.updated_at`,
    )
    .run(guildId, userId, kind, period, amount, now, now);
}

/** Pays a once-per-period reward; a second call for the same period does nothing. */
function payOnce(guildId, userId, kind, period, amount, type, detail = null) {
  return grantCoins(guildId, userId, amount, type, {
    detail,
    extra: (database, now) => {
      if (claimRow(database, guildId, userId, kind, period)) return false;
      writeClaim(database, guildId, userId, kind, period, amount, now);
      return true;
    },
  });
}

/* ── Daily reward ────────────────────────────────────────────────────────── */

function localDay(guildId, at = Date.now()) {
  const { year, month, day } = zonedDate(new Date(at), economyTimeZone(guildId));
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function memberState(guildId, userId) {
  const row = db()
    .prepare('SELECT daily_last, daily_streak, punish_snapshot FROM economy_members WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);

  return {
    dailyLast: row?.daily_last ?? null,
    dailyStreak: Number(row?.daily_streak) || 0,
    punishSnapshot: row?.punish_snapshot ?? null,
  };
}

/** What the next claim would pay, and whether today's claim is already taken. */
export function dailyStatus(guildId, userId, now = Date.now()) {
  const settings = earnSettings(guildId);
  const state = memberState(guildId, userId);
  const today = localDay(guildId, now);
  const yesterday = localDay(guildId, now - DAY_MS);
  const claimed = state.dailyLast === today;
  const streak = claimed ? state.dailyStreak : state.dailyLast === yesterday ? state.dailyStreak + 1 : 1;
  const amount = Math.min(settings.dailyMax, settings.dailyBase + (streak - 1) * settings.dailyStep);

  return { today, claimed, streak, amount, enabled: settings.enabled };
}

/** Claims today's reward. The member row and the coins commit together. */
export function claimDaily(guildId, userId, { accountCreatedAt = null, now = Date.now() } = {}) {
  const settings = earnSettings(guildId);

  if (!settings.enabled) return { ok: false, reason: 'disabled' };

  if (tooNew(accountCreatedAt, settings, now)) {
    return { ok: false, reason: 'age', minDays: settings.minAccountDays };
  }

  const status = dailyStatus(guildId, userId, now);

  if (status.claimed) return { ok: false, reason: 'claimed', ...status };

  const result = grantCoins(guildId, userId, status.amount, 'daily', {
    detail: { streak: status.streak },
    extra: (database, at) => {
      const row = database
        .prepare('SELECT daily_last FROM economy_members WHERE guild_id = ? AND user_id = ?')
        .get(guildId, userId);

      if (row?.daily_last === status.today) return false;

      database
        .prepare(
          `INSERT INTO economy_members (guild_id, user_id, daily_last, daily_streak, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (guild_id, user_id) DO UPDATE SET
             daily_last = excluded.daily_last, daily_streak = excluded.daily_streak,
             updated_at = excluded.updated_at`,
        )
        .run(guildId, userId, status.today, status.streak, at);
      writeClaim(database, guildId, userId, 'daily', status.today, status.amount, at);
      return true;
    },
  });

  if (!result.ok) return { ok: false, reason: 'claimed', ...status };

  return { ok: true, ...status, balance: result.balance };
}

function tooNew(accountCreatedAt, settings, now) {
  const created = Number(accountCreatedAt);

  if (!settings.minAccountDays || !Number.isFinite(created) || created <= 0) return false;

  return now - created < settings.minAccountDays * DAY_MS;
}

/* ── Activity income ─────────────────────────────────────────────────────── */

/**
 * Pays today's message and voice income up to the daily caps. Only today's
 * bucket is ever read, so importing old history with /backfill can never mint
 * coins for the past. Payment is the difference between what today's counts
 * are worth and what was already paid for today.
 */
export function settleActivity(guildId, { now = Date.now(), createdAt = () => null } = {}) {
  const settings = earnSettings(guildId);

  if (!settings.enabled) return { paid: 0, members: 0 };

  const day = activityDay(now);
  const rows = db()
    .prepare('SELECT user_id, messages, voice_seconds FROM activity_member_days WHERE guild_id = ? AND day = ?')
    .all(guildId, day);

  let paid = 0;
  let members = 0;

  for (const row of rows) {
    if (tooNew(createdAt(row.user_id), settings, now)) continue;

    const fromMessages = Math.min(
      settings.msgDailyCap,
      Math.floor((Number(row.messages) || 0) / Math.max(1, settings.msgPerCoin)),
    );
    const fromVoice = Math.min(
      settings.voiceDailyCap,
      Math.floor((Number(row.voice_seconds) || 0) / 60 / Math.max(1, settings.voiceMinutesPerCoin)),
    );
    const due = fromMessages + fromVoice;

    if (due <= 0) continue;

    const result = grantCoins(guildId, row.user_id, 0, 'activity', {
      extra: (database, at) => {
        const already = Number(claimRow(database, guildId, row.user_id, 'activity', day)?.amount) || 0;
        const delta = due - already;

        if (delta <= 0) return false;

        writeClaim(database, guildId, row.user_id, 'activity', day, due, at);
        database
          .prepare(
            `INSERT INTO profiles (guild_id, user_id, created_at, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (guild_id, user_id) DO NOTHING`,
          )
          .run(guildId, row.user_id, at, at);
        database
          .prepare('UPDATE profiles SET coins = coins + ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
          .run(delta, at, guildId, row.user_id);

        const balance =
          Number(
            database.prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?').get(guildId, row.user_id)
              ?.coins,
          ) || 0;

        recordCoinTransaction({
          guildId,
          userId: row.user_id,
          amount: delta,
          balanceAfter: balance,
          type: 'activity',
          detail: { day, messages: fromMessages, voice: fromVoice },
        });

        paid += delta;
        members += 1;
        return true;
      },
    });

    void result;
  }

  return { paid, members };
}

/* ── Weekly prizes and missions ──────────────────────────────────────────── */

/** The Friday week that just ended, as instants and as activity day keys. */
export function lastWeek(guildId, now = Date.now()) {
  const current = rotationPeriod(guildId, now);
  const start = current.start - 7 * DAY_MS;
  const end = current.start;

  return {
    key: activityDay(start + DAY_MS / 2),
    start,
    end,
    firstDay: activityDay(start + 60_000),
    lastDay: activityDay(end - 60_000),
  };
}

function weekActivity(guildId, week) {
  return db()
    .prepare(
      `SELECT user_id, SUM(messages) AS messages, SUM(voice_seconds) AS voice
         FROM activity_member_days
        WHERE guild_id = ? AND day >= ? AND day <= ?
        GROUP BY user_id`,
    )
    .all(guildId, week.firstDay, week.lastDay)
    .map((row) => ({
      userId: row.user_id,
      messages: Number(row.messages) || 0,
      voice: Number(row.voice) || 0,
      // Three voice minutes weigh like one message.
      score: (Number(row.messages) || 0) + (Number(row.voice) || 0) / 180,
    }));
}

function dailyClaimsBetween(guildId, userId, firstDay, lastDay) {
  return (
    Number(
      db()
        .prepare(
          `SELECT COUNT(*) AS count FROM economy_rewards
            WHERE guild_id = ? AND user_id = ? AND kind = 'daily' AND period >= ? AND period <= ?`,
        )
        .get(guildId, userId, firstDay, lastDay)?.count,
    ) || 0
  );
}

/** The three missions of one week for one member, with progress. */
export function missionProgress(guildId, userId, { week = null, now = Date.now() } = {}) {
  const settings = earnSettings(guildId);
  const window = week ?? currentWeek(guildId, now);
  const activity = weekActivity(guildId, window).find((row) => row.userId === userId) ?? { messages: 0, voice: 0 };
  const claims = dailyClaimsBetween(guildId, userId, window.firstDay, window.lastDay);

  return [
    { key: 'messages', label: `${settings.missionMessages} رسالة`, done: activity.messages, goal: settings.missionMessages },
    {
      key: 'voice',
      label: `${settings.missionVoiceMinutes / 60} ساعة صوت`,
      done: Math.floor(activity.voice / 60),
      goal: settings.missionVoiceMinutes,
    },
    { key: 'daily', label: `${settings.missionDailyClaims} مكافآت يومية`, done: claims, goal: settings.missionDailyClaims },
  ].map((mission) => ({ ...mission, complete: mission.done >= mission.goal }));
}

export function currentWeek(guildId, now = Date.now()) {
  const current = rotationPeriod(guildId, now);

  return {
    key: activityDay(current.start + DAY_MS / 2),
    start: current.start,
    end: current.end,
    firstDay: activityDay(current.start + 60_000),
    lastDay: activityDay(now),
  };
}

/**
 * Pays last week's leaderboard prizes and mission rewards once. Returns the
 * winners so the scheduler can announce them.
 */
export function settleWeek(guildId, { now = Date.now(), createdAt = () => null } = {}) {
  const settings = earnSettings(guildId);
  const week = lastWeek(guildId, now);
  const marker = claimRow(db(), guildId, '*', 'week_done', week.key);

  if (marker || !settings.enabled) return { week, winners: [], missions: 0, skipped: true };

  // The week before this feature went live was never announced, so the first
  // settlement only marks it: paying it would mint a surprise lump at deploy.
  if (!claimRow(db(), guildId, '*', 'week_seen', 'any')) {
    writeClaim(db(), guildId, '*', 'week_seen', 'any', 0, now);
    writeClaim(db(), guildId, '*', 'week_done', week.key, 0, now);
    return { week, winners: [], missions: 0, skipped: true, firstRun: true };
  }

  const rows = weekActivity(guildId, week).filter((row) => !tooNew(createdAt(row.userId), settings, now));
  const ranked = [...rows].sort((a, b) => b.score - a.score).filter((row) => row.score > 0);
  const winners = [];

  settings.weeklyTop.forEach((prize, index) => {
    const row = ranked[index];
    if (!row || prize <= 0) return;

    const result = payOnce(guildId, row.userId, 'weekly_top', week.key, prize, 'weekly_top', {
      place: index + 1,
      week: week.key,
    });

    if (result.ok) winners.push({ userId: row.userId, place: index + 1, prize });
  });

  let missions = 0;

  for (const row of rows) {
    const progress = missionProgress(guildId, row.userId, { week, now });
    const complete = progress.filter((mission) => mission.complete).length;

    if (complete === 0 || settings.missionReward <= 0) continue;

    const amount = complete * settings.missionReward + (complete === progress.length ? settings.missionBonus : 0);
    const result = payOnce(guildId, row.userId, 'mission', week.key, amount, 'mission', { week: week.key, complete });

    if (result.ok) missions += 1;
  }

  writeClaim(db(), guildId, '*', 'week_done', week.key, 0, now);

  return { week, winners, missions, skipped: false };
}

/* ── Birthday gift ───────────────────────────────────────────────────────── */

export function settleBirthdays(guildId, { now = Date.now() } = {}) {
  const settings = earnSettings(guildId);

  if (!settings.enabled || settings.birthday <= 0) return [];

  const timeZone = economyTimeZone(guildId);
  const year = String(zonedDate(new Date(now), timeZone).year);
  const paid = [];

  const rows = db()
    .prepare('SELECT user_id, month, day, timezone FROM birthdays WHERE guild_id = ?')
    .all(guildId);

  for (const row of rows) {
    if (!isBirthdayToday(Number(row.month), Number(row.day), row.timezone || timeZone, new Date(now))) continue;

    const result = payOnce(guildId, row.user_id, 'birthday', year, settings.birthday, 'birthday', { year });

    if (result.ok) paid.push(row.user_id);
  }

  return paid;
}

/* ── Good behaviour ──────────────────────────────────────────────────────── */

/**
 * Once per calendar month: a member who posted at least `behaviorMinMessages`
 * messages last month and whose punishment points did not grow since the
 * previous check earns the bonus. The first run only takes the snapshot, so
 * nobody is paid for a month that was never observed.
 */
export function settleBehavior(guildId, { now = Date.now() } = {}) {
  const settings = earnSettings(guildId);
  const month = previousMonth(new Date(now), economyTimeZone(guildId));
  const database = db();

  if (claimRow(database, guildId, '*', 'behavior_done', month.key)) return { skipped: true, paid: 0 };

  const firstRun = !claimRow(database, guildId, '*', 'behavior_seen', 'any');
  const firstDay = activityDay(month.since + 60_000);
  const lastDay = activityDay(month.until - 60_000);
  const messages = new Map(
    database
      .prepare(
        `SELECT user_id, SUM(messages) AS messages FROM activity_member_days
          WHERE guild_id = ? AND day >= ? AND day <= ? GROUP BY user_id`,
      )
      .all(guildId, firstDay, lastDay)
      .map((row) => [row.user_id, Number(row.messages) || 0]),
  );
  const profiles = database.prepare('SELECT user_id, punish_mini FROM profiles WHERE guild_id = ?').all(guildId);

  let paid = 0;

  for (const profile of profiles) {
    const current = Number(profile.punish_mini) || 0;
    const state = memberState(guildId, profile.user_id);

    if (
      !firstRun &&
      settings.enabled &&
      settings.behavior > 0 &&
      state.punishSnapshot !== null &&
      current <= Number(state.punishSnapshot) &&
      (messages.get(profile.user_id) ?? 0) >= settings.behaviorMinMessages
    ) {
      const result = payOnce(guildId, profile.user_id, 'behavior', month.key, settings.behavior, 'behavior', {
        month: month.key,
      });

      if (result.ok) paid += 1;
    }

    database
      .prepare(
        `INSERT INTO economy_members (guild_id, user_id, punish_snapshot, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET punish_snapshot = excluded.punish_snapshot,
           updated_at = excluded.updated_at`,
      )
      .run(guildId, profile.user_id, current, now);
  }

  writeClaim(database, guildId, '*', 'behavior_seen', 'any', 0, now);
  writeClaim(database, guildId, '*', 'behavior_done', month.key, 0, now);

  return { skipped: false, firstRun, paid, month: month.key };
}

/* ── Event prizes ────────────────────────────────────────────────────────── */

export const EVENT_TIER_LABELS = ['مشاركة', 'فوز', 'فوز كبير'];

/** The current local calendar month: its key and its first instant. */
function monthStart(guildId, now) {
  const timeZone = economyTimeZone(guildId);
  const { year, month } = zonedDate(new Date(now), timeZone);

  return {
    key: `${year}-${String(month).padStart(2, '0')}`,
    since: zonedMidnightUnix(year, month, 1, timeZone) * 1000,
  };
}

export function eventBudget(guildId, now = Date.now()) {
  const settings = earnSettings(guildId);
  const month = monthStart(guildId, now);
  const used =
    Number(
      db()
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) AS total FROM coin_transactions
            WHERE guild_id = ? AND type = 'event' AND created_at >= ?`,
        )
        .get(guildId, month.since)?.total,
    ) || 0;

  return { budget: settings.eventBudget, used, left: Math.max(0, settings.eventBudget - used), month: month.key };
}

/** Staff prize from the panel. Refused when it would pass the monthly budget. */
export function grantEvent(guildId, userId, tier, actorId, { reason = null, now = Date.now() } = {}) {
  const settings = earnSettings(guildId);
  const amount = Number(settings.eventTiers[tier]) || 0;

  if (amount <= 0) return { ok: false, reason: 'tier' };

  const budget = eventBudget(guildId, now);

  if (budget.budget > 0 && amount > budget.left) return { ok: false, reason: 'budget', ...budget, amount };

  const result = grantCoins(guildId, userId, amount, 'event', {
    actorId,
    detail: { tier: EVENT_TIER_LABELS[tier] ?? String(tier), reason: reason ? String(reason).slice(0, 80) : null, id: randomUUID() },
  });

  return { ...result, amount, budget: eventBudget(guildId, now) };
}

/* ── Wallet summary ──────────────────────────────────────────────────────── */

/** What one member earned from each source in the last `days` days. */
export function earningsBreakdown(guildId, userId, { days = 30, now = Date.now() } = {}) {
  const rows = db()
    .prepare(
      `SELECT type, COALESCE(SUM(amount), 0) AS total FROM coin_transactions
        WHERE guild_id = ? AND user_id = ? AND amount > 0 AND created_at >= ?
        GROUP BY type`,
    )
    .all(guildId, userId, now - days * DAY_MS);

  return Object.fromEntries(rows.map((row) => [row.type, Number(row.total) || 0]));
}

export function logEarningsError(scope, error) {
  logger.warn(`${scope}: ${error.message}`);
}
