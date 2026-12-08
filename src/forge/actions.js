// Rovo actions (also served over MCP). Each returns compact JSON built from
// the live store; errors come back as { error } so the agent can say so.

import { applyBatchDecision, applyReportDecision } from './decide.js';
import { findReport } from './ops.js';
import { loadState } from './storage.js';
import { handoverView, markdownView, money, refOf, shrinkView, zoneView } from './views.js';

const input = (payload, name) => {
  const v = payload?.[name] ?? payload?.inputs?.[name];
  return typeof v === 'string' ? v.trim() || undefined : v;
};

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
    return shrinkView(await loadState({ now }), { now, period });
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
        by: out.byName,
        recovered: money(out.ledgerEntry.recoveredCents),
        shrink: money(out.ledgerEntry.shrinkCents),
      };
    }
    const out = await applyReportDecision({ ref, decision: normalise(decision), accountId, now, via: 'in Rovo' });
    const r = findReport(out.state, ref) ?? out.report;
    return {
      recorded: true,
      item: refOf(r),
      decision: out.label,
      status: out.report.status,
      by: out.byName,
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
