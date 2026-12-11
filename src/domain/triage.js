/**
 * Deterministic triage for a new floor report: priority and SLA, who gets it,
 * possible duplicates, money at risk, a recommendation, and plain-English
 * reasons that can be posted as a comment as-is.
 */

import { fastMover, formatNumber, formatQty, formatRate, getProduct } from './catalog.js';
import { GRADES, recommendDisposition } from './disposition.js';
import { daysOnShelf, daysRemaining, stockOnHand } from './expiry.js';
import { formatCents, roundCents } from './money.js';
import { addStaffedMinutes, coveredZoneIds, onShift, shiftEndsAt, shiftLabel } from './roster.js';
import { getSettings, nextDeliveryAt, storeTimeZone, tradingMinutesBetween } from './store.js';
import { addMinutes, formatHHMM, formatLocal, inWeeklyWindow, localParts, minutesBetween, toDate } from './time.js';
import { getZone, zoneName } from './zones.js';

/**
 * @typedef {import('./catalog.js').Product} Product
 * @typedef {import('./zones.js').Zone} Zone
 * @typedef {import('./roster.js').StaffMember} StaffMember
 * @typedef {import('./roster.js').Shift} Shift
 * @typedef {import('./store.js').Store} Store
 * @typedef {import('./store.js').Settings} Settings
 * @typedef {import('./expiry.js').Batch} Batch
 *
 * @typedef {'P1'|'P2'|'P3'|'P4'} Priority
 * @typedef {'damaged'|'gap'|'price'|'hazard'} ReportType
 *
 * @typedef {object} Report
 * @property {string} id
 * @property {ReportType} type
 * @property {string} zoneId
 * @property {string} [productId] damaged, gap, price
 * @property {number} [qty] damaged: quantity in the product's unit
 * @property {'A'|'B'|'C'} [grade] damaged
 * @property {string} [photo] damaged, optional
 * @property {number} [facingsEmpty] gap, optional
 * @property {'missing'|'wrong_price'|'wrong_product'} [issue] price
 * @property {'spill'|'wet_floor'|'broken_crate'|'other'} [kind] hazard
 * @property {string} createdAt ISO instant
 * @property {'open'|'waiting'|'done'} [status] waiting = gap out of stock until delivery
 * @property {string|null} [assigneeId]
 * @property {string} [dueAt]
 * @property {string} [expectedDeliveryAt] waiting gaps
 *
 * @typedef {object} TriageContext
 * @property {Product[]} products
 * @property {Zone[]} zones
 * @property {StaffMember[]} [staff]
 * @property {Shift[]} [shifts]
 * @property {Report[]} [openReports] reports not yet done (open or waiting)
 * @property {Batch[]} [batches] stock on hand; lets a gap tell restock from out-of-stock
 * @property {Date|string|number} now moment of triage, normally the report's creation time
 * @property {Partial<Store>} [store]
 *
 * @typedef {object} TriageResult
 * @property {Priority} priority
 * @property {number} slaMinutes
 * @property {string} dueAt
 * @property {{staffId: string, name: string}|null} assignee
 * @property {string|null} duplicateOf
 * @property {string[]} relatedIds
 * @property {number} atRiskCents
 * @property {'cost'|'lost_sales'|null} atRiskKind
 * @property {object|null} recommendation
 * @property {string[]} reasons
 */

export const REPORT_TYPES = Object.freeze(['damaged', 'gap', 'price', 'hazard']);
export const PRICE_ISSUES = Object.freeze(['missing', 'wrong_price', 'wrong_product']);
export const HAZARD_KINDS = Object.freeze(['spill', 'wet_floor', 'broken_crate', 'other']);
export const PRIORITIES = Object.freeze(['P1', 'P2', 'P3', 'P4']);

const GRADE_TEXT = { A: 'Grade A (cosmetic)', B: 'Grade B (soft/near date)', C: 'Grade C (mould/leaking)' };
const HAZARD_TEXT = { spill: 'spill', wet_floor: 'wet floor', broken_crate: 'broken crate', other: 'other hazard' };
const ISSUE_TEXT = { missing: 'missing label', wrong_price: 'wrong price', wrong_product: 'label for the wrong product' };
/** "same damage report in Berries", "same gap in Citrus". */
const SAME_TEXT = { damaged: 'damage report', gap: 'gap', price: 'price tag report', hazard: 'hazard' };

