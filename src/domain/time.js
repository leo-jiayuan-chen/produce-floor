/**
 * Time helpers.
 *
 * Every local-time question (hour, weekday, calendar date) goes through
 * Intl.DateTimeFormat with an explicit IANA time zone, so results never depend
 * on the zone of the machine running the code. Nothing here reads the clock:
 * callers always pass `now`.
 */

export const DEFAULT_TIME_ZONE = 'Australia/Sydney';
export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;
export const WEEKDAY_NAMES = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

/** @type {Map<string, Intl.DateTimeFormat>} */
const formatterCache = new Map();

/** @param {string} timeZone */
function formatterFor(timeZone) {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Normalise a Date, ISO string or epoch-milliseconds number to a new Date.
 * @param {Date|string|number} value
 * @returns {Date}
 */
export function toDate(value) {
  let date;
  if (value instanceof Date) date = new Date(value.getTime());
  else if (typeof value === 'string' || typeof value === 'number') date = new Date(value);
  else throw new TypeError('Expected a Date, an ISO string or epoch milliseconds');
  if (Number.isNaN(date.getTime())) throw new TypeError(`Invalid date: ${String(value)}`);
  return date;
}

/** @param {Date|string|number} value */
export function toIso(value) {
  return toDate(value).toISOString();
}

/** @param {number} n */
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * @typedef {object} LocalParts
 * @property {number} year
 * @property {number} month 1-12
 * @property {number} day 1-31
 * @property {number} hour 0-23
 * @property {number} minute
 * @property {number} second
 * @property {number} weekday 0 = Sunday ... 6 = Saturday
 * @property {number} minutes minutes since local midnight
 * @property {string} dateKey local calendar date as YYYY-MM-DD
 */

/**
 * Wall-clock parts of an instant in a time zone.
 * @param {Date|string|number} value
 * @param {string} [timeZone]
 * @returns {LocalParts}
 */
export function localParts(value, timeZone = DEFAULT_TIME_ZONE) {
  const date = toDate(value);
  const cacheKey = `${timeZone}|${date.getTime()}`;
  const cached = partsCache.get(cacheKey);
  if (cached) return { ...cached };
  const parts = computeLocalParts(date, timeZone);
  if (partsCache.size >= PARTS_CACHE_LIMIT) partsCache.clear();
  partsCache.set(cacheKey, parts);
  return { ...parts };
}

/** Memo for localParts: formatToParts is slow and the same instants recur. */
const PARTS_CACHE_LIMIT = 20_000;
/** @type {Map<string, LocalParts>} */
const partsCache = new Map();

/**
 * @param {Date} date
 * @param {string} timeZone
 * @returns {LocalParts}
 */
function computeLocalParts(date, timeZone) {
  /** @type {Record<string, string>} */
  const raw = {};
  for (const part of formatterFor(timeZone).formatToParts(date)) raw[part.type] = part.value;
  const year = Number(raw.year);
  const month = Number(raw.month);
  const day = Number(raw.day);
  const hour = Number(raw.hour);
  const minute = Number(raw.minute);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second: Number(raw.second),
    weekday: WEEKDAY_NAMES.indexOf(raw.weekday),
    minutes: hour * 60 + minute,
    dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
  };
}

/**
 * Days since 1970-01-01 for a YYYY-MM-DD calendar date (time-zone free).
 * @param {string} dateKey
 */
export function dayNumber(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) throw new TypeError(`Invalid date key: ${dateKey}`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / MS_PER_DAY;
}

