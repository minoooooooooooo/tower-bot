import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { config, PANEL_SECTIONS } from '../config.js';
import { buildInfo } from '../lib/build-info.js';
import { isValidTimeZone } from '../lib/dates.js';
import { createLogger } from '../lib/logger.js';
import { validateImageUrl } from '../lib/media.js';
import {
  countBirthdays,
  getGuildSettings as getBirthdaySettings,
  setGuildChannel as setBirthdayChannel,
  setGuildGif as setBirthdayGif,
  setGuildMessage as setBirthdayMessage,
  setGuildRole as setBirthdayRole,
  setGuildTimezone as setBirthdayTimezone,
} from '../services/birthday-store.js';
import {
  getEconomySettings,
  setEconomyChannel,
} from '../services/economy.js';
import {
  EARN_FIELDS,
  earnSettings,
  setEarnSetting,
} from '../services/earnings.js';
import {
  PRICE_MODEL_NAMES,
  priceModelState,
  resetPriceModels,
  setActivePriceModel,
  setPriceModelPercent,
} from '../services/price-models.js';
import {
  addProfilePoints,
  getProfile,
  setTransferEnabled,
  setTransferLimit,
  transferEnabled,
  transferLimits,
} from '../services/profile-store.js';
import {
  DEFAULT_QUIZ_END_EMBED,
  DEFAULT_QUIZ_START_EMBED,
  QUIZ_MAX_CHOICES,
  QUIZ_MAX_CHOICE_TEXT,
  QUIZ_MAX_DURATION,
  QUIZ_MAX_END_DELAY,
  QUIZ_MAX_PROMPT,
  QUIZ_MAX_QUESTIONS,
  QUIZ_MIN_DURATION,
  QUIZ_MIN_END_DELAY,
  QUIZ_SCORE_KINDS,
  createQuizQuestion,
  deleteQuizQuestion,
  getQuizQuestion,
  getQuizSettings,
  listQuizQuestions,
  moveQuizQuestion,
  saveQuizSettings,
  updateQuizQuestion,
} from '../services/quiz-store.js';
import { quizChannelProblem, quizRoleProblem, setupQuizRole } from '../services/quiz.js';
import { rotationEligibleItems } from '../services/store-shelf.js';
import {
  applyDiscount,
  activeShelf,
  clearRotationOverride,
  ensureDefaultRotations,
  getRotationSettings,
  listRotationOverrides,
  pickShelf,
  rotationPeriod,
  ROTATION_TYPES,
  saveRotationSettings,
  setRotationOverride,
  shelfDiscount,
} from '../services/store-rotation.js';
import {
  BACKGROUNDS,
  MAX_WALLPAPER_BYTES,
  WallpaperError,
  backgroundArtUrl,
  backgroundById,
} from '../services/profile-backgrounds.js';
import {
  createBackground,
  deleteBackground,
  updateBackground,
} from '../services/background-admin.js';
import {
  CHARACTERS,
  archiveCharacter,
  characterArtUrl,
  characterOwnerCounts,
  characterPrice,
  characterRarity,
  createCharacter,
  deleteCharacter,
  restoreCharacter,
  updateCharacter,
} from '../services/character-store.js';
import {
  clearStoreOverride,
  designItemKey,
  setStoreOverride,
  storeCatalog,
} from '../services/store.js';
import {
  clearRoomRentalOverride,
  setRoomRentalOverride,
} from '../services/store-catalog.js';
import {
  closeTicketChannel,
  reopenTicketChannel,
  saveTicketTranscript,
} from '../services/ticket.js';
import {
  deleteTicketType,
  getTicketByChannel,
  getTicketSettings,
  getTicketType,
  listTicketTypes,
  openTicketCount,
  recentTickets,
  ticketCounts,
  ticketsAfter,
  updateTicketSettings,
  upsertTicketType,
} from '../services/ticket-store.js';
import {
  MODES as WELCOME_MODES,
  getWelcomeGifs,
  getWelcomeSettings,
  setWelcomeGif,
  updateWelcomeSettings,
} from '../services/welcome-store.js';
import { STYLES as WELCOME_STYLES } from '../services/welcome-styles.js';

const logger = createLogger('panel');

const SESSION_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const MAX_BODY = 128 * 1024;
const MAX_IMAGE_BODY = 16 * 1024 * 1024;
const MAX_CHARACTER_PRICE = 100_000;
const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const TRANSFER_FIELDS = ['weeklyCap', 'receiveCap', 'minAgeDays', 'alertThreshold'];
const WELCOME_STYLE_KEYS = new Set(WELCOME_STYLES.map((style) => style.key));
const MAX_BIRTHDAY_MESSAGE = 1000;
const TICKET_TYPE_FIELDS = [
  'label',
  'emoji',
  'panelKey',
  'categoryId',
  'closedCategoryId',
  'supportRoleIds',
  'pingRoleIds',
  'logChannelId',
  'welcomeMessage',
  'nameTemplate',
  'maxOpen',
  'numberStart',
  'color',
  'closeAction',
  'position',
  'buttonLabel',
  'buttonStyle',
];

/** Active sessions: token -> { expiresAt, all, tabs }. Restarting the bot signs everyone out. */
const sessions = new Map();
const loginAttempts = new Map();

function now() {
  return Date.now();
}

export function panelConfigured() {
  return Boolean(
    config.activity.panelPassword ||
      Object.values(config.activity.panelSectionPasswords ?? {}).some(Boolean),
  );
}

/* ── Small HTTP helpers ───────────────────────────────────────────────────── */

function panelHeaders(extra = {}) {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  };
}

function sendJson(res, status, payload, extra = {}) {
  const headers = panelHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    ...extra,
  });
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function parseCookies(header) {
  const out = {};

  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;

    const key = part.slice(0, index).trim();
    if (!key) continue;

    const raw = part.slice(index + 1).trim();

    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }

  return out;
}

function sessionToken(req) {
  return parseCookies(req.headers.cookie).panel_session ?? null;
}

function activeSession(req) {
  const token = sessionToken(req);

  if (!token) return null;

  const session = sessions.get(token);

  if (!session || session.expiresAt <= now()) {
    sessions.delete(token);
    return null;
  }

  session.expiresAt = now() + SESSION_MS;
  return session;
}

function canAccessSection(session, section) {
  if (!session) return false;
  return Boolean(session.all) || session.tabs.includes(section);
}

function cookieHeader(req, token, maxAgeSeconds) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `panel_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`;
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;

      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }

      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) return resolve({});

      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(Object.assign(new Error('bad json'), { status: 400 }));
      }
    });

    req.on('error', reject);
  });
}

function hashPassword(value) {
  return createHash('sha256').update(String(value ?? '')).digest();
}

function passwordHashMatches(suppliedHash, expected) {
  if (!expected) return false;

  return timingSafeEqual(suppliedHash, hashPassword(expected));
}

/**
 * Returns the access granted by a password, or null when it matches nothing.
 * The master password (PANEL_PASSWORD) opens every section; each
 * PANEL_PASSWORD_<SECTION> opens only its own section. The same value set on
 * several section variables opens all of those sections.
 */
function matchPassword(input) {
  const suppliedHash = hashPassword(input);
  const tabs = [];
  let all = false;

  if (passwordHashMatches(suppliedHash, config.activity.panelPassword)) all = true;

  for (const [section, password] of Object.entries(config.activity.panelSectionPasswords ?? {})) {
    if (passwordHashMatches(suppliedHash, password) && !tabs.includes(section)) {
      tabs.push(section);
    }
  }

  if (all) return { all: true, tabs: [...PANEL_SECTIONS] };
  if (tabs.length > 0) return { all: false, tabs };
  return null;
}

function clientIp(req) {
  return (
    String(req.headers['cf-connecting-ip'] ?? '').trim() ||
    String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() ||
    req.socket?.remoteAddress ||
    'unknown'
  );
}

function loginBlocked(ip) {
  const entry = loginAttempts.get(ip);

  if (!entry) return false;

  if (entry.resetAt <= now()) {
    loginAttempts.delete(ip);
    return false;
  }

  return entry.count >= LOGIN_MAX_ATTEMPTS;
}

function recordLoginFailure(ip) {
  const entry = loginAttempts.get(ip);

  if (!entry || entry.resetAt <= now()) {
    loginAttempts.set(ip, { count: 1, resetAt: now() + LOGIN_WINDOW_MS });
    return;
  }

  entry.count += 1;
}

/* ── Domain helpers ───────────────────────────────────────────────────────── */

function resolveGuild(client) {
  const cached = config.guildId ? client?.guilds?.cache?.get(config.guildId) : null;
  return cached ?? client?.guilds?.cache?.first?.() ?? null;
}

function textChannels(guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.isTextBased?.() && !channel.isDMBased?.())
    .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
    .map((channel) => ({
      id: channel.id,
      name: channel.name,
      category: channel.parent?.name ?? null,
    }));
}

function categories(guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.type === 4)
    .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
    .map((channel) => ({ id: channel.id, name: channel.name }));
}