/** @param {string} a @param {string} b */
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** One report covers one crate or one shelf. Anything bigger is split, and the cap keeps money far from overflow. */
export const MAX_REPORT_QTY = Object.freeze({ kg: 200, other: 300 }); // a cold-room failure can take out a pallet
export const MAX_FACINGS = 50;
export const maxReportQty = (unit) => (unit === 'kg' ? MAX_REPORT_QTY.kg : MAX_REPORT_QTY.other);

/**
 * Problems with a report's fields (empty when valid).
 * @param {Partial<Report>} report
 * @param {{products: Product[], zones: Zone[]}} ctx
 */
export function validateReport(report, { products, zones }) {
  const errors = [];
  if (!report || typeof report !== 'object') return ['report must be an object'];
  if (!REPORT_TYPES.includes(/** @type {string} */ (report.type))) errors.push(`unknown type ${report.type}`);
  if (!report.zoneId || !getZone(zones, report.zoneId)) errors.push(`unknown zone ${report.zoneId}`);
  if (report.type === 'damaged' || report.type === 'gap' || report.type === 'price') {
    if (!report.productId || !getProduct(products, report.productId)) errors.push(`unknown product ${report.productId}`);
  }
  if (report.type === 'damaged') {
    if (!(typeof report.qty === 'number' && Number.isFinite(report.qty) && report.qty > 0)) errors.push('qty must be a positive number');
    else {
      const unit = getProduct(products, /** @type {string} */ (report.productId))?.unit;
      if (unit && report.qty > maxReportQty(unit)) errors.push(`qty must be at most ${maxReportQty(unit)}`);
      if (unit && unit !== 'kg' && !Number.isInteger(report.qty)) errors.push('qty must be a whole number');
    }
    if (!GRADES.includes(/** @type {string} */ (report.grade))) errors.push(`grade must be A, B or C`);
  }
  if (report.type === 'gap' && report.facingsEmpty !== undefined) {
    if (!(Number.isInteger(report.facingsEmpty) && report.facingsEmpty > 0 && report.facingsEmpty <= MAX_FACINGS)) {
      errors.push(`facingsEmpty must be a whole number from 1 to ${MAX_FACINGS}`);
    }
  }
  if (report.type === 'price' && !PRICE_ISSUES.includes(/** @type {string} */ (report.issue))) errors.push(`unknown price issue ${report.issue}`);
  if (report.type === 'hazard' && !HAZARD_KINDS.includes(/** @type {string} */ (report.kind))) errors.push(`unknown hazard kind ${report.kind}`);
  return errors;
}

/**
 * One step more urgent, never above `cap`, and never less urgent than it was.
 * @param {Priority} priority
 * @param {Priority} cap
 * @returns {Priority}
 */
export function bumpPriority(priority, cap) {
  const index = PRIORITIES.indexOf(priority);
  return /** @type {Priority} */ (PRIORITIES[Math.min(index, Math.max(PRIORITIES.indexOf(cap), index - 1))]);
}

/**
 * The peak trading window running at `now`, or null.
 * @param {Date|string|number} now
 * @param {Partial<Store>} store
 */
export function activePeakWindow(now, store) {
  const tz = storeTimeZone(store);
  return getSettings(store).peakWindows.find((w) => inWeeklyWindow(w, now, tz)) ?? null;
}

/** Report still needs action (status open). Waiting gaps are parked. */
export function isOpen(report) {
  return (report.status ?? 'open') === 'open';
}

/** Report is not finished yet (open or waiting for delivery). */
export function isUnresolved(report) {
  return report.status !== 'done';
}

/**
 * Past its due time and still open. Waiting gaps (out until delivery) and
 * finished reports never count as SLA breaches.
 * @param {Report} report
 * @param {Date|string|number} now
 */
