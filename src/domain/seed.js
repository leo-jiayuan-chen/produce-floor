/**
 * One-call demo store: a fictional produce department with zones, catalog,
 * roster, stock on hand and 30 days of history.
 *
 * The history is simulated rather than sprinkled: every morning a delivery
 * tops stock up (whole cases, with the odd over- or short-delivery), the
 * markdown walk runs today's list from expiry.js, damage and gaps are reported
 * through triage.js, and the lead's decisions go through disposition.js. So the
 * patterns come from the rules themselves: fragile, short-life lines (leafy
 * greens, herbs, berries) lose the most; potatoes and onions lose little.
 *
 * Same seed and same `now` always give exactly the same data. Only the PRNG
 * below is used for randomness; no Math.random, no Date.now.
 */

import { decideDamaged, decideStock, optionFromKey, recommendDisposition, resolveGap } from './disposition.js';
import { daysRemaining, markdownList } from './expiry.js';
import { onShift } from './roster.js';
import { getSettings, storeTimeZone } from './store.js';
import {
  MS_PER_MINUTE,
  dateKeyFromDayNumber,
  localDayNumber,
  localToUtc,
  parseHHMM,
  toDate,
  weekdayOfDayNumber,
} from './time.js';
import { chooseAssignee, triage } from './triage.js';

/**
 * @typedef {import('./catalog.js').Product} Product
 * @typedef {import('./expiry.js').Batch} Batch
 */

export const DEFAULT_SEED = 28;
/**
 * Reference moment for the scripted demo and the seed tests: Saturday
 * 28 Nov 2026, 09:40 in Sydney. Inside the Saturday peak window, and the
 * morning markdown list is still waiting for the lead to confirm it.
 */
export const DEMO_NOW = '2026-11-27T22:40:00.000Z';
/** Whole days of history before today. */
export const HISTORY_DAYS = 30;
/** Simulated days before the history starts, so stock levels have settled. */
const WARMUP_DAYS = 4;
/** Local time of the morning markdown walk. */
const MARKDOWN_WALK = '07:30';
/** Demand by weekday, Sunday first. */
const WEEKDAY_DEMAND = [1.0, 0.9, 0.85, 0.9, 1.0, 1.1, 1.2];
/** Share of sales taken from the newest batch rather than the oldest. */
const SHOPPERS_PICK_NEWEST = 0.35;
/** Share of reports handled within SLA. */
const WITHIN_SLA = 0.82;

/**
 * mulberry32: small, fast 32-bit PRNG. Same seed, same sequence.
 * @param {number} seed
 * @returns {() => number} uniform in [0, 1)
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {number} seed */
function makeRandom(seed) {
  const next = mulberry32(seed);
  return {
    next,
    /** @param {number} a @param {number} b */
    float: (a, b) => a + (b - a) * next(),
    /** Integer in [a, b]. @param {number} a @param {number} b */
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    /** @param {number} p */
    chance: (p) => next() < p,
    /** @template T @param {T[]} list @returns {T} */
    pick: (list) => list[Math.floor(next() * list.length)],
    /** @template T @param {T[]} list @param {(x: T) => number} weightOf @returns {T} */
    weighted(list, weightOf) {
      let total = 0;
      for (const x of list) total += weightOf(x);
      let r = next() * total;
      for (const x of list) {
        r -= weightOf(x);
        if (r < 0) return x;
      }
      return list[list.length - 1];
    },
  };
}

const STORE = {
  id: 'demo-fresh-market',
  name: 'Demo Fresh Market',
  timeZone: 'Australia/Sydney',
  currency: 'AUD',
  settings: {},
};

/** @returns {import('./zones.js').Zone} */
const zone = (id, name, kind, [x, y, w, h], description) => ({ id, name, description, kind, rect: { x, y, w, h } });

const ZONES = [
  zone('z-leafy', 'Multideck: Leafy Greens', 'floor', [2, 4, 12, 30], 'Open multideck chiller: lettuce, spinach, Asian greens, broccoli, celery'),
  zone('z-herbs', 'Multideck: Herbs & Salad', 'floor', [2, 36, 12, 20], 'Open multideck chiller: fresh herbs, spring onions, loose salad leaves'),
  zone('z-prepacked', 'Multideck: Pre-packed Salad', 'floor', [2, 58, 12, 16], 'Open multideck chiller: bagged salad and spinach'),
  zone('z-tomato', 'Tomatoes & Cucumbers', 'floor', [20, 6, 16, 16], 'Tomatoes, cucumbers, capsicum, avocados'),
  zone('z-berries', 'Berries & Stone Fruit', 'floor', [20, 30, 16, 16], 'Punnet berries, peaches, cherries'),
  zone('z-citrus', 'Citrus', 'floor', [42, 6, 16, 16], 'Oranges, mandarins, lemons'),
  zone('z-tropical', 'Bananas & Tropical', 'floor', [42, 30, 16, 16], 'Bananas, mangoes, kiwifruit'),
  zone('z-apples', 'Apples & Pears', 'floor', [64, 6, 14, 40], 'Fruit run, apple and pear side'),
  zone('z-ground', 'Potatoes, Onions & Pumpkin', 'floor', [82, 6, 14, 40], 'Fruit run, dry bulk side: potatoes, onions, pumpkin, carrots'),
  zone('z-entrance', 'Seasonal Entrance Table', 'floor', [40, 78, 20, 14], 'Seasonal display by the entrance'),
  zone('z-markdown', 'Markdown Shelf', 'markdown', [82, 60, 14, 12], 'Yellow-sticker stock, value bags and juicing bags'),
];

