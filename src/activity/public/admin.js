const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

const state = {
  tab: 'overview',
  all: false,
  tabs: [],
  guild: null,
  channels: [],
  categories: [],
  roles: [],
  member: null,
};

const ROTATION_TYPE_LABELS = {
  background: 'الخلفيات',
  title: 'الألقاب',
  character: 'الشخصيات',
};

const CHARACTER_RARITY_LABELS = {
  common: 'عادي',
  rare: 'نادر',
  epic: 'ملحمي',
  legendary: 'أسطوري',
};

function characterRarityOptions(current) {
  const selected = current ?? '';

  return [
    `<option value="" ${selected === '' ? 'selected' : ''}>تلقائي (حسب السعر)</option>`,
    ...Object.entries(CHARACTER_RARITY_LABELS).map(
      ([value, label]) =>
        `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`,
    ),
  ].join('');
}

const STORE_TYPE_LABELS = {
  background: 'خلفية',
  xp: 'خبرة',
  behavior: 'سلوك',
  title: 'لقب',
  role: 'رتبة',
  emoji: 'إيموجي',
  nickname: 'اسم',
  voice: 'صوتية',
  lottery: 'يانصيب',
  room: 'روم',
  character: 'شخصية',
};

const TRANSFER_FIELDS = [
  ['weeklyCap', 'الحد الأسبوعي للإرسال'],
  ['receiveCap', 'حد الاستلام الأسبوعي'],
  ['minAgeDays', 'أقل عمر للحساب (أيام)'],
  ['alertThreshold', 'حد تنبيه المشرفين'],
];

let toastTimer = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function toast(message, kind = 'good') {
  toastEl.textContent = message;
  toastEl.className = `toast ${kind}`;
  toastEl.hidden = false;

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 3200);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};

  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
    headers['X-Panel-Request'] = '1';
  }

  let response;

  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, reason: 'network' };
  }

  let data = null;

  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (response.status === 401 && path !== '/api/panel/login') {
    renderLogin();
  }

  return { status: response.status, ...(data ?? { ok: false, reason: 'network' }) };
}

function errorText(data) {
  const reasons = {
    auth: 'انتهت الجلسة. سجّل دخول مرة ثانية.',
    forbidden: 'هذا القسم مو ضمن صلاحيتك.',
    network: 'تعذّر الاتصال بالبوت.',
    password: 'كلمة المرور غلط.',
    rate_limited: 'محاولات كثيرة. انتظر دقيقة.',
    not_configured: 'اللوحة غير مفعّلة. حط PANEL_PASSWORD في .env.',
    guild: 'البوت ما هو متصل بالسيرفر الحين.',
    channel: 'القناة غير صالحة.',
    value: 'القيمة غير صالحة.',
    field: 'الحقل غير معروف.',
    item: 'الصنف غير موجود.',
    type: 'نوع التذكرة غير صالح.',
    ticket: 'التذكرة غير موجودة.',
    discount: 'الخصم لازم من 0 إلى 90.',
    price: 'السعر لازم رقم موجب.',
    settings: 'الإعدادات غير صالحة.',
    mode: 'وضع الترحيب غير صالح.',
    style: 'نمط الترحيب غير صالح.',
    styles: 'اختر نمط ترحيب واحد على الأقل.',
    gif: 'رابط GIF غير صالح.',
    role: 'الرتبة غير صالحة.',
    timezone: 'المنطقة الزمنية غير صالحة.',
    message: 'الرسالة طويلة (الحد 1000 حرف).',
    log_channel: 'اختر قناة اللوق أول.',
    json: 'البيانات المرسلة غير صالحة.',
    size: 'الطلب كبير.',
    not_found: 'ما لقينا الطلب.',
  };

  return data.message || reasons[data.reason] || 'صار خطأ غير متوقع.';
}

/* ── Shell ────────────────────────────────────────────────────────────────── */

function renderMessage(title, text) {
  app.innerHTML = `
    <div class="login card">
      <h1>${esc(title)}</h1>
      <p class="muted">${esc(text)}</p>
    </div>
  `;
}

function renderLogin() {
  app.innerHTML = `
    <div class="login card">
      <h1>لوحة تحكم Tower Assistant</h1>
      <p class="muted">اكتب كلمة المرور — كلمة الإدارة تفتح كل الأقسام، وكلمة القسم تفتح قسمها بس.</p>
      <form id="login-form">
        <input type="password" id="login-password" autocomplete="current-password" placeholder="كلمة المرور" />
        <button type="submit">دخول</button>
        <div class="error" id="login-error" hidden></div>
      </form>
    </div>
  `;

  const form = document.getElementById('login-form');
  const input = document.getElementById('login-password');
  const errorEl = document.getElementById('login-error');

  input.focus();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorEl.hidden = true;

    const result = await api('/api/panel/login', {
      method: 'POST',
      body: { password: input.value },
    });

    if (result.ok) {
      input.value = '';
      state.all = Boolean(result.all);
      state.tabs = Array.isArray(result.tabs) ? result.tabs : [];
      await renderShell();
      return;
    }

    errorEl.textContent = errorText(result);
    errorEl.hidden = false;
  });
}

const TABS = [
  ['overview', 'نظرة عامة'],
  ['store', 'المتجر'],
  ['rotation', 'الدوران'],
  ['economy', 'الاقتصاد'],
  ['welcome', 'الترحيب'],
  ['birthdays', 'الأعياد'],
  ['quiz', 'الكويز'],
  ['tickets', 'التذاكر'],
  ['members', 'الأعضاء'],
];

const TAB_LABELS = Object.fromEntries(TABS.map(([id, label]) => [id, label]));

function allowedTabs() {
  if (state.all) return TABS;
  return TABS.filter(([id]) => id !== 'overview' && state.tabs.includes(id));
}

