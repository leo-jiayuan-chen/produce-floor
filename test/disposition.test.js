import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedOptions,
  decideDamaged,
  decideStock,
  estimateOption,
  juicingPlan,
  optionFromKey,
  optionKey,
  optionLabel,
  recommendDisposition,
  resolveGap,
  valueBagPlan,
} from '../src/domain/disposition.js';

const P = (id, unit, costCents, sellCents, extra = {}) => ({
  id,
  name: extra.name ?? id,
  unit,
  costCents,
  sellCents,
  shelfLifeDays: 5,
  hourlyUnits: 2,
  markdownEarly: false,
  zoneId: extra.zoneId ?? 'z-test',
  ...extra,
});
const orange = P('orange', 'kg', 180, 399, { juicing: true, zoneId: 'z-citrus' });
const juiceApple = P('juice-apple', 'kg', 120, 249, { juicing: true });
const potato = P('potato', 'kg', 150, 349, { zoneId: 'z-ground' });
const broccoli = P('broccoli', 'kg', 380, 699);
const carrot = P('carrot', 'kg', 120, 249);
const avocado = P('avocado', 'each', 120, 250, { avgUnitKg: 0.2 });
const lemon = P('lemon', 'each', 40, 89, { avgUnitKg: 0.13, valueBagUnits: 6 });
const iceberg = P('iceberg', 'each', 180, 349, { avgUnitKg: 0.6, valueBag: false });
const spinach = P('spinach', 'bunch', 180, 349, { avgUnitKg: 0.35, zoneId: 'z-leafy' });
const strawberry = P('strawberry', 'punnet', 200, 399, { name: 'Strawberries 250 g', avgUnitKg: 0.25, markdownEarly: true, zoneId: 'z-berries' });

const keys = (options) => options.map(optionKey);
const syd = (local) => new Date(`${local.replace(' ', 'T')}:00+11:00`).toISOString();

test('option keys round-trip and labels read well', () => {
  for (const key of ['markdown30', 'markdown50', 'value_bag', 'juicing', 'dump']) assert.equal(optionKey(optionFromKey(key)), key);
  assert.throws(() => optionFromKey('donate'), RangeError);
  assert.equal(optionLabel({ action: 'markdown', discountPct: 30 }), 'markdown 30%');
  assert.equal(optionLabel({ action: 'value_bag' }), 'value bag');
  assert.equal(optionLabel({ action: 'juicing' }), 'juicing bag');
  assert.equal(optionLabel({ action: 'dump' }), 'dump');
});

test('value bags: about 1 kg per bag, highest tier that is still a real discount', () => {
  assert.deepEqual(valueBagPlan(potato, 5), { bagQty: 1, bags: 5, bagPriceCents: 199 }); // 1 kg sells at 3.49, ceiling 2.44
  assert.deepEqual(valueBagPlan(broccoli, 3), { bagQty: 1, bags: 3, bagPriceCents: 299 }); // ceiling 4.89
  assert.deepEqual(valueBagPlan(avocado, 10), { bagQty: 5, bags: 2, bagPriceCents: 299 }); // 5 x 0.2 kg
  assert.deepEqual(valueBagPlan(lemon, 12), { bagQty: 6, bags: 2, bagPriceCents: 299 }); // valueBagUnits wins
  assert.equal(valueBagPlan(avocado, 2), null); // not enough for one bag
  assert.equal(valueBagPlan(carrot, 5), null); // $1.99 is not 30% under $2.49
  assert.equal(valueBagPlan(iceberg, 10), null); // product opts out
  assert.equal(valueBagPlan(spinach, 10), null); // bunches are not bagged by default
  assert.deepEqual(valueBagPlan({ ...spinach, valueBag: true }, 10), { bagQty: 1, bags: 10, bagPriceCents: 199 });
  const cheapTiers = { settings: { valueBag: { tiersCents: [149] } } };
  assert.deepEqual(valueBagPlan(potato, 5, cheapTiers), { bagQty: 1, bags: 5, bagPriceCents: 149 });
});

test('juicing bags only for juicing fruit, 2 kg per bag', () => {
  assert.deepEqual(juicingPlan(orange, 5), { bags: 2, bagPriceCents: 299 });
  assert.equal(juicingPlan(orange, 0.9), null);
  assert.equal(juicingPlan(potato, 5), null);
  assert.deepEqual(juicingPlan(orange, 4, { settings: { juicing: { bagPriceCents: 399 } } }), { bags: 2, bagPriceCents: 399 });
});

