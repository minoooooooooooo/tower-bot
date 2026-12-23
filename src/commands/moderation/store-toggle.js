import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { errorReply, infoReply, okReply } from '../../lib/replies.js';
import {
  STORE_COMING_SOON_TITLE,
  setStoreEnabled,
  storeEnabled,
} from '../../services/store-access.js';

const ON_WORDS = ['on', 'open', 'enable', 'enabled', 'true', 'yes'];
const OFF_WORDS = ['off', 'close', 'closed', 'disable', 'disabled', 'false', 'no'];

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

function statusPayload(guildId) {
  const open = storeEnabled(guildId);

  return ephemeral(
    infoReply(
      open ? 'المتجر: مفتوح' : 'المتجر: مقفل لبقية الأعضاء',
      open
        ? `كل الأعضاء يقدرون يفتحون المتجر.\nتقفله لبقية الأعضاء بـ \`${config.prefix}store-toggle off\`.`
        : `يفتحه حاليًا بس أعضاء **إدارة السيرفر**.\nبقية الأعضاء يشوفون رسالة «${STORE_COMING_SOON_TITLE}».\nتفتحه للكل بـ \`${config.prefix}store-toggle on\`.`,
    ),
  );
}

function applyState(ctx, token) {
  const raw = String(token ?? '').trim().toLowerCase();

  if (!raw || raw === 'status' || raw === 'show') return null;

  if (ON_WORDS.includes(raw)) {
    setStoreEnabled(ctx.guildId, true);
    return ephemeral(
      okReply(
        'انفتح المتجر',
        'كل الأعضاء يقدرون يفتحون المتجر من الآن.',
      ),
    );
  }

  if (OFF_WORDS.includes(raw)) {
    setStoreEnabled(ctx.guildId, false);
    return ephemeral(
      okReply(
        'تم قفل المتجر',
        `من الآن يفتح المتجر بس أعضاء **إدارة السيرفر**، وباقي الأعضاء يشوفون رسالة «${STORE_COMING_SOON_TITLE}».`,
      ),
    );
  }

  return undefined;
}

export default {
  data: new SlashCommandBuilder()
    .setName('store-toggle')
    .setDescription('افتح أو اقفل متجر الأكتفتي لهذا السيرفر')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('state')
        .setDescription('on أو off أو status (الافتراضي status)')
        .addChoices(
          { name: 'الحالة', value: 'status' },
          { name: 'فتح المتجر للكل', value: 'on' },
          { name: 'قفله لبقية الأعضاء', value: 'off' },
        )
        .setRequired(false),
    ),

  name: 'store-toggle',
  aliases: ['store-access', 'shop-toggle'],
  description: 'افتح أو اقفل متجر الأكتفتي لهذا السيرفر',
  category: 'Moderation',
  usage: 'store-toggle [on|off|status]',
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
            `استخدم \`${config.prefix}store-toggle on\`، \`${config.prefix}store-toggle off\`، أو \`${config.prefix}store-toggle status\`.`,
          ),
        ),
      );
      return;
    }

    await ctx.reply(payload ?? statusPayload(ctx.guildId));
  },
};
