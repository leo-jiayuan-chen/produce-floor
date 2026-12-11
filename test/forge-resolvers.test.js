// Resolvers behind the floor map and the portal panel, called the way Forge
// calls them. Run with --experimental-test-module-mocks (npm test sets it).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { installForgeFakes } from './helpers/forge-fakes.js';

const fakes = installForgeFakes();
const NOW = '2026-12-02T03:15:00.000Z'; // Wed 14:15 in Sydney
mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });

const { floorHandler, portalHandler } = await import('../src/forge/resolvers.js');
const storage = await import('../src/forge/storage.js');

const T = { timeout: 30000 };
const call = (handler, functionKey, payload = {}, { accountId = 'acc-1', context = {} } = {}) =>
  handler({ call: { functionKey, payload }, context }, { principal: { accountId } });

test('what people wrote on requests only goes to those who can browse the project', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000' });
  let out = await call(floorHandler, 'getFloor');
  assert.ok(out.floor.items.some((i) => i.note), 'the sample reports carry notes');
  fakes.jira.userPermissions.delete('BROWSE_PROJECTS');
  out = await call(floorHandler, 'getFloor');
  assert.ok(out.floor.items.every((i) => !('note' in i)));
  // A check that cannot run hides them too.
  fakes.jira.userPermissions.add('BROWSE_PROJECTS');
  fakes.jira.noUser = true;
  out = await call(floorHandler, 'getFloor');
  assert.ok(out.floor.items.every((i) => !('note' in i)));
});

test('a note on a request from a project the floor moved away from follows that project', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', projectKey: 'JW' });
  const sample = (await storage.loadState()).reports.find((r) => r.note && r.status === 'open');
  await storage.saveReport({ ...sample, id: 'PF-9', issueKey: 'PF-9', source: 'jira', note: 'Customer Jane complained' });
  const noteOf = (out, key) => out.floor.items.find((i) => i.key === key)?.note;
  assert.equal(noteOf(await call(floorHandler, 'getFloor'), 'PF-9'), 'Customer Jane complained');
  fakes.jira.noBrowse.add('PF');
  const out = await call(floorHandler, 'getFloor');
  assert.ok(out.floor.items.some((i) => i.key === 'PF-9'), 'still on the floor');
  assert.equal(noteOf(out, 'PF-9'), undefined);
  assert.ok(out.floor.items.some((i) => i.note && !i.issueKey), 'the rest follow the connected project');
});

test('only an admin of a project can connect it; its portal is found on a later page', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }];
  fakes.jira.desks = [...Array.from({ length: 150 }, (_, i) => ({ id: String(i + 1), projectId: String(20000 + i) })), { id: '777', projectId: '10000' }];
  fakes.jira.userPermissions.delete('ADMINISTER_PROJECTS');
  let out = await call(floorHandler, 'useProject', { id: '10000' });
  assert.match(out.error, /Only an admin/);
  assert.deepEqual(await storage.getConfig(), {});
  fakes.jira.userPermissions.add('ADMINISTER_PROJECTS');
  out = await call(floorHandler, 'useProject', { id: '10000' });
  assert.equal(out.error, undefined);
  const { requestTypeId, requestTypeFields, ...project } = await storage.getConfig();
  assert.deepEqual(project, { projectId: '10000', projectKey: 'PF', projectName: 'Produce Floor', serviceDeskId: '777' });
  assert.ok(requestTypeId);
  assert.equal(out.floor.project.key, 'PF');
});

// The facilities template's request types, roughly: each asks for more than a summary.
const FACILITIES = [
  { id: '1', name: 'Report a maintenance issue', issueTypeId: '10001', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'customfield_10051', required: true }, { fieldId: 'description', required: true }] },
  { id: '4', name: 'Questions for facilities', issueTypeId: '10004', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'duedate', required: true }] },
  { id: '5', name: 'Emailed request', issueTypeId: '10005', groupIds: [], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'description', required: false }] },
];

