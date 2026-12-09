/**
 * One-call demo store: a fictional produce department with zones, catalog,
 * roster, stock on hand and 30 days of history.
 *
 * The history is simulated rather than sprinkled: every morning a delivery
 * tops stock up (whole cases, with the odd over- or short-delivery), the
 * markdown walk runs today's list from expiry.js, damage and gaps are reported
 * through triage.js, and the lead's decisions go through disposition.js. So the
 * patterns come from the rules themselves: fragile, short-life lines on the
 * multideck and in the berry chiller lose the most; potatoes, onions, apples
 * and citrus lose little.
 *
 * Same seed and same `now` always give exactly the same data. Only the PRNG
 * below is used for randomness; no Math.random, no Date.now.
 */

import { decideDamaged, optionFromKey, recommendDisposition, resolveGap } from './disposition.js';
import { actOnMarkdownItem, daysRemaining, markdownList } from './expiry.js';
import { nextShiftStart, onShift } from './roster.js';
import { getSettings, storeTimeZone } from './store.js';
import {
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
import { chooseAssignee, triage } from './triage.js';

/**
 * @typedef {import('./catalog.js').Product} Product
 * @typedef {import('./expiry.js').Batch} Batch
 */

export const DEFAULT_SEED = 11;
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
/** Local minute before which nobody resolves anything (night fill aside). */
const NIGHT_END = 5 * 60;
/** Minutes after close the late shift keeps working. */
const CLOSING_MINUTES = 30;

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
  zone('z-leafy', 'Multideck: Leafy Greens & Salad Veg', 'floor', [2, 4, 12, 30], 'Open multideck chiller: lettuce, spinach, Asian greens, broccoli, celery, cucumbers, capsicum, carrots'),
  zone('z-herbs', 'Multideck: Herbs & Salad Leaves', 'floor', [2, 36, 12, 20], 'Open multideck chiller: coriander, parsley, spring onions, loose salad leaves'),
  zone('z-prepacked', 'Multideck: Pre-packed & Cut Fruit', 'floor', [2, 58, 12, 16], 'Open multideck chiller: bagged salad, baby spinach, cut watermelon'),
  zone('z-tomato', 'Tomatoes & Avocados', 'floor', [20, 6, 16, 16], 'Ambient display table: tomatoes, avocados, basil'),
  zone('z-berries', 'Chilled Berries & Cherries', 'floor', [20, 30, 16, 16], 'Punnet chiller: berries, cherries, lychees'),
  zone('z-citrus', 'Citrus & Kiwifruit', 'floor', [42, 6, 16, 16], 'Oranges, lemons, kiwifruit'),
  zone('z-tropical', 'Bananas & Tropical', 'floor', [42, 30, 16, 16], 'Bananas, mangoes'),
  zone('z-apples', 'Apples & Pears', 'floor', [64, 6, 14, 40], 'Fruit run, apple and pear side'),
  zone('z-ground', 'Potatoes, Onions & Pumpkin', 'floor', [82, 6, 14, 40], 'Fruit run, dry bulk side: potatoes, sweet potatoes, onions, pumpkin'),
  zone('z-entrance', 'Seasonal Entrance Table', 'floor', [40, 78, 20, 14], 'Summer stone fruit by the entrance: peaches, nectarines'),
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
  // Multideck: leafy greens and salad veg
  product('iceberg', 'Iceberg Lettuce', 'each', 180, 290, 5, 3, 'z-leafy', 12, { avgUnitKg: 0.6, early: true, valueBag: false }),
  product('cos', 'Cos Lettuce', 'each', 185, 300, 4, 2.5, 'z-leafy', 12, { avgUnitKg: 0.4, early: true, valueBag: false }),
  product('spinach', 'English Spinach', 'bunch', 215, 350, 3, 2, 'z-leafy', 12, { avgUnitKg: 0.25, early: true }),
  product('bok-choy', 'Baby Bok Choy', 'bunch', 185, 300, 4, 2, 'z-leafy', 12, { avgUnitKg: 0.25, early: true }),
  product('broccoli', 'Broccoli', 'kg', 435, 690, 5, 3, 'z-leafy', 5),
  product('celery', 'Celery', 'each', 245, 390, 7, 1.5, 'z-leafy', 10, { avgUnitKg: 0.9, valueBag: false }),
  product('cucumber', 'Lebanese Cucumbers', 'kg', 320, 490, 6, 2.5, 'z-leafy', 5),
  product('capsicum', 'Red Capsicum', 'kg', 645, 990, 7, 1.8, 'z-leafy', 5),
  product('carrot', 'Carrots', 'kg', 180, 250, 14, 4, 'z-leafy', 10, { juicing: true }),
  // Multideck: herbs and salad leaves
  product('coriander', 'Coriander', 'bunch', 205, 330, 3, 2, 'z-herbs', 10, { avgUnitKg: 0.1, early: true }),
  product('parsley', 'Flat-leaf Parsley', 'bunch', 205, 330, 4, 1.5, 'z-herbs', 10, { avgUnitKg: 0.1, early: true }),
  product('spring-onion', 'Spring Onions', 'bunch', 125, 200, 5, 2, 'z-herbs', 12, { avgUnitKg: 0.15, early: true }),
  product('salad-leaves', 'Mixed Salad Leaves', 'kg', 1085, 1750, 3, 0.2, 'z-herbs', 1, { early: true, valueBag: false }),
  // Multideck: pre-packed and cut fruit
  product('salad-bag', 'Salad Mix 200 g', 'bag', 215, 350, 5, 4.5, 'z-prepacked', 10, { avgUnitKg: 0.2, early: true }),
  product('spinach-bag', 'Baby Spinach 120 g', 'bag', 185, 300, 5, 4, 'z-prepacked', 10, { avgUnitKg: 0.12, early: true }),
  product('watermelon', 'Seedless Watermelon Quarter', 'each', 320, 500, 3, 4.5, 'z-prepacked', 8, { avgUnitKg: 2, early: true, valueBag: false }),
  // Tomatoes and avocados (ambient)
  product('truss-tomato', 'Truss Tomatoes', 'kg', 645, 990, 6, 2.5, 'z-tomato', 6),
  product('cherry-tomato', 'Cherry Tomatoes 250 g', 'punnet', 228, 350, 6, 2.5, 'z-tomato', 10, { avgUnitKg: 0.25 }),
  product('roma-tomato', 'Roma Tomatoes', 'kg', 560, 850, 6, 2, 'z-tomato', 5),
  product('avocado', 'Hass Avocados', 'each', 165, 250, 4, 10, 'z-tomato', 20, { avgUnitKg: 0.2, early: true }),
  product('basil', 'Basil', 'bunch', 215, 350, 3, 1.2, 'z-tomato', 10, { avgUnitKg: 0.08, early: true }),
  // Citrus and kiwifruit
  product('orange', 'Valencia Oranges', 'kg', 255, 390, 14, 4, 'z-citrus', 15, { juicing: true }),
  product('lemon', 'Lemons', 'each', 65, 100, 14, 5, 'z-citrus', 40, { avgUnitKg: 0.13 }),
  product('kiwifruit', 'Green Kiwifruit', 'each', 78, 120, 10, 3, 'z-citrus', 30, { avgUnitKg: 0.11 }),
  // Apples and pears
  product('gala', 'Royal Gala Apples', 'kg', 460, 690, 14, 3.5, 'z-apples', 12, { juicing: true }),
  product('cripps-pink', 'Cripps Pink Apples', 'kg', 520, 790, 14, 2.5, 'z-apples', 12, { juicing: true }),
  product('granny-smith', 'Granny Smith Apples', 'kg', 460, 690, 21, 1.5, 'z-apples', 12, { juicing: true }),
  product('packham', 'Packham Pears', 'kg', 325, 490, 10, 2.5, 'z-apples', 12),
  // Chilled berries and cherries
  product('strawberry', 'Strawberries 250 g', 'punnet', 248, 400, 4, 8, 'z-berries', 12, { avgUnitKg: 0.25, early: true }),
  product('blueberry', 'Blueberries 125 g', 'punnet', 240, 390, 5, 5, 'z-berries', 12, { avgUnitKg: 0.125, early: true }),
  product('raspberry', 'Raspberries 125 g', 'punnet', 280, 450, 3, 1.5, 'z-berries', 12, { avgUnitKg: 0.125, early: true }),
  product('cherry', 'Cherries', 'kg', 1360, 2190, 5, 2, 'z-berries', 5, { early: true, valueBag: false }),
  product('lychee', 'Lychees', 'kg', 1600, 2590, 5, 0.3, 'z-berries', 2, { early: true, valueBag: false }),
  // Bananas and tropical
  product('banana', 'Cavendish Bananas', 'kg', 280, 390, 5, 15, 'z-tropical', 13, { early: true }),
  product('mango', 'Kensington Pride Mangoes', 'each', 195, 300, 4, 6, 'z-tropical', 16, { avgUnitKg: 0.45, early: true }),
  // Dry bulk: potatoes, onions, pumpkin
  product('potato', 'Washed Potatoes', 'kg', 250, 350, 14, 7.5, 'z-ground', 10),
  product('brown-onion', 'Brown Onions', 'kg', 300, 420, 30, 4, 'z-ground', 10),
  product('red-onion', 'Red Onions', 'kg', 320, 450, 21, 1.5, 'z-ground', 10),
  product('sweet-potato', 'Sweet Potatoes', 'kg', 350, 490, 14, 2.5, 'z-ground', 10),
  product('pumpkin', 'Butternut Pumpkin', 'kg', 250, 350, 21, 2, 'z-ground', 10, { valueBag: false }),
  // Seasonal entrance table: summer stone fruit
  product('peach', 'Yellow Peaches', 'kg', 385, 590, 4, 2.5, 'z-entrance', 5, { early: true }),
  product('nectarine', 'Yellow Nectarines', 'kg', 385, 590, 4, 2, 'z-entrance', 5, { early: true }),
];

