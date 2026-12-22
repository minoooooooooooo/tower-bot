import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { formatDurationArabic } from '../../lib/durations.js';
import { resolveMember } from '../../lib/resolve.js';
import { getActiveGraveyard, getGraveyardSettings } from '../../services/graveyard-store.js';
import { reviveGraveyardMember } from '../../services/graveyard.js';
import { MAX_REASON_LENGTH, done, fail, info } from './_shared.js';

async function requireManageServer(ctx) {
  if (ctx.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;

  await fail(ctx, 'صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تحيي الأعضاء.');

  return false;
}

export default {
  data: new SlashCommandBuilder()
    .setName('graveyard-revive')
    .setDescription('اشل رتبة المقبرة عن عضو وأرجّعه للسيرفر')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) =>
      option.setName('user').setDescription('العضو اللي تبي تحييه').setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription('سبب الإحياء (ينكتب في السجل)')
        .setRequired(false)
        .setMaxLength(MAX_REASON_LENGTH),
    ),

  name: 'graveyard-revive',
  aliases: ['revive', 'resurrect', 'unbury'],
  description: 'اشل رتبة المقبرة عن عضو وأرجّعه للسيرفر',
  category: 'Moderation',
  usage: 'graveyard-revive <@member> [reason]',
  cooldown: 3,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    if (!(await requireManageServer(ctx))) return;

    let member;

    if (ctx.isSlash) {
      member = ctx.getMember('user') ?? null;

      if (!member) {
        const user = ctx.getUser('user');

        if (user) {
          member =
            ctx.guild.members.cache.get(user.id) ??
            (await ctx.guild.members.fetch(user.id).catch(() => null));
        }
      }
    } else {
      member = await resolveMember(ctx.guild, ctx.args[0], ctx.message);
    }

    if (!member) {
      await fail(
        ctx,
        'عضو غير معروف',
        `منشن العضو أو الصق الآيدي، مثل \`${ctx.isSlash ? '/graveyard-revive user:@member' : ':-graveyard-revive @member رجع'}\`.`,
      );
      return;
    }

    const settings = getGraveyardSettings(ctx.guildId);

    if (!settings?.roleId) {
      await fail(
        ctx,
        'المقبرة مو مضبوطة',
        'شغّل `/graveyard-setup role:@role channel:#tickets` أول.',
      );
      return;
    }

    const reason = (
      (ctx.isSlash ? ctx.getString('reason') : ctx.args.slice(1).join(' ')) ?? ''
    )
      .trim()
      .slice(0, MAX_REASON_LENGTH);
    const active = getActiveGraveyard(ctx.guildId, member.id);
    const result = await reviveGraveyardMember(ctx.guild, member, {
      actorId: ctx.user.id,
      reason: reason || 'بدون سبب',
    });

    if (result.error === 'remove') {
      await fail(
        ctx,
        'ما قدرت أشيل الرتبة',
        `ديسكورد رفض التغيير: ${result.message}. تأكد أن رتبتي فوق رتبة المقبرة.`,
      );
      return;
    }

    if (result.error === 'stuck') {
      await fail(
        ctx,
        'رتبة المقبرة لسا موجودة',
        `ما قدرت أشيل <@&${result.roleId}>. ارفع رتبتي فوقها وجرّب؛ العضو يبقى في المقبرة لين تنجح.`,
      );
      return;
    }

    if (result.already) {
      await info(ctx, 'مو في المقبرة', `${member} ما عليه رتبة المقبرة ولا له سجل شغّال.`);
      return;
    }

    if (result.error === 'unconfigured') {
      await fail(
        ctx,
        'المقبرة مو مضبوطة',
        'شغّل `/graveyard-setup role:@role channel:#tickets` أول.',
      );
      return;
    }

    const removedText = result.removed?.map((id) => `<@&${id}>`).join('، ');
    const lines = [
      removedText
        ? `${member} رجع من المقبرة — شلت ${removedText}.`
        : `${member} انشال من سجل المقبرة — الرتبة كانت مشيّلة أصلًا.`,
    ];

    if (active) {
      lines.push(
        `كان في المقبرة لمدة **${formatDurationArabic(Date.now() - active.buriedAt)}**.`,
      );
    }

    lines.push(`السبب: ${reason || 'بدون سبب'}`);

    if (result.accessRestored) lines.push('رجّعت رتبة الوصول الكامل.');
    if (result.accessFailed) {
      lines.push(`⚠️ ما قدرت أرجّع رتبة الوصول الكامل: ${result.accessFailed}`);
    }

    if (result.rolesRestored > 0) {
      lines.push(`رجّعت **${result.rolesRestored}** من رتبه الأصلية.`);
    }
    if (result.restoreFailures?.length > 0) {
      lines.push(
        `⚠️ ما قدرت أرجّع **${result.restoreFailures.length}** رتبة أصلية؛ راجع ترتيب رتبتي.`,
      );
    }

    await done(ctx, 'تم الإحياء', lines.join('\n'));
  },
};
