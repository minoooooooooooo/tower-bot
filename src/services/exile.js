import { PermissionFlagsBits } from 'discord.js';
import { formatDurationArabic } from '../lib/durations.js';
import { COLORS, embed } from '../lib/embeds.js';
import { createLogger } from '../lib/logger.js';
import {
  allExileRoleIds,
  getExileLogChannelId,
  levelLabel,
  listExceptionIds,
  listSetUpRoles,
} from './exile-store.js';
import {
  applyHidingRole,
  captureOriginalRoleIds,
  restoreRoleSet,
} from './role-swap.js';

const logger = createLogger('exile');

const OVERWRITE_CONCURRENCY = 3;
const AUDIT_REASON_LIMIT = 500;

/**
 * A server-wide "see every room" role. Channel overwrites cannot beat a role
 * that is allowed everywhere, so exiling a member must take this off first and
 * `/exile-release` must give it back.
 */
export const EXILE_ACCESS_ROLE_ID = '1402366805153939667';

const warned = new Map();
const WARN_INTERVAL_MS = 60 * 60 * 1000;

function warnThrottled(key, message) {
  const now = Date.now();

  if (now - (warned.get(key) ?? 0) < WARN_INTERVAL_MS) return;

  warned.set(key, now);
  logger.warn(message);
}

function auditReason(text) {
  return String(text ?? '').slice(0, AUDIT_REASON_LIMIT);
}

/**
 * Validates that the bot can add or remove a role. Used for the exile roles
 * themselves and for the fixed all-access role, which must not be blocked by a
 * managed flag or the role hierarchy.
 */
export function manageableRoleProblem(guild, role) {
  if (!role) return 'حدّد رتبة عزل.';

  if (role.id === guild.id) {
    return 'رتبة @everyone ما تنفع رتبة عزل.';
  }

  if (role.managed) {
    return `**${role.name}** مرتبطة بتكامل وما تنضاف يدويًا.`;
  }

  const me = guild.members?.me;

  if (!me) return 'ما قدرت أقرأ ملفي في السيرفر. جرّب بعد لحظة.';

  if (!me.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    return 'أحتاج **إدارة الرتب** عشان أعدّل صلاحيات القنوات لهذي الرتبة.';
  }

  const botTop = me.roles?.highest?.position ?? 0;

  if (role.position >= botTop) {
    return `رتبتي لازم تكون **فوق ${role.name}**. ارفع رتبتي في إعدادات السيرفر → الرتب وجرّب مرة ثانية.`;
  }

  return null;
}

/**
 * Validates the role a level is about to point at. Administrator is refused on
 * purpose: it bypasses channel overwrites, so a setup would silently do
 * nothing while `/exile` claimed success.
 */
export function roleProblem(guild, role) {
  const base = manageableRoleProblem(guild, role);

  if (base) return base;

  if (role.permissions?.has(PermissionFlagsBits.Administrator)) {
    return `**${role.name}** عندها **مسؤول**، وهذا يتجاوز كل صلاحيات القنوات. شلها منها أول.`;
  }

  return null;
}

/** Loads the fixed all-access role, or null when the server does not have it. */
export async function resolveAccessRole(guild) {
  return (
    guild.roles.cache.get(EXILE_ACCESS_ROLE_ID) ??
    (await guild.roles.fetch(EXILE_ACCESS_ROLE_ID).catch(() => null))
  );
}

/** Refuses targets the bot cannot meaningfully punish or outrank. */
export function memberProblem(guild, member) {
  if (!member) return 'حدّد عضو تعزله.';

  if (member.user?.bot) return 'البوتات ما تنعزل.';

  if (member.id === guild.ownerId) {
    return 'صاحب السيرفر ما ينعزل — يتجاوز كل الصلاحيات.';
  }

  const me = guild.members?.me;

  if (!me) return 'ما قدرت أقرأ ملفي في السيرفر. جرّب بعد لحظة.';

  if (member.id === me.id) return 'ما أقدر أعزل نفسي.';

  if (member.permissions?.has(PermissionFlagsBits.Administrator)) {
    return 'هذا العضو عنده **مسؤول**، وهذا يتجاوز كل صلاحيات القنوات. شلها أول.';
  }

  const botTop = me.roles?.highest?.position ?? 0;

  if ((member.roles?.highest?.position ?? 0) >= botTop) {
    return 'أعلى رتبة عند هذا العضو أعلى من رتبتي أو نفسها، فما أقدر أغيّر رتبه. ارفع رتبتي أول.';
  }

  return null;
}

/** Threads inherit their parent, and DM channels are not guild channels. */
export function isHideableChannel(channel) {
  if (!channel) return false;
  if (typeof channel.isThread === 'function' && channel.isThread()) return false;
  if (typeof channel.isDMBased === 'function' && channel.isDMBased()) return false;
  if (typeof channel.isTextBased !== 'function' && !channel.parentId && !channel.permissionOverwrites) {
    return false;
  }

  return typeof channel.permissionOverwrites?.edit === 'function';
}

