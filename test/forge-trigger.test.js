import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closedWithoutWork, reopenedReport, triageLabels } from '../src/forge/trigger.js';
import { unlinkDemo } from '../src/forge/storage.js';
import { intakeReport } from '../src/forge/intake.js';
import { createDemoStore } from '../src/domain/seed.js';

test('a request closed as cancelled, declined, won\'t do or duplicate books nothing', () => {
  const f = (resolution, status = 'Resolved') => ({ resolution: resolution ? { name: resolution } : null, status: { name: status } });
  for (const r of ["Won't Do", 'Duplicate', 'Declined', 'Cancelled']) assert.equal(closedWithoutWork(f(r)), true, r);
  assert.equal(closedWithoutWork(f(null, 'Canceled')), true);
  assert.equal(closedWithoutWork(f('Done')), false);
  assert.equal(closedWithoutWork(f(null, 'Resolved')), false);
  assert.equal(closedWithoutWork({}), false);
});

test('after a reload, kept Jira reports drop links to demo reports that are gone', () => {
  const keep = new Set(['PF-1', 'PF-2']);
  assert.equal(unlinkDemo({ id: 'PF-2', duplicateOf: 'PF-1', relatedIds: ['PF-1'] }, keep), null);
  assert.deepEqual(unlinkDemo({ id: 'PF-2', duplicateOf: 'R-0714', relatedIds: ['PF-1', 'R-0714'] }, keep), { id: 'PF-2', relatedIds: ['PF-1'] });
  assert.deepEqual(unlinkDemo({ id: 'PF-2', relatedIds: ['R-0001'] }, keep), { id: 'PF-2', relatedIds: [] });
});

test('a request reopened in Jira opens again on the floor, unless its stock was booked or it was deleted', () => {
  const done = { id: 'PF-3', type: 'gap', status: 'done', resolvedAt: '2026-12-08T01:00:00.000Z', resolvedBy: 'S01', resolution: 'restock', decision: 'restock', closedIn: 'jira', dueAt: 'x' };
  const back = reopenedReport(done, '2026-12-08T02:00:00.000Z');
  assert.deepEqual(back, {
    id: 'PF-3', type: 'gap', status: 'open', dueAt: 'x', reopenedAt: '2026-12-08T02:00:00.000Z',
    closedSpans: [{ from: '2026-12-08T01:00:00.000Z', to: '2026-12-08T02:00:00.000Z' }],
  });
  // With an SLA, the clock starts again from the reopen; a second reopen adds a second closed span.
  const timed = reopenedReport({ ...done, slaMinutes: 30 }, '2026-12-08T02:00:00.000Z');
  assert.equal(timed.dueAt, '2026-12-08T02:30:00.000Z');
  const twice = reopenedReport({ ...timed, status: 'done', resolvedAt: '2026-12-08T03:00:00.000Z' }, '2026-12-08T04:00:00.000Z');
  assert.equal(twice.closedSpans.length, 2);
  assert.equal(reopenedReport({ ...done, ledgerId: 'L-1' }, new Date()), null);
  assert.equal(reopenedReport({ ...done, resolution: 'deleted' }, new Date()), null);
});

test('a request completed by a reply hours later is triaged as of the reply, but its gap counts from when it was raised', () => {
  const raised = '2026-12-02T22:00:00.000Z'; // Thu 09:00 Sydney
  const replied = '2026-12-03T01:00:00.000Z'; // Thu 12:00 Sydney
  const state = createDemoStore({ now: replied });
  const fields = { type: 'gap', zoneId: 'z-berries', productId: 'strawberry' };
  const late = intakeReport({ id: 'PF-9', createdAt: raised, triageAt: replied, fields }, state);
  assert.equal(late.createdAt, raised);
  assert.ok(Date.parse(late.dueAt) > Date.parse(replied), `due ${late.dueAt} is before the reply`);
  const asIf = intakeReport({ id: 'PF-9', createdAt: raised, fields }, state);
  assert.ok(Date.parse(asIf.dueAt) < Date.parse(replied));
});

test('labels name the type, zone and product, short and in the characters Jira takes', () => {
  assert.deepEqual(triageLabels({ type: 'damaged', zoneId: 'z-berries', productId: 'strawberry' }), ['pf-damaged', 'pf-zone-berries', 'pf-strawberry']);
  assert.deepEqual(triageLabels({ type: 'hazard', zoneId: 'z-ground' }), ['pf-hazard', 'pf-zone-ground']);
  assert.deepEqual(triageLabels({ type: 'gap', zoneId: 'z-citrus', productId: 'Baby Spinach (bag)!' }), ['pf-gap', 'pf-zone-citrus', 'pf-baby-spinach-bag']);
  const long = triageLabels({ type: 'price', zoneId: 'z-entrance', productId: 'x'.repeat(300) })[2];
  assert.ok(long.length <= 43, long);
  assert.deepEqual(triageLabels({ type: 'gap', zoneId: 'z-citrus', productId: '***' }), ['pf-gap', 'pf-zone-citrus']);
  for (const l of triageLabels({ type: 'damaged', zoneId: 'z-tomato', productId: 'cherry-tomato' })) assert.match(l, /^pf-[a-z0-9-]+$/);
});
