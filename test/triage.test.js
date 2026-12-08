import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activePeakWindow,
  bumpPriority,
  chooseAssignee,
  findDuplicates,
  isOpen,
  isOverdue,
  isUnresolved,
  minutesOverdue,
  planGap,
  triage,
  validateReport,
} from '../src/domain/triage.js';
import { getSettings } from '../src/domain/store.js';
import { createDemoStore } from '../src/domain/seed.js';

// December in Sydney is UTC+11.
const syd = (local) => new Date(`${local.replace(' ', 'T')}:00+11:00`).toISOString();
const minutesBefore = (iso, minutes) => new Date(new Date(iso).getTime() - minutes * 60_000).toISOString();

// Only the single best seller counts as "top N", so the hourly threshold can be tested on its own.
const store = { id: 'test', name: 'Test Store', timeZone: 'Australia/Sydney', settings: { fastMoverTopN: 1 } };
const settings = getSettings(store);

const zones = [
  { id: 'z-leafy', name: 'Multideck: Leafy Greens', kind: 'floor', rect: { x: 0, y: 0, w: 10, h: 10 } },
  { id: 'z-berries', name: 'Berries & Stone Fruit', kind: 'floor', rect: { x: 10, y: 0, w: 10, h: 10 } },
  { id: 'z-tropical', name: 'Bananas & Tropical', kind: 'floor', rect: { x: 20, y: 0, w: 10, h: 10 } },
  { id: 'z-ground', name: 'Potatoes, Onions & Pumpkin', kind: 'floor', rect: { x: 30, y: 0, w: 10, h: 10 } },
  { id: 'z-markdown', name: 'Markdown Shelf', kind: 'markdown', rect: { x: 40, y: 0, w: 10, h: 10 } },
];
const P = (id, name, unit, costCents, sellCents, shelfLifeDays, hourlyUnits, zoneId, extra = {}) => ({
  id, name, unit, costCents, sellCents, shelfLifeDays, hourlyUnits, zoneId, markdownEarly: false, ...extra,
});
const products = [
  P('banana', 'Cavendish Bananas', 'kg', 200, 399, 5, 15, 'z-tropical'),
  P('avocado', 'Hass Avocados', 'each', 120, 250, 4, 10, 'z-tropical', { avgUnitKg: 0.2 }),
  P('strawberry', 'Strawberries 250 g', 'punnet', 200, 399, 4, 8, 'z-berries', { avgUnitKg: 0.25, markdownEarly: true }),
  P('potato', 'Washed Potatoes', 'kg', 150, 349, 21, 5, 'z-ground'),
  P('kiwifruit', 'Green Kiwifruit', 'each', 40, 89, 10, 3, 'z-tropical', { avgUnitKg: 0.09 }),
  P('spinach', 'English Spinach', 'bunch', 180, 349, 3, 2, 'z-leafy', { avgUnitKg: 0.35, markdownEarly: true }),
];
const staff = [
  { id: 'S01', name: 'Priya Nair', role: 'lead', zoneIds: ['z-markdown'] },
  { id: 'S03', name: 'Mia Lawson', role: 'team', zoneIds: ['z-leafy', 'z-berries'] },
  { id: 'S04', name: 'Josh Kowalski', role: 'team', zoneIds: ['z-leafy', 'z-ground'] },
  { id: 'S05', name: 'Aisha Rahman', role: 'team', zoneIds: ['z-berries', 'z-tropical'] },
  { id: 'S06', name: "Liam O'Connor", role: 'team', zoneIds: ['z-ground'] },
];
const shifts = [
  { id: 'tue-S01', staffId: 'S01', weekday: 2, start: '06:00', end: '14:30' },
  { id: 'tue-S04', staffId: 'S04', weekday: 2, start: '06:00', end: '14:30' },
  { id: 'tue-S03', staffId: 'S03', weekday: 2, start: '14:00', end: '22:00' },
  { id: 'tue-S05', staffId: 'S05', weekday: 2, start: '14:00', end: '22:00' },
  { id: 'sun-S06', staffId: 'S06', weekday: 0, start: '15:00', end: '20:30' }, // no lead on
  { id: 'sun-night-S04', staffId: 'S04', weekday: 0, start: '22:00', end: '04:00' },
];

const MORNING = syd('2026-12-15 10:00'); // Tuesday, off-peak: Priya (lead) and Josh
const OVERLAP = syd('2026-12-15 14:15'); // both shifts on the floor
const PEAK = syd('2026-12-15 17:00'); // weekday peak 16:00-18:30: Mia and Aisha
const NIGHT = syd('2026-12-15 23:00'); // nobody on
const SUNDAY = syd('2026-12-20 16:00'); // Liam alone, no lead
const MONDAY_2AM = syd('2026-12-21 02:00'); // Josh's Sunday night fill

