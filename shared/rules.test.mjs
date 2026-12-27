// The booking rules are imported here the same way the website imports them. The last test covers
// the other consumer: the plain-globals form deploy.py uploads to Apps Script.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  MAX_ALTERNATIVES,
  PRICE_KEYS,
  blockedNights,
  nightRanges,
  cancellationFee,
  checkPrices,
  conflictingNights,
  estimatePrice,
  findAlternatives,
  isHoldActive,
  isWeekendNight,
  pricesFromRows,
  pricesVersionOf,
  stayRange,
  stayStartsAt,
  staySpan,
  nightsSpan,
  requestSpan,
  storedSpan,
  stayNights,
  isRealDate,
  spanEvent,
  spanConflicts,
  spanIsFree,
  busySpans,
  occupiedSpans,
  stayFootprint,
  footprintEvent,
  footprintFits,
  footprintConflicts,
  footprintsClash,
  formatSpans,
  parseSpans,
  addDays,
  workingDaysBetween,
  validateBlock,
  validateRequest,
  weddingDateProblem,
  whatsappNumber,
  COMBINED_CHECK_IN,
  MAX_DAY_PARTICIPANTS,
  DAY_PARTICIPANT_TYPES,
  OPTIONAL_PRICE_KEYS,
  STAY_TYPES,
} from './rules.js';

// Test prices only; the site's prices are in the owner's prices sheet.
const PRICES = { perNight: 850, weekendPerNight: 1050, thirdGuestPerNight: 150, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };

const allDay = (start, end) => ({ allDay: true, start, end });
const timed = (start, end) => ({ allDay: false, start, end });
const WINDOW = ['2026-09-01', '2026-12-01'];

test('all-day events block their nights, not the check-out day', () => {
  assert.deepEqual(blockedNights([allDay('2026-10-01', '2026-10-03')], ...WINDOW), ['2026-10-01', '2026-10-02']);
});

test('results are clipped to the requested window', () => {
  assert.deepEqual(blockedNights([allDay('2026-09-28', '2026-10-03')], '2026-10-01', '2026-10-02'), ['2026-10-01']);
});

test('timed events block the nights whose couple stay (15:00 to 11:00, then cleaning) they clash with', () => {
  // A morning until 10:00 overlaps the previous night, which ends at 11:00; its cleaning ends at 13:00.
  assert.deepEqual(blockedNights([timed('2026-10-05T08:00', '2026-10-05T10:00')], ...WINDOW), ['2026-10-04']);
  // Between check-out and check-in: the night before's cleaning runs into it, and its own cleaning
  // runs past 15:00.
  assert.deepEqual(blockedNights([timed('2026-10-05T11:00', '2026-10-05T15:00')], ...WINDOW), ['2026-10-04', '2026-10-05']);
  assert.deepEqual(blockedNights([timed('2026-10-05T14:00', '2026-10-05T15:00')], ...WINDOW), ['2026-10-05'], 'after the morning cleaning, before 15:00: its own cleaning takes the evening');
  assert.deepEqual(blockedNights([timed('2026-10-05T03:00', '2026-10-05T04:00')], ...WINDOW), ['2026-10-04']);
  assert.deepEqual(blockedNights([timed('2026-10-05T18:00', '2026-10-05T20:00')], ...WINDOW), ['2026-10-05']);
  assert.deepEqual(blockedNights([timed('2026-10-05T09:00', '2026-10-05T17:00')], ...WINDOW), ['2026-10-04', '2026-10-05']);
});

test('wedding-type stays block the night before and the wedding night', () => {
  assert.deepEqual(stayRange('bride_day', '2026-10-10', ''), { start: '2026-10-09', end: '2026-10-11' });
  assert.deepEqual(stayRange('bride_night_day', '2026-10-10', ''), { start: '2026-10-09', end: '2026-10-11' });
  assert.deepEqual(stayRange('couple', '2026-10-10', '2026-10-12'), { start: '2026-10-10', end: '2026-10-12' });
});

test('back-to-back stays do not conflict', () => {
  const blocked = blockedNights([allDay('2026-10-01', '2026-10-03')], ...WINDOW);
  assert.deepEqual(conflictingNights(blocked, '2026-10-03', '2026-10-05'), []);
  assert.deepEqual(conflictingNights(blocked, '2026-09-29', '2026-10-01'), []);
  assert.deepEqual(conflictingNights(blocked, '2026-09-30', '2026-10-02'), ['2026-10-01']);
});

test('price estimate matches the site', () => {
  assert.equal(estimatePrice('couple', 2, 2, PRICES), 1700);
  // A third guest adds 35% of the lodging (17.11.2026), not a fixed amount per night.
  assert.equal(estimatePrice('couple', 2, 3, PRICES), 1700 + 595);
  assert.equal(estimatePrice('bride_day', 2, 3, PRICES), 1850);
  assert.equal(estimatePrice('wedding_night', 1, 2, PRICES), 1150);
});

test('without prices there is no estimate, and the request is still valid', () => {
  assert.equal(estimatePrice('couple', 2, 2, null), null);
  assert.equal(estimatePrice('bride_day', 0, 2, null), null);
  const res = validateRequest({ ...valid }, '2026-09-15');
  assert.equal(res.ok, true);
  assert.equal(res.value.estimate, null);
});

test('Thursday, Friday and Saturday nights are priced as weekend nights', () => {
  assert.deepEqual(['2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11'].map(isWeekendNight), [false, true, true, true, false]);
  // Wednesday to Sunday: one weeknight and three weekend nights; check-out day is not a night.
  assert.equal(estimatePrice('couple', 4, 2, PRICES, '2026-10-07'), 850 + 1050 * 3);
  // 35% of 1,050 is 367.5, rounded to 368.
  assert.equal(estimatePrice('couple', 1, 3, PRICES, '2026-10-09'), 1050 + 368);
  // A month and a year boundary: 31.12.2026 is a Thursday.
  assert.equal(estimatePrice('couple', 2, 2, PRICES, '2026-12-31'), 1050 + 1050);
  // Package prices do not depend on the day.
  assert.equal(estimatePrice('wedding_night', 1, 2, PRICES, '2026-10-09'), 1150);
  // Prices from before weekendPerNight existed price every night as a weeknight.
  const { weekendPerNight, ...old } = PRICES;
  assert.equal(estimatePrice('couple', 2, 2, old, '2026-10-09'), 1700);
});

test('estimates use the prices they are given', () => {
  const prices = { ...PRICES, perNight: 1000, weekendPerNight: 1200, thirdGuestPercent: 30, bride_day: 2000 };
  assert.equal(estimatePrice('couple', 2, 3, prices), 2000 + 600);
  assert.equal(estimatePrice('bride_day', 2, 2, prices), 2000);
  // valid is Thursday and Friday night, both weekend nights.
  assert.equal(validateRequest({ ...valid }, '2026-09-15', prices).value.estimate, 1200 + 1200);
});

