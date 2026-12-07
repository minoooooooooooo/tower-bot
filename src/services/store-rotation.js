import { config } from '../config.js';
import { getDb } from '../lib/db.js';
import { isValidTimeZone, zonedDate, zonedMidnightUnix } from '../lib/dates.js';
import { createLogger } from '../lib/logger.js';
import { rentPrice, renewalPrice } from './rentals.js';

/**
 * Friday rotations: a staff-defined bundle of catalogue items sold at a
 * discount for one week.
 *
 * The bundle itself is a row; the shelf is `store_rotation_state`, which stores
 * the local Friday period it belongs to. A restart cannot pick twice in the
 * same week, and staff can force a pick while testing.
 */

const logger = createLogger('rotation');

export const MAX_DISCOUNT = 90;
const DAY_MS = 86_400_000;
const FRIDAY = 5;

function db() {
  return getDb();
}

function guildTimeZone(guildId) {
  try {
    const row = db()
      .prepare('SELECT timezone FROM guild_settings WHERE guild_id = ?')
      .get(guildId);
    const zone = row?.timezone;

    return zone && isValidTimeZone(zone) ? zone : config.timezone;
  } catch {
    return config.timezone;
  }
}

function parseItems(text) {
  if (!text) return [];

  try {
    const parsed = JSON.parse(text);

    return Array.isArray(parsed)
      ? [...new Set(parsed.map(String).map((value) => value.trim()).filter(Boolean))]
      : [];
  } catch {
    return [];
  }
}

