// The browser's view of the booking rules. The rules themselves — date arithmetic, prices and
// validation — live in shared/rules.js, which the Apps Script backend runs too, so the form and the
// server can never disagree. Only presentation helpers are defined here.
import {
  COMBINED_CHECK_IN,
  DAY_PARTICIPANT_TYPES,
  FRIDAY_CHECK_OUT,
  FRIDAY_PACKAGE_OF,
  MAX_ADULTS,
  MAX_DAY_PARTICIPANTS,
  MAX_NIGHTS,
  NIGHT_BEFORE_CHECK_IN,
  NOTES_MAX,
  PREP_END,
  PREP_START,
  REGULAR_PACKAGE_OF,
  STAY_TYPES,
  WEDDING_NIGHT_CHECK_IN,
  WEDDING_NIGHT_CHECK_OUT,
  addDays,
  daysBetween,
  estimatePrice as estimateWith,
  findAlternatives,
  footprintFits,
  fridayRules,
  nightsOf,
  nightsSpan,
  parseSpans,
  spanIsFree,
  stayFootprint,
  stayHours,
  stayRange,
  staySpan,
  stayTypeAllowed,
  validateRequest,
} from '../../shared/rules.js';
import { getPrices } from './prices';

export type StayType = 'couple' | 'bride_day' | 'bride_night_day' | 'wedding_night' | 'bride_day_wedding_night' | 'bride_combined' | 'bride_friday' | 'bride_friday_wedding_night';

export { COMBINED_CHECK_IN, MAX_ADULTS, PREP_END, FRIDAY_CHECK_OUT, WEDDING_NIGHT_CHECK_IN, WEDDING_NIGHT_CHECK_OUT, DAY_PARTICIPANT_TYPES, MAX_DAY_PARTICIPANTS, MAX_NIGHTS, NIGHT_BEFORE_CHECK_IN, NOTES_MAX, PREP_START, STAY_TYPES, addDays, daysBetween, findAlternatives, footprintFits, fridayRules, nightsOf, nightsSpan, parseSpans, spanIsFree, stayFootprint, stayHours, stayRange, staySpan, stayTypeAllowed, validateRequest };

export type { Span } from './availabilityData';
export { spansOfNights } from './availabilityData';
import type { Span } from './availabilityData';

/** The public availability's time: `busy` no new guest may be in, `occupied` guests are in. */
export interface TakenTime {
  busy: Span[];
  occupied: Span[];
}

/** Whether a stay fits: its guest span clear of the busy time, its closed zones clear of the guests (footprintFits). */
export const stayFits = (taken: TakenTime, type: StayType, checkIn: string, checkOut: string) => footprintFits(taken.busy, taken.occupied, stayFootprint(type, checkIn, checkOut));

/** The regular package a Friday package stands in for (the form's base choice); others as they are. */
export const regularPackageOf = (type: StayType): StayType => ((REGULAR_PACKAGE_OF as Record<string, StayType>)[type] ?? type);

/**
 * The package booked for a wedding on `date`: on a Friday or holiday eve a regular bride package
 * becomes its Friday counterpart, and on any other day a Friday package becomes its regular one.
 * Without a date, the package as it is.
 */
export const fridayPackageOf = (type: StayType, date: string): StayType => {
  if (!date) return type;
  if (fridayRules(date)) return ((FRIDAY_PACKAGE_OF as Record<string, StayType>)[type] ?? type);
  return regularPackageOf(type);
};

export { getPrices, getPricesVersion, reloadPrices, usePrices } from './prices';
export { stayMinimum } from '../../shared/rules.js';

/** With `start`, Thursday to Saturday nights take the weekend price, and dated updates apply. Null until the prices arrive. */
export const estimatePrice = (type: StayType, nights: number, adults: number, start?: string) =>
  estimateWith(type, nights, adults, getPrices(), start);

/** Wedding-type stays are keyed by the wedding date; a wedding night is an ordinary one-night stay. */
export const isWeddingStay = (type: StayType) => STAY_TYPES[type].wedding;

/** Calendar cells are local Dates; convert by their displayed day, not by UTC. */
export const toISODate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function fromISODate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export const israelToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

export const formatHebrewDate = (date: string) => date.split('-').reverse().join('.');
