// Editing a booking (P5, docs/private/p5-editing-plan.md): the effective wedding date, derived extra
// nights, the stored span of an extended or reshaped package, the event normalisation, the list's
// price of a whole stay and its deltas, priceEdit, validateEdit and the manual booking's fields.
// Dates: Tuesday 9.3.2027 is the wedding day of most rows (Sun–Wed nights 1,050, Thu–Sat 1,200).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPriceList,
  derivedNights,
  editForm,
  effectiveWedding,
  eventStayShape,
  priceAmount,
  priceEdit,
  requestAtEvent,
  seedPricing,
  stayDelta,
  stayQuote,
  storedSpan,
  validateBlock,
  validateEdit,
  cleanLabel,
  createPricing,
  bridePackage,
} from './rules.js';

const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };
const LIST = buildPriceList(BASE, [], '2026-11-17', false);
const W = '2027-03-09';
const bride = (stayType, extra = {}) => ({ stayType, checkIn: W, checkOut: '2027-03-10', start: '2027-03-08', end: '2027-03-10', nights: 1, adults: 2, participants: 3, name: 'כלה', phone: '0501234567', email: '', notes: '', ref: '1001', ...extra });
const couple = (checkIn, checkOut, extra = {}) => ({ stayType: 'couple', checkIn, checkOut, start: checkIn, end: checkOut, nights: 2, adults: 2, participants: 0, name: 'זוג', phone: '0501234567', email: '', notes: '', ref: '1002', ...extra });
const r = (start, end) => ({ start, end });

test('the effective wedding date follows storedSpan: kept while the event covers it, moved with it otherwise', () => {
  const req = bride('bride_day_wedding_night');
  assert.equal(effectiveWedding(req, r('2027-03-08', '2027-03-10')), W);
  assert.equal(effectiveWedding(req, r('2027-03-08', '2027-03-12')), W, 'extended after');
  assert.equal(effectiveWedding(req, r('2027-03-15', '2027-03-17')), '2027-03-16', 'moved +7 days');
  assert.equal(effectiveWedding(req, r('2027-03-07', '2027-03-09')), '2027-03-08', 'moved −1 day');
  assert.equal(effectiveWedding(req, r('2027-03-09', '2027-03-13')), '2027-03-10', 'moved +1 day and stretched');
  assert.equal(effectiveWedding(req, r('2027-03-20', '2027-03-21')), W, 'one night: the stored date');
});

test('derived nights: after a package with the wedding night; +1 and each night after for a stretched prep day', () => {
  const at = (type, start, end) => derivedNights(bride(type), r(start, end));
  for (const t of ['bride_day_wedding_night', 'bride_combined']) {
    assert.equal(at(t, '2027-03-08', '2027-03-10'), 0, t);
    assert.equal(at(t, '2027-03-08', '2027-03-11'), 1, t);
    assert.equal(at(t, '2027-03-08', '2027-03-12'), 2, t);
    assert.equal(at(t, '2027-03-07', '2027-03-10'), 0, `${t}: nights before are never derived`);
    assert.equal(at(t, '2027-03-15', '2027-03-17'), 0, `${t}: moved, no phantom nights`);
    assert.equal(at(t, '2027-03-07', '2027-03-09'), 0, `${t}: moved −1 day`);
  }
  for (const t of ['bride_day', 'bride_night_day']) {
    assert.equal(at(t, '2027-03-08', '2027-03-10'), 0, t);
    assert.equal(at(t, '2027-03-08', '2027-03-11'), 2, `${t} stretched one day: the wedding night and the next`);
    assert.equal(at(t, '2027-03-08', '2027-03-12'), 3, t);
  }
  assert.equal(derivedNights(bride('bride_combined'), r('2027-03-20', '2027-03-21')), 0, 'one night');
  assert.equal(derivedNights(couple('2027-03-09', '2027-03-11'), r('2027-03-09', '2027-03-14')), 0, 'couple stays have none');
  assert.equal(derivedNights({ stayType: 'wedding_night', checkIn: W, checkOut: '2027-03-11' }, r(W, '2027-03-11')), 0);
});

