import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { formatNumber } from '../../lib/activity-format.js';
import { COLORS, embed } from '../../lib/embeds.js';
import { attachPager, pagerMessage, withPager } from '../../lib/pager.js';
import { errorReply } from '../../lib/replies.js';
import { resolveUser } from '../../lib/resolve.js';
import { displayNameOf } from '../../lib/targets.js';
import { linkedPoints } from '../../services/ebot-vex.js';
import {
  COIN_PAGE_SIZE,
  COIN_TYPE_LABELS,
  spendingHistory,
  spendingTotals,
} from '../../services/coin-ledger.js';
import {
  ensureCoinBackfill,
  getProfile,
  settleProfile,
} from '../../services/profile-store.js';

/**
 * `/spending` is the outflow view of the same ledger `/coin-log` reads. It
 * answers "where did this member's coins go?" without making staff filter a
 * mixed history by hand: purchases, sent transfers and auction holds, with the
 * refunds and outbid releases subtracted from the total.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const PERIODS = {
  all: { label: 'كل الوقت', ms: null },
  '7d': { label: 'آخر 7 أيام', ms: 7 * DAY_MS },
  '30d': { label: 'آخر 30 يوم', ms: 30 * DAY_MS },
};

const PERIOD_ALIASES = {
  all: 'all',
  ever: 'all',
  everything: 'all',
  lifetime: 'all',
  '7d': '7d',
  '7': '7d',
  week: '7d',
  weekly: '7d',
  '30d': '30d',
  '30': '30d',
  month: '30d',
  monthly: '30d',
};

const PERIOD_CHOICES = [
  { name: PERIODS.all.label, value: 'all' },
  { name: PERIODS['7d'].label, value: '7d' },
  { name: PERIODS['30d'].label, value: '30d' },
];

const LRM = '\u200E';

function normalizePeriod(value) {
  return PERIOD_ALIASES[String(value ?? '').trim().toLowerCase()] ?? null;
}

function parsePage(value) {
  const number = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(number) && number > 0 ? number : 1;
}

function looksLikeUser(token) {
  return /^<@!?\d+>$/.test(String(token ?? '')) || /^\d{17,20}$/.test(String(token ?? ''));
}

function short(value, max = 32) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatSigned(value) {
  const number = Math.trunc(Number(value) || 0);
  const sign = number > 0 ? '+' : number < 0 ? '-' : '';

  return `${sign}${Math.abs(number).toLocaleString('en-US')}`;
}

/** `formatNumber` clamps at zero; the net can go negative when a refund lands
 * in the period for a purchase made before it. */
function money(value) {
  const number = Math.trunc(Number(value) || 0);

  return number < 0
    ? `-${Math.abs(number).toLocaleString('en-US')}`
    : number.toLocaleString('en-US');
}

function ago(createdAt) {
  const stamp = Number(createdAt) || 0;
  const minutes = Math.floor(Math.max(0, Date.now() - stamp) / 60_000);

  if (minutes < 1) return 'الآن';
  if (minutes < 60) return `قبل ${minutes}د`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `قبل ${hours}س`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `قبل ${days}ي`;

  return `<t:${Math.floor(stamp / 1000)}:d>`;
}

/** A short "what was it" for each spend type, taken from the ledger detail. */
function describe(row) {
  const detail = row.detail ?? {};

  switch (row.type) {
    case 'purchase': {
      const item = short((detail.itemName ?? detail.itemKey ?? 'منتج').replace(/\s+background$/i, ''));
      const quantity = Number(detail.quantity) || 1;

      return quantity > 1 ? `${item} ×${quantity}` : item;
    }
    case 'transfer_out':
      return detail.toUserId ? `إلى <@${detail.toUserId}>` : 'تحويل';
    case 'transfer_fee':
      return detail.toUserId ? `تحويل إلى <@${detail.toUserId}>` : 'تحويل';
    case 'auction_hold':
      return detail.lotTitle ? short(detail.lotTitle, 24) : 'مزاد';
    default:
      return short(detail.source ?? '');
  }
}

function spendLine(row) {
  const parts = [
    `**${LRM}${formatSigned(row.amount)}**`,
    COIN_TYPE_LABELS[row.type] ?? row.type,
    describe(row),
    `الرصيد **${formatNumber(row.balance_after)}**`,
    ago(row.created_at),
  ].filter(Boolean);

  return `${parts.join(' · ')}${LRM}`;
}

function summaryEmbed({ name, isSelf, period, page, pages, totals, rows, balance }) {
  const lines = rows.length
    ? rows.map(spendLine).join('\n')
    : '_ما فيه مصروفات في هذي المدة._';

  const fields = [
    { name: 'صافي المصروف', value: `**${money(totals.net)}** عملة`, inline: true },
    { name: 'المشتريات', value: `**${formatNumber(totals.purchases)}**`, inline: true },
    { name: 'التحويلات', value: `**${formatNumber(totals.transfers)}**`, inline: true },
    { name: 'المزاد', value: `**${money(totals.auctionNet)}**`, inline: true },
    { name: 'الرصيد', value: `**${formatNumber(balance)}**`, inline: true },
  ];

  if (totals.returned > 0) {
    fields.push({ name: 'انرجع له', value: `**${formatNumber(totals.returned)}**`, inline: true });
  }

  if (totals.adminCut > 0) {
    fields.push({
      name: 'خصومات إدارية',
      value: `**${formatNumber(totals.adminCut)}** · مو محسوبة`,
      inline: true,
    });
  }

  fields.push({ name: 'السجل', value: lines, inline: false });

  return embed({
    title: isSelf ? 'مصروفاتك' : `${name} · المصروفات`,
    description:
      `**${PERIODS[period].label}**` +
      (totals.count ? ` · ${formatNumber(totals.count)} حركة` : ' · ما فيه حركة') +
      ' · الأحدث أولًا',
    color: COLORS.warning,
    fields,
    footer: `صفحة ${formatNumber(page)} / ${formatNumber(pages)} · ${COIN_PAGE_SIZE} في الصفحة`,
  });
}

