import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { COLORS, embed } from '../lib/embeds.js';
import { createLogger } from '../lib/logger.js';
import { chargeCoinsWithDebt } from './coin-debt.js';
import { logGraveyardRevive } from './economy-log.js';
import { reviveGraveyardMember } from './graveyard.js';
import {
  getGraveyardSettings,
  saveGraveyardPanelMessage,
} from './graveyard-store.js';

const logger = createLogger('graveyard-panel');

export const GRAVEYARD_PREFIX = 'graveyard:';
export const GRAVEYARD_REVIVE_BUTTON = `${GRAVEYARD_PREFIX}revive`;
export const GRAVEYARD_REVIVE_COST = 5;

function panelPayload() {
  const button = new ButtonBuilder()
    .setCustomId(GRAVEYARD_REVIVE_BUTTON)
    .setLabel(`إحياء من المقبرة (${GRAVEYARD_REVIVE_COST} كوينز)`)
    .setStyle(ButtonStyle.Primary);

  return {
    embeds: [
      embed({
        title: '⚰️ المقبرة',
        description: [
          'إذا كنت في المقبرة وتشوف هذي الرسالة، اضغط الزر تحت عشان ترجع للسيرفر.',
          '',
          `**التكلفة:** ${GRAVEYARD_REVIVE_COST} كوينز — إذا ما عندك كفاية، الباقي يتسجل دين وينخصم أول ما تحصل كوينز.`,
        ].join('\n'),
        color: COLORS.muted,
        footer: 'الإحياء يرجع لك الوصول للسيرفر',
        timestamp: false,
      }),
    ],
    components: [new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [] },
  };
}

/**
 * Ensures the configured graveyard channel has the message with the revive
 * button: edits the remembered message, or posts a new one if it is gone.
 */
export async function ensureGraveyardPanel(guild, settings = getGraveyardSettings(guild.id)) {
  if (!settings?.roleId || !settings?.channelId) return { skipped: 'unconfigured' };

  let channel = guild.channels?.cache?.get?.(settings.channelId) ?? null;

  if (!channel && typeof guild.channels?.fetch === 'function') {
    channel = await guild.channels.fetch(settings.channelId).catch(() => null);
  }

  if (!channel) return { skipped: 'channel-missing' };
  if (typeof channel.send !== 'function') return { skipped: 'not-text' };

  const payload = panelPayload();

  if (settings.panelMessageId) {
    let message = null;

    if (typeof channel.messages?.fetch === 'function') {
      message = await channel.messages.fetch(settings.panelMessageId).catch(() => null);
    }

    if (!message) {
      message = channel.messages?.cache?.get?.(settings.panelMessageId) ?? null;
    }

    if (message && typeof message.edit === 'function') {
      try {
        await message.edit(payload);
        return { updated: true, messageId: message.id, channelId: channel.id };
      } catch (error) {
        // Unknown message means it was deleted between fetch and edit; post a
        // fresh one below. Other failures (permissions, etc.) are reported.
        if (Number(error?.code) !== 10008) {
          return { error: error.message, channelId: channel.id };
        }
      }
    }
  }

  try {
    const sent = await channel.send(payload);
    const messageId = sent?.id ?? null;

    if (messageId) saveGraveyardPanelMessage(guild.id, messageId);

    return { created: true, messageId, channelId: channel.id };
  } catch (error) {
    logger.warn(`Could not post the graveyard panel in ${channel.id ?? settings.channelId}: ${error.message}`);
    return { error: error.message, channelId: channel.id ?? settings.channelId };
  }
}

async function resolveMember(interaction, guild) {
  const cached =
    guild.members?.cache?.get?.(interaction.user.id) ?? interaction.member ?? null;

  if (cached?.roles?.cache?.has) return cached;

  return (await guild.members?.fetch?.(interaction.user.id).catch(() => null)) ?? cached;
}

