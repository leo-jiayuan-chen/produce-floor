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
  assert.deepEqual(reportFromText('Price tag missing', ctx).missing, ['where on the floor', 'which product']);
  assert.deepEqual(reportFromText('Spill somewhere', ctx).missing, ['where on the floor']);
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
  assert.match(missingFields(base(loose, 200.5), ctx)[0], /up to 200 kg/);
  assert.deepEqual(missingFields(base(each, 300), ctx), []);
  assert.match(missingFields(base(each, 301), ctx)[0], /up to 300 whole items/);
  assert.match(missingFields(base(each, 2.5), ctx)[0], /whole items/);
  assert.match(missingFields(base(each, 15000000000000), ctx)[0], /split anything bigger/);
  assert.match(reportFromText(`15000000000000 punnets strawberries mouldy`, ctx).missing.join(' '), /split anything bigger/);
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
