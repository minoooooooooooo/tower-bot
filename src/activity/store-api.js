import { readFile, stat } from 'node:fs/promises';
import { PermissionFlagsBits } from 'discord.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { linkedPoints } from '../services/ebot-vex.js';
import {
  BACKGROUNDS,
  CUSTOM_ID,
  CUSTOM_LEVEL,
  MAX_WALLPAPER_BYTES,
  WallpaperError,
  backgroundArtUrl,
  backgroundById,
  customWallpaperGifUrl,
  customWallpaperPath,
  hasCustomWallpaper,
  isBackgroundUnlocked,
  saveCustomWallpaper,
} from '../services/profile-backgrounds.js';
import { createBackground, deleteBackground, updateBackground } from '../services/background-admin.js';
import {
  announce,
  auctionShape,
  liveLot,
  placeBid,
  refreshLotMessage,
} from '../services/auctions.js';
import {
  CHARACTERS,
  cancelCharacterOrder,
  characterArtUrl,
  characterById,
  characterItemKey,
  characterSales,
  confirmCharacterOrder,
  createCharacter,
  deleteCharacter,
  ownedCharacterIds,
  pendingCharacterOrders,
  requestCharacterPurchase,
  updateCharacter,
} from '../services/character-store.js';
import { logCharacterOrder } from '../services/economy-log.js';
import {
  getProfile,
  profileLevel,
  setProfileBackground,
} from '../services/profile-store.js';
import {
  activeRentals,
  rentDays,
  rentOnly,
  rentPrice,
  rentable,
  renewalPrice,
} from '../services/rentals.js';
import {
  MAX_STACK,
  auctionedBackgroundKeys,
  buyStoreItem,
  clearStoreOverride,
  designItemKey,
  memberPurchases,
  ownedBackgroundIds,
  storeBalance,
  storeCatalog,
} from '../services/store.js';
import { MAX_EMOJI_BYTES } from '../services/store-catalog.js';
import {
  activeShelf,
  applyDiscount,
  getRotationSettings,
  isItemVisible,
  rotationQuote,
  shelfDiscount,
} from '../services/store-rotation.js';
import { guildPrice } from '../services/price-models.js';
import { storeUiName } from '../services/store-ui.js';

const logger = createLogger('activity-store');

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);

const TOKEN_TTL_MS = 5 * 60_000;
const MEMBER_TTL_MS = 60_000;

const userCache = new Map();
const memberCache = new Map();
const previewCache = new Map();

/* ── Discord auth ─────────────────────────────────────────────────────────── */

/** Activity is usable only when the bot has a client id and secret. */
export function activityConfigured() {
  return Boolean(config.clientId && config.activity.clientSecret);
}

/**
 * Swaps the one-time `code` from the Embedded App SDK for an OAuth2 access
 * token. The secret never leaves this process.
 */
export async function exchangeCode(code) {
  if (!activityConfigured()) {
    throw Object.assign(new Error('Activity OAuth is not configured.'), { reason: 'config' });
  }

  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.activity.clientSecret,
    grant_type: 'authorization_code',
    code: String(code ?? ''),
  });

  const response = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    logger.warn(`Activity token exchange failed: ${payload.error ?? response.status}`);
    throw Object.assign(new Error('Discord refused the activity code.'), {
      reason: 'token',
      status: response.status,
    });
  }

  return payload;
}

