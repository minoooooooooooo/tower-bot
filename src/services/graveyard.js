import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { createLogger } from '../lib/logger.js';
import { trackingSince } from './activity-store.js';
import {
  EXILE_ACCESS_ROLE_ID,
  applyRoleCreationRule,
  isHideableChannel,
  manageableRoleProblem,
  reconcileRole,
  resolveAccessRole,
  roleProblem,
} from './exile.js';
import {
  applyHidingRole,
  captureOriginalRoleIds,
  memberRoleIds,
  restoreRoleSet,
} from './role-swap.js';
import {
  createGraveyardRecord,
  getActiveGraveyard,
  getGraveyardSettings,
  lastGraveyardReleaseMap,
  listActiveGraveyard,
  memberLastSeenMap,
  recordGraveyardRelease,
  releaseActiveGraveyard,
} from './graveyard-store.js';

const logger = createLogger('graveyard');

/** A member not seen for this long is buried automatically. */
export const GRAVEYARD_UNSEEN_MS = 7 * 24 * 60 * 60 * 1000;

export const GRAVEYARD_REASON = 'غير مرئي لمدة أسبوع';

const warned = new Map();
const WARN_INTERVAL_MS = 60 * 60 * 1000;

function warnThrottled(key, message) {
  const now = Date.now();

  if (now - (warned.get(key) ?? 0) < WARN_INTERVAL_MS) return;

  warned.set(key, now);
  logger.warn(message);
}

export function graveyardRoleProblem(guild, role) {
  if (!role) return 'حدّد رتبة المقبرة.';

  return roleProblem(guild, role);
}

export function graveyardChannelProblem(channel) {
  if (!channel) return 'حدّد روم التذكرة اللي تبقى ظاهرة.';

  if (channel.type === ChannelType.GuildCategory) {
    return 'اختر روم عادية (مو فئة) عشان تبقى ظاهرة داخل الفئة.';
  }

  if (!isHideableChannel(channel)) {
    return 'هذي القناة ما تنفع استثناء — اختر روم نصية أو صوتية عادية.';
  }

  return null;
}

/** Why the bot must skip a member; null means they can be buried. */
export function burialBlockReason(guild, member) {
  if (!member) return 'missing';

  if (member.user?.bot) return 'bot';

  if (member.id === guild.ownerId) return 'owner';

  const me = guild.members?.me;

  if (!me) return 'self';

  if (member.id === me.id) return 'self';

  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return 'admin';

  const botTop = me.roles?.highest?.position ?? 0;

  if ((member.roles?.highest?.position ?? 0) >= botTop) return 'hierarchy';

  return null;
}

/**
 * Applies the graveyard role's channel rules to a newly created channel. Uses
 * the same overwrite helper as exile so the exception channel and its parent
 * category behave identically.
 */
export async function applyGraveyardCreationRules(channel) {
  const guild = channel?.guild;

  if (!guild || !isHideableChannel(channel)) return { updated: 0, failed: 0 };

  const settings = getGraveyardSettings(guild.id);

  if (!settings?.roleId || !settings?.channelId) return { updated: 0, failed: 0 };

  try {
    const role =
      guild.roles.cache.get(settings.roleId) ??
      (await guild.roles.fetch(settings.roleId).catch(() => null));

    if (!role) return { updated: 0, failed: 0 };

    const updated = await applyRoleCreationRule(
      channel,
      role,
      new Set([settings.channelId]),
      `إعداد المقبرة: قناة جديدة لـ ${role.name}`,
    );

    return { updated, failed: 0 };
  } catch (error) {
    warnThrottled(
      `create:${guild.id}:${settings.roleId}`,
      `Could not apply graveyard rules to #${channel.name ?? channel.id} in "${guild.name ?? guild.id}": ${error.message}`,
    );
    return { updated: 0, failed: 1 };
  }
}

/**
 * Burials `now` for one guild. Members whose role disappeared (manual removal)
 * or who left are released from the active list, never re-buried in that same
 * pass. The inactive condition is checked only against existing roles, and a
 * revival records a new release time so the member gets a fresh week.
 */