function roles(guild) {
  return [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && !role.managed)
    .sort((a, b) => b.position - a.position)
    .map((role) => ({ id: role.id, name: role.name }));
}

function channelExists(guild, id) {
  if (!id) return false;
  const channel = guild.channels.cache.get(String(id));
  return Boolean(channel?.isTextBased?.() && !channel.isDMBased?.());
}

function cleanChannelId(guild, value) {
  if (value === null || value === undefined || value === '') return null;
  const id = String(value).trim();
  return channelExists(guild, id) ? id : undefined;
}

function cleanIdList(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,]+/);
  return list.map((entry) => String(entry).trim()).filter((entry) => /^\d{5,25}$/.test(entry));
}

function cleanColor(value) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(text)) return undefined;
  return Number.parseInt(text, 16);
}

function storeItemView(item) {
  return {
    key: item.key,
    name: item.name,
    type: item.type,
    summary: item.summary ?? '',
    price: item.price,
    listPrice: item.listPrice,
    defaultPrice: item.defaultPrice,
    priceOverridden: Boolean(item.priceOverridden),
    enabled: item.enabled,
    enabledOverridden: Boolean(item.enabledOverridden),
    overridden: Boolean(item.overridden),
    stackable: Boolean(item.stackable),
    rentable: Boolean(item.rentable),
    rentDays: item.rentDays ?? null,
    rentHours: item.type === 'room' ? (item.rentHours ?? null) : null,
    rentPrice: item.rentPrice ?? null,
    rentPriceOverridden: Boolean(item.rentPriceOverridden),
    limit: item.limit ?? 0,
    featured: Boolean(item.featured),
    featuredOverridden: Boolean(item.featuredOverridden),
    hoursOverridden: Boolean(item.hoursOverridden),
    channelsOverridden: Boolean(item.channelsOverridden),
    channels: Array.isArray(item.channels)
      ? item.channels.map((entry) => ({ channelId: entry.channelId, roleId: entry.roleId ?? null }))
      : null,
  };
}

function imageSignatureMatches(buffer, contentType) {
  if (!buffer || buffer.length < 4) return false;

  if (contentType === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }

  if (contentType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (contentType === 'image/gif') {
    const header = buffer.toString('ascii', 0, 6);
    return header === 'GIF87a' || header === 'GIF89a';
  }

  if (contentType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
    );
  }

  return false;
}

function parsePanelImage(raw, name, defaultName = 'image.jpg') {
  const text = String(raw ?? '').trim();

  if (!text) return { error: null, attachment: null };

  const match = /^data:([^;,]+);base64,(.+)$/is.exec(text);

  if (!match) {
    return { error: { reason: 'image', message: 'ما قدرنا نقرأ الصورة.' } };
  }

  const contentType = match[1].toLowerCase();

  if (!IMAGE_MIME_TYPES.has(contentType)) {
    return {
      error: { reason: 'image', message: 'استخدم صورة PNG أو JPEG أو WebP أو GIF.' },
    };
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

  if (buffer.length > MAX_WALLPAPER_BYTES) {
    const limit = Math.round(MAX_WALLPAPER_BYTES / (1024 * 1024));
    return {
      error: {
        reason: 'size',
        message: `حجم الصورة ${Math.ceil(buffer.length / 1024)} كيلوبايت، والحد ${limit} ميجابايت.`,
      },
    };
  }

  if (!imageSignatureMatches(buffer, contentType)) {
    return { error: { reason: 'image', message: 'صيغة الصورة ما تطابق الملف.' } };
  }

  return {
    error: null,
    attachment: {
      buffer,
      size: buffer.length,
      contentType,
      name: String(name ?? defaultName).slice(0, 100),
    },
  };
}

function characterPanelView(guildId, character, counts = null) {
  const ownerCounts = counts ?? characterOwnerCounts(guildId);
  const id = String(character?.id ?? '').trim().toLowerCase();

  return {
    id,
    name: character?.name ?? '',
    series: character?.series ?? null,
    rarity: character?.rarity ?? null,
    effectiveRarity: characterRarity(character),
    price: Number(character?.price) || 0,
    basePrice: Number(character?.price) || 0,
    effectivePrice: characterPrice(guildId, character),
    archived: Boolean(character?.archived),
    archivedAt: character?.archivedAt ?? null,
    art: characterArtUrl(id),
    owners: ownerCounts.get(id) ?? 0,
  };
}

function characterPanelViews(guildId) {
  const counts = characterOwnerCounts(guildId);
  return CHARACTERS.map((character) => characterPanelView(guildId, character, counts));
}

function backgroundPanelViews(guildId) {
  const catalog = new Map(storeCatalog(guildId).map((item) => [item.key, item]));

  return BACKGROUNDS.map((background) => {
    const key = designItemKey(background.id);
    const item = catalog.get(key) ?? null;
    const basePrice = Number(background.price) || 0;
    const editable = background.id !== 'default' && background.id !== 'custom';

    return {
      id: background.id,
      name: background.name,
      level: background.level,
      basePrice,
      price: item ? item.price : basePrice,
      effectivePrice: item ? item.price : basePrice,
      listPrice: item ? item.listPrice : basePrice,
      art: backgroundArtUrl(background.id),
      editable,
      storeKey: key,
      hasStoreItem: Boolean(item),
      enabled: item ? Boolean(item.enabled) : true,
      priceOverridden: Boolean(item?.priceOverridden),
      enabledOverridden: Boolean(item?.enabledOverridden),
    };
  });
}

function shelfView(guildId) {
  const shelf = activeShelf(guildId);

  if (!shelf) return null;

  const eligible = new Map(rotationEligibleItems(guildId).map((item) => [item.key, item]));
  const items = [];
  const seen = new Set();

  const push = (key, discount, forced) => {
    const item = eligible.get(key);
    const percent = Math.min(90, Math.max(0, Math.trunc(Number(discount) || 0)));
    const price = item ? Number(item.price) || 0 : 0;

    items.push({
      key,
      name: item?.name ?? key,
      type: item?.type ?? null,
      price,
      discount: percent,
      finalPrice: price > 0 ? applyDiscount(price, percent) : price,
      forced,
    });
    seen.add(key);
  };

  // Picked shelf items first, with any override discount already applied.
  for (const entry of shelf.items ?? []) {
    push(entry.key, shelfDiscount(shelf, entry.key), Boolean(shelf.forced?.has?.(entry.key)));
  }

  // Forced overrides that are not in the pick are extra slots on the shelf.
  for (const [key, override] of shelf.overrides ?? []) {
    if (seen.has(key) || !eligible.has(key)) continue;
    if (!override?.forced) continue;
    push(key, override.discount ?? 0, true);
  }

  return {
    periodStart: shelf.periodStart,
    end: shelf.end,
    mode: shelf.mode,
    key: shelf.key,
    name: shelf.name,
    hideRest: shelf.hideRest,
    relaxed: shelf.relaxed,
    items,
  };
}

function overrideView(guildId) {
  const period = rotationPeriod(guildId);
  const eligible = new Map(rotationEligibleItems(guildId).map((item) => [item.key, item]));

  return listRotationOverrides(guildId, period.start).map((entry) => {
    const item = eligible.get(entry.itemKey);
    return {
      key: entry.itemKey,
      name: item?.name ?? entry.itemKey,
      type: item?.type ?? null,
      discount: entry.discount,
      forced: entry.forced,
    };
  });
}

function memberSummary(member) {
  return {
    id: member.id,
    displayName: member.displayName ?? member.user?.globalName ?? member.user?.username ?? member.id,
    username: member.user?.username ?? '',
    avatar: member.displayAvatarURL?.({ size: 64 }) ?? null,
  };
}

async function findMember(guild, userId) {
  const id = String(userId ?? '').trim();
  if (!/^\d{15,25}$/.test(id)) return null;

  return guild.members.cache.get(id) ?? (await guild.members.fetch(id).catch(() => null));
}

function memberView(guild, member) {
  const profile = getProfile(guild.id, member.id);
  return {
    ...memberSummary(member),
    profile,
  };
}

function ticketView(guild, ticket) {
  const channel = ticket.channelId ? guild.channels.cache.get(ticket.channelId) : null;
  return {
    ...ticket,
    channelName: channel?.name ?? null,
    channelExists: Boolean(channel),
    type: getTicketType(guild.id, ticket.typeKey),
  };
}

/* ── Endpoint handlers ────────────────────────────────────────────────────── */

async function handleLogin(req, res) {
  if (!panelConfigured()) {
    sendJson(res, 503, { ok: false, reason: 'not_configured' });
    return;
  }

  const ip = clientIp(req);

  if (loginBlocked(ip)) {
    sendJson(res, 429, { ok: false, reason: 'rate_limited' });
    return;
  }

  const body = await readBody(req);
  const supplied = String(body.password ?? '');
  const access = matchPassword(supplied);

  if (!access) {
    recordLoginFailure(ip);
    sendJson(res, 401, { ok: false, reason: 'password' });
    return;
  }

  loginAttempts.delete(ip);

  for (const [tokenKey, session] of sessions) {
    if (session.expiresAt <= now()) sessions.delete(tokenKey);
  }

  const token = randomBytes(32).toString('hex');
  sessions.set(token, {
    expiresAt: now() + SESSION_MS,
    all: access.all,
    tabs: access.tabs,
  });

  sendJson(
    res,
    200,
    { ok: true, all: access.all, tabs: access.tabs },
    { 'Set-Cookie': cookieHeader(req, token, SESSION_MS / 1000) },
  );
}

function handleSession(req, res) {
  const configured = panelConfigured();
  const session = configured ? activeSession(req) : null;

  sendJson(res, 200, {
    ok: true,
    configured,
    authenticated: Boolean(session),
    all: Boolean(session?.all),
    tabs: session?.tabs ?? [],
  });
}

function handleLogout(req, res) {
  const token = sessionToken(req);
  if (token) sessions.delete(token);
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(req, '', 0) });
}

