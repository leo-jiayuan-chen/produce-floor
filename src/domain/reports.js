/**
 * Day and week shrink reports, and the shift handover summary. Plain data;
 * rendering comes later.
 *
 * Shrink is stock written down at cost (cost minus expected recovery) and
 * comes from the ledger. Gap lost sales are sales missed while a shelf was
 * empty; they are reported next to shrink under their own reason but kept in
 * a separate total, because no stock was lost.
 */

import { getProduct, qtyToKg } from './catalog.js';
import { compare, roundCents } from './money.js';
import { onShift, shiftStartedAt } from './roster.js';
import { storeTimeZone, tradingMinutesBetween } from './store.js';
import {
  dateKeyFromDayNumber,
  dayNumber,
  localDayNumber,
  localParts,
  localToUtc,
  minutesBetween,
  toDate,
  weekdayOfDayNumber,
} from './time.js';
import { isOpen, isOverdue, PRIORITIES } from './triage.js';
import { zoneName } from './zones.js';

/**
 * @typedef {import('./catalog.js').Product} Product
 * @typedef {import('./zones.js').Zone} Zone
 * @typedef {import('./store.js').Store} Store
 * @typedef {import('./disposition.js').LedgerEntry} LedgerEntry
 * @typedef {import('./roster.js').StaffMember} StaffMember
 * @typedef {import('./roster.js').Shift} Shift
 */

export const SHRINK_REASONS = Object.freeze([
  'damaged_A',
  'damaged_B',
  'damaged_C',
  'near_expiry',
  'slow_seller',
  'expired',
  'gap_lost_sales',
]);

/**
 * Local calendar range of a day or a week (weeks start on Monday).
 * offset 0 is the period containing `now`, -1 the one before, and so on.
 * @param {'day'|'week'} period
 * @param {Date|string|number} now
 * @param {Partial<Store>} store
 * @param {number} [offset]
 */
export function periodRange(period, now, store, offset = 0) {
  if (period !== 'day' && period !== 'week') throw new RangeError(`period must be day or week, got ${period}`);
  const tz = storeTimeZone(store);
  const today = localDayNumber(now, tz);
  let startDay;
  let length;
  if (period === 'day') {
    startDay = today + offset;
    length = 1;
  } else {
    const monday = today - ((weekdayOfDayNumber(today) + 6) % 7);
    startDay = monday + 7 * offset;
    length = 7;
  }
  const startKey = dateKeyFromDayNumber(startDay);
  const endKey = dateKeyFromDayNumber(startDay + length);
  return {
    period,
    offset,
    startKey,
    endKey,
    start: localToUtc(startKey, 0, tz).toISOString(),
    end: localToUtc(endKey, 0, tz).toISOString(),
    label: period === 'day' ? startKey : `week of ${startKey}`,
  };
}

/**
 * Lost sales of a gap report inside [from, to): units per hour x price x
 * trading hours the shelf was empty. Duplicates lose nothing (the original
 * already counts). A gap still open or waiting is counted up to `now`: a
 * delivery that came short or late leaves the shelf empty, so the loss runs
 * until someone closes the request (the floor page asks once the delivery
 * time has passed).
 * @param {any} report
 * @param {Product} product
 * @param {{from?: Date|string|number, to?: Date|string|number, now: Date|string|number, store: Partial<Store>}} args
 */
export function gapLostSalesCents(report, product, { from, to, now, store }) {
  // A duplicate, or a request closed as not needed (cancelled, deleted), lost nothing of its own.
  if (report.type !== 'gap' || report.duplicateOf || report.resolution === 'cancelled' || report.resolution === 'deleted') return 0;
  const nowMs = toDate(now).getTime();
  const created = toDate(report.createdAt).getTime();
  const ended = report.resolvedAt ? toDate(report.resolvedAt).getTime() : nowMs;
  const a = Math.max(created, from === undefined ? created : toDate(from).getTime());
  const b = Math.min(ended, nowMs, to === undefined ? ended : toDate(to).getTime());
  if (b <= a) return 0;
  let minutes = tradingMinutesBetween(a, b, store);
  // A request closed for a while and then reopened lost nothing while it was closed.
  for (const span of report.closedSpans ?? []) {
    const s = Math.max(a, toDate(span.from).getTime());
    const e = Math.min(b, toDate(span.to).getTime());
    if (e > s) minutes -= tradingMinutesBetween(s, e, store);
  }
  return roundCents((product.hourlyUnits * product.sellCents * minutes) / 60);
}

