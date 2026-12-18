// Test dates for bride packages (plain JS, so the node unit tests read it too). A regular bride
// package (bride_day, bride_night_day, bride_day_wedding_night, bride_combined) can't be booked for a
// wedding on a Friday or a holiday eve (shared/rules.js, fridayRules); there the Friday packages
// apply. A test date computed as "today + N" or from the run date can land on one, so every regular
// bride date goes through these helpers, and the Friday tests pick their Friday here.
import { addDays, fridayRules } from '../../../shared/rules.js';

/** How far a date may move forward to find a suitable day. */
export const MAX_SHIFT_DAYS = 7;

/**
 * The first date at or after `date` on which a regular bride package may be booked (no Friday or
 * holiday eve) and which meets `ok` too (say, a month-neighbour guard). Throws past MAX_SHIFT_DAYS * 4.
 * @param {string} date @param {(d: string) => boolean} [ok] @returns {string}
 */
export function regularBrideDate(date, ok = () => true) {
  let d = date;
  for (let i = 0; i <= MAX_SHIFT_DAYS * 4; i++, d = addDays(d, 1)) {
    if (!fridayRules(d) && ok(d)) return d;
  }
  throw new Error(`no regular bride date within ${MAX_SHIFT_DAYS * 4} days of ${date}`);
}

/**
 * The first run of `n` consecutive days at or after `base`, none a Friday or holiday eve, starting at
 * most `maxShift` days after `base` (for tests that book regular bride packages on neighbouring days).
 * @param {string} base @param {number} n @param {number} [maxShift] @returns {string} the run's first day
 */
export function regularBrideDays(base, n, maxShift = MAX_SHIFT_DAYS) {
  for (let s = 0; s <= maxShift; s++) {
    const first = addDays(base, s);
    let clear = true;
    for (let i = 0; i < n; i++) if (fridayRules(addDays(first, i))) clear = false;
    if (clear) return first;
  }
  throw new Error(`no ${n} days in a row without a Friday or holiday eve within ${maxShift} days of ${base}`);
}

/** The first Friday on or after `date` (a Friday package's wedding date). @param {string} date @returns {string} */
export function fridayOnOrAfter(date) {
  let d = date;
  while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 5) d = addDays(d, 1);
  return d;
}

/** The first Wednesday on or after `date` that is not a holiday eve (an ordinary weekday). @param {string} date @returns {string} */
export function ordinaryWednesdayOnOrAfter(date) {
  let d = date;
  while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 3 || fridayRules(d)) d = addDays(d, 1);
  return d;
}
