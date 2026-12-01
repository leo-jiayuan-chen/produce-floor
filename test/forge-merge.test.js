import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeLedger, mergeReports } from '../src/forge/merge.js';

const rep = (id, createdAt, extra = {}) => ({ id, createdAt, status: 'open', ...extra });

test('mergeReports: a live record replaces the history copy and the result is in time order', () => {
  const history = [rep('R-0001', '2026-12-01T01:00:00Z'), rep('R-0002', '2026-12-01T03:00:00Z')];
  const live = [rep('R-0001', '2026-12-01T01:00:00Z', { status: 'done' }), rep('PF-1', '2026-12-01T02:00:00Z', { issueKey: 'PF-1' })];
  const out = mergeReports(history, live);
  assert.deepEqual(out.map((r) => r.id), ['R-0001', 'PF-1', 'R-0002']);
  assert.equal(out[0].status, 'done');
});

test('mergeReports: a Jira report kept across a reseed drops a duplicate link to a report that is gone', () => {
  // PF-1 was triaged against the old seed, where R-0644 existed. The new seed stops at R-0625.
  const history = [rep('R-0625', '2026-12-01T19:00:00Z')];
  const live = [rep('PF-1', '2026-12-01T19:30:00Z', { issueKey: 'PF-1', duplicateOf: 'R-0644' })];
  const [, pf1] = mergeReports(history, live);
  assert.equal(pf1.id, 'PF-1');
  assert.equal(pf1.duplicateOf, undefined);
  assert.equal(live[0].duplicateOf, 'R-0644', 'the stored record is not mutated');
});

test('mergeReports: a duplicate link to a report that still exists is kept', () => {
  const history = [rep('R-0620', '2026-12-01T18:00:00Z')];
  const live = [
    rep('R-0626', '2026-12-01T18:30:00Z', { duplicateOf: 'R-0620' }),
    rep('PF-2', '2026-12-01T19:00:00Z', { issueKey: 'PF-2', duplicateOf: 'R-0626' }),
  ];
  const out = mergeReports(history, live);
  assert.equal(out.find((r) => r.id === 'R-0626').duplicateOf, 'R-0620');
  assert.equal(out.find((r) => r.id === 'PF-2').duplicateOf, 'R-0626');
});

test('mergeLedger: history and live entries in decision order', () => {
  const out = mergeLedger(
    [{ id: 'L-2', decidedAt: '2026-12-01T03:00:00Z' }],
    [{ id: 'L-1', decidedAt: '2026-12-01T01:00:00Z' }],
  );
  assert.deepEqual(out.map((e) => e.id), ['L-1', 'L-2']);
});
