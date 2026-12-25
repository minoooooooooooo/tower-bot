import { config } from '../config.js';
import { getDb } from '../lib/db.js';
import { isValidTimeZone, zonedDate, zonedMidnightUnix } from '../lib/dates.js';
import { createLogger } from '../lib/logger.js';
import { rentPrice, renewalPrice } from './rentals.js';

/**
 * The store rotation.
 *
 * Two shapes share one weekly shelf:
 *  - auto: the bot picks N eligible items and discounts a random subset, then
 *    hides everything else in those categories.
 *  - manual: staff build a bundle with `/store-config rotation-add`, and the
 *    shelf features it while the rest of the shop stays visible.
 *
 * The shelf row stores the settings it was built with (mode, hide flag, item
 * discounts), so changing a setting never rearranges the live week. The rows
 * also double as the pool history: an item that appeared is out of the auto
 * pool for the next two weeks.
 *
 * Staff can add a per-week override: force an item onto the shelf, give it its
 * own discount, or both. Overrides are extra and cleared by a forced re-pick.
 */

const logger = createLogger('rotation');

export const MAX_DISCOUNT = 90;
export const MAX_SLOTS = 40;

/** Categories a rotation may draw from. Role/emoji/XP/behavior are deliberate
 * exclusions: their purchase needs member input and a random discount there is
 * more confusing than useful. */
export const ROTATION_TYPES = ['background', 'title', 'character'];

/** Items that are never hidden by the rotation, whatever the week holds. */
const ALWAYS_VISIBLE_TYPES = new Set([
  'xp',
  'behavior',
  'role',
  'emoji',
  'nickname',
  'voice',
  'lottery',
  'room',
]);

export const DEFAULT_ROTATION_SETTINGS = {
  enabled: true,
  mode: 'auto',
  slots: 8,
  characterSlots: 8,
  discounted: 4,
  minDiscount: 15,
  maxDiscount: 40,
  categories: ['background', 'title'],
  hideRest: true,
};

/** Characters get their own weekly shelf and are never discounted. */
const CHARACTER_PREFIX = 'character:';

function isCharacterKey(key) {
  return String(key ?? '').startsWith(CHARACTER_PREFIX);
}

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const FRIDAY = 5;
const HISTORY_WEEKS = 12;

export class RotationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RotationError';
  }
}

function db() {
  return getDb();
}

function clampInt(value, min, max, fallback) {
  const number = Math.trunc(Number(value));

  if (!Number.isFinite(number)) return fallback;

  return Math.min(max, Math.max(min, number));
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

/* ── Settings ────────────────────────────────────────────────────────────── */

function parseCategories(text) {
  let raw = text;

  if (typeof text === 'string') {
    try {
      const parsed = JSON.parse(text);
      raw = Array.isArray(parsed) ? parsed : text;
    } catch {
      raw = text;
    }
  }

  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,\s]+/);
  const categories = [];

  for (const entry of list) {
    const value = String(entry ?? '').trim().toLowerCase();

    if (!value) continue;
    if (!ROTATION_TYPES.includes(value)) {
      throw new RotationError(
        `الفئة \`${value}\` ما تنفع للدوران. المتاح: ${ROTATION_TYPES.join('، ')}.`,
      );
    }

    if (!categories.includes(value)) categories.push(value);
  }

  return categories.length ? categories : [...DEFAULT_ROTATION_SETTINGS.categories];
}