test('storedSpan: stretched after keeps the package start and ends 12:00; before keeps the hull; every type', () => {
  const span = (type, start, end) => storedSpan(bride(type), start, end);
  const rows = {
    bride_day_wedding_night: { after: ['2027-03-09T08:00', '2027-03-11T12:00'], before: ['2027-03-07T15:00', '2027-03-10T12:00'], both: ['2027-03-07T15:00', '2027-03-11T12:00'] },
    bride_combined: { after: ['2027-03-08T15:00', '2027-03-11T12:00'], before: ['2027-03-07T15:00', '2027-03-10T12:00'], both: ['2027-03-07T15:00', '2027-03-11T12:00'] },
    bride_day: { after: ['2027-03-09T08:00', '2027-03-11T12:00'], before: ['2027-03-07T15:00', '2027-03-10T11:00'], both: ['2027-03-07T15:00', '2027-03-11T12:00'] },
    bride_night_day: { after: ['2027-03-08T15:00', '2027-03-11T12:00'], before: ['2027-03-07T15:00', '2027-03-10T11:00'], both: ['2027-03-07T15:00', '2027-03-11T12:00'] },
    bride_friday: { after: ['2027-03-08T15:00', '2027-03-11T12:00'], before: ['2027-03-07T15:00', '2027-03-10T11:00'], both: ['2027-03-07T15:00', '2027-03-11T12:00'] },
    bride_friday_wedding_night: { after: ['2027-03-08T15:00', '2027-03-11T12:00'], before: ['2027-03-07T15:00', '2027-03-10T12:00'], both: ['2027-03-07T15:00', '2027-03-11T12:00'] },
  };
  for (const [type, want] of Object.entries(rows)) {
    assert.deepEqual(span(type, '2027-03-08', '2027-03-11'), { start: want.after[0], end: want.after[1] }, `${type} after`);
    assert.deepEqual(span(type, '2027-03-07', '2027-03-10'), { start: want.before[0], end: want.before[1] }, `${type} before`);
    assert.deepEqual(span(type, '2027-03-07', '2027-03-11'), { start: want.both[0], end: want.both[1] }, `${type} both`);
  }
  assert.deepEqual(span('bride_day_wedding_night', '2027-03-08', '2027-03-12'), { start: '2027-03-09T08:00', end: '2027-03-12T12:00' }, 'two nights after');
  assert.deepEqual(span('bride_day_wedding_night', '2027-03-09', '2027-03-13'), { start: '2027-03-10T08:00', end: '2027-03-13T12:00' }, 'moved +1 day and extended');
  // An extended prep day + wedding night leaves the day before free for another bride's prep day,
  // which ends at 16:00 on 8.3, before its 08:00 start on 9.3.
  assert.ok(span('bride_day_wedding_night', '2027-03-08', '2027-03-11').start > '2027-03-08T16:00');
});

test('requestAtEvent: the event is the truth for every reader', () => {
  const c = requestAtEvent(couple('2027-03-09', '2027-03-11'), r('2027-03-10', '2027-03-13'));
  assert.deepEqual([c.checkIn, c.checkOut, c.start, c.end, c.nights], ['2027-03-10', '2027-03-13', '2027-03-10', '2027-03-13', 3]);
  const moved = requestAtEvent(bride('bride_combined'), r('2027-03-15', '2027-03-17'));
  assert.deepEqual([moved.checkIn, moved.checkOut, moved.start, moved.end, moved.nights], ['2027-03-16', '2027-03-17', '2027-03-15', '2027-03-17', 2]);
  const extended = requestAtEvent(bride('bride_day_wedding_night'), r('2027-03-08', '2027-03-12'));
  assert.deepEqual([extended.checkIn, extended.end, extended.nights], [W, '2027-03-10', 1], 'package nights only; derived nights are not stored');
  const original = bride('bride_day');
  requestAtEvent(original, r('2027-03-15', '2027-03-17'));
  assert.equal(original.checkIn, W, 'a copy: the request itself is untouched');
});

test('the shapes the edit form cannot express', () => {
  assert.equal(eventStayShape(bride('bride_combined'), r('2027-03-08', '2027-03-11')), '', 'extended after is editable');
  assert.equal(eventStayShape(bride('bride_combined'), r('2027-03-07', '2027-03-10')), 'stretched_before');
  assert.equal(eventStayShape(bride('bride_day'), r('2027-03-08', '2027-03-11')), 'stretched_day');
  assert.equal(eventStayShape(bride('bride_night_day'), r('2027-03-08', '2027-03-11')), 'stretched_day');
  assert.equal(eventStayShape(bride('bride_day_wedding_night'), r('2027-03-09', '2027-03-10')), 'one_night');
  assert.equal(eventStayShape(bride('bride_day'), r('2027-03-15', '2027-03-17')), '', 'moved is editable');
  assert.equal(eventStayShape(couple('2027-03-09', '2027-03-11'), r('2027-03-01', '2027-03-11')), '');
  assert.equal(eventStayShape({ stayType: 'nope' }, r('2027-03-01', '2027-03-02')), 'invalid');
});

