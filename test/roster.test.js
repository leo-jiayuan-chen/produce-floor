import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addStaffedMinutes,
  coveredZoneIds,
  crossesMidnight,
  isShiftActive,
  nextShiftStart,
  onShift,
  shiftEndsAt,
  shiftLabel,
  shiftStartedAt,
  validateRoster,
} from '../src/domain/roster.js';

const TZ = 'Australia/Sydney';
// December in Sydney is UTC+11.
const syd = (local) => new Date(`${local.replace(' ', 'T')}:00+11:00`).toISOString();

const staff = [
  { id: 'S01', name: 'Priya Nair', role: 'lead', zoneIds: ['z-markdown'] },
  { id: 'S03', name: 'Mia Lawson', role: 'team', zoneIds: ['z-leafy'] },
  { id: 'S04', name: 'Josh Kowalski', role: 'team', zoneIds: ['z-leafy', 'z-ground'] },
  { id: 'S08', name: 'Ben Tran', role: 'team', zoneIds: ['z-ground'] },
];
// Tuesday 15 Dec 2026: early 06:00-14:30 and late 14:00-22:00 overlap for half an hour.
const shifts = [
  { id: 'early-S01', staffId: 'S01', weekday: 2, start: '06:00', end: '14:30' },
  { id: 'early-S04', staffId: 'S04', weekday: 2, start: '06:00', end: '14:30' },
  { id: 'late-S03', staffId: 'S03', weekday: 2, start: '14:00', end: '22:00' },
  { id: 'night-S08', staffId: 'S08', weekday: 0, start: '22:00', end: '04:00', zoneIds: ['z-leafy', 'z-ground'] },
];
const ids = (list) => list.map((e) => e.member.id);

test('shiftEndsAt: the end of the running occurrence, next day for a night shift', () => {
  assert.equal(shiftEndsAt(shifts[0], syd('2026-12-15 10:00'), TZ).toISOString(), syd('2026-12-15 14:30'));
  // Sunday night fill: running at 23:00 Sunday and at 02:00 Monday, ends 04:00 Monday.
  assert.equal(shiftEndsAt(shifts[3], syd('2026-12-20 23:00'), TZ).toISOString(), syd('2026-12-21 04:00'));
  assert.equal(shiftEndsAt(shifts[3], syd('2026-12-21 02:00'), TZ).toISOString(), syd('2026-12-21 04:00'));
});

test('nextShiftStart: the first shift starting at or after now', () => {
  const next = (now) => nextShiftStart({ staff, shifts, now, timeZone: TZ })?.toISOString();
  assert.equal(next(syd('2026-12-15 05:00')), syd('2026-12-15 06:00'));
  assert.equal(next(syd('2026-12-15 06:00')), syd('2026-12-15 06:00'));
  assert.equal(next(syd('2026-12-15 10:00')), syd('2026-12-15 14:00'));
  assert.equal(next(syd('2026-12-15 23:00')), syd('2026-12-20 22:00')); // Sunday night fill
  assert.equal(nextShiftStart({ staff, shifts: [], now: syd('2026-12-15 23:00'), timeZone: TZ }), null);
  // Shifts for people not on the staff list do not count.
  assert.equal(nextShiftStart({ staff: [], shifts, now: syd('2026-12-15 23:00'), timeZone: TZ }), null);
});

test('shiftLabel and crossesMidnight', () => {
  assert.equal(shiftLabel(shifts[2]), '14:00–22:00');
  assert.equal(crossesMidnight(shifts[2]), false);
  assert.equal(crossesMidnight(shifts[3]), true);
  assert.equal(crossesMidnight({ start: '06:00', end: '06:00' }), true); // a full 24 hours
});

test('isShiftActive: start inclusive, end exclusive', () => {
  assert.equal(isShiftActive(shifts[2], syd('2026-12-15 14:00'), TZ), true);
  assert.equal(isShiftActive(shifts[2], syd('2026-12-15 13:59'), TZ), false);
  assert.equal(isShiftActive(shifts[2], syd('2026-12-15 21:59'), TZ), true);
  assert.equal(isShiftActive(shifts[2], syd('2026-12-15 22:00'), TZ), false);
  assert.equal(isShiftActive(shifts[2], syd('2026-12-16 15:00'), TZ), false); // Wednesday
});

test('the 14:00-14:30 handover overlap has both shifts on the floor', () => {
  assert.deepEqual(ids(onShift({ staff, shifts, now: syd('2026-12-15 13:59'), timeZone: TZ })), ['S01', 'S04']);
  assert.deepEqual(ids(onShift({ staff, shifts, now: syd('2026-12-15 14:15'), timeZone: TZ })), ['S01', 'S03', 'S04']);
  assert.deepEqual(ids(onShift({ staff, shifts, now: syd('2026-12-15 14:30'), timeZone: TZ })), ['S03']);
});

test('a shift crossing midnight is on until its end the next morning', () => {
  assert.deepEqual(ids(onShift({ staff, shifts, now: syd('2026-12-20 22:00'), timeZone: TZ })), ['S08']); // Sunday
  assert.deepEqual(ids(onShift({ staff, shifts, now: syd('2026-12-21 03:59'), timeZone: TZ })), ['S08']); // Monday
  assert.deepEqual(ids(onShift({ staff, shifts, now: syd('2026-12-21 04:00'), timeZone: TZ })), []);
  // It started on Sunday's date, not Monday's.
  assert.equal(shiftStartedAt(shifts[3], syd('2026-12-21 02:00'), TZ).toISOString(), syd('2026-12-20 22:00'));
  assert.equal(shiftStartedAt(shifts[3], syd('2026-12-20 23:00'), TZ).toISOString(), syd('2026-12-20 22:00'));
  assert.equal(shiftStartedAt(shifts[2], syd('2026-12-15 15:00'), TZ).toISOString(), syd('2026-12-15 14:00'));
});

