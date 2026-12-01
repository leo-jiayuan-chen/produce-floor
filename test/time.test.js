import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToKey,
  addMinutes,
  dateKeyFromDayNumber,
  dayNumber,
  formatHHMM,
  formatLocal,
  inWeeklyWindow,
  inWeeklyWindowParts,
  localDayNumber,
  localParts,
  localToUtc,
  minutesBetween,
  parseHHMM,
  toDate,
  toIso,
  weekdayOfDayNumber,
} from '../src/domain/time.js';

// December in Sydney is daylight time (UTC+11), so these are fixed offsets.
const syd = (local) => new Date(`${local.replace(' ', 'T')}:00+11:00`).toISOString();

test('localParts reads wall-clock time in the store time zone', () => {
  const p = localParts(syd('2026-12-15 14:05'), 'Australia/Sydney');
  assert.equal(p.dateKey, '2026-12-15');
  assert.equal(p.hour, 14);
  assert.equal(p.minute, 5);
  assert.equal(p.minutes, 14 * 60 + 5);
  assert.equal(p.weekday, 2); // Tuesday
  // Same instant in UTC is still the morning of the 15th.
  assert.equal(localParts(syd('2026-12-15 14:05'), 'UTC').hour, 3);
});

test('localParts defaults to Australia/Sydney and crosses midnight on the local calendar', () => {
  // 13:30 UTC on the 15th is 00:30 on Wednesday the 16th in Sydney.
  const p = localParts('2026-12-15T13:30:00.000Z');
  assert.equal(p.dateKey, '2026-12-16');
  assert.equal(p.weekday, 3);
  assert.equal(p.minutes, 30);
});

test('localParts returns a fresh copy each time (cache cannot be corrupted)', () => {
  const a = localParts('2026-12-15T03:00:00.000Z');
  a.hour = 99;
  assert.equal(localParts('2026-12-15T03:00:00.000Z').hour, 14);
});

test('toDate accepts Date, ISO string and epoch ms, and rejects anything else', () => {
  const d = new Date('2026-12-15T03:00:00.000Z');
  const copy = toDate(d);
  assert.notEqual(copy, d);
  assert.equal(copy.getTime(), d.getTime());
  assert.equal(toDate(d.getTime()).toISOString(), d.toISOString());
  assert.equal(toIso('2026-12-15T03:00:00Z'), '2026-12-15T03:00:00.000Z');
  assert.throws(() => toDate('not a date'), TypeError);
  assert.throws(() => toDate(/** @type {any} */ ({})), TypeError);
  assert.throws(() => toDate(/** @type {any} */ (undefined)), TypeError);
});

test('day numbers and weekdays are time-zone free', () => {
  assert.equal(dayNumber('1970-01-01'), 0);
  assert.equal(weekdayOfDayNumber(0), 4); // Thursday
  assert.equal(weekdayOfDayNumber(-1), 3); // Wednesday 31 Dec 1969
  assert.equal(weekdayOfDayNumber(dayNumber('2026-11-28')), 6); // Saturday
  assert.equal(dateKeyFromDayNumber(dayNumber('2026-12-15')), '2026-12-15');
  assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToKey('2026-03-01', -1), '2026-02-28');
  assert.throws(() => dayNumber('15/12/2026'), TypeError);
  assert.equal(localDayNumber(syd('2026-12-16 00:30')), dayNumber('2026-12-16'));
});