test('stayQuote and its deltas: nights added and removed, a move to the weekend, a switch and its revert, a third guest', () => {
  const c2 = couple('2027-03-09', '2027-03-11');
  assert.equal(stayQuote(LIST, c2, r('2027-03-09', '2027-03-11')).price, 2100);
  assert.equal(stayDelta(LIST, c2, r('2027-03-09', '2027-03-11'), c2, r('2027-03-09', '2027-03-12')), 1200, '+1 night (Thursday)');
  assert.equal(stayDelta(LIST, c2, r('2027-03-09', '2027-03-11'), c2, r('2027-03-09', '2027-03-10')), -1050, '−1 night');
  assert.equal(stayDelta(LIST, c2, r('2027-03-09', '2027-03-11'), c2, r('2027-03-11', '2027-03-13')), 300, 'same length, weekday → weekend');
  assert.equal(stayDelta(LIST, c2, r('2027-03-09', '2027-03-11'), { ...c2, adults: 3 }, r('2027-03-09', '2027-03-11')), 735, 'the third guest');
  const dwn = bride('bride_day_wedding_night');
  assert.deepEqual({ ...stayQuote(LIST, dwn, r('2027-03-08', '2027-03-12')) }, { price: 2750 + 2250, pkg: 2750, block: 2250, blockStart: '2027-03-10', blockNights: 2, minimum: 1 });
  assert.equal(stayDelta(LIST, dwn, r('2027-03-08', '2027-03-12'), dwn, r('2027-03-08', '2027-03-11')), -1200, 'an extra night removed');
  assert.equal(stayDelta(LIST, bride('bride_day'), r('2027-03-08', '2027-03-10'), dwn, r('2027-03-08', '2027-03-10')), 900, 'a night-after switch');
  assert.equal(stayDelta(LIST, dwn, r('2027-03-08', '2027-03-10'), bride('bride_day'), r('2027-03-08', '2027-03-10')), -900, 'the switch reverted');
  assert.equal(stayDelta(LIST, dwn, r('2027-03-08', '2027-03-10'), bride('bride_combined'), r('2027-03-08', '2027-03-10')), null, 'no list price for the combined package: no coerced sum');
  const comb = bride('bride_combined');
  assert.equal(stayDelta(LIST, comb, r('2027-03-08', '2027-03-10'), comb, r('2027-03-08', '2027-03-11')), 1050, 'the same package: its block alone, even without a package price');
  const wn = { stayType: 'wedding_night', checkIn: W, checkOut: '2027-03-10', adults: 2 };
  assert.equal(stayDelta(LIST, wn, r(W, '2027-03-10'), wn, r(W, '2027-03-12')), 0, 'a wedding night stays flat');
  assert.equal(stayQuote(null, c2, r('2027-03-09', '2027-03-11')), null);
});

const consoleCouple = (extra = {}) => ({ req: couple('2027-03-09', '2027-03-11'), range: r('2027-03-09', '2027-03-11'), pricing: null, estimate: 2100, consoleBooking: true, ...extra });
const longer = { req: couple('2027-03-09', '2027-03-12'), range: r('2027-03-09', '2027-03-12') };

test('priceEdit: a phone booking\'s price is the agreed base; a night and a service go on top; a discount; a manual total', () => {
  const p = priceEdit(LIST, consoleCouple(), longer, [{ label: 'ארוחת בוקר', price: 200 }], 0, null);
  assert.equal(p.ok, true);
  assert.deepEqual({ ...p.pricing, extras: p.pricing.extras.map((x) => ({ ...x })) }, { base: 2100, addedNights: 1200, extras: [{ label: 'ארוחת בוקר', price: 200 }], discountPct: 0, manualPrice: null, final: 3500, agreed: true });
  assert.equal(p.lines.addedNights, 1200, 'the added nights are their own line');
  assert.equal(priceEdit(LIST, consoleCouple(), longer, [{ label: 'ארוחת בוקר', price: 200 }], 10, null).pricing.final, 3150);
  const manual = priceEdit(LIST, consoleCouple(), null, [], 0, 1800);
  assert.deepEqual([manual.pricing.final, manual.pricing.manualPrice, manual.pricing.agreed, manual.needs], [1800, 1800, true, '']);
  const free = priceEdit(LIST, consoleCouple(), null, [], 100, null);
  assert.deepEqual([free.pricing.final, free.pricing.agreed], [0, true], 'a 100% discount');
  assert.deepEqual({ ...priceAmount(free.pricing, 2100, true) }, { amount: 0, agreed: true }, 'a final of 0 counts');
});

