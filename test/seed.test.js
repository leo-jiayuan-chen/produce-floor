import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SEED, DEMO_NOW, HISTORY_DAYS, caseQtyOf, createDemoStore, mulberry32 } from '../src/domain/seed.js';
import { validateCatalog } from '../src/domain/catalog.js';
import { MIN_STICKER_KG } from '../src/domain/disposition.js';
import { markdownList } from '../src/domain/expiry.js';
import { onShift, validateRoster } from '../src/domain/roster.js';
import { getSettings, tradingMinutesBetween } from '../src/domain/store.js';
import { dateKeyFromDayNumber, localDayNumber, localParts, localToUtc, parseHHMM } from '../src/domain/time.js';
import { activePeakWindow, REPORT_TYPES } from '../src/domain/triage.js';
import { validateZones } from '../src/domain/zones.js';

const demo = createDemoStore({ now: DEMO_NOW });
const nowMs = Date.parse(DEMO_NOW);
const tz = demo.store.timeZone;
const today = localDayNumber(DEMO_NOW, tz);
const dayStart = (dayNumber) => localToUtc(dateKeyFromDayNumber(dayNumber), 0, tz).getTime();
const FRAGILE_ZONES = ['z-leafy', 'z-herbs', 'z-prepacked', 'z-berries'];
/** Other moments to build the store at: Sunday 19:00 (no lead on), Monday 03:00 and 08:00. */
const OTHER_NOWS = ['2026-11-29T08:00:00.000Z', '2026-11-29T16:00:00.000Z', '2026-11-29T21:00:00.000Z'];
const stores = [demo, ...OTHER_NOWS.map((now) => createDemoStore({ now }))];
const onShiftIds = (d, at) => onShift({ staff: d.staff, shifts: d.shifts, now: at, timeZone: tz }).map((x) => x.member.id);
const closeMinutes = (d, at) => {
  const { weekday } = localParts(at, tz);
  return parseHHMM(getSettings(d.store).tradingHours.find((w) => w.days.includes(weekday)).end);
};
const product = (id) => demo.products.find((p) => p.id === id);
const margin = (p) => (p.sellCents - p.costCents) / p.sellCents;

/** 30 complete days before today. */
function last30Days(d) {
  const start = dayStart(today - 30);
  const end = dayStart(today);
  const ledger = d.ledger.filter((e) => {
    const t = Date.parse(e.decidedAt);
    return t >= start && t < end;
  });
  const shrinkCents = ledger.reduce((s, e) => s + e.shrinkCents, 0);
  // Expected sales at cost over the same trading hours.
  const tradingHours = tradingMinutesBetween(start, end, d.store) / 60;
  const cogsCents = d.products.reduce((s, p) => s + p.hourlyUnits * p.costCents * tradingHours, 0);
  const byZone = {};
  for (const e of ledger) byZone[e.zoneId] = (byZone[e.zoneId] ?? 0) + e.shrinkCents;
  return { ledger, shrinkCents, cogsCents, byZone };
}

// ---------------------------------------------------------------- determinism

test('mulberry32 matches the reference sequence', () => {
  const next = mulberry32(1);
  assert.deepEqual([next(), next(), next()], [0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
});

test('same seed and now give byte-for-byte the same store', () => {
  const again = createDemoStore({ seed: DEFAULT_SEED, now: DEMO_NOW });
  assert.deepEqual(again, demo);
  assert.equal(JSON.stringify(again), JSON.stringify(demo));
  assert.notEqual(JSON.stringify(createDemoStore({ seed: DEFAULT_SEED + 1, now: DEMO_NOW }).reports), JSON.stringify(demo.reports));
});

test('the seed never reads the clock or Math.random', () => {
  const RealDate = globalThis.Date;
  const realRandom = Math.random;
  class NoClockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) throw new Error('new Date() reads the clock');
      super(...args);
    }
    static now() {
      throw new Error('Date.now() reads the clock');
    }
  }
  globalThis.Date = /** @type {any} */ (NoClockDate);
  Math.random = () => {
    throw new Error('Math.random() is not reproducible');
  };
  let built;
  try {
    built = createDemoStore({ now: DEMO_NOW });
  } finally {
    globalThis.Date = RealDate;
    Math.random = realRandom;
  }
  assert.equal(JSON.stringify(built), JSON.stringify(demo));
});

