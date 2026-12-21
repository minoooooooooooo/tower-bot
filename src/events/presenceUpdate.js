import { createLogger } from '../lib/logger.js';
import { recordPresence } from '../services/activity-store.js';

const logger = createLogger('presence-activity');

const THROTTLE_MS = 5 * 60 * 1000;
const lastWrite = new Map();

/**
 * A member counts as seen when they are online, idle or busy. Going offline
 * also stamps the sighting: the scheduler sees online members directly, and
 * this stamp keeps their last-seen time honest after they disconnect. Writes
 * are throttled per member so status/activity changes do not flood SQLite.
 */
export default {
  name: 'presenceUpdate',
  execute(_oldPresence, newPresence) {
    try {
      const guildId = newPresence?.guild?.id;
      const userId = newPresence?.userId ?? newPresence?.member?.id ?? null;
      const status = newPresence?.status;

      if (!guildId || !userId) return;
      if (newPresence?.member?.user?.bot) return;
      if (!status) return;

      const key = `${guildId}:${userId}`;
      const now = Date.now();

      if (now - (lastWrite.get(key) ?? 0) < THROTTLE_MS) return;

      lastWrite.set(key, now);
      recordPresence({ guildId, userId, at: now });
    } catch (error) {
      logger.error('Presence tracking failed', error);
    }
  },
};
