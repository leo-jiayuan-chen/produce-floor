// Live records merged over the stored history. Pure, so it can be tested
// without KVS.

const byTime = (field) => (a, b) => Date.parse(a[field]) - Date.parse(b[field]) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * History reports with live ones laid over them, oldest first. Jira reports
 * survive a reseed, so a duplicate link can point at a report the new history
 * does not have; that link is dropped rather than shown or counted.
 * @param {object[]} history
 * @param {object[]} live
 */
export function mergeReports(history, live) {
  const liveById = new Map(live.map((r) => [r.id, r]));
  const reports = [...history.filter((r) => !liveById.has(r.id)), ...liveById.values()];
  const ids = new Set(reports.map((r) => r.id));
  return reports
    .map((r) => (r.duplicateOf && !ids.has(r.duplicateOf) ? { ...r, duplicateOf: undefined } : r))
    .sort(byTime('createdAt'));
}

/** History and live ledger entries in the order they were decided. */
export function mergeLedger(history, live) {
  return [...history, ...live].sort(byTime('decidedAt'));
}
