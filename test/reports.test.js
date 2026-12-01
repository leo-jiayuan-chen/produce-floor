import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHRINK_REASONS, currentShiftStart, gapLostSalesCents, periodRange, shiftHandover, shrinkReport } from '../src/domain/reports.js';

// December in Sydney is UTC+11.
const syd = (local) => new Date(`${local.replace(' ', 'T')}:00+11:00`).toISOString();
const store = { id: 'test', name: 'Test Store', timeZone: 'Australia/Sydney' };

const zones = [
  { id: 'z-leafy', name: 'Multideck: Leafy Greens', kind: 'floor', rect: { x: 0, y: 0, w: 10, h: 10 } },
  { id: 'z-berries', name: 'Berries & Stone Fruit', kind: 'floor', rect: { x: 10, y: 0, w: 10, h: 10 } },
  { id: 'z-ground', name: 'Potatoes, Onions & Pumpkin', kind: 'floor', rect: { x: 20, y: 0, w: 10, h: 10 } },
  { id: 'z-markdown', name: 'Markdown Shelf', kind: 'markdown', rect: { x: 30, y: 0, w: 10, h: 10 } },
];
const products = [
  { id: 'strawberry', name: 'Strawberries 250 g', unit: 'punnet', avgUnitKg: 0.25, costCents: 200, sellCents: 399, shelfLifeDays: 4, hourlyUnits: 8, zoneId: 'z-berries', markdownEarly: true },
  { id: 'potato', name: 'Washed Potatoes', unit: 'kg', costCents: 150, sellCents: 349, shelfLifeDays: 21, hourlyUnits: 5, zoneId: 'z-ground', markdownEarly: false },
  { id: 'spinach', name: 'English Spinach', unit: 'bunch', avgUnitKg: 0.35, costCents: 180, sellCents: 349, shelfLifeDays: 3, hourlyUnits: 2, zoneId: 'z-leafy', markdownEarly: true },
];
const strawberry = products[0];

// ---------------------------------------------------------------- periods

test('periodRange: weeks start on Monday in local time', () => {
  const wed = periodRange('week', syd('2026-12-16 10:00'), store);
  assert.deepEqual(wed, {
    period: 'week',
    offset: 0,
    startKey: '2026-12-14',
    endKey: '2026-12-21',
    start: '2026-12-13T13:00:00.000Z',
    end: '2026-12-20T13:00:00.000Z',
    label: 'week of 2026-12-14',
  });
  // Sunday night still belongs to the week that started on Monday.
  assert.equal(periodRange('week', syd('2026-12-20 23:59'), store).startKey, '2026-12-14');
  assert.equal(periodRange('week', syd('2026-12-14 00:00'), store).startKey, '2026-12-14');
  assert.equal(periodRange('week', syd('2026-12-13 23:59'), store).startKey, '2026-12-07');
  const last = periodRange('week', syd('2026-12-16 10:00'), store, -1);
  assert.equal(last.startKey, '2026-12-07');
  assert.equal(last.end, wed.start);
});

test('periodRange: days, and a week across the daylight saving change is 167 hours', () => {
  const day = periodRange('day', syd('2026-12-16 00:30'), store);
  assert.equal(day.label, '2026-12-16');
  assert.equal(day.start, syd('2026-12-16 00:00'));
  assert.equal(day.end, syd('2026-12-17 00:00'));
  assert.equal(periodRange('day', syd('2026-12-16 00:30'), store, -1).startKey, '2026-12-15');
  // Clocks go forward at 02:00 on Sunday 4 Oct 2026.
  const dst = periodRange('week', '2026-10-01T02:00:00.000Z', store);
  assert.equal(dst.start, '2026-09-27T14:00:00.000Z'); // +10:00
  assert.equal(dst.end, '2026-10-04T13:00:00.000Z'); // +11:00
  assert.equal((Date.parse(dst.end) - Date.parse(dst.start)) / 3_600_000, 167);
});

test('periodRange rejects other periods', () => {
  assert.throws(() => periodRange(/** @type {any} */ ('month'), syd('2026-12-16 10:00'), store), RangeError);
});

// ---------------------------------------------------------------- gap lost sales

