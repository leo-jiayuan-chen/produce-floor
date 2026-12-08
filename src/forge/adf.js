// Jira comment bodies (Atlassian Document Format) and plain-text reading of
// issue descriptions. Pure: no Forge imports.

import { formatCents } from '../domain/money.js';
import { APP_NAME } from './brand.js';
import { storeTimeZone } from '../domain/store.js';
import { formatHHMM, localParts } from '../domain/time.js';

const text = (t, marks) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });
const strong = (t) => text(t, [{ type: 'strong' }]);
const para = (...content) => ({ type: 'paragraph', content: content.filter(Boolean) });
const bullets = (lines) => ({
  type: 'bulletList',
  content: lines.map((l) => ({ type: 'listItem', content: [para(text(l))] })),
});
const doc = (...content) => ({ type: 'doc', version: 1, content: content.filter(Boolean) });

/** Plain text of an ADF document (or a string), paragraphs on new lines. */
export function adfToText(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(adfToText).join('');
  const block = ['paragraph', 'heading', 'blockquote', 'codeBlock'].includes(node.type);
  return block ? `${inner}\n` : inner;
}

/** "14:45" in the store's time zone. */
export function clockTime(value, store) {
  return formatHHMM(localParts(value, storeTimeZone(store)).minutes);
}

export const JIRA_PRIORITY = Object.freeze({ P1: 'Highest', P2: 'High', P3: 'Medium', P4: 'Low' });

/**
 * Internal note posted on a new request once it is triaged.
 * @param {any} report stored report
 * @param {{store: any, staff: any[], suggestion: string, assignedInJira: boolean}} ctx
 */
export function triageComment(report, { store, staff, suggestion, assignedInJira }) {
  const member = staff.find((s) => s.id === report.assigneeId);
  const sla = report.slaMinutes >= 120 ? `${Math.round(report.slaMinutes / 60)} h` : `${report.slaMinutes} min`;
  const money = report.atRiskCents > 0
    ? para(strong(report.atRiskKind === 'lost_sales' ? 'Lost sales if left: ' : 'At risk: '),
      text(report.atRiskKind === 'lost_sales' ? `~${formatCents(report.atRiskCents)}` : `${formatCents(report.atRiskCents)} at cost`))
    : null;
  let who;
  if (!member) who = para(strong('Assignee: '), text('nobody on shift yet, picked up by the opening shift'));
  else if (assignedInJira) who = para(strong('Assignee: '), text(member.name));
  else who = para(strong('On it: '), text(`${member.name} (no Jira account linked in ${APP_NAME})`));
  return doc(
    para(strong(`${report.priority} · ${JIRA_PRIORITY[report.priority]}`), text(` · respond by ${clockTime(report.dueAt, store)} (${sla})`)),
    para(strong('Do: '), text(suggestion)),
    money,
    who,
    report.duplicateOf
      ? para(strong('Possible duplicate of '), text(report.duplicateOf), report.atRiskCents > 0 ? text(': the money at risk is counted there, not again here') : null)
      : null,
    para(strong('Why')),
    bullets(report.reasons),
  );
}

/** Public reply asking the reporter for what is missing. */
export function askForInfoComment(missing) {
  return doc(
    para(text('Thanks for the report. To get someone onto it we still need:')),
    bullets(missing.map((m) => m.charAt(0).toUpperCase() + m.slice(1))),
    para(text(`Reply here, or raise it again with the ${APP_NAME} fields filled in.`)),
  );
}

/** Internal note: the request was reopened, but its stock was already booked. */
export function reopenedBookedComment(label) {
  return doc(
    para(
      text(`Reopened, but ${APP_NAME} already booked this stock`),
      label ? text(' (') : null,
      label ? strong(label) : null,
      label ? text(')') : null,
      text('. That booking stays, and the report stays closed on the floor map. If more stock is affected, raise a new request.'),
    ),
  );
}

/** Internal note when a decision is made in the app or the Jira request is closed. */
export function decisionComment({ label, byName, via, ledgerEntry }) {
  const parts = [strong(label), text(` by ${byName} ${via}`)];
  if (ledgerEntry) {
    const money = [];
    if (ledgerEntry.recoveredCents > 0) money.push(`recovered ${formatCents(ledgerEntry.recoveredCents)}`);
    money.push(`${formatCents(ledgerEntry.shrinkCents)} shrink at cost`);
    parts.push(text(`: ${money.join(', ')}`));
  }
  return doc(para(...parts));
}
