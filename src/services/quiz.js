import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { COLORS, embed } from '../lib/embeds.js';
import { createLogger } from '../lib/logger.js';
import {
  applyRoleCreationRule,
  isHideableChannel,
  memberProblem,
  reconcileRole,
  roleProblem,
} from './exile.js';
import {
  DEFAULT_QUIZ_END_EMBED,
  DEFAULT_QUIZ_START_EMBED,
  createQuizSession,
  getOpenQuizSessionForUser,
  getQuizSession,
  getQuizSettings,
  listQuizQuestions,
  listUnfinishedQuizSessions,
  markQuizSessionStarted,
  updateQuizSession,
} from './quiz-store.js';

const logger = createLogger('quiz');

export const QUIZ_PREFIX = 'quiz:';
export const QUIZ_START_PREFIX = 'quiz:start:';
export const QUIZ_ANSWER_PREFIX = 'quiz:answer:';

const SCORE_HALF_UNITS = { full: 2, half: 1, wrong: 0 };

/** In-memory timers/messages for running quizzes. The DB holds the durable row. */
const runs = new Map();
let botClient = null;

export function initQuiz(client) {
  botClient = client ?? null;
}

/* ── Validation helpers ───────────────────────────────────────────────────── */

export function quizRoleProblem(guild, role) {
  if (!role) return 'حدّد رتبة الكويز.';

  return roleProblem(guild, role);
}

export function quizChannelProblem(channel) {
  if (!channel) return 'حدّد روم الكويز.';

  if (channel.type === 4) {
    return 'اختر روم نصية (مو فئة) عشان تنرسل فيها الأسئلة.';
  }

  if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) {
    return 'روم الكويز لازم تكون روم نصية.';
  }

  if (typeof channel.isThread === 'function' && channel.isThread()) {
    return 'روم الكويز لازم تكون روم عادية مو ثريد.';
  }

  if (typeof channel.send !== 'function') {
    return 'ما أقدر أرسل رسائل في هذي القناة.';
  }

  return null;
}

export async function setupQuizRole(guild, role, channel) {
  return reconcileRole(guild, role, [channel.id], {
    reason: `إعداد الكويز: ${role.name}`,
  });
}

/** Applies the quiz role's hides to a newly created channel. */
export async function applyQuizCreationRules(channel) {
  const guild = channel?.guild;

  if (!guild || !isHideableChannel(channel)) return { updated: 0, failed: 0 };

  const settings = getQuizSettings(guild.id);

  if (!settings?.roleId || !settings?.channelId) return { updated: 0, failed: 0 };

  try {
    const role = await resolveRole(guild, settings.roleId);

    if (!role) return { updated: 0, failed: 0 };

    const updated = await applyRoleCreationRule(
      channel,
      role,
      new Set([settings.channelId]),
      `إعداد الكويز: قناة جديدة لـ ${role.name}`,
    );

    return { updated, failed: 0 };
  } catch (error) {
    logger.warn(
      `Could not apply quiz rules to #${channel.name ?? channel.id} in "${guild.name ?? guild.id}": ${error.message}`,
    );
    return { updated: 0, failed: 1 };
  }
}

async function resolveRole(guild, roleId) {
  if (!roleId || !guild) return null;

  return (
    guild.roles?.cache?.get?.(roleId) ??
    (await guild.roles?.fetch?.(roleId).catch(() => null)) ??
    null
  );
}

async function resolveChannel(guild, channelId) {
  if (!channelId || !guild) return null;

  return (
    guild.channels?.cache?.get?.(channelId) ??
    (await guild.channels?.fetch?.(channelId).catch(() => null)) ??
    null
  );
}

async function resolveMember(guild, userId) {
  if (!userId || !guild) return null;

  return (
    guild.members?.cache?.get?.(userId) ??
    (await guild.members?.fetch?.(userId).catch(() => null)) ??
    null
  );
}

