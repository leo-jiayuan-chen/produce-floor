/**
 * Product catalog helpers. Produce only.
 */

import { isCents } from './money.js';

/** Units a product can be sold and reported in. */
export const UNITS = Object.freeze(['kg', 'each', 'bunch', 'punnet', 'bag']);

/**
 * @typedef {'kg'|'each'|'bunch'|'punnet'|'bag'} Unit
 *
 * @typedef {object} Product
 * @property {string} id
 * @property {string} name
 * @property {Unit} unit
 * @property {number} costCents cost per unit, integer cents
 * @property {number} sellCents shelf price per unit, integer cents
 * @property {number} shelfLifeDays days from delivery until it should be off the shelf
 * @property {number} hourlyUnits typical units sold per trading hour
 * @property {number} [avgUnitKg] weight of one unit, required for every unit except kg
 * @property {boolean} markdownEarly fragile lines (berries, leafy greens) marked down a day earlier
 * @property {boolean} [juicing] damaged stock can be bagged as juicing fruit
 * @property {boolean} [valueBag] can be bagged at a fixed price; defaults to true for kg and each
 * @property {number} [valueBagUnits] units per value bag for "each" products (default: about 1 kg)
 * @property {string} zoneId home zone on the floor
 */

/** @param {Product[]} products @param {string} id */
export function getProduct(products, id) {
  return products.find((p) => p.id === id);
}

/** @param {Product[]} products @param {string} id */
export function requireProduct(products, id) {
  const product = getProduct(products, id);
  if (!product) throw new RangeError(`Unknown product: ${id}`);
  return product;
}

/**
 * Convert a quantity in the product's own unit to kilograms.
 * @param {Product} product
 * @param {number} qty
 */
export function qtyToKg(product, qty) {
  if (product.unit === 'kg') return qty;
  if (!(typeof product.avgUnitKg === 'number' && product.avgUnitKg > 0)) {
    throw new RangeError(`Product ${product.id} is sold by ${product.unit} but has no avgUnitKg`);
  }
  return qty * product.avgUnitKg;
}

/**
 * Rank (1 = best) of every product by hourly units sold; ties broken by id.
 * @param {Product[]} products
 * @returns {Map<string, number>}
 */
export function hourlyRanking(products) {
  const sorted = [...products].sort(
    (a, b) => b.hourlyUnits - a.hourlyUnits || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return new Map(sorted.map((p, i) => [p.id, i + 1]));
}

/**
 * Is this a fast mover? Top N by hourly units, or at/above the hourly threshold.
 * @param {Product} product
 * @param {Product[]} products
 * @param {{fastMoverTopN: number, fastMoverHourlyUnits: number}} settings
 */
export function fastMover(product, products, settings) {
  const rank = hourlyRanking(products).get(product.id) ?? Infinity;
  // In a catalog of N lines or fewer "top N" would be everything.
  const byRank = products.length > settings.fastMoverTopN && rank <= settings.fastMoverTopN;
  const byThreshold = product.hourlyUnits >= settings.fastMoverHourlyUnits;
  return { isFast: byRank || byThreshold, rank, byRank, byThreshold };
}

/** Daily units sold, given average trading hours per day. */
export function dailyUnits(product, tradingHoursPerDay) {
  return product.hourlyUnits * tradingHoursPerDay;
}

/** Format a number without trailing zeros: 2 -> "2", 2.5 -> "2.5", 2.25 -> "2.25". */
export function formatNumber(n) {
  return String(Math.round(n * 100) / 100);
}

/**
 * Quantity phrase in the product's unit: "2.5 kg", "1 bunch", "3 punnets",
 * and a bare number for "each" ("4" as in "4 Hass Avocados").
 * @param {number} qty
 * @param {Unit} unit
 */
export function formatQty(qty, unit) {
  const n = formatNumber(qty);
  if (unit === 'kg') return `${n} kg`;
  if (unit === 'each') return n;
  const plural = unit === 'bunch' ? 'bunches' : `${unit}s`;
  return `${n} ${n === '1' ? unit : plural}`;
}

/** Rate phrase: "18 kg/h", "12 punnets/day", "10/h". */
export function formatRate(qty, unit, per) {
  return `${formatQty(qty, unit)}/${per}`;
}

/**
 * Validate a catalog. Returns a list of problems (empty when valid).
 * @param {Product[]} products
 * @param {{id: string}[]} [zones]
 */
export function validateCatalog(products, zones) {
  const errors = [];
  const seen = new Set();
  const zoneIds = zones ? new Set(zones.map((z) => z.id)) : null;
  for (const p of products) {
    const where = `product ${p.id}`;
    if (!p.id) errors.push('product without id');
    if (seen.has(p.id)) errors.push(`${where}: duplicate id`);
    seen.add(p.id);
    if (!p.name) errors.push(`${where}: missing name`);
    if (!UNITS.includes(p.unit)) errors.push(`${where}: unknown unit ${p.unit}`);
    if (!isCents(p.costCents) || p.costCents <= 0) errors.push(`${where}: costCents must be positive integer cents`);
    if (!isCents(p.sellCents) || p.sellCents <= 0) errors.push(`${where}: sellCents must be positive integer cents`);
    if (isCents(p.costCents) && isCents(p.sellCents) && p.sellCents <= p.costCents) {
      errors.push(`${where}: sells at or below cost`);
    }
    if (!Number.isInteger(p.shelfLifeDays) || p.shelfLifeDays < 1) errors.push(`${where}: shelfLifeDays must be a positive integer`);
    if (!(Number.isFinite(p.hourlyUnits) && p.hourlyUnits > 0)) errors.push(`${where}: hourlyUnits must be a positive number`);
    if (p.unit !== 'kg' && !(Number.isFinite(p.avgUnitKg) && p.avgUnitKg > 0)) {
      errors.push(`${where}: avgUnitKg required for unit ${p.unit}`);
    }
    if (p.valueBagUnits !== undefined && !(Number.isInteger(p.valueBagUnits) && p.valueBagUnits > 0)) {
      errors.push(`${where}: valueBagUnits must be a positive integer`);
    }
    if (typeof p.markdownEarly !== 'boolean') errors.push(`${where}: markdownEarly must be boolean`);
    if (zoneIds && !zoneIds.has(p.zoneId)) errors.push(`${where}: unknown zone ${p.zoneId}`);
  }
  return errors;
}
