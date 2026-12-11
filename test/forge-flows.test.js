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
const { adfToText, clockTime } = await import('../src/forge/adf.js');
const { packJson, unpackJson } = await import('../src/forge/chunks.js');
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
  assert.deepEqual(report.jira, { property: 'ok', priority: 'ok', assignee: 'ok', labels: 'ok', comment: 'ok', reply: 'ok' });
  const issue = issueOf('PF-1');
  assert.equal(issue.priority, fakes.jira.priorities.find((p) => p.name === 'Highest').id);
  assert.equal(issue.properties.get(TRIAGE_PROPERTY).status, 'triaged');
  // The internal note, then the reply the reporter sees.
  assert.equal(issue.comments.length, 2);
  assert.equal(internal(issue.comments[0]), true);
  assert.equal(internal(issue.comments[1]), false);
  // Nobody is linked to a Jira account, so the note names who is on it without claiming an assignment.
  assert.equal(issue.assignee, null);
  assert.match(said(issue.comments[0]), /On it: .+ \(no Jira account linked/);
  // The panel gave the details, so the note does not say what it read from the text.
  assert.doesNotMatch(said(issue.comments[0]), /Read from your text/);
  // Jira delivers the event again: nothing is written twice.
  await created('PF-1');
  assert.equal(issue.comments.length, 2);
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
    // Read from the words: the note says what was understood, and the reporter hears who has it.
    const [note, reply] = issue.comments.slice(-2);
    assert.equal(internal(note), true);
    assert.match(said(note), /Read from your text: 6 punnets · Strawberries 250 g · Chilled Berries & Cherries · damaged, grade C/);
    assert.equal(internal(reply), false);
    assert.match(said(reply), /^Thanks\. \S+ has this and will sort it by \d\d:\d\d\./);
    // Created and commented take the same lock per request; saving the report takes the intake lock,
    // taking the damaged stock off the shelf the stock lock, and the last write after Jira the report's own lock.
    assert.deepEqual([...new Set(fakes.locks())].sort(), ['pd:lock:batches', 'pd:lock:intake', 'pd:lock:r:PF-2', 'pd:lock:t:PF-2']);
  } finally {
    restore();
  }
});

test('a created event that comes again after the app asked for details neither asks again nor forgets the replies', T, async () => {
  await setUp();
  const restore = fastTimers();
  try {
    fakes.jira.addIssue('PF-40', { summary: 'Something looks off here' });
    await created('PF-40');
    const issue = issueOf('PF-40');
    issue.comments.push({ id: 'r1', body: adf('Strawberries') });
    await commented('PF-40', 'r1');
    await created('PF-40'); // Jira sends the event again
    assert.equal(issue.comments.length, 2, 'one question, one reply');
    issue.comments.push({ id: 'r2', body: adf('6 punnets gone mouldy') });
    await commented('PF-40', 'r2');
    const report = await storage.getReport('PF-40');
    assert.equal(report?.productId, 'strawberry');
    assert.equal(report.qty, 6);
  } finally {
    restore();
  }
});

test('damaged stock leaves what is on sale once, so its batch is not marked down or written off again', T, async () => {
  await setUp();
  const state = await storage.loadState();
  // A product on today's markdown list, reported damaged.
  const row = markdownList({ batches: state.batches, products: state.products, now: NOW, store: state.store })[0];
  const product = state.products.find((p) => p.id === row.productId);
  const stock = (s) => s.batches.filter((b) => b.productId === product.id).reduce((n, b) => n + b.qty, 0);
  const before = stock(state);
  const qty = product.unit === 'kg' ? 1.5 : 2;
  await raised('PF-44', { type: 'damaged', zoneId: product.zoneId, productId: product.id, qty, grade: 'C' });
  const after = await storage.loadState();
  assert.equal(Math.round((before - stock(after)) * 10) / 10, qty);
  // A repeat of it is the same stock.
  await raised('PF-45', { type: 'damaged', zoneId: product.zoneId, productId: product.id, qty, grade: 'C' });
  assert.equal((await storage.getReport('PF-45')).duplicateOf, 'PF-44');
  assert.equal(stock(await storage.loadState()), stock(after));
});

