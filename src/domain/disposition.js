/**
 * Disposition: what happens to damaged or date-affected stock, how much money
 * comes back, and the ledger entry a lead confirms. Also the two ways a gap
 * report can be closed (restock now, or out until the next delivery).
 *
 * Options for stock:
 *   markdown   yellow sticker at 30% or 50% off, moved to the markdown area
 *   value_bag  picked over and bagged at a fixed price (about 1 kg, or N units)
 *   juicing    juicing-grade fruit bagged at a fixed price (products with juicing: true)
 *   dump       grade C only (rotten, mouldy, leaking) - or stock past its shelf life
 */

import { qtyToKg } from './catalog.js';
import { formatCents, roundCents } from './money.js';
import { getSettings, nextDeliveryAt } from './store.js';
import { toDate, toIso } from './time.js';

/**
 * @typedef {import('./catalog.js').Product} Product
 * @typedef {import('./store.js').Store} Store
 *
 * @typedef {'A'|'B'|'C'} Grade
 * @typedef {'markdown'|'value_bag'|'juicing'|'dump'} Action
 * @typedef {{action: Action, discountPct?: 30|50}} Option
 *
 * @typedef {object} Estimate
 * @property {Action} action
 * @property {string} key markdown30 | markdown50 | value_bag | juicing | dump
 * @property {string} label
 * @property {number|null} discountPct
 * @property {number|null} bags
 * @property {number|null} bagPriceCents
 * @property {number} qty
 * @property {number} costCents total cost of qty
 * @property {number} sellValueCents total shelf value of qty
 * @property {number} sellThrough expected share that sells
 * @property {number} recoveredCents expected money back
 * @property {number} shrinkCents max(0, cost - recovered)
 * @property {number} marginGivenUpCents shelf value - recovered
 * @property {'markdown_area'|'bin'} destination
 *
 * @typedef {'damaged_A'|'damaged_B'|'damaged_C'|'near_expiry'|'slow_seller'|'expired'} LedgerReason
 *
 * @typedef {object} LedgerEntry
 * @property {string} id
 * @property {string|null} reportId
 * @property {string|null} batchId
 * @property {string} productId
 * @property {string} zoneId zone the stock came from
 * @property {LedgerReason} reason
 * @property {Action} action
 * @property {number|null} discountPct
 * @property {number|null} bags
 * @property {number|null} bagPriceCents
 * @property {number} qty
 * @property {string} unit
 * @property {number} costCents total cost of qty
 * @property {number} recoveredCents
 * @property {number} shrinkCents
 * @property {number} marginGivenUpCents
 * @property {'markdown_area'|'bin'} destination
 * @property {string} decidedBy staff id of the lead who confirmed
 * @property {string} decidedAt ISO instant
 */

export const DISPOSITION_ACTIONS = Object.freeze(['markdown', 'value_bag', 'juicing', 'dump']);
export const MARKDOWN_DISCOUNTS = Object.freeze([30, 50]);
export const GRADES = Object.freeze(['A', 'B', 'C']);

/** On a recovery tie, prefer the option that moves more stock off the floor. */
const TIE_ORDER = ['markdown50', 'markdown30', 'value_bag', 'juicing', 'dump'];

/** @param {Option} option */
export function optionKey(option) {
  return option.action === 'markdown' ? `markdown${option.discountPct}` : option.action;
}

/** @param {string} key markdown30 | markdown50 | value_bag | juicing | dump */
export function optionFromKey(key) {
  if (key === 'markdown30') return { action: 'markdown', discountPct: 30 };
  if (key === 'markdown50') return { action: 'markdown', discountPct: 50 };
  if (key === 'value_bag' || key === 'juicing' || key === 'dump') return { action: key };
  throw new RangeError(`Unknown disposition option: ${key}`);
}

/** @param {Option} option */
function validateOption(option) {
  if (!option || !DISPOSITION_ACTIONS.includes(option.action)) {
    throw new RangeError(`Unknown disposition action: ${option && option.action}`);
  }
  if (option.action === 'markdown' && !MARKDOWN_DISCOUNTS.includes(/** @type {any} */ (option.discountPct))) {
    throw new RangeError(`Markdown discount must be 30 or 50, got ${option.discountPct}`);
  }
}

