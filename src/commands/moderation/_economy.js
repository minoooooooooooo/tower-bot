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
  setAutoReport,
  setEconomyChannel,
  snapshotFields,
} from '../../services/economy.js';
import { economyReportPayload } from '../../services/economy-card.js';
import {
  MAX_MODEL_PERCENT,
  MIN_MODEL_PERCENT,
  priceModelState,
  resetPriceModels,
  scalePrice,
  setActivePriceModel,
  setPriceModelPercent,
} from '../../services/price-models.js';
import { done, fail, note } from './_shared.js';

const PERIOD_CHOICES = [
  { name: 'آخر يوم', value: 'day' },
  { name: 'آخر أسبوع', value: 'week' },
  { name: 'آخر 30 يومًا', value: '30d' },
  { name: 'الشهر الماضي', value: 'month' },
  { name: 'كل الفترات', value: 'all' },
];

const AUTO_STATES = new Map([
  ['on', 'on'],
  ['enable', 'on'],
  ['enabled', 'on'],
  ['تشغيل', 'on'],
  ['تفعيل', 'on'],
  ['off', 'off'],
  ['disable', 'off'],
  ['disabled', 'off'],
  ['إيقاف', 'off'],
  ['ايقاف', 'off'],
  ['status', 'status'],
  ['show', 'status'],
  ['حالة', 'status'],
  ['الحالة', 'status'],
]);

const MODES = new Map([
  ['show', 'show'],
  ['status', 'show'],
  ['post', 'post'],
  ['publish', 'post'],
  ['auto', 'auto'],
  ['auto-report', 'auto'],
  ['autopublish', 'auto'],
  ['تلقائي', 'auto'],
  ['log', 'log'],
  ['channel', 'log'],
  ['report', 'report'],
  ['report-channel', 'report'],
  ['prices', 'prices'],
  ['price', 'prices'],
  ['model', 'prices'],
  ['أسعار', 'prices'],
  ['اسعار', 'prices'],
  ['price-model', 'price-model'],
  ['model-edit', 'price-model'],
]);

/** Sample list prices shown beside every model, one per tier of the ladder. */
const SAMPLE_PRICES = [
  ['لقب', 50],
  ['إيموجي', 100],
  ['خلفية نادرة', 125],
  ['خلفية ملحمية', 200],
  ['خلفية أسطورية', 325],
  ['شخصية', 500],
];

function priceModelsEmbed(state, note = null) {
  const lines = state.models.map((model) => {
    const mark = model.number === state.active ? '🟢' : '⚪';
    const sample = SAMPLE_PRICES.map(([label, price]) => `${label} ${scalePrice(price, model.percent)}`).join(' · ');

    return `${mark} **${model.number}. ${model.name}** — ${model.percent}%\n${sample}`;
  });

  return embed({
    title: 'نماذج الأسعار',
    color: COLORS.primary,
    description:
      (note ? `${note}\n\n` : '') +
      lines.join('\n\n') +
      '\n\nالنموذج يضرب كل أسعار المتجر والخلفيات والشخصيات والإيجار مرة وحدة. ' +
      'الأسعار اللي حطها مشرف يدويًا ما تتغير.',
    footer: 'إذا نسبة الحرق في التقرير أقل من 60% انتقل للنموذج اللي بعده، وإذا فوق 100% ارجع للي قبله.',
  });
}

/** `/economy prices [model]`: show the models, or switch the active one. */
async function handlePrices(ctx, token = null) {
  const raw = ctx.isSlash ? ctx.getInteger('model') : token;

  if (raw === null || raw === undefined || raw === '') {
    await ctx.reply({ embeds: [priceModelsEmbed(priceModelState(ctx.guildId))] });
    return;
  }

  const result = setActivePriceModel(ctx.guildId, raw);

  if (!result.ok) {
    await fail(ctx, 'نموذج غير موجود', `اختر رقم من 1 إلى ${result.max}.`);
    return;
  }

  const model = result.state.models[result.state.active - 1];

  await ctx.reply({
    embeds: [
      priceModelsEmbed(
        result.state,
        result.previous === result.state.active
          ? `النموذج **${model.name}** شغّال من قبل.`
          : `✅ صارت الأسعار على النموذج **${model.number}. ${model.name}** (${model.percent}%).`,
      ),
    ],
  });
}