test('nobody on shift gives an empty list', () => {
  assert.deepEqual(onShift({ staff, shifts, now: syd('2026-12-15 23:00'), timeZone: TZ }), []);
});

test('two overlapping shifts for one person: the earlier one wins; unknown staff are ignored', () => {
  const extra = [
    ...shifts,
    { id: 'double-S04', staffId: 'S04', weekday: 2, start: '10:00', end: '18:00' },
    { id: 'ghost', staffId: 'S99', weekday: 2, start: '06:00', end: '22:00' },
  ];
  const at = onShift({ staff, shifts: extra, now: syd('2026-12-15 12:00'), timeZone: TZ });
  assert.deepEqual(ids(at), ['S01', 'S04']);
  assert.equal(at[1].shift.id, 'early-S04');
});

test('coveredZoneIds: shift override, else the person, else none', () => {
  assert.deepEqual(coveredZoneIds(staff[3], shifts[3]), ['z-leafy', 'z-ground']);
  assert.deepEqual(coveredZoneIds(staff[1], shifts[2]), ['z-leafy']);
  assert.deepEqual(coveredZoneIds(/** @type {any} */ ({ id: 'x' }), /** @type {any} */ ({})), []);
});

test('validateRoster', () => {
  const zones = [{ id: 'z-leafy' }, { id: 'z-ground' }, { id: 'z-markdown' }];
  assert.deepEqual(validateRoster(staff, shifts, zones), []);
  const errors = validateRoster(
    /** @type {any} */ ([...staff, { id: 'S01', name: 'Copy', role: 'boss', zoneIds: ['z-roof'] }]),
    /** @type {any} */ ([
      ...shifts,
      { id: 'early-S01', staffId: 'S77', weekday: 7, start: '6:00', end: '14:30', zoneIds: ['z-roof'] },
    ]),
    zones,
  );
  for (const expected of [
    'staff S01: duplicate id',
    'staff S01: role must be lead or team',
    'staff S01: unknown zone z-roof',
    'shift early-S01: duplicate id',
    'shift early-S01: unknown staff S77',
    'shift early-S01: weekday must be 0-6',
    'shift early-S01: start/end must be HH:MM',
    'shift early-S01: unknown zone z-roof',
  ]) {
    assert.ok(errors.includes(expected), `missing error: ${expected}\n${errors.join('\n')}`);
  }
});

test('working minutes run only while somebody is on, across people leaving one after another and short gaps', () => {
  const at = (local) => new Date(`${local}:00+11:00`).toISOString();
  const people = [{ id: 'A' }, { id: 'B' }, { id: 'C' }].map((p) => ({ ...p, name: p.id, role: 'team', zoneIds: [] }));
  const morning = { id: 'c', staffId: 'C', weekday: 3, start: '06:00', end: '14:30' };
  // A leaves 21:45, B stays to 22:00, nobody until 06:00: 30 of 60 minutes run tonight, 30 tomorrow.
  const evening = [{ id: 'a', staffId: 'A', weekday: 2, start: '13:30', end: '21:45' }, { id: 'b', staffId: 'B', weekday: 2, start: '14:00', end: '22:00' }, morning];
  const one = addStaffedMinutes({ staff: people, shifts: evening, from: at('2026-12-15T21:30'), minutes: 60, timeZone: 'Australia/Sydney' });
  assert.equal(one.dueAt.toISOString(), at('2026-12-16T06:30'));
  assert.equal(one.pausedAt.toISOString(), at('2026-12-15T22:00'));
  assert.equal(one.leftAtPause, 30);
  // A gap of five minutes between two people, then the night: 15 + 10 tonight, 35 tomorrow.
  const gappy = [{ id: 'a', staffId: 'A', weekday: 2, start: '13:30', end: '21:45' }, { id: 'b', staffId: 'B', weekday: 2, start: '21:50', end: '22:00' }, morning];
  const two = addStaffedMinutes({ staff: people, shifts: gappy, from: at('2026-12-15T21:30'), minutes: 60, timeZone: 'Australia/Sydney' });
  assert.equal(two.dueAt.toISOString(), at('2026-12-16T06:35'));
  assert.equal(two.resumedAt.toISOString(), at('2026-12-15T21:50'));
  // Fully staffed: plain minutes, no pause. Nobody rostered at all: plain minutes too.
  const day = addStaffedMinutes({ staff: people, shifts: evening, from: at('2026-12-15T15:00'), minutes: 60, timeZone: 'Australia/Sydney' });
  assert.equal(day.dueAt.toISOString(), at('2026-12-15T16:00'));
  assert.equal(day.pausedAt, null);
  assert.equal(addStaffedMinutes({ staff: people, shifts: [], from: at('2026-12-15T23:00'), minutes: 30, timeZone: 'Australia/Sydney' }).dueAt.toISOString(), at('2026-12-15T23:30'));
});
