import { getDb } from '../lib/db.js';
import { recordCoinTransaction } from './coin-ledger.js';

/**
 * Debt for charges a member could not cover from their current balance. The
 * unpaid remainder is stored per guild/member and every later coin credit calls
 * `repayCoinDebtInTransaction` first, so the debt is collected before the
 * member can spend the new coins.
 */

export function getCoinDebt(guildId, userId) {
  const row = getDb()
    .prepare('SELECT amount FROM coin_debts WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);

  return Math.max(0, Math.trunc(Number(row?.amount) || 0));
}

/**
 * Takes as much of `amount` as the member can pay and records the remainder as
 * debt, all in one transaction. Used by the graveyard revive button.
 */
export function chargeCoinsWithDebt({
  guildId,
  userId,
  amount,
  type = 'adjust',
  actorId = null,
  detail = null,
  now = Date.now(),
}) {
  const cost = Math.max(0, Math.trunc(Number(amount) || 0));
  const db = getDb();

  db.exec('BEGIN');

  try {
    db.prepare(
      `INSERT INTO profiles (guild_id, user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (guild_id, user_id) DO NOTHING`,
    ).run(guildId, userId, now, now);

    const balance =
      Number(
        db
          .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
          .get(guildId, userId)?.coins,
      ) || 0;
    const paid = Math.max(0, Math.min(balance, cost));
    const debtAdded = Math.max(0, cost - paid);

    if (paid > 0) {
      db.prepare(
        'UPDATE profiles SET coins = coins - ?, updated_at = ? WHERE guild_id = ? AND user_id = ?',
      ).run(paid, now, guildId, userId);

      recordCoinTransaction({
        guildId,
        userId,
        amount: -paid,
        balanceAfter: balance - paid,
        type,
        actorId,
        detail: { ...(detail ?? {}), cost, paid, debtAdded },
        createdAt: now,
      });
    }

    if (debtAdded > 0) {
      db.prepare(
        `INSERT INTO coin_debts (guild_id, user_id, amount, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET
           amount = coin_debts.amount + excluded.amount,
           updated_at = excluded.updated_at`,
      ).run(guildId, userId, debtAdded, now);
    }

    const debtTotal =
      Number(
        db
          .prepare('SELECT amount FROM coin_debts WHERE guild_id = ? AND user_id = ?')
          .get(guildId, userId)?.amount,
      ) || 0;

    db.exec('COMMIT');
    return {
      ok: true,
      cost,
      paid,
      debtAdded,
      balance: balance - paid,
      debtTotal,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Settles any outstanding debt from the member's current balance. Must run
 * inside the caller's transaction right after a coin credit so the credit and
 * its repayment commit together. Returns how much was repaid.
 */
export function repayCoinDebtInTransaction(
  database,
  guildId,
  userId,
  { now = Date.now(), detail = null } = {},
) {
  const row = database
    .prepare('SELECT amount FROM coin_debts WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);
  const debt = Math.max(0, Math.trunc(Number(row?.amount) || 0));

  if (debt <= 0) return { repaid: 0, remaining: 0 };

  const balance =
    Number(
      database
        .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
        .get(guildId, userId)?.coins,
    ) || 0;
  const repaid = Math.max(0, Math.min(debt, balance));

  if (repaid <= 0) return { repaid: 0, remaining: debt };

  const after = balance - repaid;
  const remaining = debt - repaid;

  database
    .prepare('UPDATE profiles SET coins = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?')
    .run(after, now, guildId, userId);

  if (remaining > 0) {
    database
      .prepare(
        'UPDATE coin_debts SET amount = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?',
      )
      .run(remaining, now, guildId, userId);
  } else {
    database
      .prepare('DELETE FROM coin_debts WHERE guild_id = ? AND user_id = ?')
      .run(guildId, userId);
  }

  recordCoinTransaction({
    guildId,
    userId,
    amount: -repaid,
    balanceAfter: after,
    type: 'debt_repay',
    actorId: null,
    detail: detail ?? { remainingDebt: remaining },
    createdAt: now,
  });

  return { repaid, remaining };
}
