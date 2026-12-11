// Rovo actions (also served over MCP). Each returns compact JSON built from
// the live store; errors come back as { error } so the agent can say so.

import { clockTime, JIRA_PRIORITY } from './adf.js';
import { applyBatchDecision, applyReportDecision } from './decide.js';
import { createRequest, JiraError, serviceDeskIdOf } from './jira.js';
import { findReport, reportDecisions } from './ops.js';
import { reportFromText } from './parse.js';
import { floorRequestType } from './requesttype.js';
import { loadState, setConfig } from './storage.js';
import { triageNow } from './trigger.js';
import { describeReport, handoverView, heldBack, markdownView, money, refOf, shrinkView, weekShrinkView, zoneView } from './views.js';

const input = (payload, name) => {
  const v = payload?.[name] ?? payload?.inputs?.[name];
  return typeof v === 'string' ? v.trim() || undefined : v;
};

const yes = (v) => v === true || /^(true|yes|y|1)$/i.test(String(v ?? ''));

const accountOf = (payload, context) =>
  context?.principal?.accountId ?? payload?.context?.principal?.accountId ?? payload?.context?.accountId ?? payload?.accountId;

async function run(name, payload, fn) {
  try {
    return await fn();
  } catch (e) {
    console.warn(`${name} failed: ${e.message}`);
    return { error: e.message };
  }
}

export async function markdownAction(payload) {
  return run('markdown', payload, async () => {
    const now = new Date();
    return markdownView(await loadState({ now }), { now, zone: input(payload, 'zone') });
  });
}

export async function shrinkAction(payload) {
  return run('shrink', payload, async () => {
    const now = new Date();
    const raw = (input(payload, 'period') ?? 'this_week').toLowerCase().trim().replace(/[\s-]+/g, '_');
    const PERIODS = { today: 'day', day: 'day', this_week: 'week', week: 'week', last_week: 'last_week', previous_week: 'last_week' };
    const period = PERIODS[raw];
    if (!period) return { error: `Period must be today, this_week or last_week (got "${raw}")` };
    const state = await loadState({ now });
    // As on the floor page: early on a Monday, last week with a note.
    return period === 'week' ? weekShrinkView(state, { now }) : shrinkView(state, { now, period });
  });
}

export async function handoverAction(payload) {
  return run('handover', payload, async () => {
    const now = new Date();
    return handoverView(await loadState({ now }), { now });
  });
}

export async function zoneAction(payload) {
  return run('zone', payload, async () => {
    const now = new Date();
    return zoneView(await loadState({ now }), { now, zone: input(payload, 'zone') });
  });
}

export async function recordDecisionAction(payload, context) {
  return run('record', payload, async () => {
    const ref = input(payload, 'ref');
    const decision = input(payload, 'decision')?.toLowerCase().replace(/[\s-]+/g, '_');
    if (!ref) return { error: 'Which item? Give the ticket or report number (like PF-12 or R-0652), or the batch id from the markdown list.' };
    const accountId = accountOf(payload, context);
    const now = new Date();
    if (/^B-/i.test(ref)) {
      const out = await applyBatchDecision({ batchId: ref, decision: normalise(decision), accountId, now });
      return {
        recorded: true,
        item: `${out.item.productName} (${out.item.batchId})`,
        decision: out.label,
        by: byText(out),
        recovered: money(out.ledgerEntry.recoveredCents),
        shrink: money(out.ledgerEntry.shrinkCents),
      };
    }
    // Booking stock on a suspected repeat would count it twice: ask first.
    const chosen = normalise(decision);
    if (chosen && chosen !== 'duplicate' && !yes(input(payload, 'separate'))) {
      const state = await loadState({ now });
      const target = findReport(state, ref);
      if (target?.type === 'damaged' && heldBack(state, target)) {
        const original = refOf(state.reports.find((x) => x.id === target.duplicateOf));
        return {
          recorded: false,
          item: refOf(target),
          possibleDuplicateOf: original,
          ask: `${refOf(target)} looks like the same stock as ${original}, which is still open. Close it as a duplicate, or confirm it is separate stock.`,
        };
      }
    }
    const out = await applyReportDecision({ ref, decision: chosen, accountId, now, via: 'in Rovo' });
    const r = findReport(out.state, ref) ?? out.report;
    return {
      recorded: true,
      item: refOf(r),
      decision: out.label,
      status: out.report.status,
      by: byText(out),
      ...(out.ledgerEntry
        ? {
          recovered: money(out.ledgerEntry.recoveredCents),
          shrink: money(out.ledgerEntry.shrinkCents),
        }
        : {}),
      ...(out.report.expectedDeliveryAt ? { waitingUntil: out.report.expectedDeliveryAt } : {}),
      jira: out.sync ? (out.sync.error ? `not updated: ${out.sync.error}` : `comment added${out.sync.closedAs ? `, moved to ${out.sync.closedAs}` : ''}`) : null,
    };
  });
}