test('the prices spreadsheet rows become a checked prices file', () => {
  const rows = [
    ['מפתח (לא לשנות)', 'מה המחיר', 'מחיר ב־₪'],
    ['perNight', 'לילה', 850],
    ['weekendPerNight', 'סוף שבוע', '1,050 ₪'],
    ['thirdGuestPerNight', 'אורח שלישי', 150],
    ['bride_day', 'יום כלה', 1850],
    ['bride_night_day', 'לילה לפני', 2650],
    ['wedding_night', 'ליל כלולות', 1150],
    ['bride_day_wedding_night', 'יום התארגנות + ליל כלולות', '2,750'],
    ['', '', ''],
  ];
  const res = pricesFromRows(rows);
  assert.deepEqual(res, { ok: true, version: 'sheet-850-1050-150-1850-2650-1150-2750-', prices: PRICES });
  assert.equal(pricesFromRows(rows.slice().reverse()).version, res.version, 'row order does not matter');
  assert.equal(pricesFromRows(rows.map((r) => (r[0] === 'bride_day' ? [r[0], r[1], ''] : r))).ok, false, 'an empty price is refused');
  assert.equal(pricesFromRows(rows.map((r) => (r[0] === 'bride_day' ? [r[0], r[1], 18.5] : r))).ok, false, 'not whole shekels');
  assert.equal(pricesFromRows(rows.filter((r) => r[0] !== 'perNight')).ok, false, 'a missing row is refused');
  assert.equal(pricesFromRows(rows.filter((r) => r[0] !== 'weekendPerNight')).prices.weekendPerNight, 850, 'weekend falls back to the weeknight price');
  assert.equal(pricesFromRows([]).ok, false);
  // A sheet without the newest package's row keeps every other price; that package has no estimate.
  const older = pricesFromRows(rows.filter((r) => r[0] !== 'bride_day_wedding_night'));
  assert.equal(older.ok, true, 'a missing optional row is not a broken sheet');
  assert.equal(older.prices.bride_day_wedding_night, undefined);
  assert.equal(older.prices.bride_day, 1850);
  assert.equal(older.version, 'sheet-850-1050-150-1850-2650-1150--');
  assert.equal(estimatePrice('bride_day_wedding_night', 2, 2, older.prices), null);
  assert.equal(pricesFromRows(rows.map((r) => (r[0] === 'bride_day_wedding_night' ? [r[0], r[1], 5] : r))).ok, false, 'an optional row that is there must still be a valid price');
  assert.equal(pricesVersionOf(PRICES), res.version);
  assert.ok(checkPrices({ version: res.version, prices: PRICES }).ok, 'the version passes the version check');
  assert.equal(PRICE_KEYS.length, Object.keys(PRICES).length + 1, 'every key but the optional bride_combined, which these rows lack');
});

test('checkPrices refuses anything but whole shekels in range, with a version', () => {
  const good = { version: 'front-2@6695fc4', prices: { ...PRICES } };
  const { weekendPerNight, ...old } = PRICES;
  assert.equal(checkPrices({ ...good, prices: old }).prices.weekendPerNight, PRICES.perNight, 'an older file without weekendPerNight still passes');
  assert.deepEqual(checkPrices(good), { ok: true, version: good.version, prices: PRICES });
  assert.equal(checkPrices({ ...good, prices: { ...PRICES, extra: 5 } }).ok, true);
  for (const bad of [
    null,
    'x',
    { prices: PRICES },
    { version: '', prices: PRICES },
    { version: 'has space', prices: PRICES },
    { version: 'v1' },
    { version: 'v1', prices: { ...PRICES, perNight: '950' } },
    { version: 'v1', prices: { ...PRICES, perNight: 950.5 } },
    { version: 'v1', prices: { ...PRICES, perNight: 95 } },
    { version: 'v1', prices: { ...PRICES, bride_day: 20001 } },
    { version: 'v1', prices: { ...PRICES, wedding_night: undefined } },
  ]) {
    assert.equal(checkPrices(bad).ok, false, JSON.stringify(bad));
  }
});

test('holds expire after 24 hours', () => {
  const created = '2026-10-01T10:00:00.000Z';
  assert.equal(isHoldActive(created, Date.parse('2026-10-02T09:59:00Z')), true);
  assert.equal(isHoldActive(created, Date.parse('2026-10-02T10:00:00Z')), false);
  assert.equal(isHoldActive(undefined, Date.now()), false);
});

test('whatsapp numbers use the Israeli country code', () => {
  assert.equal(whatsappNumber('051-500-6613'), '972515006613');
  assert.equal(whatsappNumber('+972 51 500 6613'), '972515006613');
});

const valid = { stayType: 'couple', checkIn: '2026-10-01', checkOut: '2026-10-03', adults: 2, name: 'ישראל ישראלי', phone: '050-0000000' };

test('a valid request is normalized', () => {
  const res = validateRequest({ ...valid, email: '', notes: '  ' }, '2026-09-15', PRICES);
  assert.equal(res.ok, true);
  assert.equal(res.value.nights, 2);
  assert.equal(res.value.estimate, 1050 + 1050, 'Thursday and Friday night');
  assert.equal(res.value.notes, '');
});

test('wedding requests derive their range from the wedding date', () => {
  const res = validateRequest({ ...valid, stayType: 'bride_day', checkIn: '2026-10-10', checkOut: '' }, '2026-09-15');
  assert.equal(res.ok, true);
  assert.deepEqual([res.value.start, res.value.end, res.value.checkOut], ['2026-10-09', '2026-10-11', '2026-10-11']);
  // The wedding must be tomorrow at the earliest, since the night before is held too.
  assert.equal(validateRequest({ ...valid, stayType: 'bride_day', checkIn: '2026-09-15' }, '2026-09-15').errors.checkIn, 'past');
});

test('the prep day + wedding night package is one night, from 08:00 on the wedding day', () => {
  const res = validateRequest({ ...valid, stayType: 'bride_day_wedding_night', checkIn: '2026-10-10', checkOut: '', adults: 3, participants: 5 }, '2026-09-15', PRICES);
  assert.equal(res.ok, true);
  // Its event keeps the night before from guests and the wedding night; the guest stays one night.
  assert.deepEqual([res.value.start, res.value.end, res.value.checkOut, res.value.nights], ['2026-10-09', '2026-10-11', '2026-10-11', 1]);
  assert.deepEqual(stayRange('bride_day_wedding_night', '2026-10-10', ''), { start: '2026-10-09', end: '2026-10-11' });
  assert.equal(res.value.adults, 3, 'up to three overnight guests');
  assert.equal(res.value.participants, 5);
  assert.equal(res.value.estimate, 2750, 'a flat package price, whatever the nights or guests');
  assert.equal(validateRequest({ ...valid, stayType: 'bride_day_wedding_night', checkIn: '2026-10-10', adults: 4 }, '2026-09-15').errors.adults, 'invalid');
  assert.equal(validateRequest({ ...valid, stayType: 'bride_day_wedding_night', checkIn: '2026-09-15' }, '2026-09-15').errors.checkIn, 'past');
  assert.equal(stayStartsAt('bride_day_wedding_night', res.value.start), '2026-10-10T08:00');
  assert.deepEqual(requestSpan(res.value), { start: '2026-10-10T08:00', end: '2026-10-11T12:00' });
  // The existing packages keep their rules.
  assert.equal(estimatePrice('bride_night_day', 2, 2, PRICES), 2650);
  assert.deepEqual(stayRange('bride_night_day', '2026-10-10', ''), { start: '2026-10-09', end: '2026-10-11' });
});

