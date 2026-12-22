import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { runGraveyardForGuild } from './graveyard.js';
import { ensureGraveyardPanel } from './graveyard-panel.js';

const logger = createLogger('graveyard-scheduler');

export const TICK_MS = 30 * 60 * 1000;

function graveyardGuilds(client) {
  const ids = new Set(client?.guilds?.cache?.keys?.() ?? []);

  for (const row of getDb().prepare('SELECT guild_id FROM graveyard_settings').all()) {
    ids.add(row.guild_id);
  }

  return [...ids];
}

async function resolveGuild(client, guildId) {
  const cached = client?.guilds?.cache?.get?.(guildId);

  if (cached) return cached;

  if (typeof client?.guilds?.fetch === 'function') {
    return client.guilds.fetch(guildId).catch(() => null);
  }

  return null;
}

export async function runGraveyardSchedulerTick(client, now = Date.now()) {
  let buried = 0;

  for (const guildId of graveyardGuilds(client)) {
    const guild = await resolveGuild(client, guildId);

    if (!guild) continue;

    try {
      const result = await runGraveyardForGuild(guild, now);

      if (result?.buried > 0) {
        logger.info(
          `Graveyard buried ${result.buried} member(s) in "${guild.name ?? guildId}"`,
        );
      }

      buried += result?.buried ?? 0;

      // Recreate the revive button message if it was deleted, and keep it in
      // sync after a restart. Never let a panel failure stop burials.
      try {
        const panel = await ensureGraveyardPanel(guild);

        if (panel?.created) {
          logger.info(`Graveyard panel posted in "${guild.name ?? guildId}"`);
        } else if (panel?.error) {
          logger.warn(`Graveyard panel failed in "${guild.name ?? guildId}": ${panel.error}`);
        }
      } catch (error) {
        logger.warn(`Graveyard panel failed in "${guild.name ?? guildId}": ${error.message}`);
      }
    } catch (error) {
      logger.warn(`Graveyard tick failed for ${guildId}: ${error.message}`);
    }
  }

  return buried;
}

export function startGraveyardScheduler(client) {
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;

    try {
      await runGraveyardSchedulerTick(client);
    } catch (error) {
      logger.error('Graveyard scheduler tick failed', error);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  setImmediate(tick);

  return () => clearInterval(timer);
}
