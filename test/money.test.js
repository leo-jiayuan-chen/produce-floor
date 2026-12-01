import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertCents,
  compare,
  formatCents,
  isCents,
  mulCents,
  percentChange,
  roundCents,
  sumCents,
  toCents,
} from '../src/domain/money.js';

test('isCents and assertCents accept only safe integers', () => {
  assert.equal(isCents(0), true);
  assert.equal(isCents(-150), true);
  assert.equal(isCents(1.5), false);
  assert.equal(isCents(Number.NaN), false);
  assert.equal(isCents('100'), false);
  assert.equal(assertCents(250), 250);
  assert.throws(() => assertCents(2.5, 'price'), /price must be integer cents/);
});

test('roundCents rounds half up and is not fooled by float noise', () => {
  assert.equal(roundCents(2.5), 3);
  assert.equal(roundCents(2.4999), 2);
  assert.equal(roundCents(409.49999999994), 410); // really 409.5
  assert.equal(roundCents(1.005 * 100), 101); // 100.49999999999999 in floating point
  assert.equal(Object.is(roundCents(-0.2), 0), true); // no negative zero
  assert.throws(() => roundCents(Number.POSITIVE_INFINITY), TypeError);
  assert.throws(() => roundCents(Number.NaN), TypeError);
});

test('mulCents rounds once at the end', () => {
  // 349 x 0.5 x 0.85 = 148.325
  assert.equal(mulCents(349, 0.5, 0.85), 148);
  assert.equal(mulCents(199), 199);
});

test('sumCents adds integer cents and rejects fractions', () => {
  assert.equal(sumCents([100, 250, -50]), 300);
  assert.equal(sumCents([]), 0);
  assert.throws(() => sumCents([100, 0.5]), TypeError);
});

test('toCents parses dollar amounts', () => {
  assert.equal(toCents('$1,234.56'), 123456);
  assert.equal(toCents(12.34), 1234);
  assert.equal(toCents('0.1'), 10);
  assert.equal(toCents('-2'), -200);
  assert.throws(() => toCents('abc'), TypeError);
  assert.throws(() => toCents('1.2.3'), TypeError);
});

test('formatCents formats Australian dollars', () => {
  assert.equal(formatCents(123456), '$1,234.56');
  assert.equal(formatCents(0), '$0.00');
  assert.equal(formatCents(5), '$0.05');
  assert.equal(formatCents(-5), '-$0.05');
  assert.equal(formatCents(100_000_000), '$1,000,000.00');
  assert.throws(() => formatCents(1.5), TypeError);
});

test('percentChange gives no percentage when the previous period was zero', () => {
  assert.equal(percentChange(110, 100), 10);
  assert.equal(percentChange(50, 100), -50);
  assert.equal(percentChange(1, 3), -66.7);
  assert.equal(percentChange(0, 0), null);
  assert.equal(percentChange(500, 0), null);
  assert.equal(percentChange(-50, -100), 50);
});

test('compare returns current, previous, difference and percentage', () => {
  assert.deepEqual(compare(150, 100), { current: 150, previous: 100, diff: 50, pct: 50 });
  assert.deepEqual(compare(700, 0), { current: 700, previous: 0, diff: 700, pct: null });
  assert.deepEqual(compare(1.3, 1.1, (n) => Math.round(n * 10) / 10), { current: 1.3, previous: 1.1, diff: 0.2, pct: 18.2 });
});
