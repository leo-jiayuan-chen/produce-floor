// Every handler the manifest names must load from the entry file on Node.
// Catches a broken import that would take all functions down at once.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('every manifest handler is exported by src/index.js', async () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const handlers = [...manifest.matchAll(/handler:\s*index\.(\w+)/g)].map((m) => m[1]);
  assert.ok(handlers.length >= 8);
  const entry = await import('../src/index.js');
  for (const h of handlers) {
    const v = entry[h];
    assert.ok(typeof v === 'function' || (v && typeof v === 'object'), `${h} is missing`);
  }
  assert.equal(typeof entry.floorHandler, 'function');
  assert.equal(typeof entry.portalHandler, 'function');
});
