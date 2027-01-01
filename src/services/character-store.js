import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { config } from '../config.js';
import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { recordCoinTransaction } from './coin-ledger.js';
import { repayCoinDebtInTransaction } from './coin-debt.js';
import { WallpaperError } from './profile-backgrounds.js';
import { settleProfile } from './profile-store.js';
import { addWalletCoins, setWalletBalance, walletBalance } from './wallet.js';
import { guildPrice } from './price-models.js';
import { ANIMATED_MAX_BYTES, isGifBytes, normaliseAnimatedGif } from './wallpaper-gif.js';

const logger = createLogger('characters');

/**
 * Store characters are collectible portrait cards. They are independent from
 * the level ladder: a character has a name, a 225x350 portrait and a coin price,
 * nothing else. The catalogue lives in `data/characters.json` and the portrait
 * in `data/characters/<id>.jpg`, so admin uploads survive a bot update.
 */

export const CHARACTER_WIDTH = 225;
export const CHARACTER_HEIGHT = 350;
export const CHARACTER_ITEM_PREFIX = 'character:';

export const MAX_CHARACTER_PRICE = 100_000;
export const CHARACTER_RARITIES = ['common', 'rare', 'epic', 'legendary'];

const RARITY_ALIASES = {
  auto: null,
  automatic: null,
  تلقائي: null,
  عادي: 'common',
  نادر: 'rare',
  ملحمي: 'epic',
  أسطوري: 'legendary',
  اسطوري: 'legendary',
};

/** Stored rarity override, or null for "follow the price". undefined = invalid. */
function parseRarity(value) {
  if (value === null || value === undefined) return null;

  const text = String(value).trim().toLowerCase();

  if (!text) return null;
  if (Object.prototype.hasOwnProperty.call(RARITY_ALIASES, text)) return RARITY_ALIASES[text];

  return CHARACTER_RARITIES.includes(text) ? text : undefined;
}

function cleanRarity(value) {
  const parsed = parseRarity(value);

  if (parsed === undefined) {
    throw new WallpaperError(
      'التصنيف لازم يكون عادي أو نادر أو ملحمي أو أسطوري، أو تلقائي.',
      'rarity',
    );
  }

  return parsed;
}

export function rarityForPrice(price) {
  const value = Number(price) || 0;

  if (value >= 300) return 'legendary';
  if (value >= 180) return 'epic';
  if (value >= 100) return 'rare';

  return 'common';
}

/** The rarity a storefront should show: explicit override, else derived from price. */
export function characterRarity(character) {
  const override = parseRarity(character?.rarity);

  return override ?? rarityForPrice(character?.price);
}

const MIN_SOURCE_SIDE = 32;
const MAX_SOURCE_SIDE = 6000;
const CHARACTER_QUALITY = 90;
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const MANIFEST = path.join(config.dataDir, 'characters.json');
const ART_DIR = path.join(config.dataDir, 'characters');

