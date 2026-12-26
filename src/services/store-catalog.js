import { getDb } from '../lib/db.js';
import { BACKGROUNDS } from './profile-backgrounds.js';

/**
 * The catalogue is defined here in code; only a price change or hiding an item
 * needs a database row (see `store_items` and `/store-config`). Adding a new
 * item is one object in `STORE_ITEMS` plus a case in `deliver()` in
 * `src/services/store.js`.
 *
 * `price` is in coins. `limit` is how many fulfilled purchases one member may
 * hold (0 means unlimited). `needs` tells the command which extra inputs the
 * item wants: `name`, `color`, `image`. `stackable` items can be bought in a
 * quantity (`/store buy <key> quantity:5`), which multiplies both the price and
 * the `amount` delivered.
 *
 * Prices follow one ladder measured in weeks of an active member's target
 * income (W = 25 coins a week): common 50 (2W), standard 100 (4W), rare 125
 * (5W), epic 200 (8W), legendary 325 (13W), characters 500 (20W) and mythic
 * 750 (30W). Weekly rent is price / 12, rounded up (monthly emoji rent
 * price / 4). The guild's price model scales all of it. Keep new items on it.
 */

export const STORE_TYPE_LABELS = {
  background: 'خلفيات الملف',
  xp: 'الخبرة',
  behavior: 'السلوك الحسن',
  title: 'لقب الملف',
  role: 'رتبة خاصة',
  emoji: 'إيموجي السيرفر',
  nickname: 'اسمك في السيرفر',
  voice: 'غرفة صوتية خاصة',
  lottery: 'اليانصيب',
  room: 'تأجير الرومات',
};

/** Discord's limit for one emoji upload. */
export const MAX_EMOJI_BYTES = 256 * 1024;

export const EMOJI_NAME_PATTERN = /^[a-zA-Z0-9_]{2,32}$/;

export const STORE_ITEMS = [
  {
    key: 'xp-10',
    type: 'xp',
    name: '10 خبرة',
    price: 50,
    amount: 10,
    limit: 0,
    summary: 'يضيف 10 خبرة (50 نقطة Nightmare). العقوبات لسا تنقص من المكسب.',
  },
  {
    key: 'behavior-1',
    type: 'behavior',
    name: 'نقطة سلوك حسن',
    price: 100,
    amount: 1,
    limit: 0,
    stackable: true,
    summary: 'يضيف نقطة سلوك حسن لبطاقتك. اشترِ أكثر من وحدة مرة وحدة بالكمية.',
  },
  {
    key: 'profile-title',
    type: 'title',
    name: 'لقب الملف',
    price: 50,
    limit: 0,
    needs: ['name'],
    summary: 'يحط اللقب على بطاقتك. اشتره مرة ثانية عشان تغيّره.',
  },
  {
    key: 'emoji-slot',
    type: 'emoji',
    name: 'إيموجي سيرفر',
    price: 100,
    limit: 3,
    needs: ['name', 'image'],
    summary: 'يرفع لك إيموجي (PNG أو JPEG أو WebP أو GIF حتى 256 كيلوبايت).',
  },
  {
    key: 'custom-role',
    type: 'role',
    name: 'رتبة خاصة',
    price: 180,
    limit: 1,
    needs: ['name'],
    summary: 'ينشئ لك رتبة خاصة باسمك ويعطيك إياها. تقدر تغيّر لونها بعدين بأمر لون.',
  },
  {
    key: 'nickname',
    type: 'nickname',
    name: 'تغيير اسمك',
    price: 25,
    limit: 0,
    needs: ['name'],
    summary: 'البوت يغيّر اسمك في السيرفر للاسم اللي تكتبه (حتى 32 حرف).',
  },
  {
    key: 'voice-room',
    type: 'voice',
    name: 'غرفة صوتية خاصة',
    price: 200,
    limit: 1,
    needs: ['name'],
    summary: 'غرفة صوت باسمك تتحكم فيها (تقفلها، تطرد، تنقل). إيجار أسبوعي أو شراء دائم.',
  },
  {
    key: 'lottery-ticket',
    type: 'lottery',
    name: 'تذكرة يانصيب',
    price: 10,
    limit: 0,
    stackable: true,
    summary: 'سحب كل جمعة: الفائز ياخذ 80% من قيمة كل التذاكر، و20% تنحرق.',
  },
];

/**
 * Rentable text rooms. Each entry owns one or more channels; the renter gets
 * the matching access role(s) for the duration and keeps view-only access.
 * The channel and role ids are the defaults for this server and can be changed
 * from the admin panel (stored in room_rental_settings).
 */