/**
 * @param {string} id
 * @param {string} name
 * @param {Product['unit']} unit
 * @param {number} costCents
 * @param {number} sellCents
 * @param {number} shelfLifeDays
 * @param {number} hourlyUnits
 * @param {string} zoneId
 * @param {number} caseQty delivery case size in the product's unit (used by the simulation only)
 * @param {{avgUnitKg?: number, early?: boolean, juicing?: boolean, valueBag?: boolean}} [extra]
 */
function product(id, name, unit, costCents, sellCents, shelfLifeDays, hourlyUnits, zoneId, caseQty, extra = {}) {
  /** @type {any} */
  const p = { id, name, unit, costCents, sellCents, shelfLifeDays, hourlyUnits };
  if (extra.avgUnitKg !== undefined) p.avgUnitKg = extra.avgUnitKg;
  p.markdownEarly = Boolean(extra.early);
  if (extra.juicing) p.juicing = true;
  if (extra.valueBag !== undefined) p.valueBag = extra.valueBag;
  p.zoneId = zoneId;
  return { product: /** @type {Product} */ (p), caseQty };
}

const CATALOG = [
  // Multideck: leafy greens
  product('iceberg', 'Iceberg Lettuce', 'each', 180, 349, 5, 4, 'z-leafy', 12, { avgUnitKg: 0.6, early: true, valueBag: false }),
  product('cos', 'Cos Lettuce', 'each', 160, 299, 4, 3, 'z-leafy', 12, { avgUnitKg: 0.4, early: true, valueBag: false }),
  product('spinach', 'English Spinach', 'bunch', 180, 349, 3, 2, 'z-leafy', 12, { avgUnitKg: 0.35, early: true }),
  product('bok-choy', 'Baby Bok Choy', 'bunch', 150, 299, 4, 2, 'z-leafy', 12, { avgUnitKg: 0.4, early: true }),
  product('broccoli', 'Broccoli', 'kg', 380, 699, 5, 3, 'z-leafy', 5),
  product('celery', 'Celery', 'each', 220, 399, 7, 1.5, 'z-leafy', 10, { avgUnitKg: 0.9, valueBag: false }),
  // Multideck: herbs and salad
  product('coriander', 'Coriander', 'bunch', 90, 249, 3, 2, 'z-herbs', 10, { avgUnitKg: 0.1, early: true }),
  product('parsley', 'Flat-leaf Parsley', 'bunch', 90, 249, 4, 1.5, 'z-herbs', 10, { avgUnitKg: 0.1, early: true }),
  product('basil', 'Basil', 'bunch', 120, 349, 3, 0.5, 'z-herbs', 10, { avgUnitKg: 0.08, early: true }),
  product('spring-onion', 'Spring Onions', 'bunch', 90, 199, 5, 2, 'z-herbs', 12, { avgUnitKg: 0.15 }),
  product('salad-leaves', 'Mixed Salad Leaves', 'kg', 1500, 2600, 3, 0.6, 'z-herbs', 2, { early: true, valueBag: false }),
  // Multideck: pre-packed salad
  product('salad-bag', 'Salad Mix 200 g', 'bag', 180, 349, 5, 3, 'z-prepacked', 10, { avgUnitKg: 0.2, early: true }),
  product('spinach-bag', 'Baby Spinach 120 g', 'bag', 150, 299, 5, 3, 'z-prepacked', 10, { avgUnitKg: 0.12, early: true }),
  // Tomatoes and cucumbers
  product('truss-tomato', 'Truss Tomatoes', 'kg', 450, 799, 6, 2.5, 'z-tomato', 6),
  product('cherry-tomato', 'Cherry Tomatoes 250 g', 'punnet', 180, 349, 6, 2.5, 'z-tomato', 10, { avgUnitKg: 0.25 }),
  product('roma-tomato', 'Roma Tomatoes', 'kg', 350, 599, 6, 2, 'z-tomato', 5),
  product('cucumber', 'Lebanese Cucumbers', 'kg', 350, 699, 6, 2.5, 'z-tomato', 5),
  product('capsicum', 'Red Capsicum', 'kg', 550, 999, 7, 1.8, 'z-tomato', 5),
  product('avocado', 'Hass Avocados', 'each', 120, 250, 4, 10, 'z-tomato', 20, { avgUnitKg: 0.2 }),
  // Citrus
  product('orange', 'Valencia Oranges', 'kg', 180, 399, 14, 4, 'z-citrus', 15, { juicing: true }),
  product('mandarin', 'Imperial Mandarins', 'kg', 300, 599, 10, 2, 'z-citrus', 10),
  product('lemon', 'Lemons', 'each', 40, 89, 14, 5, 'z-citrus', 40, { avgUnitKg: 0.13 }),
  // Apples and pears
  product('gala', 'Royal Gala Apples', 'kg', 250, 499, 21, 6, 'z-apples', 12, { juicing: true }),
  product('cripps-pink', 'Cripps Pink Apples', 'kg', 300, 599, 21, 4, 'z-apples', 12, { juicing: true }),
  product('granny-smith', 'Granny Smith Apples', 'kg', 250, 499, 21, 3, 'z-apples', 12, { juicing: true }),
  product('packham', 'Packham Pears', 'kg', 250, 499, 10, 2.5, 'z-apples', 12),
  // Berries and stone fruit
  product('strawberry', 'Strawberries 250 g', 'punnet', 200, 399, 4, 8, 'z-berries', 12, { avgUnitKg: 0.25, early: true }),
  product('blueberry', 'Blueberries 125 g', 'punnet', 280, 499, 5, 5, 'z-berries', 12, { avgUnitKg: 0.125, early: true }),
  product('raspberry', 'Raspberries 125 g', 'punnet', 380, 699, 3, 1.5, 'z-berries', 12, { avgUnitKg: 0.125, early: true }),
  product('peach', 'Yellow Peaches', 'kg', 450, 799, 4, 2.5, 'z-berries', 5, { early: true }),
  product('cherry', 'Cherries', 'kg', 900, 1499, 5, 2, 'z-berries', 5, { early: true }),
  // Bananas and tropical
  product('banana', 'Cavendish Bananas', 'kg', 200, 399, 5, 15, 'z-tropical', 13),
  product('mango', 'Kensington Pride Mangoes', 'each', 150, 299, 4, 6, 'z-tropical', 16, { avgUnitKg: 0.45 }),
  product('kiwifruit', 'Green Kiwifruit', 'each', 40, 89, 10, 3, 'z-tropical', 30, { avgUnitKg: 0.09 }),
  // Dry bulk: potatoes, onions, pumpkin
  product('potato', 'Washed Potatoes', 'kg', 150, 349, 21, 5, 'z-ground', 10),
  product('brown-onion', 'Brown Onions', 'kg', 120, 299, 30, 4, 'z-ground', 10),
  product('red-onion', 'Red Onions', 'kg', 200, 449, 30, 1.5, 'z-ground', 10),
  product('sweet-potato', 'Sweet Potatoes', 'kg', 250, 499, 21, 2.5, 'z-ground', 10),
  product('pumpkin', 'Butternut Pumpkin', 'kg', 150, 349, 21, 2, 'z-ground', 10),
  product('carrot', 'Carrots', 'kg', 120, 249, 14, 4, 'z-ground', 10),
  // Seasonal entrance table
  product('watermelon', 'Seedless Watermelon Quarter', 'each', 150, 349, 3, 2, 'z-entrance', 8, { avgUnitKg: 2, early: true, valueBag: false }),
  product('lychee', 'Lychees', 'kg', 1000, 1799, 5, 0.3, 'z-entrance', 5),
];