test('priceEdit: seeding from P1\'s agreed price, an untouched name-only edit, an unagreed estimate re-quoted', () => {
  const p1 = { base: 2100, extras: [], discountPct: 0, manualPrice: 1900, final: 1900, agreed: true };
  assert.deepEqual({ ...seedPricing(p1, 2100, false) }, { base: 1900, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 1900, agreed: true });
  const added = priceEdit(LIST, consoleCouple({ pricing: p1, consoleBooking: false }), longer, [{ label: 'יין', price: 150 }], 0, null);
  assert.equal(added.pricing.final, 1900 + 1200 + 150, 'a P1-agreed booking: the night and the service on top');
  const site = { req: couple('2027-03-09', '2027-03-11'), range: r('2027-03-09', '2027-03-11'), pricing: null, estimate: 2100, consoleBooking: false };
  const nameOnly = priceEdit(LIST, site, { req: { ...site.req, name: 'אחר' }, range: site.range }, undefined, undefined, undefined);
  assert.equal(nameOnly.changed, false, 'a name-only edit leaves the price untouched (nothing written)');
  assert.deepEqual([nameOnly.pricing.final, nameOnly.pricing.agreed], [2100, false]);
  const requoted = priceEdit(LIST, site, longer, [], 0, null);
  assert.deepEqual([requoted.pricing.base, requoted.pricing.addedNights, requoted.pricing.final, requoted.pricing.agreed], [3300, 0, 3300, false], 'an unagreed price is quoted afresh');
  const priced = priceEdit(LIST, site, null, [{ label: 'פרחים', price: 300 }], 0, null);
  assert.deepEqual([priced.pricing.final, priced.pricing.agreed], [2400, true], 'any owner price action agrees it');
  const p5 = priceEdit(LIST, consoleCouple({ pricing: added.pricing }), null, added.pricing.extras, 0, null);
  assert.equal(p5.changed, false, 'the P5 shape is read back as it is');
});

test('priceEdit: by arrangement, no price, price needed, the manual-total choice', () => {
  const held = { req: bride('bride_combined'), range: r('2027-03-08', '2027-03-10'), pricing: null, estimate: 0, consoleBooking: true };
  const none = priceEdit(LIST, held, null, [], 0, null);
  assert.deepEqual([none.pricing.base, none.pricing.final, none.pricing.agreed, none.needs], [null, null, false, 'price_missing'], 'a prompt, not a block');
  const withExtra = priceEdit(LIST, held, null, [{ label: 'קישוט', price: 400 }], 0, null);
  assert.equal(withExtra.pricing.final, null, 'no base: no coerced sum');
  const agreedDwn = { req: bride('bride_day_wedding_night'), range: r('2027-03-08', '2027-03-10'), pricing: null, estimate: 2750, consoleBooking: true };
  const toCombined = priceEdit(LIST, agreedDwn, { req: bride('bride_combined'), range: r('2027-03-08', '2027-03-10') }, [], 0, null);
  assert.deepEqual([toCombined.needs, toCombined.pricing.final], ['price_needed', null], 'an agreed price is never dropped');
  assert.equal(priceEdit(LIST, agreedDwn, { req: bride('bride_combined'), range: r('2027-03-08', '2027-03-10') }, [], 0, 2750, { choice: 'keep' }).needs, '');
  const noList = priceEdit(null, agreedDwn, { req: agreedDwn.req, range: r('2027-03-08', '2027-03-11') }, [], 0, null);
  assert.equal(noList.needs, 'price_needed', 'no list: no quote');
  const manualSet = { ...consoleCouple(), pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: 2000, final: 2000, agreed: true } };
  assert.equal(priceEdit(LIST, manualSet, longer, [], 0, 2000).needs, 'manual_choice', 'a stay change while a manual total is set asks');
  assert.equal(priceEdit(LIST, manualSet, null, [{ label: 'x', price: 1 }], 0, 2000).needs, 'manual_choice', 'an extra too');
  const kept = priceEdit(LIST, manualSet, longer, [], 0, 2000, { choice: 'keep' });
  assert.deepEqual([kept.needs, kept.pricing.final, kept.pricing.addedNights], ['', 2000, 1200]);
  assert.equal(priceEdit(LIST, manualSet, longer, [], 0, 3200, { choice: 'add' }).pricing.final, 3200);
  const cleared = priceEdit(LIST, manualSet, longer, [], 0, null);
  assert.deepEqual([cleared.needs, cleared.pricing.final], ['', 3300], 'cleared: computed again from the base');
});

