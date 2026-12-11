/**
 * Shelf life and today's markdown list.
 *
 * Stock is only marked down for two reasons:
 *   near_expiry  1 day or less left (markdown 50%), or 2 days left on a fragile
 *                line flagged markdownEarly (markdown 30%)
 *   slow_seller  at the current selling rate the stock will not sell through
 *                before it runs out of shelf life (markdown 30%)
 * Stock past its shelf life is dumped.
 *
 * Days are counted on the store's local calendar, so a delivery at 05:30 is
 * day 0 for the whole of that trading day.
 */

import { dailyUnits, formatNumber, formatQty, formatRate, getProduct } from './catalog.js';
import { MIN_STICKER_KG, decideStock, estimateOption, optionLabel, tooSmallToSticker } from './disposition.js';
import { roundCents } from './money.js';
import { averageTradingHoursPerDay, storeTimeZone } from './store.js';
import { localDayNumber, toDate } from './time.js';

/**
 * @typedef {import('./catalog.js').Product} Product
 * @typedef {import('./store.js').Store} Store
 * @typedef {import('./disposition.js').Option} Option
 *
 * @typedef {object} Batch
 * @property {string} batchId
 * @property {string} productId
 * @property {number} qty units on hand, in the product's unit
 * @property {string} receivedAt ISO instant of the delivery
 */

/** Days left at or below which stock is marked down 50%. */
export const NEAR_EXPIRY_DAYS = 1;
/** Fragile (markdownEarly) lines are marked down 30% with this many days left. */
export const EARLY_MARKDOWN_DAYS = 2;

/**
 * Damaged stock taken off the shelf: it comes out of the oldest stock still on
 * sale, as when the demo history is built, so it is not marked down or written
 * off a second time. What cannot be found on sale is left as it is.
 * @param {{batches: Batch[], product: Product, qty: number, now: Date|string, store: Store}} args
 * @returns {Batch[]} the batches, with the stock taken out
 */
export function takeOffShelf({ batches, product, qty, now, store }) {
  const at = toDate(now).getTime();
  const onSale = batches
    .filter((b) => b.productId === product.id && b.qty > 0 && toDate(b.receivedAt).getTime() <= at && daysRemaining(b, product, now, store) >= 0)
    .sort((a, b) => toDate(a.receivedAt).getTime() - toDate(b.receivedAt).getTime());
  const taken = new Map();
  let left = qty > 0 ? qty : 0;
  for (const b of onSale) {
    if (left <= 0) break;
    const take = Math.min(b.qty, left);
    taken.set(b, take);
    left = roundQty(product, left - take);
  }
  return batches.map((b) => (taken.has(b) ? { ...b, qty: roundQty(product, b.qty - taken.get(b)) } : b));
}

/** Whole local calendar days since the batch arrived. */
export function daysOnShelf(batch, now, store) {
  const tz = storeTimeZone(store);
  return localDayNumber(now, tz) - localDayNumber(batch.receivedAt, tz);
}

/** shelfLifeDays minus days on shelf; negative means past shelf life. */
export function daysRemaining(batch, product, now, store) {
  return product.shelfLifeDays - daysOnShelf(batch, now, store);
}

/**
 * Sellable stock on hand for a product: batches that have arrived, still have
 * quantity, and are not past shelf life.
 * @param {{productId: string, batches: Batch[], products: Product[], now: Date|string|number, store?: Partial<Store>}} args
 */
export function stockOnHand({ productId, batches, products, now, store }) {
  const product = getProduct(products, productId);
  if (!product) return 0;
  const at = toDate(now).getTime();
  let qty = 0;
  for (const b of batches) {
    if (b.productId !== productId || !(b.qty > 0)) continue;
    if (toDate(b.receivedAt).getTime() > at) continue;
    if (daysRemaining(b, product, now, store) < 0) continue;
    qty += b.qty;
  }
  return Math.round(qty * 1000) / 1000;
}

/**
 * Date rule for one batch, ignoring sell-through.
 * @param {number} remaining days remaining
 * @param {Product} product
 * @returns {{reason: 'expired'|'near_expiry', option: Option}|null}
 */
export function dateRule(remaining, product) {
  if (remaining < 0) return { reason: 'expired', option: { action: 'dump' } };
  if (remaining <= NEAR_EXPIRY_DAYS) return { reason: 'near_expiry', option: { action: 'markdown', discountPct: 50 } };
  if (remaining === EARLY_MARKDOWN_DAYS && product.markdownEarly) {
    return { reason: 'near_expiry', option: { action: 'markdown', discountPct: 30 } };
  }
  return null;
}