test('localToUtc turns a local wall time into an instant, across DST changes', () => {
  assert.equal(localToUtc('2026-12-15', 14 * 60).toISOString(), '2026-12-15T03:00:00.000Z');
  // Minutes past 24:00 roll into the next day.
  assert.equal(localToUtc('2026-12-15', 24 * 60 + 30).toISOString(), '2026-12-15T13:30:00.000Z');
  // 4 Oct 2026: clocks go forward at 02:00. 06:00 is already daylight time (+11).
  assert.equal(localToUtc('2026-10-04', 6 * 60).toISOString(), '2026-10-03T19:00:00.000Z');
  // 00:30 that morning is still standard time (+10).
  assert.equal(localToUtc('2026-10-04', 30).toISOString(), '2026-10-03T14:30:00.000Z');
  // 02:30 does not exist that day; it resolves to 03:30 daylight time.
  assert.equal(localToUtc('2026-10-04', 150).toISOString(), '2026-10-03T16:30:00.000Z');
  // 5 Apr 2026: back to standard time (+10).
  assert.equal(localToUtc('2026-04-05', 6 * 60).toISOString(), '2026-04-04T20:00:00.000Z');
  assert.equal(localToUtc('2026-12-15', 0, 'UTC').toISOString(), '2026-12-15T00:00:00.000Z');
});

test('parseHHMM and formatHHMM', () => {
  assert.equal(parseHHMM('00:00'), 0);
  assert.equal(parseHHMM('14:30'), 870);
  assert.equal(parseHHMM('24:00'), 1440);
  for (const bad of ['24:01', '7:00', '12:60', '', 'noon']) assert.throws(() => parseHHMM(bad), TypeError, bad);
  assert.equal(formatHHMM(870), '14:30');
  assert.equal(formatHHMM(1440), '00:00');
  assert.equal(formatHHMM(-30), '23:30');
});

test('weekly window: start inclusive, end exclusive', () => {
  const peak = { days: [1, 2, 3, 4, 5], start: '16:00', end: '18:30' };
  assert.equal(inWeeklyWindowParts(peak, 2, 16 * 60), true);
  assert.equal(inWeeklyWindowParts(peak, 2, 16 * 60 - 1), false);
  assert.equal(inWeeklyWindowParts(peak, 2, 18 * 60 + 29), true);
  assert.equal(inWeeklyWindowParts(peak, 2, 18 * 60 + 30), false);
  assert.equal(inWeeklyWindowParts(peak, 6, 17 * 60), false);
});

test('weekly window that crosses midnight belongs to the day it starts on', () => {
  const nightFill = { days: [0], start: '22:00', end: '04:00' }; // Sunday night
  assert.equal(inWeeklyWindowParts(nightFill, 0, 22 * 60), true);
  assert.equal(inWeeklyWindowParts(nightFill, 1, 3 * 60 + 59), true); // Monday 03:59
  assert.equal(inWeeklyWindowParts(nightFill, 1, 4 * 60), false); // Monday 04:00
  assert.equal(inWeeklyWindowParts(nightFill, 0, 2 * 60), false); // early Sunday is Saturday's night
  assert.equal(inWeeklyWindowParts(nightFill, 1, 22 * 60), false);
});

test('inWeeklyWindow uses the instant in the given zone', () => {
  const saturdayPeak = { days: [6], start: '09:00', end: '12:00' };
  assert.equal(inWeeklyWindow(saturdayPeak, syd('2026-11-28 09:40')), true);
  assert.equal(inWeeklyWindow(saturdayPeak, syd('2026-11-28 12:00')), false);
  // 09:40 Sydney is 22:40 Friday in UTC: outside the window there.
  assert.equal(inWeeklyWindow(saturdayPeak, syd('2026-11-28 09:40'), 'UTC'), false);
});

test('addMinutes, minutesBetween and formatLocal', () => {
  assert.equal(addMinutes('2026-12-15T03:00:00Z', 30).toISOString(), '2026-12-15T03:30:00.000Z');
  assert.equal(minutesBetween('2026-12-15T03:00:00Z', '2026-12-15T02:00:00Z'), -60);
  assert.equal(formatLocal('2026-12-15T06:05:00Z'), 'Tue 15 Dec 17:05');
  assert.equal(formatLocal('2026-12-15T06:05:00Z', 'UTC'), 'Tue 15 Dec 06:05');
});
