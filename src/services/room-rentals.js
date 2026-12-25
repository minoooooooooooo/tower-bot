import { PermissionFlagsBits } from 'discord.js';
import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';

/**
 * Rentable text rooms: delivering a rental means giving the member the access
 * role(s) of every channel in the room product. The roles only grant view
 * access (reading, no writing), and expiry removes them again.
 *
 * If a channel has no configured role id, one is created once with a stable
 * name and reused; its id is remembered in room_access_roles.
 */

const logger = createLogger('room-rentals');

const ACCESS_PREFIX = 'وصول ';

function cleanRoleName(channel) {
  const name = String(channel?.name ?? channel?.id ?? 'روم')
    .replace(/[^\p{L}\p{N}\s_-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return `${ACCESS_PREFIX}${name || channel?.id || 'روم'}`.slice(0, 100);
}

function storedRoleId(guildId, roomKey, channelId) {
  return (
    getDb()
      .prepare(
        'SELECT role_id FROM room_access_roles WHERE guild_id = ? AND room_key = ? AND channel_id = ?',
      )
      .get(guildId, roomKey, channelId)?.role_id ?? null
  );
}

function rememberRole(guildId, roomKey, channelId, roleId) {
  getDb()
    .prepare(
      `INSERT INTO room_access_roles (guild_id, room_key, channel_id, role_id, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, room_key, channel_id) DO UPDATE SET
         role_id = excluded.role_id,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, roomKey, channelId, roleId, Date.now());
}

async function fetchRole(guild, roleId) {
  if (!roleId) return null;

  return (
    guild.roles.cache.get(String(roleId)) ??
    (await guild.roles.fetch(String(roleId)).catch(() => null))
  );
}

async function resolveAccessRole(guild, guildId, roomKey, channel, configuredRoleId) {
  let role = await fetchRole(guild, configuredRoleId);

  if (role) return role;

  const remembered = storedRoleId(guildId, roomKey, channel.id);

  if (remembered) {
    role = await fetchRole(guild, remembered);

    if (role) return role;

    getDb()
      .prepare(
        'DELETE FROM room_access_roles WHERE guild_id = ? AND room_key = ? AND channel_id = ?',
      )
      .run(guildId, roomKey, channel.id);
  }

  const name = cleanRoleName(channel);
  const existing = guild.roles.cache.find(
    (entry) => entry.name.toLowerCase() === name.toLowerCase() && !entry.managed,
  );

  if (existing) {
    rememberRole(guildId, roomKey, channel.id, existing.id);
    return existing;
  }

  role = await guild.roles.create({
    name,
    permissions: [],
    hoist: false,
    mentionable: false,
    reason: 'رتبة وصول مؤقتة لتأجير الروم',
  });

  rememberRole(guildId, roomKey, channel.id, role.id);
  logger.info(`Created access role ${role.id} (${role.name}) for room ${roomKey}`);

  return role;
}

async function ensureViewOnlyOverwrite(channel, role) {
  const current = channel.permissionOverwrites?.cache?.get(role.id);
  const allow = BigInt(current?.allow ?? 0);
  const deny = BigInt(current?.deny ?? 0);
  const view = PermissionFlagsBits.ViewChannel;
  const writeBits =
    PermissionFlagsBits.SendMessages |
    PermissionFlagsBits.SendMessagesInThreads |
    PermissionFlagsBits.CreatePublicThreads |
    PermissionFlagsBits.CreatePrivateThreads;
  const ready =
    (allow & view) === view &&
    (deny & PermissionFlagsBits.SendMessages) === PermissionFlagsBits.SendMessages &&
    (deny & writeBits) === writeBits;

  if (ready) return;

  await channel.permissionOverwrites.edit(
    role,
    {
      ViewChannel: true,
      SendMessages: false,
      SendMessagesInThreads: false,
      CreatePublicThreads: false,
      CreatePrivateThreads: false,
    },
    { reason: 'ضبط وصول روم مؤقت (مشاهدة فقط)' },
  );
}

/**
 * Grants the member view access to every channel of a room item.
 * Returns the rental detail stored on the rental row. Roles the member already
 * had are not recorded as added, so expiry never strips a role it did not give.
 */
export async function ensureRoomAccess({ guild, guildId, userId, member, item }) {
  if (!guild) throw new Error('guild missing');

  const target = member ?? (await guild.members.fetch(userId));
  const channels = Array.isArray(item.channels) ? item.channels : [];
  const roleIds = [];
  const channelIds = [];
  const addedRoleIds = [];

  for (const entry of channels) {
    const channel =
      guild.channels.cache.get(entry.channelId) ??
      (await guild.channels.fetch(entry.channelId).catch(() => null));

    if (!channel || !channel.isTextBased?.()) {
      throw new Error(`Room channel ${entry.channelId} is missing`);
    }

    const role = await resolveAccessRole(guild, guildId, item.key, channel, entry.roleId);

    await ensureViewOnlyOverwrite(channel, role);

    if (!roleIds.includes(role.id)) roleIds.push(role.id);
    if (!channelIds.includes(channel.id)) channelIds.push(channel.id);

    if (!target.roles.cache.has(role.id)) {
      await target.roles.add(role, 'تأجير روم مؤقت');
      addedRoleIds.push(role.id);
    }
  }

  return {
    type: 'room',
    roomKey: item.key,
    name: item.name,
    hours: Math.max(1, Math.trunc(Number(item.rentHours) || 24)),
    roleIds,
    channelIds,
    addedRoleIds,
  };
}

/** Removes the access roles a lapsed room rental added, unless another rental still needs them. */
export async function revokeRoomAccess({ guild, guildId, userId, itemKey, detail }) {
  const member =
    guild?.members?.cache?.get(userId) ??
    (await guild?.members?.fetch(userId).catch(() => null));

  if (!member) return;

  const stillNeeded = new Set();

  try {
    const rows = getDb()
      .prepare(
        `SELECT detail FROM store_rentals
          WHERE guild_id = ? AND user_id = ? AND item_key <> ?
            AND status = 'active' AND expires_at > ?`,
      )
      .all(guildId, userId, itemKey, Date.now());

    for (const row of rows) {
      try {
        const other = JSON.parse(row.detail || '{}');
        for (const roleId of other.addedRoleIds ?? []) stillNeeded.add(String(roleId));
      } catch {
        // ignore malformed detail
      }
    }
  } catch (error) {
    logger.warn(`Could not read other room rentals for ${userId}: ${error.message}`);
  }

  const added = Array.isArray(detail?.addedRoleIds) ? detail.addedRoleIds : [];

  for (const roleId of added) {
    if (stillNeeded.has(String(roleId))) continue;
    if (!member.roles.cache.has(roleId)) continue;

    await member.roles.remove(roleId, 'انتهى إيجار الروم').catch((error) => {
      logger.warn(`Could not remove room role ${roleId} from ${userId}: ${error.message}`);
    });
  }
}