async function handleOverview(client, res, session) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const payload = {
    ok: true,
    guild: {
      id: guild.id,
      name: guild.name,
      icon: guild.iconURL?.({ size: 128 }) ?? null,
      memberCount: guild.memberCount ?? guild.members?.cache?.size ?? 0,
    },
    build: buildInfo(),
    uptimeSeconds: Math.round(process.uptime()),
  };

  // Scoped sessions only see their own tab; the overview statistics (ticket
  // counts, rotation status) stay master-only.
  if (!session?.all) {
    sendJson(res, 200, { ...payload, restricted: true, tabs: session?.tabs ?? [] });
    return;
  }

  const ticketTypes = listTicketTypes(guild.id);
  const settings = getRotationSettings(guild.id);

  sendJson(res, 200, {
    ...payload,
    tickets: ticketCounts(guild.id),
    ticketsOpen: openTicketCount(guild.id),
    ticketTypes: ticketTypes.length,
    rotation: {
      enabled: settings.enabled,
      mode: settings.mode,
      period: rotationPeriod(guild.id),
    },
    channels: textChannels(guild),
    categories: categories(guild),
    roles: roles(guild),
  });
}

function readPanelPrice(value, max = MAX_CHARACTER_PRICE) {
  if (value === undefined || value === null || value === '') return { provided: false, invalid: false };

  const number = Math.trunc(Number(value));

  if (!Number.isFinite(number) || number < 0 || number > max) {
    return { provided: true, invalid: true };
  }

  return { provided: true, invalid: false, value: number };
}

function readPanelLevel(value) {
  if (value === undefined || value === null || value === '') return { provided: false, invalid: false };

  const number = Math.trunc(Number(value));

  if (!Number.isFinite(number) || number < 1 || number > 999) {
    return { provided: true, invalid: true };
  }

  return { provided: true, invalid: false, value: number };
}

function handleCharactersGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  sendJson(res, 200, {
    ok: true,
    characters: characterPanelViews(guild.id),
    model: { ...priceModelState(guild.id), names: PRICE_MODEL_NAMES },
  });
}

async function handleCharacterSave(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req, MAX_IMAGE_BODY);
  const action = String(body.action ?? '').trim().toLowerCase() || (body.id ? 'update' : 'create');
  const id = String(body.id ?? '').trim().toLowerCase();
  const hasSeries = Object.prototype.hasOwnProperty.call(body, 'series');
  const hasRarity = Object.prototype.hasOwnProperty.call(body, 'rarity');
  const priceField = readPanelPrice(body.price);
  const imageRaw = body.image;
  const parsed = imageRaw
    ? parsePanelImage(imageRaw, body.imageName, 'character.jpg')
    : { error: null, attachment: null };

  if (parsed.error) return sendJson(res, 400, { ok: false, ...parsed.error });

  if (priceField.invalid) {
    return sendJson(res, 400, {
      ok: false,
      reason: 'price',
      message: `السعر لازم يكون بين 0 و ${MAX_CHARACTER_PRICE}.`,
    });
  }

  try {
    if (action === 'create') {
      if (!String(body.name ?? '').trim()) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'name',
          message: 'عط الشخصية اسم من 1 إلى 40 حرف.',
        });
      }

      if (!parsed.attachment) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'image',
          message: 'أرفق صورة للشخصية.',
        });
      }

      const created = await createCharacter({
        name: body.name,
        price: priceField.provided ? priceField.value : 100,
        series: hasSeries ? body.series : null,
        rarity: hasRarity ? body.rarity : null,
        image: parsed.attachment.buffer,
      });

      return sendJson(res, 200, {
        ok: true,
        character: characterPanelView(guild.id, created),
        characters: characterPanelViews(guild.id),
        animated: created.animated ?? null,
        animationWarning: created.animationWarning ?? null,
      });
    }

    if (action === 'update') {
      if (!id) return sendJson(res, 400, { ok: false, reason: 'id' });

      const updated = await updateCharacter(id, {
        name: body.name === undefined || body.name === null ? undefined : String(body.name),
        price: priceField.provided ? priceField.value : undefined,
        series: hasSeries ? body.series : undefined,
        rarity: hasRarity ? body.rarity : undefined,
        image: parsed.attachment?.buffer ?? null,
      });

      return sendJson(res, 200, {
        ok: true,
        character: characterPanelView(guild.id, updated),
        characters: characterPanelViews(guild.id),
        animated: updated.animated ?? null,
        animationWarning: updated.animationWarning ?? null,
      });
    }

    if (action === 'archive') {
      if (!id) return sendJson(res, 400, { ok: false, reason: 'id' });
      const archived = await archiveCharacter(id);
      return sendJson(res, 200, {
        ok: true,
        character: characterPanelView(guild.id, archived),
        characters: characterPanelViews(guild.id),
      });
    }

    if (action === 'restore') {
      if (!id) return sendJson(res, 400, { ok: false, reason: 'id' });
      const restored = await restoreCharacter(id);
      return sendJson(res, 200, {
        ok: true,
        character: characterPanelView(guild.id, restored),
        characters: characterPanelViews(guild.id),
      });
    }

    if (action === 'delete') {
      if (!id) return sendJson(res, 400, { ok: false, reason: 'id' });
      const deleted = await deleteCharacter(id);
      return sendJson(res, 200, {
        ok: true,
        ...deleted,
        characters: characterPanelViews(guild.id),
      });
    }

    return sendJson(res, 400, { ok: false, reason: 'action' });
  } catch (error) {
    if (error instanceof WallpaperError) {
      return sendJson(res, 400, { ok: false, reason: error.code, message: error.message });
    }

    logger.warn(`Character panel action ${action} failed: ${error?.message ?? error}`);
    return sendJson(res, 500, {
      ok: false,
      reason: 'server',
      message: 'ما انحفظت الشخصية. جرّب مرة ثانية.',
    });
  }
}

function handleBackgroundsGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  sendJson(res, 200, {
    ok: true,
    backgrounds: backgroundPanelViews(guild.id),
    model: { ...priceModelState(guild.id), names: PRICE_MODEL_NAMES },
  });
}

async function handleBackgroundSave(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req, MAX_IMAGE_BODY);
  const action = String(body.action ?? '').trim().toLowerCase() || (body.id ? 'update' : 'create');
  const id = String(body.id ?? '').trim().toLowerCase();
  const priceField = readPanelPrice(body.price);
  const levelField = readPanelLevel(body.level);
  const imageRaw = body.image;
  const parsed = imageRaw
    ? parsePanelImage(imageRaw, body.imageName, 'background.jpg')
    : { error: null, attachment: null };

  if (parsed.error) return sendJson(res, 400, { ok: false, ...parsed.error });

  if (priceField.invalid) {
    return sendJson(res, 400, {
      ok: false,
      reason: 'price',
      message: `السعر لازم يكون بين 0 و ${MAX_CHARACTER_PRICE}.`,
    });
  }

  if (levelField.invalid) {
    return sendJson(res, 400, {
      ok: false,
      reason: 'level',
      message: 'المستوى لازم يكون بين 1 و 999.',
    });
  }

  const views = () => backgroundPanelViews(guild.id);
  const viewOf = (backgroundId) =>
    views().find((background) => background.id === backgroundId) ?? null;

  try {
    if (action === 'create') {
      if (!String(body.name ?? '').trim()) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'name',
          message: 'عط الخلفية اسم من 1 إلى 40 حرف.',
        });
      }

      if (!parsed.attachment) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'image',
          message: 'أرفق صورة للخلفية.',
        });
      }

      const created = await createBackground({
        name: body.name,
        price: priceField.provided ? priceField.value : 100,
        level: levelField.provided ? levelField.value : 1,
        image: parsed.attachment.buffer,
      });

      return sendJson(res, 200, {
        ok: true,
        background: viewOf(created.id),
        backgrounds: views(),
      });
    }

    if (action === 'update') {
      if (!id) return sendJson(res, 400, { ok: false, reason: 'id' });

      const updated = await updateBackground(id, {
        name: body.name === undefined || body.name === null ? undefined : String(body.name),
        price: priceField.provided ? priceField.value : undefined,
        level: levelField.provided ? levelField.value : undefined,
        image: parsed.attachment?.buffer ?? null,
      });

      if (priceField.provided) clearStoreOverride(guild.id, designItemKey(updated.id));

      return sendJson(res, 200, {
        ok: true,
        background: viewOf(updated.id),
        backgrounds: views(),
      });
    }

    if (action === 'delete') {
      if (!id) return sendJson(res, 400, { ok: false, reason: 'id' });
      const deleted = await deleteBackground(id);
      clearStoreOverride(guild.id, designItemKey(id));
      return sendJson(res, 200, { ok: true, ...deleted, backgrounds: views() });
    }

    if (action === 'toggle' || action === 'enable' || action === 'disable') {
      if (!id) return sendJson(res, 400, { ok: false, reason: 'id' });

      const key = designItemKey(id);
      const item = storeCatalog(guild.id).find((entry) => entry.key === key);

      if (!item) return sendJson(res, 404, { ok: false, reason: 'item' });

      if (body.enabled === null && action === 'toggle') {
        clearStoreOverride(guild.id, key);
      } else {
        const enabled =
          action === 'enable'
            ? true
            : action === 'disable'
              ? false
              : body.enabled === undefined
                ? !item.enabled
                : Boolean(body.enabled);

        setStoreOverride(guild.id, key, { enabled });
      }

      return sendJson(res, 200, { ok: true, background: viewOf(id), backgrounds: views() });
    }

    return sendJson(res, 400, { ok: false, reason: 'action' });
  } catch (error) {
    if (error instanceof WallpaperError) {
      return sendJson(res, 400, { ok: false, reason: error.code, message: error.message });
    }

    logger.warn(`Background panel action ${action} failed: ${error?.message ?? error}`);
    return sendJson(res, 500, {
      ok: false,
      reason: 'server',
      message: 'ما انحفظت الخلفية. جرّب مرة ثانية.',
    });
  }
}

function handleStoreGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  sendJson(res, 200, {
    ok: true,
    items: storeCatalog(guild.id).map(storeItemView),
    characters: characterPanelViews(guild.id),
    backgrounds: backgroundPanelViews(guild.id),
    model: { ...priceModelState(guild.id), names: PRICE_MODEL_NAMES },
    channels: textChannels(guild),
    roles: roles(guild),
  });
}

async function handleStoreItem(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const key = String(body.key ?? '').trim();
  const item = storeCatalog(guild.id).find((entry) => entry.key === key);

  if (!item) return sendJson(res, 404, { ok: false, reason: 'item' });

  const patch = {};

  if ('price' in body) {
    if (body.price === null || body.price === '') patch.price = null;
    else {
      const price = Math.trunc(Number(body.price));
      if (!Number.isFinite(price) || price < 0 || price > 1_000_000) {
        return sendJson(res, 400, { ok: false, reason: 'price' });
      }
      patch.price = price;
    }
  }

  if ('rentPrice' in body) {
    if (body.rentPrice === null || body.rentPrice === '') patch.rentPrice = null;
    else {
      const rentPrice = Math.trunc(Number(body.rentPrice));
      if (!Number.isFinite(rentPrice) || rentPrice < 0 || rentPrice > 1_000_000) {
        return sendJson(res, 400, { ok: false, reason: 'rentPrice' });
      }
      patch.rentPrice = rentPrice;
    }
  }

  if ('enabled' in body) {
    patch.enabled = body.enabled === null || body.enabled === undefined ? null : Boolean(body.enabled);
  }

  const cleared = Object.values(patch).every((value) => value === null);

  if (cleared) {
    clearStoreOverride(guild.id, key);
  } else {
    setStoreOverride(guild.id, key, patch);
  }

  if (item.type === 'room') {
    const roomPatch = {};

    if ('hours' in body) {
      if (body.hours === null || body.hours === '') roomPatch.hours = null;
      else {
        const hours = Math.trunc(Number(body.hours));
        if (!Number.isFinite(hours) || hours < 1 || hours > 720) {
          return sendJson(res, 400, { ok: false, reason: 'hours' });
        }
        roomPatch.hours = hours;
      }
    }

    if ('featured' in body) {
      roomPatch.featured = body.featured === null || body.featured === undefined ? null : Boolean(body.featured);
    }

    if ('channels' in body) {
      if (body.channels === null || body.channels === undefined || body.channels === '') {
        roomPatch.channels = null;
      } else {
        const raw = Array.isArray(body.channels)
          ? body.channels
          : String(body.channels).split(/[\s,]+/);
        const ids = [...new Set(raw.map((entry) => String(entry).trim()).filter(Boolean))];

        if (!ids.length || ids.length > 5 || ids.some((id) => !channelExists(guild, id))) {
          return sendJson(res, 400, { ok: false, reason: 'channels' });
        }

        const previous = new Map(
          (Array.isArray(item.channels) ? item.channels : []).map((entry) => [
            String(entry.channelId),
            entry.roleId ?? null,
          ]),
        );

        roomPatch.channels = ids.map((channelId) => ({
          channelId,
          roleId: previous.get(channelId) ?? null,
        }));
      }
    }

    const roomKeys = Object.keys(roomPatch);

    if (roomKeys.length) {
      const roomCleared = roomKeys.every((field) => roomPatch[field] === null);

      if (roomCleared) {
        clearRoomRentalOverride(guild.id, key);
      } else {
        setRoomRentalOverride(guild.id, key, roomPatch);
      }
    }
  }

  const updated = storeCatalog(guild.id).find((entry) => entry.key === key);
  sendJson(res, 200, { ok: true, item: storeItemView(updated) });
}

async function handlePriceModel(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);

  if (body.reset) {
    const state = resetPriceModels(guild.id);
    return sendJson(res, 200, { ok: true, model: { ...state, names: PRICE_MODEL_NAMES } });
  }

  if (body.active !== undefined) {
    const result = setActivePriceModel(guild.id, body.active);
    if (!result.ok) return sendJson(res, 400, result);
    return sendJson(res, 200, { ok: true, model: { ...result.state, names: PRICE_MODEL_NAMES } });
  }

  if (body.number !== undefined && body.percent !== undefined) {
    const result = setPriceModelPercent(guild.id, body.number, body.percent);
    if (!result.ok) return sendJson(res, 400, result);
    return sendJson(res, 200, { ok: true, model: { ...result.state, names: PRICE_MODEL_NAMES } });
  }

  sendJson(res, 400, { ok: false, reason: 'fields' });
}

function handleRotationGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  ensureDefaultRotations(guild.id);

  const settings = getRotationSettings(guild.id);

  sendJson(res, 200, {
    ok: true,
    settings,
    shelf: shelfView(guild.id),
    overrides: overrideView(guild.id),
    eligible: rotationEligibleItems(guild.id).map((item) => ({
      key: item.key,
      name: item.name,
      type: item.type,
      price: item.price,
    })),
    types: ROTATION_TYPES,
  });
}

async function handleRotationSave(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const patch = {};

  for (const key of ['enabled', 'mode', 'slots', 'characterSlots', 'discounted', 'minDiscount', 'maxDiscount', 'hideRest']) {
    if (key in body) patch[key] = body[key];
  }

  if ('categories' in body) {
    patch.categories = Array.isArray(body.categories) ? body.categories : [];
  }

  try {
    const settings = saveRotationSettings(guild.id, patch);
    sendJson(res, 200, { ok: true, settings, shelf: shelfView(guild.id) });
  } catch (error) {
    sendJson(res, 400, { ok: false, reason: 'settings', message: error.message });
  }
}

function handleRotationPick(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  ensureDefaultRotations(guild.id);

  const result = pickShelf(guild.id, {
    eligible: rotationEligibleItems(guild.id),
    force: true,
  });

  sendJson(res, 200, {
    ok: true,
    changed: result.changed,
    shelf: shelfView(guild.id),
    overrides: overrideView(guild.id),
  });
}

async function handleRotationOverride(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const key = String(body.key ?? '').trim();
  const eligible = rotationEligibleItems(guild.id);

  if (!eligible.some((item) => item.key === key)) {
    return sendJson(res, 404, { ok: false, reason: 'item' });
  }

  let discount = null;

  if (body.discount !== undefined && body.discount !== null && body.discount !== '') {
    discount = Math.trunc(Number(body.discount));
    if (!Number.isInteger(discount) || discount < 0 || discount > 90) {
      return sendJson(res, 400, { ok: false, reason: 'discount' });
    }
  }

  setRotationOverride(guild.id, key, { discount, forced: true });

  sendJson(res, 200, { ok: true, overrides: overrideView(guild.id), shelf: shelfView(guild.id) });
}

async function handleRotationOverrideClear(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const removed = clearRotationOverride(guild.id, String(body.key ?? '').trim());

  if (!removed) return sendJson(res, 404, { ok: false, reason: 'item' });

  sendJson(res, 200, { ok: true, overrides: overrideView(guild.id), shelf: shelfView(guild.id) });
}

function handleEconomyGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const settings = getEconomySettings(guild.id);

  sendJson(res, 200, {
    ok: true,
    channels: {
      logChannelId: settings.logChannelId,
      reportChannelId: settings.reportChannelId,
      lastReportMonth: settings.lastReportMonth,
    },
    earn: earnSettings(guild.id),
    earnFields: Object.fromEntries(
      Object.entries(EARN_FIELDS).map(([key, field]) => [key, { label: field.label, min: field.min, max: field.max }]),
    ),
    transfer: {
      enabled: transferEnabled(guild.id),
      limits: transferLimits(guild.id),
    },
    channelsList: textChannels(guild),
  });
}

async function handleEconomyChannel(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const kind = body.kind === 'report' ? 'report' : 'log';
  const channelId = cleanChannelId(guild, body.channelId);

  if (channelId === undefined) return sendJson(res, 400, { ok: false, reason: 'channel' });

  const settings = setEconomyChannel(guild.id, kind, channelId);
  sendJson(res, 200, {
    ok: true,
    channels: {
      logChannelId: settings.logChannelId,
      reportChannelId: settings.reportChannelId,
      lastReportMonth: settings.lastReportMonth,
    },
  });
}

async function handleEconomyEarn(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const key = String(body.key ?? '').trim();

  if (key !== 'enabled' && !(key in EARN_FIELDS)) {
    return sendJson(res, 400, { ok: false, reason: 'field' });
  }

  const result = setEarnSetting(guild.id, key, body.value);

  if (!result.ok) return sendJson(res, 400, result);

  sendJson(res, 200, { ok: true, earn: result.settings });
}

async function handleEconomyTransfer(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);

  if ('enabled' in body) {
    setTransferEnabled(guild.id, Boolean(body.enabled));
  }

  if (body.field !== undefined && body.value !== undefined) {
    const field = String(body.field);

    if (!TRANSFER_FIELDS.includes(field)) {
      return sendJson(res, 400, { ok: false, reason: 'field' });
    }

    const value = Math.trunc(Number(body.value));

    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
      return sendJson(res, 400, { ok: false, reason: 'value' });
    }

    setTransferLimit(guild.id, field, value);
  }

  sendJson(res, 200, {
    ok: true,
    transfer: {
      enabled: transferEnabled(guild.id),
      limits: transferLimits(guild.id),
    },
  });
}

/* ── Welcome & birthdays ──────────────────────────────────────────────────── */

function cleanGifInput(value) {
  if (value === null || value === undefined) return { ok: true, value: null };

  const raw = String(value).trim();

  if (!raw) return { ok: true, value: null };

  const problem = validateImageUrl(raw, 'GIF');

  return problem ? { ok: false, message: problem } : { ok: true, value: raw };
}

function handleWelcomeGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const settings = getWelcomeSettings(guild.id);
  const styles = WELCOME_STYLES.map((style) => ({ key: style.key, name: style.name }));
  const validKeys = styles.map((style) => style.key);
  const selected = Array.isArray(settings.enabled)
    ? settings.enabled.filter((key) => validKeys.includes(key))
    : [];

  sendJson(res, 200, {
    ok: true,
    settings: {
      ...settings,
      enabled: selected.length > 0 ? selected : validKeys,
    },
    modes: WELCOME_MODES,
    styles,
    gifs: getWelcomeGifs(guild.id),
    channelsList: textChannels(guild),
  });
}

async function handleWelcomeSave(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const patch = {};

  for (const field of ['channelId', 'rulesChannelId', 'generalChannelId']) {
    if (!(field in body)) continue;

    const id = cleanChannelId(guild, body[field]);

    if (id === undefined) return sendJson(res, 400, { ok: false, reason: 'channel', field });

    patch[field] = id;
  }

  if ('mode' in body) {
    if (!WELCOME_MODES.includes(body.mode)) {
      return sendJson(res, 400, { ok: false, reason: 'mode' });
    }

    patch.mode = body.mode;
  }

  if ('forcedStyle' in body) {
    const value =
      body.forcedStyle === null || body.forcedStyle === '' ? null : String(body.forcedStyle);

    if (value !== null && !WELCOME_STYLE_KEYS.has(value)) {
      return sendJson(res, 400, { ok: false, reason: 'style' });
    }

    patch.forcedStyle = value;
  }

  if ('enabled' in body) {
    const list = Array.isArray(body.enabled) ? body.enabled : [];
    const chosen = list.filter((key) => WELCOME_STYLE_KEYS.has(key));

    if (chosen.length === 0) return sendJson(res, 400, { ok: false, reason: 'styles' });

    // A null list means every style, which is also how the store defaults.
    patch.enabled = chosen.length === WELCOME_STYLE_KEYS.size ? null : chosen;
  }

  let gifs = null;

  if ('gifs' in body) {
    if (!body.gifs || typeof body.gifs !== 'object' || Array.isArray(body.gifs)) {
      return sendJson(res, 400, { ok: false, reason: 'gif' });
    }

    gifs = {};

    for (const [key, raw] of Object.entries(body.gifs)) {
      if (!WELCOME_STYLE_KEYS.has(key)) {
        return sendJson(res, 400, { ok: false, reason: 'style' });
      }

      const cleaned = cleanGifInput(raw);

      if (!cleaned.ok) return sendJson(res, 400, { ok: false, reason: 'gif', message: cleaned.message });

      gifs[key] = cleaned.value;
    }
  }

  if (Object.keys(patch).length > 0) updateWelcomeSettings(guild.id, patch);

  if (gifs) {
    for (const [key, value] of Object.entries(gifs)) setWelcomeGif(guild.id, key, value);
  }

  handleWelcomeGet(client, res);
}

function handleBirthdayGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  sendJson(res, 200, {
    ok: true,
    settings: getBirthdaySettings(guild.id),
    count: countBirthdays(guild.id),
    defaultTimezone: config.timezone ?? 'UTC',
    maxMessageLength: MAX_BIRTHDAY_MESSAGE,
    channelsList: textChannels(guild),
    rolesList: roles(guild),
  });
}

async function handleBirthdaySave(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);

  if ('birthdayRoleId' in body) {
    const raw =
      body.birthdayRoleId === null || body.birthdayRoleId === undefined
        ? ''
        : String(body.birthdayRoleId).trim();

    if (!raw) {
      setBirthdayRole(guild.id, null);
    } else {
      const role = guild.roles.cache.get(raw);

      if (!role || raw === guild.id || role.managed) {
        return sendJson(res, 400, { ok: false, reason: 'role' });
      }

      setBirthdayRole(guild.id, raw);
    }
  }

  if ('timezone' in body) {
    const raw =
      body.timezone === null || body.timezone === undefined ? '' : String(body.timezone).trim();

    if (!raw) {
      setBirthdayTimezone(guild.id, null);
    } else if (raw.length > 64 || !isValidTimeZone(raw)) {
      return sendJson(res, 400, { ok: false, reason: 'timezone' });
    } else {
      setBirthdayTimezone(guild.id, raw);
    }
  }

  if ('birthdayChannelId' in body) {
    const id = cleanChannelId(guild, body.birthdayChannelId);

    if (id === undefined) return sendJson(res, 400, { ok: false, reason: 'channel' });

    setBirthdayChannel(guild.id, id);
  }

  if ('birthdayMessage' in body) {
    const raw =
      body.birthdayMessage === null || body.birthdayMessage === undefined
        ? ''
        : String(body.birthdayMessage).trim();

    if (!raw) {
      setBirthdayMessage(guild.id, null);
    } else if (raw.length > MAX_BIRTHDAY_MESSAGE) {
      return sendJson(res, 400, { ok: false, reason: 'message' });
    } else {
      setBirthdayMessage(guild.id, raw);
    }
  }

  if ('birthdayGifUrl' in body) {
    const cleaned = cleanGifInput(body.birthdayGifUrl);

    if (!cleaned.ok) return sendJson(res, 400, { ok: false, reason: 'gif', message: cleaned.message });

    setBirthdayGif(guild.id, cleaned.value);
  }

  handleBirthdayGet(client, res);
}

/* ── Quiz ─────────────────────────────────────────────────────────────────── */

function quizPayload(guild) {
  return {
    ok: true,
    settings: getQuizSettings(guild.id),
    questions: listQuizQuestions(guild.id),
    rolesList: roles(guild),
    channelsList: textChannels(guild),
    scoreKinds: QUIZ_SCORE_KINDS,
    limits: {
      maxChoices: QUIZ_MAX_CHOICES,
      maxChoiceText: QUIZ_MAX_CHOICE_TEXT,
      maxQuestions: QUIZ_MAX_QUESTIONS,
      maxPrompt: QUIZ_MAX_PROMPT,
      minDuration: QUIZ_MIN_DURATION,
      maxDuration: QUIZ_MAX_DURATION,
      minEndDelay: QUIZ_MIN_END_DELAY,
      maxEndDelay: QUIZ_MAX_END_DELAY,
    },
    defaults: {
      startEmbed: DEFAULT_QUIZ_START_EMBED,
      endEmbed: DEFAULT_QUIZ_END_EMBED,
    },
  };
}

function handleQuizGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  sendJson(res, 200, quizPayload(guild));
}

