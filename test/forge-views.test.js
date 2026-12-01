import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore } from '../src/domain/seed.js';
import { sampleReports } from '../src/forge/samples.js';
import { decideReport } from '../src/forge/ops.js';
import { describeReport, floorView, handoverView, markdownView, resolveZone, shrinkView, zoneView } from '../src/forge/views.js';

const NOW = '2026-12-02T03:15:00.000Z'; // Wed 14:15 Sydney

function state(now = NOW) {
  const data = createDemoStore({ now });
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
  assert.ok(herbs.items.every((i) => i.zone === 'Multideck: Herbs & Salad'));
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