function readManifest() {
  if (!existsSync(MANIFEST)) return { characters: [] };

  try {
    return JSON.parse(readFileSync(MANIFEST, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    logger.warn(`Could not read ${path.basename(MANIFEST)}: ${error.message}`);
    return { characters: [] };
  }
}

function normalizeCharacters(raw) {
  const entries = Array.isArray(raw?.characters) ? raw.characters : [];
  const characters = [];
  const seen = new Set();

  for (const entry of entries) {
    const id = String(entry?.id ?? '').trim().toLowerCase();
    const name = String(entry?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

    if (!ID_PATTERN.test(id) || !name || seen.has(id)) continue;

    const price = Math.max(
      0,
      Math.min(MAX_CHARACTER_PRICE, Math.trunc(Number(entry?.price) || 0)),
    );
    const series = cleanSeries(entry?.series);
    const rarity = parseRarity(entry?.rarity) ?? null;
    const archived = Boolean(entry?.archived);
    const archivedAt = archived ? Number(entry?.archivedAt) || null : null;

    characters.push(Object.freeze({ id, name, price, series, rarity, archived, archivedAt }));
    seen.add(id);
  }

  characters.sort((a, b) => a.price - b.price || a.name.localeCompare(b.name));
  return characters;
}

/**
 * Mutable on purpose: admin edits reload the catalogue in place, so the running
 * storefront sees a new character without a restart.
 */
export const CHARACTERS = normalizeCharacters(readManifest());

export function reloadCharacters() {
  CHARACTERS.splice(0, CHARACTERS.length, ...normalizeCharacters(readManifest()));
  logger.info(`Character catalogue: ${CHARACTERS.length} character(s).`);
  return CHARACTERS;
}

export function characterById(id) {
  const text = String(id ?? '').trim().toLowerCase();
  return CHARACTERS.find((character) => character.id === text) ?? null;
}

export function characterItemKey(id) {
  return `${CHARACTER_ITEM_PREFIX}${String(id ?? '').trim().toLowerCase()}`;
}

export function activeCharacters() {
  return CHARACTERS.filter((character) => !character.archived);
}

/** Stored price is the base; the pricing model scales it for display and charge. */
export function characterPrice(guildId, character) {
  return guildPrice(guildId, character?.price ?? 0);
}

/** Design ids this member owns, used for the Owned badge and the buy guard. */
export function ownedCharacterIds(guildId, userId) {
  const rows = getDb()
    .prepare(
      `SELECT character_id FROM character_owners
        WHERE guild_id = ? AND user_id = ?`,
    )
    .all(guildId, userId);

  const ids = new Set();

  for (const row of rows) {
    const id = String(row.character_id ?? '').trim().toLowerCase();
    if (id) ids.add(id);
  }

  return ids;
}

/** Owned character catalogue entries with their purchase metadata, newest first. */
export function ownedCharacterEntries(guildId, userId) {
  const rows = getDb()
    .prepare(
      `SELECT character_id, owned_at, paid_price FROM character_owners
        WHERE guild_id = ? AND user_id = ?
        ORDER BY owned_at DESC, character_id ASC`,
    )
    .all(guildId, userId);

  const entries = [];

  for (const row of rows) {
    const character = characterById(row.character_id);

    if (!character) continue;

    entries.push({
      character,
      ownedAt: Number(row.owned_at) || 0,
      paidPrice: row.paid_price === null || row.paid_price === undefined
        ? null
        : Math.max(0, Number(row.paid_price) || 0),
    });
  }

  return entries;
}

export function characterOwnership(guildId, userId, characterId) {
  return (
    getDb()
      .prepare(
        `SELECT guild_id, user_id, character_id, owned_at, paid_price
           FROM character_owners
          WHERE guild_id = ? AND user_id = ? AND character_id = ?`,
      )
      .get(guildId, userId, String(characterId ?? '').trim().toLowerCase()) ?? null
  );
}

export function characterOwnerCount(guildId, characterId) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count FROM character_owners
        WHERE guild_id = ? AND character_id = ?`,
    )
    .get(guildId, String(characterId ?? '').trim().toLowerCase());

  return Number(row?.count) || 0;
}

export function characterOwnerCounts(guildId) {
  const rows = getDb()
    .prepare(
      `SELECT character_id, COUNT(*) AS count FROM character_owners
        WHERE guild_id = ?
        GROUP BY character_id`,
    )
    .all(guildId);
  const counts = new Map();

  for (const row of rows) {
    counts.set(String(row.character_id ?? '').trim().toLowerCase(), Number(row.count) || 0);
  }

  return counts;
}

/* ── Artwork ──────────────────────────────────────────────────────────────── */

/**
 * True for an animated WebP: a RIFF/WEBP container whose VP8X flags declare an
 * animation (or that carries an ANIM chunk). `isGifBytes` only covers GIF87a and
 * GIF89a, so an animated WebP has to be recognised by its own header.
 */
function isAnimatedWebpBytes(bytes) {
  if (!bytes || bytes.length < 16) return false;

  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return false;
  }

  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);

    if (id === 'VP8X') return (bytes[offset + 8] & 0x02) === 0x02;
    if (id === 'ANIM') return true;

    offset += 8 + size + (size % 2);
  }

  return false;
}

function characterAnimatedFile(id) {
  const text = String(id ?? '').trim().toLowerCase();

  if (!ID_PATTERN.test(text)) return null;

  for (const extension of ['gif', 'webp']) {
    const file = path.join(ART_DIR, `${text}.${extension}`);

    if (existsSync(file)) return file;
  }

  return null;
}

export function characterArtFile(id) {
  const text = String(id ?? '').trim().toLowerCase();

  if (!ID_PATTERN.test(text)) return null;

  const file = path.join(ART_DIR, `${text}.jpg`);
  return existsSync(file) ? file : null;
}

export function characterArtUrl(id) {
  const animated = characterAnimatedFile(id);

  if (animated) return `/assets/characters/${path.basename(animated)}`;

  const file = characterArtFile(id);
  return file ? `/assets/characters/${path.basename(file)}` : null;
}

/** Local artwork path for Discord attachment uploads (never a tunnel URL). */
export function characterArtPath(id) {
  return characterAnimatedFile(id) ?? characterArtFile(id);
}

function cleanName(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function cleanSeries(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim().slice(0, 80);
  return text || null;
}

function cleanPrice(value, fallback = 0) {
  const number = Math.trunc(Number(value));

  if (!Number.isFinite(number) || number < 0 || number > MAX_CHARACTER_PRICE) return fallback;

  return number;
}

function slugify(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 26);
}

function uniqueId(name) {
  const suffix = Math.random().toString(36).slice(2, 6);
  const base = `char-${slugify(name) || 'character'}-${suffix}`.slice(0, 40);
  let id = base;
  let counter = 2;

  while (characterById(id)) {
    id = `${base.slice(0, 37)}-${counter}`;
    counter += 1;
  }

  return id;
}

async function writeManifest(characters) {
  await mkdir(path.dirname(MANIFEST), { recursive: true });
  await writeFile(
    MANIFEST,
    `${JSON.stringify(
      {
        characters: characters.map((entry) => {
          const out = {
            id: entry.id,
            name: entry.name,
            price: entry.price,
          };

          if (entry.series) out.series = entry.series;
          if (entry.rarity) out.rarity = entry.rarity;
          if (entry.archived) {
            out.archived = true;
            if (entry.archivedAt) out.archivedAt = entry.archivedAt;
          }

          return out;
        }),
      },
      null,
      2,
    )}\n`,
  );
}

function withEntry(entry) {
  const raw = readManifest();
  const characters = Array.isArray(raw.characters) ? [...raw.characters] : [];
  const index = characters.findIndex((item) => String(item?.id ?? '') === entry.id);

  if (index >= 0) characters[index] = entry;
  else characters.push(entry);

  return characters;
}

/**
 * Normalises an admin portrait to exactly 225x350 using a cover crop, so a
 * phone screenshot and a tall illustration both fill the card without being
 * stretched.
 */
export async function saveCharacterArt(id, input) {
  const text = String(id ?? '').trim().toLowerCase();

  if (!ID_PATTERN.test(text)) {
    throw new WallpaperError('آيدي الشخصية مو صحيح.', 'path');
  }

  let image;

  try {
    image = Buffer.isBuffer(input) ? await loadImage(input) : input;
  } catch {
    throw new WallpaperError('ما قدرنا نقرأ الملف كصورة.', 'decode');
  }

  if (!image?.width || !image?.height) {
    throw new WallpaperError('ما قدرنا نقرأ الملف كصورة.', 'decode');
  }

  if (
    image.width < MIN_SOURCE_SIDE ||
    image.height < MIN_SOURCE_SIDE ||
    image.width > MAX_SOURCE_SIDE ||
    image.height > MAX_SOURCE_SIDE
  ) {
    throw new WallpaperError(
      `لازم تكون الصورة بين ${MIN_SOURCE_SIDE}x${MIN_SOURCE_SIDE} و ` +
        `${MAX_SOURCE_SIDE}x${MAX_SOURCE_SIDE} بكسل.`,
      'dimensions',
    );
  }

  const raw = Buffer.isBuffer(input) ? input : null;
  const wasGif = Boolean(raw && isGifBytes(raw));
  const wasAnimatedWebp = !wasGif && Boolean(raw && isAnimatedWebpBytes(raw));
  let animation = null;
  let animationExtension = null;
  let animationWarning = null;

  if (wasGif) {
    try {
      animation = await normaliseAnimatedGif(raw, {
        maxWidth: CHARACTER_HEIGHT,
        aspect: CHARACTER_WIDTH / CHARACTER_HEIGHT,
      });
    } catch (error) {
      logger.warn(`Could not prepare animated art for character ${text}: ${error.message}`);
    }

    if (animation) {
      animationExtension = 'gif';
    } else if (raw.length <= ANIMATED_MAX_BYTES) {
      // The re-encode failed, but the upload is small enough to serve as-is.
      animation = { buffer: raw };
      animationExtension = 'gif';
    } else {
      animationWarning =
        'انحفظت الشخصية، بس الصورة المتحركة أكبر من الحد فانحفظت كصورة ثابتة.';
    }
  } else if (wasAnimatedWebp) {
    if (raw.length <= ANIMATED_MAX_BYTES) {
      animation = { buffer: raw };
      animationExtension = 'webp';
    } else {
      animationWarning =
        'انحفظت الشخصية، بس الصورة المتحركة أكبر من الحد فانحفظت كصورة ثابتة.';
    }
  }

  const canvas = createCanvas(CHARACTER_WIDTH, CHARACTER_HEIGHT);
  const ctx = canvas.getContext('2d');
  const scale = Math.max(CHARACTER_WIDTH / image.width, CHARACTER_HEIGHT / image.height);
  const width = image.width * scale;
  const height = image.height * scale;

  ctx.fillStyle = '#101218';
  ctx.fillRect(0, 0, CHARACTER_WIDTH, CHARACTER_HEIGHT);
  ctx.drawImage(
    image,
    (CHARACTER_WIDTH - width) / 2,
    (CHARACTER_HEIGHT - height) / 2,
    width,
    height,
  );

  const encoded = canvas.toBuffer('image/jpeg', CHARACTER_QUALITY);
  const file = path.join(ART_DIR, `${text}.jpg`);

  await mkdir(ART_DIR, { recursive: true });
  await writeFile(file, encoded);

  const animatedFile = animationExtension
    ? path.join(ART_DIR, `${text}.${animationExtension}`)
    : null;

  if (animatedFile) await writeFile(animatedFile, animation.buffer);

  // One file per id: drop any animated sibling with another extension.
  for (const extension of ['gif', 'webp']) {
    if (animatedFile && path.extname(animatedFile) === `.${extension}`) continue;
    await rm(path.join(ART_DIR, `${text}.${extension}`), { force: true });
  }

  return {
    file,
    width: image.width,
    height: image.height,
    bytes: encoded.length,
    animated: Boolean(animation),
    wasGif,
    animationWarning,
  };
}

export async function deleteCharacterArt(id) {
  const text = String(id ?? '').trim().toLowerCase();
  await rm(path.join(ART_DIR, `${text}.jpg`), { force: true });
  await rm(path.join(ART_DIR, `${text}.gif`), { force: true });
  await rm(path.join(ART_DIR, `${text}.webp`), { force: true });
}

/* ── Admin edits ──────────────────────────────────────────────────────────── */

export async function createCharacter({ name, price = 100, series = null, rarity = null, image }) {
  const clean = cleanName(name);
  const cleanRarityValue = cleanRarity(rarity);

  if (!clean) throw new WallpaperError('عط الشخصية اسم من 1 إلى 40 حرف.', 'name');
  if (!image) throw new WallpaperError('أرفق صورة للشخصية.', 'image');

  const id = uniqueId(clean);
  const saved = await saveCharacterArt(id, image);
  const entry = {
    id,
    name: clean,
    price: cleanPrice(price, 100),
    series: cleanSeries(series),
    rarity: cleanRarityValue,
    archived: false,
    archivedAt: null,
  };

  try {
    await writeManifest(withEntry(entry));
    reloadCharacters();
  } catch (error) {
    await deleteCharacterArt(id).catch(() => null);
    throw error;
  }

  logger.info(`Character "${id}" added from the Activity`);
  return {
    ...characterById(id),
    animated: saved.animated,
    animationWarning: saved.animationWarning,
  };
}

export async function updateCharacter(id, { name, price, series, rarity, image }) {
  const text = String(id ?? '').trim().toLowerCase();
  const current = characterById(text);

  if (!current) throw new WallpaperError('هذي الشخصية ما عادت موجودة.', 'unknown');
  if (!ID_PATTERN.test(text)) throw new WallpaperError('ما نقدر نعدّل هذي الشخصية.', 'path');

  const next = {
    id: text,
    name: current.name,
    price: current.price,
    series: current.series,
    rarity: current.rarity ?? null,
    archived: current.archived,
    archivedAt: current.archivedAt,
  };

  if (name !== undefined) {
    const clean = cleanName(name);
    if (!clean) throw new WallpaperError('عط الشخصية اسم من 1 إلى 40 حرف.', 'name');
    next.name = clean;
  }

  if (price !== undefined) next.price = cleanPrice(price, current.price);
  if (series !== undefined) next.series = cleanSeries(series);
  if (rarity !== undefined) next.rarity = cleanRarity(rarity);

  // Validate everything before touching the portrait, so a bad name cannot
  // leave new art behind while the catalogue keeps the old entry.
  let saved = null;

  if (image) saved = await saveCharacterArt(text, image);

  await writeManifest(withEntry(next));
  reloadCharacters();

  logger.info(`Character "${text}" updated from the Activity`);
  return {
    ...characterById(text),
    animated: saved ? saved.animated : null,
    animationWarning: saved ? saved.animationWarning : null,
  };
}

export async function archiveCharacter(id) {
  const text = String(id ?? '').trim().toLowerCase();
  const current = characterById(text);

  if (!current) throw new WallpaperError('هذي الشخصية ما عادت موجودة.', 'unknown');
  if (!ID_PATTERN.test(text)) throw new WallpaperError('ما نقدر نؤرشف هذي الشخصية.', 'path');

  if (!current.archived) {
    await writeManifest(
      withEntry({
        id: current.id,
        name: current.name,
        price: current.price,
        series: current.series,
        rarity: current.rarity ?? null,
        archived: true,
        archivedAt: Date.now(),
      }),
    );
    reloadCharacters();
    logger.info(`Character "${text}" archived from the Activity`);
  }

  return { ...characterById(text) };
}

export async function restoreCharacter(id) {
  const text = String(id ?? '').trim().toLowerCase();
  const current = characterById(text);

  if (!current) throw new WallpaperError('هذي الشخصية ما عادت موجودة.', 'unknown');
  if (!ID_PATTERN.test(text)) throw new WallpaperError('ما نقدر نسترجع هذي الشخصية.', 'path');

  if (current.archived) {
    await writeManifest(
      withEntry({
        id: current.id,
        name: current.name,
        price: current.price,
        series: current.series,
        rarity: current.rarity ?? null,
        archived: false,
        archivedAt: null,
      }),
    );
    reloadCharacters();
    logger.info(`Character "${text}" restored from the Activity`);
  }

  return { ...characterById(text) };
}

export async function deleteCharacter(id) {
  const text = String(id ?? '').trim().toLowerCase();
  const current = characterById(text);

  if (!current) throw new WallpaperError('هذي الشخصية ما عادت موجودة.', 'unknown');
  if (!ID_PATTERN.test(text)) throw new WallpaperError('ما نقدر نحذف هذي الشخصية.', 'path');

  const raw = readManifest();
  const characters = (Array.isArray(raw.characters) ? raw.characters : []).filter(
    (item) => String(item?.id ?? '') !== text,
  );

  await writeManifest(characters);
  await deleteCharacterArt(text);
  reloadCharacters();

  logger.info(`Character "${text}" deleted from the Activity`);
  return { id: text };
}

/* ── Ownership (instant purchase) ─────────────────────────────────────────── */

function markCharacterOrdersMigrated(db, guildId, now) {
  db.prepare(
    `INSERT INTO store_settings (guild_id, character_orders_migrated, updated_at)
     VALUES (?, 1, ?)
     ON CONFLICT (guild_id) DO UPDATE SET
       character_orders_migrated = 1,
       updated_at = excluded.updated_at`,
  ).run(guildId, now);
}

/**
 * Buys a character outright: the effective price (base price scaled by the
 * guild's pricing model) is deducted and ownership is granted immediately.
 * Multiple members may own the same character; one member cannot buy it twice.
 */
export function purchaseCharacter({
  guildId,
  userId,
  userName = null,
  characterId,
  now: nowInput = null,
}) {
  const character = characterById(characterId);

  if (!character || character.archived) return { ok: false, reason: 'unknown' };

  settleProfile(guildId, userId);

  const db = getDb();
  const now = Number(nowInput) || Date.now();
  const key = characterItemKey(character.id);
  const price = characterPrice(guildId, character);
  const list = price;
  const percent = 0;

  db.exec('BEGIN');

  try {
    const owned = db
      .prepare(
        `SELECT 1 FROM character_owners
          WHERE guild_id = ? AND user_id = ? AND character_id = ?`,
      )
      .get(guildId, userId, character.id);

    if (owned) {
      db.exec('ROLLBACK');
      return { ok: false, reason: 'owned', character };
    }

    const balance = walletBalance(userId, db);

    if (balance < price) {
      db.exec('ROLLBACK');
      return { ok: false, reason: 'funds', balance, price, character };
    }

    if (price > 0) {
      setWalletBalance(userId, balance - price, { now, database: db });
    }

    const detail = {
      characterId: character.id,
      characterName: character.name,
      userName: userName ?? null,
      purchasedAt: now,
      instant: true,
    };

    const info = db
      .prepare(
        `INSERT INTO store_purchases
           (guild_id, user_id, item_key, price, list_price, discount, status, mode, detail,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'permanent', ?, ?, ?)`,
      )
      .run(
        guildId,
        userId,
        key,
        price,
        list,
        percent,
        CHARACTER_ORDER_FULFILLED,
        JSON.stringify(detail),
        now,
        now,
      );

    const purchaseId = Number(info.lastInsertRowid);

    db.prepare(
      `INSERT INTO character_owners (guild_id, user_id, character_id, owned_at, paid_price)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(guildId, userId, character.id, now, price);

    markCharacterOrdersMigrated(db, guildId, now);

    if (price > 0) {
      const ledgerId = recordCoinTransaction({
        guildId,
        userId,
        amount: -price,
        balanceAfter: balance - price,
        type: 'purchase',
        actorId: userId,
        detail: {
          purchaseId,
          itemKey: key,
          itemName: character.name,
          itemType: 'character',
          quantity: 1,
          unitPrice: price,
          listUnitPrice: list,
          discountPercent: percent,
          discountAmount: 0,
        },
      });

      detail.ledgerId = ledgerId;
      db.prepare('UPDATE store_purchases SET detail = ? WHERE id = ?').run(
        JSON.stringify(detail),
        purchaseId,
      );
    }

    db.exec('COMMIT');

    logger.info(
      `Character purchase: ${userId} bought ${character.id} for ${price} coins in ${guildId} (purchase ${purchaseId})`,
    );

    return {
      ok: true,
      character,
      price,
      listPrice: list,
      discountPercent: percent,
      balance: balance - price,
      purchaseId,
      ownedAt: now,
      owned: true,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error(`Could not buy character ${character.id} for ${userId}`, error);
    return { ok: false, reason: 'database', character };
  }
}

/** Admin free grant. Refuses duplicates; ownership still belongs to one member. */
export function grantCharacter({ guildId, userId, characterId, actorId = null }) {
  const character = characterById(characterId);

  if (!character) return { ok: false, reason: 'unknown' };

  const db = getDb();
  const now = Date.now();

  db.exec('BEGIN');

  try {
    const owned = db
      .prepare(
        `SELECT 1 FROM character_owners
          WHERE guild_id = ? AND user_id = ? AND character_id = ?`,
      )
      .get(guildId, userId, character.id);

    if (owned) {
      db.exec('ROLLBACK');
      return { ok: false, reason: 'owned', character };
    }

    db.prepare(
      `INSERT INTO character_owners (guild_id, user_id, character_id, owned_at, paid_price)
       VALUES (?, ?, ?, ?, 0)`,
    ).run(guildId, userId, character.id, now);

    const key = characterItemKey(character.id);
    const info = db
      .prepare(
        `INSERT INTO store_purchases
           (guild_id, user_id, item_key, price, list_price, discount, status, mode, detail,
            created_at, updated_at)
         VALUES (?, ?, ?, 0, 0, 0, ?, 'permanent', ?, ?, ?)`,
      )
      .run(
        guildId,
        userId,
        key,
        CHARACTER_ORDER_FULFILLED,
        JSON.stringify({
          characterId: character.id,
          characterName: character.name,
          grantedBy: actorId,
          grantedAt: now,
          instant: true,
        }),
        now,
        now,
      );

    markCharacterOrdersMigrated(db, guildId, now);
    db.exec('COMMIT');

    logger.info(
      `Character grant: ${userId} received ${character.id} from ${actorId ?? 'admin'} in ${guildId}`,
    );

    return {
      ok: true,
      character,
      userId,
      ownedAt: now,
      paidPrice: 0,
      purchaseId: Number(info.lastInsertRowid),
    };
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error(`Could not grant character ${character.id} to ${userId}`, error);
    return { ok: false, reason: 'database', character };
  }
}

/**
 * Admin revoke. Optionally refunds what the member paid (or, when no paid
 * amount is recorded, the character's current effective price).
 */
export function revokeCharacter({
  guildId,
  userId,
  characterId,
  refund = false,
  actorId = null,
}) {
  const id = String(characterId ?? '').trim().toLowerCase();
  const character = characterById(id);
  const db = getDb();
  const now = Date.now();

  db.exec('BEGIN');

  try {
    const row = db
      .prepare(
        `SELECT guild_id, user_id, character_id, owned_at, paid_price
           FROM character_owners
          WHERE guild_id = ? AND user_id = ? AND character_id = ?`,
      )
      .get(guildId, userId, id);

    if (!row) {
      db.exec('ROLLBACK');
      return { ok: false, reason: character ? 'not_owned' : 'unknown', character };
    }

    db.prepare(
      `DELETE FROM character_owners
        WHERE guild_id = ? AND user_id = ? AND character_id = ?`,
    ).run(guildId, userId, id);

    const recordedPaid =
      row.paid_price === null || row.paid_price === undefined
        ? null
        : Math.max(0, Math.trunc(Number(row.paid_price) || 0));
    const effective = characterPrice(guildId, character ?? { price: 0 });
    const refundAmount = refund
      ? recordedPaid === null
        ? effective
        : recordedPaid
      : 0;

    if (refundAmount > 0) {
      db.prepare(
        `INSERT INTO profiles (guild_id, user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id) DO NOTHING`,
      ).run(guildId, userId, now, now);
      addWalletCoins(userId, refundAmount, { now, database: db });

      const balance = walletBalance(userId, db);
      const name = character?.name ?? id;

      recordCoinTransaction({
        guildId,
        userId,
        amount: refundAmount,
        balanceAfter: balance,
        type: 'refund',
        actorId: actorId ?? userId,
        detail: {
          characterId: id,
          itemKey: characterItemKey(id),
          itemName: name,
          itemType: 'character',
          refund: refundAmount,
          source: 'character_revoke',
        },
      });

      repayCoinDebtInTransaction(db, guildId, userId, {
        now,
        detail: { source: 'character_revoke', characterId: id },
      });
    }

    db.exec('COMMIT');

    logger.info(
      `Character revoke: ${id} removed from ${userId} by ${actorId ?? 'admin'} in ${guildId}` +
        (refundAmount > 0 ? ` (refunded ${refundAmount})` : ''),
    );

    return {
      ok: true,
      character,
      characterId: id,
      characterName: character?.name ?? id,
      userId,
      refund: refundAmount,
      paidPrice: recordedPaid,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error(`Could not revoke character ${id} from ${userId}`, error);
    return { ok: false, reason: 'database', character };
  }
}

/* ── Character orders (manual delivery) ───────────────────────────────────── */

/**
 * Characters are not handed over at checkout. A member asks for one, the full
 * price is held out of their balance, and the character is locked so nobody
 * else can request it. A manager confirms delivery in the Store (the held coins
 * become a final purchase) or either side cancels (the full amount returns).
 * Orders live in `store_purchases` with status pending -> fulfilled | cancelled;
 * the held ledger row keeps the purchase id in `detail.ledgerId` so confirming
 * can turn it into the final `purchase` row without moving coins again.
 */

export const CHARACTER_ORDER_PENDING = 'pending';
export const CHARACTER_ORDER_FULFILLED = 'fulfilled';
export const CHARACTER_ORDER_CANCELLED = 'cancelled';

function parseOrderDetail(text) {
  if (!text) return {};

  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function mapOrder(row) {
  if (!row) return null;

  const detail = parseOrderDetail(row.detail);
  const characterId =
    detail.characterId ?? String(row.item_key ?? '').slice(CHARACTER_ITEM_PREFIX.length);

  return {
    id: Number(row.id),
    guildId: row.guild_id,
    userId: row.user_id,
    userName: detail.userName ?? null,
    characterId,
    characterName: detail.characterName ?? null,
    price: Number(row.price) || 0,
    listPrice: Number(row.list_price ?? row.price) || 0,
    discountPercent: Number(row.discount) || 0,
    status: row.status,
    ledgerId: detail.ledgerId ?? null,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    confirmedAt: detail.confirmedAt ?? null,
    confirmedBy: detail.confirmedBy ?? null,
    cancelledAt: detail.cancelledAt ?? null,
    cancelledBy: detail.cancelledBy ?? null,
    cancelledByManager: Boolean(detail.cancelledByManager),
  };
}

/** Every pending character order in the guild, oldest first. */
export function pendingCharacterOrders(guildId) {
  return getDb()
    .prepare(
      `SELECT * FROM store_purchases
        WHERE guild_id = ? AND status = ? AND item_key LIKE 'character:%'
        ORDER BY id ASC`,
    )
    .all(guildId, CHARACTER_ORDER_PENDING)
    .map(mapOrder);
}

/** Confirmed character sales in the guild, keyed by character id. */
export function characterSales(guildId) {
  const rows = getDb()
    .prepare(
      `SELECT * FROM store_purchases
        WHERE guild_id = ? AND status = ? AND item_key LIKE 'character:%'
        ORDER BY id ASC`,
    )
    .all(guildId, CHARACTER_ORDER_FULFILLED);

  const sales = new Map();

  for (const row of rows) {
    const order = mapOrder(row);
    if (order.characterId && !sales.has(order.characterId)) sales.set(order.characterId, order);
  }

  return sales;
}

/**
 * Kept for callers that still ask which characters are locked for rotation.
 * Instant ownership allows several members to own the same character, so no
 * character is permanently locked out of future shelves.
 */
export function lockedCharacterIds(guildId) {
  return new Set();
}

/**
 * Holds the price and creates a pending order. The membership/ownership check
 * runs inside the same transaction as the coin hold, so two buyers can never
 * both reserve the same character.
 */
export function requestCharacterPurchase({
  guildId,
  userId,
  userName = null,
  characterId,
  price: chargedPrice = null,
  listPrice = null,
  discountPercent = 0,
}) {
  const character = characterById(characterId);

  if (!character) return { ok: false, reason: 'unknown' };

  settleProfile(guildId, userId);

  const db = getDb();
  const now = Date.now();
  const key = characterItemKey(character.id);
  const basePrice = guildPrice(guildId, character.price);
  const price =
    chargedPrice === null
      ? basePrice
      : Math.max(0, Math.trunc(Number(chargedPrice) || 0));
  const list =
    listPrice === null ? basePrice : Math.max(0, Math.trunc(Number(listPrice) || 0));
  const percent = Math.max(0, Math.trunc(Number(discountPercent) || 0));

  db.exec('BEGIN');

  try {
    const existing = db
      .prepare(
        `SELECT * FROM store_purchases
          WHERE guild_id = ? AND item_key = ? AND status IN (?, ?)
          ORDER BY id DESC LIMIT 1`,
      )
      .get(guildId, key, CHARACTER_ORDER_PENDING, CHARACTER_ORDER_FULFILLED);

    if (existing) {
      db.exec('ROLLBACK');

      if (existing.status === CHARACTER_ORDER_PENDING) {
        return {
          ok: false,
          reason: 'reserved',
          character,
          order: mapOrder(existing),
        };
      }

      return { ok: false, reason: 'sold', character };
    }

    const balance = walletBalance(userId, db);

    if (balance < price) {
      db.exec('ROLLBACK');
      return { ok: false, reason: 'funds', balance, price, character };
    }

    if (price > 0) {
      setWalletBalance(userId, balance - price, { now, database: db });
    }

    const detail = {
      characterId: character.id,
      characterName: character.name,
      userName: userName ?? null,
      requestedAt: now,
    };

    const info = db
      .prepare(
        `INSERT INTO store_purchases
           (guild_id, user_id, item_key, price, list_price, discount, status, mode, detail,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'permanent', ?, ?, ?)`,
      )
      .run(
        guildId,
        userId,
        key,
        price,
        list,
        percent,
        CHARACTER_ORDER_PENDING,
        JSON.stringify(detail),
        now,
        now,
      );

    const purchaseId = Number(info.lastInsertRowid);

    // Mark the guild as past the one-time legacy rollback before any new order
    // can be confirmed. Otherwise a brand-new guild without a store_settings
    // row could have this confirmed sale refunded on the next restart.
    db.prepare(
      `INSERT INTO store_settings (guild_id, character_orders_migrated, updated_at)
       VALUES (?, 1, ?)
       ON CONFLICT (guild_id) DO UPDATE SET
         character_orders_migrated = 1,
         updated_at = excluded.updated_at`,
    ).run(guildId, now);

    if (price > 0) {
      const ledgerId = recordCoinTransaction({
        guildId,
        userId,
        amount: -price,
        balanceAfter: balance - price,
        type: 'purchase_hold',
        actorId: userId,
        detail: {
          purchaseId,
          itemKey: key,
          itemName: character.name,
          itemType: 'character',
          quantity: 1,
          unitPrice: price,
          listUnitPrice: list,
          discountPercent: percent,
          discountAmount: Math.max(0, list - price),
        },
      });

      detail.ledgerId = ledgerId;

      db.prepare('UPDATE store_purchases SET detail = ? WHERE id = ?').run(
        JSON.stringify(detail),
        purchaseId,
      );
    }

    db.exec('COMMIT');

    logger.info(
      `Character order: ${userId} requested ${character.id} for ${price} coins in ${guildId} (order ${purchaseId})`,
    );

    return {
      ok: true,
      character,
      order: mapOrder(
        db.prepare('SELECT * FROM store_purchases WHERE id = ?').get(purchaseId),
      ),
      price,
      listPrice: list,
      discountPercent: percent,
      balance: balance - price,
      purchaseId,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error(`Could not request character ${character.id} for ${userId}`, error);
    return { ok: false, reason: 'database', character };
  }
}

/** Manager confirms delivery: the pending order becomes owned, held coins stay spent. */
export function confirmCharacterOrder({ guildId, orderId, actorId = null }) {
  const id = Math.trunc(Number(orderId));

  if (!Number.isFinite(id) || id <= 0) return { ok: false, reason: 'unknown' };

  const db = getDb();
  const now = Date.now();

  db.exec('BEGIN');

  try {
    const row = db
      .prepare(
        `SELECT * FROM store_purchases
          WHERE id = ? AND guild_id = ? AND status = ? AND item_key LIKE 'character:%'`,
      )
      .get(id, guildId, CHARACTER_ORDER_PENDING);

    if (!row) {
      db.exec('ROLLBACK');
      return { ok: false, reason: 'unknown' };
    }

    const detail = parseOrderDetail(row.detail);
    detail.confirmedBy = actorId;
    detail.confirmedAt = now;
    detail.deliveredAt = now;

    db.prepare(
      `UPDATE store_purchases
          SET status = ?, detail = ?, updated_at = ?
        WHERE id = ? AND guild_id = ?`,
    ).run(CHARACTER_ORDER_FULFILLED, JSON.stringify(detail), now, id, guildId);

    if (detail.ledgerId) {
      db.prepare(
        `UPDATE coin_transactions
            SET type = 'purchase', detail = ?
          WHERE id = ? AND guild_id = ? AND type = 'purchase_hold'`,
      ).run(
        JSON.stringify({
          purchaseId: id,
          itemKey: row.item_key,
          itemName: detail.characterName ?? null,
          itemType: 'character',
          quantity: 1,
          unitPrice: Number(row.price) || 0,
          listUnitPrice: Number(row.list_price ?? row.price) || 0,
          discountPercent: Number(row.discount) || 0,
          discountAmount: Math.max(
            0,
            (Number(row.list_price ?? row.price) || 0) - (Number(row.price) || 0),
          ),
        }),
        Number(detail.ledgerId),
        guildId,
      );
    }

    db.exec('COMMIT');

    const order = mapOrder(
      db.prepare('SELECT * FROM store_purchases WHERE id = ?').get(id),
    );

    logger.info(
      `Character order ${id}: ${order.userId} received ${order.characterId} (confirmed by ${actorId}) in ${guildId}`,
    );

    return {
      ok: true,
      order,
      character: characterById(order.characterId),
      buyerId: order.userId,
      buyerName: order.userName,
      characterName: order.characterName ?? characterById(order.characterId)?.name ?? order.characterId,
      price: order.price,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error(`Could not confirm character order ${id}`, error);
    return { ok: false, reason: 'database' };
  }
}

/** Buyer or manager cancels a pending order; the full held amount is refunded. */
export function cancelCharacterOrder({ guildId, orderId, actorId = null, manager = false }) {
  const id = Math.trunc(Number(orderId));

  if (!Number.isFinite(id) || id <= 0) return { ok: false, reason: 'unknown' };

  const db = getDb();
  const now = Date.now();

  db.exec('BEGIN');

  try {
    const row = db
      .prepare(
        `SELECT * FROM store_purchases
          WHERE id = ? AND guild_id = ? AND status = ? AND item_key LIKE 'character:%'`,
      )
      .get(id, guildId, CHARACTER_ORDER_PENDING);

    if (!row) {
      db.exec('ROLLBACK');
      return { ok: false, reason: 'unknown' };
    }

    if (!manager && String(row.user_id) !== String(actorId ?? '')) {
      db.exec('ROLLBACK');
      return { ok: false, reason: 'permission' };
    }

    const detail = parseOrderDetail(row.detail);
    detail.cancelledBy = actorId;
    detail.cancelledAt = now;
    detail.cancelledByManager = Boolean(manager);

    db.prepare(
      `UPDATE store_purchases
          SET status = ?, detail = ?, updated_at = ?
        WHERE id = ? AND guild_id = ?`,
    ).run(CHARACTER_ORDER_CANCELLED, JSON.stringify(detail), now, id, guildId);

    const refund = Math.max(0, Number(row.price) || 0);
    const character = characterById(detail.characterId);
    const characterName = detail.characterName ?? character?.name ?? null;

    if (refund > 0) {
      addWalletCoins(row.user_id, refund, { now, database: db });

      const balance = walletBalance(row.user_id, db);

      recordCoinTransaction({
        guildId,
        userId: row.user_id,
        amount: refund,
        balanceAfter: balance,
        type: 'purchase_release',
        actorId,
        detail: {
          purchaseId: id,
          orderId: id,
          itemKey: row.item_key,
          itemName: characterName,
          itemType: 'character',
          refund,
          cancelledByManager: Boolean(manager),
        },
      });

      repayCoinDebtInTransaction(db, guildId, row.user_id, {
        now,
        detail: { source: 'character_order_cancel', purchaseId: id },
      });
    }

    db.exec('COMMIT');

    const order = mapOrder(
      db.prepare('SELECT * FROM store_purchases WHERE id = ?').get(id),
    );

    logger.info(
      `Character order ${id}: cancelled by ${actorId} (${manager ? 'manager' : 'buyer'}), refunded ${refund} to ${order.userId} in ${guildId}`,
    );

    return {
      ok: true,
      order,
      refund,
      price: refund,
      buyerId: order.userId,
      buyerName: order.userName,
      characterId: order.characterId,
      characterName,
      cancelledByManager: Boolean(manager),
    };
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error(`Could not cancel character order ${id}`, error);
    return { ok: false, reason: 'database' };
  }
}
