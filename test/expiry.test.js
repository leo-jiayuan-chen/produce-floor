import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EARLY_MARKDOWN_DAYS,
  NEAR_EXPIRY_DAYS,
  actOnMarkdownItem,
  dateRule,
  daysOnShelf,
  daysRemaining,
  markdownList,
  stockOnHand,
  takeOffShelf,
  todaysExpiryList,
} from '../src/domain/expiry.js';
import { MIN_STICKER_KG, allowedOptions, decideStock } from '../src/domain/disposition.js';

// December in Sydney is UTC+11.
const syd = (local) => new Date(`${local.replace(' ', 'T')}:00+11:00`).toISOString();
const store = { timeZone: 'Australia/Sydney' };
// Always trading: daily sales are exactly 24 x hourly, which keeps the sell-through maths exact.
const alwaysOpen = { timeZone: 'Australia/Sydney', settings: { tradingHours: null } };
const NOW = syd('2026-12-15 07:30'); // Tuesday morning markdown walk

const P = (id, name, unit, shelfLifeDays, hourlyUnits, markdownEarly, extra = {}) => ({
  id,
  name,
  unit,
  costCents: 100,
  sellCents: 300,
  shelfLifeDays,
  hourlyUnits,
  markdownEarly,
  zoneId: 'z-test',
  avgUnitKg: unit === 'kg' ? undefined : 0.2,
  ...extra,
});
const spinach = P('spinach', 'English Spinach', 'bunch', 3, 2, true, { costCents: 180 });
const potato = P('potato', 'Washed Potatoes', 'kg', 21, 5, false, { costCents: 150 });
const basil = P('basil', 'Basil', 'bunch', 3, 0.5, true, { costCents: 120 });
const lettuce = P('lettuce', 'Butter Lettuce', 'each', 4, 0.5, false);
const products = [spinach, potato, basil, lettuce];
const batch = (batchId, productId, qty, receivedLocal) => ({ batchId, productId, qty, receivedAt: syd(receivedLocal) });

test('days on shelf follow the local calendar, not 24-hour blocks', () => {
  // Delivered 06:00 Tuesday (19:00 Monday UTC): still day 0 at 23:30 Tuesday.
  assert.equal(daysOnShelf(batch('b', 'spinach', 1, '2026-12-15 06:00'), syd('2026-12-15 23:30'), store), 0);
  // Ten minutes after local midnight it is a day older.
  assert.equal(daysOnShelf(batch('b', 'spinach', 1, '2026-12-14 23:50'), syd('2026-12-15 00:10'), store), 1);
});

test('days remaining = shelf life - days on shelf; 0 is the last day', () => {
  assert.equal(daysRemaining(batch('b', 'spinach', 1, '2026-12-15 06:00'), spinach, NOW, store), 3);
  assert.equal(daysRemaining(batch('b', 'spinach', 1, '2026-12-12 06:00'), spinach, NOW, store), 0);
  assert.equal(daysRemaining(batch('b', 'spinach', 1, '2026-12-11 06:00'), spinach, NOW, store), -1);
});

test('dateRule boundaries', () => {
  assert.equal(NEAR_EXPIRY_DAYS, 1);
  assert.equal(EARLY_MARKDOWN_DAYS, 2);
  assert.deepEqual(dateRule(-1, potato), { reason: 'expired', option: { action: 'dump' } });
  assert.deepEqual(dateRule(0, potato), { reason: 'near_expiry', option: { action: 'markdown', discountPct: 50 } });
  assert.deepEqual(dateRule(1, potato), { reason: 'near_expiry', option: { action: 'markdown', discountPct: 50 } });
  assert.equal(dateRule(2, potato), null);
  assert.deepEqual(dateRule(2, spinach), { reason: 'near_expiry', option: { action: 'markdown', discountPct: 30 } });
  assert.equal(dateRule(3, spinach), null);
});

