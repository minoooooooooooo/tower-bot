import { getDb } from '../lib/db.js';

const ALLOWED_STATUSES = ['open', 'accepted', 'done', 'rejected'];

function mapRequest(row) {
  if (!row) return null;

  return {
    id: Number(row.id),
    guildId: row.guild_id,
    channelId: row.channel_id ?? null,
    requesterId: row.requester_id,
    title: row.title,
    details: row.details,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Files a change request the assistant understood from a staff member. */
export function createChangeRequest({
  guildId,
  channelId = null,
  requesterId,
  title,
  details,
  now = Date.now(),
}) {
  const cleanTitle = String(title ?? '').trim().slice(0, 160) || 'طلب تعديل';
  const cleanDetails = String(details ?? '').trim().slice(0, 4000);

  if (!cleanDetails) throw new Error('Change request details are empty.');

  const result = getDb()
    .prepare(
      `INSERT INTO assistant_change_requests
         (guild_id, channel_id, requester_id, title, details, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
    )
    .run(String(guildId), channelId ? String(channelId) : null, String(requesterId), cleanTitle, cleanDetails, now, now);

  return getChangeRequest(guildId, Number(result.lastInsertRowid));
}

export function getChangeRequest(guildId, id) {
  return mapRequest(
    getDb()
      .prepare('SELECT * FROM assistant_change_requests WHERE guild_id = ? AND id = ?')
      .get(String(guildId), Number(id)),
  );
}

export function listChangeRequests(guildId, limit = 10) {
  const capped = Math.min(50, Math.max(1, Number(limit) || 10));

  return getDb()
    .prepare(
      `SELECT * FROM assistant_change_requests
        WHERE guild_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
    )
    .all(String(guildId), capped)
    .map(mapRequest);
}

export function countOpenChangeRequests(guildId) {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS total FROM assistant_change_requests WHERE guild_id = ? AND status IN ('open', 'accepted')",
    )
    .get(String(guildId));

  return Number(row?.total ?? 0);
}

export function setChangeRequestStatus(guildId, id, status, now = Date.now()) {
  if (!ALLOWED_STATUSES.includes(status)) {
    throw new Error(`Unknown change request status: ${status}`);
  }

  const result = getDb()
    .prepare(
      'UPDATE assistant_change_requests SET status = ?, updated_at = ? WHERE guild_id = ? AND id = ?',
    )
    .run(status, now, String(guildId), Number(id));

  if (Number(result.changes ?? 0) === 0) return null;

  return getChangeRequest(guildId, id);
}

/** One line per answered question; never stores private messages, only the prompt. */
export function recordAssistantAudit({
  guildId = null,
  channelId = null,
  userId,
  question,
  answer = null,
  ok = true,
  now = Date.now(),
}) {
  try {
    getDb()
      .prepare(
        `INSERT INTO assistant_audit (guild_id, channel_id, user_id, question, answer, ok, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guildId ? String(guildId) : null,
        channelId ? String(channelId) : null,
        String(userId),
        String(question ?? '').slice(0, 2000),
        answer === null ? null : String(answer).slice(0, 4000),
        ok ? 1 : 0,
        now,
      );
  } catch {
    // Audit logging must never break an answer.
  }
}
