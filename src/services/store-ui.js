import { getDb } from '../lib/db.js';

/**
 * The storefront has two shells that share the same API and purchase engine:
 *   classic — the original Activity UI (`public/index.html`, `app.js`, `styles.css`)
 *   brass   — the Brass Vault redesign (`public/brass/`)
 *
 * The switch is per guild and off by default. The classic UI is still served
 * when the flag is absent, so every existing server keeps the old behaviour
 * until staff opt in with /store-ui.
 */

export const STORE_UI_CLASSIC = 'classic';
export const STORE_UI_BRASS = 'brass';

export function storeUiName(guildId) {
  if (!guildId) return STORE_UI_CLASSIC;

  try {
    const row = getDb()
      .prepare('SELECT store_ui FROM store_settings WHERE guild_id = ?')
      .get(guildId);

    return Number(row?.store_ui) === 1 ? STORE_UI_BRASS : STORE_UI_CLASSIC;
  } catch {
    return STORE_UI_CLASSIC;
  }
}

export function storeUiEnabled(guildId) {
  return storeUiName(guildId) === STORE_UI_BRASS;
}

export function setStoreUiEnabled(guildId, enabled, now = Date.now()) {
  if (!guildId) return STORE_UI_CLASSIC;

  getDb()
    .prepare(
      `INSERT INTO store_settings (guild_id, store_ui, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         store_ui = excluded.store_ui,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, enabled ? 1 : 0, now);

  return storeUiName(guildId);
}
