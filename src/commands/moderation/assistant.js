import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { config } from '../../config.js';
import { aiConfigured, aiLabel } from '../../lib/ai.js';
import { errorReply, infoReply, okReply } from '../../lib/replies.js';
import {
  assistantMemberAllowed,
  askAssistant,
  knowledgeStatus,
  rebuildKnowledge,
  resetAssistantHistory,
  splitReply,
} from '../../services/assistant.js';
import { invalidateServerCard } from '../../services/assistant-server-card.js';
import {
  countOpenChangeRequests,
  listChangeRequests,
  setChangeRequestStatus,
} from '../../services/assistant-store.js';

/**
 * `/assistant` — staff-facing controls for the admin AI assistant.
 *
 * The main way to talk to it is by mentioning the bot in a channel; this
 * command adds `ask` for slash users and the admin options (status, reset,
 * requests, resolve, reindex). Access is checked against the same role
 * allowlist as mention replies; `resolve` and `reindex` are owner-only.
 */

const STATUS_LABELS = {
  open: 'مفتوح',
  accepted: 'مقبول',
  done: 'منفّذ',
  rejected: 'مرفوض',
};

function allowedError() {
  return errorReply('غير مصرح', 'هذا الأمر متاح لرتب المساعد المحددة فقط.');
}

