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
import { errorReply, infoReply, okReply } from '../../lib/replies.js';
import { linkedPoints } from '../../services/ebot-vex.js';
import { storeOpenFor } from '../../services/store-access.js';
import { GAME_STORE_LOG_CHANNEL_ID } from '../../services/game-store-catalog.js';
import {
  buyGameStoreItem,
  findGameStoreItem,
  gamePurchases,
  gamePurchaseCounts,
  gameStoreBalance,
  gameStoreCatalog,
  gameStoreEnabled,
} from '../../services/game-store.js';

/**
 * `/game-store` — the team-challenge shop.
 *
 * A member picks one of the six game items, pays in coins, and the bot posts the
 * order (member + highest role + item) in the staff room so a moderator can run
 * the effect. The whole section has its own switch (`/game-store-toggle`) and is
 * independent of the cosmetic store.
 */

const STORE_CLOSED_TITLE = 'قسم المتجر مقفل';
const STORE_CLOSED_BODY = 'قسم المتجر مقفل حاليًا. كلّم الإدارة لو تحتاجه.';

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

function respond(ctx, payload) {
  const body = ctx.isSlash ? ephemeral(payload) : payload;

  if (ctx.interaction?.deferred) return ctx.editReply(body);

  return ctx.reply(body);
}

function stamp(ms) {
  return `<t:${Math.floor(Number(ms) / 1000)}:d>`;
}

/** The catalogue embed: one field per item so every description stays readable. */
function shopEmbed(guildId, counts, balance) {
  const items = gameStoreCatalog(guildId);

  return embed({
    title: '🛒 متجر',
    description:
      'أغراض التحديات بين الفرق. تدفع بالعملات، والبوت ينشر طلبك في روم ' +
      'المشرفين وهم ينفذونه لك.\n\n' +
      `رصيدك: **${formatNumber(balance)}** عملة`,
    color: COLORS.primary,
    fields: items.map((item) => ({
      name: `${item.emoji ?? '•'} ${item.name} · ${formatNumber(item.price)} عملة`,
      value: `${item.summary}${
        counts.get(item.key) > 0 ? `\nشريته **${formatNumber(counts.get(item.key))}** مرة.` : ''
      }`,
      inline: false,
    })),
    footer: 'كل غرض ينشتر أكثر من مرة · الأسعار تتحرك مع نموذج الأسعار',
  });
}

function buyRows(items) {
  const buttons = items.map((item) =>
    new ButtonBuilder()
      .setCustomId(`game:buy:${item.key.replace(/^game:/, '')}`)
      .setLabel(`${item.name} · ${item.price}`.slice(0, 80))
      .setStyle(ButtonStyle.Secondary),
  );
  const rows = [];

  for (let index = 0; index < buttons.length; index += 5) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(index, index + 5)));
  }

  return rows;
}

async function resolveLinked(client, guildId) {
  if (!client || !guildId) return null;

  try {
    return await linkedPoints(client, guildId);
  } catch {
    // A linked-bot outage must not block the shop.
    return null;
  }
}

async function handleBrowse(ctx, client) {
  // Reading the linked-bot points can take longer than Discord's three-second
  // acknowledgement window, exactly like `/coins`.
  if (ctx.isSlash) await ctx.defer({ ephemeral: true });

  const counts = gamePurchaseCounts(ctx.guildId, ctx.user.id);
  const items = gameStoreCatalog(ctx.guildId);
  const linked = await resolveLinked(client, ctx.guildId);
  const balance = gameStoreBalance(ctx.guildId, ctx.user.id, linked);

  await respond(ctx, {
    embeds: [shopEmbed(ctx.guildId, counts, balance)],
    components: buyRows(items),
  });
}

async function handleOwned(ctx) {
  const purchases = gamePurchases(ctx.guildId, ctx.user.id);
  const catalog = new Map(gameStoreCatalog(ctx.guildId).map((item) => [item.key, item]));
  const spent = purchases.reduce((total, row) => total + (Number(row.price) || 0), 0);
  const lines = purchases.slice(0, 40).map((row) => {
    const item = catalog.get(row.item_key);
    const name = item?.name ?? row.item_key.replace(/^game:/, '');

    return `• **${name}** — ${formatNumber(row.price)} عملة · ${stamp(row.created_at)}${
      item?.summary ? `\n> ${item.summary}` : ''
    }`;
  });

  await respond(
    ctx,
    infoReply(
      'طلباتك من المتجر',
      lines.length > 0
        ? `${lines.join('\n')}\n\nالمجموع: **${formatNumber(spent)}** عملة.`
        : 'ما طلبت شي بعد. اعرض الأغراض بأمر `/game-store`.',
    ),
  );
}

function failureMessage(result) {
  switch (result.reason) {
    case 'unknown':
      return errorReply('غرض غير معروف', 'اختر غرض من القائمة بأمر `/game-store`.');
    case 'funds':
      return errorReply(
        'عملاتك ما تكفي',
        `**${result.item?.name ?? 'الغرض'}** سعره **${formatNumber(result.item?.price ?? 0)}** ` +
          `وعندك **${formatNumber(result.balance ?? 0)}**.`,
      );
    case 'channel':
      return errorReply(
        'روم الطلبات مو جاهز',
        `البوت ما يوصل لروم <#${GAME_STORE_LOG_CHANNEL_ID}>. كلّم الإدارة، وما انخصم منك شي.`,
      );
    case 'delivery':
      return errorReply('ما وصل الطلب', 'رجّعنا عملاتك. جرّب مرة ثانية بعد لحظة.');
    default:
      return errorReply('ما تم الشراء', 'ما انخصم منك شي. جرّب مرة ثانية.');
  }
}