function cleanQuizEmbedInput(raw, { withButton = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'embed', message: 'بيانات الإمبيد غير صالحة.' };
  }

  const title = String(raw.title ?? '').trim();
  if (title.length > 256) {
    return { ok: false, reason: 'embed_title', message: 'عنوان الإمبيد لازم 256 حرف أو أقل.' };
  }

  const description = String(raw.description ?? '').trim();
  if (description.length > 4000) {
    return {
      ok: false,
      reason: 'embed_description',
      message: 'وصف الإمبيد لازم 4000 حرف أو أقل.',
    };
  }

  const footer = String(raw.footer ?? '').trim();
  if (footer.length > 2048) {
    return {
      ok: false,
      reason: 'embed_footer',
      message: 'فوتر الإمبيد لازم 2048 حرف أو أقل.',
    };
  }

  const color = cleanColor(raw.color);
  if (color === undefined) {
    return { ok: false, reason: 'color', message: 'اللون لازم يكون HEX مثل #5865f2.' };
  }

  const image = cleanGifInput(raw.image);
  if (!image.ok) return { ok: false, reason: 'embed_image', message: image.message };

  const thumbnail = cleanGifInput(raw.thumbnail);
  if (!thumbnail.ok) return { ok: false, reason: 'embed_thumbnail', message: thumbnail.message };

  const defaults = withButton ? DEFAULT_QUIZ_START_EMBED : DEFAULT_QUIZ_END_EMBED;
  const value = {
    title,
    description,
    color: color ?? defaults.color,
    image: image.value,
    thumbnail: thumbnail.value,
    footer: footer || null,
  };

  if (withButton) {
    const buttonLabel = String(raw.buttonLabel ?? '').trim();
    if (buttonLabel.length > 80) {
      return {
        ok: false,
        reason: 'embed_button',
        message: 'نص زر البدء لازم 80 حرف أو أقل.',
      };
    }
    value.buttonLabel = buttonLabel || DEFAULT_QUIZ_START_EMBED.buttonLabel;
  }

  return { ok: true, value };
}

async function handleQuizSettings(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const current = getQuizSettings(guild.id);
  const patch = {};
  let role = null;
  let channel = null;

  if ('roleId' in body || 'channelId' in body) {
    const nextRoleId =
      'roleId' in body ? (body.roleId ? String(body.roleId).trim() : null) : current.roleId;
    const nextChannelId =
      'channelId' in body ? cleanChannelId(guild, body.channelId) : current.channelId;

    if (nextChannelId === undefined) {
      return sendJson(res, 400, { ok: false, reason: 'channel' });
    }

    if (nextRoleId) {
      role = guild.roles.cache.get(nextRoleId) ?? null;
      if (!role) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'role',
          message: 'الرتبة غير موجودة.',
        });
      }
      const issue = quizRoleProblem(guild, role);
      if (issue) return sendJson(res, 400, { ok: false, reason: 'role', message: issue });
    }

    if (nextChannelId) {
      channel = guild.channels.cache.get(nextChannelId) ?? null;
      if (!channel) {
        return sendJson(res, 400, {
          ok: false,
          reason: 'channel',
          message: 'القناة غير موجودة.',
        });
      }
      const issue = quizChannelProblem(channel);
      if (issue) return sendJson(res, 400, { ok: false, reason: 'channel', message: issue });
    }

    if (Boolean(nextRoleId) !== Boolean(nextChannelId)) {
      return sendJson(res, 400, {
        ok: false,
        reason: 'settings',
        message: 'اختر رتبة الكويز وروم الكويز مع بعض (أو اتركهم فاضيين).',
      });
    }

    patch.roleId = nextRoleId;
    patch.channelId = nextChannelId;
  }

  if ('reportChannelId' in body) {
    const id = cleanChannelId(guild, body.reportChannelId);
    if (id === undefined) return sendJson(res, 400, { ok: false, reason: 'channel' });
    patch.reportChannelId = id;
  }

  if ('endDelaySeconds' in body) {
    const value = Math.trunc(Number(body.endDelaySeconds));
    if (
      !Number.isFinite(value) ||
      value < QUIZ_MIN_END_DELAY ||
      value > QUIZ_MAX_END_DELAY
    ) {
      return sendJson(res, 400, {
        ok: false,
        reason: 'value',
        message: `مدة الانتظار قبل إرجاع الرتب لازم من ${QUIZ_MIN_END_DELAY} إلى ${QUIZ_MAX_END_DELAY} ثانية.`,
      });
    }
    patch.endDelaySeconds = value;
  }

  if ('startEmbed' in body) {
    const cleaned = cleanQuizEmbedInput(body.startEmbed, { withButton: true });
    if (!cleaned.ok) return sendJson(res, 400, cleaned);
    patch.startEmbed = cleaned.value;
  }

  if ('endEmbed' in body) {
    const cleaned = cleanQuizEmbedInput(body.endEmbed);
    if (!cleaned.ok) return sendJson(res, 400, cleaned);
    patch.endEmbed = cleaned.value;
  }

  const settings = saveQuizSettings(guild.id, patch);
  let reconcile = null;

  if (patch.roleId && patch.channelId && role && channel) {
    try {
      const result = await setupQuizRole(guild, role, channel);
      reconcile = {
        updated: result.updated,
        skipped: result.skipped,
        failed: result.failed?.map((entry) => ({
          channelId: entry.channelId,
          name: entry.name,
          message: entry.message,
        })),
      };
    } catch (error) {
      reconcile = { error: error.message, updated: 0, skipped: 0, failed: [] };
    }
  }

  sendJson(res, 200, {
    ...quizPayload(guild),
    settings,
    reconcile,
  });
}

function cleanQuizQuestionInput(body) {
  const prompt = String(body.prompt ?? '').trim();

  if (!prompt) {
    return { ok: false, reason: 'prompt', message: 'اكتب نص السؤال.' };
  }

  if (prompt.length > QUIZ_MAX_PROMPT) {
    return {
      ok: false,
      reason: 'prompt',
      message: `نص السؤال لازم ${QUIZ_MAX_PROMPT} حرف أو أقل.`,
    };
  }

  const duration = Math.trunc(Number(body.durationSeconds));

  if (
    !Number.isFinite(duration) ||
    duration < QUIZ_MIN_DURATION ||
    duration > QUIZ_MAX_DURATION
  ) {
    return {
      ok: false,
      reason: 'duration',
      message: `مدة السؤال لازم من ${QUIZ_MIN_DURATION} إلى ${QUIZ_MAX_DURATION} ثانية.`,
    };
  }

  const rawChoices = Array.isArray(body.choices) ? body.choices : [];

  if (rawChoices.length < 2) {
    return { ok: false, reason: 'choices', message: 'أضف خيارين على الأقل.' };
  }

  if (rawChoices.length > QUIZ_MAX_CHOICES) {
    return {
      ok: false,
      reason: 'choices',
      message: `أقصى عدد خيارات ${QUIZ_MAX_CHOICES} (حد قوائم ديسكورد).`,
    };
  }

  const choices = [];

  for (let index = 0; index < rawChoices.length; index += 1) {
    const raw = rawChoices[index] ?? {};
    const text = String(raw.text ?? '').trim();

    if (!text) {
      return { ok: false, reason: 'choice_text', message: `الخيار ${index + 1} فاضي.` };
    }

    if (text.length > QUIZ_MAX_CHOICE_TEXT) {
      return {
        ok: false,
        reason: 'choice_text',
        message: `نص الخيار ${index + 1} لازم ${QUIZ_MAX_CHOICE_TEXT} حرف أو أقل.`,
      };
    }

    const scoreKind = String(raw.scoreKind ?? 'wrong');

    if (!QUIZ_SCORE_KINDS.includes(scoreKind)) {
      return {
        ok: false,
        reason: 'score_kind',
        message: `درجة الخيار ${index + 1} غير صالحة.`,
      };
    }

    choices.push({ text, scoreKind });
  }

  if (!choices.some((choice) => choice.scoreKind === 'full')) {
    return {
      ok: false,
      reason: 'choices',
      message: 'لازم يكون فيه خيار واحد على الأقل بدرجة كاملة.',
    };
  }

  return { ok: true, value: { prompt, durationSeconds: duration, choices } };
}

