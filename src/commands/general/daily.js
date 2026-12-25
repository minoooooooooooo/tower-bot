import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { formatNumber } from '../../lib/activity-format.js';
import { errorReply, okReply, warnReply } from '../../lib/replies.js';
import { claimDaily, earnSettings } from '../../services/earnings.js';

/** /daily — claim the streak-based daily coin reward. */
async function claim(ctx) {
  const result = claimDaily(ctx.guildId, ctx.user.id, { accountCreatedAt: ctx.user.createdTimestamp });

  if (result.ok) {
    const next = Math.min(earnSettings(ctx.guildId).dailyMax, result.amount + earnSettings(ctx.guildId).dailyStep);

    await ctx.reply(
      okReply(
        `استلمت **${result.amount}** عملة`,
        `🔥 سلسلتك **${result.streak}** يوم · رصيدك **${formatNumber(result.balance)}**.\n` +
          `ارجع بكرة تاخذ **${next}** — لو فوّت يوم ترجع السلسلة من البداية.`,
      ),
    );
    return;
  }

  if (result.reason === 'claimed') {
    await ctx.fail(warnReply('استلمتها اليوم', `سلسلتك **${result.streak}** يوم. ارجع بكرة (اليوم يبدأ منتصف الليل).`));
    return;
  }

  if (result.reason === 'age') {
    await ctx.fail(errorReply('حسابك جديد', `المكافأة اليومية لحسابات عمرها ${result.minDays} يوم أو أكثر.`));
    return;
  }

  await ctx.fail(warnReply('المكافآت موقفة', 'الإدارة موقفة دخل العملات مؤقتًا.'));
}

export default {
  data: new SlashCommandBuilder()
    .setName('daily')
    .setDescription('استلم مكافأتك اليومية وشوف سلسلتك')
    .setContexts(InteractionContextType.Guild),

  name: 'daily',
  aliases: ['يومية', 'daily-reward'],
  description: 'استلم مكافأتك اليومية وشوف سلسلتك',
  category: 'Economy',
  usage: 'daily',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx) {
    return claim(ctx);
  },
};