export default {
  data: new SlashCommandBuilder()
    .setName('assistant')
    .setDescription('المساعد الذكي لإدارة البوت والسيرفر')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('ask')
        .setDescription('اسأل المساعد عن البوت أو السيرفر')
        .addStringOption((option) =>
          option
            .setName('question')
            .setDescription('سؤالك أو طلب التعديل')
            .setRequired(true)
            .setMaxLength(1500),
        ),
    )
    .addSubcommand((sub) => sub.setName('status').setDescription('حالة المساعد والفهرس'))
    .addSubcommand((sub) =>
      sub.setName('reset').setDescription('امسح ذاكرة المحادثة في هذه القناة'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('requests')
        .setDescription('آخر طلبات التعديل المسجلة')
        .addIntegerOption((option) =>
          option
            .setName('limit')
            .setDescription('كم طلب تعرض (1-20)')
            .setRequired(false)
            .setMinValue(1)
            .setMaxValue(20),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('resolve')
        .setDescription('حدّث حالة طلب تعديل (للمالك فقط)')
        .addIntegerOption((option) =>
          option.setName('id').setDescription('رقم الطلب').setRequired(true).setMinValue(1),
        )
        .addStringOption((option) =>
          option
            .setName('status')
            .setDescription('الحالة الجديدة')
            .setRequired(true)
            .addChoices(
              { name: 'مفتوح', value: 'open' },
              { name: 'مقبول', value: 'accepted' },
              { name: 'منفّذ', value: 'done' },
              { name: 'مرفوض', value: 'rejected' },
            ),
        ),
    )
    .addSubcommand((sub) => sub.setName('reindex').setDescription('أعد فهرسة كود البوت ووثائقه (للمالك فقط)')),

  name: 'assistant',
  aliases: ['مساعد'],
  description: 'المساعد الذكي لإدارة البوت والسيرفر',
  category: 'Moderation',
  usage: 'assistant <ask|status|reset|requests|resolve|reindex>',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx) {
    const subcommand = ctx.getSubcommand() ?? (ctx.args[0] ?? '').toLowerCase();

    const isOwner = config.ownerIds.includes(String(ctx.user.id));
    const memberAllowed = assistantMemberAllowed(ctx.member ?? { id: ctx.user.id, roles: [] });

    if (!memberAllowed && !isOwner) {
      await ctx.fail(allowedError());
      return;
    }

    if (subcommand === 'ask') {
      const question = (
        ctx.isSlash ? ctx.getString('question') : ctx.args.slice(1).join(' ')
      ).trim();

      if (!question) {
        await ctx.fail(errorReply('اكتب السؤال', 'مثال: `/assistant ask question:وش إعدادات التذاكر؟`'));
        return;
      }

      await ctx.defer();
      await ctx.typing();

      try {
        const result = await askAssistant({
          client: ctx.client,
          guild: ctx.guild,
          channel: ctx.channel,
          member: ctx.member ?? { id: ctx.user.id, roles: [] },
          userId: ctx.user.id,
          text: question,
        });

        const chunks = splitReply(result.content);
        await ctx.editReply({ content: chunks[0], allowedMentions: { parse: [] } });
        for (let i = 1; i < chunks.length; i += 1) {
          await ctx.followUp({ content: chunks[i], allowedMentions: { parse: [] } });
        }
      } catch (error) {
        ctx.releaseCooldown();
        throw error;
      }

      return;
    }

    if (subcommand === 'status') {
      const status = knowledgeStatus();
      const built = status.builtAt ? new Date(status.builtAt).toISOString() : 'لم يُبنَ بعد';
      await ctx.reply(
        infoReply(
          'حالة المساعد',
          [
            `- التفعيل: ${config.assistant.enabled ? 'مفعل' : 'معطل'}`,
            `- الذكاء الاصطناعي: ${aiConfigured() ? `مفعّل (${aiLabel()})` : 'غير مهيأ — تأكد من AI_API_KEY'}`,
            `- الرتب المسموحة: ${config.assistant.roleIds.join('، ') || 'لا شيء'} (والمالكون)`,
            `- فهرس المعرفة: ${status.files} ملف / ${status.chunks} مقطع — آخر بناء: ${built}`,
            `- طلبات تعديل مفتوحة/مقبولة: ${countOpenChangeRequests(ctx.guildId)}`,
          ].join('\n'),
        ),
      );
      return;
    }

    if (subcommand === 'reset') {
      resetAssistantHistory(ctx.guildId, ctx.channelId);
      await ctx.reply(okReply('انمسحت الذاكرة', 'المحادثة القادمة تبدأ من جديد في هذه القناة.'));
      return;
    }

    if (subcommand === 'requests') {
      const limitRaw = ctx.isSlash ? ctx.getInteger('limit') : Number.parseInt(ctx.args[1] ?? '', 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, limitRaw)) : 10;
      const requests = listChangeRequests(ctx.guildId, limit);

      if (requests.length === 0) {
        await ctx.reply(infoReply('طلبات التعديل', 'ما فيه طلبات مسجلة في هذا السيرفر.'));
        return;
      }

      const body = requests
        .map(
          (request) =>
            `**#${request.id}** [${STATUS_LABELS[request.status] ?? request.status}] ${request.title}\n> ${request.details.slice(0, 220)}${request.details.length > 220 ? '…' : ''}`,
        )
        .join('\n\n');

      await ctx.reply(infoReply('طلبات التعديل', body));
      return;
    }

    if (subcommand === 'resolve') {
      if (!isOwner) {
        await ctx.fail(errorReply('للمالك فقط', 'تحديث حالة الطلبات متاح لمالك البوت.'));
        return;
      }

      const id = ctx.isSlash ? ctx.getInteger('id') : Number.parseInt(ctx.args[1] ?? '', 10);
      const status = ctx.isSlash ? ctx.getString('status') : (ctx.args[2] ?? '').toLowerCase();

      if (!Number.isFinite(id) || !status) {
        await ctx.fail(
          errorReply('بيانات ناقصة', 'استخدم: `/assistant resolve id:1 status:done`'),
        );
        return;
      }

      try {
        const updated = setChangeRequestStatus(ctx.guildId, id, status);
        if (!updated) {
          await ctx.fail(errorReply('غير موجود', `ما فيه طلب تعديل رقم **${id}** في هذا السيرفر.`));
          return;
        }
        await ctx.reply(
          okReply(
            `طلب #${updated.id}`,
            `الحالة الجديدة: **${STATUS_LABELS[updated.status] ?? updated.status}** — ${updated.title}`,
          ),
        );
      } catch (error) {
        await ctx.fail(errorReply('حالة غير صحيحة', error.message));
      }
      return;
    }

    if (subcommand === 'reindex') {
      if (!isOwner) {
        await ctx.fail(errorReply('للمالك فقط', 'إعادة الفهرسة متاحة لمالك البوت.'));
        return;
      }

      await ctx.defer();
      const status = await rebuildKnowledge();
      invalidateServerCard();
      await ctx.editReply(
        okReply(
          'تمت إعادة الفهرسة',
          `${status.files} ملف و${status.chunks} مقطع.`,
        ),
      );
      return;
    }

    await ctx.fail(
      errorReply(
        'خيار غير معروف',
        'الخيارات: `ask`، `status`، `reset`، `requests`، `resolve`، `reindex`.',
      ),
    );
  },
};
