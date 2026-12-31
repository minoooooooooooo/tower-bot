import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { formatTimerSpan, parseTimerDuration } from '../../lib/durations.js';
import { errorReply, warnReply } from '../../lib/replies.js';
import {
  MAX_ACTIVE_TIMERS,
  TIMER_BUTTON_PREFIX,
  activeTimerCount,
  attachTimerMessage,
  createTimer,
  deleteTimer,
} from '../../services/timers.js';

/**
 * `/timer` — a flexible countdown.
 *
 * The reply carries Discord's relative timestamp, so the countdown keeps
 * ticking on every client without the bot editing the message. When it ends the
 * scheduler pings whoever started it and turns the original message into a
 * finished one.
 */

function cancelRow(timerId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${TIMER_BUTTON_PREFIX}${timerId}`)
      .setLabel('إلغاء المؤقت')
      .setStyle(ButtonStyle.Danger),
  );
}

function timerContent(userId, endsAt, label, durationMs) {
  const stamp = Math.floor(endsAt / 1000);
  const lines = [
    `⏳ **مؤقت ${formatTimerSpan(durationMs)}** — <@${userId}>`,
    `ينتهي <t:${stamp}:R> · <t:${stamp}:f>`,
  ];

  if (label) lines.push(`> ${label}`);

  return lines.join('\n');
}

/**
 * Slash has one `duration` string. Prefix arguments are split on spaces, so
 * "1 ساعة و30 دقيقة اسم" is rebuilt longest-first: the first prefix that parses
 * as a duration wins and the rest becomes the label.
 */
function readTimerArgs(ctx) {
  if (ctx.isSlash) {
    return {
      rawDuration: (ctx.getString('duration') ?? '').trim(),
      label: (ctx.getString('label') ?? '').trim(),
    };
  }

  const args = ctx.args.map((arg) => String(arg)).filter(Boolean);

  if (args.length === 0) return { rawDuration: '', label: '' };

  for (let size = args.length; size >= 1; size -= 1) {
    const candidate = args.slice(0, size).join(' ');

    if (parseTimerDuration(candidate)) {
      return { rawDuration: candidate, label: args.slice(size).join(' ').trim() };
    }
  }

  return { rawDuration: args[0], label: args.slice(1).join(' ').trim() };
}

export default {
  data: new SlashCommandBuilder()
    .setName('timer')
    .setDescription('شغّل ساعة تنازلية تنبهك لما ينتهي')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('duration')
        .setDescription('المدة، مثل 10m أو 1h30m أو 90s أو 2 ساعة (رقم بدون وحدة = دقائق)')
        .setRequired(true)
        .setMaxLength(40),
    )
    .addStringOption((option) =>
      option.setName('label').setDescription('اسم يظهر مع المؤقت (اختياري)').setRequired(false),
    ),

  name: 'timer',
  aliases: ['تايمر', 'مؤقت', 'countdown', 'ساعة-تنازلية'],
  description: 'شغّل ساعة تنازلية تنبهك لما ينتهي',
  category: 'General',
  usage: 'timer <duration> [label]',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx) {
    const { rawDuration, label } = readTimerArgs(ctx);

    if (!rawDuration) {
      await ctx.fail(
        errorReply(
          'اكتب المدة',
          `مثال: \`/timer duration:10m\` أو \`:-timer 1h30m اسم\` — الرقم بدون وحدة يعني دقائق.`,
        ),
      );
      return;
    }

    const durationMs = parseTimerDuration(rawDuration);

    if (!durationMs) {
      await ctx.fail(
        errorReply(
          'مدة غير صحيحة',
          `\`${rawDuration.slice(0, 30)}\` مو مدة. جرّب \`10m\` أو \`1h30m\` أو \`ساعة و30 دقيقة\`.`,
        ),
      );
      return;
    }

    if (activeTimerCount(ctx.guildId, ctx.user.id) >= MAX_ACTIVE_TIMERS) {
      await ctx.fail(
        warnReply(
          'عندك مؤقتات كثيرة',
          `الحد **${MAX_ACTIVE_TIMERS}** مؤقتات شغالة. ألغِ واحد بزر **إلغاء المؤقت** أو خلّه ينتهي.`,
        ),
      );
      return;
    }

    const cleanLabel = (label ?? '').slice(0, 100).trim();
    const timer = createTimer({
      guildId: ctx.guildId,
      channelId: ctx.channelId,
      userId: ctx.user.id,
      label: cleanLabel,
      durationMs,
    });

    let sent;

    try {
      sent = await ctx.reply({
        content: timerContent(ctx.user.id, timer.endsAt, cleanLabel, durationMs),
        components: [cancelRow(timer.id)],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      // No message means nothing to edit or ping later; do not leave a ghost row.
      deleteTimer(timer.id);
      throw error;
    }

    // A slash reply resolves to an InteractionResponse, not a Message, so the
    // id has to be fetched once before the scheduler can edit it later.
    let message = ctx.isSlash ? null : sent;

    if (ctx.isSlash && ctx.interaction?.fetchReply) {
      message = await ctx.interaction.fetchReply().catch(() => null);
    }

    if (message?.id) attachTimerMessage(timer.id, message.id);
  },
};
