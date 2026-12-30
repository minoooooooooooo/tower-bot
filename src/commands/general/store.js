import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { formatNumber } from '../../lib/activity-format.js';
import { COLORS, embed } from '../../lib/embeds.js';
import {
  PAGER_PAGE_SIZE,
  attachPager,
  pagerMessage,
  withPager,
} from '../../lib/pager.js';
import { errorReply, infoReply } from '../../lib/replies.js';
import { resolveUser } from '../../lib/resolve.js';
import { backgroundById } from '../../services/profile-backgrounds.js';
import { rentDays, rentPrice, rentable } from '../../services/rentals.js';
import {
  STORE_COMING_SOON_BODY,
  STORE_COMING_SOON_TITLE,
  storeOpenFor,
} from '../../services/store-access.js';
import { gameStoreEnabled } from '../../services/game-store.js';
import {
  activeShelf,
  applyDiscount,
  isItemVisible,
  shelfDiscount,
} from '../../services/store-rotation.js';
import {
  auctionedBackgroundKeys,
  memberPurchases,
  storeBalance,
  storeCatalog,
} from '../../services/store.js';
import { STORE_TYPE_LABELS } from '../../services/store-catalog.js';

const TYPE_ORDER = ['background', 'xp', 'behavior', 'title', 'nickname', 'role', 'emoji', 'voice', 'lottery', 'room'];

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

function respond(ctx, payload) {
  return ctx.reply(ctx.isSlash ? ephemeral(payload) : payload);
}

function subcommandOf(ctx) {
  if (ctx.isSlash) return ctx.getSubcommand() ?? 'browse';

  const raw = String(ctx.args[0] ?? '').toLowerCase();

  if (!raw) return 'browse';
  if (['buy', 'purchase', 'get'].includes(raw)) return 'buy';
  if (['owned', 'inventory', 'items', 'purchases', 'bag'].includes(raw)) return 'owned';

  return 'browse';
}

function activityReady() {
  return (
    config.activity.enabled && Boolean(config.clientId) && Boolean(config.activity.clientSecret)
  );
}

function launchRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('store:launch')
      .setLabel('افتح المتجر')
      .setEmoji('🛍️')
      .setStyle(ButtonStyle.Primary),
  );
}

function needsText(item) {
  const needs = item.needs ?? [];
  const parts = [];

  if (needs.includes('name')) parts.push(item.type === 'title' ? 'نص اللقب' : 'اسم');
  if (needs.includes('color')) parts.push('لون اختياري');
  if (needs.includes('image')) parts.push('صورة');

  return parts.length ? ` · يحتاج ${parts.join(' + ')}` : '';
}

function periodLabel(item) {
  if (item.type === 'room') {
    const hours = Math.max(1, Math.trunc(Number(item.rentHours) || 24));
    return hours === 24 ? 'يوم' : hours === 1 ? 'ساعة' : `${hours} ساعة`;
  }

  const days = rentDays(item);
  return days === 7 ? '7 أيام' : `${days} يومًا`;
}

function priceLabel(base, percent) {
  const sale = applyDiscount(base, percent);

  return percent > 0 && sale < base
    ? `~~${formatNumber(base)}~~ ${formatNumber(sale)}`
    : formatNumber(base);
}

function itemLine(item, owned, shelf) {
  const bought = owned?.has(item.key);
  const mark = bought ? '✅' : '•';
  const limit = item.limit > 0 ? ` · أقصى ${item.limit}` : '';
  const stack = item.stackable ? ' لكل وحدة' : '';
  const rent = rentable(item) ? rentPrice(item) : null;
  const percent = shelfDiscount(shelf, item.key);
  const price =
    item.type === 'role' || item.type === 'room'
      ? `إيجار ${periodLabel(item)} ${priceLabel(rent, percent)} عملة`
      : `${priceLabel(item.price, percent)} عملة${stack}${limit}` +
        (rent === null
          ? ''
          : ` · إيجار ${periodLabel(item)} ${priceLabel(rent, percent)} عملة`);

  return (
    `${mark} \`${item.key}\` — **${item.name}** · ${price}` +
    `${bought ? ' · مملوك' : ''}${needsText(item)}`
  );
}

