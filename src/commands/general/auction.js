import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { formatNumber } from '../../lib/activity-format.js';
import { COLORS, embed } from '../../lib/embeds.js';
import { createLogger } from '../../lib/logger.js';
import { errorReply, infoReply, okReply, warnReply } from '../../lib/replies.js';
import {
  DEFAULT_DURATION_HOURS,
  LOT_STATUS_LABELS,
  MAX_DURATION_HOURS,
  MIN_DURATION_HOURS,
  attachLotMessage,
  auctionChannelId,
  cancelLot,
  createLot,
  liveLot,
  lotById,
  lotEmbed,
  lotsAwaitingDelivery,
  markDelivered,
  previewLot,
  recentLots,
  refundSoldLot,
  resolveChannel,
  resultEmbed,
  setAuctionChannel,
  settleLot,
  soldHistory,
  suggestStart,
} from '../../services/auctions.js';
import { CHARACTERS } from '../../services/character-store.js';
import { storeCatalog } from '../../services/store.js';

const logger = createLogger('auction');

const PREVIEW_PREFIX = 'auction:send:';
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const pendingPreviews = new Map();

function prunePreviews(now = Date.now()) {
  for (const [token, entry] of pendingPreviews) {
    if (now - entry.createdAt > PREVIEW_TTL_MS) pendingPreviews.delete(token);
  }

  // A runaway admin should not be able to grow the map without bound.
  while (pendingPreviews.size > 200) {
    pendingPreviews.delete(pendingPreviews.keys().next().value);
  }
}

function createErrorMessage(created) {
  const messages = {
    busy: 'فيه مزاد شغّال. سكّره أو ألغِه قبل مزاد جديد.',
    title: 'اكتب اسم القطعة.',
    start: 'سعر البداية لازم يكون رقم صحيح أكبر من صفر.',
    reserve: 'السعر الاحتياطي لازم يكون أكبر من أو يساوي سعر البداية.',
    'reserve-unreachable':
      `السعر الاحتياطي أعلى من أغنى رصيد في السيرفر (**${formatNumber(created.richest ?? 0)}**)، ` +
      'فالمزاد ما راح ينباع. نزّله لنحو نصف أغنى رصيد.',
    'start-unreachable':
      `سعر البداية أعلى من أغنى رصيد في السيرفر (**${formatNumber(created.richest ?? 0)}**).`,
    duration: `المدة من ${MIN_DURATION_HOURS} إلى ${MAX_DURATION_HOURS} ساعة.`,
    image: 'رابط الصورة لازم يبدأ بـ http أو https.',
    'unknown-item': 'المنتج مو موجود في المتجر. تحقق من المفتاح.',
    'disabled-item': 'المنتج مخفي من المتجر.',
    'manual-item': 'هذا المنتج يحتاج إدخال من العضو، فانزله كقطعة خاصة.',
    'unknown-character': 'الشخصية مو موجودة.',
  };

  return errorReply('ما انفتح المزاد', messages[created.reason] ?? 'تحقق من الخيارات.');
}

const SUBCOMMANDS = new Set([
  'view',
  'history',
  'list',
  'channel',
  'drop',
  'cancel',
  'close',
  'deliver',
  'refund',
]);

const SUBCOMMAND_ALIASES = {
  show: 'view',
  current: 'view',
  lots: 'list',
  status: 'list',
  ch: 'channel',
  set: 'channel',
  start: 'drop',
  new: 'drop',
  end: 'close',
  settle: 'close',
  stop: 'cancel',
  delivered: 'deliver',
  handover: 'deliver',
  return: 'refund',
};

const ADMIN_SUBCOMMANDS = new Set(['list', 'channel', 'drop', 'cancel', 'close', 'deliver', 'refund']);

const TYPE_CHOICES = [
  { name: 'قطعة خاصة (تسليم يدوي)', value: 'custom' },
  { name: 'منتج من المتجر (خلفية أو لقب)', value: 'catalog' },
  { name: 'شخصية', value: 'character' },
];

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

