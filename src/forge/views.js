// Read models for the Rovo actions and the floor map. Pure functions over the
// loaded state. Money goes out as { text, cents } so the agent can quote the
// text and still compare numbers.

import { formatNumber, formatQty, getProduct } from '../domain/catalog.js';
import { markdownList } from '../domain/expiry.js';
import { formatCents, percentChange, sumCents } from '../domain/money.js';
import { shiftHandover, shrinkReport } from '../domain/reports.js';
import { onShift, shiftLabel } from '../domain/roster.js';
import { storeTimeZone } from '../domain/store.js';
import { isOpen, isOverdue, isUnresolved, PRIORITIES } from '../domain/triage.js';
import { formatLocal, localDayNumber, localParts, MS_PER_DAY, minutesBetween, toDate, WEEKDAY_NAMES } from '../domain/time.js';
import { clockTime } from './adf.js';
import { FLOOR, hazardSpot, productLook, zoneGeometry } from './layout.js';
import { DECISION_LABELS, batchDecisions, reportDecisions } from './ops.js';
import { findProduct } from './parse.js';

export const money = (cents) => ({ text: formatCents(cents), cents });

const HAZARD_TEXT = { wet_floor: 'Wet floor', spill: 'Spill', broken_crate: 'Broken crate', other: 'Hazard' };
const ISSUE_TEXT = { missing: 'no price tag', wrong_price: 'wrong price on tag', wrong_product: 'tag for the wrong product' };
const REASON_TEXT = {
  damaged_A: 'Damaged, grade A', damaged_B: 'Damaged, grade B', damaged_C: 'Damaged, grade C',
  near_expiry: 'Near expiry', slow_seller: 'Slow seller', expired: 'Past shelf life', gap_lost_sales: 'Empty shelf (lost sales)',
};

export const refOf = (r) => r.issueKey ?? r.id;
/** Ref of the report this one may duplicate, or null. */
const duplicateRef = (state, r) => {
  if (!r.duplicateOf) return null;
  const original = state.reports.find((x) => x.id === r.duplicateOf);
  return original ? refOf(original) : r.duplicateOf;
};
/**
 * A suspected duplicate whose original is still open: listed and tagged, but
 * not counted, alerted or pinned a second time. Once the original is closed
 * the duplicate stands on its own.
 */
export const heldBack = (state, r) => {
  if (!r.duplicateOf) return false;
  const original = state.reports.find((x) => x.id === r.duplicateOf);
  return Boolean(original && isUnresolved(original));
};
/** Stock or sales at risk, counted once. */
const countedCents = (state, r) => (heldBack(state, r) ? 0 : r.atRiskCents ?? 0);
/** A quantity on its own, with the unit even for products sold each ("6 each"). */
const qtyText = (qty, unit) => (unit === 'each' ? `${formatNumber(qty)} each` : formatQty(qty, unit));
const staffName = (state, id) => (id ? state.staff.find((s) => s.id === id)?.name ?? id : null);
const zoneLabel = (state, id) => state.zones.find((z) => z.id === id)?.name ?? id;

/**
 * What a decision just did, for the floor page's message bar: the decision,
 * what it was done to ("6 punnets Strawberries 250 g", "Wet floor") and the
 * money it booked, if any.
 * @param {any} state the state the decision was made on
 * @param {{decision: string, label: string, report?: any, item?: any, ledgerEntry?: any}} out
 */
export function doneView(state, out) {
  const r = out.report ?? null;
  const p = r?.productId ? getProduct(state.products, r.productId) : null;
  let what;
  if (r?.type === 'damaged') what = `${formatQty(r.qty, p?.unit ?? 'each')} ${p?.name ?? r.productId}`;
  else if (r?.type === 'gap') what = `${p?.name ?? r.productId} gap`;
  else if (r?.type === 'price') what = `${p?.name ?? r.productId} price tag`;
  else if (r) what = HAZARD_TEXT[r.kind] ?? 'Hazard';
  else what = `${formatQty(out.ledgerEntry?.qty ?? out.item.qty, out.item.unit)} ${out.item.productName}`;
  const le = out.ledgerEntry ?? null;
  return {
    decision: out.decision,
    label: out.label,
    what,
    zone: zoneLabel(state, r?.zoneId ?? out.item?.zoneId),
    recoveredCents: le ? le.recoveredCents : null,
    shrinkCents: le ? le.shrinkCents : null,
  };
}