function backgroundLine(item, owned, shelf) {
  const bought = owned?.has(item.key);
  const name = item.name.replace(/\s+background$/i, '');
  const rent = rentPrice(item);
  const percent = shelfDiscount(shelf, item.key);

  return (
    `${bought ? '✅' : '•'} ${name} · ${priceLabel(item.price, percent)}` +
    (rent === null
      ? ''
      : ` · إيجار ${periodLabel(item)} ${priceLabel(rent, percent)} عملة`)
  );
}

/** Catalogue order: groups follow TYPE_ORDER, the same order the old embed used. */
function orderedItems(items) {
  return TYPE_ORDER.flatMap((type) => items.filter((item) => item.type === type));
}

/**
 * The shelf note above the catalogue. `null` when this week has no shelf worth
 * explaining (rotation off, or an empty shelf that hides nothing).
 */
function shelfField(shelf) {
  if (!shelf || (shelf.items.length === 0 && shelf.forced.size === 0)) return null;

  const discounted = shelf.items
    .map((item) => ({ key: item.key, percent: shelfDiscount(shelf, item.key) }))
    .filter((item) => item.percent > 0);
  const parts = [];

  if (discounted.length > 0) {
    const percents = discounted.map((item) => item.percent);
    const low = Math.min(...percents);
    const high = Math.max(...percents);

    parts.push(
      low === high
        ? `خصم **${low}%** على **${discounted.length}** منتجات`
        : `خصومات **${low}–${high}%** على **${discounted.length}** منتجات`,
    );
  } else {
    parts.push('بلا خصومات هذا الأسبوع');
  }

  if (shelf.end) parts.push(`ينتهي <t:${Math.floor(shelf.end / 1000)}:R>`);

  // Manual weeks never hide the rest, and a shelf that hides nothing should not
  // promise that the rest is coming back on Friday.
  const hidden =
    shelf.mode !== 'manual' && shelf.hideRest && (shelf.keys.size > 0 || shelf.forced.size > 0);

  return {
    name: shelf.mode === 'manual' ? `🛍️ ${shelf.name}` : '🛍️ رف الأسبوع',
    value: `${parts.join(' · ')}${hidden ? '\nرف جديد كل جمعة.' : ''}`,
    inline: false,
  };
}

function browsePage(ctx, { items, balance, owned, page, pages, extraRows, shelf, gameNote }) {
  const start = (page - 1) * PAGER_PAGE_SIZE;
  const slice = items.slice(start, start + PAGER_PAGE_SIZE);
  const fields = [{ name: 'رصيدك', value: `**${formatNumber(balance)}** عملة`, inline: true }];
  const note = shelfField(shelf);

  if (note) fields.push(note);

  // Keep same-type items in one field. A group that started on the previous
  // page is marked so the split is obvious.
  for (let index = 0; index < slice.length; ) {
    const type = slice[index].type;
    let end = index;

    while (end < slice.length && slice[end].type === type) end += 1;

    const group = slice.slice(index, end);
    const label = STORE_TYPE_LABELS[type] ?? type;
    const continued = start + index > 0 && items[start + index - 1]?.type === type;

    fields.push({
      name: continued ? `${label} (تابع)` : label,
      value: group
        .map((item) =>
          type === 'background'
            ? backgroundLine(item, owned, shelf)
            : itemLine(item, owned, shelf),
        )
        .join('\n'),
      inline: false,
    });

    index = end;
  }

  if (gameNote) fields.push({ name: '🛒 متجر', value: gameNote, inline: false });

  return withPager({
    id: 'store',
    page,
    pages,
    payload: {
      embeds: [
        embed({
          title: 'المتجر',
          description:
            'اصرف عملات على ترقيات ملفك وسيرفرك. العملات تجيك من المستويات، ' +
            'ويقدر الأعضاء يحوّلون لك منها.',
          color: COLORS.primary,
          fields,
          footer: [
            pages > 1 ? `صفحة ${page} / ${pages}` : null,
            'الشراء من تطبيق المتجر',
          ]
            .filter(Boolean)
            .join(' · '),
        }),
      ],
      allowedMentions: { parse: [] },
    },
    extraRows,
  });
}

