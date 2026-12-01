import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  averageTradingHoursPerDay,
  getSettings,
  nextDeliveryAt,
  storeTimeZone,
  tradingMinutesBetween,
} from '../src/domain/store.js';

// December in Sydney is UTC+11.
const syd = (local) => new Date(`${local.replace(' ', 'T')}:00+11:00`).toISOString();
const store = { id: 's', name: 'Test', timeZone: 'Australia/Sydney' };

test('defaults are frozen and match the spec', () => {
  assert.equal(Object.isFrozen(DEFAULT_SETTINGS), true);
  assert.equal(Object.isFrozen(DEFAULT_SETTINGS.slaMinutes), true);
  const s = getSettings(null);
  assert.deepEqual(s.slaMinutes, { P1: 10, P2: 30, P3: 60, P4: 1440 });
  assert.equal(s.priceSlaMinutes, 240);
  assert.equal(s.damagedAtRiskP2Cents, 5000);
  assert.deepEqual(s.duplicateWindowMinutes, { hazard: 30, damaged: 120, gap: 240, price: 1440 });
  assert.deepEqual(s.valueBag.tiersCents, [199, 299]);
  assert.deepEqual(s.delivery, { days: [0, 1, 2, 3, 4, 5, 6], time: '06:00' });
});

test('getSettings merges nested objects one level deep and replaces arrays', () => {
  const s = getSettings({
    settings: /** @type {any} */ ({
      slaMinutes: { P1: 5 },
      peakWindows: [{ days: [0], start: '10:00', end: '11:00' }],
      extra: 'kept',
    }),
  });
  assert.deepEqual(s.slaMinutes, { P1: 5, P2: 30, P3: 60, P4: 1440 });
  assert.deepEqual(s.peakWindows, [{ days: [0], start: '10:00', end: '11:00' }]);
  assert.equal(/** @type {any} */ (s).extra, 'kept');
  assert.equal(s.priceSlaMinutes, 240);
});

test('storeTimeZone defaults to Sydney', () => {
  assert.equal(storeTimeZone(undefined), 'Australia/Sydney');
  assert.equal(storeTimeZone({ timeZone: 'Australia/Perth' }), 'Australia/Perth');
});

test('tradingMinutesBetween counts open hours only', () => {
  // Tuesday: open 07:00-22:00.
  assert.equal(tradingMinutesBetween(syd('2026-12-15 06:00'), syd('2026-12-15 08:00'), store), 60);
  // Overnight: 21:30-22:00 Tuesday and 07:00-07:30 Wednesday.
  assert.equal(tradingMinutesBetween(syd('2026-12-15 21:30'), syd('2026-12-16 07:30'), store), 60);
  // A whole week is 101 trading hours.
  assert.equal(tradingMinutesBetween(syd('2026-12-14 00:00'), syd('2026-12-21 00:00'), store), 101 * 60);
  assert.equal(tradingMinutesBetween(syd('2026-12-15 10:00'), syd('2026-12-15 09:00'), store), 0);
});

test('tradingMinutesBetween: always trading, and trading hours past midnight', () => {
  const always = { ...store, settings: { tradingHours: null } };
  assert.equal(tradingMinutesBetween(syd('2026-12-15 21:30'), syd('2026-12-16 07:30'), always), 600);
  const lateNight = { ...store, settings: { tradingHours: [{ days: [2], start: '20:00', end: '02:00' }] } };
  // Tuesday 20:00 to Wednesday 02:00, measured from Wednesday 00:00 to 03:00.
  assert.equal(tradingMinutesBetween(syd('2026-12-16 00:00'), syd('2026-12-16 03:00'), lateNight), 120);
});

test('averageTradingHoursPerDay', () => {
  assert.equal(averageTradingHoursPerDay(store), 101 / 7);
  assert.equal(averageTradingHoursPerDay({ settings: { tradingHours: [] } }), 24);
  assert.equal(averageTradingHoursPerDay({ settings: { tradingHours: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '22:00', end: '02:00' }] } }), 4);
});

test('nextDeliveryAt is strictly after now, default daily at 06:00', () => {
  assert.equal(nextDeliveryAt(syd('2026-12-15 05:59'), store).toISOString(), syd('2026-12-15 06:00'));
  assert.equal(nextDeliveryAt(syd('2026-12-15 06:00'), store).toISOString(), syd('2026-12-16 06:00'));
  assert.equal(nextDeliveryAt(syd('2026-12-15 17:00'), store).toISOString(), syd('2026-12-16 06:00'));
});

test('nextDeliveryAt follows a configured schedule', () => {
  const twiceAWeek = { ...store, settings: { delivery: { days: [1, 4], time: '05:30' } } };
  assert.equal(nextDeliveryAt(syd('2026-12-15 12:00'), twiceAWeek).toISOString(), syd('2026-12-17 05:30')); // Tue -> Thu
  assert.equal(nextDeliveryAt(syd('2026-12-17 05:30'), twiceAWeek).toISOString(), syd('2026-12-21 05:30')); // Thu -> Mon
  const none = { ...store, settings: { delivery: { days: [], time: '06:00' } } };
  assert.throws(() => nextDeliveryAt(syd('2026-12-15 12:00'), none), RangeError);
});