function subcommandOf(ctx) {
  if (ctx.isSlash) return ctx.getSubcommand() ?? 'view';

  const raw = String(ctx.args[0] ?? '').toLowerCase();
  const mapped = SUBCOMMAND_ALIASES[raw] ?? raw;

  return SUBCOMMANDS.has(mapped) ? mapped : 'view';
}

function prefixRest(ctx) {
  const raw = String(ctx.args[0] ?? '').toLowerCase();
  const mapped = SUBCOMMAND_ALIASES[raw] ?? raw;

  return SUBCOMMANDS.has(mapped) ? ctx.args.slice(1) : ctx.args;
}

function canManage(ctx) {
  return Boolean(ctx.member?.permissions?.has(PermissionFlagsBits.ManageGuild));
}

async function requireManageServer(ctx) {
  if (canManage(ctx)) return true;

  await ctx.fail(
    ephemeral(errorReply('صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تدير المزاد.')),
  );

  return false;
}

function lotIdOption(ctx) {
  if (ctx.isSlash) return ctx.getInteger('id') ?? null;

  const value = Number.parseInt(String(prefixRest(ctx)[0] ?? ''), 10);

  return Number.isInteger(value) && value > 0 ? value : null;
}

function statusLine(lot) {
  const status = LOT_STATUS_LABELS[lot.status] ?? lot.status;

  if (lot.status === 'sold' && !lot.deliveredAt) {
    return `${status} · بانتظار التسليم`;
  }

  if (lot.status === 'sold' && lot.deliveredAt) return `${status} · انسلّم`;

  return status;
}

/** A short line in the auction channel so the result is not only an edit. */
async function announceResult(client, lot, text) {
  await resolveChannel(client, lot.channelId)
    .then((channel) => {
      if (!channel?.isTextBased?.()) return null;

      return channel.send({ content: text, allowedMentions: { parse: [] } });
    })
    .catch((error) => logger.warn(`Could not announce auction #${lot.id}: ${error.message}`));
}

async function editLotCard(client, lot) {
  const channel = await resolveChannel(client, lot.channelId ?? auctionChannelId(lot.guildId));
  const message = channel?.isTextBased?.()
    ? await channel.messages.fetch(lot.messageId).catch(() => null)
    : null;

  if (!message) return;

  const card = lot.status === 'live' ? lotEmbed(lot) : resultEmbed(lot);

  await message.edit({ embeds: [card] }).catch(() => {});
}

/* ── Handlers ─────────────────────────────────────────────────────────────── */

async function handleView(ctx) {
  const lot = liveLot(ctx.guildId);

  if (!lot) {
    await ctx.reply(
      infoReply(
        'ما فيه مزاد شغّال',
        auctionChannelId(ctx.guildId)
          ? 'انتبه لقناة المزايدات.'
          : 'ما فيه قناة مزايدات بعد — استخدم `/auction channel` (إدارة السيرفر).',
      ),
    );
    return;
  }

  const channelId = lot.channelId ?? auctionChannelId(ctx.guildId);

  await ctx.reply({
    embeds: [lotEmbed(lot)],
    ...(channelId ? { content: `قناة المزاد: <#${channelId}>` } : {}),
    allowedMentions: { parse: [] },
  });
}

async function handleHistory(ctx) {
  const lots = soldHistory(ctx.guildId, 10);

  if (lots.length === 0) {
    await ctx.reply(infoReply('سجل المزادات فاضي', 'ما فيه مزاد منباع بعد.'));
    return;
  }

  const lines = lots.map(
    (lot) =>
      `**#${lot.id}** · ${lot.title} · <@${lot.winnerId}> · ` +
      `**${formatNumber(lot.winningBid)}** · <t:${Math.floor((lot.soldAt ?? lot.updatedAt) / 1000)}:d>`,
  );

  await ctx.reply({
    embeds: [
      embed({
        title: '🏁 سجل المزادات',
        description: lines.join('\n'),
        color: COLORS.primary,
      }),
    ],
    allowedMentions: { parse: [] },
  });
}

