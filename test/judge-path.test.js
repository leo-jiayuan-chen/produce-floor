// The path the README gives a judge, in its order, on one site: open the
// floor page, set up a project, put the request type on the portal, raise the
// strawberry report from the portal, read it in Jira, work it on the floor,
// ask Rovo, then start over. The judge is a site admin who is not on the
// roster. Each step checks what the README says they should see, so the two
// cannot drift apart. Run with --experimental-test-module-mocks (npm test).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installForgeFakes } from './helpers/forge-fakes.js';

const fakes = installForgeFakes();
const WED = '2026-12-02T03:15:00.000Z'; // Wed 14:15 in Sydney
mock.timers.enable({ apis: ['Date'], now: Date.parse(WED) });

const { floorHandler, portalHandler } = await import('../src/forge/resolvers.js');
const { onIssueEvent } = await import('../src/forge/trigger.js');
const actions = await import('../src/forge/actions.js');
const { APP_UUID } = await import('../src/forge/jira.js');
const { adfToText } = await import('../src/forge/adf.js');

const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const T = { timeout: 60000 };
const JUDGE = 'acc-judge';
const call = (handler, functionKey, payload = {}, context = {}) =>
  handler({ call: { functionKey, payload }, context }, { principal: { accountId: JUDGE } });
const floor = (fn, payload) => call(floorHandler, fn, payload);
const rovo = { principal: { accountId: JUDGE } };
const said = (c) => adfToText(c.body).trim();
const isInternal = (c) => c.properties.find((p) => p.key === 'sd.public.comment')?.value?.internal;
const cents = (m) => m?.cents ?? m;

/** Nothing a judge reads should carry a broken value. */
function clean(label, out) {
  const s = JSON.stringify(out);
  assert.doesNotMatch(s, /NaN|undefined|\[object Object\]|Infinity/, `${label}: ${s.slice(0, 300)}`);
  return out;
}

/** A fresh site where the judge is a site admin (so a Jira admin) and an agent. */
function freshSite() {
  fakes.reset();
  fakes.jira.userPermissions.add('ADMINISTER');
  fakes.jira.me = { accountId: JUDGE };
  fakes.jira.projects = [];
  fakes.jira.desks = [];
}

/** The portal form: JSM creates the request and the panel saves its fields on it. */
async function portalReport(key, fields, summary) {
  fakes.jira.addIssue(key, { summary, properties: { [`${APP_UUID}-report`]: { pd: 1, ...fields } } });
  await onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key, fields: { project: { id: fakes.jira.projects[0].id } } } });
  return fakes.jira.issues.get(key);
}

