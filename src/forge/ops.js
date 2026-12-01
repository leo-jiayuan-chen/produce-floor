// Decisions on the floor: closing a report or acting on a markdown batch.
// Pure functions over the loaded state; storage.js writes the results back.

import { allowedOptions, decideDamaged, decideStock, optionFromKey, optionKey, resolveGap } from '../domain/disposition.js';
import { markdownList } from '../domain/expiry.js';
import { onShift } from '../domain/roster.js';
import { storeTimeZone } from '../domain/store.js';
import { isUnresolved } from '../domain/triage.js';
import { toIso } from '../domain/time.js';

export const DECISION_LABELS = Object.freeze({
  done: 'Done',
  restock: 'Restock',
  out_until_delivery: 'Out until delivery',
  markdown30: '30% off',
  markdown50: '50% off',
  value_bag: 'Value bag',
  juicing: 'Juicing bag',
  dump: 'Dump',
});

const HAZARD_ACTION = { wet_floor: 'Mop + sign', spill: 'Mop + sign', broken_crate: 'Clear + sign', other: 'Make safe' };

/** Case-insensitive lookup by report id or Jira issue key. */
export function findReport(state, ref) {
  if (!ref) return undefined;
  const want = String(ref).trim().toUpperCase();
  return state.reports.find((r) => r.id.toUpperCase() === want || (r.issueKey && r.issueKey.toUpperCase() === want));
}

/**
 * The decisions a report can take right now, recommended first.
 * @returns {{key: string, label: string}[]}
 */
export function reportDecisions(state, report) {
  if (!report || !isUnresolved(report)) return [];
  if (report.type === 'hazard') return [{ key: 'done', label: HAZARD_ACTION[report.kind] ?? 'Make safe' }];
  if (report.type === 'price') return [{ key: 'done', label: 'Reprint tag' }];
  if (report.type === 'gap') {
    if (report.status === 'waiting') return [{ key: 'restock', label: 'Restock' }];
    const first = report.recommendation?.action === 'out_until_delivery' ? 'out_until_delivery' : 'restock';
    const keys = first === 'restock' ? ['restock', 'out_until_delivery'] : ['out_until_delivery', 'restock'];
    return keys.map((key) => ({ key, label: DECISION_LABELS[key] }));
  }
  const product = state.products.find((p) => p.id === report.productId);
  if (!product) return [];
  const keys = allowedOptions({ product, qty: report.qty, grade: report.grade, store: state.store }).map(optionKey);
  const rec = report.recommendation?.key;
  if (rec && keys.includes(rec)) keys.sort((a, b) => (a === rec ? -1 : b === rec ? 1 : 0));
  return keys.map((key) => ({ key, label: DECISION_LABELS[key] }));
}

/** Decisions for a markdown batch (no damage grade), recommended first. */
export function batchDecisions(state, item) {
  const product = state.products.find((p) => p.id === item.productId);
  if (!product) return [];
  const keys = allowedOptions({ product, qty: item.qty, store: state.store })
    .map(optionKey)
    .filter((k) => k !== 'dump' || item.reason === 'expired');
  const rec = optionKey(item.option);
  if (!keys.includes(rec)) keys.unshift(rec);
  keys.sort((a, b) => (a === rec ? -1 : b === rec ? 1 : 0));
  return keys.map((key) => ({ key, label: DECISION_LABELS[key] }));
}

/**
 * Staff member recorded as deciding: the mapped Jira user, else the lead on
 * shift, else the first lead in the roster.
 */
export function actingStaffId(state, { accountId, now }) {
  const map = state.config?.staffAccounts ?? {};
  for (const [staffId, acc] of Object.entries(map)) if (acc && acc === accountId) return staffId;
  const on = onShift({ staff: state.staff, shifts: state.shifts, now, timeZone: storeTimeZone(state.store) });
  const lead = on.find((e) => e.member.role === 'lead') ?? on[0];
  if (lead) return lead.member.id;
  return (state.staff.find((s) => s.role === 'lead') ?? state.staff[0]).id;
}

/**
 * Apply a decision to a report.
 * @returns {{report: any, ledgerEntry: any|null, decision: string, label: string}}
 */
export function decideReport(state, { ref, decision, by, at, ledgerId }) {
  const report = findReport(state, ref);
  if (!report) throw new RangeError(`No report ${ref}`);
  if (!isUnresolved(report)) throw new RangeError(`${report.issueKey ?? report.id} is already done`);
  const options = reportDecisions(state, report);
  const chosen = decision ? options.find((o) => o.key === decision) : options[0];
  if (!chosen) {
    throw new RangeError(`${decision} is not allowed for ${report.issueKey ?? report.id}; choose ${options.map((o) => o.key).join(', ')}`);
  }
  const when = toIso(at);
  let ledgerEntry = null;
  let next;
  if (report.type === 'gap') {
    const product = state.products.find((p) => p.id === report.productId);
    next = { ...report, ...resolveGap({ report, outcome: /** @type {any} */ (chosen.key), at: when, by, product, store: state.store }) };
  } else if (report.type === 'damaged') {
    const product = state.products.find((p) => p.id === report.productId);
    ledgerEntry = decideDamaged({
      id: ledgerId, report, product, option: optionFromKey(chosen.key), decidedBy: by, decidedAt: when, store: state.store,
    });
    if (report.issueKey) ledgerEntry.issueKey = report.issueKey;
    next = { ...report, status: 'done', resolvedAt: when, resolvedBy: by, ledgerId: ledgerEntry.id };
  } else {
    next = { ...report, status: 'done', resolvedAt: when, resolvedBy: by };
  }
  next.decision = chosen.key;
  return { report: next, ledgerEntry, decision: chosen.key, label: chosen.label };
}

/**
 * Act on a batch from today's markdown list. The batch leaves the shelf stock.
 * @returns {{ledgerEntry: any, batches: any[], item: any, decision: string, label: string}}
 */
export function decideBatch(state, { batchId, decision, by, at, ledgerId }) {
  const list = markdownList({ batches: state.batches, products: state.products, now: at, store: state.store });
  const item = list.find((i) => i.batchId === batchId);
  if (!item) throw new RangeError(`Batch ${batchId} is not on today's markdown list`);
  const options = batchDecisions(state, item);
  const chosen = decision ? options.find((o) => o.key === decision) : options[0];
  if (!chosen) throw new RangeError(`${decision} is not allowed for batch ${batchId}; choose ${options.map((o) => o.key).join(', ')}`);
  const product = state.products.find((p) => p.id === item.productId);
  const ledgerEntry = decideStock({
    id: ledgerId, batchId, product, zoneId: item.zoneId, qty: item.qty, option: optionFromKey(chosen.key),
    reason: item.reason, decidedBy: by, decidedAt: toIso(at), store: state.store,
  });
  const batches = state.batches.filter((b) => b.batchId !== batchId);
  return { ledgerEntry, batches, item, decision: chosen.key, label: chosen.label };
}
