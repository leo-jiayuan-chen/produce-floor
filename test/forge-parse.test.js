import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore } from '../src/domain/seed.js';
import { triage } from '../src/domain/triage.js';
import { findProduct, missingFields, panelFields, reportFromPanel, reportFromRequest, reportFromText } from '../src/forge/parse.js';

const NOW = '2026-12-02T03:15:00.000Z';
const ctx = createDemoStore({ now: NOW });

test('a full damage report parses from plain text and triages', () => {
  const { report, missing } = reportFromText('6 punnets of strawberries gone mouldy in the berry chiller', ctx);
  assert.deepEqual(missing, []);
  assert.equal(report.type, 'damaged');
  assert.equal(report.productId, 'strawberry');
  assert.equal(report.zoneId, 'z-berries');
  assert.equal(report.qty, 6);
  assert.equal(report.grade, 'C');
  const out = triage({ id: 'PD-1', createdAt: NOW, ...report }, { ...ctx, now: NOW });
  assert.equal(out.priority, 'P2');
});

test('an explicit grade and a decimal quantity win over word hints', () => {
  const { report } = reportFromText('Bananas split, 4,5 kg, grade a', ctx);
  assert.equal(report.productId, 'banana');
  assert.equal(report.qty, 4.5);
  assert.equal(report.grade, 'A');
});

test('pack sizes in product names are not read as the quantity', () => {
  const { report } = reportFromText('Salad Mix 200 g bags squashed, 3 bags', ctx);
  assert.equal(report.productId, 'salad-bag');
  assert.equal(report.qty, 3);
  assert.equal(report.grade, undefined);
  assert.deepEqual(reportFromText('Salad Mix 200 g squashed', ctx).missing, ['how much (quantity)', 'how bad (grade A cosmetic, B soft, C mould or rot)']);
});

test('gaps, price tags and hazards each get their own fields', () => {
  const gap = reportFromText('Avocado gap, 3 facings empty', ctx);
  assert.deepEqual(gap.missing, []);
  assert.equal(gap.report.type, 'gap');
  assert.equal(gap.report.facingsEmpty, 3);

  const price = reportFromText('Nectarines ticket shows the wrong price', ctx);
  assert.equal(price.report.type, 'price');
  assert.equal(price.report.issue, 'wrong_price');
  assert.equal(reportFromText('No price tag on the lemons', ctx).report.issue, 'missing');
  assert.equal(reportFromText('Label for the wrong product on cos', ctx).report.issue, 'wrong_product');

  const hazard = reportFromText('Water on the floor by the leafy greens, slippery', ctx);
  assert.deepEqual(hazard.missing, []);
  assert.equal(hazard.report.type, 'hazard');
  assert.equal(hazard.report.zoneId, 'z-leafy');
  assert.equal(hazard.report.kind, 'wet_floor');
  assert.equal(hazard.report.productId, undefined);
  assert.equal(reportFromText('Broken crate in front of the potatoes', ctx).report.kind, 'broken_crate');
});

test('leaking punnets are damage, not a wet floor', () => {
  const { report } = reportFromText('Blueberries leaking, 4 punnets', ctx);
  assert.equal(report.type, 'damaged');
  assert.equal(report.grade, 'C');
});

test('the longest product name wins', () => {
  assert.equal(findProduct('cherry tomatoes split', ctx.products).id, 'cherry-tomato');
  assert.equal(findProduct('cherries bruised', ctx.products).id, 'cherry');
  assert.equal(findProduct('baby spinach bags', ctx.products).id, 'spinach-bag');
  assert.equal(findProduct('english spinach', ctx.products).id, 'spinach');
  assert.equal(findProduct('sweet potatoes', ctx.products).id, 'sweet-potato');
  assert.equal(findProduct('watermelon quarter', ctx.products).id, 'watermelon');
  assert.equal(findProduct('nothing here', ctx.products), undefined);
});