test('two reports of the same thing a second apart are one repeat, also when the later one is triaged first', T, async () => {
  for (const panel of [GAP, MOULDY]) {
    await setUp();
    const raise = (key, at) => { fakes.jira.addIssue(key, { properties: { [PANEL]: { pd: 1, ...panel } } }).fields.created = at; };
    raise('PF-42', '2026-12-02T03:10:00.000Z');
    raise('PF-43', '2026-12-02T03:10:01.000Z');
    // PF-42 waited for its panel, so PF-43 was triaged first.
    await created('PF-43');
    await created('PF-42');
    const [a, b] = [await storage.getReport('PF-42'), await storage.getReport('PF-43')];
    assert.equal([a.duplicateOf, b.duplicateOf].filter(Boolean).length, 1, panel.type);
    assert.equal(a.duplicateOf, 'PF-43', 'the one already in is the original');
  }
});

test('after the floor moves to another project, its old requests still follow Jira, and new ones are not repeats of them', T, async () => {
  await setUp();
  await raised('PF-41', MOULDY);
  await storage.setConfig({ projectId: '20000', projectKey: 'JW' });
  fakes.jira.addIssue('JW-1', { projectId: '20000', properties: { [PANEL]: { pd: 1, ...MOULDY } } });
  await created('JW-1', '20000');
  const jw = await storage.getReport('JW-1');
  assert.ok(jw, 'the new project is read');
  assert.equal(jw.duplicateOf, null, 'its stock gets booked on its own');
  // Closing the old request in Jira takes it off the floor.
  fakes.jira.setStatus('PF-41', 'Closed', 'done', "Won't Do");
  await event('avi:jira:updated:issue', 'PF-41', { changelog: { items: [{ field: 'status' }] } });
  const old = await storage.getReport('PF-41');
  assert.equal(old.status, 'done');
  assert.equal(old.decision, 'cancelled');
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
  assert.match(said(issueOf('PF-5').comments.at(-1)), /^Dump when the request was closed: \$\d+\.\d\d shrink at cost\. Booked to .+, since whoever chose it is not on the roster\.$/m);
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

  // A Cancel listed before Resolve is not taken: the work was done.
  await raised('PF-22', HAZARD);
  issueOf('PF-22').transitions.unshift({ id: '41', name: 'Cancel request', to: { name: 'Canceled', statusCategory: { key: 'done' } } });
  const resolved = await applyReportDecision({ ref: 'PF-22' });
  assert.equal(resolved.sync.closedAs, 'Resolved');
  assert.deepEqual(issueOf('PF-22').transitioned, ['Resolved']);

  await raised('PF-21', HAZARD);
  fakes.jira.override = ({ method, url }) => (url.pathname === '/rest/api/3/issue/PF-21/transitions' && method === 'GET' ? { status: 200, body: { transitions: [] } } : null);
  const stuck = await applyReportDecision({ ref: 'PF-21' });
  assert.equal(stuck.report.status, 'done');
  assert.match(stuck.sync.error, /no way to a Done status/);
});

// What a judge sees in the Jira queue: labels, what was read from the text,
// a short reply to the reporter, and duplicates linked to their original.

const ACCOUNTS = Object.fromEntries(['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08', 'S09'].map((id) => [id, `acc-${id}`]));
const isPublic = (c) => c.properties?.find((p) => p.key === 'sd.public.comment')?.value.internal === false;
const publicReplies = (key) => issueOf(key).comments.filter(isPublic);
const labelCalls = () => fakes.jira.requests.filter((r) => r.method === 'PUT' && r.body?.update?.labels);
const linkCalls = () => fakes.jira.requests.filter((r) => r.path.startsWith('/rest/api/3/issueLink'));
const firstName = (state, id) => state.staff.find((s) => s.id === id).name.split(' ')[0];