export function isOverdue(report, now) {
  return isOpen(report) && Boolean(report.dueAt) && toDate(now).getTime() > toDate(/** @type {string} */ (report.dueAt)).getTime();
}

/**
 * Possible duplicates and related reports among the unresolved ones.
 * Duplicate: same type and zone, same product (hazards compare zone only),
 * created within the type's window - or a gap already waiting for delivery.
 * Related: same zone and product, different type. Suggestions only.
 * @param {Report} report
 * @param {Report[]} openReports
 * @param {Date|string|number} now
 * @param {Settings} settings
 * @param {Date|string|number} [knownAt] when the reports are being read, if
 *   later than `now`: a request raised a second after this one but triaged
 *   first is already there to be its original.
 */
export function findDuplicates(report, openReports, now, settings, knownAt = now) {
  const at = toDate(now).getTime();
  const known = Math.max(at, toDate(knownAt).getTime());
  const windowMinutes = settings.duplicateWindowMinutes[report.type];
  const sameProduct = (r) => report.type === 'hazard' || !report.productId || r.productId === report.productId;
  // Reports created after that did not exist yet (replaying an earlier moment).
  const candidates = openReports.filter(
    (r) => r.id !== report.id && isUnresolved(r) && r.zoneId === report.zoneId && toDate(r.createdAt).getTime() <= known,
  );
  const chronological = (a, b) => toDate(a.createdAt).getTime() - toDate(b.createdAt).getTime() || byString(a.id, b.id);
  const duplicates = candidates
    .filter((r) => {
      // A report already marked as a repeat is never the original: once its original is closed, a new gap is new.
      if (r.duplicateOf || r.type !== report.type || !sameProduct(r)) return false;
      const age = (at - toDate(r.createdAt).getTime()) / 60_000;
      if (age <= windowMinutes) return true;
      return r.status === 'waiting' && Boolean(r.expectedDeliveryAt) && at < toDate(/** @type {string} */ (r.expectedDeliveryAt)).getTime();
    })
    .sort(chronological);
  const related = report.productId
    ? candidates.filter((r) => r.type !== report.type && r.productId === report.productId).sort(chronological)
    : [];
  const first = duplicates[0] ?? null;
  return {
    duplicateOf: first ? first.id : null,
    duplicateAgeMinutes: first ? Math.round((at - toDate(first.createdAt).getTime()) / 60_000) : null,
    duplicateWaiting: first ? first.status === 'waiting' : false,
    related,
  };
}

/** @param {string} name */
const firstName = (name) => name.split(' ')[0];
/** @param {number} n */
const items = (n) => `${n} open item${n === 1 ? '' : 's'}`;

/**
 * Pick an assignee: on shift and covering the zone, fewest open items, ties by
 * staff id. Otherwise the lead on shift; otherwise whoever is on shift;
 * otherwise nobody (it waits for the opening shift). With `dueAt`, people who
 * are still on shift at the due time come before people about to go home.
 * @param {{zoneId: string, zones: Zone[], staff: StaffMember[], shifts: Shift[], openReports: Report[], now: Date|string|number, store: Partial<Store>, excludeId?: string, dueAt?: Date|string|number}} args
 * @returns {{assignee: {staffId: string, name: string}|null, tier: 'zone'|'lead'|'anyone'|'none', reason: string}}
 */