test('vague text lists what is missing in plain words', () => {
  assert.deepEqual(reportFromText('Something is off in aisle 3', ctx).missing, ['what happened (damaged stock, empty gap, price tag or hazard)']);
  assert.deepEqual(reportFromText('Price tag missing', ctx).missing, ['which zone', 'which product']);
  assert.deepEqual(reportFromText('Spill somewhere', ctx).missing, ['which zone']);
});

test('panel values are coerced and fill the zone from the product', () => {
  const { report, missing } = reportFromPanel({ report: { type: 'damaged', productId: 'gala', qty: '2.5', grade: 'B', junk: 1 } }, ctx);
  assert.deepEqual(missing, []);
  assert.deepEqual(report, { type: 'damaged', productId: 'gala', qty: 2.5, grade: 'B', zoneId: 'z-apples' });
  assert.deepEqual(missingFields({ type: 'gap', zoneId: 'z-apples', productId: 'gala', facingsEmpty: 1.5 }, ctx), ['how many facings are empty (a whole number up to 50)']);
});

test('a quantity too big for one report is asked again, not triaged', () => {
  const loose = ctx.products.find((p) => p.unit === 'kg');
  const each = ctx.products.find((p) => p.unit !== 'kg');
  const base = (p, qty) => ({ type: 'damaged', zoneId: p.zoneId, productId: p.id, grade: 'B', qty });
  assert.deepEqual(missingFields(base(loose, 200), ctx), []);
  assert.equal(missingFields(base(loose, 200.5), ctx)[0], 'how much: 200.5 kg is over the 200 kg one report can take, so check the number');
  assert.equal(missingFields(base(loose, 5000), ctx)[0], 'how much: 5000 kg is over the 200 kg one report can take, so check the number');
  assert.deepEqual(missingFields(base(each, 300), ctx), []);
  assert.match(missingFields(base(each, 301), ctx)[0], /^how much: 301 \S+ is over the 300 \S+ one report can take, so check the number$/);
  assert.equal(missingFields(base(ctx.products.find((p) => p.unit === 'each'), 400), ctx)[0], 'how much: 400 items is over the 300 items one report can take, so check the number');
  assert.equal(missingFields(base(each, 2.5), ctx)[0], 'how many (a whole number)');
  assert.match(missingFields(base(each, 15000000000000), ctx)[0], /check the number/);
  assert.match(reportFromText(`15000000000000 punnets strawberries mouldy`, ctx).missing.join(' '), /check the number/);
});

test('the panel wins, and text only fills what the panel left out', () => {
  const full = reportFromRequest({ panel: { type: 'price', zoneId: 'z-citrus', productId: 'lemon', issue: 'missing' }, text: 'mouldy bananas' }, ctx);
  assert.equal(full.source, 'panel');
  assert.equal(full.report.productId, 'lemon');

  const partial = reportFromRequest({ panel: { type: 'damaged', zoneId: 'z-berries', productId: 'strawberry' }, text: 'Strawberries 6 punnets mouldy' }, ctx);
  assert.equal(partial.source, 'panel+text');
  assert.deepEqual(partial.missing, []);
  assert.equal(partial.report.qty, 6);

  const clash = reportFromRequest({ panel: { type: 'gap', zoneId: 'z-berries', productId: 'strawberry' }, text: 'Strawberries 6 punnets mouldy grade c' }, ctx);
  assert.equal(clash.report.type, 'gap');
  assert.equal(clash.report.grade, undefined);
  assert.deepEqual(clash.missing, []);

  assert.equal(reportFromRequest({ text: 'Avocado gap' }, ctx).source, 'text');
});

test('a submitted panel value reads the same as a plain one', () => {
  const stored = { fields: [{ key: 'pd', value: 1 }, { key: 'type', value: 'hazard' }, { key: 'zoneId', value: 'z-leafy' }, { key: 'kind', value: 'spill' }, { value: 'no key' }] };
  assert.deepEqual(panelFields(stored), { pd: 1, type: 'hazard', zoneId: 'z-leafy', kind: 'spill' });
  assert.deepEqual(panelFields({ pd: 1, report: { type: 'gap' } }), { type: 'gap', pd: 1 });
  assert.deepEqual(panelFields(null), {});
  const { report, missing } = reportFromPanel(stored, ctx);
  assert.deepEqual(missing, []);
  assert.deepEqual(report, { type: 'hazard', zoneId: 'z-leafy', kind: 'spill' });
});

