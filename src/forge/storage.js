// Demo store in Forge KVS.
//
//   pd:meta              { version, gen, chunks, asOf, loadedAt }
//   pd:hist:<gen>:<i>    history (catalog, roster, resolved reports, ledger)
//                        as JSON split into chunks under the 240 KiB cap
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
import { chunkJson, joinJson } from './chunks.js';
import { sampleReports } from './samples.js';

const META = 'pd:meta';
const CONFIG = 'pd:config';
const BATCHES = 'pd:batches';
const HIST = 'pd:hist:';
const REPORT = 'pd:r:';
const LEDGER = 'pd:l:';
const CATALOG = 'pd:catalog';
/** Bump when the seed changes, so a site still holding the old demo store regenerates it. */
const VERSION = 2;

const byTime = (field) => (a, b) => Date.parse(a[field]) - Date.parse(b[field]) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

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
  return next;
}

/**
 * Generate a fresh demo store whose 30-day history runs up to `now`, plus a
 * few open sample reports. Reports and ledger entries from Jira are kept.
 */
export async function loadDemoStore(now = new Date()) {
  const data = createDemoStore({ now });
  const old = await kvs.get(META);
  const gen = now.getTime().toString(36);
  const resolved = data.reports.filter((r) => !isUnresolved(r));
  const live = [...data.reports.filter(isUnresolved), ...sampleReports(data, now)];
  const history = {
    store: data.store, zones: data.zones, products: data.products, staff: data.staff, shifts: data.shifts,
    reports: resolved, ledger: data.ledger,
  };
  const chunks = chunkJson(history);
  await inParallel(chunks.map((c, i) => [i, c]), 4, ([i, c]) => kvs.set(`${HIST}${gen}:${i}`, c));
  await kvs.set(BATCHES, data.batches);
  await kvs.set(CATALOG, catalogOf(data));

  const [oldReports, oldLedger] = await Promise.all([listPrefix(REPORT), listPrefix(LEDGER)]);
  const stale = [...oldReports, ...oldLedger].filter((e) => !e.value?.issueKey).map((e) => e.key);
  await inParallel(stale, 10, (key) => kvs.delete(key));
  await inParallel(live, 10, (r) => kvs.set(REPORT + r.id, r));

  await kvs.set(META, { version: VERSION, gen, chunks: chunks.length, asOf: now.toISOString(), loadedAt: new Date().toISOString() });
  if (old && old.gen !== gen) {
    await inParallel([...Array(old.chunks).keys()], 4, (i) => kvs.delete(`${HIST}${old.gen}:${i}`));
  }
  return { asOf: now.toISOString(), reports: data.reports.length + live.length - resolved.length, live: live.length };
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
    const [chunks, batches, liveReports, liveLedger, config] = await Promise.all([
      Promise.all([...Array(meta.chunks).keys()].map((i) => kvs.get(`${HIST}${meta.gen}:${i}`))),
      kvs.get(BATCHES),
      listPrefix(REPORT),
      listPrefix(LEDGER),
      getConfig(),
    ]);
    // A reload replaced the history between reading meta and its chunks.
    if (chunks.some((c) => typeof c !== 'string')) continue;
    const history = joinJson(chunks);
    const live = new Map(liveReports.map((e) => [e.value.id, e.value]));
    const reports = [...history.reports.filter((r) => !live.has(r.id)), ...live.values()].sort(byTime('createdAt'));
    const ledger = [...history.ledger, ...liveLedger.map((e) => e.value)].sort(byTime('decidedAt'));
    return { ...history, batches: batches ?? [], reports, ledger, config, meta };
  }
  throw new Error('The demo store changed while it was being read; try again');
}

export async function saveReport(report) {
  await kvs.set(REPORT + report.id, report);
}

export async function getReport(id) {
  return kvs.get(REPORT + id);
}

export async function saveLedgerEntry(entry) {
  await kvs.set(LEDGER + entry.id, entry);
}

export async function saveBatches(batches) {
  await kvs.set(BATCHES, batches);
}

/** Ledger ids written by the app: time-ordered and unique enough per site. */
export function newLedgerId(now = new Date()) {
  return `L-${now.getTime().toString(36).toUpperCase()}${Math.floor(Math.random() * 1296).toString(36).toUpperCase().padStart(2, '0')}`;
}
