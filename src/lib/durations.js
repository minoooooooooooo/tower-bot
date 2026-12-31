// Minutes and hours are what people type for a mute; days matter for bans.
// "1w" is accepted because a week is a common ban length.
const UNIT_MS = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
};

// A year is long enough for any ban this bot should schedule, and stops a typo
// like "999999d" from parking a row in the database forever.
export const MAX_DURATION_MS = 365 * 24 * 60 * 60 * 1000;
export const MIN_DURATION_MS = 10 * 1000;

/**
 * Parses "40s", "10m", "2h", "7d", "1w", or a combination such as "1d12h".
 * Returns milliseconds, or null when the input is not a whole duration.
 */
export function parseDuration(input) {
  if (typeof input !== 'string') return null;

  const raw = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!raw) return null;

  const parts = raw.matchAll(/(\d+)(s|m|h|d|w)/g);
  let total = 0;
  let matched = false;
  let consumed = 0;

  for (const part of parts) {
    const [whole, amount, unit] = part;

    if (part.index !== consumed) return null;

    total += Number(amount) * UNIT_MS[unit];
    matched = true;
    consumed += whole.length;
  }

  if (!matched || consumed !== raw.length) return null;
  if (total < MIN_DURATION_MS || total > MAX_DURATION_MS) return null;

  return total;
}

/** Short human form used in replies: 40s, 10m, 2h, 7d. */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';

  const seconds = Math.ceil(ms / 1000);

  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.ceil(seconds / 60);

  if (minutes < 60) return `${minutes}m`;

  const hours = Math.ceil(minutes / 60);

  if (hours < 48) return `${hours}h`;

  return `${Math.ceil(hours / 24)}d`;
}

/**
 * Arabic wording for a span, used where the sentence around it is Arabic
 * ("held for 3 days"). Keeps the dual and the 3-10 plural, which a bare
 * number plus unit gets wrong.
 */
const ARABIC_UNITS = {
  second: ['ثانية', 'ثانيتين', 'ثواني', 'ثانية'],
  minute: ['دقيقة', 'دقيقتين', 'دقائق', 'دقيقة'],
  hour: ['ساعة', 'ساعتين', 'ساعات', 'ساعة'],
  day: ['يوم', 'يومين', 'أيام', 'يوم'],
  week: ['أسبوع', 'أسبوعين', 'أسابيع', 'أسبوع'],
  year: ['سنة', 'سنتين', 'سنوات', 'سنة'],
};

/**
 * Arabic count with the dual and the 3–10 plural, e.g. "سنتين", "3 أيام".
 * Shared by the reply formatters and the profile card.
 */
export function formatArabicCount(count, unit) {
  const [one, two, few, many] = ARABIC_UNITS[unit] ?? ARABIC_UNITS.minute;

  if (count === 1) return one;
  if (count === 2) return two;
  if (count >= 3 && count <= 10) return `${count} ${few}`;

  return `${count} ${many}`;
}

const arabicCount = formatArabicCount;

/** "3 أيام" / "ساعتين" / "أقل من دقيقة". */
export function formatDurationArabic(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'أقل من دقيقة';

  const minutes = Math.max(1, Math.round(ms / 60_000));

  if (minutes < 60) return arabicCount(minutes, 'minute');

  const hours = Math.floor(minutes / 60);

  if (hours < 24) return arabicCount(hours, 'hour');

  return arabicCount(Math.floor(hours / 24), 'day');
}

// ---------------------------------------------------------------------------
// /timer durations
//
// A timer is shorter than a mute in spirit, so seconds matter and a bare number
// is friendlier than forcing a unit. The grammar is deliberately loose: English
// units, Arabic unit words and single Arabic letters, decimals, and the Arabic
// dual ("ساعتين" = 2h) all parse. A bare number means minutes.
// ---------------------------------------------------------------------------

const TIMER_MIN_MS = 1000;
const TIMER_MAX_MS = 365 * 24 * 60 * 60 * 1000;

const TIMER_UNIT_MS = new Map();

function registerTimerUnit(ms, aliases) {
  for (const alias of aliases) TIMER_UNIT_MS.set(alias, ms);
}

