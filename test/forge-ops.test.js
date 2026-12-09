import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore } from '../src/domain/seed.js';
import { markdownList } from '../src/domain/expiry.js';
import { isUnresolved } from '../src/domain/triage.js';
import { sampleReports, SAMPLE_DRAFTS, SAMPLE_FIELDS } from '../src/forge/samples.js';
import { actingStaffId, batchDecisions, decideBatch, decideReport, findReport, reportDecisions } from '../src/forge/ops.js';

const NOW = '2026-12-02T03:15:00.000Z'; // Wed 2 Dec 14:15 in Sydney

function state(now = NOW) {
  const data = createDemoStore({ now, liveSamples: SAMPLE_FIELDS });
  const samples = sampleReports(data, now);
  return { ...data, reports: [...data.reports, ...samples], config: {}, samples };
}

test('sample reports are fresh, open and triaged at their own creation time', () => {
  const s = state();
  assert.equal(s.samples.length, SAMPLE_DRAFTS.length);
  for (const r of s.samples) {
    assert.equal(r.status, 'open');
    assert.ok(Date.parse(r.createdAt) < Date.parse(NOW));
    assert.ok(r.priority && r.dueAt);
  }
  const hazard = s.samples.find((r) => r.type === 'hazard');
  assert.equal(hazard.priority, 'P1');
  const ids = new Set(s.reports.map((r) => r.id));
  assert.equal(ids.size, s.reports.length, 'sample ids do not collide with seeded ones');
});

test('a hazard closes with one decision and leaves no ledger entry', () => {
  const s = state();
  const hazard = s.samples.find((r) => r.type === 'hazard');
  assert.deepEqual(reportDecisions(s, hazard).map((d) => d.label), ['Mop + sign']);
  const out = decideReport(s, { ref: hazard.id, by: 'S01', at: NOW, ledgerId: 'L-T1' });
  assert.equal(out.report.status, 'done');
  assert.equal(out.ledgerEntry, null);
  assert.equal(isUnresolved(out.report), false);
});

test('grade C damage can only be dumped and books the full cost as shrink', () => {
  const s = state();
  const straw = s.samples.find((r) => r.productId === 'blueberry');
  assert.deepEqual(reportDecisions(s, straw).map((d) => d.key), ['dump']);
  assert.throws(() => decideReport(s, { ref: straw.id, decision: 'markdown50', by: 'S01', at: NOW, ledgerId: 'L-T2' }), RangeError);
  const out = decideReport(s, { ref: straw.id, by: 'S01', at: NOW, ledgerId: 'L-T2' });
  assert.equal(out.ledgerEntry.action, 'dump');
  assert.equal(out.ledgerEntry.shrinkCents, straw.atRiskCents);
  assert.equal(out.report.ledgerId, 'L-T2');
});

test('the recommended option comes first for graded damage', () => {
  const s = state();
  const banana = s.samples.find((r) => r.productId === 'truss-tomato');
  const keys = reportDecisions(s, banana).map((d) => d.key);
  assert.equal(keys[0], banana.recommendation.key);
  assert.ok(!keys.includes('dump'));
});

test('a suspected duplicate closes as a duplicate first, with no second write-off', () => {
  const s = state();
  const straw = s.samples.find((r) => r.productId === 'blueberry');
  const dup = { ...straw, id: 'R-9001', duplicateOf: straw.id };
  s.reports.push(dup);
  assert.deepEqual(reportDecisions(s, dup).map((d) => d.key), ['duplicate', 'dump']);
  const out = decideReport(s, { ref: 'R-9001', by: 'S01', at: NOW, ledgerId: 'L-T9' });
  assert.equal(out.report.status, 'done');
  assert.equal(out.report.resolution, 'duplicate');
  assert.equal(out.ledgerEntry, null);
  // Once the original is closed, the duplicate's own actions come first.
  const closed = { ...s, reports: s.reports.map((r) => (r.id === straw.id ? { ...r, status: 'done', resolvedAt: NOW } : r)) };
  assert.deepEqual(reportDecisions(closed, dup).map((d) => d.key), ['dump', 'duplicate']);
});

test('acting on a suspected duplicate as a report of its own clears the duplicate link', () => {
  const s = state();
  const gap = s.samples.find((r) => r.type === 'gap');
  const dup = { ...gap, id: 'R-9003', duplicateOf: gap.id };
  s.reports.push(dup);
  const out = decideReport(s, { ref: 'R-9003', decision: 'restock', by: 'S01', at: NOW });
  assert.equal(out.report.duplicateOf, undefined);
  const asDup = decideReport(s, { ref: 'R-9003', decision: 'duplicate', by: 'S01', at: NOW });
  assert.equal(asDup.report.duplicateOf, gap.id);
});

test('a gap can be parked until the delivery and later restocked', () => {
  const s = state();
  const gap = s.samples.find((r) => r.type === 'gap');
  const parked = decideReport(s, { ref: gap.id, decision: 'out_until_delivery', by: 'S03', at: NOW });
  assert.equal(parked.report.status, 'waiting');
  const s2 = { ...s, reports: s.reports.map((r) => (r.id === gap.id ? parked.report : r)) };
  assert.deepEqual(reportDecisions(s2, parked.report).map((d) => d.key), ['restock']);
  const done = decideReport(s2, { ref: gap.id, by: 'S03', at: NOW });
  assert.equal(done.report.status, 'done');
});

