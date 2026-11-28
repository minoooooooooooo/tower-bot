import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, GifEncoder, GlobalFonts, loadImage } from '@napi-rs/canvas';
import { config, rootDir } from '../config.js';
import { effectiveDay, formatArabicDate, zonedDate } from '../lib/dates.js';
import { formatArabicCount } from '../lib/durations.js';
import { createLogger } from '../lib/logger.js';
import { backgroundArtFile } from './profile-backgrounds.js';
import {
  ANIMATED_MAX_BYTES,
  ANIMATED_MAX_DURATION_MS,
  ANIMATED_QUALITY,
  ANIMATED_STEP_WIDTHS,
  drawCover,
  eachGifFrame,
  readGifInfo,
} from './wallpaper-gif.js';

const logger = createLogger('profile-card');

// Card rendering is CPU-bound, and an animated wallpaper can encode a dozen
// frames. Running one render at a time keeps the Discord gateway responsive
// when two members open GIF profiles together; slash replies are already
// deferred, so the wait is invisible beyond a slightly slower image.
const RENDER_CONCURRENCY = 1;
let activeRenders = 0;
const renderWaiters = [];

function acquireRenderSlot() {
  if (activeRenders < RENDER_CONCURRENCY) {
    activeRenders += 1;
    return Promise.resolve();
  }

  return new Promise((resolve) => renderWaiters.push(resolve));
}

function releaseRenderSlot() {
  const next = renderWaiters.shift();

  // Hand the slot straight to the next render instead of dropping to zero and
  // racing another caller into it.
  if (next) next();
  else activeRenders -= 1;
}

// A finished card is the cheapest possible render. Animated wallpapers are a
// full GIF encode (tens of milliseconds per frame), so repeating `/profile`
// must not redo it. The key covers everything that changes pixels: points,
// title, avatar, the status snapshot, the design and the wallpaper file's
// size/mtime. The activity counters in the status block (messages, voice, last
// active) are deliberately left out — the command message itself bumps them,
// and rebuilding a whole GIF to increment a number defeats the cache. The TTL
// (measured from the original render) keeps that staleness short.
const CACHE_TTL_MS = 60_000;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const CACHE_MAX_ENTRIES = 32;
const renderCache = new Map();
const inflightRenders = new Map();
let renderCacheBytes = 0;