async function handleBuy(ctx, client) {
  const query = ctx.isSlash ? ctx.getString('item') : (ctx.args[1] ?? ctx.args[0]);
  const item = findGameStoreItem(ctx.guildId, query);

  if (!item) {
    await respond(ctx, failureMessage({ reason: 'unknown' }));
    return;
  }

  // Acknowledge before the slow member and linked-point lookups (3 s window).
  if (ctx.isSlash) await ctx.defer({ ephemeral: true });

  const member =
    ctx.member ?? (await ctx.guild?.members?.fetch?.(ctx.user.id).catch(() => null)) ?? null;
  const guild = ctx.guild ?? client?.guilds?.cache?.get?.(ctx.guildId) ?? null;
  const linked = await resolveLinked(client, ctx.guildId);
  const result = await buyGameStoreItem({
    guild,
    guildId: ctx.guildId,
    userId: ctx.user.id,
    member,
    key: item.key,
    linked,
  });

  if (!result.ok) {
    await respond(ctx, failureMessage(result));
    return;
  }

  await respond(
    ctx,
    okReply(
      `وصلك ${result.item.name}`,
      `خصمنا **${formatNumber(result.price)}** عملة، ورصيدك **${formatNumber(result.balance)}**.\n` +
        `> ${result.item.summary}\n` +
        `طلبك وصل روم المشرفين <#${GAME_STORE_LOG_CHANNEL_ID}> وهم ينفذونه.`,
    ),
  );
}

async function handleStatus(ctx) {
  const open = gameStoreEnabled(ctx.guildId);
  const items = gameStoreCatalog(ctx.guildId);

  await respond(
    ctx,
    infoReply(
      open ? 'قسم المتجر: مفتوح' : 'قسم المتجر: مقفل',
      [
        items
          .map((item) => `${item.emoji ?? '•'} ${item.name} — ${formatNumber(item.price)}`)
          .join('\n'),
        '',
        open
          ? `يقفله بـ \`${config.prefix}game-store-toggle off\`.`
          : `يفتحه بـ \`${config.prefix}game-store-toggle on\`.`,
      ].join('\n'),
    ),
  );
}

function subcommandOf(ctx) {
  if (ctx.isSlash) return ctx.getSubcommand() ?? 'browse';

  const raw = String(ctx.args[0] ?? '').toLowerCase();

  if (['buy', 'purchase'].includes(raw)) return 'buy';
  if (['owned', 'orders', 'طلباتي'].includes(raw)) return 'owned';
  if (['status', 'الحالة'].includes(raw)) return 'status';

  return 'browse';
}

export default {
  data: new SlashCommandBuilder()
    .setName('game-store')
    .setDescription('متجر أغراض التحديات: عدسة، مفتاح، جرعات، ساعة رملية ودليل سري')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('browse').setDescription('اعرض الأغراض وأسعارها'))
    .addSubcommand((sub) =>
      sub
        .setName('buy')
        .setDescription('اشترِ غرض بالعملات')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('الغرض اللي تبي تشتريه')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) => sub.setName('owned').setDescription('اعرض طلباتك السابقة')),

  name: 'game-store',
  aliases: ['game-shop', 'minishop', 'متجر', 'العاب'],
  description: 'متجر أغراض التحديات: عدسة، مفتاح، جرعات، ساعة رملية ودليل سري',
  category: 'Economy',
  usage: 'game-store [browse | buy <item> | owned]',
  cooldown: 3,
  guildOnly: true,

  async autocomplete(interaction) {
    const needle = String(interaction.options.getFocused() ?? '')
      .trim()
      .toLowerCase();
    const choices = gameStoreCatalog(interaction.guildId)
      .filter(
        (item) =>
          !needle ||
          item.name.toLowerCase().includes(needle) ||
          item.key.toLowerCase().includes(needle),
      )
      .slice(0, 25)
      .map((item) => ({ name: `${item.name} · ${item.price}`, value: item.key }));

    await interaction.respond(choices);
  },

  async execute(ctx, client) {
    const actor =
      ctx.interaction?.memberPermissions ??
      ctx.member ??
      ctx.guild?.members?.cache?.get(ctx.user?.id);
    const manager = Boolean(actor?.permissions?.has?.(PermissionFlagsBits.ManageGuild));

    // Two switches can close the shop: its own, and the storefront's. Staff keep
    // access so they can still buy for a member who asks.
    if (!manager && (!gameStoreEnabled(ctx.guildId) || !storeOpenFor(ctx.guildId, actor))) {
      return respond(ctx, infoReply(STORE_CLOSED_TITLE, STORE_CLOSED_BODY));
    }

    const sub = subcommandOf(ctx);

    if (sub === 'buy') return handleBuy(ctx, client);
    if (sub === 'owned') return handleOwned(ctx);
    if (sub === 'status') return handleStatus(ctx);

    return handleBrowse(ctx, client);
  },
};
