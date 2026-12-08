import { createLogger } from '../lib/logger.js';
import {
  dueLots,
  lotById,
  refreshLotMessage,
  resolveChannel,
  resultEmbed,
  sendReminders,
  settleLot,
  unfinishedLots,
} from './auctions.js';

/**
 * The auction clock runs every 30 seconds: bids extend a lot by minutes, so a
 * slow tick would let a snipe land after the advertised end. A settlement is
 * guarded by the row's status, so two ticks or a restart can never close the
 * same lot twice.
 */

const logger = createLogger('auction-scheduler');

export const TICK_MS = 30 * 1000;

function resultLine(lot, outcome) {
  const title = `**${lot.title}**`;

  if (outcome === 'awaiting') {
    return `🏁 ${title} — فاز <@${lot.winnerId}> بـ **${lot.winningBid.toLocaleString('en-US')}** عملة. التسليم يدوي من الإدارة.`;
  }

  if (outcome === 'sold') {
    return `🏁 ${title} — فاز <@${lot.winnerId}> بـ **${lot.winningBid.toLocaleString('en-US')}** عملة.`;
  }

  if (outcome === 'refunded') {
    return `↩️ ${title} — الفائز صار يملك المنتج، فانرجعت عملاته.`;
  }

  if (outcome === 'failed') {
    return `⚠️ ${title} — تعذّر التسليم، فانرجعت عملات الفائز.`;
  }

  if (outcome === 'unsold') {
    return lot.closeReason === 'reserve'
      ? `↩️ ${title} — ما وصل السعر الاحتياطي، فانرجعت المزايدة.`
      : `— ${title} — انتهى بدون مزايدات.`;
  }

  return null;
}

/** Edits the pinned card, says the result and DMs the winner. */
async function announceResult(client, lot, outcome) {
  await refreshLotMessage(client, lot.id);

  const line = resultLine(lot, outcome);

  if (line) {
    const channel = await resolveChannel(client, lot.channelId);

    if (channel?.isTextBased?.()) {
      await channel
        .send({ content: line, allowedMentions: { parse: [] } })
        .catch((error) => logger.warn(`Could not announce auction #${lot.id}: ${error.message}`));
    }
  }

  if (!lot.winnerId) return;
  if (outcome !== 'sold' && outcome !== 'awaiting') return;

  try {
    const user = await client.users.fetch(lot.winnerId);
    const note = outcome === 'awaiting'
      ? 'راقب قناة المزاد — الإدارة بتسلّمك القطعة يدويًا.'
      : lot.lotType === 'character'
        ? 'الشخصية صارت في مجموعتك داخل متجر الأكتفتي.'
        : 'المنتج صار في ملكك.';

    await user.send({
      content:
        `🎉 **مبروك، فزت بالمزاد**\n` +
        `**${lot.title}** مقابل **${lot.winningBid.toLocaleString('en-US')}** عملة.\n${note}`,
      allowedMentions: { parse: [] },
    });
  } catch {
    // A closed DM is not a failure worth logging at error level.
  }
}

async function closeLot(client, id, now) {
  const result = await settleLot(id, { client, now });

  if (!result.ok) {
    if (result.reason !== 'early' && result.reason !== 'not-live' && result.reason !== 'raced') {
      logger.warn(`Auction #${id} did not settle: ${result.reason ?? 'unknown'}`);
    }
    return null;
  }

  await announceResult(client, result.lot, result.outcome);

  logger.info(`Auction #${id} closed as ${result.outcome}`);

  return result;
}

export function startAuctionScheduler(client) {
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;

    try {
      const now = Date.now();

      // A restart can land between "settling" and the delivery; finish those
      // first, then close whatever ran out while the process was down.
      for (const row of unfinishedLots()) {
        try {
          const result = await settleLot(row.id, { client, now });

          if (result.ok) await announceResult(client, result.lot, result.outcome);
        } catch (error) {
          logger.error(`Could not finish auction #${row.id}`, error);
        }
      }

      for (const row of dueLots(now)) {
        try {
          await closeLot(client, row.id, now);
        } catch (error) {
          logger.error(`Could not settle auction #${row.id}`, error);
        }
      }

      await sendReminders(client, now).catch((error) =>
        logger.warn(`Auction reminders failed: ${error.message}`),
      );
    } catch (error) {
      logger.error('Auction scheduler tick failed', error);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  setImmediate(tick);

  return () => clearInterval(timer);
}
