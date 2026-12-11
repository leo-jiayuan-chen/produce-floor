// Jira events for the configured service project:
//   created   -> read the request, triage it, write the result back to Jira
//   commented -> a request that was missing details is read again with the reply
//   updated   -> a request moved to Done in Jira closes the report here too;
//                reopened in Jira, it opens here again unless stock was booked
//   deleted   -> the report leaves the floor without booking anything

import { adfToText, askForInfoComment, decisionComment, JIRA_PRIORITY, reopenedBookedComment, triageComment, triageReply } from './adf.js';
import { intakeReport } from './intake.js';
import {
  addComment, addLabels, assignIssue, findPanelValue, getComment, getIssue, getIssueProperty, linkDuplicate, setIssueProperty, setPriority, TRIAGE_PROPERTY,
} from './jira.js';
import { actingStaffId, DECISION_LABELS, decideReport, isLinked, reportDecisions } from './ops.js';
import { reportFromRequest } from './parse.js';
import { getBatches, getConfig, getReport, loadState, newLedgerId, saveBatches, saveLedgerEntry, saveReport, withLock } from './storage.js';
import { takeOffShelf } from '../domain/expiry.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toIso = (at) => new Date(at).toISOString();
/** Every change to one stored report, from Jira or the app, goes through this lock. */
const reportLock = (key) => `r:${String(key).toUpperCase()}`;

const inProject = (config, issue) =>
  Boolean(config.projectId) && String(issue?.fields?.project?.id ?? '') === String(config.projectId);

export async function onIssueEvent(event) {
  if (event.eventType === 'avi:jira:deleted:issue') return onDeleted(event);
  // A request the app already tracks follows Jira wherever it is, also after
  // the floor moves to another project: closed there, it leaves the floor.
  // New requests and replies come only from the connected project.
  if (event.eventType === 'avi:jira:updated:issue') return onUpdated(event);
  const config = await getConfig();
  if (!inProject(config, event.issue)) return;
  if (event.eventType === 'avi:jira:created:issue') return onCreated(event, config);
  if (event.eventType === 'avi:jira:commented:issue') return onCommented(event, config);
  if (event.eventType === 'avi:jira:updated:issue') return onUpdated(event);
}

/** Panel value, waiting briefly in case Jira writes it just after the issue. */
async function panelValue(key) {
  for (let i = 0; i < 3; i++) {
    const found = await findPanelValue(key);
    if (found) return found;
    if (i < 2) await sleep(1500);
  }
  return null;
}

async function onCreated(event, config) {
  const key = event.issue.key;
  // Events can arrive twice; a retry after a timeout still finishes the Jira side.
  await withLock(`t:${key}`, async () => {
    const existing = await getReport(key);
    if (existing?.jira) return;
    if (existing) {
      await writeTriage(key, existing, await loadState(), config);
      return;
    }
    // Already asked for details: the replies are being gathered, and starting
    // over would ask again and forget them.
    if ((await getIssueProperty(key, TRIAGE_PROPERTY))?.status === 'needs_info') return;
    await triageIssue(key, config, { panel: await panelValue(key) });
  });
}

/**
 * Triage a request straight away (raised from Rovo) instead of waiting for the
 * created event; the event, when it comes, finds it done. Returns the report.
 */
export async function triageNow(key) {
  const config = await getConfig();
  await withLock(`t:${key}`, async () => {
    const existing = await getReport(key);
    if (existing?.jira) return;
    if (existing) await writeTriage(key, existing, await loadState(), config);
    else await triageIssue(key, config, { panel: null });
  });
  return getReport(key);
}

/** A reply on a request the app asked about: read it again with everything said so far. */
async function onCommented(event, config) {
  const key = event.issue.key;
  if (await getReport(key)) return;
  // Two quick replies each add to what was said so far, so read it inside the lock.
  await withLock(`t:${key}`, async () => {
    if (await getReport(key)) return;
    const asked = await getIssueProperty(key, TRIAGE_PROPERTY);
    if (asked?.status !== 'needs_info') return;
    let reply = '';
    if (event.comment?.id) {
      try {
        reply = adfToText((await getComment(key, event.comment.id))?.body).trim();
      } catch (e) {
        console.warn(`${key}: could not read the reply: ${e.message}`);
      }
    }
    const replies = [...(asked.replies ?? []), reply].filter(Boolean).slice(-5);
    const found = await findPanelValue(key);
    await triageIssue(key, config, { panel: found, replies, asked });
  });
}