/** Who it was booked to; someone not on the roster is told it went to another name. */
const byText = (out) => (out.linked === false ? `${out.byName} (you are not on the roster, so it is booked to them)` : out.byName);

/** Accept the labels people say as well as the keys. */
function normalise(decision) {
  if (!decision) return undefined;
  const map = {
    '30%_off': 'markdown30', '30_off': 'markdown30', markdown_30: 'markdown30', '30%': 'markdown30',
    '50%_off': 'markdown50', '50_off': 'markdown50', markdown_50: 'markdown50', '50%': 'markdown50',
    bag: 'value_bag', value: 'value_bag', juice: 'juicing', juicing_bag: 'juicing', bin: 'dump', binned: 'dump', dumped: 'dump',
    restocked: 'restock', refilled: 'restock', out_of_stock: 'out_until_delivery', waiting: 'out_until_delivery', wait: 'out_until_delivery',
    fixed: 'done', mopped: 'done', reprinted: 'done', mop: 'done', reprint: 'done',
  };
  return map[decision] ?? decision;
}

/** What someone said, read as a floor report, with what is still needed and the zones to pick from. */
function readWhat(state, what) {
  const { report, missing, note } = reportFromText(what, state);
  return {
    report,
    missing,
    reply: {
      understood: understood(state, report),
      stillNeeded: missing,
      ...(missing.includes('which zone') ? { zones: state.zones.map((z) => z.name) } : {}),
      ...(note ? { note } : {}),
    },
  };
}

/**
 * Read a floor report without raising anything: what was understood and what
 * is still needed. Read-only, so Rovo asks for no confirmation; the agent
 * calls it first and raises the report only once nothing is missing.
 */
export async function checkReportAction(payload) {
  return run('check', payload, async () => {
    const what = input(payload, 'what');
    if (!what) return { error: 'What happened? Say the product or spot, what is wrong and how much.' };
    const read = readWhat(await loadState({ now: new Date() }), what);
    return { complete: read.missing.length === 0, ...read.reply };
  });
}

/**
 * Raise a floor report from chat: read what the person said, ask for what is
 * missing, otherwise raise it on the connected portal as them and triage it
 * straight away, so the answer can say what happens next.
 */
