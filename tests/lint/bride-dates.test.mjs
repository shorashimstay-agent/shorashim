// The test-date helpers (tests/e2e/lib/brideDates.js): no regular bride fixture date falls on a Friday
// or a holiday eve, for any base date the suites may start from (P2, plan §14.2).
import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, fridayRules, HOLIDAY_EVES } from '../../shared/rules.js';
import { fridayOnOrAfter, ordinaryWednesdayOnOrAfter, regularBrideDate, regularBrideDays } from '../e2e/lib/brideDates.js';

const DAYS = Array.from({ length: 800 }, (_, i) => addDays('2026-12-01', i));

test('a regular bride date is never a Friday or holiday eve, and moves forward only as far as it must', () => {
  for (const d of DAYS) {
    const r = regularBrideDate(d);
    assert.equal(fridayRules(r), false, `${d} → ${r}`);
    assert.ok(r >= d);
    if (!fridayRules(d)) assert.equal(r, d, 'an ordinary day stays');
  }
  // With a guard: both neighbours in the same month, as the CI calendar tests need.
  const inMonth = (d) => addDays(d, -1).slice(0, 7) === d.slice(0, 7) && addDays(d, 1).slice(0, 7) === d.slice(0, 7);
  for (const d of DAYS) {
    const r = regularBrideDate(d, inMonth);
    assert.ok(!fridayRules(r) && inMonth(r), `${d} → ${r}`);
  }
});

test('runs of regular bride days: none of the days is a Friday or eve, within the shift allowed', () => {
  for (const n of [1, 2, 3]) {
    for (const d of DAYS) {
      const first = regularBrideDays(d, n, 7);
      for (let i = 0; i < n; i++) assert.equal(fridayRules(addDays(first, i)), false, `${d}, ${n} days → ${first}`);
      assert.ok(first >= d && first <= addDays(d, 7));
    }
  }
  // Two eves a few days apart (Pesach and its seventh day) still leave room.
  assert.ok(HOLIDAY_EVES.includes('2027-04-21') && HOLIDAY_EVES.includes('2027-04-27'));
  assert.equal(regularBrideDays('2027-04-21', 2), '2027-04-24', 'past the eve (Wednesday) and the Friday after it');
});

test('the Friday and the ordinary Wednesday the CI picks are what they say', () => {
  for (const d of DAYS.slice(0, 120)) {
    const f = fridayOnOrAfter(d);
    assert.equal(new Date(f + 'T12:00:00Z').getUTCDay(), 5);
    assert.ok(fridayRules(f));
    const w = ordinaryWednesdayOnOrAfter(d);
    assert.equal(new Date(w + 'T12:00:00Z').getUTCDay(), 3);
    assert.equal(fridayRules(w), false);
  }
  assert.equal(ordinaryWednesdayOnOrAfter('2027-04-21'), '2027-04-28', 'the eve of Pesach is not an ordinary Wednesday');
});

// Review round 1, findings 1–2: the staging scenarios' bride dates never throw, stay inside their own
// slots and their file's window, and never meet each other, for every base the windows allow, for
// every run date from today to the end of the holiday-eve list.
import { WINDOWS } from '../e2e/lib/windows.js';
import { HOLIDAY_EVES_UNTIL } from '../../shared/rules.js';
import { agreementScenarioDates, bookingScenarioDates, consoleScenarioDates } from '../e2e/lib/brideDates.js';

const meets = (a, b) => a.from < b.to && b.from < a.to;

test('the staging scenarios\' bride dates fit their slots for every run date and base, and never meet', () => {
  const today = new Date().toISOString().slice(0, 10);
  const files = [
    ['booking.spec.ts', bookingScenarioDates],
    ['console.spec.ts', consoleScenarioDates],
    ['agreement.spec.ts', agreementScenarioDates],
  ];
  let checked = 0;
  for (let run = today; run <= HOLIDAY_EVES_UNTIL; run = addDays(run, 1)) {
    for (const [file, dates] of files) {
      const w = WINDOWS[file];
      for (let off = w.offset[0]; off <= w.offset[1]; off++) {
        const base = addDays(run, off);
        let got;
        assert.doesNotThrow(() => (got = dates(base)), `${file}, run ${run}, base +${off}`);
        const regions = Object.entries(got.regions);
        for (const [name, r] of regions) {
          const where = `${file} ${name}, run ${run}, base +${off}: ${r.from}..${r.to}`;
          assert.ok(r.from >= addDays(base, w.span[0]) && r.to <= addDays(base, w.span[1]), `${where} is outside the file's window`);
          if (r.slots) assert.ok(r.from >= r.slots[0] && r.to <= r.slots[1], `${where} is outside its slots ${r.slots.join('..')}`);
        }
        for (let i = 0; i < regions.length; i++) {
          for (let j = i + 1; j < regions.length; j++) assert.ok(!meets(regions[i][1], regions[j][1]), `${file}: ${regions[i][0]} and ${regions[j][0]} meet, run ${run}, base +${off}`);
        }
        // The regular packages' days are ordinary; the Friday one is a Friday.
        if (got.g14Prep) for (const d of [got.g14Prep, addDays(got.g14Prep, 1)]) assert.equal(fridayRules(d), false);
        if (got.g18Wedding) for (const d of [-2, -1, 0].map((n) => addDays(got.g18Wedding, n))) assert.equal(fridayRules(d), false);
        if (got.g19Friday) assert.equal(new Date(got.g19Friday + 'T12:00:00Z').getUTCDay(), 5);
        if (got.o16Wedding) assert.ok(!fridayRules(got.o16Wedding) && !fridayRules(addDays(got.o16Wedding, 2)));
        if (got.k1Wedding) assert.ok(!fridayRules(got.k1Wedding) && !fridayRules(got.k2Wedding));
        checked++;
      }
    }
  }
  assert.ok(checked > 10_000, `${checked} bases checked`);
});
