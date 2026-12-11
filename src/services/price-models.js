import { getDb } from '../lib/db.js';

/**
 * Price models: one guild-wide multiplier over every price set in code or in a
 * manifest (store items, backgrounds, characters, the character reservation).
 * Rent and renewals follow automatically because they are derived from the
 * price. When coins inflate, staff move to the next model instead of editing
 * fifty prices one by one; when coins get scarce, they move back.
 *
 * A manual price override (`/store-config price`, `rent`) is a deliberate
 * number, so it is never scaled.
 *
 * Stored on `store_settings`: `price_model` (1-based) and `price_models`
 * (a JSON array of percentages, so staff can retune each model).
 */

export const DEFAULT_PRICE_MODELS = [100, 125, 150, 200];

export const PRICE_MODEL_NAMES = ['الأساسي', 'المعتدل', 'المرتفع', 'التضخم'];

export const MIN_MODEL_PERCENT = 50;
export const MAX_MODEL_PERCENT = 500;

function cleanPercents(value) {
  let list = DEFAULT_PRICE_MODELS;

  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = DEFAULT_PRICE_MODELS;
  }

  return DEFAULT_PRICE_MODELS.map((fallback, index) => {
    const number = Math.trunc(Number(list[index]));
    return Number.isFinite(number) && number >= MIN_MODEL_PERCENT && number <= MAX_MODEL_PERCENT
      ? number
      : fallback;
  });
}

function readRow(guildId) {
  try {
    return (
      getDb()
        .prepare('SELECT price_model, price_models FROM store_settings WHERE guild_id = ?')
        .get(guildId) ?? null
    );
  } catch {
    return null;
  }
}

/** `{ active, percent, models: [{ number, name, percent }] }` for one guild. */
export function priceModelState(guildId) {
  const row = readRow(guildId);
  const percents = cleanPercents(row?.price_models ?? null);
  const raw = Math.trunc(Number(row?.price_model) || 1);
  const active = raw >= 1 && raw <= percents.length ? raw : 1;

  return {
    active,
    percent: percents[active - 1],
    models: percents.map((percent, index) => ({
      number: index + 1,
      name: PRICE_MODEL_NAMES[index] ?? `نموذج ${index + 1}`,
      percent,
    })),
  };
}

/** The active model's percentage (100 = list prices). */
export function pricePercent(guildId) {
  return priceModelState(guildId).percent;
}

/**
 * A list price under a model. Prices of 20 and up land on a multiple of 5 so
 * shelves stay readable; small prices (rents) round to the nearest coin. Never
 * below 1, and a free item stays free.
 */
export function scalePrice(price, percent = 100) {
  const base = Math.trunc(Number(price) || 0);

  if (base <= 0) return base;

  const value = (base * (Number(percent) || 100)) / 100;

  return Math.max(1, value >= 20 ? Math.round(value / 5) * 5 : Math.round(value));
}

/** Scales a list price with this guild's active model. */
export function guildPrice(guildId, price) {
  return scalePrice(price, pricePercent(guildId));
}

function ensureRow(guildId, now) {
  getDb()
    .prepare(
      `INSERT INTO store_settings (guild_id, updated_at)
       VALUES (?, ?)
       ON CONFLICT (guild_id) DO NOTHING`,
    )
    .run(guildId, now);
}

export function setActivePriceModel(guildId, number) {
  const state = priceModelState(guildId);
  const value = Math.trunc(Number(number));

  if (!Number.isInteger(value) || value < 1 || value > state.models.length) {
    return { ok: false, reason: 'model', max: state.models.length };
  }

  const now = Date.now();

  ensureRow(guildId, now);
  getDb()
    .prepare('UPDATE store_settings SET price_model = ?, updated_at = ? WHERE guild_id = ?')
    .run(value, now, guildId);

  return { ok: true, previous: state.active, state: priceModelState(guildId) };
}

export function setPriceModelPercent(guildId, number, percent) {
  const state = priceModelState(guildId);
  const index = Math.trunc(Number(number)) - 1;
  const value = Math.trunc(Number(percent));

  if (!Number.isInteger(index) || index < 0 || index >= state.models.length) {
    return { ok: false, reason: 'model', max: state.models.length };
  }

  if (!Number.isInteger(value) || value < MIN_MODEL_PERCENT || value > MAX_MODEL_PERCENT) {
    return { ok: false, reason: 'percent', min: MIN_MODEL_PERCENT, max: MAX_MODEL_PERCENT };
  }

  const percents = state.models.map((model) => model.percent);
  percents[index] = value;

  const now = Date.now();

  ensureRow(guildId, now);
  getDb()
    .prepare('UPDATE store_settings SET price_models = ?, updated_at = ? WHERE guild_id = ?')
    .run(JSON.stringify(percents), now, guildId);

  return { ok: true, state: priceModelState(guildId) };
}

/** Puts every model back to the shipped percentages (the active one stays). */
export function resetPriceModels(guildId) {
  const now = Date.now();

  ensureRow(guildId, now);
  getDb()
    .prepare('UPDATE store_settings SET price_models = NULL, updated_at = ? WHERE guild_id = ?')
    .run(now, guildId);

  return priceModelState(guildId);
}