test('stockOnHand counts arrived, unexpired stock only', () => {
  const batches = [
    batch('b1', 'potato', 0.1, '2026-12-14 06:00'),
    batch('b2', 'potato', 0.2, '2026-12-15 06:00'),
    batch('b3', 'potato', 9, '2026-12-16 06:00'), // tomorrow's delivery
    batch('b4', 'spinach', 4, '2026-12-11 06:00'), // past shelf life
    batch('b5', 'spinach', 6, '2026-12-14 06:00'),
    batch('b6', 'spinach', 0, '2026-12-15 06:00'),
  ];
  assert.equal(stockOnHand({ productId: 'potato', batches, products, now: NOW, store }), 0.3);
  assert.equal(stockOnHand({ productId: 'spinach', batches, products, now: NOW, store }), 6);
  assert.equal(stockOnHand({ productId: 'nope', batches, products, now: NOW, store }), 0);
});

test('markdown list: expired, last day, one day left, and two days left on a fragile line', () => {
  const batches = [
    batch('s-fri', 'spinach', 2, '2026-12-11 06:00'),
    batch('s-sat', 'spinach', 4, '2026-12-12 06:00'),
    batch('s-sun', 'spinach', 6, '2026-12-13 06:00'),
    batch('s-mon', 'spinach', 8, '2026-12-14 06:00'),
    batch('s-tue', 'spinach', 10, '2026-12-15 06:00'),
    batch('p-old', 'potato', 5, '2026-11-25 06:00'), // 20 days of 21
    batch('p-ok', 'potato', 5, '2026-11-27 06:00'), // 3 days left, not fragile
  ];
  const list = markdownList({ batches, products, now: NOW, store });
  const byId = new Map(list.map((i) => [i.batchId, i]));
  assert.deepEqual([...byId.keys()].sort(), ['p-old', 's-fri', 's-mon', 's-sat', 's-sun']);
  assert.equal(byId.get('s-fri')?.text, '2 bunches English Spinach: Past shelf life by 1 day → dump');
  assert.equal(byId.get('s-fri')?.reason, 'expired');
  assert.equal(byId.get('s-sat')?.text, '4 bunches English Spinach: Near expiry: last day → markdown 50%');
  assert.equal(byId.get('s-sun')?.text, '6 bunches English Spinach: Near expiry: 1 day left → markdown 50%');
  assert.equal(byId.get('s-mon')?.text, '8 bunches English Spinach: Near expiry: 2 days left on a fragile line → markdown 30%');
  assert.equal(byId.get('p-old')?.text, '5 kg Washed Potatoes: Near expiry: 1 day left → markdown 50%');
  const mon = /** @type {any} */ (byId.get('s-mon'));
  assert.equal(mon.daysOnShelf, 1);
  assert.equal(mon.daysRemaining, 2);
  assert.equal(mon.atRiskCents, 1440);
  assert.equal(mon.recoveredCents, 1092); // 8 x 300 x 0.7 x 0.65
  assert.equal(mon.shrinkCents, 348);
  assert.equal(mon.daysToSell, null);
  // Sorted by $ at risk, largest first.
  assert.deepEqual(list.map((i) => i.atRiskCents), [...list.map((i) => i.atRiskCents)].sort((a, b) => b - a));
  assert.equal(list[0].batchId, 's-mon');
});

test('loose stock too small to sticker is dumped, and the bin is the only choice', () => {
  const batches = [
    batch('p-tiny', 'potato', 0.1, '2026-11-25 06:00'), // 1 day left, 0.1 kg
    batch('p-edge', 'potato', 0.25, '2026-11-25 06:00'), // 1 day left, exactly the minimum
    batch('s-one', 'spinach', 1, '2026-12-13 06:00'), // a single bunch is still stickered
  ];
  const list = markdownList({ batches, products, now: NOW, store });
  const byId = new Map(list.map((i) => [i.batchId, i]));
  const tiny = /** @type {any} */ (byId.get('p-tiny'));
  assert.deepEqual(tiny.option, { action: 'dump' });
  assert.equal(tiny.reason, 'near_expiry');
  assert.equal(tiny.text, '0.1 kg Washed Potatoes: Near expiry, under 0.25 kg: too little to sticker → dump');
  assert.equal(tiny.recoveredCents, 0);
  assert.equal(tiny.shrinkCents, tiny.atRiskCents);
  assert.deepEqual(byId.get('p-edge')?.option, { action: 'markdown', discountPct: 50 });
  assert.deepEqual(byId.get('s-one')?.option, { action: 'markdown', discountPct: 50 });
  assert.equal(MIN_STICKER_KG, 0.25);
  assert.deepEqual(allowedOptions({ product: potato, qty: 0.1 }), [{ action: 'dump' }]);
  assert.ok(allowedOptions({ product: potato, qty: 0.25 }).length > 1);
  // The dump is accepted as a decision without a damage grade; a bigger batch is not.
  const entry = decideStock({ id: 'L1', product: potato, qty: 0.1, option: { action: 'dump' }, reason: 'near_expiry', decidedBy: 'S01', decidedAt: NOW, store });
  assert.equal(entry.action, 'dump');
  assert.throws(() => decideStock({ id: 'L2', product: potato, qty: 0.25, option: { action: 'dump' }, reason: 'near_expiry', decidedBy: 'S01', decidedAt: NOW, store }), RangeError);
});