function stableSerialize(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }

  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
    .join(',')}}`;
}

async function fileStamp(file) {
  if (!file) return '';

  try {
    const info = await stat(file);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return 'missing';
  }
}

async function renderCacheKey({ member, stats, status, background }) {
  const [wallpaper, animation] = await Promise.all([
    fileStamp(background?.path),
    fileStamp(background?.gifPath),
  ]);

  const material = stableSerialize({
    v: 1,
    member: [member?.id ?? '', member?.name ?? '', member?.username ?? '', member?.avatarUrl ?? ''],
    stats: [
      stats?.title ?? null,
      stats?.coins,
      stats?.level,
      stats?.rank,
      stats?.vex,
      stats?.nightmare,
      stats?.punishments,
      stats?.goodBehavior,
      stats?.progress,
    ],
    status: status
      ? [
          status.presence,
          status.joinedAt,
          status.createdAt,
          status.roles,
          status.birthday,
          status.birthdayHidden,
        ]
      : null,
    background,
    wallpaper,
    animation,
  });

  return createHash('sha1').update(material).digest('base64');
}

function cachedRender(key) {
  const entry = renderCache.get(key);

  if (!entry) return null;

  if (Date.now() - entry.at > CACHE_TTL_MS) {
    renderCache.delete(key);
    renderCacheBytes -= entry.size;
    return null;
  }

  // Refresh recency so hot members survive eviction.
  renderCache.delete(key);
  renderCache.set(key, entry);
  return entry.result;
}

function storeRender(key, result) {
  const size = result.buffer.length;

  if (size > CACHE_MAX_BYTES) return;

  const existing = renderCache.get(key);

  if (existing) renderCacheBytes -= existing.size;

  renderCache.set(key, { result, size, at: Date.now() });
  renderCacheBytes += size;

  while (renderCache.size > CACHE_MAX_ENTRIES || renderCacheBytes > CACHE_MAX_BYTES) {
    const [oldKey, oldEntry] = renderCache.entries().next().value;
    renderCache.delete(oldKey);
    renderCacheBytes -= oldEntry.size;
  }
}

const ASSET_DIR = path.join(rootDir, 'assets', 'profile');
const FONT_DIR = path.join(ASSET_DIR, 'fonts');
const COIN_FILE = path.join(ASSET_DIR, 'coin.png');

const CARD_WIDTH = 1868;
const CARD_HEIGHT = 1200;

// The template's XP track, measured from the artwork. The track is flat
// #3c3c42, so it can be repainted without leaving a visible seam.
const TRACK = { x: 681, y: 980, width: 1059, height: 49, radius: 24 };
const TRACK_COLOR = '#3c3c42';
const FILL_COLOR = '#f4c84a';

const AVATAR = { x: 108, y: 126, size: 168 };
const NAME_BOX = { x: 300, width: 224 };
const TITLE_BOX = { left: 860, right: 1750, baseline: 198 };

// Label positions are baked into the artwork; only the values are drawn.
const PANELS = {
  coins: { x: 622, y: 292, width: 576, height: 162 },
  level: { x: 1222, y: 292, width: 272, height: 162 },
  rank: { x: 1519, y: 292, width: 276, height: 162 },
  vex: { x: 622, y: 482, width: 576, height: 166 },
  nightmare: { x: 1222, y: 482, width: 573, height: 166 },
  punishments: { x: 622, y: 676, width: 576, height: 166 },
  behavior: { x: 1222, y: 676, width: 573, height: 166 },
};

const NUMBER_FONT_SIZE = 58;
// The coin faces are low contrast at card scale, and an animated card is
// downscaled to 800 px before GIF quantisation. A 62 px mark shrank to ~27 px
// and its pale facets were mapped to white or to the panel, so the coin looked
// chewed. Drawing it a little larger and slightly richer keeps the silhouette
// and tower readable in both the still PNG and the GIF.
const COIN_ICON_SIZE = 76;
const COIN_ICON_GAP = 14;
const COIN_ICON_FILTER = 'saturate(1.35) contrast(1.08)';
// A GIF frame is quantised separately, and a dark wallpaper leaves the palette
// little room for gold. The animated overlay therefore pushes the mark further
// from both the whites and the panel before the encoder sees it.
const ANIMATED_COIN_FILTER = 'saturate(2.2) contrast(1.3) hue-rotate(6deg)';
const ARABIC = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/;
// Canvas lays a digit-first string out left-to-right unless the base direction is
// explicit, which turned "5 نوفمبر 2026" into month-first. A right-to-left mark
// in front of Arabic text fixes the order without touching the stored string.
const RLM = '\u200F';

// A custom wallpaper replaces the whole artwork, so its glass panels are drawn
// here instead of coming from the template. The rectangles mirror the baked
// ones closely enough that the layout does not move between backgrounds.
const CUSTOM_LAYOUT = {
  avatar: { x: 80, y: 92, width: 520, height: 1030, radius: 34 },
  title: { x: 622, y: 92, width: 1163, height: 158, radius: 30 },
  xp: { x: 622, y: 892, width: 1163, height: 216, radius: 30 },
};

const PANEL_LABELS = {
  title: 'العنوان',
  coins: 'الكوينز',
  level: 'المستوى',
  rank: 'الترتيب',
  vex: 'نقاط فيكس',
  nightmare: 'نقاط الكوابيس',
  punishments: 'العقوبات',
  behavior: 'السلوك الحسن',
};

// The lower-left of the template is open cloud artwork with no UI panel, so the
// status block sits directly on the art. Text carries a soft dark halo and the
// tiles are light glass, which stays legible over clouds and rainbow alike.
const STATUS_LEFT = 116;
const STATUS_RIGHT = 544;
const STATUS_WIDTH = STATUS_RIGHT - STATUS_LEFT;

const STATUS_INK = '#ffffff';
const STATUS_LABEL = 'rgba(255, 255, 255, 0.8)';
const STATUS_DIM = 'rgba(255, 255, 255, 0.68)';
const STATUS_GLASS = 'rgba(255, 255, 255, 0.13)';
const STATUS_EDGE = 'rgba(255, 255, 255, 0.36)';

const PRESENCE = {
  online: { label: 'متصل', color: '#3ba55d' },
  idle: { label: 'بعيد', color: '#faa81a' },
  dnd: { label: 'لا تزعج', color: '#ed4245' },
  offline: { label: 'غير متصل', color: '#8b909a' },
  streaming: { label: 'بث مباشر', color: '#a970ff' },
};

let templatePromise = null;

function registerFonts() {
  GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Inter-Medium.otf'));
  GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Inter-SemiBold.otf'));
  GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Inter-ExtraBold.otf'));
  GlobalFonts.registerFromPath(path.join(FONT_DIR, 'NotoSansArabic.ttf'));
}

let fontsReady = false;

function ensureFonts() {
  if (fontsReady) return;
  registerFonts();
  fontsReady = true;
}

/** Inter for Latin, Noto Sans Arabic for names that contain Arabic. */
function familyFor(text) {
  return ARABIC.test(text) ? '"Noto Sans Arabic"' : 'Inter';
}

function fontOf(size, weight, text = '') {
  return `${weight} ${size}px ${familyFor(String(text))}`;
}

/** Shrinks the font, then truncates, so a long name never leaves the panel. */
function fitText(ctx, text, { size, weight, maxWidth, minSize = 16 }) {
  const value = String(text ?? '');

  for (let current = size; current >= minSize; current -= 1) {
    ctx.font = fontOf(current, weight, value);

    if (ctx.measureText(value).width <= maxWidth) {
      return { text: value, size: current, width: ctx.measureText(value).width };
    }
  }

  ctx.font = fontOf(minSize, weight, value);

  if (ctx.measureText(value).width <= maxWidth) {
    return { text: value, size: minSize, width: ctx.measureText(value).width };
  }

  const ellipsis = '…';
  let low = 0;
  let high = value.length;

  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = value.slice(0, middle).trimEnd() + ellipsis;

    if (ctx.measureText(candidate).width <= maxWidth) low = middle;
    else high = middle - 1;
  }

  const textValue = value.slice(0, low).trimEnd() + ellipsis;
  return { text: textValue, size: minSize, width: ctx.measureText(textValue).width };
}

function roundedRect(ctx, { x, y, width, height, radius }) {
  const r = Math.min(radius, width / 2, height / 2);

  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function formatNumber(value) {
  return Number(value ?? 0).toLocaleString('en-US');
}

async function loadTemplate() {
  if (!templatePromise) {
    templatePromise = readFile(path.join(ASSET_DIR, 'card.png'))
      .then((buffer) => loadImage(buffer))
      .catch((error) => {
        // Do not cache a missing asset: a redeploy that adds it should work
        // without another restart.
        templatePromise = null;
        throw error;
      });
  }

  return templatePromise;
}

/** The coin logo drawn beside the balance; missing artwork is not fatal. */
let coinPromise = null;

function loadCoinIcon() {
  if (!coinPromise) {
    coinPromise = readFile(COIN_FILE)
      .then((buffer) => loadImage(buffer))
      .catch((error) => {
        coinPromise = null;
        logger.warn(`Could not load the coin icon: ${error.message}`);
        return null;
      });
  }

  return coinPromise;
}

/**
 * Real tier artwork is optional. The shared lookup checks `data/backgrounds`
 * first (admin uploads) and then the bundled `assets/profile/backgrounds`.
 * The cache is keyed by the file's mtime/size, so replacing a design's art is
 * picked up on the next render without a restart.
 */
const tierArtPromises = new Map();

function tierArtFile(id) {
  return backgroundArtFile(id)?.file ?? null;
}

async function loadTierArt(id) {
  const file = tierArtFile(id);

  if (!file) return null;

  let stamp;

  try {
    const info = statSync(file);
    stamp = `${file}:${info.mtimeMs}:${info.size}`;
  } catch {
    return null;
  }

  const cached = tierArtPromises.get(id);

  if (cached?.stamp === stamp) return cached.promise;

  const promise = readFile(file)
    .then((buffer) => loadImage(buffer))
    .catch(() => {
      // A broken file should not disable the card; clear the cache so a fixed
      // file is picked up without a restart.
      tierArtPromises.delete(id);
      return null;
    });

  tierArtPromises.set(id, { stamp, promise });
  return promise;
}

/** Paints a theme over the template while preserving every panel and label. */
function applyTheme(ctx, theme) {
  if (!theme) return;

  ctx.save();

  const gradient = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
  gradient.addColorStop(0, theme.from);
  gradient.addColorStop(1, theme.to);

  // "color" keeps the luminance of the artwork, so the texture and the white
  // labels survive while the palette becomes the tier's own.
  ctx.globalCompositeOperation = 'color';
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  ctx.globalCompositeOperation = 'source-over';

  const vignette = ctx.createRadialGradient(
    CARD_WIDTH / 2,
    CARD_HEIGHT / 2,
    CARD_HEIGHT * 0.2,
    CARD_WIDTH / 2,
    CARD_HEIGHT / 2,
    CARD_HEIGHT * 0.85,
  );
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.42)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  ctx.restore();
}

function drawGlassPanel(ctx, panel) {
  const radius = panel.radius ?? 24;

  ctx.save();
  roundedRect(ctx, { ...panel, radius });
  ctx.fillStyle = 'rgba(14, 16, 22, 0.58)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function drawPanelLabel(ctx, panel, label) {
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.font = fontOf(24, 600, label);
  ctx.fillText(label, panel.x + 44, panel.y + 56);
  ctx.restore();
}

/**
 * The bundled `card.png` has no baked labels, so the template draws its own in
 * Arabic. Authored `template` art already carries labels, and wallpapers get
 * theirs from `drawCustomChrome`.
 */
function drawTemplateLabels(ctx) {
  for (const [key, panel] of Object.entries(PANELS)) {
    drawPanelLabel(ctx, panel, PANEL_LABELS[key]);
  }

  drawPanelLabel(ctx, CUSTOM_LAYOUT.title, PANEL_LABELS.title);
  drawPanelLabel(ctx, CUSTOM_LAYOUT.xp, 'نقاط الخبرة');
}

/**
 * The scrim, vignette and glass panels that make panel text readable over any
 * picture. Drawn without the wallpaper so the animated renderer can reuse it as
 * a static layer over each frame.
 */
function drawCustomChrome(ctx) {
  // Flatten bright wallpapers just enough for white panel text and the status
  // block to keep their contrast.
  ctx.fillStyle = 'rgba(8, 10, 16, 0.3)';
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  const vignette = ctx.createRadialGradient(
    CARD_WIDTH / 2,
    CARD_HEIGHT / 2,
    CARD_HEIGHT * 0.22,
    CARD_WIDTH / 2,
    CARD_HEIGHT / 2,
    CARD_HEIGHT * 0.88,
  );
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0.05)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  drawGlassPanel(ctx, CUSTOM_LAYOUT.avatar);
  drawGlassPanel(ctx, CUSTOM_LAYOUT.title);
  drawGlassPanel(ctx, CUSTOM_LAYOUT.xp);

  for (const [key, panel] of Object.entries(PANELS)) {
    drawGlassPanel(ctx, panel);
    drawPanelLabel(ctx, panel, PANEL_LABELS[key]);
  }

  drawPanelLabel(ctx, CUSTOM_LAYOUT.title, PANEL_LABELS.title);
  drawPanelLabel(ctx, CUSTOM_LAYOUT.xp, 'نقاط الخبرة');
}

/**
 * The custom-wallpaper base: cover-crop the uploaded image, lay a soft scrim
 * over it and rebuild the glass panels so the card stays readable over any
 * picture.
 */
function drawCustomBase(ctx, image) {
  const scale = Math.max(CARD_WIDTH / image.width, CARD_HEIGHT / image.height);
  const width = image.width * scale;
  const height = image.height * scale;

  ctx.fillStyle = '#101218';
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.drawImage(
    image,
    (CARD_WIDTH - width) / 2,
    (CARD_HEIGHT - height) / 2,
    width,
    height,
  );

  drawCustomChrome(ctx);
}

/** Picks the authored art, the uploaded wallpaper or the generated template. */
async function backgroundImageFor(background) {
  if (background?.kind === 'custom' && background.path) {
    try {
      return {
        image: await loadImage(await readFile(background.path)),
        custom: true,
        gifPath: background.gifPath || null,
      };
    } catch {
      // A deleted or unreadable upload falls back to the classic card.
    }
  }

  if (background?.kind === 'tier' && background.id) {
    const art = await loadTierArt(background.id);

    if (art) {
      // `wallpaper` art is a raw picture: drawCustomBase adds the glass panels
      // and labels. `template` art already contains the full card UI.
      const wallpaper = background.artMode === 'wallpaper';

      return { image: art, custom: wallpaper, authored: !wallpaper };
    }
  }

  return { image: await loadTemplate(), custom: false, authored: false };
}

async function loadAvatar(url) {
  if (!url) return null;

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });

    if (!response.ok) return null;

    return await loadImage(Buffer.from(await response.arrayBuffer()));
  } catch {
    return null;
  }
}

function drawAvatar(ctx, image, member) {
  const { x, y, size } = AVATAR;

  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();

  if (image) {
    // Cover the circle without distorting the picture.
    const scale = Math.max(size / image.width, size / image.height);
    const width = image.width * scale;
    const height = image.height * scale;

    ctx.drawImage(image, x + (size - width) / 2, y + (size - height) / 2, width, height);
  } else {
    ctx.fillStyle = '#2b2b31';
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = '#d9d9df';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = fontOf(64, 800, member.name);
    ctx.fillText(String(member.name ?? '?').trim().charAt(0).toUpperCase() || '?', x + size / 2, y + size / 2 + 4);
  }

  ctx.restore();
}

function drawName(ctx, member) {
  const name = fitText(ctx, member.name, {
    size: 36,
    weight: 800,
    maxWidth: NAME_BOX.width,
    minSize: 20,
  });

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = fontOf(name.size, 800, name.text);
  ctx.fillText(name.text, NAME_BOX.x, 196);

  const username = fitText(ctx, `@${member.username}`, {
    size: 20,
    weight: 500,
    maxWidth: NAME_BOX.width,
    minSize: 13,
  });

  ctx.fillStyle = 'rgba(235, 235, 242, 0.72)';
  ctx.font = fontOf(username.size, 500, username.text);
  ctx.fillText(username.text, NAME_BOX.x, 228);
}

function drawTitle(ctx, title) {
  const value = title?.trim() || 'بدون عنوان';
  const fitted = fitText(ctx, value, {
    size: 42,
    weight: 600,
    maxWidth: TITLE_BOX.right - TITLE_BOX.left,
    minSize: 22,
  });

  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = fontOf(fitted.size, 600, fitted.text);
  ctx.fillText(fitted.text, TITLE_BOX.right, TITLE_BOX.baseline);
}

function drawPanelValue(ctx, panel, value, { icon = null, iconFilter = COIN_ICON_FILTER } = {}) {
  if (value === null || value === undefined || value === '') return;

  const text = String(value);
  const baseline = panel.y + panel.height - 34;
  const right = panel.x + panel.width - 44;

  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = fontOf(NUMBER_FONT_SIZE, 800, text);

  // The balance keeps its usual right edge; the logo sits between the value
  // and that edge so the digit group never collides with it.
  const iconSpace = icon ? COIN_ICON_SIZE + COIN_ICON_GAP : 0;
  ctx.fillText(text, right - iconSpace, baseline);

  if (!icon) return;

  const centerY = baseline - NUMBER_FONT_SIZE * 0.34;

  // The official mark has very light facets; without a small saturation lift
  // the GIF palette merges them with the white digits, which reads as a hole.
  ctx.save();
  ctx.filter = iconFilter;
  ctx.drawImage(
    icon,
    right - COIN_ICON_SIZE,
    centerY - COIN_ICON_SIZE / 2,
    COIN_ICON_SIZE,
    COIN_ICON_SIZE,
  );
  ctx.restore();
}

function drawXpBar(ctx, progress, accent = FILL_COLOR) {
  const ratio = Math.max(0, Math.min(1, Number(progress) / 100));

  ctx.save();
  roundedRect(ctx, TRACK);
  ctx.clip();

  // Repaint the empty track first: the template may carry a baked fill, and
  // covering it keeps 0% truly empty.
  ctx.fillStyle = TRACK_COLOR;
  ctx.fillRect(TRACK.x, TRACK.y, TRACK.width, TRACK.height);

  if (ratio > 0) {
    ctx.fillStyle = accent;
    ctx.fillRect(TRACK.x, TRACK.y, Math.max(TRACK.radius, TRACK.width * ratio), TRACK.height);
  }

  ctx.restore();

  // "37 / 100" sits just above the right end of the bar.
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.font = fontOf(26, 600, '100');
  ctx.fillText(`${progress} / 100`, TRACK.x + TRACK.width, TRACK.y - 18);
}

/** "5 نوفمبر 2026" in the bot's time zone. */
function formatCardDate(ms) {
  if (!ms) return '—';

  const { year, month, day } = zonedDate(new Date(ms), config.timezone);
  return formatArabicDate(year, month, day);
}

/** "قبل 12 دقيقة", "قبل 3 أيام", or the date when it is older than a month. */
function formatAgo(ms, now = Date.now()) {
  if (!ms) return 'ما فيه نشاط بعد';

  const diff = Math.max(0, now - ms);
  const minutes = Math.floor(diff / 60_000);

  if (minutes < 1) return 'الآن';
  if (minutes < 60) return `قبل ${formatArabicCount(minutes, 'minute')}`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `قبل ${formatArabicCount(hours, 'hour')}`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `قبل ${formatArabicCount(days, 'day')}`;

  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return `قبل ${formatArabicCount(weeks, 'week')}`;
  }

  return formatCardDate(ms);
}

/** Voice totals stay short enough for a card tile. */
function formatCardVoice(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));

  if (!total) return '—';
  if (total < 60) return formatArabicCount(total, 'second');

  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);

  if (days > 0) return formatArabicCount(days, 'day');
  if (hours > 0) return formatArabicCount(hours, 'hour');
  return formatArabicCount(Math.max(1, minutes), 'minute');
}

/** Age today, not the age the member turns at their next birthday. */
function currentAge(year, month, day, timeZone, now = new Date()) {
  const today = zonedDate(now, timeZone);
  let age = today.year - year;
  const birthdayDay = effectiveDay(today.year, month, day);

  if (today.month < month || (today.month === month && today.day < birthdayDay)) {
    age -= 1;
  }

  return Math.max(0, age);
}

/** Lifts a very dark role colour so its dot is visible on the dark panel. */
function accentColor(color) {
  if (typeof color !== 'string') return '#a9adb8';

  const hex = color.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return '#a9adb8';

  const [r, g, b] = [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

  if (luminance >= 0.32) return color;

  const lift = (value) => Math.round(value + (255 - value) * 0.45);
  return `rgb(${lift(r)}, ${lift(g)}, ${lift(b)})`;
}

/** White text with a soft dark halo, so it reads on the clouds and the rainbow. */
function drawInkText(
  ctx,
  value,
  x,
  y,
  { size, weight, color = STATUS_INK, align = 'left', baseline = 'alphabetic' },
) {
  const text = ARABIC.test(String(value)) ? `${RLM}${value}` : String(value);

  ctx.save();
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.fillStyle = color;
  ctx.font = fontOf(size, weight, text);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 1;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawStatusDivider(ctx, y) {
  ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
  ctx.fillRect(STATUS_LEFT, y, STATUS_WIDTH, 1);
}

function drawStatTile(ctx, { x, y }, label, value) {
  const width = (STATUS_WIDTH - 14) / 2;
  const height = 106;

  ctx.save();
  roundedRect(ctx, { x, y, width, height, radius: 16 });
  ctx.fillStyle = STATUS_GLASS;
  ctx.fill();
  ctx.strokeStyle = STATUS_EDGE;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  drawInkText(ctx, label, x + 18, y + 34, { size: 18, weight: 700, color: STATUS_LABEL });

  const fitted = fitText(ctx, value, {
    size: 44,
    weight: 800,
    maxWidth: width - 36,
    minSize: 22,
  });

  drawInkText(ctx, fitted.text, x + 18, y + 84, { size: fitted.size, weight: 800 });
}

function drawRolePill(ctx, role, x, y, maxWidth) {
  const name = fitText(ctx, role.name, {
    size: 20,
    weight: 600,
    maxWidth: maxWidth - 44,
    minSize: 14,
  });
  const width = Math.min(maxWidth, Math.ceil(name.width) + 44);

  ctx.save();
  roundedRect(ctx, { x, y, width, height: 34, radius: 17 });
  ctx.fillStyle = STATUS_GLASS;
  ctx.fill();
  ctx.strokeStyle = STATUS_EDGE;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(x + 17, y + 17, 5, 0, Math.PI * 2);
  ctx.fillStyle = accentColor(role.color);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  drawInkText(ctx, name.text, x + 30, y + 18, {
    size: name.size,
    weight: 600,
    baseline: 'middle',
  });

  return width;
}

/**
 * The member-status block in the empty lower-left area: presence, activity,
 * totals, dates, roles, and the opt-in birthday line. Every value is optional;
 * the layout keeps fixed anchors so the card does not jump between members.
 */
function drawStatusPanel(ctx, status) {
  const now = Date.now();
  const presenceStatus = PRESENCE[status.presence?.status] ? status.presence.status : 'offline';
  const streaming = Boolean(status.presence?.streaming);
  const presence = PRESENCE[streaming ? 'streaming' : presenceStatus];
  const active = presenceStatus !== 'offline';
  const lastSeen = active
    ? 'نشط الآن'
    : formatAgo(status.lastActiveAt ?? status.lastMessageAt, now);

  drawInkText(ctx, 'حالة العضو', STATUS_LEFT, 346, {
    size: 19,
    weight: 700,
    color: STATUS_LABEL,
  });

  // Last seen shares the presence line, right-aligned.
  drawInkText(ctx, lastSeen, STATUS_RIGHT, 398, {
    size: 20,
    weight: 600,
    color: 'rgba(255, 255, 255, 0.72)',
    align: 'right',
  });
  ctx.font = fontOf(20, 600, lastSeen);
  const lastSeenWidth = ctx.measureText(lastSeen).width;

  const label = fitText(ctx, presence.label, {
    size: 46,
    weight: 700,
    maxWidth: STATUS_WIDTH - lastSeenWidth - 34,
    minSize: 26,
  });

  drawInkText(ctx, label.text, STATUS_LEFT + 28, 402, { size: label.size, weight: 700 });

  ctx.save();
  ctx.beginPath();
  ctx.arc(STATUS_LEFT + 9, 389, 9, 0, Math.PI * 2);
  ctx.fillStyle = presence.color;
  ctx.shadowColor = presence.color;
  ctx.shadowBlur = 14;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  if (status.presence?.customStatus) {
    const custom = fitText(ctx, status.presence.customStatus, {
      size: 25,
      weight: 500,
      maxWidth: STATUS_WIDTH,
      minSize: 16,
    });

    drawInkText(ctx, custom.text, STATUS_LEFT, 440, {
      size: custom.size,
      weight: 500,
      color: 'rgba(255, 255, 255, 0.9)',
    });
  }

  if (status.presence?.activity) {
    const activity = fitText(ctx, status.presence.activity, {
      size: 23,
      weight: 500,
      maxWidth: STATUS_WIDTH,
      minSize: 15,
    });

    drawInkText(ctx, activity.text, STATUS_LEFT, 470, {
      size: activity.size,
      weight: 500,
      color: STATUS_DIM,
    });
  }

  drawStatusDivider(ctx, 492);

  const tileY = 512;
  const tileWidth = (STATUS_WIDTH - 14) / 2;

  drawStatTile(ctx, { x: STATUS_LEFT, y: tileY }, 'الرسائل', formatNumber(status.messages));
  drawStatTile(
    ctx,
    { x: STATUS_LEFT + tileWidth + 14, y: tileY },
    'وقت الصوت',
    formatCardVoice(status.voiceSeconds),
  );

  let rowY = 664;

  for (const [labelText, value] of [
    ['الانضمام', formatCardDate(status.joinedAt)],
    ['إنشاء الحساب', formatCardDate(status.createdAt)],
  ]) {
    drawInkText(ctx, labelText, STATUS_LEFT, rowY, {
      size: 19,
      weight: 700,
      color: STATUS_LABEL,
    });

    const fitted = fitText(ctx, value, {
      size: 29,
      weight: 600,
      maxWidth: STATUS_WIDTH - 154,
      minSize: 18,
    });

    drawInkText(ctx, fitted.text, STATUS_RIGHT, rowY, {
      size: fitted.size,
      weight: 600,
      align: 'right',
    });
    rowY += 50;
  }

  const roles = Array.isArray(status.roles) ? status.roles : [];
  const birthday = status.birthday ?? null;
  const hasBirthday = Boolean(birthday?.month);
  // A birthday block always closes the panel, so the card never ends in a void.
  // The placeholder reports the member's own visibility choice without leaking
  // the date itself.
  const blockTop = hasBirthday ? 874 : 916;
  const rolesTop = 756;
  const rolesBottom = blockTop - 16;

  // Measure the pills first so a short roles list can be centred in the space
  // instead of leaving a hole above the birthday block.
  const positions = [];
  let measureX = STATUS_LEFT;
  let measureRow = 0;

  for (const role of roles) {
    if (positions.length >= 8) break;

    ctx.font = fontOf(20, 600, role.name);
    const width = Math.min(STATUS_WIDTH, ctx.measureText(role.name).width + 44);

    if (measureX > STATUS_LEFT && measureX + width > STATUS_RIGHT) {
      measureX = STATUS_LEFT;
      measureRow += 1;
    }

    positions.push({ role, x: measureX, row: measureRow });
    measureX += width + 10;
  }

  const maxRows = Math.max(1, Math.floor((rolesBottom - rolesTop - 14) / 42));
  const rows = Math.min(
    positions.length ? Math.max(...positions.map((position) => position.row)) + 1 : 0,
    maxRows,
  );
  const rolesHeight = rows > 0 ? 14 + rows * 42 : 48;
  const rolesStart = rolesTop + Math.max(0, (rolesBottom - rolesTop - rolesHeight) / 2);

  drawInkText(ctx, 'أعلى الرتب', STATUS_LEFT, rolesStart + 6, {
    size: 19,
    weight: 700,
    color: STATUS_LABEL,
  });

  let drawn = 0;

  for (const { role, x, row } of positions) {
    if (row >= rows) break;
    drawRolePill(ctx, role, x, rolesStart + 22 + row * 42, STATUS_WIDTH);
    drawn += 1;
  }

  if (drawn === 0) {
    drawInkText(ctx, 'ما فيه رتب', STATUS_LEFT, rolesStart + 40, {
      size: 20,
      weight: 500,
      color: STATUS_DIM,
    });
  }

  drawStatusDivider(ctx, blockTop);

  drawInkText(ctx, 'عيد الميلاد', STATUS_LEFT, blockTop + 24, {
    size: 18,
    weight: 700,
    color: STATUS_LABEL,
  });

  if (!hasBirthday) {
    const placeholder = status.birthdayHidden ? 'مخفي من العضو' : 'ما انشارك';

    drawInkText(ctx, placeholder, STATUS_LEFT, blockTop + 58, {
      size: 22,
      weight: 500,
      color: STATUS_DIM,
    });
    return;
  }

  const date = formatArabicDate(birthday.year ?? null, birthday.month, birthday.day);
  const age =
    birthday.year && birthday.timezone
      ? currentAge(birthday.year, birthday.month, birthday.day, birthday.timezone, now)
      : null;
  const dateText = fitText(ctx, date, {
    size: 30,
    weight: 700,
    maxWidth: age === null ? STATUS_WIDTH : STATUS_WIDTH - 108,
    minSize: 20,
  });

  drawInkText(ctx, dateText.text, STATUS_LEFT, blockTop + 58, {
    size: dateText.size,
    weight: 700,
  });

  if (age !== null) {
    drawInkText(ctx, formatArabicCount(age, 'year'), STATUS_RIGHT, blockTop + 58, {
      size: 21,
      weight: 600,
      color: STATUS_LABEL,
      align: 'right',
    });
  }

  if (birthday.timezone) {
    const zone = fitText(ctx, birthday.timezone, {
      size: 20,
      weight: 500,
      maxWidth: STATUS_WIDTH,
      minSize: 14,
    });

    drawInkText(ctx, zone.text, STATUS_LEFT, blockTop + 88, {
      size: zone.size,
      weight: 500,
      color: STATUS_DIM,
    });
  }
}

/**
 * Everything that sits on top of the background: avatar, name and values. The
 * same routine paints the still card and the static layer of an animated one.
 */
function drawCardContent(ctx, { member, avatar, stats, status, background, coin = null, coinFilter = COIN_ICON_FILTER }) {
  drawAvatar(ctx, avatar, member);
  drawName(ctx, member);

  drawTitle(ctx, stats.title);
  drawPanelValue(ctx, PANELS.coins, formatNumber(stats.coins), { icon: coin, iconFilter: coinFilter });
  drawPanelValue(ctx, PANELS.level, stats.level);
  drawPanelValue(ctx, PANELS.rank, stats.rank ? `#${stats.rank}` : '');
  drawPanelValue(ctx, PANELS.vex, formatNumber(stats.vex));
  drawPanelValue(ctx, PANELS.nightmare, formatNumber(stats.nightmare));
  drawPanelValue(ctx, PANELS.punishments, formatNumber(stats.punishments));
  drawPanelValue(ctx, PANELS.behavior, formatNumber(stats.goodBehavior));
  drawXpBar(ctx, stats.progress, background?.theme?.accent ?? FILL_COLOR);

  if (status) drawStatusPanel(ctx, status);
}

