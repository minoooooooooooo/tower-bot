import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import path from 'node:path';
import { formatNumber } from '../lib/activity-format.js';
import { normalizeForMatch } from '../lib/text.js';
import {
  CHARACTERS,
  activeCharacters,
  characterArtPath,
  characterById,
  characterOwnerCount,
  characterPrice,
  ownedCharacterEntries,
  ownedCharacterIds,
} from './character-store.js';

export const CHARACTER_PAGE_PREFIX = 'charpg';
export const CHARACTER_OWNED_COLOR = 0xd8a84a;
export const CHARACTER_NEUTRAL_COLOR = 0x2b2d31;

export const CHARACTER_PAGE_MODES = new Set(['all', 'mine']);
export const CHARACTER_PAGE_ACTIONS = new Set(['prev', 'next', 'jump', 'modal']);
export const CHARACTER_PAGE_EMPTY_MINE = 'ما فيه شخصيات مملوكة.';
export const CHARACTER_PAGE_EMPTY_ALL = 'ما فيه شخصيات معروضة حاليًا.';

export function clampPage(page, totalPages) {
  const total = Math.max(1, Math.trunc(Number(totalPages) || 1));
  const value = Math.trunc(Number(page) || 1);
  return Math.min(total, Math.max(1, value));
}

export function wrapPage(page, totalPages) {
  const total = Math.max(1, Math.trunc(Number(totalPages) || 1));
  const raw = Number(page);
  const value = Number.isFinite(raw) ? Math.trunc(raw) : 1;
  return ((((value - 1) % total) + total) % total) + 1;
}

export function characterOwnersLabel(count) {
  const n = Math.max(0, Math.trunc(Number(count) || 0));

  if (n === 1) return 'عضو واحد';
  if (n === 2) return 'عضوان';
  if (n >= 3 && n <= 10) return `${n} أعضاء`;
  return `${n} عضو`;
}

export function characterPageCustomId({ mode, ownerId, targetId, page, action }) {
  return [
    CHARACTER_PAGE_PREFIX,
    CHARACTER_PAGE_MODES.has(mode) ? mode : 'all',
    String(ownerId ?? ''),
    String(targetId ?? ownerId ?? ''),
    Math.max(1, Math.trunc(Number(page) || 1)),
    action,
  ].join(':');
}

export function parseCharacterPageCustomId(customId) {
  const parts = String(customId ?? '').split(':');

  if (parts.length !== 6 || parts[0] !== CHARACTER_PAGE_PREFIX) return null;

  const [, mode, ownerId, targetId, rawPage, action] = parts;

  if (!CHARACTER_PAGE_MODES.has(mode)) return null;
  if (!CHARACTER_PAGE_ACTIONS.has(action)) return null;
  if (!ownerId || !targetId || ownerId.length > 32 || targetId.length > 32) return null;
  if (!/^\d+$/.test(rawPage)) return null;

  const page = Number(rawPage);

  if (!Number.isSafeInteger(page) || page < 1) return null;

  return { mode, ownerId, targetId, page, action };
}

export function characterMatchesQuery(character, query) {
  const needle = normalizeForMatch(query);

  if (!needle) return true;

  return [character.name, character.series ?? '', character.id].some((value) =>
    normalizeForMatch(value).includes(needle),
  );
}

/** Searches active characters by name or series, max 25 autocomplete choices. */
export function autocompleteCharacters(query, { includeArchived = false } = {}) {
  const list = includeArchived ? [...activeCharacters(), ...archivedCharacters()] : activeCharacters();
  const needle = normalizeForMatch(query);
  const matches = list.filter((character) => characterMatchesQuery(character, query));

  const ordered = needle
    ? matches.sort((a, b) => {
        const aStarts = normalizeForMatch(a.name).startsWith(needle) ? 0 : 1;
        const bStarts = normalizeForMatch(b.name).startsWith(needle) ? 0 : 1;
        return aStarts - bStarts;
      })
    : matches;

  return ordered.slice(0, 25);
}

function archivedCharacters() {
  return CHARACTERS.filter((character) => character.archived);
}

export function resolveActiveCharacter(query) {
  const text = String(query ?? '').trim();

  if (!text) return null;

  const byId = characterById(text);

  if (byId) return byId.archived ? null : byId;

  const needle = normalizeForMatch(text);
  const active = activeCharacters();
  const exact = active.find((character) => normalizeForMatch(character.name) === needle);

  if (exact) return exact;

  return (
    active.find(
      (character) =>
        normalizeForMatch(character.name).includes(needle) ||
        normalizeForMatch(character.series ?? '').includes(needle),
    ) ?? null
  );
}