async function triageIssue(key, config, { panel, replies = [], asked = null }) {
  const [issue, state] = await Promise.all([getIssue(key), loadState()]);
  const summary = issue.fields.summary ?? '';
  const description = adfToText(issue.fields.description).trim();
  const text = [summary, description, ...replies].join('\n');
  const parsed = reportFromRequest({ panel: panel?.value, text }, state);

  if (parsed.missing.length > 0) {
    const before = asked ?? await getIssueProperty(key, TRIAGE_PROPERTY);
    const same = before?.status === 'needs_info' && JSON.stringify(before.missing) === JSON.stringify(parsed.missing);
    await setIssueProperty(key, TRIAGE_PROPERTY, { status: 'needs_info', missing: parsed.missing, draft: parsed.report, replies });
    // Ask once per set of missing details, not on every comment.
    if (!same) {
      await addComment(key, askForInfoComment(parsed.missing), { internal: false });
      console.log(`${key}: asked for ${parsed.missing.join('; ')}`);
    }
    return;
  }

  const note = [summary, description].filter(Boolean).join(' · ').slice(0, 500) || null;
  // One request at a time from reading the floor to saving the report, so two
  // people reporting the same gap a second apart see each other.
  const { report, fresh } = await withLock('intake', async () => {
    const latest = await loadState();
    const made = intakeReport({
      id: key,
      createdAt: issue.fields.created ?? new Date(),
      // Completed by a reply: the clock and the assignee go by now, not by when the request was raised.
      triageAt: replies.length ? new Date() : undefined,
      // Events can come out of order: a request raised a second later may be in already.
      knownAt: new Date(),
      fields: parsed.report,
      extra: {
        issueKey: key,
        issueId: issue.id,
        source: 'jira',
        parsedFrom: replies.length ? `${parsed.source}+reply` : parsed.source,
        note,
        reportedBy: issue.fields.reporter?.accountId ?? null,
      },
    }, latest);
    await saveReport(made);
    return { report: made, fresh: latest };
  }, { waitMs: 15000 });
  if (report.type === 'damaged' && !report.duplicateOf) await takeDamagedStock(key, report, fresh);
  await writeTriage(key, report, fresh, config);
}

/**
 * Damaged stock is off the shelf, so it leaves what is on sale (as in the demo
 * history) and is not marked down or written off again with its batch. A
 * repeat report is the same stock and takes nothing. If this fails the report
 * still stands; only the markdown list may show that stock a while longer.
 */
async function takeDamagedStock(key, report, state) {
  const product = state.products.find((p) => p.id === report.productId);
  if (!product || !(report.qty > 0)) return;
  try {
    await withLock('batches', async () => {
      const batches = await getBatches();
      await saveBatches(takeOffShelf({ batches, product, qty: report.qty, now: new Date(), store: state.store }));
    });
  } catch (e) {
    console.warn(`${key}: damaged stock not taken off the markdown list: ${e.message}`);
  }
}

/** Labels for a triaged request: type, zone and product, such as pf-damaged, pf-zone-berries, pf-strawberry. */
export function triageLabels(report) {
  const slug = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return [
    report.type ? `pf-${slug(report.type)}` : '',
    report.zoneId ? `pf-zone-${slug(String(report.zoneId).replace(/^z-/, ''))}` : '',
    report.productId ? `pf-${slug(report.productId)}` : '',
  ].filter((l) => l && !l.endsWith('-'));
}

/**
 * Priority, assignee, labels, triage property and the internal note, each on
 * its own; then the duplicate link and the public reply. A failure in any of
 * them is recorded on the report and the rest carry on.
 */
