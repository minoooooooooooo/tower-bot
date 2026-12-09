import { randomInt } from 'node:crypto';
import { getDb } from '../lib/db.js';
import { currentWeek, grantCoins, lastWeek } from './earnings.js';

/**
 * The weekly lottery. Tickets are store purchases (10 coins each, the coins
 * leave the wallet as a normal purchase), so every ticket is burned first;
 * on Friday one ticket wins 80% of the week's ticket value back. The other
 * 20% stays burned, which makes the lottery a sink that members enjoy.
 */

export const LOTTERY_SHARE = 0.8;

let ensured = false;

function db() {
  const database = getDb();

  if (!ensured) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS lottery_tickets (
        guild_id TEXT    NOT NULL,
        user_id  TEXT    NOT NULL,
        week     TEXT    NOT NULL,
        tickets  INTEGER NOT NULL DEFAULT 0,
        spent    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id, week)
      );

      CREATE TABLE IF NOT EXISTS lottery_draws (
        guild_id  TEXT    NOT NULL,
        week      TEXT    NOT NULL,
        winner_id TEXT,
        prize     INTEGER NOT NULL DEFAULT 0,
        tickets   INTEGER NOT NULL DEFAULT 0,
        drawn_at  INTEGER NOT NULL,
        PRIMARY KEY (guild_id, week)
      );
    `);
    ensured = true;
  }

  return database;
}

/** Called by the store's delivery: adds this week's tickets for a member. */
export function addTickets(guildId, userId, count, spent, now = Date.now()) {
  const week = currentWeek(guildId, now).key;

  db()
    .prepare(
      `INSERT INTO lottery_tickets (guild_id, user_id, week, tickets, spent) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, user_id, week) DO UPDATE SET
         tickets = tickets + excluded.tickets, spent = spent + excluded.spent`,
    )
    .run(guildId, userId, week, count, spent);

  return lotteryStatus(guildId, userId, now);
}

export function lotteryStatus(guildId, userId = null, now = Date.now()) {
  const week = currentWeek(guildId, now);
  const totals = db()
    .prepare(
      `SELECT COALESCE(SUM(tickets), 0) AS tickets, COALESCE(SUM(spent), 0) AS spent
         FROM lottery_tickets WHERE guild_id = ? AND week = ?`,
    )
    .get(guildId, week.key);
  const mine = userId
    ? Number(
        db()
          .prepare('SELECT tickets FROM lottery_tickets WHERE guild_id = ? AND user_id = ? AND week = ?')
          .get(guildId, userId, week.key)?.tickets,
      ) || 0
    : 0;

  return {
    week: week.key,
    drawAt: week.end,
    tickets: Number(totals?.tickets) || 0,
    pot: Math.floor((Number(totals?.spent) || 0) * LOTTERY_SHARE),
    mine,
  };
}

/** Draws last week's lottery once. One ticket, one chance. */
export function settleLottery(guildId, { now = Date.now(), pick = randomInt } = {}) {
  const week = lastWeek(guildId, now);
  const database = db();

  if (database.prepare('SELECT 1 FROM lottery_draws WHERE guild_id = ? AND week = ?').get(guildId, week.key)) {
    return { skipped: true };
  }

  const rows = database
    .prepare('SELECT user_id, tickets, spent FROM lottery_tickets WHERE guild_id = ? AND week = ? AND tickets > 0')
    .all(guildId, week.key);
  const tickets = rows.reduce((sum, row) => sum + Number(row.tickets), 0);
  const prize = Math.floor(rows.reduce((sum, row) => sum + Number(row.spent), 0) * LOTTERY_SHARE);
  let winnerId = null;

  if (tickets > 0 && prize > 0) {
    let roll = pick(tickets);

    for (const row of rows) {
      roll -= Number(row.tickets);
      if (roll < 0) {
        winnerId = row.user_id;
        break;
      }
    }
  }

  const result = grantCoins(guildId, winnerId ?? '*', winnerId ? prize : 0, 'lottery', {
    detail: { week: week.key, tickets },
    extra: (inner, at) => {
      if (inner.prepare('SELECT 1 FROM lottery_draws WHERE guild_id = ? AND week = ?').get(guildId, week.key)) {
        return false;
      }

      inner
        .prepare(
          'INSERT INTO lottery_draws (guild_id, week, winner_id, prize, tickets, drawn_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(guildId, week.key, winnerId, winnerId ? prize : 0, tickets, at);
      return true;
    },
  });

  if (!result.ok) return { skipped: true };

  return { skipped: false, week: week.key, winnerId, prize: winnerId ? prize : 0, tickets, players: rows.length };
}
