/**
 * The game shop (قسم «متجر»).
 *
 * These items are not cosmetics the bot can deliver by itself: the member pays
 * in coins, the bot posts the order in the staff room and a moderator runs the
 * effect (a hint, a door, a revive, …) inside the team challenge. So the
 * catalogue is deliberately separate from `store-catalog.js`: nothing here
 * shows in `/store` or in the Activity storefront, never joins a weekly shelf,
 * and never goes on sale.
 *
 * Adding an item is one object here. `price` is in coins and is scaled by the
 * guild's price model, exactly like every other price in the store.
 */

/** Every game-shop item, in the order the shop lists them. */
export const GAME_STORE_ITEMS = [
  {
    key: 'game:lens',
    name: 'عدسة',
    emoji: '🔍',
    price: 6,
    summary:
      'تساعدك بالتلميحات، بس كل طابق/لغز تقدر تستخدمها مرة وحدة فقط.',
  },
  {
    key: 'game:key',
    name: 'مفتاح ذهبي',
    emoji: '🗝️',
    price: 15,
    summary:
      'يفتح لك باب نحو طابق أحد الفرق الثانية، وتتواصل معهم ثلاث دقائق — ' +
      'تشوش عليهم، تتحالف معهم، أو تغش منهم حاجة.',
  },
  {
    key: 'game:heal',
    name: 'جرعة شفاء',
    emoji: '🧪',
    price: 8,
    summary: 'إذا أخذ أحد أعضاء فريقك تايم، تشيله عنه.',
  },
  {
    key: 'game:hourglass',
    name: 'الساعة الرملية',
    emoji: '⏳',
    price: 10,
    summary: 'إذا انقضى وقت فريقك في تحدي، تقدر تزيد دقيقتين فقط.',
  },
  {
    key: 'game:guide',
    name: 'دليل سري',
    emoji: '📜',
    price: 20,
    summary: 'تعرف وش التحدي القادم وتجهز له مع فريقك.',
  },
  {
    key: 'game:revive',
    name: 'جرعة إحياء',
    emoji: '💫',
    price: 30,
    summary: 'تضم شخص من فريق تم إقصاؤه لفريقك.',
  },
];

/** The room that receives every game-shop order for the staff to run it. */
export const GAME_STORE_LOG_CHANNEL_ID = '1585001594536075354';

export function baseGameStoreItem(key) {
  return GAME_STORE_ITEMS.find((item) => item.key === key) ?? null;
}

function normalize(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^game:/, '');
}

/**
 * Finds an item by key, Arabic name, or a fragment of either, so `lens`,
 * `عدسة` and `شفاء` all work from a prefix command.
 */
export function matchGameStoreItem(query) {
  const raw = normalize(query);

  if (!raw) return null;

  return (
    GAME_STORE_ITEMS.find((item) => normalize(item.key) === raw) ??
    GAME_STORE_ITEMS.find((item) => item.name === String(query ?? '').trim()) ??
    GAME_STORE_ITEMS.find(
      (item) => normalize(item.key).includes(raw) || item.name.includes(String(query ?? '').trim()),
    ) ??
    null
  );
}