function toSettings(row) {
  if (!row) return { ...DEFAULT_ROTATION_SETTINGS, categories: [...DEFAULT_ROTATION_SETTINGS.categories] };

  let categories;

  try {
    categories = parseCategories(row.categories);
  } catch {
    categories = [...DEFAULT_ROTATION_SETTINGS.categories];
  }

  return {
    enabled: row.enabled !== 0,
    mode: row.mode === 'manual' ? 'manual' : 'auto',
    slots: clampInt(row.slots, 1, MAX_SLOTS, DEFAULT_ROTATION_SETTINGS.slots),
    characterSlots: clampInt(
      row.character_slots,
      0,
      MAX_SLOTS,
      DEFAULT_ROTATION_SETTINGS.characterSlots,
    ),
    discounted: clampInt(row.discounted, 0, MAX_SLOTS, DEFAULT_ROTATION_SETTINGS.discounted),
    minDiscount: clampInt(row.min_discount, 0, MAX_DISCOUNT, DEFAULT_ROTATION_SETTINGS.minDiscount),
    maxDiscount: clampInt(row.max_discount, 0, MAX_DISCOUNT, DEFAULT_ROTATION_SETTINGS.maxDiscount),
    categories,
    hideRest: row.hide_rest !== 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function ensureSettingsRow(guildId, now = Date.now()) {
  db()
    .prepare(
      `INSERT INTO store_rotation_settings (guild_id, updated_at)
       VALUES (?, ?)
       ON CONFLICT (guild_id) DO NOTHING`,
    )
    .run(guildId, now);
}

export function getRotationSettings(guildId) {
  if (!guildId) return toSettings(null);

  ensureSettingsRow(guildId);

  const row = db()
    .prepare('SELECT * FROM store_rotation_settings WHERE guild_id = ?')
    .get(guildId);

  return toSettings(row);
}

/**
 * Saves one or more settings. Counts and the discount range are validated here
 * as well as in the command, so a future caller cannot store a nonsensical
 * shelf (four discounted out of two shown, a minimum above the maximum).
 */
export function saveRotationSettings(guildId, patch = {}) {
  const current = getRotationSettings(guildId);
  const next = { ...current };

  if ('enabled' in patch) next.enabled = Boolean(patch.enabled);
  if ('mode' in patch) next.mode = patch.mode === 'manual' ? 'manual' : 'auto';
  if ('slots' in patch) next.slots = clampInt(patch.slots, 1, MAX_SLOTS, current.slots);
  if ('characterSlots' in patch) {
    next.characterSlots = clampInt(patch.characterSlots, 0, MAX_SLOTS, current.characterSlots);
  }
  if ('discounted' in patch) next.discounted = clampInt(patch.discounted, 0, MAX_SLOTS, current.discounted);
  if ('minDiscount' in patch) {
    next.minDiscount = clampInt(patch.minDiscount, 0, MAX_DISCOUNT, current.minDiscount);
  }
  if ('maxDiscount' in patch) {
    next.maxDiscount = clampInt(patch.maxDiscount, 0, MAX_DISCOUNT, current.maxDiscount);
  }
  if ('categories' in patch) next.categories = parseCategories(patch.categories);
  if ('hideRest' in patch) next.hideRest = Boolean(patch.hideRest);

  if (next.discounted > next.slots) {
    throw new RotationError('عدد الخصومات ما يقدر يكون أكثر من عدد المنتجات المعروضة.');
  }

  if (next.minDiscount > next.maxDiscount) {
    throw new RotationError('أقل خصم لازم يكون أصغر من أو يساوي أعلى خصم.');
  }

  if (!next.categories.length) {
    throw new RotationError('لازم تختار فئة وحدة على الأقل للدوران.');
  }

  db()
    .prepare(
      `INSERT INTO store_rotation_settings
         (guild_id, enabled, mode, slots, character_slots, discounted, min_discount, max_discount,
          categories, hide_rest, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         enabled = excluded.enabled,
         mode = excluded.mode,
         slots = excluded.slots,
         character_slots = excluded.character_slots,
         discounted = excluded.discounted,
         min_discount = excluded.min_discount,
         max_discount = excluded.max_discount,
         categories = excluded.categories,
         hide_rest = excluded.hide_rest,
         updated_at = excluded.updated_at`,
    )
    .run(
      guildId,
      next.enabled ? 1 : 0,
      next.mode,
      next.slots,
      next.characterSlots,
      next.discounted,
      next.minDiscount,
      next.maxDiscount,
      JSON.stringify(next.categories),
      next.hideRest ? 1 : 0,
      Date.now(),
    );

  return getRotationSettings(guildId);
}

/* ── Manual bundles ──────────────────────────────────────────────────────── */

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

/** Creates or replaces a manual bundle. The key is the staff-facing handle. */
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

/* ── Default shelves ─────────────────────────────────────────────────────── */

/**
 * The shipped Friday shelves. Each one pairs a cheap impulse item with a
 * mid-price item and an aspirational one, so every member finds something on
 * it. Cheaper shelves get the deeper cut; the legendary shelf only 15% so its
 * designs keep their value. Three legendary designs (candy rainbow, electric
 * lime, volcano ash) are left off every shelf on purpose: they are kept for
 * auctions. Eight shelves at one a week is a two-month cycle.
 */
export const DEFAULT_ROTATIONS = [
  {
    key: 'starter',
    name: 'رف البداية',
    discount: 30,
    items: ['profile-title', 'xp-10', 'design:bg-13-mint-sorbet', 'design:bg-17-peach-fizz'],
  },
  {
    key: 'identity',
    name: 'رف الهوية',
    discount: 25,
    items: ['custom-role', 'profile-title', 'emoji-slot', 'behavior-1'],
  },
  {
    key: 'spring',
    name: 'رف الربيع',
    discount: 25,
    items: ['design:bg-29-spring-meadow', 'design:bg-01-sakura-dusk', 'design:bg-27-coral-reef', 'emoji-slot'],
  },
  {
    key: 'nature',
    name: 'رف الطبيعة',
    discount: 25,
    items: ['design:bg-15-lavender-field', 'design:bg-04-emerald-night', 'design:bg-39-jade-temple', 'design:bg-33-sunflower'],
  },
  {
    key: 'night',
    name: 'رف الليل',
    discount: 20,
    items: ['design:bg-12-winter-silence', 'design:bg-22-moonlit-teal', 'design:bg-19-royal-indigo', 'behavior-1'],
  },
  {
    key: 'fire',
    name: 'رف النار',
    discount: 20,
    items: ['design:bg-40-twilight-peach', 'design:bg-26-honey-amber', 'design:bg-14-lava-core', 'design:bg-23-blood-orange'],
  },
  {
    key: 'neon',
    name: 'رف النيون',
    discount: 20,
    items: ['design:bg-36-pink-lemonade', 'design:bg-32-sapphire-rain', 'design:bg-10-neon-tokyo', 'design:bg-21-cyber-sunset'],
  },
  {
    key: 'legend',
    name: 'رف الأساطير',
    discount: 15,
    items: ['design:bg-03-arctic-aurora', 'design:bg-37-deep-space', 'design:bg-49-spectrum-wave', 'design:bg-34-black-ink'],
  },
];

/**
 * Writes the default shelves once per guild, only when the guild has none of
 * its own. Returns how many were written (0 when already seeded).
 */
export function ensureDefaultRotations(guildId, now = Date.now()) {
  const database = db();
  const row = database
    .prepare('SELECT rotations_seeded_at FROM store_settings WHERE guild_id = ?')
    .get(guildId);

  if (row?.rotations_seeded_at) return 0;

  const existing = listRotations(guildId).length;

  if (existing === 0) {
    for (const rotation of DEFAULT_ROTATIONS) saveRotation(guildId, rotation);
  }

  database
    .prepare(
      `INSERT INTO store_settings (guild_id, rotations_seeded_at, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         rotations_seeded_at = excluded.rotations_seeded_at,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, now, now);

  if (existing === 0) logger.info(`Seeded ${DEFAULT_ROTATIONS.length} default Friday shelves in ${guildId}`);

  return existing === 0 ? DEFAULT_ROTATIONS.length : 0;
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

function parseShelfItems(text) {
  try {
    const parsed = JSON.parse(text);

    if (!Array.isArray(parsed)) return [];

    const items = [];

    for (const entry of parsed) {
      const key = String(entry?.key ?? '').trim();
      if (!key) continue;

      items.push({
        key,
        discount: clampInt(entry?.discount, 0, MAX_DISCOUNT, 0),
      });
    }

    return items;
  } catch {
    return [];
  }
}

function toOverride(row) {
  return {
    itemKey: row.item_key,
    discount:
      row.discount === null || row.discount === undefined
        ? null
        : clampInt(row.discount, 0, MAX_DISCOUNT, 0),
    forced: row.forced !== 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function toShelf(row, overrides = []) {
  const items = parseShelfItems(row.items);
  const byKey = new Map(items.map((item) => [item.key, item]));
  const overrideMap = new Map();

  for (const override of overrides) {
    overrideMap.set(override.itemKey, override);
  }

  return {
    periodStart: Number(row.period_start),
    end: Number(row.period_end),
    mode: row.mode === 'manual' ? 'manual' : 'auto',
    key: row.rotation_key ?? null,
    name: row.name,
    items,
    byKey,
    keys: new Set(items.map((item) => item.key)),
    forced: new Set(
      overrides.filter((override) => override.forced).map((override) => override.itemKey),
    ),
    overrides: overrideMap,
    hideRest: row.hide_rest !== 0,
    relaxed: row.relaxed === 1,
    createdAt: Number(row.created_at) || 0,
  };
}

function getShelfRow(guildId, periodStart) {
  return (
    db()
      .prepare('SELECT * FROM store_rotation_shelves WHERE guild_id = ? AND period_start = ?')
      .get(guildId, periodStart) ?? null
  );
}

export function listRotationOverrides(guildId, periodStart) {
  return db()
    .prepare(
      'SELECT * FROM store_rotation_overrides WHERE guild_id = ? AND period_start = ? ORDER BY item_key ASC',
    )
    .all(guildId, periodStart)
    .map(toOverride);
}

function saveShelfRow(
  guildId,
  period,
  { mode, key = null, name, items = [], hideRest = true, relaxed = false },
  now = Date.now(),
) {
  db()
    .prepare(
      `INSERT INTO store_rotation_shelves
         (guild_id, period_start, period_end, mode, rotation_key, name, items,
          hide_rest, relaxed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, period_start) DO UPDATE SET
         period_end = excluded.period_end,
         mode = excluded.mode,
         rotation_key = excluded.rotation_key,
         name = excluded.name,
         items = excluded.items,
         hide_rest = excluded.hide_rest,
         relaxed = excluded.relaxed,
         created_at = excluded.created_at`,
    )
    .run(
      guildId,
      period.start,
      period.end,
      mode,
      key,
      String(name ?? 'رف الأسبوع').slice(0, 60),
      JSON.stringify(items),
      hideRest ? 1 : 0,
      relaxed ? 1 : 0,
      now,
    );

  return getShelfRow(guildId, period.start);
}

function pruneShelves(guildId, periodStart) {
  db()
    .prepare('DELETE FROM store_rotation_shelves WHERE guild_id = ? AND period_start < ?')
    .run(guildId, periodStart - HISTORY_WEEKS * WEEK_MS);

  const overrides = db()
    .prepare('DELETE FROM store_rotation_overrides WHERE guild_id = ? AND period_start < ?')
    .run(guildId, periodStart - HISTORY_WEEKS * WEEK_MS);

  if (overrides.changes > 0) {
    logger.info(`Pruned ${overrides.changes} stale rotation override(s) for ${guildId}`);
  }
}

/**
 * The shelf live right now. `null` when rotation is off, or when the week has
 * not been picked yet and nobody has forced an item in. A shelf with no items
 * and no forced overrides hides nothing, so a misconfiguration cannot empty
 * the shop.
 */
export function activeShelf(guildId, now = Date.now()) {
  const settings = getRotationSettings(guildId);

  if (!settings.enabled) return null;

  const period = rotationPeriod(guildId, now);
  const row = getShelfRow(guildId, period.start);
  const overrides = listRotationOverrides(guildId, period.start);

  if (!row) {
    if (overrides.length === 0) return null;

    return toShelf(
      {
        period_start: period.start,
        period_end: period.end,
        mode: 'auto',
        rotation_key: null,
        name: 'رف الأسبوع',
        items: '[]',
        hide_rest: settings.hideRest ? 1 : 0,
        relaxed: 0,
        created_at: now,
      },
      overrides,
    );
  }

  return toShelf(row, overrides);
}

/** Kept as the old export name: the weekly shelf is the "active rotation". */
export const activeRotation = activeShelf;

/* ── Picking ─────────────────────────────────────────────────────────────── */

function shuffle(list) {
  const copy = [...list];

  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }

  return copy;
}

function randomInt(min, max) {
  if (max <= min) return min;

  return min + Math.floor(Math.random() * (max - min + 1));
}

function recentShelves(guildId, periodStart, { includeCurrent = false } = {}) {
  return db()
    .prepare(
      `SELECT period_start, items FROM store_rotation_shelves
        WHERE guild_id = ? AND period_start <= ?
        ORDER BY period_start DESC
        LIMIT ?`,
    )
    .all(guildId, periodStart, 3)
    .filter((row) => includeCurrent || Number(row.period_start) < periodStart)
    .slice(0, includeCurrent ? 3 : 2)
    .map((row) => ({ periodStart: Number(row.period_start), items: parseShelfItems(row.items) }));
}

function lastFeatured(guildId) {
  const rows = db()
    .prepare(
      `SELECT period_start, items FROM store_rotation_shelves
        WHERE guild_id = ?
        ORDER BY period_start DESC
        LIMIT ?`,
    )
    .all(guildId, HISTORY_WEEKS);

  const seen = new Map();

  for (const row of rows) {
    for (const item of parseShelfItems(row.items)) {
      if (!seen.has(item.key)) seen.set(item.key, Number(row.period_start));
    }
  }

  return seen;
}

function eligibleRotations(guildId) {
  return listRotations(guildId).filter(
    (rotation) => rotation.enabled && rotation.items.length > 0,
  );
}

function pickManual(guildId, period, settings) {
  const rotations = eligibleRotations(guildId);

  if (rotations.length === 0) {
    return {
      mode: 'manual',
      key: null,
      name: 'رف الأسبوع',
      items: [],
      hideRest: false,
      relaxed: false,
    };
  }

  const previous = recentShelves(guildId, period.start, { includeCurrent: true })[0] ?? null;
  const pool =
    rotations.length > 1 && previous?.key
      ? rotations.filter((rotation) => rotation.key !== previous.key)
      : rotations;
  const chosen = pool[Math.floor(Math.random() * pool.length)];

  return {
    mode: 'manual',
    key: chosen.key,
    name: chosen.name,
    items: chosen.items.map((key) => ({
      key,
      discount: isCharacterKey(key) ? 0 : chosen.discount,
    })),
    hideRest: false,
    relaxed: false,
  };
}

function drawFromPool(pool, want, blocked, featured) {
  if (pool.length === 0 || want <= 0) return { chosen: [], relaxed: false };

  const slots = Math.min(Math.max(1, want), pool.length);
  const fresh = pool.filter((item) => !blocked.has(item.key));
  let chosen = shuffle(fresh).slice(0, slots);
  let relaxed = false;

  if (chosen.length < slots) {
    const picked = new Set(chosen.map((item) => item.key));
    const rest = pool
      .filter((item) => !picked.has(item.key))
      .sort(
        (left, right) =>
          (featured.get(left.key) ?? 0) - (featured.get(right.key) ?? 0) ||
          (left.key < right.key ? -1 : 1),
      );
    const filled = rest.slice(0, slots - chosen.length);

    relaxed = filled.some((item) => blocked.has(item.key));
    chosen = chosen.concat(filled);
  }

  return { chosen, relaxed };
}

function pickAuto(guildId, period, settings, eligible, { force = false } = {}) {
  const seen = new Set();
  const pool = eligible.filter((item) => {
    if (!item || !item.key || seen.has(item.key)) return false;

    const price = Number(item.price);
    if (!Number.isFinite(price) || price <= 0) return false;
    if (!settings.categories.includes(item.type)) return false;

    seen.add(item.key);
    return true;
  });

  if (pool.length === 0) {
    return {
      mode: 'auto',
      key: null,
      name: 'رف الأسبوع',
      items: [],
      hideRest: settings.hideRest,
      relaxed: false,
    };
  }

  const previous = recentShelves(guildId, period.start, { includeCurrent: force });
  const blocked = new Set(previous.flatMap((row) => row.items.map((item) => item.key)));
  const featured = lastFeatured(guildId);

  // Characters draw their own weekly shelf (default 8) and never receive a
  // discount. Backgrounds and titles share the regular `slots` draw.
  const regularPool = pool.filter((item) => item.type !== 'character');
  const characterPool = pool.filter((item) => item.type === 'character');

  const regular = drawFromPool(regularPool, settings.slots, blocked, featured);
  const characters = drawFromPool(
    characterPool,
    settings.categories.includes('character') ? settings.characterSlots : 0,
    blocked,
    featured,
  );

  const discountCount = Math.min(settings.discounted, regular.chosen.length);
  const discounted = new Set(
    shuffle(regular.chosen)
      .slice(0, discountCount)
      .map((item) => item.key),
  );

  const items = [
    ...regular.chosen.map((item) => ({
      key: item.key,
      discount: discounted.has(item.key)
        ? randomInt(settings.minDiscount, settings.maxDiscount)
        : 0,
    })),
    ...characters.chosen.map((item) => ({ key: item.key, discount: 0 })),
  ];

  return {
    mode: 'auto',
    key: null,
    name: 'رف الأسبوع',
    items,
    hideRest: settings.hideRest,
    relaxed: regular.relaxed || characters.relaxed,
  };
}

/**
 * Returns the shelf for this week, building one when the week changed or when a
 * re-pick is forced. `eligible` is the catalogue the caller wants the draw to
 * consider (the scheduler passes the live catalogue plus characters), keeping
 * this module free of a store import cycle.
 */
export function pickShelf(guildId, { eligible = [], now = Date.now(), force = false } = {}) {
  const settings = getRotationSettings(guildId);
  const period = rotationPeriod(guildId, now);

  if (!settings.enabled) {
    return { shelf: null, changed: false, period, settings };
  }

  const current = getShelfRow(guildId, period.start);

  if (current && !force) {
    return {
      shelf: toShelf(current, listRotationOverrides(guildId, period.start)),
      changed: false,
      period,
      settings,
    };
  }

  const picked =
    settings.mode === 'manual'
      ? pickManual(guildId, period, settings)
      : pickAuto(guildId, period, settings, eligible, { force });

  const row = saveShelfRow(guildId, period, picked, now);

  // A new or forced pick starts clean; overrides were for the previous shelf.
  db()
    .prepare('DELETE FROM store_rotation_overrides WHERE guild_id = ? AND period_start = ?')
    .run(guildId, period.start);

  pruneShelves(guildId, period.start);
  logger.info(
    `Rotation for ${guildId}: ${picked.mode}/${picked.key ?? 'auto'} · ` +
      `${picked.items.length} item(s) (${picked.relaxed ? 'cooldown relaxed' : 'fresh'})`,
  );

  return {
    shelf: toShelf(row, []),
    changed: true,
    period,
    settings,
    relaxed: picked.relaxed,
  };
}

/** Kept as the old export name so the scheduler and command read naturally. */
export const pickRotation = pickShelf;

/* ── Overrides ───────────────────────────────────────────────────────────── */

/**
 * Adds or updates this week's override for one item. `discount: null` leaves the
 * discount alone (a forced item with no pick keeps 0%); a number, including 0,
 * pins it. Overrides are extra: the auto draw never counts them as slots.
 */
export function setRotationOverride(guildId, itemKey, { discount = null, forced = true } = {}) {
  const period = rotationPeriod(guildId);
  const now = Date.now();

  db()
    .prepare(
      `INSERT INTO store_rotation_overrides
         (guild_id, period_start, item_key, discount, forced, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, period_start, item_key) DO UPDATE SET
         discount = excluded.discount,
         forced = excluded.forced,
         updated_at = excluded.updated_at`,
    )
    .run(
      guildId,
      period.start,
      itemKey,
      discount === null || discount === undefined
        ? null
        : clampInt(discount, 0, MAX_DISCOUNT, 0),
      forced ? 1 : 0,
      now,
    );

  return listRotationOverrides(guildId, period.start);
}

export function clearRotationOverride(guildId, itemKey, periodStart = null) {
  const period = periodStart ?? rotationPeriod(guildId).start;
  const result = db()
    .prepare(
      'DELETE FROM store_rotation_overrides WHERE guild_id = ? AND period_start = ? AND item_key = ?',
    )
    .run(guildId, period, itemKey);

  return Number(result.changes) > 0;
}

/* ── Visibility and prices ───────────────────────────────────────────────── */

/** The discount that applies to `key` this week, override first, then the pick. */
export function shelfDiscount(shelf, key) {
  if (!shelf) return 0;
  // Characters are featured weekly but never go on sale.
  if (isCharacterKey(key)) return 0;

  const override = shelf.overrides?.get(key);

  if (override && override.discount !== null && override.discount !== undefined) {
    return override.discount;
  }

  return shelf.byKey?.get(key)?.discount ?? 0;
}

/** Old call sites used `rotationDiscount(rotation, key)`; keep the name. */
export const rotationDiscount = shelfDiscount;

/**
 * Whether a member may see and buy an item this week. Owned and rented items
 * always pass, as do the non-rotationable categories and the full shop in
 * manual mode or when hiding is off. A shelf with nothing on it hides nothing.
 */
export function isItemVisible(shelf, { key, type = null, owned = false, rented = false } = {}) {
  if (!shelf) return true;
  if (shelf.mode === 'manual') return true;
  if (type && ALWAYS_VISIBLE_TYPES.has(type)) return true;
  if (owned || rented) return true;
  if (!shelf.hideRest) return true;
  // A shelf with no picked items is a misconfiguration, not a closed shop.
  // Forced overrides alone never hide the rest either: they are extra slots.
  if (shelf.keys.size === 0) return true;

  return shelf.keys.has(key) || shelf.forced.has(key);
}

export function applyDiscount(price, discount) {
  const value = Math.max(0, Math.trunc(Number(price) || 0));
  const percent = Math.min(MAX_DISCOUNT, Math.max(0, Math.trunc(Number(discount) || 0)));

  if (percent === 0 || value === 0) return value;

  return Math.max(1, Math.ceil((value * (100 - percent)) / 100));
}

/**
 * The list price, the charged price and the percent for one purchase. The list
 * side is kept so the purchase row can report the discount that was granted.
 */
export function rotationQuote(
  guildId,
  item,
  { mode = 'permanent', renewal = false, now = Date.now() } = {},
) {
  const shelf = activeShelf(guildId, now);
  const percent = shelfDiscount(shelf, item.key);
  const listPrice =
    mode === 'rent' ? (renewal ? renewalPrice(item) : rentPrice(item)) : item.price;

  if (listPrice === null || listPrice === undefined) {
    return { listPrice: null, unitPrice: null, percent: 0 };
  }

  const base = Math.max(0, Math.trunc(Number(listPrice) || 0));

  return { listPrice: base, unitPrice: applyDiscount(base, percent), percent };
}

/** The price a purchase should charge, with this week's discount if any. */
export function rotationPrice(guildId, item, options = {}) {
  return rotationQuote(guildId, item, options).unitPrice;
}