/** Resolves an OAuth2 bearer token to the member behind it, with a short cache. */
export async function authUser(accessToken) {
  const token = String(accessToken ?? '').trim();
  if (!token) return null;

  const cached = userCache.get(token);

  if (cached && cached.expires > Date.now()) return cached.user;

  const response = await fetch('https://discord.com/api/users/@me', {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    userCache.delete(token);
    return null;
  }

  const user = await response.json();
  userCache.set(token, { user, expires: Date.now() + TOKEN_TTL_MS });

  // Keep the cache from growing forever if many members open the activity.
  if (userCache.size > 500) {
    const now = Date.now();
    for (const [key, value] of userCache) if (value.expires <= now) userCache.delete(key);
  }

  return user;
}

/* ── Guild context ────────────────────────────────────────────────────────── */

function cacheKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

/** Confirms the bot is in the guild and the caller is still a member. */
export async function guildContext(client, guildId, userId) {
  const cached = memberCache.get(cacheKey(guildId, userId));

  if (cached && cached.expires > Date.now()) return cached.context;

  const guild = client.guilds.cache.get(String(guildId ?? ''));

  if (!guild) return { error: 'guild' };

  let member = null;

  try {
    member = await guild.members.fetch(userId);
  } catch {
    member = null;
  }

  if (!member) return { error: 'member' };

  const context = { guild, member };
  memberCache.set(cacheKey(guildId, userId), { context, expires: Date.now() + MEMBER_TTL_MS });

  return context;
}

/* ── Artwork ──────────────────────────────────────────────────────────────── */

function artUrl(id) {
  return backgroundArtUrl(id);
}

function avatarUrl(user) {
  if (!user?.avatar) {
    const index = Number(BigInt(user?.id ?? 0) % 5n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  }

  const extension = String(user.avatar).startsWith('a_') ? 'gif' : 'png';

  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${extension}?size=128`;
}

const PREVIEW_WIDTH = 480;
const PREVIEW_HEIGHT = Math.round((PREVIEW_WIDTH * 1200) / 1868);

/**
 * A small data-URL preview of a member's uploaded wallpaper. The Activity cannot
 * put an Authorization header on an `<img>`, and the card renderer needs the
 * full file, so the storefront ships a thumbnail instead of a public URL.
 */
async function customPreview(guildId, userId) {
  const animated = customWallpaperGifUrl(guildId, userId);

  if (animated) return animated;

  const file = customWallpaperPath(guildId, userId);
  let info;

  try {
    info = await stat(file);
  } catch {
    return null;
  }

  const key = `${guildId}:${userId}`;
  const cached = previewCache.get(key);

  if (cached && cached.mtimeMs === info.mtimeMs) return cached.dataUrl;

  try {
    const image = await loadImage(await readFile(file));
    const canvas = createCanvas(PREVIEW_WIDTH, PREVIEW_HEIGHT);
    const ctx = canvas.getContext('2d');
    const scale = Math.max(PREVIEW_WIDTH / image.width, PREVIEW_HEIGHT / image.height);
    const width = image.width * scale;
    const height = image.height * scale;

    ctx.drawImage(image, (PREVIEW_WIDTH - width) / 2, (PREVIEW_HEIGHT - height) / 2, width, height);

    const dataUrl = `data:image/jpeg;base64,${canvas
      .toBuffer('image/jpeg', 80)
      .toString('base64')}`;

    previewCache.set(key, { mtimeMs: info.mtimeMs, dataUrl });
    if (previewCache.size > 200) previewCache.delete(previewCache.keys().next().value);

    return dataUrl;
  } catch {
    return null;
  }
}

/* ── Catalogue ────────────────────────────────────────────────────────────── */

function rarityFor(price) {
  if (price >= 300) return 'legendary';
  if (price >= 180) return 'epic';
  if (price >= 100) return 'rare';

  return 'common';
}

function purchaseCounts(purchases) {
  const counts = new Map();

  for (const row of purchases) {
    counts.set(row.item_key, (counts.get(row.item_key) ?? 0) + 1);
  }

  return counts;
}

/** The live-rental fields the storefront needs, or null when nothing is rented. */
function rentalState(rental) {
  if (!rental || rental.status !== 'active' || rental.expiresAt <= Date.now()) return null;

  return { expiresAt: rental.expiresAt, startedAt: rental.startedAt };
}

/**
 * Renting is a second price next to the permanent one. The discount from this
 * week's shelf applies to both, so the card shows the exact amount that will be
 * charged and keeps the original around to strike through.
 */
function rentShape(item, percent) {
  const rent = rentPrice(item);

  if (rent === null) {
    return {
      rentable: false,
      rentOnly: false,
      rentDays: 0,
      rentHours: null,
      rentPrice: null,
      rentBasePrice: null,
      renewalPrice: null,
    };
  }

  return {
    rentable: true,
    rentOnly: rentOnly(item),
    rentDays: rentDays(item),
    rentHours: item.type === 'room' ? Math.max(1, Math.trunc(Number(item.rentHours) || 24)) : null,
    rentPrice: applyDiscount(rent, percent),
    rentBasePrice: rent,
    renewalPrice: applyDiscount(renewalPrice(item), percent),
  };
}

function shapeItem(item, counts, { rentals = new Map(), shelf = null } = {}) {
  const ownedCount = counts.get(item.key) ?? 0;
  const percent = shelfDiscount(shelf, item.key);
  const rent = rentShape(item, percent);

  return {
    key: item.key,
    type: item.type,
    name: item.name,
    summary: item.summary ?? '',
    price: percent > 0 ? applyDiscount(item.price, percent) : item.price,
    basePrice: item.price,
    discount: percent,
    defaultPrice: item.defaultPrice,
    amount: item.amount ?? 1,
    limit: item.limit ?? 0,
    stackable: Boolean(item.stackable),
    needs: item.needs ?? [],
    backgroundId: item.backgroundId ?? null,
    level: item.level ?? null,
    ownedCount,
    atLimit: item.limit > 0 && ownedCount >= item.limit,
    // Rarity follows the list price, so a price model never relabels an item.
    rarity: rarityFor(item.listPrice ?? item.price),
    art:
      item.type === 'background' && item.backgroundId
        ? artUrl(item.backgroundId)
        : item.type === 'room' && item.cover
          ? item.cover
          : null,
    theme: item.backgroundId ? (backgroundById(item.backgroundId)?.theme ?? null) : null,
    ...rent,
    rental: rentalState(rentals.get(item.key)),
    // Room-only display fields: the gold featured flag and channel count.
    featured: Boolean(item.featured),
    channelCount: Array.isArray(item.channels) ? item.channels.length : 0,
  };
}

function shapeBackground(
  background,
  level,
  owned,
  selected,
  priceOverride = background.price,
  { item = null, rental = null, shelf = null } = {},
) {
  const percent = item ? shelfDiscount(shelf, item.key) : 0;
  const base = Math.max(0, Math.trunc(Number(priceOverride) || 0));
  const price = percent > 0 ? applyDiscount(base, percent) : base;
  const rent = rentShape(item, percent);

  return {
    id: background.id,
    name: background.name,
    level: background.level,
    price,
    basePrice: base,
    discount: percent,
    rarity: rarityFor(Number(item?.listPrice ?? background.price) || base),
    art: artUrl(background.id),
    theme: background.theme ?? null,
    unlocked: isBackgroundUnlocked(background, level, owned),
    owned: owned.has(background.id) || Number(background.price) === 0,
    selected: selected === background.id,
    ...rent,
    rental: rentalState(rental),
  };
}

function shapeCharacter(
  character,
  { owned = false, soldTo = null, order = null, viewerId = null, guildId, shelf = null } = {},
) {
  const percent = shelfDiscount(shelf, `character:${character.id}`);
  const base = guildPrice(guildId, character.price);
  const reserved = Boolean(order && !owned);
  const sold = Boolean(soldTo && !owned && !reserved);

  return {
    id: character.id,
    name: character.name,
    price: percent > 0 ? applyDiscount(base, percent) : base,
    basePrice: base,
    discount: percent,
    rarity: rarityFor(character.price),
    art: characterArtUrl(character.id),
    owned,
    // Pending manual delivery: shown as «محجوزة» to everyone until the manager
    // confirms or either side cancels.
    reserved,
    reservedByMe: reserved && String(order.userId) === String(viewerId),
    orderId: reserved ? order.id : null,
    buyerName: reserved ? order.userName : sold ? soldTo.userName : null,
    // Confirmed sale to someone else: stays visible with «مباعة» for the rest
    // of the current shelf week and is excluded from next week's rotation.
    sold,
  };
}

/**
 * Everything the storefront needs in one response: who is looking, the balance,
 * the sellable items and the full background collection.
 */
export async function storefront(client, guild, member, user) {
  const guildId = guild.id;
  const userId = user.id;
  const balance = storeBalance(guildId, userId);
  const purchases = memberPurchases(guildId, userId);
  const owned = ownedBackgroundIds(guildId, userId);
  const counts = purchaseCounts(purchases);
  // Match `/background` and the card: linked VEX/Nightmare points count toward
  // the level, so a design unlocked on the card is never locked in the store.
  const linked = await linkedPoints(client, guildId);
  const level = profileLevel(guildId, userId, linked);
  const profile = getProfile(guildId, userId);
  const selected = profile.background ?? 'default';
  const catalog = storeCatalog(guildId);
  const auctionedBackgrounds = auctionedBackgroundKeys(guildId);
  const designItems = new Map(
    catalog
      .filter((item) => item.type === 'background' && item.backgroundId)
      .map((item) => [item.backgroundId, item]),
  );
  const rentals = new Map(
    activeRentals(guildId, userId).map((rental) => [rental.itemKey, rental]),
  );
  const shelf = activeShelf(guildId);
  const rotationSettings = getRotationSettings(guildId);
  const manager = Boolean(member?.permissions?.has?.(PermissionFlagsBits.ManageGuild));
  const hasCustom = hasCustomWallpaper(guildId, userId);
  const customArt = hasCustom ? await customPreview(guildId, userId) : null;
  // Uploading/replacing needs the level gate or Manage Server. An existing
  // wallpaper (e.g. gifted by staff) stays selectable but cannot be replaced.
  const canUploadCustom = manager || level >= CUSTOM_LEVEL;
  const ownedCharacters = ownedCharacterIds(guildId, userId);
  const pendingOrders = pendingCharacterOrders(guildId);
  const pendingByCharacter = new Map();

  for (const order of pendingOrders) {
    if (order.characterId && !pendingByCharacter.has(order.characterId)) {
      pendingByCharacter.set(order.characterId, order);
    }
  }

  const salesByCharacter = characterSales(guildId);
  const rentedKeys = new Set(rentals.keys());

  // The visibility layer: owned and rented items always pass, the always-
  // available categories never hide, and the rest follows this week's shelf.
  const visibleItem = (item, owned = false, rented = false) =>
    isItemVisible(shelf, { key: item.key, type: item.type, owned, rented });

  const custom = {
    id: CUSTOM_ID,
    name: 'خلفية مخصصة',
    level: CUSTOM_LEVEL,
    price: 0,
    rarity: 'epic',
    art: customArt,
    theme: null,
    custom: true,
    hasImage: hasCustom,
    canUpload: canUploadCustom,
    unlocked: canUploadCustom,
    owned: hasCustom,
    selected: hasCustom && selected === CUSTOM_ID,
  };

  // The shop reads best with the personal item first, then paid designs by
  // price, then the free level ladder.
  const ordered = [...BACKGROUNDS].sort((a, b) => {
    if (a.id === 'default') return -1;
    if (b.id === 'default') return 1;

    const paidA = a.price > 0 ? 1 : 0;
    const paidB = b.price > 0 ? 1 : 0;

    if (paidA !== paidB) return paidB - paidA;
    if (paidA) return a.price - b.price || a.name.localeCompare(b.name);

    return a.level - b.level || a.name.localeCompare(b.name);
  });

  const backgrounds = [
    custom,
    ...ordered
      .filter((background) => {
        const design = designItems.get(background.id) ?? null;
        const effectivePrice = design?.price ?? background.price;

        // Auctioned backgrounds leave the shop for good. Members who already
        // own (or won) one keep it in their collection so they can equip it.
        if (design && auctionedBackgrounds.has(design.key)) {
          return (
            owned.has(background.id) ||
            selected === background.id ||
            rentedKeys.has(design.key)
          );
        }

        // Free ladder designs and the selected/owned ones are never hidden.
        if (effectivePrice <= 0) return true;
        if (!design) return true;

        return visibleItem(
          design,
          owned.has(background.id) || selected === background.id,
          rentedKeys.has(design.key),
        );
      })
      .map((background) => {
        const design = designItems.get(background.id) ?? null;

        return shapeBackground(
          background,
          level,
          owned,
          selected,
          design?.price ?? background.price,
          {
            item: design,
            rental: design ? rentals.get(design.key) : null,
            shelf,
          },
        );
      }),
  ];

  // Members only get the tab once the manager enables the character category.
  // Inside it they see what they own plus this week's featured characters; the
  // general visibility rules would expose every character when hiding is off.
  const characterTabOpen =
    manager || rotationSettings.categories.includes('character');
  const characters = characterTabOpen
    ? CHARACTERS.filter((character) => {
        if (manager) return true;
        if (ownedCharacters.has(character.id)) return true;

        const order = pendingByCharacter.get(character.id);

        // A buyer always sees their own pending request, even if the shelf
        // changed while it waited.
        if (order && String(order.userId) === String(userId)) return true;

        // Everyone else sees a pending or sold character while it is still on
        // this week's shelf; next week's pick excludes it.
        const key = characterItemKey(character.id);

        return Boolean(shelf && (shelf.keys.has(key) || shelf.forced.has(key)));
      }).map((character) =>
        shapeCharacter(character, {
          owned: ownedCharacters.has(character.id),
          soldTo: salesByCharacter.get(character.id) ?? null,
          order: pendingByCharacter.get(character.id) ?? null,
          viewerId: userId,
          guildId,
          shelf,
        }),
      )
    : [];

  return {
    // The client uses this only to pick its shell; the API and purchases are
    // identical for both.
    ui: storeUiName(guildId),
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL({ size: 128 }),
    },
    user: {
      id: userId,
      name: member.displayName || user.global_name || user.username,
      username: user.username,
      avatar: avatarUrl(user),
    },
    balance,
    level,
    maxStack: MAX_STACK,
    currency: 'coins',
    canManage: manager,
    customLevel: CUSTOM_LEVEL,
    // The one live lot, or null when the shelf is empty. The browser shows a
    // banner above the tabs and bids through the same escrow as the channel.
    auction: auctionShape(guildId, userId),
    // What the browser needs to explain a shorter shop: the shelf name, the
    // deadline and whether the rest of the catalogue is waiting for Friday.
    rotation: shelf
      ? {
          enabled: true,
          mode: shelf.mode,
          hideRest: shelf.hideRest,
          name: shelf.name,
          end: shelf.end,
          slots: shelf.items.length,
          discounted: shelf.items.filter((item) => item.discount > 0).length,
          relaxed: shelf.relaxed,
        }
      : { enabled: false },
    items: catalog
      .filter((item) => item.enabled)
      .filter((item) => {
        // Auction-exclusive backgrounds are not sold in the store any more.
        if (item.type === 'background' && auctionedBackgrounds.has(item.key)) return false;
        // A background priced at 0 (free, or overridden free) is never hidden.
        if (item.type === 'background' && Number(item.price) <= 0) return true;

        return visibleItem(item, (counts.get(item.key) ?? 0) > 0, rentedKeys.has(item.key));
      })
      .map((item) => shapeItem(item, counts, { rentals, shelf })),
    backgrounds,
    characters,
    // Manager-only list of pending character orders. Delivery and cancellation
    // happen in the Store itself (no admin panel tab), so the Characters tab
    // gets one always-visible management card.
    characterOrders: manager
      ? pendingOrders.map((order) => ({
          id: order.id,
          characterId: order.characterId,
          characterName:
            order.characterName ?? characterById(order.characterId)?.name ?? order.characterId,
          price: order.price,
          userId: order.userId,
          userName: order.userName ?? 'عضو',
          createdAt: order.createdAt,
          art: order.characterId ? characterArtUrl(order.characterId) : null,
        }))
      : null,
  };
}

/* ── Buying ───────────────────────────────────────────────────────────────── */

function parseImage(
  raw,
  name,
  { maxBytes = MAX_EMOJI_BYTES, limitLabel = '256 كيلوبايت', defaultName = 'emoji.png' } = {},
) {
  const text = String(raw ?? '').trim();

  if (!text) return { error: null, attachment: null };

  const match = /^data:([^;,]+);base64,(.+)$/is.exec(text);

  if (!match) {
    return { error: { reason: 'image', message: 'ما قدرنا نقرأ الصورة.' } };
  }

  const contentType = match[1].toLowerCase();

  if (!IMAGE_TYPES.has(contentType)) {
    return { error: { reason: 'image', message: 'استخدم صورة PNG أو JPEG أو WebP أو GIF.' } };
  }

  let buffer;

  try {
    buffer = Buffer.from(match[2], 'base64');
  } catch {
    return { error: { reason: 'image', message: 'ما قدرنا نقرأ الصورة.' } };
  }

  if (buffer.length === 0) {
    return { error: { reason: 'image', message: 'الصورة فاضية.' } };
  }

  if (buffer.length > maxBytes) {
    return {
      error: {
        reason: 'size',
        message: `حجم الصورة ${Math.ceil(buffer.length / 1024)} كيلوبايت، والحد ${limitLabel}.`,
      },
    };
  }

  return {
    error: null,
    attachment: {
      url: text,
      buffer,
      size: buffer.length,
      contentType,
      name: String(name ?? defaultName).slice(0, 100),
    },
  };
}

export async function buyFromActivity({
  client,
  guildId,
  user,
  key,
  quantity = 1,
  name = null,
  color = null,
  image = null,
  imageName = null,
  mode = 'permanent',
}) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  const parsed = parseImage(image, imageName);

  if (parsed.error) return { ok: false, ...parsed.error };

  const result = await buyStoreItem({
    guild: context.guild,
    guildId: context.guild.id,
    userId: user.id,
    member: context.member,
    key,
    name,
    color,
    attachment: parsed.attachment,
    quantity,
    mode: mode === 'rent' || mode === 'rent-month' ? mode : 'permanent',
  });

  // The internal item object includes fields the browser does not need.
  const item = result.item
    ? { key: result.item.key, name: result.item.name, type: result.item.type }
    : null;

  return { ...result, item };
}

/* ── Auctions ─────────────────────────────────────────────────────────────── */

const BID_MESSAGES = {
  'not-live': 'المزاد مو شغّال. حدّث الصفحة.',
  ended: 'انتهى وقت المزاد.',
  self: 'إنت أعلى مزايد حاليًا.',
  owned: 'تملك هذي القطعة أصلًا.',
  amount: 'اكتب مبلغ صحيح أكبر من صفر.',
  database: 'ما انحجز المبلغ. جرّب مرة ثانية.',
};

/**
 * Bids from the Activity. It runs the same escrow as a typed number in the
 * auction channel, then says so in that channel and refreshes the pinned card,
 * so the two surfaces never disagree.
 */
export async function bidFromActivity({ client, guildId, user, lotId = null, amount }) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  const id = context.guild.id;
  const lot = liveLot(id);

  if (!lot || (lotId !== null && Number(lotId) !== lot.id)) {
    return { ok: false, reason: 'not-live', message: BID_MESSAGES['not-live'] };
  }

  const result = placeBid({
    guildId: id,
    lotId: lot.id,
    userId: user.id,
    userName: context.member.displayName || user.global_name || user.username,
    amount,
  });

  if (!result.ok) {
    const message =
      result.reason === 'low'
        ? `أعلى مزايدة **${result.current.toLocaleString('en-US')}**، ` +
          `فأقل مزايدة جديدة **${result.minimum.toLocaleString('en-US')}**.`
        : result.reason === 'start'
          ? `أقل مزايدة **${result.minimum.toLocaleString('en-US')}** عملة.`
          : result.reason === 'funds'
            ? `عندك **${result.balance.toLocaleString('en-US')}** عملة، ` +
              `والمطلوب **${result.amount.toLocaleString('en-US')}**.`
            : BID_MESSAGES[result.reason] ?? 'ما تمت المزايدة.';

    return {
      ok: false,
      reason: result.reason,
      message,
      current: result.current ?? null,
      minimum: result.minimum ?? null,
      balance: result.balance ?? null,
    };
  }

  await announce(
    client,
    id,
    `🔨 <@${user.id}> زايد **${result.bid.amount.toLocaleString('en-US')}** عملة ` +
      `على **${result.lot.title}** (من متجر الأكتفتي).`,
  ).catch(() => {});

  await refreshLotMessage(client, result.lot.id).catch((error) =>
    logger.warn(`Could not refresh auction #${result.lot.id}: ${error.message}`),
  );

  return {
    ok: true,
    amount: result.bid.amount,
    balance: result.balance,
    extended: result.extended,
    auction: auctionShape(id, user.id),
  };
}

/* ── Backgrounds ──────────────────────────────────────────────────────────── */

export async function equipFromActivity(client, guildId, userId, backgroundId) {
  const guild = client.guilds.cache.get(String(guildId ?? ''));
  if (!guild) return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };

  if (String(backgroundId ?? '') === CUSTOM_ID) {
    if (!hasCustomWallpaper(guildId, userId)) {
      return {
        ok: false,
        reason: 'custom',
        message: `ارفع خلفية مخصصة أول (المستوى ${CUSTOM_LEVEL} أو أعلى، أو إدارة السيرفر).`,
      };
    }

    setProfileBackground(guildId, userId, CUSTOM_ID);
    return { ok: true, backgroundId: CUSTOM_ID, name: 'خلفية مخصصة' };
  }

  const background = backgroundById(String(backgroundId ?? ''));

  if (!background) return { ok: false, reason: 'unknown', message: 'الخلفية مو معروفة.' };

  const owned = ownedBackgroundIds(guildId, userId);
  // Re-check with the same merged level the storefront displayed, otherwise a
  // member whose points come from a linked bot can see a design unlocked but
  // have the equip request refused.
  const linked = await linkedPoints(client, guildId);
  const level = profileLevel(guildId, userId, linked);

  if (!isBackgroundUnlocked(background, level, owned)) {
    return {
      ok: false,
      reason: 'locked',
      message:
        background.price > 0
          ? `اشترِ **${background.name}** من المتجر أول.`
          : `**${background.name}** تنفتح عند المستوى ${background.level}.`,
      level: background.level,
      price: background.price,
    };
  }

  setProfileBackground(guildId, userId, background.id);

  return { ok: true, backgroundId: background.id, name: background.name };
}