/** As if the first run timed out after writing to Jira but before the report recorded it. */
async function forgetJiraWrite(key) {
  const { jira, ...rest } = await storage.getReport(key);
  await storage.saveReport(rest);
}

/** Take every shift out of the stored demo roster. */
async function dropRoster() {
  await storage.loadState();
  const meta = fakes.kvs.data.get('pd:meta');
  const hist = (i) => `pd:hist:${meta.gen}:${i}`;
  const history = unpackJson([...Array(meta.chunks).keys()].map((i) => fakes.kvs.data.get(hist(i))));
  const chunks = packJson({ ...history, shifts: [] });
  chunks.forEach((c, i) => fakes.kvs.data.set(hist(i), c));
  fakes.kvs.data.set('pd:meta', { ...meta, chunks: chunks.length });
  storage.dropHistoryCache();
}

test('a triaged request is labelled with its type, zone and product', T, async () => {
  await setUp();
  await raised('PF-30', MOULDY);
  assert.deepEqual(issueOf('PF-30').labels, ['pf-damaged', 'pf-zone-berries', 'pf-raspberry']);
  await raised('PF-31', HAZARD);
  assert.deepEqual(issueOf('PF-31').labels, ['pf-hazard', 'pf-zone-ground']);
  assert.equal(labelCalls().length, 2);
  assert.equal(labelCalls()[0].query.notifyUsers, 'false');
});

test('labels the project refuses are tried once, and the rest of triage goes on', T, async () => {
  await setUp({ staffAccounts: ACCOUNTS });
  fakes.jira.labelsOffScreen = true;
  const report = await raised('PF-32', MOULDY);
  assert.match(report.jira.labels, /Add labels failed \(400\).*not on the appropriate screen/);
  assert.equal(labelCalls().length, 1, 'no second try');
  assert.deepEqual(issueOf('PF-32').labels, []);
  for (const step of ['property', 'priority', 'assignee', 'comment', 'reply']) assert.equal(report.jira[step], 'ok', step);
  assert.equal(issueOf('PF-32').assignee, `acc-${report.assigneeId}`);
  assert.equal(publicReplies('PF-32').length, 1);
});

test('a request read from its text says what was understood, and the reporter hears who has it and by when', T, async () => {
  await setUp();
  const restore = fastTimers();
  try {
    fakes.jira.addIssue('PF-33', { summary: '3 punnets of raspberries gone mouldy' });
    await created('PF-33');
  } finally {
    restore();
  }
  const report = await storage.getReport('PF-33');
  assert.equal(report.parsedFrom, 'text');
  const [note, reply] = issueOf('PF-33').comments;
  assert.equal(internal(note), true);
  assert.match(said(note), /Read from your text: 3 punnets · Raspberries 125 g · Chilled Berries & Cherries · damaged, grade C\n/);
  const state = await storage.loadState();
  assert.equal(internal(reply), false);
  assert.equal(said(reply).trim(), `Thanks. ${firstName(state, report.assigneeId)} has this and will sort it by ${clockTime(report.dueAt, state.store)}.`);

  const hazard = await raised('PF-34', HAZARD);
  assert.equal(said(publicReplies('PF-34')[0]).trim(), `Thanks. ${firstName(state, hazard.assigneeId)} is on the way; please keep people clear until then.`);
});