function readQuestionId(value) {
  const id = Math.trunc(Number(value));
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function handleQuizQuestion(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const hasId = body.id !== undefined && body.id !== null && body.id !== '';
  const id = hasId ? readQuestionId(body.id) : null;

  if (hasId && !id) {
    return sendJson(res, 400, { ok: false, reason: 'value', message: 'رقم السؤال غير صالح.' });
  }

  if (id && !getQuizQuestion(guild.id, id)) {
    return sendJson(res, 404, {
      ok: false,
      reason: 'not_found',
      message: 'السؤال غير موجود.',
    });
  }

  if (!id && listQuizQuestions(guild.id).length >= QUIZ_MAX_QUESTIONS) {
    return sendJson(res, 400, {
      ok: false,
      reason: 'value',
      message: `أقصى عدد أسئلة ${QUIZ_MAX_QUESTIONS}.`,
    });
  }

  const cleaned = cleanQuizQuestionInput(body);

  if (!cleaned.ok) return sendJson(res, 400, cleaned);

  if (id) updateQuizQuestion(guild.id, id, cleaned.value);
  else createQuizQuestion(guild.id, cleaned.value);

  sendJson(res, 200, { ok: true, questions: listQuizQuestions(guild.id) });
}

async function handleQuizQuestionDelete(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const id = readQuestionId(body.id);

  if (!id) {
    return sendJson(res, 400, { ok: false, reason: 'value', message: 'رقم السؤال غير صالح.' });
  }

  if (!deleteQuizQuestion(guild.id, id)) {
    return sendJson(res, 404, {
      ok: false,
      reason: 'not_found',
      message: 'السؤال غير موجود.',
    });
  }

  sendJson(res, 200, { ok: true, questions: listQuizQuestions(guild.id) });
}

async function handleQuizQuestionMove(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const id = readQuestionId(body.id);
  const direction = body.direction === 'up' ? 'up' : body.direction === 'down' ? 'down' : null;

  if (!id || !direction) {
    return sendJson(res, 400, { ok: false, reason: 'value', message: 'طلب ترتيب غير صالح.' });
  }

  moveQuizQuestion(guild.id, id, direction);
  sendJson(res, 200, { ok: true, questions: listQuizQuestions(guild.id) });
}

/* ── Tickets ──────────────────────────────────────────────────────────────── */

function handleTicketsGet(client, res) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const counts = ticketCounts(guild.id);

  sendJson(res, 200, {
    ok: true,
    settings: getTicketSettings(guild.id),
    types: listTicketTypes(guild.id),
    tickets: recentTickets(guild.id, 25).map((ticket) => ticketView(guild, ticket)),
    limit: 25,
    counts,
    total: (Number(counts.open) || 0) + (Number(counts.closed) || 0) + (Number(counts.deleted) || 0),
    channelsList: textChannels(guild),
    categoriesList: categories(guild),
    rolesList: roles(guild),
  });
}

async function handleTicketTranscripts(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const afterId = Math.max(0, Math.trunc(Number(body.afterId) || 0));
  const limit = Math.max(1, Math.min(8, Math.trunc(Number(body.limit) || 3)));
  const regenerate = body.regenerate === true;
  const settings = getTicketSettings(guild.id);
  const types = listTicketTypes(guild.id);
  const hasLogChannel =
    Boolean(settings.logChannelId) || types.some((type) => Boolean(type.logChannelId));

  if (!hasLogChannel) return sendJson(res, 400, { ok: false, reason: 'log_channel' });

  const tickets = ticketsAfter(guild.id, afterId, limit);
  let created = 0;
  let skippedExisting = 0;
  let skippedMissing = 0;
  let skippedNoLog = 0;
  let failed = 0;
  const errors = [];

  for (const ticket of tickets) {
    if (!regenerate && ticket.transcriptMessageId) {
      skippedExisting += 1;
      continue;
    }

    const channel =
      (ticket.channelId ? guild.channels.cache.get(ticket.channelId) : null) ??
      (ticket.channelId
        ? await guild.channels.fetch(ticket.channelId).catch(() => null)
        : null);

    if (!channel || typeof channel.messages?.fetch !== 'function') {
      skippedMissing += 1;
      continue;
    }

    const type = getTicketType(guild.id, ticket.typeKey);

    try {
      const { log } = await saveTicketTranscript({ guild, channel, ticket, type });

      if (log) created += 1;
      else skippedNoLog += 1;
    } catch (error) {
      failed += 1;
      if (errors.length < 3) {
        errors.push(`#${ticket.number}: ${String(error?.message ?? error).slice(0, 120)}`);
      }
    }
  }

  const lastId = tickets.at(-1)?.id ?? afterId;

  sendJson(res, 200, {
    ok: true,
    processed: tickets.length,
    created,
    skippedExisting,
    skippedMissing,
    skippedNoLog,
    failed,
    errors,
    nextAfterId: lastId,
    done: tickets.length < limit,
    counts: ticketCounts(guild.id),
  });
}

async function handleTicketsSettings(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const logChannelId = cleanChannelId(guild, body.logChannelId);

  if (logChannelId === undefined) return sendJson(res, 400, { ok: false, reason: 'channel' });

  const settings = updateTicketSettings(guild.id, { logChannelId });
  sendJson(res, 200, { ok: true, settings });
}

function cleanTypePatch(body) {
  const patch = {};

  for (const field of TICKET_TYPE_FIELDS) {
    if (!(field in body)) continue;

    const value = body[field];

    switch (field) {
      case 'label':
      case 'emoji':
      case 'welcomeMessage':
      case 'nameTemplate':
      case 'buttonLabel':
      case 'panelKey':
      case 'closeAction':
      case 'buttonStyle':
        patch[field] = value === null || value === undefined ? null : String(value);
        break;
      case 'categoryId':
      case 'closedCategoryId':
      case 'logChannelId':
        patch[field] = value === null || value === '' ? null : String(value);
        break;
      case 'supportRoleIds':
      case 'pingRoleIds':
        patch[field] = cleanIdList(value);
        break;
      case 'maxOpen':
      case 'numberStart':
      case 'position':
        patch[field] = Math.trunc(Number(value) || 0);
        break;
      case 'color': {
        const color = cleanColor(value);
        if (color !== undefined) patch.color = color;
        break;
      }
      default:
        break;
    }
  }

  return patch;
}

async function handleTicketType(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const key = String(body.key ?? '').trim();
  const patch = cleanTypePatch(body.patch && typeof body.patch === 'object' ? body.patch : body);

  if (!key) return sendJson(res, 400, { ok: false, reason: 'key' });

  try {
    const type = upsertTicketType(guild.id, key, patch);
    sendJson(res, 200, { ok: true, type, types: listTicketTypes(guild.id) });
  } catch (error) {
    sendJson(res, 400, { ok: false, reason: 'type', message: error.message });
  }
}

async function handleTicketTypeDelete(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const removed = deleteTicketType(guild.id, String(body.key ?? '').trim());

  if (!removed) return sendJson(res, 404, { ok: false, reason: 'type' });

  sendJson(res, 200, { ok: true, types: listTicketTypes(guild.id) });
}

async function handleTicketClose(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const channelId = String(body.channelId ?? '').trim();
  const ticket = getTicketByChannel(guild.id, channelId);

  if (!ticket) return sendJson(res, 404, { ok: false, reason: 'ticket' });

  const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));

  if (!channel) return sendJson(res, 404, { ok: false, reason: 'channel' });

  const type = getTicketType(guild.id, ticket.typeKey);
  const actor = { id: client.user?.id ?? 'panel', tag: 'لوحة التحكم' };
  const reason = String(body.reason ?? '').trim().slice(0, 400) || null;

  try {
    const result = await closeTicketChannel({ guild, channel, ticket, type, actor, reason });
    sendJson(res, 200, { ok: true, mode: result.mode, logged: result.logged });
  } catch (error) {
    sendJson(res, 400, { ok: false, reason: 'close', message: error.message });
  }
}

async function handleTicketReopen(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const channelId = String(body.channelId ?? '').trim();
  const ticket = getTicketByChannel(guild.id, channelId);

  if (!ticket) return sendJson(res, 404, { ok: false, reason: 'ticket' });
  if (ticket.status !== 'closed') return sendJson(res, 400, { ok: false, reason: 'status' });

  const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));

  if (!channel) return sendJson(res, 404, { ok: false, reason: 'channel' });

  const type = getTicketType(guild.id, ticket.typeKey);

  try {
    const reopened = await reopenTicketChannel({ guild, channel, ticket, type });
    sendJson(res, 200, { ok: true, ticket: reopened });
  } catch (error) {
    sendJson(res, 400, { ok: false, reason: 'reopen', message: error.message });
  }
}

async function handleMembersSearch(req, res, url, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const query = String(url.searchParams.get('q') ?? '').trim();

  if (/^\d{15,25}$/.test(query)) {
    const member = await findMember(guild, query);
    return sendJson(res, 200, { ok: true, members: member ? [memberSummary(member)] : [] });
  }

  if (!query) {
    const members = [...guild.members.cache.values()].slice(0, 15).map(memberSummary);
    return sendJson(res, 200, { ok: true, members });
  }

  let members = [];

  try {
    const found = await guild.members.fetch({ query, limit: 10 });
    members = [...found.values()].map(memberSummary);
  } catch {
    const lower = query.toLowerCase();
    members = [...guild.members.cache.values()]
      .filter((member) => {
        const name = (member.displayName ?? '').toLowerCase();
        const username = (member.user?.username ?? '').toLowerCase();
        return name.includes(lower) || username.includes(lower) || member.id === lower;
      })
      .slice(0, 10)
      .map(memberSummary);
  }

  sendJson(res, 200, { ok: true, members });
}

async function handleMemberGet(req, res, url, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const member = await findMember(guild, url.searchParams.get('userId'));

  if (!member) return sendJson(res, 404, { ok: false, reason: 'member' });

  sendJson(res, 200, { ok: true, member: memberView(guild, member) });
}

