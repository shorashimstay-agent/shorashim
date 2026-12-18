// The new hours (P2, ClickUp z8r3feb5cv): one hours table, footprints (the guest span plus closed
// zones for cleaning, the hold before a morning preparation and the rest of a prep day), the Friday
// and holiday-eve packages, and the rules that pick the package for a wedding date.
// Dates: Wednesday 14.4.2027 is an ordinary day, Friday 16.4.2027 a Friday, Wednesday 21.4.2027 the
// eve of Pesach.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLEANING_MINUTES,
  COMBINED_CHECK_IN,
  FRIDAY_CHECK_OUT,
  FRIDAY_PACKAGE_OF,
  HOLIDAY_EVES,
  HOLIDAY_EVES_UNTIL,
  HORIZON_DAYS,
  NIGHT_BEFORE_CHECK_IN,
  PREP_END,
  PREP_HOLD_FROM,
  PREP_START,
  PRICE_KEYS,
  STAY_HOURS,
  STAY_TYPES,
  WEDDING_NIGHT_CHECK_OUT,
  addDays,
  bridePackage,
  buildPriceList,
  derivedNights,
  estimatePrice,
  eventFootprint,
  eventStayShape,
  findAlternatives,
  footprintEvent,
  fridayRules,
  fridayRuleDates,
  quoteStay,
  requestAtEvent,
  requestFootprint,
  stayFootprint,
  stayHours,
  stayNights,
  stayRange,
  staySpan,
  stayStartsAt,
  stayTypeAllowed,
  storedFootprint,
  storedSpan,
  validateBlock,
  validateEdit,
  validateRequest,
} from './rules.js';

const WED = '2027-04-14';
const FRI = '2027-04-16';
const EVE = '2027-04-21';
const TODAY = '2027-01-10';
const PRICES = { perNight: 850, weekendPerNight: 1050, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750, bride_combined: 3800 };
const guest = { adults: 2, name: 'דנה כהן', phone: '0501234567', email: '', notes: '' };

test('one hours table: the eight packages, and the named hours read from it', () => {
  assert.deepEqual(Object.keys(STAY_HOURS).sort(), Object.keys(STAY_TYPES).sort(), 'every stay type has its hours');
  assert.deepEqual(stayHours('bride_friday'), { in: '15:00', inDay: -1, out: '11:00', outDay: 0 });
  assert.equal(stayHours('nope'), null);
  const copy = stayHours('couple');
  copy.in = '09:00';
  assert.equal(STAY_HOURS.couple.in, '15:00', 'a copy: the table is never changed through it');
  assert.deepEqual([PREP_START, PREP_END, NIGHT_BEFORE_CHECK_IN, COMBINED_CHECK_IN, WEDDING_NIGHT_CHECK_OUT, FRIDAY_CHECK_OUT], ['08:00', '16:00', '15:00', '15:00', '12:00', '11:00']);
  assert.equal(CLEANING_MINUTES, 180);
  assert.ok(PREP_HOLD_FROM >= PREP_END, 'the hold before a prep morning starts when the prep day before it ends');
});

test('staySpan and stayStartsAt follow the table for every package, on a weekday, a Friday and an eve', () => {
  const expected = {
    couple: (d) => [d + 'T15:00', addDays(d, 2) + 'T11:00'],
    wedding_night: (d) => [d + 'T15:00', addDays(d, 1) + 'T12:00'],
    bride_day: (d) => [d + 'T08:00', d + 'T16:00'],
    bride_night_day: (d) => [addDays(d, -1) + 'T15:00', d + 'T16:00'],
    bride_day_wedding_night: (d) => [d + 'T08:00', addDays(d, 1) + 'T12:00'],
    bride_combined: (d) => [addDays(d, -1) + 'T15:00', addDays(d, 1) + 'T12:00'],
    bride_friday: (d) => [addDays(d, -1) + 'T15:00', d + 'T11:00'],
    bride_friday_wedding_night: (d) => [addDays(d, -1) + 'T15:00', addDays(d, 1) + 'T12:00'],
  };
  for (const d of [WED, FRI, EVE]) {
    for (const [type, want] of Object.entries(expected)) {
      const checkOut = type === 'couple' ? addDays(d, 2) : type === 'wedding_night' ? addDays(d, 1) : '';
      const span = staySpan(type, d, checkOut);
      assert.deepEqual([span.start, span.end], want(d), `${type} on ${d}`);
      const range = stayRange(type, d, checkOut);
      assert.equal(stayStartsAt(type, range.start), span.start, `${type} on ${d}: stayStartsAt is the span's start`);
    }
  }
});

