import { formatNumber } from '../lib/activity-format.js';
import { COLORS, embed } from '../lib/embeds.js';
import { createLogger } from '../lib/logger.js';
import { getEconomySettings } from './economy.js';

/**
 * The public coin log: every transfer and every purchase (a burn) is posted to
 * the guild's economy channel, so the ledger the study asks for is readable
 * without a staff command.
 *
 * The client is handed in on ready instead of being imported: services must not
 * depend on `src/index.js`. A guild with no channel configured is a no-op, and a
 * missing permission is logged once an hour rather than once per event.
 */

const logger = createLogger('economy-log');

const WARN_INTERVAL_MS = 60 * 60 * 1000;
const warned = new Map();

let client = null;

export function initEconomyLog(discordClient) {
  client = discordClient;
}

export function economyLogChannelId(guildId) {
  try {
    return getEconomySettings(guildId).logChannelId;
  } catch {
    return null;
  }
}

function warnOnce(key, message) {
  const now = Date.now();

  if (now - (warned.get(key) ?? 0) < WARN_INTERVAL_MS) return;

  warned.set(key, now);
  logger.warn(message);
}

async function deliver(guildId, payload) {
  if (!client) return null;

  const channelId = economyLogChannelId(guildId);

  if (!channelId) return null;

  try {
    const channel =
      client.channels.cache.get(channelId) ??
      (await client.channels.fetch(channelId).catch(() => null));

    if (!channel?.isTextBased?.()) {
      warnOnce(`${guildId}:type`, `Economy log channel ${channelId} is not a text channel`);
      return null;
    }

    return await channel.send(payload);
  } catch (error) {
    warnOnce(`${guildId}:send`, `Economy log to ${channelId} failed: ${error.message}`);
    return null;
  }
}

/** One member paid another. Best-effort: the coins already moved. */
export function logTransfer({ guildId, fromId, toId, amount, fromBalance, toBalance }) {
  return deliver(guildId, {
    embeds: [
      embed({
        title: 'Coin Transfer',
        description: `<@${fromId}> sent **${formatNumber(amount)}** coins to <@${toId}>.`,
        color: COLORS.primary,
        fields: [
          { name: 'Sender Balance', value: `**${formatNumber(fromBalance)}**`, inline: true },
          { name: 'Receiver Balance', value: `**${formatNumber(toBalance)}**`, inline: true },
        ],
        footer: 'Economy log · Transfers do not mint coins',
      }),
    ],
    allowedMentions: { parse: [] },
  });
}

/** A large transfer: legal, but flagged for a moderator to read. */
export function logTransferAlert({ guildId, fromId, toId, amount, fromBalance, toBalance }) {
  return deliver(guildId, {
    embeds: [
      embed({
        title: 'Alert: Large Transfer',
        description: `<@${fromId}> sent **${formatNumber(amount)}** coins to <@${toId}>.`,
        color: COLORS.danger,
        fields: [
          { name: 'Sender Balance', value: `**${formatNumber(fromBalance)}**`, inline: true },
          { name: 'Receiver Balance', value: `**${formatNumber(toBalance)}**`, inline: true },
        ],
        footer: 'Economy log · Needs human review',
      }),
    ],
    allowedMentions: { parse: [] },
  });
}

/** A store purchase: the coins leave circulation here. */
export function logPurchase({ guildId, userId, itemName, itemKey, price, quantity = 1, balance }) {
  const name = String(itemName ?? '').trim() || String(itemKey ?? 'item');
  const count = Math.max(1, Math.trunc(Number(quantity) || 1));

  return deliver(guildId, {
    embeds: [
      embed({
        title: 'Store Purchase',
        description:
          `<@${userId}> bought **${name}**${count > 1 ? ` ×${count}` : ''} ` +
          `for **${formatNumber(price)}** coins.`,
        color: COLORS.warning,
        fields: [{ name: 'Balance After', value: `**${formatNumber(balance)}**`, inline: true }],
        footer: 'Economy log · Coins burned',
      }),
    ],
    allowedMentions: { parse: [] },
  });
}
