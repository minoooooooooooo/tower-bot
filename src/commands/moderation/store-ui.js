import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { errorReply, infoReply, okReply } from '../../lib/replies.js';
import {
  STORE_UI_BRASS,
  STORE_UI_CLASSIC,
  setStoreUiEnabled,
  storeUiName,
} from '../../services/store-ui.js';

const ON_WORDS = ['on', 'enable', 'enabled', 'brass', 'new', 'true', 'yes'];
const OFF_WORDS = ['off', 'disable', 'disabled', 'classic', 'old', 'false', 'no'];

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

function statusPayload(guildId) {
  const ui = storeUiName(guildId);
  const brass = ui === STORE_UI_BRASS;

  return ephemeral(
    infoReply(
      brass ? 'واجهة المتجر: Brass Vault' : 'واجهة المتجر: الكلاسيكية',
      brass
        ? `المتجر يفتح بالواجهة الجديدة (Brass Vault). الأوامر والأسعار والشراء نفسها.\nترجّع القديمة بـ \`${config.prefix}store-ui off\`.`
        : `المتجر يفتح بالواجهة القديمة. الواجهة الجديدة (Brass Vault) مقفلة افتراضيًا.\nتشغّلها بـ \`${config.prefix}store-ui on\`.`,
    ),
  );
}

function applyState(ctx, token) {
  const raw = String(token ?? '').trim().toLowerCase();

  if (!raw || raw === 'status' || raw === 'show') return null;

  if (ON_WORDS.includes(raw)) {
    setStoreUiEnabled(ctx.guildId, true);
    return ephemeral(
      okReply(
        'اتفعّلت واجهة Brass Vault',
        'المتجر يفتح بالواجهة الجديدة من الآن. حدّث صفحة المتجر إذا كانت مفتوحة.',
      ),
    );
  }

  if (OFF_WORDS.includes(raw)) {
    setStoreUiEnabled(ctx.guildId, false);
    return ephemeral(
      okReply(
        'رجعت الواجهة الكلاسيكية',
        'المتجر يفتح بالواجهة القديمة من الآن. حدّث صفحة المتجر إذا كانت مفتوحة.',
      ),
    );
  }

  return undefined;
}

export default {
  data: new SlashCommandBuilder()
    .setName('store-ui')
    .setDescription('بدّل واجهة متجر الأكتفتي بين الكلاسيكية و Brass Vault')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('state')
        .setDescription('on أو off أو status (الافتراضي status)')
        .addChoices(
          { name: 'الحالة', value: 'status' },
          { name: 'تشغيل الواجهة الجديدة', value: 'on' },
          { name: 'إرجاع الكلاسيكية', value: 'off' },
        )
        .setRequired(false),
    ),

  name: 'store-ui',
  aliases: ['store-theme', 'store-style', 'shop-ui'],
  description: 'بدّل واجهة متجر الأكتفتي بين الكلاسيكية و Brass Vault',
  category: 'Moderation',
  usage: 'store-ui [on|off|status]',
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
            `استخدم \`${config.prefix}store-ui on\`، \`${config.prefix}store-ui off\`، أو \`${config.prefix}store-ui status\`.`,
          ),
        ),
      );
      return;
    }

    await ctx.reply(payload ?? statusPayload(ctx.guildId));
  },
};
