import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkString, packJson, unpackJson, CHUNK_BYTES } from '../src/forge/chunks.js';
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

test('the demo history packs into one small piece and comes back the same', () => {
  const data = createDemoStore({ now: '2026-12-02T03:00:00.000Z' });
  const parts = packJson(data);
  assert.equal(parts.length, 1);
  // KVS stores each piece as a JSON string: the escaped form is what is stored and read.
  const stored = Buffer.byteLength(JSON.stringify(parts[0]), 'utf8');
  const plain = Buffer.byteLength(JSON.stringify(data), 'utf8');
  assert.ok(stored * 5 < plain, `packed ${stored} bytes of ${plain}`);
  assert.deepEqual(unpackJson(parts), JSON.parse(JSON.stringify(data)));
});

test('a packed value split into many pieces rejoins exactly, text outside ASCII included', () => {
  const value = { note: 'ab€😀"\\'.repeat(500), n: [1, 2.5, null, true] };
  const parts = packJson(value, 64);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= 64);
  assert.deepEqual(unpackJson(parts), value);
});

test('quotes count twice: a piece of quotes stays under the cap once escaped', () => {
  const parts = chunkString('"'.repeat(3000), 1000);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= 1000);
  assert.equal(parts.join(''), '"'.repeat(3000));
});

test('empty and invalid input', () => {
  assert.deepEqual(chunkString(''), []);
  assert.throws(() => chunkString(5), TypeError);
  assert.throws(() => unpackJson([1]), TypeError);
  assert.throws(() => unpackJson('abc'), TypeError);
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
  for (const p of packJson(data)) assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= 240 * 1024);
});
