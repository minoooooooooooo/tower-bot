import { createLogger } from '../lib/logger.js';
import { getEconomySettings } from './economy.js';
import {
  logEarningsError,
  settleActivity,
  settleBehavior,
  settleBirthdays,
  settleWeek,
} from './earnings.js';
import { settleLottery } from './lottery.js';

/**
 * Pays the scheduled income: today's activity income (every tick, up to the
 * daily caps), birthday gifts, last week's leaderboard prizes, missions and
 * lottery draw, and last month's good-behaviour bonus. Every payout is
 * idempotent (services/earnings.js, services/lottery.js), so a short tick and
 * a restart are both safe.
 */

const logger = createLogger('earnings-scheduler');

export const TICK_MS = 10 * 60 * 1000;

const MEDALS = ['🥇', '🥈', '🥉'];

async function announceWeek(client, guildId, week, lottery) {
  const parts = [];

  if (week?.winners?.length) {
    const lines = week.winners.map(
      (winner) => `${MEDALS[winner.place - 1] ?? '🏅'} <@${winner.userId}> · **${winner.prize}** عملة`,
    );

    parts.push(`🏆 **أنشط أعضاء الأسبوع**\n${lines.join('\n')}`);
  }

  if (week?.missions) parts.push(`🎯 ${week.missions} أعضاء أكملوا مهام الأسبوع واستلموا جوائزهم.`);

  if (lottery?.winnerId) {
    parts.push(`🎟️ **اليانصيب:** <@${lottery.winnerId}> ربح **${lottery.prize}** عملة من ${lottery.tickets} تذكرة.`);
  }

  if (parts.length === 0) return;

  const channelId = getEconomySettings(guildId).logChannelId;
  if (!channelId) return;

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) return;

  const users = new Set();
  for (const winner of week?.winners ?? []) {
    if (winner.userId) users.add(String(winner.userId));
  }
  if (lottery?.winnerId) users.add(String(lottery.winnerId));

  await channel
    .send({
      content: parts.join('\n'),
      allowedMentions: { parse: [], users: [...users] },
    })
    .catch((error) => logger.warn(`Could not announce the week in ${guildId}: ${error.message}`));
}

export function startEarningsScheduler(client) {
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;

    const now = Date.now();
    const createdAt = (userId) => client.users.cache.get(userId)?.createdTimestamp ?? null;

    try {
      for (const guildId of client.guilds.cache.keys()) {
        try {
          settleActivity(guildId, { now, createdAt });
        } catch (error) {
          logEarningsError(`Activity income for ${guildId}`, error);
        }

        try {
          settleBirthdays(guildId, { now });
        } catch (error) {
          logEarningsError(`Birthday gifts for ${guildId}`, error);
        }

        let week = null;
        let lottery = null;

        try {
          week = settleWeek(guildId, { now, createdAt });
        } catch (error) {
          logEarningsError(`Weekly prizes for ${guildId}`, error);
        }

        try {
          lottery = settleLottery(guildId, { now });
        } catch (error) {
          logEarningsError(`Lottery for ${guildId}`, error);
        }

        if ((week && !week.skipped) || (lottery && !lottery.skipped)) {
          await announceWeek(client, guildId, week?.skipped ? null : week, lottery?.skipped ? null : lottery);
        }

        try {
          settleBehavior(guildId, { now });
        } catch (error) {
          logEarningsError(`Good behaviour for ${guildId}`, error);
        }
      }
    } catch (error) {
      logger.error('Earnings scheduler tick failed', error);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  setImmediate(tick);

  return () => clearInterval(timer);
}