test('connecting a project adds a request type that needs only a summary, as the admin, and keeps it', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }];
  fakes.jira.desks = [{ id: '7', projectId: '10000' }];
  fakes.jira.requestTypes = structuredClone(FACILITIES);
  await storage.setConfig({ requestTypeId: '4' }); // left over from another project
  const out = await call(floorHandler, 'useProject', { id: '10000' });
  assert.equal(out.error, undefined);
  const made = fakes.jira.requestTypes.find((t) => t.name === 'Report a floor problem');
  assert.ok(made, 'created');
  assert.equal(made.createdAs, 'user');
  // Based on the issue type of the type that already needs only a summary.
  assert.equal(made.issueTypeId, '10005');
  const create = fakes.jira.requests.find((r) => r.method === 'POST' && r.path.endsWith('/requesttype'));
  assert.equal(create.headers['X-ExperimentalApi'], 'opt-in');
  const config = await storage.getConfig();
  assert.equal(config.requestTypeId, made.id);
  assert.deepEqual(config.requestTypeFields, ['summary', 'description']);
  assert.equal(out.requestType.id, made.id);
  assert.equal(out.requestType.created, true);
  // Jira leaves a new type off the portal; the answer says what to do.
  assert.equal(out.requestType.onPortal, false);
  // It sits under Unassigned: a category first, then a portal group.
  assert.equal(out.requestType.unassigned, true);
  assert.equal(out.requestType.note, '"Report a floor problem" is not on the customer portal yet. In Project settings > Request types it is under Unassigned: assign it to a category such as Service requests, then set its portal group from the row menu.');
  // Connecting again finds it instead of adding a second one.
  const again = await call(floorHandler, 'useProject', { id: '10000' });
  assert.equal(again.requestType.id, made.id);
  assert.equal(again.requestType.created, false);
  assert.equal(fakes.jira.requestTypes.filter((t) => t.name === 'Report a floor problem').length, 1);
});

test('the floor page can ask whether the request type set-up added is on the portal yet', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }];
  fakes.jira.desks = [{ id: '7', projectId: '10000' }];
  fakes.jira.requestTypes = structuredClone(FACILITIES);
  // Nothing connected yet: nothing to tell.
  assert.deepEqual(await call(floorHandler, 'requestTypeStatus'), { requestTypeId: null, onPortal: null });
  const { requestType } = await call(floorHandler, 'useProject', { id: '10000' });
  const id = requestType.id;
  assert.equal(requestType.onPortal, false);
  assert.deepEqual(await call(floorHandler, 'requestTypeStatus'), { requestTypeId: id, onPortal: false });
  // The admin puts it in a portal group in Jira.
  fakes.jira.requestTypes.find((t) => t.id === id).groupIds = ['1'];
  fakes.jira.requests = [];
  assert.deepEqual(await call(floorHandler, 'requestTypeStatus'), { requestTypeId: id, onPortal: true });
  // One read of that type, as the person on the page, and nothing changed.
  assert.deepEqual(fakes.jira.requests.map((r) => [r.as, r.method, r.path]), [['user', 'GET', `/rest/servicedeskapi/servicedesk/7/requesttype/${id}`]]);
  assert.equal((await storage.getConfig()).requestTypeId, id);
});

test('when the request type cannot be read, the page is told it does not know', T, async () => {
  fakes.reset();
  // A project whose desk was not found at set-up is looked up by its key.
  await storage.setConfig({ projectId: '10000', projectKey: 'PF', serviceDeskId: null, requestTypeId: '5' });
  fakes.jira.requests = [];
  assert.deepEqual(await call(floorHandler, 'requestTypeStatus'), { requestTypeId: '5', onPortal: true });
  assert.equal(fakes.jira.requests[0].path, '/rest/servicedeskapi/servicedesk/PF/requesttype/5');
  // Deleted in Jira since set-up.
  await storage.setConfig({ requestTypeId: '404' });
  assert.deepEqual(await call(floorHandler, 'requestTypeStatus'), { requestTypeId: '404', onPortal: null });
  // Not allowed to see it.
  await storage.setConfig({ serviceDeskId: '7', requestTypeId: '5' });
  fakes.jira.override = ({ url }) => (url.pathname.endsWith('/requesttype/5') ? { status: 403, body: { errorMessages: ['no'] } } : undefined);
  assert.deepEqual(await call(floorHandler, 'requestTypeStatus'), { requestTypeId: '5', onPortal: null });
  fakes.jira.override = null;
  fakes.jira.noUser = true;
  assert.deepEqual(await call(floorHandler, 'requestTypeStatus'), { requestTypeId: '5', onPortal: null });
});

