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

// ---------------------------------------------------------------------------
// The staging scenarios' bride dates, from each file's base (tests/e2e/lib/windows.js), in one place
// so the specs and the lint (tests/lint/bride-dates.test.mjs) compute the same ones. Slots are
// SLOT_DAYS apart. Each `regions` entry is the nights a scenario writes or checks, [from, to) dates.

export const SLOT_DAYS = 5;
const slotOf = (base, i) => addDays(base, i * SLOT_DAYS);

/**
 * booking.spec.ts, from base + 70 (after slot 13, its last 5-day slot), by day offsets rather than
 * slots: each region leaves room for a shift of up to 7 days off Fridays and holiday eves.
 * - G14, base+70..+79: its first prep day D and the next one ordinary days; the night before D free.
 * - G18, base+80..+91: three ordinary days (a prep day two days before the wedding, one the day
 *   before, the wedding); the night before the first, and the couple night after the wedding, checked.
 * - G19, base+92..+100: the Friday on or after base + 94; the Thursday prep day it checks holds from
 *   the Wednesday at 16:00.
 * - `late`, base+101..+105: C1, M and H, and M's quiet phone booking on its last night.
 * @param {string} base
 */
export function bookingScenarioDates(base) {
  const at = (n) => addDays(base, n);
  const g14Prep = regularBrideDays(at(71), 2, 7);
  const g18Wedding = addDays(regularBrideDays(at(81), 3, 7), 2);
  const g19Friday = fridayOnOrAfter(at(94));
  return {
    g14Prep,
    g18Wedding,
    g19Friday,
    late: at(101),
    regions: {
      G14: { from: addDays(g14Prep, -1), to: addDays(g14Prep, 2), slots: [at(70), at(80)] },
      G18: { from: addDays(g18Wedding, -3), to: addDays(g18Wedding, 2), slots: [at(80), at(92)] },
      G19: { from: addDays(g19Friday, -2), to: addDays(g19Friday, 1), slots: [at(92), at(101)] },
      late: { from: at(101), to: at(106), slots: [at(101), at(106)] },
    },
  };
}

/**
 * console.spec.ts: O16's combined package, its wedding from slot 10 + 1, and the wedding two days
 * later it checks, both ordinary days.
 * @param {string} base
 */
export function consoleScenarioDates(base) {
  const o16Wedding = regularBrideDate(addDays(slotOf(base, 10), 1), (d) => !fridayRules(addDays(d, 2)));
  return { o16Wedding, regions: { O16: { from: addDays(o16Wedding, -1), to: addDays(o16Wedding, 3), slots: [slotOf(base, 10), addDays(base, 59)] } } };
}

/**
 * agreement.spec.ts: K1's night before + prep day (wedding from base + 1), K2's prep day three days
 * after it or later, and K2's couple night two days after K2's wedding.
 * @param {string} base
 */
export function agreementScenarioDates(base) {
  const k1Wedding = regularBrideDate(addDays(base, 1));
  const k2Wedding = regularBrideDate(addDays(k1Wedding, 3));
  const coupleNight = addDays(k2Wedding, 2);
  return {
    k1Wedding,
    k2Wedding,
    coupleNight,
    regions: {
      K1: { from: addDays(k1Wedding, -1), to: addDays(k1Wedding, 1) },
      K2: { from: addDays(k2Wedding, -1), to: addDays(k2Wedding, 1) },
      K2couple: { from: coupleNight, to: addDays(coupleNight, 1) },
    },
  };
}
