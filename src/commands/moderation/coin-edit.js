import {
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { formatNumber } from '../../lib/activity-format.js';
import { errorReply, okReply, respond, warnReply } from '../../lib/replies.js';
import { resolveUser } from '../../lib/resolve.js';
import { displayNameOf } from '../../lib/targets.js';
import { linkedPoints } from '../../services/ebot-vex.js';
import { logAdminCoins } from '../../services/economy-log.js';
import {
  addProfilePoints,
  ensureCoinBackfill,
  getProfile,
} from '../../services/profile-store.js';

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

/** Keeps the sign: `formatNumber` clamps at zero. */
function signed(value) {
  const number = Math.trunc(Number(value) || 0);
  const sign = number > 0 ? '+' : number < 0 ? '-' : '';

  return `${sign}${Math.abs(number).toLocaleString('en-US')}`;
}

/** A signed whole number: `25`, `+25` or `-10`. Zero is not a change. */
function parseAmount(value) {
  const text = String(value ?? '').trim();

  if (!/^[+-]?\d+$/.test(text)) return null;

  const number = Number(text);
  return Number.isSafeInteger(number) && number !== 0 ? number : null;
}

function usage(ctx) {
  return ctx.isSlash
    ? 'استخدم `/coin-edit user:@member amount:25` أو `amount:-10`.'
    : `منشن العضو وحدّد المبلغ، مثل \`${config.prefix}coin-edit @member +25\` أو \`-10\`.`;
}

export default {
  data: new SlashCommandBuilder()
    .setName('coin-edit')
    .setDescription('أضف أو اقصم كوينز عضو')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) =>
      option.setName('user').setDescription('العضو اللي تبي تعدّل كوينزاته').setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName('amount')
        .setDescription('زد أو انقص الكوينز، مثل 25 أو -10')
        .setRequired(true),
    ),

  name: 'coin-edit',
  aliases: ['coins-edit', 'editcoins'],
  description: 'أضف أو اقصم كوينز عضو',
  category: 'Moderation',
  usage: 'coin-edit <@member> <±amount>',
  cooldown: 2,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx, client) {
    let user;
    let amount;

    if (ctx.isSlash) {
      user = ctx.getUser('user') ?? ctx.getMember('user')?.user ?? null;
      amount = ctx.getInteger('amount');
    } else {
      user = await resolveUser(client, ctx.args[0], ctx.message);

      // Accept the old `coins +25` field word after the member as well.
      const rest = [...ctx.args.slice(1)];
      if (['coins', 'coin'].includes(String(rest[0] ?? '').toLowerCase()) && rest.length > 1) {
        rest.shift();
      }

      amount = rest.length === 1 ? parseAmount(rest[0]) : null;
    }

    if (!user) {
      await ctx.fail(
        ephemeral(
          errorReply(
            'عضو غير معروف',
            `منشن العضو أو الصق آيدي، مثل \`${ctx.isSlash ? '/coin-edit user:@member amount:25' : `${config.prefix}coin-edit @member +25`}\`.`,
          ),
        ),
      );
      return;
    }

    if (!Number.isSafeInteger(amount) || amount === 0) {
      await ctx.fail(
        ephemeral(
          errorReply('مبلغ غير صحيح', `المبلغ لازم يكون رقم صحيح مو صفر.\n${usage(ctx)}`),
        ),
      );
      return;
    }

    // Linked balances and the one-time backfill can take longer than Discord's
    // three-second acknowledgement window.
    if (ctx.isSlash) await ctx.defer({ ephemeral: true });

    const member =
      ctx.guild.members.cache.get(user.id) ??
      (await ctx.guild.members.fetch(user.id).catch(() => null));
    const name = displayNameOf(user, member);

    let linked = null;

    try {
      linked = client ? await linkedPoints(client, ctx.guildId) : null;
    } catch {
      // Without the linked balances the edit still works on the stored coins.
    }

    try {
      ensureCoinBackfill(ctx.guildId, linked);
    } catch {
      // Editing still works when the one-time import cannot run.
    }

    const before = getProfile(ctx.guildId, user.id).coins;

    addProfilePoints(
      ctx.guildId,
      user.id,
      { coins: amount },
      {
        coinType: 'admin',
        coinDetail: { source: 'coin-edit' },
        actorId: ctx.user.id,
        linked,
      },
    );

    // Reading the profile back settles any coin debt repaid by a grant.
    const after = getProfile(ctx.guildId, user.id).coins;
    // The signed change actually written to the ledger: a cut clamps at zero.
    const actual = Math.max(0, before + amount) - before;

    if (actual === 0) {
      await respond(
        ctx,
        warnReply(
          'ما تغيّر شيء',
          `رصيد ${name} الحالي **${formatNumber(before)}** عملة، فما انخصم ولا انضاف شيء.`,
        ),
      );
      return;
    }

    // Public record of the staff adjustment. Best-effort: the coins already
    // moved, so a missing channel or permission must not turn it into an error.
    void logAdminCoins({
      guildId: ctx.guildId,
      userId: user.id,
      actorId: ctx.user.id,
      amount: actual,
      balance: after,
    });

    const clamped =
      actual !== amount
        ? `الرصيد ما ينزل تحت الصفر، فالتعديل الفعلي **${signed(actual)}** بدل **${signed(amount)}**.`
        : null;

    await respond(
      ctx,
      okReply(
        `${name} · تم تعديل الكوينز`,
        [
          `**العضو:** ${name}`,
          `**الكوينز:** ${formatNumber(before)} → ${formatNumber(after)}`,
          clamped,
        ]
          .filter(Boolean)
          .join('\n'),
      ),
    );
  },
};