/** Uploads/replaces a member's custom wallpaper from the Activity. */
export async function saveCustomFromActivity({ client, guildId, user, image, imageName }) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  const manager = Boolean(context.member.permissions?.has?.(PermissionFlagsBits.ManageGuild));
  const linked = await linkedPoints(client, guildId);
  const level = profileLevel(guildId, user.id, linked);

  // Only the level gate or Manage Server allows uploading or replacing a
  // custom wallpaper; already having one does not grant that right.
  if (!manager && level < CUSTOM_LEVEL) {
    return {
      ok: false,
      reason: 'level',
      message: `الخلفيات المخصصة تنفتح عند المستوى ${CUSTOM_LEVEL}. إنت الحين المستوى ${level}.`,
      level: CUSTOM_LEVEL,
    };
  }

  const parsed = parseImage(image, imageName, {
    maxBytes: MAX_WALLPAPER_BYTES,
    limitLabel: '10 ميجابايت',
    defaultName: 'wallpaper.jpg',
  });

  if (parsed.error) return { ok: false, ...parsed.error };

  if (!parsed.attachment) {
    return { ok: false, reason: 'image', message: 'اختر صورة PNG أو JPEG أو WebP أو GIF.' };
  }

  try {
    const saved = await saveCustomWallpaper(guildId, user.id, parsed.attachment, {
      fetchImpl: async () => ({ ok: true, arrayBuffer: async () => parsed.attachment.buffer }),
    });

    setProfileBackground(guildId, user.id, CUSTOM_ID);

    return {
      ok: true,
      animated: saved.animated,
      frames: saved.frames,
      wasGif: saved.wasGif,
      width: saved.sourceWidth,
      height: saved.sourceHeight,
      animationWidth: saved.animationWidth,
      animationHeight: saved.animationHeight,
      duration: saved.animationDuration,
      trimmed: saved.trimmed,
    };
  } catch (error) {
    if (error instanceof WallpaperError) {
      return { ok: false, reason: error.code, message: error.message };
    }

    logger.warn(`Could not save a custom wallpaper for ${user.id}: ${error?.message ?? error}`);
    return {
      ok: false,
      reason: 'server',
      message: 'ما قدرنا نخزّن الصورة. جرّب بعد لحظة.',
    };
  }
}