export async function runGraveyardForGuild(guild, now = Date.now()) {
  const settings = getGraveyardSettings(guild.id);

  if (!settings?.roleId || !settings?.channelId) {
    return { skipped: 'unconfigured', buried: 0, released: 0, adopted: 0, failed: 0 };
  }

  const role =
    guild.roles.cache.get(settings.roleId) ??
    (await guild.roles.fetch(settings.roleId).catch(() => null));

  if (!role) {
    warnThrottled(
      `role-missing:${guild.id}`,
      `Graveyard role ${settings.roleId} is missing in "${guild.name ?? guild.id}".`,
    );
    return { skipped: 'role-missing', buried: 0, released: 0, adopted: 0, failed: 0 };
  }

  const roleIssue = graveyardRoleProblem(guild, role);

  if (roleIssue) {
    warnThrottled(
      `role-invalid:${guild.id}`,
      `Graveyard role ${role.name} cannot be used in "${guild.name ?? guild.id}": ${roleIssue}`,
    );
    return { skipped: 'role-invalid', buried: 0, released: 0, adopted: 0, failed: 0 };
  }

  let members;

  if (typeof guild.members?.fetch === 'function') {
    try {
      const fetched = await guild.members.fetch();
      members = fetched?.values ? [...fetched.values()] : [...(guild.members?.cache?.values?.() ?? [])];
    } catch (error) {
      warnThrottled(
        `members:${guild.id}`,
        `Could not fetch members for the graveyard in "${guild.name ?? guild.id}": ${error.message}`,
      );
      members = [...(guild.members?.cache?.values?.() ?? [])];
    }
  } else {
    members = [...(guild.members?.cache?.values?.() ?? [])];
  }

  const byId = new Map(members.map((member) => [member.id, member]));
  const active = listActiveGraveyard(guild.id);
  const activeByUser = new Map(active.map((record) => [record.userId, record]));
  let released = 0;
  let adopted = 0;
  let buried = 0;
  let failed = 0;

  for (const record of active) {
    let member = byId.get(record.userId) ?? null;

    if (!member && typeof guild.members?.fetch === 'function') {
      member = await guild.members.fetch(record.userId).catch(() => null);
    }

    if (!member) {
      releaseActiveGraveyard({
        guildId: guild.id,
        userId: record.userId,
        releasedBy: null,
        reason: 'العضو مو في السيرفر',
        releasedAt: now,
      });
      activeByUser.delete(record.userId);
      released += 1;
      continue;
    }

    if (!member.roles?.cache?.has(record.roleId)) {
      if (Array.isArray(record.originalRoleIds)) {
        try {
          const restored = await restoreRoleSet(member, record.originalRoleIds, {
            reason: `إحياء المقبرة: الرتبة انشالت يدويًا${record.roleId ? ` (${record.roleId})` : ''}`,
          });

          if (restored.failures.length > 0) {
            warnThrottled(
              `manual-restore:${guild.id}:${member.id}`,
              `Could not restore every graveyard role for ${member.id}: ${restored.failures[0].message}`,
            );
          }
        } catch (error) {
          warnThrottled(
            `manual-restore:${guild.id}:${member.id}`,
            `Could not restore graveyard roles for ${member.id}: ${error.message}`,
          );
        }
      }

      releaseActiveGraveyard({
        guildId: guild.id,
        userId: record.userId,
        releasedBy: null,
        reason: 'الرتبة انشالت يدويًا',
        releasedAt: now,
      });
      activeByUser.delete(record.userId);
      released += 1;
    }
  }

  for (const member of members) {
    if (member.user?.bot) continue;
    if (!member.roles?.cache?.has(role.id)) continue;
    if (activeByUser.has(member.id)) continue;
    if (burialBlockReason(guild, member)) continue;

    const beforeRoleIds = memberRoleIds(member);
    const originalRoleIds = captureOriginalRoleIds(member, { excludeIds: [role.id] });
    let swapped = false;

    try {
      const swap = await applyHidingRole(member, role.id, {
        reason: 'مقبرة: رتبة المقبرة موجودة مسبقًا',
      });

      if (!swap.ok) {
        const message = [...swap.failures, ...swap.rollbackFailures]
          .map((entry) => entry?.message)
          .filter(Boolean)
          .join('؛ ');
        throw new Error(message || 'ما قدرت أبدّل الرتب.');
      }

      swapped = true;
      const removedAccessNow =
        role.id !== EXILE_ACCESS_ROLE_ID &&
        originalRoleIds.includes(EXILE_ACCESS_ROLE_ID) &&
        !member.roles?.cache?.has(EXILE_ACCESS_ROLE_ID);
      const record = createGraveyardRecord({
        guildId: guild.id,
        userId: member.id,
        roleId: role.id,
        buriedAt: now,
        reason: 'رتبة المقبرة موجودة مسبقًا',
        removedAccessRole: removedAccessNow,
        originalRoleIds,
      });
      activeByUser.set(member.id, record);
      adopted += 1;
    } catch (error) {
      if (swapped) {
        await restoreRoleSet(member, beforeRoleIds, {
          reason: 'إرجاع بعد فشل اعتماد المقبرة',
        }).catch(() => null);
      }
      failed += 1;
      warnThrottled(
        `adopt:${guild.id}:${member.id}`,
        `Could not record existing graveyard role for ${member.id}: ${error.message}`,
      );
    }
  }

  const lastSeenMap = memberLastSeenMap(guild.id);
  const releaseMap = lastGraveyardReleaseMap(guild.id);
  const since = trackingSince(guild.id);
  const accessIsGraveyardRole = role.id === EXILE_ACCESS_ROLE_ID;
  const accessRole = accessIsGraveyardRole ? null : await resolveAccessRole(guild);

  for (const member of members) {
    if (activeByUser.has(member.id)) continue;
    if (member.roles?.cache?.has(role.id)) continue;
    if (burialBlockReason(guild, member)) continue;

    // Being online does not count as being seen: only messages and voice
    // (recorded in last_seen_at) keep a member out of the graveyard.
    const lastSeen = Math.max(
      lastSeenMap.get(member.id) ?? 0,
      member.joinedTimestamp ?? 0,
      since ?? 0,
      releaseMap.get(member.id) ?? 0,
    );
    const effectiveSeen = lastSeen || now;

    if (now - effectiveSeen < GRAVEYARD_UNSEEN_MS) continue;

    if (accessRole && member.roles?.cache?.has(accessRole.id)) {
      const accessIssue = manageableRoleProblem(guild, accessRole);

      if (accessIssue) {
        failed += 1;
        warnThrottled(
          `access:${guild.id}`,
          `Cannot remove the all-access role ${accessRole.name} before a graveyard burial: ${accessIssue}`,
        );
        continue;
      }
    }

    const beforeRoleIds = memberRoleIds(member);
    const originalRoleIds = captureOriginalRoleIds(member, { excludeIds: [role.id] });
    const swapReason = `مقبرة: ${GRAVEYARD_REASON} — إخفاء المقبرة عن ${member.user?.tag ?? member.id}`;
    let swap = null;

    try {
      swap = await applyHidingRole(member, role.id, { reason: swapReason });

      if (!swap.ok) {
        const message = [...swap.failures, ...swap.rollbackFailures]
          .map((entry) => entry?.message)
          .filter(Boolean)
          .join('؛ ');
        throw new Error(message || 'ما قدرت أبدّل الرتب.');
      }

      const accessRemovedNow = Boolean(
        accessRole &&
          originalRoleIds.includes(accessRole.id) &&
          !member.roles?.cache?.has(accessRole.id),
      );
      const record = createGraveyardRecord({
        guildId: guild.id,
        userId: member.id,
        roleId: role.id,
        buriedAt: now,
        reason: GRAVEYARD_REASON,
        removedAccessRole: accessRemovedNow,
        originalRoleIds,
      });
      activeByUser.set(member.id, record);
      buried += 1;
    } catch (error) {
      if (swap?.ok) {
        await restoreRoleSet(member, beforeRoleIds, {
          reason: 'إرجاع بعد فشل المقبرة',
        }).catch(() => null);
      }

      failed += 1;
      warnThrottled(
        `bury:${guild.id}:${member.id}`,
        `Could not give the graveyard role to ${member.id} in "${guild.name ?? guild.id}": ${error.message}`,
      );
    }
  }

  return {
    skipped: null,
    buried,
    released,
    adopted,
    failed,
    checked: members.length,
  };
}