test('a portal type that already needs only a summary is used when adding one is refused', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }];
  fakes.jira.desks = [{ id: '7', projectId: '10000' }];
  fakes.jira.requestTypes = [
    ...structuredClone(FACILITIES),
    { id: '9', name: 'Ask a question', issueTypeId: '10009', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'description', required: true }] },
  ];
  fakes.jira.override = ({ method, url }) => (method === 'POST' && url.pathname.endsWith('/requesttype') ? { status: 403, body: { errorMessages: ['no'] } } : undefined);
  const out = await call(floorHandler, 'useProject', { id: '10000' });
  assert.equal(out.error, undefined);
  // On the portal beats the hidden emailed type.
  assert.equal(out.requestType.id, '9');
  assert.equal(out.requestType.onPortal, true);
  assert.match(out.requestType.note, /Only a service desk admin/);
  assert.equal((await storage.getConfig()).requestTypeId, '9');
});

test('a hidden type the app did not add is only asked onto a portal group', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }];
  fakes.jira.desks = [{ id: '7', projectId: '10000' }];
  fakes.jira.requestTypes = structuredClone(FACILITIES);
  fakes.jira.override = ({ method, url }) => (method === 'POST' && url.pathname.endsWith('/requesttype') ? { status: 403, body: { errorMessages: ['no'] } } : undefined);
  const out = await call(floorHandler, 'useProject', { id: '10000' });
  assert.equal(out.requestType.id, '5');
  assert.equal(out.requestType.unassigned, undefined);
  assert.match(out.requestType.note, /"Emailed request" is not on the customer portal yet\. Add it to a portal group in Project settings > Request types\.$/);
});

test('with no type that needs only a summary, the project still connects and says what to add', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }];
  fakes.jira.desks = [{ id: '7', projectId: '10000' }];
  fakes.jira.requestTypes = structuredClone(FACILITIES.slice(0, 2));
  fakes.jira.newRequestTypeFields = [{ fieldId: 'summary', required: true }, { fieldId: 'customfield_1', required: true }];
  const out = await call(floorHandler, 'useProject', { id: '10000' });
  assert.equal(out.error, undefined);
  assert.equal(out.requestType.id, null);
  assert.match(out.requestType.note, /more than a summary/);
  const config = await storage.getConfig();
  assert.equal(config.projectKey, 'PF');
  assert.equal(config.requestTypeId, null);
});

test('a project made in set-up gets the request type too', T, async () => {
  fakes.reset();
  fakes.jira.requestTypes = structuredClone(FACILITIES);
  const out = await call(floorHandler, 'createProject', { key: 'pf', name: 'Produce Floor' });
  assert.equal(out.error, undefined);
  const config = await storage.getConfig();
  assert.equal(config.projectKey, 'PF');
  assert.ok(config.serviceDeskId);
  assert.equal(out.requestType.created, true);
  assert.equal(config.requestTypeId, out.requestType.id);
});

test('the floor page loads a demo store again once it is old and nobody has used it lately', T, async () => {
  fakes.reset();
  await call(floorHandler, 'getFloor');
  const meta = fakes.kvs.data.get('pd:meta');
  const hours = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  const age = async (loadedHoursAgo, writtenHoursAgo) => {
    fakes.kvs.data.set('pd:meta', { ...meta, loadedAt: hours(loadedHoursAgo) });
    fakes.kvs.data.set('pd:rev', Date.now() - writtenHoursAgo * 3600_000);
  };
  // Old, but someone wrote an hour ago: kept.
  await age(7, 1);
  let before = fakes.kvs.data.get('pd:meta').loadedAt;
  await call(floorHandler, 'getFloor');
  assert.equal(fakes.kvs.data.get('pd:meta').loadedAt, before);
  // Quiet, but loaded five hours ago: kept.
  await age(5, 3);
  before = fakes.kvs.data.get('pd:meta').loadedAt;
  await call(floorHandler, 'getFloor');
  assert.equal(fakes.kvs.data.get('pd:meta').loadedAt, before);
  // Old and quiet: loaded again, and a Jira report survives it.
  const open = (await storage.loadState()).reports.find((r) => r.type === 'hazard');
  await storage.saveReport({ ...open, id: 'PF-9', issueKey: 'PF-9' });
  await age(7, 3);
  before = fakes.kvs.data.get('pd:meta').loadedAt;
  const out = await call(floorHandler, 'getFloor');
  assert.equal(out.error, undefined);
  assert.notEqual(fakes.kvs.data.get('pd:meta').loadedAt, before);
  assert.ok(await storage.getReport('PF-9'));
});

