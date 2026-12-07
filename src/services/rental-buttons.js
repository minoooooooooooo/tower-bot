import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { formatNumber } from '../lib/activity-format.js';
import { createLogger } from '../lib/logger.js';
import { renewStoreRental } from './store.js';

/**
 * The renew button on `/store owned`.
 *
 * The custom id carries the owner and the item key, so a moderator viewing
 * someone else's page renews that member's rental rather than their own.
 */

const logger = createLogger('rental-button');

export const RENTAL_PREFIX = 'rent:renew:';

function stamp(ms) {
  return `<t:${Math.floor(Number(ms) / 1000)}:f>`;
}

function failure(result) {
  const name = result.item?.name ?? result.query ?? 'المنتج';

  switch (result.reason) {
    case 'funds':
      return (
        `ما عندك عملات كافية. **${name}** سعره **${formatNumber(result.totalPrice ?? result.item?.price ?? 0)}** ` +
        `وعندك **${formatNumber(result.balance)}**.`
      );
    case 'not-rented':
      return `إيجار **${name}** انتهى. استأجره من جديد من \`/store buy\`.`;
    case 'no-rent':
      return `**${name}** ما ينفع إيجار.`;
    case 'owned':
      return `**${name}** عندك نسخة دائمة، ما تحتاج تجدده.`;
    case 'limit':
      return `وصلت الحد الأقصى **${result.limit}** من **${name}**.`;
    case 'delivery':
      return result.message ?? 'التجديد فشل ورجعت عملاتك.';
    case 'database':
      return 'ما كمل التجديد. جرّب مرة ثانية.';
    default:
      return 'ما ضبط التجديد. جرّب مرة ثانية.';
  }
}

export async function handleRentalButton(interaction) {
  if (!interaction.guildId) return;

  const rest = String(interaction.customId).slice(RENTAL_PREFIX.length);
  const split = rest.indexOf(':');

  if (split <= 0) return;

  const ownerId = rest.slice(0, split);
  const key = rest.slice(split + 1);
  const isOwner = interaction.user.id === ownerId;

  if (!isOwner && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction
      .reply({
        content: 'هذا الإيجار مو لك. تقدر تجدد إيجارك من `/store owned`.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => null);
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => null);

  const member = isOwner
    ? interaction.member
    : await interaction.guild.members.fetch(ownerId).catch(() => null);

  let result;

  try {
    result = await renewStoreRental({
      guild: interaction.guild,
      guildId: interaction.guildId,
      userId: ownerId,
      member,
      key,
    });
  } catch (error) {
    logger.error(`Could not renew ${key} for ${ownerId}`, error);
    await interaction
      .editReply({ content: 'ما وصلت للمتجر. ما انخصم شي، جرّب بعد لحظة.' })
      .catch(() => null);
    return;
  }

  if (!result.ok) {
    await interaction.editReply({ content: `⚠️ ${failure(result)}` }).catch(() => null);
    return;
  }

  const until = stamp(result.expiresAt);

  await interaction
    .editReply({
      content:
        `♻️ **${result.item.name}** ${result.renewal ? 'تجدد' : 'بدأ'} — ينتهي ${until}.` +
        `\nالرصيد: **${formatNumber(result.balance)}** عملة.`,
      allowedMentions: { parse: [] },
    })
    .catch(() => null);
}