const STAFF = [
  { id: 'S01', name: 'Priya Nair', role: 'lead', zoneIds: ['z-entrance', 'z-markdown'] },
  { id: 'S02', name: 'Tom Reilly', role: 'lead', zoneIds: ['z-entrance', 'z-markdown'] },
  { id: 'S03', name: 'Mia Lawson', role: 'team', zoneIds: ['z-leafy', 'z-herbs', 'z-prepacked', 'z-tomato'] },
  { id: 'S04', name: 'Josh Kowalski', role: 'team', zoneIds: ['z-leafy', 'z-herbs', 'z-prepacked', 'z-ground'] },
  { id: 'S05', name: 'Aisha Rahman', role: 'team', zoneIds: ['z-berries', 'z-tropical', 'z-tomato', 'z-apples', 'z-citrus'] },
  { id: 'S06', name: "Liam O'Connor", role: 'team', zoneIds: ['z-apples', 'z-citrus', 'z-ground', 'z-berries', 'z-tropical'] },
  { id: 'S07', name: 'Sofia Rossi', role: 'lead', zoneIds: ['z-entrance', 'z-markdown'] },
  { id: 'S08', name: 'Ben Tran', role: 'team', zoneIds: ['z-ground', 'z-apples', 'z-citrus', 'z-tropical', 'z-entrance'] },
];