// Round 2 mutation tests (test/MUTATIONS.md, rows 64-214).

test('a facings count stored as text is read as a number', () => {
  const { report, missing } = reportFromPanel({ pd: 1, type: 'gap', productId: 'avocado', facingsEmpty: '3' }, ctx);
  assert.deepEqual(missing, []);
  assert.equal(report.facingsEmpty, 3);
});

test('a hazard sits where the reporter says, not where a product it mentions is sold', () => {
  const { report, missing } = reportFromText('Broken crate at the leafy multideck, potatoes all over the floor', ctx);
  assert.deepEqual(missing, []);
  assert.equal(report.type, 'hazard');
  assert.equal(report.kind, 'broken_crate');
  assert.equal(report.zoneId, 'z-leafy');
  assert.equal(report.productId, undefined);
});

test('damaged stock is filed under the product\'s own zone, wherever it was found', () => {
  const { report, missing } = reportFromText('Lemons gone mouldy, 2 of them, left on the markdown shelf', ctx);
  assert.deepEqual(missing, []);
  assert.equal(report.productId, 'lemon');
  assert.equal(report.zoneId, 'z-citrus');
});

test('hazard kinds: spilt is a spill, broken glass is just a hazard', () => {
  assert.equal(reportFromText('Spilt grapes near the bananas', ctx).report.kind, 'spill');
  assert.equal(reportFromText('Smashed watermelon on the floor, slippery', ctx).report.kind, 'spill');
  assert.equal(reportFromText('Broken glass by the potatoes', ctx).report.kind, 'other');
});

test('the plain questions hold at the edges: no quantity, and 1 to 50 facings', () => {
  assert.deepEqual(missingFields({ type: 'damaged', zoneId: 'z-apples', productId: 'gala', grade: 'B', qty: 0 }, ctx), ['how much (quantity)']);
  const gap = (facingsEmpty) => missingFields({ type: 'gap', zoneId: 'z-apples', productId: 'gala', facingsEmpty }, ctx);
  assert.deepEqual(gap(50), []);
  assert.deepEqual(gap(51), ['how many facings are empty (a whole number up to 50)']);
  assert.deepEqual(gap(0), ['how many facings are empty (a whole number up to 50)']);
});

test('with a half-filled panel the panel wins field by field, and a different type drops the text\'s own details', () => {
  const picked = reportFromRequest({ panel: { type: 'damaged', productId: 'gala' }, text: '3 kg cripps pink apples bruised' }, ctx);
  assert.equal(picked.source, 'panel+text');
  assert.deepEqual(picked.missing, []);
  assert.equal(picked.report.productId, 'gala');
  assert.equal(picked.report.qty, 3);
  assert.equal(picked.report.grade, 'B');

  const clash = reportFromRequest({ panel: { type: 'gap', zoneId: 'z-berries' }, text: 'Strawberries 6 punnets mouldy grade c' }, ctx);
  assert.equal(clash.source, 'panel+text');
  assert.equal(clash.report.type, 'gap');
  assert.equal(clash.report.productId, 'strawberry');
  assert.equal(clash.report.qty, undefined);
  assert.equal(clash.report.grade, undefined);
  assert.deepEqual(clash.missing, []);
});

test('a generic word like "apples" does not pick one product out of several', () => {
  assert.equal(findProduct('apples bruised', ctx.products), undefined);
  assert.deepEqual(reportFromText('apples bruised, 2 kg', ctx).missing, ['which product']);
});

// Fixes after the live Rovo run of 12/9 (.notes/rovo-run-1209.md).