// The owner's rules for the bride packages (ClickUp z8r3fdvdp6, 18.10.2026; the hours of 16–17.12.2026,
// z8r3feb5cv), as pairs of stays that fit together or clash. Each pair is checked in both booking
// orders, by footprintsClash, by spanConflicts against the other's event and by footprintFits against
// the other's public availability.
const fp = (type, checkIn, checkOut = '') => ({ type, fp: stayFootprint(type, checkIn, checkOut) });
const closedNights = (start, end) => ({ type: 'closed', fp: { ...nightsSpan(start, end), raw: true } });
const rawTimed = (start, end) => ({ type: 'timed', fp: { start, end, raw: true } });
const asEvent = (x) => (x.fp.raw ? { allDay: false, start: x.fp.start, end: x.fp.end } : footprintEvent(x.fp));
const asFp = (x) => (x.fp.raw ? { start: x.fp.start, end: x.fp.end, closed: [{ start: x.fp.end, end: addMinutes(x.fp.end, 180) }] } : x.fp);
function addMinutes(local, m) {
  const d = new Date(local + ':00Z');
  return new Date(d.getTime() + m * 60000).toISOString().slice(0, 16);
}
const W1 = ['2026-01-01', '2028-12-31'];
function fitsBothWays(a, b) {
  const one = (x, y) => {
    const ev = [asEvent(x)];
    const byClash = !footprintsClash(asFp(x), asFp(y));
    const byConflicts = !spanConflicts(ev, asFp(y)).length;
    const byPublic = footprintFits(busySpans(ev, ...W1), occupiedSpans(ev, ...W1), asFp(y));
    assert.equal(byConflicts, byClash, `spanConflicts agrees with footprintsClash: ${x.type} ${x.fp.start} / ${y.type} ${y.fp.start}`);
    assert.equal(byPublic, byClash, `footprintFits agrees with footprintsClash: ${x.type} ${x.fp.start} / ${y.type} ${y.fp.start}`);
    return byClash;
  };
  const ab = one(a, b);
  assert.equal(one(b, a), ab, 'the same in both orders');
  return ab;
}

test('the bride packages fit together and clash by the owner\'s rules, in both booking orders', () => {
  const D = '2026-11-18'; // a Wednesday
  const stay = fp;
  const pairs = [
    // 1. Preparation day only (08:00–16:00; held from 16:00 the day before; nobody else that day)
    [stay('bride_day', D), stay('couple', addDays(D, -1), D), false, 'the night before a prep day takes no guests'],
    [stay('bride_day', D), stay('wedding_night', addDays(D, -1), D), false, 'nor a wedding night, which leaves at 12:00'],
    [stay('bride_day', D), stay('couple', addDays(D, -2), addDays(D, -1)), true, 'a couple leaving the day before at 11:00'],
    [stay('bride_day', D), stay('couple', D, addDays(D, 1)), false, 'no couple stay on the night right after'],
    [stay('bride_day', D), stay('wedding_night', D, addDays(D, 1)), false, 'nor a wedding night the same evening'],
    [stay('bride_day', D), stay('bride_night_day', addDays(D, 1)), false, 'no arrival for tomorrow\'s bride on a prep day'],
    [stay('bride_day', D), stay('bride_day', addDays(D, 1)), true, 'another prep day the next morning'],
    [stay('bride_day', D), stay('bride_day', addDays(D, -1)), true, 'a prep day the day before'],
    [stay('bride_day', D), stay('bride_night_day', D), false, 'one bride a day'],
    // 2. Preparation + wedding night (08:00 to 12:00 the next day)
    [stay('bride_day_wedding_night', D), stay('couple', addDays(D, -1), D), false, 'the night before is kept free'],
    [stay('bride_day_wedding_night', D), stay('bride_day', addDays(D, -1)), true, 'a prep day the day before'],
    [stay('bride_day_wedding_night', D), stay('bride_night_day', addDays(D, -1)), true, 'a night before + prep day the day before'],
    [stay('bride_day_wedding_night', D), stay('bride_day', addDays(D, 1)), false, 'no other bride the morning after the wedding night'],
    [stay('bride_day_wedding_night', D), stay('bride_night_day', addDays(D, 1)), false, 'nor one who arrives on the wedding afternoon'],
    [stay('bride_day_wedding_night', D), stay('bride_day_wedding_night', addDays(D, 1)), false],
    [stay('bride_day_wedding_night', D), stay('couple', addDays(D, 1), addDays(D, 3)), true, 'a couple arrives at 15:00, after the 12:00 departure and cleaning'],
    // 3. Night before + preparation day (15:00 the day before to 16:00)
    [stay('bride_night_day', D), stay('bride_day', addDays(D, -1)), false, 'another bride\'s prep day still runs at the 15:00 arrival'],
    [stay('bride_night_day', D), stay('couple', addDays(D, -1), D), false, 'its own night'],
    [stay('bride_night_day', D), stay('wedding_night', addDays(D, -1), D), false],
    [stay('bride_night_day', D), stay('couple', D, addDays(D, 1)), false, 'after it, the prep-day rules: no couple that evening'],
    [stay('bride_night_day', D), stay('bride_night_day', addDays(D, 1)), false, 'nor a 15:00 arrival for tomorrow'],
    [stay('bride_night_day', D), stay('bride_day', addDays(D, 1)), true, 'but a prep day the next morning'],
    [stay('bride_night_day', D), stay('couple', addDays(D, -3), addDays(D, -1)), true, 'a couple leaving at 11:00 that day'],
    // Closings hold their nights as a couple stay would, with cleaning after them.
    [stay('bride_day', D), closedNights(addDays(D, -1), D), false],
    [stay('bride_night_day', D), closedNights(addDays(D, -2), addDays(D, -1)), true],
    // Departures and arrivals (§3.3 of the plan)
    [stay('wedding_night', addDays(D, -1), D), stay('couple', D, addDays(D, 1)), true, 'a wedding night leaves at 12:00, the next guests arrive at 15:00'],
    [rawTimed(D + 'T10:00', D + 'T13:00'), stay('couple', D, addDays(D, 1)), false, 'a raw event ending at 13:00 is cleaned until 16:00'],
    [rawTimed(D + 'T10:00', D + 'T14:59'), stay('couple', D, addDays(D, 1)), false, 'one ending at 14:59 is cleaned until 17:59'],
    [rawTimed(D + 'T10:00', D + 'T12:00'), stay('couple', D, addDays(D, 1)), true, 'one ending at 12:00 is cleaned by 15:00'],
    [stay('couple', addDays(D, -1), D), stay('bride_day', D), false, 'a couple ending on a prep morning'],
  ];
  for (const [a, b, expected, why] of pairs) {
    assert.equal(fitsBothWays(a, b), expected, `${a.type} ${a.fp.start} with ${b.type} ${b.fp.start}: ${why || ''}`);
  }
});

// The Friday rules (z8r3feb5cv): on a Friday or holiday eve the bride arrives the day before at 15:00
// and leaves at 11:00 (or 12:00 the next day with the wedding night); the prep day has no closure.
test('the Friday packages fit and clash by the owner\'s rules, on a Friday and on a holiday eve', () => {
  for (const F of ['2026-11-20', '2027-04-21']) {
    const thu = addDays(F, -1);
    const sat = addDays(F, 1);
    const pairs = [
      [fp('bride_day', thu), fp('bride_friday', F), false, 'a prep day the day before, then a Friday prep'],
      [fp('wedding_night', thu, F), fp('bride_friday', F), false, 'a wedding night the day before, then a Friday prep'],
      [fp('bride_friday', F), fp('couple', F, sat), true, 'an 11:00 departure, then a 15:00 arrival'],
      [fp('bride_friday', F), fp('wedding_night', F, sat), true],
      [fp('bride_friday', F), fp('bride_night_day', sat), true, 'a wedding the next day, with the night before from 15:00'],
      [fp('bride_friday_wedding_night', F), fp('bride_day', sat), false, 'the wedding night runs to 12:00 the next day'],
      [fp('bride_friday_wedding_night', F), fp('couple', sat, addDays(sat, 1)), true, 'a 15:00 arrival the next day'],
      [fp('bride_friday', F), fp('couple', addDays(F, -2), thu), true, 'a couple leaving on the arrival day at 11:00'],
      [fp('bride_friday', F), fp('bride_day', thu), false],
      // An older regular package on that day: its own hours, cleaning, and no closure after 16:00.
      [fp('bride_night_day', F), rawTimed(F + 'T19:00', F + 'T21:00'), true, 'cleaning to 19:00, no closure'],
      [fp('bride_night_day', F), rawTimed(F + 'T18:00', F + 'T21:00'), false, 'inside the cleaning'],
      [fp('bride_day', F), fp('wedding_night', F, sat), false, 'the prep day itself still runs at 15:00'],
    ];
    for (const [a, b, expected, why] of pairs) {
      assert.equal(fitsBothWays(a, b), expected, `${F}: ${a.type} ${a.fp.start} with ${b.type} ${b.fp.start}: ${why || ''}`);
    }
  }
  // An ordinary Wednesday keeps the closure: the same 19:00 event clashes with it.
  assert.equal(fitsBothWays(fp('bride_night_day', '2027-04-14'), rawTimed('2027-04-14T19:00', '2027-04-14T21:00')), false);
});