test('a duplicate of another Jira request is linked as its duplicate', T, async () => {
  await setUp();
  await raised('PF-35', MOULDY);
  const dup = await raised('PF-36', MOULDY);
  assert.equal(dup.duplicateOf, 'PF-35');
  assert.equal(dup.jira.link, 'ok');
  assert.deepEqual(fakes.jira.linksOf('PF-36'), ['duplicates PF-35']);
  assert.deepEqual(fakes.jira.linksOf('PF-35'), ['is duplicated by PF-36']);
  assert.equal((await storage.getReport('PF-35')).jira.link, undefined, 'the original links nothing');
  // A renamed link type is still found by its words, and one with other words by its name.
  for (const type of [{ name: 'Repeat', inward: 'is duplicated by', outward: 'duplicates' }, { name: 'Duplicate', inward: 'wird dupliziert von', outward: 'dupliziert' }]) {
    await setUp();
    fakes.jira.linkTypes = [{ id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, { id: '7', ...type }];
    await raised('PF-35', MOULDY);
    await raised('PF-36', MOULDY);
    assert.deepEqual(fakes.jira.links, [{ typeId: '7', inward: 'PF-36', outward: 'PF-35' }], type.name);
  }
});

test('a run that finds the report already marked by another run sends no reply', T, async () => {
  await setUp();
  fakes.jira.addIssue('PF-46', { properties: { [PANEL]: { pd: 1, ...MOULDY } } });
  // Another run (one that took over a lock left past its ttl) marks the report while this one writes its note.
  fakes.jira.onRequest = async ({ method, url, body }) => {
    if (method === 'POST' && url.pathname === '/rest/api/3/issue/PF-46/comment' && body.properties[0].value.internal) {
      await storage.saveReport({ ...(await storage.getReport('PF-46')), followUpAt: new Date().toISOString() });
    }
  };
  await created('PF-46');
  const report = await storage.getReport('PF-46');
  assert.equal(report.jira.comment, 'ok');
  assert.equal(report.jira.reply, 'skipped');
  assert.equal(publicReplies('PF-46').length, 0);
});

test('if the report cannot be marked first, no link or reply goes out at all', T, async () => {
  await setUp();
  await raised('PF-44', MOULDY);
  const set = fakes.kvs.kvs.set;
  fakes.kvs.kvs.set = async (key, value, options) => {
    if (key === 'pd:r:PF-45' && value?.followUpAt) throw new Error('storage down');
    return set(key, value, options);
  };
  try {
    const dup = await raised('PF-45', MOULDY);
    assert.equal(dup.duplicateOf, 'PF-44');
    assert.equal(dup.jira.reply, 'skipped');
    assert.equal(dup.jira.comment, 'ok');
    assert.equal(publicReplies('PF-45').length, 0);
    assert.equal(linkCalls().length, 0);
  } finally {
    fakes.kvs.kvs.set = set;
  }
});

test('a run that starts again after a timeout sends no second reply and no second link', T, async () => {
  await setUp();
  await raised('PF-37', MOULDY);
  await raised('PF-38', MOULDY);
  await forgetJiraWrite('PF-38');
  await created('PF-38');
  assert.equal(publicReplies('PF-38').length, 1);
  assert.equal(fakes.jira.links.length, 1);
  const again = await storage.getReport('PF-38');
  assert.equal(again.jira.reply, 'tried before');
  assert.equal(again.jira.link, 'tried before');
});

test('a link Jira refuses is tried once, and the reply still goes out', T, async () => {
  await setUp();
  await raised('PF-39', MOULDY);
  fakes.jira.override = ({ method, url }) => (method === 'POST' && url.pathname === '/rest/api/3/issueLink' ? { status: 500, body: 'down' } : undefined);
  const dup = await raised('PF-40', MOULDY);
  assert.match(dup.jira.link, /Link duplicate failed \(500\)/);
  assert.equal(linkCalls().filter((r) => r.method === 'POST').length, 1);
  assert.equal(dup.jira.reply, 'ok');
  assert.equal(publicReplies('PF-40').length, 1);
  // A site with no duplicate link type at all carries on the same way.
  await setUp();
  fakes.jira.linkTypes = fakes.jira.linkTypes.filter((t) => t.name !== 'Duplicate');
  await raised('PF-39', MOULDY);
  const none = await raised('PF-40', MOULDY);
  assert.match(none.jira.link, /no Duplicate link type/);
  assert.equal(none.jira.reply, 'ok');
});

test('a duplicate of a demo report, which has no Jira request, gets no link', T, async () => {
  await setUp();
  const dup = await raised('PF-41', { type: 'damaged', zoneId: 'z-berries', productId: 'blueberry', qty: 2, grade: 'C' });
  assert.match(dup.duplicateOf, /^R-\d+$/);
  assert.equal(dup.jira.link, undefined);
  assert.equal(linkCalls().length, 0);
  assert.equal(publicReplies('PF-41').length, 1);
});

test('with nobody on shift the reply says when the next shift starts; with no roster at all there is no reply', T, async () => {
  const early = Date.parse('2026-12-02T18:00:00.000Z'); // Thu 05:00 in Sydney: the night fill has gone, the early shift starts at 06:00
  mock.timers.setTime(early);
  try {
    await setUp();
    fakes.jira.addIssue('PF-42', { properties: { [PANEL]: { pd: 1, ...MOULDY } } });
    issueOf('PF-42').fields.created = new Date(early).toISOString();
    await created('PF-42');
    assert.equal((await storage.getReport('PF-42')).assigneeId, null);
    assert.equal(said(publicReplies('PF-42')[0]).trim(), 'Thanks. Nobody is on shift right now. The next shift starts at 06:00 and will pick this up.');
  } finally {
    mock.timers.setTime(Date.parse(NOW));
  }
  try {
    await setUp();
    await dropRoster();
    const report = await raised('PF-43', MOULDY);
    assert.equal(report.assigneeId, null);
    assert.equal(report.jira.reply, 'none');
    assert.equal(publicReplies('PF-43').length, 0);
    assert.equal(issueOf('PF-43').comments.length, 1);
  } finally {
    // The cached history is keyed by when it was loaded, the same frozen moment in every test.
    storage.dropHistoryCache();
  }
});

test('Jira too busy to check permissions on a request is not taken as a yes', T, async () => {
  await setUp();
  await raised('PF-10', HAZARD);
  fakes.jira.permissionStatus = 429;
  await assert.rejects(applyReportDecision({ ref: 'PF-10' }), /could not check your permissions on PF-10 just now/);
  assert.equal((await storage.getReport('PF-10')).status, 'open');
});

test('the note on the request names the person only when they are on the roster', T, async () => {
  await setUp({ staffAccounts: { S05: 'acc-5' } });
  await raised('PF-12', MOULDY);
  const mine = await applyReportDecision({ ref: 'PF-12', accountId: 'acc-5' });
  assert.equal(mine.linked, true);
  assert.match(said(issueOf('PF-12').comments.at(-1)), /^Dump by .+ on the floor map: \$\d+\.\d\d shrink at cost\s*$/);
  await raised('PF-10', HAZARD);
  const other = await applyReportDecision({ ref: 'PF-10', accountId: 'acc-9' });
  assert.equal(other.linked, false);
  const note = said(issueOf('PF-10').comments.at(-1));
  assert.match(note, / on the floor map\. Booked to .+, since whoever chose it is not on the roster\./);
  assert.doesNotMatch(note, / by /);
});

test('requests deleted or closed in Jira without the work are not counted as done this shift', T, async () => {
  await setUp();
  await raised('PF-5', MOULDY);
  await raised('PF-10', HAZARD);
  await raised('PF-11', GAP);
  await deleted('PF-5');
  fakes.jira.setStatus('PF-10', "Won't do", 'done', "Won't Do");
  await updated('PF-10');
  assert.equal((await storage.getReport('PF-10')).resolution, 'cancelled');
  fakes.jira.setStatus('PF-11', 'Resolved', 'done', 'Done');
  await updated('PF-11');
  const { handoverView } = await import('../src/forge/views.js');
  const done = handoverView(await storage.loadState(), { now: new Date() }).doneThisShift.join(' | ');
  assert.match(done, /PF-11/);
  assert.doesNotMatch(done, /PF-5\b/);
  assert.doesNotMatch(done, /PF-10\b/);
});
