import { DiscordSDK } from '../vendor/discord-sdk.js';

const $ = (selector) => document.querySelector(selector);
const base = location.hostname.endsWith('discordsays.com') ? '/.proxy' : '';

const state = {
  sdk: null,
  token: null,
  guildId: null,
  data: null,
  filter: 'all',
  bgFilter: 'all',
  search: '',
  image: null,
  imageName: null,
  backgroundImage: null,
  backgroundImageName: null,
  characterImage: null,
  characterImageName: null,
  sheet: null,
  bid: null,
  auctionTimer: null,
  auctionClosing: false,
  ticketFeatured: false,
  demo: false,
  busy: false,
};

const CUSTOM_ID = 'custom';

// Mirrors MONTHLY_RENT_FACTOR in src/services/store.js: a month of a weekly
// rental costs the same as three and a half weeks.
const MONTHLY_RENT_FACTOR = 3.5;

// The general tab folds the five cosmetic categories into one shelf.
const GENERAL_TYPES = new Set(['xp', 'behavior', 'title', 'role', 'emoji']);

// Services that are not a cosmetic of their own kind share one tab.
const EXTRA_TYPES = new Set(['nickname', 'voice', 'lottery', 'room']);

// Motion respects the member's reduced-motion preference everywhere.
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

// Card entrance stagger: 35ms per card, capped after the first 12 cards.
const STAGGER_STEP = 35;
const STAGGER_CAP = 12;

function staggerAttr(index) {
  const delay = Math.min(Math.max(0, index), STAGGER_CAP - 1) * STAGGER_STEP;
  return ` style="--stagger: ${delay}ms"`;
}

const TABS = [
  { id: 'all', label: 'عام' },
  { id: 'extras', label: 'خدمات' },
  { id: 'background', label: 'الخلفيات' },
  { id: 'character', label: 'الشخصيات' },
];

// Sub-filters for the backgrounds tab, in RTL order.
const BG_FILTERS = [
  { id: 'all', label: 'الكل' },
  { id: 'sale', label: 'تخفيضات' },
  { id: 'mine', label: 'خلفياتي' },
  { id: 'levels', label: 'المستويات' },
];

// The server sends rarity as a key; the card and the sheet show this label.
const RARITIES = {
  common: 'عادي',
  rare: 'نادر',
  epic: 'ملحمي',
  legendary: 'أسطوري',
};

function rarityLabel(rarity) {
  return RARITIES[rarity] ?? RARITIES.common;
}

const REASONS = {
  unknown: 'هذا العنصر ما عاد موجود.',
  disabled: 'هذا العنصر مقفّل في هذا السيرفر.',
  unpriced: 'هذا العنصر ما له سعر إلى الآن.',
  limit: 'وصلت الحد الأقصى من هذا العنصر.',
  funds: 'كوينزك ما تكفي.',
  level: 'مستواك ما وصل لهذا بعد.',
  custom: 'ارفع خلفية مخصصة أول.',
  action: 'طلب غير معروف.',
  name: 'تأكد من الاسم اللي كتبته.',
  color: 'هذا اللون مو صحيح.',
  image: 'اختر صورة PNG أو JPEG أو WebP أو GIF.',
  size: 'الصورة كبيرة (الحد 256 كيلوبايت).',
  dimensions: 'أبعاد الصورة صغيرة أو كبيرة زيادة.',
  price: 'السعر لازم يكون رقم صحيح من الكوينز.',
  pending: 'عندك حجز معلّق أصلاً.',
  slots: 'ما فيه أماكن فاضية للإيموجي في السيرفر.',
  'no-rent': 'هذا العنصر ما ينفع إيجار.',
  owned: 'عندك هذا العنصر دائمًا، فما تحتاج تأجره.',
  'not-rented': 'ما عندك إيجار شغّال لهذا العنصر.',
  hidden: 'هذي القطعة مو معروضة هذا الأسبوع. رف جديد كل جمعة.',
  permission: 'البوت ما عنده الصلاحية المطلوبة.',
  delivery: 'ديسكورد رفض العملية، ورجّعنا كوينزك.',
  guild: 'البوت مو في هذا السيرفر.',
  member: 'أنت مو عضو في هذا السيرفر.',
  database: 'ما انخصم شي. جرّب مرة ثانية.',
  auth: 'جلستك انتهت. افتح المتجر من جديد.',
  server: 'صار خطأ في المتجر. جرّب مرة ثانية.',
};

/* ── Small helpers ────────────────────────────────────────────────────────── */

function format(value) {
  // LRI/PDI isolate the number inside RTL sentences (including commas).
  return `\u2066${new Intl.NumberFormat('en-US').format(Number(value) || 0)}\u2069`;
}

/** Rent periods are days in the data, or hours for rooms; members read them in words. */
function rentPeriod(days, hours = null) {
  const hourCount = Number(hours) || 0;

  if (hourCount > 0) {
    if (hourCount === 1) return 'ساعة';
    if (hourCount === 2) return 'ساعتين';
    if (hourCount === 24) return 'يوم';
    return `${format(hourCount)} ${hourCount >= 3 && hourCount <= 10 ? 'ساعات' : 'ساعة'}`;
  }

  const count = Number(days) || 0;

  if (count === 7) return 'أسبوع';
  if (count === 30) return 'شهر';

  return `${format(count)} يوم`;
}