// The combined package (ClickUp z8r3fe82ff, 29.11.2026): 15:00 the day before the wedding to 12:00
// the day after, two nights. Arriving before a preparation day's 16:00 end, it can't follow one.
test('the combined package fits and clashes by the owner\'s rules, in both booking orders', () => {
  const D = '2026-11-18';
  const stay = fp;
  const c = stay('bride_combined', D);
  assert.deepEqual({ start: c.fp.start, end: c.fp.end }, { start: '2026-11-17T15:00', end: '2026-11-19T12:00' });
  const pairs = [
    [stay('couple', addDays(D, -3), addDays(D, -1)), true, 'a couple leaving the day before at 11:00'],
    [stay('couple', addDays(D, -1), D), false, 'the night before is its own'],
    [stay('couple', D, addDays(D, 1)), false, 'so is the wedding night'],
    [stay('wedding_night', addDays(D, -1), D), false],
    [stay('wedding_night', D, addDays(D, 1)), false],
    [stay('couple', addDays(D, 1), addDays(D, 3)), true, 'a couple from the day after, at 15:00'],
    [stay('wedding_night', addDays(D, 1), addDays(D, 2)), true],
    [stay('wedding_night', addDays(D, -2), addDays(D, -1)), true, 'a wedding night leaving the day before at 12:00, cleaned by 15:00'],
    [stay('bride_day', addDays(D, -1)), false, 'a prep day the day before holds the house until 16:00'],
    [stay('bride_day', addDays(D, -2)), true],
    [stay('bride_day', D), false],
    [stay('bride_day', addDays(D, 1)), false, 'no other bride the morning after the wedding night'],
    [stay('bride_day', addDays(D, 2)), true],
    [stay('bride_night_day', addDays(D, -1)), false, 'it ends at 16:00 on the day before'],
    [stay('bride_night_day', addDays(D, -2)), true],
    [stay('bride_night_day', D), false],
    [stay('bride_night_day', addDays(D, 1)), false],
    [stay('bride_night_day', addDays(D, 2)), true, 'arriving at 15:00 the day after'],
    [stay('bride_day_wedding_night', addDays(D, -2)), true, 'it leaves the day before at 12:00'],
    [stay('bride_day_wedding_night', addDays(D, -1)), false],
    [stay('bride_day_wedding_night', D), false],
    [stay('bride_day_wedding_night', addDays(D, 1)), false],
    [stay('bride_day_wedding_night', addDays(D, 2)), true],
    [stay('bride_combined', addDays(D, -2)), true, 'one leaves at 12:00, the next arrives at 15:00'],
    [stay('bride_combined', addDays(D, -1)), false],
    [stay('bride_combined', D), false],
    [stay('bride_combined', addDays(D, 1)), false],
    [stay('bride_combined', addDays(D, 2)), true],
    [closedNights(addDays(D, -1), D), false],
    [closedNights(D, addDays(D, 1)), false],
    [closedNights(addDays(D, -2), addDays(D, -1)), true],
    [closedNights(addDays(D, 1), addDays(D, 2)), true],
  ];
  for (const [b, expected, why] of pairs) {
    assert.equal(fitsBothWays(c, b), expected, `combined ${D} with ${b.type} ${b.fp.start}: ${why || ''}`);
  }
  // The nights the live page (and channel feeds) see as taken: the night before and the wedding night.
  assert.deepEqual(blockedNights([footprintEvent(c.fp)], '2026-11-10', '2026-11-30'), ['2026-11-17', '2026-11-18']);
});

test('the combined package is two nights, booked by the wedding date, at its flat price', () => {
  const prices = { ...PRICES, bride_combined: 3800 };
  const res = validateRequest({ ...valid, stayType: 'bride_combined', checkIn: '2026-10-10', checkOut: '', adults: 3, participants: 5 }, '2026-09-15', prices);
  assert.equal(res.ok, true);
  assert.deepEqual([res.value.start, res.value.end, res.value.checkOut, res.value.nights], ['2026-10-09', '2026-10-11', '2026-10-11', 2]);
  assert.equal(res.value.estimate, 3800, 'the package row, not two couple nights');
  assert.equal(res.value.participants, 5);
  assert.equal(validateRequest({ ...valid, stayType: 'bride_combined', checkIn: '2026-10-10', checkOut: '' }, '2026-09-15', PRICES).value.estimate, null, 'no row: no estimate');
  assert.equal(estimatePrice('bride_combined', 2, 3, { ...prices, thirdGuestPercent: 35 }), 3800, 'no third-guest charge');
  assert.equal(validateRequest({ ...valid, stayType: 'bride_combined', checkIn: '2026-10-10', adults: 4 }, '2026-09-15').errors.adults, 'invalid');
  assert.equal(validateRequest({ ...valid, stayType: 'bride_combined', checkIn: '2026-09-15' }, '2026-09-15').errors.checkIn, 'past');
  assert.deepEqual(stayRange('bride_combined', '2026-10-10', ''), { start: '2026-10-09', end: '2026-10-11' });
  assert.deepEqual(requestSpan(res.value), { start: '2026-10-09T' + COMBINED_CHECK_IN, end: '2026-10-11T12:00' });
  assert.equal(stayStartsAt('bride_combined', res.value.start), '2026-10-09T15:00');
  assert.equal(stayNights('bride_combined', '', ''), 2, 'two nights whatever the dates');
  assert.equal(stayNights('bride_combined', '2026-10-10', '2026-10-11'), 2);
  assert.ok(OPTIONAL_PRICE_KEYS.includes('bride_combined') && PRICE_KEYS.includes('bride_combined'));
  assert.equal(STAY_TYPES.bride_combined.wedding, true);
  // A phone booking from the console is entered over its two nights.
  const phone = { kind: 'phone', name: 'דנה', phone: '0501234567', adults: 2, stayType: 'bride_combined' };
  assert.equal(validateBlock({ ...phone, start: '2026-11-20', end: '2026-11-22' }, '2026-09-15').ok, true);
  assert.equal(validateBlock({ ...phone, start: '2026-11-21', end: '2026-11-22' }, '2026-09-15').errors.end, 'wedding_range');
});

