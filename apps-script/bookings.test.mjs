// Booking numbers, search and the booking card (Bookings.js), in Node with stand-ins for Google's
// services. The staging suite (tests/e2e, scenario N) checks them against the real calendars.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));

function memoryProps() {
  const m = new Map();
  return { getProperty: (k) => (m.has(k) ? m.get(k) : null), setProperty: (k, v) => m.set(k, String(v)), deleteProperty: (k) => m.delete(k), getProperties: () => Object.fromEntries(m), map: m };
}

function load(globals = {}) {
  const props = memoryProps();
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { adminSheetId: 'sheet' },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ...globals,
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'GuestMail.js', 'Summary.js', 'Bookings.js', 'History.js', 'Payments.js', 'Editing.js', 'Reminders.js', 'SignWell.js', 'Agreement.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  ctx.logEvent_ = () => {};
  ctx.today_ = () => '2026-12-16';
  ctx.fmt_ = (d, pattern) => (pattern.indexOf('T') >= 0 ? '2026-12-16T10:00' : '2026-12-16');
  return { ctx, props };
}

test('booking numbers are sequential strings of digits, from 1001 in production and 900001 on staging', () => {
  const prod = load();
  assert.deepEqual([prod.ctx.nextBookingNumber_(), prod.ctx.nextBookingNumber_(), prod.ctx.newRef_()], ['1001', '1002', '1003']);
  const staging = load({ CONFIG: { testHooks: true } });
  assert.equal(staging.ctx.nextBookingNumber_(), '900001');
  // A counter left behind by an older run keeps counting up, never back.
  prod.props.setProperty('bookingSeq', '1500');
  assert.equal(prod.ctx.nextBookingNumber_(), '1501');
});

test('the honeypot answers a plausible 4-digit number and never reads or moves the counter', () => {
  const { ctx, props } = load();
  for (let i = 0; i < 50; i++) assert.match(ctx.honeypotRef_(), /^[1-9]\d{3}$/);
  assert.equal(props.getProperty('bookingSeq'), null);
});

test('search folds Hebrew final letters, spaces and case', () => {
  const { ctx } = load();
  assert.equal(ctx.searchFold_('  מרים   כהן '), 'מרימ כהנ');
  assert.equal(ctx.searchFold_('Dana LEVI'), 'dana levi');
  assert.equal(ctx.searchFold_('מרים').indexOf(ctx.searchFold_('מרי')), 0);
});

/** A calendar of two bookings sharing a name part, an old SH- booking, a request, and a cancellation. */
function calendar(ctx) {
  const ev = (id, start, end, priv, shared = {}) => ({ id, iCalUID: id, start: { date: start }, end: { date: end }, summary: 'x', extendedProperties: { private: priv, shared } });
  const req = (ref, name, extra = {}) => JSON.stringify({ stayType: 'couple', checkIn: '2027-01-10', checkOut: '2027-01-12', start: '2027-01-10', end: '2027-01-12', nights: 2, adults: 2, name, phone: '0521234567', email: 'g@example.com', estimate: 1800, ref, ...extra });
  const bookings = [
    ev('b1', '2027-01-10', '2027-01-12', { request: req('1001', 'מרים כהן'), ref: '1001' }, { source: 'website' }),
    ev('b2', '2027-03-01', '2027-03-03', { request: req('1002', 'מרים לוי'), ref: '1002' }, { source: 'website' }),
    ev('b3', '2026-12-20', '2026-12-21', { request: req('SH-AB12C', 'דן ישן') }, { source: 'website' }),
    ev('b4', '2027-02-01', '2027-02-02', {}, { source: 'console', kind: 'block', reason: 'שיפוץ' }),
  ];
  const requests = [ev('r1', '2027-04-01', '2027-04-02', {}, { request: req('1003', 'רון בקשה'), ref: '1003', status: 'pending', createdAt: new Date().toISOString() })];
  ctx.listEvents_ = (keys) => ({ bookings: keys.includes('bookings') ? bookings : [], requests: keys.includes('requests') ? requests : [] });
  ctx.cancelledRows_ = () => [{ cancelledAt: '10.12.2026', ref: '1000', name: 'מרים בוטלה', stayLabel: 'חופשה זוגית', start: '01.01.2027', end: '02.01.2027', nights: '1', price: '₪900', by: 'האורח', id: 'gone' }];
  ctx.findBooking_ = (id) => bookings.find((b) => b.iCalUID === id) ?? null;
  ctx.findBookingByRef_ = (ref) => bookings.find((b) => b.extendedProperties.private.ref === ref) ?? null;
  return { bookings, requests };
}