test('createDemoStore needs now and an integer seed', () => {
  assert.throws(() => createDemoStore(/** @type {any} */ ({})), TypeError);
  assert.throws(() => createDemoStore(), TypeError);
  assert.throws(() => createDemoStore({ seed: 1.5, now: DEMO_NOW }), TypeError);
  assert.equal(demo.store.demo.seed, DEFAULT_SEED);
  assert.equal(demo.store.demo.asOf, DEMO_NOW);
});

// ---------------------------------------------------------------- integrity

test('the demo store is fictional', () => {
  assert.equal(demo.store.name, 'Demo Fresh Market');
  const text = JSON.stringify(demo);
  for (const name of ['Woolworths', 'Coles', 'Aldi', 'IGA', 'Harris Farm', 'Costco', 'FoodWorks', 'Drakes', 'Spudshed', 'Foodbank', 'OzHarvest', 'SecondBite', 'Pink Lady', 'Zespri', "Driscoll's"]) {
    assert.doesNotMatch(text, new RegExp(`\\b${name}\\b`, 'i'), name);
  }
});

test('zones, catalog and roster validate; produce only, and no back room', () => {
  assert.deepEqual(validateZones(demo.zones), []);
  assert.deepEqual(validateCatalog(demo.products, demo.zones), []);
  assert.deepEqual(validateRoster(demo.staff, demo.shifts, demo.zones), []);
  assert.equal(demo.zones.filter((z) => z.kind === 'markdown').length, 1);
  assert.doesNotMatch(JSON.stringify(demo.zones), /back ?room|cool ?room|backstock/i);
  assert.ok(demo.products.length >= 30);
  assert.ok(demo.products.some((p) => p.juicing));
});

test('every id resolves', () => {
  const productIds = new Set(demo.products.map((p) => p.id));
  const zoneIds = new Set(demo.zones.map((z) => z.id));
  const staffIds = new Set(demo.staff.map((s) => s.id));
  const leadIds = new Set(demo.staff.filter((s) => s.role === 'lead').map((s) => s.id));
  const reportsById = new Map(demo.reports.map((r) => [r.id, r]));
  const ledgerById = new Map(demo.ledger.map((e) => [e.id, e]));
  assert.equal(reportsById.size, demo.reports.length, 'report ids are unique');
  assert.equal(ledgerById.size, demo.ledger.length, 'ledger ids are unique');
  assert.equal(new Set(demo.batches.map((b) => b.batchId)).size, demo.batches.length, 'batch ids are unique');
  assert.equal(new Set(demo.shifts.map((s) => s.id)).size, demo.shifts.length, 'shift ids are unique');

  for (const r of demo.reports) {
    assert.ok(REPORT_TYPES.includes(r.type), r.id);
    assert.ok(zoneIds.has(r.zoneId), `${r.id} zone`);
    if (r.type !== 'hazard') assert.ok(productIds.has(r.productId), `${r.id} product`);
    for (const key of ['reportedBy', 'assigneeId', 'resolvedBy']) {
      if (r[key] !== null && r[key] !== undefined) assert.ok(staffIds.has(r[key]), `${r.id} ${key}`);
    }
    if (r.duplicateOf) {
      const original = reportsById.get(r.duplicateOf);
      assert.ok(original, `${r.id} duplicateOf`);
      assert.equal(original.type, r.type);
      assert.equal(original.zoneId, r.zoneId);
      assert.ok(original.createdAt <= r.createdAt);
    }
    for (const id of r.relatedIds) assert.ok(reportsById.has(id), `${r.id} related ${id}`);
    if (r.ledgerId) assert.equal(ledgerById.get(r.ledgerId)?.reportId, r.id);
    if (r.type === 'damaged' && r.status === 'done' && !r.duplicateOf) assert.ok(r.ledgerId, `${r.id} has no ledger entry`);
  }
  for (const e of demo.ledger) {
    assert.ok(productIds.has(e.productId), `${e.id} product`);
    assert.ok(zoneIds.has(e.zoneId), `${e.id} zone`);
    assert.ok(leadIds.has(e.decidedBy), `${e.id} decided by a lead`);
    const on = onShift({ staff: demo.staff, shifts: demo.shifts, now: e.decidedAt, timeZone: tz }).map((x) => x.member.id);
    assert.ok(on.includes(e.decidedBy), `${e.id}: ${e.decidedBy} is on shift when confirming`);
    if (e.reportId) {
      const r = reportsById.get(e.reportId);
      assert.equal(r?.ledgerId, e.id);
      assert.equal(e.reason, `damaged_${r?.grade}`);
    } else {
      assert.ok(e.batchId?.endsWith(`-${e.productId}`), `${e.id} batch`);
    }
  }
  for (const b of demo.batches) assert.ok(productIds.has(b.productId), b.batchId);
  for (const s of demo.shifts) assert.ok(staffIds.has(s.staffId), s.id);
});