test('priceEdit: refusals and warnings: too high, too many or bad extras, labels cleaned, eight full labels fit, two-night specials, minimums', () => {
  const big = { ...consoleCouple(), estimate: 99000 };
  assert.equal(priceEdit(LIST, big, null, [{ label: 'x', price: 2000 }], 0, null).errors.final, 'too_high');
  assert.equal(priceEdit(LIST, consoleCouple(), null, Array(9).fill({ label: 'x', price: 1 }), 0, null).errors.extras, 'too_many');
  assert.equal(priceEdit(LIST, consoleCouple(), null, [{ label: '   ', price: 1 }], 0, null).errors.extras, 'invalid');
  assert.equal(priceEdit(LIST, consoleCouple(), null, [{ label: 'x', price: 1.5 }], 0, null).errors.extras, 'invalid');
  assert.equal(priceEdit(LIST, consoleCouple(), null, [], 101, null).errors.discountPct, 'invalid');
  assert.equal(priceEdit(LIST, consoleCouple(), null, [], 0, 0).errors.manualPrice, 'invalid');
  assert.equal(cleanLabel('  a"b\\c<d>\u0007e`f\'g  ', 40), 'a b c d e f g');
  const eight = Array(8).fill(0).map((_, i) => ({ label: 'ש'.repeat(39) + i, price: 100000 }));
  const p = priceEdit(LIST, consoleCouple(), null, eight, 0, 5000);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.ok(JSON.stringify(p.pricing).length <= 1024);
  const special = buildPriceList(BASE, [{ id: 'u2night1', name: 'מבצע', from: '2027-03-09', to: '2027-03-09', twoNight: 1500 }], '2026-11-17', false);
  const viaSpecial = priceEdit(special, consoleCouple({ estimate: 1500 }), longer, [], 0, null);
  assert.equal(viaSpecial.pricing.addedNights, 1800, 'the special no longer applies to three nights');
  assert.deepEqual([...viaSpecial.warnings], ['added_over_list'], 'more than the one night added costs on the list');
  const mins = buildPriceList(BASE, [{ id: 'umin3', name: 'מינימום', from: '2027-03-10', to: '2027-03-12', minimum: 3 }], '2026-11-17', true);
  const dwn = { req: bride('bride_day_wedding_night'), range: r('2027-03-08', '2027-03-10'), pricing: null, estimate: 2750, consoleBooking: true };
  const one = priceEdit(mins, dwn, { req: dwn.req, range: r('2027-03-08', '2027-03-11') }, [], 0, null);
  assert.equal(one.ok, true, 'a minimum the block misses never refuses');
  assert.deepEqual([...one.warnings], ['below_minimum']);
});

test('priceAmount: the price and whether it is agreed, from every shape', () => {
  assert.deepEqual({ ...priceAmount({ addedNights: 0, final: null, agreed: false }, 2100, true) }, { amount: null, agreed: false }, 'a P5 "no price" never falls back to the estimate');
  assert.deepEqual({ ...priceAmount({ addedNights: 0, final: 3000, agreed: false }, 2100, false) }, { amount: 3000, agreed: false });
  assert.deepEqual({ ...priceAmount({ final: 1900, agreed: true, manualPrice: 1900 }, 2100, false) }, { amount: 1900, agreed: true }, 'P1');
  assert.deepEqual({ ...priceAmount(null, 900, true) }, { amount: 900, agreed: true }, 'a console booking');
  assert.deepEqual({ ...priceAmount(null, 900, false) }, { amount: 900, agreed: false }, 'a website estimate');
  assert.deepEqual({ ...priceAmount(null, 0, true) }, { amount: null, agreed: false }, 'an estimate of 0 is none');
  assert.deepEqual({ ...createPricing(900, 10) }, { base: 900, addedNights: 0, extras: [], discountPct: 10, manualPrice: null, final: 810, agreed: true });
  assert.deepEqual({ ...createPricing(0, 10) }, { base: null, addedNights: 0, extras: [], discountPct: 10, manualPrice: null, final: null, agreed: false });
});

