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
import { MIN_STICKER_KG, estimateOption, optionLabel, tooSmallToSticker } from './disposition.js';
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

/**
 * @typedef {object} MarkdownItem
 * @property {string} batchId
 * @property {string} productId
 * @property {string} productName
 * @property {string} zoneId
 * @property {string} unit
 * @property {number} qty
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
 * the oldest batches are marked down first until the rest sells in time.
 * Batches flagged for markdown move to the markdown area and stop counting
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
    /** @param {Batch} batch @param {number} onShelf @param {number} remaining @param {MarkdownItem['reason']} reason @param {Option} option @param {number|null} daysToSell @param {string} text */
    const add = (batch, onShelf, remaining, reason, option, daysToSell, text) => {
      if (option.action === 'markdown' && tooSmallToSticker(product, batch.qty)) {
        option = { action: 'dump' };
        text = `${reason === 'slow_seller' ? 'Slow seller' : 'Near expiry'}, under ${formatNumber(MIN_STICKER_KG)} kg: too little to sticker → dump`;
      }
      const estimate = estimateOption({ product, qty: batch.qty, option, store });
      items.push({
        batchId: batch.batchId,
        productId,
        productName: product.name,
        zoneId: product.zoneId,
        unit: product.unit,
        qty: batch.qty,
        receivedAt: batch.receivedAt,
        daysOnShelf: onShelf,
        daysRemaining: remaining,
        daysToSell,
        reason,
        option,
        atRiskCents: roundCents(batch.qty * product.costCents),
        recoveredCents: estimate.recoveredCents,
        shrinkCents: estimate.shrinkCents,
        text: `${formatQty(batch.qty, product.unit)} ${product.name}: ${text}`,
      });
    };
    /** @type {{batch: Batch, onShelf: number, remaining: number}[]} regular-price batches on the shelf, oldest first */
    const regular = [];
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
      regular.push({ batch, onShelf, remaining });
      shelfQty += batch.qty;
      // A line that does not sell at all (no trading hours) has no sell-through to check.
      if (!(perDay > 0)) continue;
      // The small margin keeps float error in summed quantities (1.6 + 3.2) from tipping an exact fit over.
      while (regular.length > 0 && shelfQty / perDay > remaining + 1e-9) {
        const oldest = /** @type {{batch: Batch, onShelf: number, remaining: number}} */ (regular.shift());
        const daysToSell = shownDays(shelfQty / perDay, remaining);
        shelfQty -= oldest.batch.qty;
        const option = /** @type {Option} */ ({ action: 'markdown', discountPct: 30 });
        const left =
          oldest.batch === batch
            ? `${days(remaining)} left`
            : `${batch === list[list.length - 1] ? 'newest batch' : 'a newer batch'} has ${days(remaining)} left`;
        const text =
          `Slow seller: ${formatNumber(daysToSell)} days of stock at ${formatRate(perDay, product.unit, 'day')}, ` +
          `${left} → ${optionLabel(option)}`;
        add(oldest.batch, oldest.onShelf, oldest.remaining, 'slow_seller', option, daysToSell, text);
      }
    }
  }
  return items.sort(
    (a, b) => b.atRiskCents - a.atRiskCents || a.daysRemaining - b.daysRemaining || (a.batchId < b.batchId ? -1 : 1),
  );
}

/** The spec's name for the same list. */
export const todaysExpiryList = markdownList;