test('a stored combined package follows its event when the owner changes it in Google Calendar', () => {
  const req = { stayType: 'bride_combined', checkIn: '2026-11-20' };
  assert.deepEqual(storedSpan(req, '2026-11-19', '2026-11-21'), { start: '2026-11-19T15:00', end: '2026-11-21T12:00' });
  assert.deepEqual(storedSpan(req, '2026-11-21', '2026-11-23'), { start: '2026-11-21T15:00', end: '2026-11-23T12:00' }, 'moved two days on');
  assert.deepEqual(storedSpan(req, '2026-11-18', '2026-11-21'), { start: '2026-11-18T15:00', end: '2026-11-21T12:00' }, 'stretched: every night, and its hours');
  assert.deepEqual(storedSpan(req, '2026-11-19', '2026-11-20'), { start: '2026-11-19T15:00', end: '2026-11-20T16:00' }, 'only the night before left: arrival to the prep day\'s end');
  assert.deepEqual(storedSpan(req, '2026-11-20', '2026-11-21'), { start: '2026-11-20T08:00', end: '2026-11-21T12:00' }, 'only the wedding night left: the prep day + wedding night');
  assert.deepEqual(storedSpan(req, '2026-11-22', '2026-11-23'), { start: '2026-11-22T15:00', end: '2026-11-23T11:00' }, 'another night: that night');
});

test('a wedding date is tomorrow at the earliest; other stays may start today', () => {
  assert.equal(weddingDateProblem('bride_combined', '2026-09-15', '2026-09-15'), 'past');
  assert.equal(weddingDateProblem('bride_combined', '2026-09-16', '2026-09-15'), '');
  assert.equal(weddingDateProblem('bride_day', '2027-09-15', '2026-09-15'), '');
  assert.equal(weddingDateProblem('bride_day', '2027-09-16', '2026-09-15'), 'too_far');
  assert.equal(weddingDateProblem('wedding_night', '2026-09-15', '2026-09-15'), '');
  assert.equal(weddingDateProblem('wedding_night', '2026-09-14', '2026-09-15'), 'past');
  assert.equal(weddingDateProblem('couple', 'nope', '2026-09-15'), 'invalid');
});

test('a prep day + wedding night keeps the night before from couple stays, without counting it', () => {
  const ev = footprintEvent(stayFootprint('bride_day_wedding_night', '2026-11-18', ''));
  // The nights a couple cannot take: the night before (its hold from 16:00) and the wedding night.
  assert.deepEqual(blockedNights([ev], '2026-11-10', '2026-11-30'), ['2026-11-17', '2026-11-18']);
  const res = validateRequest({ ...valid, stayType: 'bride_day_wedding_night', checkIn: '2026-11-18', checkOut: '' }, '2026-09-15', PRICES);
  assert.equal(res.value.nights, 1, 'one night is booked and priced');
});

test('the blocked nights pages from before the spans read are what they were for every package', () => {
  const D = '2026-11-18';
  const nights = (type, checkIn, checkOut = '') => blockedNights([footprintEvent(stayFootprint(type, checkIn, checkOut))], '2026-11-01', '2026-12-01');
  assert.deepEqual(nights('bride_day', D), ['2026-11-17', '2026-11-18']);
  assert.deepEqual(nights('bride_night_day', D), ['2026-11-17', '2026-11-18']);
  assert.deepEqual(nights('bride_day_wedding_night', D), ['2026-11-17', '2026-11-18']);
  assert.deepEqual(nights('bride_combined', D), ['2026-11-17', '2026-11-18']);
  assert.deepEqual(nights('wedding_night', D, '2026-11-19'), ['2026-11-18']);
  assert.deepEqual(nights('couple', D, '2026-11-21'), ['2026-11-18', '2026-11-19', '2026-11-20']);
  // On a Friday: the Friday package keeps only the night before; with the wedding night, both.
  assert.deepEqual(nights('bride_friday', '2026-11-20'), ['2026-11-19']);
  assert.deepEqual(nights('bride_friday_wedding_night', '2026-11-20'), ['2026-11-19', '2026-11-20']);
  assert.deepEqual(nights('bride_day', '2026-11-20'), ['2026-11-19', '2026-11-20'], 'an older prep day on a Friday: its own hours run past 15:00');
});

test('busy and occupied spans merge, cross the snapshot as text, and tell what fits', () => {
  const events = [
    { allDay: true, start: '2026-11-08', end: '2026-11-10' },
    footprintEvent(stayFootprint('bride_day', '2026-11-12', '')),
    { allDay: false, start: '2026-11-12T09:00', end: '2026-11-12T10:00' },
  ];
  const busy = busySpans(events, '2026-11-01', '2026-12-01');
  const occupied = occupiedSpans(events, '2026-11-01', '2026-12-01');
  // busy: the closing with its cleaning; the prep day from its hold (16:00 the day before) to the end
  // of its day. occupied: the guests only.
  assert.deepEqual(busy, [{ start: '2026-11-08T15:00', end: '2026-11-10T14:00' }, { start: '2026-11-11T16:00', end: '2026-11-13T00:00' }]);
  assert.deepEqual(occupied, [{ start: '2026-11-08T15:00', end: '2026-11-10T11:00' }, { start: '2026-11-12T08:00', end: '2026-11-12T16:00' }]);
  assert.deepEqual(parseSpans(formatSpans(busy)), busy);
  assert.deepEqual(parseSpans('junk,2026-11-12T08:00/2026-11-12T07:00'), [], 'bad or empty spans are dropped');
  const fits = (type, checkIn, checkOut = '') => footprintFits(busy, occupied, stayFootprint(type, checkIn, checkOut));
  assert.equal(fits('bride_day', '2026-11-13'), true, 'a prep day the next morning: its hold may overlap the closure');
  assert.equal(fits('bride_night_day', '2026-11-13'), false, 'no 15:00 arrival on a prep day');
  assert.equal(fits('couple', '2026-11-12', '2026-11-13'), false);
  assert.equal(fits('couple', '2026-11-10', '2026-11-11'), true, 'after the closing\'s cleaning, before the hold');
  assert.equal(fits('couple', '2026-11-11', '2026-11-12'), false);
  assert.equal(spanIsFree(busy, staySpan('couple', '2026-11-12', '2026-11-13')), false, 'an older page reads busy alone');
  assert.deepEqual(footprintConflicts(busy, occupied, stayFootprint('couple', '2026-11-12', '2026-11-14')), ['2026-11-12']);
  // Only the stay's own cleaning clashes (a guest at 12:00 on its departure day): named by its last night.
  const guest = [{ start: '2026-11-20T12:00', end: '2026-11-20T13:00' }];
  assert.deepEqual(footprintConflicts(guest, guest, stayFootprint('couple', '2026-11-18', '2026-11-20')), ['2026-11-19']);
  assert.deepEqual(spanConflicts([{ allDay: false, start: '2026-11-20T12:00', end: '2026-11-20T13:00' }], stayFootprint('couple', '2026-11-18', '2026-11-20')), ['2026-11-19']);
  assert.deepEqual(busySpans(events, '2026-11-14', '2026-11-20'), [], 'only what reaches the window');
});

test('the nights a guest stays, apart from the nights the event keeps', () => {
  assert.equal(stayNights('bride_day', '2026-11-20', ''), 0);
  assert.equal(stayNights('bride_night_day', '2026-11-20', ''), 1);
  assert.equal(stayNights('bride_day_wedding_night', '2026-11-20', ''), 1);
  assert.equal(stayNights('couple', '2026-11-20', '2026-11-23'), 3);
  assert.equal(validateRequest({ ...valid, stayType: 'bride_day', checkIn: '2026-10-10', checkOut: '' }, '2026-09-15').value.nights, 0);
  assert.equal(isRealDate('2026-02-31'), false);
  assert.equal(isRealDate('2026-02-28'), true);
});