/** Manage Server only: add, edit or delete a design from the shop. */
export async function adminBackground({
  client,
  guildId,
  user,
  action,
  id = null,
  name = null,
  price = null,
  level = null,
  image = null,
  imageName = null,
}) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  if (!context.member.permissions?.has?.(PermissionFlagsBits.ManageGuild)) {
    return {
      ok: false,
      reason: 'permission',
      message: 'تحتاج **إدارة السيرفر** عشان تعدّل المتجر.',
    };
  }

  const parsed = image
    ? parseImage(image, imageName, {
        maxBytes: MAX_WALLPAPER_BYTES,
        limitLabel: '10 ميجابايت',
        defaultName: 'background.jpg',
      })
    : { error: null, attachment: null };

  if (parsed.error) return { ok: false, ...parsed.error };

  const priceValue = price === null || price === undefined ? undefined : Number(price);
  const levelValue = level === null || level === undefined ? undefined : Number(level);

  try {
    if (action === 'create') {
      const created = await createBackground({
        name,
        price: priceValue,
        level: levelValue,
        image: parsed.attachment?.buffer ?? null,
      });

      return {
        ok: true,
        background: created
          ? { id: created.id, name: created.name, price: created.price, level: created.level }
          : null,
      };
    }

    if (action === 'update') {
      const updated = await updateBackground(String(id ?? ''), {
        name: name === null ? undefined : name,
        price: priceValue,
        level: levelValue,
        image: parsed.attachment?.buffer ?? null,
      });

      if (priceValue !== undefined) {
        clearStoreOverride(guildId, designItemKey(updated.id));
      }

      return {
        ok: true,
        background: { id: updated.id, name: updated.name, price: updated.price, level: updated.level },
      };
    }

    if (action === 'delete') {
      const deleted = await deleteBackground(String(id ?? ''));
      clearStoreOverride(guildId, designItemKey(String(id ?? '')));
      return { ok: true, ...deleted };
    }

    return { ok: false, reason: 'action', message: 'إجراء الخلفية مو معروف.' };
  } catch (error) {
    if (error instanceof WallpaperError) {
      return { ok: false, reason: error.code, message: error.message };
    }

    logger.warn(`Background admin action ${action} failed: ${error?.message ?? error}`);
    return {
      ok: false,
      reason: 'server',
      message: 'ما انحفظت الخلفية. جرّب مرة ثانية.',
    };
  }
}