function emptyRow() {
  return { shrinkCents: 0, recoveredCents: 0, costCents: 0, lostSalesCents: 0, kg: 0, count: 0, gapCount: 0 };
}

/** @param {ReturnType<typeof emptyRow>} row */
function tidy(row) {
  return { ...row, kg: Math.round(row.kg * 10) / 10 };
}

/**
 * @param {{ledger: LedgerEntry[], reports: any[], products: Product[], store: Partial<Store>, now: Date|string|number, range: ReturnType<typeof periodRange>}} args
 */
function aggregate({ ledger, reports, products, store, now, range }) {
  const start = toDate(range.start).getTime();
  const end = toDate(range.end).getTime();
  const nowMs = toDate(now).getTime();
  const totals = emptyRow();
  /** @type {Map<string, ReturnType<typeof emptyRow>>} */
  const byZone = new Map();
  /** @type {Map<string, ReturnType<typeof emptyRow>>} */
  const byReason = new Map(SHRINK_REASONS.map((r) => [r, emptyRow()]));
  /** @type {Map<string, ReturnType<typeof emptyRow>>} */
  const byProduct = new Map();
  const rowOf = (map, key) => {
    if (!map.has(key)) map.set(key, emptyRow());
    return map.get(key);
  };
  for (const entry of ledger) {
    const at = toDate(entry.decidedAt).getTime();
    if (at < start || at >= end || at > nowMs) continue;
    const product = getProduct(products, entry.productId);
    const kg = product ? qtyToKg(product, entry.qty) : 0;
    for (const row of [totals, rowOf(byZone, entry.zoneId), rowOf(byReason, entry.reason), rowOf(byProduct, entry.productId)]) {
      row.shrinkCents += entry.shrinkCents;
      row.recoveredCents += entry.recoveredCents;
      row.costCents += entry.costCents;
      row.kg += kg;
      row.count += 1;
    }
  }
  for (const report of reports) {
    if (report.type !== 'gap') continue;
    const product = getProduct(products, report.productId);
    if (!product) continue;
    const cents = gapLostSalesCents(report, product, { from: start, to: end, now, store });
    if (cents === 0) continue;
    for (const row of [totals, rowOf(byZone, report.zoneId), rowOf(byReason, 'gap_lost_sales'), rowOf(byProduct, report.productId)]) {
      row.lostSalesCents += cents;
      row.gapCount += 1;
    }
  }
  return { totals, byZone, byReason, byProduct };
}

/** @param {ReturnType<typeof emptyRow>} cur @param {ReturnType<typeof emptyRow>} prev */
function changeOf(cur, prev) {
  return {
    shrinkCents: compare(cur.shrinkCents, prev.shrinkCents),
    lostSalesCents: compare(cur.lostSalesCents, prev.lostSalesCents),
  };
}

/**
 * The stretch of the period before that a report is compared with. A period
 * still in progress is set against the one before up to the same wall-clock
 * point (today up to 10:40 against yesterday up to 10:40; Monday to Wednesday
 * 10:40 against the same days last week), so a half-finished week does not
 * look like a drop. A finished period is compared with the whole one before.
 * @param {'day'|'week'} period
 * @param {Date|string|number} now
 * @param {Partial<Store>} store
 * @param {number} offset
 * @param {ReturnType<typeof periodRange>} range the period being reported
 */
