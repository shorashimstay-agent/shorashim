// The booking summary (Summary.js) and the request storage it relies on, run in Node with stand-ins
// for the Google services. The staging suite (tests/e2e) checks the real email and calendar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));

function load(globals = {}) {
  const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} }, CONFIG: { adminSheetId: 'sheet', ownerEmail: 'owner@example.com' }, ...globals });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'Mail.js', 'GuestMail.js', 'Summary.js', 'History.js', 'Bookings.js', 'Editing.js', 'Reminders.js', 'Payments.js', 'SignWell.js', 'Agreement.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  return ctx;
}

/** Script Properties in memory. */
function memoryProps() {
  const m = new Map();
  return {
    getProperty: (k) => (m.has(k) ? m.get(k) : null),
    setProperty: (k, v) => m.set(k, String(v)),
    deleteProperty: (k) => m.delete(k),
    getProperties: () => Object.fromEntries(m),
    map: m,
  };
}

const longNotes = (kind) => (kind === 'quotes' ? '"'.repeat(450) : kind === 'backslashes' ? '\\'.repeat(450) : 'א\n'.repeat(225));

test('a request with the longest notes still fits: the notes are their own property', () => {
  const ctx = load();
  for (const kind of ['quotes', 'backslashes', 'lines']) {
    const req = { stayType: 'bride_combined', checkIn: '2027-06-09', checkOut: '2027-06-10', start: '2027-06-08', end: '2027-06-10', nights: 2, adults: 3, participants: 5,
      name: 'א'.repeat(80), phone: '+972 (52) 123-4567-890', email: 'a'.repeat(100) + '@example.com', notes: longNotes(kind), lang: 'he', estimate: 3800, ref: '1001' };
    assert.ok(JSON.stringify(req).length > 1024, 'the old single property would have been cut by Google');
    const props = ctx.requestProps_(req, null, '2026-12-16T10:00:00Z');
    assert.doesNotThrow(() => ctx.fittedProps_(props), kind);
    assert.equal(JSON.parse(props.request).notes, undefined);
    assert.equal(props.notes, req.notes);
    assert.equal(props.ref, '1001');
    assert.equal(ctx.requestOf_(props).notes, req.notes, 'read back whole');
    const priv = ctx.bookingPrivate_(req, '', 0);
    assert.doesNotThrow(() => ctx.assertPropsFit_(priv), kind);
    assert.equal(ctx.requestOf_(priv).notes, req.notes);
  }
});

test('older events keep their notes inside the request, and are read the same way', () => {
  const ctx = load();
  assert.equal(ctx.requestOf_({ request: JSON.stringify({ ref: 'SH-ABCDE', notes: 'ישן' }) }).notes, 'ישן');
  assert.equal(ctx.requestOf_({ request: 'not json' }).ref, undefined);
  assert.equal(ctx.requestOf_({}).ref, undefined);
});

test('a value longer than the calendar keeps is refused, never written cut', () => {
  const ctx = load();
  assert.doesNotThrow(() => ctx.assertPropsFit_({ a: 'x'.repeat(1024) }));
  assert.throws(() => ctx.assertPropsFit_({ a: 'x'.repeat(1025) }), /property_too_long:a/);
  assert.throws(() => ctx.assertEventFits_({ extendedProperties: { private: { request: 'x'.repeat(2000) } } }), /property_too_long:request/);
});

test('an agreed price on approval is stored as the booking pricing, in P5\'s shape (the agreed price is the base)', () => {
  const ctx = load();
  const priv = ctx.bookingPrivate_({ ref: '1002', estimate: 3400 }, '', 3800);
  assert.deepEqual(JSON.parse(priv.pricing), { base: 3800, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 3800, agreed: true });
  assert.equal(ctx.bookingPrivate_({ ref: '1002', estimate: 3400 }, '', 0).pricing, undefined);
});

test('the summary carries the number and the hours from the rules, and no price and nothing internal', () => {
  const sent = [];
  const props = memoryProps();
  const ctx = load({
    MailApp: { sendEmail: (o) => sent.push(o) },
    PropertiesService: { getScriptProperties: () => props },
  });
  ctx.logEvent_ = () => {};
  const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-04', start: '2027-09-02', end: '2027-09-04', nights: 2, adults: 2, participants: 0, name: 'דנה', phone: '0521234567', email: 'guest@example.com', estimate: 1500, ref: '1003' };
  const item = { extendedProperties: { shared: { source: 'console', kind: 'phone' }, private: { request: JSON.stringify(req), note: 'סוד פנימי', ref: '1003' } } };
  const r = ctx.sendBookingSummary_(item, 'console');
  assert.deepEqual({ ...r }, { ok: true, emailed: true });
  assert.equal(sent.length, 1);
  const m = sent[0];
  assert.equal(m.to, 'guest@example.com');
  assert.equal(m.name, 'שורשים');
  assert.equal(m.replyTo, 'owner@example.com');
  assert.match(m.subject, /1003/);
  assert.match(m.body, /מספר הזמנה: 1003/);
  assert.match(m.body, /מ-15:00/);
  assert.match(m.body, /עד 11:00/);
  assert.doesNotMatch(m.body, /₪/, 'no price');
  assert.doesNotMatch(m.body + m.htmlBody, /סוד פנימי/, 'the internal note never reaches the guest');
  assert.doesNotMatch(m.body, /0521234567/, "the guest's own phone is not repeated");
  assert.equal(props.map.size, 0, 'the pending marker is cleared after sending');
});

