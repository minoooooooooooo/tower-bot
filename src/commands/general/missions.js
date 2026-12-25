import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { formatNumber } from '../../lib/activity-format.js';
import { embed } from '../../lib/embeds.js';
import { earnSettings, missionProgress } from '../../services/earnings.js';

function bar(done, goal) {
  const filled = Math.max(0, Math.min(10, Math.round((done / Math.max(1, goal)) * 10)));
  return '▰'.repeat(filled) + '▱'.repeat(10 - filled);
}

/** /missions — this week's three missions and the reward if the week ended now. */
async function show(ctx) {
  const settings = earnSettings(ctx.guildId);
  const missions = missionProgress(ctx.guildId, ctx.user.id);
  const complete = missions.filter((mission) => mission.complete).length;
  const reward = complete * settings.missionReward + (complete === missions.length ? settings.missionBonus : 0);
  const lines = missions.map(
    (mission) =>
      `${mission.complete ? '✅' : '⬜'} **${mission.label}**\n${bar(mission.done, mission.goal)} ${formatNumber(Math.min(mission.done, mission.goal))}/${formatNumber(mission.goal)}`,
  );

  await ctx.reply({
    embeds: [
      embed({
        title: '🎯 مهام الأسبوع',
        description:
          `${lines.join('\n\n')}\n\n` +
          `كل مهمة **${settings.missionReward}** عملة، والثلاث مع بعض **+${settings.missionBonus}** إضافية.\n` +
          `جائزتك لو انتهى الأسبوع الحين: **${reward}** عملة. تنصرف تلقائيًا يوم الجمعة.`,
        timestamp: false,
      }),
    ],
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('missions')
    .setDescription('شوف مهام الأسبوع وتقدمك فيها')
    .setContexts(InteractionContextType.Guild),

  name: 'missions',
  aliases: ['مهام', 'مهمات'],
  description: 'شوف مهام الأسبوع وتقدمك فيها',
  category: 'Economy',
  usage: 'missions',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx) {
    return show(ctx);
  },
};