const ctx = (now, extra = {}) => ({ products, zones, staff, shifts, openReports: [], now, store, ...extra });
const report = (fields) => ({ id: 'R-NEW', createdAt: fields.now ?? MORNING, status: 'open', ...fields });

// ---------------------------------------------------------------- priority

test('hazard is P1 with a 10-minute SLA', () => {
  const r = triage(report({ type: 'hazard', zoneId: 'z-leafy', kind: 'wet_floor' }), ctx(MORNING));
  assert.equal(r.priority, 'P1');
  assert.equal(r.slaMinutes, 10);
  assert.equal(r.dueAt, syd('2026-12-15 10:10'));
  assert.equal(r.atRiskCents, 0);
  assert.equal(r.atRiskKind, null);
  assert.equal(r.recommendation, null);
  assert.deepEqual(r.reasons, [
    'Hazard (wet floor) → P1: safety first, respond within 10 min',
    'Assigned to Josh: on shift 06:00–14:30, covers Multideck: Leafy Greens, 0 open items',
  ]);
});

test('damaged grade C is P2 however small, and the only recommendation is dump', () => {
  const r = triage(report({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 2, grade: 'C' }), ctx(PEAK));
  assert.equal(r.priority, 'P2');
  assert.equal(r.slaMinutes, 30);
  assert.equal(r.atRiskCents, 400);
  assert.equal(r.atRiskKind, 'cost');
  assert.equal(/** @type {any} */ (r.recommendation).action, 'dump');
  assert.equal(/** @type {any} */ (r.recommendation).shrinkCents, 400);
  assert.deepEqual(r.reasons, [
    'Grade C (mould/leaking) → P2: spreads to neighbouring stock',
    'At risk: $4.00 at cost (2 punnets × $2.00)',
    'Assigned to Mia: on shift 14:00–22:00, covers Berries & Stone Fruit, 0 open items',
    'Grade C must be dumped (food safety): $4.00 shrink at cost',
  ]);
});

test('damaged A/B: exactly $50.00 at risk is P2, one cent less is P3', () => {
  const at = triage(report({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 25, grade: 'A' }), ctx(PEAK));
  assert.equal(at.atRiskCents, 5000);
  assert.equal(at.priority, 'P2');
  assert.equal(at.reasons[0], 'Grade A (cosmetic), $50.00 at cost (≥ $50.00) → P2');
  const below = triage(
    report({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 1, grade: 'B' }),
    ctx(PEAK, { store: { ...store, settings: { ...store.settings, damagedAtRiskP2Cents: 201 } } }),
  );
  assert.equal(below.atRiskCents, 200);
  assert.equal(below.priority, 'P3');
  assert.equal(below.slaMinutes, 60);
  assert.equal(below.reasons[0], 'Grade B (soft/near date) → P3');
});

test('damaged A/B gets the best non-dump disposition', () => {
  const r = triage(report({ type: 'damaged', zoneId: 'z-ground', productId: 'potato', qty: 10, grade: 'A' }), ctx(MORNING));
  assert.deepEqual(r.recommendation, {
    action: 'value_bag',
    key: 'value_bag',
    discountPct: null,
    bags: 10,
    bagPriceCents: 199,
    recoveredCents: 1592,
    shrinkCents: 0,
    marginGivenUpCents: 1898,
  });
  assert.equal(r.reasons.at(-1), 'Recommend value bag (10 × $1.99): recovers ~$15.92 of $15.00 cost (80% expected sell-through)');
  const b = triage(report({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 6, grade: 'B' }), ctx(MORNING));
  assert.equal(/** @type {any} */ (b.recommendation).key, 'markdown50');
});

test('gap: top seller by rank is P2', () => {
  const r = triage(report({ type: 'gap', zoneId: 'z-tropical', productId: 'banana' }), ctx(MORNING));
  assert.equal(r.priority, 'P2');
  assert.equal(r.slaMinutes, 30);
  assert.equal(r.reasons[0], 'Top seller (#1 by units per hour, 15 kg/h) → P2');
});

test('gap: exactly at the hourly threshold is P2', () => {
  const r = triage(report({ type: 'gap', zoneId: 'z-tropical', productId: 'avocado' }), ctx(MORNING));
  assert.equal(r.priority, 'P2');
  assert.equal(r.reasons[0], 'Sells 10/h (≥ 10/h) → P2');
});

