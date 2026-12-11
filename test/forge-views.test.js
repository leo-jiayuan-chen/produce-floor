import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore } from '../src/domain/seed.js';
import { SAMPLE_FIELDS, sampleReports } from '../src/forge/samples.js';
import { decideReport } from '../src/forge/ops.js';
import { markdownList } from '../src/domain/expiry.js';
import { describeReport, dueState, durationText, floorView, handoverView, liveReports, markdownView, resolveZone, shrinkView, zoneView } from '../src/forge/views.js';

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
  assert.equal(text((r) => r.productId === 'blueberry' && r.source === 'demo'), '6 punnets Blueberries 125 g, grade C');
  assert.equal(text((r) => r.type === 'gap' && r.productId === 'mango' && r.source === 'demo'), 'Kensington Pride Mangoes gap, 3 facings empty');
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
  assert.match(week.changeLeavesOut, /markdown walk/);
  assert.equal(full.changeLeavesOut, null);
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
  // No map codes ("F-3") in what the agent reads.
  assert.equal(z.zone, 'Chilled Berries & Cherries');
  assert.doesNotMatch(JSON.stringify(z), /"code"|\bF-3\b/);
  const straw = z.items.find((i) => i.what.startsWith('6 punnets Blueberries'));
  assert.equal(straw.nextStep[0].decision, 'dump');
  assert.ok(straw.due.startsWith('overdue') || straw.due.startsWith('due'));
  const ask = zoneView(s, { now: NOW });
  assert.equal(ask.needZone, true);
  assert.deepEqual(ask.zones, s.zones.map((x) => x.name));
  assert.deepEqual(markdownView(s, { now: NOW, zone: 'deli' }).zones, s.zones.map((x) => x.name));
});

test('long waits read in hours and days, not thousands of minutes', () => {
  assert.equal(durationText(0), '0 min');
  assert.equal(durationText(59), '59 min');
  assert.equal(durationText(60), '1 h');
  assert.equal(durationText(125), '2 h 5 min');
  assert.equal(durationText(24 * 60 - 1), '23 h 59 min');
  assert.equal(durationText(24 * 60), '1 day');
  assert.equal(durationText(10420), '7 days 5 h');
  assert.equal(durationText(2 * 24 * 60 + 30), '2 days');
  const s = state();
  const hazard = s.reports.find((r) => r.type === 'hazard' && r.source === 'demo');
  const late = { ...hazard, dueAt: new Date(Date.parse(NOW) - 10420 * 60_000).toISOString() };
  assert.deepEqual(dueState(s, late, NOW), { s: 'over', at: dueState(s, late, NOW).at, late: 10420, lateText: '7 days 5 h' });
  const withLate = { ...s, reports: s.reports.map((r) => (r === hazard ? late : r)) };
  const zone = zoneView(withLate, { now: NOW, zone: hazard.zoneId });
  assert.equal(zone.items.find((i) => i.ref === hazard.id).due, 'overdue by 7 days 5 h');
  const f = floorView(withLate, { now: NOW });
  assert.equal(f.kpis.longestOverdue, '7 days 5 h');
  assert.ok(handoverView(withLate, { now: NOW }).openByZone.some((g) => g.items.some((t) => t.includes('7 days 5 h overdue'))));
});

test('damage per product counts each report once and lists suspected repeats apart', () => {
  const s = state();
  const blue = s.reports.find((r) => r.productId === 'blueberry' && r.source === 'demo');
  const repeat = { ...blue, id: 'R-9001', createdAt: NOW, duplicateOf: blue.id };
  const second = { ...blue, id: 'R-9002', createdAt: NOW, qty: 2 };
  const z = zoneView({ ...s, reports: [...s.reports, repeat, second] }, { now: NOW, zone: 'berries' });
  const row = z.damagedByProduct.find((p) => p.product === 'Blueberries 125 g');
  assert.deepEqual(row, { product: 'Blueberries 125 g', qty: '8 punnets', reports: [blue.id, 'R-9002'], possibleDuplicates: ['R-9001'] });
  // Once the original is closed, the repeat stands on its own.
  const closed = { ...s, reports: [...s.reports.map((r) => (r === blue ? { ...r, status: 'done', resolvedAt: NOW } : r)), repeat] };
  assert.deepEqual(zoneView(closed, { now: NOW, zone: 'berries' }).damagedByProduct.find((p) => p.product === 'Blueberries 125 g'),
    { product: 'Blueberries 125 g', qty: '6 punnets', reports: ['R-9001'], possibleDuplicates: [] });
});

test('a suspected duplicate stays on the map, tagged, without counting its stock twice', () => {
  const s = state();
  const straw = s.reports.find((r) => r.productId === 'blueberry' && r.source === 'demo');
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
  const straw = s.reports.find((r) => r.productId === 'blueberry' && r.source === 'demo');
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
  assert.equal(dueState(s, waiting('2026-12-02T06:00:00.000Z'), NOW).due, false);
  assert.equal(dueState(s, waiting('2026-12-01T19:00:00.000Z'), NOW).due, true); // was due 06:00 this morning
});

// Round 2 mutation tests (test/MUTATIONS.md, rows 64-214).

const minutesFromNow = (min) => new Date(Date.parse(NOW) + min * 60000).toISOString();