test('only the floor page reloads an old demo store, and only one caller at a time', T, async () => {
  fakes.reset();
  await call(floorHandler, 'getFloor');
  const meta = fakes.kvs.data.get('pd:meta');
  const old = { ...meta, loadedAt: new Date(Date.now() - 8 * 3600_000).toISOString() };
  fakes.kvs.data.set('pd:meta', old);
  fakes.kvs.data.set('pd:rev', Date.now() - 3 * 3600_000);
  // Someone else holds the reload: this call reads what is there.
  fakes.kvs.data.set('pd:lock:demo-reload', Date.now());
  assert.equal(await storage.reloadStaleDemo(), false);
  assert.equal(fakes.kvs.data.get('pd:meta').loadedAt, old.loadedAt);
  fakes.kvs.data.delete('pd:lock:demo-reload');
  // Other resolvers leave it alone.
  await call(floorHandler, 'floorRev');
  await call(floorHandler, 'linkMe', { staffId: '' });
  assert.equal(fakes.kvs.data.get('pd:meta').loadedAt, old.loadedAt);
});

test('every service project is listed, across pages', T, async () => {
  fakes.reset();
  fakes.jira.projects = Array.from({ length: 120 }, (_, i) => ({ id: String(10000 + i), key: `P${i}`, name: `Project ${i}` }));
  const out = await call(floorHandler, 'listProjects');
  assert.equal(out.projects.length, 120);
  assert.equal(new Set(out.projects.map((p) => p.id)).size, 120);
});

test('the portal finds its desk once and shows the panel only there', T, async () => {
  fakes.reset();
  fakes.jira.desks = [{ id: '7', projectId: '10000' }];
  await storage.setConfig({ projectId: '10000' });
  const portal = (id) => call(portalHandler, 'portalOptions', {}, { context: { extension: { portal: { id } } } });
  const shown = await portal(7);
  assert.equal(shown.show, true);
  assert.ok(shown.zones.length > 0 && shown.products.length > 0);
  assert.equal((await storage.getConfig()).serviceDeskId, '7');
  assert.deepEqual(await portal(3), { show: false });
});

test('a desk found for a project that was switched meanwhile is not saved', T, async () => {
  fakes.reset();
  fakes.jira.desks = [{ id: '7', projectId: '10000' }];
  await storage.setConfig({ projectId: '10000' });
  fakes.jira.onRequest = async ({ url }) => {
    if (url.pathname === '/rest/servicedeskapi/servicedesk') await storage.setConfig({ projectId: '20000' });
  };
  await call(portalHandler, 'portalOptions', {}, { context: { extension: { portal: { id: 7 } } } });
  const config = await storage.getConfig();
  assert.equal(config.projectId, '20000');
  assert.equal(config.serviceDeskId, undefined);
});

test('linking moves an account to one team member; an unknown member is refused', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000' });
  assert.match((await call(floorHandler, 'linkMe', { staffId: 'S99' })).error, /Unknown team member/);
  await call(floorHandler, 'linkMe', { staffId: 'S01' });
  const out = await call(floorHandler, 'linkMe', { staffId: 'S02' });
  const config = await storage.getConfig();
  assert.deepEqual(config.staffAccounts, { S02: 'acc-1' });
  assert.equal(config.projectId, '10000');
  assert.equal(out.me.staffId, 'S02');
});

test('a decision on the floor says what was done, to what, and the money', T, async () => {
  fakes.reset();
  const first = await call(floorHandler, 'getFloor');
  const damaged = first.floor.items.find((i) => i.type === 'damaged' && !i.heldBack && i.status === 'open');
  const out = await call(floorHandler, 'decide', { ref: damaged.key, decision: 'dump' });
  assert.equal(out.error, undefined);
  assert.equal(out.done.ref, damaged.key);
  assert.equal(out.done.decision, 'dump');
  assert.equal(out.done.what, `${damaged.qty.replace(/ each$/, '')} ${damaged.productName}`);
  assert.equal(out.done.recoveredCents, 0);
  assert.equal(out.done.shrinkCents, damaged.cents);
  assert.equal(out.done.closedInJira, false);
  const hazard = out.floor.items.find((i) => i.type === 'hazard' && i.status === 'open');
  const safe = await call(floorHandler, 'decide', { ref: hazard.key });
  assert.equal(safe.done.what, 'Wet floor');
  assert.equal(safe.done.shrinkCents, null);
  const batch = safe.floor.markdown.find((m) => m.decisions[0].key === 'markdown30') ?? safe.floor.markdown[0];
  const md = await call(floorHandler, 'decideBatch', { batchId: batch.batchId, decision: batch.decisions[0].key });
  assert.equal(md.error, undefined);
  assert.equal(md.done.ref, batch.batchId);
  assert.equal(md.done.decision, batch.decisions[0].key);
  assert.match(md.done.what, new RegExp(`${batch.productName}$`));
  assert.ok(md.done.recoveredCents + md.done.shrinkCents > 0);
});

