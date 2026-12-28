import { formatNumber } from '../lib/activity-format.js';
import {
  confirmationInstruction,
  hasPendingConfirmation,
  registerConfirmation,
} from '../lib/confirm.js';
import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { errorReply, okReply, warnReply } from '../lib/replies.js';
import { settleProfile } from './profile-store.js';
import {
  auctionChannelId,
  bidAnnouncement,
  checkBid,
  liveLot,
  parseBidAmount,
  placeBid,
  refreshLotMessage,
  topBid,
} from './auctions.js';

const logger = createLogger('auction-channel');

/**
 * The auction channel speaks one language: a bare number is a bid. Everything
 * else is ordinary chat and never touches the lot.
 *
 * A bid is a two-step message, exactly like a transfer: the number asks, then
 * `تأكيد` / `confirm` escrows the coins. The prompt spells out that the amount
 * is held until someone outbids, because that is the part members forget.
 */

const BRIEF_MS = 10_000;

function scheduleDelete(message, ms = BRIEF_MS) {
  if (!message?.delete) return;

  const timer = setTimeout(() => message.delete().catch(() => {}), ms);
  timer.unref?.();
}

async function brief(message, payload, ms = BRIEF_MS) {
  const reply = await message.reply({ ...payload, allowedMentions: { parse: [] } }).catch(() => null);

  if (reply) scheduleDelete(reply, ms);

  return reply;
}

function reasonReply(result) {
  switch (result.reason) {
    case 'amount':
      return errorReply('مبلغ غير صالح', 'اكتب رقم صحيح أكبر من صفر.');
    case 'ended':
      return warnReply('انتهى المزاد', 'انتظر نتيجة المزاد.');
    case 'self':
      return warnReply(
        'إنت أعلى مزايد',
        `مزايدتك الحالية **${formatNumber(result.current)}** عملة.`,
      );
    case 'low':
      return warnReply(
        'المزايدة منخفضة',
        `أعلى مزايدة **${formatNumber(result.current)}**، ` +
          `فأقل مزايدة جديدة **${formatNumber(result.minimum)}**.`,
      );
    case 'start':
      return warnReply(
        'أقل من سعر البداية',
        `أقل مزايدة **${formatNumber(result.minimum)}** عملة.`,
      );
    case 'funds':
      return warnReply(
        'رصيدك ما يكفي',
        `عندك **${formatNumber(result.balance)}** عملة، والمطلوب **${formatNumber(result.amount)}**.`,
      );
    case 'owned':
      return warnReply('تملكه أصلًا', 'ما تحتاج تزايد على شي تملكه.');
    case 'not-live':
      return warnReply('المزاد مو شغّال', 'ما فيه مزاد مفتوح الحين.');
    case 'database':
      return errorReply('صار خطأ', 'ما انحجز المبلغ. جرّب مرة ثانية.');
    default:
      return warnReply('ما تمت المزايدة', 'جرّب مبلغ ثاني.');
  }
}

/** Handles one message in the auction channel. Returns true when consumed. */
export async function handleAuctionMessage(message) {
  if (!message.inGuild() || message.author.bot) return false;

  const channelId = auctionChannelId(message.guildId);

  if (!channelId || String(message.channelId) !== String(channelId)) return false;

  const amount = parseBidAmount(message.content);

  if (amount === null) return false;

  const lot = liveLot(message.guildId);

  // The channel is bids-only, but numbers with no lot are chat, not errors.
  if (!lot) return true;

  if (Date.now() >= lot.endsAt) {
    await brief(message, warnReply('انتهى المزاد', 'انتظر نتيجة المزاد.'));
    return true;
  }

  if (hasPendingConfirmation({ guildId: message.guildId, channelId, userId: message.author.id })) {
    await brief(
      message,
      warnReply('عندك تأكيد مفتوح', 'اكتب **تأكيد** أو **إلغاء** قبل مزايدة جديدة.'),
    );
    return true;
  }

  try {
    settleProfile(message.guildId, message.author.id);
  } catch {
    // A profile that cannot settle is treated as its stored balance.
  }

  const check = checkBid({
    lot,
    top: topBid(lot.id),
    userId: message.author.id,
    amount,
    balance: balanceFor(message.guildId, message.author.id),
  });

  if (!check.ok) {
    await brief(message, reasonReply(check));
    return true;
  }

  const prompt = await message
    .reply({
      ...warnReply(
        'تأكيد المزايدة',
        [
          `بتحجز **${formatNumber(amount)}** عملة على **${lot.title}**.`,
          'المبلغ ينخصم من رصيدك الحين كضمان، ويرجع كامل إذا جا أحد أعلى منك.',
          'ما تقدر تسحب مزايدتك بعد التأكيد.',
          confirmationInstruction(),
        ].join('\n'),
      ),
      allowedMentions: { parse: [] },
    })
    .catch(() => null);

  if (!prompt) return true;

  await registerConfirmation({
    ctx: {
      guildId: message.guildId,
      channelId: message.channelId,
      user: message.author,
      commandName: 'auction',
    },
    message: prompt,
    command: 'auction',
    deleteTrigger: true,
    run: async (client) => {
      const result = placeBid({
        guildId: message.guildId,
        lotId: lot.id,
        userId: message.author.id,
        userName: message.member?.displayName ?? message.author.username,
        amount,
      });

      // The bid message and the prompt are both gone by now; the lot card and
      // the short confirmations carry the state.
      await message.delete().catch(() => {});

      const channel = message.channel;
      const say = async (payload, ms) => {
        const sent = await channel
          .send({ ...payload, allowedMentions: { parse: [] } })
          .catch(() => null);

        if (sent) scheduleDelete(sent, ms);
      };

      if (!result.ok) {
        await say(reasonReply(result), 12_000);
        return;
      }

      const updated = result.lot;

      // Leave a lasting public record in the channel, exactly like a bid from
      // the Activity. The typed number and the prompt are gone by now, so this
      // line is the evidence of who bid what.
      await channel
        .send({
          content: bidAnnouncement({
            userId: message.author.id,
            amount: result.bid.amount,
            lot: updated,
            source: 'channel',
          }),
          allowedMentions: { parse: [] },
        })
        .catch(() => null);

      const lines = [
        `انحجز **${formatNumber(result.bid.amount)}** عملة على **${updated.title}**.`,
        result.previous
          ? `انرجعت مزايدة **${formatNumber(result.previous.amount)}** لصاحبها.`
          : null,
        `رصيدك بعد الحجز: **${formatNumber(result.balance)}**.`,
        `ينتهي <t:${Math.floor(updated.endsAt / 1000)}:R>.`,
      ].filter(Boolean);

      await say(okReply('مزايدتك مسجلة', lines.join('\n')), 15_000);

      if (result.extended) {
        await say(
          warnReply(
            'انمدّد المزاد',
            `مزايدة قريبة من النهاية، فصار ينتهي <t:${Math.floor(updated.endsAt / 1000)}:R>.`,
          ),
          15_000,
        );
      }

      await refreshLotMessage(client, updated.id).catch((error) =>
        logger.warn(`Could not refresh auction #${updated.id}: ${error.message}`),
      );
    },
  });

  return true;
}

function balanceFor(guildId, userId) {
  const row = getDb()
    .prepare('SELECT coins FROM profiles WHERE guild_id = ? AND user_id = ?')
    .get(String(guildId), String(userId));

  return Number(row?.coins) || 0;
}