/** @param {number} n days since 1970-01-01 */
export function dateKeyFromDayNumber(n) {
  return new Date(n * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Weekday (0 = Sunday) of a day number. 1970-01-01 was a Thursday. */
export function weekdayOfDayNumber(n) {
  return (((n + 4) % 7) + 7) % 7;
}

/** @param {string} dateKey @param {number} days */
export function addDaysToKey(dateKey, days) {
  return dateKeyFromDayNumber(dayNumber(dateKey) + days);
}

/** Local calendar day number of an instant. */
export function localDayNumber(value, timeZone = DEFAULT_TIME_ZONE) {
  return dayNumber(localParts(value, timeZone).dateKey);
}

/** Offset (local minus UTC) in ms at an instant, at one-second precision. */
function offsetMs(date, timeZone) {
  const p = localParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const t = date.getTime();
  return asUtc - (t - (((t % 1000) + 1000) % 1000));
}

/**
 * The instant at which the local wall clock reads `minutes` after midnight on
 * `dateKey`. Wall times skipped by a DST jump resolve to the later offset.
 * @param {string} dateKey YYYY-MM-DD
 * @param {number} minutes minutes after local midnight (may exceed 1440)
 * @param {string} [timeZone]
 * @returns {Date}
 */
export function localToUtc(dateKey, minutes, timeZone = DEFAULT_TIME_ZONE) {
  const guess = dayNumber(dateKey) * MS_PER_DAY + minutes * MS_PER_MINUTE;
  const first = offsetMs(new Date(guess), timeZone);
  let result = guess - first;
  const second = offsetMs(new Date(result), timeZone);
  if (second !== first) result = guess - second;
  return new Date(result);
}

/**
 * Parse "HH:MM" (00:00-24:00) to minutes after midnight.
 * @param {string} text
 */
export function parseHHMM(text) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(text));
  if (!match) throw new TypeError(`Invalid time (expected HH:MM): ${text}`);
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours > 24 || mins > 59 || (hours === 24 && mins !== 0)) {
    throw new TypeError(`Invalid time (expected HH:MM): ${text}`);
  }
  return hours * 60 + mins;
}

/** @param {number} minutes minutes after midnight */
export function formatHHMM(minutes) {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

/**
 * @typedef {object} WeeklyWindow
 * @property {number[]} days weekdays the window starts on (0 = Sunday)
 * @property {string} start "HH:MM", inclusive
 * @property {string} end "HH:MM", exclusive; end <= start means it runs past midnight
 */

/**
 * Is a local (weekday, minutes) moment inside a weekly window?
 * Start is inclusive, end exclusive. A window whose end is not after its start
 * crosses midnight and belongs to the weekday it starts on.
 * @param {WeeklyWindow} window
 * @param {number} weekday
 * @param {number} minutes
 */
export function inWeeklyWindowParts(window, weekday, minutes) {
  const start = parseHHMM(window.start);
  const end = parseHHMM(window.end);
  if (end > start) return window.days.includes(weekday) && minutes >= start && minutes < end;
  const yesterday = (weekday + 6) % 7;
  return (window.days.includes(weekday) && minutes >= start) || (window.days.includes(yesterday) && minutes < end);
}

/**
 * @param {WeeklyWindow} window
 * @param {Date|string|number} now
 * @param {string} [timeZone]
 */
export function inWeeklyWindow(window, now, timeZone = DEFAULT_TIME_ZONE) {
  const p = localParts(now, timeZone);
  return inWeeklyWindowParts(window, p.weekday, p.minutes);
}

/** @param {Date|string|number} value @param {number} minutes */
export function addMinutes(value, minutes) {
  return new Date(toDate(value).getTime() + minutes * MS_PER_MINUTE);
}

/** Minutes from `from` to `to` (negative if `to` is earlier). */
export function minutesBetween(from, to) {
  return (toDate(to).getTime() - toDate(from).getTime()) / MS_PER_MINUTE;
}

/**
 * Short local label such as "Tue 15 Dec 17:05".
 * @param {Date|string|number} value
 * @param {string} [timeZone]
 */
export function formatLocal(value, timeZone = DEFAULT_TIME_ZONE) {
  const p = localParts(value, timeZone);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.month - 1];
  return `${WEEKDAY_NAMES[p.weekday]} ${p.day} ${month} ${formatHHMM(p.minutes)}`;
}
