import { createLogger } from '../lib/logger.js';
import { economyReportPayload } from './economy-card.js';
import {
  economySnapshot,
  economyTimeZone,
  markReportPosted,
  previousMonth,
  reportGuilds,
} from './economy.js';

/**
 * The monthly report: on the first tick after a local month ends, the card for
 * that month is posted to the guild's report channel and the month is recorded,
 * so a restart or a slow tick can never publish it twice.
 */

const logger = createLogger('economy-scheduler');

export const TICK_MS = 30 * 60 * 1000;

/**
 * Publishes one month. A missing channel is a configuration problem (mark it,
 * so the tick stops retrying a deleted channel); a failed send is not, and the
 * month stays unmarked for the next tick.
 */
export async function postMonthlyReport(client, guildId, { channelId, now = Date.now(), month = null } = {}) {
  const timeZone = economyTimeZone(guildId);
  const window = month ?? previousMonth(new Date(now), timeZone);

  const guild =
    client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));

  if (!guild) {
    logger.warn(`Monthly economy report for ${guildId} skipped: guild unavailable`);
    return { posted: false, reason: 'guild' };
  }

  const channel =
    guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));

  if (!channel?.isTextBased?.()) {
    logger.warn(`Monthly economy report for ${guildId} skipped: channel ${channelId} is gone`);
    markReportPosted(guildId, window.key);
    return { posted: false, reason: 'channel' };
  }

  const snapshot = economySnapshot(guildId, window);
  const payload = economyReportPayload(snapshot, { label: window.label, timeZone });

  await channel.send(payload);

  markReportPosted(guildId, window.key);
  logger.info(`Monthly economy report for ${guildId} published for ${window.key}`);

  return { posted: true, month: window.key, snapshot };
}

export function startEconomyScheduler(client) {
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;

    try {
      const now = Date.now();

      for (const row of reportGuilds()) {
        const timeZone = economyTimeZone(row.guildId);
        const month = previousMonth(new Date(now), timeZone);

        if (row.lastReportMonth === month.key) continue;

        try {
          await postMonthlyReport(client, row.guildId, {
            channelId: row.reportChannelId,
            now,
            month,
          });
        } catch (error) {
          logger.warn(
            `Monthly economy report for ${row.guildId} failed: ${error.message} (will retry)`,
          );
        }
      }
    } catch (error) {
      logger.error('Economy scheduler tick failed', error);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  setImmediate(tick);

  return () => clearInterval(timer);
}