test('bags are whole: part of a bag is not a bag', () => {
  const apple = P('apple', 'kg', 250, 450);
  assert.equal(valueBagPlan(apple, 0.5), null); // half a kilo does not fill a 1 kg bag
  assert.deepEqual(valueBagPlan(apple, 1.5), { bagQty: 1, bags: 1, bagPriceCents: 299 });
  assert.deepEqual(valueBagPlan(avocado, 9), { bagQty: 5, bags: 1, bagPriceCents: 299 });
  assert.equal(juicingPlan(orange, 1), null); // 1 kg does not fill a 2 kg juicing bag
  assert.deepEqual(juicingPlan(orange, 3.9), { bags: 1, bagPriceCents: 299 });
  // However much there is, a bag never brings back more than the stock is worth fresh.
  for (const product of [apple, orange, potato, avocado, lemon]) {
    for (const qty of [0.5, 1, 1.5, 2.5, 3.9, 6, 13]) {
      for (const option of allowedOptions({ product, qty, grade: 'A' })) {
        const e = estimateOption({ product, qty, option });
        assert.ok(e.marginGivenUpCents >= 0, `${product.id} ${qty} ${e.key}`);
      }
    }
  }
});

test('a juicing bag must be a real discount on the same weight of fresh fruit', () => {
  const cheapOrange = P('cheap-orange', 'kg', 80, 140, { juicing: true }); // 2 kg fresh is $2.80
  assert.equal(juicingPlan(cheapOrange, 4), null);
  assert.deepEqual(keys(allowedOptions({ product: cheapOrange, qty: 4, grade: 'A' })), ['markdown30', 'markdown50']);
  const juiceLemon = { ...lemon, juicing: true }; // 2 kg is about 15 lemons, $13.69 fresh
  assert.deepEqual(juicingPlan(juiceLemon, 16), { bags: 1, bagPriceCents: 299 });
  assert.equal(juicingPlan(juiceLemon, 15), null); // 1.95 kg
});

test('an item heavier than a bag is not value-bagged unless the product says so', () => {
  const melon = P('melon', 'each', 150, 349, { avgUnitKg: 2 });
  assert.equal(valueBagPlan(melon, 4), null);
  assert.deepEqual(keys(allowedOptions({ product: melon, qty: 4, grade: 'A' })), ['markdown30', 'markdown50']);
  assert.deepEqual(valueBagPlan({ ...melon, valueBag: true }, 4), { bagQty: 1, bags: 4, bagPriceCents: 199 });
  assert.deepEqual(valueBagPlan(avocado, 10), { bagQty: 5, bags: 2, bagPriceCents: 299 });
});

test('grade C can only be dumped', () => {
  assert.deepEqual(allowedOptions({ product: orange, qty: 5, grade: 'C' }), [{ action: 'dump' }]);
  const rec = recommendDisposition({ product: strawberry, qty: 3, grade: 'C' });
  assert.equal(rec.action, 'dump');
  assert.equal(rec.alternatives.length, 1);
  assert.equal(rec.recoveredCents, 0);
  assert.equal(rec.shrinkCents, 600);
  assert.equal(rec.destination, 'bin');
  assert.equal(rec.reason, 'Grade C must be dumped (food safety): $6.00 shrink at cost');
});

test('grade A and B stock is never dumped; ungraded stock is dumped only when expired', () => {
  assert.deepEqual(keys(allowedOptions({ product: orange, qty: 5, grade: 'A' })), ['markdown30', 'markdown50', 'value_bag', 'juicing']);
  assert.deepEqual(keys(allowedOptions({ product: spinach, qty: 5, grade: 'B' })), ['markdown30', 'markdown50']);
  assert.deepEqual(keys(allowedOptions({ product: spinach, qty: 5 })), ['markdown30', 'markdown50']);
  assert.deepEqual(keys(allowedOptions({ product: orange, qty: 5, expired: true })), ['dump']);
  const rec = recommendDisposition({ product: orange, qty: 5, expired: true });
  assert.equal(rec.key, 'dump');
  assert.equal(rec.reason, 'Past its shelf life, must be dumped: $9.00 shrink at cost');
  for (const grade of /** @type {const} */ (['A', 'B'])) {
    for (const product of [orange, potato, spinach, avocado, strawberry]) {
      const rec = recommendDisposition({ product, qty: 6, grade });
      assert.notEqual(rec.action, 'dump', `${product.id} grade ${grade}`);
      assert.equal(rec.alternatives.some((a) => a.action === 'dump'), false);
    }
  }
});

