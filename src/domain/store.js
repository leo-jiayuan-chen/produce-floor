/**
 * Store configuration: default settings, merging a store's overrides, and the
 * calendar questions that depend on them (trading hours, next delivery).
 */

import {
  DEFAULT_TIME_ZONE,
  MS_PER_MINUTE,
  addDaysToKey,
  dateKeyFromDayNumber,
  dayNumber,
  localDayNumber,
  localParts,
  localToUtc,
  parseHHMM,
  toDate,
  weekdayOfDayNumber,
} from './time.js';

/**
 * @typedef {import('./time.js').WeeklyWindow} WeeklyWindow
 *
 * @typedef {object} Settings
 * @property {{P1: number, P2: number, P3: number, P4: number}} slaMinutes SLA per priority
 * @property {number} priceSlaMinutes price-label reports use this SLA instead of the P3 one
 * @property {number} damagedAtRiskP2Cents damaged stock worth at least this (at cost) goes to P2
 * @property {number} fastMoverTopN top N products by hourly units count as fast movers
 * @property {number} fastMoverHourlyUnits ...as does any product selling at least this many units an hour
 * @property {WeeklyWindow[]} peakWindows gaps reported inside these windows are bumped one priority
 * @property {{hazard: number, damaged: number, gap: number, price: number}} duplicateWindowMinutes
 * @property {number} gapMinLostHours a gap that will be restocked loses at least this many hours of sales
 * @property {WeeklyWindow[]|null} tradingHours opening hours; null means "always trading"
 * @property {{days: number[], time: string}} delivery daily delivery schedule (no backstock)
 * @property {{markdown30: number, markdown50: number, value_bag: number, juicing: number}} sellThrough
 * @property {number} gradeBMarkdown30Factor sell-through multiplier for grade B stock at 30% off
 * @property {{tiersCents: number[], kgPerBag: number, minDiscount: number}} valueBag
 * @property {{bagPriceCents: number, kgPerBag: number}} juicing
 *
 * @typedef {object} Store
 * @property {string} id
 * @property {string} name
 * @property {string} [timeZone] IANA zone, defaults to Australia/Sydney
 * @property {string} [currency]
 * @property {Partial<Settings>} [settings] overrides merged over DEFAULT_SETTINGS
 */

/** @template T @param {T} value @returns {T} */
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(/** @type {any} */ (value)[key]);
    Object.freeze(value);
  }
  return value;
}

/** @type {Readonly<Settings>} */
export const DEFAULT_SETTINGS = deepFreeze({
  slaMinutes: { P1: 10, P2: 30, P3: 60, P4: 1440 },
  priceSlaMinutes: 240,
  damagedAtRiskP2Cents: 5000,
  fastMoverTopN: 10,
  fastMoverHourlyUnits: 10,
  peakWindows: [
    { days: [1, 2, 3, 4, 5], start: '16:00', end: '18:30' },
    { days: [6], start: '09:00', end: '12:00' },
  ],
  duplicateWindowMinutes: { hazard: 30, damaged: 120, gap: 240, price: 1440 },
  gapMinLostHours: 1,
  tradingHours: [
    { days: [1, 2, 3, 4, 5], start: '07:00', end: '22:00' },
    { days: [6], start: '07:00', end: '21:00' },
    { days: [0], start: '08:00', end: '20:00' },
  ],
  delivery: { days: [0, 1, 2, 3, 4, 5, 6], time: '06:00' },
  sellThrough: { markdown30: 0.65, markdown50: 0.85, value_bag: 0.8, juicing: 0.75 },
  gradeBMarkdown30Factor: 0.7,
  valueBag: { tiersCents: [199, 299], kgPerBag: 1, minDiscount: 0.3 },
  juicing: { bagPriceCents: 299, kgPerBag: 2 },
});

/** @param {unknown} v */
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Store settings with defaults filled in. Nested objects (slaMinutes,
 * sellThrough, ...) merge one level deep; arrays replace the default.
 * @param {Partial<Store>|undefined|null} store
 * @returns {Settings}
 */
export function getSettings(store) {
  const overrides = (store && store.settings) || {};
  /** @type {any} */
  const merged = {};
  for (const [key, def] of Object.entries(DEFAULT_SETTINGS)) {
    const own = /** @type {any} */ (overrides)[key];
    if (own === undefined) merged[key] = def;
    else if (isPlainObject(def) && isPlainObject(own)) merged[key] = { ...def, ...own };
    else merged[key] = own;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (!(key in merged)) merged[key] = value;
  }
  return merged;
}

/** @param {Partial<Store>|undefined|null} store */
export function storeTimeZone(store) {
  return (store && store.timeZone) || DEFAULT_TIME_ZONE;
}

/**
 * Minutes of trading between two instants (closed hours do not count).
 * With tradingHours set to null every minute counts.
 * @param {Date|string|number} from
 * @param {Date|string|number} to
 * @param {Partial<Store>} store
 */
export function tradingMinutesBetween(from, to, store) {
  const start = toDate(from).getTime();
  const end = toDate(to).getTime();
  if (end <= start) return 0;
  const windows = getSettings(store).tradingHours;
  if (!windows || windows.length === 0) return (end - start) / MS_PER_MINUTE;
  const tz = storeTimeZone(store);
  let total = 0;
  // Start one day early so a window that crosses midnight is not missed.
  for (let day = localDayNumber(start, tz) - 1; day <= localDayNumber(end, tz); day += 1) {
    const weekday = weekdayOfDayNumber(day);
    const key = dateKeyFromDayNumber(day);
    for (const w of windows) {
      if (!w.days.includes(weekday)) continue;
      const open = parseHHMM(w.start);
      let close = parseHHMM(w.end);
      if (close <= open) close += 1440;
      const a = Math.max(start, localToUtc(key, open, tz).getTime());
      const b = Math.min(end, localToUtc(key, close, tz).getTime());
      if (b > a) total += (b - a) / MS_PER_MINUTE;
    }
  }
  return total;
}

/**
 * Average trading hours per day across a week (24 when always trading).
 * @param {Partial<Store>} store
 */
export function averageTradingHoursPerDay(store) {
  const windows = getSettings(store).tradingHours;
  if (!windows || windows.length === 0) return 24;
  let minutes = 0;
  for (const w of windows) {
    let length = parseHHMM(w.end) - parseHHMM(w.start);
    if (length <= 0) length += 1440;
    minutes += length * w.days.length;
  }
  return minutes / 60 / 7;
}

/**
 * The next scheduled delivery strictly after `now`.
 * @param {Date|string|number} now
 * @param {Partial<Store>} store
 * @returns {Date}
 */
export function nextDeliveryAt(now, store) {
  const { delivery } = getSettings(store);
  const tz = storeTimeZone(store);
  const at = toDate(now).getTime();
  const today = localParts(at, tz).dateKey;
  const minutes = parseHHMM(delivery.time);
  for (let offset = 0; offset <= 7; offset += 1) {
    const key = addDaysToKey(today, offset);
    if (!delivery.days.includes(weekdayOfDayNumber(dayNumber(key)))) continue;
    const instant = localToUtc(key, minutes, tz);
    if (instant.getTime() > at) return instant;
  }
  throw new RangeError('Delivery schedule has no delivery days');
}