const gap = (id, createdLocal, resolvedLocal, extra = {}) => ({
  id,
  type: 'gap',
  zoneId: 'z-berries',
  productId: 'strawberry',
  createdAt: syd(createdLocal),
  status: resolvedLocal ? 'done' : 'open',
  ...(resolvedLocal ? { resolvedAt: syd(resolvedLocal) } : {}),
  ...extra,
});
const LATER = syd('2026-12-31 12:00');

test('gap lost sales: hourly units x price x trading hours empty', () => {
  assert.equal(gapLostSalesCents(gap('G1', '2026-12-15 10:00', '2026-12-15 11:00'), strawberry, { now: LATER, store }), 3192);
  // Overnight: 21:00-22:00 Tuesday and 07:00-08:00 Wednesday; the closed hours lose nothing.
  assert.equal(gapLostSalesCents(gap('G2', '2026-12-15 21:00', '2026-12-16 08:00'), strawberry, { now: LATER, store }), 6384);
});

test('gap lost sales: duplicates and other report types count nothing', () => {
  assert.equal(gapLostSalesCents(gap('G1', '2026-12-15 10:00', '2026-12-15 11:00', { duplicateOf: 'G0' }), strawberry, { now: LATER, store }), 0);
  assert.equal(gapLostSalesCents({ ...gap('G1', '2026-12-15 10:00', '2026-12-15 11:00'), type: 'damaged' }, strawberry, { now: LATER, store }), 0);
});

test('gap lost sales: an unresolved gap counts up to now; a window clips it', () => {
  const open = gap('G1', '2026-12-15 10:00');
  assert.equal(gapLostSalesCents(open, strawberry, { now: syd('2026-12-15 10:30'), store }), 1596);
  assert.equal(gapLostSalesCents({ ...open, status: 'waiting' }, strawberry, { now: syd('2026-12-15 10:30'), store }), 1596);
  const done = gap('G2', '2026-12-15 10:00', '2026-12-15 12:00');
  assert.equal(gapLostSalesCents(done, strawberry, { from: syd('2026-12-15 10:15'), to: syd('2026-12-15 10:45'), now: LATER, store }), 1596);
  assert.equal(gapLostSalesCents(done, strawberry, { from: syd('2026-12-15 12:00'), now: LATER, store }), 0);
  // Created after now: nothing yet.
  assert.equal(gapLostSalesCents(gap('G3', '2026-12-15 11:00'), strawberry, { now: syd('2026-12-15 10:30'), store }), 0);
});

// ---------------------------------------------------------------- shrink report

const entry = (id, productId, zoneId, reason, qty, costCents, recoveredCents, decidedLocal) => ({
  id,
  reportId: null,
  batchId: null,
  productId,
  zoneId,
  reason,
  action: recoveredCents === 0 ? 'dump' : 'markdown',
  qty,
  costCents,
  recoveredCents,
  shrinkCents: costCents - recoveredCents,
  decidedBy: 'S01',
  decidedAt: syd(decidedLocal),
});
const ledger = [
  // This week (Mon 14 - Sun 20 Dec).
  entry('L1', 'strawberry', 'z-berries', 'damaged_C', 10, 2000, 0, '2026-12-14 00:00'), // start is inclusive
  entry('L2', 'strawberry', 'z-berries', 'near_expiry', 6, 1200, 700, '2026-12-16 08:00'),
  entry('L3', 'potato', 'z-ground', 'damaged_A', 4, 600, 600, '2026-12-15 12:00'), // value bags covered cost
  entry('L4', 'spinach', 'z-leafy', 'expired', 2, 360, 0, '2026-12-15 07:30'),
  entry('L5', 'spinach', 'z-leafy', 'expired', 9, 1620, 0, '2026-12-21 00:00'), // end is exclusive
  // Last week.
  entry('P1', 'strawberry', 'z-berries', 'damaged_C', 5, 1000, 0, '2026-12-13 23:59'),
  entry('P2', 'potato', 'z-ground', 'damaged_B', 2, 300, 100, '2026-12-10 15:00'),
];
const reports = [
  gap('G1', '2026-12-15 10:00', '2026-12-15 11:00'), // $31.92
  gap('G2', '2026-12-15 10:05', '2026-12-15 11:00', { duplicateOf: 'G1' }),
  gap('G3', '2026-12-16 09:30', undefined, { zoneId: 'z-ground', productId: 'potato' }), // open 30 min: 5 x $3.49 / 2 = $8.725
  { id: 'H1', type: 'hazard', zoneId: 'z-leafy', kind: 'spill', createdAt: syd('2026-12-15 09:00'), status: 'done' },
];
const NOW = syd('2026-12-16 10:00');
const week = () => shrinkReport({ ledger, reports, products, zones, store, period: 'week', now: NOW });