test('a click from a page showing a demo store that was since reloaded is refused, not booked on another item', T, async () => {
  fakes.reset();
  const first = await call(floorHandler, 'getFloor');
  assert.ok(first.gen);
  const item = first.floor.items.find((i) => i.type === 'damaged' && i.status === 'open' && !i.heldBack);
  const batch = first.floor.markdown[0];
  mock.timers.setTime(Date.parse(NOW) + 7 * 3600_000);
  try {
    const again = await call(floorHandler, 'loadDemo');
    assert.notEqual(again.gen, first.gen);
    const ledger = () => [...fakes.kvs.data.keys()].filter((k) => k.startsWith('pd:l:')).length;
    const before = ledger();
    const stale = await call(floorHandler, 'decide', { ref: item.key, decision: 'dump', gen: first.gen });
    assert.match(stale.error, /demo store was rebuilt/);
    const staleBatch = await call(floorHandler, 'decideBatch', { batchId: batch.batchId, decision: batch.decisions[0].key, gen: first.gen });
    assert.match(staleBatch.error, /demo store was rebuilt/);
    assert.equal(ledger(), before, 'nothing booked');
    // The page refreshes and tries again with the store it now shows.
    const now = again.floor.items.find((i) => i.type === 'damaged' && i.status === 'open' && !i.heldBack);
    const ok = await call(floorHandler, 'decide', { ref: now.key, decision: 'dump', gen: again.gen });
    assert.equal(ok.error, undefined);
    assert.equal(ledger(), before + 1);
  } finally {
    mock.timers.setTime(Date.parse(NOW));
  }
});

test('a ref with extra words in it is answered at once as not found, without taking a lock', T, async () => {
  fakes.reset();
  await call(floorHandler, 'getFloor');
  fakes.kvs.calls.length = 0;
  const out = await call(floorHandler, 'decide', { ref: 'R-0652 (blueberries)', decision: 'dump' });
  assert.match(out.error, /^No report R-0652 \(blueberries\)$/);
  assert.deepEqual(fakes.kvs.calls.filter((c) => c.key.startsWith('pd:lock:')), []);
});

test('once a project is connected, only its admins or a Jira admin can move the floor or load the demo again', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }, { id: '10001', key: 'IT', name: 'IT Help' }];
  fakes.jira.desks = [{ id: '1', projectId: '10000' }, { id: '2', projectId: '10001' }];
  await storage.setConfig({ projectId: '10000', projectKey: 'PF', projectName: 'Produce Floor' });
  // An admin of IT Help only.
  fakes.jira.notAdminOf.add('10000');
  let out = await call(floorHandler, 'useProject', { id: '10001' });
  assert.match(out.error, /connected to Produce Floor\. Only its admins, or a Jira admin, can move it/);
  out = await call(floorHandler, 'createProject', { key: 'NEW', name: 'New floor' });
  assert.match(out.error, /connected to Produce Floor/);
  assert.ok(!fakes.jira.projects.some((p) => p.key === 'NEW'), 'no project is made');
  assert.match((await call(floorHandler, 'loadDemo')).error, /Only an admin of the connected project, or a Jira admin/);
  assert.equal((await storage.getConfig()).projectId, '10000');
  // A Jira admin may.
  fakes.jira.userPermissions.add('ADMINISTER');
  out = await call(floorHandler, 'useProject', { id: '10001' });
  assert.equal(out.error, undefined);
  assert.equal((await storage.getConfig()).projectKey, 'IT');
});

test('a floor whose project is gone can be moved by a Jira admin only; a busy Jira is not a yes', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10001', key: 'IT', name: 'IT Help' }];
  fakes.jira.desks = [{ id: '2', projectId: '10001' }];
  await storage.setConfig({ projectId: '10000', projectKey: 'PF', projectName: 'Produce Floor' });
  fakes.jira.goneProjects.add('10000');
  assert.match((await call(floorHandler, 'useProject', { id: '10001' })).error, /Only its admins, or a Jira admin/);
  fakes.jira.userPermissions.add('ADMINISTER');
  assert.equal((await call(floorHandler, 'useProject', { id: '10001' })).error, undefined);
  fakes.jira.permissionStatus = 429;
  assert.match((await call(floorHandler, 'loadDemo')).error, /could not check your permissions just now/);
});