test('over a year of wedding dates the console and the website accept the same bride packages, on the same nights', () => {
  const today = '2026-09-15';
  const guest = { name: 'דנה', phone: '0501234567', adults: 2 };
  for (let i = 0; i <= 367; i++) {
    const wedding = addDays(today, i);
    for (const stayType of DAY_PARTICIPANT_TYPES) {
      const site = validateRequest({ ...guest, stayType, checkIn: wedding }, today);
      const range = stayRange(stayType, wedding, '');
      const console_ = validateBlock({ ...guest, kind: 'phone', stayType, ...range, weddingDate: wedding }, today);
      assert.equal(console_.ok, site.ok, `${stayType} ${wedding}`);
      if (site.ok) assert.deepEqual([console_.value.start, console_.value.end], [site.value.start, site.value.end]);
    }
  }
});

test('a phone booking of a bride package is entered over the night before and the wedding night', () => {
  const phone = { kind: 'phone', name: 'דנה', phone: '0501234567', adults: 2 };
  assert.equal(validateBlock({ ...phone, stayType: 'bride_night_day', start: '2026-11-20', end: '2026-11-22' }, '2026-09-15').ok, true);
  assert.equal(validateBlock({ ...phone, stayType: 'bride_night_day', start: '2026-11-21', end: '2026-11-22' }, '2026-09-15').errors.end, 'wedding_range');
  assert.equal(validateBlock({ ...phone, stayType: 'couple', start: '2026-11-21', end: '2026-11-22' }, '2026-09-15').ok, true);
});

test('a stored stay follows its event when the owner moves, stretches or shortens it in Google Calendar', () => {
  const couple = { stayType: 'couple', checkIn: '2026-11-20', checkOut: '2026-11-23' };
  assert.deepEqual(storedSpan(couple, '2026-11-20', '2026-11-23'), { start: '2026-11-20T15:00', end: '2026-11-23T11:00' });
  assert.deepEqual(storedSpan(couple, '2026-11-20', '2026-11-22'), { start: '2026-11-20T15:00', end: '2026-11-22T11:00' }, 'shortened: its last night is free');
  assert.deepEqual(storedSpan(couple, '2026-11-21', '2026-11-23'), { start: '2026-11-21T15:00', end: '2026-11-23T11:00' }, 'a later check-in frees the first night and holds no other');
  assert.deepEqual(storedSpan(couple, '2026-11-20', '2026-11-25'), { start: '2026-11-20T15:00', end: '2026-11-25T11:00' }, 'stretched');
  const prep = { stayType: 'bride_day', checkIn: '2026-11-20' };
  assert.deepEqual(storedSpan(prep, '2026-11-19', '2026-11-21'), { start: '2026-11-20T08:00', end: '2026-11-20T16:00' });
  assert.deepEqual(storedSpan(prep, '2026-11-21', '2026-11-23'), { start: '2026-11-22T08:00', end: '2026-11-22T16:00' }, 'moved two days on');
  assert.deepEqual(storedSpan(prep, '2026-11-20', '2026-11-21'), { start: '2026-11-20T08:00', end: '2026-11-20T16:00' }, 'the night before trimmed: its own hours');
  assert.deepEqual(storedSpan(prep, '2026-11-19', '2026-11-20'), { start: '2026-11-19T15:00', end: '2026-11-20T11:00' }, 'its day trimmed away: the night left');
  assert.deepEqual(storedSpan(prep, '2026-11-18', '2026-11-21'), { start: '2026-11-18T15:00', end: '2026-11-21T11:00' }, 'stretched: every night of the event, and its hours');
  const before = { stayType: 'bride_night_day', checkIn: '2026-11-20' };
  assert.deepEqual(storedSpan(before, '2026-11-19', '2026-11-20'), { start: '2026-11-19T15:00', end: '2026-11-20T16:00' }, 'trimmed to its own night, it keeps its hours');
  const night = { stayType: 'bride_day_wedding_night', checkIn: '2026-11-20' };
  assert.deepEqual(storedSpan(night, '2026-11-19', '2026-11-21'), { start: '2026-11-20T08:00', end: '2026-11-21T12:00' });
  assert.deepEqual(storedSpan({ stayType: 'wedding_night', checkIn: '2026-11-20', checkOut: '2026-11-21' }, '2026-11-20', '2026-11-22'), { start: '2026-11-20T15:00', end: '2026-11-22T12:00' });
});

test('a stored request without a usable stay type holds its nights as a couple stay', () => {
  assert.deepEqual(requestSpan({ stayType: 'nope', start: '2026-11-10', end: '2026-11-12' }), { start: '2026-11-10T15:00', end: '2026-11-12T11:00' });
  assert.deepEqual(requestSpan({ stayType: 'couple', checkIn: '2026-11-10', start: '2026-11-10', end: '2026-11-12' }), { start: '2026-11-10T15:00', end: '2026-11-12T11:00' });
});

test('alternatives keep the number of nights, closest first, inside the covered window', () => {
  // Two nights from the 11th; the nights of the 10th to the 12th are taken. Starts are tried a day
  // later, a day earlier, two later, two earlier, ...: 12 and 10 clash, 13 fits, 9 clashes (the 10th),
  // 14 and 8 fit.
  const blocked = ['2026-11-10', '2026-11-11', '2026-11-12'];
  const busyOf = (nights) => busySpans(nights.map((n) => ({ allDay: true, start: n, end: addDays(n, 1) })), '2026-10-01', '2027-03-01');
  assert.deepEqual(findAlternatives(busyOf(blocked), '2026-11-11', 2, '2026-11-01', '2026-12-01', '2026-11-01'), [
    { checkIn: '2026-11-13', checkOut: '2026-11-15' },
    { checkIn: '2026-11-14', checkOut: '2026-11-16' },
    { checkIn: '2026-11-08', checkOut: '2026-11-10' },
  ]);
  assert.equal(MAX_ALTERNATIVES, 3);
  assert.equal(findAlternatives(busyOf(blocked), '2026-11-11', 2, '2026-11-01', '2026-12-01', '2026-11-01', 1).length, 1);
  // Never before today, never past the window's end.
  const late = findAlternatives([], '2026-11-02', 3, '2026-11-01', '2026-11-06', '2026-11-02');
  assert.deepEqual(late, [{ checkIn: '2026-11-03', checkOut: '2026-11-06' }]);
  // Everything taken: none.
  const all = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10));
  assert.deepEqual(findAlternatives(busyOf(all), '2026-11-11', 2, '2026-11-01', '2027-01-30', '2026-11-01'), []);
  assert.deepEqual(findAlternatives(busyOf(blocked), 'nope', 2, '2026-11-01', '2026-12-01', '2026-11-01'), []);
});

test('bride-day packages carry an optional count of day participants, 1 to 5', () => {
  const bride = { ...valid, stayType: 'bride_day', checkIn: '2026-10-10', checkOut: '' };
  assert.equal(MAX_DAY_PARTICIPANTS, 5, 'up to 5 including the bride (17.12.2026, the bride agreement)');
  assert.deepEqual(DAY_PARTICIPANT_TYPES, ['bride_day', 'bride_night_day', 'bride_day_wedding_night', 'bride_combined', 'bride_friday', 'bride_friday_wedding_night']);
  assert.equal(validateRequest({ ...bride, participants: 4 }, '2026-09-15').value.participants, 4);
  for (const type of DAY_PARTICIPANT_TYPES) {
    // The Friday packages for a Friday wedding (9.10.2026), the others on Saturday 10.10.2026.
    const checkIn = type.startsWith('bride_friday') ? '2026-10-09' : bride.checkIn;
    assert.equal(validateRequest({ ...bride, stayType: type, checkIn, participants: 5 }, '2026-09-15').value.participants, 5, type);
  }
  // Requests from before the field existed carry none.
  assert.equal(validateRequest(bride, '2026-09-15').value.participants, 0);
  for (const bad of [0, 6, 7, 2.5, 'x']) {
    assert.equal(validateRequest({ ...bride, participants: bad }, '2026-09-15').errors.participants, 'invalid', String(bad));
  }
  // Other stays ignore it.
  assert.equal(validateRequest({ ...valid, participants: 9 }, '2026-09-15').value.participants, 0);
});

