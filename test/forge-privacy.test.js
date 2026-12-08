// Personal data reporting: which account IDs the app keeps, and erasing closed ones.
// Run with --experimental-test-module-mocks (the npm test script sets it).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { installForgeFakes } from './helpers/forge-fakes.js';

const fakes = installForgeFakes();
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-02T03:15:00.000Z') });

const privacy = await import('../src/forge/privacy.js');
const storage = await import('../src/forge/storage.js');

const T = { timeout: 30000 };

test('the accounts kept are linked team members and reporters of Jira requests, each with the oldest time', () => {
  const config = { staffAccounts: { S01: 'acc-1', S02: 'acc-2' }, staffLinkedAt: { S01: '2026-11-01T00:00:00.000Z' } };
  const reports = [
    { id: 'PF-1', source: 'jira', reportedBy: 'acc-1', createdAt: '2026-10-01T00:00:00.000Z' },
    { id: 'PF-2', source: 'jira', reportedBy: 'acc-3', createdAt: '2026-11-20T00:00:00.000Z' },
    { id: 'PF-3', source: 'jira', reportedBy: 'unknown', createdAt: '2026-11-20T00:00:00.000Z' },
    { id: 'R-0001', source: 'demo', reportedBy: 'S03', createdAt: '2026-11-20T00:00:00.000Z' },
  ];
  const out = privacy.storedAccounts({ config, reports }, '2026-12-02T00:00:00.000Z');
  assert.deepEqual(out.sort((a, b) => a.accountId.localeCompare(b.accountId)), [
    { accountId: 'acc-1', updatedAt: '2026-10-01T00:00:00.000Z' },
    { accountId: 'acc-2', updatedAt: '2026-12-02T00:00:00.000Z' },
    { accountId: 'acc-3', updatedAt: '2026-11-20T00:00:00.000Z' },
  ]);
});

test('a closed account is unlinked from the roster and dropped from the requests it raised', T, async () => {
  fakes.reset();
  await storage.loadDemoStore(new Date());
  await storage.setConfig({ staffAccounts: { S01: 'acc-1', S02: 'acc-2' }, staffLinkedAt: { S01: '2026-11-01T00:00:00.000Z' } });
  await storage.saveReport({ id: 'PF-1', source: 'jira', reportedBy: 'acc-1', createdAt: '2026-11-30T00:00:00.000Z', status: 'open', type: 'hazard', zoneId: 'z-leafy', kind: 'spill' });
  await storage.saveReport({ id: 'PF-2', source: 'jira', reportedBy: 'acc-2', createdAt: '2026-11-30T00:00:00.000Z', status: 'open', type: 'hazard', zoneId: 'z-leafy', kind: 'spill' });
  fakes.jira.closedAccounts = new Set(['acc-1']);
  await privacy.privacyReport();
  assert.ok(fakes.jira.reported.some((a) => a.accountId === 'acc-1'));
  const config = await storage.getConfig();
  assert.deepEqual(config.staffAccounts, { S02: 'acc-2' });
  assert.deepEqual(config.staffLinkedAt, {});
  assert.equal((await storage.getReport('PF-1')).reportedBy, null);
  assert.equal((await storage.getReport('PF-2')).reportedBy, 'acc-2');
});

test('a failing report is logged, not thrown: a scheduled run is not retried', T, async () => {
  fakes.reset();
  await storage.setConfig({ staffAccounts: { S01: 'acc-1' } });
  fakes.jira.closedAccounts = { has() { throw new Error('report-accounts down'); } };
  await assert.doesNotReject(privacy.privacyReport());
  assert.deepEqual((await storage.getConfig()).staffAccounts, { S01: 'acc-1' });
});