test('search by number (new or old) is exact; by name it finds every booking sharing the part, cancellations too', () => {
  const { ctx } = load();
  calendar(ctx);
  const refs = (q) => [...ctx.searchBookings_(q).results].map((x) => x.ref);
  assert.deepEqual(refs('1002'), ['1002']);
  assert.deepEqual(refs('100'), [], 'a number matches exactly, never as a prefix');
  assert.deepEqual(refs('sh-ab12c'), ['SH-AB12C']);
  assert.deepEqual(refs('מרים').sort(), ['1000', '1001', '1002']);
  assert.deepEqual(refs('מרים כה'), ['1001'], 'a partial full name');
  assert.deepEqual(refs('בקשה'), ['1003'], 'pending requests are found');
  assert.deepEqual(refs('שיפוץ'), [], 'closings are not bookings');
  assert.equal(ctx.searchBookings_('מ').ok, false, 'two characters at least');
  const one = ctx.searchBookings_('1001').results[0];
  assert.equal(one.phone, undefined, 'results carry no phone or email');
  assert.equal(one.status, 'מאושרת');
  assert.equal(ctx.searchBookings_('1003').results[0].status, 'ממתינה לאישור');
  assert.equal(ctx.searchBookings_('1000').results[0].status, 'בוטלה');
});

test('the card: a booking with its contact and price, by number or old alias; a cancelled one read-only', () => {
  const { ctx } = load();
  const { bookings } = calendar(ctx);
  bookings[1].extendedProperties.private.refAlias = 'SH-OLD99';
  const card = ctx.getBooking_('1001').booking;
  assert.deepEqual([card.ref, card.name, card.phone, card.email, card.estimate, card.numbered, card.kind], ['1001', 'מרים כהן', '0521234567', 'g@example.com', 1800, true, 'booking']);
  assert.equal(ctx.getBooking_('SH-OLD99').booking.ref, '1002');
  assert.equal(ctx.getBooking_('SH-AB12C').booking.numbered, false);
  const gone = ctx.getBooking_('1000').booking;
  assert.equal(gone.status, 'בוטלה');
  assert.equal(gone.price, '₪900');
  assert.equal(gone.phone, undefined);
  assert.equal(ctx.getBooking_('9999').error, 'not_found');
});

test('giving an old booking a number keeps the old one as an alias and rewrites the guest description', () => {
  const { ctx } = load();
  const { bookings } = calendar(ctx);
  const patches = [];
  ctx.calendarRequest_ = (key, method, p, query, body) => ({ key, method, p, query, body });
  ctx.calendarCall_ = (r) => { patches.push(r); return { id: 'x' }; };
  const r = ctx.assignNumber_('b3');
  assert.deepEqual({ ...r }, { ok: true, ref: '1001', refAlias: 'SH-AB12C' });
  const body = patches[0].body;
  assert.equal(body.extendedProperties.private.ref, '1001');
  assert.equal(body.extendedProperties.private.refAlias, 'SH-AB12C');
  assert.equal(JSON.parse(body.extendedProperties.private.request).ref, '1001');
  assert.match(body.description, /מספר הזמנה: 1001/);
  assert.equal(patches[0].query.sendUpdates, 'none');
  assert.deepEqual({ ...ctx.assignNumber_('b1') }, { ok: true, ref: '1001', unchanged: true }, 'a numbered booking keeps its number');
});

test('indexing writes the ref on older bookings only, and a dry run writes nothing', () => {
  const { ctx } = load();
  calendar(ctx);
  const patched = [];
  ctx.calendarRequest_ = (key, method, p, query, body) => ({ p, body });
  ctx.calendarCall_ = (r) => { patched.push(r); return {}; };
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.indexRefs_(true))), { ok: true, dryRun: true, found: 1, indexed: 0, moved: 0, skipped: [] });
  assert.equal(patched.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.indexRefs_(false))), { ok: true, dryRun: false, found: 1, indexed: 1, moved: 0, skipped: [] });
  assert.equal(patched[0].p, '/b3');
  assert.deepEqual({ ...patched[0].body.extendedProperties.private }, { ref: 'SH-AB12C' });
});

