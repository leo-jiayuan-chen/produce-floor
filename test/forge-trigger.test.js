import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closedWithoutWork } from '../src/forge/trigger.js';
import { unlinkDemo } from '../src/forge/storage.js';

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