const OPTS = { today: '2027-01-01', now: '2027-01-01T10:00' };
const cur = (req, range, shape = '') => ({ req, range, shape });

test('validateEdit: only the changed fields are validated; the new request and range', () => {
  const old = couple('2027-03-09', '2027-03-11', { phone: '12' });
  const name = validateEdit(cur(old, r('2027-03-09', '2027-03-11')), { name: 'שם חדש' }, OPTS);
  assert.equal(name.ok, true, 'an older request whose phone no longer validates still gets a name fix');
  assert.deepEqual([name.req.name, name.stayChanged, [...name.changed]], ['שם חדש', false, ['name']]);
  assert.equal(validateEdit(cur(old, r('2027-03-09', '2027-03-11')), { phone: '34' }, OPTS).errors.phone, 'invalid');
  const moved = validateEdit(cur(couple('2027-03-09', '2027-03-11'), r('2027-03-09', '2027-03-11')), { checkIn: '2027-03-10', checkOut: '2027-03-13' }, OPTS);
  assert.deepEqual([moved.req.checkIn, moved.req.checkOut, moved.req.start, moved.req.end, moved.req.nights, moved.stayChanged], ['2027-03-10', '2027-03-13', '2027-03-10', '2027-03-13', 3, true]);
  assert.deepEqual({ ...moved.range }, r('2027-03-10', '2027-03-13'));
  assert.equal(validateEdit(cur(couple('2027-03-09', '2027-03-11'), r('2027-03-09', '2027-03-11')), { stayType: 'bride_day' }, OPTS).errors.stayType, 'invalid', 'couple ↔ bride: cancel and rebook');
  assert.equal(validateEdit(cur(couple('2027-03-09', '2027-03-11'), r('2027-03-09', '2027-03-11')), { checkOut: '2027-03-30' }, OPTS).errors.checkOut, 'too_long');
  assert.equal(validateEdit(cur(couple('2027-03-09', '2027-03-11'), r('2027-03-09', '2027-03-11')), { email: 'nope' }, OPTS).errors.email, 'invalid');
});

test('validateEdit: bride packages switch by the night before and after, and keep their own nights stored', () => {
  const dwn = bride('bride_day_wedding_night');
  const ext = validateEdit(cur(dwn, r('2027-03-08', '2027-03-10')), { extraNights: 1 }, OPTS);
  assert.equal(ext.ok, true);
  assert.deepEqual({ ...ext.range }, r('2027-03-08', '2027-03-11'));
  assert.deepEqual([ext.req.checkIn, ext.req.checkOut, ext.req.start, ext.req.end, ext.req.nights], [W, '2027-03-10', '2027-03-08', '2027-03-10', 1], 'derived nights are not stored');
  assert.equal(validateEdit(cur(bride('bride_day'), r('2027-03-08', '2027-03-10')), { extraNights: 1 }, OPTS).errors.extraNights, 'invalid', 'extra nights follow the wedding night');
  const after = validateEdit(cur(bride('bride_night_day'), r('2027-03-08', '2027-03-10')), { stayType: bridePackage(true, true) }, OPTS);
  assert.deepEqual([after.req.stayType, after.req.nights, after.req.switchedAfterStart], ['bride_combined', 2, undefined]);
  const movedDate = validateEdit(cur(dwn, r('2027-03-08', '2027-03-11')), { checkIn: '2027-03-16', extraNights: 1 }, OPTS);
  assert.deepEqual({ ...movedDate.range }, r('2027-03-15', '2027-03-18'), 'a wedding-date change keeps the extra nights');
  assert.equal(validateEdit(cur(dwn, r('2027-03-08', '2027-03-10')), { checkIn: '2027-01-01' }, OPTS).errors.checkIn, 'past', 'a wedding is tomorrow at the earliest');
  assert.equal(validateEdit(cur(dwn, r('2027-03-08', '2027-03-10')), { participants: 7 }, OPTS).errors.participants, 'invalid');
  assert.equal(validateEdit(cur(dwn, r('2027-03-08', '2027-03-10')), { participants: 6 }, OPTS).errors.participants, 'invalid', 'up to 5 since 17.12.2026');
  // A booking saved with 6 (the limit before 17.12.2026) keeps them while other fields change.
  const six = cur(bride('bride_day_wedding_night', { participants: 6 }), r('2027-03-08', '2027-03-10'));
  assert.equal(validateEdit(six, { adults: 3 }, OPTS).ok, true, 'an unchanged 6 stays valid');
  assert.equal(validateEdit(six, { participants: 5 }, OPTS).ok, true);
});

