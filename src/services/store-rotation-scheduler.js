import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { getEconomySettings } from './economy.js';
import { ensureDefaultRotations, pickShelf } from './store-rotation.js';
import { rotationEligibleItems } from './store-shelf.js';

/**
 * Picks the Friday shelf for every guild. A 30-minute tick is enough: the
 * period is a date, not a moment, and the shelf row makes the pick idempotent
 * for the whole week. The immediate tick on boot catches a restart that skipped
 * Friday and lands the first automatic shelf as soon as the bot is running.
 *
 * The guild list is the client's guild cache (the bot serves one server), plus
 * any guild that already has settings, so a guild the bot left is not retried
 * forever.
 */

const logger = createLogger('rotation-scheduler');

export const TICK_MS = 30 * 60 * 1000;

function rotationGuilds(client) {
  const ids = new Set(client?.guilds?.cache?.keys?.() ?? []);

  for (const row of getDb().prepare('SELECT guild_id FROM store_rotation_settings').all()) {
    ids.add(row.guild_id);
  }

  return [...ids];
}

function shelfSummary(shelf) {
  if (!shelf || shelf.items.length === 0) return null;

  if (shelf.mode === 'manual') {
    const percent = shelf.items[0]?.discount ?? 0;

    return {
      content:
        `🛍️ **رف الجمعة**\n` +
        `**${shelf.name}** — خصم **${percent}%** على ${shelf.items.length} منتجات.\n` +
        `ينتهي <t:${Math.floor(shelf.end / 1000)}:R>.`,
    };
  }

  const discounted = shelf.items.filter((item) => item.discount > 0);
  const low = discounted.length ? Math.min(...discounted.map((item) => item.discount)) : 0;
  const high = discounted.length ? Math.max(...discounted.map((item) => item.discount)) : 0;
  const range = discounted.length
    ? low === high
      ? `خصم **${low}%** على **${discounted.length}** منها`
      : `خصومات **${low}–${high}%** على **${discounted.length}** منها`
    : 'بلا خصومات هذا الأسبوع';

  return {
    content:
      `🛍️ **رف الأسبوع**\n` +
      `**${shelf.items.length}** منتجات معروضة، ${range}.\n` +
      (shelf.hideRest ? 'باقي المتجر مخفي، ورف جديد كل جمعة. ' : '') +
      `ينتهي <t:${Math.floor(shelf.end / 1000)}:R>.`,
  };
}

async function announce(client, guildId, shelf) {
  const summary = shelfSummary(shelf);

  if (!summary) return;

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
      content: summary.content,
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
      for (const guildId of rotationGuilds(client)) {
        try {
          ensureDefaultRotations(guildId);

          const { shelf, changed } = pickShelf(guildId, {
            eligible: rotationEligibleItems(guildId),
          });

          if (changed && shelf) await announce(client, guildId, shelf);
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