function comparedRange(period, now, store, offset, range) {
  const previous = periodRange(period, now, store, offset - 1);
  const nowMs = toDate(now).getTime();
  if (nowMs >= Date.parse(range.end)) return { ...previous, partial: false };
  if (nowMs <= Date.parse(range.start)) return { ...previous, end: previous.start, partial: true };
  const tz = storeTimeZone(store);
  const local = localParts(nowMs, tz);
  const daysIn = localDayNumber(nowMs, tz) - dayNumber(range.startKey);
  const minutes = local.minutes + (local.second + new Date(nowMs).getUTCMilliseconds() / 1000) / 60;
  const cut = localToUtc(dateKeyFromDayNumber(dayNumber(previous.startKey) + daysIn), minutes, tz).getTime();
  return { ...previous, end: new Date(Math.min(cut, Date.parse(previous.end))).toISOString(), partial: true };
}

/** Reasons booked once a day, at the markdown walk. */
const WALK_REASONS = new Set(['near_expiry', 'slow_seller', 'expired']);

/**
 * While a day is still running, its markdown walk may be booked or not yet
 * (and it may come early, late, in parts, or find nothing). Rather than guess,
 * a comparison in progress leaves the walk out of that day on both sides:
 * today's walk entries from the current side, and the matching day's from
 * the side compared with. Totals still include everything; only the change
 * figures use this. Earlier days compare in full.
 * @param {LedgerEntry[]} ledger
 * @param {{start: string, end: string}} window the running day (or the matching day before)
 */
function withoutWalk(ledger, window) {
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  return ledger.filter((e) => {
    const at = toDate(e.decidedAt).getTime();
    return !(WALK_REASONS.has(e.reason) && at >= start && at < end);
  });
}

/** Start of the local day that `end` closes (end itself when it falls on midnight). */
function dayOpenedBy(end, tz) {
  const last = localParts(end - 1, tz);
  const start = localToUtc(last.dateKey, 0, tz).getTime();
  return localParts(end, tz).minutes === 0 && localParts(end, tz).dateKey !== last.dateKey ? end : start;
}

/**
 * Shrink report for a day or a week, compared with the period before (only
 * up to the same point when this one is still running; previousRange.partial
 * says which). Percentages are null when the previous value is zero.
 * @param {{ledger?: LedgerEntry[], reports?: any[], products: Product[], zones: Zone[], store?: Partial<Store>, period?: 'day'|'week', now: Date|string|number, offset?: number, topN?: number}} args
 */
export function shrinkReport({ ledger = [], reports = [], products, zones, store = {}, period = 'week', now, offset = 0, topN = 10 }) {
  const range = periodRange(period, now, store, offset);
  const previousRange = comparedRange(period, now, store, offset, range);
  const cur = aggregate({ ledger, reports, products, store, now, range });
  let cmp = cur;
  let prev;
  if (previousRange.partial) {
    const tz = storeTimeZone(store);
    const nowMs = Math.min(toDate(now).getTime(), Date.parse(range.end));
    const prevEnd = Date.parse(previousRange.end);
    const today = { start: new Date(dayOpenedBy(nowMs, tz)).toISOString(), end: new Date(nowMs + 1).toISOString() };
    const matching = { start: new Date(dayOpenedBy(prevEnd, tz)).toISOString(), end: previousRange.end };
    cmp = aggregate({ ledger: withoutWalk(ledger, today), reports, products, store, now, range });
    prev = aggregate({ ledger: withoutWalk(ledger, matching), reports, products, store, now, range: previousRange });
  } else {
    prev = aggregate({ ledger, reports, products, store, now, range: previousRange });
  }
  const byCents = (a, b) => b.shrinkCents - a.shrinkCents || b.lostSalesCents - a.lostSalesCents;
  const zoneIds = new Set([...cur.byZone.keys(), ...prev.byZone.keys()]);
  const byZone = [...zoneIds]
    .map((zoneId) => {
      const c = cur.byZone.get(zoneId) ?? emptyRow();
      const p = prev.byZone.get(zoneId) ?? emptyRow();
      return { zoneId, zoneName: zoneName(zones, zoneId), ...tidy(c), change: changeOf(cmp.byZone.get(zoneId) ?? emptyRow(), p) };
    })
    .sort((a, b) => byCents(a, b) || (a.zoneId < b.zoneId ? -1 : 1));
  const byReason = SHRINK_REASONS.map((reason) => {
    const c = /** @type {ReturnType<typeof emptyRow>} */ (cur.byReason.get(reason));
    const p = /** @type {ReturnType<typeof emptyRow>} */ (prev.byReason.get(reason));
    return { reason, ...tidy(c), change: changeOf(/** @type {any} */ (cmp.byReason.get(reason)), p) };
  });
  const topProducts = [...cur.byProduct.entries()]
    .map(([productId, c]) => {
      const product = getProduct(products, productId);
      const p = prev.byProduct.get(productId) ?? emptyRow();
      return {
        productId,
        productName: product ? product.name : productId,
        zoneId: product ? product.zoneId : null,
        ...tidy(c),
        change: changeOf(cmp.byProduct.get(productId) ?? emptyRow(), p),
      };
    })
    .filter((row) => row.shrinkCents > 0 || row.lostSalesCents > 0)
    .sort((a, b) => byCents(a, b) || (a.productId < b.productId ? -1 : 1))
    .slice(0, topN);
  const totals = tidy(cur.totals);
  const previousTotals = tidy(prev.totals);
  // What the change figures compare: the same as totals, except today's markdown walk while the day runs.
  const comparableTotals = tidy(cmp.totals);
  return {
    range,
    previousRange: { ...previousRange, walkLeftOut: previousRange.partial },
    totals,
    previousTotals,
    comparableTotals,
    comparison: {
      shrinkCents: compare(comparableTotals.shrinkCents, previousTotals.shrinkCents),
      lostSalesCents: compare(comparableTotals.lostSalesCents, previousTotals.lostSalesCents),
      kg: compare(comparableTotals.kg, previousTotals.kg, (n) => Math.round(n * 10) / 10),
      count: compare(comparableTotals.count, previousTotals.count),
    },
    byZone,
    byReason,
    topProducts,
  };
}

