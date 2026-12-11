// Demo store in Forge KVS.
//
//   pd:meta              { version, gen, chunks, asOf, loadedAt }
//   pd:hist:<gen>:<i>    history (catalog, roster, resolved reports, ledger)
//                        as compressed JSON, split into chunks under the 240 KiB cap
//   pd:batches           stock on hand, rewritten when a batch is acted on
//   pd:r:<id>            live reports: open demo reports and every Jira one
//   pd:l:<id>            ledger entries written after the store was loaded
//   pd:config            Jira project, staff to account mapping, priorities
//   pd:catalog           zones and products, for the portal form
//
// History chunks are written once per load and never change, so concurrent
// writers only ever touch one small record each.

import { kvs, WhereConditions } from '@forge/kvs';
import { createDemoStore } from '../domain/seed.js';
import { isUnresolved } from '../domain/triage.js';
import { packJson, unpackJson } from './chunks.js';
import { mergeLedger, mergeReports } from './merge.js';
import { SAMPLE_FIELDS, sampleReports } from './samples.js';

const META = 'pd:meta';
const CONFIG = 'pd:config';
const BATCHES = 'pd:batches';
const HIST = 'pd:hist:';
const REPORT = 'pd:r:';
const LEDGER = 'pd:l:';
const CATALOG = 'pd:catalog';
// Bumped on every write the floor shows, so an open page can ask "anything
// new?" with one tiny read instead of reading the whole store each minute.
const REV = 'pd:rev';
const touch = () => kvs.set(REV, Date.now());

/** The store's revision: changes whenever something the floor shows changes. */
export async function getRev() {
  return (await kvs.get(REV)) ?? 0;
}

// The history is the same until the demo store is reloaded (a new gen), so a
// warm function keeps it instead of reading it from storage every call.
/** @type {{gen: string|number, history: any}|null} */
let historyCache = null;
/** Forget the kept history (tests; a cold function starts without it anyway). */
export function dropHistoryCache() {
  historyCache = null;
}
/** Bump when the seed changes, so a site still holding the old demo store regenerates it. */
const VERSION = 4;


/** Every value under a key prefix, following the cursor. */
async function listPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

async function inParallel(items, size, fn) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

export async function getConfig() {
  return (await kvs.get(CONFIG)) ?? {};
}

export async function setConfig(patch) {
  const next = { ...(await getConfig()), ...patch };
  await kvs.set(CONFIG, next);
  await touch();
  return next;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LOCK_SECONDS = 60;

/**
 * Run fn while holding a short-lived KVS lock, so two people acting on the
 * same thing at once cannot both book it. Waits a few seconds for the lock,
 * then gives up with a message the page or the agent can show. A lock older
 * than its ttl belongs to a call that died; expired keys can linger before
 * the store removes them, so such a lock is taken over rather than waited on.
 * When the set fails and nothing is there, the holder has just let go: try
 * again at once, but a set that keeps failing with no lock in the way is not
 * about the lock, so that error is passed on instead of waited out.
 */
export async function withLock(name, fn, { waitMs = 8000 } = {}) {
  const key = `pd:lock:${name}`;
  const until = Date.now() + waitMs;
  let empty = 0;
  for (;;) {
    try {
      await kvs.set(key, Date.now(), { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: LOCK_SECONDS, unit: 'SECONDS' } });
      break;
    } catch (e) {
      const held = await kvs.get(key).catch(() => undefined);
      if (held === undefined || held === null) {
        // Deleting here could remove a lock someone else took a moment ago.
        empty += 1;
        if (empty >= 3) throw e;
        await sleep(20);
        continue;
      }
      empty = 0;
      const stale = typeof held !== 'number' || Date.now() - held > LOCK_SECONDS * 1000;
      if (stale) await kvs.delete(key).catch(() => {});
      if (Date.now() > until) throw new Error('Someone else is updating this right now; try again in a moment');
      await sleep(stale ? 20 : 250);
    }
  }
  try {
    return await fn();
  } finally {
    await kvs.delete(key).catch(() => {});
  }
}

/**
 * Generate a fresh demo store whose 30-day history runs up to `now`, plus a
 * few open sample reports. Reports and ledger entries from Jira are kept.
 */
export async function loadDemoStore(now = new Date()) {
  const data = createDemoStore({ now, liveSamples: SAMPLE_FIELDS });
  const old = await kvs.get(META);
  const gen = now.getTime().toString(36);
  const resolved = data.reports.filter((r) => !isUnresolved(r));
  const live = [...data.reports.filter(isUnresolved), ...sampleReports(data, now)];
  const history = {
    store: data.store, zones: data.zones, products: data.products, staff: data.staff, shifts: data.shifts,
    reports: resolved, ledger: data.ledger,
  };
  const chunks = packJson(history);
  await inParallel(chunks.map((c, i) => [i, c]), 4, ([i, c]) => kvs.set(`${HIST}${gen}:${i}`, c));
  await kvs.set(BATCHES, data.batches);
  await kvs.set(CATALOG, catalogOf(data));

  const [oldReports, oldLedger] = await Promise.all([listPrefix(REPORT), listPrefix(LEDGER)]);
  const stale = [...oldReports, ...oldLedger].filter((e) => !e.value?.issueKey).map((e) => e.key);
  await inParallel(stale, 10, (key) => kvs.delete(key));
  await inParallel(live, 10, (r) => kvs.set(REPORT + r.id, r));
  // Kept Jira reports may point at demo reports that no longer exist, or whose
  // ids now belong to something else.
  const kept = oldReports.map((e) => e.value).filter((r) => r?.issueKey);
  const keptIds = new Set(kept.map((r) => r.id));
  await inParallel(kept.map((r) => unlinkDemo(r, keptIds)).filter(Boolean), 10, (r) => kvs.set(REPORT + r.id, r));

  await kvs.set(META, { version: VERSION, gen, chunks: chunks.length, asOf: now.toISOString(), loadedAt: new Date().toISOString() });
  await touch();
  if (old && old.gen !== gen) {
    await inParallel([...Array(old.chunks).keys()], 4, (i) => kvs.delete(`${HIST}${old.gen}:${i}`));
  }
  return { asOf: now.toISOString(), reports: data.reports.length + live.length - resolved.length, live: live.length };
}