test('ten minutes or less is soon; overdue counts the minutes past', () => {
  const s = state();
  assert.equal(dueState(s, { status: 'open', dueAt: minutesFromNow(10) }, NOW).s, 'soon');
  assert.equal(dueState(s, { status: 'open', dueAt: minutesFromNow(11) }, NOW).s, 'ok');
  const late = dueState(s, { status: 'open', dueAt: minutesFromNow(-5) }, NOW);
  assert.equal(late.s, 'over');
  assert.equal(late.late, 5);
});

test('an open report due on another day says which day, also one overdue since yesterday', () => {
  const s = state();
  assert.equal(dueState(s, { status: 'open', dueAt: '2026-12-02T21:00:00.000Z' }, NOW).at, 'Thu 08:00'); // next shift
  assert.equal(dueState(s, { status: 'open', dueAt: minutesFromNow(30) }, NOW).at, '14:45');
  assert.equal(dueState(s, { status: 'open', dueAt: '2026-12-01T00:00:00.000Z' }, NOW).at, 'Tue 11:00');
});

test('within a priority, the report due first comes first', () => {
  const s = state();
  const base = s.reports.find((r) => r.type === 'price' && r.source === 'demo' && r.status === 'open');
  const later = { ...base, id: 'R-9101', priority: 'P3', dueAt: minutesFromNow(30) };
  const sooner = { ...base, id: 'R-9102', priority: 'P3', dueAt: minutesFromNow(20) };
  const live = liveReports({ ...s, reports: [...s.reports, later, sooner] });
  assert.deepEqual(live.map((r) => r.id).filter((id) => id.startsWith('R-91')), ['R-9102', 'R-9101']);
  // And the most urgent priority first: the floor's list and the agent's rows follow this order.
  const ranks = live.map((r) => ['P1', 'P2', 'P3', 'P4'].indexOf(r.priority));
  assert.equal(live[0].priority, 'P1');
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
});

test('a gap parked until the delivery stays on the floor as waiting, not open', () => {
  const s = state();
  const gap = s.reports.find((r) => r.type === 'gap' && r.source === 'demo' && r.status === 'open');
  const parked = decideReport(s, { ref: gap.id, decision: 'out_until_delivery', by: 'S01', at: NOW }).report;
  const s2 = { ...s, reports: s.reports.map((r) => (r.id === gap.id ? parked : r)) };
  const before = floorView(s, { now: NOW });
  const f = floorView(s2, { now: NOW });
  const item = f.items.find((i) => i.id === gap.id);
  assert.equal(item.status, 'waiting');
  assert.equal(item.due.s, 'paused');
  assert.equal(f.kpis.waiting, before.kpis.waiting + 1);
  assert.equal(f.kpis.open, before.kpis.open - 1);
  assert.equal(f.kpis.open, f.zones.reduce((n, z) => n + z.open, 0));
  const z = zoneView(s2, { now: NOW, zone: gap.zoneId });
  assert.equal(z.openCount, zoneView(s, { now: NOW, zone: gap.zoneId }).openCount - 1);
  assert.ok(z.items.some((i) => i.ref === gap.id && i.due.startsWith('waiting for delivery')));
});

test('a word several zones share asks back instead of guessing', () => {
  const s = state();
  assert.equal(resolveZone(s, 'multideck'), null);
  assert.equal(markdownView(s, { now: NOW, zone: 'multideck' }).needZone, true);
});

test('a markdown row on its last day says so', () => {
  const base = state();
  const s = { ...base, batches: [...base.batches, { batchId: 'B-T-cos', productId: 'cos', qty: 6, receivedAt: '2026-11-27T19:00:00.000Z' }] };
  assert.equal(markdownView(s, { now: NOW }).items.find((i) => i.batchId === 'B-T-cos').why, 'Last day on shelf');
});

test('last week runs Monday to Sunday night; empty shelves show their lost sales and how many', () => {
  const s = state();
  const last = shrinkView(s, { now: NOW, period: 'last_week' });
  assert.match(last.from, /^Mon /);
  assert.match(last.to, /^Sun .* 23:59$/);
  const week = shrinkView(s, { now: NOW, period: 'week' });
  const gaps = week.byReason.find((r) => r.reason === 'Empty shelf (lost sales)');
  assert.ok(gaps, 'lost sales are listed even with no shrink');
  assert.ok(gaps.lostSales.cents > 0);
  assert.ok(gaps.count > 0);
});

test('the floor page is told which project it is connected to', () => {
  const s = state();
  assert.deepEqual(floorView(s, { now: NOW, config: { projectKey: 'PF', projectId: '10000' } }).project, { key: 'PF', name: 'PF', id: '10000', portalId: null });
  assert.equal(floorView(s, { now: NOW, config: { projectKey: 'PF', projectId: '10000', serviceDeskId: '3' } }).project.portalId, '3');
  assert.equal(floorView(s, { now: NOW }).project, null);
});

test('early on a Monday, before anything is booked this week, the floor shows last week instead of zeros', () => {
  const monday = '2026-11-29T16:00:00.000Z'; // Mon 30 Nov 03:00 Sydney
  const early = floorView(state(monday), { now: monday });
  assert.equal(early.shrink.period, 'last week');
  assert.match(early.shrink.from, /^Mon 23 Nov/);
  assert.ok(early.shrink.shrinkAtCost.now.cents > 0);
  assert.equal(early.shrink.comparedWith, 'the week before');
  // Once something is booked, it is this week again.
  assert.equal(floorView(state(), { now: NOW }).shrink.period, 'this week so far');
});