async function runSpending(ctx, client) {
  let target = ctx.user;
  let period = 'all';
  let page = 1;

  if (ctx.isSlash) {
    target = ctx.getUser('user') ?? ctx.user;
    period = normalizePeriod(ctx.getString('period')) ?? 'all';
    page = ctx.getInteger('page') ?? 1;
  } else {
    const args = [...ctx.args];

    if (args[0] && looksLikeUser(args[0])) {
      const resolved = await resolveUser(client, args[0], ctx.message);

      if (!resolved) {
        await ctx.fail(
          errorReply(
            'عضو غير معروف',
            `منشن العضو أو الصق الآيدي، مثل \`${config.prefix}spending @member\`.`,
          ),
        );
        return;
      }

      target = resolved;
      args.shift();
    }

    const periodIndex = args.findIndex((token) => normalizePeriod(token));

    if (periodIndex >= 0) {
      period = normalizePeriod(args[periodIndex]);
      args.splice(periodIndex, 1);
    }

    page = parsePage(args[0]);
  }

  if (target.id !== ctx.user.id) {
    const allowed = Boolean(ctx.member?.permissions?.has?.(PermissionFlagsBits.ManageGuild));

    if (!allowed) {
      await ctx.fail(
        errorReply(
          'صلاحيات ناقصة',
          'تحتاج **إدارة السيرفر** عشان تشوف مصروفات عضو ثاني.',
        ),
      );
      return;
    }
  }

  if (target.bot) {
    await ctx.fail(errorReply('البوتات ما عندها عملات', 'اختر عضو، مو بوت.'));
    return;
  }

  if (ctx.isSlash) await ctx.defer({ ephemeral: true });

  const since = PERIODS[period].ms ? Date.now() - PERIODS[period].ms : null;

  // Level rewards are applied lazily; settle first so the balance shown here
  // matches `/coins`. The spending rows themselves are unaffected.
  let linked = null;

  try {
    linked = await linkedPoints(client, ctx.guildId);
  } catch {
    // A linked-bot outage must not block the ledger.
  }

  try {
    ensureCoinBackfill(ctx.guildId, linked);
  } catch {
    // A failed one-time import must not block the log.
  }

  settleProfile(ctx.guildId, target.id, linked);

  const profile = getProfile(ctx.guildId, target.id);
  const totals = spendingTotals(ctx.guildId, target.id, { since });
  const pages = Math.max(1, Math.ceil(totals.count / COIN_PAGE_SIZE));
  const startPage = Math.min(page, pages);
  const member = ctx.guild.members.cache.get(target.id) ?? null;
  const name = displayNameOf(target, member);
  const isSelf = target.id === ctx.user.id;

  const render = (current) => {
    const rows = spendingHistory(ctx.guildId, target.id, {
      since,
      limit: COIN_PAGE_SIZE,
      offset: (current - 1) * COIN_PAGE_SIZE,
    });

    return {
      embeds: [
        summaryEmbed({
          name,
          isSelf,
          period,
          page: current,
          pages,
          totals,
          rows,
          balance: profile.coins,
        }),
      ],
      allowedMentions: { parse: [] },
    };
  };

  const sent = await ctx.editReply(
    withPager({ id: 'spending', page: startPage, pages, payload: render(startPage) }),
  );

  await attachPager({
    ctx,
    message: await pagerMessage(ctx, sent),
    id: 'spending',
    pages,
    page: startPage,
    render,
  });
}

export default {
  // The slash version lives in the /محفظة hub (src/commands/hub); this file
  // keeps the prefix command and the handlers the hub runs.
  hub: 'محفظة',
  slashData: new SlashCommandBuilder()
    .setName('spending')
    .setDescription('اعرض إجمالي مصروفات عضو وسجل صرفه')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) =>
      option
        .setName('user')
        .setDescription('العضو المطلوب (الافتراضي: أنت؛ إدارة السيرفر لغيرك)')
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('المدة')
        .addChoices(...PERIOD_CHOICES)
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName('page')
        .setDescription(`رقم الصفحة (${COIN_PAGE_SIZE} عمليات في الصفحة)`)
        .setMinValue(1)
        .setRequired(false),
    ),

  name: 'spending',
  aliases: ['spend', 'spent', 'spendings'],
  description: 'اعرض إجمالي مصروفات عضو وسجل صرفه',
  category: 'Profile',
  usage: 'spending [@member] [all|7d|30d] [page]',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx, client) {
    return runSpending(ctx, client);
  },
};
