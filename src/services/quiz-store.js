import { getDb } from '../lib/db.js';

export const QUIZ_SCORE_KINDS = ['full', 'half', 'wrong'];
export const QUIZ_MAX_CHOICES = 25;
export const QUIZ_MAX_QUESTIONS = 100;
export const QUIZ_MAX_PROMPT = 500;
export const QUIZ_MAX_CHOICE_TEXT = 100;
export const QUIZ_MIN_DURATION = 1;
export const QUIZ_MAX_DURATION = 3600;
export const QUIZ_MIN_END_DELAY = 0;
export const QUIZ_MAX_END_DELAY = 60;

export const DEFAULT_QUIZ_START_EMBED = Object.freeze({
  title: '🧠 اختبار الكويز',
  description: [
    'يا {member}، عندك اختبار قصير.',
    'اضغط زر البدء تحت عشان نبدأ الأسئلة.',
    '',
    'كل سؤال له وقت محدد، وبعد ما تخلص نرجع لك رتبك.',
  ].join('\n'),
  color: 0x5865f2,
  image: null,
  thumbnail: null,
  footer: 'بالتوفيق!',
  buttonLabel: 'ابدأ الكويز',
});

export const DEFAULT_QUIZ_END_EMBED = Object.freeze({
  title: '✅ انتهى الكويز',
  description: 'خلصت الأسئلة! بنرجع لك رتبك بعد شوي ويرسل البوت تقريرك النهائي.',
  color: 0x57f287,
  image: null,
  thumbnail: null,
  footer: null,
});

