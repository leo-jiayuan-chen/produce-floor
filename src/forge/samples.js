// A handful of fresh floor reports added when the demo store is loaded, so
// the map has live work on it at any time of day. They go through the same
// triage as real reports, timed a few minutes apart before `now`.

import { triage, isUnresolved } from '../domain/triage.js';
import { addMinutes, toDate } from '../domain/time.js';

/** Minutes before `now`, report fields. */
export const SAMPLE_DRAFTS = Object.freeze([
  { ago: 4, report: { type: 'hazard', zoneId: 'z-leafy', kind: 'wet_floor', note: 'Mist drip in the aisle at bay 2' } },
  { ago: 41, report: { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 6, grade: 'C', note: 'mould' } },
  { ago: 22, report: { type: 'gap', zoneId: 'z-tomato', productId: 'avocado', facingsEmpty: 3 } },
  { ago: 18, report: { type: 'damaged', zoneId: 'z-tropical', productId: 'banana', qty: 4.5, grade: 'B', note: 'split skins' } },
  { ago: 75, report: { type: 'price', zoneId: 'z-citrus', productId: 'mandarin', issue: 'wrong_price' } },
]);

const nextId = (reports) => {
  let max = 0;
  for (const r of reports) {
    const m = /^R-(\d+)$/.exec(r.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
};

/**
 * Triage the sample drafts against the demo store, oldest first.
 * @param {{store: any, zones: any[], products: any[], staff: any[], shifts: any[], batches: any[], reports: any[]}} data
 * @param {Date|string|number} now
 */
export function sampleReports(data, now) {
  const at = toDate(now);
  let seq = nextId(data.reports);
  const open = data.reports.filter(isUnresolved);
  const out = [];
  const drafts = [...SAMPLE_DRAFTS].sort((a, b) => b.ago - a.ago);
  for (const d of drafts) {
    const createdAt = addMinutes(at, -d.ago);
    const { note, ...fields } = d.report;
    const input = { id: `R-${String(seq++).padStart(4, '0')}`, ...fields, createdAt: createdAt.toISOString() };
    const result = triage(input, { ...data, openReports: [...open, ...out], now: createdAt });
    out.push({
      ...input,
      note: note ?? null,
      source: 'demo',
      reportedBy: null,
      priority: result.priority,
      slaMinutes: result.slaMinutes,
      dueAt: result.dueAt,
      assigneeId: result.assignee ? result.assignee.staffId : null,
      duplicateOf: result.duplicateOf,
      relatedIds: result.relatedIds,
      atRiskCents: result.atRiskCents,
      atRiskKind: result.atRiskKind,
      recommendation: result.recommendation,
      reasons: result.reasons,
      status: 'open',
    });
  }
  return out;
}