function dateLabel(ms) {
  return new Date(Number(ms)).toLocaleDateString('ar', {
    day: 'numeric',
    month: 'long',
    numberingSystem: 'latn',
  });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function searchQuery() {
  return String(state.search ?? '').trim().toLowerCase();
}

function matchesSearch(name, query = searchQuery()) {
  return !query || String(name ?? '').toLowerCase().includes(query);
}

function coinSvg() {
  return `<img class="coin-icon" src="${base}/assets/coin.png" alt="" aria-hidden="true" />`;
}

let glyphSeq = 0;

function glyph(type) {
  const gradientId = `glyph-grad-${++glyphSeq}`;
  const open = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="url(#${gradientId})">`;
  const defs = `<defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="glyph-stop-hi"/><stop offset="0.48" class="glyph-stop-mid"/><stop offset="1" class="glyph-stop-lo"/></linearGradient></defs>`;
  const shapes = {
    xp: '<path d="M13.2 1.8 4.6 13.1c-.3.4 0 .9.5.9h5.1l-1.3 8.2c-.1.6.6.9 1 .5l8.5-11.3c.3-.4 0-.9-.5-.9h-5.1l1.3-8.2c.1-.6-.6-.9-.9-.5Z"/>',
    behavior:
      '<path d="M12 21s-8.2-4.9-9.8-9.6C1.1 7.7 3.5 4.5 7 4.5c2 0 3.4 1.1 5 3 1.6-1.9 3-3 5-3 3.5 0 5.9 3.2 4.8 6.9C20.2 16.1 12 21 12 21Z"/>',
    title:
      '<path d="m12 2 2.6 6.7 7.2.5-5.5 4.6 1.8 7L12 16.9 5.9 20.8l1.8-7L2.2 9.2l7.2-.5L12 2Z"/>',
    role:
      '<path d="M3 8.2 7.2 11 12 5l4.8 6L21 8.2l-1.9 9.3H4.9L3 8.2Zm3.2 11h11.6v1.4H6.2v-1.4Z"/>',
    emoji:
      '<path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm0 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm-3.2 5.3a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6Zm6.4 0a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6ZM7.4 14.2h9.2a5 5 0 0 1-9.2 0Z"/>',
    background:
      '<path d="M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm1 13.2V19h14v-6.5l-3.8 3.4-3.6-3.6-6.6 3.9ZM8 6.2a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z"/>',
    character:
      '<path d="M12 2.5a4.2 4.2 0 1 1 0 8.4 4.2 4.2 0 0 1 0-8.4Zm0 10.2c4.6 0 8.3 2.5 8.3 5.6V21H3.7v-2.7c0-3.1 3.7-5.6 8.3-5.6Z"/>',
    nickname:
      '<path d="M5 3h9.4a3 3 0 0 1 3 3v4.6l-2 2V7.2A1.2 1.2 0 0 0 14.2 6H5a1.2 1.2 0 0 0-1.2 1.2v9.6A1.2 1.2 0 0 0 5 18h4.7l2 2H5a3.2 3.2 0 0 1-3.2-3.2V6.2A3.2 3.2 0 0 1 5 3Z"/><path d="m20.4 8.6-9.5 9.5-3.6.8.8-3.6 9.5-9.5a2 2 0 0 1 2.8 2.8Zm-2.8-1.3-1.1 1.1 1.3 1.3 1.1-1.1-1.3-1.3Z"/>',
    voice:
      '<path d="M12 2.4a3.2 3.2 0 0 1 3.2 3.2v5.6a3.2 3.2 0 0 1-6.4 0V5.6A3.2 3.2 0 0 1 12 2.4Z"/><path d="M5.7 10.8h2v.7a4.3 4.3 0 0 0 8.6 0v-.7h2v.7a6.3 6.3 0 0 1-5.3 6.2v2.9h3.4v2H7.6v-2H11v-2.9a6.3 6.3 0 0 1-5.3-6.2v-.7Z"/>',
    lottery:
      '<path fill-rule="evenodd" d="M4.2 5h15.6A1.7 1.7 0 0 1 21.5 6.7v3.2a2.1 2.1 0 0 0 0 4.2v3.2a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7v-3.2a2.1 2.1 0 0 0 0-4.2V6.7A1.7 1.7 0 0 1 4.2 5Zm4 3.6v1.5h1.5V8.6H8.2Zm0 3.4v1.5h1.5V12H8.2Zm0 3.4v1.5h1.5v-1.5H8.2Zm5.2-5.3.9 2 2.2.3-1.6 1.5.4 2.2-2-1-2 1 .4-2.2-1.6-1.5 2.2-.3.9-2Z"/>',
    room: '<path d="M5 3h14a1 1 0 0 1 1 1v17h-6v-5h-4v5H4V4a1 1 0 0 1 1-1Zm3 4v2h2V7H8Zm4 0v2h2V7h-2ZM8 11v2h2v-2H8Zm4 0v2h2v-2h-2Z"/>',
  };

  return `${open}${defs}${shapes[type] ?? shapes.background}</svg>`;
}

function glyphMedallion(type) {
  return `<span class="glyph-medallion">${glyph(type)}</span>`;
}

function setBoot(text) {
  $('#boot-text').textContent = text;
}

function showFatal(message) {
  $('#boot').hidden = false;
  $('#app').hidden = true;
  setBoot(message);
  $('#boot-retry').hidden = false;
}

function showApp() {
  $('#boot').hidden = true;
  $('#app').hidden = false;
  // A retry after a failed load can leave the page scrolled mid-way.
  window.scrollTo(0, 0);

  if (state.data) {
    requestAnimationFrame(() => {
      syncTabMask();
      positionTabIndicator(false);
    });
  }
}

let toastTimer;

function toast(message, kind = '') {
  const el = $('#toast');

  el.textContent = message;
  el.className = `toast ${kind}`.trim();
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3400);
}

async function api(path, { method = 'GET', body, auth = true } = {}) {
  const headers = {};

  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;

  let response;

  try {
    response = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('ما وصلنا للمتجر. تأكد من اتصالك.');
  }

  const payload = await response.json().catch(() => ({}));

  if (!response.ok && !payload.reason) {
    throw new Error(payload.message || `فشل الطلب (${response.status}).`);
  }

  return payload;
}

/* ── Boot ─────────────────────────────────────────────────────────────────── */

/** Fails a stuck promise (e.g. a silent SDK handshake) with a retryable error. */
function withTimeout(promise, ms, message) {
  let timer;

  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function boot() {
  $('#boot-retry').hidden = true;

  try {
    if (new URLSearchParams(location.search).has('demo')) {
      state.demo = true;
      state.data = demoData();
      showApp();
      render();
      return;
    }

    setBoot('نتصل بديسكورد…');
    const config = await api('/api/config', { auth: false });

    if (!config.enabled) {
      throw new Error('متجر الأكتفتي مو مفعّل لهذا البوت.');
    }

    const sdk = new DiscordSDK(config.client_id);
    await withTimeout(
      sdk.ready(),
      20_000,
      'ديسكورد ما رد على الاتصال. سكّر المتجر وافتحه من جديد.',
    );

    setBoot('نتأكد من حسابك…');
    const { code } = await sdk.commands.authorize({
      client_id: config.client_id,
      response_type: 'code',
      state: '',
      prompt: 'none',
      scope: ['identify', 'guilds'],
    });

    const token = await api('/api/token', {
      method: 'POST',
      auth: false,
      body: { code },
    });

    if (!token.access_token) throw new Error('ديسكورد ما رجّع جلسة.');

    await sdk.commands.authenticate({ access_token: token.access_token });

    state.sdk = sdk;
    state.token = token.access_token;
    state.guildId = sdk.guildId;

    if (!state.guildId) throw new Error('افتح المتجر من داخل سيرفر، مو من الخاص.');

    setBoot('نحمّل المتجر…');
    await loadStore();
    showApp();
  } catch (error) {
    console.error(error);
    showFatal(error?.message || 'ما قدرنا نفتح المتجر.');
  }
}

async function loadStore() {
  const response = await api(`/api/store?guildId=${encodeURIComponent(state.guildId)}`);

  if (!response.ok) throw new Error(response.message || 'ما قدرنا نحمّل المتجر.');

  state.data = response.data;
  render();
}

/* ── Render ───────────────────────────────────────────────────────────────── */

function render() {
  const data = state.data;
  if (!data) return;

  $('#guild-name').textContent = data.guild.name;
  const icon = $('#guild-icon');

  if (data.guild.icon) {
    icon.innerHTML = `<img src="${escapeHtml(data.guild.icon)}" alt="">`;
  } else {
    icon.textContent = (data.guild.name || 'م').slice(0, 1).toUpperCase();
  }

  $('#balance').textContent = format(data.balance);
  $('#avatar').src = data.user.avatar;
  $('#user-name').textContent = data.user.name;
  $('#user-level').textContent = `المستوى ${format(data.level)}`;

  renderAuction();
  renderTabs();
  renderRotationNote();
  renderGrid();
}

/**
 * The shelf note sits between the auction and the tabs. It explains why the
 * catalogue looks short and when the rest comes back, so a member never thinks
 * an item was deleted.
 */
function renderRotationNote() {
  const section = $('#rotation-note');
  const rotation = state.data?.rotation ?? null;

  if (!rotation?.enabled) {
    section.hidden = true;
    section.innerHTML = '';
    return;
  }

  const manual = rotation.mode === 'manual';
  const hidden = !manual && rotation.hideRest;
  const parts = [
    manual
      ? `رف الجمعة · <strong>${escapeHtml(rotation.name || 'دورة')}</strong>`
      : 'رف الأسبوع',
    `<strong>${format(rotation.slots)}</strong> منتجات`,
    rotation.discounted > 0 ? `${format(rotation.discounted)} منها بخصم` : 'بلا خصومات',
  ];
  const tail = [
    hidden ? 'رف جديد كل جمعة' : 'باقي المتجر ظاهر',
    rotation.end ? `ينتهي ${dateLabel(rotation.end)}` : null,
    rotation.relaxed ? 'فيه قطع رجعت من الحجز' : null,
  ].filter(Boolean);

  section.hidden = false;
  section.innerHTML = `
    <span class="rotation-tag">${parts.join(' · ')}</span>
    <span class="rotation-tail">${tail.map(escapeHtml).join(' · ')}</span>
  `;
}

/* ── Auction ──────────────────────────────────────────────────────────────── */

function timeLeft(endsAt) {
  const ms = Math.max(0, Number(endsAt) - Date.now());

  if (ms === 0) return 'انتهى';

  const totalMinutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours > 0) return `${hours}س ${String(minutes).padStart(2, '0')}د`;
  return `${minutes}د`;
}

const SHOWCASE_RARITY = { legendary: 3, epic: 2, rare: 1, common: 0 };

function lotteryTicketItem() {
  return (
    (state.data?.items ?? []).find(
      (item) => item && (item.type === 'lottery' || item.key === 'lottery-ticket'),
    ) ?? null
  );
}

function featuredExtrasItems() {
  const ticket = state.ticketFeatured ? lotteryTicketItem() : null;

  return (state.data?.items ?? []).filter(
    (item) => item && EXTRA_TYPES.has(item.type) && item !== ticket,
  );
}

function ticketStubHtml(item) {
  const price = Number(item.price) || 0;

  return `<button type="button" class="ticket-stub" data-ticket-buy aria-label="شراء تذكرة يانصيب">
    <span class="ticket-surface">
      <span class="ticket-main">
        <span class="ticket-emblem" aria-hidden="true">
          <svg viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="ticket-emblem-gold" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#fbe7b4"/>
                <stop offset="0.5" stop-color="#e9b95c"/>
                <stop offset="1" stop-color="#b77d28"/>
              </linearGradient>
            </defs>
            <circle cx="24" cy="24" r="22" fill="rgba(8, 14, 28, 0.55)" stroke="rgba(247, 214, 143, 0.42)" stroke-width="1.2"/>
            <path d="M12 16.5h24a2 2 0 0 1 2 2v4a2.5 2.5 0 0 0 0 5v4a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2v-4a2.5 2.5 0 0 0 0-5v-4a2 2 0 0 1 2-2Z" fill="url(#ticket-emblem-gold)"/>
            <path d="M19.5 17v14" stroke="#131c30" stroke-width="1.3" stroke-dasharray="2 2"/>
            <path d="m29.2 19.2 1.5 3 3.3.48-2.4 2.33.57 3.29-2.97-1.56-2.97 1.56.57-3.29-2.4-2.33 3.3-.48 1.5-3Z" fill="#131c30"/>
          </svg>
        </span>
        <span class="ticket-copy">
          <span class="ticket-tags">
            <span class="ticket-tag">سحب</span>
            <span class="ticket-tag ticket-tag-luck">حظ</span>
          </span>
          <strong class="ticket-title">تذكرة يانصيب</strong>
          <span class="ticket-sub">جرّب حظك في السحب القادم</span>
        </span>
      </span>
      <span class="ticket-stub-side">
        <span class="ticket-cta">
          <span class="ticket-cta-label">اشترِ تذكرة</span>
          <span class="ticket-cta-price">${coinSvg()}<span>${format(price)}</span></span>
        </span>
      </span>
    </span>
  </button>`;
}

function wireTicketStub(section) {
  const button = section.querySelector('[data-ticket-buy]');
  if (!button) return;

  button.addEventListener('click', () => {
    const item = lotteryTicketItem();
    if (item) openItemSheet(item);
  });
}

function showcaseCandidates() {
  const data = state.data;
  if (!data) return [];

  const pool = [];

  for (const background of data.backgrounds ?? []) {
    if (!background || background.custom || !background.art) continue;
    pool.push({ kind: 'background', item: background });
  }

  for (const character of data.characters ?? []) {
    if (!character || !character.art) continue;
    pool.push({ kind: 'character', item: character });
  }

  return pool
    .map((entry) => {
      const price = Number(entry.item.price) || 0;
      const rarity = SHOWCASE_RARITY[entry.item.rarity] ?? 0;
      const score = rarity * 10 + (entry.item.owned ? 0 : 2) + (price > 0 ? 1 : 0);
      return { ...entry, score };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (Number(b.item.price) || 0) - (Number(a.item.price) || 0),
    )
    .slice(0, 2);
}

function showcasePrice(item, kind) {
  if ((Number(item.price) || 0) > 0) {
    return priceMarkup(item.price, item.basePrice, item.discount);
  }

  if (kind === 'character') return '<span class="price free">مجانية</span>';
  if (item.id === 'default') return '<span class="price free">متاحة دائمًا</span>';

  return `<span class="price">المستوى ${format(item.level)}</span>`;
}

/**
 * When no live auction is running, the auction slot becomes a curated
 * storefront spotlight built from real artwork already in the catalogue.
 */
function renderShowcase(section) {
  const picks = showcaseCandidates();
  const ticket = lotteryTicketItem();
  const count = picks.length + (ticket ? 1 : 0);

  state.ticketFeatured = Boolean(ticket);

  if (picks.length === 0 && !ticket) {
    section.hidden = true;
    section.innerHTML = '';
    section.classList.remove('showcase', 'has-ticket');
    return;
  }

  section.hidden = false;
  section.classList.add('showcase');
  section.classList.remove('has-ticket');
  section.innerHTML = `
    <div class="showcase-head">
      <span class="showcase-kicker">مختارات المتجر</span>
      <span class="showcase-spark" aria-hidden="true">✦</span>
    </div>
    <div class="showcase-grid" data-count="${count}">
      ${ticket ? `<div class="showcase-ticket">${ticketStubHtml(ticket)}</div>` : ''}
      ${picks
        .map(({ kind, item }) => {
          const rarity = item.rarity ?? 'common';
          const art = escapeHtml(item.art);
          const id = escapeHtml(item.id);

          return `<article class="showcase-item rarity-${rarity}" style="--rarity: var(--${rarity})">
            <div class="showcase-art">
              <img src="${art}" alt="" loading="lazy" decoding="async">
            </div>
            <div class="showcase-info">
              <span class="rarity rarity-inline">${rarityLabel(rarity)}</span>
              <h3>${escapeHtml(item.name)}</h3>
              <div class="showcase-foot">
                ${showcasePrice(item, kind)}
                <button type="button" class="showcase-preview" data-showcase-kind="${kind}" data-showcase-id="${id}">معاينة</button>
              </div>
            </div>
          </article>`;
        })
        .join('')}
    </div>
  `;

  wireTicketStub(section);

  for (const button of section.querySelectorAll('.showcase-preview')) {
    button.addEventListener('click', () => {
      const kind = button.dataset.showcaseKind;
      const id = button.dataset.showcaseId;

      if (kind === 'background') {
        const background = state.data.backgrounds?.find((entry) => entry.id === id);
        if (background) openBackgroundSheet(background);
      } else if (kind === 'character') {
        const character = state.data.characters?.find((entry) => entry.id === id);
        if (character) openCharacterSheet(character);
      }
    });
  }
}

/**
 * The live lot sits above the tabs. It is a banner, not a tab, because only one
 * lot exists at a time and it disappears on its own when the clock ends.
 */
function renderAuction() {
  const section = $('#auction');
  const auction = state.data?.auction ?? null;

  if (state.auctionTimer) {
    clearInterval(state.auctionTimer);
    state.auctionTimer = null;
  }

  if (!auction) {
    renderShowcase(section);
    return;
  }

  section.classList.remove('showcase');

  const art = auction.art
    ? `<div class="auction-art" style="background-image:url('${escapeHtml(auction.art)}')"></div>`
    : '<div class="auction-art"></div>';
  const top = auction.currentBid
    ? `${format(auction.currentBid)} كوينز${auction.bidderName ? ` · ${escapeHtml(auction.bidderName)}` : ''}`
    : 'ما فيه مزايدة بعد';
  const mine = auction.mine ? `<span class="auction-mine">مزايدتك محجوزة: ${format(auction.mine)}</span>` : '';
  const ticket = lotteryTicketItem();

  state.ticketFeatured = Boolean(ticket);
  section.classList.toggle('has-ticket', Boolean(ticket));
  section.hidden = false;
  section.innerHTML = `
    ${art}
    <div class="auction-body">
      <span class="auction-tag">مزاد · <span id="auction-countdown"></span></span>
      <h2>${escapeHtml(auction.title)}</h2>
      <p>${escapeHtml(auction.description ?? '')}</p>
      <div class="auction-stats">
        <span>أعلى مزايدة: <strong>${top}</strong></span>
        <span>أقل مزايدة: <strong>${format(auction.minNext)}</strong></span>
        <span>${format(auction.bidCount)} مزايدة</span>
        ${mine}
      </div>
    </div>
    <button id="auction-bid" class="primary">زايد</button>
    ${ticket ? `<div class="auction-ticket">${ticketStubHtml(ticket)}</div>` : ''}
  `;

  $('#auction-bid').addEventListener('click', () => openBidSheet(auction));
  wireTicketStub(section);

  const tick = () => {
    const node = document.getElementById('auction-countdown');

    if (!node) return;

    const left = Number(auction.endsAt) - Date.now();

    node.textContent = left > 0 ? `ينتهي بعد ${timeLeft(auction.endsAt)}` : 'يتسكّر…';

    // Settlement runs on a 30-second tick; reload a little after the end so the
    // banner turns into the next lot (or disappears) without a manual refresh.
    if (left <= 0 && !state.auctionClosing && !state.demo) {
      state.auctionClosing = true;
      setTimeout(() => {
        state.auctionClosing = false;
        loadStore().catch(() => {});
      }, 35_000);
    }
  };

  tick();
  state.auctionTimer = setInterval(tick, 30_000);
}

const bidEls = {
  root: $('#bid-sheet'),
  title: $('#bid-title'),
  summary: $('#bid-summary'),
  amount: $('#bid-amount'),
  action: $('#bid-action'),
  note: $('#bid-note'),
};

/* ── Sheet transitions ───────────────────────────────────────────────────── */

const overlayClosers = new WeakMap();

function cancelOverlayClose(root) {
  const pending = overlayClosers.get(root);
  if (!pending) return;

  clearTimeout(pending.timer);
  pending.card.removeEventListener('transitionend', pending.onEnd);
  overlayClosers.delete(root);
}

function openOverlay(root) {
  cancelOverlayClose(root);
  root.classList.remove('is-closing');

  const wasHidden = root.hidden;
  root.hidden = false;

  if (wasHidden) {
    root.classList.remove('is-open');
    // Force a layout read so the closed state is painted before transitioning.
    void root.offsetWidth;
  }

  if (REDUCED_MOTION.matches) {
    root.classList.add('is-open');
    return;
  }

  requestAnimationFrame(() => {
    if (!root.hidden && !root.classList.contains('is-closing')) root.classList.add('is-open');
  });
}

function closeOverlay(root) {
  if (!root.hidden) {
    cancelOverlayClose(root);
    root.classList.remove('is-open');
    root.classList.add('is-closing');

    const card = root.querySelector('.sheet-card');
    const finish = () => {
      cancelOverlayClose(root);
      root.hidden = true;
      root.classList.remove('is-closing');
    };

    if (!card || REDUCED_MOTION.matches) {
      finish();
      return;
    }

    let done = false;
    const onEnd = (event) => {
      if (event.target !== card) return;
      if (event.propertyName !== 'transform' && event.propertyName !== 'opacity') return;
      if (done) return;
      done = true;
      finish();
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      finish();
    }, 420);

    overlayClosers.set(root, { timer, onEnd, card });
    card.addEventListener('transitionend', onEnd);
  }
}

function setBidNote(text, kind = '') {
  bidEls.note.textContent = text;
  bidEls.note.className = `sheet-note ${kind}`.trim();
}

function openBidSheet(auction) {
  state.bid = auction;
  bidEls.title.textContent = `زايد على ${auction.title}`;
  bidEls.summary.textContent = auction.currentBid
    ? `أعلى مزايدة حاليًا ${format(auction.currentBid)} كوينز. أقل مزايدة جديدة ${format(auction.minNext)}.`
    : `سعر البداية ${format(auction.startPrice)} كوينز.`;
  bidEls.amount.min = String(auction.minNext);
  bidEls.amount.value = String(auction.minNext);
  bidEls.action.textContent = 'احجز المزايدة';
  bidEls.action.disabled = false;
  setBidNote(
    'المبلغ ينخصم من رصيدك الحين كضمان، ويرجع كامل إذا زاد عليك أحد. ' +
      'ما تقدر تسحب مزايدتك بعد التأكيد.',
  );
  openOverlay(bidEls.root);
  bidEls.amount.focus?.();
}

function closeBidSheet() {
  closeOverlay(bidEls.root);
  state.bid = null;
  state.busy = false;
}

async function bidFromSheet() {
  const auction = state.bid;

  if (!auction) return;

  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد تزايد.', 'error');
    return;
  }

  const amount = Number.parseInt(bidEls.amount.value, 10);

  if (!Number.isInteger(amount) || amount < 1) {
    setBidNote('اكتب مبلغ صحيح أكبر من صفر.', 'error');
    return;
  }

  if (state.busy) return;
  state.busy = true;
  bidEls.action.disabled = true;
  bidEls.action.textContent = 'نحجز…';

  try {
    const result = await api('/api/auction/bid', {
      method: 'POST',
      body: { guildId: state.guildId, lotId: auction.id, amount },
    });

    if (!result.ok) {
      setBidNote(result.message || 'ما تمت المزايدة.', 'error');
      return;
    }

    state.data.balance = result.balance ?? state.data.balance;
    if (result.auction) state.data.auction = result.auction;

    closeBidSheet();
    render();
    toast(
      result.extended
        ? `انحجزت ${format(result.amount)} كوينز، وانمدّد المزاد بسبب مزايدة قريبة من النهاية.`
        : `انحجزت مزايدتك: ${format(result.amount)} كوينز.`,
    );
  } catch (error) {
    setBidNote(error?.message || 'ما قدرنا نرسل المزايدة.', 'error');
  } finally {
    state.busy = false;
    bidEls.action.disabled = false;
    bidEls.action.textContent = 'احجز المزايدة';
  }
}

function renderTabs() {
  const data = state.data;
  const reserve = data.reserve ?? {};
  const manager = Boolean(data.canManage);
  const characterCount = data.characters?.length ?? 0;
  // Managers always get the tab tools; members get it only when the manager
  // enabled the character category and there is something to show (featured or
  // owned), so an empty tab never appears.
  const charactersVisible = manager || characterCount > 0;
  const counts = {
    all: data.items.filter((item) => GENERAL_TYPES.has(item.type)).length,
    extras: featuredExtrasItems().length,
    background: data.backgrounds.length,
    character: charactersVisible
      ? characterCount +
        (manager ? (reserve.hasPending ? 1 : 0) + (reserve.enabled ? 1 : 0) + 2 : 0)
      : 0,
  };

  const visible = TABS.filter(
    (tab) =>
      (tab.id !== 'character' || charactersVisible) &&
      (tab.id === 'all' || counts[tab.id] > 0),
  );

  if (!visible.some((tab) => tab.id === state.filter)) state.filter = 'all';

  const rail = $('#tabs');

  rail.innerHTML =
    '<span class="tab-indicator" aria-hidden="true"></span>' +
    visible
      .map(
        (tab) =>
          `<button class="tab ${state.filter === tab.id ? 'active' : ''}" data-tab="${tab.id}">${tab.label}<span class="tab-count">${format(counts[tab.id] ?? 0)}</span></button>`,
      )
      .join('');

  for (const button of rail.querySelectorAll('[data-tab]')) {
    button.addEventListener('click', () => selectTab(button.dataset.tab));
  }

  syncTabMask();
  positionTabIndicator(false);
}

function selectTab(id) {
  if (!id || id === state.filter) return;

  state.filter = id;
  state.search = '';
  const searchInput = $('#search-input');
  if (searchInput) searchInput.value = '';

  const rail = $('#tabs');
  if (rail) {
    for (const button of rail.querySelectorAll('[data-tab]')) {
      button.classList.toggle('active', button.dataset.tab === id);
    }
  }

  positionTabIndicator(true);
  renderGrid();
}

function positionTabIndicator(animate = true) {
  const rail = $('#tabs');
  if (!rail) return;

  const indicator = rail.querySelector('.tab-indicator');
  const active = rail.querySelector('.tab.active');

  if (!indicator) return;

  if (!active) {
    indicator.style.opacity = '0';
    return;
  }

  indicator.classList.toggle('is-snap', !animate);
  indicator.style.opacity = '1';
  indicator.style.width = `${active.offsetWidth}px`;
  indicator.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;

  if (!animate) {
    requestAnimationFrame(() => indicator.classList.remove('is-snap'));
  }
}

function syncTabMask() {
  const rail = $('#tabs');

  if (!rail) return;

  rail.classList.toggle('is-scrollable', rail.scrollWidth > rail.clientWidth + 1);
}

function renderSearchBar() {
  const bar = $('#search-bar');
  if (!bar) return;

  const visible = state.filter === 'background' || state.filter === 'character';
  bar.hidden = !visible;
  if (!visible) return;

  const input = $('#search-input');
  const clear = $('#search-clear');

  if (input && input.value !== state.search) input.value = state.search;
  if (clear) clear.hidden = state.search.length === 0;
}

function renderGrid() {
  if (state.filter === 'character') {
    if (!state.data.canManage && (state.data.characters?.length ?? 0) === 0) {
      state.filter = 'all';
    }
  }

  const grid = $('#grid');
  const compact = state.filter === 'all' || state.filter === 'extras';
  grid.classList.toggle('is-compact', compact);

  renderSearchBar();
  renderBackgroundFilters();

  if (state.filter === 'background') {
    renderBackgrounds();
    return;
  }

  if (state.filter === 'character') {
    renderCharacters();
    return;
  }

  const list =
    state.filter === 'extras'
      ? featuredExtrasItems()
      : state.data.items.filter(
          (item) =>
            item.type !== 'background' &&
            (state.filter === 'all'
              ? GENERAL_TYPES.has(item.type)
              : item.type === state.filter),
        );
  const empty = $('#empty');

  if (list.length === 0) {
    grid.innerHTML = '';
    empty.hidden = false;
    empty.textContent = 'ما فيه شي للبيع في هذا القسم.';
    return;
  }

  empty.hidden = true;
  grid.innerHTML = list.map((item, index) => itemCard(item, index, compact)).join('');
  wireItemCards();
}

function itemMeta(item) {
  if (item.stackable) return 'لكل نقطة';
  if (item.atLimit) return 'وصلت الحد';
  if (item.amount > 1) return `+${format(item.amount)}`;
  if (item.needs.includes('image')) return 'مع رفع صورة';
  return '';
}

function priceMarkup(price, basePrice, discount) {
  const sale = discount > 0 && basePrice > price ? `<s>${format(basePrice)}</s>` : '';

  return `<span class="price">${coinSvg()}<span>${format(price)}</span>${sale}</span>`;
}

function cardRibbon(discount, featured = false) {
  const percent = Number(discount) || 0;

  if (percent > 0) return `خصم ${format(percent)}%`;
  if (featured) return 'رف الأسبوع';
  return '';
}

function shelfIsHidingRest() {
  const rotation = state.data?.rotation;
  return Boolean(rotation?.enabled && rotation.mode !== 'manual' && rotation.hideRest);
}

function backgroundFeatured(background) {
  return (
    shelfIsHidingRest() &&
    !background.custom &&
    isStoreBackground(background) &&
    !background.owned &&
    !background.unlocked &&
    !background.selected
  );
}

function characterFeatured(character) {
  const rotation = state.data?.rotation;
  return Boolean(rotation?.enabled && !state.data.canManage && !character.owned);
}

function rentMarkup(item) {
  if (!item.rentable || item.rentPrice === null) return '';

  if (item.rental) {
    return `<span class="card-rent">مستأجر · ينتهي ${dateLabel(item.rental.expiresAt)}</span>`;
  }

  // Permanently owned (or already unlocked by level): renting it is refused.
  if (item.owned || item.unlocked || item.ownedCount > 0) return '';

  return `<span class="card-rent">إيجار ${rentPeriod(item.rentDays, item.rentHours)} · ${format(item.rentPrice)} كوينز</span>`;
}

function itemCard(item, index = 0, compact = false) {
  const badge = item.rental
    ? '<span class="badge rented">مستأجر</span>'
    : item.atLimit
      ? '<span class="badge">الحد</span>'
      : item.ownedCount > 0
        ? `<span class="badge owned">×${format(item.ownedCount)}</span>`
        : '';

  // A rent-only item (the custom role, rooms) has no permanent price to show.
  const rentOnly = Boolean(item.rentOnly && item.rentPrice !== null);
  const price = rentOnly
    ? `<span class="price"><small>إيجار ${rentPeriod(item.rentDays, item.rentHours)}</small>${coinSvg()}<span>${format(item.rentPrice)}</span></span>`
    : priceMarkup(item.price, item.basePrice, item.discount);
  const rent = rentOnly && !item.rental ? '' : rentMarkup(item);
  const featuredRoom = item.type === 'room' && item.featured;
  const roomClass = item.type === 'room' ? ` room-card${featuredRoom ? ' room-featured' : ''}` : '';
  const roomRibbon = featuredRoom ? '<span class="room-ribbon">مميز</span>' : '';
  const meta = itemMeta(item) || (item.type === 'room' ? `مشاهدة فقط · ${format(item.channelCount || 1)} روم` : '');

  // Rooms always use the full card so the featured gold ribbon reads clearly.
  if (compact && !item.art && item.type !== 'room') {
    const meta = itemMeta(item);
    const badgeMarkup = badge ? badge.replace('class="badge', 'class="badge badge-inline') : '';

    return `<button class="card card-compact rarity-${item.rarity}" data-item="${escapeHtml(item.key)}"${staggerAttr(index)}>
      <span class="compact-art" aria-hidden="true">${glyphMedallion(item.type)}</span>
      <span class="compact-body">
        <span class="compact-title-row">
          <h3>${escapeHtml(item.name)}</h3>
          ${badgeMarkup}
        </span>
        <span class="compact-meta-row">
          <span class="rarity rarity-inline">${rarityLabel(item.rarity)}</span>
          ${meta ? `<span class="card-meta">${escapeHtml(meta)}</span>` : ''}
        </span>
      </span>
      <span class="price-dock compact-dock">
        ${price}
        ${rent}
      </span>
    </button>`;
  }

  return `<button class="card rarity-${item.rarity}${roomClass}" data-item="${escapeHtml(item.key)}"${staggerAttr(index)}>
    ${roomRibbon}
    <div class="art${item.art ? '' : ' has-glyph'}">
      ${item.art ? `<img src="${escapeHtml(item.art)}" alt="" loading="lazy" decoding="async">` : glyphMedallion(item.type)}
      <span class="rarity">${rarityLabel(item.rarity)}</span>
      ${badge}
    </div>
    <div class="card-body">
      <h3>${escapeHtml(item.name)}</h3>
      <span class="card-meta">${escapeHtml(meta)}</span>
      <div class="price-dock">
        ${price}
        ${rent}
      </div>
    </div>
  </button>`;
}

function isDiscountedBackground(background) {
  return Number(background.discount) > 0;
}

/** A paid design sold in the store (discounted or regular). */
function isStoreBackground(background) {
  return !background.custom && Number(background.price) > 0;
}

/** A free ladder design unlocked by level (tier 5 → 50). */
function isLevelBackground(background) {
  return !background.custom && background.id !== 'default' && Number(background.price) === 0;
}

/** Equipped, custom, or owned backgrounds. Locked ladder designs are not owned. */
function isMineBackground(background) {
  if (background.custom || background.selected) return true;
  if (isLevelBackground(background)) return Boolean(background.unlocked);
  return Boolean(background.owned || background.unlocked);
}

function backgroundGroups() {
  const list = state.data?.backgrounds ?? [];
  const store = list.filter(isStoreBackground);
  const discounted = store.filter(isDiscountedBackground);
  const regular = store.filter((background) => !isDiscountedBackground(background));
  const mine = list.filter(isMineBackground);
  const levels = list
    .filter(isLevelBackground)
    .sort((a, b) => Number(a.level) - Number(b.level) || String(a.name).localeCompare(String(b.name), 'ar'));

  return {
    list,
    store: [...discounted, ...regular],
    discounted,
    regular,
    mine,
    levels,
  };
}

function renderBackgroundFilters() {
  const bar = $('#bg-filters');
  if (!bar) return;

  if (state.filter !== 'background') {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  const groups = backgroundGroups();
  const counts = {
    all: groups.list.length,
    sale: groups.discounted.length,
    mine: groups.mine.length,
    levels: groups.levels.length,
  };

  // Discounts is only useful when something is actually on sale.
  if (state.bgFilter === 'sale' && counts.sale === 0) state.bgFilter = 'all';
  if (!BG_FILTERS.some((filter) => filter.id === state.bgFilter)) state.bgFilter = 'all';

  bar.hidden = false;
  bar.innerHTML = BG_FILTERS.filter((filter) => filter.id !== 'sale' || counts.sale > 0)
    .map((filter) => {
      const active = state.bgFilter === filter.id;

      return `<button class="subfilter${active ? ' is-active' : ''}" type="button" role="tab" aria-selected="${active}" data-bg-filter="${filter.id}">${filter.label}<span class="subfilter-count">${format(counts[filter.id])}</span></button>`;
    })
    .join('');

  for (const button of bar.querySelectorAll('[data-bg-filter]')) {
    button.addEventListener('click', () => selectBackgroundFilter(button.dataset.bgFilter));
  }
}

function selectBackgroundFilter(id) {
  if (!id || id === state.bgFilter) return;

  state.bgFilter = id;
  renderBackgroundFilters();
  renderBackgrounds();
}

function addBackgroundCard(index = 0) {
  return `<button class="card add-card" id="add-background"${staggerAttr(index)}>
    <div class="art has-glyph">${glyphMedallion('background')}</div>
    <div class="card-body">
      <h3>إضافة خلفية</h3>
      <span class="card-meta">إدارة السيرفر</span>
      <div class="price-dock">
        <span class="price free">ارفع الصورة وحدّد السعر</span>
      </div>
    </div>
  </button>`;
}

function backgroundSectionHead(title, count) {
  return `<h2 class="bg-group-head"><span class="bg-group-title">${title}</span><span class="bg-group-count">${format(count)}</span></h2>`;
}

function renderBackgrounds() {
  const list = state.data.backgrounds ?? [];
  const grid = $('#grid');
  const empty = $('#empty');
  const canManage = Boolean(state.data.canManage);
  const query = searchQuery();

  renderBackgroundFilters();
  empty.hidden = true;

  if (state.bgFilter !== 'all') {
    const groups = backgroundGroups();
    const sets = {
      sale: { cards: groups.discounted, emptyText: 'ما فيه خلفيات عليها تخفيض الحين.' },
      mine: { cards: groups.mine, emptyText: 'ما عندك خلفيات إلى الآن.' },
      levels: { cards: groups.levels, emptyText: 'ما فيه خلفيات مستويات إلى الآن.' },
    };
    const selected = sets[state.bgFilter] ?? sets.sale;
    const cards = query
      ? selected.cards.filter((background) => matchesSearch(background.name, query))
      : selected.cards;

    if (cards.length === 0) {
      grid.innerHTML = '';
      empty.hidden = false;
      empty.textContent = query ? 'ما فيه خلفيات تطابق البحث.' : selected.emptyText;
      return;
    }

    grid.innerHTML = cards.map((background, index) => backgroundCard(background, index)).join('');
    wireBackgroundCards();
    return;
  }

  const groups = backgroundGroups();
  const store = query
    ? groups.store.filter((background) => matchesSearch(background.name, query))
    : groups.store;
  const mine = query
    ? groups.mine.filter((background) => matchesSearch(background.name, query))
    : groups.mine;
  const levels = query
    ? groups.levels.filter((background) => matchesSearch(background.name, query))
    : groups.levels;
  const showAdd = canManage && !query;
  const html = [];
  let index = 0;
  let sections = 0;

  // Managers keep the add card at the start of the store section.
  if (store.length > 0 || showAdd) {
    html.push(backgroundSectionHead('خلفيات المتجر', store.length));
    if (showAdd) html.push(addBackgroundCard(index++));
    for (const background of store) html.push(backgroundCard(background, index++));
    sections += 1;
  }

  if (mine.length > 0) {
    html.push(backgroundSectionHead('خلفياتي', mine.length));
    for (const background of mine) html.push(backgroundCard(background, index++));
    sections += 1;
  }

  if (levels.length > 0) {
    html.push(backgroundSectionHead('خلفيات المستويات', levels.length));
    for (const background of levels) html.push(backgroundCard(background, index++));
    sections += 1;
  }

  if (sections === 0) {
    grid.innerHTML = '';
    empty.hidden = false;
    empty.textContent = query ? 'ما فيه خلفيات تطابق البحث.' : 'ما فيه خلفيات إلى الآن.';
    return;
  }

  grid.innerHTML = html.join('');
  wireBackgroundCards();
  $('#add-background')?.addEventListener('click', openBackgroundCreator);
}

function backgroundCard(background, index = 0) {
  let badge;
  let price;
  let meta;
  let rent = '';

  if (background.custom) {
    badge = background.selected
      ? '<span class="badge equipped">مفعّلة</span>'
      : background.hasImage
        ? '<span class="badge owned">مملوكة</span>'
        : background.unlocked
          ? '<span class="badge">جاهزة</span>'
          : `<span class="badge">المستوى ${format(background.level)}</span>`;
    price = background.selected
      ? '<span class="price free">مفعّلة</span>'
      : background.hasImage || background.unlocked
        ? '<span class="price free">اضغط للإدارة</span>'
        : `<span class="price">المستوى ${format(background.level)}</span>`;
    meta = background.hasImage ? 'خلفيتك' : 'ارفع خلفيتك';
  } else {
    badge = background.selected
      ? '<span class="badge equipped">مفعّلة</span>'
      : background.unlocked
        ? `<span class="badge owned">${background.rental ? 'مستأجرة' : 'مملوكة'}</span>`
        : background.price > 0
          ? ''
          : `<span class="badge">المستوى ${format(background.level)}</span>`;

    price = background.selected
      ? '<span class="price free">مفعّلة</span>'
      : background.unlocked
        ? '<span class="price free">اضغط للتفعيل</span>'
        : background.price > 0
          ? priceMarkup(background.price, background.basePrice, background.discount)
          : `<span class="price">المستوى ${format(background.level)}</span>`;

    rent = rentMarkup(background);

    meta =
      background.id === 'default'
        ? 'متاحة دائمًا'
        : background.price > 0
          ? 'تصميم من المتجر'
          : `المستوى ${format(background.level)}`;
  }

  const ribbon = cardRibbon(background.discount, backgroundFeatured(background));

  return `<button class="card rarity-${background.rarity}${ribbon ? ' has-ribbon' : ''}" data-bg="${escapeHtml(background.id)}"${staggerAttr(index)}>
    ${ribbon ? `<span class="ribbon" aria-hidden="true">${escapeHtml(ribbon)}</span>` : ''}
    <div class="art${background.art ? '' : ' has-glyph'}">
      ${background.art ? `<img src="${escapeHtml(background.art)}" alt="" loading="lazy" decoding="async">` : glyphMedallion('background')}
      <span class="rarity">${background.price > 0 ? 'تصميم من المتجر' : rarityLabel(background.rarity)}</span>
      ${badge}
    </div>
    <div class="card-body">
      <h3>${escapeHtml(background.name)}</h3>
      <span class="card-meta">${escapeHtml(meta)}</span>
      <div class="price-dock">
        ${price}
        ${rent}
      </div>
    </div>
  </button>`;
}

function wireItemCards() {
  for (const card of document.querySelectorAll('[data-item]')) {
    card.addEventListener('click', () => {
      const item = state.data.items.find((entry) => entry.key === card.dataset.item);
      if (item) openItemSheet(item);
    });
  }
}

/* ── Characters ───────────────────────────────────────────────────────────── */

function characterCard(character, index = 0) {
  const badge = character.owned
    ? '<span class="badge owned">مملوكة</span>'
    : character.price === 0
      ? '<span class="badge">مجانية</span>'
      : '';
  const price = character.owned
    ? '<span class="price free">مملوكة</span>'
    : character.price > 0
      ? priceMarkup(character.price, character.basePrice, character.discount)
      : '<span class="price free">مجانية</span>';

  const ribbon = cardRibbon(character.discount, characterFeatured(character));

  return `<button class="card character-card rarity-${character.rarity}${ribbon ? ' has-ribbon' : ''}" data-character="${escapeHtml(character.id)}"${staggerAttr(index)}>
    ${ribbon ? `<span class="ribbon" aria-hidden="true">${escapeHtml(ribbon)}</span>` : ''}
    <div class="art portrait${character.art ? '' : ' has-glyph'}">
      ${character.art ? `<img src="${escapeHtml(character.art)}" alt="" loading="lazy" decoding="async">` : glyphMedallion('character')}
      <span class="rarity">شخصية</span>
      ${badge}
    </div>
    <div class="card-body">
      <h3>${escapeHtml(character.name)}</h3>
      <span class="card-meta">للجمع</span>
      <div class="price-dock">
        ${price}
      </div>
    </div>
  </button>`;
}

function addCharacterCard(index = 0) {
  return `<button class="card add-card" id="add-character"${staggerAttr(index)}>
    <div class="art portrait has-glyph">${glyphMedallion('character')}</div>
    <div class="card-body">
      <h3>إضافة شخصية</h3>
      <span class="card-meta">إدارة السيرفر</span>
      <div class="price-dock">
        <span class="price free">الصورة والسعر</span>
      </div>
    </div>
  </button>`;
}

function reserveSettingsCard(reserve, index = 0) {
  return `<button class="card add-card" id="reserve-settings"${staggerAttr(index)}>
    <div class="art portrait has-glyph">${glyphMedallion('character')}</div>
    <div class="card-body">
      <h3>إعدادات الحجز</h3>
      <span class="card-meta">إدارة السيرفر · ${reserve.enabled ? 'ظاهر' : 'مخفي'}</span>
      <div class="price-dock">
        <span class="price free">${reserve.price > 0 ? `${format(reserve.price)} كوينز` : 'مجاني'}</span>
      </div>
    </div>
  </button>`;
}

function reservationsCard(count, index = 0) {
  return `<button class="card add-card" id="character-reservations"${staggerAttr(index)}>
    <div class="art portrait has-glyph">${glyphMedallion('character')}</div>
    <div class="card-body">
      <h3>الحجوزات</h3>
      <span class="card-meta">إدارة السيرفر</span>
      <div class="price-dock">
        <span class="price free">${format(count)} معلّق</span>
      </div>
    </div>
  </button>`;
}

function myReservationCard(reservation, index = 0) {
  return `<button class="card character-card rarity-epic" id="character-my-reservation"${staggerAttr(index)}>
    <div class="art portrait has-glyph">${glyphMedallion('character')}
      <span class="rarity">حجز</span>
      <span class="badge equipped">معلّق</span>
    </div>
    <div class="card-body">
      <h3>${escapeHtml(reservation.name)}</h3>
      <span class="card-meta">حجزك</span>
      <div class="price-dock">
        <span class="price free">اضغط لتغيير الاسم</span>
      </div>
    </div>
  </button>`;
}

function reserveCard(price, index = 0) {
  return `<button class="card character-card rarity-rare" id="character-reserve"${staggerAttr(index)}>
    <div class="art portrait has-glyph">${glyphMedallion('character')}
      <span class="rarity">حجز</span>
    </div>
    <div class="card-body">
      <h3>احجز شخصيتك</h3>
      <span class="card-meta">اختر اسم</span>
      <div class="price-dock">
        <span class="price ${price > 0 ? '' : 'free'}">${price > 0 ? `${coinSvg()}<span>${format(price)}</span>` : 'مجاني'}</span>
      </div>
    </div>
  </button>`;
}

function renderCharacters() {
  const data = state.data;
  const reserve = data.reserve ?? {};
  const query = searchQuery();
  const list = query
    ? (data.characters ?? []).filter((character) => matchesSearch(character.name, query))
    : data.characters ?? [];
  const grid = $('#grid');
  const empty = $('#empty');
  const cards = [];

  if (data.canManage && !query) {
    cards.push(addCharacterCard(cards.length));
    cards.push(reserveSettingsCard(reserve, cards.length));
    if (reserve.pendingCount > 0) cards.push(reservationsCard(reserve.pendingCount, cards.length));
  }

  if (!query) {
    if (reserve.hasPending) cards.push(myReservationCard(reserve.reservation, cards.length));
    else if (reserve.enabled) cards.push(reserveCard(reserve.price, cards.length));
  }

  const offset = cards.length;
  cards.push(...list.map((character, index) => characterCard(character, offset + index)));

  if (cards.length === 0) {
    grid.innerHTML = '';
    empty.hidden = false;
    empty.textContent = query ? 'ما فيه شخصيات تطابق البحث.' : 'ما فيه شخصيات إلى الآن.';
    return;
  }

  empty.hidden = true;
  grid.innerHTML = cards.join('');

  for (const card of document.querySelectorAll('[data-character]')) {
    card.addEventListener('click', () => {
      const character = state.data.characters.find((entry) => entry.id === card.dataset.character);
      if (character) openCharacterSheet(character);
    });
  }

  $('#add-character')?.addEventListener('click', openCharacterCreator);
  $('#reserve-settings')?.addEventListener('click', openReserveSettings);
  $('#character-reservations')?.addEventListener('click', openReservationsSheet);
  $('#character-reserve')?.addEventListener('click', openReserveSheet);
  $('#character-my-reservation')?.addEventListener('click', openReserveSheet);
}

function wireBackgroundCards() {
  for (const card of document.querySelectorAll('[data-bg]')) {
    card.addEventListener('click', () => {
      const background = state.data.backgrounds.find((entry) => entry.id === card.dataset.bg);
      if (background) openBackgroundSheet(background);
    });
  }
}

/* ── Sheet ────────────────────────────────────────────────────────────────── */

const sheetEls = {
  root: $('#sheet'),
  art: $('#sheet-art'),
  rarity: $('#sheet-rarity'),
  title: $('#sheet-title'),
  summary: $('#sheet-summary'),
  controls: $('#sheet-controls'),
  admin: $('#sheet-admin'),
  action: $('#sheet-action'),
  note: $('#sheet-note'),
};

function openSheet(item, kind) {
  state.sheet = { item, kind };
  state.image = null;
  state.imageName = null;
  state.backgroundImage = null;
  state.backgroundImageName = null;
  state.characterImage = null;
  state.characterImageName = null;
  sheetEls.note.textContent = '';
  sheetEls.note.className = 'sheet-note';
  sheetEls.art.classList.toggle('portrait', kind === 'character');
  sheetEls.art.classList.toggle('has-glyph', !item.art);
  sheetEls.art.style.setProperty('--rarity', `var(--${item.rarity ?? 'common'})`);
  sheetEls.art.innerHTML = item.art ? `<img src="${escapeHtml(item.art)}" alt="">` : glyphMedallion(item.type ?? 'background');
  sheetEls.rarity.textContent = rarityLabel(item.rarity);
  sheetEls.rarity.style.color = `var(--${item.rarity ?? 'common'})`;
  sheetEls.title.textContent = item.name;
  sheetEls.summary.textContent = item.summary ?? '';
  sheetEls.controls.innerHTML = '';
  sheetEls.admin.innerHTML = '';
  openOverlay(sheetEls.root);
}

function closeSheet() {
  closeOverlay(sheetEls.root);
  state.sheet = null;
  state.image = null;
  state.imageName = null;
  state.backgroundImage = null;
  state.backgroundImageName = null;
  state.characterImage = null;
  state.characterImageName = null;
  state.busy = false;
}

function setNote(text, kind = '') {
  sheetEls.note.textContent = text;
  sheetEls.note.className = `sheet-note ${kind}`.trim();
}

function setAction(label, { disabled = false, secondary = false, onClick } = {}) {
  const button = sheetEls.action;

  button.textContent = label;
  button.disabled = disabled;
  button.className = `primary${secondary ? ' secondary' : ''}`;
  button.onclick = onClick ? () => onClick() : null;
}

function balanceNote(total) {
  const balance = state.data.balance;

  if (total <= balance) {
    setNote(`رصيدك: ${format(balance)} كوينز`);
    return false;
  }

  setNote(`تحتاج ${format(total - balance)} كوينز زيادة.`, 'error');
  return true;
}

/* ── Item sheet ───────────────────────────────────────────────────────────── */

function openItemSheet(item) {
  openSheet(item, 'item');

  const rentableItem = Boolean(
    item.rentable && item.rentPrice !== null && (item.rental || item.ownedCount === 0),
  );
  let mode = rentableItem && (item.rentOnly || item.rental) ? 'rent' : 'permanent';
  let quantity = 1;
  const monthlyRent = () =>
    Math.max(1, Math.round((item.rental ? item.renewalPrice : item.rentPrice) * MONTHLY_RENT_FACTOR));

  const gather = (entry) => {
    const values = { quantity: mode === 'permanent' ? quantity : 1, mode };

    if (entry.type === 'title') values.name = $('#title-input')?.value?.trim() || '';
    if (entry.type === 'role') {
      values.name = $('#role-name')?.value?.trim() || '';
    }
    if (entry.type === 'emoji') values.name = $('#emoji-name')?.value?.trim() || '';
    if (entry.type === 'nickname' || entry.type === 'voice') values.name = $('#extra-name')?.value?.trim() || '';

    return values;
  };

  const unitPrice = () => {
    if (mode === 'rent-month') return monthlyRent();
    if (mode === 'rent') return item.rental ? item.renewalPrice : item.rentPrice;

    return item.price;
  };

  const refresh = () => {
    const count = mode === 'permanent' ? quantity : 1;
    const total = unitPrice() * count;
    const short = balanceNote(total);
    const label =
      mode === 'rent-month'
        ? `${item.rental ? 'تجديد' : 'إيجار'} شهر · ${format(total)} كوينز`
        : mode === 'rent'
          ? `${item.rental ? 'تجديد' : 'إيجار'} ${rentPeriod(item.rentDays, item.rentHours)} · ${format(total)} كوينز`
          : count > 1
            ? `شراء ${count} · ${format(total)} كوينز`
            : `شراء · ${format(total)} كوينز`;

    setAction(label, {
      disabled: state.busy || (mode === 'permanent' && item.atLimit) || short,
      onClick: () => buyItem(item, gather(item)),
    });
  };

  if (rentableItem) {
    const permanentPill = item.rentOnly
      ? ''
      : `<button type="button" class="mode-pill" data-mode="permanent">دائم · ${format(item.price)}</button>`;
    const rentPill = `<button type="button" class="mode-pill" data-mode="rent">${
      item.rental ? 'تجديد' : 'إيجار'
    } ${rentPeriod(item.rentDays, item.rentHours)} · ${format(item.rental ? item.renewalPrice : item.rentPrice)}</button>`;
    const monthPill =
      item.rentDays === 7
        ? `<button type="button" class="mode-pill" data-mode="rent-month">${item.rental ? 'تجديد' : 'إيجار'} شهر · ${format(monthlyRent())}</button>`
        : '';

    sheetEls.controls.insertAdjacentHTML(
      'afterbegin',
      `<div class="mode-toggle" role="group" aria-label="طريقة الشراء">${permanentPill}${rentPill}${monthPill}</div>`,
    );

    const paint = () => {
      for (const button of sheetEls.controls.querySelectorAll('[data-mode]')) {
        button.classList.toggle('active', button.dataset.mode === mode);
      }
    };

    for (const button of sheetEls.controls.querySelectorAll('[data-mode]')) {
      button.addEventListener('click', () => {
        mode = button.dataset.mode;
        paint();
        refresh();
      });
    }

    paint();
  }

  if (item.rental) {
    sheetEls.controls.insertAdjacentHTML(
      'beforeend',
      `<span class="card-meta">إيجارك شغّال لين ${dateLabel(item.rental.expiresAt)}.</span>`,
    );
  }

  if (item.type === 'room') {
    sheetEls.controls.insertAdjacentHTML(
      'beforeend',
      '<span class="card-meta">وصول للروم للمشاهدة فقط، وينشال تلقائيًا عند انتهاء المدة.</span>',
    );
  }

  if (item.stackable) {
    sheetEls.controls.insertAdjacentHTML(
      'beforeend',
      `<div class="stepper">
      <button type="button" data-step="-1" aria-label="أقل">−</button>
      <div class="stepper-value"><strong id="qty">1</strong><small>كل وحدة ${format(item.price)}</small></div>
      <button type="button" data-step="1" aria-label="أكثر">+</button>
    </div>`,
    );

    const qtyEl = $('#qty');

    for (const button of sheetEls.controls.querySelectorAll('[data-step]')) {
      button.addEventListener('click', () => {
        const next = quantity + Number(button.dataset.step);
        quantity = Math.max(1, Math.min(state.data.maxStack, next));
        qtyEl.textContent = String(quantity);
        refresh();
      });
    }
  }

  if (item.type === 'nickname' || item.type === 'voice') {
    sheetEls.controls.insertAdjacentHTML(
      'beforeend',
      `<div class="field"><label for="extra-name">${item.type === 'voice' ? 'اسم الغرفة' : 'اسمك الجديد'}</label>
        <input id="extra-name" type="text" maxlength="32" placeholder="${item.type === 'voice' ? 'ركن البرج' : 'حارس البرج'}" autocomplete="off"></div>`,
    );
    $('#extra-name').addEventListener('input', refresh);
  }

  if (item.type === 'title') {
    sheetEls.controls.insertAdjacentHTML(
      'beforeend',
      `<div class="field"><label for="title-input">العنوان</label>
        <input id="title-input" type="text" maxlength="32" placeholder="حارس البرج" autocomplete="off"></div>`,
    );
    $('#title-input').addEventListener('input', refresh);
  }

  if (item.type === 'role') {
    sheetEls.controls.insertAdjacentHTML(
      'beforeend',
      `<div class="field"><label for="role-name">اسم الرتبة</label>
        <input id="role-name" type="text" maxlength="32" placeholder="الغروب" autocomplete="off"></div>
      <span class="sheet-hint">تنشأ الرتبة بدون لون. تغيّر لونها بعدين بأمر <b>لون</b>، وتشوف كل الألوان بأمر <b>ألوان</b>.</span>`,
    );

    $('#role-name').addEventListener('input', refresh);
  }

  if (item.type === 'emoji') {
    sheetEls.controls.insertAdjacentHTML(
      'beforeend',
      `<div class="field"><label for="emoji-name">اسم الإيموجي</label>
        <input id="emoji-name" type="text" maxlength="32" placeholder="tower_star" autocomplete="off"></div>
      <div class="field"><label for="emoji-file">الصورة</label>
        <input id="emoji-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
        <span id="image-note" class="card-meta">PNG أو JPEG أو WebP أو GIF · الحد 256 كيلوبايت</span></div>`,
    );

    $('#emoji-name').addEventListener('input', refresh);
    $('#emoji-file').addEventListener('change', (event) => readImage(event.target.files?.[0]));
  }

  refresh();
}

async function readImage(file) {
  if (!file) return;

  const note = $('#image-note');

  if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) {
    note.textContent = 'هذا النوع من الملفات مو مدعوم.';
    state.image = null;
    return;
  }

  if (file.size > 256 * 1024) {
    note.textContent = `حجم الملف ${Math.ceil(file.size / 1024)} كيلوبايت، والحد 256 كيلوبايت.`;
    state.image = null;
    return;
  }

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('تعذّر قراءة الصورة.'));
    reader.readAsDataURL(file);
  }).catch(() => null);

  if (!dataUrl) {
    note.textContent = 'تعذّر قراءة الصورة.';
    return;
  }

  state.image = dataUrl;
  state.imageName = file.name;
  note.textContent = `${file.name} · ${Math.ceil(file.size / 1024)} كيلوبايت`;
  setNote('الصورة جاهزة.');
  toast('الصورة جاهزة.', 'good');
}

async function buyItem(item, values) {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد تشتري.', 'error');
    return;
  }

  if (state.busy) return;
  state.busy = true;
  setAction('ننفّذ…', { disabled: true });

  try {
    const body = {
      guildId: state.guildId,
      key: item.key,
      quantity: values.quantity ?? 1,
      name: values.name ?? null,
      color: values.color ?? null,
      mode: values.mode ?? 'permanent',
    };

    if (state.image) {
      body.image = state.image;
      body.imageName = state.imageName;
    }

    const result = await api('/api/buy', { method: 'POST', body });

    if (!result.ok) {
      setNote(result.message || REASONS[result.reason] || 'ما تمت عملية الشراء.', 'error');
      state.busy = false;
      return;
    }

    state.data.balance = result.balance ?? state.data.balance;
    closeSheet();
    toast(
      result.mode === 'rent'
        ? result.renewal
          ? 'تم تجديد الإيجار.'
          : 'تم الإيجار.'
        : 'تم الشراء.',
      'good',
    );
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
  }
}

/* ── Background sheet ─────────────────────────────────────────────────────── */

function openBackgroundSheet(background) {
  if (background.custom) {
    openCustomBackgroundSheet(background);
    return;
  }

  const rentable = Boolean(background.rentable && background.rentPrice !== null);

  openSheet(
    {
      ...background,
      type: 'background',
      summary:
        background.price > 0
          ? rentable
            ? `تصميم من المتجر. خذه دائم أو أجّره ${rentPeriod(background.rentDays)}.`
            : `تصميم من المتجر. اشتره مرة وحدة واستخدمه بأي مستوى.`
          : background.id === 'default'
            ? 'البطاقة الكلاسيكية، متاحة دائمًا.'
            : `تنفتح عند المستوى ${background.level}.`,
    },
    'background',
  );

  if (background.selected) {
    setAction('مفعّلة الآن', { disabled: true, secondary: true });
  } else if (background.unlocked) {
    setAction('تفعيل', { onClick: () => equipBackground(background) });
  } else if (background.price > 0 && rentable) {
    let mode = 'permanent';
    const monthRent =
      background.rentDays === 7
        ? Math.max(1, Math.round(background.rentPrice * MONTHLY_RENT_FACTOR))
        : null;

    sheetEls.controls.insertAdjacentHTML(
      'afterbegin',
      `<div class="mode-toggle" role="group" aria-label="طريقة الشراء">
        <button type="button" class="mode-pill" data-mode="permanent">دائم · ${format(background.price)}</button>
        <button type="button" class="mode-pill" data-mode="rent">إيجار ${rentPeriod(background.rentDays)} · ${format(background.rentPrice)}</button>
        ${monthRent === null ? '' : `<button type="button" class="mode-pill" data-mode="rent-month">إيجار شهر · ${format(monthRent)}</button>`}
      </div>`,
    );

    const paint = () => {
      for (const button of sheetEls.controls.querySelectorAll('[data-mode]')) {
        button.classList.toggle('active', button.dataset.mode === mode);
      }
    };

    const refresh = () => {
      const unit =
        mode === 'rent-month'
          ? monthRent
          : mode === 'rent'
            ? background.rentPrice
            : background.price;
      const short = balanceNote(unit || 0);

      setAction(
        mode === 'rent-month'
          ? `إيجار شهر · ${format(unit)} كوينز`
          : mode === 'rent'
            ? `إيجار ${rentPeriod(background.rentDays)} · ${format(unit)} كوينز`
            : `شراء · ${format(unit)} كوينز`,
        { disabled: short, onClick: () => buyBackground(background, mode) },
      );
    };

    for (const button of sheetEls.controls.querySelectorAll('[data-mode]')) {
      button.addEventListener('click', () => {
        mode = button.dataset.mode;
        paint();
        refresh();
      });
    }

    paint();
    refresh();
  } else if (background.price > 0) {
    const short = balanceNote(background.price);

    setAction(`شراء · ${format(background.price)} كوينز`, {
      disabled: short,
      onClick: () => buyBackground(background),
    });
  } else {
    setAction(`تنفتح عند المستوى ${format(background.level)}`, { disabled: true, secondary: true });
  }

  if (state.data.canManage && background.id !== 'default') {
    addBackgroundAdminControls(background);
  }

  // A live rental is already unlocked, so renewal sits next to the action.
  if (background.rental && rentable) {
    const price = background.renewalPrice;
    const short = price > state.data.balance;

    sheetEls.admin.insertAdjacentHTML(
      'beforeend',
      `<button type="button" id="renew-rental"${short ? ' disabled' : ''}>تجديد ${rentPeriod(background.rentDays)} · ${format(price)} كوينز</button>`,
    );
    $('#renew-rental')?.addEventListener('click', () => buyBackground(background, 'rent'));
    setNote(`إيجارك شغّال لين ${dateLabel(background.rental.expiresAt)}.`);
  }
}

function openCustomBackgroundSheet(background) {
  const level = format(background.level);

  openSheet(
    {
      ...background,
      type: 'background',
      summary: background.hasImage
        ? `خلفيتك المرفوعة ${background.selected ? 'على بطاقتك.' : 'جاهزة للتفعيل.'} تقدر تبدّلها من هنا.`
        : background.canUpload
          ? `ارفع صورة PNG أو JPEG أو WebP أو GIF (الحد 10 ميجابايت). الخلفيات المخصصة تنفتح عند المستوى ${level}.`
          : `الخلفيات المخصصة تنفتح عند المستوى ${level}. تقدر ترفع وحدة لما توصل له.`,
    },
    'background',
  );

  if (background.canUpload || background.hasImage) {
    sheetEls.controls.innerHTML = `<div class="field">
      <label for="custom-image">${background.hasImage ? 'تبديل الصورة' : 'صورة الخلفية'}</label>
      <input id="custom-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
      <span id="custom-image-note" class="card-meta">PNG أو JPEG أو WebP أو GIF · الحد 10 ميجابايت${background.hasImage ? ' · الصور المتحركة تبقى متحركة' : ''}</span>
    </div>`;

    $('#custom-image').addEventListener('change', (event) => {
      readBackgroundImageFile(event.target.files?.[0], '#custom-image-note').then(refresh);
    });
  }

  function refresh() {
    if (state.backgroundImage) {
      setAction(background.hasImage ? 'تبديل الخلفية' : 'رفع الخلفية', {
        disabled: state.busy,
        onClick: uploadCustomBackground,
      });
      return;
    }

    if (background.selected) {
      setAction('مفعّلة الآن', { disabled: true, secondary: true });
      return;
    }

    if (background.hasImage) {
      setAction('تفعيل', { onClick: () => equipBackground(background) });
      return;
    }

    if (background.canUpload) {
      setAction('اختر صورة أول', { disabled: true, secondary: true });
      return;
    }

    setAction(`تنفتح عند المستوى ${level}`, { disabled: true, secondary: true });
  }

  refresh();
}

async function readBackgroundImageFile(file, noteSelector) {
  const note = $(noteSelector);

  if (!file) return null;

  if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) {
    if (note) note.textContent = 'هذا النوع من الملفات مو مدعوم.';
    state.backgroundImage = null;
    return null;
  }

  if (file.size > 10 * 1024 * 1024) {
    if (note) note.textContent = `حجم الملف ${Math.ceil(file.size / 1024 / 1024)} ميجابايت، والحد 10 ميجابايت.`;
    state.backgroundImage = null;
    return null;
  }

  const dataUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });

  if (!dataUrl) {
    if (note) note.textContent = 'تعذّر قراءة الصورة.';
    return null;
  }

  state.backgroundImage = dataUrl;
  state.backgroundImageName = file.name;
  if (note) note.textContent = `${file.name} · ${Math.ceil(file.size / 1024)} كيلوبايت`;
  sheetEls.art.innerHTML = `<img src="${escapeHtml(dataUrl)}" alt="">`;
  setNote('الصورة جاهزة.');

  return dataUrl;
}

async function uploadCustomBackground() {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد للتغيير.', 'error');
    return;
  }

  if (!state.backgroundImage) {
    setNote('اختر صورة أول.', 'error');
    return;
  }

  if (state.busy) return;

  state.busy = true;
  setAction('نرفع…', { disabled: true });

  try {
    const result = await api('/api/background/custom', {
      method: 'POST',
      body: {
        guildId: state.guildId,
        image: state.backgroundImage,
        imageName: state.backgroundImageName,
      },
    });

    if (!result.ok) {
      setNote(result.message || REASONS[result.reason] || 'ما انحفظت الخلفية.', 'error');
      state.busy = false;
      return;
    }

    closeSheet();
    toast(
      result.animated
        ? `انحفظت الخلفية المخصصة (${format(result.frames)} إطار · ` +
          `${(result.duration / 1000).toFixed(1)} ث).`
        : 'انحفظت الخلفية المخصصة.',
      'good',
    );
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
  }
}

function addBackgroundAdminControls(background) {
  sheetEls.admin.innerHTML = `<button type="button" data-edit>تعديل</button>
    <button type="button" class="danger" data-delete>حذف</button>`;

  sheetEls.admin.querySelector('[data-edit]').addEventListener('click', () => {
    openBackgroundEditor(background);
  });

  wireDeleteBackground(background, sheetEls.admin.querySelector('[data-delete]'));
}

function wireDeleteBackground(background, button) {
  if (!button) return;

  let armed = false;

  button.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      button.textContent = 'اضغط مرة ثانية للحذف';
      setNote('هذا يشيل التصميم للجميع. اضغط مرة ثانية للتأكيد.', 'error');
      return;
    }

    deleteBackgroundAdmin(background, button);
  });
}

function openBackgroundCreator() {
  openSheet(
    {
      id: 'new',
      type: 'background',
      name: 'إضافة خلفية',
      rarity: 'rare',
      art: null,
      summary: 'ارفع صورة وحدّد سعر. تظهر في تبويب الخلفيات مباشرة.',
    },
    'background',
  );

  sheetEls.rarity.textContent = 'إدارة السيرفر';
  sheetEls.rarity.style.color = 'var(--gold)';

  sheetEls.controls.innerHTML = `<div class="field">
      <label for="bg-name">الاسم</label>
      <input id="bg-name" type="text" maxlength="40" placeholder="حديقة النيون" autocomplete="off">
    </div>
    <div class="field">
      <label for="bg-price">السعر (كوينز)</label>
      <input id="bg-price" type="number" min="0" max="100000" value="100">
    </div>
    <div class="field">
      <label for="bg-level">المستوى (للتصميم المجاني)</label>
      <input id="bg-level" type="number" min="1" max="999" value="1">
    </div>
    <div class="field">
      <label for="bg-image">الصورة</label>
      <input id="bg-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
      <span id="bg-image-note" class="card-meta">PNG أو JPEG أو WebP أو GIF · الحد 10 ميجابايت</span>
    </div>`;

  const nameInput = $('#bg-name');
  const priceInput = $('#bg-price');

  const refresh = () => {
    const ready = nameInput.value.trim().length > 0 && Boolean(state.backgroundImage);

    setAction('إضافة خلفية', {
      disabled: state.busy || !ready,
      onClick: () => saveBackgroundAdmin({ action: 'create' }),
    });

    if (state.backgroundImage) {
      setNote(`السعر: ${format(Number(priceInput.value) || 0)} كوينز`);
    }
  };

  nameInput.addEventListener('input', refresh);
  priceInput.addEventListener('input', refresh);
  $('#bg-image').addEventListener('change', (event) => {
    readBackgroundImageFile(event.target.files?.[0], '#bg-image-note').then(refresh);
  });

  refresh();
}

function openBackgroundEditor(background) {
  openSheet(
    {
      ...background,
      type: 'background',
      summary:
        'غيّر الاسم أو السعر أو الصورة. الاسم والصورة للجميع، والسعر محفوظ لهذا السيرفر.',
    },
    'background',
  );

  sheetEls.rarity.textContent = 'إدارة السيرفر';
  sheetEls.rarity.style.color = 'var(--gold)';

  sheetEls.controls.innerHTML = `<div class="field">
      <label for="bg-name">الاسم</label>
      <input id="bg-name" type="text" maxlength="40" value="${escapeHtml(background.name)}" autocomplete="off">
    </div>
    <div class="field">
      <label for="bg-price">السعر (كوينز)</label>
      <input id="bg-price" type="number" min="0" max="100000" value="${Number(background.price) || 0}">
    </div>
    <div class="field">
      <label for="bg-level">المستوى (للتصميم المجاني)</label>
      <input id="bg-level" type="number" min="1" max="999" value="${Number(background.level) || 1}">
    </div>
    <div class="field">
      <label for="bg-image">تبديل الصورة (اختياري)</label>
      <input id="bg-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
      <span id="bg-image-note" class="card-meta">PNG أو JPEG أو WebP أو GIF · الحد 10 ميجابايت</span>
    </div>`;

  const nameInput = $('#bg-name');
  const refresh = () => {
    setAction('حفظ التغييرات', {
      disabled: state.busy || nameInput.value.trim().length === 0,
      onClick: () => saveBackgroundAdmin({ action: 'update', id: background.id }),
    });
  };

  nameInput.addEventListener('input', refresh);
  $('#bg-image').addEventListener('change', (event) => {
    readBackgroundImageFile(event.target.files?.[0], '#bg-image-note').then(refresh);
  });

  sheetEls.admin.innerHTML = '<button type="button" class="danger" data-delete>حذف الخلفية</button>';
  wireDeleteBackground(background, sheetEls.admin.querySelector('[data-delete]'));

  refresh();
}

async function saveBackgroundAdmin({ action, id = null }) {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد لتعديل المتجر.', 'error');
    return;
  }

  if (state.busy) return;

  const name = $('#bg-name')?.value?.trim() || '';
  const price = Number($('#bg-price')?.value);
  const level = Number($('#bg-level')?.value);

  if (!name) {
    setNote('عط الخلفية اسم.', 'error');
    return;
  }

  if (!Number.isInteger(price) || price < 0) {
    setNote('السعر لازم يكون رقم صحيح من الكوينز.', 'error');
    return;
  }

  if (!Number.isInteger(level) || level < 1) {
    setNote('المستوى لازم يكون رقم صحيح من 1 إلى 999.', 'error');
    return;
  }

  if (action === 'create' && !state.backgroundImage) {
    setNote('اختر صورة للخلفية.', 'error');
    return;
  }

  state.busy = true;
  setAction(action === 'create' ? 'نضيف…' : 'نحفظ…', { disabled: true });

  try {
    const body = {
      guildId: state.guildId,
      action,
      id,
      name,
      price,
      level,
    };

    if (state.backgroundImage) {
      body.image = state.backgroundImage;
      body.imageName = state.backgroundImageName;
    }

    const result = await api('/api/admin/background', { method: 'POST', body });

    if (!result.ok) {
      setNote(result.message || REASONS[result.reason] || 'ما انحفظت الخلفية.', 'error');
      state.busy = false;
      return;
    }

    closeSheet();
    toast(action === 'create' ? 'انضافت الخلفية.' : 'تحدّثت الخلفية.', 'good');
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
  }
}

async function deleteBackgroundAdmin(background, button) {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد لتعديل المتجر.', 'error');
    return;
  }

  if (state.busy) return;

  state.busy = true;
  button.disabled = true;
  button.textContent = 'نحذف…';

  try {
    const result = await api('/api/admin/background', {
      method: 'POST',
      body: { guildId: state.guildId, action: 'delete', id: background.id },
    });

    if (!result.ok) {
      setNote(result.message || 'ما انحذفت الخلفية.', 'error');
      state.busy = false;
      button.disabled = false;
      button.textContent = 'اضغط مرة ثانية للحذف';
      return;
    }

    closeSheet();
    toast('انحذفت الخلفية.', 'good');
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
    button.disabled = false;
  }
}

async function equipBackground(background) {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد للتفعيل.', 'error');
    return;
  }

  try {
    const result = await api('/api/equip', {
      method: 'POST',
      body: { guildId: state.guildId, backgroundId: background.id },
    });

    if (!result.ok) {
      setNote(result.message || 'ما قدرنا نفعّل هذي الخلفية.', 'error');
      return;
    }

    closeSheet();
    toast(`${background.name} صارت على بطاقتك.`, 'good');
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
  }
}

async function buyBackground(background, mode = 'permanent') {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد للشراء.', 'error');
    return;
  }

  const item = state.data.items.find((entry) => entry.backgroundId === background.id);

  if (!item) {
    setNote('هذا التصميم مو معروض للبيع حاليًا.', 'error');
    return;
  }

  await buyItem(item, { quantity: 1, mode });

  // Buying a design should also put it on the card.
  const fresh = state.data.backgrounds.find((entry) => entry.id === background.id);

  if (fresh?.unlocked && !fresh.selected) await equipBackground(fresh);
}

/* ── Character sheets ─────────────────────────────────────────────────────── */

function openCharacterSheet(character) {
  openSheet(
    {
      ...character,
      type: 'character',
      summary: character.owned
        ? 'هذي الشخصية في مجموعتك.'
        : character.price > 0
          ? 'اشتر هذي الشخصية مرة وحدة وخلها في مجموعتك. الشخصيات ما تحتاج مستوى.' +
            (character.discount > 0 && character.basePrice > character.price
              ? ` عليها خصم ${format(character.discount)}% هذا الأسبوع بدل ${format(character.basePrice)}.`
              : '')
          : 'هذي الشخصية مجانية، خذها.',
    },
    'character',
  );

  if (character.owned) {
    setAction('مملوكة', { disabled: true, secondary: true });
  } else if (character.price > 0) {
    const short = balanceNote(character.price);

    setAction(`شراء · ${format(character.price)} كوينز`, {
      disabled: short,
      onClick: () => buyCharacter(character),
    });
  } else {
    setAction('خذها مجانًا', { onClick: () => buyCharacter(character) });
  }

  if (state.data.canManage) addCharacterAdminControls(character);
}

async function buyCharacter(character) {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد للشراء.', 'error');
    return;
  }

  if (state.busy) return;
  state.busy = true;
  setAction('ننفّذ…', { disabled: true });

  try {
    const result = await api('/api/character/buy', {
      method: 'POST',
      body: { guildId: state.guildId, characterId: character.id },
    });

    if (!result.ok) {
      setNote(result.message || REASONS[result.reason] || 'ما تمت العملية.', 'error');
      state.busy = false;
      return;
    }

    state.data.balance = result.balance ?? state.data.balance;
    closeSheet();
    toast(`${character.name} انضافت لمجموعتك.`, 'good');
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
  }
}

function addCharacterAdminControls(character) {
  sheetEls.admin.innerHTML = `<button type="button" data-edit>تعديل</button>
    <button type="button" class="danger" data-delete>حذف</button>`;

  sheetEls.admin.querySelector('[data-edit]').addEventListener('click', () => {
    openCharacterEditor(character);
  });

  wireDeleteCharacter(character, sheetEls.admin.querySelector('[data-delete]'));
}

function wireDeleteCharacter(character, button) {
  if (!button) return;

  let armed = false;

  button.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      button.textContent = 'اضغط مرة ثانية للحذف';
      setNote('هذا يشيل الشخصية للجميع. اضغط مرة ثانية للتأكيد.', 'error');
      return;
    }

    deleteCharacterAdmin(character, button);
  });
}

function openCharacterCreator() {
  openSheet(
    {
      id: 'new',
      type: 'character',
      name: 'إضافة شخصية',
      rarity: 'rare',
      art: null,
      summary: 'ارفع صورة الشخصية (الأفضل 225 × 350، وأي مقاس ثاني ينقص للحد) وحدّد سعرها بالكوينز.',
    },
    'character',
  );

  sheetEls.rarity.textContent = 'إدارة السيرفر';
  sheetEls.rarity.style.color = 'var(--gold)';

  sheetEls.controls.innerHTML = `<div class="field">
      <label for="character-name">الاسم</label>
      <input id="character-name" type="text" maxlength="40" placeholder="المراقب" autocomplete="off">
    </div>
    <div class="field">
      <label for="character-price">السعر (كوينز)</label>
      <input id="character-price" type="number" min="0" max="100000" value="100">
    </div>
    <div class="field">
      <label for="character-image">الصورة</label>
      <input id="character-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
      <span id="character-image-note" class="card-meta">PNG أو JPEG أو WebP أو GIF · الحد 10 ميجابايت · الأفضل 225 × 350</span>
    </div>`;

  const nameInput = $('#character-name');
  const priceInput = $('#character-price');

  const refresh = () => {
    const ready = nameInput.value.trim().length > 0 && Boolean(state.characterImage);

    setAction('إضافة شخصية', {
      disabled: state.busy || !ready,
      onClick: () => saveCharacterAdmin({ action: 'create' }),
    });

    if (state.characterImage) {
      setNote(`السعر: ${format(Number(priceInput.value) || 0)} كوينز`);
    }
  };

  nameInput.addEventListener('input', refresh);
  priceInput.addEventListener('input', refresh);
  $('#character-image').addEventListener('change', (event) => {
    readCharacterImageFile(event.target.files?.[0], '#character-image-note').then(refresh);
  });

  refresh();
}

function openCharacterEditor(character) {
  openSheet(
    {
      ...character,
      type: 'character',
      summary: 'غيّر الاسم أو السعر أو صورة الشخصية.',
    },
    'character',
  );

  sheetEls.rarity.textContent = 'إدارة السيرفر';
  sheetEls.rarity.style.color = 'var(--gold)';

  sheetEls.controls.innerHTML = `<div class="field">
      <label for="character-name">الاسم</label>
      <input id="character-name" type="text" maxlength="40" value="${escapeHtml(character.name)}" autocomplete="off">
    </div>
    <div class="field">
      <label for="character-price">السعر (كوينز)</label>
      <input id="character-price" type="number" min="0" max="100000" value="${Number(character.price) || 0}">
    </div>
    <div class="field">
      <label for="character-image">تبديل الصورة (اختياري)</label>
      <input id="character-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif">
      <span id="character-image-note" class="card-meta">PNG أو JPEG أو WebP أو GIF · الحد 10 ميجابايت</span>
    </div>`;

  const nameInput = $('#character-name');

  const refresh = () => {
    setAction('حفظ التغييرات', {
      disabled: state.busy || nameInput.value.trim().length === 0,
      onClick: () => saveCharacterAdmin({ action: 'update', id: character.id }),
    });
  };

  nameInput.addEventListener('input', refresh);
  $('#character-image').addEventListener('change', (event) => {
    readCharacterImageFile(event.target.files?.[0], '#character-image-note').then(refresh);
  });

  sheetEls.admin.innerHTML = '<button type="button" class="danger" data-delete>حذف الشخصية</button>';
  wireDeleteCharacter(character, sheetEls.admin.querySelector('[data-delete]'));

  refresh();
}

async function readCharacterImageFile(file, noteSelector) {
  const note = $(noteSelector);

  if (!file) return null;

  if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) {
    if (note) note.textContent = 'هذا النوع من الملفات مو مدعوم.';
    state.characterImage = null;
    return null;
  }

  if (file.size > 10 * 1024 * 1024) {
    if (note) note.textContent = `حجم الملف ${Math.ceil(file.size / 1024 / 1024)} ميجابايت، والحد 10 ميجابايت.`;
    state.characterImage = null;
    return null;
  }

  const dataUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });

  if (!dataUrl) {
    if (note) note.textContent = 'تعذّر قراءة الصورة.';
    return null;
  }

  state.characterImage = dataUrl;
  state.characterImageName = file.name;
  if (note) note.textContent = `${file.name} · ${Math.ceil(file.size / 1024)} كيلوبايت`;
  sheetEls.art.innerHTML = `<img src="${escapeHtml(dataUrl)}" alt="">`;
  setNote('الصورة جاهزة.');

  return dataUrl;
}

async function saveCharacterAdmin({ action, id = null }) {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد لتعديل المتجر.', 'error');
    return;
  }

  if (state.busy) return;

  const name = $('#character-name')?.value?.trim() || '';
  const price = Number($('#character-price')?.value);

  if (!name) {
    setNote('عط الشخصية اسم.', 'error');
    return;
  }

  if (!Number.isInteger(price) || price < 0) {
    setNote('السعر لازم يكون رقم صحيح من الكوينز.', 'error');
    return;
  }

  if (action === 'create' && !state.characterImage) {
    setNote('اختر صورة للشخصية.', 'error');
    return;
  }

  state.busy = true;
  setAction(action === 'create' ? 'نضيف…' : 'نحفظ…', { disabled: true });

  try {
    const body = {
      guildId: state.guildId,
      action,
      id,
      name,
      price,
    };

    if (state.characterImage) {
      body.image = state.characterImage;
      body.imageName = state.characterImageName;
    }

    const result = await api('/api/admin/character', { method: 'POST', body });

    if (!result.ok) {
      setNote(result.message || REASONS[result.reason] || 'ما انحفظت الشخصية.', 'error');
      state.busy = false;
      return;
    }

    closeSheet();
    toast(
      result.animationWarning ||
        (action === 'create' ? 'انضافت الشخصية.' : 'تحدّثت الشخصية.'),
      result.animationWarning ? 'error' : 'good',
    );
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
  }
}

async function deleteCharacterAdmin(character, button) {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد لتعديل المتجر.', 'error');
    return;
  }

  if (state.busy) return;

  state.busy = true;
  button.disabled = true;
  button.textContent = 'نحذف…';

  try {
    const result = await api('/api/admin/character', {
      method: 'POST',
      body: { guildId: state.guildId, action: 'delete', id: character.id },
    });

    if (!result.ok) {
      setNote(result.message || 'ما انحذفت الشخصية.', 'error');
      state.busy = false;
      button.disabled = false;
      button.textContent = 'اضغط مرة ثانية للحذف';
      return;
    }

    closeSheet();
    toast('انحذفت الشخصية.', 'good');
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
    button.disabled = false;
  }
}

function openReserveSettings() {
  const reserve = state.data.reserve ?? { enabled: true, price: 100 };

  openSheet(
    {
      id: 'reserve-settings',
      type: 'character',
      name: 'إعدادات الحجز',
      rarity: 'rare',
      art: null,
      summary:
        'الأعضاء يدفعون هذا السعر عشان يحجزون اسم شخصية. إذا خفيت الخيار تنشال بطاقته من المتجر، والحجوزات المعلّقة تبقى تقدر تغيّر اسمها.',
    },
    'character',
  );

  sheetEls.rarity.textContent = 'إدارة السيرفر';
  sheetEls.rarity.style.color = 'var(--gold)';

  sheetEls.controls.innerHTML = `<div class="field">
      <label for="reserve-price">السعر الأساسي (كوينز، يتضاعف حسب نموذج الأسعار)</label>
      <input id="reserve-price" type="number" min="0" max="100000" value="${Number(reserve.basePrice ?? reserve.price) || 0}">
    </div>
    <label class="check-row">
      <input id="reserve-enabled" type="checkbox" ${reserve.enabled ? 'checked' : ''}>
      <span>أظهر «احجز شخصيتك» في المتجر</span>
    </label>`;

  setAction('حفظ الإعدادات', { onClick: saveReserveSettings });
}

async function saveReserveSettings() {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد لتعديل المتجر.', 'error');
    return;
  }

  if (state.busy) return;

  const price = Number($('#reserve-price')?.value);
  const enabled = Boolean($('#reserve-enabled')?.checked);

  if (!Number.isInteger(price) || price < 0) {
    setNote('السعر لازم يكون رقم صحيح من الكوينز.', 'error');
    return;
  }

  state.busy = true;
  setAction('نحفظ…', { disabled: true });

  try {
    const result = await api('/api/admin/reserve', {
      method: 'POST',
      body: { guildId: state.guildId, enabled, price },
    });

    if (!result.ok) {
      setNote(result.message || REASONS[result.reason] || 'ما انحفظت الإعدادات.', 'error');
      state.busy = false;
      return;
    }

    closeSheet();
    toast(enabled ? 'الحجوزات ظاهرة.' : 'الحجوزات مخفية.', 'good');
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
  }
}

function openReserveSheet() {
  const reserve = state.data.reserve ?? {};
  const existing = reserve.reservation ?? null;

  openSheet(
    {
      id: existing?.id ?? 'reserve',
      type: 'character',
      name: existing ? 'حجزك' : 'احجز شخصيتك',
      rarity: 'rare',
      art: null,
      summary: existing
        ? `حاجز “${existing.name}”. تقدر تغيّر الاسم لين يشوفه المشرف.`
        : reserve.enabled
          ? `ادفع ${format(reserve.price)} كوينز وترسل اسم شخصية. المشرف يراجع الحجز.`
          : 'حجز الشخصيات مقفّل حاليًا.',
    },
    'character',
  );

  sheetEls.rarity.textContent = existing ? 'بانتظار المراجعة' : reserve.enabled ? 'مفتوح' : 'مقفّل';

  if (!existing && !reserve.enabled) {
    setAction('الحجز مقفّل', { disabled: true, secondary: true });
    return;
  }

  sheetEls.controls.innerHTML = `<div class="field">
      <label for="reservation-name">اسم الشخصية</label>
      <input id="reservation-name" type="text" maxlength="40" value="${escapeHtml(existing?.name ?? '')}" placeholder="المراقب" autocomplete="off">
    </div>`;

  if (existing) {
    setAction('حفظ الاسم', { onClick: saveReservation });
  } else {
    const short = reserve.price > 0 ? balanceNote(reserve.price) : false;
    const label = reserve.price > 0 ? `احجز · ${format(reserve.price)} كوينز` : 'احجز مجانًا';

    setAction(label, { disabled: short, onClick: saveReservation });
  }
}

async function saveReservation() {
  if (state.demo) {
    toast('وضع العرض — افتح المتجر من ديسكورد للحجز.', 'error');
    return;
  }

  if (state.busy) return;

  const name = $('#reservation-name')?.value?.trim() || '';
  const existing = state.data.reserve?.reservation ?? null;

  if (!name) {
    setNote('اكتب اسم الشخصية.', 'error');
    return;
  }

  state.busy = true;
  setAction(existing ? 'نحفظ…' : 'نحجز…', { disabled: true });

  try {
    const result = await api('/api/character/reserve', {
      method: 'POST',
      body: {
        guildId: state.guildId,
        action: existing ? 'update' : 'create',
        id: existing?.id,
        name,
      },
    });

    if (!result.ok) {
      if (result.reason === 'pending') {
        closeSheet();
        toast('عندك حجز معلّق أصلاً.', 'error');
        await loadStore();
        return;
      }

      setNote(result.message || REASONS[result.reason] || 'ما انحفظ الحجز.', 'error');
      state.busy = false;
      return;
    }

    if (result.balance !== undefined) state.data.balance = result.balance;

    closeSheet();
    toast(existing ? 'تغيّر اسم الحجز.' : 'انرسل الحجز للمراجعة.', 'good');
    await loadStore();
  } catch (error) {
    setNote(error.message, 'error');
    state.busy = false;
  }
}

function openReservationsSheet() {
  const list = state.data.reserve?.reservations ?? [];

  openSheet(
    {
      id: 'reservations',
      type: 'character',
      name: 'الحجوزات المعلّقة',
      rarity: 'rare',
      art: null,
      summary: list.length
        ? 'كل حجوزات الشخصيات المعلّقة. العضو يقدر يغيّر اسمه لين تتم المراجعة.'
        : 'ما فيه حجوزات معلّقة حاليًا.',
    },
    'character',
  );

  sheetEls.rarity.textContent = 'إدارة السيرفر';
  sheetEls.rarity.style.color = 'var(--gold)';

  if (list.length > 0) {
    sheetEls.controls.innerHTML = `<ul class="reservation-list">${list
      .map(
        (row) => `<li>
          <strong>${escapeHtml(row.name)}</strong>
          <span>${escapeHtml(row.userName || 'عضو')} · ${escapeHtml(row.userId)} · ${new Date(row.createdAt).toLocaleDateString('ar', { day: 'numeric', month: 'long', year: 'numeric', numberingSystem: 'latn' })}</span>
        </li>`,
      )
      .join('')}</ul>`;
  }

  setAction('إغلاق', { onClick: closeSheet });
}

/* ── Demo data ────────────────────────────────────────────────────────────── */

function demoData() {
  const items = [
    {
      key: 'xp-10',
      type: 'xp',
      name: '10 خبرة',
      summary: 'يضيف 10 خبرة (50 نقطة Nightmare). العقوبات لسا تنقص من المكسب.',
      price: 50,
      amount: 10,
      limit: 0,
      stackable: false,
      needs: [],
      backgroundId: null,
      ownedCount: 0,
      atLimit: false,
      rarity: 'common',
      art: null,
    },
    {
      key: 'behavior-1',
      type: 'behavior',
      name: 'نقطة سلوك حسن',
      summary: 'يضيف نقطة سلوك حسن لبطاقتك. اشترِ أكثر من وحدة مرة وحدة بالكمية.',
      price: 100,
      amount: 1,
      limit: 0,
      stackable: true,
      needs: [],
      backgroundId: null,
      ownedCount: 0,
      atLimit: false,
      rarity: 'rare',
      art: null,
    },
    {
      key: 'profile-title',
      type: 'title',
      name: 'لقب الملف',
      summary: 'يحط اللقب على بطاقتك. اشتره مرة ثانية عشان تغيّره.',
      price: 50,
      amount: 1,
      limit: 0,
      stackable: false,
      needs: ['name'],
      backgroundId: null,
      ownedCount: 0,
      atLimit: false,
      rarity: 'common',
      art: null,
    },
    {
      key: 'emoji-slot',
      type: 'emoji',
      name: 'إيموجي سيرفر',
      summary: 'البوت يرفع الإيموجي اللي تعطيه.',
      price: 100,
      amount: 1,
      limit: 3,
      stackable: false,
      needs: ['name', 'image'],
      backgroundId: null,
      ownedCount: 1,
      atLimit: false,
      rarity: 'common',
      art: null,
    },
    {
      key: 'custom-role',
      type: 'role',
      name: 'رتبة خاصة',
      summary: 'ينشئ لك رتبة خاصة باسمك ويعطيك إياها. تقدر تغيّر لونها بعدين بأمر لون.',
      price: 180,
      amount: 1,
      limit: 1,
      stackable: false,
      needs: ['name'],
      backgroundId: null,
      ownedCount: 0,
      atLimit: false,
      rarity: 'rare',
      art: null,
    },
    {
      key: 'nickname',
      type: 'nickname',
      name: 'تغيير اسمك',
      summary: 'البوت يغيّر اسمك في السيرفر للاسم اللي تكتبه (حتى 32 حرف).',
      price: 25,
      amount: 1,
      limit: 0,
      stackable: false,
      needs: ['name'],
      backgroundId: null,
      ownedCount: 0,
      atLimit: false,
      rarity: 'common',
      art: null,
    },
    {
      key: 'voice-room',
      type: 'voice',
      name: 'غرفة صوتية خاصة',
      summary: 'ينشئ لك غرفة صوتية باسمك تحت «الغرف الخاصة».',
      price: 200,
      amount: 1,
      limit: 1,
      stackable: false,
      needs: ['name'],
      backgroundId: null,
      ownedCount: 0,
      atLimit: false,
      rarity: 'epic',
      art: null,
    },
    {
      key: 'lottery-ticket',
      type: 'lottery',
      name: 'تذكرة يانصيب',
      summary: 'تذكرة في سحب الجمعة. الفائز ياخذ 80% من قيمة تذاكر الأسبوع.',
      price: 10,
      amount: 1,
      limit: 0,
      stackable: true,
      needs: [],
      backgroundId: null,
      ownedCount: 0,
      atLimit: false,
      rarity: 'common',
      art: null,
    },
  ];

  items.push(
    {
      key: 'design:bg-01-sakura-dusk',
      type: 'background',
      name: 'خلفية غروب الساكورا',
      summary: 'تفتح لك تصميم غروب الساكورا لبطاقة ملفك.',
      price: 130,
      defaultPrice: 130,
      amount: 1,
      limit: 1,
      stackable: false,
      needs: [],
      backgroundId: 'bg-01-sakura-dusk',
      level: 1,
      ownedCount: 0,
      atLimit: false,
      rarity: 'rare',
      art: '/assets/backgrounds/bg-01-sakura-dusk.jpg',
    },
    {
      key: 'design:bg-05-violet-storm',
      type: 'background',
      name: 'خلفية عاصفة بنفسجية',
      summary: 'تفتح لك تصميم عاصفة بنفسجية لبطاقة ملفك.',
      price: 200,
      defaultPrice: 200,
      amount: 1,
      limit: 1,
      stackable: false,
      needs: [],
      backgroundId: 'bg-05-violet-storm',
      level: 1,
      ownedCount: 1,
      atLimit: true,
      rarity: 'epic',
      art: '/assets/backgrounds/bg-05-violet-storm.jpg',
    },
    {
      key: 'design:bg-31-candy-rainbow',
      type: 'background',
      name: 'خلفية قوس حلوى',
      summary: 'تفتح لك تصميم قوس حلوى لبطاقة ملفك.',
      price: 320,
      defaultPrice: 320,
      amount: 1,
      limit: 1,
      stackable: false,
      needs: [],
      backgroundId: 'bg-31-candy-rainbow',
      level: 1,
      ownedCount: 0,
      atLimit: false,
      rarity: 'legendary',
      art: '/assets/backgrounds/bg-31-candy-rainbow.jpg',
    },
  );

  const backgrounds = [
    {
      id: 'custom',
      name: 'خلفية مخصصة',
      level: 50,
      price: 0,
      rarity: 'epic',
      art: '/assets/backgrounds/bg-08-cotton-candy.jpg',
      theme: null,
      custom: true,
      hasImage: true,
      canUpload: true,
      unlocked: true,
      owned: true,
      selected: false,
    },
    { id: 'default', name: 'الكلاسيكية', level: 1, price: 0, rarity: 'common', art: null, unlocked: true, owned: true, selected: true },
    { id: 'bg-01-sakura-dusk', name: 'غروب الساكورا', level: 1, price: 130, rarity: 'rare', art: '/assets/backgrounds/bg-01-sakura-dusk.jpg', unlocked: false, owned: false, selected: false },
    { id: 'bg-05-violet-storm', name: 'عاصفة بنفسجية', level: 1, price: 200, rarity: 'epic', art: '/assets/backgrounds/bg-05-violet-storm.jpg', unlocked: true, owned: true, selected: false },
    { id: 'bg-31-candy-rainbow', name: 'قوس حلوى', level: 1, price: 320, rarity: 'legendary', art: '/assets/backgrounds/bg-31-candy-rainbow.jpg', unlocked: false, owned: false, selected: false },
    { id: 'tier-15', name: 'مدّ', level: 15, price: 0, rarity: 'common', art: '/assets/backgrounds/tier-15.jpg', unlocked: true, owned: true, selected: false },
    { id: 'tier-20', name: 'جمشت', level: 20, price: 0, rarity: 'common', art: '/assets/backgrounds/tier-20.jpg', unlocked: false, owned: true, selected: false },
    { id: 'tier-30', name: 'شمسي', level: 30, price: 0, rarity: 'common', art: '/assets/backgrounds/tier-30.jpg', unlocked: false, owned: true, selected: false },
  ];

  // Mirror the server's rent shape so the demo shows the same controls.
  const demoRent = (item) => {
    const weekly = item.type === 'background' || item.type === 'title' || item.type === 'role';
    const monthly = item.type === 'emoji';

    if (!weekly && !monthly) {
      return {
        rentable: false,
        rentOnly: false,
        rentDays: 0,
        rentPrice: null,
        rentBasePrice: null,
        renewalPrice: null,
      };
    }

    const days = weekly ? 7 : 30;
    const rent = Math.max(1, Math.ceil(item.price / (weekly ? 12 : 4)));

    return {
      rentable: true,
      rentOnly: item.type === 'role',
      rentDays: days,
      rentPrice: rent,
      rentBasePrice: rent,
      renewalPrice: Math.max(1, Math.ceil(rent * 0.9)),
    };
  };

  for (const item of items) {
    Object.assign(item, { basePrice: item.price, discount: 0, rental: null }, demoRent(item));
  }

  for (const background of backgrounds) {
    const item = items.find((entry) => entry.backgroundId === background.id);

    Object.assign(
      background,
      { basePrice: background.price, discount: 0, rental: null },
      item ? demoRent(item) : demoRent({ type: 'level' }),
    );
  }

  // A couple of shelf discounts so the demo shows the strikethrough price and
  // the weekly note without needing a real rotation row.
  const saleTitle = items.find((item) => item.key === 'profile-title');
  if (saleTitle) {
    saleTitle.discount = 30;
    saleTitle.price = Math.ceil(saleTitle.basePrice * 0.7);
  }

  const saleBackground = backgrounds.find((background) => background.id === 'bg-01-sakura-dusk');
  if (saleBackground) {
    saleBackground.discount = 25;
    saleBackground.price = Math.ceil(saleBackground.basePrice * 0.75);
  }

  // One rented title and one rented design so the demo shows both renewal
  // surfaces: the rent toggle on an item and the renewal button on a background.
  const demoDeadline = { startedAt: Date.now() - 2 * 86_400_000, expiresAt: Date.now() + 5 * 86_400_000 };
  const rentedTitle = items.find((item) => item.key === 'profile-title');
  if (rentedTitle) rentedTitle.rental = demoDeadline;

  const rentedBackground = backgrounds.find((background) => background.id === 'bg-01-sakura-dusk');
  if (rentedBackground) {
    rentedBackground.rental = demoDeadline;
    rentedBackground.unlocked = true;
    rentedBackground.owned = true;
  }

  const characters = [
    {
      id: 'char-watcher',
      name: 'المراقب',
      price: 120,
      basePrice: 150,
      discount: 20,
      rarity: 'rare',
      art: '/assets/backgrounds/bg-05-violet-storm.jpg',
      owned: false,
    },
    {
      id: 'char-oracle',
      name: 'عرّافة الرماد',
      price: 320,
      basePrice: 320,
      discount: 0,
      rarity: 'legendary',
      art: '/assets/backgrounds/bg-31-candy-rainbow.jpg',
      owned: true,
    },
  ];

  return {
    guild: { id: 'demo', name: 'البرج', icon: null },
    user: { id: 'demo', name: 'عضو تجريبي', username: 'demo', avatar: 'https://cdn.discordapp.com/embed/avatars/3.png' },
    balance: 420,
    level: 12,
    maxStack: 100,
    currency: 'coins',
    canManage: true,
    customLevel: 50,
    rotation: {
      enabled: true,
      mode: 'auto',
      hideRest: true,
      name: 'رف الأسبوع',
      end: Date.now() + 3 * 86_400_000,
      slots: 8,
      discounted: 2,
      relaxed: false,
    },
    auction: {
      id: 7,
      title: 'خلفية غروب الساكورا',
      description: 'قطعة نادرة من مزاد الجمعة، نسخة وحدة فقط.',
      type: 'catalog',
      typeLabel: 'منتج من المتجر',
      art: '/assets/backgrounds/bg-01-sakura-dusk.jpg',
      startPrice: 100,
      currentBid: 260,
      bidderName: 'عضو تجريبي',
      topBidderId: 'demo-member',
      mine: 260,
      bidCount: 4,
      minNext: 261,
      endsAt: Date.now() + 3 * 60 * 60 * 1000 + 25 * 60 * 1000,
      extended: false,
      custom: false,
    },
    items,
    backgrounds,
    characters,
    reserve: {
      enabled: true,
      price: 120,
      hasPending: false,
      reservation: null,
      pendingCount: 1,
      reservations: [
        {
          id: 1,
          userId: 'demo-member',
          userName: 'عضو تجريبي',
          name: 'الحارس',
          status: 'pending',
          price: 120,
          createdAt: Date.now() - 86_400_000,
        },
      ],
    },
  };
}

/* ── Wire up ──────────────────────────────────────────────────────────────── */

// iOS WebKit only applies :active styles when a touchstart listener exists.
document.addEventListener('touchstart', () => {}, { passive: true });

for (const closer of document.querySelectorAll('[data-close]')) {
  closer.addEventListener('click', closeSheet);
}

for (const closer of document.querySelectorAll('[data-bid-close]')) {
  closer.addEventListener('click', closeBidSheet);
}

bidEls.action.addEventListener('click', bidFromSheet);

bidEls.amount.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    bidFromSheet();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeSheet();
    closeBidSheet();
  }
});

const searchInputEl = $('#search-input');
searchInputEl?.addEventListener('input', () => {
  state.search = searchInputEl.value;
  renderGrid();
});
$('#search-clear')?.addEventListener('click', () => {
  state.search = '';
  if (searchInputEl) {
    searchInputEl.value = '';
    searchInputEl.focus();
  }
  renderGrid();
});

$('#boot-retry').addEventListener('click', () => {
  location.reload();
});

window.addEventListener('resize', () => {
  syncTabMask();
  positionTabIndicator(false);
});

if ('ResizeObserver' in window) {
  const tabsRail = $('#tabs');
  if (tabsRail) {
    new ResizeObserver(() => {
      syncTabMask();
      positionTabIndicator(false);
    }).observe(tabsRail);
  }
}

document.fonts?.ready?.then(() => positionTabIndicator(false)).catch(() => {});

boot();