async function writeTriage(key, report, state, config) {
  const accountId = report.assigneeId ? config.staffAccounts?.[report.assigneeId] : null;
  const suggestion = reportDecisions(state, report)[0]?.label ?? 'Check it';
  const jira = {};
  const steps = [
    ['property', () => setIssueProperty(key, TRIAGE_PROPERTY, propertyValue(report, suggestion))],
    ['priority', () => setPriority(key, JIRA_PRIORITY[report.priority])],
    ['assignee', () => (accountId ? assignIssue(key, accountId) : Promise.resolve('skipped'))],
    // One try: a project whose issue type has no Labels field refuses them, and triage goes on without.
    ['labels', () => addLabels(key, triageLabels(report))],
  ];
  const results = await Promise.allSettled(steps.map(([, fn]) => fn()));
  steps.forEach(([name], i) => {
    jira[name] = results[i].status === 'fulfilled' ? 'ok' : results[i].reason?.message ?? 'failed';
  });
  const assignedInJira = Boolean(accountId) && jira.assignee === 'ok';
  try {
    await addComment(key, triageComment(report, {
      store: state.store, staff: state.staff, suggestion, assignedInJira, products: state.products, zones: state.zones,
    }));
    jira.comment = 'ok';
  } catch (e) {
    jira.comment = e.message;
  }
  Object.assign(jira, await followUp(key, report, state));
  // The request may have been closed or deleted while Jira was being written: keep that.
  await withLock(reportLock(key), async () => {
    const current = (await getReport(key)) ?? report;
    await saveReport({ ...current, jira });
  });
  console.log(`${key}: ${report.type} ${report.priority} via ${report.parsedFrom}; jira ${JSON.stringify(jira)}`);
}

/**
 * The duplicate link (when the original is a Jira request too) and the public
 * reply to the reporter. Both go out at most once: the report is marked
 * first, so a run that starts again after a timeout does not send them twice.
 */
async function followUp(key, report, state) {
  const original = report.duplicateOf ? state.reports.find((r) => r.id === report.duplicateOf) : null;
  const linkTo = original?.issueKey ?? null;
  const out = {};
  if (report.followUpAt) {
    if (linkTo) out.link = 'tried before';
    out.reply = 'tried before';
    return out;
  }
  let marked;
  try {
    marked = await withLock(reportLock(key), async () => {
      const current = await getReport(key);
      if (!current || current.followUpAt) return false;
      await saveReport({ ...current, followUpAt: new Date().toISOString() });
      return true;
    });
  } catch (e) {
    marked = false;
    console.warn(`${key}: no link or reply: ${e.message}`);
  }
  if (!marked) {
    out.reply = 'skipped';
    return out;
  }
  if (linkTo) {
    try {
      await linkDuplicate(key, linkTo);
      out.link = 'ok';
    } catch (e) {
      out.link = e.message;
    }
  }
  const reply = triageReply(report, { store: state.store, staff: state.staff, shifts: state.shifts, now: new Date() });
  if (!reply) {
    out.reply = 'none';
    return out;
  }
  try {
    await addComment(key, reply, { internal: false });
    out.reply = 'ok';
  } catch (e) {
    out.reply = e.message;
  }
  return out;
}

function propertyValue(report, suggestion) {
  return {
    status: 'triaged',
    type: report.type,
    zoneId: report.zoneId,
    productId: report.productId ?? null,
    priority: report.priority,
    slaMinutes: report.slaMinutes,
    dueAt: report.dueAt,
    assigneeId: report.assigneeId,
    suggestion,
    recommendation: report.recommendation,
    atRiskCents: report.atRiskCents,
    atRiskKind: report.atRiskKind,
    duplicateOf: report.duplicateOf,
    reasons: report.reasons,
  };
}