async function handleList(ctx) {
  const lots = recentLots(ctx.guildId, 10);

  if (lots.length === 0) {
    await ctx.reply(infoReply('ما فيه مزادات', 'ما انفتح أي مزاد في هذا السيرفر بعد.'));
    return;
  }

  const lines = lots.map((lot) => {
    const winner = lot.winnerId ? ` · <@${lot.winnerId}>` : '';
    const amount = lot.winningBid ? ` · **${formatNumber(lot.winningBid)}**` : '';

    return `**#${lot.id}** · ${lot.title} · ${statusLine(lot)}${winner}${amount}`;
  });

  await ctx.reply({
    embeds: [embed({ title: '📋 المزادات الأخيرة', description: lines.join('\n'), color: COLORS.muted })],
    allowedMentions: { parse: [] },
  });
}

async function handleChannel(ctx) {
  if (ctx.isSlash) {
    const channel = ctx.getChannel('channel');

    if (!channel) {
      const current = auctionChannelId(ctx.guildId);

      await ctx.reply(
        infoReply('قناة المزايدات', current ? `<#${current}>` : 'ما فيه قناة محددة بعد.'),
      );
      return;
    }

    if (!channel.isTextBased?.() || channel.isThread?.()) {
      await ctx.fail(ephemeral(errorReply('قناة غير صالحة', 'اختر قناة نصية عادية، مو ثريد.')));
      return;
    }

    const missing = ['SendMessages', 'EmbedLinks', 'ReadMessageHistory', 'ManageMessages'].filter(
      (name) => !channel.permissionsFor(ctx.guild.members.me)?.has(PermissionFlagsBits[name]),
    );

    setAuctionChannel(ctx.guildId, channel.id);

    await ctx.reply(
      okReply(
        'انضبطت قناة المزايدات',
        `<#${channel.id}>\n` +
          'أرقام الأعضاء هناك صارت مزايدات، والبوت يحذف رسائل المزايدة بعد تسجيلها.' +
          (missing.length ? `\nناقصني صلاحيات: ${missing.join('، ')}.` : ''),
      ),
    );
    return;
  }

  const arg = prefixRest(ctx)[0];

  if (!arg) {
    const current = auctionChannelId(ctx.guildId);

    await ctx.reply(infoReply('قناة المزايدات', current ? `<#${current}>` : 'ما فيه قناة محددة بعد.'));
    return;
  }

  const id = String(arg).replace(/[<#>]/g, '');
  const channel = ctx.guild.channels.cache.get(id) ?? (await ctx.guild.channels.fetch(id).catch(() => null));

  if (!channel?.isTextBased?.() || channel.isThread?.()) {
    await ctx.fail(errorReply('قناة غير صالحة', 'اختر قناة نصية عادية، مو ثريد.'));
    return;
  }

  setAuctionChannel(ctx.guildId, channel.id);

  await ctx.reply(okReply('انضبطت قناة المزايدات', `<#${channel.id}>`));
}

async function handleDrop(ctx) {
  if (!ctx.isSlash) {
    await ctx.reply(
      infoReply('استخدم الأمر السلاش', 'المزاد يحتاج خيارات كثيرة: `/auction drop`.'),
    );
    return;
  }

  const channelId = auctionChannelId(ctx.guildId);

  if (!channelId) {
    await ctx.fail(
      ephemeral(errorReply('ما فيه قناة مزايدات', 'حدد القناة أول بأمر `/auction channel`.')),
    );
    return;
  }

  const channel = await resolveChannel(ctx.client, channelId);

  if (!channel?.isTextBased?.()) {
    await ctx.fail(ephemeral(errorReply('قناة المزايدات مفقودة', 'حدد قناة ثانية بأمر `/auction channel`.')));
    return;
  }

  const type = ctx.getString('type') ?? 'custom';
  const hours = ctx.getInteger('hours') ?? DEFAULT_DURATION_HOURS;
  const itemKey = ctx.getString('key') ?? null;
  const characterId = ctx.getString('character') ?? null;
  const startOption = ctx.getInteger('start');
  const suggested = suggestStart(ctx.guildId, { itemKey, characterId });

  if (!startOption && !suggested) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'اكتب سعر البداية',
          'القطعة مو في المتجر، فما عندي سعر أقترح منه. حدد `start` بنفسك.',
        ),
      ),
    );
    return;
  }

  if (hours < MIN_DURATION_HOURS || hours > MAX_DURATION_HOURS) {
    await ctx.fail(
      ephemeral(
        errorReply('مدة غير صالحة', `المدة من ${MIN_DURATION_HOURS} إلى ${MAX_DURATION_HOURS} ساعة.`),
      ),
    );
    return;
  }

  const options = {
    guildId: ctx.guildId,
    lotType: type,
    title: ctx.getString('title'),
    description: ctx.getString('description'),
    imageUrl: ctx.getString('image'),
    itemKey,
    characterId,
    startPrice: startOption ?? suggested.suggested,
    reservePrice: ctx.getInteger('reserve') ?? null,
    durationHours: hours,
    createdBy: ctx.user.id,
  };

  const preview = previewLot(options);

  if (!preview.ok) {
    await ctx.fail(ephemeral(createErrorMessage(preview)));
    return;
  }

  prunePreviews();

  const token = randomBytes(9).toString('base64url');
  pendingPreviews.set(token, {
    userId: ctx.user.id,
    guildId: ctx.guildId,
    channelId: channel.id,
    options,
    createdAt: Date.now(),
  });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PREVIEW_PREFIX}${token}`)
      .setLabel('إرسال')
      .setEmoji('📤')
      .setStyle(ButtonStyle.Success),
  );

  const hint = preview.suggested && !startOption
    ? `\nسعر البداية **${formatNumber(preview.lot.startPrice)}** (المتجر **${formatNumber(preview.suggested.price)}**).`
    : '';

  await ctx.reply(
    ephemeral({
      content:
        '👀 **معاينة المزاد** — تشوفها إنت بس، وما اننشرت بعد.\n' +
        `راح تنزل في <#${channel.id}> لما تضغط **إرسال**.${hint}`,
      embeds: [lotEmbed(preview.lot)],
      components: [row],
      allowedMentions: { parse: [] },
    }),
  );
}