/* ── Characters ───────────────────────────────────────────────────────────── */

/** Requests one character from the Characters tab; the price is held until a manager confirms. */
export async function buyCharacterFromActivity({ client, guildId, user, characterId }) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  const character = CHARACTERS.find(
    (entry) => entry.id === String(characterId ?? '').trim().toLowerCase(),
  );

  if (!character) return { ok: false, reason: 'unknown' };

  const key = characterItemKey(character.id);
  const manager = Boolean(context.member.permissions?.has?.(PermissionFlagsBits.ManageGuild));
  const owned = ownedCharacterIds(context.guild.id, user.id).has(character.id);
  const categoryOpen = getRotationSettings(context.guild.id).categories.includes('character');

  if (
    !manager &&
    !owned &&
    (!categoryOpen ||
      !isItemVisible(activeShelf(context.guild.id), { key, type: 'character' }))
  ) {
    return {
      ok: false,
      reason: 'hidden',
      message: 'هذي الشخصية مو معروضة هذا الأسبوع. رف جديد كل جمعة، وشوف اللي عندك.',
    };
  }

  const quote = rotationQuote(
    context.guild.id,
    { key, price: guildPrice(context.guild.id, character.price) },
    { mode: 'permanent' },
  );

  const result = requestCharacterPurchase({
    guildId: context.guild.id,
    userId: user.id,
    userName: context.member.displayName || user.global_name || user.username,
    characterId: character.id,
    price: quote.unitPrice,
    listPrice: quote.listPrice,
    discountPercent: quote.percent,
  });

  if (!result.ok) {
    if (result.reason === 'reserved') {
      return {
        ...result,
        message: 'هذي الشخصية محجوزة عند عضو ثاني. ما تقدر تطلبها الحين.',
      };
    }

    if (result.reason === 'sold') {
      return { ...result, message: 'هذي الشخصية انباعت وما عادت تتطرح.' };
    }

    return result;
  }

  void logCharacterOrder({
    guildId: context.guild.id,
    kind: 'requested',
    userId: user.id,
    characterName: character.name,
    price: result.price,
  });

  return { ...result, pending: true };
}