/** Priority rank; a missing or unknown priority ranks after P4. @param {any} r */
function rankOf(r) {
  const i = PRIORITIES.indexOf(r.priority);
  return i < 0 ? PRIORITIES.length : i;
}

/** Due time; a report without one sorts last in its priority. @param {any} r */
const dueOf = (r) => (r.dueAt ? toDate(r.dueAt).getTime() : Infinity);

/** @param {any} a @param {any} b */
function byUrgency(a, b) {
  return rankOf(a) - rankOf(b) || dueOf(a) - dueOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A shift that ended this recently is still writing its handover. */
const HANDOVER_GRACE_MINUTES = 30;

/**
 * Start of "this shift" for a handover: the earliest start among the shifts
 * running now or ended in the last half hour (the late shift writing its
 * handover at 22:00 as the night fill comes on). With nobody on, the last
 * shift that was on in the past day; local midnight only if there was none.
 * @param {{staff: StaffMember[], shifts: Shift[], now: Date|string|number, store: Partial<Store>}} args
 */
export function currentShiftStart({ staff, shifts, now, store }) {
  const tz = storeTimeZone(store);
  const nowMs = toDate(now).getTime();
  const startsAt = (at) => onShift({ staff, shifts, now: at, timeZone: tz }).map((e) => shiftStartedAt(e.shift, at, tz).getTime());
  // Up to and including half an hour after a shift ends.
  const earlier = new Date(nowMs - HANDOVER_GRACE_MINUTES * 60_000 - 1);
  let starts = [...startsAt(new Date(nowMs)), ...startsAt(earlier)];
  for (let back = 15; starts.length === 0 && back <= 24 * 60; back += 15) starts = startsAt(new Date(nowMs - back * 60_000));
  if (starts.length === 0) return localToUtc(dateKeyFromDayNumber(localDayNumber(now, tz)), 0, tz);
  return new Date(Math.min(...starts));
}

/**
 * Shift handover: open items by zone (with SLA state), gaps waiting for the
 * delivery, what was finished this shift, this shift's shrink, and the three
 * things the next shift should do first. Suspected duplicates stay listed,
 * tagged with duplicateOf, until someone closes them; next up skips one whose
 * original is still open, since doing the original covers both.
 * @param {{reports: any[], ledger?: LedgerEntry[], staff?: StaffMember[], shifts?: Shift[], zones: Zone[], products: Product[], store?: Partial<Store>, now: Date|string|number, since?: Date|string|number}} args
 */
export function shiftHandover({ reports, ledger = [], staff = [], shifts = [], zones, products, store = {}, now, since }) {
  const nowMs = toDate(now).getTime();
  const sinceDate = since === undefined ? currentShiftStart({ staff, shifts, now, store }) : toDate(since);
  const sinceMs = sinceDate.getTime();
  const created = (r) => toDate(r.createdAt).getTime() <= nowMs;
  const productName = (id) => (id ? getProduct(products, id)?.name ?? id : null);
  const item = (r) => ({
    id: r.id,
    type: r.type,
    priority: r.priority,
    zoneId: r.zoneId,
    productId: r.productId ?? null,
    productName: productName(r.productId),
    assigneeId: r.assigneeId ?? null,
    dueAt: r.dueAt ?? null,
    overdue: isOverdue(r, now),
    minutesOverdue: isOverdue(r, now) ? Math.round(minutesBetween(r.dueAt, now)) : 0,
    duplicateOf: r.duplicateOf ?? null,
  });
  const open = reports.filter((r) => created(r) && isOpen(r)).sort(byUrgency);
  const zoneOrder = new Map(zones.map((z, i) => [z.id, i]));
  /** @type {Map<string, any[]>} */
  const grouped = new Map();
  for (const r of open) {
    if (!grouped.has(r.zoneId)) grouped.set(r.zoneId, []);
    /** @type {any[]} */ (grouped.get(r.zoneId)).push(item(r));
  }
  const openByZone = [...grouped.entries()]
    .sort(([a], [b]) => (zoneOrder.get(a) ?? Infinity) - (zoneOrder.get(b) ?? Infinity) || (a < b ? -1 : 1))
    .map(([zoneId, items]) => ({ zoneId, zoneName: zoneName(zones, zoneId), items }));
  const waiting = reports
    .filter((r) => created(r) && r.status === 'waiting')
    .map((r) => ({
      id: r.id,
      zoneId: r.zoneId,
      productId: r.productId,
      productName: productName(r.productId),
      expectedDeliveryAt: r.expectedDeliveryAt ?? null,
      orderNote: r.orderNote ?? null,
      duplicateOf: r.duplicateOf ?? null,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  // A request deleted in Jira, or closed there without the work (cancelled,
  // won't do), was not done by anyone on the shift.
  const completed = reports
    .filter((r) => r.status === 'done' && r.resolvedAt && r.resolution !== 'deleted' && r.resolution !== 'cancelled')
    .filter((r) => {
      const at = toDate(r.resolvedAt).getTime();
      return at >= sinceMs && at <= nowMs;
    })
    .map((r) => ({ id: r.id, type: r.type, zoneId: r.zoneId, productName: productName(r.productId), resolvedAt: r.resolvedAt, resolvedBy: r.resolvedBy ?? null }))
    .sort((a, b) => toDate(a.resolvedAt).getTime() - toDate(b.resolvedAt).getTime() || (a.id < b.id ? -1 : 1));
  const shrink = { shrinkCents: 0, recoveredCents: 0, count: 0 };
  for (const e of ledger) {
    const at = toDate(e.decidedAt).getTime();
    if (at < sinceMs || at > nowMs) continue;
    shrink.shrinkCents += e.shrinkCents;
    shrink.recoveredCents += e.recoveredCents;
    shrink.count += 1;
  }
  // Most urgent priority first; within a priority the earliest due (so the
  // most overdue) first.
  const openIds = new Set(open.map((r) => r.id));
  const nextUp = open
    .filter((r) => !(r.duplicateOf && openIds.has(r.duplicateOf)))
    .slice(0, 3)
    .map(item);
  return {
    since: sinceDate.toISOString(),
    now: toDate(now).toISOString(),
    openCount: open.length,
    overdueCount: open.filter((r) => isOverdue(r, now)).length,
    openByZone,
    waiting,
    completed,
    shrink,
    nextUp,
  };
}
