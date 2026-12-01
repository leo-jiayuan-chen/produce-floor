/**
 * Money helpers. All amounts are integer cents; formatting happens only at the
 * edge (reason strings, reports rendered later).
 */

/** @param {unknown} value */
export function isCents(value) {
  return Number.isSafeInteger(value);
}

/**
 * @param {unknown} value
 * @param {string} [label]
 * @returns {number}
 */
export function assertCents(value, label = 'amount') {
  if (!isCents(value)) throw new TypeError(`${label} must be integer cents, got ${String(value)}`);
  return /** @type {number} */ (value);
}

/**
 * Round a fractional cent amount to whole cents, half up. The value is first
 * snapped to 6 decimals so float noise such as 409.49999999994 (really 409.5)
 * rounds the way a person would expect.
 * @param {number} value
 */
export function roundCents(value) {
  if (!Number.isFinite(value)) throw new TypeError(`Cannot round non-finite amount: ${value}`);
  return Math.round(Number(value.toFixed(6))) || 0;
}

/**
 * cents x factor x factor ..., rounded once at the end.
 * @param {number} cents
 * @param {...number} factors
 */
export function mulCents(cents, ...factors) {
  let value = cents;
  for (const f of factors) value *= f;
  return roundCents(value);
}

/** @param {Iterable<number>} values */
export function sumCents(values) {
  let total = 0;
  for (const v of values) total += assertCents(v);
  return total;
}

/**
 * Parse dollars ("12.34", "$1,234.5", 12.34) to cents.
 * @param {string|number} dollars
 */
export function toCents(dollars) {
  const text = typeof dollars === 'number' ? String(dollars) : String(dollars).replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new TypeError(`Not a dollar amount: ${dollars}`);
  return roundCents(Number(text) * 100);
}

/**
 * Format cents as Australian dollars: 123456 -> "$1,234.56", -5 -> "-$0.05".
 * @param {number} cents
 */
export function formatCents(cents) {
  assertCents(cents);
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * Percentage change from previous to current, one decimal place.
 * Returns null when the previous value is zero (no meaningful percentage).
 * @param {number} current
 * @param {number} previous
 * @returns {number|null}
 */
export function percentChange(current, previous) {
  if (previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

/**
 * @param {number} current
 * @param {number} previous
 * @param {(n: number) => number} [round]
 */
export function compare(current, previous, round = (n) => n) {
  return { current, previous, diff: round(current - previous), pct: percentChange(current, previous) };
}