function parseJson(value, fallback) {
  if (!value) return fallback;

  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function cleanUrl(value) {
  if (value === null || value === undefined) return null;

  const raw = String(value).trim();

  return raw ? raw.slice(0, 1000) : null;
}

export function normalizeQuizEmbed(value, defaults) {
  const source = value && typeof value === 'object' ? value : {};
  const color = Number(source.color);

  const normalized = {
    title: String(source.title ?? defaults.title ?? '').trim().slice(0, 256),
    description: String(source.description ?? defaults.description ?? '')
      .trim()
      .slice(0, 4000),
    color:
      Number.isInteger(color) && color >= 0 && color <= 0xffffff
        ? color
        : defaults.color,
    image: cleanUrl(source.image),
    thumbnail: cleanUrl(source.thumbnail),
    footer: cleanUrl(source.footer),
  };

  if (defaults.buttonLabel !== undefined) {
    normalized.buttonLabel =
      String(source.buttonLabel ?? defaults.buttonLabel ?? '').trim().slice(0, 80) ||
      defaults.buttonLabel;
  }

  return normalized;
}

function mapSettings(row, guildId = null) {
  const startEmbed = normalizeQuizEmbed(
    row ? parseJson(row.start_embed, null) : null,
    DEFAULT_QUIZ_START_EMBED,
  );
  const endEmbed = normalizeQuizEmbed(
    row ? parseJson(row.end_embed, null) : null,
    DEFAULT_QUIZ_END_EMBED,
  );
  const delay = Number(row?.end_delay_seconds);
  const endDelaySeconds =
    Number.isInteger(delay) && delay >= QUIZ_MIN_END_DELAY && delay <= QUIZ_MAX_END_DELAY
      ? delay
      : 5;

  return {
    guildId: row?.guild_id ?? guildId,
    roleId: row?.role_id ?? null,
    channelId: row?.channel_id ?? null,
    reportChannelId: row?.report_channel_id ?? null,
    startEmbed,
    endEmbed,
    endDelaySeconds,
    updatedAt: row?.updated_at ?? null,
  };
}

export function getQuizSettings(guildId) {
  return mapSettings(
    getDb().prepare('SELECT * FROM quiz_settings WHERE guild_id = ?').get(guildId),
    guildId,
  );
}

export function saveQuizSettings(guildId, patch) {
  const current = getQuizSettings(guildId);
  const now = Date.now();
  const roleId = 'roleId' in patch ? patch.roleId ?? null : current.roleId;
  const channelId = 'channelId' in patch ? patch.channelId ?? null : current.channelId;
  const reportChannelId =
    'reportChannelId' in patch ? patch.reportChannelId ?? null : current.reportChannelId;
  const endDelaySeconds =
    'endDelaySeconds' in patch
      ? Math.min(
          QUIZ_MAX_END_DELAY,
          Math.max(QUIZ_MIN_END_DELAY, Math.trunc(Number(patch.endDelaySeconds) || 0)),
        )
      : current.endDelaySeconds;
  const startEmbed =
    'startEmbed' in patch
      ? normalizeQuizEmbed(patch.startEmbed, DEFAULT_QUIZ_START_EMBED)
      : current.startEmbed;
  const endEmbed =
    'endEmbed' in patch
      ? normalizeQuizEmbed(patch.endEmbed, DEFAULT_QUIZ_END_EMBED)
      : current.endEmbed;

  getDb()
    .prepare(
      `INSERT INTO quiz_settings
         (guild_id, role_id, channel_id, report_channel_id, start_embed, end_embed,
          end_delay_seconds, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         role_id = excluded.role_id,
         channel_id = excluded.channel_id,
         report_channel_id = excluded.report_channel_id,
         start_embed = excluded.start_embed,
         end_embed = excluded.end_embed,
         end_delay_seconds = excluded.end_delay_seconds,
         updated_at = excluded.updated_at`,
    )
    .run(
      guildId,
      roleId,
      channelId,
      reportChannelId,
      JSON.stringify(startEmbed),
      JSON.stringify(endEmbed),
      endDelaySeconds,
      now,
    );

  return getQuizSettings(guildId);
}

// --- questions --------------------------------------------------------------

function mapChoice(row) {
  return {
    id: row.id,
    questionId: row.question_id,
    position: row.position,
    text: row.text,
    scoreKind: QUIZ_SCORE_KINDS.includes(row.score_kind) ? row.score_kind : 'wrong',
  };
}

function mapQuestion(row, choices = []) {
  return {
    id: row.id,
    guildId: row.guild_id,
    position: row.position,
    prompt: row.prompt,
    durationSeconds: row.duration_seconds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    choices,
  };
}

export function listQuizQuestions(guildId) {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM quiz_questions WHERE guild_id = ? ORDER BY position ASC, id ASC')
    .all(guildId);
  const choiceRows = db
    .prepare(
      `SELECT c.*
       FROM quiz_choices c
       JOIN quiz_questions q ON q.id = c.question_id
       WHERE q.guild_id = ?
       ORDER BY c.question_id ASC, c.position ASC, c.id ASC`,
    )
    .all(guildId);
  const byQuestion = new Map();

  for (const row of choiceRows) {
    const list = byQuestion.get(row.question_id) ?? [];
    list.push(mapChoice(row));
    byQuestion.set(row.question_id, list);
  }

  return rows.map((row) => mapQuestion(row, byQuestion.get(row.id) ?? []));
}

export function getQuizQuestion(guildId, id) {
  const row = getDb()
    .prepare('SELECT * FROM quiz_questions WHERE guild_id = ? AND id = ?')
    .get(guildId, id);

  if (!row) return null;

  const choices = getDb()
    .prepare('SELECT * FROM quiz_choices WHERE question_id = ? ORDER BY position ASC, id ASC')
    .all(row.id)
    .map(mapChoice);

  return mapQuestion(row, choices);
}

function writeChoices(db, questionId, choices) {
  const insert = db.prepare(
    'INSERT INTO quiz_choices (question_id, position, text, score_kind) VALUES (?, ?, ?, ?)',
  );

  choices.forEach((choice, index) => {
    insert.run(
      questionId,
      index,
      String(choice.text).trim().slice(0, QUIZ_MAX_CHOICE_TEXT),
      QUIZ_SCORE_KINDS.includes(choice.scoreKind) ? choice.scoreKind : 'wrong',
    );
  });
}

export function createQuizQuestion(guildId, { prompt, durationSeconds, choices }) {
  const db = getDb();
  const now = Date.now();
  const max = db
    .prepare('SELECT MAX(position) AS value FROM quiz_questions WHERE guild_id = ?')
    .get(guildId);
  const position = (max?.value === null || max?.value === undefined ? -1 : Number(max.value)) + 1;

  db.exec('BEGIN');

  try {
    const info = db
      .prepare(
        `INSERT INTO quiz_questions
           (guild_id, position, prompt, duration_seconds, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guildId,
        position,
        String(prompt).trim().slice(0, QUIZ_MAX_PROMPT),
        Math.trunc(Number(durationSeconds) || 30),
        now,
        now,
      );
    const id = Number(info.lastInsertRowid);
    writeChoices(db, id, choices);
    db.exec('COMMIT');
    return getQuizQuestion(guildId, id);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function updateQuizQuestion(guildId, id, { prompt, durationSeconds, choices }) {
  const existing = getQuizQuestion(guildId, id);

  if (!existing) return null;

  const db = getDb();
  const now = Date.now();

  db.exec('BEGIN');

  try {
    db.prepare(
      `UPDATE quiz_questions
       SET prompt = ?, duration_seconds = ?, updated_at = ?
       WHERE guild_id = ? AND id = ?`,
    ).run(
      String(prompt).trim().slice(0, QUIZ_MAX_PROMPT),
      Math.trunc(Number(durationSeconds) || 30),
      now,
      guildId,
      id,
    );
    db.prepare('DELETE FROM quiz_choices WHERE question_id = ?').run(id);
    writeChoices(db, id, choices);
    db.exec('COMMIT');
    return getQuizQuestion(guildId, id);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function deleteQuizQuestion(guildId, id) {
  const existing = getQuizQuestion(guildId, id);

  if (!existing) return false;

  const db = getDb();

  db.exec('BEGIN');

  try {
    db.prepare('DELETE FROM quiz_choices WHERE question_id = ?').run(id);
    db.prepare('DELETE FROM quiz_questions WHERE guild_id = ? AND id = ?').run(guildId, id);
    db.exec('COMMIT');
    return true;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Moves a question one slot up or down by swapping positions with its neighbour. */
export function moveQuizQuestion(guildId, id, direction) {
  const rows = getDb()
    .prepare('SELECT id, position FROM quiz_questions WHERE guild_id = ? ORDER BY position ASC, id ASC')
    .all(guildId);
  const index = rows.findIndex((row) => row.id === id);

  if (index < 0) return false;

  const target = direction === 'up' ? index - 1 : index + 1;

  if (target < 0 || target >= rows.length) return false;

  const a = rows[index];
  const b = rows[target];
  const db = getDb();
  const now = Date.now();

  db.exec('BEGIN');

  try {
    // Reorder the whole list from the swapped order, which also repairs any
    // duplicate positions left by older writes.
    const ordered = [...rows];
    ordered[index] = b;
    ordered[target] = a;

    const update = db.prepare(
      'UPDATE quiz_questions SET position = ?, updated_at = ? WHERE guild_id = ? AND id = ?',
    );
    ordered.forEach((row, orderedIndex) => {
      update.run(orderedIndex, now, guildId, row.id);
    });
    db.exec('COMMIT');
    return true;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// --- sessions ---------------------------------------------------------------

function mapSession(row) {
  if (!row) return null;

  return {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    roleId: row.role_id,
    channelId: row.channel_id,
    reportChannelId: row.report_channel_id ?? null,
    status: row.status,
    originalRoleIds: parseJson(row.original_role_ids, []),
    hadQuizRole: Boolean(row.had_quiz_role),
    questions: parseJson(row.questions_json, []),
    answers: parseJson(row.answers_json, []),
    currentIndex: row.current_index,
    startMessageId: row.start_message_id ?? null,
    startedBy: row.started_by ?? null,
    startedAt: row.started_at ?? null,
    endedAt: row.ended_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createQuizSession({
  id,
  guildId,
  userId,
  roleId,
  channelId,
  reportChannelId = null,
  originalRoleIds = [],
  hadQuizRole = false,
  questions = [],
  startedBy = null,
}) {
  const now = Date.now();

  getDb()
    .prepare(
      `INSERT INTO quiz_sessions
         (id, guild_id, user_id, role_id, channel_id, report_channel_id, status,
          original_role_ids, had_quiz_role, questions_json, answers_json, started_by,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'preparing', ?, ?, ?, '[]', ?, ?, ?)`,
    )
    .run(
      id,
      guildId,
      userId,
      roleId,
      channelId,
      reportChannelId,
      JSON.stringify(originalRoleIds),
      hadQuizRole ? 1 : 0,
      JSON.stringify(questions),
      startedBy,
      now,
      now,
    );

  return getQuizSession(id);
}

export function getQuizSession(id) {
  return mapSession(getDb().prepare('SELECT * FROM quiz_sessions WHERE id = ?').get(id));
}

export function getOpenQuizSessionForUser(guildId, userId) {
  const row = getDb()
    .prepare(
      `SELECT * FROM quiz_sessions
       WHERE guild_id = ? AND user_id = ?
         AND status NOT IN ('finished', 'aborted')
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(guildId, userId);

  return mapSession(row);
}

const SESSION_COLUMNS = {
  status: 'status',
  reportChannelId: 'report_channel_id',
  answers: 'answers_json',
  currentIndex: 'current_index',
  startMessageId: 'start_message_id',
  startedAt: 'started_at',
  endedAt: 'ended_at',
};

/** Atomically moves a pending session to active; null when another click won. */
export function markQuizSessionStarted(id) {
  const now = Date.now();
  const info = getDb()
    .prepare(
      `UPDATE quiz_sessions
       SET status = 'active', current_index = 0, started_at = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .run(now, now, id);

  return info.changes > 0 ? getQuizSession(id) : null;
}

export function updateQuizSession(id, patch) {
  const sets = [];
  const values = [];

  for (const [key, column] of Object.entries(SESSION_COLUMNS)) {
    if (!(key in patch)) continue;

    let value = patch[key];

    if (key === 'answers') value = JSON.stringify(Array.isArray(value) ? value : []);
    if (value === undefined) value = null;

    sets.push(`${column} = ?`);
    values.push(value);
  }

  if (sets.length === 0) return getQuizSession(id);

  sets.push('updated_at = ?');
  values.push(Date.now());
  values.push(id);

  getDb()
    .prepare(`UPDATE quiz_sessions SET ${sets.join(', ')} WHERE id = ?`)
    .run(...values);

  return getQuizSession(id);
}

export function listUnfinishedQuizSessions(guildId = null) {
  const db = getDb();

  if (guildId) {
    return db
      .prepare(
        `SELECT * FROM quiz_sessions
         WHERE guild_id = ? AND status NOT IN ('finished', 'aborted')
         ORDER BY created_at ASC`,
      )
      .all(guildId)
      .map(mapSession);
  }

  return db
    .prepare(
      `SELECT * FROM quiz_sessions
       WHERE status NOT IN ('finished', 'aborted')
       ORDER BY created_at ASC`,
    )
    .all()
    .map(mapSession);
}
