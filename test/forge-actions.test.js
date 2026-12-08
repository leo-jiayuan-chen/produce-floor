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
  const banana = latest(await storage.loadState(), (r) => r.productId === 'banana');
  const out = await actions.recordDecisionAction({ ref: ` ${banana.id.toLowerCase()} `, decision: ' 50% OFF ' }, { principal: { accountId: 'acc-5' } });
  assert.equal(out.recorded, true, out.error);
  assert.equal(out.item, banana.id);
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
  const dumped = await actions.recordDecisionAction({ ref: latest(state, (r) => r.productId === 'strawberry').id, decision: 'binned' });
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
  assert.match(out.understoodSoFar, /Strawberries/);
  assert.equal(fakes.jira.issues.size, 0);
  assert.match((await actions.reportIssueAction({})).error, /What happened/);
});

test('with no project connected, raising a report says how to connect one', T, async () => {
  fakes.reset();
  const out = await actions.reportIssueAction({ what: 'water on the floor by the bananas, slippery' });
  assert.match(out.error, /connect one first/);
});