test('plain ways of saying a shelf is empty are read as a gap', () => {
  for (const said of ['no more avocados on the shelf', 'avocados none left', 'avocados all sold out', 'we have run out of avocados', 'out of avocados', 'avocado shelf is empty', 'nothing left of the avocados']) {
    const { report } = reportFromText(said, ctx);
    assert.equal(report.type, 'gap', said);
    assert.equal(report.productId, 'avocado', said);
  }
  // Out of date is old stock, not an empty shelf.
  assert.equal(reportFromText('6 punnets of strawberries out of date and mouldy', ctx).report.type, 'damaged');
});

test('a zone named apart from the product\'s own is noted, and the product\'s zone is used', () => {
  const out = reportFromText('no more avocados on the shelf in tropical', ctx);
  assert.deepEqual(out.missing, []);
  assert.equal(out.report.zoneId, 'z-tomato');
  assert.equal(out.note, 'Filed under Tomatoes & Avocados, the zone for Hass Avocados, not Bananas & Tropical.');
  // The product's own name is not another zone ("salad" in a salad mix), and the right zone says nothing.
  assert.equal(reportFromText('Salad Mix 200 g bags squashed, 3 bags, grade b', ctx).note, undefined);
  assert.equal(reportFromText('6 punnets of strawberries gone mouldy in the berry chiller', ctx).note, undefined);
});

test('zone words people use: salad cooler, salad veg, bagged salad, punnet fridge', () => {
  const zoneOf = (said) => reportFromText(said, ctx).report.zoneId;
  assert.equal(zoneOf('wet floor near the salad cooler'), 'z-herbs');
  assert.equal(zoneOf('wet floor by the salad veg'), 'z-leafy');
  assert.equal(zoneOf('spill in front of the bagged salads'), 'z-prepacked');
  assert.equal(zoneOf('puddle by the punnet fridge'), 'z-berries');
  assert.equal(zoneOf('broken crate by the spuds'), 'z-ground');
  assert.equal(zoneOf('water in front of the yellow stickers'), 'z-markdown');
  // A bare chiller or multideck could be any of four: ask.
  assert.deepEqual(reportFromText('wet floor in front of the chiller', ctx).missing, ['which zone']);
  assert.deepEqual(reportFromText('water on the floor by the multideck', ctx).missing, ['which zone']);
});

test('a hazard asks only which zone', () => {
  const { report, missing } = reportFromText('there is a puddle in the aisle', ctx);
  assert.equal(report.type, 'hazard');
  assert.deepEqual(missing, ['which zone']);
  // A panel hazard of no known kind is just a hazard.
  assert.deepEqual(reportFromPanel({ pd: 1, type: 'hazard', zoneId: 'z-leafy' }, ctx), { report: { type: 'hazard', zoneId: 'z-leafy', kind: 'other' }, missing: [] });
  const merged = reportFromRequest({ panel: { pd: 1, type: 'hazard' }, text: '6 punnets of strawberries mouldy in berries' }, ctx);
  assert.equal(merged.report.kind, 'other');
  assert.deepEqual(merged.missing, []);
});

