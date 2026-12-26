import { getDb } from '../lib/db.js';

function mapSettings(row) {
  if (!row) return null;

  return {
    guildId: row.guild_id,
    roleId: row.role_id ?? null,
    channelId: row.channel_id ?? null,
    panelMessageId: row.panel_message_id ?? null,
    configuredAt: row.configured_at ?? null,
    updatedAt: row.updated_at,
  };
}

function parseRoleIds(value) {
  if (value === null || value === undefined) return null;

  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id) => typeof id === 'string' && id);
  } catch {
    return null;
  }
}

function mapRecord(row) {
  if (!row) return null;

  return {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    roleId: row.role_id,
    buriedAt: row.buried_at,
    reason: row.reason ?? null,
    removedAccessRole: Boolean(row.removed_access_role),
    originalRoleIds: parseRoleIds(row.original_role_ids),
    releasedBy: row.released_by ?? null,
    releasedAt: row.released_at ?? null,
    releaseReason: row.release_reason ?? null,
  };
}

// --- settings ---------------------------------------------------------------

export function getGraveyardSettings(guildId) {
  return mapSettings(
    getDb().prepare('SELECT * FROM graveyard_settings WHERE guild_id = ?').get(guildId),
  );
}

export function saveGraveyardSettings(guildId, { roleId, channelId }) {
  const now = Date.now();
  const existing = getGraveyardSettings(guildId);
  // A different exception channel needs its own panel message; the old one is
  // left untouched in the previous channel.
  const panelMessageId =
    existing && existing.channelId === (channelId ?? null) ? existing.panelMessageId : null;

  getDb()
    .prepare(
      `INSERT INTO graveyard_settings
         (guild_id, role_id, channel_id, panel_message_id, configured_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         role_id = excluded.role_id,
         channel_id = excluded.channel_id,
         panel_message_id = excluded.panel_message_id,
         configured_at = COALESCE(graveyard_settings.configured_at, excluded.configured_at),
         updated_at = excluded.updated_at`,
    )
    .run(guildId, roleId ?? null, channelId ?? null, panelMessageId, now, now);

  return getGraveyardSettings(guildId);
}

/** Remembers the auto-posted revive button message so later setups edit it. */
export function saveGraveyardPanelMessage(guildId, messageId) {
  return getDb()
    .prepare(
      'UPDATE graveyard_settings SET panel_message_id = ?, updated_at = ? WHERE guild_id = ?',
    )
    .run(messageId ?? null, Date.now(), guildId).changes;
}

/** A deleted exception channel needs a fresh setup before burials resume. */
export function removeGraveyardChannel(guildId, channelId) {
  return getDb()
    .prepare(
      `UPDATE graveyard_settings
       SET channel_id = NULL, updated_at = ?
       WHERE guild_id = ? AND channel_id = ?`,
    )
    .run(Date.now(), guildId, channelId).changes;
}

// --- burials ----------------------------------------------------------------

export function getActiveGraveyard(guildId, userId) {
  return mapRecord(
    getDb()
      .prepare(
        'SELECT * FROM graveyard_records WHERE guild_id = ? AND user_id = ? AND released_at IS NULL',
      )
      .get(guildId, userId),
  );
}

export function listActiveGraveyard(guildId) {
  return getDb()
    .prepare(
      'SELECT * FROM graveyard_records WHERE guild_id = ? AND released_at IS NULL ORDER BY buried_at DESC',
    )
    .all(guildId)
    .map(mapRecord);
}

export function countActiveGraveyard(guildId) {
  return (
    getDb()
      .prepare(
        'SELECT COUNT(*) AS total FROM graveyard_records WHERE guild_id = ? AND released_at IS NULL',
      )
      .get(guildId)?.total ?? 0
  );
}

