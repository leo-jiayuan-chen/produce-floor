// Rovo actions against the live store, as the agent calls them.
// Run with --experimental-test-module-mocks (the npm test script sets it).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { installForgeFakes } from './helpers/forge-fakes.js';

const fakes = installForgeFakes();
const NOW = '2026-12-02T03:15:00.000Z'; // Wed 14:15 in Sydney
mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

const actions = await import('../src/forge/actions.js');
const storage = await import('../src/forge/storage.js');

const T = { timeout: 30000 };
/** Newest open report matching `pred` (the demo's fresh samples). */
const latest = (state, pred) => state.reports.filter((r) => r.status === 'open' && pred(r)).at(-1);

test('the shrink period takes the words people use', T, async () => {
  fakes.reset();
  assert.equal((await actions.shrinkAction({})).period, 'this week so far');
  assert.equal((await actions.shrinkAction({ period: 'today' })).period, 'today');
  assert.equal((await actions.shrinkAction({ period: 'Last week' })).period, 'last week');
  assert.equal((await actions.shrinkAction({ period: 'previous-week' })).period, 'last week');
  assert.equal((await actions.shrinkAction({ inputs: { period: 'today' } })).period, 'today');
  assert.match((await actions.shrinkAction({ period: 'fortnight' })).error, /Period must be today, this_week or last_week/);
});

test('a decision in everyday words is recorded for the right item, by the linked person', T, async () => {
  fakes.reset();
  await storage.setConfig({ staffAccounts: { S05: 'acc-5' } });
  const tomato = latest(await storage.loadState(), (r) => r.productId === 'truss-tomato');
  const out = await actions.recordDecisionAction({ ref: ` ${tomato.id.toLowerCase()} `, decision: ' 50% OFF ' }, { principal: { accountId: 'acc-5' } });
  assert.equal(out.recorded, true, out.error);
  assert.equal(out.item, tomato.id);
  assert.equal(out.decision, '50% off');
  assert.equal(out.by, 'Aisha Rahman');
  assert.ok(out.recovered.cents > 0);
  assert.equal(out.jira, null);
});

test('out of stock parks a gap and says until when; a hazard closes with no money lines; binned is a dump', T, async () => {
  fakes.reset();
  const state = await storage.loadState();
  const parked = await actions.recordDecisionAction({ ref: latest(state, (r) => r.type === 'gap').id, decision: 'out of stock' });
  assert.equal(parked.status, 'waiting', parked.error);
  assert.ok(parked.waitingUntil);
  const safe = await actions.recordDecisionAction({ ref: latest(state, (r) => r.type === 'hazard').id, decision: 'mopped' });
  assert.equal(safe.recorded, true, safe.error);
  assert.equal(safe.status, 'done');
  assert.equal('recovered' in safe, false);
  const dumped = await actions.recordDecisionAction({ ref: latest(state, (r) => r.productId === 'blueberry').id, decision: 'binned' });
  assert.equal(dumped.decision, 'Dump', dumped.error);
});

test('a batch from the markdown list is acted on through the same action', T, async () => {
  fakes.reset();
  const row = (await actions.markdownAction({})).items[0];
  const out = await actions.recordDecisionAction({ ref: row.batchId });
  assert.equal(out.recorded, true, out.error);
  assert.ok(out.item.endsWith(`(${row.batchId})`));
});

test('a batch id typed in another case is still found', T, async () => {
  fakes.reset();
  const row = (await actions.markdownAction({})).items[0];
  const out = await actions.recordDecisionAction({ ref: row.batchId.toLowerCase() });
  assert.equal(out.recorded, true, out.error);
});

test('problems come back as an error the agent can read out', T, async () => {
  fakes.reset();
  assert.match((await actions.recordDecisionAction({ ref: 'R-9999' })).error, /No report R-9999/);
  assert.match((await actions.recordDecisionAction({})).error, /Which item/);
  assert.match((await actions.recordDecisionAction({ ref: '   ' })).error, /Which item/);
});

test('the reply says whether Jira was updated', T, async () => {
  fakes.reset();
  const hazard = latest(await storage.loadState(), (r) => r.type === 'hazard');
  for (const key of ['PF-1', 'PF-2']) {
    await storage.saveReport({ ...hazard, id: key, issueKey: key });
    fakes.jira.addIssue(key);
  }
  fakes.jira.override = ({ method, url }) => (method === 'POST' && url.pathname.endsWith('/PF-1/comment') ? { status: 500, body: 'down' } : undefined);
  const failed = await actions.recordDecisionAction({ ref: 'PF-1', decision: 'done' });
  assert.equal(failed.recorded, true, failed.error);
  assert.match(failed.jira, /^not updated: /);
  const ok = await actions.recordDecisionAction({ ref: 'PF-2', decision: 'done' });
  assert.equal(ok.jira, 'comment added, moved to Resolved');
});