async function fetchAllChannels(guild) {
  if (typeof guild.channels?.fetch === 'function') {
    try {
      const all = await guild.channels.fetch();

      if (all?.size) return [...all.values()];
    } catch (error) {
      logger.warn(
        `Could not fetch every channel in "${guild.name ?? guild.id}": ${error.message}`,
      );
    }
  }

  return [...(guild.channels?.cache?.values?.() ?? [])];
}

function currentOverwrite(channel, roleId) {
  return channel.permissionOverwrites?.cache?.get?.(roleId) ?? null;
}

function stateOf(channel, exceptionIds, exceptionParents) {
  if (exceptionIds.has(channel.id)) return 'allow';
  if (exceptionParents.has(channel.id)) return 'neutral';
  return 'deny';
}

async function editOverwrite(channel, role, state, reason) {
  const view = PermissionFlagsBits.ViewChannel;
  const overwrite = currentOverwrite(channel, role.id);

  if (state === 'deny') {
    if (overwrite?.deny?.has(view) && !overwrite?.allow?.has(view)) return false;

    await channel.permissionOverwrites.edit(
      role,
      { ViewChannel: false },
      { reason: auditReason(reason) },
    );
    return true;
  }

  if (state === 'allow') {
    if (overwrite?.allow?.has(view)) return false;

    await channel.permissionOverwrites.edit(
      role,
      { ViewChannel: true },
      { reason: auditReason(reason) },
    );
    return true;
  }

  // A category that contains an exception must not hide it. Clearing our own
  // overwrite is enough; the channel-level allow still wins.
  if (!overwrite) return false;
  if (!overwrite.allow?.has(view) && !overwrite.deny?.has(view)) return false;

  await channel.permissionOverwrites.edit(
    role,
    { ViewChannel: null },
    { reason: auditReason(reason) },
  );
  return true;
}

async function mapLimit(items, limit, run) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await run(items[index], index);
    }
  }

  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    () => worker(),
  );

  await Promise.all(workers);
  return results;
}

/**
 * Applies one role's rules to every channel in the guild. Safe to re-run: an
 * overwrite that already matches is left alone, which keeps a second setup from
 * spending its rate limit on no-ops.
 */
export async function reconcileRole(guild, role, exceptionIds, { reason } = {}) {
  const exceptions = new Set(exceptionIds);
  const channels = (await fetchAllChannels(guild)).filter(isHideableChannel);
  const parents = new Set();

  for (const channel of channels) {
    if (exceptions.has(channel.id) && channel.parentId) parents.add(channel.parentId);
  }

  const label = reason ?? `إعداد العزل: ${role.name}`;
  let updated = 0;
  let skipped = 0;
  const failed = [];

  await mapLimit(channels, OVERWRITE_CONCURRENCY, async (channel) => {
    const state = stateOf(channel, exceptions, parents);

    try {
      const changed = await editOverwrite(channel, role, state, label);

      if (changed) updated += 1;
      else skipped += 1;
    } catch (error) {
      failed.push({
        channelId: channel.id,
        name: channel.name ?? channel.id,
        message: error.message,
      });
    }
  });

  return { updated, skipped, failed, total: channels.length, allowed: exceptions.size };
}

/**
 * Applies one configured role's rules to a freshly created channel. Shared by
 * the exile and graveyard services so both handle exception categories the same
 * way. Returns how many overwrites changed.
 */
export async function applyRoleCreationRule(channel, role, exceptionIds, reason) {
  const guild = channel.guild;
  const exceptions = exceptionIds instanceof Set ? exceptionIds : new Set(exceptionIds ?? []);
  const state = exceptions.has(channel.id) ? 'allow' : 'deny';
  let updated = 0;

  if (await editOverwrite(channel, role, state, reason)) updated += 1;

  // A brand-new exception can land inside a category that was hidden earlier;
  // clearing the category deny keeps it findable in the sidebar.
  if (state === 'allow' && channel.parentId) {
    const parent =
      guild.channels.cache.get(channel.parentId) ??
      (await guild.channels.fetch(channel.parentId).catch(() => null));

    if (parent && isHideableChannel(parent)) {
      if (await editOverwrite(parent, role, 'neutral', reason)) updated += 1;
    }
  }

  return updated;
}

/**
 * New channels and categories get the same treatment. One broken role must not
 * stop the rest, and the handler never throws into the gateway.
 */
export async function applyCreationRules(channel) {
  const guild = channel?.guild;

  if (!guild || !isHideableChannel(channel)) return { updated: 0, failed: 0 };

  let updated = 0;
  let failed = 0;

  for (const { roleId } of listSetUpRoles(guild.id)) {
    try {
      const role =
        guild.roles.cache.get(roleId) ??
        (await guild.roles.fetch(roleId).catch(() => null));

      if (!role) continue;

      const exceptions = listExceptionIds(guild.id, roleId);
      const reason = `إعداد العزل: قناة جديدة لـ ${role.name}`;

      updated += await applyRoleCreationRule(channel, role, exceptions, reason);
    } catch (error) {
      failed += 1;
      warnThrottled(
        `create:${guild.id}:${roleId}`,
        `Could not apply exile rules to #${channel.name ?? channel.id} in "${guild.name ?? guild.id}": ${error.message}`,
      );
    }
  }

  return { updated, failed };
}

