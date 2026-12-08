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

test('gap lost sales: a request reopened after being closed loses nothing for the time it was closed', () => {
  // Raised 10:00, closed 11:00, reopened 13:00, still open at 14:00: two hours lost, not four.
  const reopened = { ...gap('G1', '2026-12-15 10:00'), closedSpans: [{ from: syd('2026-12-15 11:00'), to: syd('2026-12-15 13:00') }] };
  assert.equal(gapLostSalesCents(reopened, strawberry, { now: syd('2026-12-15 14:00'), store }), 2 * 3192);
});

test('gap lost sales: duplicates and other report types count nothing', () => {
  assert.equal(gapLostSalesCents(gap('G1', '2026-12-15 10:00', '2026-12-15 11:00', { duplicateOf: 'G0' }), strawberry, { now: LATER, store }), 0);
  assert.equal(gapLostSalesCents({ ...gap('G1', '2026-12-15 10:00', '2026-12-15 11:00'), type: 'damaged' }, strawberry, { now: LATER, store }), 0);
});

test('gap lost sales: an unresolved gap counts up to now; a window clips it', () => {
  const open = gap('G1', '2026-12-15 10:00');
  assert.equal(gapLostSalesCents(open, strawberry, { now: syd('2026-12-15 10:30'), store }), 1596);
  assert.equal(gapLostSalesCents({ ...open, status: 'waiting' }, strawberry, { now: syd('2026-12-15 10:30'), store }), 1596);
  // Waiting for a delivery that is now due: the shelf is empty until someone closes it, and closing it
  // later does not jump the figure, since it was counting all along.
  const waiting = { ...open, status: 'waiting', expectedDeliveryAt: syd('2026-12-15 10:30') };
  assert.equal(gapLostSalesCents(waiting, strawberry, { now: syd('2026-12-15 11:00'), store }), 3192);
  assert.equal(gapLostSalesCents({ ...waiting, status: 'done', resolvedAt: syd('2026-12-15 11:00') }, strawberry, { now: syd('2026-12-17 12:00'), store }), 3192);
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
  // Last week. Wed 16 Dec 10:00 is compared with Mon 7 Dec 00:00 - Wed 9 Dec 10:00.
  entry('P1', 'strawberry', 'z-berries', 'damaged_C', 5, 1000, 0, '2026-12-09 09:59'),
  entry('P2', 'potato', 'z-ground', 'damaged_B', 2, 300, 100, '2026-12-08 15:00'),
  entry('P3', 'spinach', 'z-leafy', 'expired', 3, 540, 0, '2026-12-09 10:00'), // the same time last week: not compared yet
  entry('P4', 'strawberry', 'z-berries', 'damaged_C', 1, 200, 0, '2026-12-13 23:59'),
];
const reports = [
  gap('G1', '2026-12-15 09:00', '2026-12-15 10:00'), // $31.92
  gap('G2', '2026-12-15 09:05', '2026-12-15 10:00', { duplicateOf: 'G1' }),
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
  // The change figures leave out today's markdown walk (L2) while the day runs; the totals keep it.
  assert.equal(r.comparableTotals.shrinkCents, 2360);
  assert.deepEqual(r.comparison.shrinkCents, { current: 2360, previous: 1200, diff: 1160, pct: 96.7 });
  // Last week had no gap lost sales: no percentage.
  assert.deepEqual(r.comparison.lostSalesCents, { current: 4065, previous: 0, diff: 4065, pct: null });
  assert.deepEqual(r.comparison.kg, { current: 7.2, previous: 3.3, diff: 3.9, pct: 118.2 });
  assert.deepEqual(r.comparison.count, { current: 3, previous: 2, diff: 1, pct: 50 });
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
  assert.equal(berries.change.shrinkCents.pct, 100); // L1 against P1; today's walk (L2) not compared yet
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

test('shrink report top products: lines with shrink or lost sales, capped at topN', () => {
  const r = week();
  assert.deepEqual(r.topProducts.map((p) => [p.productId, p.shrinkCents, p.kg]), [
    ['strawberry', 2500, 4],
    ['spinach', 360, 0.7],
    ['potato', 0, 4], // no shrink (value bags covered cost) but a gap
  ]);
  assert.equal(r.topProducts[0].lostSalesCents, 3192);
  assert.equal(r.topProducts[2].lostSalesCents, 873);
  assert.equal(r.topProducts[0].zoneId, 'z-berries');
  const top1 = shrinkReport({ ledger, reports, products, zones, store, now: NOW, topN: 1 });
  assert.deepEqual(top1.topProducts.map((p) => p.productId), ['strawberry']);
});

test('shrink report for a day compares with the day before', () => {
  const r = shrinkReport({ ledger, reports, products, zones, store, period: 'day', now: NOW });
  assert.equal(r.range.label, '2026-12-16');
  assert.equal(r.totals.shrinkCents, 500);
  assert.equal(r.totals.lostSalesCents, 873);
  // Yesterday's walk (L4) and today's (L2) are both left out of the change while today runs.
  assert.equal(r.previousTotals.shrinkCents, 0);
  assert.equal(r.previousTotals.lostSalesCents, 3192);
  assert.equal(r.comparableTotals.shrinkCents, 0);
  assert.equal(r.comparison.shrinkCents.pct, null);
  assert.equal(r.previousRange.walkLeftOut, true);
});

test('a period in progress is compared with the same stretch of the one before', () => {
  const r = week();
  assert.equal(r.previousRange.partial, true);
  assert.equal(r.previousRange.start, syd('2026-12-07 00:00'));
  assert.equal(r.previousRange.end, syd('2026-12-09 10:00'));
  // P3 (the same time last week) and P4 (later that week) are not in it.
  const by = Object.fromEntries(r.byReason.map((x) => [x.reason, x]));
  assert.equal(by.expired.change.shrinkCents.previous, 0);
  const day = shrinkReport({ ledger, reports, products, zones, store, period: 'day', now: NOW });
  assert.equal(day.previousRange.partial, true);
  assert.equal(day.previousRange.end, syd('2026-12-15 10:00'));
  assert.equal(day.previousTotals.count, 0); // L3 at 12:00 is after the cut; L4 at 07:30 is that day's walk
});

test('while a day runs, its markdown walk is left out of the change on both sides, booked or not', () => {
  const l = [
    entry('Y1', 'strawberry', 'z-berries', 'near_expiry', 6, 5000, 2000, '2026-12-15 07:30'), // yesterday's walk
    entry('Y2', 'potato', 'z-ground', 'damaged_B', 2, 1000, 0, '2026-12-15 08:00'),
    entry('T1', 'potato', 'z-ground', 'damaged_B', 4, 2000, 0, '2026-12-16 08:00'),
    entry('W1', 'spinach', 'z-leafy', 'expired', 1, 400, 0, '2026-12-08 07:30'), // last Tuesday's walk
    entry('W2', 'spinach', 'z-leafy', 'expired', 1, 700, 0, '2026-12-09 07:30'), // last Wednesday's walk
  ];
  const day = shrinkReport({ ledger: l, products, zones, store, period: 'day', now: NOW });
  assert.equal(day.previousTotals.shrinkCents, 1000); // Y2 only
  assert.equal(day.comparableTotals.shrinkCents, 2000);
  // Last week: Monday and Tuesday keep their walks; only Wednesday's is left out.
  const week = shrinkReport({ ledger: l, products, zones, store, period: 'week', now: NOW });
  assert.equal(week.previousTotals.shrinkCents, 400);
  // Booking one row of today's walk changes the total, not the comparison: no jump.
  const walked = [...l, entry('T2', 'strawberry', 'z-berries', 'slow_seller', 3, 600, 300, '2026-12-16 07:40')];
  const after = shrinkReport({ ledger: walked, products, zones, store, period: 'day', now: NOW });
  assert.equal(after.totals.shrinkCents, 2300);
  assert.equal(after.comparableTotals.shrinkCents, 2000);
  assert.equal(after.previousTotals.shrinkCents, 1000);
  assert.equal(shrinkReport({ ledger: walked, products, zones, store, period: 'week', now: NOW }).previousTotals.shrinkCents, 400);
  // A finished day compares in full.
  const yesterday = shrinkReport({ ledger: l, products, zones, store, period: 'day', now: NOW, offset: -1 });
  assert.equal(yesterday.totals.shrinkCents, 4000);
  assert.equal(yesterday.comparableTotals.shrinkCents, 4000);
  assert.equal(yesterday.previousRange.walkLeftOut, false);
});

test('a finished period is compared with the whole one before', () => {
  const last = shrinkReport({ ledger, reports, products, zones, store, period: 'week', now: NOW, offset: -1 });
  assert.equal(last.range.label, 'week of 2026-12-07');
  assert.equal(last.totals.shrinkCents, 1000 + 200 + 540 + 200);
  assert.equal(last.previousRange.partial, false);
  assert.equal(last.previousRange.label, 'week of 2026-11-30');
  assert.equal(last.previousRange.end, last.range.start);
});

test('the same time last week goes by the wall clock across a daylight saving change', () => {
  // Daylight saving ends Sun 4 Apr 2027 at 03:00 (UTC+11 to UTC+10).
  const now = new Date('2027-04-04T12:00:00+10:00').toISOString();
  const l = [
    entry('D1', 'potato', 'z-ground', 'damaged_C', 1, 150, 0, '2027-03-28 11:30'),
    entry('D2', 'potato', 'z-ground', 'damaged_C', 1, 150, 0, '2027-03-28 12:30'),
  ];
  const r = shrinkReport({ ledger: l, products, zones, store, period: 'week', now });
  assert.equal(r.previousRange.end, syd('2027-03-28 12:00'));
  assert.equal(r.previousTotals.count, 1);
});

test('ledger entries after now are not counted yet', () => {
  const later = [...ledger, entry('F1', 'strawberry', 'z-berries', 'damaged_C', 3, 600, 0, '2026-12-17 09:00')];
  const r = shrinkReport({ ledger: later, reports, products, zones, store, period: 'week', now: NOW });
  assert.deepEqual(r.totals, week().totals);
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

test('current shift start: the earliest start among the shifts on now or just ended, else the last one on', () => {
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 15:01'), store }).toISOString(), syd('2026-12-15 14:00'));
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 14:15'), store }).toISOString(), syd('2026-12-15 06:00'));
  // Nobody on: the last shift that was on, not midnight; with no shifts at all, midnight.
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 23:00'), store }).toISOString(), syd('2026-12-15 14:00'));
  assert.equal(currentShiftStart({ staff, shifts: [], now: syd('2026-12-15 23:00'), store }).toISOString(), syd('2026-12-15 00:00'));
  // Exactly half an hour after the end still counts.
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 15:00'), store }).toISOString(), syd('2026-12-15 06:00'));
  // Just after a shift ends, its handover still covers that shift.
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 22:10'), store }).toISOString(), syd('2026-12-15 14:00'));
  assert.equal(currentShiftStart({ staff, shifts, now: syd('2026-12-15 14:45'), store }).toISOString(), syd('2026-12-15 06:00'));
  const night = [...shifts, { id: 'tue-S04n', staffId: 'S04', weekday: 2, start: '22:00', end: '04:00' }];
  assert.equal(currentShiftStart({ staff, shifts: night, now: syd('2026-12-15 22:00'), store }).toISOString(), syd('2026-12-15 14:00'));
  assert.equal(currentShiftStart({ staff, shifts: night, now: syd('2026-12-15 22:31'), store }).toISOString(), syd('2026-12-15 22:00'));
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

test('handover: open items by zone, most urgent first, suspected duplicates tagged, future reports left out', () => {
  const h = handover();
  assert.equal(h.since, syd('2026-12-15 14:00'));
  assert.equal(h.now, syd('2026-12-15 17:00'));
  assert.equal(h.openCount, 6);
  assert.equal(h.overdueCount, 3);
  assert.deepEqual(h.openByZone.map((z) => [z.zoneId, z.items.map((i) => i.id)]), [
    ['z-leafy', ['R1', 'R11']],
    ['z-berries', ['R4', 'R2', 'R5']],
    ['z-ground', ['R3']],
  ]);
  assert.equal(h.openByZone[1].items[2].duplicateOf, 'R2');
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
    duplicateOf: null,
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
      duplicateOf: null,
    },
  ]);
});

test('handover: a suspected duplicate stays listed until closed; next up skips it while the original is open', () => {
  const extra = [
    R('R12', { type: 'hazard', priority: 'P1', zoneId: 'z-leafy', kind: 'spill', createdAt: syd('2026-12-15 16:45'), dueAt: syd('2026-12-15 16:55'), duplicateOf: 'R1' }),
    R('R13', { type: 'gap', priority: 'P3', zoneId: 'z-leafy', productId: 'spinach', status: 'waiting', dueAt: syd('2026-12-15 17:05'), duplicateOf: 'R6' }),
  ];
  const at = syd('2026-12-15 17:00');
  const h = shiftHandover({ reports: [...handoverReports, ...extra], ledger: handoverLedger, staff, shifts, zones, products, store, now: at });
  assert.ok(h.openByZone[0].items.some((i) => i.id === 'R12' && i.duplicateOf === 'R1'));
  assert.deepEqual(h.nextUp.map((i) => i.id), ['R1', 'R4', 'R2']);
  assert.deepEqual(h.waiting.map((w) => [w.id, w.duplicateOf]), [['R13', 'R6'], ['R6', null]]);
  // Once the original is closed the duplicate is work of its own.
  const closed = handoverReports.map((r) => (r.id === 'R1' ? { ...r, status: 'done', resolvedAt: syd('2026-12-15 16:52') } : r));
  const h2 = shiftHandover({ reports: [...closed, ...extra], ledger: handoverLedger, staff, shifts, zones, products, store, now: at });
  assert.deepEqual(h2.nextUp.map((i) => i.id), ['R12', 'R4', 'R2']);
});

test('handover: a report without a priority or due time sorts last instead of failing', () => {
  const odd = [
    R('U1', { type: 'price', zoneId: 'z-leafy', productId: 'spinach' }),
    R('U2', { type: 'gap', priority: 'P1', zoneId: 'z-leafy', productId: 'spinach' }),
    R('U3', { type: 'gap', priority: 'P1', zoneId: 'z-leafy', productId: 'spinach', dueAt: syd('2026-12-15 17:10') }),
  ];
  const h = shiftHandover({ reports: odd, staff, shifts, zones, products, store, now: syd('2026-12-15 17:00') });
  assert.deepEqual(h.nextUp.map((i) => i.id), ['U3', 'U2', 'U1']);
  assert.equal(h.nextUp[2].dueAt, null);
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