/** Closed without the work being done: cancelled, declined, won't do, duplicate. */
export function closedWithoutWork(fields) {
  const words = `${fields?.resolution?.name ?? ''} ${fields?.status?.name ?? ''}`.toLowerCase();
  return /\b(cancel+ed|cancel|declined|won'?t do|duplicate|rejected)\b/.test(words);
}

async function onUpdated(event) {
  const statusChange = (event.changelog?.items ?? []).find((i) => i.field === 'status');
  if (!statusChange) return;
  const key = event.issue.key;
  if (!(await getReport(key))) return;
  const now = new Date();
  await withLock(reportLock(key), async () => {
    // Read the request and the report inside the lock: a close and a reopen a second apart arrive in order.
    const issue = await getIssue(key);
    const closedInJira = issue.fields.status?.statusCategory?.key === 'done';
    const stored = await getReport(key);
    if (!stored) return;
    if (stored.status === 'done') {
      if (!closedInJira) await reopen(key, stored, now);
      return;
    }
    if (!closedInJira) return;
    const state = await loadState({ now });
    const current = state.reports.find((r) => r.id === key);
    if (!current || current.status === 'done') return;
    const by = actingStaffId(state, { accountId: event.atlassianId, now });
    if (closedWithoutWork(issue.fields)) {
      // Nothing was dumped or restocked, so nothing is booked.
      await saveReport({
        ...current, status: 'done', resolvedAt: now.toISOString(), resolvedBy: by, resolution: 'cancelled', decision: 'cancelled', closedIn: 'jira',
      });
      console.log(`${key}: closed in Jira without the work (${issue.fields.resolution?.name ?? issue.fields.status?.name})`);
      return;
    }
    const decision = current.type === 'gap' ? 'restock' : undefined;
    const out = decideReport(state, { ref: key, decision, by, at: now, ledgerId: newLedgerId(now) });
    if (out.ledgerEntry) await saveLedgerEntry(out.ledgerEntry);
    await saveReport({ ...out.report, closedIn: 'jira' });
    if (out.ledgerEntry) {
      const byName = state.staff.find((s) => s.id === by)?.name ?? by;
      await addComment(key, decisionComment({ label: out.label, byName, linked: isLinked(state, event.atlassianId), via: 'when the request was closed', ledgerEntry: out.ledgerEntry }));
    }
    console.log(`${key}: closed in Jira as ${out.decision}`);
  });
}

/** Open again: the request was reopened in Jira after it was closed. */
export function reopenedReport(stored, now) {
  // Booked stock stays booked (reopening does not undo a dump), and a deleted request stays gone.
  if (stored.ledgerId || stored.resolution === 'deleted') return null;
  const { resolvedAt, resolvedBy, resolution, decision, closedIn, ...rest } = stored;
  const at = toIso(now);
  // The time it spent closed is not lost sales, and the clock starts again from now.
  const closedSpans = resolvedAt ? [...(stored.closedSpans ?? []), { from: resolvedAt, to: at }] : stored.closedSpans;
  const dueAt = stored.slaMinutes ? new Date(Date.parse(at) + stored.slaMinutes * 60_000).toISOString() : stored.dueAt;
  return { ...rest, status: 'open', reopenedAt: at, dueAt, ...(closedSpans ? { closedSpans } : {}) };
}

/** Called inside the report lock. */
async function reopen(key, current, now) {
  const next = reopenedReport(current, now);
  if (!next) {
    console.log(`${key}: reopened in Jira; ${current.ledgerId ? 'its stock is already booked, so it stays closed here' : 'it was deleted'}`);
    // Say so on the request, so nobody waits on the floor for it.
    if (current.ledgerId) await addComment(key, reopenedBookedComment(DECISION_LABELS[current.decision] ?? null)).catch((e) => console.warn(`${key}: ${e.message}`));
    return;
  }
  await saveReport(next);
  console.log(`${key}: reopened in Jira, open on the floor again`);
}

/** A deleted request leaves the floor; nothing is booked for it. */
async function onDeleted(event) {
  const key = event.issue?.key;
  if (!key) return;
  await withLock(reportLock(key), async () => {
    const stored = await getReport(key);
    if (!stored || stored.status === 'done') return;
    // The request is gone, so is what was written on it.
    await saveReport({ ...stored, note: null, status: 'done', resolvedAt: new Date().toISOString(), resolution: 'deleted', decision: 'deleted', closedIn: 'deleted' });
    console.log(`${key}: deleted in Jira`);
  });
}