test('a problem told to Rovo is raised on the portal as that person and triaged at once', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7' });
  const out = await actions.reportIssueAction({ what: '6 punnets of strawberries gone mouldy in the berry chiller' });
  assert.equal(out.raised, true, out.error);
  const issue = fakes.jira.issues.get(out.ticket);
  assert.equal(issue.raisedAs, 'user');
  assert.equal(issue.requestTypeId, '5');
  assert.match(out.priority, /^P2 \(High in Jira\)$/);
  assert.match(out.report, /Strawberries/);
  assert.ok(out.atRisk.cents > 0);
  assert.ok(out.dueBy);
  const saved = await storage.getReport(out.ticket);
  assert.equal(saved.productId, 'strawberry');
  assert.ok(saved.jira, 'written back to Jira');
  // The request type is remembered for next time.
  assert.equal((await storage.getConfig()).requestTypeId, '5');
});

test('what Rovo passes on over several lines becomes a one-line summary', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7' });
  const out = await actions.reportIssueAction({ what: '6 punnets of strawberries\ngone mouldy in the berry chiller' });
  assert.equal(out.raised, true, out.error);
  assert.equal(fakes.jira.issues.get(out.ticket).fields.summary, '6 punnets of strawberries gone mouldy in the berry chiller');
});

test('Rovo raises reports under the request type set-up kept, without a description it does not show', T, async () => {
  fakes.reset();
  fakes.jira.requestTypes = [
    { id: '1', name: 'Report a maintenance issue', issueTypeId: '10001', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'customfield_10051', required: true }] },
    { id: '12', name: 'Report a floor problem', issueTypeId: '10005', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }] },
  ];
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7', requestTypeId: '12', requestTypeFields: ['summary'] });
  const out = await actions.reportIssueAction({ what: 'water on the floor by the bananas, slippery' });
  assert.equal(out.raised, true, out.error);
  const issue = fakes.jira.issues.get(out.ticket);
  assert.equal(issue.requestTypeId, '12');
  const raise = fakes.jira.requests.find((r) => r.path === '/rest/servicedeskapi/request');
  assert.deepEqual(Object.keys(raise.body.requestFieldValues), ['summary']);
  // Nothing was listed or added: the kept type is used as is.
  assert.ok(!fakes.jira.requests.some((r) => r.path.endsWith('/requesttype')));
});

test('with no kept type, Rovo picks one that needs only a summary and never adds one', T, async () => {
  fakes.reset();
  fakes.jira.requestTypes = [
    { id: '1', name: 'Report a maintenance issue', issueTypeId: '10001', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'customfield_10051', required: true }] },
  ];
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7' });
  const refused = await actions.reportIssueAction({ what: 'water on the floor by the bananas, slippery' });
  assert.match(refused.error, /connect the project again/);
  assert.equal(fakes.jira.issues.size, 0);
  assert.equal(fakes.jira.requestTypes.length, 1);
  fakes.jira.requestTypes.push({ id: '5', name: 'Emailed request', issueTypeId: '10005', groupIds: [], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'description', required: false }] });
  const out = await actions.reportIssueAction({ what: 'water on the floor by the bananas, slippery' });
  assert.equal(out.raised, true, out.error);
  assert.equal(fakes.jira.issues.get(out.ticket).requestTypeId, '5');
  assert.equal((await storage.getConfig()).requestTypeId, '5');
});

test('a vague report raises nothing and says what is still needed', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7' });
  const out = await actions.reportIssueAction({ what: 'something is off with the strawberries' });
  assert.equal(out.raised, false);
  assert.ok(out.stillNeeded.length > 0);
  assert.match(out.understood, /Strawberries/);
  assert.equal(fakes.jira.issues.size, 0);
  assert.match((await actions.reportIssueAction({})).error, /What happened/);
});

test('with no project connected, raising a report says how to connect one', T, async () => {
  fakes.reset();
  const out = await actions.reportIssueAction({ what: 'water on the floor by the bananas, slippery' });
  assert.match(out.error, /connect one first/);
});

// Fixes after the live Rovo run of 12/9 (.notes/rovo-run-1209.md).