test('gap: regular seller is P3 off-peak and bumped to P2 in the peak window', () => {
  const gap = (now) => triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', now }), ctx(now));
  const off = gap(MORNING);
  assert.equal(off.priority, 'P3');
  assert.equal(off.slaMinutes, 60);
  assert.equal(off.reasons[0], 'Regular seller (8 punnets/h) → P3');
  const peak = gap(syd('2026-12-15 16:00'));
  assert.equal(peak.priority, 'P2');
  assert.equal(peak.slaMinutes, 30);
  assert.equal(peak.reasons[1], 'Peak trading 16:00–18:30 → bumped P3 to P2');
  assert.equal(gap(syd('2026-12-15 15:59')).priority, 'P3');
  assert.equal(gap(syd('2026-12-15 18:29')).priority, 'P2');
  assert.equal(gap(syd('2026-12-15 18:30')).priority, 'P3'); // window end is exclusive
  assert.equal(gap(syd('2026-12-19 09:00')).priority, 'P2'); // Saturday peak 09:00-12:00
  assert.equal(gap(syd('2026-12-20 10:00')).priority, 'P3'); // Sunday: no peak
});

test('gap: the peak bump is capped at P2 (P1 is only for hazards)', () => {
  const r = triage(report({ type: 'gap', zoneId: 'z-tropical', productId: 'banana' }), ctx(PEAK));
  assert.equal(r.priority, 'P2');
  assert.equal(r.reasons[1], 'Peak trading 16:00–18:30: stays P2 (gaps cap at P2; P1 is for hazards)');
});

test('gap: empty facings are mentioned', () => {
  const one = triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', facingsEmpty: 1 }), ctx(MORNING));
  assert.ok(one.reasons.includes('1 facing empty'));
  const three = triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', facingsEmpty: 3 }), ctx(MORNING));
  assert.ok(three.reasons.includes('3 facings empty'));
});

test('gap lost sales: SLA hours, at least 1 hour, when stock is not known', () => {
  const r = triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry' }), ctx(MORNING));
  assert.equal(r.atRiskKind, 'lost_sales');
  assert.equal(r.atRiskCents, 3192); // 8/h x $3.99 x 1 h
  assert.deepEqual(r.recommendation, { action: 'restock', onHandQty: null });
  assert.ok(r.reasons.includes('Lost sales: ~$31.92 while empty (8 punnets/h × $3.99 × 1 h)'));
  // P2 has a 30-minute SLA, but a gap still costs at least an hour.
  const banana = triage(report({ type: 'gap', zoneId: 'z-tropical', productId: 'banana' }), ctx(MORNING));
  assert.equal(banana.atRiskCents, 5985);
  // A longer SLA means more hours at risk.
  const slow = planGap({ product: products[2], products, now: MORNING, store, slaMinutes: 90 });
  assert.equal(slow.atRiskCents, 4788); // 1.5 h
});

test('gap with stock left from today: restock', () => {
  const batches = [{ batchId: 'B1', productId: 'strawberry', qty: 12, receivedAt: syd('2026-12-15 06:00') }];
  const r = triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry' }), ctx(MORNING, { batches }));
  assert.deepEqual(r.recommendation, { action: 'restock', onHandQty: 12 });
  assert.ok(r.reasons.includes("Restock from today's delivery (12 punnets on hand)"));
  assert.equal(r.atRiskCents, 3192);
});

test('gap with nothing left: out until the next delivery, lost sales over trading hours until then', () => {
  // Only expired stock left: nothing sellable.
  const batches = [{ batchId: 'B0', productId: 'strawberry', qty: 5, receivedAt: syd('2026-12-10 06:00') }];
  const r = triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', now: PEAK }), ctx(PEAK, { batches }));
  assert.equal(r.priority, 'P2');
  assert.deepEqual(r.recommendation, { action: 'out_until_delivery', onHandQty: 0, nextDeliveryAt: syd('2026-12-16 06:00') });
  // Trading 17:00-22:00 tonight; the store opens at 07:00, after the 06:00 delivery.
  assert.equal(r.atRiskCents, 15960); // 8/h x $3.99 x 5 h
  assert.ok(r.reasons.includes("Nothing left from today's delivery → re-face with neighbouring lines and add to next order; out until Wed 16 Dec 06:00"));
  assert.ok(r.reasons.includes('Lost sales: ~$159.60 until the delivery (8 punnets/h × $3.99 × 5 trading h)'));
  // Sold out after closing: the 06:00 delivery refills it before the 07:00 open.
  const night = planGap({ product: products[0], products, batches: [], now: syd('2026-12-15 22:15'), store, slaMinutes: 30 });
  assert.equal(night.atRiskCents, 0);
  assert.equal(night.reasons[1], 'No lost sales: the delivery comes before the store opens');
});