test('shrink report totals for the week', () => {
  const r = week();
  assert.equal(r.range.label, 'week of 2026-12-14');
  assert.equal(r.previousRange.label, 'week of 2026-12-07');
  assert.deepEqual(r.totals, { shrinkCents: 2860, recoveredCents: 1300, costCents: 4160, lostSalesCents: 4065, kg: 8.7, count: 4, gapCount: 2 });
  assert.deepEqual(r.previousTotals, { shrinkCents: 1200, recoveredCents: 100, costCents: 1300, lostSalesCents: 0, kg: 3.3, count: 2, gapCount: 0 });
  assert.deepEqual(r.comparison.shrinkCents, { current: 2860, previous: 1200, diff: 1660, pct: 138.3 });
  // Last week had no gap lost sales: no percentage.
  assert.deepEqual(r.comparison.lostSalesCents, { current: 4065, previous: 0, diff: 4065, pct: null });
  assert.deepEqual(r.comparison.kg, { current: 8.7, previous: 3.3, diff: 5.4, pct: 163.6 });
  assert.deepEqual(r.comparison.count, { current: 4, previous: 2, diff: 2, pct: 100 });
});

test('shrink report by zone: largest shrink first, with the change on last week', () => {
  const r = week();
  assert.deepEqual(r.byZone.map((z) => [z.zoneId, z.shrinkCents, z.lostSalesCents]), [
    ['z-berries', 2000 + 500, 3192],
    ['z-leafy', 360, 0],
    ['z-ground', 0, 873],
  ]);
  const [berries, leafy, ground] = r.byZone;
  assert.equal(berries.zoneName, 'Berries & Stone Fruit');
  assert.equal(berries.change.shrinkCents.pct, 150);
  assert.equal(leafy.change.shrinkCents.pct, null); // nothing last week
  assert.equal(ground.change.shrinkCents.pct, -100);
});

test('shrink report by reason lists all seven reasons in a fixed order', () => {
  const r = week();
  assert.deepEqual(r.byReason.map((x) => x.reason), [...SHRINK_REASONS]);
  const by = Object.fromEntries(r.byReason.map((x) => [x.reason, x]));
  assert.equal(by.damaged_C.shrinkCents, 2000);
  assert.equal(by.near_expiry.shrinkCents, 500);
  assert.equal(by.expired.shrinkCents, 360);
  assert.equal(by.damaged_A.shrinkCents, 0);
  assert.equal(by.damaged_A.count, 1);
  assert.equal(by.slow_seller.count, 0);
  assert.equal(by.slow_seller.change.shrinkCents.pct, null);
  assert.equal(by.damaged_B.change.shrinkCents.pct, -100);
  assert.equal(by.gap_lost_sales.lostSalesCents, 4065);
  assert.equal(by.gap_lost_sales.gapCount, 2);
  assert.equal(by.gap_lost_sales.shrinkCents, 0);
});

test('shrink report top products: only lines with shrink, capped at topN', () => {
  const r = week();
  assert.deepEqual(r.topProducts.map((p) => [p.productId, p.shrinkCents, p.kg]), [
    ['strawberry', 2500, 4],
    ['spinach', 360, 0.7],
  ]);
  assert.equal(r.topProducts[0].lostSalesCents, 3192);
  assert.equal(r.topProducts[0].zoneId, 'z-berries');
  const top1 = shrinkReport({ ledger, reports, products, zones, store, now: NOW, topN: 1 });
  assert.deepEqual(top1.topProducts.map((p) => p.productId), ['strawberry']);
});