/* ── Character orders (manual delivery) ───────────────────────────────────── */

async function notifyBuyer(client, userId, content) {
  if (!client || !userId) return false;

  try {
    const target =
      (await client.users?.fetch?.(String(userId)).catch(() => null)) ??
      client.users?.cache?.get?.(String(userId)) ??
      null;

    if (!target?.send) return false;

    await target.send({ content, allowedMentions: { parse: [] } });
    return true;
  } catch (error) {
    logger.warn(`Could not DM character order update to ${userId}: ${error?.message ?? error}`);
    return false;
  }
}

/** Manage Server only: confirms delivery of a pending character order. */
export async function confirmCharacterFromActivity({ client, guildId, user, orderId }) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  if (!context.member.permissions?.has?.(PermissionFlagsBits.ManageGuild)) {
    return {
      ok: false,
      reason: 'permission',
      message: 'تحتاج **إدارة السيرفر** عشان تأكد تسليم الشخصيات.',
    };
  }

  const result = confirmCharacterOrder({
    guildId: context.guild.id,
    orderId,
    actorId: user.id,
  });

  if (!result.ok) {
    return {
      ...result,
      message:
        result.reason === 'unknown'
          ? 'هذا الطلب مو موجود أو انتهى.'
          : 'ما انأكد التسليم. جرّب مرة ثانية.',
    };
  }

  void logCharacterOrder({
    guildId: context.guild.id,
    kind: 'delivered',
    userId: result.buyerId,
    characterName: result.characterName,
    price: result.price,
    actorId: user.id,
  });

  await notifyBuyer(
    client,
    result.buyerId,
    `✅ تم تسليم شخصية **${result.characterName}** لك في متجر السيرفر.`,
  );

  return result;
}