/** Items this member holds: a permanent buy or a rental that is still live. */
function heldItems(ctx) {
  const now = Date.now();
  const owned = new Set();
  const rented = new Set();

  for (const row of memberPurchases(ctx.guildId, ctx.user.id)) {
    if (row.mode === 'rent') {
      if (row.rental_status === 'active' && Number(row.expiresAt) > now) {
        rented.add(row.item_key);
      }
    } else {
      owned.add(row.item_key);
    }
  }

  return { owned, rented };
}

async function handleBrowse(ctx) {
  const catalog = storeCatalog(ctx.guildId);
  const shelf = activeShelf(ctx.guildId);
  const auctioned = auctionedBackgroundKeys(ctx.guildId);
  const { owned, rented } = heldItems(ctx);

  // Everything the shop shows this week. A free background (including one a
  // manager set to price 0) is always visible; everything else follows the
  // shelf, and owned/rented items always pass. Auctioned backgrounds never
  // appear in the catalogue again.
  const items = orderedItems(
    catalog.filter((item) => {
      if (!item.enabled) return false;
      if (item.type === 'background' && auctioned.has(item.key)) return false;
      if (item.type === 'background' && Number(item.price) <= 0) return true;

      return isItemVisible(shelf, {
        key: item.key,
        type: item.type,
        owned: owned.has(item.key),
        rented: rented.has(item.key),
      });
    }),
  );
  const balance = storeBalance(ctx.guildId, ctx.user.id);
  const extraRows = activityReady() ? [launchRow()] : [];
  const pages = Math.max(1, Math.ceil(items.length / PAGER_PAGE_SIZE));
  const gameNote = gameStoreEnabled(ctx.guildId)
    ? 'أغراض التحديات (عدسة، مفتاح ذهبي، جرعات، ساعة رملية، دليل سري) في `' +
      `${ctx.isSlash ? '/game-store' : `${config.prefix}game-store`}\`.`
    : null;

  const render = (page) =>
    browsePage(ctx, { items, balance, owned, page, pages, extraRows, shelf, gameNote });
  const sent = await respond(ctx, render(1));

  await attachPager({
    ctx,
    message: await pagerMessage(ctx, sent),
    id: 'store',
    pages,
    render,
  });
}

function detailLine(item, detail) {
  if (!detail) return '';

  if (item?.type === 'role' && detail.roleId) return ` — <@&${detail.roleId}>`;
  if (item?.type === 'emoji' && detail.name) return ` — \`:${detail.name}:\``;
  if (item?.type === 'background' && detail.backgroundId) {
    const design = backgroundById(detail.backgroundId);
    return ` — ${design?.name ?? detail.backgroundId}`;
  }
  if (item?.type === 'title' && detail.title) return ` — “${detail.title}”`;
  if (item?.type === 'xp' && detail.xp) return ` — +${formatNumber(detail.xp)} XP`;
  if (item?.type === 'behavior' && detail.points) return ` — +${formatNumber(detail.points)} نقطة`;

  return '';
}