test('the console routes search and the card read-only, and numbering once per click', () => {
  const { ctx } = load();
  calendar(ctx);
  assert.equal(ctx.consoleCall_({ op: 'searchBookings', args: { q: 'מרים' } }).ok, true);
  assert.equal(ctx.consoleCall_({ op: 'getBooking', args: { ref: '1001' } }).booking.ref, '1001');
  let once = 0;
  ctx.consoleOnce_ = (op, id, fn) => { once++; return fn(); };
  ctx.assignNumber_ = () => ({ ok: true, ref: '1009' });
  assert.equal(ctx.consoleCall_({ op: 'assignNumber', id: 'b3', args: { requestId: 'r' } }).ref, '1009');
  ctx.indexRefs_ = (dry) => ({ ok: true, dryRun: dry });
  assert.equal(ctx.consoleCall_({ op: 'indexRefs', args: { requestId: 'r2' } }).dryRun, true, 'a dry run unless asked otherwise');
  assert.equal(ctx.consoleCall_({ op: 'indexRefs', args: { requestId: 'r3', dryRun: false } }).dryRun, false);
  assert.equal(once, 3);
});

test('numbering an old booking keeps the guest notes inside or beside its request', () => {
  const { ctx } = load();
  const { bookings } = calendar(ctx);
  const old = bookings[2];
  old.extendedProperties.private.request = JSON.stringify({ ...JSON.parse(old.extendedProperties.private.request), notes: 'מגיעים עם תינוק' });
  const patches = [];
  ctx.calendarRequest_ = (key, method, p, query, body) => ({ body });
  ctx.calendarCall_ = (r) => { patches.push(r); return {}; };
  ctx.assignNumber_('b3');
  assert.equal(patches[0].body.extendedProperties.private.notes, 'מגיעים עם תינוק');
  assert.equal(patches[0].body.description, 'מספר הזמנה: 1001');
});

test('an old booking with its request in shared properties: numbering and indexing move it to private', () => {
  const { ctx } = load();
  const { bookings } = calendar(ctx);
  const req = JSON.stringify({ stayType: 'couple', checkIn: '2027-05-01', checkOut: '2027-05-02', start: '2027-05-01', end: '2027-05-02', nights: 1, adults: 2, name: 'ישן משותף', phone: '0529999999', notes: 'הערה', ref: 'SH-SHARD' });
  bookings.push({ id: 'b5', iCalUID: 'b5', start: { date: '2027-05-01' }, end: { date: '2027-05-02' }, extendedProperties: { private: {}, shared: { source: 'website', request: req } } });
  const patches = [];
  ctx.calendarRequest_ = (key, method, p, query, body) => ({ p, body });
  ctx.calendarCall_ = (r) => { patches.push(r); return {}; };
  const r = ctx.indexRefs_(false);
  assert.equal(r.moved, 1);
  const b5 = patches.find((x) => x.p === '/b5').body;
  assert.deepEqual({ ...b5.extendedProperties.shared }, { request: null, notes: null }, 'removed from what attendees see');
  assert.equal(JSON.parse(b5.extendedProperties.private.request).ref, 'SH-SHARD');
  assert.equal(b5.extendedProperties.private.notes, 'הערה');
  patches.length = 0;
  ctx.assignNumber_('b5');
  assert.deepEqual({ ...patches[0].body.extendedProperties.shared }, { request: null, notes: null });
  assert.equal(JSON.parse(patches[0].body.extendedProperties.private.request).ref, '1001');
});

test('numbering refuses closings and holds; a corrupted counter throws instead of reusing numbers', () => {
  const { ctx, props } = load();
  const { bookings } = calendar(ctx);
  ctx.calendarCall_ = () => { throw new Error('must not write'); };
  assert.equal(ctx.assignNumber_('b4').error, 'not_found');
  props.setProperty('bookingSeq', 'garbage');
  assert.throws(() => ctx.nextBookingNumber_(), /bookingSeq/);
  void bookings;
});

test('numbering rewrites only the number line of the description as the event has it now', () => {
  const { ctx, props } = load();
  const { bookings } = calendar(ctx);
  bookings[2].description = 'הגעה: 21.12.2026 מ-15:00 (הוזז ביד)\nמשהו שהבעלים כתבה\nמספר הזמנה: SH-AB12C';
  props.setProperty('summaryPending:SH-AB12C', new Date(Date.now() - 600000).toISOString()); // not a send still running
  const patches = [];
  ctx.calendarRequest_ = (key, method, p, query, body) => ({ body });
  ctx.calendarCall_ = (r) => { patches.push(r); return {}; };
  ctx.assignNumber_('b3');
  assert.equal(patches[0].body.description, 'הגעה: 21.12.2026 מ-15:00 (הוזז ביד)\nמשהו שהבעלים כתבה\nמספר הזמנה: 1001');
  assert.ok(props.getProperty('summaryPending:1001'), 'an unfinished summary follows the new number');
  assert.equal(props.getProperty('summaryPending:SH-AB12C'), null);
});