test('slow seller: listed only when stock on hand / daily sales is more than the days left', () => {
  // Basil sells 0.5/h x 24 h = 12 bunches a day; delivered today it has 3 days.
  const exact = markdownList({ batches: [batch('b', 'basil', 36, '2026-12-15 06:00')], products, now: NOW, store: alwaysOpen });
  assert.deepEqual(exact, []); // 36 / 12 = 3 days: sells through just in time
  const [over] = markdownList({ batches: [batch('b', 'basil', 37, '2026-12-15 06:00')], products, now: NOW, store: alwaysOpen });
  assert.equal(over.reason, 'slow_seller');
  assert.deepEqual(over.option, { action: 'markdown', discountPct: 30 });
  assert.equal(over.daysToSell, 3.1);
  // Only the one bunch that will not sell in time is marked down.
  assert.equal(over.qty, 1);
  assert.equal(over.batchQty, 37);
  assert.equal(over.atRiskCents, 120);
  assert.equal(over.text, '1 bunch Basil (of 37 bunches): Slow seller: 3.1 days of stock at 12 bunches/day, 3 days left → markdown 30%');
});

test('slow seller uses the real trading hours by default', () => {
  // 0.5/h x 101/7 h a day = 7.21 a day; 29 bunches is 4 days of stock with 3
  // left, so 29 - 21.6 = 7.4, rounded up to 8 bunches, is marked down.
  const [item] = markdownList({ batches: [batch('b', 'basil', 29, '2026-12-15 06:00')], products, now: NOW, store });
  assert.equal(item.text, '8 bunches Basil (of 29 bunches): Slow seller: 4 days of stock at 7.21 bunches/day, 3 days left → markdown 30%');
});

test('slow seller is checked first-in-first-out: the oldest stock is marked down first', () => {
  // Lettuce: 12 a day. Older 30 (3 days left) sells in 2.5 days; the new 20
  // only after 50 / 12 = 4.2 days, but it has 4. 4 days sell 48, so the 2
  // left over are marked down, taken from the old batch.
  const batches = [batch('old', 'lettuce', 30, '2026-12-14 06:00'), batch('new', 'lettuce', 20, '2026-12-15 06:00')];
  const list = markdownList({ batches, products, now: NOW, store: alwaysOpen });
  assert.deepEqual(list.map((i) => [i.batchId, i.qty, i.reason, i.daysToSell]), [['old', 2, 'slow_seller', 4.2]]);
  assert.equal(list[0].text, '2 Butter Lettuce (of 30): Slow seller: 4.2 days of stock at 12/day, newest batch has 4 days left → markdown 30%');
});

test('slow seller: exactly enough days is not slow, even when the quantities add up with float error', () => {
  // 1.6 + 3.2 is 4.800000000000001 in floating point; at 1.6 kg a day that is 3 days, with 3 left.
  const x = P('x', 'Loose Snow Peas', 'kg', 5, 1.6 / 24, false);
  const list = markdownList({
    batches: [batch('a', 'x', 1.6, '2026-12-13 06:00'), batch('b', 'x', 3.2, '2026-12-13 07:00')],
    products: [x],
    now: NOW,
    store: alwaysOpen,
  });
  assert.deepEqual(list, []);
});