test('estimateOption: recovery = qty x sell x (1 - discount) x sell-through, rounded to cents', () => {
  const md30 = estimateOption({ product: orange, qty: 5, option: { action: 'markdown', discountPct: 30 } });
  assert.equal(md30.recoveredCents, 908); // 1995 x 0.7 x 0.65 = 907.725
  assert.equal(md30.costCents, 900);
  assert.equal(md30.shrinkCents, 0);
  assert.equal(md30.sellValueCents, 1995);
  assert.equal(md30.marginGivenUpCents, 1087);
  assert.equal(md30.destination, 'markdown_area');
  const md50 = estimateOption({ product: orange, qty: 5, option: { action: 'markdown', discountPct: 50 } });
  assert.equal(md50.recoveredCents, 848); // 1995 x 0.5 x 0.85 = 847.875
  // Soft (grade B) stock barely moves at 30% off: sell-through x 0.7.
  const md30b = estimateOption({ product: orange, qty: 5, grade: 'B', option: { action: 'markdown', discountPct: 30 } });
  assert.equal(md30b.recoveredCents, 635); // 1995 x 0.7 x 0.455 = 635.43
  assert.equal(md30b.sellThrough, 0.455);
  const bag = estimateOption({ product: orange, qty: 5, option: { action: 'value_bag' } });
  assert.deepEqual([bag.bags, bag.bagPriceCents, bag.recoveredCents], [5, 199, 796]);
  const juice = estimateOption({ product: orange, qty: 5, option: { action: 'juicing' } });
  assert.deepEqual([juice.bags, juice.bagPriceCents, juice.recoveredCents], [2, 299, 449]); // 448.5
  const dump = estimateOption({ product: orange, qty: 5, option: { action: 'dump' } });
  assert.deepEqual([dump.recoveredCents, dump.shrinkCents, dump.destination], [0, 900, 'bin']);
});

test('estimateOption rejects bad input', () => {
  assert.throws(() => estimateOption({ product: orange, qty: 5, option: /** @type {any} */ ({ action: 'donate' }) }), RangeError);
  assert.throws(() => estimateOption({ product: orange, qty: 5, option: /** @type {any} */ ({ action: 'markdown', discountPct: 40 }) }), RangeError);
  assert.throws(() => estimateOption({ product: orange, qty: 0, option: { action: 'dump' } }), RangeError);
  assert.throws(() => estimateOption({ product: spinach, qty: 5, option: { action: 'juicing' } }), RangeError);
});

test('recommendation picks the allowed option with the highest expected recovery', () => {
  // Grade A oranges: markdown 30% (9.08) beats 50% (8.48), value bags (7.96) and juicing (4.49).
  const orangeRec = recommendDisposition({ product: orange, qty: 5, grade: 'A' });
  assert.equal(orangeRec.key, 'markdown30');
  assert.equal(orangeRec.reason, 'Recommend markdown 30%: recovers ~$9.08 of $9.00 cost (65% expected sell-through)');
  // Soft (grade B) oranges barely move at 30% off (6.35), so 50% off wins.
  const softRec = recommendDisposition({ product: orange, qty: 5, grade: 'B' });
  assert.equal(softRec.key, 'markdown50');
  assert.equal(softRec.reason, 'Recommend markdown 50%: recovers ~$8.48 of $9.00 cost (85% expected sell-through)');
  // Potatoes: 10 x $1.99 value bags (15.92) beat both markdowns; recovery above cost means no shrink.
  const potatoRec = recommendDisposition({ product: potato, qty: 10, grade: 'A' });
  assert.equal(potatoRec.key, 'value_bag');
  assert.equal(potatoRec.shrinkCents, 0);
  assert.equal(potatoRec.reason, 'Recommend value bag (10 × $1.99): recovers ~$15.92 of $15.00 cost (80% expected sell-through)');
  // Cheap juicing apples: no value-bag tier fits, juicing bags (4.49) beat markdowns (4.23).
  const appleRec = recommendDisposition({ product: juiceApple, qty: 4, grade: 'B' });
  assert.equal(appleRec.key, 'juicing');
  assert.equal(appleRec.recoveredCents, 449);
  // With store sell-through where 30% off sells well, markdown 30% wins.
  const store = { settings: { sellThrough: { markdown30: 0.9 } } };
  assert.equal(recommendDisposition({ product: strawberry, qty: 10, grade: 'A', store }).key, 'markdown30');
});