export async function reportIssueAction(payload) {
  return run('report', payload, async () => {
    const what = input(payload, 'what');
    if (!what) return { error: 'What happened? Say the product or spot, what is wrong and how much.' };
    const state = await loadState({ now: new Date() });
    const read = readWhat(state, what);
    if (read.missing.length > 0) return { raised: false, ...read.reply };
    const config = state.config ?? {};
    if (!config.projectId) return { error: 'No service project is connected yet. Open the Produce Floor page in Jira and connect one first.' };
    const serviceDeskId = config.serviceDeskId ?? (await serviceDeskIdOf(config.projectId));
    if (!serviceDeskId) return { error: 'The connected project has no customer portal: it may still be setting up, or it was deleted. Try again in a minute, or connect a project again on the Produce Floor page in Jira.' };
    // Set-up keeps a request type that needs only a summary. A project
    // connected before that looks for one now, without adding any.
    let { requestTypeId, requestTypeFields: fields } = config;
    if (!requestTypeId) {
      const type = await floorRequestType(serviceDeskId, { as: 'user', create: false });
      if (!type.id) return { error: `${type.note} Or open Produce Floor in Jira and connect the project again so set-up can add it.` };
      ({ id: requestTypeId, fields } = type);
      await setConfig({ requestTypeId, requestTypeFields: fields ?? null });
    }
    // Jira refuses a summary with a line break in it; the agent may send one.
    const line = what.replace(/\s+/g, ' ').trim();
    const summary = line.length > 200 ? `${line.slice(0, 197)}...` : line;
    // A type without a description field refuses one.
    const description = Array.isArray(fields) && !fields.includes('description') ? undefined : what;
    let created;
    try {
      created = await createRequest({ serviceDeskId, requestTypeId, summary, description });
    } catch (e) {
      // The kept request type may have been deleted or changed since set-up:
      // look again once, and raise it with the one found if that differs.
      if (!(e instanceof JiraError) || ![400, 404].includes(e.status)) throw e;
      const type = await floorRequestType(serviceDeskId, { as: 'user', create: false });
      if (type.id === requestTypeId) throw e;
      if (!type.id) {
        await setConfig({ requestTypeId: null, requestTypeFields: null });
        throw new Error(`${e.message} The request type Produce Floor raises reports with may have been changed or removed. Open Produce Floor in Jira and connect the project again so set-up can check it.`);
      }
      await setConfig({ requestTypeId: type.id, requestTypeFields: type.fields ?? null });
      const desc = Array.isArray(type.fields) && !type.fields.includes('description') ? undefined : what;
      created = await createRequest({ serviceDeskId, requestTypeId: type.id, summary, description: desc });
    }
    const key = created.issueKey;
    const r = await triageNow(key);
    if (!r) return { raised: true, ticket: key, triage: 'Raised; it is triaged within a few seconds.' };
    const after = await loadState({ now: new Date() });
    const assignee = r.assigneeId ? after.staff.find((s) => s.id === r.assigneeId)?.name ?? r.assigneeId : null;
    const linked = Boolean(r.assigneeId && after.config?.staffAccounts?.[r.assigneeId]);
    // The roster names who has it; Jira can only show them once their account is linked.
    let jiraAssignee = null;
    if (assignee && !linked) jiraAssignee = `none (no Jira account is linked for ${assignee} yet)`;
    else if (assignee && r.jira?.assignee !== 'ok') jiraAssignee = 'none (Jira did not take the assignment)';
    return {
      raised: true,
      ticket: key,
      report: describeReport(after, r),
      zone: after.zones.find((z) => z.id === r.zoneId)?.name ?? null,
      priority: `${r.priority} (${JIRA_PRIORITY[r.priority]} in Jira)`,
      assignee: assignee ?? 'nobody on shift; it waits for the next shift',
      ...(jiraAssignee ? { jiraAssignee } : {}),
      dueBy: clockTime(r.dueAt, after.store),
      atRisk: money(r.atRiskCents ?? 0),
      suggestedAction: reportDecisions(after, r)[0]?.label ?? null,
      possibleDuplicateOf: r.duplicateOf ? refOf(after.reports.find((x) => x.id === r.duplicateOf) ?? { id: r.duplicateOf }) : null,
      ...(read.reply.note ? { note: read.reply.note } : {}),
    };
  });
}

/** What the parser got so far, in words, so the agent can confirm it while asking. */
function understood(state, report) {
  const parts = [];
  if (report.type) parts.push(report.type);
  if (report.productId) parts.push(state.products.find((p) => p.id === report.productId)?.name ?? report.productId);
  if (report.zoneId) parts.push(`in ${state.zones.find((z) => z.id === report.zoneId)?.name ?? report.zoneId}`);
  if (report.qty) parts.push(`qty ${report.qty}`);
  if (report.grade) parts.push(`grade ${report.grade}`);
  return parts.join(', ') || null;
}