/** @param {number} n @param {string} word */
const days = (n, word = 'day') => `${n} ${word}${n === 1 ? '' : 's'}`;

/** @type {Readonly<Option>} */
const SLOW_SELLER_OPTION = Object.freeze({ action: 'markdown', discountPct: 30 });

/** @param {Product} p @param {number} q kg to 0.1, anything else to whole units */
const roundQty = (p, q) => (p.unit === 'kg' ? Math.round(q * 10) / 10 : Math.round(q));

/**
 * Stock to sticker for a slow seller's excess: rounded up to whole units, or
 * for loose stock to 0.1 kg and at least a bag worth stickering.
 * @param {Product} p @param {number} excess
 */
function stickerQty(p, excess) {
  if (p.unit === 'kg') return Math.ceil(Math.max(excess, MIN_STICKER_KG) * 10 - 1e-9) / 10;
  return Math.max(1, Math.ceil(excess - 1e-9));
}

/**
 * @typedef {object} MarkdownItem
 * @property {string} batchId
 * @property {string} productId
 * @property {string} productName
 * @property {string} zoneId
 * @property {string} unit
 * @property {number} qty to act on: the whole batch, or for a slow seller the part that will not sell in time
 * @property {number} batchQty the whole batch
 * @property {string} receivedAt
 * @property {number} daysOnShelf
 * @property {number} daysRemaining
 * @property {number|null} daysToSell for a slow seller: regular-price stock on the shelf / daily sales, at the point it was flagged
 * @property {'expired'|'near_expiry'|'slow_seller'} reason
 * @property {Option} option
 * @property {number} atRiskCents qty x cost
 * @property {number} recoveredCents expected recovery for the suggested option
 * @property {number} shrinkCents
 * @property {string} text one-line English explanation
 */

/**
 * Days of stock for display, rounded to 0.1 but never shown at or below the
 * days left when the real figure is above them.
 * @param {number} exact
 * @param {number} remaining
 */
function shownDays(exact, remaining) {
  const rounded = Math.round(exact * 10) / 10;
  return rounded <= remaining ? Math.ceil(exact * 10 - 1e-9) / 10 : rounded;
}

/**
 * Today's markdown list: every batch that is past shelf life, near expiry, or
 * will not sell through in time, sorted by $ at risk (largest first).
 *
 * Sell-through is checked first-in-first-out per product: a batch waits behind
 * the older regular-price stock of the same product. When the regular-price
 * stock on the shelf will not sell before the newest batch runs out of days,
 * only the excess is marked down, taken from the oldest stock first (a whole
 * batch, then part of the next), so the rest can sell before it runs out of
 * days. The date rule still marks down whatever is left near the end.
 * Stock flagged for markdown moves to the markdown area and stops counting
 * against the shelf.
 * @param {{batches: Batch[], products: Product[], now: Date|string|number, store?: Partial<Store>}} args
 * @returns {MarkdownItem[]}
 */
