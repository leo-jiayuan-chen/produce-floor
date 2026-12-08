import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore } from '../src/domain/seed.js';
import { SAMPLE_FIELDS, sampleReports } from '../src/forge/samples.js';
import { decideReport } from '../src/forge/ops.js';
import { markdownList } from '../src/domain/expiry.js';
import { describeReport, dueState, floorView, handoverView, markdownView, resolveZone, shrinkView, zoneView } from '../src/forge/views.js';

const NOW = '2026-12-02T03:15:00.000Z'; // Wed 14:15 Sydney

function state(now = NOW) {
  const data = createDemoStore({ now, liveSamples: SAMPLE_FIELDS });
  return { ...data, reports: [...data.reports, ...sampleReports(data, now)], config: {} };
}

const isMoney = (m) => m && typeof m.cents === 'number' && /^-?\$[\d,]+\.\d\d$/.test(m.text);

test('zones resolve from ids, codes, names, words and products', () => {
  const s = state();
  assert.equal(resolveZone(s, 'z-berries').id, 'z-berries');
  assert.equal(resolveZone(s, 'berries').id, 'z-berries');
  assert.equal(resolveZone(s, 'CH-A').id, 'z-leafy');
  assert.equal(resolveZone(s, 'citrus').id, 'z-citrus');
  assert.equal(resolveZone(s, 'the leafy greens').id, 'z-leafy');
  assert.equal(resolveZone(s, 'strawberries').id, 'z-berries');
  assert.equal(resolveZone(s, 'bulk bins').id, 'z-ground');
  assert.equal(resolveZone(s, 'deli'), null);
  assert.equal(resolveZone(s, ''), null);
});

test('reports read as short phrases', () => {
  const s = state();
  const text = (pred) => describeReport(s, s.reports.find(pred));
  assert.equal(text((r) => r.productId === 'strawberry' && r.source === 'demo'), '6 punnets Strawberries 250 g, grade C');
  assert.equal(text((r) => r.type === 'gap' && r.productId === 'avocado' && r.source === 'demo'), 'Hass Avocados gap, 3 facings empty');
  assert.equal(text((r) => r.type === 'hazard' && r.source === 'demo'), 'Wet floor');
});

test('the markdown list totals the rows and filters by zone', () => {
  const s = state();
  const all = markdownView(s, { now: NOW });
  assert.ok(all.count > 0);
  assert.equal(all.totalAtCost.cents, all.items.reduce((n, i) => n + i.atCost.cents, 0));
  for (const i of all.items) assert.ok(isMoney(i.atCost) && isMoney(i.recovers) && i.action && i.decision);
  const herbs = markdownView(s, { now: NOW, zone: 'herbs' });
  assert.ok(herbs.items.every((i) => i.zone === 'Multideck: Herbs & Salad Leaves'));
  assert.equal(markdownView(s, { now: NOW, zone: 'deli' }).needZone, true);
});

test('a week in progress is compared with the same days of last week', () => {
  const s = state();
  const week = shrinkView(s, { now: NOW, period: 'week' });
  assert.equal(week.period, 'this week so far');
  assert.equal(week.comparedWith, 'the same days of last week');
  assert.equal(week.daysCounted, 3);
  assert.ok(isMoney(week.shrinkAtCost.now) && isMoney(week.shrinkAtCost.before));
  const full = shrinkView(s, { now: NOW, period: 'last_week' });
  assert.equal(full.period, 'last week');
  assert.equal(full.comparedWith, 'the week before');
  // Same-days figure for last week is part of last week's full total.
  assert.ok(week.shrinkAtCost.before.cents <= full.shrinkAtCost.now.cents);
  assert.equal(shrinkView(s, { now: NOW, period: 'day' }).period, 'today');
});

test('the handover lists what to do first and who is on', () => {
  const s = state();
  const h = handoverView(s, { now: NOW });
  assert.equal(h.doFirst.length, 3);
  assert.equal(h.doFirst[0].priority, 'P1');
  assert.ok(h.onShift.length > 0);
  assert.ok(h.openCount >= 5);
  assert.ok(isMoney(h.shrinkThisShift));
});

test('zone status shows items with their next step; an unknown zone asks back', () => {
  const s = state();
  const z = zoneView(s, { now: NOW, zone: 'berries' });
  assert.equal(z.code, 'F-3');
  const straw = z.items.find((i) => i.what.startsWith('6 punnets Strawberries'));
  assert.equal(straw.nextStep[0].decision, 'dump');
  assert.ok(straw.due.startsWith('overdue') || straw.due.startsWith('due'));
  const ask = zoneView(s, { now: NOW });
  assert.equal(ask.needZone, true);
  assert.equal(ask.zones.length, s.zones.length);
});

test('a suspected duplicate stays on the map, tagged, without counting its stock twice', () => {
  const s = state();
  const straw = s.reports.find((r) => r.productId === 'strawberry' && r.source === 'demo');
  const before = floorView(s, { now: NOW });
  const withDup = { ...s, reports: [...s.reports, { ...straw, id: 'R-9001', createdAt: NOW, duplicateOf: straw.id }] };
  const f = floorView(withDup, { now: NOW });
  assert.equal(f.items.find((i) => i.id === 'R-9001').duplicateOf, straw.id);
  assert.equal(f.kpis.open, before.kpis.open + 1);
  assert.equal(f.kpis.atRisk.cents, before.kpis.atRisk.cents);
  const berries = (v) => v.zones.find((z) => z.id === 'z-berries');
  assert.equal(berries(f).cents, berries(before).cents);
  const z = zoneView(withDup, { now: NOW, zone: 'berries' });
  assert.equal(z.atRisk.cents, zoneView(s, { now: NOW, zone: 'berries' }).atRisk.cents);
  assert.equal(z.items.find((i) => i.ref === 'R-9001').possibleDuplicateOf, straw.id);
  const h = handoverView(withDup, { now: NOW });
  assert.ok(h.openByZone.some((g) => g.items.some((t) => t.startsWith('R-9001') && t.includes(`possible duplicate of ${straw.id}`))));
});

