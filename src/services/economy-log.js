import { formatNumber } from '../lib/activity-format.js';
import { COLORS, embed } from '../lib/embeds.js';
import { createLogger } from '../lib/logger.js';
import { getEconomySettings } from './economy.js';

/**
 * The public coin log: every transfer and every purchase (a burn) is posted to
 * the guild's economy channel, so the ledger the study asks for is readable
 * without a staff command.
 *
 * The client is handed in on ready instead of being imported: services must not
 * depend on `src/index.js`. A guild with no channel configured is a no-op, and a
 * missing permission is logged once an hour rather than once per event.
 */

const logger = createLogger('economy-log');

const WARN_INTERVAL_MS = 60 * 60 * 1000;
const warned = new Map();

let client = null;

export function initEconomyLog(discordClient) {
  client = discordClient;
}

export function economyLogChannelId(guildId) {
  try {
    return getEconomySettings(guildId).logChannelId;
  } catch {
    return null;
  }
}

function warnOnce(key, message) {
  const now = Date.now();

  if (now - (warned.get(key) ?? 0) < WARN_INTERVAL_MS) return;

  warned.set(key, now);
  logger.warn(message);
}

async function deliver(guildId, payload) {
  if (!client) return null;

  const channelId = economyLogChannelId(guildId);

  if (!channelId) return null;

  try {
    const channel =
      client.channels.cache.get(channelId) ??
      (await client.channels.fetch(channelId).catch(() => null));

    if (!channel?.isTextBased?.()) {
      warnOnce(`${guildId}:type`, `Economy log channel ${channelId} is not a text channel`);
      return null;
    }

    return await channel.send(payload);
  } catch (error) {
    warnOnce(`${guildId}:send`, `Economy log to ${channelId} failed: ${error.message}`);
    return null;
  }
}

/**
 * A content line that pings the members involved outside the embed. Only these
 * ids are allowed to mention; roles and `@everyone` stay suppressed.
 */
function mentionMembers(ids, separator = ' ') {
  const users = [...new Set(ids.filter(Boolean).map(String))];

  return {
    content: users.map((id) => `<@${id}>`).join(separator),
    allowedMentions: { parse: [], users },
  };
}

/** One member paid another. Best-effort: the coins already moved. */
export function logTransfer({ guildId, fromId, toId, amount, fromBalance, toBalance }) {
  return deliver(guildId, {
    ...mentionMembers([fromId, toId]),
    embeds: [
      embed({
        title: 'تحويل عملات',
        description:
          `<@${fromId}> حوّل **${formatNumber(amount)}** عملة إلى <@${toId}>.`,
        color: COLORS.primary,
        fields: [
          { name: 'رصيد المرسل', value: `**${formatNumber(fromBalance)}**`, inline: true },
          { name: 'رصيد المستلم', value: `**${formatNumber(toBalance)}**`, inline: true },
        ],
        footer: 'سجل الاقتصاد · التحويلات لا تطبع عملات',
      }),
    ],
  });
}

/** A large transfer: legal, but flagged for a moderator to read. */
export function logTransferAlert({ guildId, fromId, toId, amount, fromBalance, toBalance }) {
  return deliver(guildId, {
    ...mentionMembers([fromId, toId]),
    embeds: [
      embed({
        title: 'تنبيه: تحويل كبير',
        description: `<@${fromId}> حوّل **${formatNumber(amount)}** عملة إلى <@${toId}>.`,
        color: COLORS.danger,
        fields: [
          { name: 'رصيد المرسل', value: `**${formatNumber(fromBalance)}**`, inline: true },
          { name: 'رصيد المستلم', value: `**${formatNumber(toBalance)}**`, inline: true },
        ],
        footer: 'سجل الاقتصاد · يحتاج مراجعة بشرية',
      }),
    ],
  });
}

/** A store purchase: the coins leave circulation here. */
export function logPurchase({ guildId, userId, itemName, itemKey, price, quantity = 1, balance }) {
  const name = String(itemName ?? '').trim() || String(itemKey ?? 'منتج');
  const count = Math.max(1, Math.trunc(Number(quantity) || 1));

  return deliver(guildId, {
    ...mentionMembers([userId]),
    embeds: [
      embed({
        title: 'شراء من المتجر',
        description:
          `<@${userId}> اشترى **${name}**${count > 1 ? ` ×${count}` : ''} ` +
          `مقابل **${formatNumber(price)}** عملة.`,
        color: COLORS.warning,
        fields: [{ name: 'الرصيد بعدها', value: `**${formatNumber(balance)}**`, inline: true }],
        footer: 'سجل الاقتصاد · المبلغ محروق',
      }),
    ],
  });
}