async function handleMemberEdit(req, res, client) {
  const guild = resolveGuild(client);
  if (!guild) return sendJson(res, 503, { ok: false, reason: 'guild' });

  const body = await readBody(req);
  const member = await findMember(guild, body.userId);

  if (!member) return sendJson(res, 404, { ok: false, reason: 'member' });

  const fields = ['nightmare', 'vex', 'punishMini', 'goodBehavior', 'xp', 'coins'];
  const deltas = {};

  for (const field of fields) {
    if (!(field in body)) continue;

    const value = Math.trunc(Number(body[field]) || 0);

    if (!Number.isFinite(value) || Math.abs(value) > 1_000_000) {
      return sendJson(res, 400, { ok: false, reason: 'value', field });
    }

    if (value !== 0) deltas[field] = value;
  }

  if (Object.keys(deltas).length === 0) {
    return sendJson(res, 400, { ok: false, reason: 'empty' });
  }

  const before = getProfile(guild.id, member.id);
  const reason = String(body.reason ?? '').trim().slice(0, 200) || null;

  addProfilePoints(guild.id, member.id, deltas, {
    coinType: 'admin',
    coinDetail: { source: 'panel', reason },
    actorId: client.user?.id ?? null,
  });

  const after = getProfile(guild.id, member.id);

  sendJson(res, 200, { ok: true, member: { ...memberSummary(member), profile: after }, before, after });
}

/** Which panel section a route belongs to. Overview is handled separately. */
const SECTION_ROUTES = [
  [/^\/api\/panel\/store(?:\/|$)/, 'store'],
  [/^\/api\/panel\/characters?(?:\/|$)/, 'store'],
  [/^\/api\/panel\/backgrounds?(?:\/|$)/, 'store'],
  [/^\/api\/panel\/rotation(?:\/|$)/, 'rotation'],
  [/^\/api\/panel\/economy(?:\/|$)/, 'economy'],
  [/^\/api\/panel\/welcome(?:\/|$)/, 'welcome'],
  [/^\/api\/panel\/birthdays(?:\/|$)/, 'birthdays'],
  [/^\/api\/panel\/quiz(?:\/|$)/, 'quiz'],
  [/^\/api\/panel\/tickets(?:\/|$)/, 'tickets'],
  [/^\/api\/panel\/members?(?:\/|$)/, 'members'],
];

function sectionForRoute(route) {
  for (const [pattern, section] of SECTION_ROUTES) {
    if (pattern.test(route)) return section;
  }

  return null;
}

/* ── Router ───────────────────────────────────────────────────────────────── */

export async function handlePanelApi(req, res, client, route, url) {
  try {
    if (route === '/api/panel/session' && req.method === 'GET') {
      handleSession(req, res);
      return true;
    }

    if (route === '/api/panel/login' && req.method === 'POST') {
      await handleLogin(req, res);
      return true;
    }

    if (route === '/api/panel/logout' && req.method === 'POST') {
      handleLogout(req, res);
      return true;
    }

    if (!panelConfigured()) {
      sendJson(res, 503, { ok: false, reason: 'not_configured' });
      return true;
    }

    const session = activeSession(req);

    if (!session) {
      sendJson(res, 401, { ok: false, reason: 'auth' });
      return true;
    }

    // CSRF guard: every state-changing call must carry the panel header.
    if (req.method === 'POST' && req.headers['x-panel-request'] !== '1') {
      sendJson(res, 403, { ok: false, reason: 'csrf' });
      return true;
    }

    const requiredSection = sectionForRoute(route);

    if (requiredSection && !canAccessSection(session, requiredSection)) {
      sendJson(res, 403, { ok: false, reason: 'forbidden', section: requiredSection });
      return true;
    }

    if (route === '/api/panel/overview' && req.method === 'GET') {
      await handleOverview(client, res, session);
      return true;
    }

    if (route === '/api/panel/store' && req.method === 'GET') {
      handleStoreGet(client, res);
      return true;
    }

    if (route === '/api/panel/store/item' && req.method === 'POST') {
      await handleStoreItem(req, res, client);
      return true;
    }

    if (route === '/api/panel/store/pricemodel' && req.method === 'POST') {
      await handlePriceModel(req, res, client);
      return true;
    }

    if (route === '/api/panel/characters' && req.method === 'GET') {
      handleCharactersGet(client, res);
      return true;
    }

    if (
      (route === '/api/panel/characters' || route === '/api/panel/character') &&
      req.method === 'POST'
    ) {
      await handleCharacterSave(req, res, client);
      return true;
    }

    if (route === '/api/panel/backgrounds' && req.method === 'GET') {
      handleBackgroundsGet(client, res);
      return true;
    }

    if (
      (route === '/api/panel/backgrounds' || route === '/api/panel/background') &&
      req.method === 'POST'
    ) {
      await handleBackgroundSave(req, res, client);
      return true;
    }

    if (route === '/api/panel/rotation' && req.method === 'GET') {
      handleRotationGet(client, res);
      return true;
    }

    if (route === '/api/panel/rotation' && req.method === 'POST') {
      await handleRotationSave(req, res, client);
      return true;
    }

    if (route === '/api/panel/rotation/pick' && req.method === 'POST') {
      handleRotationPick(client, res);
      return true;
    }

    if (route === '/api/panel/rotation/override' && req.method === 'POST') {
      await handleRotationOverride(req, res, client);
      return true;
    }

    if (route === '/api/panel/rotation/override/clear' && req.method === 'POST') {
      await handleRotationOverrideClear(req, res, client);
      return true;
    }

    if (route === '/api/panel/economy' && req.method === 'GET') {
      handleEconomyGet(client, res);
      return true;
    }

    if (route === '/api/panel/economy/channel' && req.method === 'POST') {
      await handleEconomyChannel(req, res, client);
      return true;
    }

    if (route === '/api/panel/economy/earn' && req.method === 'POST') {
      await handleEconomyEarn(req, res, client);
      return true;
    }

    if (route === '/api/panel/economy/transfer' && req.method === 'POST') {
      await handleEconomyTransfer(req, res, client);
      return true;
    }

    if (route === '/api/panel/welcome' && req.method === 'GET') {
      handleWelcomeGet(client, res);
      return true;
    }

    if (route === '/api/panel/welcome' && req.method === 'POST') {
      await handleWelcomeSave(req, res, client);
      return true;
    }

    if (route === '/api/panel/birthdays' && req.method === 'GET') {
      handleBirthdayGet(client, res);
      return true;
    }

    if (route === '/api/panel/birthdays' && req.method === 'POST') {
      await handleBirthdaySave(req, res, client);
      return true;
    }

    if (route === '/api/panel/quiz' && req.method === 'GET') {
      handleQuizGet(client, res);
      return true;
    }

    if (route === '/api/panel/quiz/settings' && req.method === 'POST') {
      await handleQuizSettings(req, res, client);
      return true;
    }

    if (route === '/api/panel/quiz/question' && req.method === 'POST') {
      await handleQuizQuestion(req, res, client);
      return true;
    }

    if (route === '/api/panel/quiz/question/delete' && req.method === 'POST') {
      await handleQuizQuestionDelete(req, res, client);
      return true;
    }

    if (route === '/api/panel/quiz/question/move' && req.method === 'POST') {
      await handleQuizQuestionMove(req, res, client);
      return true;
    }

    if (route === '/api/panel/tickets' && req.method === 'GET') {
      handleTicketsGet(client, res);
      return true;
    }

    if (route === '/api/panel/tickets/settings' && req.method === 'POST') {
      await handleTicketsSettings(req, res, client);
      return true;
    }

    if (route === '/api/panel/tickets/transcripts' && req.method === 'POST') {
      await handleTicketTranscripts(req, res, client);
      return true;
    }

    if (route === '/api/panel/tickets/type' && req.method === 'POST') {
      await handleTicketType(req, res, client);
      return true;
    }

    if (route === '/api/panel/tickets/type/delete' && req.method === 'POST') {
      await handleTicketTypeDelete(req, res, client);
      return true;
    }

    if (route === '/api/panel/tickets/close' && req.method === 'POST') {
      await handleTicketClose(req, res, client);
      return true;
    }

    if (route === '/api/panel/tickets/reopen' && req.method === 'POST') {
      await handleTicketReopen(req, res, client);
      return true;
    }

    if (route === '/api/panel/members' && req.method === 'GET') {
      await handleMembersSearch(req, res, url, client);
      return true;
    }

    if (route === '/api/panel/member' && req.method === 'GET') {
      await handleMemberGet(req, res, url, client);
      return true;
    }

    if (route === '/api/panel/member/edit' && req.method === 'POST') {
      await handleMemberEdit(req, res, client);
      return true;
    }

    sendJson(res, 404, { ok: false, reason: 'not_found' });
    return true;
  } catch (error) {
    if (typeof error?.status === 'number' && error.status >= 400 && error.status < 500) {
      if (!res.headersSent) {
        sendJson(res, error.status, {
          ok: false,
          reason: error.message === 'bad json' ? 'json' : 'size',
        });
      }

      return true;
    }

    logger.error(`Panel API ${route} failed`, error);

    if (!res.headersSent) sendJson(res, 500, { ok: false, reason: 'server' });
    else res.destroy();

    return true;
  }
}