/** Units in a delivery case of a demo product, or undefined. @param {string} productId */
export const caseQtyOf = (productId) => CATALOG.find((c) => c.product.id === productId)?.caseQty;

const STAFF = [
  { id: 'S01', name: 'Priya Nair', role: 'lead', zoneIds: ['z-entrance', 'z-markdown'] },
  { id: 'S02', name: 'Tom Reilly', role: 'lead', zoneIds: ['z-entrance', 'z-markdown'] },
  { id: 'S03', name: 'Mia Lawson', role: 'team', zoneIds: ['z-leafy', 'z-herbs', 'z-prepacked', 'z-tomato'] },
  { id: 'S04', name: 'Josh Kowalski', role: 'team', zoneIds: ['z-leafy', 'z-herbs', 'z-prepacked', 'z-ground'] },
  { id: 'S05', name: 'Aisha Rahman', role: 'team', zoneIds: ['z-berries', 'z-tropical', 'z-tomato', 'z-apples', 'z-citrus'] },
  { id: 'S06', name: "Liam O'Connor", role: 'team', zoneIds: ['z-apples', 'z-citrus', 'z-ground', 'z-berries', 'z-tropical'] },
  { id: 'S07', name: 'Sofia Rossi', role: 'lead', zoneIds: ['z-entrance', 'z-markdown'] },
  { id: 'S08', name: 'Ben Tran', role: 'team', zoneIds: ['z-ground', 'z-apples', 'z-citrus', 'z-tropical', 'z-entrance'] },
  { id: 'S09', name: 'Ella Nguyen', role: 'team', zoneIds: ['z-leafy', 'z-herbs', 'z-prepacked', 'z-tomato'] },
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
  ['S09', [6], '06:00', '14:30'], // Saturday casual, so the multidecks are covered on the busiest morning
  ['S03', [6], '14:00', '21:30'],
  ['S07', [6], '14:00', '21:30'],
  ['S04', [0], '07:00', '15:30'],
  ['S07', [0], '07:00', '15:30'],
  ['S06', [0], '15:00', '20:30'],
  ['S08', [0, 1, 2, 3, 4, 5], '22:00', '04:00'], // night fill, Sunday to Friday nights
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
/** Most one damage report covers, short of a dropped case: a box corner or part of a display. */
const damageCap = (p) => (p.unit === 'kg' ? 6 : 12);

/** Damage weight: busier, fragile, short-life lines get damaged more. */
const damageWeight = (p) => Math.sqrt(p.hourlyUnits) * (p.markdownEarly ? 2.5 : 1) * Math.sqrt(10 / p.shelfLifeDays);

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

const MAX_EXTRA_CASES = 8;

/**
 * The demo moment needs a slow seller on the markdown list, and left to chance
 * it shows up about one morning in seven. When there is none, the supplier
 * over-sent one line: 2-8 extra cases go on its newest batch, on the line that
 * needs the fewest to become a slow seller (first in the catalog on a tie).
 * Before the 06:00 delivery the newest batch is a day old, so overnight it can
 * take 5-7 cases. Only the excess is marked down, so the row reads "8 bunches
 * Basil (of 59 bunches)". No random numbers are drawn, so the history is the
 * same with or without it.
 * @param {{stock: Map<string, Batch[]>, products: Product[], caseQty: Map<string, number>, now: Date, store: any}} args
 */
function overSendForDemo({ stock, products, caseQty, now, store }) {
  const at = now.getTime();
  /** @param {Batch[]} list */
  const current = (list) => list.filter((b) => b.qty > 0 && toDate(b.receivedAt).getTime() <= at);
  const slow = (batches) => markdownList({ batches, products, now, store }).some((i) => i.reason === 'slow_seller');
  if (slow([...stock.values()].flatMap(current))) return;
  /** @type {{product: Product, batch: Batch, cases: number}|null} */
  let best = null;
  for (const p of products) {
    const list = current(/** @type {Batch[]} */ (stock.get(p.id)));
    if (list.length === 0) continue;
    const newest = list.reduce((a, b) => (toDate(b.receivedAt).getTime() >= toDate(a.receivedAt).getTime() ? b : a));
    const size = /** @type {number} */ (caseQty.get(p.id));
    for (let cases = 2; cases <= MAX_EXTRA_CASES && (!best || cases < best.cases); cases += 1) {
      if (slow(list.map((b) => (b === newest ? { ...b, qty: b.qty + cases * size } : b)))) {
        best = { product: p, batch: newest, cases };
        break;
      }
    }
  }
  if (best) best.batch.qty = roundQty(best.product, best.batch.qty + best.cases * /** @type {number} */ (caseQty.get(best.product.id)));
}

/**
 * Build the demo store.
 * `liveSamples` are the reports the app adds on top as live work, and the
 * ones the README asks people to try (type, zone, product). The history
 * leaves those alone for long enough before `now` that none is a repeat of a
 * history report: "Dump the blueberries" finds the sample first, and a first
 * report of strawberries is a new report.
 * @param {{seed?: number, now: Date|string|number, liveSamples?: {type: string, zoneId: string, productId?: string}[]}} args `now` is required: history runs up to it
 */
export function createDemoStore({ seed = DEFAULT_SEED, now, liveSamples = [] } = /** @type {any} */ ({})) {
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
  // Longest a sample is placed before now (samples.js), plus a margin.
  const SAMPLE_LEAD_MINUTES = 120;
  /** @param {any} report @param {number} t */
  const clashesWithSample = (report, t) =>
    liveSamples.some(
      (sample) =>
        sample.type === report.type &&
        sample.zoneId === report.zoneId &&
        (sample.type === 'hazard' || sample.productId === report.productId) &&
        // A gap waiting for the delivery catches repeats for up to a day.
        nowMs - t <= ((sample.type === 'gap' ? 24 * 60 : settings.duplicateWindowMinutes[/** @type {'damaged'} */ (sample.type)]) + SAMPLE_LEAD_MINUTES) * MS_PER_MINUTE,
    );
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
   * shift, a little after they come on; the stock is set aside until then.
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
    return { by: next.by, at: new Date(next.at.getTime() + rng.int(5, 30) * MS_PER_MINUTE) };
  };
  const whoAt = (at, zoneId) =>
    chooseAssignee({ zoneId, zones, staff, shifts, openReports: [], now: at, store }).assignee?.staffId ?? null;
  const statusAt = (a, t) => (a.resolvedAt <= t ? 'done' : a.refacedAt !== null && a.refacedAt <= t ? 'waiting' : 'open');
  const onShiftId = (ms, id) => id !== null && onShiftAt(new Date(ms)).some((e) => e.member.id === id);
  /** Closing time (local minutes) of a day. */
  const closeOn = (dayKey) =>
    parseHHMM(/** @type {any} */ (settings.tradingHours.find((w) => w.days.includes(weekdayOfDayNumber(dayNumber(dayKey))))).end);
  /** `ms` if someone is on shift then, else when the next shift starts. */
  const firstCoveredAt = (ms) =>
    onShiftAt(new Date(ms)).length > 0 ? ms : /** @type {Date} */ (nextShiftStart({ staff, shifts, now: new Date(ms), timeZone: tz })).getTime();
  /**
   * When work planned for `ms` actually happens: between 05:00 and half an
   * hour after close with someone on shift; otherwise a little after the
   * next shift comes on.
   */
  const workTime = (ms) => {
    const p = localParts(ms, tz);
    const close = closeOn(p.dateKey);
    if (p.minutes >= NIGHT_END && p.minutes < close + CLOSING_MINUTES && onShiftAt(new Date(ms)).length > 0) return ms;
    let from = ms;
    if (p.minutes < NIGHT_END) from = localToUtc(p.dateKey, NIGHT_END, tz).getTime();
    else if (p.minutes >= close + CLOSING_MINUTES) from = localToUtc(addDaysToKey(p.dateKey, 1), NIGHT_END, tz).getTime();
    return firstCoveredAt(from) + rng.int(5, 30) * MS_PER_MINUTE;
  };
  /** Who did the work at `ms`: `preferred` if on shift then, else whoever triage would pick. */
  const resolverAt = (ms, zoneId, preferred) => (onShiftId(ms, preferred) ? preferred : whoAt(new Date(ms), zoneId));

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
      // Short-life lines carry nothing over, so they are ordered tighter.
      const cover = p.shelfLifeDays >= 10 ? rng.float(1.5, 2) : p.shelfLifeDays <= 3 ? rng.float(1.05, 1.3) : rng.float(1.25, 1.6);
      const target = expected * cover;
      // Stock the walk will mark down today does not count towards the order.
      const need = target - sellable(p, deliveryAt, p.markdownEarly ? 3 : 2);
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
        // A slow seller's markdown can be part of a batch; the rest stays on the shelf.
        const acted = actOnMarkdownItem({ item, product: p, id: '', decidedBy: confirmed.by, decidedAt: confirmed.at, store });
        if (record && confirmed.at.getTime() <= nowMs) ledger.push(acted.ledgerEntry);
        batch.qty = acted.left;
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
    /** @type {{minute: number, report: any, onHand?: number, copyOf?: any, reportedBy?: string|null}[]} */
    let drafts = [];
    if (record) {
      const target = weekday === 1 ? rng.int(22, 30) : weekday === 6 ? rng.int(18, 28) : rng.int(15, 26);
      const damagedTarget = weekday === 1 ? rng.int(10, 13) : rng.int(4, 7);
      const hazardCount = rng.int(0, 2);
      const priceCount = rng.int(1, 3);
      const span = close - open;
      /** @type {Map<string, {minute: number, qty: number}[]>} damage taken off the shelf, in time order */
      const damage = new Map(products.map((p) => [p.id, []]));
      /** On the shelf at `minute`: today's stock less steady sales and earlier damage. */
      const onHandAt = (p, minute) => {
        let q = avail.get(p.id) - (demand.get(p.id) * (minute - open)) / span;
        for (const e of /** @type {any[]} */ (damage.get(p.id))) if (e.minute <= minute) q -= e.qty;
        return Math.max(0, q);
      };
      /** Minute the shelf runs empty, or null if it lasts to close. */
      const soldOutAt = (p) => {
        const rate = demand.get(p.id) / span;
        if (!(rate > 0)) return null;
        let left = avail.get(p.id);
        let from = open;
        for (const e of /** @type {any[]} */ (damage.get(p.id))) {
          if (from + left / rate <= e.minute) break;
          left -= rate * (e.minute - from) + e.qty;
          from = e.minute;
          if (left <= 0) return from;
        }
        const at = from + left / rate;
        return at < close ? Math.floor(at) : null;
      };
      // Damage: Mondays (after the weekend delivery) see the most. Taken in
      // time order, so it comes out of what is still on the shelf.
      const damageMinutes = [];
      for (let i = 0; i < damagedTarget; i += 1) {
        damageMinutes.push(rng.chance(0.7) ? rng.int(open, Math.min(open + 360, close - 30)) : rng.int(open, close - 30));
      }
      damageMinutes.sort((x, y) => x - y);
      let damaged = 0;
      for (const minute of damageMinutes) {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const p = rng.weighted(products, damageWeight);
          const size = /** @type {number} */ (caseQty.get(p.id));
          // A dropped case now and then; otherwise a share of the day's sales, up to a box corner.
          const want = rng.chance(0.06) ? size * rng.int(1, 2) : Math.min(demand.get(p.id) * rng.float(0.03, 0.12), damageCap(p));
          const qty = roundQty(p, Math.min(want, onHandAt(p, minute) * 0.5));
          if (qty < minUnit(p)) continue;
          // A second damage report on the same line inside the duplicate window
          // would be triaged as a possible duplicate and never take stock off
          // the shelf, so the shelf maths here would count it and the ledger not.
          const taken = /** @type {any[]} */ (damage.get(p.id));
          if (taken.length > 0 && minute - taken[taken.length - 1].minute < settings.duplicateWindowMinutes.damaged) continue;
          taken.push({ minute, qty });
          drafts.push({ minute, report: { type: 'damaged', zoneId: p.zoneId, productId: p.id, qty, grade: pickKey(rng, gradeWeights(p)) } });
          damaged += 1;
          break;
        }
      }
      // Sell-outs: nothing left from today's delivery.
      /** @type {Map<string, number>} */
      const stockout = new Map();
      const soldOut = [];
      for (const p of products) {
        const minute = soldOutAt(p);
        if (minute === null) continue;
        stockout.set(p.id, minute);
        const noticed = minute + rng.int(5, 30);
        if (noticed < close - 15) soldOut.push({ minute: noticed, report: { type: 'gap', zoneId: p.zoneId, productId: p.id, facingsEmpty: rng.int(1, 3) }, onHand: 0 });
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
        const onHand = Math.max(minUnit(p), roundQty(p, onHandAt(p, minute)));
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
        return { minute, report: { ...src.report }, onHand: src.onHand, copyOf: src };
      });
      drafts.sort((x, y) => x.minute - y.minute);
    }

    // 5. Triage in order, then resolve.
    for (const draft of drafts) {
      const createdAt = at(draft.minute);
      const t = createdAt.getTime();
      if (t > nowMs) continue;
      if (clashesWithSample(draft.report, t)) continue;
      const on = onShiftAt(createdAt);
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
      const input = { id, ...draft.report, createdAt: createdAt.toISOString() };
      const batches =
        draft.report.type === 'gap'
          ? draft.onHand > 0
            ? [{ batchId: 'on-hand', productId: draft.report.productId, qty: draft.onHand, receivedAt: deliveryAt.toISOString() }]
            : []
          : undefined;
      const result = triage(input, { products, zones, staff, shifts, openReports, batches, now: createdAt, store });
      // A repeat whose original was already fixed would be a new gap that never happened.
      if (draft.copyOf && !result.duplicateOf) {
        reportSeq -= 1;
        continue;
      }
      // A repeat report comes from someone other than whoever reported it
      // first; with nobody else on shift it is not made at all.
      const first = new Set([draft.copyOf?.reportedBy, active.find((a) => a.report.id === result.duplicateOf)?.report.reportedBy].filter(Boolean));
      const reporters = on.filter((e) => !first.has(e.member.id));
      if (first.size > 0 && reporters.length === 0) {
        reportSeq -= 1;
        continue;
      }
      const report = {
        ...input,
        reportedBy: reporters.length > 0 ? rng.pick(reporters).member.id : null,
        priority: result.priority,
        slaMinutes: result.slaMinutes,
        dueAt: result.dueAt,
        assigneeId: result.assignee ? result.assignee.staffId : null,
        duplicateOf: result.duplicateOf,
        relatedIds: result.relatedIds,
        atRiskCents: result.atRiskCents,
        status: 'open',
      };
      draft.reportedBy = report.reportedBy;
      const prod = /** @type {Product} */ (products.find((x) => x.id === report.productId));
      const outOfStock = report.type === 'gap' && !report.duplicateOf && /** @type {any} */ (result.recommendation).action === 'out_until_delivery';
      const by = report.assigneeId;
      const zoneId = report.zoneId;
      let resolvedAt;
      let refacedAt = null;
      let expectedDeliveryAt = null;
      if (report.duplicateOf) {
        resolvedAt = workTime(t + rng.int(2, 15) * MS_PER_MINUTE);
      } else if (outOfStock) {
        const faced = workTime(t + Math.round(report.slaMinutes * rng.float(0.2, 0.9)) * MS_PER_MINUTE);
        expectedDeliveryAt = toDate(/** @type {any} */ (result.recommendation).nextDeliveryAt).getTime();
        resolvedAt = firstCoveredAt(expectedDeliveryAt) + rng.int(20, 75) * MS_PER_MINUTE;
        refacedAt = faced < expectedDeliveryAt ? faced : null;
      } else {
        const factor = rng.chance(WITHIN_SLA) ? rng.float(0.25, 1) : rng.float(1.05, 2.2);
        resolvedAt = workTime(t + Math.max(1, Math.round(report.slaMinutes * factor)) * MS_PER_MINUTE);
      }
      // Damaged stock is only done once a lead has confirmed what happens to it.
      const confirmed = report.type === 'damaged' && !report.duplicateOf ? leadConfirmation(new Date(resolvedAt)) : null;
      if (confirmed) resolvedAt = confirmed.at.getTime();
      if (refacedAt !== null && refacedAt <= nowMs) {
        Object.assign(report, resolveGap({ report, outcome: 'out_until_delivery', at: new Date(refacedAt), by: resolverAt(refacedAt, zoneId, by), product: prod, store }));
      }
      if (resolvedAt <= nowMs) {
        const doneAt = new Date(resolvedAt);
        if (report.duplicateOf) {
          Object.assign(report, { status: 'done', resolvedAt: doneAt.toISOString(), resolvedBy: resolverAt(resolvedAt, zoneId, by), resolution: 'duplicate' });
        } else if (report.type === 'gap') {
          Object.assign(report, resolveGap({ report, outcome: 'restock', at: doneAt, by: resolverAt(resolvedAt, zoneId, outOfStock ? null : by), store }));
        } else if (confirmed) {
          Object.assign(report, { status: 'done', resolvedAt: doneAt.toISOString(), resolvedBy: onShiftId(resolvedAt, by) ? by : confirmed.by });
          const rec = recommendDisposition({ product: prod, qty: report.qty, grade: report.grade, store });
          let option = optionFromKey(rec.key);
          if (report.grade !== 'C' && rng.chance(0.15)) {
            const others = rec.alternatives.filter((a) => a.key !== rec.key);
            if (others.length > 0) option = optionFromKey(rng.pick(others).key);
          }
          const entry = decideDamaged({ id: '', report, product: prod, option, decidedBy: confirmed.by, decidedAt: confirmed.at, store });
          ledger.push(entry);
          ledgerReport.set(entry, report);
        } else {
          Object.assign(report, { status: 'done', resolvedAt: doneAt.toISOString(), resolvedBy: resolverAt(resolvedAt, zoneId, by) });
        }
      }
      reports.push(report);
      active.push({ report, resolvedAt, refacedAt, expectedDeliveryAt });
      // A real (not duplicate) damage report takes the stock off the shelf.
      if (report.type === 'damaged' && !report.duplicateOf) consume(prod, report.qty, createdAt);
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

  overSendForDemo({ stock, products, caseQty, now: nowDate, store });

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