export function chooseAssignee({ zoneId, zones, staff, shifts, openReports, now, store, excludeId, dueAt }) {
  const tz = storeTimeZone(store);
  const active = onShift({ staff, shifts, now, timeZone: tz });
  if (active.length === 0) {
    return { assignee: null, tier: 'none', reason: 'Unassigned: nobody on shift, waits for the opening shift' };
  }
  const openCount = (id) => openReports.filter((r) => r.id !== excludeId && isOpen(r) && r.assigneeId === id).length;
  const due = dueAt === undefined ? null : toDate(dueAt).getTime();
  const pick = (list) => {
    const staying = due === null ? [] : list.filter((e) => shiftEndsAt(e.shift, now, tz).getTime() >= due);
    return (staying.length > 0 ? staying : list)
      .map((entry) => ({ ...entry, open: openCount(entry.member.id) }))
      .sort((a, b) => a.open - b.open || byString(a.member.id, b.member.id))[0];
  };
  const zone = zoneName(zones, zoneId);
  const covering = active.filter((e) => coveredZoneIds(e.member, e.shift).includes(zoneId));
  if (covering.length > 0) {
    const e = pick(covering);
    return {
      assignee: { staffId: e.member.id, name: e.member.name },
      tier: 'zone',
      reason: `Assigned to ${firstName(e.member.name)}: on shift ${shiftLabel(e.shift)}, covers ${zone}, ${items(e.open)}`,
    };
  }
  const leads = active.filter((e) => e.member.role === 'lead');
  if (leads.length > 0) {
    const e = pick(leads);
    return {
      assignee: { staffId: e.member.id, name: e.member.name },
      tier: 'lead',
      reason: `Assigned to ${firstName(e.member.name)} (lead): nobody on shift covers ${zone}; on shift ${shiftLabel(e.shift)}, ${items(e.open)}`,
    };
  }
  const e = pick(active);
  return {
    assignee: { staffId: e.member.id, name: e.member.name },
    tier: 'anyone',
    reason: `Assigned to ${firstName(e.member.name)}: no one covering ${zone} and no lead on shift; on shift ${shiftLabel(e.shift)}, ${items(e.open)}`,
  };
}

/** Hours for a reason line; under six minutes reads as minutes, so it never shows "× 0 h". */
function hoursText(hours, unit = 'h') {
  if (hours >= 0.1) return `${formatNumber(Math.round(hours * 10) / 10)} ${unit}`;
  return `${Math.max(1, Math.round(hours * 60))} ${unit.replace(/h$/, 'min')}`;
}

/**
 * How a gap will be closed and what it costs in lost sales.
 * With no stock left from today's delivery it is out until the next delivery
 * and sales are lost for every trading hour until then. With stock on hand it
 * is empty for at least gapMinLostHours (or the SLA, if longer), counting only
 * the trading hours in that window.
 * @param {{product: Product, products: Product[], batches?: Batch[], now: Date|string|number, store: Partial<Store>, slaMinutes: number}} args
 */
export function planGap({ product, products, batches, now, store, slaMinutes }) {
  const settings = getSettings(store);
  const perHour = formatRate(product.hourlyUnits, product.unit, 'h');
  const price = formatCents(product.sellCents);
  const emptyFor = () => {
    const windowEnd = addMinutes(now, Math.max(settings.gapMinLostHours * 60, slaMinutes));
    const hours = tradingMinutesBetween(now, windowEnd, store) / 60;
    const atRiskCents = roundCents(product.hourlyUnits * product.sellCents * hours);
    const text =
      hours > 0
        ? `Lost sales: ~${formatCents(atRiskCents)} while empty (${perHour} × ${price} × ${hoursText(hours)})`
        : 'No lost sales while the store is closed';
    return { atRiskCents, text };
  };
  if (batches) {
    const onHand = stockOnHand({ productId: product.id, batches, products, now, store });
    if (onHand <= 0) {
      const delivery = nextDeliveryAt(now, store);
      const hours = tradingMinutesBetween(now, delivery, store) / 60;
      const atRiskCents = roundCents(product.hourlyUnits * product.sellCents * hours);
      return {
        recommendation: { action: 'out_until_delivery', onHandQty: 0, nextDeliveryAt: delivery.toISOString() },
        atRiskCents,
        reasons: [
          `Nothing left from today's delivery → re-face with neighbouring lines and add to next order; out until ${formatLocal(delivery, storeTimeZone(store))}`,
          hours > 0
            ? `Lost sales: ~${formatCents(atRiskCents)} until the delivery (${perHour} × ${price} × ${hoursText(hours, 'trading h')})`
            : 'No lost sales: the delivery comes before the store opens',
        ],
      };
    }
    const at = toDate(now).getTime();
    const fromToday = batches.some(
      (b) =>
        b.productId === product.id &&
        b.qty > 0 &&
        toDate(b.receivedAt).getTime() <= at &&
        daysOnShelf(b, now, store) === 0 &&
        daysRemaining(b, product, now, store) >= 0,
    );
    const lost = emptyFor();
    return {
      recommendation: { action: 'restock', onHandQty: onHand },
      atRiskCents: lost.atRiskCents,
      reasons: [
        fromToday
          ? `Restock from today's delivery (${formatQty(onHand, product.unit)} on hand)`
          : `Restock from stock on hand (${formatQty(onHand, product.unit)} recorded, nothing came in today)`,
        lost.text,
      ],
    };
  }
  const lost = emptyFor();
  return {
    recommendation: { action: 'restock', onHandQty: null },
    atRiskCents: lost.atRiskCents,
    reasons: [lost.text],
  };
}

