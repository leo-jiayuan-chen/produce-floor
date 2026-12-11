// The KVS layer: locks, loading and reloading the demo store, settings.
// Run with --experimental-test-module-mocks (the npm test script sets it).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installForgeFakes } from './helpers/forge-fakes.js';

const fakes = installForgeFakes();
const storage = await import('../src/forge/storage.js');

const NOW = new Date('2026-12-02T03:15:00.000Z');
const T = { timeout: 30000 };

test('a held lock makes the next caller wait, then give up with a message', { timeout: 5000 }, async () => {
  fakes.reset();
  fakes.kvs.data.set('pd:lock:x', Date.now());
  let ran = false;
  await assert.rejects(storage.withLock('x', async () => { ran = true; }, { waitMs: 50 }), /Someone else is updating this right now/);
  assert.equal(ran, false);
});

test('a lock left behind by a call that died is taken over, not waited on', { timeout: 5000 }, async () => {
  fakes.reset();
  fakes.kvs.data.set('pd:lock:z', Date.now() - 61_000); // past its 60-second ttl, not yet removed
  assert.equal(await storage.withLock('z', async () => 'mine', { waitMs: 50 }), 'mine');
  fakes.kvs.data.set('pd:lock:z', 'junk');
  assert.equal(await storage.withLock('z', async () => 'again', { waitMs: 50 }), 'again');
});

test('a set that fails with no lock in the way is passed on, not waited out as a busy report', { timeout: 5000 }, async () => {
  fakes.reset();
  const k = fakes.kvs.kvs;
  const set = k.set;
  k.set = async () => { throw new Error('Invalid key'); }; // e.g. a name KVS refuses
  try {
    const started = Date.now();
    await assert.rejects(storage.withLock('bad', async () => 'x', { waitMs: 8000 }), /Invalid key/);
    assert.ok(Date.now() - started < 1000, 'gave up at once');
    assert.ok(fakes.kvs.calls.filter((c) => c.op === 'get').length <= 3);
  } finally {
    k.set = set;
  }
});

test('a lock let go just before it is looked at is tried again, never deleted from under the next holder', { timeout: 5000 }, async () => {
  fakes.reset();
  const k = fakes.kvs.kvs;
  const { get, set } = k;
  let first = true;
  k.set = async (key, value, options) => {
    if (first) { first = false; throw new Error(`${key} already exists`); }
    return set(key, value, options);
  };
  // Between our failed set and our read, the holder lets go and someone else takes it.
  k.get = async (key) => {
    if (key === 'pd:lock:w' && !fakes.kvs.data.has(key)) { fakes.kvs.data.set(key, Date.now()); return undefined; }
    return get(key);
  };
  try {
    await assert.rejects(storage.withLock('w', async () => 'b', { waitMs: 50 }), /Someone else is updating this right now/);
    assert.equal(typeof fakes.kvs.data.get('pd:lock:w'), 'number', "the other caller's lock is still there");
  } finally {
    k.get = get;
    k.set = set;
  }
});