/**
 * Swaps the member down to the chosen exile role: every manageable role is
 * removed, the chosen level role is added, and the original roles (minus every
 * exile role) are returned so the caller can persist them for release.
 */
export async function assignExileRole(member, roleId, reason) {
  const exclusionIds = new Set(allExileRoleIds(member.guild.id));
  exclusionIds.add(roleId);
  const originalRoleIds = captureOriginalRoleIds(member, {
    excludeIds: [...exclusionIds],
  });
  const swap = await applyHidingRole(member, roleId, { reason: auditReason(reason) });

  if (!swap.ok) {
    const messages = [...swap.failures, ...swap.rollbackFailures]
      .map((entry) => entry?.message)
      .filter(Boolean);
    const error = new Error(messages.join('؛ ') || 'ما قدرت أطبّق رتبة العزل.');
    error.failures = swap.failures;
    error.rollbackFailures = swap.rollbackFailures;
    throw error;
  }

  return {
    added: swap.added,
    removed: swap.removed,
    failed: [],
    originalRoleIds,
  };
}

/** Restores the exact role snapshot captured when the exile started. */
export async function restoreExileRoles(member, originalRoleIds, reason) {
  const result = await restoreRoleSet(member, originalRoleIds, {
    reason: auditReason(reason),
  });

  return {
    restoredCount: result.addedRoleIds.length,
    restoredRoleIds: result.addedRoleIds,
    removedExtraIds: result.removedExtraIds,
    failures: result.failures,
  };
}

/** Removes every exile role the member still holds. */
export async function removeExileRoles(member, extraRoleId, reason) {
  const ids = new Set(allExileRoleIds(member.guild.id));

  if (extraRoleId) ids.add(extraRoleId);

  const removed = [];
  const failed = [];

  for (const id of ids) {
    if (!member.roles.cache.has(id)) continue;

    try {
      await member.roles.remove(id, auditReason(reason));
      removed.push(id);
    } catch (error) {
      failed.push({ roleId: id, message: error.message });
    }
  }

  return { removed, failed };
}

function auditFields({ userId, actorId, level, roleId, reason, at, releasedAt }) {
  const fields = [
    { name: 'العضو', value: `<@${userId}>`, inline: true },
    { name: 'المستوى', value: levelLabel(level), inline: true },
    { name: 'الرتبة', value: `<@&${roleId}>`, inline: true },
    { name: 'بواسطة', value: `<@${actorId}>`, inline: true },
  ];

  if (releasedAt) {
    fields.push({
      name: 'محجوز لمدة',
      value: formatDurationArabic(releasedAt - at),
      inline: true,
    });
  }

  fields.push({
    name: 'السبب',
    value: reason?.trim() ? reason.trim().slice(0, 300) : '—',
    inline: false,
  });

  return fields;
}

/**
 * Posts one embed in the configured audit channel. Never throws: a missing or
 * unwritable log channel must not make exiling fail.
 */
export async function sendExileLog(guild, entry) {
  const channelId = getExileLogChannelId(guild.id);

  if (!channelId) return false;

  let channel;

  try {
    channel =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId));
  } catch {
    channel = null;
  }

  if (!channel?.isTextBased?.()) {
    warnThrottled(
      `log-missing:${guild.id}:${channelId}`,
      `Exile log channel ${channelId} is missing or not text-based in "${guild.name ?? guild.id}".`,
    );
    return false;
  }

  const me = guild.members?.me;
  const permissions = me ? channel.permissionsFor?.(me) : null;

  if (
    permissions &&
    !permissions.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])
  ) {
    warnThrottled(
      `log-perm:${guild.id}:${channelId}`,
      `Cannot post in the exile log channel #${channel.name ?? channelId}: needs View Channel, Send Messages and Embed Links.`,
    );
    return false;
  }

  const titles = {
    exile: 'تم عزل عضو',
    level: 'تغيّر مستوى العزل',
    release: 'تم فك العزل',
  };
  const colors = {
    exile: COLORS.danger,
    level: COLORS.warning,
    release: COLORS.success,
  };

  try {
    await channel.send({
      allowedMentions: { parse: [] },
      embeds: [
        embed({
          title: titles[entry.type] ?? 'تحديث عزل',
          fields: auditFields(entry),
          color: colors[entry.type] ?? COLORS.primary,
          footer: entry.footer,
        }),
      ],
    });
    return true;
  } catch (error) {
    warnThrottled(
      `log-send:${guild.id}:${channelId}`,
      `Could not post in the exile log channel #${channel.name ?? channelId}: ${error.message}`,
    );
    return false;
  }
}