/**
 * Triage a new report.
 * @param {Report} report
 * @param {TriageContext} ctx
 * @returns {TriageResult}
 */
export function triage(report, ctx) {
  const { products, zones, staff = [], shifts = [], openReports = [], batches, store = {} } = ctx;
  const errors = validateReport(report, { products, zones });
  if (errors.length > 0) throw new TypeError(`Invalid report: ${errors.join('; ')}`);
  const now = toDate(ctx.now);
  const settings = getSettings(store);
  const product = report.productId ? getProduct(products, report.productId) : undefined;
  const zone = zoneName(zones, report.zoneId);
  /** @type {string[]} */
  const reasons = [];
  /** @type {Priority} */
  let priority;
  let slaMinutes;
  let atRiskCents = 0;
  /** @type {'cost'|'lost_sales'|null} */
  let atRiskKind = null;
  /** @type {object|null} */
  let recommendation = null;
  /** @type {string[]} */
  let tail = [];

  if (report.type === 'hazard') {
    priority = 'P1';
    slaMinutes = settings.slaMinutes.P1;
    reasons.push(`Hazard (${HAZARD_TEXT[/** @type {string} */ (report.kind)]}) → P1: safety first, respond within ${slaMinutes} min`);
  } else if (report.type === 'damaged') {
    const p = /** @type {Product} */ (product);
    const qty = /** @type {number} */ (report.qty);
    const grade = /** @type {'A'|'B'|'C'} */ (report.grade);
    atRiskCents = roundCents(qty * p.costCents);
    atRiskKind = 'cost';
    if (grade === 'C') {
      priority = 'P2';
      reasons.push(`${GRADE_TEXT.C} → P2: spreads to neighbouring stock`);
    } else if (atRiskCents >= settings.damagedAtRiskP2Cents) {
      priority = 'P2';
      reasons.push(`${GRADE_TEXT[grade]}, ${formatCents(atRiskCents)} at cost (≥ ${formatCents(settings.damagedAtRiskP2Cents)}) → P2`);
    } else {
      priority = 'P3';
      reasons.push(`${GRADE_TEXT[grade]} → P3`);
    }
    slaMinutes = settings.slaMinutes[priority];
    reasons.push(`At risk: ${formatCents(atRiskCents)} at cost (${formatQty(qty, p.unit)} × ${formatCents(p.costCents)})`);
    const rec = recommendDisposition({ product: p, qty, grade, store });
    recommendation = {
      action: rec.action,
      key: rec.key,
      discountPct: rec.discountPct,
      bags: rec.bags,
      bagPriceCents: rec.bagPriceCents,
      recoveredCents: rec.recoveredCents,
      shrinkCents: rec.shrinkCents,
      marginGivenUpCents: rec.marginGivenUpCents,
    };
    tail = [rec.reason];
  } else if (report.type === 'gap') {
    const p = /** @type {Product} */ (product);
    const fm = fastMover(p, products, settings);
    const perHour = formatRate(p.hourlyUnits, p.unit, 'h');
    if (fm.byRank) {
      priority = 'P2';
      reasons.push(`Top seller (#${fm.rank} by units per hour, ${perHour}) → P2`);
    } else if (fm.byThreshold) {
      priority = 'P2';
      reasons.push(`Sells ${perHour} (≥ ${formatNumber(settings.fastMoverHourlyUnits)}/h) → P2`);
    } else {
      priority = 'P3';
      reasons.push(`Regular seller (${perHour}) → P3`);
    }
    const peak = activePeakWindow(now, store);
    if (peak) {
      const bumped = bumpPriority(priority, 'P2');
      reasons.push(
        bumped === priority
          ? `Peak trading ${peak.start}–${peak.end}: stays ${priority} (gaps cap at P2; P1 is for hazards)`
          : `Peak trading ${peak.start}–${peak.end} → bumped ${priority} to ${bumped}`,
      );
      priority = bumped;
    }
    if (report.facingsEmpty) reasons.push(`${report.facingsEmpty} facing${report.facingsEmpty === 1 ? '' : 's'} empty`);
    slaMinutes = settings.slaMinutes[priority];
    const plan = planGap({ product: p, products, batches, now, store, slaMinutes });
    atRiskCents = plan.atRiskCents;
    atRiskKind = 'lost_sales';
    recommendation = plan.recommendation;
    reasons.push(...plan.reasons);
  } else {
    priority = 'P3';
    slaMinutes = settings.priceSlaMinutes;
    reasons.push(`Price label (${ISSUE_TEXT[/** @type {string} */ (report.issue)]}) → P3: fix within ${slaMinutes} min`);
    recommendation = { action: 'reprint_label' };
  }

  const dup = findDuplicates(report, openReports, now, settings, ctx.knownAt ?? now);
  if (dup.duplicateOf) {
    reasons.push(
      dup.duplicateWaiting
        ? `Possible duplicate of ${dup.duplicateOf} (already out of stock until delivery); suggest merging, not merged automatically`
        : `Possible duplicate of ${dup.duplicateOf} (same ${SAME_TEXT[report.type] ?? report.type} in ${zone}, ${dup.duplicateAgeMinutes} min ago); suggest merging, not merged automatically`,
    );
    // The original already counts this stock: do not read as if it were booked again.
    if (report.type === 'damaged') tail = [`If it is the same stock, ${dup.duplicateOf} covers it: close this one and nothing is booked twice`];
  }
  if (dup.related.length > 0) {
    reasons.push(`Related open items for this product in ${zone}: ${dup.related.map((r) => `${r.id} (${r.type})`).join(', ')}`);
  }

  const tz = storeTimeZone(store);
  const who = chooseAssignee({
    zoneId: report.zoneId, zones, staff, shifts, openReports, now, store, excludeId: report.id, dueAt: addMinutes(now, slaMinutes),
  });
  // The clock runs only while somebody is on shift: nobody on, it starts with
  // the next shift; the last people going home before it is due, the rest
  // waits for the next shift. A hazard keeps its clock from now either way.
  let dueAt = addMinutes(now, slaMinutes);
  let whoReason = who.reason;
  if (report.type === 'hazard') {
    if (who.tier === 'none') whoReason = `Unassigned: nobody on shift; a hazard keeps its ${slaMinutes}-min clock from now`;
  } else {
    const clock = addStaffedMinutes({ staff, shifts, from: now, minutes: slaMinutes, timeZone: tz });
    dueAt = clock.dueAt;
    if (clock.pausedAt && clock.resumedAt) {
      const at = formatLocal(clock.resumedAt, tz);
      whoReason =
        who.tier === 'none'
          ? `Unassigned: nobody on shift; the ${slaMinutes}-min clock starts when the next shift starts (${at})`
          : `${who.reason}; nobody is on after ${formatHHMM(localParts(clock.pausedAt, tz).minutes)}, so the last ${Math.round(/** @type {number} */ (clock.leftAtPause))} min wait for the next shift (${at})`;
    }
  }
  reasons.push(whoReason);
  reasons.push(...tail);

  return {
    priority,
    slaMinutes,
    dueAt: dueAt.toISOString(),
    assignee: who.assignee,
    duplicateOf: dup.duplicateOf,
    relatedIds: dup.related.map((r) => r.id),
    atRiskCents,
    atRiskKind,
    recommendation,
    reasons,
  };
}

/** Minutes past due (0 when not overdue). */
export function minutesOverdue(report, now) {
  return isOverdue(report, now) ? Math.round(minutesBetween(/** @type {string} */ (report.dueAt), now)) : 0;
}
