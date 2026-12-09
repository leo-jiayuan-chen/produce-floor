// The set-up note on the floor page: when it looks again whether its request
// type is on the portal, and what it becomes once it is.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterPortalCheck, waitsForPortal } from '../static/shared/setup-note.js';

const PROJECT = { key: 'JW', name: 'Judge Walk' };
const NOTE = {
  key: 'JW',
  created: true,
  requestType: {
    id: '21', name: 'Report a floor problem', created: true, onPortal: false, unassigned: true, fields: ['summary', 'description'],
    note: '"Report a floor problem" is not on the customer portal yet.',
  },
};

test('only a note for this project, waiting for its type to go on the portal, looks again', () => {
  assert.equal(waitsForPortal(NOTE, PROJECT), true);
  assert.equal(waitsForPortal(null, PROJECT), false);
  assert.equal(waitsForPortal(NOTE, null), false);
  // Set up for another project before a switch.
  assert.equal(waitsForPortal(NOTE, { key: 'PF' }), false);
  // On the portal already, but the note says something else (adding one was refused).
  assert.equal(waitsForPortal({ ...NOTE, requestType: { ...NOTE.requestType, onPortal: true, note: 'Only a service desk admin can add it.' } }, PROJECT), false);
  // No usable type found: nothing to look up.
  assert.equal(waitsForPortal({ ...NOTE, requestType: { id: null, note: 'Every request type asks for more.' } }, PROJECT), false);
  // Nothing left to do.
  assert.equal(waitsForPortal({ ...NOTE, requestType: { ...NOTE.requestType, note: null } }, PROJECT), false);
  // Notes saved before onPortal was kept are left alone.
  const { onPortal, ...old } = NOTE.requestType;
  assert.equal(waitsForPortal({ ...NOTE, requestType: old }, PROJECT), false);
});

test('the next step goes once that same type is on the portal; the rest of the note stays', () => {
  const next = afterPortalCheck(NOTE, { requestTypeId: '21', onPortal: true });
  assert.notEqual(next, NOTE);
  assert.equal(next.requestType.note, null);
  assert.equal(next.requestType.onPortal, true);
  assert.equal(next.requestType.unassigned, false);
  assert.equal(next.requestType.name, 'Report a floor problem');
  assert.equal(next.key, 'JW');
  assert.equal(next.created, true);
  assert.equal(waitsForPortal(next, PROJECT), false);
  // The note it came from is not changed.
  assert.equal(NOTE.requestType.onPortal, false);
});

test('anything else leaves the note as it is', () => {
  assert.equal(afterPortalCheck(NOTE, { requestTypeId: '21', onPortal: false }), NOTE);
  assert.equal(afterPortalCheck(NOTE, { requestTypeId: '21', onPortal: null }), NOTE);
  assert.equal(afterPortalCheck(NOTE, { requestTypeId: '22', onPortal: true }), NOTE);
  assert.equal(afterPortalCheck(NOTE, { error: 'No answer from the app' }), NOTE);
  assert.equal(afterPortalCheck(null, { requestTypeId: '21', onPortal: true }), null);
  // The app may keep the id as a number or a string.
  assert.equal(afterPortalCheck(NOTE, { requestTypeId: 21, onPortal: true }).requestType.onPortal, true);
});
