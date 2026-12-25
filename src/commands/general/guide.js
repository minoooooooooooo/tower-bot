import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { guideFiles } from '../../services/guides.js';

/** /guide — the explainer images for earning and transferring coins. */
async function show(ctx) {
  await ctx.reply({
    content: 'هذي طرق كسب العملات وكيف تحوّل:',
    files: guideFiles(['earn', 'transfer']),
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('guide')
    .setDescription('صور شرح كسب العملات والتحويل')
    .setContexts(InteractionContextType.Guild),

  name: 'guide',
  aliases: ['شرح', 'explain'],
  description: 'صور شرح كسب العملات والتحويل',
  category: 'Economy',
  usage: 'guide',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx) {
    return show(ctx);
  },
};