async function resolveGuild(guildId) {
  if (!guildId || !botClient) return null;

  const cached = botClient.guilds?.cache?.get?.(guildId) ?? null;

  if (cached) return cached;

  return (await botClient.guilds?.fetch?.(guildId).catch(() => null)) ?? null;
}

/* ── Messages, embeds and scores ──────────────────────────────────────────── */

function formatScore(score) {
  const rounded = Math.round((Number(score) || 0) * 100) / 100;

  return rounded.toFixed(2).replace(/\.?0+$/, '');
}

function applyPlaceholders(text, vars) {
  return String(text ?? '').replace(/\{(\w+)\}/g, (match, key) => {
    const value = vars[key.toLowerCase()];
    return value === undefined || value === null ? match : String(value);
  });
}

function buildConfiguredEmbed(config, defaults, vars) {
  const source = config ?? defaults;
  const title = applyPlaceholders(source.title || defaults.title, vars);
  const description = applyPlaceholders(source.description || defaults.description, vars);
  const footer = source.footer ? applyPlaceholders(source.footer, vars) : null;

  return embed({
    title: title || defaults.title,
    description: description || defaults.description,
    color: source.color ?? defaults.color,
    footer,
    image: source.image || undefined,
    thumbnail: source.thumbnail || undefined,
    timestamp: false,
  });
}

function buildStartComponents(sessionId, buttonLabel) {
  const button = new ButtonBuilder()
    .setCustomId(`${QUIZ_START_PREFIX}${sessionId}`)
    .setLabel(String(buttonLabel || DEFAULT_QUIZ_START_EMBED.buttonLabel).slice(0, 80))
    .setStyle(ButtonStyle.Primary);

  return [new ActionRowBuilder().addComponents(button)];
}

/**
 * Fisher-Yates shuffle used so a quiz question's choices are never presented
 * in the same order they were configured. Returns a new array.
 */
export function shuffleQuizChoices(choices = [], random = Math.random) {
  const copy = Array.isArray(choices) ? [...choices] : [];

  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }

  return copy;
}

