import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { formatNumber } from '../lib/activity-format.js';
import { createLogger } from '../lib/logger.js';
import { linkedPoints } from './ebot-vex.js';
import { buyGameStoreItem, gameStoreEnabled } from './game-store.js';

/**
 * The buy buttons under `/game-store browse`.
 *
 * Each button carries only the item key; the member, guild and price are always
 * re-read from the live interaction, so a stale card can never charge an old
 * price or buy for someone else.
 */

const logger = createLogger('game-button');

export const GAME_STORE_PREFIX = 'game:buy:';

function failure(result) {
  switch (result.reason) {
    case 'unknown':
      return 'هذا الغرض ما عاد موجود. افتح `/game-store` من جديد.';
    case 'funds':
      return (
        `عملاتك ما تكفي: **${result.item?.name ?? 'الغرض'}** سعره ` +
        `**${formatNumber(result.item?.price ?? 0)}** وعندك **${formatNumber(result.balance ?? 0)}**.`
      );
    case 'channel':
      return 'روم الطلبات مو جاهز، وما انخصم منك شي. كلّم الإدارة.';
    case 'delivery':
      return 'ما وصل الطلب، ورجّعنا عملاتك. جرّب مرة ثانية.';
    default:
      return 'ما تم الشراء، وما انخصم منك شي.';
  }
}

export async function handleGameStoreButton(interaction) {
  if (!interaction.guildId) return;

  const key = `game:${String(interaction.customId).slice(GAME_STORE_PREFIX.length)}`;
  const manager = Boolean(interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild));

  if (!gameStoreEnabled(interaction.guildId) && !manager) {
    await interaction
      .reply({ content: 'قسم المتجر مقفل حاليًا.', flags: MessageFlags.Ephemeral })
      .catch(() => null);
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => null);

  const member =
    interaction.member ??
    (await interaction.guild?.members?.fetch?.(interaction.user.id).catch(() => null)) ??
    null;

  let result;

  try {
    let linked = null;

    try {
      linked = await linkedPoints(interaction.client, interaction.guildId);
    } catch {
      linked = null;
    }

    result = await buyGameStoreItem({
      guild: interaction.guild,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      member,
      key,
      linked,
    });
  } catch (error) {
    logger.error(`Game store button failed for ${key}`, error);
    await interaction
      .editReply({ content: 'ما وصلنا للمتجر. ما انخصم شي، جرّب بعد لحظة.' })
      .catch(() => null);
    return;
  }

  if (!result.ok) {
    await interaction.editReply({ content: `⚠️ ${failure(result)}` }).catch(() => null);
    return;
  }

  await interaction
    .editReply({
      content:
        `✅ **${result.item.name}** — خصمنا **${formatNumber(result.price)}** عملة، ` +
        `ورصيدك **${formatNumber(result.balance)}**.\n` +
        `> ${result.item.summary}\n` +
        `طلبك وصل روم المشرفين وهم ينفذونه.`,
      allowedMentions: { parse: [] },
    })
    .catch(() => null);
}