/** `/economy price-model <model> <percent|reset>`: retune one model. */
async function handlePriceModel(ctx, rest = []) {
  const number = ctx.isSlash ? ctx.getInteger('model') : rest[0];
  const percentRaw = ctx.isSlash ? ctx.getInteger('percent') : rest[1];

  if (String(number ?? '').toLowerCase() === 'reset') {
    await ctx.reply({ embeds: [priceModelsEmbed(resetPriceModels(ctx.guildId), 'رجعت كل النماذج لنسبها الأصلية.')] });
    return;
  }

  const result = setPriceModelPercent(ctx.guildId, number, percentRaw);

  if (!result.ok) {
    await fail(
      ctx,
      'قيمة غير صحيحة',
      result.reason === 'model'
        ? `رقم النموذج من 1 إلى ${result.max}.`
        : `النسبة من ${MIN_MODEL_PERCENT} إلى ${MAX_MODEL_PERCENT} بالمئة.`,
    );
    return;
  }

  await ctx.reply({ embeds: [priceModelsEmbed(result.state, `✅ النموذج **${number}** صار **${percentRaw}%**.`)] });
}

const OFF_WORDS = ['off', 'none', 'clear', 'disable', 'مسح', 'إيقاف', 'ايقاف'];

function normalizePeriod(value) {
  const raw = String(value ?? '').trim().toLowerCase();

  if (raw === 'day' || raw === 'daily' || raw === '24h' || raw === 'يوم' || raw === 'اليوم') return 'day';
  if (raw === 'week' || raw === 'weekly' || raw === '7d' || raw === 'أسبوع' || raw === 'اسبوع') return 'week';
  if (raw === '30' || raw === '30d') return '30d';
  if (raw === 'month' || raw === 'monthly' || raw === 'شهر' || raw === 'الشهر') return 'month';
  if (raw === 'all' || raw === 'كل' || raw === 'الكل' || raw === 'كل-الفترات') return 'all';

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

function usage(ctx) {
  if (ctx.isSlash) {
    return (
      'استخدم `/economy`، أو `/economy action:post period:…`، أو `/economy action:auto state:…`، ' +
      'أو `/economy action:report channel:#تقارير`.'
    );
  }

  return (
    `\`${config.prefix}economy\` · \`${config.prefix}economy post [يوم|اسبوع|شهر|30d|all]\` · ` +
    `\`${config.prefix}economy auto [on|off|status] [#قناة]\` · \`${config.prefix}economy report #تقارير\`.`
  );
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
  return embed({
    title: `اقتصاد العملات · ${label}`,
    color: COLORS.primary,
    fields: snapshotFields(snapshot),
    footer: `${formatNumber(snapshot.days)} يومًا · ${formatNumber(snapshot.transactions)} حركة مسجّلة`,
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

/** `/economy auto [on|off|status] [#channel]`: the automatic monthly report. */
async function handleAuto(ctx, stateToken = null, channelToken = null) {
  const rawState = ctx.isSlash ? ctx.getString('state') ?? 'status' : stateToken ?? 'status';
  const state = AUTO_STATES.get(String(rawState).trim().toLowerCase()) ?? null;

  if (!state) {
    await fail(ctx, 'حالة غير معروفة', 'استخدم `on` أو `off` أو `status`.');
    return;
  }

  const settings = getEconomySettings(ctx.guildId);

  if (state === 'status') {
    const channel = settings.reportChannelId ? `<#${settings.reportChannelId}>` : 'بدون قناة';
    await note(
      ctx,
      'النشر التلقائي للتقرير',
      `الحالة: **${settings.autoReportEnabled ? 'شغّال' : 'موقف'}** · القناة: ${channel}` +
        (settings.lastReportMonth ? ` · آخر شهر منشور: **${settings.lastReportMonth}**` : '') +
        `\n${settings.autoReportEnabled && settings.reportChannelId ? 'ينشر تلقائيًا أول كل شهر.' : 'شغّله بـ `/economy action:auto state:on`.'}`,
    );
    return;
  }

  if (state === 'off') {
    setAutoReport(ctx.guildId, false);
    await done(ctx, 'النشر التلقائي مقفّل', 'ما عاد ينشر التقرير الشهري لحاله.');
    return;
  }

  // on: optionally set the report channel in the same step.
  let channel = null;

  if (ctx.isSlash) {
    channel = ctx.getChannel('channel') ?? null;
  } else if (channelToken) {
    channel = await resolveChannel(ctx.guild, channelToken).catch(() => null);

    if (!channel) {
      await fail(ctx, 'قناة غير معروفة', `ما لقيت \`${channelToken}\`.`);
      return;
    }
  }

  if (channel) {
    if (!(await requireSendable(ctx, channel, { attach: true }))) return;
    setEconomyChannel(ctx.guildId, 'report', channel.id);
  } else if (!settings.reportChannelId) {
    // No channel configured yet: use the channel the command was written in.
    if (!(await requireSendable(ctx, ctx.channel, { attach: true }))) return;
    setEconomyChannel(ctx.guildId, 'report', ctx.channelId);
  }

  const updated = setAutoReport(ctx.guildId, true);

  await done(
    ctx,
    'النشر التلقائي شغّال',
    `ينشر بطاقة الشهر المنتهي أول كل شهر في <#${updated.reportChannelId}>.`,
  );
}

async function postReport(ctx, period) {
  const timeZone = economyTimeZone(ctx.guildId);
  const window = resolvePeriod(period, { timeZone });
  const settings = getEconomySettings(ctx.guildId);
  const channel = ctx.channel;

  if (!channel?.isTextBased?.()) {
    await ctx.fail(errorReply('ما لقيت القناة', 'اكتب الأمر في قناة نصية بالسيرفر.'));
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
  if (window.period === 'month' && window.key && settings.reportChannelId === channel.id) {
    markReportPosted(ctx.guildId, window.key);
  }

  await ctx.editReply({
    content: `✅ **نُشرت نشرة ${window.label}** في ${channel}.`,
    allowedMentions: { parse: [] },
  });
}

export default {
  // The slash version lives in the /اقتصاد hub (src/commands/hub); this file
  // keeps the prefix command and the handlers the hub runs.
  hub: 'اقتصاد',
  slashData: new SlashCommandBuilder()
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
        .setDescription('انشر بطاقة التقرير الآن في قناتك مع اختيار الفترة')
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
        .setName('auto')
        .setDescription('النشر التلقائي للتقرير أول كل شهر (تشغيل/إيقاف/حالة)')
        .addStringOption((option) =>
          option
            .setName('state')
            .setDescription('الحالة')
            .addChoices(
              { name: 'تشغيل', value: 'on' },
              { name: 'إيقاف', value: 'off' },
              { name: 'الحالة', value: 'status' },
            )
            .setRequired(false),
        )
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('قناة التقرير (اختياري)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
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
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('prices')
        .setDescription('اعرض نماذج الأسعار، أو بدّل النموذج الشغّال')
        .addIntegerOption((option) =>
          option
            .setName('model')
            .setDescription('رقم النموذج اللي تبي تشغّله')
            .setMinValue(1)
            .setMaxValue(4)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('price-model')
        .setDescription('عدّل نسبة نموذج أسعار')
        .addIntegerOption((option) =>
          option.setName('model').setDescription('رقم النموذج').setMinValue(1).setMaxValue(4).setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('percent')
            .setDescription('النسبة من الأسعار الأساسية (100 = بدون تغيير)')
            .setMinValue(MIN_MODEL_PERCENT)
            .setMaxValue(MAX_MODEL_PERCENT)
            .setRequired(true),
        ),
    ),

  name: 'economy',
  aliases: ['econ'],
  description: 'أرقام اقتصاد العملات: المتداول والمطبوع والمحروق ودخل الأعضاء',
  category: 'Economy',
  usage: 'economy [show|post|auto|log|report|prices [1-4]|price-model <1-4> <percent>|price-model reset] [day|week|30d|month|all] [#channel]',
  cooldown: 5,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    const parsed = ctx.isSlash
      ? {
          mode: ctx.getSubcommand() ?? 'show',
          period: normalizePeriod(ctx.getString('period')),
          rest: [],
        }
      : parsePrefix(ctx.args);

    if (parsed.mode === 'prices') {
      await handlePrices(ctx, parsed.rest[0] ?? null);
      return;
    }

    if (parsed.mode === 'price-model') {
      await handlePriceModel(ctx, parsed.rest);
      return;
    }

    if (parsed.mode === 'log' || parsed.mode === 'report') {
      await saveChannel(ctx, parsed.mode, parsed.rest[0] ?? null);
      return;
    }

    if (parsed.mode === 'post') {
      await postReport(ctx, parsed.period ?? DEFAULT_PERIOD);
      return;
    }

    if (parsed.mode === 'auto') {
      await handleAuto(ctx, parsed.rest[0] ?? null, parsed.rest[1] ?? null);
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
