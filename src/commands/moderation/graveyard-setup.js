import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { okReply, warnReply } from '../../lib/replies.js';
import { resolveChannel, resolveRole } from '../../lib/resolve.js';
import {
  graveyardChannelProblem,
  graveyardRoleProblem,
  setupGraveyardRole,
} from '../../services/graveyard.js';
import {
  GRAVEYARD_REVIVE_COST,
  ensureGraveyardPanel,
} from '../../services/graveyard-panel.js';
import { saveGraveyardSettings } from '../../services/graveyard-store.js';
import { ephemeral, fail, respond } from './_shared.js';

const MAX_FAILED_REPORTED = 10;

async function requireManageServer(ctx) {
  if (ctx.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;

  await fail(ctx, 'صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تضبط المقبرة.');

  return false;
}

export default {
  data: new SlashCommandBuilder()
    .setName('graveyard-setup')
    .setDescription('اضبط رتبة المقبرة والروم الوحيدة اللي تبقى ظاهرة')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addRoleOption((option) =>
      option
        .setName('role')
        .setDescription('رتبة المقبرة اللي تنعطى تلقائيًا لغير المرئيين')
        .setRequired(true),
    )
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('الروم الوحيدة اللي تبقى ظاهرة (حط فيها لوحة التذكرة)')
        .setRequired(true),
    ),

  name: 'graveyard-setup',
  description: 'اضبط رتبة المقبرة والروم الوحيدة اللي تبقى ظاهرة',
  category: 'Moderation',
  usage: 'graveyard-setup <@role> <#channel>',
  cooldown: 5,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    if (!(await requireManageServer(ctx))) return;

    const role = ctx.isSlash
      ? ctx.getRole('role')
      : await resolveRole(ctx.guild, ctx.args[0]).catch(() => null);
    const channel = ctx.isSlash
      ? ctx.getChannel('channel')
      : await resolveChannel(ctx.guild, ctx.args[1]).catch(() => null);

    if (!role) {
      await fail(
        ctx,
        'رتبة غير معروفة',
        `منشن رتبة المقبرة أو الصق آيديها، مثل \`${ctx.isSlash ? '/graveyard-setup role:@Dead #tickets' : ':-graveyard-setup @Dead #tickets'}\`.`,
      );
      return;
    }

    if (!channel) {
      await fail(
        ctx,
        'قناة غير معروفة',
        `منشن الروم اللي فيها التذكرة أو الصق آيديها، مثل \`${ctx.isSlash ? '/graveyard-setup role:@Dead channel:#tickets' : ':-graveyard-setup @Dead #tickets'}\`.`,
      );
      return;
    }

    const roleIssue = graveyardRoleProblem(ctx.guild, role);

    if (roleIssue) {
      await fail(ctx, 'ما أقدر أستخدم هذي الرتبة', roleIssue);
      return;
    }

    const channelIssue = graveyardChannelProblem(channel);

    if (channelIssue) {
      await fail(ctx, 'القناة ما تنفع', channelIssue);
      return;
    }

    // Slash needs an early acknowledgement; applying a role to every channel
    // can take longer than Discord's three-second window.
    if (ctx.isSlash) {
      await ctx.defer({ ephemeral: true });
    } else {
      await respond(
        ctx,
        ephemeral(
          warnReply(
            'أطبّق قواعد المقبرة…',
            `أخفي كل القنوات عن ${role} إلا ${channel}. ممكن ياخذ لحظة.`,
          ),
        ),
      );
    }

    saveGraveyardSettings(ctx.guildId, { roleId: role.id, channelId: channel.id });

    const result = await setupGraveyardRole(ctx.guild, role, channel);
    let panel = { skipped: 'not-attempted' };

    try {
      panel = await ensureGraveyardPanel(ctx.guild);
    } catch (error) {
      panel = { error: error.message };
    }

    const lines = [
      `**${role}** · الروم الظاهرة: ${channel}`,
      `طبّقت على **${result.updated}** قناة · **${result.skipped}** كانت مضبوطة.`,
    ];

    if (result.failed.length > 0) {
      lines.push(
        `⚠️ **${result.failed.length}** قناة ما انضبطت:`,
        result.failed
          .slice(0, MAX_FAILED_REPORTED)
          .map((entry) => `• #${entry.name} — ${entry.message}`)
          .join('\n'),
      );

      if (result.failed.length > MAX_FAILED_REPORTED) {
        lines.push(`…و ${result.failed.length - MAX_FAILED_REPORTED} غيرها.`);
      }

      lines.push('شغّل الإعداد مرة ثانية عشان تكمّل الباقي.');
    }

    if (panel?.error) {
      lines.push(`⚠️ ما قدرت أنزّل رسالة الإحياء مع الزر: ${panel.error}`);
    } else if (panel?.created || panel?.updated) {
      lines.push('رسالة الإحياء مع الزر جاهزة تلقائيًا في الروم الظاهرة.');
    }

    lines.push(
      'الأعضاء اللي ما ينشوفون لمدة أسبوع ياخذون الرتبة تلقائيًا، والقنوات الجديدة تنخفي تلقائيًا.',
      `الضغط على الزر يحيي العضو ويخصم ${GRAVEYARD_REVIVE_COST} كوينز (والباقي دين).`,
    );

    await ctx.editReply(
      result.failed.length > 0 || panel?.error
        ? warnReply('تم تطبيق الإعداد جزئيًا', lines.join('\n'))
        : okReply('تم حفظ إعداد المقبرة', lines.join('\n')),
    );
  },
};