test('by default a light mark (grade A) gets 30% off and soft stock (grade B) gets 50% off', () => {
  for (const product of [spinach, strawberry, broccoli, avocado]) {
    assert.equal(recommendDisposition({ product, qty: 3, grade: 'A' }).key, 'markdown30', `${product.id} grade A`);
    assert.equal(recommendDisposition({ product, qty: 3, grade: 'B' }).key, 'markdown50', `${product.id} grade B`);
  }
});

test('a recovery tie goes to the option that clears more stock (markdown 50% first)', () => {
  const store = { settings: { sellThrough: { markdown30: 0.5, markdown50: 0.7 } } }; // 0.7 x 0.5 = 0.5 x 0.7
  const rec = recommendDisposition({ product: strawberry, qty: 10, grade: 'A', store });
  const [a, b] = rec.alternatives;
  assert.equal(a.recoveredCents, b.recoveredCents);
  assert.equal(rec.key, 'markdown50');
});

test('decideDamaged writes the ledger entry a lead confirms', () => {
  const report = { id: 'R-1', type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 6, grade: 'C' };
  const entry = decideDamaged({ id: 'L-1', report, product: strawberry, option: { action: 'dump' }, decidedBy: 'S01', decidedAt: '2026-12-15T03:00:00Z' });
  assert.deepEqual(entry, {
    id: 'L-1',
    reportId: 'R-1',
    batchId: null,
    productId: 'strawberry',
    zoneId: 'z-berries',
    reason: 'damaged_C',
    action: 'dump',
    discountPct: null,
    bags: null,
    bagPriceCents: null,
    qty: 6,
    unit: 'punnet',
    costCents: 1200,
    recoveredCents: 0,
    shrinkCents: 1200,
    marginGivenUpCents: 2394,
    destination: 'bin',
    decidedBy: 'S01',
    decidedAt: '2026-12-15T03:00:00.000Z',
  });
  const partial = decideDamaged({ id: 'L-2', report: { ...report, grade: 'A' }, product: strawberry, qty: 2, option: { action: 'markdown', discountPct: 30 }, decidedBy: 'S01', decidedAt: '2026-12-15T03:00:00Z' });
  assert.equal(partial.costCents, 400);
  assert.equal(partial.reason, 'damaged_A');
});

test('decideDamaged refuses options the rules do not allow', () => {
  const base = { id: 'L-1', product: strawberry, decidedBy: 'S01', decidedAt: '2026-12-15T03:00:00Z' };
  const report = { id: 'R-1', type: 'damaged', zoneId: 'z-berries', productId: 'strawberry', qty: 6, grade: 'C' };
  assert.throws(() => decideDamaged({ ...base, report, option: { action: 'markdown', discountPct: 50 } }), /not allowed/);
  assert.throws(() => decideDamaged({ ...base, report: { ...report, grade: 'A' }, option: { action: 'dump' } }), /not allowed/);
  assert.throws(() => decideDamaged({ ...base, report: { ...report, grade: 'A' }, option: { action: 'value_bag' } }), /not allowed/);
  assert.throws(() => decideDamaged({ ...base, decidedBy: '', report, option: { action: 'dump' } }), TypeError);
  assert.throws(() => decideDamaged({ ...base, report: { ...report, type: 'gap' }, option: { action: 'dump' } }), TypeError);
  assert.throws(() => decideDamaged({ ...base, report: { ...report, productId: 'orange' }, option: { action: 'dump' } }), RangeError);
});