export function resolveAdminCharacter(query) {
  const text = String(query ?? '').trim();

  if (!text) return null;

  const byId = characterById(text);

  if (byId) return byId;

  const needle = normalizeForMatch(text);

  if (!needle) return null;

  return (
    CHARACTERS.find((character) => normalizeForMatch(character.name) === needle) ??
    CHARACTERS.find((character) => characterMatchesQuery(character, text)) ??
    null
  );
}

function displayNameOfUser(user, member = null) {
  return member?.displayName ?? user?.globalName ?? user?.username ?? 'عضو';
}

function avatarOfUser(member, user) {
  return member?.displayAvatarURL?.({ size: 64 }) ?? user?.displayAvatarURL?.({ size: 64 }) ?? null;
}

/** One character's embed with a local attachment image (never a tunnel URL). */
export function buildCharacterEmbed({
  guildId,
  character,
  owned = false,
  footer = null,
  footerIconURL = null,
}) {
  const price = characterPrice(guildId, character);
  const lines = [];

  if (character?.series) lines.push(String(character.series));
  lines.push(`**${formatNumber(price)}** 🪙`);

  const embed = new EmbedBuilder()
    .setColor(owned ? CHARACTER_OWNED_COLOR : CHARACTER_NEUTRAL_COLOR)
    .setAuthor({ name: String(character?.name ?? 'شخصية') })
    .setDescription(lines.join('\n'));

  if (footer) {
    embed.setFooter({
      text: String(footer),
      ...(footerIconURL ? { iconURL: footerIconURL } : {}),
    });
  }

  let file = null;
  const artPath = characterArtPath(character?.id);

  if (artPath) {
    const fileName = `${character.id}${path.extname(artPath).toLowerCase() || '.jpg'}`;
    file = new AttachmentBuilder(artPath, { name: fileName });
    embed.setImage(`attachment://${fileName}`);
  }

  return { embed, file };
}

export function characterPageItems({ guildId, mode = 'all', viewerId, targetId = null }) {
  if (mode === 'mine') {
    const target = targetId ?? viewerId;

    return ownedCharacterEntries(guildId, target).map((entry) => ({
      character: entry.character,
      owned: true,
      ownedAt: entry.ownedAt,
    }));
  }

  const owned = ownedCharacterIds(guildId, viewerId);
  const ownedAt = new Map(
    ownedCharacterEntries(guildId, viewerId).map((entry) => [entry.character.id, entry.ownedAt]),
  );

  return activeCharacters().map((character) => ({
    character,
    owned: owned.has(character.id),
    ownedAt: ownedAt.get(character.id) ?? null,
  }));
}

export function characterPageMessage({
  guildId,
  mode = 'all',
  ownerId,
  targetId = null,
  page = 1,
  targetName = null,
  targetIconURL = null,
}) {
  const items = characterPageItems({ guildId, mode, viewerId: ownerId, targetId });
  const totalPages = Math.max(1, items.length);

  if (items.length === 0) {
    return {
      empty: true,
      content: mode === 'mine' ? CHARACTER_PAGE_EMPTY_MINE : CHARACTER_PAGE_EMPTY_ALL,
      embeds: [],
      components: [],
      files: [],
      page: 1,
      totalPages: 1,
    };
  }

  const current = clampPage(page, totalPages);
  const item = items[current - 1];
  const footerParts = [];

  if (mode === 'mine') {
    footerParts.push(`تخص ${targetName ?? 'عضو'}`, `${current} / ${totalPages}`);
  } else {
    footerParts.push(`${current} / ${totalPages}`);
    if (item.owned) footerParts.push('مملوكة');
  }

  const { embed, file } = buildCharacterEmbed({
    guildId,
    character: item.character,
    owned: item.owned,
    footer: footerParts.join(' • '),
    footerIconURL: mode === 'mine' ? targetIconURL : null,
  });

  return {
    empty: false,
    embeds: [embed],
    components: characterPageComponents({ mode, ownerId, targetId, page: current, totalPages }),
    files: file ? [file] : [],
    page: current,
    totalPages,
  };
}