test('the README path for a judge, from the floor page to starting over', T, async () => {
  freshSite();

  // Open the floor page: the demo store is built, nothing is connected yet.
  const opened = clean('first visit', await floor('getFloor'));
  assert.equal(opened.error, undefined);
  assert.equal(opened.floor.project, null, 'the box asks to connect a project');
  assert.ok(opened.floor.items.length > 0 && opened.floor.markdown.length > 0, 'the demo store has items and a markdown list');
  assert.ok(opened.floor.handover && opened.floor.shrink, 'shrink and handover cards have data');
  assert.equal(opened.floor.zones.length, 11);
  assert.ok(README.includes('11 zones (10 on the floor and a markdown shelf), 42 products'));
  assert.equal(Object.keys(opened.floor.products).length, 42);
  assert.equal(Object.keys(opened.floor.staff).length, 9);

  // Connect a service project: Set up project with the suggested name and key.
  assert.ok(README.includes('keep the name **Produce Floor** and key **PF**'));
  const setUp = clean('set up', await floor('createProject', { key: 'PF', name: 'Produce Floor' }));
  assert.equal(setUp.error, undefined);
  assert.deepEqual({ key: setUp.floor.project.key, name: setUp.floor.project.name }, { key: 'PF', name: 'Produce Floor' });
  assert.equal(setUp.requestType.name, 'Report a floor problem');
  assert.equal(setUp.requestType.created, true);
  assert.ok(setUp.floor.project.portalId, 'a Customer portal link can be shown');
  // Jira files the new type under Unassigned: the yellow note stays until it is on the portal.
  assert.equal((await floor('requestTypeStatus')).onPortal, false);
  const type = fakes.jira.requestTypes.find((t) => t.id === setUp.requestType.id);
  type.groupIds.push('1');
  assert.equal((await floor('requestTypeStatus')).onPortal, true);

  // The portal panel shows on this project's portal, with the README's choices.
  const panel = clean('portal', await call(portalHandler, 'portalOptions', {}, { extension: { portal: { id: setUp.floor.project.portalId } } }));
  assert.equal(panel.show, true);
  const catalog = JSON.stringify(panel);
  for (const words of ['Chilled Berries & Cherries', 'Strawberries 250 g']) assert.ok(catalog.includes(words), words);
  const elsewhere = await call(portalHandler, 'portalOptions', {}, { extension: { portal: { id: '999' } } });
  assert.equal(elsewhere.show, false, 'hidden on other portals once a project is connected');

  // Try it 1: the strawberry report from the portal.
  const before = opened.floor.kpis;
  const issue = await portalReport('PF-1', { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 6, grade: 'C' }, 'Mouldy strawberries in the berry chiller');
  assert.equal(issue.priority, fakes.jira.priorities.find((p) => p.name === 'High').id, 'Priority High');
  for (const label of ['pf-damaged', 'pf-strawberry', 'pf-zone-berries']) assert.ok(issue.labels.includes(label), label);
  const [note, reply] = issue.comments;
  assert.equal(isInternal(note), true);
  assert.match(said(note), /^P2 · High · respond by \d\d:\d\d \(30 min\)/);
  for (const part of ['Do: Dump', 'At risk: $14.88 at cost', 'On it:']) assert.ok(said(note).includes(part), part);
  assert.equal(isInternal(reply), false);
  assert.match(said(reply), /^Thanks\. \S+ has this and will sort it by \d\d:\d\d\.$/);
  assert.equal(issue.assignee, null, 'no assignee: the judge is not on the roster');
  for (const words of ['respond by 21:40 (30 min)', '"Do: Dump", "At risk: $14.88 at cost" and "On it:"', 'Thanks. Liam has this and will sort it by 21:40.']) {
    assert.ok(README.includes(words), `README example "${words}"`);
  }

  // Reload the floor page: one more open item, $14.88 more at risk, in the berries zone.
  const after = clean('after the report', await floor('getFloor'));
  assert.equal(after.floor.kpis.open, before.open + 1);
  const mine = after.floor.items.find((i) => i.key === 'PF-1');
  assert.equal(mine.zone, 'z-berries');
  assert.equal(mine.cents, 1488);
  const strawberriesOnMarkdown = after.floor.markdown.some((m) => m.product === 'strawberry');
  if (!strawberriesOnMarkdown) assert.equal(cents(after.floor.kpis.atRisk) - cents(before.atRisk), 1488);

  // Try it 2: the zone panel and Dump.
  const berries = after.floor.zones.find((z) => z.id === 'z-berries');
  assert.equal(berries.name, 'Chilled Berries & Cherries');
  assert.equal(mine.decisions[0].label, 'Dump');
  const dumped = clean('dump', await floor('decide', { ref: 'PF-1', decision: 'dump', gen: after.gen }));
  assert.equal(dumped.error, undefined);
  assert.deepEqual(
    { what: dumped.done.what, shrink: dumped.done.shrinkCents, closed: dumped.done.closedInJira, jira: dumped.done.jira },
    { what: '6 punnets Strawberries 250 g', shrink: 1488, closed: true, jira: null },
  );
  assert.ok(README.includes('"Dumped: 6 punnets Strawberries 250 g (PF-1). $14.88 shrink at cost. Closed in Jira."'));
  assert.equal(issue.fields.status.statusCategory.key, 'done', 'closed in Jira');
  const decided = said(issue.comments.at(-1));
  assert.equal(isInternal(issue.comments.at(-1)), true);
  // The judge is not on the roster, so the note says who it was booked to.
  assert.match(decided, /^Dump on the floor map: \$14\.88 shrink at cost\. Booked to .+, since whoever chose it is not on the roster\.$/);

  // Markdown today: the highlighted (first) choice on a row.
  const row = dumped.floor.markdown[0];
  const marked = clean('markdown', await floor('decideBatch', { batchId: row.batchId, decision: row.decisions[0].key, gen: dumped.gen }));
  assert.equal(marked.error, undefined);
  assert.ok(marked.done.recoveredCents + marked.done.shrinkCents > 0);
  assert.ok(!marked.floor.markdown.some((m) => m.batchId === row.batchId && m.qty === row.qty), 'the row is acted on');

  // Shift handover: the dump is done this shift; the shrink is booked this shift.
  assert.ok(marked.floor.handover.doneThisShift.some((d) => d.startsWith('PF-1 ')), 'PF-1 is done this shift');

  // Try it 3, the questions.
  const md = clean('rovo markdown', await actions.markdownAction({}));
  assert.equal(md.count, marked.floor.markdown.length, 'Rovo lists the same lines as Markdown today');
  const shrink = clean('rovo shrink', await actions.shrinkAction({}));
  assert.equal(shrink.error, undefined);
  const handover = clean('rovo handover', await actions.handoverAction({}));
  assert.ok(handover.doneThisShift.some((d) => d.startsWith('PF-1 ')));
  const zone = clean('rovo zone', await actions.zoneAction({ zone: 'berries' }));
  assert.equal(zone.zone, 'Chilled Berries & Cherries');

  // Try it 3, the changes. PF-1 is closed, so the same words are a new report, not a repeat.
  const again = clean('rovo strawberries', await actions.reportIssueAction({ what: '6 punnets of strawberries gone mouldy in the berry chiller' }, rovo));
  assert.equal(again.raised, true, again.error);
  assert.equal(again.priority, 'P2 (High in Jira)');
  assert.equal(cents(again.atRisk), 1488);
  assert.equal(again.suggestedAction, 'Dump');
  assert.equal(again.possibleDuplicateOf, null);
  const wet = clean('rovo wet floor', await actions.reportIssueAction({ what: 'Wet floor near the salad cooler' }, rovo));
  assert.equal(wet.raised, true, wet.error);
  assert.equal(wet.priority, 'P1 (Highest in Jira)');
  assert.equal(wet.zone, 'Multideck: Herbs & Salad Leaves');
  assert.equal(wet.suggestedAction, 'Mop + sign');
  const avocados = clean('rovo avocados', await actions.reportIssueAction({ what: 'No more avocados on the shelf in tropical' }, rovo));
  assert.equal(avocados.raised, true, avocados.error);
  assert.equal(avocados.zone, 'Tomatoes & Avocados');
  assert.match(avocados.note ?? '', /Tomatoes & Avocados/);
  const blueberries = clean('rovo blueberries', await actions.recordDecisionAction({ ref: (await actions.zoneAction({ zone: 'berries' })).damagedByProduct?.find((d) => /Blueberries/.test(JSON.stringify(d)))?.reports?.[0] ?? 'missing', decision: 'dump' }, rovo));
  assert.equal(blueberries.recorded, true, blueberries.error);
  const bananas = clean('rovo bananas', await actions.checkReportAction({ what: '8 hands of bananas bruised' }));
  assert.equal(bananas.complete, false);
  assert.match(JSON.stringify(bananas), /kg/);
  const noZone = clean('rovo no zone', await actions.checkReportAction({ what: 'there is water on the floor' }));
  assert.equal(noZone.complete, false);
  assert.ok(Array.isArray(noZone.zones) && noZone.zones.length > 0, 'the zones are listed');

  // Start over: Jira requests are kept.
  const reloaded = clean('load demo', await floor('loadDemo'));
  assert.equal(reloaded.error, undefined);
  assert.ok(reloaded.floor.items.some((i) => i.key === again.ticket), 'a request from Jira is kept');
  assert.ok(README.includes('"Demo store loaded up to now. Requests from Jira were kept."'));

  // Optional: put yourself on the roster.
  const onIt = said(issue.comments[0]).match(/On it: ([^(]+?) \(/)?.[1];
  const staffId = Object.entries(reloaded.floor.staff).find(([, s]) => s.name === onIt)?.[0];
  assert.ok(staffId, `the "On it" name ${onIt} is on the roster`);
  const linked = await floor('linkMe', { staffId });
  assert.equal(linked.error, undefined);
  assert.equal(linked.me.staffId, staffId);
});

test('the README explains every scope the manifest asks the judge to accept', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const block = manifest.split(/^permissions:/m)[1].split(/^\S/m)[0];
  const scopes = [...block.split(/^\s+content:/m)[0].matchAll(/^\s+- ([a-z:-]+)\s*$/gm)].map((m) => m[1]);
  assert.ok(scopes.length >= 10, `found ${scopes.length} scopes`);
  const listed = [...README.matchAll(/- `([a-z:-]+)`: /g)].map((m) => m[1]);
  assert.deepEqual([...listed].sort(), [...scopes].sort());
});

// Judges open the page at any hour of their own day. Each of these is a time
// in Sydney a judge in the US or Europe may well land on.
const TIMES = {
  'Mon 03:00': '2026-11-29T16:00:00.000Z',
  'Mon 07:00': '2026-11-29T20:00:00.000Z',
  'Tue 05:00': '2026-11-30T18:00:00.000Z',
  'Wed 01:00': '2026-12-01T14:00:00.000Z',
  'Sat 23:30': '2026-12-05T12:30:00.000Z',
};

test('at any hour, the judge path gives no broken values and the report is still triaged', T, async () => {
  for (const [when, iso] of Object.entries(TIMES)) {
    mock.timers.setTime(Date.parse(iso));
    freshSite();
    clean(`${when} first visit`, await floor('getFloor'));
    const setUp = clean(`${when} set up`, await floor('createProject', { key: 'PF', name: 'Produce Floor' }));
    assert.equal(setUp.error, undefined, when);
    const issue = await portalReport('PF-1', { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 6, grade: 'C' }, 'Mouldy strawberries in the berry chiller');
    assert.ok(issue.labels.includes('pf-damaged'), `${when}: triaged`);
    assert.match(said(issue.comments[0]), /^P2 · High/, when);
    // Nobody may be on: the reply still says when it will be seen to.
    assert.match(said(issue.comments[1]), /^Thanks\./, when);
    const after = clean(`${when} floor`, await floor('getFloor'));
    clean(`${when} dump`, await floor('decide', { ref: 'PF-1', decision: 'dump', gen: after.gen }));
    clean(`${when} rovo handover`, await actions.handoverAction({}));
    clean(`${when} rovo shrink`, await actions.shrinkAction({}));
    const wet = clean(`${when} rovo wet floor`, await actions.reportIssueAction({ what: 'Wet floor near the salad cooler' }, rovo));
    assert.equal(wet.raised, true, `${when}: ${wet.error}`);
  }
  mock.timers.setTime(Date.parse(WED));
});