/**
 * Rebuilds the card on top of every frame of an animated wallpaper.
 *
 * The chrome and text never change between frames, so they are drawn once at
 * full size and downscaled to the animation's resolution. Each decoded
 * wallpaper frame is then composited underneath that static layer and encoded
 * natively, keeping the source timing and frame count.
 *
 * The uploaded animation is stored at its final size (800 px floor, 1280 px
 * ceiling, or smaller only when the byte cap demanded it), so the render starts
 * at that stored width and never re-upscales it: the card would exceed the cap
 * again, and the extra encode would delay every profile view. If the card's
 * chrome pushes the finished file past Discord's limit, the width steps down
 * while the duration and fps stay untouched. Returns null when the animation
 * cannot be read or even the smallest step is too large, so the caller falls
 * back to the still card.
 */
async function renderAnimatedCard({ gifPath, avatar, member, stats, status, background, coin }) {
  let bytes;

  try {
    bytes = await readFile(gifPath);
  } catch {
    return null;
  }

  const info = readGifInfo(bytes);

  if (!info || info.frames < 2) return null;

  const full = createCanvas(CARD_WIDTH, CARD_HEIGHT);
  const fullCtx = full.getContext('2d');
  drawCustomChrome(fullCtx);
  drawCardContent(fullCtx, {
    member,
    avatar,
    stats,
    status,
    background,
    coin,
    coinFilter: ANIMATED_COIN_FILTER,
  });

  const widths = [info.width, ...ANIMATED_STEP_WIDTHS.filter((width) => width < info.width)];

  try {
    for (const width of widths) {
      const height = Math.max(2, Math.round((width * info.height) / info.width));
      const overlay = createCanvas(width, height);
      overlay.getContext('2d').drawImage(full, 0, 0, width, height);

      const frame = createCanvas(width, height);
      const frameCtx = frame.getContext('2d');
      const encoder = new GifEncoder(width, height, {
        repeat: 0,
        quality: ANIMATED_QUALITY,
      });

      const result = await eachGifFrame(
        bytes,
        (source, delay) => {
          frameCtx.fillStyle = '#101218';
          frameCtx.fillRect(0, 0, width, height);
          drawCover(frameCtx, source, width, height);
          frameCtx.drawImage(overlay, 0, 0);

          const raw = frameCtx.getImageData(0, 0, width, height).data;
          encoder.addFrame(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), width, height, {
            delay,
          });
        },
        { maxFrames: info.frames, maxDurationMs: ANIMATED_MAX_DURATION_MS },
      );

      if (!result || result.frames < 2) return null;

      const buffer = encoder.finish();

      if (buffer.length <= ANIMATED_MAX_BYTES) return buffer;

      logger.info(
        `Animated card at ${width}x${height} is ${(buffer.length / (1024 * 1024)).toFixed(1)} MB; stepping down`,
      );
    }

    return null;
  } catch (error) {
    logger.warn(`Could not animate the wallpaper at ${gifPath}: ${error.message}`);
    return null;
  }
}