/** Routes the revive button: charge 5 coins (debt for the rest) and unbury. */
export async function handleGraveyardButton(interaction) {
  if (String(interaction.customId) !== GRAVEYARD_REVIVE_BUTTON) return false;

  if (!interaction.guild) {
    await interaction
      .reply({ content: 'هذا الزر يشتغل داخل السيرفر بس.', flags: MessageFlags.Ephemeral })
      .catch(() => null);
    return true;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => null);

  const guild = interaction.guild;
  const settings = getGraveyardSettings(guild.id);

  if (!settings?.roleId) {
    await interaction
      .editReply({ content: 'المقبرة مو مضبوطة الحين، كلّم مشرف.' })
      .catch(() => null);
    return true;
  }

  const member = await resolveMember(interaction, guild);
  const hasRole = Boolean(member?.roles?.cache?.has?.(settings.roleId));

  if (!hasRole) {
    await interaction
      .editReply({
        content: 'ما عليك رتبة المقبرة، ما انخصم منك شي.',
        allowedMentions: { parse: [] },
      })
      .catch(() => null);
    return true;
  }

  const result = await reviveGraveyardMember(guild, member, {
    actorId: interaction.user.id,
    reason: `إحياء بالزر (${GRAVEYARD_REVIVE_COST} كوينز)`,
  });

  if (result.error === 'remove') {
    await interaction
      .editReply({
        content: `ما قدرت أشيل رتبة المقبرة: ${result.message}. تأكد أن رتبتي فوقها وما انخصم منك شي.`,
      })
      .catch(() => null);
    return true;
  }

  if (result.error === 'stuck') {
    await interaction
      .editReply({
        content: `رتبة المقبرة لسا موجودة (<@&${result.roleId}>)، فما انخصم منك شي. كلّم مشرف.`,
        allowedMentions: { parse: [] },
      })
      .catch(() => null);
    return true;
  }

  if (result.already || result.error === 'unconfigured') {
    await interaction
      .editReply({ content: 'ما عليك رتبة المقبرة، ما انخصم منك شي.' })
      .catch(() => null);
    return true;
  }

  let charge;

  try {
    charge = chargeCoinsWithDebt({
      guildId: guild.id,
      userId: interaction.user.id,
      amount: GRAVEYARD_REVIVE_COST,
      type: 'graveyard_revive',
      actorId: interaction.user.id,
      detail: { source: 'graveyard button' },
    });
  } catch (error) {
    logger.error(`Could not charge graveyard revive for ${interaction.user.id}`, error);
    await interaction
      .editReply({ content: 'رجعت من المقبرة، بس صار خطأ في تسجيل الخصم. كلّم مشرف.' })
      .catch(() => null);
    return true;
  }

  void logGraveyardRevive({
    guildId: guild.id,
    userId: interaction.user.id,
    amount: GRAVEYARD_REVIVE_COST,
    paid: charge.paid,
    debtAdded: charge.debtAdded,
    balance: charge.balance,
    debtTotal: charge.debtTotal,
  });

  const lines = ['✅ رجعت من المقبرة.'];

  if (charge.paid > 0 && charge.debtAdded > 0) {
    lines.push(
      `خصمت **${charge.paid}** كوينز من أصل **${GRAVEYARD_REVIVE_COST}**، ` +
        `والباقي **${charge.debtAdded}** انسجل دين وينخصم تلقائيًا أول ما تحصل كوينز.`,
    );
  } else if (charge.debtAdded > 0) {
    lines.push(
      `تسجّل عليك **${charge.debtAdded}** كوينز دين، وتنخصم تلقائيًا أول ما تحصل كوينز.`,
    );
  } else {
    lines.push(`خصمت منك **${GRAVEYARD_REVIVE_COST}** كوينز.`);
  }

  if (charge.debtTotal > 0) lines.push(`إجمالي دينك: **${charge.debtTotal}** كوينز.`);
  lines.push(`رصيدك الحين: **${charge.balance}** كوينز.`);

  if (result.accessRestored) lines.push('ورجع لك الوصول لكل الرومات.');
  if (result.accessFailed) {
    lines.push(`⚠️ ما قدرت أرجّع رتبة الوصول الكامل: ${result.accessFailed}`);
  }
  if (result.rolesRestored > 0) {
    lines.push(`ورجعت لك **${result.rolesRestored}** من رتبك الأصلية.`);
  }
  if (result.restoreFailures?.length > 0) {
    lines.push(`⚠️ ما قدرت أرجّع **${result.restoreFailures.length}** من رتبك الأصلية.`);
  }

  await interaction
    .editReply({ content: lines.join('\n'), allowedMentions: { parse: [] } })
    .catch(() => null);

  return true;
}