test('shrink report for a day compares with the day before', () => {
  const r = shrinkReport({ ledger, reports, products, zones, store, period: 'day', now: NOW });
  assert.equal(r.range.label, '2026-12-16');
  assert.equal(r.totals.shrinkCents, 500);
  assert.equal(r.totals.lostSalesCents, 873);
  assert.equal(r.previousTotals.shrinkCents, 360);
  assert.equal(r.previousTotals.lostSalesCents, 3192);
  assert.equal(r.comparison.shrinkCents.pct, 38.9);
});

test('shrink report with nothing recorded', () => {
  const r = shrinkReport({ products, zones, now: NOW });
  assert.equal(r.totals.shrinkCents, 0);
  assert.deepEqual(r.byZone, []);
  assert.deepEqual(r.topProducts, []);
  assert.equal(r.comparison.shrinkCents.pct, null);
  // Unknown products and zones in old entries still add up.
  const odd = shrinkReport({ ledger: [entry('X1', 'durian', 'z-old', 'expired', 1, 500, 0, '2026-12-15 09:00')], products, zones, store, now: NOW });
  assert.equal(odd.totals.shrinkCents, 500);
  assert.equal(odd.totals.kg, 0);
  assert.equal(odd.byZone[0].zoneName, 'z-old');
  assert.equal(odd.topProducts[0].productName, 'durian');
  assert.equal(odd.topProducts[0].zoneId, null);
});

// ---------------------------------------------------------------- handover

const staff = [
  { id: 'S01', name: 'Priya Nair', role: 'lead', zoneIds: ['z-markdown'] },
  { id: 'S03', name: 'Mia Lawson', role: 'team', zoneIds: ['z-leafy', 'z-berries'] },
  { id: 'S04', name: 'Josh Kowalski', role: 'team', zoneIds: ['z-leafy', 'z-ground'] },
];
const shifts = [
  { id: 'tue-S01', staffId: 'S01', weekday: 2, start: '06:00', end: '14:30' },
  { id: 'tue-S04', staffId: 'S04', weekday: 2, start: '06:00', end: '14:30' },
  { id: 'tue-S03', staffId: 'S03', weekday: 2, start: '14:00', end: '22:00' },
];

test('current shift start: the earliest start among the shifts on now, else local midnight', () => {
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 15:00'), store }).toISOString(), syd('2026-12-15 14:00'));
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 14:15'), store }).toISOString(), syd('2026-12-15 06:00'));
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 23:00'), store }).toISOString(), syd('2026-12-15 00:00'));
});

const R = (id, fields) => ({ id, status: 'open', createdAt: syd('2026-12-15 16:00'), ...fields });
const handoverReports = [
  R('R1', { type: 'hazard', priority: 'P1', zoneId: 'z-leafy', kind: 'spill', createdAt: syd('2026-12-15 16:40'), dueAt: syd('2026-12-15 16:50'), assigneeId: 'S03' }),
  R('R2', { type: 'gap', priority: 'P2', zoneId: 'z-berries', productId: 'strawberry', dueAt: syd('2026-12-15 17:20') }),
  R('R3', { type: 'gap', priority: 'P3', zoneId: 'z-ground', productId: 'potato', dueAt: syd('2026-12-15 16:30') }),
  R('R4', { type: 'damaged', priority: 'P2', zoneId: 'z-berries', productId: 'strawberry', dueAt: syd('2026-12-15 16:45') }),
  R('R5', { type: 'gap', priority: 'P2', zoneId: 'z-berries', productId: 'strawberry', dueAt: syd('2026-12-15 17:25'), duplicateOf: 'R2' }),
  R('R6', { type: 'gap', priority: 'P3', zoneId: 'z-leafy', productId: 'spinach', status: 'waiting', dueAt: syd('2026-12-15 17:00'), expectedDeliveryAt: syd('2026-12-16 06:00'), orderNote: 'English Spinach: sold out 15:10, order more' }),
  R('R7', { type: 'price', priority: 'P3', zoneId: 'z-ground', productId: 'potato', status: 'done', resolvedAt: syd('2026-12-15 15:00'), resolvedBy: 'S03' }),
  R('R8', { type: 'gap', priority: 'P3', zoneId: 'z-ground', productId: 'potato', status: 'done', resolvedAt: syd('2026-12-15 13:00') }),
  R('R9', { type: 'gap', priority: 'P3', zoneId: 'z-ground', productId: 'potato', status: 'done' }),
  R('R10', { type: 'gap', priority: 'P1', zoneId: 'z-leafy', productId: 'spinach', createdAt: syd('2026-12-15 17:30'), dueAt: syd('2026-12-15 18:00') }),
  R('R11', { type: 'price', priority: 'P3', zoneId: 'z-leafy', productId: 'spinach', dueAt: syd('2026-12-15 20:00') }),
];
const handoverLedger = [
  entry('E1', 'strawberry', 'z-berries', 'damaged_C', 2, 400, 0, '2026-12-15 15:30'),
  entry('E2', 'spinach', 'z-leafy', 'expired', 1, 180, 0, '2026-12-15 13:00'), // previous shift
  entry('E3', 'strawberry', 'z-berries', 'near_expiry', 1, 200, 50, '2026-12-15 17:00'), // now is inclusive
];
const handover = (extra = {}) =>
  shiftHandover({ reports: handoverReports, ledger: handoverLedger, staff, shifts, zones, products, store, now: syd('2026-12-15 17:00'), ...extra });

