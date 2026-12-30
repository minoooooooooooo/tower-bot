import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { resolveMember } from '../../lib/resolve.js';
import { cancelQuizForMember } from '../../services/quiz.js';
import { done, fail } from './_shared.js';

export default {
  data: new SlashCommandBuilder()
    .setName('quiz-cancel')
    .setDescription('ألغِ كويز عضو شغّال ورجّع له رتبه الأصلية فورًا')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) =>
      option
        .setName('member')
        .setDescription('العضو اللي تبي تلغي كويزه')
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription('سبب الإلغاء (ينكتب في التقرير)')
        .setRequired(false)
        .setMaxLength(500),
    ),

  name: 'quiz-cancel',
  aliases: ['cancel-quiz', 'unquiz', 'الغاء-كويز'],
  description: 'ألغِ كويز عضو شغّال ورجّع له رتبه الأصلية فورًا',
  category: 'Moderation',
  usage: 'quiz-cancel <@member> [reason]',
  cooldown: 3,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    let member = null;

    if (ctx.isSlash) {
      member = ctx.getMember('member') ?? null;

      if (!member) {
        const user = ctx.getUser('member');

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
        `منشن العضو أو الصق الآيدي، مثل \`${ctx.isSlash ? '/quiz-cancel member:@member' : ':-quiz-cancel @member'}\`.`,
      );
      return;
    }

    const reason = (
      (ctx.isSlash ? ctx.getString('reason') : ctx.args.slice(1).join(' '))?.trim() ?? ''
    ).slice(0, 500);

    // Restoring roles can take longer than Discord's three-second reply window.
    if (ctx.isSlash) await ctx.defer({ ephemeral: true });

    const result = await cancelQuizForMember(ctx.guild, member, {
      actorId: ctx.user.id,
      reason,
    });

    if (!result.ok) {
      await fail(ctx, 'ما فيه كويز شغّال', `${member} ما عنده كويز ناقص أو شغّال الحين.`);
      return;
    }

    const failures = result.restore?.failures ?? [];
    const lines = [`ألغيت كويز ${member} ورجّعت له رتبه الأصلية.`];

    if (result.restore?.missing) {
      lines.push('⚠️ العضو مو موجود في السيرفر الحين، فما قدرت أرجّع رتبه.');
    } else if (failures.length > 0) {
      lines.push(
        `⚠️ ما قدرت أرجّع **${failures.length}** رتبة: ` +
          failures
            .slice(0, 5)
            .map((entry) => (entry.roleId ? `<@&${entry.roleId}>` : entry.message))
            .join('، '),
        'ارفع رتبتي فوق الرتب الباقية وجرّب مرة ثانية.',
      );
    } else {
      lines.push('ما انحسبت درجة ولا تغيّرت عملاته.');
    }

    if (reason) lines.push(`السبب: ${reason}`);

    await done(ctx, 'تم إلغاء الكويز', lines.join('\n'));
  },
};