test('a failed send says why, clears its marker, and throws nothing', () => {
  const props = memoryProps();
  const ctx = load({
    MailApp: { sendEmail: () => { throw new Error('Service invoked too many times for one day: email.'); } },
    PropertiesService: { getScriptProperties: () => props },
  });
  ctx.logEvent_ = () => {};
  const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', adults: 2, name: 'א', email: 'g@example.com', ref: '1004' };
  const r = ctx.sendBookingSummary_({ extendedProperties: { shared: {}, private: { request: JSON.stringify(req) } } }, 'console');
  assert.deepEqual({ ...r }, { ok: false, emailed: false, error: 'quota' });
  assert.equal(props.map.size, 0);
  const none = ctx.sendBookingSummary_({ extendedProperties: { private: { request: JSON.stringify({ ...req, email: '' }) } } }, 'console');
  assert.equal(none.error, 'no_email');
});

test('a summary that never finished shows as pending', () => {
  const props = memoryProps();
  const tenMinutesAgo = new Date(Date.now() - 600000).toISOString();
  props.setProperty('summaryPending:1005', tenMinutesAgo);
  props.setProperty('summaryPending:1099', new Date().toISOString());
  props.setProperty('other', 'x');
  const ctx = load({ PropertiesService: { getScriptProperties: () => props } });
  assert.deepEqual({ ...ctx.pendingSummaries_() }, { 1005: tenMinutesAgo }, 'a marker under two minutes old is a send still running');
});

/** decideAndRecord_ with decideOnce_ and the summary stubbed: what is sent and what is cached. */
function decideHarness(decided, summary) {
  const cache = new Map();
  const ctx = load({
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    Utilities: { base64EncodeWebSafe: (b) => String(b), computeDigest: (_a, s) => s, DigestAlgorithm: { SHA_256: 'sha' } },
  });
  const calls = { once: 0, sent: 0, agreed: [] };
  ctx.logEvent_ = () => {};
  ctx.scheduleMirrorRefresh_ = () => {};
  ctx.decideOnce_ = (_a, _id, agreed) => { calls.once++; calls.agreed.push(agreed); return { ...decided }; };
  ctx.sendBookingSummary_ = () => { calls.sent++; return summary; };
  return { ctx, calls, cache };
}

test('approval sends the summary once; a retry replays the result and sends nothing', () => {
  const { ctx, calls } = decideHarness({ ok: true, result: 'approved', invited: true, ref: '1006', booked: { id: 'b1' } }, { ok: true, emailed: true });
  const first = ctx.decideAndRecord_('approve', 'r1', false, 'console', { agreedPrice: '3800' });
  assert.equal(first.emailed, true);
  assert.equal(first.booked, undefined, 'the internal booking body is not returned');
  const again = ctx.decideAndRecord_('approve', 'r1', false, 'console', {});
  assert.equal(again.emailed, true, 'the cached result carries the outcome');
  assert.equal(calls.once, 1);
  assert.equal(calls.sent, 1);
  assert.deepEqual(calls.agreed, [3800]);
});

test('a failed summary never undoes the approval, and the outcome is cached', () => {
  const { ctx } = decideHarness({ ok: true, result: 'approved', invited: true, ref: '1007', booked: { id: 'b2' } }, { ok: false, emailed: false, error: 'send' });
  const r = ctx.decideAndRecord_('approve', 'r2', false, 'sheet');
  assert.equal(r.ok, true);
  assert.equal(r.result, 'approved');
  assert.equal(r.emailed, false);
  assert.equal(r.emailError, 'send');
  assert.equal(ctx.decideAndRecord_('approve', 'r2', false, 'sheet').emailError, 'send');
});

test('no email, or a decline, sends no summary', () => {
  const a = decideHarness({ ok: true, result: 'approved', invited: false, ref: '1008', booked: { id: 'b3' } }, { ok: true, emailed: true });
  a.ctx.decideAndRecord_('approve', 'r3', false, 'email');
  assert.equal(a.calls.sent, 0);
  const d = decideHarness({ ok: true, result: 'declined', ref: '1009' }, { ok: true, emailed: true });
  d.ctx.decideAndRecord_('decline', 'r4', false, 'console');
  assert.equal(d.calls.sent, 0);
});

test('the hours report: the new rules, incl. Friday, against the current spans', () => {
  const ctx = load();
  const span = (t, w) => ({ ...ctx.newStaySpan_(t, w, '') });
  // Wednesday 24.02.2027 (SH-DTSDT's wedding): the combined package now arrives at 15:00.
  assert.deepEqual(span('bride_combined', '2027-02-24'), { start: '2027-02-23T15:00', end: '2027-02-25T13:00' });
  assert.deepEqual(span('bride_night_day', '2027-02-24'), { start: '2027-02-23T15:00', end: '2027-02-24T16:00' });
  assert.deepEqual(span('bride_day', '2027-02-24'), { start: '2027-02-24T08:00', end: '2027-02-24T16:00' });
  assert.deepEqual(span('bride_day_wedding_night', '2027-02-24'), { start: '2027-02-24T08:00', end: '2027-02-25T13:00' });
  // Friday 26.02.2027: Thursday 15:00, out Friday 11:00 or Saturday 13:00.
  assert.deepEqual(span('bride_day', '2027-02-26'), { start: '2027-02-25T15:00', end: '2027-02-26T11:00' });
  assert.deepEqual(span('bride_night_day', '2027-02-26'), { start: '2027-02-25T15:00', end: '2027-02-26T11:00' });
  assert.deepEqual(span('bride_day_wedding_night', '2027-02-26'), { start: '2027-02-25T15:00', end: '2027-02-27T13:00' });
  assert.deepEqual(span('bride_combined', '2027-02-26'), { start: '2027-02-25T15:00', end: '2027-02-27T13:00' });
  // Couple stays and wedding nights are unchanged.
  assert.deepEqual({ ...ctx.newStaySpan_('couple', '2027-09-02', '2027-09-03') }, { ...ctx.staySpan('couple', '2027-09-02', '2027-09-03') });
  assert.deepEqual({ ...ctx.newStaySpan_('wedding_night', '2027-02-26', '2027-02-27') }, { ...ctx.staySpan('wedding_night', '2027-02-26', '2027-02-27') });
});

