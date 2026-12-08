// Jira events and floor decisions end to end, against in-memory KVS and Jira.
// Run with --experimental-test-module-mocks (the npm test script sets it).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fastTimers, installForgeFakes } from './helpers/forge-fakes.js';

const fakes = installForgeFakes();
const NOW = '2026-12-02T03:15:00.000Z'; // Wed 14:15 in Sydney
mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

const { onIssueEvent } = await import('../src/forge/trigger.js');
const { applyBatchDecision, applyReportDecision } = await import('../src/forge/decide.js');
const storage = await import('../src/forge/storage.js');
const { APP_UUID, TRIAGE_PROPERTY } = await import('../src/forge/jira.js');
const { adfToText } = await import('../src/forge/adf.js');
const { markdownList } = await import('../src/domain/expiry.js');

const PROJECT = '10000';
const PANEL = `${APP_UUID}-report`;
const T = { timeout: 30000 };

async function setUp(config = {}) {
  fakes.reset();
  await storage.setConfig({ projectId: PROJECT, projectKey: 'PF', serviceDeskId: '1', ...config });
}

const event = (eventType, key, extra = {}) => onIssueEvent({ eventType, issue: { key, fields: { project: { id: extra.projectId ?? PROJECT } } }, ...extra });
const created = (key, projectId) => event('avi:jira:created:issue', key, { projectId });
const commented = (key, id) => event('avi:jira:commented:issue', key, { comment: { id } });
const updated = (key) => event('avi:jira:updated:issue', key, { changelog: { items: [{ field: 'status' }] } });
const deleted = (key) => onIssueEvent({ eventType: 'avi:jira:deleted:issue', issue: { key } });

const issueOf = (key) => fakes.jira.issues.get(key);
const internal = (c) => c.properties.find((p) => p.key === 'sd.public.comment').value.internal;
const said = (c) => adfToText(c.body);
const adf = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });

/** A request raised with the portal panel filled in, already triaged. */
async function raised(key, panel, summary = 'Floor report') {
  fakes.jira.addIssue(key, { summary, properties: { [PANEL]: { pd: 1, ...panel } } });
  await created(key);
  return storage.getReport(key);
}
// Products and zones the demo's open sample reports do not use, so none of
// these is triaged as a possible duplicate.
const HAZARD = { type: 'hazard', zoneId: 'z-ground', kind: 'broken_crate' };
const MOULDY = { type: 'damaged', zoneId: 'z-berries', productId: 'raspberry', qty: 3, grade: 'C' };
const GAP = { type: 'gap', zoneId: 'z-citrus', productId: 'lemon', facingsEmpty: 2 };

