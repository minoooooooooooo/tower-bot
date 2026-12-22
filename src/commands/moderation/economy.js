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
import { done, fail } from './_shared.js';

const PERIOD_CHOICES = [
  { name: 'Last 30 days', value: '30d' },
  { name: 'Last month', value: 'month' },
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
  ['Title', 50],
  ['Emoji', 100],
  ['Rare Background', 125],
  ['Epic Background', 200],
  ['Legendary Background', 325],
  ['Character', 500],
];

const MODEL_LABELS = ['Basic', 'Moderate', 'High', 'Inflation'];

function modelLabel(model) {
  return MODEL_LABELS[model.number - 1] ?? model.name;
}

function priceModelsEmbed(state, note = null) {
  const lines = state.models.map((model) => {
    const mark = model.number === state.active ? '🟢' : '⚪';
    const sample = SAMPLE_PRICES.map(([label, price]) => `${label} ${scalePrice(price, model.percent)}`).join(' · ');

    return `${mark} **${model.number}. ${modelLabel(model)}** — ${model.percent}%\n${sample}`;
  });

  return embed({
    title: 'Price Models',
    color: COLORS.primary,
    description:
      (note ? `${note}\n\n` : '') +
      lines.join('\n\n') +
      '\n\nThe model multiplies every store, background, character, and rent price at once. ' +
      'Prices set manually by a moderator do not change.',
    footer:
      'If the report burn ratio is under 60%, move to the next model; if it is over 100%, move back one.',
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
    await fail(ctx, 'Unknown model', `Choose a number from 1 to ${result.max}.`);
    return;
  }

  const model = result.state.models[result.state.active - 1];

  await ctx.reply({
    embeds: [
      priceModelsEmbed(
        result.state,
        result.previous === result.state.active
          ? `Model **${modelLabel(model)}** is already active.`
          : `✅ Prices now use model **${model.number}. ${modelLabel(model)}** (${model.percent}%).`,
      ),
    ],
  });
}

/** `/economy price-model <model> <percent|reset>`: retune one model. */
async function handlePriceModel(ctx, rest = []) {
  const number = ctx.isSlash ? ctx.getInteger('model') : rest[0];
  const percentRaw = ctx.isSlash ? ctx.getInteger('percent') : rest[1];

  if (String(number ?? '').toLowerCase() === 'reset') {
    await ctx.reply({
      embeds: [priceModelsEmbed(resetPriceModels(ctx.guildId), 'All models were reset to their default percentages.')],
    });
    return;
  }

  const result = setPriceModelPercent(ctx.guildId, number, percentRaw);

  if (!result.ok) {
    await fail(
      ctx,
      'Invalid value',
      result.reason === 'model'
        ? `Model number must be from 1 to ${result.max}.`
        : `Percentage must be from ${MIN_MODEL_PERCENT} to ${MAX_MODEL_PERCENT}.`,
    );
    return;
  }

  await ctx.reply({
    embeds: [priceModelsEmbed(result.state, `✅ Model **${number}** is now **${percentRaw}%**.`)],
  });
}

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

function usage(ctx) {
  if (ctx.isSlash) {
    return 'Use `/economy`, `/economy post`, `/economy log channel:#log`, or `/economy report channel:#reports`.';
  }

  return (
    `\`${config.prefix}economy\` · \`${config.prefix}economy post\` · ` +
    `\`${config.prefix}economy log #log\` · \`${config.prefix}economy report #reports\`.`
  );
}

/** The public log only gets embeds; the report also uploads a PNG. */
async function requireSendable(ctx, channel, { attach = false } = {}) {
  if (!channel?.isTextBased?.() || channel.isDMBased?.()) {
    await fail(ctx, 'Not a text channel', 'Pick a normal server channel.');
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
      'Cannot send there',
      `I need **View Channels**, **Send Messages**, and **Embed Links**${
        attach ? ' and **Attach Files**' : ''
      } in ${channel}.`,
    );
    return false;
  }

  return true;
}

function snapshotEmbed(snapshot, label) {
  return embed({
    title: `Coin Economy · ${label}`,
    color: COLORS.primary,
    fields: snapshotFields(snapshot),
    footer: `${formatNumber(snapshot.days)} days · ${formatNumber(snapshot.transactions)} recorded transactions`,
  });
}