test('someone else\'s roster link is not taken over, except by an admin', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', staffAccounts: { S01: 'acc-2' } });
  fakes.jira.notAdminOf.add('10000');
  const out = await call(floorHandler, 'linkMe', { staffId: 'S01' });
  assert.match(out.error, /already linked to another Jira account/);
  assert.deepEqual((await storage.getConfig()).staffAccounts, { S01: 'acc-2' });
  fakes.jira.notAdminOf.clear();
  assert.equal((await call(floorHandler, 'linkMe', { staffId: 'S01' })).error, undefined);
  assert.deepEqual((await storage.getConfig()).staffAccounts, { S01: 'acc-1' });
});

test('a note on a request this person cannot open in Jira is not shown, though they can browse the project', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', projectKey: 'PF' });
  const sample = (await storage.loadState()).reports.find((r) => r.note && r.status === 'open');
  await storage.saveReport({ ...sample, id: 'PF-9', issueKey: 'PF-9', source: 'jira', note: 'Customer slipped near the salad cooler' });
  const noteOf = (out, key) => out.floor.items.find((i) => i.key === key)?.note;
  assert.equal(noteOf(await call(floorHandler, 'getFloor'), 'PF-9'), 'Customer slipped near the salad cooler');
  // A security level on the request hides it from them.
  fakes.jira.hiddenIssues.add('PF-9');
  const out = await call(floorHandler, 'getFloor');
  assert.ok(out.floor.items.some((i) => i.key === 'PF-9'), 'still on the floor');
  assert.equal(noteOf(out, 'PF-9'), undefined);
  assert.ok(out.floor.items.some((i) => i.note && !i.issueKey), 'demo notes follow the connected project');
});

test('acting on demo stock and items needs the connected project in Jira', T, async () => {
  fakes.reset();
  await storage.setConfig({ projectId: '10000', projectKey: 'PF' });
  const first = await call(floorHandler, 'getFloor');
  const booked = (await storage.loadState()).ledger.length;
  fakes.jira.userPermissions.delete('BROWSE_PROJECTS');
  const batch = first.floor.markdown[0];
  const refusedBatch = await call(floorHandler, 'decideBatch', { batchId: batch.batchId, gen: first.gen });
  assert.match(refusedBatch.error, /Only people who can see the connected service project/);
  const item = first.floor.items.find((i) => !i.issueKey && i.status === 'open');
  const refusedItem = await call(floorHandler, 'decide', { ref: item.key, gen: first.gen });
  assert.match(refusedItem.error, /Only people who can see the connected service project/);
  const state = await storage.loadState();
  assert.equal(state.ledger.length, booked, 'nothing booked');
  assert.equal(state.reports.find((r) => r.id === item.key)?.status, 'open');
});

test('making a project says plainly when its key or name is taken, without trying every template', T, async () => {
  fakes.reset();
  fakes.jira.projects = [{ id: '10000', key: 'PF', name: 'Produce Floor' }];
  let out = await call(floorHandler, 'createProject', { key: 'pf', name: 'Another floor' });
  assert.match(out.error, /already a project with the key PF\. Pick another key, or connect that project with Use project/);
  const posts = () => fakes.jira.requests.filter((r) => r.method === 'POST' && r.path === '/rest/api/3/project').length;
  assert.equal(posts(), 0);
  fakes.jira.override = ({ method, url }) => (method === 'POST' && url.pathname === '/rest/api/3/project'
    ? { status: 400, body: { errorMessages: [], errors: { projectName: 'A project with that name already exists.' } } }
    : undefined);
  out = await call(floorHandler, 'createProject', { key: 'NEW', name: 'Produce Floor' });
  assert.equal(out.error, 'Create project failed (400): A project with that name already exists.');
  assert.equal(posts(), 1);
  // An error page from Jira is not shown as it is.
  fakes.jira.override = ({ method, url }) => (method === 'POST' && url.pathname === '/rest/api/3/project'
    ? { status: 502, body: '<html><body>Bad gateway</body></html>' }
    : undefined);
  out = await call(floorHandler, 'createProject', { key: 'NEW', name: 'New floor' });
  assert.equal(out.error, 'Create project failed (502): Jira had a problem. Try again in a minute.');
});
