import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { errorReply, infoReply } from '../../lib/replies.js';
import {
  autocompleteCharacters,
  buildCharacterEmbed,
  characterInfoFooter,
  resolveActiveCharacter,
} from '../../services/character-display.js';
import { ownedCharacterIds } from '../../services/character-store.js';

export default {
  data: new SlashCommandBuilder()
    .setName('character')
    .setDescription('ابحث عن شخصية بالاسم أو اسم العمل')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('name')
        .setDescription('اسم الشخصية أو اسم العمل')
        .setRequired(true)
        .setAutocomplete(true)
        .setMaxLength(100),
    ),

  name: 'character',
  aliases: ['شخصية'],
  description: 'ابحث عن شخصية بالاسم أو اسم العمل',
  category: 'General',
  usage: 'character <name>',
  cooldown: 3,
  guildOnly: true,

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);

    if (focused.name !== 'name') {
      await interaction.respond([]);
      return;
    }

    const choices = autocompleteCharacters(focused.value).map((character) => ({
      name: `${character.name}${character.series ? ` — ${character.series}` : ''}`.slice(0, 100),
      value: character.id,
    }));

    await interaction.respond(choices);
  },

  async execute(ctx) {
    if (!ctx.guildId) {
      return ctx.reply(infoReply('ما فيه سيرفر', 'هذا الأمر يشتغل داخل السيرفر بس.'));
    }

    const query = ctx.isSlash ? ctx.getString('name') : ctx.args.join(' ');
    const character = resolveActiveCharacter(query);

    if (!character) {
      return ctx.reply(
        errorReply(
          'شخصية غير معروفة',
          'جرّب تكتب جزء من الاسم أو اسم العمل، أو شوف القائمة بـ `/characters`.',
        ),
      );
    }

    const owned = ownedCharacterIds(ctx.guildId, ctx.user.id).has(character.id);
    const footer = characterInfoFooter(ctx.guildId, ctx.user.id, character);
    const { embed, file } = buildCharacterEmbed({
      guildId: ctx.guildId,
      character,
      owned,
      footer,
    });

    await ctx.reply({
      embeds: [embed],
      files: file ? [file] : [],
    });
  },
};