test('once the original is closed, a suspected duplicate counts, alerts and shows on the map like any report', () => {
  const s = state();
  const straw = s.reports.find((r) => r.productId === 'strawberry' && r.source === 'demo');
  const hazard = s.reports.find((r) => r.type === 'hazard' && r.source === 'demo');
  const close = (r) => ({ ...r, status: 'done', resolvedAt: NOW, resolvedBy: 'S01' });
  const strawDup = { ...straw, id: 'R-9001', createdAt: NOW, duplicateOf: straw.id };
  const hazardDup = { ...hazard, id: 'R-9002', createdAt: NOW, duplicateOf: hazard.id };
  const open = { ...s, reports: [...s.reports, strawDup, hazardDup] };
  const closed = { ...s, reports: [...s.reports.map((r) => (r === straw || r === hazard ? close(r) : r)), strawDup, hazardDup] };

  const fOpen = floorView(open, { now: NOW });
  const fClosed = floorView(closed, { now: NOW });
  const item = (f, id) => f.items.find((i) => i.id === id);
  // While the original is open the duplicate is held back.
  assert.equal(item(fOpen, 'R-9001').counted, 0);
  assert.equal(item(fOpen, 'R-9002').spot, null);
  assert.equal(item(fOpen, 'R-9002').heldBack, true);
  // Once it is closed the duplicate stands on its own, still tagged.
  assert.equal(item(fClosed, 'R-9001').counted, strawDup.atRiskCents);
  assert.ok(item(fClosed, 'R-9002').spot);
  assert.equal(item(fClosed, 'R-9002').heldBack, false);
  assert.equal(item(fClosed, 'R-9002').duplicateOf, hazard.issueKey ?? hazard.id);
  const z = zoneView(closed, { now: NOW, zone: straw.zoneId });
  const zNoDup = zoneView({ ...closed, reports: closed.reports.filter((r) => r !== strawDup) }, { now: NOW, zone: straw.zoneId });
  assert.equal(z.atRisk.cents, zNoDup.atRisk.cents + strawDup.atRiskCents);
});

test('quantities on their own carry the unit, also for products sold each', () => {
  const base = state();
  // Six heads of cos lettuce delivered four days ago: last day on the shelf.
  const s = { ...base, batches: [...base.batches, { batchId: 'B-T-cos', productId: 'cos', qty: 6, receivedAt: '2026-11-27T19:00:00.000Z' }] };
  const f = floorView(s, { now: NOW });
  const unit = (id) => s.products.find((p) => p.id === id).unit;
  const each = f.markdown.filter((m) => unit(m.product) === 'each');
  assert.ok(each.some((m) => m.batchId === 'B-T-cos'), 'the test cos batch is on the list');
  for (const m of each) assert.match(m.qty, /^\d+(\.\d+)?( of \d+(\.\d+)?)? each$/, m.productName);
  for (const m of markdownView(s, { now: NOW }).items) assert.match(m.qty, /[a-z]$/, m.product);
});

test("a slow seller's partial row on the floor reads as part of its batch", () => {
  const s = state();
  const f = floorView(s, { now: NOW });
  const list = markdownList({ batches: s.batches, products: s.products, now: NOW, store: s.store });
  const part = list.find((i) => i.reason === 'slow_seller' && i.qty < i.batchQty);
  assert.ok(part, 'the demo has a partial slow seller');
  const row = f.markdown.find((m) => m.batchId === part.batchId);
  assert.match(row.qty, new RegExp(`^${part.qty} of ${part.batchQty} [a-z]+$`));
  const whole = f.markdown.find((m) => m.reason !== 'slow_seller');
  assert.ok(!whole.qty.includes(' of '), whole.qty);
});

test('the floor payload covers every zone and drops finished work', () => {
  const s = state();
  const f = floorView(s, { now: NOW });
  assert.equal(f.store.name, 'Demo Fresh Market');
  assert.ok(f.floor.w > 0 && f.floor.d > 0);
  for (const z of f.zones) assert.ok(z.plate.length === 4 && z.fixture.at.length === 4, z.id);
  assert.equal(f.zones.length, s.zones.length);
  const hazard = f.items.find((i) => i.type === 'hazard');
  assert.ok(Array.isArray(hazard.spot));
  assert.equal(f.zones.find((z) => z.id === 'z-leafy').risk, 'p1');
  assert.equal(f.kpis.open, f.zones.reduce((n, z) => n + z.open, 0));

  const out = decideReport(s, { ref: hazard.key, by: 'S01', at: NOW });
  const after = floorView({ ...s, reports: s.reports.map((r) => (r.id === out.report.id ? out.report : r)) }, { now: NOW });
  assert.ok(!after.items.some((i) => i.key === hazard.key));
});

test('a delivery due on another day says which day, one due today just the time', () => {
  const s = state();
  const waiting = (at) => ({ status: 'waiting', expectedDeliveryAt: at });
  assert.equal(dueState(s, waiting('2026-12-02T19:00:00.000Z'), NOW).at, 'Thu 06:00'); // Thu 06:00 Sydney
  assert.equal(dueState(s, waiting('2026-12-02T06:00:00.000Z'), NOW).at, '17:00'); // later today
  assert.equal(dueState(s, { status: 'waiting' }, NOW).at, null);
});