test('footprints: cleaning after every departure, the hold before a prep morning, the rest of a prep day', () => {
  const zones = (type, d, out = '') => stayFootprint(type, d, out).closed.map((c) => `${c.start}/${c.end}`);
  assert.deepEqual(zones('bride_day', WED), ['2027-04-14T16:00/2027-04-14T19:00', '2027-04-13T16:00/2027-04-14T08:00', '2027-04-14T16:00/2027-04-15T00:00'], 'Wednesday: cleaning, the hold from Tuesday 16:00, the rest of the day');
  assert.deepEqual(zones('bride_day', FRI), ['2027-04-16T16:00/2027-04-16T19:00', '2027-04-15T16:00/2027-04-16T08:00'], 'an older prep day on a Friday: no closure');
  assert.deepEqual(zones('bride_day', EVE), ['2027-04-21T16:00/2027-04-21T19:00', '2027-04-20T16:00/2027-04-21T08:00'], 'nor on a holiday eve');
  assert.deepEqual(zones('bride_friday', FRI), ['2027-04-16T11:00/2027-04-16T14:00'], 'the Friday package: cleaning only');
  assert.deepEqual(zones('bride_friday_wedding_night', FRI), ['2027-04-17T12:00/2027-04-17T15:00']);
  assert.deepEqual(zones('bride_night_day', WED), ['2027-04-14T16:00/2027-04-14T19:00', '2027-04-14T16:00/2027-04-15T00:00']);
  assert.deepEqual(zones('bride_day_wedding_night', WED), ['2027-04-15T12:00/2027-04-15T15:00', '2027-04-13T16:00/2027-04-14T08:00']);
  assert.deepEqual(zones('couple', WED, '2027-04-16'), ['2027-04-16T11:00/2027-04-16T14:00']);
  assert.deepEqual(zones('wedding_night', WED, '2027-04-15'), ['2027-04-15T12:00/2027-04-15T15:00']);
  // A raw event (a closing, a hold, a manual event): its nights or times, then cleaning.
  assert.deepEqual(eventFootprint({ allDay: true, start: WED, end: '2027-04-16' }), { start: '2027-04-14T15:00', end: '2027-04-16T11:00', closed: [{ start: '2027-04-16T11:00', end: '2027-04-16T14:00' }] });
  assert.deepEqual(eventFootprint({ allDay: false, start: '2027-04-14T22:00', end: '2027-04-14T23:30' }).closed, [{ start: '2027-04-14T23:30', end: '2027-04-15T02:30' }], 'cleaning crosses midnight');
  // A footprint event keeps its zones as they are, even none.
  assert.deepEqual(eventFootprint({ allDay: false, start: '2027-04-14T08:00', end: '2027-04-14T16:00', closed: [] }).closed, []);
  const fp = stayFootprint('bride_day', WED, '');
  assert.deepEqual(eventFootprint(footprintEvent(fp)), fp);
  // A stored request: its package's footprint; without a usable type, its nights as a raw event.
  assert.deepEqual(requestFootprint({ stayType: 'bride_day', checkIn: WED, start: '2027-04-13', end: '2027-04-15' }), fp);
  assert.deepEqual(requestFootprint({ stayType: 'nope', start: WED, end: '2027-04-15' }).closed, [{ start: '2027-04-15T11:00', end: '2027-04-15T14:00' }]);
});

