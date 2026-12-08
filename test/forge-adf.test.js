import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore } from '../src/domain/seed.js';
import { adfToText, askForInfoComment, clockTime, decisionComment, JIRA_PRIORITY, triageComment } from '../src/forge/adf.js';
import { SAMPLE_FIELDS, sampleReports } from '../src/forge/samples.js';

const NOW = '2026-12-02T03:15:00.000Z';
const data = createDemoStore({ now: NOW, liveSamples: SAMPLE_FIELDS });
const samples = sampleReports(data, NOW);

const flat = (doc) => adfToText(doc);

test('ADF descriptions read back as plain text', () => {
  const doc = {
    type: 'doc', version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Strawberries' }, { type: 'hardBreak' }, { type: 'text', text: '6 punnets' }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'mould' }] }] }] },
    ],
  };
  assert.equal(adfToText(doc), 'Strawberries\n6 punnets\nmould\n');
  assert.equal(adfToText(null), '');
  assert.equal(adfToText('plain'), 'plain');
});

test('times are shown in the store time zone', () => {
  assert.equal(clockTime(NOW, data.store), '14:15');
});

test('the triage note carries priority, due time, the action, money and reasons', () => {
  const straw = samples.find((r) => r.productId === 'strawberry');
  const body = flat(triageComment(straw, { store: data.store, staff: data.staff, suggestion: 'Dump', assignedInJira: false }));
  assert.match(body, /^P2 · High · respond by \d\d:\d\d \(30 min\)/);
  assert.match(body, /Do: Dump/);
  assert.match(body, /At risk: \$14\.88 at cost/);
  assert.match(body, /On it: Aisha Rahman \(no Jira account linked/);
  for (const r of straw.reasons) assert.ok(body.includes(r));

  const gap = samples.find((r) => r.type === 'gap');
  const gapBody = flat(triageComment(gap, { store: data.store, staff: data.staff, suggestion: 'Restock', assignedInJira: true }));
  assert.match(gapBody, /Lost sales if left: ~\$25\.00/);
  assert.match(gapBody, /Assignee: Aisha Rahman/);

  const price = samples.find((r) => r.type === 'price');
  assert.match(flat(triageComment(price, { store: data.store, staff: data.staff, suggestion: 'Reprint tag', assignedInJira: false })), /\(4 h\)/);

  const unassigned = { ...straw, assigneeId: null };
  assert.match(flat(triageComment(unassigned, { store: data.store, staff: data.staff, suggestion: 'Dump', assignedInJira: false })), /nobody on shift yet/);
});

test('the ask-for-info reply lists each missing field', () => {
  const body = flat(askForInfoComment(['where on the floor', 'which product']));
  assert.match(body, /Where on the floor\nWhich product/);
});

test('a decision note states the money when stock was booked', () => {
  const body = flat(decisionComment({ label: 'Value bag', byName: 'Priya Nair', via: 'on the floor map', ledgerEntry: { recoveredCents: 796, shrinkCents: 104 } }));
  assert.equal(body.trim(), 'Value bag by Priya Nair on the floor map: recovered $7.96, $1.04 shrink at cost');
  assert.equal(flat(decisionComment({ label: 'Mop + sign', byName: 'Josh', via: 'in Rovo', ledgerEntry: null })).trim(), 'Mop + sign by Josh in Rovo');
});

// Round 2 mutation tests (test/MUTATIONS.md, rows 64-214).

test('a dump note does not claim money recovered', () => {
  const body = flat(decisionComment({ label: 'Dump', byName: 'Priya Nair', via: 'on the floor map', ledgerEntry: { recoveredCents: 0, shrinkCents: 1488 } }));
  assert.equal(body.trim(), 'Dump by Priya Nair on the floor map: $14.88 shrink at cost');
});

test('the triage note: two hours reads as 2 h, a hazard has no money line, a possible duplicate is named', () => {
  const ctx = { store: data.store, staff: data.staff, suggestion: 'Dump', assignedInJira: false };
  const straw = samples.find((r) => r.productId === 'strawberry');
  assert.match(flat(triageComment({ ...straw, slaMinutes: 120 }, ctx)), /\(2 h\)/);
  assert.match(flat(triageComment({ ...straw, duplicateOf: 'PF-3' }, ctx)), /Possible duplicate of PF-3: the money at risk is counted there, not again here/);
  assert.doesNotMatch(flat(triageComment(straw, ctx)), /Possible duplicate/);
  const hazard = samples.find((r) => r.type === 'hazard');
  assert.equal(hazard.atRiskCents, 0);
  assert.doesNotMatch(flat(triageComment(hazard, { ...ctx, suggestion: 'Mop + sign' })), /At risk|Lost sales/);
});

test('priorities map to the Jira priority names', () => {
  assert.deepEqual({ ...JIRA_PRIORITY }, { P1: 'Highest', P2: 'High', P3: 'Medium', P4: 'Low' });
});

test('headings end their line like paragraphs', () => {
  const doc = { type: 'doc', content: [{ type: 'heading', content: [{ type: 'text', text: 'Strawberries' }] }, { type: 'paragraph', content: [{ type: 'text', text: '6 punnets' }] }] };
  assert.equal(adfToText(doc), 'Strawberries\n6 punnets\n');
});