test('gap with stock on hand: lost sales count trading hours only', () => {
  // 21:50 on a weekday: ten minutes of trading left, not a full hour.
  const late = syd('2026-12-15 21:50');
  const r = planGap({ product: products[0], products, now: late, store, slaMinutes: 30 });
  assert.equal(r.atRiskCents, 998); // 15 kg/h x $3.99 x 1/6 h
  assert.deepEqual(r.reasons, ['Lost sales: ~$9.98 while empty (15 kg/h × $3.99 × 0.2 h)']);
  // Never more than being out until the delivery.
  const out = planGap({ product: products[0], products, batches: [], now: late, store, slaMinutes: 30 });
  assert.ok(r.atRiskCents <= out.atRiskCents);
  // After closing nothing is lost.
  const closed = planGap({ product: products[0], products, now: syd('2026-12-15 22:15'), store, slaMinutes: 30 });
  assert.equal(closed.atRiskCents, 0);
  assert.deepEqual(closed.reasons, ['No lost sales while the store is closed']);
  // Two minutes before closing the reason shows minutes, not "× 0 h".
  const lastMinutes = planGap({ product: products[0], products, now: syd('2026-12-15 21:58'), store, slaMinutes: 30 });
  assert.equal(lastMinutes.atRiskCents, 200); // 15 kg/h x $3.99 x 2/60 h
  assert.deepEqual(lastMinutes.reasons, ['Lost sales: ~$2.00 while empty (15 kg/h × $3.99 × 2 min)']);
});

test("gap with only older stock on hand does not claim today's delivery", () => {
  const batches = [{ batchId: 'B1', productId: 'potato', qty: 20, receivedAt: syd('2026-12-10 06:00') }];
  const r = triage(report({ type: 'gap', zoneId: 'z-ground', productId: 'potato' }), ctx(MORNING, { batches }));
  assert.deepEqual(r.recommendation, { action: 'restock', onHandQty: 20 });
  assert.ok(r.reasons.includes('Restock from stock on hand (20 kg recorded, nothing came in today)'));
  assert.ok(!r.reasons.some((t) => t.includes("today's delivery")));
});

test('out-of-stock lost sales follow the configured delivery time', () => {
  const late = { ...store, settings: { ...store.settings, delivery: { days: [0, 1, 2, 3, 4, 5, 6], time: '08:30' } } };
  const r = triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', now: PEAK }), ctx(PEAK, { batches: [], store: late }));
  assert.equal(/** @type {any} */ (r.recommendation).nextDeliveryAt, syd('2026-12-16 08:30'));
  assert.equal(r.atRiskCents, 20748); // 5 h tonight + 1.5 h tomorrow morning
});

test('price label is P3 with its own 240-minute SLA', () => {
  const r = triage(report({ type: 'price', zoneId: 'z-ground', productId: 'potato', issue: 'wrong_price' }), ctx(MORNING));
  assert.equal(r.priority, 'P3');
  assert.equal(r.slaMinutes, 240);
  assert.deepEqual(r.recommendation, { action: 'reprint_label' });
  assert.equal(r.reasons[0], 'Price label (wrong price) → P3: fix within 240 min');
  assert.equal(r.atRiskCents, 0);
});

// ---------------------------------------------------------------- duplicates

const existing = (id, fields, minutesAgo, now = PEAK) => ({ id, status: 'open', createdAt: minutesBefore(now, minutesAgo), ...fields });
const berryGap = { type: 'gap', zoneId: 'z-berries', productId: 'strawberry' };

test('duplicate gap: same zone and product, window inclusive at exactly 4 hours', () => {
  const at = findDuplicates({ id: 'R-NEW', ...berryGap }, [existing('R-1', berryGap, 240)], PEAK, settings);
  assert.equal(at.duplicateOf, 'R-1');
  assert.equal(at.duplicateAgeMinutes, 240);
  const within = findDuplicates({ id: 'R-NEW', ...berryGap }, [existing('R-1', berryGap, 200)], PEAK, settings);
  assert.equal(within.duplicateOf, 'R-1');
  const expired = findDuplicates({ id: 'R-NEW', ...berryGap }, [existing('R-1', berryGap, 241)], PEAK, settings);
  assert.equal(expired.duplicateOf, null);
});

test('duplicate suggestion appears in the reasons but nothing is merged', () => {
  const r = triage(report({ ...berryGap, now: PEAK }), ctx(PEAK, { openReports: [existing('R-1', berryGap, 45)] }));
  assert.equal(r.duplicateOf, 'R-1');
  assert.ok(r.reasons.includes('Possible duplicate of R-1 (same gap in Berries & Stone Fruit, 45 min ago); suggest merging, not merged automatically'));
  assert.equal(r.priority, 'P2'); // still triaged in full
});

