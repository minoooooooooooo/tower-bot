import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { infoReply } from '../../lib/replies.js';
import { resolveUser } from '../../lib/resolve.js';
import { characterPageMessage } from '../../services/character-display.js';

function targetInfo(ctx, client) {
  if (ctx.isSlash) {
    const member = ctx.getMember('user') ?? null;
    const user = ctx.getUser('user') ?? member?.user ?? ctx.user;
    return { user, member };
  }

  return ctx.args.length
    ? resolveUser(client, ctx.args[0], ctx.message).then((user) => ({
        user,
        member: ctx.guild?.members?.cache?.get?.(user?.id) ?? ctx.member ?? null,
      }))
    : Promise.resolve({ user: ctx.user, member: ctx.member ?? null });
}

export default {
  data: new SlashCommandBuilder()
    .setName('mycharacters')
    .setDescription('اعرض شخصياتك المملوكة، أو شخصيات عضو ثاني')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) =>
      option.setName('user').setDescription('عضو ثاني تبي تشوف شخصياته (اختياري)').setRequired(false),
    ),

  name: 'mycharacters',
  aliases: ['شخصياتي'],
  description: 'اعرض شخصياتك المملوكة',
  category: 'General',
  usage: 'mycharacters [@member]',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx, client) {
    if (!ctx.guildId) {
      return ctx.reply(infoReply('ما فيه سيرفر', 'هذا الأمر يشتغل داخل السيرفر بس.'));
    }

    const { user: target, member } = await targetInfo(ctx, client);
    const targetUser = target ?? ctx.user;
    const targetName =
      member?.displayName ?? targetUser.globalName ?? targetUser.username ?? 'عضو';
    const targetIconURL =
      member?.displayAvatarURL?.({ size: 64 }) ??
      targetUser.displayAvatarURL?.({ size: 64 }) ??
      null;

    const payload = characterPageMessage({
      guildId: ctx.guildId,
      mode: 'mine',
      ownerId: ctx.user.id,
      targetId: targetUser.id,
      targetName,
      targetIconURL,
    });

    if (payload.empty) {
      const body =
        String(targetUser.id) === String(ctx.user.id)
          ? 'ما عندك شخصيات بعد. اشترِ واحدة من المتجر.'
          : `ما عند **${targetName}** شخصيات بعد.`;

      return ctx.reply(infoReply('ما فيه شخصيات', body));
    }

    await ctx.reply({
      embeds: payload.embeds,
      components: payload.components,
      files: payload.files,
    });
  },
};