test('slow seller: a batch marked down for a middle batch does not call that batch the newest', () => {
  // 10 kg a day. a: 30 kg, 4 days left; b: 25 kg, 5 left; c: today's 10 kg, 10 left.
  // a + b is 5.5 days of stock with 5 left, so 5 kg of a goes; c is not the problem.
  const x = P('x', 'Brown Onions', 'kg', 10, 10 / 24, false);
  const list = markdownList({
    batches: [batch('a', 'x', 30, '2026-12-09 06:00'), batch('b', 'x', 25, '2026-12-10 06:00'), batch('c', 'x', 10, '2026-12-15 06:00')],
    products: [x],
    now: NOW,
    store: alwaysOpen,
  });
  assert.deepEqual(list.map((i) => i.batchId), ['a']);
  assert.equal(list[0].text, '5 kg Brown Onions (of 30 kg): Slow seller: 5.5 days of stock at 10 kg/day, a newer batch has 5 days left → markdown 30%');
});

test('slow seller: older batches go first until the rest sells in time, and a big new batch can go too', () => {
  // Apples: 14 kg a day, 7-day life. 40 kg from 4 days ago (3 left) sells in
  // 2.9 days; today's 65 kg pushes the shelf to 105 kg, 7.5 days with 7 left.
  // 7 days sell 98 kg, so 7 kg of the old batch is marked down.
  const apple = P('apple', 'Apples', 'kg', 7, 14 / 24, false);
  const two = markdownList({
    batches: [batch('a-old', 'apple', 40, '2026-12-11 06:00'), batch('a-new', 'apple', 65, '2026-12-15 06:00')],
    products: [apple],
    now: NOW,
    store: alwaysOpen,
  });
  assert.deepEqual(two.map((i) => [i.batchId, i.qty, i.reason]), [['a-old', 7, 'slow_seller']]);
  // With 120 kg delivered today even the new batch alone is too much: all of
  // the old 40 kg goes, then 120 - 98 = 22 kg of the new batch.
  const both = markdownList({
    batches: [batch('a-old', 'apple', 40, '2026-12-11 06:00'), batch('a-new', 'apple', 120, '2026-12-15 06:00')],
    products: [apple],
    now: NOW,
    store: alwaysOpen,
  });
  assert.deepEqual(both.map((i) => [i.batchId, i.qty]).sort(), [['a-new', 22], ['a-old', 40]]);
  assert.match(both.find((i) => i.batchId === 'a-new').text, /Slow seller: 8\.6 days of stock at 14 kg\/day, 7 days left/);
});

test('slow seller: a batch marked down twice over shows as one row with the total', () => {
  // 10 kg a day, 10-day life. a: 35 kg, 4 days left. b brings the shelf to 55
  // kg with 5 left: 5 kg of a goes. c brings it to 75 kg with 7 left: 5 kg more.
  const x = P('x', 'Brown Onions', 'kg', 10, 10 / 24, false);
  const list = markdownList({
    batches: [batch('a', 'x', 35, '2026-12-09 06:00'), batch('b', 'x', 20, '2026-12-10 06:00'), batch('c', 'x', 25, '2026-12-12 06:00')],
    products: [x],
    now: NOW,
    store: alwaysOpen,
  });
  assert.deepEqual(list.map((i) => [i.batchId, i.qty, i.batchQty]), [['a', 10, 35]]);
  assert.equal(list[0].text, '10 kg Brown Onions (of 35 kg): Slow seller: 7.5 days of stock at 10 kg/day, newest batch has 7 days left → markdown 30%');
});

test('slow seller: a loose excess is stickered as at least a bag worth the sticker', () => {
  // 10 kg a day, 3 days left: 30.1 kg is 0.1 kg over; the bag is 0.25 kg rounded up to 0.3 kg.
  const x = P('x', 'Brown Onions', 'kg', 10, 10 / 24, false);
  const [item] = markdownList({ batches: [batch('a', 'x', 30.1, '2026-12-08 06:00')], products: [x], now: NOW, store: alwaysOpen });
  assert.equal(item.qty, 0.3);
  assert.deepEqual(item.option, { action: 'markdown', discountPct: 30 });
  // 1.24 kg over is stickered as 1.3 kg.
  const [more] = markdownList({ batches: [batch('a', 'x', 31.24, '2026-12-08 06:00')], products: [x], now: NOW, store: alwaysOpen });
  assert.equal(more.qty, 1.3);
});