async function renderShell() {
  const tabs = allowedTabs();

  if (!tabs.some(([id]) => id === state.tab)) {
    state.tab = tabs[0]?.[0] ?? 'overview';
  }

  app.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <div class="avatar" id="brand-avatar"></div>
        <div>
          <h1 id="brand-title">لوحة التحكم</h1>
          <div class="muted" id="brand-sub"></div>
        </div>
      </div>
      <button id="logout" class="secondary small">خروج</button>
    </div>
    <nav class="tabs" id="tabs">
      ${tabs.map(([id, label]) => `<button class="tab${id === state.tab ? ' active' : ''}" data-tab="${id}">${esc(label)}</button>`).join('')}
    </nav>
    <main id="view"></main>
  `;

  document.getElementById('tabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab]');
    if (!button) return;
    state.tab = button.dataset.tab;

    for (const tab of document.querySelectorAll('.tab')) {
      tab.classList.toggle('active', tab.dataset.tab === state.tab);
    }

    renderTab();
  });

  document.getElementById('logout').addEventListener('click', async () => {
    await api('/api/panel/logout', { method: 'POST' });
    renderLogin();
  });

  await loadHeader();
  await renderTab();
}

async function loadHeader() {
  const data = await api('/api/panel/overview');

  if (!data.ok) return;

  state.guild = data.guild;
  state.channels = data.channels ?? [];
  state.categories = data.categories ?? [];
  state.roles = data.roles ?? [];

  document.getElementById('brand-title').textContent = data.guild.name;

  if (data.restricted) {
    const labels = state.tabs.map((id) => TAB_LABELS[id]).filter(Boolean);
    document.getElementById('brand-sub').textContent = `وصول محدود: ${labels.join(' · ') || '—'}`;
    return;
  }

  document.getElementById('brand-sub').textContent = `التذاكر المفتوحة: ${data.ticketsOpen} · الدوران: ${
    data.rotation.enabled ? (data.rotation.mode === 'manual' ? 'يدوي' : 'تلقائي') : 'مقفل'
  }`;
}

function view() {
  return document.getElementById('view');
}

async function renderTab() {
  const target = view();

  if (!target) return;

  if (!state.all && (state.tab === 'overview' || !state.tabs.includes(state.tab))) {
    state.tab = allowedTabs()[0]?.[0] ?? 'overview';

    for (const tab of document.querySelectorAll('.tab')) {
      tab.classList.toggle('active', tab.dataset.tab === state.tab);
    }
  }

  target.innerHTML = '<p class="muted">جاري التحميل…</p>';

  switch (state.tab) {
    case 'store':
      await renderStore();
      break;
    case 'rotation':
      await renderRotation();
      break;
    case 'economy':
      await renderEconomy();
      break;
    case 'welcome':
      await renderWelcome();
      break;
    case 'birthdays':
      await renderBirthdays();
      break;
    case 'quiz':
      await renderQuiz();
      break;
    case 'tickets':
      await renderTickets();
      break;
    case 'members':
      renderMembers();
      break;
    default:
      await renderOverview();
  }
}

/* ── Overview ─────────────────────────────────────────────────────────────── */

async function renderOverview() {
  const data = await api('/api/panel/overview');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  state.guild = data.guild;
  state.channels = data.channels ?? [];
  state.categories = data.categories ?? [];
  state.roles = data.roles ?? [];

  const uptime = data.uptimeSeconds ?? 0;
  const hours = Math.floor(uptime / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);
  const rotationLabel = data.rotation.enabled
    ? data.rotation.mode === 'manual'
      ? 'يدوي'
      : 'تلقائي'
    : 'مقفل';

  target.innerHTML = `
    <div class="card">
      <h2>${esc(data.guild.name)}</h2>
      <p class="muted">${esc(data.guild.id)} · ${data.guild.memberCount} عضو</p>
    </div>
    <div class="grid">
      <div class="stat"><div class="label">الإصدار</div><div class="value">${esc(data.build?.commit ?? '—')}</div><div class="muted">${esc(data.build?.date ?? '')}</div></div>
      <div class="stat"><div class="label">مدة التشغيل</div><div class="value">${hours}س ${minutes}د</div></div>
      <div class="stat"><div class="label">التذاكر المفتوحة</div><div class="value">${data.tickets.open ?? 0}</div></div>
      <div class="stat"><div class="label">التذاكر المقفلة</div><div class="value">${data.tickets.closed ?? 0}</div></div>
      <div class="stat"><div class="label">التذاكر المحذوفة</div><div class="value">${data.tickets.deleted ?? 0}</div></div>
      <div class="stat"><div class="label">أنواع التذاكر</div><div class="value">${data.ticketTypes}</div></div>
      <div class="stat"><div class="label">الدوران الأسبوعي</div><div class="value">${esc(rotationLabel)}</div></div>
    </div>
  `;
}

/* ── Store ────────────────────────────────────────────────────────────────── */

const storeUi = {
  subtab: 'characters',
  query: '',
  status: 'all',
  editing: null,
};

function normalizeArabic(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

function inventoryMatches(query, ...parts) {
  const needle = normalizeArabic(query);
  if (!needle) return true;
  return parts.some((part) => normalizeArabic(part).includes(needle));
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('read'));
    reader.readAsDataURL(file);
  });
}

function statusMatches({ enabled, archived = false }) {
  switch (storeUi.status) {
    case 'enabled':
      return enabled && !archived;
    case 'disabled':
      return !enabled && !archived;
    case 'archived':
      return archived;
    default:
      return true;
  }
}

function characterStatusMatches(character) {
  switch (storeUi.status) {
    case 'enabled':
      return !character.archived;
    case 'disabled':
      return false;
    case 'archived':
      return character.archived;
    default:
      return true;
  }
}

function storeResultError(result) {
  return result?.message || errorText(result);
}

/* ── Store inventory ──────────────────────────────────────────────────────── */

async function renderStore() {
  const data = await api('/api/panel/store');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  paintStore(data);
}

function paintStore(data) {
  const target = view();
  const { items = [], characters = [], backgrounds = [], model, channels = [] } = data;
  const otherItems = items.filter((item) => item.type !== 'background');
  const subtab = storeUi.subtab;

  target.innerHTML = `
    <div class="card">
      <h2>نموذج الأسعار</h2>
      <p class="muted">يضرب الأسعار الأساسية كلها (بما فيها الشخصيات). التعديل اليدوي لصنف معيّن ما يتأثر.</p>
      <div class="row">
        <label>النموذج الفعّال
          <select id="model-active">
            ${model.models
              .map(
                (entry) =>
                  `<option value="${entry.number}" ${entry.number === model.active ? 'selected' : ''}>${entry.number}. ${esc(entry.name)} — ${entry.percent}%</option>`,
              )
              .join('')}
          </select>
        </label>
        <button id="model-apply">تفعيل النموذج</button>
        <button id="model-reset" class="secondary">استعادة النسب الافتراضية</button>
      </div>
      <div class="row">
        ${model.models
          .map(
            (entry) => `
          <label>${esc(entry.name)} (%)
            <input type="number" min="50" max="500" step="1" data-model-pct="${entry.number}" value="${entry.percent}" />
          </label>`,
          )
          .join('')}
        <button id="model-save-pcts">حفظ النسب</button>
      </div>
    </div>
    <div class="card inventory-card">
      <div class="inventory-head">
        <h2>المخزون</h2>
        <div class="subtabs" role="tablist">
          <button type="button" class="subtab ${subtab === 'characters' ? 'active' : ''}" data-store-subtab="characters">الشخصيات (${characters.length})</button>
          <button type="button" class="subtab ${subtab === 'backgrounds' ? 'active' : ''}" data-store-subtab="backgrounds">الخلفيات (${backgrounds.length})</button>
          <button type="button" class="subtab ${subtab === 'items' ? 'active' : ''}" data-store-subtab="items">الأصناف الأخرى (${otherItems.length})</button>
        </div>
      </div>
      <div class="inventory-toolbar">
        <input id="inventory-search" type="search" placeholder="ابحث بالاسم أو العمل أو الآيدي..." value="${esc(storeUi.query)}" />
        <select id="inventory-status">
          <option value="all" ${storeUi.status === 'all' ? 'selected' : ''}>كل الحالات</option>
          <option value="enabled" ${storeUi.status === 'enabled' ? 'selected' : ''}>مفعّل</option>
          <option value="disabled" ${storeUi.status === 'disabled' ? 'selected' : ''}>معطّل</option>
          <option value="archived" ${storeUi.status === 'archived' ? 'selected' : ''}>مؤرشف</option>
        </select>
      </div>
      <div id="inventory-body"></div>
    </div>
  `;

  document.getElementById('model-apply').addEventListener('click', async () => {
    const active = Number(document.getElementById('model-active').value);
    const result = await api('/api/panel/store/pricemodel', { method: 'POST', body: { active } });
    if (!result.ok) return toast(errorText(result), 'bad');
    toast('تم تفعيل النموذج.');
    renderStore();
  });

  document.getElementById('model-reset').addEventListener('click', async () => {
    const result = await api('/api/panel/store/pricemodel', { method: 'POST', body: { reset: true } });
    if (!result.ok) return toast(errorText(result), 'bad');
    toast('رجعت النسب الافتراضية.');
    renderStore();
  });

  document.getElementById('model-save-pcts').addEventListener('click', async () => {
    for (const input of document.querySelectorAll('[data-model-pct]')) {
      const number = Number(input.dataset.modelPct);
      const percent = Number(input.value);
      const result = await api('/api/panel/store/pricemodel', {
        method: 'POST',
        body: { number, percent },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
    }

    toast('انحفظت النسب.');
    renderStore();
  });

  target.querySelectorAll('[data-store-subtab]').forEach((button) => {
    button.addEventListener('click', () => {
      storeUi.subtab = button.dataset.storeSubtab;
      storeUi.editing = null;
      paintStore(data);
    });
  });

  target.querySelector('#inventory-search')?.addEventListener('input', (event) => {
    storeUi.query = event.target.value;
    paintInventory(data);
  });

  target.querySelector('#inventory-status')?.addEventListener('change', (event) => {
    storeUi.status = event.target.value;
    paintInventory(data);
  });

  paintInventory(data);
}

function paintInventory(data) {
  const container = view().querySelector('#inventory-body');
  if (!container) return;

  if (storeUi.subtab === 'backgrounds') paintBackgrounds(container, data);
  else if (storeUi.subtab === 'items') paintOtherItems(container, data);
  else paintCharacters(container, data);
}

function paintCharacters(container, data) {
  const editing = storeUi.editing?.kind === 'character' ? storeUi.editing : null;
  const editCharacter = editing?.id
    ? data.characters.find((character) => character.id === editing.id) ?? null
    : null;
  const list = data.characters.filter(
    (character) =>
      characterStatusMatches(character) &&
      inventoryMatches(storeUi.query, character.name, character.series ?? '', character.id),
  );

  container.innerHTML = `
    <div class="inventory-actions">
      ${editing ? '' : '<button type="button" id="character-add" class="small">+ إضافة شخصية</button>'}
    </div>
    ${
      editing
        ? `<form id="character-form" class="subcard">
      <h3>${editCharacter ? `تعديل شخصية: ${esc(editCharacter.name)}` : 'إضافة شخصية جديدة'}</h3>
      <div class="form-grid">
        <label>الاسم
          <input id="character-name" type="text" maxlength="40" required value="${esc(editCharacter?.name ?? '')}" />
        </label>
        <label>اسم العمل (اختياري)
          <input id="character-series" type="text" maxlength="80" value="${esc(editCharacter?.series ?? '')}" />
        </label>
        <label>التصنيف
          <select id="character-rarity">${characterRarityOptions(editCharacter?.rarity)}</select>
        </label>
        <label>السعر الأساسي (قبل مضاعف نموذج الأسعار)
          <input id="character-price" type="number" min="0" max="100000" step="1" value="${Number(editCharacter?.basePrice ?? editCharacter?.price ?? 100)}" />
        </label>
        <label>الصورة ${editCharacter ? '(اختياري للتبديل)' : ''}
          <input id="character-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif" ${editCharacter ? '' : 'required'} />
        </label>
      </div>
      ${
        editCharacter
          ? `<div class="edit-preview">
              ${editCharacter.art ? `<img class="thumb" src="${esc(editCharacter.art)}" alt="" />` : ''}
              <span class="muted">السعر الفعلي الحالي: <strong>${Number(editCharacter.effectivePrice).toLocaleString('en-US')}</strong> عملة · المالكين: ${editCharacter.owners}</span>
            </div>`
          : '<p class="muted">السعر اللي تكتبه أساسي؛ السعر الفعلي يتحدد حسب نموذج الأسعار الفعّال.</p>'
      }
      <div class="row">
        <button type="submit" class="small">حفظ الشخصية</button>
        <button type="button" id="character-cancel" class="small secondary">إلغاء</button>
      </div>
    </form>`
        : ''
    }
    ${
      list.length
        ? `<div class="table-wrap"><table>
      <thead><tr><th>الصورة</th><th>الشخصية</th><th>التصنيف</th><th>السعر الأساسي</th><th>السعر الفعلي</th><th>المالكون</th><th>الحالة</th><th></th></tr></thead>
      <tbody>
        ${list
          .map(
            (character) => `
          <tr>
            <td>${character.art ? `<img class="thumb" src="${esc(character.art)}" alt="" />` : '<span class="thumb placeholder">—</span>'}</td>
            <td>
              <div>${esc(character.name)}</div>
              <div class="muted">${esc(character.series || 'بدون عمل')} · ${esc(character.id)}</div>
            </td>
            <td>${esc(CHARACTER_RARITY_LABELS[character.effectiveRarity] ?? 'عادي')}</td>
            <td>${Number(character.basePrice).toLocaleString('en-US')}</td>
            <td>${Number(character.effectivePrice).toLocaleString('en-US')}</td>
            <td>${character.owners}</td>
            <td>${character.archived ? '<span class="pill bad">مؤرشفة</span>' : '<span class="pill good">مفعّلة</span>'}</td>
            <td class="actions-cell">
              <button type="button" class="small edit-character" data-id="${esc(character.id)}">تعديل</button>
              ${
                character.archived
                  ? `<button type="button" class="small restore-character" data-id="${esc(character.id)}">استرجاع</button>`
                  : `<button type="button" class="small secondary archive-character" data-id="${esc(character.id)}">أرشفة</button>`
              }
              <button type="button" class="small danger delete-character" data-id="${esc(character.id)}">حذف</button>
            </td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table></div>`
        : '<p class="muted empty-state">ما فيه شخصيات تطابق البحث.</p>'
    }
  `;

  container.querySelector('#character-add')?.addEventListener('click', () => {
    storeUi.editing = { kind: 'character', id: null };
    paintInventory(data);
  });

  container.querySelector('#character-cancel')?.addEventListener('click', () => {
    storeUi.editing = null;
    paintInventory(data);
  });

  container.querySelectorAll('.edit-character').forEach((button) => {
    button.addEventListener('click', () => {
      storeUi.editing = { kind: 'character', id: button.dataset.id };
      paintInventory(data);
    });
  });

  container.querySelectorAll('.archive-character').forEach((button) => {
    button.addEventListener('click', async () => {
      const result = await api('/api/panel/characters', {
        method: 'POST',
        body: { action: 'archive', id: button.dataset.id },
      });
      if (!result.ok) return toast(storeResultError(result), 'bad');
      toast('انأرشفت الشخصية.');
      renderStore();
    });
  });

  container.querySelectorAll('.restore-character').forEach((button) => {
    button.addEventListener('click', async () => {
      const result = await api('/api/panel/characters', {
        method: 'POST',
        body: { action: 'restore', id: button.dataset.id },
      });
      if (!result.ok) return toast(storeResultError(result), 'bad');
      toast('ررجعت الشخصية للمتجر.');
      renderStore();
    });
  });

  container.querySelectorAll('.delete-character').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!confirm('حذف الشخصية نهائيًا؟ المالكين الحاليين يفقدونها من السجل.')) return;
      const result = await api('/api/panel/characters', {
        method: 'POST',
        body: { action: 'delete', id: button.dataset.id },
      });
      if (!result.ok) return toast(storeResultError(result), 'bad');
      toast('انحذفت الشخصية.');
      renderStore();
    });
  });

  container.querySelector('#character-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = container.querySelector('#character-name').value.trim();
    const series = container.querySelector('#character-series').value;
    const rarity = container.querySelector('#character-rarity').value || null;
    const price = Number(container.querySelector('#character-price').value);
    const file = container.querySelector('#character-image').files?.[0] ?? null;

    if (!name) return toast('اكتب اسم الشخصية.', 'bad');
    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      return toast('السعر لازم يكون من 0 إلى 100000.', 'bad');
    }
    if (!editing.id && !file) return toast('اختر صورة للشخصية.', 'bad');

    try {
      const body = {
        action: editing.id ? 'update' : 'create',
        id: editing.id ?? undefined,
        name,
        series,
        rarity,
        price,
      };

      if (file) {
        body.image = await fileToDataUrl(file);
        body.imageName = file.name;
      }

      const result = await api('/api/panel/characters', { method: 'POST', body });
      if (!result.ok) return toast(storeResultError(result), 'bad');
      if (result.animationWarning) toast(result.animationWarning, 'bad');
      else toast(editCharacter ? 'انحفظت الشخصية.' : 'انضافت الشخصية.');
      storeUi.editing = null;
      renderStore();
    } catch {
      toast('ما قدرنا نقرأ الصورة.', 'bad');
    }
  });
}