test('handover: open items by zone, most urgent first, duplicates and future reports left out', () => {
  const h = handover();
  assert.equal(h.since, syd('2026-12-15 14:00'));
  assert.equal(h.now, syd('2026-12-15 17:00'));
  assert.equal(h.openCount, 5);
  assert.equal(h.overdueCount, 3);
  assert.deepEqual(h.openByZone.map((z) => [z.zoneId, z.items.map((i) => i.id)]), [
    ['z-leafy', ['R1', 'R11']],
    ['z-berries', ['R4', 'R2']],
    ['z-ground', ['R3']],
  ]);
  assert.deepEqual(h.openByZone[0].items[0], {
    id: 'R1',
    type: 'hazard',
    priority: 'P1',
    zoneId: 'z-leafy',
    productId: null,
    productName: null,
    assigneeId: 'S03',
    dueAt: syd('2026-12-15 16:50'),
    overdue: true,
    minutesOverdue: 10,
  });
  assert.equal(h.openByZone[1].items[1].overdue, false);
  assert.equal(h.openByZone[1].items[1].minutesOverdue, 0);
  assert.equal(h.openByZone[1].zoneName, 'Berries & Stone Fruit');
});

test('handover: next up is the three most urgent', () => {
  assert.deepEqual(handover().nextUp.map((i) => [i.id, i.priority, i.minutesOverdue]), [
    ['R1', 'P1', 10],
    ['R4', 'P2', 15],
    ['R2', 'P2', 0],
  ]);
});

test('handover: waiting gaps are listed apart, not as open or overdue', () => {
  const h = handover();
  assert.deepEqual(h.waiting, [
    {
      id: 'R6',
      zoneId: 'z-leafy',
      productId: 'spinach',
      productName: 'English Spinach',
      expectedDeliveryAt: syd('2026-12-16 06:00'),
      orderNote: 'English Spinach: sold out 15:10, order more',
    },
  ]);
});

test('handover: completed this shift and this shift\'s shrink', () => {
  const h = handover();
  assert.deepEqual(h.completed, [
    { id: 'R7', type: 'price', zoneId: 'z-ground', productName: 'Washed Potatoes', resolvedAt: syd('2026-12-15 15:00'), resolvedBy: 'S03' },
  ]);
  assert.deepEqual(h.shrink, { shrinkCents: 550, recoveredCents: 50, count: 2 });
  // An explicit start widens the window.
  const day = handover({ since: syd('2026-12-15 06:00') });
  assert.deepEqual(day.completed.map((c) => c.id), ['R8', 'R7']);
  assert.equal(day.shrink.count, 3);
});

test('handover with nobody rostered starts at local midnight', () => {
  const h = shiftHandover({ reports: [], zones, products, store, now: syd('2026-12-15 23:00') });
  assert.equal(h.since, syd('2026-12-15 00:00'));
  assert.equal(h.openCount, 0);
  assert.deepEqual(h.nextUp, []);
});
