// A handful of fresh floor reports added when the demo store is loaded, so
// the map has live work on it at any time of day. They go through the same
// triage as real reports, timed a few minutes apart before `now`.

import { intakeReport } from './intake.js';
import { addMinutes, toDate } from '../domain/time.js';

/**
 * Minutes before `now`, report fields. The products are ones the README and
 * the agent's examples do not use, so a judge's first report of strawberries,
 * bananas or avocados is not a repeat of a sample.
 */
export const SAMPLE_DRAFTS = Object.freeze([
  { ago: 4, report: { type: 'hazard', zoneId: 'z-leafy', kind: 'wet_floor', note: 'Mist drip in the aisle at bay 2' } },
  { ago: 41, report: { type: 'damaged', zoneId: 'z-berries', productId: 'blueberry', qty: 6, grade: 'C', note: 'mould' } },
  { ago: 22, report: { type: 'gap', zoneId: 'z-tropical', productId: 'mango', facingsEmpty: 3 } },
  { ago: 18, report: { type: 'damaged', zoneId: 'z-tomato', productId: 'truss-tomato', qty: 4.5, grade: 'B', note: 'split skins' } },
  { ago: 75, report: { type: 'price', zoneId: 'z-entrance', productId: 'nectarine', issue: 'wrong_price' } },
]);

/**
 * What the README and the agent's examples report ("6 punnets of strawberries
 * mouldy in berries", "8 hands of bananas bruised", "no more avocados", "water
 * on the floor by the bananas", "wet floor near the salad cooler").
 */
export const EXAMPLE_FIELDS = Object.freeze([
  { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry' },
  { type: 'damaged', zoneId: 'z-tropical', productId: 'banana' },
  { type: 'gap', zoneId: 'z-tomato', productId: 'avocado' },
  { type: 'hazard', zoneId: 'z-tropical' },
  { type: 'hazard', zoneId: 'z-herbs' },
]);

/**
 * What the demo history keeps clear of: the samples, so none is a repeat of
 * an older report, and the examples, so trying one is not a repeat either.
 */
export const SAMPLE_FIELDS = Object.freeze([...SAMPLE_DRAFTS.map((d) => d.report), ...EXAMPLE_FIELDS]);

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
  const out = [];
  const drafts = [...SAMPLE_DRAFTS].sort((a, b) => b.ago - a.ago);
  for (const d of drafts) {
    const { note, ...fields } = d.report;
    const id = `R-${String(seq++).padStart(4, '0')}`;
    out.push(intakeReport({ id, createdAt: addMinutes(at, -d.ago), fields, extra: { note: note ?? null } }, data, out));
  }
  return out;
}