/**
 * Renders the profile card and returns `{ buffer, extension }`.
 *
 * `extension` is `gif` for an animated wallpaper and `png` otherwise, so the
 * caller can name the Discord attachment correctly.
 *
 * `stats` comes from profile-store.profileStats and already contains the
 * derived rank, level, XP and punishment values. `status` is optional so older
 * callers keep working; when present it fills the lower-left member panel.
 * `background` is the descriptor from profile-backgrounds.resolveBackground:
 * a tier treatment, a custom wallpaper, or the classic template.
 */
export async function renderProfileCard(args) {
  const key = await renderCacheKey(args);
  const cached = cachedRender(key);

  if (cached) return cached;

  // Two members opening the same profile at once should share one render
  // instead of queueing for a second identical GIF encode.
  const inflight = inflightRenders.get(key);

  if (inflight) return inflight;

  const task = (async () => {
    await acquireRenderSlot();

    try {
      const result = await renderProfileCardNow(args);
      storeRender(key, result);
      return result;
    } finally {
      releaseRenderSlot();
    }
  })().finally(() => inflightRenders.delete(key));

  inflightRenders.set(key, task);
  return task;
}

async function renderProfileCardNow({ member, stats, status = null, background = null }) {
  ensureFonts();

  const [{ image, custom, authored, gifPath }, avatar, coin] = await Promise.all([
    backgroundImageFor(background),
    loadAvatar(member.avatarUrl),
    loadCoinIcon(),
  ]);

  if (gifPath) {
    const animated = await renderAnimatedCard({
      gifPath,
      avatar,
      member,
      stats,
      status,
      background,
      coin,
    });

    if (animated) return { buffer: animated, extension: 'gif' };
  }

  const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = canvas.getContext('2d');

  if (custom) {
    drawCustomBase(ctx, image);
  } else {
    ctx.drawImage(image, 0, 0, CARD_WIDTH, CARD_HEIGHT);

    // Authored tier art already carries its own palette.
    if (!authored) applyTheme(ctx, background?.theme);
  }

  drawCardContent(ctx, { member, avatar, stats, status, background, coin });

  // The bundled template no longer bakes its labels, so draw them here.
  if (!custom && !authored) drawTemplateLabels(ctx);

  return { buffer: canvas.toBuffer('image/png'), extension: 'png' };
}
