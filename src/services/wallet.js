import { getDb } from '../lib/db.js';

/**
 * The shared coin wallet.
 *
 * Coins belong to the member, not to a server: one balance is shown and spent
 * in every guild the bot serves. The `wallets` table is the source of truth;
 * `profiles.coins` is kept as a mirror (written on every change) so an old read
 * or a staff panel page never shows a stale number. Levels, points, backgrounds
 * and the rest of the profile stay per guild.
 *
 * Every helper is synchronous and runs on the caller's open transaction when
 * one is active, so a charge and its ledger row commit together.
 */

export function walletBalance(userId, database = getDb()) {
  const row = database.prepare('SELECT coins FROM wallets WHERE user_id = ?').get(userId);

  return Math.max(0, Math.trunc(Number(row?.coins) || 0));
}

/** Sets the wallet to an exact amount (clamped at zero) and mirrors it. */
export function setWalletBalance(
  userId,
  coins,
  { now = Date.now(), database = getDb() } = {},
) {
  const value = Math.max(0, Math.trunc(Number(coins) || 0));

  database
    .prepare(
      `INSERT INTO wallets (user_id, coins, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         coins = excluded.coins,
         updated_at = excluded.updated_at`,
    )
    .run(userId, value, now);

  // Mirror for the legacy readers and the staff panel tables.
  database.prepare('UPDATE profiles SET coins = ?, updated_at = ? WHERE user_id = ?').run(
    value,
    now,
    userId,
  );

  return value;
}

/** Adds a signed amount (clamped at zero) and returns the new balance. */
export function addWalletCoins(userId, delta, { now = Date.now(), database = getDb() } = {}) {
  const amount = Math.trunc(Number(delta) || 0);
  const current = walletBalance(userId, database);

  return setWalletBalance(userId, current + amount, { now, database });
}