test('stored Friday packages: their spans when moved, stretched or shortened in Google Calendar (D7)', () => {
  const fri = { stayType: 'bride_friday', checkIn: FRI };
  const friNight = { stayType: 'bride_friday_wedding_night', checkIn: FRI };
  assert.deepEqual(storedSpan(fri, '2027-04-15', '2027-04-17'), { start: '2027-04-15T15:00', end: '2027-04-16T11:00' });
  assert.deepEqual(storedSpan(friNight, '2027-04-15', '2027-04-17'), { start: '2027-04-15T15:00', end: '2027-04-17T12:00' });
  assert.deepEqual(storedSpan(friNight, '2027-04-15', '2027-04-19'), { start: '2027-04-15T15:00', end: '2027-04-19T12:00' }, 'extra nights after the wedding night');
  // One night left.
  assert.deepEqual(storedSpan(fri, '2027-04-15', '2027-04-16'), { start: '2027-04-15T15:00', end: '2027-04-16T11:00' }, 'its own night before: its hours');
  assert.deepEqual(storedSpan(fri, '2027-04-16', '2027-04-17'), { start: '2027-04-16T15:00', end: '2027-04-17T11:00' }, 'the wedding night is not its own: that night');
  assert.deepEqual(storedSpan(friNight, '2027-04-15', '2027-04-16'), { start: '2027-04-15T15:00', end: '2027-04-16T11:00' }, 'the night before: to the Friday departure');
  assert.deepEqual(storedSpan(friNight, '2027-04-16', '2027-04-17'), { start: '2027-04-16T08:00', end: '2027-04-17T12:00' }, 'the wedding night: as the prep day + wedding night');
  assert.deepEqual(storedFootprint(friNight, '2027-04-16', '2027-04-17').closed, [{ start: '2027-04-17T12:00', end: '2027-04-17T15:00' }, { start: '2027-04-15T16:00', end: '2027-04-16T08:00' }], 'with its hold');
  assert.deepEqual(stayNights('bride_friday', FRI, ''), 1);
  assert.deepEqual(stayNights('bride_friday_wedding_night', '', ''), 2);
  // The event's own nights, extra nights and shapes.
  assert.deepEqual(stayRange('bride_friday', FRI, ''), { start: '2027-04-15', end: '2027-04-17' }, 'the [W-1, W+1) event range');
  assert.equal(derivedNights(friNight, { start: '2027-04-15', end: '2027-04-19' }), 2);
  assert.equal(derivedNights(fri, { start: '2027-04-15', end: '2027-04-17' }), 0);
  assert.equal(eventStayShape(fri, { start: '2027-04-15', end: '2027-04-18' }), 'stretched_day', 'extra nights follow only the wedding night');
  assert.equal(eventStayShape(friNight, { start: '2027-04-15', end: '2027-04-18' }), '');
  const at = requestAtEvent({ ...friNight, checkOut: '2027-04-17', start: '2027-04-15', end: '2027-04-17', nights: 2 }, { start: '2027-04-22', end: '2027-04-24' });
  assert.deepEqual([at.checkIn, at.start, at.end, at.nights], ['2027-04-23', '2027-04-22', '2027-04-24', 2], 'moved a week on');
});

test('stored regular packages: closures only for a real prep-day departure on an ordinary day', () => {
  // An older regular bride_night_day on a Friday reads its own hours: to 16:00, cleaning to 19:00, no closure.
  const old = storedFootprint({ stayType: 'bride_night_day', checkIn: FRI }, '2027-04-15', '2027-04-17');
  assert.deepEqual(old, { start: '2027-04-15T15:00', end: '2027-04-16T16:00', closed: [{ start: '2027-04-16T16:00', end: '2027-04-16T19:00' }] });
  // On a Wednesday it has the closure.
  assert.equal(storedFootprint({ stayType: 'bride_night_day', checkIn: WED }, '2027-04-13', '2027-04-15').closed.length, 2);
  // Shrunk to a night that is not its own (nightsSpan): no hold, no closure.
  assert.deepEqual(storedFootprint({ stayType: 'bride_day', checkIn: WED }, '2027-04-13', '2027-04-14'), { start: '2027-04-13T15:00', end: '2027-04-14T11:00', closed: [{ start: '2027-04-14T11:00', end: '2027-04-14T14:00' }] });
  // Moved two days on: the footprint moves with the wedding date.
  assert.deepEqual(storedFootprint({ stayType: 'bride_day', checkIn: WED }, '2027-04-15', '2027-04-17'), stayFootprint('bride_day', '2027-04-16', ''));
});

test('the Friday rules: Fridays and the seven yom-tov eves', () => {
  assert.equal(fridayRules(FRI), true);
  assert.equal(fridayRules(EVE), true);
  assert.equal(fridayRules(WED), false);
  assert.equal(fridayRules('2027-04-17'), false, 'a Saturday');
  assert.equal(fridayRules('nope'), false);
});

// The eves in HOLIDAY_EVES, checked against Node's Hebrew calendar.
const YOM_TOV = ['Tishri 1', 'Tishri 10', 'Tishri 15', 'Tishri 22', 'Nisan 15', 'Nisan 21', 'Sivan 6'];
const hebrew = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long' });
const hebrewDay = (date) => {
  const p = Object.fromEntries(hebrew.formatToParts(new Date(date + 'T00:00:00Z')).map((x) => [x.type, x.value]));
  return `${p.month} ${p.day}`;
};