test('money is always whole cents', () => {
  const walk = (value, path) => {
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`));
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (/Cents$/.test(k) && v !== null) assert.ok(Number.isInteger(v), `${path}.${k} = ${v}`);
        walk(v, `${path}.${k}`);
      }
    }
  };
  walk(demo, 'demo');
  // Recovering more than cost (value bags on cheap lines) is no shrink, not negative shrink.
  for (const e of demo.ledger) assert.equal(e.shrinkCents, Math.max(0, e.costCents - e.recoveredCents), e.id);
});

test('nothing is dated after now', () => {
  for (const r of demo.reports) {
    assert.ok(Date.parse(r.createdAt) <= nowMs, r.id);
    if (r.resolvedAt) assert.ok(Date.parse(r.resolvedAt) <= nowMs, r.id);
  }
  for (const e of demo.ledger) assert.ok(Date.parse(e.decidedAt) <= nowMs, e.id);
  for (const b of demo.batches) {
    assert.ok(Date.parse(b.receivedAt) <= nowMs, b.batchId);
    assert.ok(b.qty > 0, b.batchId);
  }
  assert.ok(demo.reports.every((r) => ['open', 'waiting', 'done'].includes(r.status)));
  assert.ok(Date.parse(demo.reports[0].createdAt) >= dayStart(today - HISTORY_DAYS));
});

test('disposition rules hold across the whole history', () => {
  for (const e of demo.ledger) {
    // Loose stock under MIN_STICKER_KG is too little to sticker and goes in the bin.
    const loose = e.unit === 'kg' && e.qty < MIN_STICKER_KG;
    if (e.reason === 'damaged_C') assert.equal(e.action, 'dump', `${e.id}: grade C must be dumped`);
    if (e.reason === 'damaged_A' || e.reason === 'damaged_B') assert.equal(e.action === 'dump', loose, `${e.id}: A/B are dumped only when too small to sticker`);
    if (e.reason === 'near_expiry' || e.reason === 'slow_seller') assert.equal(e.action, loose ? 'dump' : 'markdown', e.id);
    if (e.reason === 'expired') assert.equal(e.action, 'dump', e.id);
    assert.equal(e.destination, e.action === 'dump' ? 'bin' : 'markdown_area', e.id);
  }
  assert.ok(demo.ledger.some((e) => e.action === 'value_bag'));
});

// ---------------------------------------------------------------- realism

/*
 * 30-day shrink: the ledger records stock written down at cost, net of what
 * markdowns and value bags are expected to recover. For a produce department
 * that is a small single-digit percentage of what it sells at cost, and with
 * about $5,850 a day of sales at cost here that means roughly $1,000-$6,000 a
 * month. Below 0.5% the simulation has stopped generating damage or
 * markdowns; above 6% it is throwing away more than a real department would
 * survive. Seed 11 lands near $3,200 (about 1.8% of cost of goods).
 */
test('30-day shrink is in a sane range', () => {
  for (const d of [demo, createDemoStore({ seed: 1, now: DEMO_NOW }), createDemoStore({ seed: 2, now: DEMO_NOW })]) {
    const { shrinkCents, cogsCents } = last30Days(d);
    const ratio = shrinkCents / cogsCents;
    assert.ok(ratio >= 0.005 && ratio <= 0.06, `seed ${d.store.demo.seed}: shrink is ${(ratio * 100).toFixed(2)}% of cost of goods`);
    assert.ok(shrinkCents >= 100_000 && shrinkCents <= 600_000, `seed ${d.store.demo.seed}: shrink $${shrinkCents / 100}`);
  }
});

test('the chilled multideck and berries carry most of the shrink; dry lines lose a little', () => {
  for (const d of [demo, createDemoStore({ seed: 1, now: DEMO_NOW }), createDemoStore({ seed: 2, now: DEMO_NOW })]) {
    const { shrinkCents, byZone } = last30Days(d);
    const share = (z) => (byZone[z] ?? 0) / shrinkCents;
    const fragile = FRAGILE_ZONES.reduce((s, z) => s + share(z), 0);
    const seed = d.store.demo.seed;
    assert.ok(fragile >= 0.5 && fragile <= 0.8, `seed ${seed}: fragile share ${fragile.toFixed(3)}`);
    const top = Object.keys(byZone).sort((a, b) => byZone[b] - byZone[a])[0];
    assert.ok(FRAGILE_ZONES.includes(top), `seed ${seed}: ${top} has the most shrink`);
    for (const z of ['z-ground', 'z-apples']) assert.ok(share(z) > 0 && share(z) <= 0.05, `seed ${seed}: ${z} share ${share(z).toFixed(3)}`);
    assert.ok(share('z-berries') > share('z-apples') * 10, `seed ${seed}: berries vs apples`);
  }
});

test('Mondays see the most damage (weekend delivery and handling)', () => {
  const perDay = new Map();
  for (const r of demo.reports) {
    const day = localDayNumber(r.createdAt, tz);
    if (r.type === 'damaged' && day < today) perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  const monday = [];
  const others = [];
  for (let day = today - HISTORY_DAYS; day < today; day += 1) {
    ((day + 4) % 7 === 1 ? monday : others).push(perDay.get(day) ?? 0);
  }
  const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  assert.ok(avg(monday) > 1.3 * avg(others), `Monday ${avg(monday)} vs ${avg(others)}`);
});

test('gaps come in faster during the peak windows', () => {
  let peak = 0;
  let offPeak = 0;
  for (const r of demo.reports) {
    if (r.type !== 'gap') continue;
    if (activePeakWindow(r.createdAt, demo.store)) peak += 1;
    else offPeak += 1;
  }
  // Peak windows: 2.5 h on five weekdays and 3 h on Saturday, out of 101 trading hours a week.
  const peakHours = 2.5 * 5 + 3;
  const ratio = peak / peakHours / (offPeak / (101 - peakHours));
  assert.ok(ratio >= 2, `peak gap rate is ${ratio.toFixed(2)}x off-peak`);
});

test('15 to 30 reports on every complete day', () => {
  const perDay = new Map();
  for (const r of demo.reports) {
    const day = localDayNumber(r.createdAt, tz);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  for (let day = today - HISTORY_DAYS; day < today; day += 1) {
    const n = perDay.get(day) ?? 0;
    assert.ok(n >= 15 && n <= 30, `${dateKeyFromDayNumber(day)}: ${n} reports`);
  }
});

test('the demo moment: Saturday peak, and the morning markdown list is waiting', () => {
  assert.deepEqual(activePeakWindow(DEMO_NOW, demo.store), { days: [6], start: '09:00', end: '12:00' });
  const list = markdownList({ batches: demo.batches, products: demo.products, now: DEMO_NOW, store: demo.store });
  assert.ok(list.length >= 5, `${list.length} items`);
  assert.ok(list.some((i) => i.reason === 'slow_seller'), 'the default seed shows a slow seller');
  assert.ok(demo.batches.some((b) => Date.parse(b.receivedAt) >= dayStart(today)), "today's delivery is in");
});

test('a slow seller is marked down in part: the rest of its batch stays on the shelf', () => {
  // Slow sellers are rare in a month of history, so look across the four set-ups together.
  const slow = stores.flatMap((d) => d.ledger.filter((e) => e.reason === 'slow_seller').map((e) => ({ d, e })));
  assert.ok(slow.length > 0);
  // The rest shows up again: a later ledger entry for the same batch, or still on hand.
  const later = slow.filter(
    ({ d, e }) => d.batches.some((b) => b.batchId === e.batchId) || d.ledger.some((x) => x !== e && x.batchId === e.batchId && x.decidedAt > e.decidedAt),
  );
  assert.ok(later.length > 0, `none of ${slow.length} slow-seller markdowns left anything on the shelf`);
});

test('on the Saturday peak a team member, not just the lead, covers each multideck', () => {
  const on = onShift({ staff: demo.staff, shifts: demo.shifts, now: DEMO_NOW, timeZone: 'Australia/Sydney' });
  for (const zoneId of ['z-leafy', 'z-herbs', 'z-prepacked']) {
    assert.ok(on.some((e) => e.member.role === 'team' && e.member.zoneIds.includes(zoneId)), `nobody on the team covers ${zoneId}`);
  }
});

test('whatever day the demo is set up, the markdown list has a slow seller', () => {
  // Set-up seeds the store at the real time, so the slow seller cannot depend on the day.
  for (let d = 1; d <= 3; d += 1) {
    const now = new Date(Date.parse(DEMO_NOW) + d * 86400000).toISOString();
    const s = createDemoStore({ now });
    const list = markdownList({ batches: s.batches, products: s.products, now, store: s.store });
    assert.ok(list.some((i) => i.reason === 'slow_seller'), `no slow seller at ${now}`);
  }
});

test('whatever hour the demo is set up, even before the morning delivery, there is a slow seller', () => {
  // Judges in the US and Europe set up in the Sydney night; before 06:00 the newest batch is a day old.
  const day0 = today - 3; // a Wednesday
  const at = (d, h, m = 0) => localToUtc(dateKeyFromDayNumber(day0 + d), h * 60 + m, tz).toISOString();
  const times = [];
  for (let h = 0; h < 24; h += 1) times.push(at(0, h));
  times.push(at(0, 20, 30), at(1, 2), at(1, 5, 30), at(3, 2), at(3, 5, 30), at(4, 23, 30));
  for (const now of times) {
    const s = createDemoStore({ now });
    const list = markdownList({ batches: s.batches, products: s.products, now, store: s.store });
    assert.ok(list.some((i) => i.reason === 'slow_seller'), `no slow seller at ${now}`);
  }
});

// ---------------------------------------------------------------- catalog

test('the catalog prices and ranges like a real department', () => {
  const ids = demo.products.map((p) => p.id);
  assert.ok(!ids.includes('mandarin'), 'no mandarins in a Sydney summer');
  assert.ok(ids.includes('nectarine'));
  for (const p of demo.products) assert.equal(p.sellCents % 10, 0, `${p.id} shelf price ends in 0`);
  let revenue = 0;
  let cost = 0;
  for (const p of demo.products) {
    revenue += p.hourlyUnits * p.sellCents;
    cost += p.hourlyUnits * p.costCents;
  }
  const weighted = 1 - cost / revenue;
  assert.ok(weighted >= 0.34 && weighted <= 0.38, `sales-weighted margin ${(weighted * 100).toFixed(1)}%`);
  for (const id of ['potato', 'brown-onion', 'red-onion', 'sweet-potato', 'pumpkin', 'carrot', 'banana']) {
    assert.ok(margin(product(id)) >= 0.26 && margin(product(id)) <= 0.3, `${id} is a thin-margin staple`);
  }
  for (const id of ['iceberg', 'cos', 'spinach', 'bok-choy', 'coriander', 'parsley', 'salad-leaves', 'strawberry', 'blueberry', 'raspberry']) {
    assert.ok(margin(product(id)) >= 0.36 && margin(product(id)) <= 0.4, `${id} carries a fragile-line margin`);
  }
});

test('fragile lines mark down early, juicing and value bags go to lines that suit them', () => {
  for (const id of ['iceberg', 'cos', 'coriander', 'basil', 'spring-onion', 'strawberry', 'cherry', 'banana', 'avocado', 'mango', 'peach', 'nectarine', 'watermelon']) {
    assert.equal(product(id).markdownEarly, true, `${id} marks down early`);
  }
  for (const id of ['potato', 'brown-onion', 'pumpkin', 'gala', 'orange']) assert.equal(product(id).markdownEarly, false, id);
  for (const id of ['orange', 'gala', 'cripps-pink', 'granny-smith', 'carrot']) assert.equal(product(id).juicing, true, `${id} can be juiced`);
  // Lemons are not juiced in store; spare lemons go in a value bag.
  assert.equal(product('lemon').juicing, undefined, 'lemons are not juiced');
  assert.notEqual(product('lemon').valueBag, false, 'lemons can go in a value bag');
  for (const id of ['iceberg', 'cos', 'celery', 'salad-leaves', 'watermelon', 'cherry', 'lychee', 'pumpkin']) {
    assert.equal(product(id).valueBag, false, `${id} does not go in a value bag`);
  }
});

test('chilled lines sit in chilled zones; tomatoes, basil and stone fruit do not', () => {
  const chilled = new Set(['z-leafy', 'z-herbs', 'z-prepacked', 'z-berries']);
  for (const id of ['watermelon', 'strawberry', 'blueberry', 'raspberry', 'cherry', 'lychee', 'salad-bag', 'cucumber', 'capsicum']) {
    assert.ok(chilled.has(product(id).zoneId), `${id} is chilled`);
  }
  for (const id of ['basil', 'truss-tomato', 'avocado', 'peach', 'nectarine', 'banana']) assert.ok(!chilled.has(product(id).zoneId), `${id} is ambient`);
  assert.notEqual(product('peach').zoneId, product('strawberry').zoneId);
  const hourly = (ids) => ids.reduce((s, id) => s + product(id).hourlyUnits, 0);
  assert.ok(hourly(['gala', 'cripps-pink', 'granny-smith']) >= 7 && hourly(['gala', 'cripps-pink', 'granny-smith']) <= 8, 'apples kg/h');
  assert.ok(product('potato').hourlyUnits >= 7 && product('potato').hourlyUnits <= 8, 'potatoes kg/h');
  assert.ok(product('watermelon').hourlyUnits >= 4 && product('watermelon').hourlyUnits <= 5, 'watermelon quarters/h');
  for (const id of ['salad-bag', 'spinach-bag']) assert.ok(product(id).hourlyUnits >= 4 && product(id).hourlyUnits <= 5, `${id} bags/h`);
});

// ---------------------------------------------------------------- who and when

test('no date in the history comes before it starts', () => {
  for (const d of stores) {
    const start = dayStart(localDayNumber(d.store.demo.asOf, tz) - HISTORY_DAYS);
    for (const r of d.reports) {
      for (const [k, v] of Object.entries(r)) if (/At$/.test(k) && v) assert.ok(Date.parse(v) >= start, `${d.store.demo.asOf} ${r.id}.${k} = ${v}`);
    }
  }
});

test('a duplicate is closed as a duplicate, not worked as a gap, and comes from someone else', () => {
  for (const d of stores) {
    const byId = new Map(d.reports.map((r) => [r.id, r]));
    const dups = d.reports.filter((r) => r.duplicateOf);
    assert.ok(dups.length >= 10, `${dups.length} duplicates`);
    for (const r of dups) {
      assert.equal(r.outcome, undefined, `${r.id} has a gap outcome`);
      assert.equal(r.refacedAt, undefined, `${r.id} was re-faced`);
      if (r.status === 'done') assert.equal(r.resolution, 'duplicate', r.id);
      assert.notEqual(r.reportedBy, byId.get(r.duplicateOf).reportedBy, `${r.id} reported by the same person as ${r.duplicateOf}`);
    }
  }
});

test('every damage report in the history is real stock: none is held back as a duplicate', () => {
  for (const d of stores) {
    const damaged = d.reports.filter((r) => r.type === 'damaged');
    assert.ok(damaged.length > 0);
    for (const r of damaged) assert.ok(!r.duplicateOf, `${r.id} was triaged as a duplicate of ${r.duplicateOf}`);
    // So each finished one has exactly one ledger entry.
    const ledgerFor = new Map(d.ledger.filter((e) => e.reportId).map((e) => [e.reportId, e]));
    for (const r of damaged.filter((x) => x.status === 'done')) assert.ok(ledgerFor.has(r.id), `${r.id} has no ledger entry`);
  }
});

test('work is done by someone on shift, between 05:00 and half an hour after close', () => {
  for (const d of stores) {
    for (const r of d.reports) {
      for (const [at, by] of [['resolvedAt', 'resolvedBy'], ['refacedAt', 'refacedBy']]) {
        if (!r[at]) continue;
        const who = `${d.store.demo.asOf} ${r.id} ${at}`;
        assert.ok(r[by], `${who}: nobody`);
        assert.ok(onShiftIds(d, r[at]).includes(r[by]), `${who}: ${r[by]} is not on shift`);
        const { minutes } = localParts(r[at], tz);
        assert.ok(minutes >= 5 * 60 && minutes < closeMinutes(d, r[at]) + 30, `${who} at ${localParts(r[at], tz).hour}:${localParts(r[at], tz).minute}`);
      }
    }
  }
});

test('damaged stock is done when the lead confirms it, and an overnight wait ends after the next shift starts', () => {
  const deferred = new Set();
  for (const d of stores) {
    const ledgerById = new Map(d.ledger.map((e) => [e.id, e]));
    for (const r of d.reports) {
      if (r.type !== 'damaged' || r.duplicateOf) continue;
      if (r.status !== 'done') {
        assert.equal(r.ledgerId, undefined, r.id);
        continue;
      }
      const e = /** @type {any} */ (ledgerById.get(r.ledgerId));
      assert.equal(e.decidedAt, r.resolvedAt, `${r.id}: done when confirmed`);
      if (localDayNumber(e.decidedAt, tz) > localDayNumber(r.createdAt, tz)) {
        assert.ok(localParts(e.decidedAt, tz).minutes >= 6 * 60 + 5, `${r.id}: ${e.decidedAt} is before the lead has started`);
        deferred.add(`${r.id} ${e.decidedAt}`);
      }
    }
  }
  // Compare the local time of day, so the same 06:05 on different dates counts as one time.
  const times = [...deferred].map((x) => localParts(x.split(' ')[1], tz).minutes);
  assert.ok(times.length >= 2, `${times.length} confirmed the next morning`);
  assert.ok(new Set(times).size > times.length / 2, 'next-morning confirmations are spread out, not all on the stroke of the shift');
});

// ---------------------------------------------------------------- stock

test('fragile lines rarely sell out, and a sold-out line takes no more damage that day', () => {
  const early = new Set(demo.products.filter((p) => p.markdownEarly).map((p) => p.id));
  const soldOut = demo.reports.filter((r) => r.type === 'gap' && !r.duplicateOf && r.outcome === 'out_until_delivery');
  const earlyOut = soldOut.filter((r) => early.has(r.productId)).length;
  assert.ok(earlyOut <= 30, `${earlyOut} sell-outs on fragile lines in 30 days`);
  for (const g of soldOut) {
    const day = localDayNumber(g.createdAt, tz);
    const later = demo.reports.find(
      (r) => r.type === 'damaged' && !r.duplicateOf && r.productId === g.productId && localDayNumber(r.createdAt, tz) === day && r.createdAt > g.createdAt,
    );
    assert.equal(later, undefined, `${later?.id} damages ${g.productId} after ${g.id} found it sold out`);
  }
});

test('damage scales with how much of a line sells', () => {
  const ratios = demo.reports
    .filter((r) => r.type === 'damaged')
    .map((r) => r.qty / (product(r.productId).hourlyUnits * 14))
    .sort((a, b) => a - b);
  const at = (q) => ratios[Math.floor(ratios.length * q)];
  assert.ok(at(0.5) <= 0.1, `median damage is ${at(0.5).toFixed(3)} of a day's sales`);
  assert.ok(at(0.95) <= 0.4, `95th percentile damage is ${at(0.95).toFixed(3)} of a day's sales`);
});

test('a damage report is a few items, and only a dropped case is bigger', () => {
  for (const d of stores) {
    const damaged = d.reports.filter((x) => x.type === 'damaged');
    const big = damaged.filter((r) => r.qty > (d.products.find((x) => x.id === r.productId).unit === 'kg' ? 6 : 12));
    assert.ok(big.length <= damaged.length * 0.1, `${big.length} of ${damaged.length} damage reports are over 6 kg or 12 items`);
    for (const r of big) assert.ok(r.qty <= 2 * caseQtyOf(r.productId), `${r.id}: ${r.qty} of ${r.productId} is more than two cases`);
  }
});