test('decideStock: date-driven markdowns; only expired stock is dumped without a grade', () => {
  const at = '2026-12-14T20:30:00Z';
  const entry = decideStock({ id: 'L-3', batchId: 'B-1', product: spinach, qty: 10, option: { action: 'markdown', discountPct: 50 }, reason: 'near_expiry', decidedBy: 'S01', decidedAt: at });
  assert.equal(entry.zoneId, 'z-leafy');
  assert.equal(entry.batchId, 'B-1');
  assert.equal(entry.reportId, null);
  assert.equal(entry.recoveredCents, 1483); // 3490 x 0.5 x 0.85 = 1483.25
  const slow = decideStock({ id: 'L-4', product: spinach, zoneId: 'z-markdown', qty: 4, option: { action: 'markdown', discountPct: 30 }, reason: 'slow_seller', decidedBy: 'S01', decidedAt: at });
  assert.equal(slow.batchId, null);
  assert.equal(slow.zoneId, 'z-markdown');
  const expired = decideStock({ id: 'L-5', product: spinach, qty: 3, option: { action: 'dump' }, reason: 'expired', decidedBy: 'S01', decidedAt: at });
  assert.equal(expired.shrinkCents, 540);
  assert.throws(() => decideStock({ id: 'x', product: spinach, qty: 3, option: { action: 'dump' }, reason: 'near_expiry', decidedBy: 'S01', decidedAt: at }), /past its shelf life/);
  // Expired stock is never sold, not even marked down or bagged.
  for (const option of [{ action: 'markdown', discountPct: 50 }, { action: 'markdown', discountPct: 30 }, { action: 'value_bag' }]) {
    assert.throws(() => decideStock({ id: 'x', product: potato, qty: 3, option: /** @type {any} */ (option), reason: 'expired', decidedBy: 'S01', decidedAt: at }), /can only be dumped/);
  }
  assert.throws(() => decideStock({ id: 'x', product: spinach, qty: 3, option: { action: 'dump' }, reason: /** @type {any} */ ('damaged_A'), decidedBy: 'S01', decidedAt: at }), RangeError);
});

test('resolveGap: restock closes it; out_until_delivery parks it until the next delivery', () => {
  const report = { id: 'R-2', type: 'gap', zoneId: 'z-berries', productId: 'strawberry', status: 'open' };
  assert.deepEqual(resolveGap({ report, outcome: 'restock', at: syd('2026-12-15 10:20'), by: 'S05' }), {
    status: 'done',
    outcome: 'restock',
    resolvedAt: syd('2026-12-15 10:20'),
    resolvedBy: 'S05',
  });
  const parked = resolveGap({ report, outcome: 'out_until_delivery', at: syd('2026-12-15 15:00'), by: 'S03', product: strawberry });
  assert.deepEqual(parked, {
    status: 'waiting',
    outcome: 'out_until_delivery',
    refacedAt: syd('2026-12-15 15:00'),
    refacedBy: 'S03',
    expectedDeliveryAt: syd('2026-12-16 06:00'),
    orderNote: 'Out of stock: Strawberries 250 g. Re-faced with neighbouring lines; add to next order.',
  });
  // Restocked from the delivery next morning: done, but it remembers it was out.
  const done = resolveGap({ report: { ...report, ...parked }, outcome: 'restock', at: syd('2026-12-16 06:40'), by: 'S05' });
  assert.equal(done.status, 'done');
  assert.equal(done.outcome, 'out_until_delivery');
  // Store-configured delivery time, and no product to hand.
  const late = resolveGap({ report, outcome: 'out_until_delivery', at: syd('2026-12-15 15:00'), by: 'S03', store: { settings: { delivery: { days: [0, 1, 2, 3, 4, 5, 6], time: '08:30' } } } });
  assert.equal(late.expectedDeliveryAt, syd('2026-12-16 08:30'));
  assert.match(late.orderNote, /^Out of stock: strawberry\./);
  assert.throws(() => resolveGap({ report: { ...report, type: 'price' }, outcome: 'restock', at: syd('2026-12-15 15:00'), by: 'S03' }), TypeError);
  assert.throws(() => resolveGap({ report, outcome: /** @type {any} */ ('dump'), at: syd('2026-12-15 15:00'), by: 'S03' }), RangeError);
  // Somebody has to do it.
  assert.throws(() => resolveGap({ report, outcome: 'restock', at: syd('2026-12-15 15:00'), by: /** @type {any} */ (null) }), TypeError);
  assert.throws(() => resolveGap({ report, outcome: 'out_until_delivery', at: syd('2026-12-15 15:00'), by: '' }), TypeError);
});