test('a request with the panel filled in is triaged once and written back to Jira', T, async () => {
  await setUp();
  const report = await raised('PF-1', HAZARD);
  assert.equal(report.priority, 'P1');
  assert.equal(report.parsedFrom, 'panel');
  assert.deepEqual(report.jira, { property: 'ok', priority: 'ok', assignee: 'ok', comment: 'ok' });
  const issue = issueOf('PF-1');
  assert.equal(issue.priority, fakes.jira.priorities.find((p) => p.name === 'Highest').id);
  assert.equal(issue.properties.get(TRIAGE_PROPERTY).status, 'triaged');
  assert.equal(issue.comments.length, 1);
  assert.equal(internal(issue.comments[0]), true);
  // Nobody is linked to a Jira account, so the note names who is on it without claiming an assignment.
  assert.equal(issue.assignee, null);
  assert.match(said(issue.comments[0]), /On it: .+ \(no Jira account linked/);
  // Jira delivers the event again: nothing is written twice.
  await created('PF-1');
  assert.equal(issue.comments.length, 1);
});

test('a linked team member is assigned in Jira, and a priority off the request screen is still set', T, async () => {
  const accounts = Object.fromEntries(['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09'].map((id) => [id, `acc-${id}`]));
  await setUp({ staffAccounts: accounts });
  fakes.jira.priorityOffScreen = true;
  const report = await raised('PF-1', MOULDY);
  const issue = issueOf('PF-1');
  assert.ok(report.assigneeId);
  assert.equal(issue.assignee, `acc-${report.assigneeId}`);
  assert.equal(issue.priority, fakes.jira.priorities.find((p) => p.name === 'High').id);
  assert.match(said(issue.comments[0]), /Assignee: /);
});

test('one Jira step failing does not stop the others or the note', T, async () => {
  const accounts = Object.fromEntries(['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09'].map((id) => [id, `acc-${id}`]));
  await setUp({ staffAccounts: accounts });
  fakes.jira.override = ({ url }) => (url.pathname.endsWith('/assignee') ? { status: 500, body: 'down' } : undefined);
  const report = await raised('PF-1', MOULDY);
  assert.match(report.jira.assignee, /Assign issue failed \(500\)/);
  assert.equal(report.jira.priority, 'ok');
  assert.equal(report.jira.comment, 'ok');
  assert.match(said(issueOf('PF-1').comments[0]), /On it: .+ \(no Jira account linked/);
});

test('a request missing details asks the reporter once, in public, and reads every reply together', T, async () => {
  await setUp();
  const restore = fastTimers();
  try {
    fakes.jira.addIssue('PF-2', { summary: 'Something looks off here' });
    await created('PF-2');
    const issue = issueOf('PF-2');
    assert.equal(await storage.getReport('PF-2'), undefined);
    assert.equal(issue.properties.get(TRIAGE_PROPERTY).status, 'needs_info');
    assert.equal(issue.comments.length, 1);
    assert.equal(internal(issue.comments[0]), false, 'the reporter has to see the question');
    // A reply that does not answer it gets no second question.
    issue.comments.push({ id: 'r1', body: adf('Strawberries') });
    await commented('PF-2', 'r1');
    assert.equal(issue.comments.length, 2);
    assert.equal(await storage.getReport('PF-2'), undefined);
    // The next reply completes it, read together with the first one.
    issue.comments.push({ id: 'r2', body: adf('6 punnets gone mouldy') });
    await commented('PF-2', 'r2');
    const report = await storage.getReport('PF-2');
    assert.ok(report, 'triaged once the replies cover it');
    assert.equal(report.productId, 'strawberry');
    assert.equal(report.qty, 6);
    assert.equal(report.parsedFrom, 'text+reply');
    // Created and commented take the same lock per request; saving the report takes the intake lock,
    // and the last write after Jira takes the report's own lock.
    assert.deepEqual([...new Set(fakes.locks())].sort(), ['pd:lock:intake', 'pd:lock:r:PF-2', 'pd:lock:t:PF-2']);
  } finally {
    restore();
  }
});

test('a comment on a request the app never asked about does not triage it', T, async () => {
  await setUp();
  fakes.jira.addIssue('PF-3', { summary: '6 punnets of strawberries mouldy' });
  issueOf('PF-3').comments.push({ id: 'r1', body: adf('any update?') });
  await commented('PF-3', 'r1');
  assert.equal(await storage.getReport('PF-3'), undefined);
  assert.equal(issueOf('PF-3').comments.length, 1);
});

test('requests in other projects, or before any project is set up, are left alone', T, async () => {
  await setUp();
  fakes.jira.addIssue('XY-1', { projectId: '20000', properties: { [PANEL]: { pd: 1, ...HAZARD } } });
  await created('XY-1', '20000');
  assert.equal(await storage.getReport('XY-1'), undefined);
  assert.equal(fakes.jira.requests.length, 0);

  fakes.reset();
  fakes.jira.addIssue('PF-1', { properties: { [PANEL]: { pd: 1, ...HAZARD } } });
  await created('PF-1');
  assert.equal(await storage.getReport('PF-1'), undefined);
});

test('a panel value Jira writes just after the issue is still read', T, async () => {
  await setUp();
  const restore = fastTimers();
  try {
    fakes.jira.addIssue('PF-4', { summary: 'Help', properties: { [PANEL]: { pd: 1, ...HAZARD } } });
    let listed = 0;
    fakes.jira.override = ({ method, url }) => (method === 'GET' && url.pathname.endsWith('/PF-4/properties') && listed++ === 0 ? { status: 200, body: { keys: [] } } : undefined);
    await created('PF-4');
    const report = await storage.getReport('PF-4');
    assert.ok(report, 'triaged from the panel');
    assert.equal(report.parsedFrom, 'panel');
  } finally {
    restore();
  }
});

test('the panel marker alone is enough to read the panel, even with no zone picked', T, async () => {
  await setUp();
  const restore = fastTimers();
  try {
    fakes.jira.addIssue('PF-16', { summary: 'Wet floor by the bananas', properties: { [PANEL]: { pd: 1, type: 'hazard', zoneId: '', kind: 'other' } } });
    await created('PF-16');
    const report = await storage.getReport('PF-16');
    assert.equal(report.parsedFrom, 'panel+text');
    assert.equal(report.kind, 'other', 'the panel wins over the text');
    assert.equal(report.zoneId, 'z-tropical');
  } finally {
    restore();
  }
});

test('closing a request in Jira books the stock once, and the entry survives a demo reload', T, async () => {
  await setUp();
  await raised('PF-5', MOULDY);
  fakes.jira.setStatus('PF-5', 'Resolved', 'done', 'Done');
  await updated('PF-5');
  const report = await storage.getReport('PF-5');
  assert.equal(report.status, 'done');
  assert.equal(report.decision, 'dump');
  assert.equal(report.closedIn, 'jira');
  const entry = (await storage.loadState()).ledger.find((l) => l.id === report.ledgerId);
  assert.ok(entry, 'the write-off is in the ledger');
  assert.equal(entry.issueKey, 'PF-5');
  assert.match(said(issueOf('PF-5').comments.at(-1)), /^Dump by .+ when the request was closed: \$\d+\.\d\d shrink at cost/);
  // Another update event books nothing more.
  await updated('PF-5');
  assert.equal((await storage.loadState()).ledger.filter((l) => l.issueKey === 'PF-5').length, 1);
  // Reloading the demo keeps what Jira booked.
  await storage.loadDemoStore(new Date(Date.parse(NOW) + 60000));
  const after = await storage.loadState();
  assert.ok(after.ledger.some((l) => l.id === report.ledgerId));
  assert.equal(after.reports.find((r) => r.id === 'PF-5').status, 'done');
});

test('a status change that is not to done leaves the report open', T, async () => {
  await setUp();
  await raised('PF-6', MOULDY);
  fakes.jira.setStatus('PF-6', 'In Progress', 'indeterminate');
  await updated('PF-6');
  assert.equal((await storage.getReport('PF-6')).status, 'open');
});

test('a request declined in Jira closes the report without booking stock', T, async () => {
  await setUp();
  await raised('PF-7', MOULDY);
  fakes.jira.setStatus('PF-7', 'Closed', 'done', 'Declined');
  await updated('PF-7');
  const report = await storage.getReport('PF-7');
  assert.equal(report.status, 'done');
  assert.equal(report.decision, 'cancelled');
  assert.equal(report.ledgerId, undefined);
  assert.equal((await storage.loadState()).ledger.filter((l) => l.issueKey === 'PF-7').length, 0);
});

test('a gap closed in Jira counts as restocked, even when the app suggested waiting for the delivery', T, async () => {
  await setUp();
  const report = await raised('PF-9', GAP);
  await storage.saveReport({ ...report, recommendation: { action: 'out_until_delivery' } });
  fakes.jira.setStatus('PF-9', 'Resolved', 'done', 'Done');
  await updated('PF-9');
  const after = await storage.getReport('PF-9');
  assert.equal(after.status, 'done');
  assert.equal(after.decision, 'restock');
});

test('deleting a request takes an open report off the floor; a closed one stays as it was', T, async () => {
  await setUp();
  await raised('PF-8', HAZARD);
  await deleted('PF-8');
  const gone = await storage.getReport('PF-8');
  assert.equal(gone.status, 'done');
  assert.equal(gone.resolution, 'deleted');
  assert.equal(gone.note, null, 'what was written on a deleted request is not kept');

  await raised('PF-5', MOULDY);
  fakes.jira.setStatus('PF-5', 'Resolved', 'done', 'Done');
  await updated('PF-5');
  const closed = await storage.getReport('PF-5');
  await deleted('PF-5');
  assert.deepEqual(await storage.getReport('PF-5'), closed);
});

test('acting on a Jira request needs both comment and move permission there', T, async () => {
  await setUp();
  await raised('PF-10', HAZARD);
  fakes.jira.userPermissions.delete('TRANSITION_ISSUES');
  await assert.rejects(applyReportDecision({ ref: 'PF-10' }), /permission to comment on and move PF-10/);
  assert.equal((await storage.getReport('PF-10')).status, 'open');
  // Jira says the issue is not there for this user.
  fakes.jira.userPermissions.add('TRANSITION_ISSUES');
  fakes.jira.permissionStatus = 404;
  await assert.rejects(applyReportDecision({ ref: 'PF-10' }), /cannot work on PF-10/);
  assert.equal((await storage.getReport('PF-10')).status, 'open');
  // A check that cannot run at all (no user in the call) does not block.
  fakes.jira.permissionStatus = null;
  fakes.jira.noUser = true;
  const out = await applyReportDecision({ ref: 'PF-10' });
  assert.equal(out.report.status, 'done');
});

test('a permission Jira lists as not held counts as not held', T, async () => {
  await setUp();
  await raised('PF-10', HAZARD);
  fakes.jira.override = ({ as, url }) => (as === 'user' && url.pathname === '/rest/api/3/mypermissions'
    ? { status: 200, body: { permissions: { ADD_COMMENTS: { havePermission: false }, TRANSITION_ISSUES: { havePermission: false } } } }
    : undefined);
  await assert.rejects(applyReportDecision({ ref: 'PF-10' }), /permission/);
});

test('parking a Jira gap notes it but leaves the request open; restocking closes it', T, async () => {
  await setUp();
  await raised('PF-11', GAP);
  const parked = await applyReportDecision({ ref: 'PF-11', decision: 'out_until_delivery' });
  assert.equal(parked.report.status, 'waiting');
  assert.equal(parked.sync.comment, true);
  assert.equal(parked.sync.closedAs, null);
  assert.deepEqual(issueOf('PF-11').transitioned, []);
  const done = await applyReportDecision({ ref: 'pf-11', decision: 'restock' });
  assert.equal(done.report.status, 'done');
  assert.equal(done.sync.closedAs, 'Resolved');
  assert.deepEqual(issueOf('PF-11').transitioned, ['Resolved']);
});

test('a write-off decided in the app lands in the ledger', T, async () => {
  await setUp();
  await raised('PF-12', { type: 'damaged', zoneId: 'z-citrus', productId: 'orange', qty: 3, grade: 'B' });
  const out = await applyReportDecision({ ref: 'PF-12', decision: 'markdown50' });
  const entry = (await storage.loadState()).ledger.find((l) => l.id === out.ledgerEntry.id);
  assert.ok(entry);
  assert.equal(entry.issueKey, 'PF-12');
});

test('a Jira failure after the decision is booked comes back as a note, not an error', T, async () => {
  await setUp();
  await raised('PF-13', HAZARD);
  fakes.jira.override = ({ method, url }) => (method === 'POST' && url.pathname.endsWith('/PF-13/comment') ? { status: 500, body: 'down' } : undefined);
  const out = await applyReportDecision({ ref: 'PF-13' });
  assert.equal(out.report.status, 'done');
  assert.match(out.sync.error, /Add comment failed \(500\)/);
});

test('the app and a Jira close take the same lock per report, whatever case the ref is typed in', T, async () => {
  await setUp();
  await raised('PF-14', HAZARD);
  await raised('PF-15', HAZARD);
  fakes.kvs.calls.length = 0;
  await applyReportDecision({ ref: 'pf-14' });
  fakes.jira.setStatus('PF-15', 'Resolved', 'done', 'Done');
  await updated('PF-15');
  assert.deepEqual(fakes.locks(), ['pd:lock:r:PF-14', 'pd:lock:r:PF-15']);
});

test('batch decisions take one shared lock and write the stock back', T, async () => {
  await setUp();
  const state = await storage.loadState();
  const whole = markdownList({ batches: state.batches, products: state.products, now: NOW, store: state.store }).filter((i) => i.qty === i.batchQty);
  assert.ok(whole.length >= 2);
  fakes.kvs.calls.length = 0;
  await applyBatchDecision({ batchId: whole[0].batchId });
  await applyBatchDecision({ batchId: whole[1].batchId });
  assert.deepEqual(fakes.locks(), ['pd:lock:batches', 'pd:lock:batches']);
  const after = await storage.loadState();
  assert.ok(!after.batches.some((b) => b.batchId === whole[0].batchId || b.batchId === whole[1].batchId));
});

test('a workflow with no direct way to Done is closed in steps; one with no way at all says so', T, async () => {
  await setUp();
  await raised('PF-20', HAZARD);
  const issue = issueOf('PF-20');
  // To Do -> In Progress -> Done, as in the facilities template.
  const todo = { name: 'To Do', statusCategory: { key: 'new' } };
  const doing = { name: 'In Progress', statusCategory: { key: 'indeterminate' } };
  const done = { name: 'Done', statusCategory: { key: 'done' } };
  fakes.jira.override = ({ method, url, body }) => {
    if (url.pathname !== '/rest/api/3/issue/PF-20/transitions') return null;
    const now = issue.fields.status.name;
    const offered = now === 'In Progress' ? [{ id: '31', to: done }] : now === 'Done' ? [] : [{ id: '11', to: doing }, { id: '21', to: { name: 'Pending', statusCategory: { key: 'indeterminate' } } }];
    if (method === 'GET') return { status: 200, body: { transitions: offered } };
    const t = offered.find((x) => x.id === body.transition.id);
    issue.fields.status = { name: t.to.name, statusCategory: t.to.statusCategory };
    return { status: 204, body: null };
  };
  issue.fields.status = todo;
  const out = await applyReportDecision({ ref: 'PF-20' });
  assert.equal(out.sync.closedAs, 'Done');
  assert.equal(issue.fields.status.name, 'Done');

  await raised('PF-21', HAZARD);
  fakes.jira.override = ({ method, url }) => (url.pathname === '/rest/api/3/issue/PF-21/transitions' && method === 'GET' ? { status: 200, body: { transitions: [] } } : null);
  const stuck = await applyReportDecision({ ref: 'PF-21' });
  assert.equal(stuck.report.status, 'done');
  assert.match(stuck.sync.error, /no way to a Done status/);
});
