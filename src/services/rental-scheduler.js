import { createLogger } from '../lib/logger.js';
import { expireDueRentals, sendRentalReminders } from './rentals.js';

/**
 * The rental clock: one hourly tick sends the 2-day / 12-hour reminders and
 * revokes whatever lapsed. Reminders are recorded per stage, so a restart can
 * never DM the same stage twice.
 */

const logger = createLogger('rental-scheduler');

export const TICK_MS = 60 * 60 * 1000;

export function startRentalScheduler(client) {
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;

    try {
      const now = Date.now();

      await sendRentalReminders(client, now).catch((error) =>
        logger.warn(`Rental reminders failed: ${error.message}`),
      );

      const expired = await expireDueRentals(client, now);

      if (expired > 0) logger.info(`Revoked ${expired} lapsed rental(s)`);
    } catch (error) {
      logger.error('Rental scheduler tick failed', error);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  setImmediate(tick);

  return () => clearInterval(timer);
}