/** Buyer or manager cancels a pending order; the full amount goes back to the buyer. */
export async function cancelCharacterFromActivity({ client, guildId, user, orderId }) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  const manager = Boolean(context.member.permissions?.has?.(PermissionFlagsBits.ManageGuild));
  const result = cancelCharacterOrder({
    guildId: context.guild.id,
    orderId,
    actorId: user.id,
    manager,
  });

  if (!result.ok) {
    return {
      ...result,
      message:
        result.reason === 'permission'
          ? 'ما تقدر تلغي طلب عضو ثاني.'
          : result.reason === 'unknown'
            ? 'هذا الطلب مو موجود أو انتهى.'
            : 'ما انلغى الطلب. جرّب مرة ثانية.',
    };
  }

  void logCharacterOrder({
    guildId: context.guild.id,
    kind: 'cancelled',
    userId: result.buyerId,
    characterName: result.characterName,
    price: result.refund,
    actorId: user.id,
    cancelledByManager: manager,
  });

  const refund = Number(result.refund || 0).toLocaleString('en-US');
  const buyerIsActor = String(result.buyerId) === String(user.id);
  const content =
    manager && !buyerIsActor
      ? `↩️ انلغى طلب شخصية **${result.characterName}** من الإدارة وانرجعت لك ${refund} كوينز.`
      : result.refund > 0
        ? `↩️ انلغى طلب شخصية **${result.characterName}** وانرجعت لك ${refund} كوينز.`
        : `↩️ انلغى طلب شخصية **${result.characterName}**.`;

  await notifyBuyer(client, result.buyerId, content);

  return result;
}