/** "6 punnets Strawberries 250 g, grade C" and similar. */
export function describeReport(state, r) {
  const p = r.productId ? getProduct(state.products, r.productId) : null;
  const name = p?.name ?? r.productId;
  if (r.type === 'damaged') return `${formatQty(r.qty, p?.unit ?? 'each')} ${name}, grade ${r.grade}`;
  if (r.type === 'gap') return `${name} gap${r.facingsEmpty ? `, ${r.facingsEmpty} facing${r.facingsEmpty === 1 ? '' : 's'} empty` : ''}`;
  if (r.type === 'price') return `${name}: ${ISSUE_TEXT[r.issue] ?? 'price tag'}`;
  return HAZARD_TEXT[r.kind] ?? 'Hazard';
}

/** Minutes as people say them: "45 min", "3 h 20 min", "7 days 5 h". */
export function durationText(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
  const days = Math.floor(m / (24 * 60));
  const hours = Math.floor((m % (24 * 60)) / 60);
  return `${days} day${days === 1 ? '' : 's'}${hours ? ` ${hours} h` : ''}`;
}

/** "06:00" if it is today in the store, "Wed 06:00" if it is another day. */
function dayClock(at, now, store) {
  const tz = storeTimeZone(store);
  const time = clockTime(at, store);
  return localDayNumber(at, tz) === localDayNumber(now, tz) ? time : `${WEEKDAY_NAMES[localParts(at, tz).weekday]} ${time}`;
}

/** SLA state for a report: over, soon (10 min or less), ok, or paused (waiting for delivery). */
export function dueState(state, r, now) {
  if (r.status === 'waiting') {
    const at = r.expectedDeliveryAt ? dayClock(r.expectedDeliveryAt, now, state.store) : null;
    // Past the delivery time and still open: ask whether it is back on the shelf.
    return { s: 'paused', at, due: Boolean(r.expectedDeliveryAt) && toDate(r.expectedDeliveryAt).getTime() <= toDate(now).getTime() };
  }
  const left = Math.round(minutesBetween(now, r.dueAt));
  // Due on the next shift (after a night with nobody on) says which day.
  const at = dayClock(r.dueAt, now, state.store);
  if (isOverdue(r, now)) return { s: 'over', at, late: -left, lateText: durationText(-left) };
  return { s: left <= 10 ? 'soon' : 'ok', at, left };
}

const rankOf = (r) => (PRIORITIES.includes(r.priority) ? PRIORITIES.indexOf(r.priority) : PRIORITIES.length);
const dueOf = (r) => (r.dueAt ? Date.parse(r.dueAt) : Infinity);
const byUrgency = (a, b) => rankOf(a) - rankOf(b) || dueOf(a) - dueOf(b) || (refOf(a) < refOf(b) ? -1 : 1);

/**
 * Unresolved reports, most urgent first. Suspected duplicates stay in until
 * someone closes them; callers count their money once.
 */
export function liveReports(state) {
  return state.reports.filter((r) => isUnresolved(r)).sort(byUrgency);
}

function reportRow(state, r, now) {
  const due = dueState(state, r, now);
  return {
    ref: refOf(r),
    type: r.type,
    priority: r.priority,
    what: describeReport(state, r),
    zone: zoneLabel(state, r.zoneId),
    status: r.status,
    due: due.s === 'paused' ? `waiting for delivery${due.at ? ` at ${due.at}` : ''}` : due.s === 'over' ? `overdue by ${due.lateText}` : `due ${due.at}`,
    assignee: staffName(state, r.assigneeId) ?? 'nobody yet',
    atRisk: r.atRiskCents > 0 ? { ...money(r.atRiskCents), kind: r.atRiskKind } : null,
    possibleDuplicateOf: duplicateRef(state, r),
    nextStep: reportDecisions(state, r).map((d) => ({ decision: d.key, label: d.label })),
  };
}