function toRotation(row) {
  if (!row) return null;

  return {
    key: row.rotation_key,
    name: row.name,
    discount: Math.min(MAX_DISCOUNT, Math.max(0, Number(row.discount) || 0)),
    items: parseItems(row.items),
    enabled: row.enabled !== 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

/* ── Rotation rows ───────────────────────────────────────────────────────── */

export function listRotations(guildId) {
  return db()
    .prepare('SELECT * FROM store_rotations WHERE guild_id = ? ORDER BY rotation_key ASC')
    .all(guildId)
    .map(toRotation);
}

export function getRotation(guildId, key) {
  return toRotation(
    db()
      .prepare('SELECT * FROM store_rotations WHERE guild_id = ? AND rotation_key = ?')
      .get(guildId, key),
  );
}

/** Creates or replaces a bundle. The key is the staff-facing handle. */
export function saveRotation(guildId, { key, name = null, discount = 0, enabled = true, items = [] }) {
  const now = Date.now();

  db()
    .prepare(
      `INSERT INTO store_rotations
         (guild_id, rotation_key, name, discount, items, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, rotation_key) DO UPDATE SET
         name = excluded.name,
         discount = excluded.discount,
         items = excluded.items,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    )
    .run(
      guildId,
      key,
      String(name ?? key).trim().slice(0, 60) || key,
      Math.min(MAX_DISCOUNT, Math.max(0, Math.trunc(Number(discount) || 0))),
      JSON.stringify([...new Set(items)]),
      enabled ? 1 : 0,
      now,
    );

  return getRotation(guildId, key);
}

export function deleteRotation(guildId, key) {
  const result = db()
    .prepare('DELETE FROM store_rotations WHERE guild_id = ? AND rotation_key = ?')
    .run(guildId, key);

  // A deleted bundle must not stay on the shelf.
  const state = getRotationState(guildId);

  if (state?.key === key) clearRotationState(guildId);

  return Number(result.changes) > 0;
}

export function setRotationItem(guildId, key, itemKey, present) {
  const rotation = getRotation(guildId, key);

  if (!rotation) return null;

  const items = present
    ? [...new Set([...rotation.items, itemKey])]
    : rotation.items.filter((value) => value !== itemKey);

  return saveRotation(guildId, { ...rotation, items });
}

/* ── The weekly shelf ────────────────────────────────────────────────────── */

/**
 * The current Friday-to-Friday window in the guild's time zone. Both ends are
 * real instants (zoned midnight), so a DST change inside the week is handled.
 */
export function rotationPeriod(guildId, now = Date.now()) {
  const timeZone = guildTimeZone(guildId);
  const local = zonedDate(new Date(now), timeZone);
  const noon = Date.UTC(local.year, local.month - 1, local.day, 12);
  const weekday = new Date(noon).getUTCDay();
  const back = (weekday - FRIDAY + 7) % 7;
  const startDate = new Date(noon - back * DAY_MS);
  const endDate = new Date(startDate.getTime() + 7 * DAY_MS);

  const start =
    zonedMidnightUnix(
      startDate.getUTCFullYear(),
      startDate.getUTCMonth() + 1,
      startDate.getUTCDate(),
      timeZone,
    ) * 1000;
  const end =
    zonedMidnightUnix(
      endDate.getUTCFullYear(),
      endDate.getUTCMonth() + 1,
      endDate.getUTCDate(),
      timeZone,
    ) * 1000;

  return { start, end, timeZone };
}

export function getRotationState(guildId) {
  const row = db()
    .prepare('SELECT * FROM store_rotation_state WHERE guild_id = ?')
    .get(guildId);

  if (!row) return null;

  return {
    key: row.rotation_key,
    periodStart: row.period_start === null ? null : Number(row.period_start),
    periodEnd: row.period_end === null ? null : Number(row.period_end),
    updatedAt: Number(row.updated_at) || 0,
  };
}

function saveRotationState(guildId, key, period, now = Date.now()) {
  db()
    .prepare(
      `INSERT INTO store_rotation_state
         (guild_id, rotation_key, period_start, period_end, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         rotation_key = excluded.rotation_key,
         period_start = excluded.period_start,
         period_end = excluded.period_end,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, key ?? null, period?.start ?? null, period?.end ?? null, now);
}

export function clearRotationState(guildId) {
  db().prepare('DELETE FROM store_rotation_state WHERE guild_id = ?').run(guildId);
}

/** Read-only: the bundle on the shelf right now, or null when the week is stale. */
export function activeRotation(guildId, now = Date.now()) {
  const state = getRotationState(guildId);

  if (!state?.key) return null;

  const period = rotationPeriod(guildId, now);

  if (state.periodStart !== period.start) return null;

  const rotation = getRotation(guildId, state.key);

  return rotation?.enabled ? { ...rotation, end: state.periodEnd } : null;
}

function eligibleRotations(guildId) {
  return listRotations(guildId).filter(
    (rotation) => rotation.enabled && rotation.items.length > 0,
  );
}

/**
 * Returns the shelf for this week, picking one when the week changed. The
 * previous bundle is excluded while another choice exists, so two weeks never
 * show the same shelf back to back.
 */
export function pickRotation(guildId, { now = Date.now(), force = false } = {}) {
  const period = rotationPeriod(guildId, now);
  const state = getRotationState(guildId);
  const rotations = eligibleRotations(guildId);

  if (rotations.length === 0) {
    saveRotationState(guildId, null, period, now);
    return { rotation: null, changed: Boolean(state?.key), period };
  }

  if (!force && state?.key && state.periodStart === period.start) {
    const current = rotations.find((rotation) => rotation.key === state.key);

    if (current) return { rotation: current, changed: false, period };
  }

  const pool =
    rotations.length > 1
      ? rotations.filter((rotation) => rotation.key !== state?.key)
      : rotations;
  const chosen = pool[Math.floor(Math.random() * pool.length)];

  saveRotationState(guildId, chosen.key, period, now);
  logger.info(`Rotation for ${guildId}: ${chosen.key} (${period.start}–${period.end})`);

  return { rotation: chosen, changed: true, period };
}

/* ── Prices ──────────────────────────────────────────────────────────────── */

export function applyDiscount(price, discount) {
  const value = Math.max(0, Math.trunc(Number(price) || 0));
  const percent = Math.min(MAX_DISCOUNT, Math.max(0, Math.trunc(Number(discount) || 0)));

  if (percent === 0 || value === 0) return value;

  return Math.max(1, Math.ceil((value * (100 - percent)) / 100));
}

export function rotationDiscount(rotation, itemKey) {
  return rotation && rotation.items.includes(itemKey) ? rotation.discount : 0;
}

/**
 * The price a purchase should charge, with this week's discount if the item is
 * on the shelf. Renewals discount the already-discounted rent, so a rotation
 * stacks with the loyalty discount for that week only.
 */
export function rotationPrice(guildId, item, { mode = 'permanent', renewal = false, now = Date.now() } = {}) {
  const rotation = activeRotation(guildId, now);
  const percent = rotationDiscount(rotation, item.key);
  const base =
    mode === 'rent' ? (renewal ? renewalPrice(item) : rentPrice(item)) : item.price;

  if (base === null || base === undefined) return base;

  return applyDiscount(base, percent);
}
