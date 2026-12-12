// How well the app reads a floor report typed as a sentence (Rovo chat, or a
// portal request without the panel). Each report in eval/reports.json comes
// with an answer key: what a supervisor would take from the sentence alone.
//
//   node scripts/eval-text.js            summary
//   node scripts/eval-text.js --list     every report that was not read right
//
// A report counts as read right when every field the app filled matches the
// key and the app asked only for what the sentence left out.

import { readFileSync } from 'node:fs';
import { createDemoStore } from '../src/domain/seed.js';
import { reportFromText } from '../src/forge/parse.js';

const REPORTS = JSON.parse(readFileSync(new URL('../eval/reports.json', import.meta.url), 'utf8'));
const ctx = createDemoStore({ now: '2026-12-19T10:00:00+11:00' });
const productName = (id) => ctx.products.find((p) => p.id === id)?.name;
const zoneName = (id) => ctx.zones.find((z) => z.id === id)?.name;

/** The fields that matter for each kind of report, and what the app asks when one is missing. */
const FIELDS = {
  damaged: ['product', 'zone', 'qty', 'grade'],
  gap: ['product', 'zone', 'facings'],
  price: ['product', 'zone', 'issue'],
  hazard: ['zone', 'kind'],
};
const ASKS = { product: /which product/, zone: /which zone/, qty: /how (much|many)/, grade: /how bad/, issue: /tag/, kind: /kind of hazard/ };

function read(text) {
  const { report, missing } = reportFromText(text, ctx);
  return {
    got: {
      type: report.type ?? null,
      product: productName(report.productId) ?? null,
      zone: zoneName(report.zoneId) ?? null,
      qty: report.qty ?? null,
      grade: report.grade ?? null,
      facings: report.facingsEmpty ?? null,
      issue: report.issue ?? null,
      kind: report.kind ?? null,
    },
    missing,
  };
}

const score = REPORTS.map((key) => {
  const { got, missing } = read(key.text);
  if (got.type === null) return { key, got, missing, outcome: 'extra', wrong: [], extra: ['type'] };
  if (got.type !== key.type) return { key, got, missing, outcome: 'wrong', wrong: ['type'], extra: [] };
  const wrong = [];
  const extra = [];
  for (const f of FIELDS[key.type]) {
    const want = key[f] ?? null;
    const asked = missing.some((m) => ASKS[f]?.test(m));
    if (got[f] !== null && want !== null && got[f] !== want) wrong.push(f);
    else if (got[f] !== null && want === null) wrong.push(f);
    else if (got[f] === null && want !== null && asked) extra.push(f);
  }
  const outcome = wrong.length ? 'wrong' : extra.length ? 'extra' : missing.length ? 'asked' : 'right';
  return { key, got, missing, outcome, wrong, extra };
});

const count = (o) => score.filter((s) => s.outcome === o).length;
const n = score.length;
console.log(`${n} reports`);
console.log(`  read right, no question:              ${count('right')}`);
console.log(`  read right, asked for what was left out: ${count('asked')}`);
console.log(`  asked for something the sentence said: ${count('extra')}`);
console.log(`  a field read wrong:                    ${count('wrong')}`);
for (const t of Object.keys(FIELDS)) {
  const of = score.filter((s) => s.key.type === t);
  const ok = of.filter((s) => s.outcome === 'right' || s.outcome === 'asked').length;
  console.log(`  ${t.padEnd(8)} ${ok}/${of.length}`);
}
const fieldsSeen = {};
for (const s of score) {
  for (const f of ['type', ...FIELDS[s.key.type]]) {
    fieldsSeen[f] ??= { ok: 0, of: 0 };
    fieldsSeen[f].of += 1;
    const typeOk = s.got.type === s.key.type;
    if (f === 'type' ? typeOk : typeOk && !s.wrong.includes(f) && !s.extra.includes(f)) fieldsSeen[f].ok += 1;
  }
}
console.log('  by field: ' + Object.entries(fieldsSeen).map(([f, v]) => `${f} ${v.ok}/${v.of}`).join(', '));

if (process.argv.includes('--list')) {
  for (const s of score.filter((x) => x.outcome === 'wrong' || x.outcome === 'extra')) {
    console.log(`\n[${s.outcome}${s.wrong.length ? ': ' + s.wrong.join(', ') : ''}${s.extra.length ? '; asked for ' + s.extra.join(', ') : ''}] ${s.key.text}`);
    for (const f of ['type', ...(FIELDS[s.key.type] ?? [])]) {
      if (s.wrong.includes(f) || s.extra.includes(f)) console.log(`    ${f}: key ${JSON.stringify(s.key[f])}, app ${JSON.stringify(s.got[f])}`);
    }
    if (s.missing.length) console.log(`    app asks: ${s.missing.join('; ')}`);
  }
}