/** The "إرسال" button on the ephemeral preview: creates and posts the lot. */
async function handlePreviewSend(interaction, client) {
  const token = String(interaction.customId).slice(PREVIEW_PREFIX.length);
  const pending = pendingPreviews.get(token);

  if (!pending) {
    await interaction
      .reply({
        ...infoReply('المعاينة انتهت', 'أعد تشغيل `/auction drop` عشان تنزل المزاد.'),
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => null);
    return;
  }

  if (interaction.user.id !== pending.userId || interaction.guildId !== pending.guildId) {
    await interaction
      .reply({
        ...errorReply('هذي المعاينة مو لك', 'شغّل `/auction drop` عشان تسوي معاينتك.'),
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => null);
    return;
  }

  if (Date.now() - pending.createdAt > PREVIEW_TTL_MS) {
    pendingPreviews.delete(token);

    await interaction
      .update({
        ...errorReply('انتهت المعاينة', 'أعد تشغيل `/auction drop` عشان تنزل المزاد.'),
        embeds: [],
        components: [],
      })
      .catch(() => null);
    return;
  }

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    pendingPreviews.delete(token);

    await interaction
      .update({
        ...errorReply('صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تنشر المزاد.'),
        embeds: [],
        components: [],
      })
      .catch(() => null);
    return;
  }

  pendingPreviews.delete(token);
  await interaction.deferUpdate();

  const channel = await resolveChannel(client, pending.channelId);

  if (!channel?.isTextBased?.()) {
    await interaction.editReply({
      ...errorReply('قناة المزايدات مفقودة', 'حدد قناة ثانية بأمر `/auction channel`.'),
      embeds: [],
      components: [],
    });
    return;
  }

  const created = createLot(pending.options);

  if (!created.ok) {
    await interaction.editReply({ ...createErrorMessage(created), embeds: [], components: [] });
    return;
  }

  const lot = created.lot;

  let message;

  try {
    message = await channel.send({
      embeds: [lotEmbed(lot)],
      allowedMentions: { parse: [] },
    });
    await message.pin().catch(() => {});
  } catch (error) {
    logger.warn(`Could not post auction #${lot.id}: ${error.message}`);
    cancelLot(pending.guildId, lot.id);

    await interaction.editReply({
      ...errorReply('ما قدرت أنشر المزاد', 'تأكد إن عندي صلاحية الكتابة والتثبيت في القناة.'),
      embeds: [],
      components: [],
    });
    return;
  }

  attachLotMessage(pending.guildId, lot.id, channel.id, message.id);

  const url = `https://discord.com/channels/${pending.guildId}/${channel.id}/${message.id}`;
  const hint = created.suggested
    ? `\nسعر البداية **${formatNumber(lot.startPrice)}** (المتجر **${formatNumber(created.suggested.price)}**).`
    : '';

  await interaction.editReply({
    ...okReply('انفتح المزاد', `**${lot.title}** · ${created.hours} ساعة${hint}\n${url}`),
    embeds: [],
    components: [],
  });
}

async function handleCancel(ctx, client) {
  const id = lotIdOption(ctx);
  const lot = id ? lotById(ctx.guildId, id) : liveLot(ctx.guildId);

  if (!lot) {
    await ctx.fail(ephemeral(errorReply('ما فيه مزاد', 'ما لقيت مزاد بهذا الرقم.')));
    return;
  }

  const result = cancelLot(ctx.guildId, lot.id);

  if (!result.ok) {
    await ctx.fail(
      ephemeral(errorReply('ما انلغى', result.reason === 'not-live' ? 'هذا المزاد مو شغّال.' : 'جرّب مرة ثانية.')),
    );
    return;
  }

  await editLotCard(client, result.lot);

  if (result.bidderId) {
    await announceResult(
      client,
      result.lot,
      `↩️ **${result.lot.title}** — انلغى المزاد، وانرجعت **${formatNumber(result.refunded)}** عملة لـ <@${result.bidderId}>.`,
    );
  }

  await ctx.reply(
    okReply(
      'انلغى المزاد',
      result.refunded
        ? `وانرجعت **${formatNumber(result.refunded)}** عملة لصاحب أعلى مزايدة.`
        : 'ما كان فيه مزايدة محجوزة.',
    ),
  );
}

async function handleClose(ctx, client) {
  const id = lotIdOption(ctx);
  const target = id ? lotById(ctx.guildId, id) : liveLot(ctx.guildId);

  if (!target) {
    await ctx.fail(ephemeral(errorReply('ما فيه مزاد', 'ما لقيت مزاد بهذا الرقم.')));
    return;
  }

  await ctx.defer({ ephemeral: true });

  const result = await settleLot(target.id, { client, force: true });

  if (!result.ok) {
    await ctx.editReply(errorReply('ما انسكّر', 'هذا المزاد مو شغّال.'));
    return;
  }

  const lot = result.lot;
  await editLotCard(client, lot);

  const line =
    result.outcome === 'sold' || result.outcome === 'awaiting'
      ? `🏁 **${lot.title}** — فاز <@${lot.winnerId}> بـ **${formatNumber(lot.winningBid)}** عملة.`
      : result.outcome === 'unsold'
        ? lot.closeReason === 'reserve'
          ? `↩️ **${lot.title}** — ما وصل السعر الاحتياطي.`
          : `— **${lot.title}** — انتهى بدون مزايدات.`
        : result.outcome === 'refunded'
          ? `↩️ **${lot.title}** — الفائز يملك المنتج، فانرجعت عملاته.`
          : `⚠️ **${lot.title}** — تعذّر التسليم، فانرجعت العملات.`;

  await announceResult(client, lot, line);

  await ctx.editReply(
    okReply(
      'انسكّر المزاد',
      result.outcome === 'sold' || result.outcome === 'awaiting'
        ? `الفائز <@${lot.winnerId}> بـ **${formatNumber(lot.winningBid)}** عملة.`
        : 'ما انباع، وارتجعت الحجوزات.',
    ),
  );
}

async function handleDeliver(ctx, client) {
  const id = lotIdOption(ctx);
  const target = id
    ? lotById(ctx.guildId, id)
    : lotsAwaitingDelivery(ctx.guildId, 1)[0];

  if (!target) {
    await ctx.fail(ephemeral(infoReply('ما فيه شي بانتظار التسليم', 'كل المزادات المنباعة انسلّمت.')));
    return;
  }

  const result = markDelivered(ctx.guildId, target.id);

  if (!result.ok) {
    await ctx.fail(
      ephemeral(errorReply('ما انسلّم', result.reason === 'not-sold' ? 'هذا المزاد مو منباع.' : 'جرّب مرة ثانية.')),
    );
    return;
  }

  await editLotCard(client, result.lot);

  if (result.lot.winnerId) {
    try {
      const user = await client.users.fetch(result.lot.winnerId);

      await user.send({
        content: `✅ **تم تسليم قطعة المزاد**\n**${result.lot.title}** — استلمتها من الإدارة.`,
        allowedMentions: { parse: [] },
      });
    } catch {
      // A closed DM is not an error.
    }
  }

  await ctx.reply(okReply('تم التسليم', `**${result.lot.title}** انسلّمت لصاحبها.`));
}

async function handleRefund(ctx, client) {
  const id = lotIdOption(ctx);
  const target = id
    ? lotById(ctx.guildId, id)
    : recentLots(ctx.guildId, 50).find((lot) => lot.status === 'sold' && !lot.deliveredAt);

  if (!target) {
    await ctx.fail(ephemeral(infoReply('ما فيه مزاد للاسترجاع', 'ما لقيت مزاد منباع بدون تسليم.')));
    return;
  }

  const result = refundSoldLot(ctx.guildId, target.id);

  if (!result.ok) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'ما انرجع',
          result.reason === 'delivered' ? 'هذا المزاد انسلّم أصلًا.' : 'هذا المزاد مو منباع.',
        ),
      ),
    );
    return;
  }

  await editLotCard(client, result.lot);

  await announceResult(
    client,
    result.lot,
    `↩️ **${result.lot.title}** — انرجعت **${formatNumber(result.refunded)}** عملة لـ <@${result.winnerId}>.`,
  );

  await ctx.reply(
    okReply('انرجع المبلغ', `**${formatNumber(result.refunded)}** عملة رجعت للفائز.`),
  );
}

