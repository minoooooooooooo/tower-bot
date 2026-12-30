import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { errorReply, infoReply, okReply } from '../../lib/replies.js';
import { gameStoreEnabled, setGameStoreEnabled } from '../../services/game-store.js';

/**
 * `/game-store-toggle` — the game shop's own switch.
 *
 * Separate from `/store-toggle` on purpose: closing the team-challenge shop must
 * not close the cosmetic storefront (and the reverse). Off means the section is
 * gone for everyone except staff, and buying is refused.
 */

const ON_WORDS = ['on', 'open', 'enable', 'enabled', 'true', 'yes', 'فتح', 'تشغيل'];
const OFF_WORDS = ['off', 'close', 'closed', 'disable', 'disabled', 'false', 'no', 'قفل', 'اطفاء', 'إطفاء'];

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

function statusPayload(guildId) {
  const open = gameStoreEnabled(guildId);

  return ephemeral(
    infoReply(
      open ? 'قسم المتجر: مفتوح' : 'قسم المتجر: مقفل',
      open
        ? `كل الأعضاء يقدرون يفتحون المتجر ويشترون منه.\nتقفله بـ \`${config.prefix}game-store-toggle off\`.`
        : `من الآن المتجر مقفل لبقية الأعضاء (يبقى مفتوح للإدارة).\nتفتحه بـ \`${config.prefix}game-store-toggle on\`.`,
    ),
  );
}

function applyState(ctx, token) {
  const raw = String(token ?? '').trim().toLowerCase();

  if (!raw || raw === 'status' || raw === 'show' || raw === 'الحالة') return null;

  if (ON_WORDS.includes(raw)) {
    setGameStoreEnabled(ctx.guildId, true);
    return ephemeral(okReply('انفتح قسم المتجر', 'كل الأعضاء يقدرون يشترون من المتجر من الآن.'));
  }

  if (OFF_WORDS.includes(raw)) {
    setGameStoreEnabled(ctx.guildId, false);
    return ephemeral(
      okReply(
        'تم قفل قسم المتجر',
        'من الآن المتجر مقفل لبقية الأعضاء، ويبقى مفتوح لأعضاء **إدارة السيرفر** فقط.',
      ),
    );
  }

  return undefined;
}

export default {
  data: new SlashCommandBuilder()
    .setName('game-store-toggle')
    .setDescription('افتح أو اقفل قسم «متجر» لهذا السيرفر')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('state')
        .setDescription('on أو off أو status (الافتراضي status)')
        .addChoices(
          { name: 'الحالة', value: 'status' },
          { name: 'فتح القسم', value: 'on' },
          { name: 'قفل القسم', value: 'off' },
        )
        .setRequired(false),
    ),

  name: 'game-store-toggle',
  aliases: ['minishop-toggle', 'game-shop-toggle'],
  description: 'افتح أو اقفل قسم «متجر» لهذا السيرفر',
  category: 'Moderation',
  usage: 'game-store-toggle [on|off|status]',
  cooldown: 3,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    const raw = ctx.isSlash ? (ctx.getString('state') ?? 'status') : (ctx.args[0] ?? 'status');
    const payload = applyState(ctx, raw);

    if (payload === undefined) {
      await ctx.fail(
        ephemeral(
          errorReply(
            'قيمة غير معروفة',
            `استخدم \`${config.prefix}game-store-toggle on\`، ` +
              `\`${config.prefix}game-store-toggle off\`، أو \`${config.prefix}game-store-toggle status\`.`,
          ),
        ),
      );
      return;
    }

    await ctx.reply(payload ?? statusPayload(ctx.guildId));
  },
};