test('a lock is held while the work runs, expires on its own, and is let go after, also on failure', T, async () => {
  fakes.reset();
  const out = await storage.withLock('y', async () => {
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(fakes.kvs.data.has('pd:lock:y'), 'held while the work runs');
    return 42;
  });
  assert.equal(out, 42);
  assert.equal(fakes.kvs.data.has('pd:lock:y'), false);
  // A function that dies holding it must not block the report for long:
  // Forge functions run for up to 25 s by default.
  const set = fakes.kvs.calls.find((c) => c.op === 'set' && c.key === 'pd:lock:y');
  assert.equal(set.options.ttl.unit, 'SECONDS');
  assert.ok(set.options.ttl.value >= 25 && set.options.ttl.value <= 120, `ttl ${set.options.ttl.value} s`);
  await assert.rejects(storage.withLock('y', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(fakes.kvs.data.has('pd:lock:y'), false);
  assert.equal(await storage.withLock('y', async () => 'again', { waitMs: 50 }), 'again');
});

test('a store built from an older seed version is rebuilt on first read, and its history cleared away', T, async () => {
  // Version 3 kept the history as plain JSON; reading it as packed would fail.
  for (const version of [2, 3]) {
    fakes.reset();
    storage.dropHistoryCache();
    await fakes.kvs.kvs.set('pd:meta', { version, gen: 'old', chunks: 1 });
    await fakes.kvs.kvs.set('pd:hist:old:0', JSON.stringify({ store: {}, zones: [], products: [], staff: [], shifts: [], reports: [], ledger: [] }));
    const state = await storage.loadState({ now: NOW });
    assert.notEqual(state.meta.version, version);
    assert.ok(state.products.length > 0);
    assert.equal(fakes.kvs.data.has('pd:hist:old:0'), false);
  }
});

test('a reload keeps Jira reports and their ledger entries, replaces the demo, and drops links into the old demo', T, async () => {
  fakes.reset();
  const first = new Date(NOW.getTime() - 3600000);
  await storage.loadDemoStore(first);
  const at = first.toISOString();
  const hazard = { type: 'hazard', zoneId: 'z-leafy', kind: 'spill', status: 'open', createdAt: at };
  await storage.saveReport({ ...hazard, id: 'PF-1', issueKey: 'PF-1', duplicateOf: 'R-0001', relatedIds: ['R-0001', 'PF-2'] });
  await storage.saveReport({ ...hazard, id: 'PF-2', issueKey: 'PF-2', relatedIds: [] });
  await storage.saveLedgerEntry({ id: 'L-JIRA', issueKey: 'PF-1', decidedAt: at });
  await storage.saveLedgerEntry({ id: 'L-DEMO', decidedAt: at });

  await storage.loadDemoStore(NOW);
  const state = await storage.loadState({ now: NOW });
  assert.ok(state.reports.some((r) => r.id === 'R-0001'), 'the new demo has an R-0001 of its own');
  const pf1 = state.reports.find((r) => r.id === 'PF-1');
  assert.ok(pf1, 'the Jira report is kept');
  assert.equal(pf1.duplicateOf, undefined);
  assert.deepEqual(pf1.relatedIds, ['PF-2']);
  assert.ok(state.ledger.some((l) => l.id === 'L-JIRA'));
  assert.ok(!state.ledger.some((l) => l.id === 'L-DEMO'));
  const gens = new Set([...fakes.kvs.data.keys()].filter((k) => k.startsWith('pd:hist:')).map((k) => k.split(':')[2]));
  assert.deepEqual([...gens], [NOW.getTime().toString(36)], 'only the new history is stored');
});

test('the stored history is small: a cold read of it stays well under 100 KB', T, async () => {
  fakes.reset();
  await storage.loadDemoStore(NOW);
  const bytes = [...fakes.kvs.data.entries()]
    .filter(([k]) => k.startsWith('pd:hist:'))
    .reduce((n, [, v]) => n + Buffer.byteLength(JSON.stringify(v), 'utf8'), 0);
  assert.ok(bytes > 0 && bytes < 100 * 1024, `history is ${bytes} bytes`);
  storage.dropHistoryCache();
  assert.ok((await storage.loadState({ now: NOW })).reports.length > 600, 'and reads back whole');
});

test('more than one page of live reports is read', T, async () => {
  fakes.reset();
  await storage.loadDemoStore(NOW);
  for (let i = 1; i <= 120; i++) {
    await storage.saveReport({ id: `PF-${i}`, issueKey: `PF-${i}`, type: 'hazard', zoneId: 'z-leafy', kind: 'spill', status: 'done', createdAt: NOW.toISOString() });
  }
  const state = await storage.loadState({ now: NOW });
  assert.equal(state.reports.filter((r) => r.issueKey).length, 120);
});

test('a history read torn by a reload is retried, and one that stays torn is reported plainly', T, async () => {
  fakes.reset();
  await storage.loadDemoStore(NOW);
  const realGet = fakes.kvs.kvs.get;
  let torn = 1;
  fakes.kvs.kvs.get = async (key) => (key.startsWith('pd:hist:') && torn-- > 0 ? undefined : realGet(key));
  try {
    assert.ok((await storage.loadState({ now: NOW })).products.length > 0);
  } finally {
    fakes.kvs.kvs.get = realGet;
  }
  const meta = await fakes.kvs.kvs.get('pd:meta');
  fakes.kvs.data.delete(`pd:hist:${meta.gen}:0`);
  storage.dropHistoryCache();
  await assert.rejects(storage.loadState({ now: NOW }), /changed while it was being read/);
});

test('a warm function reads the history once per demo load, and callers cannot change the kept copy', T, async () => {
  fakes.reset();
  storage.dropHistoryCache();
  await storage.loadDemoStore(NOW);
  const histReads = () => fakes.kvs.calls.filter((c) => c.op === 'get' && String(c.key).startsWith('pd:hist:')).length;
  const first = await storage.loadState({ now: NOW });
  const afterFirst = histReads();
  assert.ok(afterFirst > 0);
  first.products.length = 0;
  const second = await storage.loadState({ now: NOW });
  assert.equal(histReads(), afterFirst, 'no second read of the history');
  assert.ok(second.products.length > 0, 'the kept copy did not change');
  // A reload is a new generation: read again.
  await storage.loadDemoStore(NOW);
  await storage.loadState({ now: NOW });
  assert.ok(histReads() > afterFirst);
});

test('every write the floor shows moves the revision an open page checks', T, async () => {
  fakes.reset();
  const before = await storage.getRev();
  await storage.setConfig({ projectId: '1' });
  const a = await storage.getRev();
  assert.notEqual(a, before);
  await new Promise((r) => setTimeout(r, 2));
  await storage.saveReport({ id: 'PF-1', status: 'open' });
  assert.ok((await storage.getRev()) >= a);
  assert.ok(fakes.kvs.calls.some((c) => c.op === 'set' && c.key === 'pd:rev'));
});

test('settings patches merge, and no settings read as empty', T, async () => {
  fakes.reset();
  assert.deepEqual(await storage.getConfig(), {});
  await storage.setConfig({ projectId: '10000' });
  await storage.setConfig({ staffAccounts: { S01: 'acc-1' } });
  assert.deepEqual(await storage.getConfig(), { projectId: '10000', staffAccounts: { S01: 'acc-1' } });
});