test('a damaged repeat says the original covers it instead of booking the stock again', () => {
  const dmg = { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 4, grade: 'C' };
  const r = triage(report({ ...dmg, now: PEAK }), ctx(PEAK, { openReports: [existing('R-1', dmg, 1)] }));
  assert.equal(r.duplicateOf, 'R-1');
  assert.ok(r.reasons.includes('Possible duplicate of R-1 (same damage report in Berries & Stone Fruit, 1 min ago); suggest merging, not merged automatically'));
  assert.ok(r.reasons.includes('If it is the same stock, R-1 covers it: close this one and nothing is booked twice'));
  assert.ok(r.reasons.every((line) => !/must be dumped|shrink at cost/.test(line)), r.reasons.join(' | '));
  assert.ok(r.reasons.every((line) => !/same damaged/.test(line)));
  // The recommendation is still worked out, for when it turns out to be other stock.
  assert.equal(r.recommendation.action, 'dump');
  // Not a repeat: the usual reason.
  const alone = triage(report({ ...dmg, now: PEAK }), ctx(PEAK));
  assert.ok(alone.reasons.some((line) => /Grade C must be dumped/.test(line)));
});

test('duplicates must match type, zone and product, and still be unresolved', () => {
  const others = [
    existing('R-1', { ...berryGap, productId: 'kiwifruit' }, 10),
    existing('R-2', { ...berryGap, zoneId: 'z-tropical' }, 10),
    existing('R-3', { ...berryGap, status: 'done' }, 10),
    existing('R-4', { ...berryGap, type: 'price', issue: 'missing' }, 10),
    existing('R-NEW', berryGap, 10), // itself
    existing('R-5', berryGap, -5), // created after now
  ];
  const r = findDuplicates({ id: 'R-NEW', ...berryGap }, others, PEAK, settings);
  assert.equal(r.duplicateOf, null);
  assert.deepEqual(r.related.map((x) => x.id), ['R-4']);
});

test('a new gap is not a repeat of a repeat whose original is already closed', () => {
  // G1 was refilled; G2 was flagged as its repeat and left open; the shelf is empty again.
  const g2 = existing('G2', { ...berryGap, duplicateOf: 'G1' }, 170);
  const r = findDuplicates({ id: 'G3', ...berryGap }, [g2], PEAK, settings);
  assert.equal(r.duplicateOf, null);
  assert.equal(findDuplicates({ id: 'G3', ...berryGap }, [existing('G1', berryGap, 180), g2], PEAK, settings).duplicateOf, 'G1');
});

test('the earliest matching report is the one to merge into', () => {
  const r = findDuplicates({ id: 'R-NEW', ...berryGap }, [existing('R-2', berryGap, 30), existing('R-1', berryGap, 90), existing('R-0', berryGap, 90)], PEAK, settings);
  assert.equal(r.duplicateOf, 'R-0'); // same age: lower id
});

test('a gap waiting for the delivery catches repeats until the delivery arrives', () => {
  const waiting = existing('R-1', { ...berryGap, status: 'waiting', expectedDeliveryAt: syd('2026-12-16 06:00') }, 600);
  const r = triage(report({ ...berryGap, now: PEAK }), ctx(PEAK, { openReports: [waiting] }));
  assert.equal(r.duplicateOf, 'R-1');
  assert.ok(r.reasons.includes('Possible duplicate of R-1 (already out of stock until delivery); suggest merging, not merged automatically'));
  const after = findDuplicates({ id: 'R-NEW', ...berryGap }, [waiting], syd('2026-12-16 06:00'), settings);
  assert.equal(after.duplicateOf, null);
});

test('hazard duplicates compare zone only, 30-minute window', () => {
  const spill = { type: 'hazard', zoneId: 'z-leafy', kind: 'spill' };
  const wet = { id: 'R-NEW', type: 'hazard', zoneId: 'z-leafy', kind: 'wet_floor' };
  assert.equal(findDuplicates(wet, [existing('R-1', spill, 30)], PEAK, settings).duplicateOf, 'R-1');
  assert.equal(findDuplicates(wet, [existing('R-1', spill, 31)], PEAK, settings).duplicateOf, null);
  assert.equal(findDuplicates(wet, [existing('R-1', { ...spill, zoneId: 'z-ground' }, 5)], PEAK, settings).duplicateOf, null);
  // Hazards have no product, so nothing is "related".
  const damaged = existing('R-2', { type: 'damaged', zoneId: 'z-leafy', productId: 'spinach', qty: 2, grade: 'A' }, 5);
  assert.deepEqual(findDuplicates(wet, [damaged], PEAK, settings).related, []);
});

