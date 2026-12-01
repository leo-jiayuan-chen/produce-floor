// Jira events for the configured service project:
//   created  -> read the request, triage it, write the result back to Jira
//   updated  -> a request moved to Done in Jira closes the report here too

import { adfToText, askForInfoComment, decisionComment, JIRA_PRIORITY, triageComment } from './adf.js';
import { intakeReport } from './intake.js';
import {
  addComment, assignIssue, findPanelValue, getIssue, getIssueProperty, setIssueProperty, setPriority, TRIAGE_PROPERTY,
} from './jira.js';
import { actingStaffId, decideReport, reportDecisions } from './ops.js';
import { reportFromRequest } from './parse.js';
import { getConfig, getReport, loadState, newLedgerId, saveLedgerEntry, saveReport } from './storage.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const inProject = (config, issue) =>
  Boolean(config.projectId) && String(issue?.fields?.project?.id ?? '') === String(config.projectId);

export async function onIssueEvent(event) {
  const config = await getConfig();
  if (!inProject(config, event.issue)) return;
  if (event.eventType === 'avi:jira:created:issue') return onCreated(event, config);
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
  if (await getReport(key)) return; // events can arrive twice
  const [issue, panel, state] = await Promise.all([getIssue(key), panelValue(key), loadState()]);
  const summary = issue.fields.summary ?? '';
  const description = adfToText(issue.fields.description).trim();
  const parsed = reportFromRequest({ panel: panel?.value, text: `${summary}\n${description}` }, state);

  if (parsed.missing.length > 0) {
    const asked = await getIssueProperty(key, TRIAGE_PROPERTY);
    if (asked?.status === 'needs_info') return;
    await setIssueProperty(key, TRIAGE_PROPERTY, { status: 'needs_info', missing: parsed.missing, draft: parsed.report });
    await addComment(key, askForInfoComment(parsed.missing), { internal: false });
    console.log(`${key}: asked for ${parsed.missing.join('; ')}`);
    return;
  }

  const note = [summary, description].filter(Boolean).join(' · ').slice(0, 500) || null;
  const report = intakeReport({
    id: key,
    createdAt: issue.fields.created ?? new Date(),
    fields: parsed.report,
    extra: {
      issueKey: key,
      issueId: issue.id,
      source: 'jira',
      parsedFrom: parsed.source,
      note,
      reportedBy: issue.fields.reporter?.accountId ?? null,
    },
  }, state);
  await saveReport(report);

  const accountId = report.assigneeId ? config.staffAccounts?.[report.assigneeId] : null;
  const suggestion = reportDecisions(state, report)[0]?.label ?? 'Check it';
  const jira = {};
  const steps = [
    ['property', () => setIssueProperty(key, TRIAGE_PROPERTY, propertyValue(report, suggestion))],
    ['priority', () => setPriority(key, JIRA_PRIORITY[report.priority])],
    ['assignee', () => (accountId ? assignIssue(key, accountId) : Promise.resolve('skipped'))],
  ];
  const results = await Promise.allSettled(steps.map(([, fn]) => fn()));
  steps.forEach(([name], i) => {
    jira[name] = results[i].status === 'fulfilled' ? 'ok' : results[i].reason?.message ?? 'failed';
  });
  const assignedInJira = Boolean(accountId) && jira.assignee === 'ok';
  try {
    await addComment(key, triageComment(report, { store: state.store, staff: state.staff, suggestion, assignedInJira }));
    jira.comment = 'ok';
  } catch (e) {
    jira.comment = e.message;
  }
  await saveReport({ ...report, jira });
  console.log(`${key}: ${report.type} ${report.priority} via ${parsed.source}; jira ${JSON.stringify(jira)}`);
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

async function onUpdated(event) {
  const statusChange = (event.changelog?.items ?? []).find((i) => i.field === 'status');
  if (!statusChange) return;
  const key = event.issue.key;
  const stored = await getReport(key);
  if (!stored || stored.status === 'done') return;
  const issue = await getIssue(key);
  if (issue.fields.status?.statusCategory?.key !== 'done') return;
  const now = new Date();
  const state = await loadState({ now });
  const by = actingStaffId(state, { accountId: event.atlassianId, now });
  const decision = stored.type === 'gap' ? 'restock' : undefined;
  const out = decideReport(state, { ref: key, decision, by, at: now, ledgerId: newLedgerId(now) });
  if (out.ledgerEntry) await saveLedgerEntry(out.ledgerEntry);
  await saveReport({ ...out.report, closedIn: 'jira' });
  if (out.ledgerEntry) {
    const byName = state.staff.find((s) => s.id === by)?.name ?? by;
    await addComment(key, decisionComment({ label: out.label, byName, via: 'when the request was closed', ledgerEntry: out.ledgerEntry }));
  }
  console.log(`${key}: closed in Jira as ${out.decision}`);
}