function buildQuestionComponents(sessionId, index, choices) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${QUIZ_ANSWER_PREFIX}${sessionId}:${index}`)
    .setPlaceholder('اختر إجابتك')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      choices.map(
        (choice, choiceIndex) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(String(choice.text || `خيار ${choiceIndex + 1}`).slice(0, 100))
            .setValue(String(choiceIndex)),
      ),
    );

  return [new ActionRowBuilder().addComponents(menu)];
}

/**
 * Normalises answers to points out of 10 regardless of the number of
 * questions: every question has equal weight, a full choice earns the whole
 * share and a half choice earns half of it.
 */
export function scoreQuizQuestions(questions = [], answers = []) {
  const list = Array.isArray(questions) ? questions : [];
  const given = Array.isArray(answers) ? answers : [];
  const entries = [];
  let earnedHalfUnits = 0;

  list.forEach((question, index) => {
    const choices = Array.isArray(question?.choices) ? question.choices : [];
    const raw = given[index];
    const choiceIndex = Number.isInteger(raw)
      ? raw
      : Number.isInteger(raw?.choiceIndex)
        ? raw.choiceIndex
        : null;
    const choice =
      choiceIndex !== null && choiceIndex >= 0 && choiceIndex < choices.length
        ? choices[choiceIndex]
        : null;
    const kind = choice && Object.hasOwn(SCORE_HALF_UNITS, choice.scoreKind)
      ? choice.scoreKind
      : 'wrong';
    const halfUnits = choice ? (SCORE_HALF_UNITS[kind] ?? 0) : 0;
    earnedHalfUnits += halfUnits;
    const correctText = choices
      .filter((entry) => entry.scoreKind === 'full')
      .map((entry) => entry.text)
      .join('، ');

    entries.push({
      index,
      prompt: String(question?.prompt ?? ''),
      choice,
      choiceIndex: choice ? choiceIndex : null,
      answered: Boolean(choice),
      kind,
      points: halfUnits / 2,
      correctText,
    });
  });

  const total = list.length;
  const maxHalfUnits = total * 2;
  const score =
    total > 0 ? Math.round((earnedHalfUnits / maxHalfUnits) * 10 * 100) / 100 : 0;
  const counts = {
    correct: entries.filter((entry) => entry.kind === 'full').length,
    half: entries.filter((entry) => entry.kind === 'half').length,
    wrong: entries.filter((entry) => entry.kind === 'wrong').length,
    unanswered: entries.filter((entry) => !entry.answered).length,
  };

  return { entries, total, score, max: 10, counts, earnedHalfUnits, maxHalfUnits };
}

function splitLines(lines, limit = 3500) {
  const chunks = [];
  let current = '';

  for (const rawLine of lines) {
    const line =
      rawLine.length > limit ? `${rawLine.slice(0, limit - 1)}…` : rawLine;
    const candidate = current ? `${current}\n${line}` : line;

    if (candidate.length > limit && current) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }

  if (current) chunks.push(current);

  return chunks;
}

function chunkedEmbeds({ title, color, lines }) {
  if (lines.length === 0) return [];

  const chunks = splitLines(lines);

  return chunks.map((description, chunkIndex) =>
    embed({
      title: chunks.length > 1 ? `${title} (${chunkIndex + 1}/${chunks.length})` : title,
      description,
      color,
      timestamp: false,
    }),
  );
}

function buildQuizReportPayloads({ guild, userId, result, restore }) {
  const summaryLines = [
    `**العضو:** <@${userId}>`,
    `**الدرجة النهائية:** **${formatScore(result.score)} / ${result.max}**`,
    `**صحيحة:** ${result.counts.correct} · **نصف درجة:** ${result.counts.half} · **خاطئة أو بدون إجابة:** ${result.counts.wrong}`,
    `**عدد الأسئلة:** ${result.total}`,
  ];

  if (restore?.missing) {
    summaryLines.push('⚠️ العضو مو موجود في السيرفر الحين، فما قدرت أرجّع رتبه.');
  } else if (restore?.failures?.length > 0) {
    summaryLines.push(
      `⚠️ ما قدرت أرجّع ${restore.failures.length} رتبة: ` +
        restore.failures
          .slice(0, 5)
          .map((entry) => `<@&${entry.roleId}>`)
          .join('، '),
    );
  }

  const summaryColor =
    result.score >= 7.5
      ? COLORS.success
      : result.score >= 5
        ? COLORS.warning
        : COLORS.danger;
  const embeds = [
    embed({
      title: '📋 تقرير الكويز',
      description: summaryLines.join('\n'),
      color: summaryColor,
      footer: guild?.name ? guild.name : undefined,
      timestamp: true,
    }),
  ];

  const correctLines = [];
  const halfLines = [];
  const wrongLines = [];

  for (const entry of result.entries) {
    const number = entry.index + 1;
    const prompt = entry.prompt || '—';

    if (entry.kind === 'full') {
      correctLines.push(
        `✅ **${number}.** ${prompt}\nإجابتك: ${entry.choice?.text ?? '—'}`,
      );
    } else if (entry.kind === 'half') {
      const correct = entry.correctText ? `\nالصحيح: ${entry.correctText}` : '';
      halfLines.push(
        `➗ **${number}.** ${prompt}\nإجابتك: ${entry.choice?.text ?? '—'} (نصف درجة)${correct}`,
      );
    } else {
      const answerText = entry.answered
        ? `إجابتك: ${entry.choice?.text ?? '—'}`
        : 'ما جاوب (انتهى الوقت)';
      const correct = entry.correctText || 'غير محدد';
      wrongLines.push(`❌ **${number}.** ${prompt}\n${answerText}\nالصحيح: ${correct}`);
    }
  }

  embeds.push(
    ...chunkedEmbeds({
      title: `✅ إجابات صحيحة (${correctLines.length})`,
      color: COLORS.success,
      lines: correctLines,
    }),
    ...chunkedEmbeds({
      title: `➗ إجابات بنصف درجة (${halfLines.length})`,
      color: COLORS.warning,
      lines: halfLines,
    }),
    ...chunkedEmbeds({
      title: `❌ إجابات خاطئة أو بدون إجابة (${wrongLines.length})`,
      color: COLORS.danger,
      lines: wrongLines,
    }),
  );

  // One embed per message keeps every payload well under Discord's 6000
  // character total-embeds limit even with the maximum question count.
  const messages = [];

  for (let index = 0; index < embeds.length; index += 1) {
    messages.push({
      ...(index === 0 ? { content: `<@${userId}>` } : {}),
      embeds: [embeds[index]],
      allowedMentions: { parse: [] },
    });
  }

  return messages;
}

/* ── Role swapping ────────────────────────────────────────────────────────── */

async function restoreMemberRoles(guild, session) {
  const member = await resolveMember(guild, session.userId);

  if (!member) return { ok: false, missing: true, failures: [], quizRemoved: false };

  const failures = [];
  let quizRemoved = false;
  const original = Array.isArray(session.originalRoleIds) ? session.originalRoleIds : [];
  const originalSet = new Set(original);
  const me = guild.members?.me ?? null;
  const botTop = me?.roles?.highest?.position ?? 0;

  // Exact restore: drop anything added while the quiz was running (the quiz
  // role itself, or any other manageable role) and put back every original.
  const extraIds = [...(member.roles?.cache?.values?.() ?? [])]
    .filter(
      (role) =>
        role.id !== guild.id &&
        !originalSet.has(role.id) &&
        !role.managed &&
        (role.position ?? 0) < botTop,
    )
    .map((role) => role.id);

  if (extraIds.length > 0) {
    try {
      await member.roles.remove(extraIds, 'انتهاء الكويز');
      if (extraIds.includes(session.roleId)) quizRemoved = true;
    } catch {
      for (const roleId of extraIds) {
        if (!member.roles?.cache?.has?.(roleId)) {
          if (roleId === session.roleId) quizRemoved = true;
          continue;
        }

        try {
          await member.roles.remove(roleId, 'انتهاء الكويز');
          if (roleId === session.roleId) quizRemoved = true;
        } catch (error) {
          failures.push({ roleId, message: error.message });
        }
      }
    }
  }

  const missing = [];

  for (const roleId of original) {
    if (!roleId || roleId === guild.id) continue;
    if (member.roles?.cache?.has?.(roleId)) continue;

    const role = await resolveRole(guild, roleId);

    if (role) missing.push(roleId);
  }

  if (missing.length > 0) {
    try {
      await member.roles.add(missing, 'إرجاع رتب بعد الكويز');
    } catch (bulkError) {
      for (const roleId of missing) {
        if (member.roles?.cache?.has?.(roleId)) continue;

        try {
          await member.roles.add(roleId, 'إرجاع رتب بعد الكويز');
        } catch (error) {
          failures.push({ roleId, message: error.message });
        }
      }
    }
  }

  return { ok: true, missing: false, failures, quizRemoved };
}

/* ── Starting a quiz ──────────────────────────────────────────────────────── */

export async function startQuizForMember(guild, member, { actorId = null } = {}) {
  if (!guild || !member) return { error: 'member' };

  const settings = getQuizSettings(guild.id);

  if (!settings.roleId || !settings.channelId) return { error: 'unconfigured' };

  const role = await resolveRole(guild, settings.roleId);

  if (!role) return { error: 'role-missing' };

  const roleIssue = quizRoleProblem(guild, role);

  if (roleIssue) return { error: 'role-invalid', message: roleIssue };

  const channel = await resolveChannel(guild, settings.channelId);

  if (!channel) return { error: 'channel-missing' };

  const channelIssue = quizChannelProblem(channel);

  if (channelIssue) return { error: 'channel-invalid', message: channelIssue };

  const targetIssue = memberProblem(guild, member);

  if (targetIssue) return { error: 'target-invalid', message: targetIssue };

  const questions = listQuizQuestions(guild.id);

  if (questions.length === 0) return { error: 'no-questions' };

  if (getOpenQuizSessionForUser(guild.id, member.id)) {
    return { error: 'in-progress' };
  }

  let reconcile;

  try {
    reconcile = await setupQuizRole(guild, role, channel);
  } catch (error) {
    return { error: 'setup-failed', message: error.message };
  }

  if (reconcile?.failed?.length > 0) {
    return { error: 'setup-failed', failed: reconcile.failed };
  }

  const me = guild.members?.me ?? null;
  const botTop = me?.roles?.highest?.position ?? 0;
  const memberRoles = [...(member.roles?.cache?.values?.() ?? [])];
  const roleById = new Map(memberRoles.map((entry) => [entry.id, entry]));
  const originalRoleIds = memberRoles
    .map((entry) => entry.id)
    .filter((id) => id !== guild.id);
  const hadQuizRole = originalRoleIds.includes(role.id);
  const removableIds = originalRoleIds.filter((id) => {
    if (id === role.id) return false;

    const entry = roleById.get(id);

    if (!entry || entry.managed) return false;
    if ((entry.position ?? 0) >= botTop) return false;

    return true;
  });

  const snapshot = questions.map((question) => ({
    id: question.id,
    prompt: question.prompt,
    durationSeconds: question.durationSeconds,
    // Shuffle once when the attempt is created and persist that order with the
    // attempt, so the answers and report stay tied to what the member saw.
    choices: shuffleQuizChoices(
      question.choices.map((choice) => ({
        id: choice.id,
        text: choice.text,
        scoreKind: choice.scoreKind,
      })),
    ),
  }));
  const sessionId = randomBytes(6).toString('hex');
  const reportChannelId = settings.reportChannelId || channel.id;

  createQuizSession({
    id: sessionId,
    guildId: guild.id,
    userId: member.id,
    roleId: role.id,
    channelId: channel.id,
    reportChannelId,
    originalRoleIds,
    hadQuizRole,
    questions: snapshot,
    startedBy: actorId,
  });

  const reason = `كويز${actorId ? ` بواسطة ${actorId}` : ''}`;

  try {
    if (removableIds.length > 0) {
      await member.roles.remove(removableIds, reason);
    }

    if (!hadQuizRole) {
      await member.roles.add(role.id, reason);
    }

    const stillHeld = removableIds.filter((id) => member.roles?.cache?.has?.(id));

    if (stillHeld.length > 0) {
      throw new Error('الديسكورد ما شال كل الرتب.');
    }
  } catch (error) {
    await restoreMemberRoles(guild, getQuizSession(sessionId)).catch(() => null);
    updateQuizSession(sessionId, { status: 'aborted', endedAt: Date.now() });
    return { error: 'roles', message: error.message };
  }

  let startMessage = null;

  try {
    const startEmbed = buildConfiguredEmbed(settings.startEmbed, DEFAULT_QUIZ_START_EMBED, {
      member: `<@${member.id}>`,
      user: member.user?.username ?? member.id,
      server: guild.name ?? '',
      seconds: settings.endDelaySeconds,
    });
    startMessage = await channel.send({
      embeds: [startEmbed],
      components: buildStartComponents(sessionId, settings.startEmbed?.buttonLabel),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    await restoreMemberRoles(guild, getQuizSession(sessionId)).catch(() => null);
    updateQuizSession(sessionId, { status: 'aborted', endedAt: Date.now() });
    return { error: 'send', message: error.message };
  }

  const session = updateQuizSession(sessionId, {
    status: 'pending',
    startMessageId: startMessage?.id ?? null,
    reportChannelId,
  });

  return {
    ok: true,
    session,
    channel,
    role,
    removedCount: removableIds.length,
    startMessageId: startMessage?.id ?? null,
  };
}

/* ── Running a quiz ───────────────────────────────────────────────────────── */

async function handleQuestionTimeout(sessionId, index) {
  const run = runs.get(sessionId);

  if (!run || run.currentIndex !== index || run.advancing) return;

  run.advancing = true;
  if (run.timer) clearTimeout(run.timer);
  run.timer = null;

  const session = getQuizSession(sessionId);

  if (!session || session.status !== 'active' || session.currentIndex !== index) return;

  const answers = Array.isArray(session.answers) ? [...session.answers] : [];

  while (answers.length <= index) answers.push(null);
  if (answers[index] === undefined) answers[index] = null;
  updateQuizSession(sessionId, { answers });

  try {
    await run.questionMessage?.edit?.({ components: [] });
  } catch {
    // The message may have been deleted; moving on is still the right call.
  }

  await moveToQuestion(sessionId, index + 1, run.guild);
}

async function moveToQuestion(sessionId, index, guildHint = null) {
  const previous = runs.get(sessionId);

  if (previous?.timer) clearTimeout(previous.timer);
  runs.delete(sessionId);

  const session = getQuizSession(sessionId);

  if (!session || session.status !== 'active') return;

  const guild = guildHint ?? (await resolveGuild(session.guildId));

  if (index >= session.questions.length) {
    // Finishing waits out the closing delay; don't hold the interaction or
    // timeout callback open for that.
    finishQuizSession(sessionId, guild).catch((error) =>
      logger.error(`Could not finish quiz ${sessionId}`, error),
    );
    return;
  }

  const question = session.questions[index];
  updateQuizSession(sessionId, { currentIndex: index });

  const channel = await resolveChannel(guild, session.channelId);

  if (!channel) {
    logger.warn(`Quiz channel ${session.channelId} is missing for session ${sessionId}`);
    await finishQuizSession(sessionId, guild);
    return;
  }

  let message = null;

  try {
    const questionEmbed = embed({
      title: `السؤال ${index + 1} من ${session.questions.length}`,
      description: String(question.prompt ?? ''),
      color: COLORS.primary,
      footer: `⏱️ الوقت: ${question.durationSeconds} ثانية`,
      timestamp: false,
    });
    message = await channel.send({
      embeds: [questionEmbed],
      components: buildQuestionComponents(sessionId, index, question.choices ?? []),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.warn(`Could not send quiz question ${index + 1} for ${sessionId}: ${error.message}`);
    await finishQuizSession(sessionId, guild);
    return;
  }

  const state = {
    guild,
    currentIndex: index,
    advancing: false,
    questionMessage: message,
    timer: null,
  };
  const durationMs = Math.max(1, Number(question.durationSeconds) || 30) * 1000;
  state.timer = setTimeout(() => {
    handleQuestionTimeout(sessionId, index).catch((error) =>
      logger.error(`Quiz timeout failed for ${sessionId}`, error),
    );
  }, durationMs);
  runs.set(sessionId, state);
}

async function finishQuizSession(sessionId, guildHint = null) {
  const session = getQuizSession(sessionId);

  if (!session || ['finished', 'aborted', 'finishing'].includes(session.status)) return;

  const run = runs.get(sessionId);

  if (run?.timer) clearTimeout(run.timer);
  runs.delete(sessionId);
  updateQuizSession(sessionId, { status: 'finishing' });

  const guild = guildHint ?? (await resolveGuild(session.guildId));
  const settings = getQuizSettings(session.guildId);
  const result = scoreQuizQuestions(session.questions, session.answers);
  const channel = await resolveChannel(guild, session.channelId);
  const reportChannel =
    (await resolveChannel(guild, session.reportChannelId || settings.reportChannelId || session.channelId)) ??
    channel;

  if (channel?.send) {
    try {
      const endEmbed = buildConfiguredEmbed(settings.endEmbed, DEFAULT_QUIZ_END_EMBED, {
        member: `<@${session.userId}>`,
        user: session.userId,
        server: guild?.name ?? '',
        score: formatScore(result.score),
        total: String(result.max),
        seconds: String(settings.endDelaySeconds),
      });
      await channel.send({ embeds: [endEmbed], allowedMentions: { parse: [] } });
    } catch (error) {
      logger.warn(`Could not send quiz closing embed for ${sessionId}: ${error.message}`);
    }
  }

  const delaySeconds = Math.max(0, Math.min(60, Number(settings.endDelaySeconds) || 0));

  if (delaySeconds > 0) {
    await new Promise((resolve) => setTimeout(resolve, delaySeconds * 1000));
  }

  let restore = { ok: false, missing: true, failures: [], quizRemoved: false };

  if (guild) {
    try {
      restore = await restoreMemberRoles(guild, session);
    } catch (error) {
      logger.error(`Could not restore quiz roles for ${session.userId}`, error);
      restore = { ok: false, missing: false, failures: [{ roleId: null, message: error.message }] };
    }
  }

  updateQuizSession(sessionId, { status: 'finished', endedAt: Date.now() });

  if (reportChannel?.send) {
    try {
      const payloads = buildQuizReportPayloads({
        guild,
        userId: session.userId,
        result,
        restore,
      });

      for (const payload of payloads) await reportChannel.send(payload);
    } catch (error) {
      logger.warn(`Could not send quiz report for ${sessionId}: ${error.message}`);
    }
  } else {
    logger.warn(`No channel to send the quiz report for session ${sessionId}`);
  }
}

async function recordAnswerAndAdvance(sessionId, index, choiceIndex) {
  const session = getQuizSession(sessionId);

  if (!session || session.status !== 'active' || session.currentIndex !== index) {
    return { ok: false, reason: 'stale' };
  }

  const run = runs.get(sessionId);

  if (run && (run.currentIndex !== index || run.advancing)) {
    return { ok: false, reason: 'stale' };
  }

  const question = session.questions[index];
  const choiceCount = Array.isArray(question?.choices) ? question.choices.length : 0;

  if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex >= choiceCount) {
    return { ok: false, reason: 'choice' };
  }

  if (run) {
    run.advancing = true;
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
  }

  const answers = Array.isArray(session.answers) ? [...session.answers] : [];

  while (answers.length <= index) answers.push(null);
  answers[index] = choiceIndex;
  updateQuizSession(sessionId, { answers });

  return { ok: true, run, question };
}

async function replyEphemeral(interaction, content) {
  try {
    const payload = { content, flags: MessageFlags.Ephemeral };

    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload);
    } else {
      await interaction.reply(payload);
    }
  } catch {
    // The interaction may be gone; nothing else to do.
  }
}

/** Handles the start button and the answer select menus (`quiz:*`). */
export async function handleQuizComponent(interaction, client = null) {
  if (client) botClient = client;

  const customId = String(interaction?.customId ?? '');

  if (!customId.startsWith(QUIZ_PREFIX)) return false;

  if (customId.startsWith(QUIZ_START_PREFIX) && interaction.isButton?.()) {
    const sessionId = customId.slice(QUIZ_START_PREFIX.length);
    const session = getQuizSession(sessionId);

    if (!session || !interaction.guild || interaction.guild.id !== session.guildId) {
      await replyEphemeral(interaction, 'هذا الكويز غير موجود.');
      return true;
    }

    if (interaction.user?.id !== session.userId) {
      await replyEphemeral(interaction, 'هذا الكويز مو لك.');
      return true;
    }

    if (session.status === 'active') {
      await replyEphemeral(interaction, 'الكويز بدأ بالفعل.');
      return true;
    }

    if (session.status === 'finished' || session.status === 'aborted') {
      await replyEphemeral(interaction, 'هذا الكويز انتهى.');
      return true;
    }

    if (session.status !== 'pending') {
      await replyEphemeral(interaction, 'الكويز لسا يجهز، جرّب بعد لحظة.');
      return true;
    }

    const started = markQuizSessionStarted(sessionId);

    if (!started) {
      await replyEphemeral(interaction, 'الكويز بدأ بالفعل.');
      return true;
    }

    try {
      await interaction.deferUpdate();
    } catch {
      // Still move on; the session is already marked active.
    }

    try {
      await interaction.message?.edit?.({ components: [] });
    } catch {
      // The start message may already be gone or not editable.
    }

    await moveToQuestion(sessionId, 0, interaction.guild);
    return true;
  }

  if (customId.startsWith(QUIZ_ANSWER_PREFIX) && interaction.isStringSelectMenu?.()) {
    const rest = customId.slice(QUIZ_ANSWER_PREFIX.length);
    const separator = rest.lastIndexOf(':');
    const sessionId = separator >= 0 ? rest.slice(0, separator) : rest;
    const index = separator >= 0 ? Number.parseInt(rest.slice(separator + 1), 10) : NaN;
    const session = getQuizSession(sessionId);

    if (!session || !interaction.guild || interaction.guild.id !== session.guildId) {
      await replyEphemeral(interaction, 'هذا السؤال انتهى.');
      return true;
    }

    if (interaction.user?.id !== session.userId) {
      await replyEphemeral(interaction, 'هذا السؤال مو لك.');
      return true;
    }

    if (!Number.isInteger(index) || session.status !== 'active') {
      await replyEphemeral(interaction, 'هذا السؤال انتهى.');
      return true;
    }

    const choiceIndex = Number.parseInt(interaction.values?.[0] ?? '', 10);
    const accepted = await recordAnswerAndAdvance(sessionId, index, choiceIndex);

    if (!accepted.ok) {
      await replyEphemeral(
        interaction,
        accepted.reason === 'choice' ? 'خيار غير صالح.' : 'هذا السؤال انتهى.',
      );
      return true;
    }

    try {
      await interaction.deferUpdate();
    } catch {
      // Continue to the next question even if the acknowledgement failed.
    }

    try {
      await interaction.message?.edit?.({ components: [] });
    } catch {
      // Ignore a deleted question message.
    }

    await moveToQuestion(sessionId, index + 1, interaction.guild);
    return true;
  }

  return false;
}

/**
 * Startup cleanup: a restart during a quiz must never leave the member stuck
 * without their roles. Every unfinished attempt is closed and its roles are put
 * back before the scheduler runs.
 */
export async function recoverUnfinishedQuizzes(client) {
  if (client) botClient = client;

  const sessions = listUnfinishedQuizSessions();

  for (const session of sessions) {
    try {
      const guild = await resolveGuild(session.guildId);
      let restore = { ok: false, missing: true, failures: [] };

      if (guild) restore = await restoreMemberRoles(guild, session);

      updateQuizSession(session.id, { status: 'aborted', endedAt: Date.now() });

      if (guild) {
        const channel = await resolveChannel(
          guild,
          session.reportChannelId || session.channelId,
        );

        if (channel?.send) {
          await channel
            .send({
              content: `⚠️ انقطع كويز <@${session.userId}> بسبب إعادة تشغيل البوت، ورجعت رتبه.`,
              allowedMentions: { parse: [] },
            })
            .catch(() => null);
        }
      }

      logger.warn(
        `Recovered unfinished quiz ${session.id} for ${session.userId}` +
          (restore?.missing ? ' (member left the server)' : ''),
      );
    } catch (error) {
      logger.warn(`Could not recover quiz session ${session.id}: ${error.message}`);
    }
  }

  return sessions.length;
}