/**
 * Value-bag plan for this quantity, or null when the product is not bagged,
 * there is not enough for one bag, or no price tier is a real discount.
 * @param {Product} product
 * @param {number} qty
 * @param {Partial<Store>} [store]
 */
export function valueBagPlan(product, qty, store) {
  const { valueBag } = getSettings(store);
  // By default loose kg lines are bagged, and so are small "each" lines; a
  // single item heavier than a bag (a pumpkin, a melon) is not.
  const eligible =
    product.valueBag ??
    (product.unit === 'kg' ||
      (product.unit === 'each' && ((product.valueBagUnits ?? 0) > 0 || qtyToKg(product, 1) <= valueBag.kgPerBag)));
  if (!eligible) return null;
  let bagQty;
  if (product.unit === 'kg') bagQty = valueBag.kgPerBag;
  else if (product.valueBagUnits) bagQty = product.valueBagUnits;
  else if (product.unit === 'each') bagQty = Math.max(1, Math.round(valueBag.kgPerBag / qtyToKg(product, 1)));
  else bagQty = 1;
  // Only whole bags: half a kilo of stock does not fill a 1 kg bag.
  const bags = Math.floor(qty / bagQty + 1e-9);
  if (bags < 1) return null;
  const ceiling = bagQty * product.sellCents * (1 - valueBag.minDiscount);
  const tiers = valueBag.tiersCents.filter((t) => t <= ceiling);
  if (tiers.length === 0) return null;
  return { bagQty, bags, bagPriceCents: Math.max(...tiers) };
}

/**
 * Juicing-bag plan, or null when the product is not juicing fruit, there is
 * not enough for one whole bag, or the bag price would not be a real discount
 * on the same weight of fresh fruit.
 * @param {Product} product
 * @param {number} qty
 * @param {Partial<Store>} [store]
 */
export function juicingPlan(product, qty, store) {
  if (!product.juicing) return null;
  const { juicing, valueBag } = getSettings(store);
  const bags = Math.floor(qtyToKg(product, qty) / juicing.kgPerBag + 1e-9);
  if (bags < 1) return null;
  const kgPerUnit = qtyToKg(product, 1);
  if (!(kgPerUnit > 0)) return null;
  const freshCents = (juicing.kgPerBag / kgPerUnit) * product.sellCents;
  if (juicing.bagPriceCents > freshCents * (1 - valueBag.minDiscount)) return null;
  return { bags, bagPriceCents: juicing.bagPriceCents };
}

/** Loose (kg) stock below this is too little to bag and sticker, so it is dumped. */
export const MIN_STICKER_KG = 0.25;

/** @param {Product} product @param {number} qty */
export const tooSmallToSticker = (product, qty) => product.unit === 'kg' && qty < MIN_STICKER_KG - 1e-9;

/**
 * Options that are allowed for this stock. Grade C, stock past its shelf life
 * and loose stock too small to sticker can only be dumped; anything else is
 * never dumped.
 * @param {{product: Product, qty: number, grade?: Grade, expired?: boolean, store?: Partial<Store>}} args
 * @returns {Option[]}
 */
export function allowedOptions({ product, qty, grade, expired = false, store }) {
  if (grade === 'C' || expired || tooSmallToSticker(product, qty)) return [{ action: 'dump' }];
  /** @type {Option[]} */
  const options = [
    { action: 'markdown', discountPct: 30 },
    { action: 'markdown', discountPct: 50 },
  ];
  if (valueBagPlan(product, qty, store)) options.push({ action: 'value_bag' });
  if (juicingPlan(product, qty, store)) options.push({ action: 'juicing' });
  return options;
}

/** @param {Option} option */
export function optionLabel(option) {
  if (option.action === 'markdown') return `markdown ${option.discountPct}%`;
  if (option.action === 'value_bag') return 'value bag';
  if (option.action === 'juicing') return 'juicing bag';
  return 'dump';
}

/**
 * Expected money back for one option.
 * @param {{product: Product, qty: number, option: Option, grade?: Grade, store?: Partial<Store>}} args
 * @returns {Estimate}
 */