export function markdownList({ batches, products, now, store }) {
  const at = toDate(now).getTime();
  const hoursPerDay = averageTradingHoursPerDay(store ?? {});
  /** @type {Map<string, Batch[]>} */
  const byProduct = new Map();
  for (const b of batches) {
    if (!(b.qty > 0) || toDate(b.receivedAt).getTime() > at) continue;
    if (!byProduct.has(b.productId)) byProduct.set(b.productId, []);
    /** @type {Batch[]} */ (byProduct.get(b.productId)).push(b);
  }
  /** @type {MarkdownItem[]} */
  const items = [];
  for (const [productId, list] of byProduct) {
    const product = getProduct(products, productId);
    if (!product) continue;
    const perDay = dailyUnits(product, hoursPerDay);
    list.sort((a, b) => toDate(a.receivedAt).getTime() - toDate(b.receivedAt).getTime() || (a.batchId < b.batchId ? -1 : 1));
    /** @param {Batch} batch @param {number} onShelf @param {number} remaining @param {MarkdownItem['reason']} reason @param {Option} option @param {number|null} daysToSell @param {string} text @param {number} [qty] part of the batch, default all of it */
    const add = (batch, onShelf, remaining, reason, option, daysToSell, text, qty = batch.qty) => {
      if (option.action === 'markdown' && tooSmallToSticker(product, qty)) {
        option = { action: 'dump' };
        text = `${reason === 'slow_seller' ? 'Slow seller' : 'Near expiry'}, under ${formatNumber(MIN_STICKER_KG)} kg: too little to sticker → dump`;
      }
      const estimate = estimateOption({ product, qty, option, store });
      const of = qty < batch.qty ? ` (of ${formatQty(batch.qty, product.unit)})` : '';
      items.push({
        batchId: batch.batchId,
        productId,
        productName: product.name,
        zoneId: product.zoneId,
        unit: product.unit,
        qty,
        batchQty: batch.qty,
        receivedAt: batch.receivedAt,
        daysOnShelf: onShelf,
        daysRemaining: remaining,
        daysToSell,
        reason,
        option,
        atRiskCents: roundCents(qty * product.costCents),
        recoveredCents: estimate.recoveredCents,
        shrinkCents: estimate.shrinkCents,
        text: `${formatQty(qty, product.unit)} ${product.name}${of}: ${text}`,
      });
    };
    /** @type {{batch: Batch, onShelf: number, remaining: number, left: number}[]} regular-price stock on the shelf, oldest first */
    const regular = [];
    /** @type {Map<string, {entry: {batch: Batch, onShelf: number, remaining: number}, qty: number, daysToSell: number, text: string}>} slow-seller markdowns per batch */
    const slow = new Map();
    let shelfQty = 0;
    for (const batch of list) {
      const onShelf = daysOnShelf(batch, now, store);
      const remaining = product.shelfLifeDays - onShelf;
      const rule = dateRule(remaining, product);
      if (rule) {
        const text =
          rule.reason === 'expired'
            ? `Past shelf life by ${days(-remaining)} → dump`
            : remaining === EARLY_MARKDOWN_DAYS
              ? `Near expiry: ${days(remaining)} left on a fragile line → ${optionLabel(rule.option)}`
              : `Near expiry: ${remaining === 0 ? 'last day' : `${days(remaining)} left`} → ${optionLabel(rule.option)}`;
        add(batch, onShelf, remaining, rule.reason, rule.option, null, text);
        continue;
      }
      regular.push({ batch, onShelf, remaining, left: batch.qty });
      shelfQty += batch.qty;
      // A line that does not sell at all (no trading hours) has no sell-through to check.
      if (!(perDay > 0)) continue;
      // The small margin keeps float error in summed quantities (1.6 + 3.2) from tipping an exact fit over.
      while (regular.length > 0 && shelfQty / perDay > remaining + 1e-9) {
        // Only what will not sell in time is marked down, taken from the oldest stock first.
        const oldest = regular[0];
        const daysToSell = shownDays(shelfQty / perDay, remaining);
        let take = stickerQty(product, shelfQty - perDay * remaining);
        if (take >= oldest.left - 1e-9) {
          take = oldest.left;
          regular.shift();
        } else {
          oldest.left = roundQty(product, oldest.left - take);
        }
        shelfQty -= take;
        const left =
          oldest.batch === batch
            ? `${days(remaining)} left`
            : `${batch === list[list.length - 1] ? 'newest batch' : 'a newer batch'} has ${days(remaining)} left`;
        const text =
          `Slow seller: ${formatNumber(daysToSell)} days of stock at ${formatRate(perDay, product.unit, 'day')}, ` +
          `${left} → ${optionLabel(SLOW_SELLER_OPTION)}`;
        const before = slow.get(oldest.batch.batchId);
        slow.set(oldest.batch.batchId, { entry: oldest, qty: roundQty(product, (before?.qty ?? 0) + take), daysToSell, text });
      }
    }
    for (const { entry, qty, daysToSell, text } of slow.values()) {
      add(entry.batch, entry.onShelf, entry.remaining, 'slow_seller', { ...SLOW_SELLER_OPTION }, daysToSell, text, qty);
    }
  }
  return items.sort(
    (a, b) => b.atRiskCents - a.atRiskCents || a.daysRemaining - b.daysRemaining || (a.batchId < b.batchId ? -1 : 1),
  );
}

/** The spec's name for the same list. */
export const todaysExpiryList = markdownList;

/**
 * Act on one row of the markdown list: the ledger entry for the stock on the
 * row (a slow seller's row can be part of its batch) and what is left of the
 * batch on the shelf.
 * @param {{item: MarkdownItem, product: Product, option?: Option, id: string, decidedBy: string, decidedAt: Date|string|number, store?: Partial<Store>}} args
 */
export function actOnMarkdownItem({ item, product, option = item.option, id, decidedBy, decidedAt, store }) {
  const ledgerEntry = decideStock({
    id, batchId: item.batchId, product, zoneId: item.zoneId, qty: item.qty, option, reason: item.reason, decidedBy, decidedAt, store,
  });
  return { ledgerEntry, left: roundQty(product, item.batchQty - item.qty) };
}