test('invalid requests report each field', () => {
  const res = validateRequest(
    { stayType: 'couple', checkIn: '2026-09-14', checkOut: '2026-09-20', adults: 4, name: 'א', phone: 'abc', email: 'nope', notes: 'x'.repeat(500) },
    '2026-09-15'
  );
  assert.equal(res.ok, false);
  assert.deepEqual(Object.keys(res.errors).sort(), ['adults', 'checkIn', 'email', 'name', 'notes', 'phone']);
  assert.equal(validateRequest({ ...valid, checkOut: '2026-10-01' }, '2026-09-15').errors.checkOut, 'invalid');
  assert.equal(validateRequest({ ...valid, checkOut: '2026-10-30' }, '2026-09-15').errors.checkOut, 'too_long');
  assert.equal(validateRequest({ ...valid, checkIn: '2026-02-30' }, '2026-01-15').errors.checkIn, 'invalid');
});

const closing = { kind: 'block', start: '2026-10-01', end: '2026-10-04', reason: 'תחזוקה', note: '  צבע  ' };

test('a console closing is normalized, with its nights', () => {
  const res = validateBlock(closing, '2026-09-15');
  assert.equal(res.ok, true);
  assert.deepEqual(res.value, { kind: 'block', start: '2026-10-01', end: '2026-10-04', nights: 3, note: 'צבע', reason: 'תחזוקה' });
  // Today itself may be closed; a closing may run to the end of the booking window.
  assert.equal(validateBlock({ ...closing, start: '2026-09-15', end: '2026-09-16' }, '2026-09-15').ok, true);
  assert.equal(validateBlock({ ...closing, start: '2026-09-15', end: '2027-09-16' }, '2026-09-15').ok, true);
});

test('a console closing refuses bad dates, kinds and reasons', () => {
  const errors = (input) => validateBlock({ ...closing, ...input }, '2026-09-15').errors || {};
  assert.equal(errors({ start: '2026-09-14' }).start, 'past');
  assert.equal(errors({ start: '2026-02-30' }).start, 'invalid');
  assert.equal(errors({ end: '2026-10-01' }).end, 'invalid', 'no nights');
  assert.equal(errors({ end: '2027-09-17' }).end, 'too_far');
  assert.equal(errors({ kind: 'party' }).kind, 'invalid');
  assert.equal(errors({ reason: 'סתם' }).reason, 'invalid');
  assert.equal(errors({ note: 'x'.repeat(451) }).note, 'too_long');
});

test('a temporary hold needs whole hours up to a week', () => {
  const hold = { kind: 'hold', start: '2026-10-01', end: '2026-10-02', hours: 48, name: ' רונית ' };
  assert.deepEqual(validateBlock(hold, '2026-09-15').value, { kind: 'hold', start: '2026-10-01', end: '2026-10-02', nights: 1, note: '', hours: 48, name: 'רונית' });
  for (const bad of [0, 1.5, 169, 'x', undefined]) {
    assert.equal(validateBlock({ ...hold, hours: bad }, '2026-09-15').errors.hours, 'invalid', String(bad));
  }
});

test('a phone booking needs the guest details a website request needs', () => {
  const phone = { kind: 'phone', start: '2026-10-01', end: '2026-10-03', stayType: 'couple', name: 'דנה לוי', phone: '050-1234567', email: '', adults: 2, price: 1900 };
  const res = validateBlock(phone, '2026-09-15');
  assert.equal(res.ok, true);
  assert.equal(res.value.price, 1900);
  assert.equal(validateBlock({ ...phone, price: '' }, '2026-09-15').value.price, 0, 'the price may be left out');
  const bad = validateBlock({ ...phone, stayType: 'x', name: 'א', phone: 'abc', email: 'nope', adults: 4, price: -1 }, '2026-09-15');
  assert.deepEqual(Object.keys(bad.errors).sort(), ['adults', 'email', 'name', 'phone', 'price', 'stayType']);
});

test('working days between two dates leave out both ends and Saturdays', () => {
  // 2026-10-17 is a Saturday.
  assert.equal(workingDaysBetween('2026-10-14', '2026-10-15'), 0);
  assert.equal(workingDaysBetween('2026-10-14', '2026-10-21'), 5, '15, 16, 18, 19, 20');
  assert.equal(workingDaysBetween('2026-10-14', '2026-10-14'), 0);
});

test('a stay starts at check-in on its first night; a bride day at 08:00 on the wedding day', () => {
  assert.equal(stayStartsAt('couple', '2026-11-20'), '2026-11-20T15:00');
  assert.equal(stayStartsAt('bride_night_day', '2026-11-20'), '2026-11-20T15:00', 'the package with the night before starts with the night, at 15:00');
  assert.equal(stayStartsAt('bride_combined', '2026-11-20'), '2026-11-20T15:00');
  assert.equal(stayStartsAt('bride_friday', '2026-11-19'), '2026-11-19T15:00', 'a Friday package starts on Thursday at 15:00');
  assert.equal(stayStartsAt('bride_friday_wedding_night', '2026-11-19'), '2026-11-19T15:00');
  assert.equal(stayStartsAt('bride_day_wedding_night', '2026-11-20'), '2026-11-21T08:00');
  assert.equal(stayStartsAt('bride_day', '2026-11-20'), '2026-11-21T08:00', 'the night before is only kept free');
  assert.equal(stayStartsAt('wedding_night', '2026-11-20'), '2026-11-20T15:00');
});

test('the cancellation fee follows the bride agreement\'s bands, by calendar days to the day the stay starts', () => {
  // Confirmed long ago, so the statutory right does not apply. The stay starts 2026-11-20 at 15:00.
  const fee = (now, by = 'guest', price = 2000) => cancellationFee({ startsAt: '2026-11-20T15:00', confirmed: '2026-09-01', now, price, by });
  assert.deepEqual(fee('2026-10-21T23:59'), { band: 'free', percent: 0, fee: 0, daysBefore: 30, statutory: false }, '30 calendar days is free, whatever the hour');
  assert.deepEqual(fee('2026-10-22T00:01'), { band: 'quarter', percent: 25, fee: 500, daysBefore: 29, statutory: false }, '29 days is 25%');
  assert.equal(fee('2026-11-05T09:00').band, 'quarter', '15 days is still 25%');
  assert.deepEqual(fee('2026-11-06T09:00'), { band: 'half', percent: 50, fee: 1000, daysBefore: 14, statutory: false }, '14 days is 50% (it was free before 17.12.2026)');
  assert.equal(fee('2026-11-12T23:00').band, 'half', '8 days is still 50%');
  assert.deepEqual(fee('2026-11-13T00:00'), { band: 'full', percent: 100, fee: 2000, daysBefore: 7, statutory: false }, '7 days is 100% (it was 50% before 17.12.2026)');
  assert.equal(fee('2026-11-20T14:00').band, 'full', 'the day of arrival');
  assert.equal(fee('2026-11-14T09:00', 'guest', 0).fee, null, 'no price, no amount');
  assert.deepEqual(fee('2026-11-19T10:00', 'us'), { band: 'ours', percent: 0, fee: 0, daysBefore: 1, statutory: false }, 'no fee when we cancel');
  // A prep day starts at 08:00 on the wedding day; a cancellation 30 calendar days before, later in the day, is free.
  const prep = cancellationFee({ startsAt: stayStartsAt('bride_day', '2026-11-20'), confirmed: '2026-09-01', now: '2026-10-22T12:00', price: 2000, by: 'guest' });
  assert.deepEqual([prep.band, prep.daysBefore], ['free', 30]);
});