test('checking a report raises nothing, says what is understood and lists the zones when the zone is missing', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7' });
  const state = await storage.loadState();
  const hazard = await actions.checkReportAction({ what: 'there is a puddle in the aisle' });
  assert.deepEqual(hazard, { complete: false, understood: 'hazard', stillNeeded: ['which zone'], zones: state.zones.map((z) => z.name) });
  const done = await actions.checkReportAction({ what: 'wet floor near the salad cooler' });
  assert.equal(done.complete, true);
  assert.deepEqual(done.stillNeeded, []);
  assert.equal(done.zones, undefined);
  assert.match(done.understood, /Herbs & Salad Leaves/);
  const moved = await actions.checkReportAction({ what: 'no more avocados on the shelf in tropical' });
  assert.equal(moved.complete, true);
  assert.equal(moved.note, 'Filed under Tomatoes & Avocados, the zone for Hass Avocados, not Bananas & Tropical.');
  assert.match((await actions.checkReportAction({})).error, /What happened/);
  // Nothing went to Jira.
  assert.equal(fakes.jira.requests.length, 0);
  assert.equal(fakes.jira.issues.size, 0);
});

test('raising a report with no zone lists the zones; one filed under the product\'s zone says so', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7' });
  const ask = await actions.reportIssueAction({ what: 'wet floor in front of the chiller' });
  assert.equal(ask.raised, false);
  assert.deepEqual(ask.stillNeeded, ['which zone']);
  assert.equal(ask.zones.length, (await storage.loadState()).zones.length);
  const out = await actions.reportIssueAction({ what: 'no more avocados on the shelf in tropical' });
  assert.equal(out.raised, true, out.error);
  assert.equal(out.note, 'Filed under Tomatoes & Avocados, the zone for Hass Avocados, not Bananas & Tropical.');
  assert.match(out.report, /Hass Avocados gap/);
  assert.equal(out.possibleDuplicateOf, null);
});

test('the reply says when the roster names someone Jira cannot show as the assignee', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7' });
  const unlinked = await actions.reportIssueAction({ what: '6 punnets of strawberries gone mouldy in the berry chiller' });
  assert.match(unlinked.assignee, /^\S+ \S+/);
  assert.equal(unlinked.jiraAssignee, `none (no Jira account is linked for ${unlinked.assignee} yet)`);
  const everyone = Object.fromEntries(['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09'].map((id) => [id, `acc-${id}`]));
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7', staffAccounts: everyone });
  const linked = await actions.reportIssueAction({ what: '6 punnets of strawberries gone mouldy in the berry chiller' });
  assert.equal(linked.assignee, unlinked.assignee);
  assert.equal('jiraAssignee' in linked, false);
  assert.match(fakes.jira.issues.get(linked.ticket).assignee, /^acc-S0\d$/);
  fakes.reset();
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7', staffAccounts: everyone });
  fakes.jira.override = ({ url }) => (url.pathname.endsWith('/assignee') ? { status: 400, body: 'no' } : undefined);
  const refused = await actions.reportIssueAction({ what: '6 punnets of strawberries gone mouldy in the berry chiller' });
  assert.equal(refused.jiraAssignee, 'none (Jira did not take the assignment)');
});

test('stock is not booked on a suspected repeat unless the person says it is separate', T, async () => {
  fakes.reset();
  const state = await storage.loadState();
  const blue = latest(state, (r) => r.productId === 'blueberry');
  await storage.saveReport({ ...blue, id: 'R-9001', createdAt: new Date().toISOString(), duplicateOf: blue.id });
  const asked = await actions.recordDecisionAction({ ref: 'R-9001', decision: 'dump' });
  assert.deepEqual(asked, {
    recorded: false,
    item: 'R-9001',
    possibleDuplicateOf: blue.id,
    ask: `R-9001 looks like the same stock as ${blue.id}, which is still open. Close it as a duplicate, or confirm it is separate stock.`,
  });
  assert.equal((await storage.getReport('R-9001')).status, 'open');
  // Closing it as a duplicate, or with no decision, books nothing and needs no question.
  const closed = await actions.recordDecisionAction({ ref: 'R-9001', decision: 'duplicate' });
  assert.equal(closed.recorded, true, closed.error);
  assert.equal(closed.decision, 'Close as duplicate');
  await storage.saveReport({ ...blue, id: 'R-9005', createdAt: new Date().toISOString(), duplicateOf: blue.id });
  const plain = await actions.recordDecisionAction({ ref: 'R-9005' });
  assert.equal(plain.decision, 'Close as duplicate', plain.error);
  // Separate stock, said so: booked.
  await storage.saveReport({ ...blue, id: 'R-9002', createdAt: new Date().toISOString(), duplicateOf: blue.id });
  const separate = await actions.recordDecisionAction({ ref: 'R-9002', decision: 'dump', separate: true });
  assert.equal(separate.recorded, true, separate.error);
  assert.equal(separate.decision, 'Dump');
  assert.ok(separate.shrink.cents > 0);
  // Once the original is done, the repeat is booked like any report.
  await storage.saveReport({ ...blue, id: 'R-9003', createdAt: new Date().toISOString(), duplicateOf: blue.id });
  assert.equal((await actions.recordDecisionAction({ ref: blue.id, decision: 'dump' })).recorded, true);
  assert.equal((await actions.recordDecisionAction({ ref: 'R-9003', decision: 'dump' })).recorded, true);
  // A hazard repeat is closed as done without a question: nothing is booked.
  const hazard = latest(state, (r) => r.type === 'hazard');
  await storage.saveReport({ ...hazard, id: 'R-9004', createdAt: new Date().toISOString(), duplicateOf: hazard.id });
  assert.equal((await actions.recordDecisionAction({ ref: 'R-9004', decision: 'mopped' })).recorded, true);
});

