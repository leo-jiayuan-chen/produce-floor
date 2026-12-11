// A new floor report, triaged against the current state and shaped the way
// storage keeps it. Shared by the demo samples and the Jira trigger.

import { isUnresolved, triage } from '../domain/triage.js';
import { toIso } from '../domain/time.js';

const projectOf = (issueKey) => (issueKey ? String(issueKey).split('-')[0].toUpperCase() : null);

/**
 * @param {{id: string, createdAt: string|Date, fields: object, extra?: object, triageAt?: string|Date, knownAt?: string|Date}} input
 *   triageAt: when it is triaged, if later than createdAt (details that came in a reply hours later).
 *   The SLA and the assignee go by that time; lost sales still count from createdAt.
 *   knownAt: when the open reports were read. One raised just after this
 *   request but triaged first can be its original.
 * @param {{store: any, zones: any[], products: any[], staff: any[], shifts: any[], batches: any[], reports: any[]}} state
 * @param {any[]} [alsoOpen] reports triaged in the same batch, not yet in state
 */
export function intakeReport({ id, createdAt, fields, extra = {}, triageAt, knownAt }, state, alsoOpen = []) {
  const at = toIso(createdAt);
  const input = { id, ...fields, createdAt: at };
  // A request is not a repeat of one in another Jira project (the floor was
  // moved to a new project): nothing would ever book it.
  const project = projectOf(extra.issueKey);
  const sameProject = (r) => !project || !r.issueKey || projectOf(r.issueKey) === project;
  const openReports = [...state.reports.filter((r) => r.id !== id && isUnresolved(r) && sameProject(r)), ...alsoOpen];
  const result = triage(input, { ...state, openReports, now: triageAt ? toIso(triageAt) : at, ...(knownAt ? { knownAt: toIso(knownAt) } : {}) });
  return {
    ...input,
    note: null,
    source: 'demo',
    reportedBy: null,
    ...extra,
    priority: result.priority,
    slaMinutes: result.slaMinutes,
    dueAt: result.dueAt,
    assigneeId: result.assignee ? result.assignee.staffId : null,
    duplicateOf: result.duplicateOf,
    relatedIds: result.relatedIds,
    atRiskCents: result.atRiskCents,
    atRiskKind: result.atRiskKind,
    recommendation: result.recommendation,
    reasons: result.reasons,
    status: 'open',
  };
}
