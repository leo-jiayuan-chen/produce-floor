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
  assert.deepEqual(await storage.getConfig(), { projectId: '10000', projectKey: 'PF', projectName: 'Produce Floor', serviceDeskId: '777' });
  assert.equal(out.floor.project.key, 'PF');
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
