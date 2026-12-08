/**
 * Roster: weekly recurring shifts and "who is on the floor right now".
 */

import {
  addDaysToKey,
  dayNumber,
  inWeeklyWindowParts,
  localParts,
  localToUtc,
  parseHHMM,
  toDate,
  weekdayOfDayNumber,
} from './time.js';

/**
 * @typedef {object} StaffMember
 * @property {string} id
 * @property {string} name
 * @property {'lead'|'team'} role
 * @property {string[]} zoneIds zones this person looks after
 *
 * @typedef {object} Shift
 * @property {string} id
 * @property {string} staffId
 * @property {number} weekday day the shift starts on, 0 = Sunday
 * @property {string} start "HH:MM", inclusive
 * @property {string} end "HH:MM", exclusive; earlier than start means it ends after midnight
 * @property {string[]} [zoneIds] overrides the person's zones for this shift
 *
 * @typedef {{member: StaffMember, shift: Shift}} OnShift
 */

/** "14:00–22:00" */
export function shiftLabel(shift) {
  return `${shift.start}–${shift.end}`;
}

/** Does the shift run past midnight? */
export function crossesMidnight(shift) {
  return parseHHMM(shift.end) <= parseHHMM(shift.start);
}

/** @param {Shift} shift */
function asWindow(shift) {
  return { days: [shift.weekday], start: shift.start, end: shift.end };
}

/**
 * Is the shift running at `now`? Start inclusive, end exclusive.
 * @param {Shift} shift
 * @param {Date|string|number} now
 * @param {string} timeZone
 */
export function isShiftActive(shift, now, timeZone) {
  const p = localParts(now, timeZone);
  return inWeeklyWindowParts(asWindow(shift), p.weekday, p.minutes);
}

/**
 * Everyone on shift at `now`, sorted by staff id. If a person somehow has two
 * overlapping shifts, the one that started first wins.
 * @param {{staff: StaffMember[], shifts: Shift[], now: Date|string|number, timeZone: string}} args
 * @returns {OnShift[]}
 */
export function onShift({ staff, shifts, now, timeZone }) {
  const p = localParts(now, timeZone);
  /** @type {Map<string, OnShift & {startedAt: number}>} */
  const byStaff = new Map();
  for (const shift of shifts) {
    if (!inWeeklyWindowParts(asWindow(shift), p.weekday, p.minutes)) continue;
    const member = staff.find((s) => s.id === shift.staffId);
    if (!member) continue;
    const startedAt = shiftStartedAt(shift, now, timeZone).getTime();
    const existing = byStaff.get(member.id);
    if (!existing || startedAt < existing.startedAt) byStaff.set(member.id, { member, shift, startedAt });
  }
  return [...byStaff.values()]
    .sort((a, b) => (a.member.id < b.member.id ? -1 : a.member.id > b.member.id ? 1 : 0))
    .map(({ member, shift }) => ({ member, shift }));
}

/** Zones covered on this shift: the shift's own list, else the person's. */
export function coveredZoneIds(member, shift) {
  return shift.zoneIds ?? member.zoneIds ?? [];
}

/**
 * Start instant of the occurrence of `shift` that is running at `now`
 * (yesterday's date for the after-midnight part of an overnight shift).
 * @param {Shift} shift
 * @param {Date|string|number} now
 * @param {string} timeZone
 */
export function shiftStartedAt(shift, now, timeZone) {
  const p = localParts(now, timeZone);
  const start = parseHHMM(shift.start);
  const startedYesterday = crossesMidnight(shift) && p.minutes < parseHHMM(shift.end) && p.weekday !== shift.weekday;
  const dateKey = startedYesterday ? addDaysToKey(p.dateKey, -1) : p.dateKey;
  return localToUtc(dateKey, start, timeZone);
}

/**
 * End instant of the occurrence of `shift` that is running at `now`.
 * @param {Shift} shift
 * @param {Date|string|number} now
 * @param {string} timeZone
 */
export function shiftEndsAt(shift, now, timeZone) {
  const startKey = localParts(shiftStartedAt(shift, now, timeZone), timeZone).dateKey;
  const endKey = crossesMidnight(shift) ? addDaysToKey(startKey, 1) : startKey;
  return localToUtc(endKey, parseHHMM(shift.end), timeZone);
}