export const ROOM_ITEMS = [
  {
    key: 'room:lure',
    type: 'room',
    name: 'لور البرج',
    price: 40,
    rentHours: 1,
    featured: true,
    cover: '/assets/rooms/room-lure.jpg',
    limit: 0,
    summary: 'وصول لروم لور البرج لمدة ساعة واحدة (مشاهدة فقط).',
    channels: [{ channelId: '1583974908952584394', roleId: null }],
  },
  {
    key: 'room:capsule',
    type: 'room',
    name: 'الكبسولة',
    price: 20,
    rentHours: 4,
    featured: false,
    limit: 0,
    summary: 'وصول لروم الكبسولة لمدة 4 ساعات (مشاهدة فقط).',
    channels: [{ channelId: '1578188224172396606', roleId: null }],
  },
  {
    key: 'room:corner',
    type: 'room',
    name: 'ركن البرج',
    price: 20,
    rentHours: 2,
    featured: false,
    limit: 0,
    summary: 'وصول لروم ركن البرج لمدة ساعتين (مشاهدة فقط).',
    channels: [{ channelId: '1585003828023922788', roleId: null }],
  },
  {
    key: 'room:reactions',
    type: 'room',
    name: 'مستودع الرياكشنات',
    price: 15,
    rentHours: 24,
    featured: false,
    limit: 0,
    summary: 'وصول لروم مستودع الرياكشنات لمدة يوم (مشاهدة فقط).',
    channels: [{ channelId: '1585063617982767174', roleId: null }],
  },
  {
    key: 'room:bank',
    type: 'room',
    name: 'البنك',
    price: 10,
    rentHours: 24,
    featured: false,
    limit: 0,
    summary: 'وصول لروم البنك لمدة يوم (مشاهدة فقط).',
    channels: [{ channelId: '1558741476798894170', roleId: null }],
  },
  {
    key: 'room:goblin',
    type: 'room',
    name: 'المارد',
    price: 10,
    rentHours: 24,
    featured: false,
    limit: 0,
    summary: 'وصول لروم المارد لمدة يوم (مشاهدة فقط).',
    channels: [{ channelId: '1558741555920240701', roleId: '1585374542585397279' }],
  },
];

export function roomStoreItems() {
  return ROOM_ITEMS.map((room) => ({ ...room, needs: [] }));
}

function parseRoomChannels(text) {
  if (!text) return null;

  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) return null;

    const channels = parsed
      .map((entry) => ({
        channelId: String(entry?.channelId ?? '').trim(),
        roleId: entry?.roleId ? String(entry.roleId).trim() : null,
      }))
      .filter((entry) => /^\d{5,25}$/.test(entry.channelId));

    return channels.length ? channels : null;
  } catch {
    return null;
  }
}

export function roomOverrideRow(guildId, key) {
  if (!guildId) return null;

  return (
    getDb()
      .prepare('SELECT * FROM room_rental_settings WHERE guild_id = ? AND room_key = ?')
      .get(guildId, key) ?? null
  );
}

/** Merges a guild's room overrides (hours, featured, channels) into the item. */
export function applyRoomOverrides(guildId, item) {
  if (!item || item.type !== 'room') return item;

  const row = roomOverrideRow(guildId, item.key);

  if (!row) return item;

  const channels = parseRoomChannels(row.channels);

  return {
    ...item,
    rentHours:
      row.hours !== null && row.hours !== undefined
        ? Math.max(1, Math.trunc(Number(row.hours) || 1))
        : item.rentHours,
    featured:
      row.featured !== null && row.featured !== undefined
        ? row.featured !== 0
        : Boolean(item.featured),
    channels: channels ?? item.channels,
    hoursOverridden: row.hours !== null && row.hours !== undefined,
    featuredOverridden: row.featured !== null && row.featured !== undefined,
    channelsOverridden: Boolean(channels),
  };
}

export function setRoomRentalOverride(guildId, key, patch = {}) {
  const current = roomOverrideRow(guildId, key);
  const hours =
    'hours' in patch
      ? patch.hours === null || patch.hours === undefined || patch.hours === ''
        ? null
        : Math.min(720, Math.max(1, Math.trunc(Number(patch.hours) || 1)))
      : (current?.hours ?? null);
  const featured =
    'featured' in patch
      ? patch.featured === null || patch.featured === undefined
        ? null
        : patch.featured
          ? 1
          : 0
      : (current?.featured ?? null);
  const channels =
    'channels' in patch
      ? patch.channels === null || patch.channels === undefined
        ? null
        : JSON.stringify(patch.channels)
      : (current?.channels ?? null);

  getDb()
    .prepare(
      `INSERT INTO room_rental_settings (guild_id, room_key, hours, featured, channels, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (guild_id, room_key) DO UPDATE SET
         hours = excluded.hours,
         featured = excluded.featured,
         channels = excluded.channels,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, key, hours, featured, channels, Date.now());

  return roomOverrideRow(guildId, key);
}

export function clearRoomRentalOverride(guildId, key) {
  getDb()
    .prepare('DELETE FROM room_rental_settings WHERE guild_id = ? AND room_key = ?')
    .run(guildId, key);
}

/** Store key for a design that has a price in `backgrounds.json`. */
export function designItemKey(backgroundId) {
  return `design:${backgroundId}`;
}

/** Reads the design id back out of a `design:<id>` key. */
export function backgroundIdFromKey(key) {
  const text = String(key ?? '').trim();
  if (!text.startsWith('design:')) return null;

  const id = text.slice('design:'.length).trim();
  return id || null;
}

/**
 * Paid designs are part of the catalogue only while their manifest entry has
 * `price > 0`. Keep the art and the ladder entry as they are; adding a price is
 * the whole switch. Free ladder designs never appear here.
 */
export function backgroundStoreItems() {
  return BACKGROUNDS.filter((background) => Number(background.price) > 0).map((background) => ({
    key: designItemKey(background.id),
    type: 'background',
    name: background.name,
    price: Math.max(1, Math.trunc(Number(background.price) || 0)),
    backgroundId: background.id,
    level: background.level,
    limit: 1,
    summary: `يفتح تصميم ${background.name} على بطاقة ملفك.`,
  }));
}

/** Every item the code knows about, before guild overrides. */
export function baseStoreItems() {
  return [...roomStoreItems(), ...STORE_ITEMS, ...backgroundStoreItems()];
}

export function baseStoreItem(key) {
  return baseStoreItems().find((item) => item.key === key) ?? null;
}
