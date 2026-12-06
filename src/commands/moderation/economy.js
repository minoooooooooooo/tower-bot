import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { formatNumber } from '../../lib/activity-format.js';
import { COLORS, embed } from '../../lib/embeds.js';
import { errorReply } from '../../lib/replies.js';
import { resolveChannel } from '../../lib/resolve.js';
import {
  DEFAULT_PERIOD,
  economySnapshot,
  economyTimeZone,
  getEconomySettings,
  markReportPosted,
  resolvePeriod,
  setEconomyChannel,
} from '../../services/economy.js';
import { economyReportPayload } from '../../services/economy-card.js';
import { done, fail } from './_shared.js';

const PERIOD_CHOICES = [
  { name: 'آخر 30 يومًا', value: '30d' },
  { name: 'الشهر الماضي', value: 'month' },
];

const MODES = new Map([
  ['show', 'show'],
  ['status', 'show'],
  ['post', 'post'],
  ['publish', 'post'],
  ['log', 'log'],
  ['channel', 'log'],
  ['report', 'report'],
  ['report-channel', 'report'],
]);

const OFF_WORDS = ['off', 'none', 'clear', 'disable', 'مسح', 'إيقاف', 'ايقاف'];

function normalizePeriod(value) {
  const raw = String(value ?? '').trim().toLowerCase();

  if (raw === '30' || raw === '30d') return '30d';
  if (raw === 'month' || raw === 'شهر') return 'month';

  return null;
}

/** `show|post|log|report`, an optional period, and the leftover token. */
function parsePrefix(args) {
  const tokens = [...args];
  let mode = 'show';

  if (tokens[0] && MODES.has(String(tokens[0]).toLowerCase())) {
    mode = MODES.get(String(tokens[0]).toLowerCase());
    tokens.shift();
  }

  let period = null;
  const rest = [];

  for (const token of tokens) {
    const value = normalizePeriod(token);

    if (value && !period) {
      period = value;
      continue;
    }

    rest.push(token);
  }

  return { mode, period, rest };
}

function percent(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';

  return `${Math.round(Number(value) * 100)}%`;
}

