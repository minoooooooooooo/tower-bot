/**
 * Shared role-swap helpers for the commands that hide every channel from a
 * member (exile and graveyard; quiz has its own equivalent flow). A member's
 * complete role list is snapshotted before stripping, every manageable role is
 * removed, the hiding role is added, and the exact snapshot is restored later.
 */

function guildIdOf(member) {
  return member?.guild?.id ?? member?.guildId ?? null;
}

/** Every role id the member currently has, excluding @everyone. */
export function memberRoleIds(member) {
  const guildId = guildIdOf(member);
  const ids = [];
  const seen = new Set();

  for (const role of member?.roles?.cache?.values?.() ?? []) {
    if (!role?.id || role.id === guildId) continue;
    if (seen.has(role.id)) continue;

    seen.add(role.id);
    ids.push(role.id);
  }

  return ids;
}

/**
 * The role ids that must be put back when the member is released/revived.
 * Roles in `excludeIds` (the hiding role, and for exile every configured exile
 * role) are deliberately never restored.
 */
export function captureOriginalRoleIds(member, { excludeIds = [] } = {}) {
  const excluded = new Set(excludeIds.filter(Boolean));

  return memberRoleIds(member).filter((id) => !excluded.has(id));
}

/** Roles the bot is allowed to remove right now (not @everyone, managed, or above it). */
export function manageableRoleIds(member, { keepIds = [] } = {}) {
  const guild = member?.guild ?? null;
  const guildId = guildIdOf(member);
  const keep = new Set(keepIds.filter(Boolean));
  const botTop = guild?.members?.me?.roles?.highest?.position ?? 0;
  const ids = [];

  for (const role of member?.roles?.cache?.values?.() ?? []) {
    if (!role?.id || role.id === guildId) continue;
    if (keep.has(role.id)) continue;
    if (role.managed) continue;
    if ((role.position ?? 0) >= botTop) continue;

    ids.push(role.id);
  }

  return ids;
}

async function resolveGuildRole(guild, roleId) {
  if (!guild || !roleId) return null;

  return (
    guild.roles?.cache?.get?.(roleId) ??
    (await guild.roles?.fetch?.(roleId).catch(() => null)) ??
    null
  );
}

function pushFailure(failures, roleId, message) {
  if (failures.some((entry) => entry.roleId === roleId)) return;

  failures.push({ roleId, message });
}

async function removeRoleList(member, roleIds, reason, failures) {
  const removed = [];

  for (const roleId of roleIds) {
    if (!member.roles?.cache?.has?.(roleId)) continue;

    try {
      await member.roles.remove(roleId, reason);
      if (member.roles.cache.has(roleId)) {
        pushFailure(failures, roleId, 'الديسكورد ما شال الرتبة.');
      } else {
        removed.push(roleId);
      }
    } catch (error) {
      pushFailure(failures, roleId, error.message);
    }
  }

  return removed;
}

async function addRoleList(member, roleIds, reason, failures) {
  const added = [];

  for (const roleId of roleIds) {
    if (member.roles?.cache?.has?.(roleId)) continue;

    const role = await resolveGuildRole(member.guild, roleId);

    if (!role) continue;

    try {
      await member.roles.add(roleId, reason);
      added.push(roleId);
    } catch (error) {
      pushFailure(failures, roleId, error.message);
    }
  }

  return added;
}

/**
 * Exact role-set restore: removes any manageable role that is not in the
 * snapshot (the hiding role, roles gained while hidden, …) and adds back every
 * snapshotted role that is missing. Deleted roles are skipped.
 */
export async function restoreRoleSet(member, roleIds, { reason = null } = {}) {
  const guildId = guildIdOf(member);
  const target = (Array.isArray(roleIds) ? roleIds : []).filter(
    (id) => typeof id === 'string' && id && id !== guildId,
  );
  const targetSet = new Set(target);
  const failures = [];

  if (!member?.roles?.cache) {
    return { removedExtraIds: [], addedRoleIds: [], failures: [{ roleId: null, message: 'العضو مو موجود.' }] };
  }

  const extraIds = manageableRoleIds(member).filter((id) => !targetSet.has(id));
  const removedExtraIds = await removeRoleList(member, extraIds, reason, failures);
  const missing = [];

  for (const roleId of target) {
    if (member.roles?.cache?.has?.(roleId)) continue;

    const role = await resolveGuildRole(member.guild, roleId);

    if (role) missing.push(roleId);
  }

  const addedRoleIds = await addRoleList(member, missing, reason, failures);

  return { removedExtraIds, addedRoleIds, failures };
}

/**
 * Strips every manageable role except the hiding role and adds the hiding role.
 * Any failure rolls the member back to the exact roles they had before the
 * call, so a partial swap can never strand someone with no roles.
 */
export async function applyHidingRole(member, hidingRoleId, { reason = null, keepRoleIds = [] } = {}) {
  if (!member?.roles?.cache || !hidingRoleId) {
    return {
      ok: false,
      added: false,
      removed: [],
      failures: [{ roleId: hidingRoleId ?? null, message: 'العضو أو الرتبة غير متوفرة.' }],
      rollbackFailures: [],
    };
  }

  const beforeRoleIds = memberRoleIds(member);
  const removableIds = manageableRoleIds(member, {
    keepIds: [hidingRoleId, ...keepRoleIds],
  });
  const failures = [];
  const removed = await removeRoleList(member, removableIds, reason, failures);
  let added = false;

  if (failures.length === 0 && !member.roles.cache.has(hidingRoleId)) {
    const role = await resolveGuildRole(member.guild, hidingRoleId);

    if (!role) {
      failures.push({ roleId: hidingRoleId, message: 'الرتبة المخفية مو موجودة.' });
    } else {
      try {
        await member.roles.add(hidingRoleId, reason);
        added = true;
      } catch (error) {
        failures.push({ roleId: hidingRoleId, message: error.message });
      }
    }
  }

  if (failures.length > 0) {
    let rollbackFailures = [];

    try {
      const rollback = await restoreRoleSet(member, beforeRoleIds, {
        reason: 'تراجع عن تغيير الرتب',
      });
      rollbackFailures = rollback.failures;
    } catch (error) {
      rollbackFailures = [{ roleId: null, message: error.message }];
    }

    return { ok: false, added: false, removed, failures, rollbackFailures };
  }

  return { ok: true, added, removed, failures: [], rollbackFailures: [] };
}