/** Manage Server only: add, edit or delete a character. */
export async function adminCharacter({
  client,
  guildId,
  user,
  action,
  id = null,
  name = null,
  price = null,
  image = null,
  imageName = null,
}) {
  const context = await guildContext(client, guildId, user.id);

  if (context.error === 'guild') {
    return { ok: false, reason: 'guild', message: 'البوت مو موجود في هذا السيرفر.' };
  }

  if (context.error === 'member') {
    return { ok: false, reason: 'member', message: 'إنت مو عضو في هذا السيرفر.' };
  }

  if (!context.member.permissions?.has?.(PermissionFlagsBits.ManageGuild)) {
    return {
      ok: false,
      reason: 'permission',
      message: 'تحتاج **إدارة السيرفر** عشان تعدّل المتجر.',
    };
  }

  const parsed = image
    ? parseImage(image, imageName, {
        maxBytes: MAX_WALLPAPER_BYTES,
        limitLabel: '10 ميجابايت',
        defaultName: 'character.jpg',
      })
    : { error: null, attachment: null };

  if (parsed.error) return { ok: false, ...parsed.error };

  const priceValue = price === null || price === undefined ? undefined : Number(price);

  try {
    if (action === 'create') {
      const created = await createCharacter({
        name,
        price: priceValue,
        image: parsed.attachment?.buffer ?? null,
      });

      return {
        ok: true,
        character: created
          ? { id: created.id, name: created.name, price: created.price }
          : null,
        animated: created?.animated ?? null,
        animationWarning: created?.animationWarning ?? null,
      };
    }

    if (action === 'update') {
      const updated = await updateCharacter(String(id ?? ''), {
        name: name === null ? undefined : name,
        price: priceValue,
        image: parsed.attachment?.buffer ?? null,
      });

      return {
        ok: true,
        character: { id: updated.id, name: updated.name, price: updated.price },
        animated: updated.animated ?? null,
        animationWarning: updated.animationWarning ?? null,
      };
    }

    if (action === 'delete') {
      const deleted = await deleteCharacter(String(id ?? ''));
      return { ok: true, ...deleted };
    }

    return { ok: false, reason: 'action', message: 'إجراء الشخصية مو معروف.' };
  } catch (error) {
    if (error instanceof WallpaperError) {
      return { ok: false, reason: error.code, message: error.message };
    }

    logger.warn(`Character admin action ${action} failed: ${error?.message ?? error}`);
    return {
      ok: false,
      reason: 'server',
      message: 'ما انحفظت الشخصية. جرّب مرة ثانية.',
    };
  }
}