registerTimerUnit(1000, ['s', 'sec', 'secs', 'second', 'seconds', 'ث', 'ثانية', 'ثانيه', 'ثواني', 'ثوان']);
registerTimerUnit(60_000, ['m', 'min', 'mins', 'minute', 'minutes', 'د', 'دقيقة', 'دقيقه', 'دقائق', 'دقايق']);
registerTimerUnit(3_600_000, ['h', 'hr', 'hrs', 'hour', 'hours', 'س', 'ساعة', 'ساعه', 'ساعات']);
registerTimerUnit(86_400_000, ['d', 'day', 'days', 'ي', 'يوم', 'أيام', 'ايام']);
registerTimerUnit(604_800_000, ['w', 'wk', 'wks', 'week', 'weeks', 'أ', 'اسبوع', 'أسبوع', 'أسابيع', 'اسابيع']);

// Longest first, so "seconds" wins over "s" and "ساعة" over "س".
const TIMER_UNIT_PATTERN = [...TIMER_UNIT_MS.keys()]
  .sort((a, b) => b.length - a.length)
  .map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

// The number is optional so a bare unit word ("ساعة", "hour") means 1 of it.
const TIMER_PART_RE = new RegExp(`(\\d+(?:\\.\\d+)?)?\\s*(${TIMER_UNIT_PATTERN})`, 'giu');

// "ساعتين" is two hours, not one "ساعتين" unit. Replacing the duals first keeps
// the tokenizer to one grammar.
const TIMER_DUALS = [
  [/أسبوعين|اسبوعين|أسابيعين|اسابيعين/g, '2w'],
  [/ساعتين|ساعتان/g, '2h'],
  [/دقيقتين|دقيقتان/g, '2m'],
  [/ثانيتين|ثانيتان/g, '2s'],
  [/يومين|يومان/g, '2d'],
];

function normalizeTimerText(input) {
  return input
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Parses a timer duration such as "90s", "10m", "1h30m", "1.5h", "2 ساعة",
 * "ساعتين", "1 ساعة و30 دقيقة", or a bare number of minutes ("10").
 * Returns milliseconds, or null when the input is not a whole duration.
 */
export function parseTimerDuration(input) {
  if (typeof input !== 'string') return null;

  let raw = normalizeTimerText(input);
  if (!raw) return null;

  for (const [pattern, replacement] of TIMER_DUALS) raw = raw.replace(pattern, replacement);

  // "and" is only a joiner ("1 hour and 30 minutes"). Drop it so its "d" is
  // never read as a day unit; "و" is already a separator below.
  raw = raw.replace(/\band\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return null;

  // A bare number is minutes: the most common timer length by far.
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const minutes = Number(raw);
    const total = Math.round(minutes * 60_000);

    return total >= TIMER_MIN_MS && total <= TIMER_MAX_MS ? total : null;
  }

  const parts = [...raw.matchAll(TIMER_PART_RE)];
  if (parts.length === 0) return null;

  let total = 0;
  let cursor = 0;

  for (const part of parts) {
    const gap = raw.slice(cursor, part.index);

    // Between two number+unit pairs only separators are allowed ("1h 30m",
    // "1 ساعة و30 دقيقة", "1h, 30m").
    if (gap && !/^(?:[\s,،+&]|و|and)*$/.test(gap)) return null;

    // "1ms" is not a duration we understand; a unit glued to a following
    // letter would otherwise become "1m" + "s".
    const unitEnd = part.index + part[0].length;
    if (/\p{L}/u.test(raw[unitEnd] ?? '')) return null;

    total += (part[1] === undefined ? 1 : Number(part[1])) * TIMER_UNIT_MS.get(part[2]);
    cursor = unitEnd;
  }

  // Trailing text after the last pair is not a duration ("10m later").
  if (cursor !== raw.length) return null;

  total = Math.round(total);

  if (!Number.isFinite(total) || total < TIMER_MIN_MS || total > TIMER_MAX_MS) return null;

  return total;
}

const TIMER_SPAN_UNITS = [
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
  ['second', 1],
];

/** "ساعة و30 دقيقة" / "10 ثواني" / "أقل من ثانية". */
export function formatTimerSpan(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'أقل من ثانية';

  let remaining = Math.max(0, Math.round(ms / 1000));
  if (remaining < 1) return 'أقل من ثانية';

  const parts = [];

  for (const [unit, size] of TIMER_SPAN_UNITS) {
    const count = Math.floor(remaining / size);

    if (count > 0) {
      parts.push(arabicCount(count, unit));
      remaining -= count * size;
    }
  }

  return parts.length > 0 ? parts.join(' و') : 'أقل من ثانية';
}
