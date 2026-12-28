import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { infoReply } from '../../lib/replies.js';
import { characterPageMessage } from '../../services/character-display.js';

export default {
  data: new SlashCommandBuilder()
    .setName('characters')
    .setDescription('اعرض كل شخصيات المتجر، شخصية في كل صفحة')
    .setContexts(InteractionContextType.Guild),

  name: 'characters',
  aliases: ['الشخصيات'],
  description: 'اعرض كل شخصيات المتجر',
  category: 'General',
  usage: 'characters',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx) {
    if (!ctx.guildId) {
      return ctx.reply(infoReply('ما فيه سيرفر', 'هذا الأمر يشتغل داخل السيرفر بس.'));
    }

    const payload = characterPageMessage({
      guildId: ctx.guildId,
      mode: 'all',
      ownerId: ctx.user.id,
      targetId: ctx.user.id,
    });

    if (payload.empty) {
      return ctx.reply(infoReply('ما فيه شخصيات', 'ما فيه شخصيات معروضة حاليًا.'));
    }

    await ctx.reply({
      embeds: payload.embeds,
      components: payload.components,
      files: payload.files,
    });
  },
};
