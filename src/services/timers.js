import { MessageFlags } from 'discord.js';
import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';

/**
 * Countdown timers (`/timer`).
 *
 * Rows live in SQLite so a restart cannot lose a running timer: the scheduler
 * starts in `ready.js`, resets anything a previous process was firing, and
 * posts the expiry ping when `ends_at` passes. The countdown itself is a
 * Discord relative timestamp (`<t:...:R>`), which every client keeps ticking
 * without the bot editing the message every second.
 */

const logger = createLogger('timer-scheduler');

export const TIMER_BUTTON_PREFIX = 'timer:cancel:';

/** A member can keep this many timers running in one server. */
export const MAX_ACTIVE_TIMERS = 10;

/** Retries for a failed expiry ping (network blips), then give up. */
const MAX_ATTEMPTS = 3;

/** Finished rows are kept briefly for debugging, then pruned. */
const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;

function db() {
  return getDb();
}

export function activeTimerCount(guildId, userId) {
  const row = db()
    .prepare(
      `SELECT COUNT(*) AS count FROM timers
        WHERE guild_id = ? AND user_id = ? AND status IN ('running', 'firing')`,
    )
    .get(String(guildId), String(userId));

  return Number(row?.count ?? 0);
}

export function createTimer({ guildId, channelId, userId, label = null, durationMs, now = Date.now() }) {
  const endsAt = now + durationMs;

  const result = db()
    .prepare(
      `INSERT INTO timers (guild_id, channel_id, user_id, label, ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(String(guildId), String(channelId), String(userId), label || null, endsAt, now);

  return { id: Number(result.lastInsertRowid), endsAt };
}

export function attachTimerMessage(id, messageId) {
  if (!messageId) return;

  db().prepare('UPDATE timers SET message_id = ? WHERE id = ?').run(String(messageId), Number(id));
}

export function deleteTimer(id) {
  db().prepare('DELETE FROM timers WHERE id = ?').run(Number(id));
}

export function timerById(id) {
  return db().prepare('SELECT * FROM timers WHERE id = ?').get(Number(id)) ?? null;
}

export function cancelTimer(id) {
  return (
    db()
      .prepare("UPDATE timers SET status = 'cancelled', fired_at = ? WHERE id = ? AND status = 'running'")
      .run(Date.now(), Number(id)).changes > 0
  );
}

function dueTimers(now) {
  return db()
    .prepare(
      "SELECT * FROM timers WHERE status = 'running' AND ends_at <= ? ORDER BY ends_at LIMIT 50",
    )
    .all(now);
}

/** Claim a row so two overlapping ticks can never send the same ping twice. */
function claimTimer(id) {
  return (
    db()
      .prepare("UPDATE timers SET status = 'firing', attempts = attempts + 1 WHERE id = ? AND status = 'running'")
      .run(Number(id)).changes > 0
  );
}

function releaseTimer(id) {
  db().prepare("UPDATE timers SET status = 'running' WHERE id = ? AND status = 'firing'").run(Number(id));
}

function finishTimer(id) {
  db()
    .prepare("UPDATE timers SET status = 'done', fired_at = ? WHERE id = ?")
    .run(Date.now(), Number(id));
}

function resetFiringTimers() {
  const changed = db().prepare("UPDATE timers SET status = 'running' WHERE status = 'firing'").run().changes;

  if (changed > 0) logger.warn(`Re-queued ${changed} timer(s) interrupted by a restart`);
}

function pruneOldTimers(now = Date.now()) {
  db()
    .prepare("DELETE FROM timers WHERE status IN ('done', 'cancelled') AND fired_at < ?")
    .run(now - KEEP_FINISHED_MS);
}

function expiryText(row) {
  const label = row.label ? `: **${row.label}**` : '!';

  return `⏰ <@${row.user_id}> انتهى المؤقت${label}`;
}

async function resolveChannel(client, channelId) {
  return (
    client.channels.cache.get(String(channelId)) ??
    (await client.channels.fetch(String(channelId)).catch(() => null))
  );
}

/**
 * Sends the expiry ping and turns the original countdown message into a
 * finished one. Returns `{ delivered, permanent }`; a permanent failure (the
 * channel is gone or the bot lost access) should not be retried.
 */
async function fireTimer(client, row) {
  const channel = await resolveChannel(client, row.channel_id);

  if (!channel || typeof channel.send !== 'function') {
    return { delivered: false, permanent: true };
  }

  try {
    await channel.send({
      content: expiryText(row),
      allowedMentions: { parse: [], users: [String(row.user_id)] },
    });
  } catch (error) {
    const code = Number(error?.code);
    const permanent = [10003, 50001, 50013].includes(code);

    logger.warn(`Could not post timer #${row.id} in ${row.channel_id}: ${error.message}`);

    return { delivered: false, permanent };
  }

  // The button and the live countdown are stale now. Editing is cosmetic, so a
  // deleted message or a missing permission must not affect the ping above.
  if (row.message_id) {
    const message = await channel.messages?.fetch?.(String(row.message_id)).catch(() => null);

    if (message && message.author?.id === client.user?.id) {
      const stamp = Math.floor(Number(row.ends_at) / 1000);
      const label = row.label ? ` — **${row.label}**` : '';

      await message
        .edit({
          content: `⏰ **انتهى المؤقت**${label} · <t:${stamp}:f>`,
          components: [],
          allowedMentions: { parse: [] },
        })
        .catch(() => null);
    }
  }

  return { delivered: true, permanent: false };
}