/**
 * The next moment at or after `now` when a rostered shift starts, or null if
 * nobody is rostered at all.
 * @param {{staff?: StaffMember[], shifts: Shift[], now: Date|string|number, timeZone: string}} args
 * @returns {Date|null}
 */
export function nextShiftStart({ staff, shifts, now, timeZone }) {
  const at = toDate(now).getTime();
  const known = staff ? new Set(staff.map((s) => s.id)) : null;
  const rostered = shifts.filter((s) => !known || known.has(s.staffId));
  const today = localParts(now, timeZone).dateKey;
  for (let d = 0; d <= 7; d++) {
    const key = addDaysToKey(today, d);
    const weekday = weekdayOfDayNumber(dayNumber(key));
    let best = Infinity;
    for (const shift of rostered) {
      if (shift.weekday !== weekday) continue;
      const t = localToUtc(key, parseHHMM(shift.start), timeZone).getTime();
      if (t >= at && t < best) best = t;
    }
    if (best < Infinity) return new Date(best);
  }
  return null;
}

/**
 * Add working minutes: the clock runs only while somebody is rostered on and
 * stops while the store is unstaffed. Also says when it first stopped and
 * when it started again (null if it never stopped). With nobody rostered at
 * all the minutes are added straight.
 * @param {{staff?: StaffMember[], shifts: Shift[], from: Date|string|number, minutes: number, timeZone: string}} args
 * @returns {{dueAt: Date, pausedAt: Date|null, resumedAt: Date|null, leftAtPause: number|null}}
 */
export function addStaffedMinutes({ staff, shifts, from, minutes, timeZone }) {
  let t = toDate(from).getTime();
  let left = minutes * 60_000;
  /** @type {Date|null} */ let pausedAt = null;
  /** @type {Date|null} */ let resumedAt = null;
  let leftAtPause = null;
  for (let i = 0; i < 200 && left > 0; i++) {
    const at = new Date(t);
    const on = onShift({ staff: staff ?? [], shifts, now: at, timeZone });
    if (on.length === 0) {
      const next = nextShiftStart({ staff, shifts, now: at, timeZone });
      if (!next) break;
      if (pausedAt === null) {
        pausedAt = at;
        resumedAt = next;
        leftAtPause = left / 60_000;
      }
      t = next.getTime();
      continue;
    }
    const end = Math.max(...on.map((e) => shiftEndsAt(e.shift, at, timeZone).getTime()));
    const step = Math.min(left, end - t);
    t += step;
    left -= step;
  }
  return { dueAt: new Date(t + left), pausedAt, resumedAt, leftAtPause };
}

/**
 * Validate staff and shifts against each other and the zones.
 * @param {StaffMember[]} staff
 * @param {Shift[]} shifts
 * @param {{id: string}[]} zones
 */
export function validateRoster(staff, shifts, zones) {
  const errors = [];
  const zoneIds = new Set(zones.map((z) => z.id));
  const staffIds = new Set();
  for (const s of staff) {
    if (staffIds.has(s.id)) errors.push(`staff ${s.id}: duplicate id`);
    staffIds.add(s.id);
    if (s.role !== 'lead' && s.role !== 'team') errors.push(`staff ${s.id}: role must be lead or team`);
    for (const z of s.zoneIds ?? []) if (!zoneIds.has(z)) errors.push(`staff ${s.id}: unknown zone ${z}`);
  }
  const shiftIds = new Set();
  for (const sh of shifts) {
    if (shiftIds.has(sh.id)) errors.push(`shift ${sh.id}: duplicate id`);
    shiftIds.add(sh.id);
    if (!staffIds.has(sh.staffId)) errors.push(`shift ${sh.id}: unknown staff ${sh.staffId}`);
    if (!Number.isInteger(sh.weekday) || sh.weekday < 0 || sh.weekday > 6) errors.push(`shift ${sh.id}: weekday must be 0-6`);
    try {
      parseHHMM(sh.start);
      parseHHMM(sh.end);
    } catch {
      errors.push(`shift ${sh.id}: start/end must be HH:MM`);
    }
    for (const z of sh.zoneIds ?? []) if (!zoneIds.has(z)) errors.push(`shift ${sh.id}: unknown zone ${z}`);
  }
  return errors;
}