/** [staffId, weekdays, start, end]: weekday early 06:00-14:30, late 14:00-22:00; weekends differ. */
const SHIFT_PLAN = [
  ['S01', [1, 2, 3, 4, 5], '06:00', '14:30'],
  ['S04', [1, 2, 3, 4], '06:00', '14:30'],
  ['S05', [2, 3, 4, 5], '06:00', '14:30'],
  ['S02', [1, 2, 3, 4], '14:00', '22:00'],
  ['S03', [1, 2, 4, 5], '14:00', '22:00'],
  ['S06', [3, 4, 5], '14:00', '22:00'],
  ['S07', [5], '14:00', '22:00'],
  ['S02', [6], '06:00', '14:30'],
  ['S05', [6], '06:00', '14:30'],
  ['S06', [6], '06:00', '14:30'],
  ['S03', [6], '14:00', '21:30'],
  ['S07', [6], '14:00', '21:30'],
  ['S04', [0], '07:00', '15:30'],
  ['S07', [0], '07:00', '15:30'],
  ['S06', [0], '15:00', '20:30'],
  ['S08', [0, 1, 2, 3, 4], '22:00', '04:00'], // night fill
];

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function buildShifts() {
  const shifts = [];
  for (const [staffId, days, start, end] of SHIFT_PLAN) {
    for (const weekday of /** @type {number[]} */ (days)) {
      shifts.push({ id: `SH-${staffId}-${DAY_NAMES[weekday]}`, staffId, weekday, start, end });
    }
  }
  return shifts.sort((a, b) => a.weekday - b.weekday || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0) || (a.staffId < b.staffId ? -1 : 1));
}

/** @param {Product} p @param {number} q */
const roundQty = (p, q) => (p.unit === 'kg' ? Math.round(q * 10) / 10 : Math.round(q));
/** @param {Product} p */
const minUnit = (p) => (p.unit === 'kg' ? 0.5 : 1);

/** Damage weight: busier, fragile, short-life lines get damaged more. */
const damageWeight = (p) => Math.sqrt(p.hourlyUnits) * (p.markdownEarly ? 2.5 : 1) * Math.min(3, 10 / p.shelfLifeDays);

/** @param {Product} p */
function gradeWeights(p) {
  if (p.markdownEarly) return { A: 0.3, B: 0.35, C: 0.35 };
  if (p.shelfLifeDays >= 14) return { A: 0.55, B: 0.3, C: 0.15 };
  return { A: 0.45, B: 0.35, C: 0.2 };
}

function hazardSetup(zoneId) {
  if (['z-leafy', 'z-herbs', 'z-prepacked'].includes(zoneId)) {
    return { weight: 3, kinds: { wet_floor: 0.7, spill: 0.2, other: 0.1 } };
  }
  if (zoneId === 'z-ground') return { weight: 2, kinds: { broken_crate: 0.5, spill: 0.3, other: 0.2 } };
  return { weight: 1, kinds: { spill: 0.5, wet_floor: 0.2, broken_crate: 0.2, other: 0.1 } };
}

/** @param {ReturnType<typeof makeRandom>} rng @param {Record<string, number>} weights */
function pickKey(rng, weights) {
  const keys = Object.keys(weights);
  return rng.weighted(keys, (k) => weights[k]);
}

/**
 * Build the demo store.
 * @param {{seed?: number, now: Date|string|number}} args `now` is required: history runs up to it
 */
