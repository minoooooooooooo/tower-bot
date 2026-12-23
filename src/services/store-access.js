import { PermissionFlagsBits } from 'discord.js';
import { getDb } from '../lib/db.js';

/**
 * Per-guild switch for the whole storefront.
 *
 * On by default so existing servers keep working. When a manager turns it off,
 * members with Manage Server can still open the store (useful for previewing
 * changes), while everyone else gets the "coming back soon" message.
 */

export const STORE_COMING_SOON_TITLE = 'المتجر راجع قريبًا';
export const STORE_COMING_SOON_BODY =
  'المتجر مقفل حاليًا لبقية الأعضاء. بنعلن أول ما يرجع من جديد.';

export function storeEnabled(guildId) {
  if (!guildId) return true;

  try {
    const row = getDb()
      .prepare('SELECT store_enabled FROM store_settings WHERE guild_id = ?')
      .get(guildId);

    return row?.store_enabled === undefined || row?.store_enabled === null
      ? true
      : Number(row.store_enabled) === 1;
  } catch {
    return true;
  }
}

export function setStoreEnabled(guildId, enabled, now = Date.now()) {
  if (!guildId) return true;

  getDb()
    .prepare(
      `INSERT INTO store_settings (guild_id, store_enabled, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         store_enabled = excluded.store_enabled,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, enabled ? 1 : 0, now);

  return storeEnabled(guildId);
}

/** Accepts a GuildMember, a PermissionsBitField, or an interaction's memberPermissions. */
export function canManageStore(subject) {
  const permissions = subject?.permissions ?? subject;

  return Boolean(permissions?.has?.(PermissionFlagsBits.ManageGuild));
}

export function storeOpenFor(guildId, subject) {
  return storeEnabled(guildId) || canManageStore(subject);
}
