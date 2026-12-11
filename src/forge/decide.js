// Decisions made from the floor map or by the Rovo agent: write them to the
// store and, for reports raised in Jira, note them on the request and close it.

import { decisionComment } from './adf.js';
import { addComment, closeIssue, JiraError, myPermissions } from './jira.js';
import { actingStaffId, decideBatch, decideReport, findReport } from './ops.js';
import { loadState, newLedgerId, saveBatches, saveLedgerEntry, saveReport, withLock } from './storage.js';

const staffName = (state, id) => state.staff.find((s) => s.id === id)?.name ?? id;

async function syncToJira(issueKey, { label, byName, via, ledgerEntry, close }) {
  const sync = { comment: false, closedAs: null, error: null };
  try {
    await addComment(issueKey, decisionComment({ label, byName, via, ledgerEntry }));
    sync.comment = true;
    if (close) {
      sync.closedAs = await closeIssue(issueKey);
      // Say so rather than leave the request open in the queue without a word.
      if (!sync.closedAs) sync.error = "its workflow has no way to a Done status, so it is still open in Jira";
    }
  } catch (e) {
    sync.error = e.message;
    console.warn(`Jira update for ${issueKey} failed: ${e.message}`);
  }
  return sync;
}

/**
 * The app writes to Jira as itself, so check first that the person asking
 * could comment on and move the request themselves. Only a clear "no" from
 * Jira stops them; a check that cannot run (no user in the call) does not.
 */
export async function assertCanWork(issueKey) {
  let perms;
  try {
    perms = await myPermissions({ issueKey, permissions: ['ADD_COMMENTS', 'TRANSITION_ISSUES'] });
  } catch (e) {
    if (e instanceof JiraError && (e.status === 401 || e.status === 403 || e.status === 404)) {
      throw new Error(`You cannot work on ${issueKey} in Jira`);
    }
    console.warn(`Permission check for ${issueKey} skipped: ${e.message}`);
    return;
  }
  if (!perms.ADD_COMMENTS || !perms.TRANSITION_ISSUES) throw new Error(`You need permission to comment on and move ${issueKey} in Jira`);
}

/**
 * A page left open across a reload of the demo store holds ids that now name
 * other items, so a click there would book the wrong stock. The page sends the
 * store it was showing; a different one is refused and the page reloads.
 */
export const STALE_STORE = 'The demo store was rebuilt after this page loaded, so that item may be a different one now. The page has been refreshed; check it and try again.';
function sameStore(state, gen) {
  if (gen && state.meta?.gen && gen !== state.meta.gen) throw new Error(STALE_STORE);
}

/**
 * @param {{ref: string, decision?: string, gen?: string, accountId?: string, now?: Date, via?: string}} args
 *   gen: the demo store the caller was looking at, if it knows; see sameStore.
 */
export async function applyReportDecision({ ref, decision, gen, accountId, now = new Date(), via = 'on the floor map' }) {
  const peek = findReport(await loadState({ now }), ref);
  // The agent may send a ref with extra words in it; say so before locking,
  // since a lock name KVS refuses would only look like a busy report.
  if (!peek) throw new RangeError(`No report ${String(ref ?? '').trim()}`);
  if (peek.issueKey) await assertCanWork(peek.issueKey);
  // One decision per report at a time: a second click or the agent acting at
  // the same moment finds it already done instead of booking it twice.
  const { out, by, state } = await withLock(`r:${peek.id.toUpperCase()}`, async () => {
    const fresh = await loadState({ now });
    // Requests from Jira keep their key; demo items are numbered afresh on a reload.
    if (!findReport(fresh, ref)?.issueKey) sameStore(fresh, gen);
    const who = actingStaffId(fresh, { accountId, now });
    const o = decideReport(fresh, { ref, decision, by: who, at: now, ledgerId: newLedgerId(now) });
    if (o.ledgerEntry) await saveLedgerEntry(o.ledgerEntry);
    await saveReport(o.report);
    return { out: o, by: who, state: fresh };
  });
  const sync = out.report.issueKey
    ? await syncToJira(out.report.issueKey, {
      label: out.label, byName: staffName(state, by), via, ledgerEntry: out.ledgerEntry, close: out.report.status === 'done',
    })
    : null;
  return { ...out, by, byName: staffName(state, by), sync, state };
}

/**
 * @param {{batchId: string, decision?: string, gen?: string, accountId?: string, now?: Date}} args
 */
export async function applyBatchDecision({ batchId, decision, gen, accountId, now = new Date() }) {
  // Stock on hand is one record, so batch decisions take turns.
  return withLock('batches', async () => {
    const state = await loadState({ now });
    sameStore(state, gen);
    const by = actingStaffId(state, { accountId, now });
    const out = decideBatch(state, { batchId, decision, by, at: now, ledgerId: newLedgerId(now) });
    await saveLedgerEntry(out.ledgerEntry);
    await saveBatches(out.batches);
    return { ...out, by, byName: staffName(state, by), state };
  });
}
