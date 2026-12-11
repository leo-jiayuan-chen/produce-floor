import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore } from '../src/domain/seed.js';
import { adfToText, askForInfoComment, clockTime, decisionComment, JIRA_PRIORITY, readFromText, triageComment, triageReply } from '../src/forge/adf.js';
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
  const straw = samples.find((r) => r.productId === 'blueberry');
  const body = flat(triageComment(straw, { store: data.store, staff: data.staff, suggestion: 'Dump', assignedInJira: false }));
  assert.match(body, /^P2 · High · respond by \d\d:\d\d \(30 min\)/);
  assert.match(body, /Do: Dump/);
  assert.match(body, /At risk: \$14\.40 at cost/);
  assert.match(body, /On it: Aisha Rahman \(no Jira account linked/);
  for (const r of straw.reasons) assert.ok(body.includes(r));

  const gap = samples.find((r) => r.type === 'gap');
  const gapBody = flat(triageComment(gap, { store: data.store, staff: data.staff, suggestion: 'Restock', assignedInJira: true }));
  assert.match(gapBody, /Lost sales if left: ~\$18\.00/);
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
  const straw = samples.find((r) => r.productId === 'blueberry');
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

// What a judge sees in Jira: the read-from-text line and the reply to the reporter.

test('a report read from the text says what was understood, in one line', () => {
  const catalog = { products: data.products, zones: data.zones };
  assert.equal(readFromText({ type: 'damaged', productId: 'strawberry', zoneId: 'z-berries', qty: 6, grade: 'C' }, catalog),
    '6 punnets · Strawberries 250 g · Chilled Berries & Cherries · damaged, grade C');
  assert.equal(readFromText({ type: 'damaged', productId: 'lemon', zoneId: 'z-citrus', qty: 4, grade: 'B' }, catalog),
    '4 each · Lemons · Citrus & Kiwifruit · damaged, grade B');
  assert.equal(readFromText({ type: 'gap', productId: 'lemon', zoneId: 'z-citrus', facingsEmpty: 2 }, catalog), 'Lemons · Citrus & Kiwifruit · empty shelf, 2 facings');
  assert.equal(readFromText({ type: 'gap', productId: 'lemon', zoneId: 'z-citrus' }, catalog), 'Lemons · Citrus & Kiwifruit · empty shelf');
  assert.equal(readFromText({ type: 'price', productId: 'lemon', zoneId: 'z-citrus', issue: 'missing' }, catalog), 'Lemons · Citrus & Kiwifruit · price tag, no tag');
  assert.equal(readFromText({ type: 'hazard', zoneId: 'z-tropical', kind: 'wet_floor' }, catalog), 'Bananas & Tropical · hazard, wet floor');
  assert.equal(readFromText({ type: 'hazard', zoneId: 'z-tropical', kind: 'other' }, catalog), 'Bananas & Tropical · hazard');

  const straw = samples.find((r) => r.productId === 'blueberry');
  const ctx = { store: data.store, staff: data.staff, suggestion: 'Dump', assignedInJira: false, ...catalog };
  const line = /Read from your text: 6 punnets · Blueberries 125 g · Chilled Berries & Cherries · damaged, grade C\n/;
  assert.match(flat(triageComment({ ...straw, parsedFrom: 'text' }, ctx)), line);
  assert.match(flat(triageComment({ ...straw, parsedFrom: 'text+reply' }, ctx)), line);
  // Second line, under the priority.
  assert.match(flat(triageComment({ ...straw, parsedFrom: 'text' }, ctx)).split('\n')[1], /^Read from your text: /);
  for (const parsedFrom of ['panel', 'panel+text', undefined]) {
    assert.doesNotMatch(flat(triageComment({ ...straw, parsedFrom }, ctx)), /Read from your text/, String(parsedFrom));
  }
});

test('the reply names who has it and by when, or when the next shift starts', () => {
  const ctx = (now) => ({ store: data.store, staff: data.staff, shifts: data.shifts, now });
  const says = (report, now = NOW) => flat(triageReply(report, ctx(now))).trim();
  const damaged = { type: 'damaged', assigneeId: 'S05' };
  assert.equal(says({ ...damaged, dueAt: '2026-12-02T03:45:00.000Z' }), 'Thanks. Aisha has this and will sort it by 14:45.');
  assert.equal(says({ ...damaged, dueAt: '2026-12-02T19:20:00.000Z' }), 'Thanks. Aisha has this and will sort it by 06:20 tomorrow.');
  assert.equal(says({ ...damaged, dueAt: '2026-12-04T19:20:00.000Z' }), 'Thanks. Aisha has this and will sort it by 06:20 on Sat.');
  assert.equal(says({ type: 'hazard', assigneeId: 'S03', dueAt: '2026-12-02T03:25:00.000Z' }), 'Thanks. Mia is on the way; please keep people clear until then.');
  // Nobody on: Thu 05:00, between the night fill and the early shift; Sat 23:00, before Sunday's 07:00 start.
  assert.equal(says({ type: 'gap', assigneeId: null, dueAt: 'x' }, '2026-12-02T18:00:00.000Z'),
    'Thanks. Nobody is on shift right now. The next shift starts at 06:00 and will pick this up.');
  assert.equal(says({ type: 'hazard', assigneeId: null, dueAt: 'x' }, '2026-12-05T12:00:00.000Z'),
    'Thanks. Nobody is on shift right now; the next shift starts at 07:00 tomorrow. Please keep people clear until then.');
  // No roster at all: nothing worth saying.
  assert.equal(triageReply({ type: 'gap', assigneeId: null }, { store: data.store, staff: data.staff, shifts: [], now: NOW }), null);
  // Plain words only.
  for (const t of [says({ ...damaged, dueAt: '2026-12-02T03:45:00.000Z' }), says({ type: 'hazard', assigneeId: null }, '2026-12-05T12:00:00.000Z')]) {
    assert.doesNotMatch(t, /—|–/);
  }
});

test('a decision by someone not on the roster says who it was booked to instead of naming them', () => {
  const dump = flat(decisionComment({ label: 'Dump', byName: 'Priya Nair', via: 'on the floor map', linked: false, ledgerEntry: { recoveredCents: 0, shrinkCents: 1488 } }));
  assert.equal(dump.trim(), 'Dump on the floor map: $14.88 shrink at cost. Booked to Priya Nair, since whoever chose it is not on the roster.');
  const mop = flat(decisionComment({ label: 'Mop + sign', byName: 'Josh', via: 'in Rovo', linked: false, ledgerEntry: null }));
  assert.equal(mop.trim(), 'Mop + sign in Rovo. Booked to Josh, since whoever chose it is not on the roster.');
});