function paintBackgrounds(container, data) {
  const editing = storeUi.editing?.kind === 'background' ? storeUi.editing : null;
  const editBackground = editing?.id
    ? data.backgrounds.find((background) => background.id === editing.id) ?? null
    : null;
  const list = data.backgrounds.filter(
    (background) =>
      statusMatches({ enabled: background.enabled }) &&
      inventoryMatches(storeUi.query, background.name, background.id),
  );

  container.innerHTML = `
    <div class="inventory-actions">
      ${editing ? '' : '<button type="button" id="background-add" class="small">+ إضافة خلفية</button>'}
    </div>
    ${
      editing
        ? `<form id="background-form" class="subcard">
      <h3>${editBackground ? `تعديل خلفية: ${esc(editBackground.name)}` : 'إضافة خلفية جديدة'}</h3>
      <div class="form-grid">
        <label>الاسم
          <input id="background-name" type="text" maxlength="40" required value="${esc(editBackground?.name ?? '')}" />
        </label>
        <label>السعر الأساسي (قبل نموذج الأسعار)
          <input id="background-price" type="number" min="0" max="100000" step="1" value="${Number(editBackground?.basePrice ?? 100)}" />
        </label>
        <label>المستوى
          <input id="background-level" type="number" min="1" max="999" step="1" value="${Number(editBackground?.level ?? 1)}" />
        </label>
        <label>الصورة ${editBackground ? '(اختياري للتبديل)' : ''}
          <input id="background-image" type="file" accept="image/png,image/jpeg,image/webp,image/gif" ${editBackground ? '' : 'required'} />
        </label>
      </div>
      ${
        editBackground
          ? `<div class="edit-preview">
              ${editBackground.art ? `<img class="thumb" src="${esc(editBackground.art)}" alt="" />` : ''}
              <span class="muted">السعر الفعلي الحالي: <strong>${Number(editBackground.effectivePrice).toLocaleString('en-US')}</strong></span>
            </div>`
          : ''
      }
      <div class="row">
        <button type="submit" class="small">حفظ الخلفية</button>
        <button type="button" id="background-cancel" class="small secondary">إلغاء</button>
      </div>
    </form>`
        : ''
    }
    ${
      list.length
        ? `<div class="table-wrap"><table>
      <thead><tr><th>الصورة</th><th>الخلفية</th><th>المستوى</th><th>السعر الأساسي</th><th>السعر الفعلي</th><th>الحالة</th><th></th></tr></thead>
      <tbody>
        ${list
          .map(
            (background) => `
          <tr>
            <td>${background.art ? `<img class="thumb wide" src="${esc(background.art)}" alt="" />` : '<span class="thumb placeholder">—</span>'}</td>
            <td>
              <div>${esc(background.name)}</div>
              <div class="muted">${esc(background.id)}</div>
            </td>
            <td>${background.level}</td>
            <td>${Number(background.basePrice).toLocaleString('en-US')}</td>
            <td>${Number(background.effectivePrice).toLocaleString('en-US')}${background.priceOverridden ? ' <span class="pill warn">سعر مخصص</span>' : ''}</td>
            <td>${background.enabled ? '<span class="pill good">مفعّلة</span>' : '<span class="pill bad">معطّلة</span>'}</td>
            <td class="actions-cell">
              ${
                background.hasStoreItem
                  ? `<button type="button" class="small toggle-background" data-key="${esc(background.storeKey)}" data-enabled="${background.enabled ? '0' : '1'}">${background.enabled ? 'تعطيل' : 'تفعيل'}</button>`
                  : ''
              }
              ${
                background.hasStoreItem && (background.enabledOverridden || background.priceOverridden)
                  ? `<button type="button" class="small secondary reset-background" data-key="${esc(background.storeKey)}">استعادة</button>`
                  : ''
              }
              ${
                background.editable
                  ? `<button type="button" class="small edit-background" data-id="${esc(background.id)}">تعديل</button>
                     <button type="button" class="small danger delete-background" data-id="${esc(background.id)}">حذف</button>`
                  : '<span class="muted">أساسية</span>'
              }
            </td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table></div>`
        : '<p class="muted empty-state">ما فيه خلفيات تطابق البحث.</p>'
    }
  `;

  container.querySelector('#background-add')?.addEventListener('click', () => {
    storeUi.editing = { kind: 'background', id: null };
    paintInventory(data);
  });

  container.querySelector('#background-cancel')?.addEventListener('click', () => {
    storeUi.editing = null;
    paintInventory(data);
  });

  container.querySelectorAll('.edit-background').forEach((button) => {
    button.addEventListener('click', () => {
      storeUi.editing = { kind: 'background', id: button.dataset.id };
      paintInventory(data);
    });
  });

  container.querySelectorAll('.toggle-background').forEach((button) => {
    button.addEventListener('click', async () => {
      const result = await api('/api/panel/store/item', {
        method: 'POST',
        body: { key: button.dataset.key, enabled: button.dataset.enabled === '1' },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('تغيّرت حالة الخلفية.');
      renderStore();
    });
  });

  container.querySelectorAll('.reset-background').forEach((button) => {
    button.addEventListener('click', async () => {
      const result = await api('/api/panel/store/item', {
        method: 'POST',
        body: { key: button.dataset.key, price: null, rentPrice: null, enabled: null },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('رجعت الخلفية للافتراضي.');
      renderStore();
    });
  });

  container.querySelectorAll('.delete-background').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!confirm('حذف الخلفية؟')) return;
      const result = await api('/api/panel/backgrounds', {
        method: 'POST',
        body: { action: 'delete', id: button.dataset.id },
      });
      if (!result.ok) return toast(storeResultError(result), 'bad');
      toast('انحذفت الخلفية.');
      renderStore();
    });
  });

  container.querySelector('#background-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = container.querySelector('#background-name').value.trim();
    const price = Number(container.querySelector('#background-price').value);
    const level = Number(container.querySelector('#background-level').value);
    const file = container.querySelector('#background-image').files?.[0] ?? null;

    if (!name) return toast('اكتب اسم الخلفية.', 'bad');
    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      return toast('السعر لازم يكون من 0 إلى 100000.', 'bad');
    }
    if (!Number.isInteger(level) || level < 1 || level > 999) {
      return toast('المستوى لازم يكون من 1 إلى 999.', 'bad');
    }
    if (!editing.id && !file) return toast('اختر صورة للخلفية.', 'bad');

    try {
      const body = {
        action: editing.id ? 'update' : 'create',
        id: editing.id ?? undefined,
        name,
        price,
        level,
      };

      if (file) {
        body.image = await fileToDataUrl(file);
        body.imageName = file.name;
      }

      const result = await api('/api/panel/backgrounds', { method: 'POST', body });
      if (!result.ok) return toast(storeResultError(result), 'bad');
      toast(editBackground ? 'انحفظت الخلفية.' : 'انضافت الخلفية.');
      storeUi.editing = null;
      renderStore();
    } catch {
      toast('ما قدرنا نقرأ الصورة.', 'bad');
    }
  });
}

function paintOtherItems(container, data) {
  const { items = [], channels = [] } = data;
  const otherItems = items.filter(
    (item) =>
      item.type !== 'background' &&
      statusMatches({ enabled: item.enabled }) &&
      inventoryMatches(storeUi.query, item.name, item.key),
  );
  const rooms = otherItems.filter((item) => item.type === 'room');
  const channelName = new Map(channels.map((channel) => [channel.id, channel.name]));

  container.innerHTML = `
    <h3>الأصناف الأخرى (${otherItems.length})</h3>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>الصنف</th>
            <th>السعر</th>
            <th>الإيجار</th>
            <th>مفعّل</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${otherItems
            .map(
              (item) => `
            <tr data-key="${esc(item.key)}">
              <td>
                <div>${esc(item.name)}</div>
                <div class="muted">${esc(item.key)} · ${esc(STORE_TYPE_LABELS[item.type] ?? item.type)}</div>
              </td>
              <td>
                <input type="number" min="0" class="price" placeholder="${item.defaultPrice}" value="${item.priceOverridden ? item.price : ''}" />
              </td>
              <td>${
                item.rentable
                  ? `<input type="number" min="0" class="rent" placeholder="افتراضي" value="${item.rentPriceOverridden && item.rentPrice !== null ? item.rentPrice : ''}" />`
                  : '<span class="muted">—</span>'
              }</td>
              <td>
                <select class="enabled">
                  <option value="" ${!item.enabledOverridden ? 'selected' : ''}>افتراضي</option>
                  <option value="1" ${item.enabledOverridden && item.enabled ? 'selected' : ''}>مفعّل</option>
                  <option value="0" ${item.enabledOverridden && !item.enabled ? 'selected' : ''}>معطّل</option>
                </select>
              </td>
              <td>
                <button type="button" class="small save-item">حفظ</button>
                <button type="button" class="small secondary reset-item">استعادة</button>
              </td>
            </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>
    ${
      rooms.length
        ? `<div class="subcard">
      <h3>تأجير الرومات (${rooms.length})</h3>
      <p class="muted">المدة بالساعات، و«مميز» يضيف الشريط الذهبي. القنوات اكتب أرقامها مفصولة بفاصلة (ترتيبها ثابت لكل روم).</p>
      <datalist id="room-channel-list">
        ${channels.map((channel) => `<option value="${esc(channel.id)}">${esc(channel.name)}</option>`).join('')}
      </datalist>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>الروم</th><th>المدة (ساعات)</th><th>مميز</th><th>القنوات</th><th></th></tr>
          </thead>
          <tbody>
            ${rooms
              .map(
                (item) => `
              <tr data-room="${esc(item.key)}">
                <td>
                  <div>${esc(item.name)}</div>
                  <div class="muted">${esc(item.key)}</div>
                </td>
                <td>
                  <input type="number" min="1" max="720" class="room-hours" placeholder="${item.rentHours ?? 24}" value="${item.hoursOverridden ? item.rentHours : ''}" />
                </td>
                <td>
                  <select class="room-featured">
                    <option value="" ${!item.featuredOverridden ? 'selected' : ''}>افتراضي</option>
                    <option value="1" ${item.featuredOverridden && item.featured ? 'selected' : ''}>مميز</option>
                    <option value="0" ${item.featuredOverridden && !item.featured ? 'selected' : ''}>عادي</option>
                  </select>
                </td>
                <td>
                  <input type="text" class="room-channels" list="room-channel-list" value="${esc((item.channels ?? []).map((entry) => entry.channelId).join(', '))}" />
                  <div class="muted">${esc((item.channels ?? []).map((entry) => channelName.get(entry.channelId) ?? entry.channelId).join(' · '))}</div>
                </td>
                <td>
                  <button type="button" class="small save-room">حفظ</button>
                  <button type="button" class="small secondary reset-room">استعادة</button>
                </td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>`
        : ''
    }
  `;

  container.querySelectorAll('.save-item').forEach((button) => {
    button.addEventListener('click', async () => {
      const row = button.closest('tr');
      const key = row.dataset.key;
      const priceInput = row.querySelector('.price');
      const rentInput = row.querySelector('.rent');
      const enabledSelect = row.querySelector('.enabled');
      const body = {
        key,
        price: priceInput.value === '' ? null : Number(priceInput.value),
        enabled: enabledSelect.value === '' ? null : enabledSelect.value === '1',
      };

      if (rentInput) body.rentPrice = rentInput.value === '' ? null : Number(rentInput.value);

      const result = await api('/api/panel/store/item', { method: 'POST', body });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast(`انحفظ ${row.querySelector('td div').textContent}.`);
      renderStore();
    });
  });

  container.querySelectorAll('.reset-item').forEach((button) => {
    button.addEventListener('click', async () => {
      const row = button.closest('tr');
      const result = await api('/api/panel/store/item', {
        method: 'POST',
        body: { key: row.dataset.key, price: null, rentPrice: null, enabled: null },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('رجع الصنف للافتراضي.');
      renderStore();
    });
  });

  container.querySelectorAll('.save-room').forEach((button) => {
    button.addEventListener('click', async () => {
      const row = button.closest('tr');
      const hoursInput = row.querySelector('.room-hours');
      const featuredSelect = row.querySelector('.room-featured');
      const channelsInput = row.querySelector('.room-channels');
      const result = await api('/api/panel/store/item', {
        method: 'POST',
        body: {
          key: row.dataset.room,
          hours: hoursInput.value === '' ? null : Number(hoursInput.value),
          featured: featuredSelect.value === '' ? null : featuredSelect.value === '1',
          channels: channelsInput.value.trim() || null,
        },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('انحفظت إعدادات الروم.');
      renderStore();
    });
  });

  container.querySelectorAll('.reset-room').forEach((button) => {
    button.addEventListener('click', async () => {
      const row = button.closest('tr');
      const result = await api('/api/panel/store/item', {
        method: 'POST',
        body: { key: row.dataset.room, hours: null, featured: null, channels: null },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('رجع الروم للافتراضي.');
      renderStore();
    });
  });
}

/* ── Rotation ─────────────────────────────────────────────────────────────── */

function formatDate(ms) {
  try {
    return new Date(ms).toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' });
  } catch {
    return new Date(ms).toLocaleDateString();
  }
}

async function renderRotation() {
  const data = await api('/api/panel/rotation');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  const { settings, shelf, overrides, eligible } = data;
  const eligibleOptions = eligible
    .map(
      (item) =>
        `<option value="${esc(item.key)}">${esc(item.name)} (${esc(ROTATION_TYPE_LABELS[item.type] ?? item.type)} · ${item.price})</option>`,
    )
    .join('');

  target.innerHTML = `
    <div class="card">
      <h2>إعدادات الرف الأسبوعي</h2>
      <p class="muted">التغييرات تنطبق من الرف الجاي، إلا زر الاختيار الفوري.</p>
      <div class="row">
        <label class="inline"><input type="checkbox" id="rot-enabled" ${settings.enabled ? 'checked' : ''} /> مفعّل</label>
        <label>الوضع
          <select id="rot-mode">
            <option value="auto" ${settings.mode === 'auto' ? 'selected' : ''}>تلقائي</option>
            <option value="manual" ${settings.mode === 'manual' ? 'selected' : ''}>يدوي</option>
          </select>
        </label>
        <label>عدد الأصناف <input type="number" id="rot-slots" min="1" max="40" value="${settings.slots}" /></label>
        <label>عدد الشخصيات <input type="number" id="rot-chars" min="0" max="40" value="${settings.characterSlots}" /></label>
        <label>المخفّضة <input type="number" id="rot-discounted" min="0" max="40" value="${settings.discounted}" /></label>
        <label>أقل خصم % <input type="number" id="rot-min" min="0" max="90" value="${settings.minDiscount}" /></label>
        <label>أعلى خصم % <input type="number" id="rot-max" min="0" max="90" value="${settings.maxDiscount}" /></label>
        <label class="inline"><input type="checkbox" id="rot-hide" ${settings.hideRest ? 'checked' : ''} /> إخفاء بقية المتجر</label>
      </div>
      <div class="row">
        ${data.types
          .map(
            (type) =>
              `<label class="inline"><input type="checkbox" data-rot-cat="${type}" ${settings.categories.includes(type) ? 'checked' : ''} /> ${esc(ROTATION_TYPE_LABELS[type] ?? type)}</label>`,
          )
          .join('')}
        <button id="rot-save">حفظ الإعدادات</button>
        <button id="rot-pick" class="danger">اختيار رف جديد الحين</button>
      </div>
    </div>

    <div class="card">
      <h2>رف هذا الأسبوع</h2>
      ${
        shelf
          ? `
        <p class="muted">${esc(shelf.name)} · ${shelf.mode === 'manual' ? 'يدوي' : 'تلقائي'} · من ${formatDate(shelf.periodStart)} إلى ${formatDate(shelf.end)}${shelf.hideRest ? ' · يخفي الباقي' : ''}${shelf.relaxed ? ' · تراجع مرن' : ''}</p>
        <div class="list">
          ${
            shelf.items.length
              ? shelf.items
                  .map(
                    (item) => `
              <div class="list-item">
                <div class="grow">
                  <div>${esc(item.name)} ${item.forced ? '<span class="pill warn">إضافة</span>' : ''}</div>
                  <div class="muted">${esc(item.key)}</div>
                </div>
                <div>${item.discount > 0 ? `<span class="pill good">خصم ${item.discount}%</span> ${item.price} ← ${item.finalPrice}` : `${item.price}`}</div>
              </div>`,
                  )
                  .join('')
              : '<p class="muted">الرف فاضي.</p>'
          }
        </div>`
          : '<p class="muted">ما فيه رف لهذا الأسبوع.</p>'
      }
    </div>

    <div class="card">
      <h2>تعديلات هذا الأسبوع (${overrides.length})</h2>
      <p class="muted">الإضافات تنضاف فوق الرف وما تحل محل أصنافه، وتنشال لما تختار رف جديد.</p>
      <div class="row">
        <label>الصنف
          <select id="ov-item">${eligibleOptions}</select>
        </label>
        <label>الخصم % (اختياري)
          <input type="number" id="ov-discount" min="0" max="90" placeholder="بدون" />
        </label>
        <button id="ov-add">إضافة</button>
      </div>
      <div class="list">
        ${
          overrides.length
            ? overrides
                .map(
                  (entry) => `
            <div class="list-item">
              <div class="grow">
                <div>${esc(entry.name)}</div>
                <div class="muted">${esc(entry.key)}${entry.discount !== null ? ` · خصم ${entry.discount}%` : ''}</div>
              </div>
              <button class="small secondary" data-clear-ov="${esc(entry.key)}">إزالة</button>
            </div>`,
                )
                .join('')
            : '<p class="muted">ما فيه تعديلات.</p>'
        }
      </div>
    </div>
  `;

  document.getElementById('rot-save').addEventListener('click', async () => {
    const body = {
      enabled: document.getElementById('rot-enabled').checked,
      mode: document.getElementById('rot-mode').value,
      slots: Number(document.getElementById('rot-slots').value),
      characterSlots: Number(document.getElementById('rot-chars').value),
      discounted: Number(document.getElementById('rot-discounted').value),
      minDiscount: Number(document.getElementById('rot-min').value),
      maxDiscount: Number(document.getElementById('rot-max').value),
      hideRest: document.getElementById('rot-hide').checked,
      categories: [...document.querySelectorAll('[data-rot-cat]')]
        .filter((input) => input.checked)
        .map((input) => input.dataset.rotCat),
    };

    const result = await api('/api/panel/rotation', { method: 'POST', body });
    if (!result.ok) return toast(errorText(result), 'bad');
    toast('انحفظت إعدادات الدوران.');
    renderRotation();
  });

  document.getElementById('rot-pick').addEventListener('click', async () => {
    const warn = overrides.length
      ? `فيه ${overrides.length} تعديل لهذا الأسبوع وراح ينشال. تكمل؟`
      : 'نختار رف جديد الحين؟';

    if (!window.confirm(warn)) return;

    const result = await api('/api/panel/rotation/pick', { method: 'POST' });
    if (!result.ok) return toast(errorText(result), 'bad');
    toast('انختار الرف الجديد.');
    renderRotation();
  });

  document.getElementById('ov-add').addEventListener('click', async () => {
    const key = document.getElementById('ov-item').value;
    const discountRaw = document.getElementById('ov-discount').value;
    const body = { key };

    if (discountRaw !== '') body.discount = Number(discountRaw);

    const result = await api('/api/panel/rotation/override', { method: 'POST', body });
    if (!result.ok) return toast(errorText(result), 'bad');
    toast('انضاف التعديل.');
    renderRotation();
  });

  target.querySelectorAll('[data-clear-ov]').forEach((button) => {
    button.addEventListener('click', async () => {
      const result = await api('/api/panel/rotation/override/clear', {
        method: 'POST',
        body: { key: button.dataset.clearOv },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('انشال التعديل.');
      renderRotation();
    });
  });
}

/* ── Economy ──────────────────────────────────────────────────────────────── */

function channelOptions(channels, selected) {
  return [
    '<option value="">بدون</option>',
    ...channels.map(
      (channel) =>
        `<option value="${esc(channel.id)}" ${channel.id === selected ? 'selected' : ''}>#${esc(channel.name)}</option>`,
    ),
  ].join('');
}

async function renderEconomy() {
  const data = await api('/api/panel/economy');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  const { channels, earn, earnFields, transfer } = data;

  target.innerHTML = `
    <div class="card">
      <h2>قنوات الاقتصاد</h2>
      <div class="row">
        <label>قناة السجل
          <select id="eco-log">${channelOptions(data.channelsList, channels.logChannelId)}</select>
        </label>
        <label>قناة التقرير الشهري
          <select id="eco-report">${channelOptions(data.channelsList, channels.reportChannelId)}</select>
        </label>
        <button id="eco-channels-save">حفظ القنوات</button>
      </div>
      <p class="muted">آخر تقرير منشور: ${esc(channels.lastReportMonth ?? 'ما فيه')}</p>
    </div>

    <div class="card">
      <h2>الدخل والمكافآت</h2>
      <div class="row">
        <label class="inline"><input type="checkbox" id="earn-enabled" ${earn.enabled ? 'checked' : ''} /> مفعّل</label>
      </div>
      <div class="grid">
        ${Object.entries(earnFields)
          .map(
            ([key, field]) => `
          <label>${esc(field.label)}
            <input type="number" data-earn="${esc(key)}" min="${field.min}" max="${field.max}" value="${earn[key]}" />
          </label>`,
          )
          .join('')}
      </div>
      <div class="row" style="margin-top:10px">
        <button id="earn-save">حفظ الإعدادات</button>
      </div>
    </div>

    <div class="card">
      <h2>التحويلات</h2>
      <div class="row">
        <label class="inline"><input type="checkbox" id="tr-enabled" ${transfer.enabled ? 'checked' : ''} /> التحويل مفعّل</label>
      </div>
      <div class="grid">
        ${TRANSFER_FIELDS.map(
          ([field, label]) => `
          <label>${esc(label)}
            <input type="number" min="0" data-transfer="${field}" value="${transfer.limits[field] ?? 0}" />
          </label>`,
        ).join('')}
      </div>
      <p class="muted">رسوم التحويل 5% تنحرق (تنزل تحت 20 كوين مجانًا).</p>
      <div class="row" style="margin-top:10px">
        <button id="tr-save">حفظ التحويلات</button>
      </div>
    </div>
  `;

  document.getElementById('eco-channels-save').addEventListener('click', async () => {
    for (const [kind, id] of [
      ['log', 'eco-log'],
      ['report', 'eco-report'],
    ]) {
      const result = await api('/api/panel/economy/channel', {
        method: 'POST',
        body: { kind, channelId: document.getElementById(id).value || null },
      });
      if (!result.ok) return toast(errorText(result), 'bad');
    }

    toast('انحفظت القنوات.');
    renderEconomy();
  });

  document.getElementById('earn-save').addEventListener('click', async () => {
    const enabledResult = await api('/api/panel/economy/earn', {
      method: 'POST',
      body: { key: 'enabled', value: document.getElementById('earn-enabled').checked },
    });

    if (!enabledResult.ok) return toast(errorText(enabledResult), 'bad');

    for (const input of document.querySelectorAll('[data-earn]')) {
      const result = await api('/api/panel/economy/earn', {
        method: 'POST',
        body: { key: input.dataset.earn, value: Number(input.value) },
      });

      if (!result.ok) return toast(errorText(result), 'bad');
    }

    toast('انحفظت إعدادات الدخل.');
    renderEconomy();
  });

  document.getElementById('tr-save').addEventListener('click', async () => {
    const enabled = document.getElementById('tr-enabled').checked;
    let first = await api('/api/panel/economy/transfer', {
      method: 'POST',
      body: { enabled },
    });

    if (!first.ok) return toast(errorText(first), 'bad');

    for (const input of document.querySelectorAll('[data-transfer]')) {
      const result = await api('/api/panel/economy/transfer', {
        method: 'POST',
        body: { field: input.dataset.transfer, value: Number(input.value) },
      });

      if (!result.ok) return toast(errorText(result), 'bad');
    }

    toast('انحفظت التحويلات.');
    renderEconomy();
  });
}

/* ── Welcome ─────────────────────────────────────────────────────────────── */

const WELCOME_MODE_LABELS = {
  random: 'عشوائي',
  rotate: 'بالتناوب',
  single: 'نمط واحد',
};

async function renderWelcome() {
  const data = await api('/api/panel/welcome');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  const { settings, styles, modes, gifs, channelsList } = data;
  const enabled = new Set(settings.enabled ?? styles.map((style) => style.key));

  target.innerHTML = `
    <div class="card">
      <h2>إعدادات الترحيب</h2>
      <p class="muted">تغيير القنوات والنمط ينطبق مباشرة على الأعضاء الجدد.</p>
      <div class="row">
        <label>قناة الترحيب
          <select id="wel-channel">${channelOptions(channelsList, settings.channelId)}</select>
        </label>
        <label>قناة القوانين
          <select id="wel-rules">${channelOptions(channelsList, settings.rulesChannelId)}</select>
        </label>
        <label>القناة العامة
          <select id="wel-general">${channelOptions(channelsList, settings.generalChannelId)}</select>
        </label>
      </div>
      <div class="row">
        <label>وضع اختيار النمط
          <select id="wel-mode">
            ${modes
              .map(
                (mode) =>
                  `<option value="${esc(mode)}" ${mode === settings.mode ? 'selected' : ''}>${esc(WELCOME_MODE_LABELS[mode] ?? mode)}</option>`,
              )
              .join('')}
          </select>
        </label>
        <label>النمط الثابت (لو الوضع "نمط واحد")
          <select id="wel-forced">
            <option value="">بدون</option>
            ${styles
              .map(
                (style) =>
                  `<option value="${esc(style.key)}" ${style.key === settings.forcedStyle ? 'selected' : ''}>${esc(style.name)}</option>`,
              )
              .join('')}
          </select>
        </label>
      </div>
    </div>

    <div class="card">
      <h2>الأنماط المفعّلة</h2>
      <div class="row">
        ${styles
          .map(
            (style) =>
              `<label class="inline"><input type="checkbox" data-wel-style="${esc(style.key)}" ${enabled.has(style.key) ? 'checked' : ''} /> ${esc(style.name)}</label>`,
          )
          .join('')}
      </div>
    </div>

    <div class="card">
      <h2>GIF لكل نمط (اختياري)</h2>
      <p class="muted">رابط صورة مباشر http/https. اتركه فاضي وبدون GIF.</p>
      <div class="grid">
        ${styles
          .map(
            (style) => `
          <label>${esc(style.name)}
            <input type="text" data-wel-gif="${esc(style.key)}" value="${esc(gifs[style.key] ?? '')}" placeholder="https://..." />
          </label>`,
          )
          .join('')}
      </div>
      <div class="row" style="margin-top:10px">
        <button id="wel-save">حفظ إعدادات الترحيب</button>
      </div>
    </div>
  `;

  document.getElementById('wel-save').addEventListener('click', async () => {
    const enabledKeys = [...document.querySelectorAll('[data-wel-style]')]
      .filter((input) => input.checked)
      .map((input) => input.dataset.welStyle);

    if (enabledKeys.length === 0) return toast('اختر نمط ترحيب واحد على الأقل.', 'bad');

    const gifBody = {};

    document.querySelectorAll('[data-wel-gif]').forEach((input) => {
      gifBody[input.dataset.welGif] = input.value.trim() || null;
    });

    const result = await api('/api/panel/welcome', {
      method: 'POST',
      body: {
        channelId: document.getElementById('wel-channel').value || null,
        rulesChannelId: document.getElementById('wel-rules').value || null,
        generalChannelId: document.getElementById('wel-general').value || null,
        mode: document.getElementById('wel-mode').value,
        forcedStyle: document.getElementById('wel-forced').value || null,
        enabled: enabledKeys,
        gifs: gifBody,
      },
    });

    if (!result.ok) return toast(errorText(result), 'bad');
    toast('انحفظت إعدادات الترحيب.');
    renderWelcome();
  });
}

/* ── Birthdays ───────────────────────────────────────────────────────────── */

async function renderBirthdays() {
  const data = await api('/api/panel/birthdays');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  const { settings, count, channelsList, rolesList, defaultTimezone } = data;

  target.innerHTML = `
    <div class="card">
      <h2>إعدادات أعياد الميلاد</h2>
      <p class="muted">الأعضاء المسجّلين: ${count} · المنطقة الزمنية الافتراضية: ${esc(settings.timezone ?? defaultTimezone)}</p>
      <div class="row">
        <label>رتبة عيد الميلاد
          <select id="bd-role">
            <option value="">بدون</option>
            ${rolesList
              .map(
                (role) =>
                  `<option value="${esc(role.id)}" ${role.id === settings.birthdayRoleId ? 'selected' : ''}>${esc(role.name)}</option>`,
              )
              .join('')}
          </select>
        </label>
        <label>قناة التهنئة
          <select id="bd-channel">${channelOptions(channelsList, settings.birthdayChannelId)}</select>
        </label>
        <label>المنطقة الزمنية (IANA)
          <input type="text" id="bd-timezone" value="${esc(settings.timezone ?? '')}" placeholder="${esc(defaultTimezone)}" />
        </label>
      </div>
    </div>

    <div class="card">
      <h2>رسالة التهنئة</h2>
      <div class="row">
        <label style="flex:1">الرسالة (اتركها فاضية للافتراضي)
          <textarea id="bd-message" maxlength="1000">${esc(settings.birthdayMessage ?? '')}</textarea>
        </label>
      </div>
      <div class="row">
        <label style="flex:1">رابط GIF (اختياري)
          <input type="text" id="bd-gif" value="${esc(settings.birthdayGifUrl ?? '')}" placeholder="https://..." />
        </label>
      </div>
      <div class="row">
        <button id="bd-save">حفظ إعدادات الأعياد</button>
      </div>
    </div>
  `;

  document.getElementById('bd-save').addEventListener('click', async () => {
    const result = await api('/api/panel/birthdays', {
      method: 'POST',
      body: {
        birthdayRoleId: document.getElementById('bd-role').value || null,
        birthdayChannelId: document.getElementById('bd-channel').value || null,
        timezone: document.getElementById('bd-timezone').value.trim() || null,
        birthdayMessage: document.getElementById('bd-message').value.trim() || null,
        birthdayGifUrl: document.getElementById('bd-gif').value.trim() || null,
      },
    });

    if (!result.ok) return toast(errorText(result), 'bad');
    toast('انحفظت إعدادات الأعياد.');
    renderBirthdays();
  });
}

/* ── Quiz ─────────────────────────────────────────────────────────────────── */

const QUIZ_SCORE_LABELS = {
  full: 'درجة كاملة',
  half: 'نصف درجة',
  wrong: 'خطأ (بدون درجة)',
};

function quizColorHex(value) {
  const number = Number(value);

  if (!Number.isInteger(number) || number < 0 || number > 0xffffff) return '#5865f2';

  return `#${number.toString(16).padStart(6, '0')}`;
}

function quizChoiceRowHtml(choice, maxLength) {
  const kind = QUIZ_SCORE_LABELS[choice.scoreKind] ? choice.scoreKind : 'wrong';

  return `
    <div class="row q-choice" style="align-items:flex-end">
      <label style="flex:1">الخيار
        <input type="text" class="q-choice-text" maxlength="${maxLength}" value="${esc(choice.text ?? '')}" />
      </label>
      <label>الدرجة
        <select class="q-choice-kind">
          ${Object.entries(QUIZ_SCORE_LABELS)
            .map(
              ([value, label]) =>
                `<option value="${value}" ${value === kind ? 'selected' : ''}>${esc(label)}</option>`,
            )
            .join('')}
        </select>
      </label>
      <button type="button" class="small secondary q-choice-remove">حذف الخيار</button>
    </div>
  `;
}

function quizQuestionCardHtml(question, index, limits, isNew = false) {
  const choices = question?.choices?.length
    ? question.choices
    : [
        { text: '', scoreKind: 'full' },
        { text: '', scoreKind: 'wrong' },
      ];

  return `
    <div class="type-card quiz-question" ${isNew ? 'data-new-question="1"' : `data-question="${question.id}"`}>
      <div class="row" style="align-items:center">
        <h3 style="flex:1;margin:0">${isNew ? 'إضافة سؤال جديد' : `السؤال ${index + 1}`}</h3>
        ${
          isNew
            ? ''
            : `<button type="button" class="small secondary q-move-up">▲ أعلى</button>
               <button type="button" class="small secondary q-move-down">▼ أسفل</button>
               <button type="button" class="small danger q-delete">حذف السؤال</button>`
        }
      </div>
      <div class="row">
        <label style="flex:1">نص السؤال
          <textarea class="q-prompt" maxlength="${limits.maxPrompt}">${esc(question?.prompt ?? '')}</textarea>
        </label>
        <label>المدة (ثانية)
          <input type="number" class="q-duration" min="${limits.minDuration}" max="${limits.maxDuration}" value="${question?.durationSeconds ?? 30}" />
        </label>
      </div>
      <div class="q-choices">
        ${choices.map((choice) => quizChoiceRowHtml(choice, limits.maxChoiceText)).join('')}
      </div>
      <div class="row" style="margin-top:6px">
        <button type="button" class="small secondary q-add-choice">إضافة خيار</button>
        <button type="button" class="small q-save">${isNew ? 'إضافة السؤال' : 'حفظ السؤال'}</button>
      </div>
    </div>
  `;
}

function quizEmbedFieldsHtml(prefix, data, { withButton = false } = {}) {
  return `
    <div class="row">
      <label style="flex:1">العنوان
        <input type="text" class="${prefix}-title" maxlength="256" value="${esc(data.title ?? '')}" />
      </label>
      <label>اللون
        <input type="color" class="${prefix}-color" value="${esc(quizColorHex(data.color))}" />
      </label>
    </div>
    <div class="row">
      <label style="flex:1">الوصف
        <textarea class="${prefix}-description" maxlength="4000">${esc(data.description ?? '')}</textarea>
      </label>
    </div>
    <div class="row">
      <label style="flex:1">رابط الصورة
        <input type="text" class="${prefix}-image" maxlength="1000" value="${esc(data.image ?? '')}" placeholder="https://..." />
      </label>
      <label style="flex:1">رابط الصورة المصغرة
        <input type="text" class="${prefix}-thumbnail" maxlength="1000" value="${esc(data.thumbnail ?? '')}" placeholder="https://..." />
      </label>
    </div>
    <div class="row">
      <label style="flex:1">الفوتر
        <input type="text" class="${prefix}-footer" maxlength="2048" value="${esc(data.footer ?? '')}" />
      </label>
      ${
        withButton
          ? `<label>نص زر البدء
               <input type="text" class="${prefix}-button-label" maxlength="80" value="${esc(data.buttonLabel ?? '')}" />
             </label>`
          : ''
      }
    </div>
  `;
}

function readQuizEmbedFields(prefix, { withButton = false } = {}) {
  const value = (suffix) => {
    const element = document.querySelector(`.${prefix}-${suffix}`);
    return element ? element.value : '';
  };

  return {
    title: value('title').trim(),
    description: value('description').trim(),
    color: value('color').trim(),
    image: value('image').trim() || null,
    thumbnail: value('thumbnail').trim() || null,
    footer: value('footer').trim() || null,
    ...(withButton ? { buttonLabel: value('button-label').trim() } : {}),
  };
}

function quizRoleOptions(rolesList, selected) {
  return [
    '<option value="">بدون</option>',
    ...rolesList.map(
      (role) =>
        `<option value="${esc(role.id)}" ${role.id === selected ? 'selected' : ''}>${esc(role.name)}</option>`,
    ),
  ].join('');
}

async function renderQuiz() {
  const data = await api('/api/panel/quiz');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  const { settings, questions, rolesList, channelsList, limits } = data;

  target.innerHTML = `
    <div class="card">
      <h2>إعدادات الكويز</h2>
      <p class="muted">أمر \`quiz @عضو\` يشيل كل رتب العضو، يعطيه رتبة الكويز اللي تخفي عنه كل الرومات إلا روم الكويز، ويرسل له إمبيد البدء مع الزر. تأكد أن رتبة البوت فوق رتبة الكويز. ما تظهر @everyone ولا الرتب المرتبطة بتكامل لأنها ما تنضاف يدوياً. بعد الانتهاء تُرجع الرتب وتُحسب العملات تلقائياً: 3 كوينز لدرجة 7 أو أكثر، 2 لدرجة 5–6، والرسوب يخصم 3 كوينز + كوين لكل عقوبة ظاهرة في الملف.</p>
      <div class="row">
        <label>رتبة الكويز
          <select id="quiz-role">${quizRoleOptions(rolesList, settings.roleId)}</select>
        </label>
        <label>روم الكويز (الوحيدة اللي تبقى ظاهرة)
          <select id="quiz-channel">${channelOptions(channelsList, settings.channelId)}</select>
        </label>
        <label>روم التقارير (اختياري)
          <select id="quiz-report-channel">${channelOptions(channelsList, settings.reportChannelId)}</select>
        </label>
        <label>ثواني قبل إرجاع الرتب
          <input type="number" id="quiz-end-delay" min="${limits.minEndDelay}" max="${limits.maxEndDelay}" value="${settings.endDelaySeconds}" />
        </label>
      </div>
      <div class="grid">
        <div class="stat">
          <div class="label">المتغيرات المتاحة في النصوص</div>
          <div class="muted">{member} · {server} · {score} · {total} · {seconds}</div>
        </div>
        <div class="stat">
          <div class="label">الدرجة النهائية</div>
          <div class="muted">دائمًا من 10 مهما كان عدد الأسئلة — الخيار الكامل يأخذ حصة السؤال ونصف الدرجة يأخذ نصفها.</div>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>إمبيد البدء</h2>
      ${quizEmbedFieldsHtml('start', settings.startEmbed, { withButton: true })}
    </div>

    <div class="card">
      <h2>الإمبيد الختامي</h2>
      ${quizEmbedFieldsHtml('end', settings.endEmbed)}
    </div>

    <div class="row">
      <button id="quiz-settings-save">حفظ إعدادات الكويز</button>
    </div>

    <div class="card">
      <h2>الأسئلة (${questions.length})</h2>
      <p class="muted">كل سؤال له مدة بالثواني، وخياراته من 2 إلى ${limits.maxChoices}. يُرسل البوت الأسئلة واحدًا واحدًا؛ إذا أجاب العضو أو انتهى الوقت ينتقل للسؤال التالي بدون كشف صحة الإجابة.</p>
      <div id="quiz-questions">
        ${
          questions.length
            ? questions
                .map((question, index) =>
                  quizQuestionCardHtml(question, index, limits),
                )
                .join('')
            : '<p class="muted">ما فيه أسئلة بعد. أضف أول سؤال تحت.</p>'
        }
      </div>
    </div>

    <div class="card">
      <h2>إضافة سؤال</h2>
      <div id="quiz-new-question">
        ${quizQuestionCardHtml(null, questions.length, limits, true)}
      </div>
    </div>
  `;

  const bindQuestionCard = (card) => {
    const choicesBox = card.querySelector('.q-choices');

    card.addEventListener('click', (event) => {
      const removeButton = event.target.closest('.q-choice-remove');

      if (removeButton) {
        const rows = card.querySelectorAll('.q-choice');
        if (rows.length <= 2) {
          toast('لازم خيارين على الأقل.', 'bad');
          return;
        }
        removeButton.closest('.q-choice')?.remove();
        return;
      }

      if (event.target.closest('.q-add-choice')) {
        const rows = card.querySelectorAll('.q-choice');
        if (rows.length >= limits.maxChoices) {
          toast(`أقصى عدد خيارات ${limits.maxChoices}.`, 'bad');
          return;
        }
        choicesBox.insertAdjacentHTML(
          'beforeend',
          quizChoiceRowHtml(
            { text: '', scoreKind: rows.length === 0 ? 'full' : 'wrong' },
            limits.maxChoiceText,
          ),
        );
      }
    });

    card.querySelector('.q-save').addEventListener('click', async () => {
      const choices = [...card.querySelectorAll('.q-choice')].map((row) => ({
        text: row.querySelector('.q-choice-text').value.trim(),
        scoreKind: row.querySelector('.q-choice-kind').value,
      }));
      const body = {
        prompt: card.querySelector('.q-prompt').value.trim(),
        durationSeconds: Number(card.querySelector('.q-duration').value),
        choices,
      };

      if (card.dataset.question) body.id = Number(card.dataset.question);

      const result = await api('/api/panel/quiz/question', { method: 'POST', body });

      if (!result.ok) {
        toast(errorText(result), 'bad');
        return;
      }

      toast(card.dataset.question ? 'انحفظ السؤال.' : 'انضاف السؤال.');
      renderQuiz();
    });

    if (card.dataset.question) {
      const id = Number(card.dataset.question);

      card.querySelector('.q-delete')?.addEventListener('click', async () => {
        if (!window.confirm('نحذف هذا السؤال؟')) return;

        const result = await api('/api/panel/quiz/question/delete', {
          method: 'POST',
          body: { id },
        });

        if (!result.ok) {
          toast(errorText(result), 'bad');
          return;
        }

        toast('انحذف السؤال.');
        renderQuiz();
      });

      const move = async (direction) => {
        const result = await api('/api/panel/quiz/question/move', {
          method: 'POST',
          body: { id, direction },
        });

        if (!result.ok) {
          toast(errorText(result), 'bad');
          return;
        }

        renderQuiz();
      };

      card.querySelector('.q-move-up')?.addEventListener('click', () => move('up'));
      card.querySelector('.q-move-down')?.addEventListener('click', () => move('down'));
    }
  };

  target.querySelectorAll('[data-question], [data-new-question]').forEach(bindQuestionCard);

  document.getElementById('quiz-settings-save').addEventListener('click', async () => {
    const result = await api('/api/panel/quiz/settings', {
      method: 'POST',
      body: {
        roleId: document.getElementById('quiz-role').value || null,
        channelId: document.getElementById('quiz-channel').value || null,
        reportChannelId: document.getElementById('quiz-report-channel').value || null,
        endDelaySeconds: Number(document.getElementById('quiz-end-delay').value),
        startEmbed: readQuizEmbedFields('start', { withButton: true }),
        endEmbed: readQuizEmbedFields('end'),
      },
    });

    if (!result.ok) {
      toast(errorText(result), 'bad');
      return;
    }

    const failed = result.reconcile?.failed?.length ?? 0;

    if (result.reconcile?.error || failed > 0) {
      toast(
        result.reconcile?.error
          ? `انحفظت الإعدادات بس فشل تطبيق الإخفاء: ${result.reconcile.error}`
          : `انحفظت الإعدادات بس ${failed} قناة ما انضبطت.`,
        'bad',
      );
    } else {
      toast('انحفظت إعدادات الكويز.');
    }

    renderQuiz();
  });
}

/* ── Tickets ──────────────────────────────────────────────────────────────── */

const TICKET_STATUS = {
  open: ['مفتوحة', 'good'],
  closed: ['مقفلة', 'warn'],
  deleted: ['محذوفة', 'bad'],
};

async function renderTickets() {
  const data = await api('/api/panel/tickets');
  const target = view();

  if (!data.ok) {
    target.innerHTML = `<p class="error">${esc(errorText(data))}</p>`;
    return;
  }

  const { settings, types, tickets, channelsList, categoriesList, counts, limit, total } = data;

  const categoryOptions = (selected) =>
    [
      '<option value="">بدون</option>',
      ...categoriesList.map(
        (category) =>
          `<option value="${esc(category.id)}" ${category.id === selected ? 'selected' : ''}>${esc(category.name)}</option>`,
      ),
    ].join('');

  target.innerHTML = `
    <div class="card">
      <h2>قناة سجل التذاكر</h2>
      <div class="row">
        <label>القناة
          <select id="ticket-log">${channelOptions(channelsList, settings.logChannelId)}</select>
        </label>
        <button id="ticket-log-save">حفظ</button>
      </div>
      <p class="muted">النسخ تنرسل وقت الإغلاق فقط — التذاكر القديمة ما ترجع تلقائيًا.</p>
    </div>

    <div class="card">
      <h2>أنواع التذاكر (${types.length})</h2>
      <div id="ticket-types">
        ${types
          .map(
            (type) => `
          <div class="type-card" data-type="${esc(type.key)}">
            <div class="row">
              <label>الاسم <input type="text" class="t-label" value="${esc(type.label)}" /></label>
              <label>الإيموجي <input type="text" class="t-emoji" value="${esc(type.emoji)}" /></label>
              <label>عند الإغلاق
                <select class="t-close">
                  <option value="delete" ${type.closeAction === 'delete' ? 'selected' : ''}>حذف القناة</option>
                  <option value="archive" ${type.closeAction === 'archive' ? 'selected' : ''}>أرشفة</option>
                </select>
              </label>
              <label>قناة السجل
                <select class="t-log">${channelOptions(channelsList, type.logChannelId)}</select>
              </label>
            </div>
            <div class="row">
              <label>التصنيف <select class="t-category">${categoryOptions(type.categoryId)}</select></label>
              <label>تصنيف المقفل <select class="t-closed-category">${categoryOptions(type.closedCategoryId)}</select></label>
              <label>أقصى تذاكر مفتوحة <input type="number" class="t-max" min="1" value="${type.maxOpen}" /></label>
              <label>اسم الزر <input type="text" class="t-button" value="${esc(type.buttonLabel ?? '')}" /></label>
            </div>
            <div class="row">
              <label style="flex:1">رسالة الترحيب
                <textarea class="t-welcome">${esc(type.welcomeMessage)}</textarea>
              </label>
            </div>
            <div class="row">
              <label>رتب الدعم (IDs بفواصل) <input type="text" class="t-support" value="${esc(type.supportRoleIds.join(', '))}" /></label>
              <label>رتب التنبيه (IDs بفواصل) <input type="text" class="t-ping" value="${esc(type.pingRoleIds.join(', '))}" /></label>
              <button class="small t-save">حفظ</button>
              <button class="small secondary t-delete">حذف النوع</button>
            </div>
          </div>`,
          )
          .join('')}
      </div>
      <div class="row" style="margin-top:12px">
        <label>مفتاح نوع جديد <input type="text" id="new-type-key" placeholder="support" /></label>
        <label>اسمه <input type="text" id="new-type-label" placeholder="الدعم الفني" /></label>
        <button id="new-type-add">إضافة نوع</button>
      </div>
    </div>

    <div class="card">
      <h2>آخر التذاكر</h2>
      <p class="muted">يظهر هنا آخر ${limit} تذكرة فقط من أصل ${total} محفوظة (مفتوحة ${counts.open ?? 0} · مغلقة ${counts.closed ?? 0} · محذوفة ${counts.deleted ?? 0}). الزر تحت يمر على كل التذاكر المحفوظة، حتى القديمة غير الظاهرة هنا.</p>
      <div class="row">
        <button id="ticket-transcripts-all" class="secondary">إنشاء transcript لكل التذاكر المحفوظة</button>
        <label style="flex-direction:row;align-items:center;gap:6px">
          <input type="checkbox" id="ticket-transcripts-skip-existing" checked />
          تخطي اللي عندها transcript موجود
        </label>
        <span id="ticket-transcripts-status" class="muted"></span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>#</th><th>النوع</th><th>العضو</th><th>الحالة</th><th>القناة</th><th></th></tr>
          </thead>
          <tbody>
            ${
              tickets.length
                ? tickets
                    .map((ticket) => {
                      const [label, kind] = TICKET_STATUS[ticket.status] ?? [ticket.status, ''];
                      const ops = [];

                      if (ticket.status === 'open' && ticket.channelExists) {
                        ops.push(`<button class="small t-close-ticket" data-channel="${esc(ticket.channelId)}">إغلاق</button>`);
                      }

                      if (ticket.status === 'closed' && ticket.channelExists) {
                        ops.push(`<button class="small secondary t-reopen-ticket" data-channel="${esc(ticket.channelId)}">إرجاع</button>`);
                      }

                      return `
                      <tr>
                        <td>${ticket.number}</td>
                        <td>${esc(ticket.type?.label ?? ticket.typeKey)}</td>
                        <td>${esc(ticket.openerTag || ticket.openerId)}</td>
                        <td><span class="pill ${kind}">${esc(label)}</span></td>
                        <td>${esc(ticket.channelName ?? '—')}</td>
                        <td>${ops.join(' ')}</td>
                      </tr>`;
                    })
                    .join('')
                : '<tr><td colspan="6" class="muted">ما فيه تذاكر.</td></tr>'
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('ticket-transcripts-all').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const status = document.getElementById('ticket-transcripts-status');
    const skipExisting = document.getElementById('ticket-transcripts-skip-existing').checked;

    if (
      !window.confirm(
        `سيتم إنشاء كشف HTML وإرساله لقناة اللوق لكل تذكرة محفوظة قناتها موجودة، بما فيها غير الظاهرة هنا.${
          skipExisting ? ' التذاكر اللي عندها transcript موجود بتنخطى.' : ' سيتم إعادة إنشاء كل الكشوفات حتى الموجودة.'
        } نكمل؟`,
      )
    ) {
      return;
    }

    button.disabled = true;
    let afterId = 0;
    const totals = { processed: 0, created: 0, skippedExisting: 0, skippedMissing: 0, skippedNoLog: 0, failed: 0 };
    status.textContent = 'يبدأ الإنشاء...';

    try {
      for (;;) {
        const result = await api('/api/panel/tickets/transcripts', {
          method: 'POST',
          body: { afterId, limit: 3, regenerate: !skipExisting },
        });

        if (!result.ok) {
          toast(errorText(result), 'bad');
          status.textContent = '';
          return;
        }

        totals.processed += result.processed;
        totals.created += result.created;
        totals.skippedExisting += result.skippedExisting;
        totals.skippedMissing += result.skippedMissing;
        totals.skippedNoLog += result.skippedNoLog;
        totals.failed += result.failed;
        afterId = result.nextAfterId;
        status.textContent = `جاري الإنشاء... فحص ${totals.processed} · أُنشئ ${totals.created}`;

        if (result.done) {
          status.textContent = `تم إنشاء ${totals.created} كشف · موجود مسبقاً ${totals.skippedExisting} · بدون قناة ${totals.skippedMissing} · بدون لوق ${totals.skippedNoLog} · فشل ${totals.failed}`;
          toast(totals.created ? `تم إنشاء ${totals.created} كشف.` : 'ما فيه كشوفات جديدة.');
          break;
        }
      }
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById('ticket-log-save').addEventListener('click', async () => {
    const result = await api('/api/panel/tickets/settings', {
      method: 'POST',
      body: { logChannelId: document.getElementById('ticket-log').value || null },
    });
    if (!result.ok) return toast(errorText(result), 'bad');
    toast('انحفظت قناة السجل.');
    renderTickets();
  });

  document.querySelectorAll('[data-type]').forEach((card) => {
    const key = card.dataset.type;

    card.querySelector('.t-save').addEventListener('click', async () => {
      const patch = {
        label: card.querySelector('.t-label').value,
        emoji: card.querySelector('.t-emoji').value,
        closeAction: card.querySelector('.t-close').value,
        logChannelId: card.querySelector('.t-log').value || null,
        categoryId: card.querySelector('.t-category').value || null,
        closedCategoryId: card.querySelector('.t-closed-category').value || null,
        maxOpen: Number(card.querySelector('.t-max').value),
        buttonLabel: card.querySelector('.t-button').value || null,
        welcomeMessage: card.querySelector('.t-welcome').value,
        supportRoleIds: card.querySelector('.t-support').value,
        pingRoleIds: card.querySelector('.t-ping').value,
      };

      const result = await api('/api/panel/tickets/type', { method: 'POST', body: { key, patch } });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('انحفظ النوع.');
      renderTickets();
    });

    card.querySelector('.t-delete').addEventListener('click', async () => {
      if (!window.confirm(`نحذف نوع التذكرة "${key}"؟`)) return;

      const result = await api('/api/panel/tickets/type/delete', { method: 'POST', body: { key } });
      if (!result.ok) return toast(errorText(result), 'bad');
      toast('انحذف النوع.');
      renderTickets();
    });
  });

  document.getElementById('new-type-add').addEventListener('click', async () => {
    const key = document.getElementById('new-type-key').value.trim();
    const label = document.getElementById('new-type-label').value.trim();

    if (!key) return toast('اكتب مفتاح النوع.', 'bad');

    const result = await api('/api/panel/tickets/type', {
      method: 'POST',
      body: { key, patch: { label: label || key } },
    });

    if (!result.ok) return toast(errorText(result), 'bad');
    toast('انضاف النوع.');
    renderTickets();
  });

  target.querySelectorAll('.t-close-ticket').forEach((button) => {
    button.addEventListener('click', async () => {
      const reason = window.prompt('سبب الإغلاق (اختياري):', '');
      if (reason === null) return;

      const result = await api('/api/panel/tickets/close', {
        method: 'POST',
        body: { channelId: button.dataset.channel, reason },
      });

      if (!result.ok) return toast(errorText(result), 'bad');
      toast(result.mode === 'delete' ? 'انقفلت التذكرة وانحذفت القناة.' : 'انقفلت التذكرة وانؤرشفت.');
      renderTickets();
    });
  });

  target.querySelectorAll('.t-reopen-ticket').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!window.confirm('نرجّع التذكرة؟')) return;

      const result = await api('/api/panel/tickets/reopen', {
        method: 'POST',
        body: { channelId: button.dataset.channel },
      });

      if (!result.ok) return toast(errorText(result), 'bad');
      toast('رجعت التذكرة مفتوحة.');
      renderTickets();
    });
  });
}

/* ── Members ──────────────────────────────────────────────────────────────── */

function renderMembers() {
  const target = view();

  target.innerHTML = `
    <div class="card">
      <h2>الأعضاء</h2>
      <div class="row">
        <label style="flex:1">بحث بالاسم أو الآيدي
          <input type="text" id="member-q" placeholder="اسم العضو أو 123456789012345678" />
        </label>
        <button id="member-search">بحث</button>
      </div>
      <div class="member-results" id="member-results"></div>
    </div>
    <div id="member-detail"></div>
  `;

  const input = document.getElementById('member-q');
  const search = async () => {
    const query = input.value.trim();
    const results = document.getElementById('member-results');
    results.innerHTML = '<span class="muted">جاري البحث…</span>';

    const data = await api(`/api/panel/members?q=${encodeURIComponent(query)}`);

    if (!data.ok) {
      results.innerHTML = `<span class="error">${esc(errorText(data))}</span>`;
      return;
    }

    results.innerHTML = data.members.length
      ? data.members
          .map(
            (member) =>
              `<button class="small" data-member="${esc(member.id)}">${esc(member.displayName)} <span class="muted">@${esc(member.username)}</span></button>`,
          )
          .join('')
      : '<span class="muted">ما لقينا أحد.</span>';
  };

  document.getElementById('member-search').addEventListener('click', search);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') search();
  });

  document.getElementById('member-results').addEventListener('click', (event) => {
    const button = event.target.closest('[data-member]');
    if (!button) return;
    openMember(button.dataset.member);
  });
}

async function openMember(userId) {
  const detail = document.getElementById('member-detail');

  detail.innerHTML = '<div class="card"><p class="muted">جاري التحميل…</p></div>';

  const data = await api(`/api/panel/member?userId=${encodeURIComponent(userId)}`);

  if (!data.ok) {
    detail.innerHTML = `<div class="card"><p class="error">${esc(errorText(data))}</p></div>`;
    return;
  }

  const { member } = data;
  const profile = member.profile;

  detail.innerHTML = `
    <div class="card">
      <h2>${esc(member.displayName)} <span class="muted">@${esc(member.username)} · ${esc(member.id)}</span></h2>
      <div class="grid">
        <div class="stat"><div class="label">الكوينز</div><div class="value">${profile.coins}</div></div>
        <div class="stat"><div class="label">Nightmare</div><div class="value">${profile.nightmare}</div></div>
        <div class="stat"><div class="label">Vex</div><div class="value">${profile.vex}</div></div>
        <div class="stat"><div class="label">عقوبات مصغّرة</div><div class="value">${profile.punishMini}</div></div>
        <div class="stat"><div class="label">سلوك حسن</div><div class="value">${profile.goodBehavior}</div></div>
        <div class="stat"><div class="label">XP إضافي</div><div class="value">${profile.xpAdjust}</div></div>
        <div class="stat"><div class="label">اللقب</div><div class="value">${esc(profile.title ?? '—')}</div></div>
      </div>
      <h3 style="margin-top:14px">تعديل</h3>
      <p class="muted">اكتب الزيادة أو النقصان. الأرقام تُجمع على الحالي.</p>
      <div class="grid">
        <label>كوينز <input type="number" data-delta="coins" value="0" /></label>
        <label>Nightmare <input type="number" data-delta="nightmare" value="0" /></label>
        <label>Vex <input type="number" data-delta="vex" value="0" /></label>
        <label>XP إضافي <input type="number" data-delta="xp" value="0" /></label>
        <label>عقوبات مصغّرة <input type="number" data-delta="punishMini" value="0" /></label>
        <label>سلوك حسن <input type="number" data-delta="goodBehavior" value="0" /></label>
      </div>
      <div class="row" style="margin-top:10px">
        <label style="flex:1">السبب (اختياري) <input type="text" id="member-reason" maxlength="200" /></label>
        <button id="member-apply">تطبيق</button>
      </div>
    </div>
  `;

  document.getElementById('member-apply').addEventListener('click', async () => {
    const body = { userId: member.id, reason: document.getElementById('member-reason').value };

    for (const field of ['coins', 'nightmare', 'vex', 'xp', 'punishMini', 'goodBehavior']) {
      const value = Number(document.querySelector(`[data-delta="${field}"]`).value) || 0;
      if (value !== 0) body[field] = value;
    }

    if (Object.keys(body).length === 2) return toast('ما فيه تغيير.', 'bad');

    const result = await api('/api/panel/member/edit', { method: 'POST', body });
    if (!result.ok) return toast(errorText(result), 'bad');
    toast(`تعدّل ${member.displayName}.`);
    openMember(member.id);
  });
}

/* ── Boot ─────────────────────────────────────────────────────────────────── */

async function boot() {
  const session = await api('/api/panel/session');

  if (!session.configured) {
    renderMessage(
      'اللوحة غير مفعّلة',
      'حط PANEL_PASSWORD في .env (أي كلمة مرور قوية) وأعد تشغيل البوت، وبعدها افتح /admin على نفس رابط النشاط.',
    );
    return;
  }

  if (!session.authenticated) {
    renderLogin();
    return;
  }

  state.all = Boolean(session.all);
  state.tabs = Array.isArray(session.tabs) ? session.tabs : [];

  await renderShell();
}

boot();