/* ── Command ──────────────────────────────────────────────────────────────── */

export default {
  data: new SlashCommandBuilder()
    .setName('auction')
    .setDescription('مزاد البرج: قطعة وحدة، مزايدات في قناة مخصصة')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('view').setDescription('اعرض المزاد الشغّال'))
    .addSubcommand((sub) => sub.setName('history').setDescription('سجل المزادات المنباعة'))
    .addSubcommand((sub) => sub.setName('list').setDescription('كل المزادات الأخيرة (إدارة السيرفر)'))
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('حدد قناة المزايدات أو اعرضها (إدارة السيرفر)')
        .addChannelOption((option) =>
          option.setName('channel').setDescription('القناة النصية').setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('drop')
        .setDescription('انزل قطعة للمزاد (إدارة السيرفر)')
        .addStringOption((option) =>
          option
            .setName('type')
            .setDescription('نوع القطعة')
            .setRequired(true)
            .addChoices(...TYPE_CHOICES),
        )
        .addStringOption((option) =>
          option.setName('title').setDescription('اسم القطعة (للقطعة الخاصة إلزامي)').setRequired(false),
        )
        .addStringOption((option) =>
          option.setName('description').setDescription('وصف قصير يظهر في المزاد').setRequired(false),
        )
        .addIntegerOption((option) =>
          option
            .setName('start')
            .setDescription('سعر البداية (إذا تركته والبضاعة في المتجر، البوت يقترح)')
            .setMinValue(1)
            .setRequired(false),
        )
        .addIntegerOption((option) =>
          option.setName('reserve').setDescription('سعر احتياطي: إذا ما وصله ما ينباع').setMinValue(1).setRequired(false),
        )
        .addIntegerOption((option) =>
          option
            .setName('hours')
            .setDescription(`المدة بالساعات (افتراضي ${DEFAULT_DURATION_HOURS})`)
            .setMinValue(MIN_DURATION_HOURS)
            .setMaxValue(MAX_DURATION_HOURS)
            .setRequired(false),
        )
        .addStringOption((option) =>
          option.setName('image').setDescription('رابط صورة للقطعة (اختياري)').setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName('key')
            .setDescription('مفتاح منتج المتجر (لنوع catalog)')
            .setRequired(false)
            .setAutocomplete(true),
        )
        .addStringOption((option) =>
          option
            .setName('character')
            .setDescription('آيدي الشخصية (لنوع character)')
            .setRequired(false)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('cancel')
        .setDescription('ألغِ المزاد الشغّال وارجع الحجز (إدارة السيرفر)')
        .addIntegerOption((option) =>
          option.setName('id').setDescription('رقم المزاد (افتراضي: الشغّال)').setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('close')
        .setDescription('سكّر المزاد الحين (إدارة السيرفر)')
        .addIntegerOption((option) =>
          option.setName('id').setDescription('رقم المزاد (افتراضي: الشغّال)').setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('deliver')
        .setDescription('أكّد تسليم قطعة المزاد (إدارة السيرفر)')
        .addIntegerOption((option) =>
          option.setName('id').setDescription('رقم المزاد (افتراضي: الأقدم بانتظار التسليم)').setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('refund')
        .setDescription('ارجع مبلغ مزاد ما انسلّم (إدارة السيرفر)')
        .addIntegerOption((option) =>
          option.setName('id').setDescription('رقم المزاد (افتراضي: آخر مزاد بدون تسليم)').setRequired(false),
        ),
    ),

  name: 'auction',
  description: 'مزاد البرج: قطعة وحدة ومزايدات في قناة مخصصة',
  category: 'Profile',
  usage:
    'auction [view | history | list | channel [#channel] | drop ... | cancel [id] | close [id] | deliver [id] | refund [id]]',
  cooldown: 3,
  guildOnly: true,

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value ?? '').toLowerCase();

    if (focused.name === 'character') {
      const matches = CHARACTERS.filter(
        (character) =>
          !query ||
          character.id.toLowerCase().includes(query) ||
          character.name.toLowerCase().includes(query),
      );

      await interaction.respond(
        matches.slice(0, 25).map((character) => ({
          name: `${character.name} · ${formatNumber(character.price)} عملة`.slice(0, 100),
          value: character.id,
        })),
      );
      return;
    }

    if (focused.name === 'key') {
      const items = storeCatalog(interaction.guildId)
        .filter((item) => item.enabled && (item.type === 'background' || item.type === 'title'))
        .filter(
          (item) =>
            !query || item.key.toLowerCase().includes(query) || item.name.toLowerCase().includes(query),
        );

      await interaction.respond(
        items.slice(0, 25).map((item) => ({
          name: `${item.name} · ${item.key}`.slice(0, 100),
          value: item.key,
        })),
      );
    }
  },

  async handleButton(interaction, client) {
    if (String(interaction.customId).startsWith(PREVIEW_PREFIX)) {
      await handlePreviewSend(interaction, client);
    }
  },

  async execute(ctx, client) {
    const subcommand = subcommandOf(ctx);

    if (ADMIN_SUBCOMMANDS.has(subcommand) && !(await requireManageServer(ctx))) return;

    switch (subcommand) {
      case 'history':
        return handleHistory(ctx);
      case 'list':
        return handleList(ctx);
      case 'channel':
        return handleChannel(ctx);
      case 'drop':
        return handleDrop(ctx);
      case 'cancel':
        return handleCancel(ctx, client);
      case 'close':
        return handleClose(ctx, client);
      case 'deliver':
        return handleDeliver(ctx, client);
      case 'refund':
        return handleRefund(ctx, client);
      default:
        return handleView(ctx);
    }
  },
};