/** decideOnce_ against an approval whose booking already exists (the earlier try failed mid-way). */
function retryHarness() {
  const ctx = load({ LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) } });
  const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', start: '2027-09-02', end: '2027-09-03', nights: 1, adults: 2, name: 'א', phone: '0521234567', email: 'g@example.com', ref: '1010' };
  const seen = { deleted: 0, posted: 0, forgot: 0, recorded: [] };
  ctx.requestIsLive_ = () => true;
  ctx.calendar_ = () => ({ getEventById: () => ({ getTag: (k) => (k === 'request' ? JSON.stringify(req) : null), deleteEvent: () => seen.deleted++ }) });
  ctx.findBookingByRef_ = (ref) => (ref === '1010' ? { iCalUID: 'existing', extendedProperties: { private: { request: JSON.stringify(req) } } } : null);
  ctx.conflictsFor_ = () => ['2027-09-02'];
  ctx.calendarCall_ = () => { seen.posted++; return {}; };
  ctx.forgetReminder_ = () => seen.forgot++;
  ctx.invalidateAvailability_ = () => {};
  ctx.recordDecision_ = (r) => seen.recorded.push(r);
  return { ctx, seen };
}

test('a retried approval whose booking exists finishes it instead of reporting a conflict', () => {
  const { ctx, seen } = retryHarness();
  const r = ctx.decideOnce_('approve', 'req1', 0);
  assert.equal(r.ok, true);
  assert.equal(r.result, 'approved');
  assert.equal(r.booked.iCalUID, 'existing');
  assert.equal(r.retried, true);
  assert.deepEqual(seen, { deleted: 1, posted: 0, forgot: 1, recorded: ['approved'] });
});

test('a decline after such a half-done approval reports it and releases the leftover request', () => {
  const { ctx, seen } = retryHarness();
  const r = ctx.decideOnce_('decline', 'req1', 0);
  assert.deepEqual({ ...r }, { ok: false, error: 'already_approved', ref: '1010' });
  assert.equal(seen.deleted, 1, 'the request stops blocking');
  assert.equal(seen.forgot, 1, 'and gets no hold reminder');
});

test('looking a booking up by number: the index first, then only the stay\'s own nights, with real dates', () => {
  const ctx = load();
  const listed = [];
  const old = { iCalUID: 'old', extendedProperties: { private: { request: JSON.stringify({ ref: 'SH-ABCDE' }) } } };
  ctx.calendarRequest_ = (key, method, path, query) => ({ key, query });
  ctx.calendarCall_ = (r) => ({ items: r.query.privateExtendedProperty === 'ref=1011' ? [{ iCalUID: 'indexed', status: 'confirmed' }] : [] });
  ctx.listEvents_ = (keys, from, to) => {
    listed.push([keys, from, to]);
    return { bookings: [old] };
  };
  assert.equal(ctx.findBookingByRef_('1011', '2027-09-02', '2027-09-03').iCalUID, 'indexed');
  assert.equal(listed.length, 0, 'an index hit reads nothing else');
  assert.equal(ctx.findBookingByRef_('SH-ABCDE', '2027-09-02', '2027-09-03').iCalUID, 'old');
  assert.equal(ctx.findBookingByRef_('SH-ZZZZZ', '2027-09-02', '2027-09-03'), null);
  const [keys, from, to] = listed[0];
  assert.deepEqual([...keys], ['bookings']);
  assert.equal(typeof from.toISOString, 'function', 'listEvents_ gets Dates');
  assert.deepEqual([from.getFullYear(), from.getMonth() + 1, from.getDate()], [2027, 9, 1], 'a day before the stay');
  assert.deepEqual([to.getFullYear(), to.getMonth() + 1, to.getDate()], [2027, 9, 4], 'a day after it');
  assert.equal(ctx.findBookingByRef_('SH-ZZZZZ', '', ''), null, 'no dates: the index only');
  assert.equal(listed.length, 2);
});