/**
 * Removes every graveyard role the member still holds and records the release.
 * Used by `/graveyard-revive`; it never runs from the scheduler.
 */
export async function reviveGraveyardMember(
  guild,
  member,
  { actorId = null, reason = null, now = Date.now() } = {},
) {
  const settings = getGraveyardSettings(guild.id);
  const active = getActiveGraveyard(guild.id, member.id);
  const roleIds = [
    ...new Set(
      [active?.roleId, settings?.roleId].filter((id) => typeof id === 'string' && id),
    ),
  ];

  if (roleIds.length === 0) {
    return { error: 'unconfigured' };
  }

  const held = roleIds.filter((roleId) => member.roles?.cache?.has(roleId));

  if (!active && held.length === 0) {
    return { already: true };
  }

  const removed = [];

  for (const roleId of held) {
    try {
      await member.roles.remove(
        roleId,
        `إحياء المقبرة${actorId ? ` بواسطة ${actorId}` : ''}`,
      );
      removed.push(roleId);
    } catch (error) {
      return { error: 'remove', roleId, message: error.message };
    }
  }

  const stillHeld = held.filter((roleId) => member.roles?.cache?.has(roleId));

  if (stillHeld.length > 0) {
    return { error: 'stuck', roleId: stillHeld[0] };
  }

  let accessRestored = false;
  let accessFailed = null;
  let restoredCount = 0;
  let restoredRoleIds = [];
  let restoreFailures = [];
  const hasSnapshot = Array.isArray(active?.originalRoleIds);

  if (hasSnapshot) {
    try {
      const restore = await restoreRoleSet(member, active.originalRoleIds, {
        reason: `إحياء المقبرة${actorId ? ` بواسطة ${actorId}` : ''}`,
      });
      restoredCount = restore.addedRoleIds.length;
      restoredRoleIds = restore.addedRoleIds;
      restoreFailures = restore.failures;
    } catch (error) {
      restoreFailures = [{ roleId: null, message: error.message }];
    }
  } else if (active?.removedAccessRole && settings?.roleId !== EXILE_ACCESS_ROLE_ID) {
    const accessRole = await resolveAccessRole(guild);

    if (accessRole && !member.roles?.cache?.has(accessRole.id)) {
      const accessIssue = manageableRoleProblem(guild, accessRole);

      if (accessIssue) {
        accessFailed = accessIssue;
      } else {
        try {
          await member.roles.add(
            accessRole.id,
            `إحياء المقبرة${actorId ? ` بواسطة ${actorId}` : ''}`,
          );
          accessRestored = true;
        } catch (error) {
          accessFailed = error.message;
        }
      }
    }
  }

  const record = recordGraveyardRelease({
    guildId: guild.id,
    userId: member.id,
    roleId: active?.roleId ?? settings?.roleId ?? held[0],
    buriedAt: active?.buriedAt ?? now,
    releasedBy: actorId,
    reason: reason || 'بدون سبب',
    releasedAt: now,
  });

  return {
    revived: true,
    active,
    removed,
    record,
    accessRestored,
    accessFailed,
    rolesRestored: restoredCount,
    restoredRoleIds,
    restoreFailures,
  };
}

/**
 * Applies the graveyard role to every channel except the configured ticket
 * room. Called by `/graveyard-setup`.
 */
export async function setupGraveyardRole(guild, role, channel) {
  return reconcileRole(guild, role, [channel.id], {
    reason: `إعداد المقبرة: ${role.name}`,
  });
}