test('a quantity in a unit the product is not sold in is asked again, not guessed', () => {
  const hands = reportFromText('8 hands of bananas bruised', ctx);
  assert.equal(hands.report.qty, undefined);
  assert.deepEqual(hands.missing, ['how much in kg ("8 hands" is not a weight)']);
  assert.equal(reportFromText('8 bananas bruised', ctx).missing[0], 'how much in kg ("8 bananas" is not a weight)');
  // A weight, or a bare number after being asked, is taken as it is.
  assert.equal(reportFromText('bananas bruised, 8 kg', ctx).report.qty, 8);
  assert.equal(reportFromText('bananas bruised\n8', ctx).report.qty, 8);
  assert.equal(reportFromText('8 hands of bananas bruised\n3.5 kilos', ctx).report.qty, 3.5);
  // Bay and aisle numbers are places, not quantities.
  assert.deepEqual(reportFromText('bananas bruised in bay 4', ctx).missing, ['how much (quantity)']);
  assert.equal(reportFromText('strawberries in bay 2, 6 punnets mouldy', ctx).report.qty, 6);
  // A number with the product's unit beats a loose one.
  assert.equal(reportFromText('about 10 strawberries gone mouldy, 2 punnets', ctx).report.qty, 2);
  // A weight for something counted is asked as a count.
  assert.deepEqual(reportFromText('2 kg of strawberries mouldy', ctx).missing, ['how many punnets ("2 kg" is not a count)']);
  assert.deepEqual(reportFromText('2 kg of avocados bruised', ctx).missing, ['how many items ("2 kg" is not a count)']);
  // The same question when the text only fills in a half-filled panel.
  const merged = reportFromRequest({ panel: { pd: 1, type: 'damaged', productId: 'banana', grade: 'B' }, text: '8 hands' }, ctx);
  assert.deepEqual(merged.missing, ['how much in kg ("8 hands" is not a weight)']);
  const weighed = reportFromRequest({ panel: { pd: 1, type: 'damaged', productId: 'banana', grade: 'B' }, text: 'about 8 kg' }, ctx);
  assert.deepEqual(weighed.missing, []);
  assert.equal(weighed.report.qty, 8);
  // Text of another type still adds nothing to the panel's damage, not even a weight.
  assert.equal(reportFromRequest({ panel: { pd: 1, type: 'damaged', productId: 'banana', grade: 'B' }, text: 'banana gap, 3 facings' }, ctx).report.qty, undefined);
  const priced = reportFromRequest({ panel: { pd: 1, type: 'damaged', productId: 'banana', grade: 'B' }, text: 'the tag shows the wrong price for 2 kg' }, ctx);
  assert.equal(priced.report.qty, undefined);
  assert.deepEqual(priced.missing, ['how much (quantity)']);
});

test('everyday ways of saying it: where stock came from, light marks, water on the floor, a label on damaged stock', () => {
  const read = (said) => reportFromText(said, ctx).report;
  assert.deepEqual(read('pulled 6 mouldy punnets of strawberries out of the berry chiller'),
    { type: 'damaged', productId: 'strawberry', zoneId: 'z-berries', grade: 'C', qty: 6 });
  assert.equal(read('took 4 soft avocados out of the display').type, 'damaged');
  assert.equal(read('took 4 soft avocados off the shelf').grade, 'B', 'off the shelf is not gone off');
  assert.equal(read('strawberries gone off, 3 punnets').grade, 'C');
  assert.equal(read('4 kg gala apples, light bruising').grade, 'A');
  assert.equal(read('4 kg gala apples, bruising').grade, 'B');
  assert.equal(read('6 punnets of strawberries mouldy, best before on the label is today').type, 'damaged');
  assert.equal(read('Label for the wrong product on cos').type, 'price');
  for (const said of ['the chiller in herbs is leaking, floor is wet', 'water leaking from the salad multideck onto the floor']) {
    assert.deepEqual(read(said), { type: 'hazard', zoneId: 'z-herbs', kind: 'wet_floor' }, said);
  }
  assert.equal(read('Blueberries leaking, 4 punnets').type, 'damaged', 'no floor: still damage');
  assert.equal(read('out of avocados').type, 'gap');
});

test('halves, times of day and thousands are read as people mean them', () => {
  const read = (said) => reportFromText(said, ctx);
  assert.equal(read('1/2 kg bananas bruised').report.qty, 0.5);
  assert.equal(read('1 1/2 kg bananas bruised').report.qty, 1.5);
  assert.equal(read('at 9am, strawberries mouldy, 6 of them').report.qty, 6);
  assert.equal(read('found at 14:30: strawberries mouldy, 6 punnets').report.qty, 6);
  const big = read('1,500 kg bananas bruised');
  assert.equal(big.report.qty, 1500);
  assert.match(big.missing.join(), /over the 200 kg/);
  assert.deepEqual(read('1/2 punnet strawberries mouldy').missing, ['how many (a whole number)']);
});