test('indexing never overwrites a shared request that no longer reads; it is listed instead', () => {
  const { ctx } = load();
  const { bookings } = calendar(ctx);
  bookings.push({ id: 'b6', iCalUID: 'b6', start: { date: '2027-05-01' }, end: { date: '2027-05-02' }, extendedProperties: { private: {}, shared: { source: 'website', request: '{"stayType":"couple","name":"חתוך' } } });
  const patched = [];
  ctx.calendarRequest_ = (key, method, p, query, body) => ({ p, body });
  ctx.calendarCall_ = (r) => { patched.push(r); return {}; };
  const r = ctx.indexRefs_(false);
  assert.deepEqual([...r.skipped], ['b6']);
  assert.equal(patched.some((x) => x.p === '/b6'), false);
});

test('the number line is found in a description edited in Google Calendar (HTML, <br> lines)', () => {
  const { ctx } = load();
  assert.equal(ctx.numberedDescription_('הגעה: 1.1<br>מספר הזמנה: SH-AB12C<br>הערה שלי', '1050'), 'הגעה: 1.1<br>מספר הזמנה: 1050<br>הערה שלי');
  assert.equal(ctx.numberedDescription_('<b>שלום</b>', '1050'), '<b>שלום</b><br>מספר הזמנה: 1050');
  assert.equal(ctx.numberedDescription_('שורה\nמספר הזמנה: SH-X', '1050'), 'שורה\nמספר הזמנה: 1050');
  assert.equal(ctx.numberedDescription_('', '1050'), 'מספר הזמנה: 1050');
});

test('numbering: a hand-made event gets only its ref; an unreadable shared request is never overwritten; a refused patch takes no number', () => {
  const { ctx, props } = load();
  const { bookings } = calendar(ctx);
  bookings.push({ id: 'm1', iCalUID: 'm1', summary: 'ידני', start: { date: '2027-06-01' }, end: { date: '2027-06-02' }, extendedProperties: {} });
  bookings.push({ id: 'u1', iCalUID: 'u1', start: { date: '2027-06-05' }, end: { date: '2027-06-06' }, extendedProperties: { private: {}, shared: { source: 'website', request: '{"cut' } } });
  const patches = [];
  ctx.calendarRequest_ = (k, m, p, q, body) => ({ body });
  ctx.calendarCall_ = (r) => { patches.push(r); return {}; };
  ctx.assignNumber_('m1');
  assert.deepEqual(Object.keys(patches[0].body.extendedProperties.private), ['ref']);
  assert.equal(patches[0].body.description, undefined);
  ctx.assignNumber_('u1');
  assert.equal(patches[1].body.extendedProperties.private.request, undefined, 'the cut shared request stays as it is');
  assert.equal(patches[1].body.extendedProperties.shared, undefined);
  const before = props.getProperty('bookingSeq');
  ctx.assertEventFits_ = () => { throw new Error('property_too_long:request'); };
  assert.throws(() => ctx.assignNumber_('b3'));
  assert.equal(props.getProperty('bookingSeq'), before, 'no number used up');
});

test('a marker younger than two minutes (a send still running) stays where it is', () => {
  const { ctx, props } = load();
  calendar(ctx);
  props.setProperty('summaryPending:SH-AB12C', new Date(Date.now() - 30000).toISOString());
  ctx.calendarRequest_ = () => ({});
  ctx.calendarCall_ = () => ({});
  ctx.assignNumber_('b3');
  assert.ok(props.getProperty('summaryPending:SH-AB12C'));
  assert.equal(props.getProperty('summaryPending:1001'), null);
});

test('a number line wrapped in a tag or after &nbsp; is replaced, not doubled', () => {
  const { ctx } = load();
  assert.equal(ctx.numberedDescription_('<div>מספר הזמנה:&nbsp;SH-AB12C</div>', '1050'), '<div>מספר הזמנה: 1050</div>');
});