function decimal(value) {
  return (Number(value) || 0).toLocaleString('en-US', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function usage(ctx) {
  if (ctx.isSlash) {
    return 'استخدم `/economy`، أو `/economy post`، أو `/economy log channel:#سجل`، أو `/economy report channel:#تقارير`.';
  }

  return (
    `\`${config.prefix}economy\` · \`${config.prefix}economy post\` · ` +
    `\`${config.prefix}economy log #سجل\` · \`${config.prefix}economy report #تقارير\`.`
  );
}

async function requireManageServer(ctx) {
  if (ctx.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;

  await fail(ctx, 'صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تقرأ اقتصاد السيرفر أو تضبط قنواته.');

  return false;
}

/** The public log only gets embeds; the report also uploads a PNG. */
async function requireSendable(ctx, channel, { attach = false } = {}) {
  if (!channel?.isTextBased?.() || channel.isDMBased?.()) {
    await fail(ctx, 'مو قناة نصية', 'اختر قناة عادية في السيرفر.');
    return false;
  }

  const me = ctx.guild.members?.me;
  const permissions = me ? channel.permissionsFor?.(me) : null;

  const needed = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
  ];

  if (attach) needed.push(PermissionFlagsBits.AttachFiles);

  if (permissions && !permissions.has(needed)) {
    await fail(
      ctx,
      'ما أقدر أرسل هناك',
      `أحتاج **عرض القنوات** و**إرسال الرسائل** و**إرفاق الروابط**${
        attach ? ' و**إرفاق الملفات**' : ''
      } في ${channel}.`,
    );
    return false;
  }

  return true;
}

function snapshotEmbed(snapshot, label) {
  const notes = snapshot.notes?.length
    ? snapshot.notes.map((entry) => `• ${entry}`).join('\n')
    : 'كل المؤشرات داخل النطاق المستهدف.';

  return embed({
    title: `اقتصاد العملات · ${label}`,
    description: notes,
    color: COLORS.primary,
    fields: [
      {
        name: 'المتداول',
        value: `**${formatNumber(snapshot.circulating)}**\n${formatNumber(snapshot.holders)} عضو`,
        inline: true,
      },
      { name: 'المطبوع', value: `**${formatNumber(snapshot.minted)}**`, inline: true },
      { name: 'المحروق', value: `**${formatNumber(snapshot.burned)}**`, inline: true },
      { name: 'نسبة الحرق', value: `**${percent(snapshot.burnRatio)}**`, inline: true },
      { name: 'أغنى 10%', value: `**${percent(snapshot.top10Share)}**`, inline: true },
      { name: 'الوسيط', value: `**${formatNumber(snapshot.median)}**`, inline: true },
      {
        name: 'دخل الأسبوع الوسيط',
        value: `**${decimal(snapshot.medianWeekly)}**`,
        inline: true,
      },
      { name: 'مشترون', value: `**${formatNumber(snapshot.buyers)}**`, inline: true },
      {
        name: 'تحويلات',
        value: `**${formatNumber(snapshot.transferVolume)}** · ${formatNumber(snapshot.transferCount)} حركة`,
        inline: true,
      },
    ],
    footer: `${snapshot.days} يومًا · ${formatNumber(snapshot.transactions)} حركة في السجل`,
  });
}

/** Shared by slash and prefix: set or clear one of the two channels. */
async function saveChannel(ctx, kind, token = null) {
  const label = kind === 'report' ? 'التقرير الشهري' : 'السجل العلني';

  if (ctx.isSlash) {
    const channel = ctx.getChannel('channel');

    if (!channel) {
      setEconomyChannel(ctx.guildId, kind, null);
      await done(ctx, `${label} مقفّل`, 'ما عاد ينشر في أي قناة.');
      return;
    }

    if (!(await requireSendable(ctx, channel, { attach: kind === 'report' }))) return;

    setEconomyChannel(ctx.guildId, kind, channel.id);
    await done(
      ctx,
      `تم حفظ ${label}`,
      kind === 'report'
        ? `البطاقة الشهرية تننشر في ${channel} أول كل شهر.`
        : `التحويلات والمشتريات تنكتب في ${channel}.`,
    );
    return;
  }

  const raw = String(token ?? '').trim();

  if (!raw || OFF_WORDS.includes(raw.toLowerCase())) {
    setEconomyChannel(ctx.guildId, kind, null);
    await done(ctx, `${label} مقفّل`, 'ما عاد ينشر في أي قناة.');
    return;
  }

  const channel = await resolveChannel(ctx.guild, raw).catch(() => null);

  if (!channel) {
    await fail(
      ctx,
      'قناة غير معروفة',
      `ما لقيت \`${raw}\`. منشنها كـ \`#channel\` أو الصق آيديها.`,
    );
    return;
  }

  if (!(await requireSendable(ctx, channel, { attach: kind === 'report' }))) return;

  setEconomyChannel(ctx.guildId, kind, channel.id);
  await done(
    ctx,
    `تم حفظ ${label}`,
    kind === 'report'
      ? `البطاقة الشهرية تننشر في ${channel} أول كل شهر.`
      : `التحويلات والمشتريات تنكتب في ${channel}.`,
  );
}

async function postReport(ctx, period) {
  const timeZone = economyTimeZone(ctx.guildId);
  const window = resolvePeriod(period, { timeZone });
  const settings = getEconomySettings(ctx.guildId);
  const targetId = settings.reportChannelId ?? ctx.channelId;

  const channel =
    ctx.guild.channels.cache.get(targetId) ??
    (await ctx.guild.channels.fetch(targetId).catch(() => null));

  if (!channel?.isTextBased?.()) {
    await ctx.fail(
      errorReply('ما لقيت القناة', 'اضبط قناة التقارير بـ `/economy report channel:#قناة`.'),
    );
    return;
  }

  if (ctx.isSlash) await ctx.defer();

  const snapshot = economySnapshot(ctx.guildId, window);
  const payload = economyReportPayload(snapshot, { label: window.label, timeZone });

  try {
    await channel.send(payload);
  } catch {
    await ctx.fail(
      errorReply(
        'ما قدرت أنشر البطاقة',
        `ديسكورد رفض الإرسال في ${channel}. تأكد من صلاحياتي هناك.`,
      ),
    );
    return;
  }

  // A manual post of a finished month is that month's publication: the
  // scheduler must not repeat it half an hour later.
  if (window.period === 'month' && settings.reportChannelId === channel.id) {
    markReportPosted(ctx.guildId, window.key);
  }

  await ctx.editReply({
    content: `✅ **نُشرت نشرة ${window.label}** في ${channel}.`,
    allowedMentions: { parse: [] },
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('economy')
    .setDescription('أرقام اقتصاد العملات: المتداول والمطبوع والمحروق ودخل الأعضاء')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('show')
        .setDescription('اعرض أرقام الفترة')
        .addStringOption((option) =>
          option
            .setName('period')
            .setDescription('الفترة (الافتراضي: آخر 30 يومًا)')
            .addChoices(...PERIOD_CHOICES)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('post')
        .setDescription('انشر بطاقة التقرير الآن في قناة التقارير')
        .addStringOption((option) =>
          option
            .setName('period')
            .setDescription('الفترة (الافتراضي: آخر 30 يومًا)')
            .addChoices(...PERIOD_CHOICES)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('log')
        .setDescription('قناة السجل العلني للتحويلات والمشتريات (اتركها فاضية تقفلها)')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('قناة السجل')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('report')
        .setDescription('قناة التقرير الشهري (اتركها فاضية تقفلها)')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('قناة التقارير')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false),
        ),
    ),

  name: 'economy',
  aliases: ['econ'],
  description: 'أرقام اقتصاد العملات: المتداول والمطبوع والمحروق ودخل الأعضاء',
  category: 'Economy',
  usage: 'economy [show|post|log|report] [30d|month] [#channel]',
  cooldown: 5,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    if (!(await requireManageServer(ctx))) return;

    const parsed = ctx.isSlash
      ? {
          mode: ctx.getSubcommand() ?? 'show',
          period: normalizePeriod(ctx.getString('period')),
          rest: [],
        }
      : parsePrefix(ctx.args);

    if (parsed.mode === 'log' || parsed.mode === 'report') {
      await saveChannel(ctx, parsed.mode, parsed.rest[0] ?? null);
      return;
    }

    if (parsed.mode === 'post') {
      await postReport(ctx, parsed.period ?? DEFAULT_PERIOD);
      return;
    }

    if (parsed.rest.length > 0) {
      await ctx.fail(errorReply('وسائط غير معروفة', usage(ctx)));
      return;
    }

    const timeZone = economyTimeZone(ctx.guildId);
    const window = resolvePeriod(parsed.period ?? DEFAULT_PERIOD, { timeZone });
    const snapshot = economySnapshot(ctx.guildId, window);

    if (ctx.isSlash) await ctx.defer();

    await ctx.editReply({ embeds: [snapshotEmbed(snapshot, window.label)] });
  },
};