export function createGraveyardRecord({
  guildId,
  userId,
  roleId,
  buriedAt = Date.now(),
  reason = null,
  removedAccessRole = false,
  originalRoleIds = null,
}) {
  const existing = getActiveGraveyard(guildId, userId);

  if (existing) return existing;

  const storedRoles =
    Array.isArray(originalRoleIds) ? JSON.stringify(originalRoleIds) : null;

  getDb()
    .prepare(
      `INSERT INTO graveyard_records
         (guild_id, user_id, role_id, buried_at, reason, removed_access_role, original_role_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      guildId,
      userId,
      roleId,
      buriedAt,
      reason ?? null,
      removedAccessRole ? 1 : 0,
      storedRoles,
    );

  return getActiveGraveyard(guildId, userId);
}

export function releaseActiveGraveyard({
  guildId,
  userId,
  releasedBy = null,
  reason = null,
  releasedAt = Date.now(),
}) {
  const active = getActiveGraveyard(guildId, userId);

  if (!active) return null;

  getDb()
    .prepare(
      `UPDATE graveyard_records
       SET released_by = ?, released_at = ?, release_reason = ?
       WHERE id = ? AND released_at IS NULL`,
    )
    .run(releasedBy, releasedAt, reason ?? null, active.id);

  return mapRecord(
    getDb().prepare('SELECT * FROM graveyard_records WHERE id = ?').get(active.id),
  );
}

/**
 * Releases the active row, or records a released row when the role was removed
 * manually without one. The release timestamp doubles as the grace baseline so
 * the next scheduler tick does not bury the member again immediately.
 */
export function recordGraveyardRelease({
  guildId,
  userId,
  roleId,
  buriedAt = Date.now(),
  releasedBy = null,
  reason = null,
  releasedAt = Date.now(),
}) {
  const active = releaseActiveGraveyard({
    guildId,
    userId,
    releasedBy,
    reason,
    releasedAt,
  });

  if (active) return active;

  const info = getDb()
    .prepare(
      `INSERT INTO graveyard_records
         (guild_id, user_id, role_id, buried_at, reason, released_by, released_at, release_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(guildId, userId, roleId, buriedAt, null, releasedBy, releasedAt, reason ?? null);

  return mapRecord(
    getDb().prepare('SELECT * FROM graveyard_records WHERE id = ?').get(Number(info.lastInsertRowid)),
  );
}

/** Latest release per member, used to grant a fresh week after a revival. */
export function lastGraveyardReleaseMap(guildId) {
  const rows = getDb()
    .prepare(
      `SELECT user_id AS userId, MAX(released_at) AS releasedAt
       FROM graveyard_records
       WHERE guild_id = ? AND released_at IS NOT NULL
       GROUP BY user_id`,
    )
    .all(guildId);
  const map = new Map();

  for (const row of rows) map.set(row.userId, row.releasedAt);

  return map;
}

export function lastGraveyardReleaseAt(guildId, userId) {
  return (
    getDb()
      .prepare(
        `SELECT MAX(released_at) AS value FROM graveyard_records
         WHERE guild_id = ? AND user_id = ? AND released_at IS NOT NULL`,
      )
      .get(guildId, userId)?.value ?? null
  );
}

/**
 * Last real server sighting per member: messages and voice joins live in
 * activity_members.last_seen_at, and an open voice session keeps its row fresh
 * through the activity heartbeat. Being merely online (last_active_at) does not
 * count, so a member who never writes or joins voice is still buried.
 */
export function memberLastSeenMap(guildId) {
  const rows = getDb()
    .prepare(
      `SELECT user_id AS userId, MAX(seen_at) AS lastSeenAt FROM (
         SELECT user_id, last_seen_at AS seen_at
         FROM activity_members WHERE guild_id = ?
         UNION ALL
         SELECT user_id, last_seen_at AS seen_at
         FROM activity_voice_sessions WHERE guild_id = ?
       )
       WHERE seen_at IS NOT NULL AND seen_at > 0
       GROUP BY user_id`,
    )
    .all(guildId, guildId);
  const map = new Map();

  for (const row of rows) map.set(row.userId, row.lastSeenAt);

  return map;
}