test('damaged duplicates: 2-hour window', () => {
  const dmg = { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 3, grade: 'B' };
  assert.equal(findDuplicates({ id: 'R-NEW', ...dmg }, [existing('R-1', dmg, 120)], PEAK, settings).duplicateOf, 'R-1');
  assert.equal(findDuplicates({ id: 'R-NEW', ...dmg }, [existing('R-1', dmg, 121)], PEAK, settings).duplicateOf, null);
});

test('price duplicates: 24-hour window', () => {
  const label = { type: 'price', zoneId: 'z-ground', productId: 'potato', issue: 'missing' };
  assert.equal(findDuplicates({ id: 'R-NEW', ...label }, [existing('R-1', label, 1440)], PEAK, settings).duplicateOf, 'R-1');
  assert.equal(findDuplicates({ id: 'R-NEW', ...label }, [existing('R-1', label, 1441)], PEAK, settings).duplicateOf, null);
});

test('related: same zone and product, different type, any age', () => {
  const dmg = existing('R-7', { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 3, grade: 'B' }, 2000);
  const r = triage(report({ ...berryGap, now: PEAK }), ctx(PEAK, { openReports: [dmg] }));
  assert.equal(r.duplicateOf, null);
  assert.deepEqual(r.relatedIds, ['R-7']);
  assert.ok(r.reasons.includes('Related open items for this product in Berries & Stone Fruit: R-7 (damaged)'));
});

test('related and duplicates ignore reports created after now', () => {
  const later = existing('R-8', { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 3, grade: 'B' }, -30);
  const laterGap = existing('R-9', { ...berryGap }, -5);
  const r = triage(report({ ...berryGap, now: PEAK }), ctx(PEAK, { openReports: [later, laterGap] }));
  assert.deepEqual(r.relatedIds, []);
  assert.equal(r.duplicateOf, null);
});

// ---------------------------------------------------------------- assignee

const assign = (now, zoneId, openReports = [], excludeId) => chooseAssignee({ zoneId, zones, staff, shifts, openReports, now, store, excludeId });
const assigned = (id, assigneeId, status = 'open') => ({ id, type: 'gap', zoneId: 'z-leafy', productId: 'spinach', createdAt: OVERLAP, assigneeId, status });

test('assignee: covering the zone, ties broken by staff id', () => {
  // 14:15: Mia (late) and Josh (early) both cover leafy greens and have nothing open.
  const r = assign(OVERLAP, 'z-leafy');
  assert.equal(r.tier, 'zone');
  assert.deepEqual(r.assignee, { staffId: 'S03', name: 'Mia Lawson' });
  assert.equal(r.reason, 'Assigned to Mia: on shift 14:00–22:00, covers Multideck: Leafy Greens, 0 open items');
});

test('assignee: fewest open items wins over staff id', () => {
  const r = assign(OVERLAP, 'z-leafy', [assigned('R-1', 'S03')]);
  assert.equal(r.assignee?.staffId, 'S04');
  const busier = assign(PEAK, 'z-berries', [assigned('R-1', 'S03'), assigned('R-2', 'S03'), assigned('R-3', 'S05')]);
  assert.equal(busier.assignee?.staffId, 'S05');
  assert.equal(busier.reason, 'Assigned to Aisha: on shift 14:00–22:00, covers Berries & Stone Fruit, 1 open item');
});

test('assignee: waiting and finished items, and the report itself, do not count as open', () => {
  assert.equal(assign(OVERLAP, 'z-leafy', [assigned('R-1', 'S03', 'waiting'), assigned('R-2', 'S03', 'done')]).assignee?.staffId, 'S03');
  assert.equal(assign(OVERLAP, 'z-leafy', [assigned('R-NEW', 'S03')], 'R-NEW').assignee?.staffId, 'S03');
});

test('assignee: at 14:30 the early shift has gone home', () => {
  assert.equal(assign(syd('2026-12-15 14:30'), 'z-leafy', [assigned('R-1', 'S03')]).assignee?.staffId, 'S03');
});

test('assignee: nobody covering the zone goes to the lead on shift', () => {
  const r = assign(MORNING, 'z-berries');
  assert.equal(r.tier, 'lead');
  assert.equal(r.assignee?.staffId, 'S01');
  assert.equal(r.reason, 'Assigned to Priya (lead): nobody on shift covers Berries & Stone Fruit; on shift 06:00–14:30, 0 open items');
});

test('assignee: no cover and no lead goes to whoever is on', () => {
  const r = assign(SUNDAY, 'z-leafy');
  assert.equal(r.tier, 'anyone');
  assert.equal(r.assignee?.staffId, 'S06');
  assert.equal(r.reason, "Assigned to Liam: no one covering Multideck: Leafy Greens and no lead on shift; on shift 15:00–20:30, 0 open items");
});