/** Posts every timer that is due. Exported so a test can drive it with a fake client. */
export async function processDueTimers(client, now = Date.now()) {
  const due = dueTimers(now);
  let processed = 0;

  for (const row of due) {
    if (!claimTimer(row.id)) continue;

    let outcome = { delivered: false, permanent: false };

    try {
      outcome = await fireTimer(client, row);
    } catch (error) {
      logger.warn(`Timer #${row.id} failed: ${error.message}`);
    }

    // claimTimer already added this attempt, so row.attempts is the count from
    // before it. Keep retrying a transient failure for a couple of ticks.
    if (outcome.delivered || outcome.permanent || row.attempts + 1 >= MAX_ATTEMPTS) {
      finishTimer(row.id);
    } else {
      releaseTimer(row.id);
    }

    processed += 1;
  }

  return processed;
}

export async function handleTimerButton(interaction) {
  const id = Number(String(interaction.customId).slice(TIMER_BUTTON_PREFIX.length));
  const row = timerById(id);

  if (!row || row.status !== 'running') {
    await interaction
      .reply({ content: 'هذا المؤقت انتهى أو أُلغي من قبل.', flags: MessageFlags.Ephemeral })
      .catch(() => null);
    return;
  }

  if (row.user_id !== interaction.user.id) {
    await interaction
      .reply({ content: 'هذا المؤقت مو لك — صاحبه بس يقدر يلغيه.', flags: MessageFlags.Ephemeral })
      .catch(() => null);
    return;
  }

  if (!cancelTimer(id)) {
    await interaction
      .reply({ content: 'المؤقت انتهى أو أُلغي قبل لحظة.', flags: MessageFlags.Ephemeral })
      .catch(() => null);
    return;
  }

  const label = row.label ? ` — **${row.label}**` : '';

  await interaction
    .update({
      content: `⏹️ **انلغى المؤقت** — <@${row.user_id}>${label}`,
      components: [],
      allowedMentions: { parse: [] },
    })
    .catch(() => null);
}

export function startTimerScheduler(client, intervalMs = 1000) {
  resetFiringTimers();
  pruneOldTimers();

  const tick = () =>
    processDueTimers(client).catch((error) => logger.error('Timer scheduler tick failed', error));

  tick();

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  logger.info(`Timer scheduler running (checks every ${Math.round(intervalMs / 1000)}s)`);
  return timer;
}