/** A character purchase, order, or staff change (public log). */
export function logCharacterOrder({
  guildId,
  kind,
  userId = null,
  characterName,
  price = 0,
  actorId = null,
  cancelledByManager = false,
  detail = null,
}) {
  const name = String(characterName ?? '').trim() || 'شخصية';
  const amount = formatNumber(price);
  let title;
  let description;
  let color;
  let footer;

  if (kind === 'delivered') {
    title = '✅ تسليم شخصية';
    description = `تم تسليم شخصية **${name}** إلى <@${userId}> مقابل **${amount}** عملة.`;
    color = COLORS.primary;
    footer = 'سجل الاقتصاد · شراء شخصية مكتمل';
  } else if (kind === 'cancelled') {
    title = '↩️ إلغاء طلب شخصية';
    description = cancelledByManager
      ? `المشرف <@${actorId}> ألغى طلب شخصية **${name}** لـ <@${userId}> وانرجعت له **${amount}** عملة.`
      : `<@${userId}> ألغى طلب شخصية **${name}** وانرجعت له **${amount}** عملة.`;
    color = COLORS.danger;
    footer = 'سجل الاقتصاد · إلغاء واسترجاع';
  } else if (kind === 'granted') {
    title = '🎁 منح شخصية';
    description = `المشرف <@${actorId}> منح <@${userId}> شخصية **${name}** مجانًا.`;
    color = COLORS.success;
    footer = 'سجل الاقتصاد · منح شخصية';
  } else if (kind === 'revoked') {
    title = '🚫 سحب شخصية';
    description = Number(price) > 0
      ? `المشرف <@${actorId}> سحب شخصية **${name}** من <@${userId}> وانرجعت له **${amount}** عملة.`
      : `المشرف <@${actorId}> سحب شخصية **${name}** من <@${userId}> بدون استرجاع عملات.`;
    color = COLORS.danger;
    footer = 'سجل الاقتصاد · سحب شخصية';
  } else if (kind === 'edited') {
    title = '✏️ تعديل شخصية';
    description =
      `المشرف <@${actorId}> عدّل شخصية **${name}**` +
      (detail ? ` — ${detail}` : '.');
    color = COLORS.warning;
    footer = 'سجل الاقتصاد · تعديل شخصية';
  } else {
    title = '🎭 طلب شراء شخصية';
    description =
      `<@${userId}> طلب شخصية **${name}** مقابل **${amount}** عملة. ` +
      'المبلغ محجوز لين المشرف يأكد التسليم.';
    color = COLORS.warning;
    footer = 'سجل الاقتصاد · حجز شراء شخصية';
  }

  return deliver(guildId, {
    ...mentionMembers([userId, actorId]),
    embeds: [
      embed({
        title,
        description,
        color,
        footer,
      }),
    ],
  });
}

/** A staff coin grant or cut: posted in the economy log channel. */
export function logAdminCoins({ guildId, userId, actorId, amount, balance = 0 }) {
  const value = Math.trunc(Number(amount) || 0);

  if (!value) return null;

  const granted = value > 0;
  const abs = formatNumber(Math.abs(value));

  return deliver(guildId, {
    ...mentionMembers([userId, actorId]),
    embeds: [
      embed({
        title: granted ? '➕ منح عملات' : '➖ خصم عملات',
        description: granted
          ? `المشرف <@${actorId}> منح <@${userId}> **${abs}** عملة.`
          : `المشرف <@${actorId}> خصم **${abs}** عملة من <@${userId}>.`,
        color: granted ? COLORS.success : COLORS.danger,
        fields: [
          { name: 'الرصيد بعدها', value: `**${formatNumber(balance)}**`, inline: true },
        ],
        footer: granted ? 'سجل الاقتصاد · منح من المشرفين' : 'سجل الاقتصاد · خصم من المشرفين',
      }),
    ],
  });
}

/** A paid revival from the graveyard: the paid part leaves circulation or becomes debt. */
export function logGraveyardRevive({
  guildId,
  userId,
  amount,
  paid = 0,
  debtAdded = 0,
  balance = 0,
  debtTotal = 0,
}) {
  const cost = Math.max(0, Math.trunc(Number(amount) || 0));
  const paidValue = Math.max(0, Math.trunc(Number(paid) || 0));
  const debtValue = Math.max(0, Math.trunc(Number(debtAdded) || 0));
  const totalDebt = Math.max(0, Math.trunc(Number(debtTotal) || 0));
  let description;

  if (paidValue > 0 && debtValue > 0) {
    description =
      `<@${userId}> دفع **${formatNumber(paidValue)}** عملة عشان يطلع من المقبرة، ` +
      `وتسجّل عليه **${formatNumber(debtValue)}** عملة دين من أصل **${formatNumber(cost)}**.`;
  } else if (debtValue > 0) {
    description =
      `<@${userId}> طلع من المقبرة، وتسجّل عليه **${formatNumber(debtValue)}** عملة دين ` +
      `من أصل **${formatNumber(cost)}** (ما كان عنده رصيد كافي).`;
  } else {
    description = `<@${userId}> دفع **${formatNumber(paidValue)}** عملة عشان يطلع من المقبرة.`;
  }

  const fields = [{ name: 'الرصيد بعدها', value: `**${formatNumber(balance)}**`, inline: true }];

  if (totalDebt > 0) {
    fields.push({ name: 'إجمالي الدين', value: `**${formatNumber(totalDebt)}**`, inline: true });
  }

  return deliver(guildId, {
    ...mentionMembers([userId]),
    embeds: [
      embed({
        title: '⚰️ إحياء من المقبرة',
        description,
        color: COLORS.warning,
        fields,
        footer: 'سجل الاقتصاد · إحياء من المقبرة',
      }),
    ],
  });
}

/** A rental is about to lapse: remind the renter in the public log too. */
export function logRentalReminder({ guildId, userId, itemName, itemKey, expiresAt, stageText }) {
  const name = String(itemName ?? '').trim() || String(itemKey ?? 'منتج');
  const stamp = Math.floor(Number(expiresAt) / 1000);

  return deliver(guildId, {
    ...mentionMembers([userId]),
    embeds: [
      embed({
        title: '⏳ إيجار ينتهي قريبًا',
        description: `**${name}** — ${stageText} (ينتهي <t:${stamp}:f>).`,
        color: COLORS.warning,
        footer: 'سجل الاقتصاد · تذكير إيجار',
      }),
    ],
  });
}
