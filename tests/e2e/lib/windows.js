// The one table of the staging suite's dates (plain JS, so the node spec lint reads it too:
// tests/lint/e2e-specs.test.mjs). Each spec file that writes to the calendars gets a window of nights
// relative to the run date (E2E_RUN_DATE, exported with E2E_RUN_ID), apart from every other file's by
// at least one free night, so files never meet each other's data and the global teardown can clean up
// once per run. The base of a window is a hash of the run id within `offset`: every worker of a run
// (and a worker restarted after a failure) gets the same dates, and consecutive runs different ones.
//
// `offset`: the base's range, in days after the run date. `span`: every night the file uses (holds,
// bookings, closings and the stays its live checks ask about), from `span[0]` to before `span[1]`,
// in days from the base.
//
// Dates outside the table, on purpose:
// - "today" (tests that need it keep israelToday(): G4, G12, O11's past closing, O13's stay already
//   started, PAY's payment dates, U and PAY via the console's own today);
// - prices-only dates inside booking's window: G16 (today + 300–302), O15 (today + 320), O14
//   (today + 330). They set prices, never nights; O15's request is refused by the price check, which
//   runs before the conflict check, so it never asks about those nights' availability.

/** The windows, in run order of the files. */
export const WINDOWS = {
  // K1: its wedding from base+1 (moved up to 2 days off a Friday or holiday eve, brideDates.js); K2
  // three days later or more, and its couple night two days after K2's wedding: by base+10.
  'agreement.spec.ts': { offset: [20, 45], span: [0, 12] },
  // L1: base..base+1; L2: base+10.
  'eventlog.spec.ts': { offset: [60, 90], span: [0, 11] },
  // X1: a pending request at base, a hold at base+2, a stay at base+4, a free night after each.
  // Only two bases: all the room there is between the files around it. The setup sweep clears old runs.
  'export.spec.ts': { offset: [102, 103], span: [0, 6] },
  // early(0..3) = base-40..base-10 (O10–O13, each up to +9); slot(0..10) = base..base+50; O16's
  // wedding (slot 10 + 1, moved up to 4 days off a Friday or holiday eve, tests/e2e/lib/brideDates.js)
  // and its check two days later end by base+58.
  'console.spec.ts': { offset: [150, 186], span: [-40, 58] },
  // slot(0..13) = base..base+65, each up to +4; then by day offsets (brideDates.js
  // bookingScenarioDates): G14 base+70..+79, G18 +80..+91, G19 +92..+100, each moving off Fridays and
  // holiday eves inside its own days; C1, M and H at +101..+105 (M's quiet phone booking the last).
  'booking.spec.ts': { offset: [245, 259], span: [0, 106] },
};

/** At least one free night between any two files' windows. */
export const MIN_GAP_NIGHTS = 1;

/** The last night a booking can start: the site books up to 365 days ahead. */
export const BOOKING_HORIZON_DAYS = 365;

/**
 * Throws unless every pair of windows keeps MIN_GAP_NIGHTS apart for every base each may get, and
 * every window ends inside the booking horizon. Run at spec load (slots.ts) and by the spec lint.
 */
export function checkWindows(windows = WINDOWS) {
  const list = Object.entries(windows).map(([file, w]) => ({ file, from: w.offset[0] + w.span[0], to: w.offset[1] + w.span[1] }));
  for (const w of list) {
    if (!(w.from < w.to)) throw new Error(`${w.file}: an empty window`);
    if (w.to > BOOKING_HORIZON_DAYS) throw new Error(`${w.file}: its nights run to day ${w.to}, past the ${BOOKING_HORIZON_DAYS}-day booking window`);
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [a, b] = list[i].from <= list[j].from ? [list[i], list[j]] : [list[j], list[i]];
      if (a.to + MIN_GAP_NIGHTS > b.from) {
        throw new Error(`${a.file} (days ${a.from}–${a.to}) and ${b.file} (days ${b.from}–${b.to}) are not ${MIN_GAP_NIGHTS} night(s) apart`);
      }
    }
  }
  return list;
}

/** FNV-1a, 32 bits: a stable number from text (no randomness, so every worker agrees). */
export function stableHash(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** A file's base, in days after the run date, for this run id. */
export function baseOffset(file, runId, windows = WINDOWS) {
  const w = windows[file];
  if (!w) throw new Error(`${file} has no window in tests/e2e/lib/windows.js`);
  return w.offset[0] + (stableHash(`${runId}:${file}`) % (w.offset[1] - w.offset[0] + 1));
}