test('validateEdit: an event moved +1 day in Google Calendar, a name edit, then a night after: it stays where it was moved', () => {
  const stored = bride('bride_day_wedding_night');
  const range = r('2027-03-09', '2027-03-11');
  assert.equal(editForm(stored, range).checkIn, '2027-03-10');
  const named = validateEdit(cur(stored, range), { name: 'שם' }, OPTS);
  assert.deepEqual([named.req.checkIn, named.stayChanged], ['2027-03-10', false], 'normalised to the event, no date written');
  const extended = validateEdit(cur(named.req, range), { extraNights: 1 }, OPTS);
  assert.deepEqual({ ...extended.range }, r('2027-03-09', '2027-03-12'));
});

test('validateEdit: the edit windows: before the stay, while it runs, after it ends; read-only shapes', () => {
  const c = couple('2027-03-09', '2027-03-11');
  const running = { today: '2027-03-09', now: '2027-03-09T16:00' };
  assert.equal(validateEdit(cur(c, r('2027-03-09', '2027-03-11')), { checkOut: '2027-03-13' }, running).ok, true, 'the end may move');
  assert.equal(validateEdit(cur(c, r('2027-03-09', '2027-03-11')), { checkOut: '2027-03-09' }, running).ok, false, 'not to today or before');
  assert.equal(validateEdit(cur(c, r('2027-03-09', '2027-03-11')), { checkIn: '2027-03-10' }, running).errors.stay, 'started');
  assert.equal(validateEdit(cur(c, r('2027-03-09', '2027-03-11')), { adults: 3 }, running).errors.adults, 'started');
  assert.equal(validateEdit(cur(c, r('2027-03-09', '2027-03-11')), { name: 'שם', phone: '0509999999' }, running).ok, true, 'contact fields always');
  const ended = { today: '2027-03-12', now: '2027-03-12T09:00' };
  assert.equal(validateEdit(cur(c, r('2027-03-09', '2027-03-11')), { checkOut: '2027-03-14' }, ended).errors.stay, 'ended');
  assert.equal(validateEdit(cur(c, r('2027-03-09', '2027-03-11')), { notes: 'הערה' }, ended).ok, true);
  const nightDay = bride('bride_night_day');
  const evening = { today: '2027-03-08', now: '2027-03-08T20:00' };
  const switched = validateEdit(cur(nightDay, r('2027-03-08', '2027-03-10')), { stayType: 'bride_combined' }, evening);
  assert.equal(switched.ok, true, 'a night-after switch while the stay runs');
  assert.equal(switched.req.switchedAfterStart, true, 'the guest already arrived, and the texts keep saying so');
  assert.equal(validateEdit(cur(nightDay, r('2027-03-08', '2027-03-10')), { stayType: 'bride_day' }, evening).errors.stay, 'started', 'no night before removed');
  assert.equal(validateEdit(cur(bride('bride_combined'), r('2027-03-07', '2027-03-10'), 'stretched_before'), { extraNights: 1 }, OPTS).errors.stay, 'stay_not_editable');
  assert.equal(validateEdit(cur(bride('bride_combined'), r('2027-03-07', '2027-03-10'), 'stretched_before'), { name: 'שם' }, OPTS).ok, true);
});

