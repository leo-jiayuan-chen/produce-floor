// Jira comment bodies (Atlassian Document Format) and plain-text reading of
// issue descriptions. Pure: no Forge imports.

import { formatNumber, formatQty } from '../domain/catalog.js';
import { formatCents } from '../domain/money.js';
import { nextShiftStart } from '../domain/roster.js';
import { APP_NAME } from './brand.js';
import { storeTimeZone } from '../domain/store.js';
import { formatHHMM, localDayNumber, localParts, WEEKDAY_NAMES } from '../domain/time.js';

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

const HAZARD_WORDS = { wet_floor: 'wet floor', spill: 'spill', broken_crate: 'broken crate' };
const TAG_WORDS = { missing: 'no tag', wrong_price: 'wrong price', wrong_product: 'wrong product' };

/**
 * What was read from a request's own words, e.g.
 * "6 punnets · Strawberries 250 g · Chilled Berries & Cherries · damaged, grade C".
 * @param {any} report
 * @param {{products?: any[], zones?: any[]}} catalog
 */
export function readFromText(report, { products = [], zones = [] }) {
  const product = products.find((p) => p.id === report.productId);
  const name = product?.name ?? report.productId;
  const zone = zones.find((z) => z.id === report.zoneId)?.name ?? report.zoneId;
  if (report.type === 'damaged') {
    const qty = product?.unit === 'each' || !product ? `${formatNumber(report.qty)} each` : formatQty(report.qty, product.unit);
    return [qty, name, zone, `damaged, grade ${report.grade}`].join(' · ');
  }
  if (report.type === 'gap') {
    const facings = report.facingsEmpty ? `, ${report.facingsEmpty} facing${report.facingsEmpty === 1 ? '' : 's'}` : '';
    return [name, zone, `empty shelf${facings}`].join(' · ');
  }
  if (report.type === 'price') return [name, zone, `price tag, ${TAG_WORDS[report.issue] ?? 'wrong'}`].join(' · ');
  return [zone, HAZARD_WORDS[report.kind] ? `hazard, ${HAZARD_WORDS[report.kind]}` : 'hazard'].join(' · ');
}

/**
 * Internal note posted on a new request once it is triaged. A report read
 * from free text (no panel) also says what was understood.
 * @param {any} report stored report
 * @param {{store: any, staff: any[], suggestion: string, assignedInJira: boolean, products?: any[], zones?: any[]}} ctx
 */
export function triageComment(report, { store, staff, suggestion, assignedInJira, products, zones }) {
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
  const fromText = String(report.parsedFrom ?? '').startsWith('text');
  return doc(
    para(strong(`${report.priority} · ${JIRA_PRIORITY[report.priority]}`), text(` · respond by ${clockTime(report.dueAt, store)} (${sla})`)),
    fromText ? para(strong('Read from your text: '), text(readFromText(report, { products, zones }))) : null,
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

/** "10:30", "06:00 tomorrow" or "07:00 on Sun", in the store's time zone. */
function whenText(at, now, store) {
  const tz = storeTimeZone(store);
  const days = localDayNumber(at, tz) - localDayNumber(now, tz);
  const time = clockTime(at, store);
  if (days <= 0) return time;
  if (days === 1) return `${time} tomorrow`;
  return `${time} on ${WEEKDAY_NAMES[localParts(at, tz).weekday]}`;
}

/**
 * Short public reply once a report is triaged: who has it and by when. With
 * nobody on shift it says when the next shift starts; with no roster at all
 * there is nothing useful to say, so null.
 * @param {any} report stored report
 * @param {{store: any, staff: any[], shifts: any[], now: Date|string}} ctx
 */
export function triageReply(report, { store, staff = [], shifts = [], now }) {
  const member = staff.find((s) => s.id === report.assigneeId);
  const hazard = report.type === 'hazard';
  if (member) {
    const first = member.name.split(' ')[0];
    return doc(para(text(hazard
      ? `Thanks. ${first} is on the way; please keep people clear until then.`
      : `Thanks. ${first} has this and will sort it by ${whenText(report.dueAt, now, store)}.`)));
  }
  const next = nextShiftStart({ staff, shifts, now, timeZone: storeTimeZone(store) });
  if (!next) return null;
  const at = whenText(next, now, store);
  return doc(para(text(hazard
    ? `Thanks. Nobody is on shift right now; the next shift starts at ${at}. Please keep people clear until then.`
    : `Thanks. Nobody is on shift right now. The next shift starts at ${at} and will pick this up.`)));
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

/**
 * Internal note when a decision is made in the app or the Jira request is
 * closed. Someone not linked to the roster is not named as a team member:
 * the note says who it was booked to instead.
 */
export function decisionComment({ label, byName, via, ledgerEntry, linked = true }) {
  const parts = [strong(label), text(linked ? ` by ${byName} ${via}` : ` ${via}`)];
  if (ledgerEntry) {
    const money = [];
    if (ledgerEntry.recoveredCents > 0) money.push(`recovered ${formatCents(ledgerEntry.recoveredCents)}`);
    money.push(`${formatCents(ledgerEntry.shrinkCents)} shrink at cost`);
    parts.push(text(`: ${money.join(', ')}`));
  }
  if (!linked) parts.push(text(`. Booked to ${byName}, since whoever chose it is not on the roster.`));
  return doc(para(...parts));
}