test("acting on a row books the row's stock and leaves the rest of the batch", () => {
  // Basil 12 a day, 3 days left: 40 bunches, 4 marked down.
  const [part] = markdownList({ batches: [batch('b', 'basil', 40, '2026-12-15 06:00')], products, now: NOW, store: alwaysOpen });
  assert.equal(part.qty, 4);
  const acted = actOnMarkdownItem({ item: part, product: basil, id: 'L1', decidedBy: 'S01', decidedAt: NOW, store: alwaysOpen });
  assert.equal(acted.ledgerEntry.qty, 4);
  assert.equal(acted.ledgerEntry.batchId, 'b');
  assert.equal(acted.ledgerEntry.reason, 'slow_seller');
  assert.equal(acted.left, 36);
  // A whole batch leaves nothing; another allowed option can be chosen.
  const [whole] = markdownList({ batches: [batch('s', 'spinach', 6, '2026-12-13 06:00')], products, now: NOW, store });
  const out = actOnMarkdownItem({ item: whole, product: spinach, option: { action: 'markdown', discountPct: 30 }, id: 'L2', decidedBy: 'S01', decidedAt: NOW, store });
  assert.equal(out.left, 0);
  assert.equal(out.ledgerEntry.discountPct, 30);
});

test('slow seller: days of stock shown are always more than the days left', () => {
  // 37.2 / 12 = 3.1 days; 36.4 / 12 = 3.03 days, shown as 3.1 not 3.
  const [a] = markdownList({ batches: [batch('b', 'basil', 36.4, '2026-12-15 06:00')], products, now: NOW, store: alwaysOpen });
  assert.equal(a.daysToSell, 3.1);
  assert.ok(a.daysToSell > a.daysRemaining);
});

test('slow seller: a line with no trading hours is not listed (no Infinity days)', () => {
  const closed = { timeZone: 'Australia/Sydney', settings: { tradingHours: [{ days: [], start: '07:00', end: '22:00' }] } };
  const list = markdownList({ batches: [batch('b', 'basil', 20, '2026-12-15 06:00')], products, now: NOW, store: closed });
  assert.deepEqual(list, []);
  // Date rules still apply.
  const old = markdownList({ batches: [batch('b', 'basil', 20, '2026-12-13 06:00')], products, now: NOW, store: closed });
  assert.deepEqual(old.map((i) => i.reason), ['near_expiry']);
});

test('stock already on the list does not count against the next batch', () => {
  // The old 40 has 1 day left and goes to markdown; the new 40 then needs 3.3 of its 4 days.
  const batches = [batch('old', 'lettuce', 40, '2026-12-12 06:00'), batch('new', 'lettuce', 40, '2026-12-15 06:00')];
  const list = markdownList({ batches, products, now: NOW, store: alwaysOpen });
  assert.deepEqual(list.map((i) => [i.batchId, i.reason]), [['old', 'near_expiry']]);
});

test('markdown list ignores empty batches, future deliveries and unknown products', () => {
  const batches = [
    batch('empty', 'spinach', 0, '2026-12-12 06:00'),
    batch('future', 'spinach', 5, '2026-12-16 06:00'),
    batch('ghost', 'dragonfruit', 5, '2026-12-01 06:00'),
  ];
  assert.deepEqual(markdownList({ batches, products, now: NOW, store }), []);
  assert.equal(todaysExpiryList, markdownList);
});

test('damaged stock comes out of the oldest stock on sale, never out of stock not in yet or past its life', () => {
  const batches = [
    batch('new', 'spinach', 10, '2026-12-15 06:00'),
    batch('old', 'spinach', 4, '2026-12-14 06:00'),
    batch('dead', 'spinach', 9, '2026-12-10 06:00'), // past its 3 days
    batch('later', 'spinach', 9, '2026-12-16 06:00'), // tomorrow's delivery
    batch('spud', 'potato', 20, '2026-12-14 06:00'),
  ];
  const left = (out) => Object.fromEntries(out.map((b) => [b.batchId, b.qty]));
  assert.deepEqual(left(takeOffShelf({ batches, product: spinach, qty: 6, now: NOW, store })), { new: 8, old: 0, dead: 9, later: 9, spud: 20 });
  // More than is on sale takes what there is; the input is not changed.
  assert.deepEqual(left(takeOffShelf({ batches, product: spinach, qty: 99, now: NOW, store })), { new: 0, old: 0, dead: 9, later: 9, spud: 20 });
  assert.equal(batches[0].qty, 10);
  assert.equal(takeOffShelf({ batches, product: potato, qty: 2.3, now: NOW, store })[4].qty, 17.7);
});