test('a done report cannot be decided twice; unknown refs are rejected', () => {
  const s = state();
  const done = s.reports.find((r) => r.status === 'done');
  assert.throws(() => decideReport(s, { ref: done.id, by: 'S01', at: NOW }), /already done/);
  assert.throws(() => decideReport(s, { ref: 'R-9999', by: 'S01', at: NOW }), /No report/);
});

test('Jira keys are found case-insensitively', () => {
  const s = state();
  s.reports.push({ ...s.samples[0], id: 'PD-7', issueKey: 'PD-7' });
  assert.equal(findReport(s, 'pd-7').id, 'PD-7');
});

test('acting on a markdown batch writes a ledger entry and takes the batch off the list', () => {
  const s = state();
  const list = markdownList({ batches: s.batches, products: s.products, now: NOW, store: s.store });
  assert.ok(list.length > 0);
  const item = list[0];
  const options = batchDecisions(s, item);
  assert.ok(options.length > 0);
  const out = decideBatch(s, { batchId: item.batchId, by: 'S01', at: NOW, ledgerId: 'L-T3' });
  assert.equal(out.ledgerEntry.batchId, item.batchId);
  assert.equal(out.batches.length, s.batches.length - 1);
  const after = markdownList({ batches: out.batches, products: s.products, now: NOW, store: s.store });
  assert.ok(!after.some((i) => i.batchId === item.batchId));
});

test("acting on a slow seller's excess marks down only that part; the rest stays on the shelf", () => {
  const s = state();
  const list = markdownList({ batches: s.batches, products: s.products, now: NOW, store: s.store });
  const item = list.find((i) => i.reason === 'slow_seller' && i.qty < i.batchQty);
  assert.ok(item, 'the demo has a slow seller marked down in part');
  const out = decideBatch(s, { batchId: item.batchId, by: 'S01', at: NOW, ledgerId: 'L-T4' });
  assert.equal(out.ledgerEntry.qty, item.qty);
  assert.equal(out.batches.length, s.batches.length);
  const left = out.batches.find((b) => b.batchId === item.batchId);
  assert.ok(Math.abs(left.qty - (item.batchQty - item.qty)) < 1e-9, `${left.qty} left of ${item.batchQty}`);
  // What is left sells in time, so the batch is off the list.
  const after = markdownList({ batches: out.batches, products: s.products, now: NOW, store: s.store });
  assert.ok(!after.some((i) => i.batchId === item.batchId));
});

test('the acting staff member comes from the account map, else the lead on shift', () => {
  const s = state();
  assert.equal(actingStaffId({ ...s, config: { staffAccounts: { S05: 'acc-1' } } }, { accountId: 'acc-1', now: NOW }), 'S05');
  const lead = actingStaffId(s, { accountId: 'nobody', now: NOW });
  assert.equal(s.staff.find((m) => m.id === lead).role, 'lead');
});

test('a live sample is never a repeat of an older demo report, whatever time the demo is set up', () => {
  // These set-up times used to put the strawberry or banana sample on top of an open history report.
  for (const local of ['2026-12-03T12:00', '2026-12-09T14:20', '2026-12-12T14:00', '2026-12-12T14:20']) {
    const now = new Date(`${local}:00+11:00`).toISOString();
    const data = createDemoStore({ now, liveSamples: SAMPLE_FIELDS });
    const history = new Set(data.reports.map((r) => r.id));
    for (const s of sampleReports(data, now)) assert.ok(!history.has(s.duplicateOf), `${local}: ${s.productId ?? s.zoneId} repeats ${s.duplicateOf}`);
  }
});

// Round 2 mutation tests (test/MUTATIONS.md, rows 64-214).

test('with team members listed first on shift, the lead is still the one recorded', () => {
  const s = state();
  // Fri 4 Dec 14:30 in Sydney: S03 and S06 (team) and S07 (lead) are on.
  assert.equal(actingStaffId(s, { accountId: 'nobody', now: '2026-12-04T03:30:00.000Z' }), 'S07');
});

test('a ref typed with spaces still finds the report; a done report offers no decisions', () => {
  const s = state();
  s.reports.push({ ...s.samples[0], id: 'PD-7', issueKey: 'PD-7' });
  assert.equal(findReport(s, '  pd-7 ').id, 'PD-7');
  const done = s.reports.find((r) => r.status === 'done');
  assert.deepEqual(reportDecisions(s, done), []);
});

test('a gap with nothing left suggests waiting for the delivery first', () => {
  const s = state();
  const gap = s.samples.find((r) => r.type === 'gap');
  const empty = { ...gap, recommendation: { action: 'out_until_delivery' } };
  assert.deepEqual(reportDecisions(s, empty).map((d) => d.key), ['out_until_delivery', 'restock']);
  assert.deepEqual(reportDecisions(s, gap).map((d) => d.key), ['restock', 'out_until_delivery']);
});

test('the decision is kept on the report, and a write-off from a Jira request carries its key', () => {
  const s = state();
  const straw = s.samples.find((r) => r.productId === 'blueberry');
  s.reports = s.reports.map((r) => (r.id === straw.id ? { ...r, issueKey: 'PF-3' } : r));
  const out = decideReport(s, { ref: 'pf-3', by: 'S01', at: NOW, ledgerId: 'L-T5' });
  assert.equal(out.report.decision, 'dump');
  assert.equal(out.ledgerEntry.issueKey, 'PF-3');
});
