#!/usr/bin/env node
/**
 * Prints a quick look at the demo store: what is in it, this morning's
 * markdown list, how three sample reports are triaged, and last week's shrink.
 *
 *   node scripts/demo.js [--now 2026-11-27T22:40:00.000Z] [--seed 28]
 */

import { markdownList } from '../src/domain/expiry.js';
import { formatCents } from '../src/domain/money.js';
import { shrinkReport } from '../src/domain/reports.js';
import { DEFAULT_SEED, DEMO_NOW, createDemoStore } from '../src/domain/seed.js';
import { formatLocal } from '../src/domain/time.js';
import { isUnresolved, triage } from '../src/domain/triage.js';

/** @param {string} name */
function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const now = arg('now') ?? DEMO_NOW;
const seed = arg('seed') === undefined ? DEFAULT_SEED : Number(arg('seed'));
if (Number.isNaN(Date.parse(now))) throw new RangeError(`--now must be an ISO date, got ${now}`);

const demo = createDemoStore({ seed, now });
const { store, zones, products, staff, shifts, batches, reports, ledger } = demo;
const tz = store.timeZone;
const pct = (p) => (p === null ? 'n/a' : `${p > 0 ? '+' : ''}${p}%`);
const line = (text = '') => console.log(text);
const heading = (text) => {
  line();
  line(text);
  line('-'.repeat(text.length));
};

line(`${store.name}, seed ${seed}, as of ${formatLocal(now, tz)} (${tz})`);
heading('Store');
line(`${zones.length} zones, ${products.length} products, ${staff.length} staff (${staff.filter((s) => s.role === 'lead').length} leads), ${shifts.length} shifts a week`);
line(`${reports.length} reports in the history (${reports.filter(isUnresolved).length} still open), ${ledger.length} ledger entries, ${batches.length} batches on hand`);

heading("Today's markdown list (top 5 by $ at risk)");
const list = markdownList({ batches, products, now, store });
for (const item of list.slice(0, 5)) {
  line(`- ${item.text}  [${formatCents(item.atRiskCents)} at cost, recovers ~${formatCents(item.recoveredCents)}]`);
}
line(`${list.length} items in total`);

heading('Triage of three new reports');
const openReports = reports.filter(isUnresolved);
const samples = [
  { id: 'R-DEMO-1', type: 'hazard', zoneId: 'z-leafy', kind: 'wet_floor', createdAt: now, status: 'open' },
  { id: 'R-DEMO-2', type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 3, grade: 'C', createdAt: now, status: 'open' },
  { id: 'R-DEMO-3', type: 'gap', zoneId: 'z-tropical', productId: 'kiwifruit', facingsEmpty: 2, createdAt: now, status: 'open' },
];
for (const report of samples) {
  const r = triage(report, { products, zones, staff, shifts, openReports, batches, now, store });
  const what = report.productId ? `${report.type} / ${products.find((p) => p.id === report.productId)?.name}` : `${report.type} / ${report.kind}`;
  line(`${report.id} (${what}): ${r.priority}, due ${formatLocal(r.dueAt, tz)}, ${r.assignee ? `assigned to ${r.assignee.name}` : 'unassigned'}`);
  for (const reason of r.reasons) line(`    ${reason}`);
}

heading('Last week: shrink at cost');
const week = shrinkReport({ ledger, reports, products, zones, store, period: 'week', now, offset: -1, topN: 5 });
const t = week.totals;
line(`${week.range.label}: ${formatCents(t.shrinkCents)} shrink from ${t.count} decisions on ${t.kg} kg of stock (${formatCents(t.costCents)} at cost, ${formatCents(t.recoveredCents)} expected back from markdowns, value bags and juicing)`);
line(`vs ${week.previousRange.label}: ${formatCents(week.previousTotals.shrinkCents)} (${pct(week.comparison.shrinkCents.pct)})`);
line(`Gap lost sales (not stock, counted apart): ${formatCents(t.lostSalesCents)} over ${t.gapCount} gaps`);
line('By zone:');
for (const z of week.byZone) {
  line(`  ${z.zoneName.padEnd(30)} ${formatCents(z.shrinkCents).padStart(10)}  ${pct(z.change.shrinkCents.pct).padStart(8)}`);
}
line('By reason:');
for (const r of week.byReason) {
  const amount = r.reason === 'gap_lost_sales' ? `${formatCents(r.lostSalesCents)} lost sales` : formatCents(r.shrinkCents);
  line(`  ${r.reason.padEnd(30)} ${amount.padStart(10)}`);
}
line('Top products:');
for (const p of week.topProducts) {
  line(`  ${p.productName.padEnd(30)} ${formatCents(p.shrinkCents).padStart(10)}  (${p.kg} kg, ${p.count} decisions)`);
}