/** Find a zone by id, name, map code or label, or by a product sold there. */
export function resolveZone(state, text) {
  if (!text) return null;
  const t = String(text).trim().toLowerCase();
  if (!t) return null;
  const zones = state.zones;
  const exact = zones.find((z) => z.id === t || z.id === `z-${t}` || zoneGeometry(z).code.toLowerCase() === t || z.name.toLowerCase() === t);
  if (exact) return exact;
  const words = t.replace(/[^a-z0-9& ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !['the', 'and', 'zone', 'area', 'section', 'shelf'].includes(w));
  const score = (z) => {
    const hay = `${z.name} ${z.description ?? ''} ${zoneGeometry(z).pin}`.toLowerCase();
    return words.filter((w) => hay.includes(w) || hay.includes(w.replace(/s$/, ''))).length;
  };
  const ranked = zones.map((z) => ({ z, n: score(z) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  if (ranked.length && (ranked.length === 1 || ranked[0].n > ranked[1].n)) return ranked[0].z;
  const product = findProduct(t, state.products);
  return product ? zones.find((z) => z.id === product.zoneId) ?? null : null;
}

// Zone names only: the map codes (F-3, CH-A) mean nothing to the person asking.
const zoneChoices = (state) => state.zones.map((z) => z.name);

function markdownRow(state, item) {
  const options = batchDecisions(state, item);
  return {
    batchId: item.batchId,
    product: item.productName,
    zone: zoneLabel(state, item.zoneId),
    qty: qtyText(item.qty, item.unit),
    action: options[0]?.label ?? DECISION_LABELS.markdown30,
    decision: options[0]?.key ?? 'markdown30',
    why: item.reason === 'slow_seller'
      ? `Slow seller, ${item.daysToSell} days of stock, ${item.daysRemaining} days left`
      : item.reason === 'expired'
        ? 'Past shelf life'
        : item.daysRemaining === 0 ? 'Last day on shelf' : `${item.daysRemaining} day${item.daysRemaining === 1 ? '' : 's'} left`,
    atCost: money(item.atRiskCents),
    recovers: money(item.recoveredCents),
    shrink: money(item.shrinkCents),
    otherOptions: options.slice(1).map((o) => o.label),
  };
}

/** Today's markdown list, optionally for one zone. */
export function markdownView(state, { now, zone } = /** @type {any} */ ({})) {
  let items = markdownList({ batches: state.batches, products: state.products, now, store: state.store });
  let zoneInfo = null;
  if (zone) {
    const z = resolveZone(state, zone);
    if (!z) return { needZone: true, asked: zone, zones: zoneChoices(state) };
    zoneInfo = z.name;
    items = items.filter((i) => i.zoneId === z.id);
  }
  return {
    asOf: formatLocal(now, storeTimeZone(state.store)),
    zone: zoneInfo,
    count: items.length,
    totalAtCost: money(sumCents(items.map((i) => i.atRiskCents))),
    totalRecovers: money(sumCents(items.map((i) => i.recoveredCents))),
    totalShrink: money(sumCents(items.map((i) => i.shrinkCents))),
    items: items.map((i) => markdownRow(state, i)),
  };
}

const pctText = (pct) => (pct === null ? 'no previous figure' : `${pct > 0 ? '+' : ''}${pct}%`);

/** @param {{pct: number|null}} c */
const changeOnly = (c) => ({ change: pctText(c.pct), pct: c.pct });

function compareMoney(current, previous) {
  const pct = percentChange(current, previous);
  return { now: money(current), before: money(previous), change: pctText(pct), pct };
}

/**
 * Shrink for today, this week so far or last week. The domain report sets a
 * period in progress against the same stretch of the one before.
 * @param {any} state
 * @param {{now: Date|string|number, period?: string}} args
 */
export function shrinkView(state, { now, period = 'week' }) {
  const p = ['day', 'today'].includes(period) ? 'day' : 'week';
  const offset = ['last_week', 'last week', 'previous_week'].includes(period) ? -1 : 0;
  const sr = shrinkReport({ ledger: state.ledger, reports: state.reports, products: state.products, zones: state.zones, store: state.store, period: p, now, offset, topN: 5 });
  const inProgress = sr.previousRange.partial;
  const elapsed = Math.min(toDate(now).getTime(), Date.parse(sr.range.end)) - Date.parse(sr.range.start);
  const comparedWith = inProgress
    ? p === 'day' ? 'yesterday up to the same time' : 'the same days of last week'
    : p === 'day' ? 'the day before' : 'the week before';
  // The amounts are everything booked; the change compares like for like.
  const shrink = { ...compareMoney(sr.totals.shrinkCents, sr.previousTotals.shrinkCents), ...changeOnly(sr.comparison.shrinkCents) };
  const lost = { ...compareMoney(sr.totals.lostSalesCents, sr.previousTotals.lostSalesCents), ...changeOnly(sr.comparison.lostSalesCents) };
  const tz = storeTimeZone(state.store);
  return {
    period: p === 'day' ? (offset ? 'yesterday' : 'today') : offset ? 'last week' : 'this week so far',
    from: formatLocal(sr.range.start, tz),
    to: inProgress ? formatLocal(now, tz) : formatLocal(new Date(Date.parse(sr.range.end) - 1), tz),
    daysCounted: Math.max(1, Math.ceil(elapsed / MS_PER_DAY)),
    comparedWith,
    // While today runs, the change leaves out its markdown walk on both sides (the amounts include it).
    changeLeavesOut: inProgress ? "today's markdown walk and the matching day's, until today is over" : null,
    shrinkAtCost: shrink,
    lostSales: lost,
    recovered: money(sr.totals.recoveredCents),
    writeOffs: sr.totals.count,
    kg: sr.totals.kg,
    byZone: sr.byZone.slice(0, 5).map((z) => ({ zone: z.zoneName, shrink: money(z.shrinkCents), lostSales: money(z.lostSalesCents) })),
    byReason: sr.byReason
      .filter((r) => r.shrinkCents > 0 || r.lostSalesCents > 0)
      .map((r) => ({ reason: REASON_TEXT[r.reason] ?? r.reason, shrink: money(r.shrinkCents), lostSales: money(r.lostSalesCents), count: r.count || r.gapCount })),
    topProducts: sr.topProducts.map((t) => ({ product: t.productName, shrink: money(t.shrinkCents), writeOffs: t.count })),
  };
}

/**
 * This week so far, or last week while nothing is booked yet this week. Early
 * on a Monday (Sunday for someone in the US or Europe) the week is all zeros;
 * the floor card and the agent both show last week then, and say so.
 */
export function weekShrinkView(state, { now }) {
  const week = shrinkView(state, { now, period: 'week' });
  const nothingYet = week.shrinkAtCost.now.cents === 0 && week.lostSales.now.cents === 0 && week.recovered.cents === 0;
  if (!nothingYet) return week;
  return { ...shrinkView(state, { now, period: 'last_week' }), note: "Nothing is booked yet this week, so these are last week's figures." };
}

/** Shift handover: what is open, what is waiting, what got done, shrink this shift. */
export function handoverView(state, { now }) {
  const h = shiftHandover({ ...state, now });
  const tz = storeTimeZone(state.store);
  const byRef = new Map(state.reports.map((r) => [r.id, r]));
  const on = onShift({ staff: state.staff, shifts: state.shifts, now, timeZone: tz });
  const row = (i) => reportRow(state, byRef.get(i.id), now);
  return {
    shiftStarted: formatLocal(h.since, tz),
    now: formatLocal(now, tz),
    onShift: on.map((e) => `${e.member.name} (${e.member.role}, ${shiftLabel(e.shift)})`),
    openCount: h.openCount,
    overdueCount: h.overdueCount,
    doFirst: h.nextUp.map(row),
    openByZone: h.openByZone.map((z) => ({
      zone: z.zoneName,
      items: z.items.map((i) => {
        const r = byRef.get(i.id);
        const dup = duplicateRef(state, r);
        return `${refOf(r)} ${describeReport(state, r)} (${i.priority}${i.overdue ? `, ${durationText(i.minutesOverdue)} overdue` : ''}${dup ? `, possible duplicate of ${dup}` : ''})`;
      }),
    })),
    waitingForDelivery: h.waiting.map((w) => ({
      ref: refOf(byRef.get(w.id)),
      product: w.productName,
      expected: w.expectedDeliveryAt ? formatLocal(w.expectedDeliveryAt, tz) : null,
      possibleDuplicateOf: duplicateRef(state, byRef.get(w.id)),
    })),
    doneThisShift: h.completed.map((c) => `${refOf(byRef.get(c.id) ?? c)} ${c.productName ?? HAZARD_TEXT[byRef.get(c.id)?.kind] ?? c.type} (${staffName(state, c.resolvedBy) ?? 'unknown'}, ${clockTime(c.resolvedAt, state.store)})`),
    shrinkThisShift: money(h.shrink.shrinkCents),
    recoveredThisShift: money(h.shrink.recoveredCents),
    writeOffsThisShift: h.shrink.count,
  };
}

/** One zone: open items, near-expiry stock and what to do next. */
export function zoneView(state, { now, zone }) {
  const z = resolveZone(state, zone);
  if (!z) return { needZone: true, asked: zone ?? null, zones: zoneChoices(state) };
  const items = liveReports(state).filter((r) => r.zoneId === z.id);
  const md = markdownList({ batches: state.batches, products: state.products, now, store: state.store }).filter((i) => i.zoneId === z.id);
  const open = items.filter(isOpen);
  return {
    zone: z.name,
    openCount: open.length,
    overdueCount: open.filter((r) => isOverdue(r, now)).length,
    atRisk: money(sumCents(items.map((r) => countedCents(state, r))) + sumCents(md.map((i) => i.atRiskCents))),
    items: items.map((r) => reportRow(state, r, now)),
    damagedByProduct: damagedByProduct(state, items),
    nearExpiry: md.map((i) => markdownRow(state, i)),
  };
}

/**
 * Open damage per product, for "dump all the strawberries": the reports to
 * act on and their stock, counted once. A suspected repeat of a report that
 * is still open is listed apart; its stock is the original's.
 */
function damagedByProduct(state, items) {
  const byProduct = new Map();
  for (const r of items.filter((x) => x.type === 'damaged' && isOpen(x))) {
    const entry = byProduct.get(r.productId) ?? { reports: [], qty: 0, possibleDuplicates: [] };
    if (heldBack(state, r)) entry.possibleDuplicates.push(refOf(r));
    else {
      entry.reports.push(refOf(r));
      entry.qty += r.qty ?? 0;
    }
    byProduct.set(r.productId, entry);
  }
  return [...byProduct].map(([productId, e]) => {
    const p = getProduct(state.products, productId);
    return { product: p?.name ?? productId, qty: qtyText(Math.round(e.qty * 100) / 100, p?.unit ?? 'each'), reports: e.reports, possibleDuplicates: e.possibleDuplicates };
  });
}

/* ---------- floor map ---------- */

const RISK_ORDER = ['ok', 'p3', 'p2', 'p1'];

/** Everything the floor page draws, in one payload. */
export function floorView(state, { now, config = {} }) {
  const tz = storeTimeZone(state.store);
  const live = liveReports(state);
  const md = markdownList({ batches: state.batches, products: state.products, now, store: state.store });
  const items = live.map((r) => {
    const geo = zoneGeometry(state.zones.find((z) => z.id === r.zoneId) ?? { id: r.zoneId, name: r.zoneId, kind: 'floor', rect: { x: 0, y: 0, w: 10, h: 10 } });
    const p = r.productId ? getProduct(state.products, r.productId) : null;
    const due = dueState(state, r, now);
    const decisions = reportDecisions(state, r);
    return {
      key: refOf(r),
      id: r.id,
      issueKey: r.issueKey ?? null,
      zone: r.zoneId,
      type: r.type,
      pri: r.priority,
      status: r.status,
      product: r.productId ?? null,
      productName: p?.name ?? null,
      qty: r.qty != null && p ? qtyText(r.qty, p.unit) : null,
      grade: r.grade ?? null,
      title: describeReport(state, r),
      note: r.note ?? null,
      who: r.assigneeId ?? null,
      due,
      cents: r.atRiskCents ?? 0,
      counted: countedCents(state, r),
      centsKind: r.atRiskKind ?? null,
      reasons: r.reasons ?? [],
      decisions,
      duplicateOf: duplicateRef(state, r),
      heldBack: heldBack(state, r),
      spot: r.type === 'hazard' && !heldBack(state, r) ? hazardSpot(geo) : null,
    };
  });
  const markdown = md.map((i) => ({
    batchId: i.batchId,
    product: i.productId,
    productName: i.productName,
    zone: i.zoneId,
    // A slow seller's row can be part of the batch: "8 of 59 bunches".
    qty: i.qty < i.batchQty ? `${formatNumber(i.qty)} of ${qtyText(i.batchQty, i.unit)}` : qtyText(i.qty, i.unit),
    reason: i.reason,
    daysRemaining: i.daysRemaining,
    daysToSell: i.daysToSell,
    cents: i.atRiskCents,
    recoveredCents: i.recoveredCents,
    decisions: batchDecisions(state, i),
  }));
  const zones = state.zones.map((z) => {
    const geo = zoneGeometry(z);
    const zi = items.filter((i) => i.zone === z.id);
    const open = zi.filter((i) => i.status === 'open');
    const worst = open.reduce((acc, i) => Math.max(acc, RISK_ORDER.indexOf(i.pri.toLowerCase())), 0);
    return {
      id: z.id,
      name: z.name,
      code: geo.code,
      pin: geo.pin,
      fixtureName: geo.fixtureName,
      plate: geo.plate,
      fixture: geo.fixture,
      stock: state.products.filter((p) => p.zoneId === z.id).map((p) => p.id),
      open: open.length,
      overdue: open.filter((i) => i.due.s === 'over').length,
      cents: sumCents(zi.map((i) => i.counted)) + sumCents(markdown.filter((m) => m.zone === z.id).map((m) => m.cents)),
      risk: RISK_ORDER[worst],
    };
  });
  const products = Object.fromEntries(state.products.map((p) => [p.id, { name: p.name, ...productLook(p.id) }]));
  const staff = Object.fromEntries(state.staff.map((s) => [s.id, { name: s.name, role: s.role }]));
  const shrink = weekShrinkView(state, { now });
  const handover = handoverView(state, { now });
  const openItems = items.filter((i) => i.status === 'open');
  return {
    store: { name: state.store.name, now: formatLocal(now, tz), clock: clockTime(now, state.store) },
    floor: FLOOR,
    kpis: {
      atRisk: money(sumCents(items.map((i) => i.counted)) + sumCents(markdown.map((m) => m.cents))),
      open: openItems.length,
      overdue: openItems.filter((i) => i.due.s === 'over').length,
      longestOverdue: durationText(Math.max(0, ...openItems.filter((i) => i.due.s === 'over').map((i) => i.due.late))),
      waiting: items.filter((i) => i.status === 'waiting').length,
    },
    items,
    markdown,
    zones,
    products,
    staff,
    shrink,
    handover,
    project: config.projectKey ? { key: config.projectKey, name: config.projectName ?? config.projectKey, id: config.projectId, portalId: config.serviceDeskId ?? null } : null,
    demo: { asOf: state.meta?.asOf ?? null },
  };
}