test('every holiday eve listed is the eve of a yom-tov, and every such eve to the list\'s end is listed', () => {
  for (const eve of HOLIDAY_EVES) assert.ok(YOM_TOV.includes(hebrewDay(addDays(eve, 1))), `${eve} is the eve of ${hebrewDay(addDays(eve, 1))}`);
  const found = [];
  // A fixed lower bound: the list starts after the release (18.12.2026); no yom-tov falls between then and Pesach 2027.
  for (let d = '2027-01-01'; d <= HOLIDAY_EVES_UNTIL; d = addDays(d, 1)) {
    if (YOM_TOV.includes(hebrewDay(addDays(d, 1)))) found.push(d);
  }
  assert.deepEqual(found, HOLIDAY_EVES);
});

test('the holiday-eve list reaches past the booking window (a reminder: extend it before it fails)', () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.ok(HOLIDAY_EVES_UNTIL >= addDays(today, HORIZON_DAYS + 60), `extend HOLIDAY_EVES beyond ${HOLIDAY_EVES_UNTIL}`);
});

test('the package for the date: Friday packages only on a Friday or eve, and then the only bride packages', () => {
  for (const d of [FRI, EVE]) {
    for (const t of ['bride_day', 'bride_night_day', 'bride_day_wedding_night', 'bride_combined']) assert.equal(stayTypeAllowed(t, d), 'friday_package', `${t} on ${d}`);
    for (const t of ['bride_friday', 'bride_friday_wedding_night', 'couple', 'wedding_night']) assert.equal(stayTypeAllowed(t, d), '', `${t} on ${d}`);
  }
  for (const t of ['bride_friday', 'bride_friday_wedding_night']) assert.equal(stayTypeAllowed(t, WED), 'not_friday');
  for (const t of ['bride_day', 'bride_night_day', 'bride_day_wedding_night', 'bride_combined', 'couple', 'wedding_night']) assert.equal(stayTypeAllowed(t, WED), '');
  assert.equal(stayTypeAllowed('bride_day', 'nope'), '', 'a bad date is the date check\'s to refuse');
  assert.deepEqual(FRIDAY_PACKAGE_OF, { bride_day: 'bride_friday', bride_night_day: 'bride_friday', bride_day_wedding_night: 'bride_friday_wedding_night', bride_combined: 'bride_friday_wedding_night' });
  // The console's two controls.
  assert.deepEqual([bridePackage(false, false, true), bridePackage(true, false, true), bridePackage(false, true, true), bridePackage(true, true, true)], ['bride_friday', 'bride_friday', 'bride_friday_wedding_night', 'bride_friday_wedding_night']);
  assert.deepEqual([bridePackage(false, false), bridePackage(true, false, false), bridePackage(false, true), bridePackage(true, true)], ['bride_day', 'bride_night_day', 'bride_day_wedding_night', 'bride_combined']);
});

