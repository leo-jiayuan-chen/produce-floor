import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkJson, chunkString, joinJson, CHUNK_BYTES } from '../src/forge/chunks.js';
import { createDemoStore } from '../src/domain/seed.js';

test('chunkString keeps every piece under the byte cap and rejoins exactly', () => {
  const text = 'ab€😀'.repeat(5000);
  const parts = chunkString(text, 1000);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(Buffer.byteLength(p, 'utf8') <= 1000);
  assert.equal(parts.join(''), text);
});

test('chunkString does not split a surrogate pair', () => {
  const text = 'a' + '😀'.repeat(10);
  for (const p of chunkString(text, 5)) {
    const last = p.charCodeAt(p.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff));
  }
});

test('the demo history fits in a few chunks under the KVS limit', () => {
  const data = createDemoStore({ now: '2026-12-02T03:00:00.000Z' });
  const parts = chunkJson(data);
  assert.ok(parts.length >= 2 && parts.length <= 4, `got ${parts.length} chunks`);
  // KVS stores each piece as a JSON string: the escaped form is what has to fit.
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= CHUNK_BYTES);
  assert.deepEqual(joinJson(parts), JSON.parse(JSON.stringify(data)));
});

test('quotes count twice: a piece of quotes stays under the cap once escaped', () => {
  const parts = chunkString('"'.repeat(3000), 1000);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= 1000);
  assert.equal(parts.join(''), '"'.repeat(3000));
});

test('empty and invalid input', () => {
  assert.deepEqual(chunkString(''), []);
  assert.throws(() => chunkString(5), TypeError);
  assert.throws(() => joinJson([1]), TypeError);
});

test('a piece size too small to hold any text is refused, not looped on', { timeout: 5000 }, () => {
  assert.throws(() => chunkString('abc', Number.NaN), RangeError);
  assert.throws(() => chunkString('abc', 3), RangeError);
  assert.throws(() => chunkString('abc', 0), RangeError);
});

test('no piece starts or ends inside a surrogate pair, at any cap', () => {
  const text = 'ab€😀'.repeat(5000);
  for (const cap of [1000, 997, 64]) {
    for (const p of chunkString(text, cap)) {
      const first = p.charCodeAt(0);
      const last = p.charCodeAt(p.length - 1);
      assert.ok(!(last >= 0xd800 && last <= 0xdbff), `cap ${cap}: piece ends on a high surrogate`);
      assert.ok(!(first >= 0xdc00 && first <= 0xdfff), `cap ${cap}: piece starts on a low surrogate`);
    }
  }
});

test('a lone emoji under a tiny cap comes out whole', { timeout: 5000 }, () => {
  assert.deepEqual(chunkString('😀', 4), ['😀']);
  assert.equal(chunkString('a😀b', 4).join(''), 'a😀b');
});

test('every stored piece of the demo history fits the real 240 KiB KVS value cap', () => {
  const data = createDemoStore({ now: '2026-12-02T03:00:00.000Z' });
  for (const p of chunkJson(data)) assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= 240 * 1024);
});