/** Shared by slash and prefix: set or clear one of the two channels. */
async function saveChannel(ctx, kind, token = null) {
  const label = kind === 'report' ? 'Monthly report' : 'Public log';

  if (ctx.isSlash) {
    const channel = ctx.getChannel('channel');

    if (!channel) {
      setEconomyChannel(ctx.guildId, kind, null);
      await done(ctx, `${label} disabled`, 'It will no longer post to any channel.');
      return;
    }

    if (!(await requireSendable(ctx, channel, { attach: kind === 'report' }))) return;

    setEconomyChannel(ctx.guildId, kind, channel.id);
    await done(
      ctx,
      `${label} saved`,
      kind === 'report'
        ? `The monthly card will be posted in ${channel} at the start of each month.`
        : `Transfers and purchases will be posted in ${channel}.`,
    );
    return;
  }

  const raw = String(token ?? '').trim();

  if (!raw || OFF_WORDS.includes(raw.toLowerCase())) {
    setEconomyChannel(ctx.guildId, kind, null);
    await done(ctx, `${label} disabled`, 'It will no longer post to any channel.');
    return;
  }

  const channel = await resolveChannel(ctx.guild, raw).catch(() => null);

  if (!channel) {
    await fail(
      ctx,
      'Unknown channel',
      `Could not find \`${raw}\`. Mention it as \`#channel\` or paste its ID.`,
    );
    return;
  }

  if (!(await requireSendable(ctx, channel, { attach: kind === 'report' }))) return;

  setEconomyChannel(ctx.guildId, kind, channel.id);
  await done(
    ctx,
    `${label} saved`,
    kind === 'report'
      ? `The monthly card will be posted in ${channel} at the start of each month.`
      : `Transfers and purchases will be posted in ${channel}.`,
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
      errorReply('Channel not found', 'Set the report channel with `/economy report channel:#channel`.'),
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
        'Could not post the card',
        `Discord rejected the message in ${channel}. Check my permissions there.`,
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
    content: `✅ **Published the ${window.label} report** in ${channel}.`,
    allowedMentions: { parse: [] },
  });
}

export default {
  // The slash version lives in the /اقتصاد hub (src/commands/hub); this file
  // keeps the prefix command and the handlers the hub runs.
  hub: 'اقتصاد',
  slashData: new SlashCommandBuilder()
    .setName('economy')
    .setDescription('Coin economy numbers: circulating supply, minted, burned, and member income')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('show')
        .setDescription('Show the numbers for the period')
        .addStringOption((option) =>
          option
            .setName('period')
            .setDescription('Period (default: last 30 days)')
            .addChoices(...PERIOD_CHOICES)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('post')
        .setDescription('Post the report card to the report channel now')
        .addStringOption((option) =>
          option
            .setName('period')
            .setDescription('Period (default: last 30 days)')
            .addChoices(...PERIOD_CHOICES)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('log')
        .setDescription('Public transfer and purchase log channel (leave empty to disable)')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Log channel')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('report')
        .setDescription('Monthly report channel (leave empty to disable)')
        .addChannelOption((option) =>
          option
            .setName('channel')
            .setDescription('Report channel')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('prices')
        .setDescription('Show price models, or switch the active model')
        .addIntegerOption((option) =>
          option
            .setName('model')
            .setDescription('Model number to activate')
            .setMinValue(1)
            .setMaxValue(4)
            .setRequired(false),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('price-model')
        .setDescription('Adjust one price model percentage')
        .addIntegerOption((option) =>
          option.setName('model').setDescription('Model number').setMinValue(1).setMaxValue(4).setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('percent')
            .setDescription('Percentage of base prices (100 = unchanged)')
            .setMinValue(MIN_MODEL_PERCENT)
            .setMaxValue(MAX_MODEL_PERCENT)
            .setRequired(true),
        ),
    ),

  name: 'economy',
  aliases: ['econ'],
  description: 'Coin economy numbers: circulating supply, minted, burned, and member income',
  category: 'Economy',
  usage: 'economy [show|post|log|report|prices [1-4]|price-model <1-4> <percent>|price-model reset] [30d|month] [#channel]',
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

    if (parsed.rest.length > 0) {
      await ctx.fail(errorReply('Unknown arguments', usage(ctx)));
      return;
    }

    const timeZone = economyTimeZone(ctx.guildId);
    const window = resolvePeriod(parsed.period ?? DEFAULT_PERIOD, { timeZone });
    const snapshot = economySnapshot(ctx.guildId, window);

    if (ctx.isSlash) await ctx.defer();

    await ctx.editReply({ embeds: [snapshotEmbed(snapshot, window.label)] });
  },
};