test('the hours report runs over the calendars: what changes, and a pair that would clash', () => {
  const ctx = load();
  ctx.today_ = () => '2026-12-16';
  const ev = (cal, start, end, req, extra = {}) => ({ cal, iCalUID: `${cal}-${start}`, start: { date: start }, end: { date: end }, extendedProperties: { shared: { ...extra }, private: req ? { request: JSON.stringify(req) } : {} } });
  const combined = ev('bookings', '2027-02-23', '2027-02-25', { stayType: 'bride_combined', checkIn: '2027-02-24', checkOut: '2027-02-25', ref: 'SH-DTSDT' }, { source: 'website' });
  const couple = ev('bookings', '2027-09-02', '2027-09-03', { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', ref: 'SH-QAEZ4' }, { source: 'website' });
  // A prep day on Monday 1.3 and a night-before arrival the same day for Tuesday's wedding: fine at
  // 17:30 today, a clash at 15:00 under the new rules.
  const prep = ev('bookings', '2027-02-28', '2027-03-02', { stayType: 'bride_day', checkIn: '2027-03-01', checkOut: '2027-03-02', ref: '1020' }, { source: 'console', kind: 'phone' });
  const next = ev('requests', '2027-03-01', '2027-03-03', { stayType: 'bride_night_day', checkIn: '2027-03-02', checkOut: '2027-03-03', ref: '1021' }, { status: 'pending', createdAt: new Date().toISOString() });
  const expired = ev('requests', '2027-04-01', '2027-04-02', { stayType: 'couple', checkIn: '2027-04-01', checkOut: '2027-04-02', ref: '1022' }, { status: 'expired' });
  const channel = ev('channels', '2027-05-01', '2027-05-03', null);
  const seen = [];
  ctx.listEvents_ = (keys, from, to) => {
    seen.push([from, to]);
    return { bookings: [combined, couple, prep], requests: [next, expired], channels: [channel] };
  };
  const r = ctx.hoursReport_();
  assert.equal(typeof seen[0][0].toISOString, 'function', 'real dates for the calendar read');
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 5, 'the expired request is left out');
  const byRef = Object.fromEntries(r.rows.map((x) => [x.ref || x.calendar, x]));
  assert.deepEqual({ ...byRef['SH-DTSDT'].now }, { start: '2027-02-23T15:30', end: '2027-02-25T13:00' });
  assert.deepEqual({ ...byRef['SH-DTSDT'].next }, { start: '2027-02-23T15:00', end: '2027-02-25T13:00' });
  assert.equal(byRef['SH-DTSDT'].changes, true);
  assert.equal(byRef['SH-QAEZ4'].changes, false);
  assert.equal(byRef['1021'].changes, true);
  assert.deepEqual([...r.changed.map((x) => x.ref)].sort(), ['1021', 'SH-DTSDT']);
  assert.deepEqual([...r.clashes].map((p) => [...p].sort()), [['1020', '1021']]);
});

test('the booking an approval writes keeps the guest data private; the invited guest sees only its source', () => {
  const { ctx } = retryHarness();
  ctx.findBookingByRef_ = () => null;
  ctx.conflictsFor_ = () => [];
  let posted;
  ctx.calendarCall_ = (r) => { posted = r; return { id: 'x' }; };
  ctx.calendarRequest_ = (key, method, path, query, body) => ({ key, method, query, body });
  ctx.calendar_ = () => ({ getEventById: () => ({
    getTag: (k) => (k === 'request' ? JSON.stringify({ stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', start: '2027-09-02', end: '2027-09-03', nights: 1, adults: 2, name: 'א', phone: '0521234567', email: 'g@example.com', estimate: 900, ref: '1012' }) : k === 'notes' ? 'הערה' : null),
    deleteEvent() {},
  }) });
  const r = ctx.decideOnce_('approve', 'req2', 1000);
  assert.equal(r.ok, true);
  assert.equal(r.booked, posted.body, 'the body written is what the summary is sent from');
  assert.deepEqual(Object.keys(posted.body.extendedProperties.shared), ['source']);
  const priv = posted.body.extendedProperties.private;
  assert.equal(priv.ref, '1012');
  assert.equal(priv.notes, 'הערה');
  assert.equal(JSON.parse(priv.request).notes, undefined);
  assert.equal(JSON.parse(priv.pricing).final, 1000);
  assert.doesNotMatch(posted.body.description + posted.body.summary, /0521234567|1000/, 'no phone or price where the guest reads');
  assert.equal(posted.query.sendUpdates, 'all');
});

/** closeDates_ for a phone booking, with the calendar and the summary stubbed. */
function phoneHarness(summary) {
  const ctx = load({ LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) } });
  ctx.today_ = () => '2026-12-16';
  ctx.conflictsFor_ = () => [];
  ctx.newRef_ = () => '1013';
  ctx.calendarRequest_ = (key, method, path, query, body) => ({ key, method, query, body });
  const posted = [];
  ctx.calendarCall_ = (r) => { posted.push(r); return { id: 'e1', iCalUID: 'ical1' }; };
  ctx.invalidateAvailability_ = () => {};
  ctx.refreshSnapshotQuietly_ = () => true;
  ctx.scheduleMirrorRefresh_ = () => {};
  ctx.findBooking_ = () => { throw new Error('a re-read must not be needed'); };
  const sent = [];
  ctx.sendBookingSummary_ = (item) => { sent.push(item); return summary; };
  const args = (extra) => ({ kind: 'phone', start: '2027-09-02', end: '2027-09-03', stayType: 'couple', name: 'טל בדיקה', phone: '0501111111', email: 'tal@example.com', adults: 2, price: 900, note: '', ...extra });
  return { ctx, posted, sent, args };
}

test('a phone booking sends its summary only when asked, from the event it wrote, and a failure keeps the booking', () => {
  const ok = phoneHarness({ ok: true, emailed: true });
  const asked = ok.ctx.closeDates_(ok.args({ sendSummary: true }));
  assert.equal(asked.ok, true);
  assert.equal(asked.emailed, true);
  assert.equal(ok.sent.length, 1);
  assert.equal(ok.sent[0], ok.posted[0].body, 'sent from the body just written, no re-read');
  assert.equal(ok.posted[0].body.extendedProperties.private.ref, '1013');
  const none = phoneHarness({ ok: true, emailed: true });
  const notAsked = none.ctx.closeDates_(none.args({}));
  assert.equal(notAsked.ok, true);
  assert.equal(notAsked.emailed, undefined);
  assert.equal(none.sent.length, 0, 'an old console page sends no flag: no email');
  const noEmail = phoneHarness({ ok: true, emailed: true });
  noEmail.ctx.closeDates_(noEmail.args({ email: '', sendSummary: true }));
  assert.equal(noEmail.sent.length, 0);
  const failing = phoneHarness({ ok: false, emailed: false, error: 'quota' });
  const failed = failing.ctx.closeDates_(failing.args({ sendSummary: true }));
  assert.deepEqual([failed.ok, failed.result, failed.emailed, failed.emailError], [true, 'booked', false, 'quota']);
});

test('the summary sender never throws, even on a broken event', () => {
  const ctx = load();
  assert.deepEqual({ ...ctx.sendBookingSummary_(null, 'console') }, { ok: false, emailed: false, error: 'not_a_booking' });
  ctx.sendBookingSummaryOnce_ = () => { throw new Error('boom'); };
  assert.deepEqual({ ...ctx.sendBookingSummary_({}, 'console') }, { ok: false, emailed: false, error: 'send' });
});

test('old summary markers expire; the test hook is armed for ten minutes only', () => {
  const props = memoryProps();
  props.setProperty('summaryPending:1014', new Date(Date.now() - 20 * 86400000).toISOString());
  props.setProperty('summaryPending:1015', new Date(Date.now() - 600000).toISOString());
  const ctx = load({ PropertiesService: { getScriptProperties: () => props }, CONFIG: { testHooks: true } });
  assert.deepEqual(Object.keys(ctx.pendingSummaries_()), ['1015']);
  assert.equal(props.getProperty('summaryPending:1014'), null);
  props.setProperty('testFailRequestDelete', String(Date.now() - 11 * 60000));
  assert.doesNotThrow(() => ctx.testFailRequestDeleteOnce_(), 'an old arm is ignored');
  props.setProperty('testFailRequestDelete', String(Date.now()));
  assert.throws(() => ctx.testFailRequestDeleteOnce_(), /test: request delete failed/);
  assert.doesNotThrow(() => ctx.testFailRequestDeleteOnce_(), 'once only');
});

test('the server refuses an agreed price that is not a whole number up to the ceiling, before deciding', () => {
  const { ctx, calls } = decideHarness({ ok: true, result: 'approved', invited: false, ref: '1017', booked: {} }, { ok: true, emailed: true });
  for (const bad of [0, -5, 1500.5, 100001, 'abc']) {
    assert.deepEqual({ ...ctx.decideAndRecord_('approve', 'r9', false, 'console', { agreedPrice: bad }) }.error, 'invalid', String(bad));
  }
  assert.equal(calls.once, 0, 'nothing decided');
  ctx.decideAndRecord_('approve', 'r9', false, 'console', { agreedPrice: 100000 });
  assert.deepEqual(calls.agreed, [100000]);
});

test('a request made since P1 is looked up by its index only; a failed lookup falls through', () => {
  const { ctx } = retryHarness();
  const seen = [];
  ctx.findBookingByRef_ = (ref, start, end) => { seen.push([start, end]); throw new Error('calendar down'); };
  ctx.calendar_ = () => ({ getEventById: () => ({ getTag: (k) => (k === 'request' ? JSON.stringify({ stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', start: '2027-09-02', end: '2027-09-03', ref: '1018' }) : k === 'ref' ? '1018' : null), deleteEvent() {} }) });
  ctx.conflictsFor_ = () => [];
  ctx.calendarCall_ = () => ({});
  const r = ctx.decideOnce_('decline', 'req3', 0);
  assert.equal(r.ok, true, 'the decline still goes through');
  assert.deepEqual(seen.map((x) => [...x]), [['', '']], 'no dated scan for an indexed request');
});

test('a booking found by an old SH- ref that is another guest\'s stay is not taken as this approval', () => {
  const { ctx, seen } = retryHarness();
  const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', start: '2027-09-02', end: '2027-09-03', nights: 1, adults: 2, name: 'א', phone: '0521234567', email: 'g@example.com', ref: 'SH-AB12C' };
  ctx.calendar_ = () => ({ getEventById: () => ({ getTag: (k) => (k === 'request' ? JSON.stringify(req) : null), deleteEvent: () => seen.deleted++ }) });
  ctx.findBookingByRef_ = () => ({ iCalUID: 'someone-else', extendedProperties: { private: { request: JSON.stringify({ stayType: 'couple', start: '2028-01-01', end: '2028-01-02', phone: '0500000000', name: 'אחר', ref: 'SH-AB12C' }) } } });
  const r = ctx.decideOnce_('approve', 'req1', 0);
  assert.deepEqual({ ...r }.error, 'unavailable', 'the normal path runs, and its conflict check answers');
  assert.equal(seen.deleted, 0);
});

test('a numeric ref is trusted alone: a booking edited before the half-done approval is retried is still found', () => {
  const { ctx, seen } = retryHarness();
  // The booking was moved and renamed by an edit (P5): its stay no longer matches the request's.
  ctx.findBookingByRef_ = () => ({ iCalUID: 'existing', extendedProperties: { private: { request: JSON.stringify({ stayType: 'couple', start: '2027-09-05', end: '2027-09-08', phone: '0509999999', name: 'שם אחר', ref: '1010' }) } } });
  const r = ctx.decideOnce_('approve', 'req1', 0);
  assert.deepEqual([r.ok, r.retried, r.booked.iCalUID], [true, true, 'existing']);
  assert.equal(seen.deleted, 1);
});

test('the summary uses the event\'s current dates; a moved bride package is not summarised', () => {
  const sent = [];
  const props = memoryProps();
  const ctx = load({ MailApp: { sendEmail: (o) => sent.push(o) }, PropertiesService: { getScriptProperties: () => props } });
  ctx.logEvent_ = () => {};
  const couple = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-04', adults: 2, name: 'א', email: 'g@example.com', ref: '1030' };
  const moved = { start: { date: '2027-09-10' }, end: { date: '2027-09-13' }, extendedProperties: { private: { request: JSON.stringify(couple) } } };
  assert.equal(ctx.sendBookingSummary_(moved, 'console').emailed, true);
  assert.match(sent[0].body, /10\.09\.2027/);
  assert.match(sent[0].body, /13\.09\.2027/);
  assert.match(sent[0].body, /3 לילות/);
  const bride = { stayType: 'bride_combined', checkIn: '2027-06-09', checkOut: '2027-06-10', adults: 2, name: 'ב', email: 'g@example.com', ref: '1031' };
  const asBooked = { start: { date: '2027-06-08' }, end: { date: '2027-06-10' }, extendedProperties: { private: { request: JSON.stringify(bride) } } };
  assert.equal(ctx.sendBookingSummary_(asBooked, 'console').emailed, true);
  // A two-night bride package moved in Google Calendar (P5): every line shows the new date.
  const movedBride = { start: { date: '2027-06-15' }, end: { date: '2027-06-17' }, extendedProperties: { private: { request: JSON.stringify(bride) } } };
  assert.equal(ctx.sendBookingSummary_(movedBride, 'console').emailed, true);
  const last = sent[sent.length - 1].body;
  assert.match(last, /תאריך החתונה: 16\.06\.2027/);
  assert.match(last, /הגעה: 15\.06\.2027/);
  assert.match(last, /עזיבה: 17\.06\.2027/);
  assert.doesNotMatch(last, /09\.06\.2027/, 'nothing from the old date');
  // The shapes the event can't be read back from: refused until fixed.
  const before = { start: { date: '2027-06-07' }, end: { date: '2027-06-10' }, extendedProperties: { private: { request: JSON.stringify(bride) } } };
  assert.deepEqual({ ...ctx.sendBookingSummary_(before, 'console') }, { ok: false, emailed: false, error: 'dates_changed' }, 'stretched before its range');
  const shortened = { start: { date: '2027-06-09' }, end: { date: '2027-06-10' }, extendedProperties: { private: { request: JSON.stringify(bride) } } };
  assert.deepEqual({ ...ctx.sendBookingSummary_(shortened, 'console') }, { ok: false, emailed: false, error: 'dates_changed' }, 'down to one night');
  // Extended after its range (the console's extra nights): accepted, with the real departure.
  const extended = { start: { date: '2027-06-08' }, end: { date: '2027-06-12' }, extendedProperties: { private: { request: JSON.stringify(bride) } } };
  assert.equal(ctx.sendBookingSummary_(extended, 'console').emailed, true);
  assert.match(sent[sent.length - 1].body, /עזיבה: 12\.06\.2027 עד 13:00 \(4 לילות\)/);
});

test('a decline that finished a half-done approval is logged as the approval, and the mirrors refresh', () => {
  const { ctx } = decideHarness({ ok: false, error: 'already_approved', ref: '1032' }, { ok: true, emailed: true });
  const logged = [];
  let refreshed = 0;
  ctx.logEvent_ = (type, fields) => logged.push([type, fields.why || '']);
  ctx.scheduleMirrorRefresh_ = () => refreshed++;
  const r = ctx.decideAndRecord_('decline', 'r10', false, 'email');
  assert.equal(r.error, 'already_approved');
  assert.deepEqual(logged.map((x) => [...x]), [['request.approved', 'finished on a decline']]);
  assert.equal(refreshed, 1);
});

test('the hours report reads a moved couple stay by its event dates, and skips a lapsed hold', () => {
  const ctx = load();
  ctx.today_ = () => '2026-12-16';
  const ev = (cal, start, end, req, extra = {}) => ({ iCalUID: `${cal}-${start}`, start: { date: start }, end: { date: end }, extendedProperties: { shared: { ...extra }, private: req ? { request: JSON.stringify(req) } : {} } });
  // Booked for 10-12.3, moved in Google Calendar to 28.2-1.3, the night before a prep day on 1.3.
  const moved = ev('bookings', '2027-02-28', '2027-03-01', { stayType: 'couple', checkIn: '2027-03-10', checkOut: '2027-03-12', ref: '1040' }, { source: 'website' });
  const prep = ev('bookings', '2027-02-28', '2027-03-02', { stayType: 'bride_day', checkIn: '2027-03-01', checkOut: '2027-03-02', ref: '1041' }, { source: 'website' });
  const lapsed = ev('requests', '2027-04-01', '2027-04-02', { stayType: 'couple', checkIn: '2027-04-01', checkOut: '2027-04-02', ref: '1042' }, { status: 'pending', createdAt: '2026-12-01T10:00:00Z' });
  ctx.listEvents_ = () => ({ bookings: [moved, prep], requests: [lapsed], channels: [] });
  const r = ctx.hoursReport_();
  assert.deepEqual([...r.rows.map((x) => x.ref)], ['1040', '1041']);
  assert.deepEqual({ ...r.rows[0].next }, { start: '2027-02-28T15:00', end: '2027-03-01T11:00' });
  assert.deepEqual([...r.overlapping].map((p) => [...p].sort()), [['1040', '1041']], 'the overlap on the moved dates is found (it exists today already)');
  assert.equal(r.clashes.length, 0, 'and is not blamed on the new hours');
});

test('a retry with a different agreed price keeps the first one and says so', () => {
  const { ctx } = retryHarness();
  ctx.findBookingByRef_ = () => ({ iCalUID: 'existing', extendedProperties: { private: { request: JSON.stringify({ stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', start: '2027-09-02', end: '2027-09-03', nights: 1, adults: 2, name: 'א', phone: '0521234567', email: 'g@example.com', ref: '1010' }), pricing: JSON.stringify({ final: 38000, agreed: true }) } } });
  const r = ctx.decideOnce_('approve', 'req1', 3800);
  assert.equal(r.agreedIgnored, true);
  assert.equal(r.agreedKept, 38000);
  const same = ctx.decideOnce_('approve', 'req1', 38000);
  assert.equal(same.agreedIgnored, undefined);
});

test('with no email quota left the summary says so without trying', () => {
  let tried = 0;
  const props = memoryProps();
  const ctx = load({ MailApp: { getRemainingDailyQuota: () => -1, sendEmail: () => { tried++; } }, PropertiesService: { getScriptProperties: () => props } });
  ctx.logEvent_ = () => {};
  const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', adults: 2, name: 'א', email: 'g@example.com', ref: '1070' };
  assert.deepEqual({ ...ctx.sendBookingSummary_({ extendedProperties: { private: { request: JSON.stringify(req) } } }, 'console') }, { ok: false, emailed: false, error: 'quota' });
  assert.equal(tried, 0);
  assert.equal(props.map.size, 0, 'no marker left behind');
});

test('an agreed price must be a number or a string of digits', () => {
  const { ctx, calls } = decideHarness({ ok: true, result: 'approved', invited: false, ref: '1080', booked: {} }, { ok: true, emailed: true });
  for (const bad of [true, '12a', '1e3', [5]]) assert.equal(ctx.decideAndRecord_('approve', 'r20', false, 'console', { agreedPrice: bad }).error, 'invalid', String(bad));
  ctx.decideAndRecord_('approve', 'r21', false, 'console', { agreedPrice: '1500' });
  assert.deepEqual(calls.agreed, [1500]);
});

test('the console\'s sendSummary: a missing booking, and a summary sent once per click', () => {
  const ctx = load();
  ctx.findBooking_ = (id) => (id === 'b1' ? { extendedProperties: {} } : null);
  const seen = new Map();
  ctx.consoleOnce_ = (op, rid, fn) => { if (!seen.has(rid)) seen.set(rid, fn()); return seen.get(rid); };
  let sent = 0;
  ctx.sendBookingSummary_ = () => { sent++; return { ok: true, emailed: true }; };
  ctx.logConsole_ = (op, id, r) => r;
  assert.equal(ctx.consoleCall_({ op: 'sendSummary', id: 'gone', args: { requestId: 'a' } }).error, 'not_found');
  ctx.consoleCall_({ op: 'sendSummary', id: 'b1', args: { requestId: 'b' } });
  ctx.consoleCall_({ op: 'sendSummary', id: 'b1', args: { requestId: 'b' } });
  assert.equal(sent, 1);
});

test('the guest email links its https addresses', () => {
  const ctx = load();
  assert.equal(ctx.guestEmailLinked_('ראו https://shorashimstay.com/terms/ <x>'), 'ראו <a href="https://shorashimstay.com/terms/" style="color:#1f5f8b">https://shorashimstay.com/terms/</a> &lt;x&gt;');
});

const TERMS_WORDS = /תנאי ביטול|קובע מה שסוכם|רשאי לוותר|ללא חיוב|מדיניות הפרטיות|privacy|חוק הגנת הצרכן|נשמח לאישור/;

test('the WhatsApp texts carry the facts and a friendly line, nothing from the terms', () => {
  const ctx = load();
  const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-04', name: 'דנה', estimate: 2100, ref: '1050' };
  assert.equal(ctx.approvalText_(req), 'שלום דנה, ההזמנה שלכם בשורשים אושרה (אירוח זוגי בוטיק, 02.09.2027–04.09.2027). מחכים לכם!', 'no price, even an agreed one');
  assert.equal(ctx.approvalText_(req), 'שלום דנה, ההזמנה שלכם בשורשים אושרה (אירוח זוגי בוטיק, 02.09.2027–04.09.2027). מחכים לכם!');
  const priced = phoneHarness({ ok: true, emailed: true });
  const a = decodeURIComponent(priced.ctx.closeDates_(priced.args({})).whatsapp.split('?text=')[1]);
  assert.match(a, /^שלום טל בדיקה, ההזמנה שלכם בשורשים נקבעה \(אירוח זוגי בוטיק, [^₪]*\)\. מחכים לכם!$/);
  const free = phoneHarness({ ok: true, emailed: true });
  const b = decodeURIComponent(free.ctx.closeDates_(free.args({ price: 0 })).whatsapp.split('?text=')[1]);
  assert.match(b, /^שלום טל בדיקה, שמרנו עבורכם את התאריכים בשורשים \(.*\)\. מחכים לכם!$/, 'no price: held, as the email says');
  for (const t of [ctx.approvalText_(req), ctx.approvalText_(req), a, b, ctx.declineText_(req)]) assert.doesNotMatch(t, TERMS_WORDS, t);
});

test('the summary email: the opening by case, never a price and no terms language', () => {
  const ctx = load();
  const base = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', adults: 2, name: 'א', ref: '1016', estimate: 900 };
  const agreed = ctx.summaryContent_(base, { source: 'console' });
  assert.match(agreed.subject, /^פרטי ההזמנה שלכם בשורשים · מספר 1016$/);
  assert.equal(agreed.lines[1], 'שמחים לאשר את ההזמנה שלכם בשורשים. הפרטים מופיעים למטה.');
  const site = ctx.summaryContent_(base, { source: 'website' });
  assert.equal(site.lines[1], 'ההזמנה שלכם בשורשים אושרה. הפרטים מופיעים למטה.');
  const hold = ctx.summaryContent_({ ...base, estimate: 0 }, { source: 'console' });
  assert.equal(hold.lines[1], 'שמרנו עבורכם את התאריכים בשורשים. הפרטים מופיעים למטה.');
  for (const c of [agreed, site, hold]) {
    const text = c.lines.join(' ') + ' ' + c.rows.map((r) => r.join(' ')).join(' ');
    assert.doesNotMatch(text, TERMS_WORDS);
    assert.doesNotMatch(text, /₪|מחיר/, 'no price in the email');
    assert.ok(c.rows.some((r) => r[0] === 'תנאי ההזמנה' && r[1] === 'https://shorashimstay.com/terms/'), 'one plain link to the terms page');
  }
  const websiteAgreed = ctx.summaryContent_({ ...base, estimate: 3400 }, { source: 'website', pricing: JSON.stringify({ final: 3800, agreed: true }) });
  assert.equal(websiteAgreed.lines[1], 'שמחים לאשר את ההזמנה שלכם בשורשים. הפרטים מופיעים למטה.', 'a website booking with an agreed price');
});

test('a retried approval\'s WhatsApp text has no price', () => {
  const { ctx } = retryHarness();
  const kept = (pricing) => ({ iCalUID: 'existing', extendedProperties: { private: { request: JSON.stringify({ stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', start: '2027-09-02', end: '2027-09-03', nights: 1, adults: 2, name: 'א', phone: '0521234567', email: 'g@example.com', ref: '1010' }), ...(pricing ? { pricing: JSON.stringify(pricing) } : {}) } } });
  const text = (r) => decodeURIComponent(r.whatsapp.split('?text=')[1]);
  ctx.findBookingByRef_ = () => kept({ final: 38000, agreed: true });
  for (const p of [3800, 0]) assert.doesNotMatch(text(ctx.decideOnce_('approve', 'req1', p)), /₪|מחיר/, 'no price in the WhatsApp text');
});

test('the decisions list keeps only what rebuilds the WhatsApp text, so a busy week all stays listed', () => {
  const props = memoryProps();
  const ctx = load({ PropertiesService: { getScriptProperties: () => props } });
  for (let i = 0; i < 10; i++) {
    const req = { stayType: 'bride_combined', checkIn: '2027-06-09', checkOut: '2027-06-10', start: '2027-06-08', end: '2027-06-10', name: 'א'.repeat(30), phone: '0521234567', estimate: 3800, ref: String(2000 + i) };
    ctx.recordDecision_('approved', req, '');
  }
  const kept = JSON.parse(props.getProperty('recentDecisions'));
  assert.equal(kept.length, 10);
  assert.equal(kept[0].whatsapp, undefined);
  assert.match(decodeURIComponent(ctx.decisionWhatsapp_(kept[0]).split('?text=')[1]), /^שלום א+, ההזמנה שלכם בשורשים אושרה/);
});

test('the console reads every decisions entry with a working WhatsApp link: old (stored link), new approved, new declined, a bride package', () => {
  const ctx = load();
  const at = new Date().toISOString();
  const list = [
    { at, result: 'approved', ref: 'SH-OLD01', name: 'ישן', phone: '0521111111', stayType: 'couple', start: '2027-01-01', end: '2027-01-02', whatsapp: 'https://wa.me/972521111111?text=old' },
    { at, result: 'approved', ref: '1090', name: 'חדש', phone: '0522222222', stayType: 'couple', start: '2027-02-01', end: '2027-02-03', checkIn: '2027-02-01', checkOut: '2027-02-03', estimate: 2000, agreed: 1900 },
    { at, result: 'declined', ref: '1091', name: 'נדחה', phone: '0523333333', stayType: 'couple', start: '2027-03-01', end: '2027-03-02', checkIn: '2027-03-01', checkOut: '2027-03-02', estimate: 900, agreed: 0 },
    { at, result: 'approved', ref: '1092', name: 'כלה', phone: '0524444444', stayType: 'bride_combined', start: '2027-06-08', end: '2027-06-10', checkIn: '2027-06-09', checkOut: '2027-06-10', estimate: 3800, agreed: 0 },
    { at, result: 'approved', ref: '1093', name: 'שבור', phone: '0525555555', stayType: 'couple', start: '2027-04-01', end: '2027-04-02' },
  ];
  const text = (link) => decodeURIComponent(String(link).split('?text=')[1] || '');
  assert.equal(ctx.decisionWhatsapp_(list[0]) === '' && list[0].whatsapp.endsWith('old'), true, 'old entries keep their stored link (adminData_ prefers it)');
  assert.match(text(ctx.decisionWhatsapp_(list[1])), /^שלום חדש, ההזמנה שלכם בשורשים אושרה \([^₪]*\)\. מחכים לכם!$/);
  assert.match(text(ctx.decisionWhatsapp_(list[2])), /^שלום נדחה, תודה על הפנייה לשורשים/);
  assert.match(text(ctx.decisionWhatsapp_(list[3])), /^שלום כלה, ההזמנה שלכם בשורשים אושרה \(.*חתונה 09\.06\.2027/);
  assert.equal(ctx.decisionWhatsapp_(list[4]), '', 'an entry it cannot rebuild gives no link and throws nothing');
});

test('a renumbered booking is found by its old number (refAlias) when the index misses', () => {
  const ctx = load();
  const calls = [];
  ctx.calendarRequest_ = (cal, m, p, q) => ({ q });
  ctx.calendarCall_ = (r) => { calls.push(r.q); return { items: r.q.privateExtendedProperty === 'refAlias=SH-OLD77' ? [{ iCalUID: 'renumbered', status: 'confirmed' }] : [] }; };
  ctx.listEvents_ = () => ({ bookings: [] });
  assert.equal(ctx.findBookingByRef_('SH-OLD77', '', '').iCalUID, 'renumbered');
  assert.deepEqual(calls.map((q) => q.privateExtendedProperty), ['ref=SH-OLD77', 'refAlias=SH-OLD77']);
  calls.length = 0;
  ctx.findBookingByRef_('1050', '', '');
  assert.deepEqual(calls.map((q) => q.privateExtendedProperty), ['ref=1050'], 'a numeric ref has no alias lookup');
});

test('a retried approval carries the request\'s latest internal note to the booking, a cleared one too', () => {
  const cases = [
    { onRequest: 'B', onBooking: 'A', sent: 'B' },
    { onRequest: null, onBooking: 'A', sent: null },
    { onRequest: 'A', onBooking: 'A', sent: undefined },
    { onRequest: null, onBooking: undefined, sent: undefined },
  ];
  for (const c of cases) {
    const { ctx } = retryHarness();
    const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', start: '2027-09-02', end: '2027-09-03', nights: 1, adults: 2, name: 'א', phone: '0521234567', email: 'g@example.com', ref: '1010' };
    const patches = [];
    ctx.calendar_ = () => ({ getEventById: () => ({ getTag: (k) => (k === 'request' ? JSON.stringify(req) : k === 'internalNote' ? c.onRequest : null), deleteEvent() {} }) });
    ctx.findBookingByRef_ = () => ({ id: 'b1', iCalUID: 'existing', extendedProperties: { private: { request: JSON.stringify(req), ...(c.onBooking ? { internalNote: c.onBooking } : {}) } } });
    ctx.calendarRequest_ = (cal, method, p, q, body) => ({ body });
    ctx.calendarCall_ = (r) => { patches.push(r.body); return {}; };
    assert.equal(ctx.decideOnce_('approve', 'req1', 0).ok, true);
    const notes = patches.filter((b) => b && b.extendedProperties).map((b) => b.extendedProperties.private.internalNote);
    if (c.sent === undefined) assert.deepEqual(notes, [], JSON.stringify(c));
    else assert.deepEqual(notes, [c.sent], JSON.stringify(c));
  }
});