test('assignee: nobody on shift leaves it unassigned for the opening shift', () => {
  const r = assign(NIGHT, 'z-leafy');
  assert.deepEqual(r, { assignee: null, tier: 'none', reason: 'Unassigned: nobody on shift, waits for the opening shift' });
  const t = triage(report({ type: 'hazard', zoneId: 'z-leafy', kind: 'spill', now: NIGHT }), ctx(NIGHT));
  assert.equal(t.assignee, null);
  assert.equal(t.priority, 'P1');
});

test('nobody on shift: the SLA clock starts with the next shift; a hazard keeps its clock', () => {
  // Tuesday 23:00: the next shift in this roster is Sunday 15:00 (Liam).
  const t = triage(report({ type: 'price', zoneId: 'z-ground', productId: 'potato', issue: 'missing', now: NIGHT }), ctx(NIGHT));
  assert.equal(t.assignee, null);
  assert.equal(t.dueAt, syd('2026-12-20 19:00')); // 15:00 + 240 min
  assert.ok(t.reasons.includes('Unassigned: nobody on shift; the 240-min clock starts when the next shift starts (Sun 20 Dec 15:00)'));
  const withMorning = [...shifts, { id: 'wed-S01', staffId: 'S01', weekday: 3, start: '06:00', end: '14:30' }];
  const gap = triage(report({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', now: NIGHT }), ctx(NIGHT, { shifts: withMorning }));
  assert.equal(gap.dueAt, syd('2026-12-16 07:00')); // 06:00 + 60 min (P3)
  const hazard = triage(report({ type: 'hazard', zoneId: 'z-leafy', kind: 'spill', now: NIGHT }), ctx(NIGHT, { shifts: withMorning }));
  assert.equal(hazard.dueAt, syd('2026-12-15 23:10'));
  assert.ok(hazard.reasons.includes('Unassigned: nobody on shift; a hazard keeps its 10-min clock from now'));
});

test('assignee: someone still on shift at the due time comes before someone about to leave', () => {
  // 14:25: Josh (early, leaves 14:30) has nothing open, Mia (late) has one.
  // Without a due time Josh wins on open items; a 14:55 due time goes to Mia.
  const at = syd('2026-12-15 14:25');
  const busyMia = [assigned('R-1', 'S03')];
  assert.equal(assign(at, 'z-leafy', busyMia).assignee?.staffId, 'S04');
  const r = chooseAssignee({ zoneId: 'z-leafy', zones, staff, shifts, openReports: busyMia, now: at, store, dueAt: syd('2026-12-15 14:55') });
  assert.equal(r.assignee?.staffId, 'S03');
  assert.equal(r.reason, 'Assigned to Mia: on shift 14:00–22:00, covers Multideck: Leafy Greens, 1 open item');
  // Through triage: grade C damage at 14:25 is due 14:55.
  const t = triage(
    report({ type: 'damaged', zoneId: 'z-leafy', productId: 'spinach', qty: 2, grade: 'C', now: at }),
    ctx(at, { openReports: busyMia }),
  );
  assert.equal(t.assignee?.staffId, 'S03');
  // If nobody stays that long, the usual rule applies.
  const late = chooseAssignee({ zoneId: 'z-leafy', zones, staff, shifts, openReports: busyMia, now: at, store, dueAt: syd('2026-12-15 23:00') });
  assert.equal(late.assignee?.staffId, 'S04');
});

test('assignee: the night fill that started Sunday covers 02:00 Monday', () => {
  const r = assign(MONDAY_2AM, 'z-leafy');
  assert.equal(r.tier, 'zone');
  assert.equal(r.assignee?.staffId, 'S04');
  assert.match(r.reason, /on shift 22:00–04:00/);
});

// ---------------------------------------------------------------- validation and helpers

test('validateReport lists every problem; triage refuses an invalid report', () => {
  const v = (r) => validateReport(/** @type {any} */ (r), { products, zones });
  assert.deepEqual(v({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry' }), []);
  assert.deepEqual(v(null), ['report must be an object']);
  assert.deepEqual(v({ type: 'complaint', zoneId: 'z-berries' }), ['unknown type complaint']);
  assert.deepEqual(v({ type: 'gap', zoneId: 'z-cool-room', productId: 'strawberry' }), ['unknown zone z-cool-room']);
  assert.deepEqual(v({ type: 'gap', zoneId: 'z-berries', productId: 'durian' }), ['unknown product durian']);
  assert.deepEqual(v({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', facingsEmpty: 0 }), ['facingsEmpty must be a whole number from 1 to 50']);
  assert.deepEqual(v({ type: 'gap', zoneId: 'z-berries', productId: 'strawberry', facingsEmpty: 51 }), ['facingsEmpty must be a whole number from 1 to 50']);
  assert.deepEqual(v({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 301, grade: 'C' }), ['qty must be at most 300']);
  assert.deepEqual(v({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 2.5, grade: 'C' }), ['qty must be a whole number']);
  assert.deepEqual(v({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 0, grade: 'D' }), ['qty must be a positive number', 'grade must be A, B or C']);
  assert.deepEqual(v({ type: 'price', zoneId: 'z-ground', productId: 'potato', issue: 'typo' }), ['unknown price issue typo']);
  assert.deepEqual(v({ type: 'hazard', zoneId: 'z-ground', kind: 'fire' }), ['unknown hazard kind fire']);
  assert.throws(() => triage(/** @type {any} */ ({ id: 'R', type: 'hazard', zoneId: 'z-ground', kind: 'fire', createdAt: MORNING }), ctx(MORNING)), TypeError);
});

test('triage works with the bare minimum context', () => {
  const r = triage(/** @type {any} */ ({ id: 'R', type: 'hazard', zoneId: 'z-ground', kind: 'broken_crate' }), { products, zones, now: MORNING });
  assert.equal(r.priority, 'P1');
  assert.equal(r.assignee, null);
  assert.equal(r.reasons[0], 'Hazard (broken crate) → P1: safety first, respond within 10 min');
});

test('bumpPriority moves one step and never past the cap', () => {
  assert.equal(bumpPriority('P3', 'P2'), 'P2');
  assert.equal(bumpPriority('P2', 'P2'), 'P2');
  assert.equal(bumpPriority('P4', 'P2'), 'P3');
  assert.equal(bumpPriority('P2', 'P1'), 'P1');
  // Already more urgent than the cap: left alone, never lowered.
  assert.equal(bumpPriority('P1', 'P2'), 'P1');
  assert.equal(bumpPriority('P2', 'P3'), 'P2');
});

test('activePeakWindow', () => {
  assert.deepEqual(activePeakWindow(PEAK, store), { days: [1, 2, 3, 4, 5], start: '16:00', end: '18:30' });
  assert.equal(activePeakWindow(MORNING, store), null);
});

test('status helpers: waiting gaps are unresolved but not open', () => {
  assert.equal(isOpen({ id: 'a' }), true);
  assert.equal(isOpen({ status: 'waiting' }), false);
  assert.equal(isUnresolved({ status: 'waiting' }), true);
  assert.equal(isUnresolved({ status: 'done' }), false);
});

test('overdue only after the due time, and never while waiting for delivery', () => {
  const due = { id: 'R-1', status: 'open', dueAt: syd('2026-12-15 10:30') };
  assert.equal(isOverdue(due, syd('2026-12-15 10:30')), false);
  assert.equal(isOverdue(due, syd('2026-12-15 10:31')), true);
  assert.equal(minutesOverdue(due, syd('2026-12-15 10:45')), 15);
  assert.equal(minutesOverdue(due, syd('2026-12-15 10:00')), 0);
  assert.equal(isOverdue({ ...due, status: 'waiting' }, syd('2026-12-15 23:00')), false);
  assert.equal(isOverdue({ ...due, status: 'done' }, syd('2026-12-15 23:00')), false);
  assert.equal(isOverdue({ id: 'R-2', status: 'open' }, syd('2026-12-15 23:00')), false);
});

test('when the only person on goes home before the due time, the rest of the clock waits for the next shift', () => {
  const at = (iso) => new Date(iso).toISOString();
  const run = (now, fields) => {
    const demo = createDemoStore({ now });
    return triage({ id: 'PD-T', createdAt: now, ...fields }, { ...demo, now, openReports: demo.reports });
  };
  const potato = { type: 'damaged', zoneId: 'z-ground', productId: 'potato', qty: 2, grade: 'A' };
  // Saturday 21:20: the lead leaves at 21:30 and nobody is on until Sunday 07:00; 50 of the 60 minutes are left.
  const late = run(at('2026-11-28T21:20:00+11:00'), potato);
  assert.equal(late.dueAt, at('2026-11-29T07:50:00+11:00'));
  assert.match(late.reasons.join(' '), /nobody is on after 21:30, so the last 50 min wait for the next shift/);
  // A hazard keeps its clock.
  assert.equal(run(at('2026-11-28T21:20:00+11:00'), { type: 'hazard', zoneId: 'z-ground', kind: 'spill' }).dueAt, at('2026-11-28T21:30:00+11:00'));
  // Earlier in the shift the due time is before they leave: nothing changes.
  assert.equal(run(at('2026-11-28T19:00:00+11:00'), potato).dueAt, at('2026-11-28T20:00:00+11:00'));
});