export function createDemoStore({ seed = DEFAULT_SEED, now } = /** @type {any} */ ({})) {
  if (now === undefined || now === null) throw new TypeError('createDemoStore needs `now`: the demo history runs up to it');
  if (!Number.isInteger(seed)) throw new TypeError(`seed must be an integer, got ${seed}`);
  const nowDate = toDate(now);
  const nowMs = nowDate.getTime();
  const rng = makeRandom(seed);

  const store = { ...structuredClone(STORE), demo: { seed, asOf: nowDate.toISOString() } };
  const zones = structuredClone(ZONES);
  const products = CATALOG.map((c) => structuredClone(c.product));
  const caseQty = new Map(CATALOG.map((c) => [c.product.id, c.caseQty]));
  const staff = structuredClone(STAFF);
  const shifts = buildShifts();
  const settings = getSettings(store);
  const tz = storeTimeZone(store);
  const deliveryMinutes = parseHHMM(settings.delivery.time);
  const walkMinutes = parseHHMM(MARKDOWN_WALK);
  const today = localDayNumber(nowDate, tz);
  const firstDay = today - HISTORY_DAYS;

  /** @type {Map<string, Batch[]>} stock per product, oldest first */
  const stock = new Map(products.map((p) => [p.id, []]));
  /** @type {any[]} */
  const reports = [];
  /** @type {any[]} */
  const ledger = [];
  /** @type {Map<any, any>} ledger entry -> report that produced it */
  const ledgerReport = new Map();
  /** Unresolved reports for triage snapshots: {report, resolvedAt, refacedAt, expectedDeliveryAt}. */
  /** @type {any[]} */
  let active = [];
  let reportSeq = 0;

  /** Sellable quantity on hand at `at`, from batches with at least `minRemaining` days left. */
  const sellable = (p, at, minRemaining = 0) => {
    let qty = 0;
    for (const b of /** @type {Batch[]} */ (stock.get(p.id))) {
      if (b.qty > 0 && toDate(b.receivedAt).getTime() <= at.getTime() && daysRemaining(b, p, at, store) >= minRemaining) qty += b.qty;
    }
    return roundQty(p, qty);
  };
  /** Take stock oldest first (or newest first); returns what was taken. */
  const consume = (p, qty, at, newestFirst = false) => {
    let left = qty;
    const list = /** @type {Batch[]} */ (stock.get(p.id));
    for (const b of newestFirst ? [...list].reverse() : list) {
      if (left <= 0) break;
      if (!(b.qty > 0) || toDate(b.receivedAt).getTime() > at.getTime() || daysRemaining(b, p, at, store) < 0) continue;
      const take = Math.min(b.qty, left);
      b.qty = roundQty(p, b.qty - take);
      left = roundQty(p, left - take);
    }
    return roundQty(p, qty - left);
  };
  const onShiftAt = (at) => onShift({ staff, shifts, now: at, timeZone: tz });
  const leadAt = (at) => onShiftAt(at).find((e) => e.member.role === 'lead')?.member.id ?? null;
  const leadIds = new Set(staff.filter((m) => m.role === 'lead').map((m) => m.id));
  /**
   * Who confirms a disposition, and when: the lead on shift at `at`, or, when
   * no lead is on (Sunday evening, after close), the next lead to start a
   * shift; the stock is set aside for them until then.
   * @param {Date} at
   * @returns {{by: string, at: Date}}
   */
  const leadConfirmation = (at) => {
    const lead = leadAt(at);
    if (lead) return { by: lead, at };
    /** @type {{by: string, at: Date}|null} */
    let next = null;
    const day = localDayNumber(at, tz);
    for (const s of shifts) {
      if (!leadIds.has(s.staffId)) continue;
      for (let k = 0; k <= 7; k += 1) {
        if (weekdayOfDayNumber(day + k) !== s.weekday) continue;
        const start = localToUtc(dateKeyFromDayNumber(day + k), parseHHMM(s.start), tz);
        if (start.getTime() <= at.getTime()) continue;
        if (!next || start.getTime() < next.at.getTime() || (start.getTime() === next.at.getTime() && s.staffId < next.by)) {
          next = { by: s.staffId, at: start };
        }
      }
    }
    if (!next) throw new Error('The demo roster has no lead shifts');
    return next;
  };
  const whoAt = (at, zoneId) =>
    chooseAssignee({ zoneId, zones, staff, shifts, openReports: [], now: at, store }).assignee?.staffId ?? null;
  const statusAt = (a, t) => (a.resolvedAt <= t ? 'done' : a.refacedAt !== null && a.refacedAt <= t ? 'waiting' : 'open');

  for (let day = firstDay - WARMUP_DAYS; day <= today; day += 1) {
    const record = day >= firstDay;
    const key = dateKeyFromDayNumber(day);
    const weekday = weekdayOfDayNumber(day);
    const at = (minutes) => localToUtc(key, minutes, tz);
    const trading = /** @type {any[]} */ (settings.tradingHours).find((w) => w.days.includes(weekday));
    const open = parseHHMM(trading.start);
    const close = parseHHMM(trading.end);
    const peakWindow = settings.peakWindows.find((w) => w.days.includes(weekday));
    const peak = peakWindow ? { start: parseHHMM(peakWindow.start), end: parseHHMM(peakWindow.end) } : null;
    const hours = (close - open) / 60;
    const deliveryAt = at(deliveryMinutes);
    if (deliveryAt.getTime() > nowMs) break;

    // 1. Morning delivery: top up to roughly today's demand, in whole cases.
    for (const p of products) {
      const expected = p.hourlyUnits * hours * WEEKDAY_DEMAND[weekday];
      const target = expected * (p.shelfLifeDays >= 10 ? rng.float(1.5, 2) : rng.float(1.25, 1.6));
      const need = target - sellable(p, deliveryAt, 2);
      const size = /** @type {number} */ (caseQty.get(p.id));
      let order = need > 0 ? Math.ceil(need / size) * size : 0;
      const event = rng.next();
      if (event < 0.04) order += size * rng.int(2, 4); // over-delivered
      else if (event < 0.065) order = Math.floor((order * rng.float(0, 0.5)) / size) * size; // supplier short
      if (order > 0) {
        /** @type {Batch[]} */ (stock.get(p.id)).push({ batchId: `B-${key}-${p.id}`, productId: p.id, qty: order, receivedAt: deliveryAt.toISOString() });
      }
    }

    // 2. Markdown walk: the day's list from expiry.js (now and then a batch is
    // missed). Today's list is left for the app: it is what the lead confirms.
    const walkAt = at(walkMinutes);
    if (day < today && walkAt.getTime() <= nowMs) {
      const all = [...stock.values()].flat();
      for (const item of markdownList({ batches: all, products, now: walkAt, store })) {
        if (item.reason !== 'expired' && rng.chance(0.08)) continue;
        const p = /** @type {Product} */ (products.find((x) => x.id === item.productId));
        const batch = /** @type {Batch} */ (all.find((b) => b.batchId === item.batchId));
        const confirmed = leadConfirmation(new Date(walkAt.getTime() + rng.int(0, 45) * MS_PER_MINUTE));
        if (record && confirmed.at.getTime() <= nowMs) {
          ledger.push(
            decideStock({
              id: '',
              batchId: batch.batchId,
              product: p,
              qty: batch.qty,
              option: item.option,
              reason: item.reason,
              decidedBy: confirmed.by,
              decidedAt: confirmed.at,
              store,
            }),
          );
        }
        batch.qty = 0;
      }
    }

    // 3. Today's demand and what is on the shelf after the walk.
    const openAt = at(open);
    const demand = new Map();
    const avail = new Map();
    for (const p of products) {
      const shock = rng.chance(0.05) ? 0.5 : 1;
      demand.set(p.id, roundQty(p, p.hourlyUnits * hours * WEEKDAY_DEMAND[weekday] * rng.float(0.8, 1.15) * shock));
      avail.set(p.id, sellable(p, openAt));
    }

    // 4. Reports.
    /** @type {{minute: number, report: any, onHand?: number}[]} */
    let drafts = [];
    if (record) {
      const target = weekday === 1 ? rng.int(22, 30) : weekday === 6 ? rng.int(18, 28) : rng.int(15, 26);
      const damagedTarget = weekday === 1 ? rng.int(10, 13) : rng.int(4, 7);
      const hazardCount = rng.int(0, 2);
      const priceCount = rng.int(1, 3);
      // Damage: Mondays (after the weekend delivery) see the most.
      let damaged = 0;
      for (let i = 0; i < damagedTarget; i += 1) {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const p = rng.weighted(products, damageWeight);
          const size = /** @type {number} */ (caseQty.get(p.id));
          let want;
          if (rng.chance(0.06)) want = size * rng.int(1, 2); // dropped case
          else if (p.unit === 'kg') want = rng.int(2, 16) / 2;
          else if ((p.avgUnitKg ?? 1) < 0.15) want = rng.int(4, 15);
          else want = rng.int(3, 12);
          const qty = roundQty(p, Math.min(want, avail.get(p.id) * 0.5));
          if (qty < minUnit(p)) continue;
          avail.set(p.id, roundQty(p, avail.get(p.id) - qty));
          const minute = rng.chance(0.7) ? rng.int(open, Math.min(open + 360, close - 30)) : rng.int(open, close - 30);
          const w = gradeWeights(p);
          drafts.push({ minute, report: { type: 'damaged', zoneId: p.zoneId, productId: p.id, qty, grade: pickKey(rng, w) } });
          damaged += 1;
          break;
        }
      }
      // Sell-outs: nothing left from today's delivery.
      /** @type {Map<string, number>} */
      const stockout = new Map();
      const soldOut = [];
      for (const p of products) {
        const a = avail.get(p.id);
        const d = demand.get(p.id);
        if (d > a) {
          const minute = open + Math.floor((a / d) * (close - open));
          stockout.set(p.id, minute);
          const noticed = minute + rng.int(5, 30);
          if (noticed < close - 15) soldOut.push({ minute: noticed, report: { type: 'gap', zoneId: p.zoneId, productId: p.id, facingsEmpty: rng.int(1, 3) }, onHand: 0 });
        }
      }
      soldOut.sort((x, y) => x.minute - y.minute);
      const room = Math.max(0, target - damaged - hazardCount - priceCount - 3);
      drafts.push(...soldOut.slice(0, room));
      const restockCount = target - damaged - hazardCount - priceCount - Math.min(room, soldOut.length);
      // Gaps that can be refilled from today's delivery; most during peak trading.
      for (let i = 0; i < restockCount; i += 1) {
        const minute = peak && rng.chance(0.5) ? rng.int(peak.start, peak.end - 1) : rng.int(open, close - 16);
        const candidates = products.filter((p) => !stockout.has(p.id) || /** @type {number} */ (stockout.get(p.id)) > minute);
        const p = rng.weighted(candidates.length > 0 ? candidates : products, (x) => x.hourlyUnits);
        const elapsed = (minute - open) / (close - open);
        const onHand = Math.max(minUnit(p), roundQty(p, avail.get(p.id) - demand.get(p.id) * elapsed));
        drafts.push({ minute, report: { type: 'gap', zoneId: p.zoneId, productId: p.id, facingsEmpty: rng.int(1, 3) }, onHand });
      }
      for (let i = 0; i < hazardCount; i += 1) {
        const z = rng.weighted(zones, (x) => hazardSetup(x.id).weight);
        drafts.push({ minute: rng.int(open, close - 10), report: { type: 'hazard', zoneId: z.id, kind: pickKey(rng, hazardSetup(z.id).kinds) } });
      }
      for (let i = 0; i < priceCount; i += 1) {
        const p = rng.pick(products);
        drafts.push({
          minute: rng.int(open, close - 60),
          report: { type: 'price', zoneId: p.zoneId, productId: p.id, issue: pickKey(rng, { missing: 0.4, wrong_price: 0.4, wrong_product: 0.2 }) },
        });
      }
      // A few repeat reports of something already reported (someone else spots it too).
      drafts.sort((x, y) => x.minute - y.minute);
      drafts = drafts.map((draft, i) => {
        if (draft.report.type !== 'gap' || draft.onHand === 0 || i === 0 || !rng.chance(0.08)) return draft;
        const sources = drafts.slice(0, i).filter((d) => d.report.type !== 'damaged');
        if (sources.length === 0) return draft;
        const src = rng.pick(sources);
        const window = settings.duplicateWindowMinutes[/** @type {'gap'} */ (src.report.type)];
        const minute = src.minute + rng.int(3, Math.min(25, window - 5));
        if (minute >= close - 5) return draft;
        return { minute, report: { ...src.report }, onHand: src.onHand };
      });
      drafts.sort((x, y) => x.minute - y.minute);
    }

    // 5. Triage in order, then resolve.
    for (const draft of drafts) {
      const createdAt = at(draft.minute);
      const t = createdAt.getTime();
      if (t > nowMs) continue;
      active = active.filter((a) => a.resolvedAt > t);
      const openReports = active.map((a) => {
        const status = statusAt(a, t);
        return {
          id: a.report.id,
          type: a.report.type,
          zoneId: a.report.zoneId,
          productId: a.report.productId,
          createdAt: a.report.createdAt,
          assigneeId: a.report.assigneeId,
          status,
          expectedDeliveryAt: status === 'waiting' ? new Date(a.expectedDeliveryAt).toISOString() : undefined,
        };
      });
      reportSeq += 1;
      const id = `R-${String(reportSeq).padStart(4, '0')}`;
      const on = onShiftAt(createdAt);
      const input = { id, ...draft.report, createdAt: createdAt.toISOString() };
      const batches =
        draft.report.type === 'gap'
          ? draft.onHand > 0
            ? [{ batchId: 'on-hand', productId: draft.report.productId, qty: draft.onHand, receivedAt: deliveryAt.toISOString() }]
            : []
          : undefined;
      const result = triage(input, { products, zones, staff, shifts, openReports, batches, now: createdAt, store });
      const report = {
        ...input,
        reportedBy: on.length > 0 ? rng.pick(on).member.id : null,
        priority: result.priority,
        slaMinutes: result.slaMinutes,
        dueAt: result.dueAt,
        assigneeId: result.assignee ? result.assignee.staffId : null,
        duplicateOf: result.duplicateOf,
        relatedIds: result.relatedIds,
        atRiskCents: result.atRiskCents,
        status: 'open',
      };
      const outOfStock = report.type === 'gap' && /** @type {any} */ (result.recommendation).action === 'out_until_delivery';
      let resolvedAt;
      let refacedAt = null;
      let expectedDeliveryAt = null;
      if (report.duplicateOf) {
        resolvedAt = t + rng.int(2, 15) * MS_PER_MINUTE;
      } else if (outOfStock) {
        refacedAt = t + Math.round(report.slaMinutes * rng.float(0.2, 0.9)) * MS_PER_MINUTE;
        expectedDeliveryAt = toDate(/** @type {any} */ (result.recommendation).nextDeliveryAt).getTime();
        resolvedAt = expectedDeliveryAt + rng.int(20, 75) * MS_PER_MINUTE;
      } else {
        const factor = rng.chance(WITHIN_SLA) ? rng.float(0.25, 1) : rng.float(1.05, 2.2);
        resolvedAt = t + Math.max(1, Math.round(report.slaMinutes * factor)) * MS_PER_MINUTE;
      }
      const by = report.assigneeId;
      if (resolvedAt <= nowMs) {
        const doneAt = new Date(resolvedAt);
        const resolvedBy = (outOfStock ? whoAt(doneAt, report.zoneId) : by) ?? whoAt(doneAt, report.zoneId);
        if (report.type === 'gap') {
          if (outOfStock) Object.assign(report, resolveGap({ report, outcome: 'out_until_delivery', at: new Date(/** @type {number} */ (refacedAt)), by: by ?? resolvedBy, product: products.find((p) => p.id === report.productId), store }));
          Object.assign(report, resolveGap({ report, outcome: 'restock', at: doneAt, by: resolvedBy, store }));
        } else {
          Object.assign(report, { status: 'done', resolvedAt: doneAt.toISOString(), resolvedBy });
        }
        if (report.duplicateOf) report.resolution = 'duplicate';
        if (report.type === 'damaged' && !report.duplicateOf) {
          const p = /** @type {Product} */ (products.find((x) => x.id === report.productId));
          const rec = recommendDisposition({ product: p, qty: report.qty, grade: report.grade, store });
          let option = optionFromKey(rec.key);
          if (report.grade !== 'C' && rng.chance(0.15)) {
            const others = rec.alternatives.filter((a) => a.key !== rec.key);
            if (others.length > 0) option = optionFromKey(rng.pick(others).key);
          }
          // Not yet confirmed if the next lead only comes on after now.
          const confirmed = leadConfirmation(doneAt);
          if (confirmed.at.getTime() <= nowMs) {
            const entry = decideDamaged({ id: '', report, product: p, option, decidedBy: confirmed.by, decidedAt: confirmed.at, store });
            ledger.push(entry);
            ledgerReport.set(entry, report);
          }
        }
      } else if (refacedAt !== null && refacedAt <= nowMs) {
        Object.assign(report, resolveGap({ report, outcome: 'out_until_delivery', at: new Date(refacedAt), by: by ?? whoAt(new Date(refacedAt), report.zoneId), product: products.find((p) => p.id === report.productId), store }));
      }
      reports.push(report);
      active.push({ report, resolvedAt, refacedAt, expectedDeliveryAt });
      // A real (not duplicate) damage report takes the stock off the shelf.
      if (report.type === 'damaged' && !report.duplicateOf) {
        consume(/** @type {Product} */ (products.find((x) => x.id === report.productId)), report.qty, createdAt);
      }
    }

    // 6. Sales for the day (up to now for today).
    const closeAt = at(close);
    const span = closeAt.getTime() - openAt.getTime();
    const fraction = Math.min(1, Math.max(0, (Math.min(nowMs, closeAt.getTime()) - openAt.getTime()) / span));
    if (fraction > 0) {
      const saleAt = new Date(Math.min(nowMs, closeAt.getTime()));
      for (const p of products) {
        const want = roundQty(p, demand.get(p.id) * fraction);
        if (!(want > 0)) continue;
        // Rotation puts the oldest stock in front, but shoppers still dig for
        // the freshest: about a third of sales come off the newest batch.
        const sold = Math.min(want, sellable(p, saleAt));
        const fromNewest = roundQty(p, sold * SHOPPERS_PICK_NEWEST);
        consume(p, fromNewest, saleAt, true);
        consume(p, roundQty(p, sold - fromNewest), saleAt);
      }
    }
    for (const [id, list] of stock) stock.set(id, list.filter((b) => b.qty > 0));
  }

  ledger.sort((a, b) => toDate(a.decidedAt).getTime() - toDate(b.decidedAt).getTime());
  ledger.forEach((entry, i) => {
    entry.id = `L-${String(i + 1).padStart(5, '0')}`;
    const report = ledgerReport.get(entry);
    if (report) report.ledgerId = entry.id;
  });
  const batches = [...stock.values()]
    .flat()
    .filter((b) => b.qty > 0 && toDate(b.receivedAt).getTime() <= nowMs)
    .sort((a, b) => toDate(a.receivedAt).getTime() - toDate(b.receivedAt).getTime() || (a.batchId < b.batchId ? -1 : 1))
    .map((b) => ({ batchId: b.batchId, productId: b.productId, qty: b.qty, receivedAt: b.receivedAt }));

  return { store, zones, products, staff, shifts, batches, reports, ledger };
}