// A demo store older than this is loaded again when the floor page opens...
const DEMO_STALE_MS = 6 * 3600_000;
// ...unless something was written this recently (someone is using it).
const DEMO_QUIET_MS = 2 * 3600_000;

/**
 * Load the demo store again if it was loaded more than six hours ago and
 * nothing has been written for two hours: by then every demo request is
 * overdue and the roster has moved on. Reports from Jira are kept as with any
 * reload. Only one caller reloads; the others read what is there.
 * @returns {Promise<boolean>} whether it reloaded
 */
export async function reloadStaleDemo(now = new Date()) {
  const stale = async () => {
    const [meta, rev] = await Promise.all([kvs.get(META), getRev()]);
    if (!meta || meta.version !== VERSION) return false; // loadState loads it anyway
    const loadedAt = Date.parse(meta.loadedAt ?? meta.asOf ?? '');
    const t = now.getTime();
    return Number.isFinite(loadedAt) && t - loadedAt > DEMO_STALE_MS && t - (Number(rev) || 0) > DEMO_QUIET_MS;
  };
  if (!(await stale())) return false;
  // One try at the lock, no waiting: whoever holds it is reloading already.
  const key = 'pd:lock:demo-reload';
  try {
    await kvs.set(key, Date.now(), { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: LOCK_SECONDS * 2, unit: 'SECONDS' } });
  } catch {
    const held = await kvs.get(key).catch(() => undefined);
    if (typeof held === 'number' && Date.now() - held < LOCK_SECONDS * 2000) return false;
    await kvs.set(key, Date.now()); // left by a call that died
  }
  try {
    if (!(await stale())) return false; // reloaded just before we took the lock
    await loadDemoStore(now);
    return true;
  } finally {
    await kvs.delete(key).catch(() => {});
  }
}

/** The report without links to anything outside `keep`, or null if it had none. */
export function unlinkDemo(report, keep) {
  const dup = report.duplicateOf && !keep.has(report.duplicateOf);
  const related = (report.relatedIds ?? []).filter((id) => keep.has(id));
  if (!dup && related.length === (report.relatedIds ?? []).length) return null;
  const next = { ...report, relatedIds: related };
  if (dup) delete next.duplicateOf;
  return next;
}

const catalogOf = (data) => ({
  zones: data.zones.map(({ id, name }) => ({ id, name })),
  products: data.products.map(({ id, name, unit, zoneId }) => ({ id, name, unit, zoneId })),
});

/** Zones and products only: what the portal form needs, without the history. */
export async function loadCatalog() {
  const saved = await kvs.get(CATALOG);
  if (saved?.zones?.length) return saved;
  const catalog = catalogOf(await loadState());
  await kvs.set(CATALOG, catalog);
  return catalog;
}

/**
 * Everything the views and actions need, with live records merged over the
 * history. Loads the demo store first if there is none yet.
 */
export async function loadState({ now = new Date() } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let meta = await kvs.get(META);
    if (!meta || meta.version !== VERSION) {
      await loadDemoStore(now);
      meta = await kvs.get(META);
    }
    // Keyed by when it was loaded as well, so a reload for the same moment still reads afresh.
    const genKey = `${meta.gen}|${meta.loadedAt ?? ''}`;
    const cached = historyCache && historyCache.gen === genKey ? historyCache.history : null;
    const [chunks, batches, liveReports, liveLedger, config, rev] = await Promise.all([
      cached ? null : Promise.all([...Array(meta.chunks).keys()].map((i) => kvs.get(`${HIST}${meta.gen}:${i}`))),
      kvs.get(BATCHES),
      listPrefix(REPORT),
      listPrefix(LEDGER),
      getConfig(),
      getRev(),
    ]);
    // A reload replaced the history between reading meta and its chunks.
    if (chunks && chunks.some((c) => typeof c !== 'string')) continue;
    if (chunks) historyCache = { gen: genKey, history: unpackJson(chunks) };
    // Callers may change what they get; the cached copy must not change with it.
    const history = structuredClone(/** @type {any} */ (historyCache).history);
    const reports = mergeReports(history.reports, liveReports.map((e) => e.value));
    const ledger = mergeLedger(history.ledger, liveLedger.map((e) => e.value));
    return { ...history, batches: batches ?? [], reports, ledger, config, meta, rev };
  }
  throw new Error('The demo store changed while it was being read; try again');
}

export async function saveReport(report) {
  await kvs.set(REPORT + report.id, report);
  await touch();
}

export async function getReport(id) {
  return kvs.get(REPORT + id);
}

export async function saveLedgerEntry(entry) {
  await kvs.set(LEDGER + entry.id, entry);
  await touch();
}

/** Stock on hand alone, without the rest of the state. */
export async function getBatches() {
  return (await kvs.get(BATCHES)) ?? [];
}

export async function saveBatches(batches) {
  await kvs.set(BATCHES, batches);
  await touch();
}

/** Ledger ids written by the app: time-ordered and unique enough per site. */
export function newLedgerId(now = new Date()) {
  return `L-${now.getTime().toString(36).toUpperCase()}${Math.floor(Math.random() * 1296).toString(36).toUpperCase().padStart(2, '0')}`;
}
