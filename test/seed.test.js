import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SEED, DEMO_NOW, HISTORY_DAYS, createDemoStore, mulberry32 } from '../src/domain/seed.js';
import { validateCatalog } from '../src/domain/catalog.js';
import { markdownList } from '../src/domain/expiry.js';
import { onShift, validateRoster } from '../src/domain/roster.js';
import { tradingMinutesBetween } from '../src/domain/store.js';
import { dateKeyFromDayNumber, localDayNumber, localToUtc } from '../src/domain/time.js';
import { activePeakWindow, REPORT_TYPES } from '../src/domain/triage.js';
import { validateZones } from '../src/domain/zones.js';

const demo = createDemoStore({ now: DEMO_NOW });
const nowMs = Date.parse(DEMO_NOW);
const tz = demo.store.timeZone;
const today = localDayNumber(DEMO_NOW, tz);
const dayStart = (dayNumber) => localToUtc(dateKeyFromDayNumber(dayNumber), 0, tz).getTime();
const FRAGILE_ZONES = ['z-leafy', 'z-herbs', 'z-prepacked', 'z-berries'];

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
    if (e.reason === 'damaged_C') assert.equal(e.action, 'dump', `${e.id}: grade C must be dumped`);
    if (e.reason === 'damaged_A' || e.reason === 'damaged_B') assert.notEqual(e.action, 'dump', `${e.id}: A/B are never dumped`);
    if (e.reason === 'near_expiry' || e.reason === 'slow_seller') assert.equal(e.action, 'markdown', e.id);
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
 * about $4,400 a day of sales at cost here that means roughly $1,000-$6,000 a
 * month. Below 0.5% the simulation has stopped generating damage or
 * markdowns; above 6% it is throwing away more than a real department would
 * survive. Seed 28 lands near $2,300 (about 1.7% of cost of goods).
 */
test('30-day shrink is in a sane range', () => {
  for (const d of [demo, createDemoStore({ seed: 1, now: DEMO_NOW }), createDemoStore({ seed: 2, now: DEMO_NOW })]) {
    const { shrinkCents, cogsCents } = last30Days(d);
    const ratio = shrinkCents / cogsCents;
    assert.ok(ratio >= 0.005 && ratio <= 0.06, `seed ${d.store.demo.seed}: shrink is ${(ratio * 100).toFixed(2)}% of cost of goods`);
    assert.ok(shrinkCents >= 100_000 && shrinkCents <= 600_000, `seed ${d.store.demo.seed}: shrink $${shrinkCents / 100}`);
  }
});

test('leafy greens and berries carry the shrink; potatoes and onions barely any', () => {
  const { shrinkCents, byZone } = last30Days(demo);
  const fragile = FRAGILE_ZONES.reduce((s, z) => s + (byZone[z] ?? 0), 0);
  assert.ok(fragile / shrinkCents >= 0.7, `fragile share ${(fragile / shrinkCents).toFixed(3)}`);
  assert.ok((byZone['z-ground'] ?? 0) / shrinkCents <= 0.02, 'ground share');
  assert.ok((byZone['z-berries'] ?? 0) > (byZone['z-apples'] ?? 0) * 10);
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
