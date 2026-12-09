import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { getEconomySettings } from './economy.js';
import { ensureDefaultRotations, pickRotation } from './store-rotation.js';

/**
 * Picks the Friday shelf for every guild that has rotations. A 30-minute tick
 * is enough: the period is a date, not a moment, and the state row makes the
 * pick idempotent for the whole week. The immediate tick on boot catches a
 * restart that skipped Friday.
 */

const logger = createLogger('rotation-scheduler');

export const TICK_MS = 30 * 60 * 1000;

function rotationGuilds() {
  return getDb()
    .prepare('SELECT DISTINCT guild_id FROM store_rotations')
    .all()
    .map((row) => row.guild_id);
}

async function announce(client, guildId, rotation, period) {
  let channelId = null;

  try {
    channelId = getEconomySettings(guildId).logChannelId;
  } catch {
    return;
  }

  if (!channelId) return;

  try {
    const guild =
      client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
    const channel =
      guild?.channels?.cache?.get(channelId) ??
      (await guild?.channels?.fetch(channelId).catch(() => null));

    if (!channel?.isTextBased?.()) return;

    await channel.send({
      content:
        `🛍️ **رف الجمعة**\n` +
        `**${rotation.name}** — خصم **${rotation.discount}%** على ${rotation.items.length} منتجات.\n` +
        `ينتهي <t:${Math.floor(period.end / 1000)}:R>.`,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.warn(`Could not announce the rotation in ${guildId}: ${error.message}`);
  }
}

export function startRotationScheduler(client) {
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;

    try {
      // Every guild the bot is in gets the default shelves once.
      for (const guildId of client.guilds?.cache?.keys?.() ?? []) {
        try {
          ensureDefaultRotations(guildId);
        } catch (error) {
          logger.warn(`Default shelves for ${guildId} failed: ${error.message}`);
        }
      }

      for (const guildId of rotationGuilds()) {
        try {
          const { rotation, changed, period } = pickRotation(guildId);

          if (changed && rotation) await announce(client, guildId, rotation, period);
        } catch (error) {
          logger.warn(`Rotation pick for ${guildId} failed: ${error.message}`);
        }
      }
    } catch (error) {
      logger.error('Rotation scheduler tick failed', error);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  setImmediate(tick);

  return () => clearInterval(timer);
}
