// The reports the README asks a judge to try, raised right after the demo
// store is loaded, are new reports: never a repeat of a demo report, at any
// time of day or week.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDemoStore } from '../src/domain/seed.js';
import { intakeReport } from '../src/forge/intake.js';
import { reportFromText } from '../src/forge/parse.js';
import { SAMPLE_FIELDS, sampleReports } from '../src/forge/samples.js';

const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');

/** As written in the README; the last one is the bananas example once its amount is given. */
const EXAMPLES = [
  '6 punnets of strawberries mouldy in berries',
  '6 punnets of strawberries gone mouldy in the berry chiller',
  'No more avocados on the shelf in tropical',
  'Wet floor near the salad cooler',
  'Water on the floor by the bananas',
];
const ANSWERED = ['8 hands of bananas bruised', 'about 3 kg'];
/** Said without a zone: only the zone is asked for. */
const NO_ZONE = 'there is water on the floor';

test('every example is in the README and reads as a complete report', () => {
  const s = createDemoStore({ now: '2026-12-02T03:15:00.000Z', liveSamples: SAMPLE_FIELDS });
  for (const ex of [...EXAMPLES, ...ANSWERED, NO_ZONE]) assert.ok(README.includes(ex), `README no longer says "${ex}"`);
  for (const ex of [...EXAMPLES, ANSWERED.join('. ')]) assert.deepEqual(reportFromText(ex, s).missing, [], ex);
  // Bananas are sold by weight: hands are asked again in kg.
  assert.deepEqual(reportFromText(ANSWERED[0], s).missing, ['how much in kg ("8 hands" is not a weight)']);
  assert.deepEqual(reportFromText(NO_ZONE, s).missing, ['which zone']);
});

test('no README example is a repeat of a demo report, whenever the demo is loaded', () => {
  const start = Date.parse('2026-12-01T13:30:00.000Z'); // Wed 2 Dec 00:30 in Sydney
  for (let h = 0; h < 7 * 24; h += 7) {
    const now = new Date(start + h * 3600_000).toISOString();
    const data = createDemoStore({ now, liveSamples: SAMPLE_FIELDS });
    const state = { ...data, reports: [...data.reports, ...sampleReports(data, now)] };
    for (const ex of [...EXAMPLES, ANSWERED.join('. ')]) {
      const { report } = reportFromText(ex, state);
      const made = intakeReport({ id: 'PF-1', createdAt: now, fields: report }, state);
      assert.equal(made.duplicateOf, null, `${now}: "${ex}" repeats ${made.duplicateOf}`);
    }
  }
});
