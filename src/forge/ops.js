// Decisions on the floor: closing a report or acting on a markdown batch.
// Pure functions over the loaded state; storage.js writes the results back.

import { allowedOptions, decideDamaged, optionFromKey, optionKey, resolveGap } from '../domain/disposition.js';
import { actOnMarkdownItem, markdownList } from '../domain/expiry.js';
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
  duplicate: 'Close as duplicate',
});

const HAZARD_ACTION = { wet_floor: 'Mop + sign', spill: 'Mop + sign', broken_crate: 'Clear + sign', other: 'Make safe' };

/** Case-insensitive lookup by report id or Jira issue key. */
export function findReport(state, ref) {
  if (!ref) return undefined;
  const want = String(ref).trim().toUpperCase();
  return state.reports.find((r) => r.id.toUpperCase() === want || (r.issueKey && r.issueKey.toUpperCase() === want));
}

/**
 * The decisions a report can take right now, recommended first. A suspected
 * duplicate can also be closed as one, which books nothing; that comes first
 * while the original is still open.
 * @returns {{key: string, label: string}[]}
 */
export function reportDecisions(state, report) {
  if (!report || !isUnresolved(report)) return [];
  const own = ownDecisions(state, report);
  if (!report.duplicateOf) return own;
  const close = { key: 'duplicate', label: DECISION_LABELS.duplicate };
  const original = state.reports.find((r) => r.id === report.duplicateOf);
  return original && isUnresolved(original) ? [close, ...own] : [...own, close];
}

function ownDecisions(state, report) {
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
  const keys = allowedOptions({ product, qty: item.qty, expired: item.reason === 'expired', store: state.store }).map(optionKey);
  const rec = optionKey(item.option);
  if (!keys.includes(rec)) keys.unshift(rec);
  keys.sort((a, b) => (a === rec ? -1 : b === rec ? 1 : 0));
  return keys.map((key) => ({ key, label: DECISION_LABELS[key] }));
}

/** Whether this Jira account is linked to someone on the roster. */
export function isLinked(state, accountId) {
  return Boolean(accountId) && Object.values(state.config?.staffAccounts ?? {}).includes(accountId);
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
  if (chosen.key === 'duplicate') {
    next = { ...report, status: 'done', resolvedAt: when, resolvedBy: by, resolution: 'duplicate' };
  } else if (report.type === 'gap') {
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
  // Acting on it as a report of its own settles that it was not a duplicate.
  if (chosen.key !== 'duplicate') delete next.duplicateOf;
  next.decision = chosen.key;
  return { report: next, ledgerEntry, decision: chosen.key, label: chosen.label };
}

/**
 * Act on a batch from today's markdown list. The batch leaves the shelf stock.
 * @returns {{ledgerEntry: any, batches: any[], item: any, decision: string, label: string}}
 */
export function decideBatch(state, { batchId, decision, by, at, ledgerId }) {
  const list = markdownList({ batches: state.batches, products: state.products, now: at, store: state.store });
  const wanted = String(batchId ?? '').trim().toUpperCase();
  const item = list.find((i) => i.batchId.toUpperCase() === wanted);
  if (!item) throw new RangeError(`Batch ${batchId} is not on today's markdown list`);
  const options = batchDecisions(state, item);
  const chosen = decision ? options.find((o) => o.key === decision) : options[0];
  if (!chosen) throw new RangeError(`${decision} is not allowed for batch ${item.batchId}; choose ${options.map((o) => o.key).join(', ')}`);
  const product = state.products.find((p) => p.id === item.productId);
  // A slow seller's markdown can be part of the batch; the rest stays on the shelf.
  const { ledgerEntry, left } = actOnMarkdownItem({
    item, product, option: optionFromKey(chosen.key), id: ledgerId, decidedBy: by, decidedAt: toIso(at), store: state.store,
  });
  const batches = state.batches.map((b) => (b.batchId === item.batchId ? { ...b, qty: left } : b)).filter((b) => b.qty > 0);
  return { ledgerEntry, batches, item, decision: chosen.key, label: chosen.label };
}
