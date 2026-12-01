import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dailyUnits,
  fastMover,
  formatNumber,
  formatQty,
  formatRate,
  getProduct,
  hourlyRanking,
  qtyToKg,
  requireProduct,
  validateCatalog,
} from '../src/domain/catalog.js';

const products = [
  { id: 'banana', name: 'Bananas', unit: 'kg', costCents: 200, sellCents: 399, shelfLifeDays: 5, hourlyUnits: 15, markdownEarly: false, zoneId: 'z-tropical' },
  { id: 'avocado', name: 'Avocados', unit: 'each', costCents: 120, sellCents: 250, shelfLifeDays: 4, hourlyUnits: 10, avgUnitKg: 0.2, markdownEarly: false, zoneId: 'z-tomato' },
  { id: 'apple', name: 'Apples', unit: 'kg', costCents: 250, sellCents: 499, shelfLifeDays: 21, hourlyUnits: 10, markdownEarly: false, zoneId: 'z-apples' },
  { id: 'kiwi', name: 'Kiwifruit', unit: 'each', costCents: 40, sellCents: 89, shelfLifeDays: 10, hourlyUnits: 9.99, avgUnitKg: 0.09, markdownEarly: false, zoneId: 'z-tropical' },
  { id: 'basil', name: 'Basil', unit: 'bunch', costCents: 120, sellCents: 349, shelfLifeDays: 3, hourlyUnits: 0.5, avgUnitKg: 0.08, markdownEarly: true, zoneId: 'z-herbs' },
];
const zones = ['z-tropical', 'z-tomato', 'z-apples', 'z-herbs'].map((id) => ({ id }));

test('getProduct and requireProduct', () => {
  assert.equal(getProduct(products, 'kiwi')?.name, 'Kiwifruit');
  assert.equal(getProduct(products, 'nope'), undefined);
  assert.throws(() => requireProduct(products, 'nope'), RangeError);
});

test('qtyToKg converts each/bunch with avgUnitKg and needs it', () => {
  assert.equal(qtyToKg(products[0], 2.5), 2.5);
  assert.equal(qtyToKg(products[1], 10), 2);
  assert.throws(() => qtyToKg({ ...products[1], avgUnitKg: undefined }, 1), RangeError);
});

test('hourlyRanking breaks ties by id', () => {
  const rank = hourlyRanking(products);
  assert.equal(rank.get('banana'), 1);
  assert.equal(rank.get('apple'), 2); // 10/h, "apple" < "avocado"
  assert.equal(rank.get('avocado'), 3);
  assert.equal(rank.get('basil'), 5);
});

test('fastMover: top N by rank, or exactly at the hourly threshold', () => {
  const settings = { fastMoverTopN: 1, fastMoverHourlyUnits: 10 };
  assert.deepEqual(fastMover(products[0], products, settings), { isFast: true, rank: 1, byRank: true, byThreshold: true });
  const avocado = fastMover(products[1], products, settings);
  assert.equal(avocado.byRank, false);
  assert.equal(avocado.byThreshold, true); // 10 >= 10
  const kiwi = fastMover(products[3], products, settings);
  assert.equal(kiwi.isFast, false); // 9.99 < 10
  const topTwo = fastMover(products[2], products, { fastMoverTopN: 2, fastMoverHourlyUnits: 100 });
  assert.equal(topTwo.byRank, true);
  const unknown = fastMover({ ...products[4], id: 'other' }, products, settings);
  assert.equal(unknown.rank, Infinity);
});

test('fastMover: in a catalog no bigger than N nothing is fast by rank; an unknown product never is', () => {
  const settings = { fastMoverTopN: 10, fastMoverHourlyUnits: 100 };
  assert.deepEqual(fastMover(products[4], products, settings), { isFast: false, rank: 5, byRank: false, byThreshold: false });
  assert.deepEqual(fastMover(products[0], [], settings), { isFast: false, rank: Infinity, byRank: false, byThreshold: false });
});

test('dailyUnits multiplies by trading hours', () => {
  assert.equal(dailyUnits(products[4], 14), 7);
});

test('formatNumber, formatQty and formatRate', () => {
  assert.equal(formatNumber(2), '2');
  assert.equal(formatNumber(2.5), '2.5');
  assert.equal(formatNumber(1 / 3), '0.33');
  assert.equal(formatQty(2.5, 'kg'), '2.5 kg');
  assert.equal(formatQty(1, 'bunch'), '1 bunch');
  assert.equal(formatQty(3, 'bunch'), '3 bunches');
  assert.equal(formatQty(3, 'punnet'), '3 punnets');
  assert.equal(formatQty(1, 'bag'), '1 bag');
  assert.equal(formatQty(4, 'each'), '4');
  assert.equal(formatQty(1.004, 'punnet'), '1 punnet'); // shown as 1, so singular
  assert.equal(formatQty(0.999, 'bunch'), '1 bunch');
  assert.equal(formatRate(18, 'kg', 'h'), '18 kg/h');
  assert.equal(formatRate(10, 'each', 'h'), '10/h');
  assert.equal(formatRate(7.21, 'bunch', 'day'), '7.21 bunches/day');
});

test('validateCatalog accepts a good catalog', () => {
  assert.deepEqual(validateCatalog(products, zones), []);
  assert.deepEqual(validateCatalog(products), []);
});

test('validateCatalog reports each kind of problem', () => {
  const bad = [
    { ...products[0] },
    { ...products[0] }, // duplicate id
    { ...products[1], id: 'a', unit: 'crate' },
    { ...products[1], id: 'b', sellCents: 120 }, // sells at cost
    { ...products[1], id: 'c', costCents: 1.5 },
    { ...products[1], id: 'd', avgUnitKg: undefined },
    { ...products[1], id: 'e', markdownEarly: 'yes' },
    { ...products[1], id: 'f', zoneId: 'z-moon' },
    { ...products[1], id: 'g', shelfLifeDays: 0, hourlyUnits: 0, name: '' },
    { ...products[1], id: '' },
    { ...products[1], id: 'h', hourlyUnits: Infinity, avgUnitKg: Infinity },
    { ...products[1], id: 'i', valueBagUnits: -2 },
    { ...products[1], id: 'j', valueBagUnits: 1.5 },
  ];
  const errors = validateCatalog(/** @type {any} */ (bad), zones);
  for (const expected of [
    'product banana: duplicate id',
    'product a: unknown unit crate',
    'product b: sells at or below cost',
    'product c: costCents must be positive integer cents',
    'product d: avgUnitKg required for unit each',
    'product e: markdownEarly must be boolean',
    'product f: unknown zone z-moon',
    'product g: shelfLifeDays must be a positive integer',
    'product g: hourlyUnits must be a positive number',
    'product h: hourlyUnits must be a positive number',
    'product h: avgUnitKg required for unit each',
    'product i: valueBagUnits must be a positive integer',
    'product j: valueBagUnits must be a positive integer',
    'product g: missing name',
    'product without id',
  ]) {
    assert.ok(errors.includes(expected), `missing error: ${expected}\n${errors.join('\n')}`);
  }
});
