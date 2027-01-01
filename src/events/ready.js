import { ActivityType } from 'discord.js';
import { config } from '../config.js';
import { registerCommands } from '../handlers/command-registry.js';
import { buildLabel } from '../lib/build-info.js';
import { createLogger } from '../lib/logger.js';
import { startBirthdayScheduler } from '../services/birthday-scheduler.js';
import { startSummaryScheduler } from '../services/summary-scheduler.js';
import { startModerationScheduler } from '../services/moderation-scheduler.js';
import { startGraveyardScheduler } from '../services/graveyard-scheduler.js';
import { initEconomyLog } from '../services/economy-log.js';
import { startEconomyScheduler } from '../services/economy-scheduler.js';
import { startEarningsScheduler } from '../services/earnings-scheduler.js';
import { startRentalScheduler } from '../services/rental-scheduler.js';
import { startRotationScheduler } from '../services/store-rotation-scheduler.js';
import { startAuctionScheduler } from '../services/auction-scheduler.js';
import { startTimerScheduler } from '../services/timers.js';
import { startAssistant } from '../services/assistant.js';
import { initQuiz, recoverUnfinishedQuizzes } from '../services/quiz.js';
import { linkedPoints } from '../services/ebot-vex.js';
import { ensureCoinBackfill } from '../services/profile-store.js';
import {
  reconcileVoiceSessions,
  startActivityHeartbeat,
} from '../services/activity.js';

const logger = createLogger('ready');

export default {
  name: 'clientReady',
  once: true,
  async execute(client) {
    logger.info(`Logged in as ${client.user.tag} (${client.user.id})`);
    logger.info(`Serving ${client.guilds.cache.size} server(s)`);
    logger.info(buildLabel());

    client.user.setPresence({
      status: 'online',
      activities: [{ name: `${config.prefix}help | /help`, type: ActivityType.Watching }],
    });

    // A restart during a quiz must give the member their roles back before
    // anything else can touch the server.
    initQuiz(client);

    try {
      const recovered = await recoverUnfinishedQuizzes(client);

      if (recovered > 0) {
        logger.warn(`Closed ${recovered} unfinished quiz session(s) after restart`);
      }
    } catch (error) {
      logger.warn(`Could not recover unfinished quiz sessions: ${error.message}`);
    }

    startBirthdayScheduler(client);
    startSummaryScheduler(client);
    startModerationScheduler(client);
    startGraveyardScheduler(client);

    // The public coin log posts through this reference; the monthly economy
    // report runs on its own tick and is idempotent per calendar month.
    initEconomyLog(client);
    startEconomyScheduler(client);
    startEarningsScheduler(client);
    startRentalScheduler(client);
    startRotationScheduler(client);
    startAuctionScheduler(client);
    startTimerScheduler(client);

    try {
      await startAssistant(client);
    } catch (error) {
      logger.error('Could not start the admin assistant (the bot continues without it)', error);
    }

    try {
      await reconcileVoiceSessions(client);
      startActivityHeartbeat();
    } catch (error) {
      // Stats are useful but never worth blocking startup.
      logger.error('Could not start activity tracking', error);
    }

    // Pay the levels members already earned once, before their first card view.
    for (const guild of client.guilds.cache.values()) {
      try {
        const linked = await linkedPoints(client, guild.id);
        const seeded = ensureCoinBackfill(guild.id, linked);

        if (seeded > 0) {
          logger.info(`Backfilled coins for ${seeded} profile(s) in ${guild.id}`);
        }
      } catch (error) {
        logger.warn(`Could not backfill coins for ${guild.id}: ${error.message}`);
      }
    }

    if (!config.clientId) {
      logger.warn('CLIENT_ID is not set - skipping slash command registration');
      return;
    }

    try {
      await registerCommands(client, client.commands, config.guildId);
    } catch (error) {
      logger.error('Failed to register slash commands', error);
    }
  },
};
