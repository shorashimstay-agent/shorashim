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
