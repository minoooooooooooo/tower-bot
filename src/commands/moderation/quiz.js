import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { resolveMember } from '../../lib/resolve.js';
import { startQuizForMember } from '../../services/quiz.js';
import { done, fail } from './_shared.js';

function failureText(result, member) {
  switch (result.error) {
    case 'unconfigured':
      return [
        'الكويز مو مضبوط',
        'اضبط رتبة الكويز وروم الكويز وأضف الأسئلة من لوحة التحكم → الكويز.',
      ];
    case 'no-questions':
      return ['ما فيه أسئلة', 'أضف أسئلة الكويز من لوحة التحكم → الكويز أول.'];
    case 'in-progress':
      return ['عنده كويز شغال', `${member} عنده كويز ناقص أو شغال، خله يخلصه أول.`];
    case 'role-missing':
      return [
        'رتبة الكويز مو موجودة',
        'الرتبة المحفوظة في إعدادات الكويز انحذفت. اختر رتبة ثانية من لوحة التحكم → الكويز.',
      ];
    case 'channel-missing':
      return [
        'روم الكويز مو موجودة',
        'القناة المحفوظة في إعدادات الكويز انحذفت. اختر روم ثانية من لوحة التحكم → الكويز.',
      ];
    case 'role-invalid':
    case 'channel-invalid':
    case 'target-invalid':
      return ['ما أقدر أبدأ الكويز', result.message || 'راجع إعدادات الكويز والعضو.'];
    case 'setup-failed':
      return [
        'ما قدرت أخفي القنوات',
        result.failed?.length
          ? `فشل ضبط **${result.failed.length}** قناة. تأكد أن لدي صلاحية إدارة الرومات وأن رتبتي فوق رتبة الكويز.`
          : `ما قدرت أطبّق إخفاء القنوات: ${result.message || 'خطأ غير معروف'}.`,
      ];
    case 'roles':
      return [
        'ما قدرت أعدّل رتب العضو',
        `ديسكورد رفض التغيير: ${result.message}. تأكد أن رتبتي فوق كل رتب ${member}.`,
      ];
    case 'send':
      return [
        'ما قدرت أرسل رسالة البدء',
        'تأكد أن لدي صلاحية إرسال الرسائل في روم الكويز، ثم جرّب مرة ثانية.',
      ];
    default:
      return ['ما قدرت أبدأ الكويز', 'صار خطأ غير متوقع. جرّب مرة ثانية.'];
  }
}

export default {
  data: new SlashCommandBuilder()
    .setName('quiz')
    .setDescription('ابدأ اختبار كويز لعضو وأخفيه عن السيرفر إلا روم الكويز')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) =>
      option
        .setName('member')
        .setDescription('العضو اللي يبدأ عليه الكويز')
        .setRequired(true),
    ),

  name: 'quiz',
  description: 'ابدأ اختبار كويز لعضو وأخفيه عن السيرفر إلا روم الكويز',
  category: 'Moderation',
  usage: 'quiz <@member>',
  cooldown: 5,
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
        `منشن العضو أو الصق الآيدي، مثل \`${ctx.isSlash ? '/quiz member:@member' : ':-quiz @member'}\`.`,
      );
      return;
    }

    // Hiding every channel and swapping roles can take longer than Discord's
    // three-second reply window.
    if (ctx.isSlash) await ctx.defer({ ephemeral: true });

    const result = await startQuizForMember(ctx.guild, member, {
      actorId: ctx.user.id,
    });

    if (!result.ok) {
      const [title, description] = failureText(result, member);
      await fail(ctx, title, description);
      return;
    }

    await done(
      ctx,
      'بدأ الكويز',
      [
        `${member} صار في روم الكويز <#${result.channel.id}>.`,
        `شلت **${result.removedCount}** رتبة وعطيته <@&${result.role.id}> مؤقتًا.`,
        'يرسل له البوت رسالة البدء مع الزر في روم الكويز — يضغط الزر عشان تبدأ الأسئلة.',
        'بعد انتهاء الأسئلة ترجع له رتبه السابقة تلقائيًا، ويرسل البوت تقرير النتيجة.',
      ].join('\n'),
    );
  },
};
