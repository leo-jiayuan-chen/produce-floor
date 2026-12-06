import { test } from 'node:test';
import assert from 'node:assert/strict';
import { panelShows } from '../src/forge/panel.js';

test('before set-up the panel shows on every portal', () => {
  assert.equal(panelShows({ portalId: 14, config: {} }), true);
  assert.equal(panelShows({ portalId: 14, config: { projectId: '10010' } }), true);
  assert.equal(panelShows({ portalId: 14 }), true);
});

test('after set-up it shows only on that project\'s portal', () => {
  const config = { projectId: '10010', serviceDeskId: '14' };
  assert.equal(panelShows({ portalId: 14, config }), true);
  assert.equal(panelShows({ portalId: '14', config }), true);
  assert.equal(panelShows({ portalId: 3, config }), false);
});

test('a portal id the context does not carry falls back to showing', () => {
  const config = { serviceDeskId: '14' };
  assert.equal(panelShows({ portalId: undefined, config }), true);
  assert.equal(panelShows({ portalId: null, config }), true);
  assert.equal(panelShows({ portalId: '', config }), true);
});