test('requests, closings and edits refuse a package that does not suit the wedding date', () => {
  const req = (stayType, checkIn) => validateRequest({ ...guest, stayType, checkIn, checkOut: '' }, TODAY, PRICES);
  assert.equal(req('bride_night_day', FRI).errors.stayType, 'friday_package');
  assert.equal(req('bride_day', EVE).errors.stayType, 'friday_package');
  assert.equal(req('bride_friday', WED).errors.stayType, 'not_friday');
  const fri = req('bride_friday', FRI);
  assert.equal(fri.ok, true);
  assert.deepEqual([fri.value.start, fri.value.end, fri.value.nights, fri.value.estimate], ['2027-04-15', '2027-04-17', 1, 2650], 'priced from the bride_night_day row');
  assert.equal(req('bride_friday_wedding_night', EVE).value.estimate, 3800, 'priced from the bride_combined row');
  assert.equal(req('bride_friday', '2026-12-01').errors.checkIn, 'past', 'the date problem comes first');
  // A phone booking: the wedding is the event's second day.
  const phone = { kind: 'phone', ...guest };
  assert.equal(validateBlock({ ...phone, stayType: 'bride_day', start: '2027-04-15', end: '2027-04-17' }, TODAY).errors.stayType, 'friday_package');
  assert.equal(validateBlock({ ...phone, stayType: 'bride_friday', start: '2027-04-13', end: '2027-04-15' }, TODAY).errors.stayType, 'not_friday');
  assert.equal(validateBlock({ ...phone, stayType: 'bride_friday_wedding_night', start: '2027-04-15', end: '2027-04-17' }, TODAY).ok, true);
  assert.equal(validateBlock({ ...phone, stayType: 'couple', start: '2027-04-16', end: '2027-04-17' }, TODAY).ok, true);
  // Edits: only when the package or the wedding date changes.
  const stored = { stayType: 'bride_night_day', checkIn: FRI, checkOut: '2027-04-17', start: '2027-04-15', end: '2027-04-17', nights: 1, ...guest, participants: 0 };
  const cur = { req: stored, range: { start: '2027-04-15', end: '2027-04-17' }, shape: '' };
  const opts = { today: TODAY, now: TODAY + 'T09:00' };
  assert.equal(validateEdit(cur, { name: 'דנה לוי' }, opts).ok, true, 'an older regular booking on a Friday is editable for its name');
  assert.equal(validateEdit(cur, { stayType: 'bride_combined' }, opts).errors.stayType, 'friday_package', 'a switch must pick a Friday package');
  assert.equal(validateEdit(cur, { stayType: 'bride_friday_wedding_night' }, opts).ok, true);
  assert.equal(validateEdit(cur, { checkIn: '2027-04-23' }, opts).errors.stayType, 'friday_package', 'moved to another Friday');
  const combined = { ...stored, stayType: 'bride_combined', nights: 2 };
  assert.equal(validateEdit({ req: combined, range: cur.range, shape: '' }, { extraNights: 1 }, opts).ok, true, 'an extra night only: the older package stays');
  const friStored = { ...stored, stayType: 'bride_friday' };
  assert.equal(validateEdit({ req: friStored, range: cur.range, shape: '' }, { checkIn: WED }, opts).errors.stayType, 'not_friday');
  assert.equal(validateEdit({ req: friStored, range: cur.range, shape: '' }, { checkIn: WED, stayType: 'bride_night_day' }, opts).ok, true);
});

test('the Friday packages are priced as the rows they stand in for; the sheet has no new rows', () => {
  const list = buildPriceList(PRICES, [], TODAY, false);
  assert.equal(quoteStay(list, 'bride_friday', '2027-04-15', 1, 2).price, 2650);
  assert.equal(quoteStay(list, 'bride_friday_wedding_night', '2027-04-15', 2, 3).price, 3800, 'no third-guest charge');
  assert.equal(estimatePrice('bride_friday', 1, 2, PRICES), 2650);
  const { bride_combined, ...noCombined } = PRICES;
  assert.equal(estimatePrice('bride_friday_wedding_night', 2, 2, noCombined), null, 'no combined row: no estimate');
  assert.ok(!PRICE_KEYS.includes('bride_friday') && !PRICE_KEYS.includes('bride_friday_wedding_night'));
});

test('alternatives fit as couple footprints: their cleaning may meet a closed zone, never a guest', () => {
  // A prep day on Wednesday 14.4: busy from Tuesday 16:00 to Thursday 00:00, its guest 08:00–16:00.
  const busy = [{ start: '2027-04-13T16:00', end: '2027-04-15T00:00' }];
  const occupied = [{ start: '2027-04-14T08:00', end: '2027-04-14T16:00' }];
  // Two nights asked from Tuesday 13.4: the 12th–14th clashes, the 15th–17th fits, the 11th–13th
  // fits (it leaves Tuesday at 11:00).
  const alt = findAlternatives(busy, '2027-04-13', 2, '2027-04-01', '2027-05-01', '2027-04-01', 3, undefined, occupied);
  assert.deepEqual(alt[0], { checkIn: '2027-04-15', checkOut: '2027-04-17' });
  assert.ok(alt.some((a) => a.checkIn === '2027-04-11'));
  // A guest at 12:00 on a departure day: a stay leaving that morning is refused for its cleaning.
  const guestAtNoon = [{ start: '2027-04-20T12:00', end: '2027-04-20T13:00' }];
  const near = findAlternatives(guestAtNoon, '2027-04-17', 2, '2027-04-01', '2027-05-01', '2027-04-01', 3, undefined, guestAtNoon);
  assert.ok(!near.some((a) => a.checkOut === '2027-04-20'), JSON.stringify(near));
  assert.deepEqual(findAlternatives(guestAtNoon, '2027-04-17', 2, '2027-04-01', '2027-05-01', '2027-04-01', 3), near, 'occupied defaults to busy');
});