test('asked about this week early on a Monday, the agent gets last week and is told so, as the floor shows', T, async () => {
  fakes.reset();
  await actions.shrinkAction({}); // the demo store, loaded on Wednesday
  mock.timers.setTime(Date.parse('2026-12-06T16:00:00.000Z')); // Mon 7 Dec 03:00 Sydney
  try {
    const out = await actions.shrinkAction({ period: 'this_week' });
    assert.equal(out.period, 'last week');
    assert.match(out.note, /Nothing is booked yet this week/);
    assert.ok(out.shrinkAtCost.now.cents > 0);
    assert.equal((await actions.shrinkAction({ period: 'today' })).note, undefined, 'only the week falls back');
  } finally {
    mock.timers.setTime(Date.parse(NOW));
  }
});

test('Rovo acts on the floor only for people who can see the connected project, and says who it was booked to', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000' });
  const tomato = latest(await storage.loadState(), (r) => r.productId === 'truss-tomato');
  const out = await actions.recordDecisionAction({ ref: tomato.id, decision: '50% off' }, { principal: { accountId: 'acc-9' } });
  assert.equal(out.recorded, true, out.error);
  assert.match(out.by, /^.+ \(you are not on the roster, so it is booked to them\)$/);
  fakes.jira.userPermissions.delete('BROWSE_PROJECTS');
  const row = (await actions.markdownAction({})).items[0];
  const batch = await actions.recordDecisionAction({ ref: row.batchId }, { principal: { accountId: 'acc-9' } });
  assert.match(batch.error, /Only people who can see the connected service project/);
  const lemon = latest(await storage.loadState(), (r) => r.type !== 'hazard' && !r.issueKey);
  const item = await actions.recordDecisionAction({ ref: lemon.id }, { principal: { accountId: 'acc-9' } });
  assert.match(item.error, /Only people who can see the connected service project/);
});

test('when the kept request type is gone, Rovo looks again once and raises it with the one it finds', T, async () => {
  fakes.reset();
  fakes.jira.requestTypes = [
    { id: '5', name: 'Emailed request', issueTypeId: '10005', groupIds: [], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'description', required: false }] },
  ];
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7', requestTypeId: '12', requestTypeFields: ['summary'] });
  const out = await actions.reportIssueAction({ what: 'water on the floor by the bananas, slippery' });
  assert.equal(out.raised, true, out.error);
  assert.equal(fakes.jira.issues.get(out.ticket).requestTypeId, '5');
  assert.equal((await storage.getConfig()).requestTypeId, '5');
  // With none left that needs only a summary, it says how to fix it and forgets the old one.
  fakes.reset();
  fakes.jira.requestTypes = [
    { id: '1', name: 'Report a maintenance issue', issueTypeId: '10001', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'customfield_10051', required: true }] },
  ];
  await storage.setConfig({ projectId: '10000', serviceDeskId: '7', requestTypeId: '12', requestTypeFields: ['summary'] });
  const refused = await actions.reportIssueAction({ what: 'water on the floor by the bananas, slippery' });
  assert.match(refused.error, /^Raise request failed \(400\): The request type does not exist\. The request type Produce Floor raises reports with may have been changed or removed/);
  assert.equal((await storage.getConfig()).requestTypeId, null);
  assert.equal(fakes.jira.issues.size, 0);
});