test('validateBlock: the manual booking\'s origin, participants, wedding date, discount and the list price', () => {
  const base = { kind: 'phone', start: '2027-03-08', end: '2027-03-10', stayType: 'bride_combined', name: 'כלה', phone: '0501234567', adults: 2 };
  const ok = validateBlock({ ...base, origin: 'whatsapp', originNote: 'מ"הקבוצה"', participants: 4, discountPct: 10, useListPrice: true, weddingDate: W }, '2027-01-01');
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual([ok.value.origin, ok.value.originNote, ok.value.participants, ok.value.discountPct, ok.value.useListPrice], ['whatsapp', 'מ הקבוצה', 4, 10, true]);
  const old = validateBlock(base, '2027-01-01');
  assert.deepEqual([old.value.origin, old.value.participants, old.value.discountPct, old.value.useListPrice], ['phone', 0, 0, false], 'an older page: a phone booking, as today');
  assert.equal(validateBlock({ ...base, origin: 'fax' }, '2027-01-01').errors.origin, 'invalid');
  assert.equal(validateBlock({ ...base, participants: 9 }, '2027-01-01').errors.participants, 'invalid');
  assert.equal(validateBlock({ ...base, participants: 6 }, '2027-01-01').errors.participants, 'invalid', 'up to 5 since 17.12.2026');
  assert.equal(validateBlock({ ...base, participants: 5 }, '2027-01-01').ok, true);
  assert.equal(validateBlock({ ...base, weddingDate: '2027-03-10' }, '2027-01-01').errors.weddingDate, 'invalid');
  assert.equal(validateBlock({ ...base, discountPct: 5.5 }, '2027-01-01').errors.discountPct, 'invalid');
});

test('a wedding night moved or lengthened stays at its agreed flat price, even when the list lacks its price', () => {
  const wn = { stayType: 'wedding_night', checkIn: W, checkOut: '2027-03-10', start: W, end: '2027-03-10', nights: 1, adults: 2, name: 'זוג', phone: '0501234567', ref: '1003' };
  const { wedding_night, ...noFlat } = BASE;
  const lists = [LIST, buildPriceList({ ...noFlat, wedding_night: undefined }, [], '2026-11-17', false), null];
  for (const l of lists) {
    assert.equal(stayDelta(l, wn, r(W, '2027-03-10'), wn, r('2027-03-12', '2027-03-14')), 0);
    const p = priceEdit(l, { req: wn, range: r(W, '2027-03-10'), pricing: null, estimate: 1150, consoleBooking: true }, { req: { ...wn, checkIn: '2027-03-12', checkOut: '2027-03-14' }, range: r('2027-03-12', '2027-03-14') }, [], 0, null);
    assert.deepEqual([p.needs, p.pricing.final], ['', 1150], 'not price_needed');
  }
});

test('untouched fields with spaces or CRLF line breaks are not changes', () => {
  const req = { stayType: 'couple', checkIn: '2027-03-09', checkOut: '2027-03-11', adults: 2, name: ' דנה ', phone: '0501234567 ', email: '', notes: 'שורה\r\nשנייה ', ref: '1' };
  const f = editForm(req, r('2027-03-09', '2027-03-11'));
  assert.deepEqual([f.name, f.phone, f.notes], ['דנה', '0501234567', 'שורה\nשנייה']);
  const v = validateEdit({ req, range: r('2027-03-09', '2027-03-11'), shape: '' }, { ...f, notes: 'שורה\r\nשנייה' }, { today: '2027-01-01', now: '2027-01-01T10:00' });
  assert.deepEqual([...v.changed], []);
});

test('a bride package\'s extra nights may not run past the booking window', () => {
  const req = { stayType: 'bride_day_wedding_night', checkIn: '2027-12-28', checkOut: '2027-12-29', start: '2027-12-27', end: '2027-12-29', nights: 1, adults: 2, participants: 0, name: 'כלה', phone: '0501234567', ref: '1' };
  const opts = { today: '2027-01-01', now: '2027-01-01T10:00' };
  assert.equal(validateEdit({ req, range: r('2027-12-27', '2027-12-29'), shape: '' }, { extraNights: 3 }, opts).ok, true, 'ends 1.1.2028, inside the window');
  assert.equal(validateEdit({ req, range: r('2027-12-27', '2027-12-29'), shape: '' }, { extraNights: 5 }, opts).errors.extraNights, 'too_far');
});

test('an invalid discount is a field error, never a missing list price or a manual-total choice', () => {
  const current = { req: couple('2027-03-09', '2027-03-11'), range: r('2027-03-09', '2027-03-11'), pricing: null, estimate: 2100, consoleBooking: true };
  for (const bad of [12.5, NaN]) {
    const p = priceEdit(LIST, current, null, [], bad, null);
    assert.deepEqual([p.ok, p.errors.discountPct, p.needs], [false, 'invalid', ''], String(bad));
  }
  const manualSet = { ...current, pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: 2000, final: 2000, agreed: true } };
  assert.equal(priceEdit(LIST, manualSet, longer, [], 12.5, 2000).needs, '', 'no choice asked while a field is wrong');
});
