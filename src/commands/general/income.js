import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { formatNumber } from '../../lib/activity-format.js';
import { embed } from '../../lib/embeds.js';
import { EARN_TYPE_LABELS, dailyStatus, earnSettings, earningsBreakdown } from '../../services/earnings.js';

/** /income — where this member's coins came from in the last 30 days. */
async function show(ctx) {
  const settings = earnSettings(ctx.guildId);
  const breakdown = earningsBreakdown(ctx.guildId, ctx.user.id);
  const daily = dailyStatus(ctx.guildId, ctx.user.id);
  const sources = [['earn', 'مكافآت المستويات'], ...Object.entries(EARN_TYPE_LABELS)];
  const lines = sources
    .filter(([type]) => breakdown[type])
    .map(([type, label]) => `• ${label}: **${formatNumber(breakdown[type])}**`);
  const total = sources.reduce((sum, [type]) => sum + (breakdown[type] ?? 0), 0);

  await ctx.reply({
    embeds: [
      embed({
        title: '💰 دخلك آخر 30 يوم',
        description:
          (lines.length ? lines.join('\n') : 'ما كسبت شي بعد — ابدأ باليومية.') +
          `\n\nالمجموع: **${formatNumber(total)}** عملة.`,
        fields: [
          {
            name: 'اليومية',
            value: daily.claimed ? `✅ استلمتها · سلسلة ${daily.streak}` : `متاحة: **${daily.amount}** عملة`,
            inline: true,
          },
          {
            name: 'النشاط اليومي',
            value: `حتى **${settings.msgDailyCap}** من الرسائل و**${settings.voiceDailyCap}** من الصوت`,
            inline: true,
          },
          {
            name: 'كل أسبوع',
            value: `أنشط 3: ${settings.weeklyTop.join(' / ')} · المهام حتى ${settings.missionReward * 3 + settings.missionBonus}`,
            inline: true,
          },
        ],
        timestamp: false,
      }),
    ],
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('income')
    .setDescription('شوف دخلك من العملات آخر 30 يوم حسب المصدر')
    .setContexts(InteractionContextType.Guild),

  name: 'income',
  aliases: ['دخل', 'كسب'],
  description: 'شوف دخلك من العملات آخر 30 يوم حسب المصدر',
  category: 'Economy',
  usage: 'income',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx) {
    return show(ctx);
  },
};