test('the statutory right caps the fee at 5% or ₪100 within 14 days of the confirmation', () => {
  const fee = (now, confirmed, price = 2000) => cancellationFee({ startsAt: '2026-11-20T15:00', confirmed, now, price, by: 'guest' });
  // 10 days before arrival, the 50% band; confirmed 14 days earlier (the last day of the window).
  assert.deepEqual(fee('2026-11-10T09:00', '2026-10-27'), { band: 'statutory', percent: null, fee: 100, daysBefore: 10, statutory: true });
  assert.equal(fee('2026-11-10T09:00', '2026-10-27', 1000).fee, 50, '5% when it is below ₪100');
  assert.equal(fee('2026-11-10T09:00', '2026-10-27', 0).fee, null);
  assert.equal(fee('2026-11-10T09:00', '2026-10-26').band, 'half', 'day 15 after the confirmation is outside the window');
  assert.equal(fee('2026-11-10T09:00', '').band, 'half', 'an unknown confirmation date does not assume the right');
  // Inside the 25% band the right applies too (19 days ahead, confirmed 2 days before).
  assert.deepEqual(fee('2026-11-01T09:00', '2026-10-30'), { band: 'statutory', percent: null, fee: 100, daysBefore: 19, statutory: true });
  // Free stays free even inside the window.
  assert.deepEqual(fee('2026-10-19T09:00', '2026-10-17'), { band: 'free', percent: 0, fee: 0, daysBefore: 32, statutory: true });
  // 2026-11-12 (the 50% band) leaves 13–19 before the arrival day: 7 days, one a Saturday (14th), so 6.
  assert.equal(fee('2026-11-12T09:00', '2026-11-10').band, 'half', 'fewer than 7 non-rest days left');
  // 2026-11-11 leaves 12–19: 8 days, 7 of them not Saturdays.
  assert.equal(fee('2026-11-11T09:00', '2026-11-10').band, 'statutory');
});

test('the Apps Script form of the module is plain globals that behave the same', () => {
  const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'rules.js'), 'utf8');
  // The same transform deploy.py applies on upload.
  const stripped = source.replace(/^export /gm, '');

  assert.ok(!/^export /m.test(stripped), 'no export keyword may survive; Apps Script cannot parse it');
  assert.ok(!/\bimport\b/.test(stripped), 'rules.js must not import anything; Apps Script has no module loader');

  // Apps Script evaluates every file into one shared global scope.
  const globals = vm.createContext({});
  vm.runInContext(stripped, globals);
  assert.equal(globals.PRICES, undefined, 'no prices in the code');
  for (const name of ['STAY_HOURS', 'stayHours', 'fridayRules', 'stayTypeAllowed', 'stayFootprint', 'storedFootprint', 'requestFootprint', 'eventFootprint', 'footprintEvent', 'footprintsClash', 'footprintFits', 'footprintConflicts', 'occupiedSpans', 'HOLIDAY_EVES', 'FRIDAY_CHECK_OUT', 'CLEANING_MINUTES', 'PRICE_ROW_OF', 'FRIDAY_PACKAGE_OF', 'PREP_END', 'STAY_TYPES', 'HOLD_HOURS', 'MAX_NIGHTS', 'HORIZON_DAYS', 'blockedNights', 'validateRequest', 'stayRange', 'isHoldActive', 'whatsappNumber', 'checkPrices', 'pricesFromRows', 'pricesVersionOf', 'validateBlock', 'BLOCK_REASONS', 'HOLD_MAX_HOURS', 'cancellationFee', 'stayStartsAt', 'validatePayment', 'money', 'paidOf', 'paymentStatus', 'cancelledMoney', 'priceLines', 'PAYMENT_KINDS']) {
    assert.ok(globals[name] !== undefined, `Code.js calls ${name}, so it must be a global`);
  }
  assert.equal(globals.estimatePrice('couple', 2, 3, PRICES, '2026-10-09'), estimatePrice('couple', 2, 3, PRICES, '2026-10-09'));
  // Objects built inside the vm carry that realm's prototypes, so compare them as plain JSON.
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(globals.stayRange('bride_day', '2026-10-10', '')), stayRange('bride_day', '2026-10-10', ''));
  assert.deepEqual(plain(globals.stayFootprint('bride_day', '2026-10-14', '')), stayFootprint('bride_day', '2026-10-14', ''));
  assert.equal(globals.PREP_START, '08:00', 'the named hours are read from the table after it is declared');
  assert.equal(globals.validateRequest({ ...valid }, '2026-09-15', PRICES).value.estimate, validateRequest({ ...valid }, '2026-09-15', PRICES).value.estimate);
});

test('a campaign tag is cleaned, never refused', async () => {
  const { cleanCampaign, campaignLabel } = await import('./rules.js');
  assert.equal(cleanCampaign(undefined), null);
  assert.equal(cleanCampaign('meta'), null);
  assert.equal(cleanCampaign({ source: '  ', fbclid: 'x' }), null);
  assert.deepEqual(cleanCampaign({ source: 'meta', medium: 'paid', campaign: 'כלות – אוקטובר (IL) 💍', content: 'וידאו<script>' }), {
    source: 'meta',
    medium: 'paid',
    campaign: 'כלות – אוקטובר (IL) 💍',
    content: 'וידאו script',
  });
  // Line breaks and quotes go; each value is cut to 40 characters, the whole tag to 120.
  assert.equal(cleanCampaign({ source: 'a\nb"c' }).source, 'a b c');
  const long = 'א'.repeat(60);
  const c = cleanCampaign({ source: long, medium: long, campaign: long, content: long });
  assert.equal([...c.source].length, 40);
  assert.equal([...c.medium].length, 40);
  assert.equal([...c.campaign].length, 40);
  assert.equal(c.content, undefined);
  assert.equal(campaignLabel({ source: 'meta', medium: 'paid', campaign: 'כלות', content: 'וידאו' }), 'meta / כלות / וידאו');
  assert.equal(campaignLabel(null), '');
});

test('validateRequest returns the campaign tag outside the request', async () => {
  const { validateRequest } = await import('./rules.js');
  const r = validateRequest({ stayType: 'couple', checkIn: '2030-03-04', checkOut: '2030-03-06', adults: 2, name: 'בדיקה', phone: '0501234567', campaign: { source: 'meta' } }, '2030-01-01', { couple_weekday: 900, couple_weekend: 1100 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.campaign, { source: 'meta' });
  assert.equal(r.value.campaign, undefined);
  const plain = validateRequest({ stayType: 'couple', checkIn: '2030-03-04', checkOut: '2030-03-06', adults: 2, name: 'בדיקה', phone: '0501234567' }, '2030-01-01', null);
  assert.equal(plain.campaign, null);
});

test('nightRanges: consecutive nights become one range with an exclusive end, across months and years', () => {
  assert.deepEqual(nightRanges([]), []);
  assert.deepEqual(nightRanges(['2026-10-05']), [{ start: '2026-10-05', end: '2026-10-06' }]);
  assert.deepEqual(nightRanges(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-03']), [
    { start: '2026-12-30', end: '2027-01-02' },
    { start: '2027-01-03', end: '2027-01-04' },
  ]);
  // Any order, repeats, and the nights the clocks change.
  const nights = ['2027-03-27', '2027-03-26', '2027-03-25', '2027-03-26'];
  assert.deepEqual(nightRanges(nights), [{ start: '2027-03-25', end: '2027-03-28' }]);
  assert.equal(nights[0], '2027-03-27', 'the input is not reordered');
});