export function characterPageComponents({ mode, ownerId, targetId, page, totalPages }) {
  if (totalPages <= 1) return [];

  const base = { mode, ownerId, targetId: targetId ?? ownerId, page };

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(characterPageCustomId({ ...base, action: 'prev' }))
      .setLabel('◀️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(characterPageCustomId({ ...base, action: 'jump' }))
      .setLabel(`${page} / ${totalPages}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(characterPageCustomId({ ...base, action: 'next' }))
      .setLabel('▶️')
      .setStyle(ButtonStyle.Secondary),
  );

  return [row];
}

export function characterPageInitialPayload({
  guildId,
  mode = 'all',
  ownerId,
  targetId = null,
  targetName = null,
  targetIconURL = null,
  page = 1,
}) {
  return characterPageMessage({
    guildId,
    mode,
    ownerId,
    targetId,
    targetName,
    targetIconURL,
    page,
  });
}

async function resolveTargetInfo(client, guildId, targetId) {
  const guild = client?.guilds?.cache?.get?.(guildId) ?? null;
  const member =
    guild?.members?.cache?.get?.(targetId) ??
    (await guild?.members?.fetch?.(targetId).catch(() => null)) ??
    null;
  const user =
    member?.user ??
    client?.users?.cache?.get?.(targetId) ??
    (await client?.users?.fetch?.(targetId).catch(() => null)) ??
    null;

  return {
    name: displayNameOfUser(user, member),
    iconURL: avatarOfUser(member, user),
  };
}

function ephemeralError(content) {
  return { content, flags: MessageFlags.Ephemeral };
}

export async function handleCharacterPageInteraction(interaction, client) {
  const parsed = parseCharacterPageCustomId(interaction.customId);

  if (!parsed) {
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply(ephemeralError('زر الصفحات مو صالح. شغّل الأمر من جديد.')).catch(() => null);
    }
    return;
  }

  const { mode, ownerId, targetId, page: currentPage, action } = parsed;

  if (String(interaction.user?.id ?? '') !== String(ownerId)) {
    const payload = ephemeralError('هذي الأزرار تخص صاحب الأمر بس.');
    const reply = interaction.isModalSubmit?.() ? interaction.reply?.(payload) : interaction.reply?.(payload);
    await reply?.catch?.(() => null);
    return;
  }

  const guildId = interaction.guildId;

  if (!guildId) {
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply(ephemeralError('هذا الأمر يشتغل داخل السيرفر بس.')).catch(() => null);
    }
    return;
  }

  const items = characterPageItems({ guildId, mode, viewerId: ownerId, targetId });
  const totalPages = Math.max(1, items.length);

  if (action === 'jump' && interaction.isButton?.()) {
    const modal = new ModalBuilder()
      .setCustomId(characterPageCustomId({ mode, ownerId, targetId, page: currentPage, action: 'modal' }))
      .setTitle('الانتقال إلى صفحة')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('page')
            .setLabel('رقم الصفحة')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setValue(String(clampPage(currentPage, totalPages))),
        ),
      );

    await interaction.showModal(modal);
    return;
  }

  let nextPage = currentPage;

  if (action === 'prev') {
    nextPage = wrapPage(clampPage(currentPage, totalPages) - 1, totalPages);
  } else if (action === 'next') {
    nextPage = wrapPage(clampPage(currentPage, totalPages) + 1, totalPages);
  } else if (action === 'modal') {
    const raw = String(interaction.fields?.getTextInputValue?.('page') ?? '').trim();

    if (!/^\d+$/.test(raw)) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(ephemeralError('اكتب رقم صفحة صحيح من 1 إلى ' + totalPages + '.')).catch(() => null);
      }
      return;
    }

    const requested = Number(raw);

    if (!Number.isSafeInteger(requested)) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(ephemeralError('اكتب رقم صفحة صحيح من 1 إلى ' + totalPages + '.')).catch(() => null);
      }
      return;
    }

    nextPage = clampPage(requested, totalPages);
  } else {
    return;
  }

  // Acknowledge before reading/preparing the image so animated images do not
  // miss Discord's interaction response window.
  await interaction.deferUpdate();

  if (items.length === 0) {
    await interaction
      .editReply({
        content: mode === 'mine' ? CHARACTER_PAGE_EMPTY_MINE : CHARACTER_PAGE_EMPTY_ALL,
        embeds: [],
        components: [],
        files: [],
        attachments: [],
      })
      .catch(() => null);
    return;
  }

  let targetName = null;
  let targetIconURL = null;

  if (mode === 'mine') {
    const info = await resolveTargetInfo(client, guildId, targetId).catch(() => ({
      name: 'عضو',
      iconURL: null,
    }));
    targetName = info.name;
    targetIconURL = info.iconURL;
  }

  const message = characterPageMessage({
    guildId,
    mode,
    ownerId,
    targetId,
    page: nextPage,
    targetName,
    targetIconURL,
  });

  await interaction
    .editReply({
      embeds: message.embeds,
      components: message.components,
      files: message.files,
      attachments: [],
    })
    .catch(() => null);
}

export function characterInfoFooter(guildId, userId, character) {
  const owned = ownedCharacterIds(guildId, userId).has(character.id);
  const count = characterOwnerCount(guildId, character.id);
  const parts = [];

  if (owned) parts.push('تملكها');
  if (count > 0) parts.push(`يملكها ${characterOwnersLabel(count)}`);
  if (parts.length === 0) parts.push('ما يملكها أحد');

  return parts.join(' • ');
}