export function estimateOption({ product, qty, option, grade, store }) {
  validateOption(option);
  if (!(typeof qty === 'number' && qty > 0)) throw new RangeError(`qty must be positive, got ${qty}`);
  const settings = getSettings(store);
  const costCents = roundCents(qty * product.costCents);
  const sellValueCents = roundCents(qty * product.sellCents);
  let sellThrough = 0;
  let recoveredCents = 0;
  let bags = null;
  let bagPriceCents = null;
  if (option.action === 'markdown') {
    const key = /** @type {'markdown30'|'markdown50'} */ (optionKey(option));
    sellThrough = settings.sellThrough[key];
    if (grade === 'B' && option.discountPct === 30) sellThrough *= settings.gradeBMarkdown30Factor;
    recoveredCents = roundCents(qty * product.sellCents * (1 - option.discountPct / 100) * sellThrough);
  } else if (option.action === 'value_bag' || option.action === 'juicing') {
    const plan = option.action === 'value_bag' ? valueBagPlan(product, qty, store) : juicingPlan(product, qty, store);
    if (!plan) throw new RangeError(`${optionLabel(option)} is not available for ${product.id}`);
    sellThrough = settings.sellThrough[option.action];
    bags = plan.bags;
    bagPriceCents = plan.bagPriceCents;
    recoveredCents = roundCents(plan.bags * plan.bagPriceCents * sellThrough);
  }
  return {
    action: option.action,
    key: optionKey(option),
    label: optionLabel(option),
    discountPct: option.action === 'markdown' ? /** @type {number} */ (option.discountPct) : null,
    bags,
    bagPriceCents,
    qty,
    costCents,
    sellValueCents,
    sellThrough: Math.round(sellThrough * 1e6) / 1e6,
    recoveredCents,
    shrinkCents: Math.max(0, costCents - recoveredCents),
    marginGivenUpCents: sellValueCents - recoveredCents,
    destination: option.action === 'dump' ? 'bin' : 'markdown_area',
  };
}

/** @param {Estimate} e */
function describeRecovery(e) {
  const how = e.bags ? `${e.label} (${e.bags} × ${formatCents(/** @type {number} */ (e.bagPriceCents))})` : e.label;
  return `${how}: recovers ~${formatCents(e.recoveredCents)} of ${formatCents(e.costCents)} cost (${Math.round(e.sellThrough * 100)}% expected sell-through)`;
}

/**
 * Recommend the allowed option with the highest expected recovery.
 * @param {{product: Product, qty: number, grade?: Grade, expired?: boolean, store?: Partial<Store>}} args
 * @returns {Estimate & {alternatives: Estimate[], reason: string}}
 */
export function recommendDisposition({ product, qty, grade, expired = false, store }) {
  const alternatives = allowedOptions({ product, qty, grade, expired, store }).map((option) =>
    estimateOption({ product, qty, option, grade, store }),
  );
  const best = [...alternatives].sort(
    (a, b) => b.recoveredCents - a.recoveredCents || TIE_ORDER.indexOf(a.key) - TIE_ORDER.indexOf(b.key),
  )[0];
  const reason =
    grade === 'C'
      ? `Grade C must be dumped (food safety): ${formatCents(best.shrinkCents)} shrink at cost`
      : expired
        ? `Past its shelf life, must be dumped: ${formatCents(best.shrinkCents)} shrink at cost`
        : `Recommend ${describeRecovery(best)}`;
  return { ...best, alternatives, reason };
}

/**
 * @param {object} args
 * @returns {LedgerEntry}
 */
function buildEntry({ id, reportId, batchId, product, zoneId, reason, qty, option, grade, decidedBy, decidedAt, store }) {
  if (!decidedBy) throw new TypeError('A disposition needs decidedBy (the lead who confirmed it)');
  const allowed = allowedOptions({ product, qty, grade, expired: reason === 'expired', store }).map(optionKey);
  if (!allowed.includes(optionKey(option))) {
    throw new RangeError(`${optionLabel(option)} is not allowed here (allowed: ${allowed.join(', ')})`);
  }
  const e = estimateOption({ product, qty, option, grade, store });
  return {
    id,
    reportId,
    batchId,
    productId: product.id,
    zoneId,
    reason,
    action: e.action,
    discountPct: e.discountPct,
    bags: e.bags,
    bagPriceCents: e.bagPriceCents,
    qty,
    unit: product.unit,
    costCents: e.costCents,
    recoveredCents: e.recoveredCents,
    shrinkCents: e.shrinkCents,
    marginGivenUpCents: e.marginGivenUpCents,
    destination: e.destination,
    decidedBy,
    decidedAt: toIso(decidedAt),
  };
}

