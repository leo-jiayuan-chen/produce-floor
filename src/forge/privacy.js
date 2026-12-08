// Personal data reporting, as Atlassian's user privacy guidelines ask of apps
// that keep account IDs: once a week, report the accounts this app stores and
// erase what belongs to accounts that were closed. The app keeps no names,
// emails or avatars, so an "updated" account needs nothing refreshed.

import { privacy } from '@forge/api';
import { getConfig, getReport, loadState, saveReport, setConfig, withLock } from './storage.js';

/** Accounts kept in reports raised through Jira, and team members linked to an account. */
const fromJira = (r) => r.source === 'jira' && typeof r.reportedBy === 'string';

/**
 * The account IDs the app stores, each with the oldest time it was stored.
 * @param {{config?: any, reports?: any[]}} state
 * @param {string} now ISO time, used when a link has no time of its own
 * @returns {{accountId: string, updatedAt: string}[]}
 */
export function storedAccounts({ config = {}, reports = [] }, now) {
  /** @type {Map<string, string>} */
  const seen = new Map();
  const add = (accountId, at) => {
    if (!accountId || accountId === 'unknown') return;
    const when = new Date(at ?? now).toISOString();
    const before = seen.get(accountId);
    if (!before || when < before) seen.set(accountId, when);
  };
  for (const [staffId, accountId] of Object.entries(config.staffAccounts ?? {})) add(accountId, config.staffLinkedAt?.[staffId]);
  for (const r of reports) if (fromJira(r)) add(r.reportedBy, r.createdAt);
  return [...seen].map(([accountId, updatedAt]) => ({ accountId, updatedAt }));
}

/** Scheduled weekly. Errors are logged, never thrown (a scheduled run is not retried). */
export async function privacyReport() {
  try {
    const now = new Date();
    const state = await loadState({ now });
    const accounts = storedAccounts(state, now.toISOString());
    if (accounts.length === 0) return;
    const updates = await privacy.reportPersonalData(accounts);
    const closed = new Set(updates.filter((u) => u.status === 'closed').map((u) => u.accountId));
    if (closed.size > 0) await eraseClosed(closed, state.reports);
    console.log(`Personal data: reported ${accounts.length} account(s), erased ${closed.size}`);
  } catch (e) {
    console.warn(`Personal data report failed: ${e.message}`);
  }
}

/** Unlink closed accounts from the roster and drop them from the reports they raised. */
async function eraseClosed(closed, reports) {
  const config = await getConfig();
  const keep = Object.fromEntries(Object.entries(config.staffAccounts ?? {}).filter(([, acc]) => !closed.has(acc)));
  const linkedAt = Object.fromEntries(Object.entries(config.staffLinkedAt ?? {}).filter(([staffId]) => staffId in keep));
  await setConfig({ staffAccounts: keep, staffLinkedAt: linkedAt });
  for (const r of reports) {
    if (!fromJira(r) || !closed.has(r.reportedBy)) continue;
    await withLock(`r:${String(r.id).toUpperCase()}`, async () => {
      const current = await getReport(r.id);
      if (current) await saveReport({ ...current, reportedBy: null });
    });
  }
}