async function handleOwned(ctx, client) {
  let target = ctx.user;

  if (ctx.isSlash) {
    target = ctx.getUser('user') ?? ctx.user;
  } else if (ctx.args[1]) {
    target = await resolveUser(client, ctx.args[1], ctx.message);

    if (!target) {
      await respond(ctx, errorReply('عضو غير معروف', 'منشن العضو أو الصق الآيدي.'));
      return;
    }
  }

  if (target.id !== ctx.user.id && !ctx.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) {
    await respond(
      ctx,
      errorReply('صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تشوف مشتريات عضو ثاني.'),
    );
    return;
  }

  const purchases = memberPurchases(ctx.guildId, target.id);
  const catalog = new Map(storeCatalog(ctx.guildId).map((item) => [item.key, item]));
  const spent = purchases.reduce((total, row) => total + row.price, 0);
  const pages = Math.max(1, Math.ceil(purchases.length / PAGER_PAGE_SIZE));
  const title = target.id === ctx.user.id ? 'مشترياتك' : `<@${target.id}> · المشتريات`;
  const now = Date.now();

  const render = (page) => {
    const start = (page - 1) * PAGER_PAGE_SIZE;
    const slice = purchases.slice(start, start + PAGER_PAGE_SIZE);
    const lines = slice.map((row) => {
      const item = catalog.get(row.item_key);
      const name = `**${item?.name ?? row.item_key}**`;

      if (row.mode !== 'rent') {
        return `• ${name} — ${formatNumber(row.price)} عملة${detailLine(item, row.detail)}`;
      }

      const live = row.rental_status === 'active' && Number(row.expiresAt) > now;

      return live
        ? `• ${name} — إيجار · ينتهي <t:${Math.floor(Number(row.expiresAt) / 1000)}:R>`
        : `• ${name} — انتهى الإيجار${detailLine(item, row.detail)}`;
    });

    // One renew button per live rental on this page, under the pager.
    const renewButtons = slice
      .filter(
        (row) =>
          row.mode === 'rent' &&
          row.rental_status === 'active' &&
          Number(row.expiresAt) > now,
      )
      .slice(0, 20)
      .map((row) => {
        const item = catalog.get(row.item_key);

        return new ButtonBuilder()
          .setCustomId(`rent:renew:${target.id}:${row.item_key}`)
          .setLabel(`تجديد ${item?.name ?? row.item_key}`.slice(0, 80))
          .setEmoji('♻️')
          .setStyle(ButtonStyle.Secondary);
      });
    const rows = [];

    for (let index = 0; index < renewButtons.length; index += 5) {
      rows.push(new ActionRowBuilder().addComponents(renewButtons.slice(index, index + 5)));
    }

    return withPager({
      id: 'store-owned',
      page,
      pages,
      extraRows: rows,
      payload: {
        embeds: [
          embed({
            title,
            description:
              lines.length > 0
                ? lines.join('\n')
                : `ما اشتريت شي بعد. شوف المعروض بـ \`${ctx.isSlash ? '/store' : `${config.prefix}store`}\`.`,
            color: COLORS.primary,
            footer: [
              purchases.length > 0
                ? `${purchases.length} مشترى · ${formatNumber(spent)} عملة مصروفة`
                : null,
              pages > 1 ? `صفحة ${page} / ${pages}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || undefined,
          }),
        ],
        allowedMentions: { parse: [] },
      },
    });
  };

  const sent = await respond(ctx, render(1));

  await attachPager({
    ctx,
    message: await pagerMessage(ctx, sent),
    id: 'store-owned',
    pages,
    render,
  });
}

/** Buying is Activity-only now; the command keeps a signpost to the app. */
async function handleBuyNotice(ctx) {
  await respond(
    ctx,
    activityReady()
      ? {
          content: 'الشراء صار من تطبيق المتجر بس.\nافتحه بزر **افتح المتجر**.',
          components: [launchRow()],
        }
      : {
          content: 'الشراء من تطبيق المتجر، وهو مو مفعّل في هذا السيرفر حاليًا. كلّم الإدارة.',
        },
  );
}

export default {
  data: new SlashCommandBuilder()
    .setName('store')
    .setDescription('اصرف عملات على ترقيات ملفك وسيرفرك')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('browse').setDescription('اعرض الكتالوج ورصيدك'))
    .addSubcommand((sub) =>
      sub
        .setName('owned')
        .setDescription('اعرض اللي اشتريته')
        .addUserOption((option) =>
          option
            .setName('user')
            .setDescription('مشرف: اعرض عضو ثاني (إدارة السيرفر)')
            .setRequired(false),
        ),
    ),

  name: 'store',
  aliases: ['shop'],
  description: 'اصرف عملات على ترقيات ملفك وسيرفرك',
  category: 'Profile',
  usage: 'store [browse | owned [@member]]',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx, client) {
    const actor =
      ctx.interaction?.memberPermissions ??
      ctx.member ??
      ctx.guild?.members?.cache?.get(ctx.user?.id);

    if (!storeOpenFor(ctx.guildId, actor)) {
      return respond(ctx, infoReply(STORE_COMING_SOON_TITLE, STORE_COMING_SOON_BODY));
    }

    const subcommand = subcommandOf(ctx);

    if (subcommand === 'buy') return handleBuyNotice(ctx);
    if (subcommand === 'owned') return handleOwned(ctx, client);

    return handleBrowse(ctx);
  },
};