/**
 * Ledger entry for a damaged report once a lead confirms the disposition.
 * @param {{id: string, report: any, product: Product, option: Option, qty?: number, decidedBy: string, decidedAt: Date|string|number, store?: Partial<Store>}} args
 * @returns {LedgerEntry}
 */
export function decideDamaged({ id, report, product, option, qty, decidedBy, decidedAt, store }) {
  if (!report || report.type !== 'damaged') throw new TypeError('decideDamaged needs a damaged report');
  if (report.productId !== product.id) throw new RangeError('Product does not match the report');
  return buildEntry({
    id,
    reportId: report.id,
    batchId: null,
    product,
    zoneId: report.zoneId,
    reason: `damaged_${report.grade}`,
    qty: qty ?? report.qty,
    option,
    grade: report.grade,
    decidedBy,
    decidedAt,
    store,
  });
}

/**
 * Ledger entry for date- or sell-through-driven stock (no damage grade).
 * @param {{id: string, batchId?: string|null, product: Product, zoneId?: string, qty: number, option: Option, reason: 'near_expiry'|'slow_seller'|'expired', decidedBy: string, decidedAt: Date|string|number, store?: Partial<Store>}} args
 * @returns {LedgerEntry}
 */
export function decideStock({ id, batchId = null, product, zoneId, qty, option, reason, decidedBy, decidedAt, store }) {
  if (!['near_expiry', 'slow_seller', 'expired'].includes(reason)) throw new RangeError(`Unknown stock reason: ${reason}`);
  if (option.action === 'dump' && reason !== 'expired' && !tooSmallToSticker(product, qty)) {
    throw new RangeError('Without a damage grade, only stock past its shelf life or too small to sticker is dumped');
  }
  if (reason === 'expired' && option.action !== 'dump') {
    throw new RangeError('Stock past its shelf life can only be dumped');
  }
  return buildEntry({
    id,
    reportId: null,
    batchId,
    product,
    zoneId: zoneId ?? product.zoneId,
    reason,
    qty,
    option,
    grade: undefined,
    decidedBy,
    decidedAt,
    store,
  });
}

export const GAP_OUTCOMES = Object.freeze(['restock', 'out_until_delivery']);

/**
 * Close or park a gap report. Returns the fields to merge into the report.
 *  - restock: refilled from stock on hand; done.
 *  - out_until_delivery: nothing left from today's delivery. Neighbouring
 *    stock is re-faced into the gap, the line goes on the next order, and the
 *    report waits for the delivery. A waiting report no longer counts as an
 *    SLA breach.
 * A waiting report that is later restocked keeps outcome out_until_delivery.
 * @param {{report: any, outcome: 'restock'|'out_until_delivery', at: Date|string|number, by: string, product?: Product, store?: Partial<Store>}} args
 */
export function resolveGap({ report, outcome, at, by, product, store }) {
  if (!report || report.type !== 'gap') throw new TypeError('resolveGap needs a gap report');
  if (!by) throw new TypeError('resolveGap needs by (the staff member who did it)');
  if (!GAP_OUTCOMES.includes(outcome)) throw new RangeError(`Unknown gap outcome: ${outcome}`);
  const when = toIso(at);
  if (outcome === 'restock') {
    return { status: 'done', outcome: report.outcome ?? 'restock', resolvedAt: when, resolvedBy: by };
  }
  const delivery = nextDeliveryAt(toDate(at), store ?? {});
  const name = product ? product.name : report.productId;
  return {
    status: 'waiting',
    outcome: 'out_until_delivery',
    refacedAt: when,
    refacedBy: by,
    expectedDeliveryAt: delivery.toISOString(),
    orderNote: `Out of stock: ${name}. Re-faced with neighbouring lines; add to next order.`,
  };
}
