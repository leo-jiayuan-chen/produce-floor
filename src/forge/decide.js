// Decisions made from the floor map or by the Rovo agent: write them to the
// store and, for reports raised in Jira, note them on the request and close it.

import { decisionComment } from './adf.js';
import { addComment, closeIssue } from './jira.js';
import { actingStaffId, decideBatch, decideReport } from './ops.js';
import { loadState, newLedgerId, saveBatches, saveLedgerEntry, saveReport } from './storage.js';

const staffName = (state, id) => state.staff.find((s) => s.id === id)?.name ?? id;

async function syncToJira(issueKey, { label, byName, via, ledgerEntry, close }) {
  const sync = { comment: false, closedAs: null, error: null };
  try {
    await addComment(issueKey, decisionComment({ label, byName, via, ledgerEntry }));
    sync.comment = true;
    if (close) sync.closedAs = await closeIssue(issueKey);
  } catch (e) {
    sync.error = e.message;
    console.warn(`Jira update for ${issueKey} failed: ${e.message}`);
  }
  return sync;
}

/**
 * @param {{ref: string, decision?: string, accountId?: string, now?: Date, via?: string}} args
 */
export async function applyReportDecision({ ref, decision, accountId, now = new Date(), via = 'on the floor map' }) {
  const state = await loadState({ now });
  const by = actingStaffId(state, { accountId, now });
  const out = decideReport(state, { ref, decision, by, at: now, ledgerId: newLedgerId(now) });
  if (out.ledgerEntry) await saveLedgerEntry(out.ledgerEntry);
  await saveReport(out.report);
  const sync = out.report.issueKey
    ? await syncToJira(out.report.issueKey, {
      label: out.label, byName: staffName(state, by), via, ledgerEntry: out.ledgerEntry, close: out.report.status === 'done',
    })
    : null;
  return { ...out, by, byName: staffName(state, by), sync, state };
}

/**
 * @param {{batchId: string, decision?: string, accountId?: string, now?: Date}} args
 */
export async function applyBatchDecision({ batchId, decision, accountId, now = new Date() }) {
  const state = await loadState({ now });
  const by = actingStaffId(state, { accountId, now });
  const out = decideBatch(state, { batchId, decision, by, at: now, ledgerId: newLedgerId(now) });
  await saveLedgerEntry(out.ledgerEntry);
  await saveBatches(out.batches);
  return { ...out, by, byName: staffName(state, by), state };
}