// Staging run on b1699fc (G1, O11): a clash is named by the nights it is in, each night owning 15:00
// to 15:00, so a clash only in the daytime cleaning after a departure is the departing night's.
import { busySpans as busyOf, occupiedSpans as occupiedOf, spanConflicts as conflictsOf, footprintConflicts as publicConflictsOf } from './rules.js';

test('a clash is named by its nights, 15:00 to 15:00: the daytime cleaning belongs to the night before (G1, O11)', () => {
  const s = '2027-05-03';
  const allDay = (start, end) => ({ allDay: true, start, end });
  // G1: a block of two nights, then a couple from its second night: only that night.
  const block = allDay(s, addDays(s, 2));
  const couple = stayFootprint('couple', addDays(s, 1), addDays(s, 3));
  assert.deepEqual(conflictsOf([block], couple), [addDays(s, 1)]);
  const W = ['2027-04-01', '2027-07-01'];
  assert.deepEqual(publicConflictsOf(busyOf([block], ...W), occupiedOf([block], ...W), couple), [addDays(s, 1)], 'the same from the public availability');
  // O11: a closing of four nights over a one-night stay on its third: only that night.
  const closing = eventFootprint(allDay(s, addDays(s, 4)));
  const oneNight = footprintEvent(stayFootprint('couple', addDays(s, 2), addDays(s, 3)));
  assert.deepEqual(conflictsOf([oneNight], closing), [addDays(s, 2)]);
  // A couple leaving on the morning another one arrives: no clash; leaving a day later: the shared night.
  assert.deepEqual(conflictsOf([footprintEvent(stayFootprint('couple', s, addDays(s, 2)))], stayFootprint('couple', addDays(s, 2), addDays(s, 4))), []);
  assert.deepEqual(conflictsOf([footprintEvent(stayFootprint('couple', s, addDays(s, 3)))], stayFootprint('couple', addDays(s, 2), addDays(s, 4))), [addDays(s, 2)]);
});

test('clashes with a prep day name the night before it, the prep day\'s own night, or both, as the time says', () => {
  const D = WED; // 2027-04-14, an ordinary Wednesday
  const prep = footprintEvent(stayFootprint('bride_day', D, ''));
  const prevNight = addDays(D, -1);
  const named = (type, checkIn, checkOut = '') => conflictsOf([prep], stayFootprint(type, checkIn, checkOut));
  assert.deepEqual(named('couple', prevNight, D), [prevNight], 'a couple on the night before: the hold and the 08:00 start');
  assert.deepEqual(named('couple', D, addDays(D, 1)), [D], 'a couple on the prep day\'s evening');
  assert.deepEqual(named('bride_night_day', addDays(D, 1)), [D], 'tomorrow\'s bride arriving at 15:00');
  assert.deepEqual(named('bride_day', D), [prevNight, D], 'another prep day the same day: its morning and its afternoon');
  // The prep day as the new stay, against what is stored.
  const asNew = (type, checkIn, checkOut = '') => conflictsOf([footprintEvent(stayFootprint(type, checkIn, checkOut))], stayFootprint('bride_day', D, ''));
  assert.deepEqual(asNew('couple', prevNight, D), [prevNight]);
  assert.deepEqual(asNew('couple', D, addDays(D, 1)), [D]);
  assert.deepEqual(asNew('wedding_night', prevNight, D), [prevNight], 'a wedding night leaving at 12:00 on the prep day is the night before\'s (was both nights)');
  assert.deepEqual(asNew('bride_day_wedding_night', prevNight), [prevNight], 'likewise a prep day + wedding night the day before (was both nights)');
});

test('fridayRuleDates lists the Fridays and holiday eves in a range, sorted, end excluded', () => {
  assert.deepEqual(fridayRuleDates('2027-04-14', '2027-04-24'), ['2027-04-16', '2027-04-21', '2027-04-23']);
  assert.deepEqual(fridayRuleDates('2027-04-16', '2027-04-16'), [], 'an empty range');
  assert.deepEqual(fridayRuleDates('2027-04-17', '2027-04-23'), ['2027-04-21'], 'the eve only; the next Friday is the end, excluded');
  assert.deepEqual(fridayRuleDates('nope', '2027-04-23'), []);
});
