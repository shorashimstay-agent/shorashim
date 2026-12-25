// The bride agreement (Agreement.js) and its SignWell client (SignWell.js), run in Node with stand-ins
// for the Google services and SignWell. The staging suite checks the real flow in SignWell's test mode.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));

const signed = (buf) => [...buf].map((b) => (b > 127 ? b - 256 : b));
const Utilities = {
  DigestAlgorithm: { SHA_256: 'sha256' },
  Charset: { UTF_8: 'utf8' },
  computeDigest: (alg, text) => signed(crypto.createHash('sha256').update(String(text), 'utf8').digest()),
  computeHmacSha256Signature: (text, key) => signed(crypto.createHmac('sha256', key).update(String(text), 'utf8').digest()),
  base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
  base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
  getUuid: () => crypto.randomUUID(),
  sleep() {},
};

function load(globals = {}) {
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { adminSheetId: 'sheet', ownerEmail: 'owner@example.com', testHooks: true, signwell: { apiKey: 'k', hookId: 'hook-123', testMode: true, appId: 'app-1' }, agreement: { templateId: 't', folderId: 'f' } },
    Utilities,
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }), getUserLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    ...globals,
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'Mail.js', 'GuestMail.js', 'Summary.js', 'History.js', 'Bookings.js', 'Editing.js', 'Reminders.js', 'Payments.js', 'SignWell.js', 'Agreement.js']) {
    vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  }
  return ctx;
}

test('the hours come from the one hours table (stayHours), one line each, the Friday lines included', () => {
  const ctx = load();
  const h = ctx.agreementRulesHours_('2027-04-13');
  const hours = (k) => ({ in: h[k].in, out: h[k].out, inDay: h[k].inDay, outDay: h[k].outDay });
  // The prep day ends at the official vacate time, 16:00 (D6), which is the calendar's PREP_END.
  assert.equal(ctx.PREP_END, '16:00');
  assert.deepEqual(hours('bride_day'), { in: ctx.PREP_START, out: ctx.PREP_END, inDay: 0, outDay: 0 });
  assert.deepEqual(hours('bride_night_day'), { in: ctx.NIGHT_BEFORE_CHECK_IN, out: ctx.PREP_END, inDay: -1, outDay: 0 });
  assert.deepEqual(hours('bride_day_wedding_night'), { in: ctx.PREP_START, out: ctx.WEDDING_NIGHT_CHECK_OUT, inDay: 0, outDay: 1 });
  assert.deepEqual(hours('bride_combined'), { in: ctx.COMBINED_CHECK_IN, out: ctx.WEDDING_NIGHT_CHECK_OUT, inDay: -1, outDay: 1 });
  assert.deepEqual(hours('wedding_night'), { in: ctx.hhmm(ctx.CHECK_IN_MINUTES), out: ctx.WEDDING_NIGHT_CHECK_OUT, inDay: 0, outDay: 1 });
  for (const line of ctx.AGREEMENT_LINES) if (h[line.key]) assert.deepEqual([h[line.key].inDay, h[line.key].outDay], [line.inDay, line.outDay], line.key);
  for (const line of ctx.AGREEMENT_LINES) assert.ok(h[line.key], `${line.key} has hours`);
  assert.deepEqual(hours('bride_friday'), { in: '15:00', out: ctx.FRIDAY_CHECK_OUT, inDay: -1, outDay: 0 });
  assert.deepEqual(hours('bride_friday_wedding_night'), { in: '15:00', out: '12:00', inDay: -1, outDay: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(h.bride_night_day)), JSON.parse(JSON.stringify(ctx.stayHours('bride_night_day'))), 'the table itself');
  for (const v of Object.values(h)) assert.match(v.in + ' ' + v.out, /^\d{2}:\d{2} \d{2}:\d{2}$/);
});

test('the ticked line: the stay type\'s own; the Friday lines only for the Friday packages', () => {
  const ctx = load();
  const hours = ctx.agreementRulesHours_();
  // An ordinary Tuesday, a Friday, and the eve of Pesach (a Wednesday): an older regular package keeps its own line everywhere.
  for (const day of ['2027-04-13', '2027-04-16', '2027-04-21']) {
    for (const t of ['bride_day', 'bride_night_day', 'bride_day_wedding_night', 'bride_combined', 'wedding_night', 'bride_friday', 'bride_friday_wedding_night']) {
      assert.equal(ctx.agreementLineFor_(t, day, hours), t, `${t} on ${day}`);
    }
    assert.equal(ctx.agreementLineFor_('couple', day, hours), null);
  }
  assert.equal(ctx.AGREEMENT_FRIDAY, undefined, 'no remap of regular packages to the Friday lines');
  assert.equal(ctx.weekdayOf_, undefined);
});

test('the stay printed, and whether it fits the package', () => {
  const ctx = load();
  const times = { in: '15:00', out: '12:00' };
  // equal
  let s = ctx.agreementStay_('bride_combined', '2027-04-13', { start: '2027-04-12T15:30', end: '2027-04-14T13:00' }, times);
  assert.equal(s.fit, 'equal');
  assert.deepEqual({ ...s.entry }, { date: '2027-04-12', time: '15:00' }, 'the tab time at the package own end');
  assert.deepEqual({ ...s.exit }, { date: '2027-04-14', time: '12:00' });
  assert.equal(s.ext, null);
  // extended after: the extra night keeps the stored time
  s = ctx.agreementStay_('bride_combined', '2027-04-13', { start: '2027-04-12T15:30', end: '2027-04-15T13:00' }, times);
  assert.equal(s.fit, 'extended');
  assert.deepEqual({ ...s.exit }, { date: '2027-04-15', time: '13:00' });
  assert.deepEqual({ ...s.ext }, { in: '2027-04-12', out: '2027-04-15' });
  assert.deepEqual({ ...s.line }, times, 'the ticked line keeps the package hours');
  // extended before
  s = ctx.agreementStay_('bride_day', '2027-04-13', { start: '2027-04-11T15:00', end: '2027-04-13T16:00' }, { in: '08:00', out: '16:00' });
  assert.equal(s.fit, 'extended');
  assert.deepEqual({ ...s.entry }, { date: '2027-04-11', time: '15:00' });
  // a correction of the top entry on an extended stay: the top time changes; the line keeps its hours
  // because its own end is not the printed entry
  s = ctx.agreementStay_('bride_combined', '2027-04-13', { start: '2027-04-11T15:00', end: '2027-04-14T13:00' }, times, { entryTime: '16:00' });
  assert.equal(s.entry.time, '16:00');
  assert.deepEqual({ ...s.line }, times);
  // a correction of an own end changes the line too, and only the corrected one
  s = ctx.agreementStay_('bride_combined', '2027-04-13', { start: '2027-04-12T15:30', end: '2027-04-15T13:00' }, times, { entryTime: '17:30' });
  assert.equal(s.entry.time, '17:30');
  assert.deepEqual({ ...s.line }, { in: '17:30', out: '12:00' });
  // shortened: a combined package held for one night only
  s = ctx.agreementStay_('bride_combined', '2027-04-13', { start: '2027-04-12T15:30', end: '2027-04-13T16:00' }, times);
  assert.equal(s.fit, 'mismatch');
});

test('the one-night cases follow storedSpan', () => {
  const ctx = load();
  const hours = { in: '15:00', out: '16:00' };
  const req = { stayType: 'bride_night_day', checkIn: '2027-04-13' };
  // held on the night before only
  let span = ctx.storedSpan(req, '2027-04-12', '2027-04-13');
  assert.equal(ctx.agreementStay_('bride_night_day', '2027-04-13', span, hours).fit, 'equal');
  // held on the wedding night only: storedSpan returns the whole package
  span = ctx.storedSpan(req, '2027-04-13', '2027-04-14');
  assert.equal(ctx.agreementStay_('bride_night_day', '2027-04-13', span, hours).fit, 'equal');
  // a 2-night wedding night counts as extended
  const wn = { stayType: 'wedding_night', checkIn: '2027-04-13', checkOut: '2027-04-15' };
  span = ctx.storedSpan(wn, '2027-04-13', '2027-04-15');
  const s = ctx.agreementStay_('wedding_night', '2027-04-13', span, { in: '15:00', out: '12:00' });
  assert.equal(s.fit, 'extended');
  assert.deepEqual({ ...s.ext }, { in: '2027-04-13', out: '2027-04-15' });
});

function sampleData(ctx, over = {}) {
  const hours = ctx.agreementRulesHours_();
  const times = hours.bride_night_day;
  return {
    name: 'כלה לדוגמה',
    phone: '0501234567',
    email: 'bride@example.com',
    approved: '2026-12-11',
    wedding: '2027-04-13',
    price: 2650,
    line: 'bride_night_day',
    times,
    hours,
    stay: ctx.agreementStay_('bride_night_day', '2027-04-13', { start: '2027-04-12T17:30', end: '2027-04-13T16:00' }, hours.bride_night_day),
    signatureName: 'שרי מרון',
    signedOn: '2026-12-18',
    ...over,
  };
}

test('every placeholder is filled, exactly one box is ticked, and only the bride tags are left', () => {
  const ctx = load();
  const f = ctx.agreementFields_(sampleData(ctx));
  assert.equal(f['box.bride_night_day'], '☒');
  assert.equal(Object.keys(f).filter((k) => k.startsWith('box.') && f[k] === '☒').length, 1);
  assert.equal(f['entry.date'], '12/04/2027');
  assert.equal(f['entry.time'], ctx.NIGHT_BEFORE_CHECK_IN);
  assert.equal(f['bride_day.in'], ctx.PREP_START, 'unticked lines carry the rules hours');
  assert.equal(f['bride_friday.in'], '15:00', 'the Friday lines carry their hours too');
  assert.equal(f.email, 'bride@example.com');
  assert.equal(ctx.agreementFields_(sampleData(ctx, { email: '' })).email, '—', 'the fallback signer address is never printed');
  assert.equal(f['ext.line'], '');
  // One tag, the guest's signature: the agreement's date is at its top.
  const tags = ' {{signature:1:y}} ';
  assert.equal(ctx.agreementFillProblem_('☒ ☐ ☐' + tags), '');
  assert.match(ctx.agreementFillProblem_('☒ [[name]]' + tags), /^placeholder_left/);
  assert.equal(ctx.agreementFillProblem_('☒ ☒' + tags), 'boxes:2');
  assert.equal(ctx.agreementFillProblem_('☒'), 'tags');
  assert.equal(ctx.agreementFillProblem_('☒' + tags + '{{date:1:y::::::y:dd/mm/yyyy}}'), 'tags');
  assert.equal(f['signature.name'], 'שרי מרון', 'the name under Shorashim\'s line');
});

test('the hash changes with what the agreement says, not with the signing day', () => {
  const ctx = load();
  const a = ctx.agreementHash_(sampleData(ctx));
  assert.equal(ctx.agreementHash_(sampleData(ctx, { signedOn: '2027-01-01' })), a);
  assert.notEqual(ctx.agreementHash_(sampleData(ctx, { phone: '0507654321' })), a);
  assert.notEqual(ctx.agreementHash_(sampleData(ctx, { price: 2700 })), a);
});

test('lazy timeouts: a stale sending reads as failed, a stale completing as signed_pdf_pending', () => {
  const ctx = load();
  const now = Date.now();
  const of = (a) => ctx.agreementOf_({ agreement: JSON.stringify(a) }, now).state;
  assert.equal(of({ state: 'sending', since: now - 16 * 60000 }), 'failed');
  assert.equal(of({ state: 'sending', since: now - 60000 }), 'sending');
  assert.equal(of({ state: 'completing', since: now - 16 * 60000 }), 'signed_pdf_pending');
  assert.equal(ctx.agreementOf_({}, now).state, 'none');
  assert.equal(ctx.agreementOf_({ agreement: 'not json' }, now).state, 'none');
  assert.equal(of({ state: 'bogus' }), 'none');
});

test("SignWell's 14 statuses map to our states", () => {
  const ctx = load();
  const m = Object.fromEntries(['Draft', 'Created', 'Sending', 'Sent', 'Pending', 'Viewed', 'Completed', 'Manually completed', 'Declined', 'Canceled', 'Bounced', 'Blocked', 'Error', 'Expired'].map((s) => [s, ctx.signwellStateOf_(s)]));
  assert.deepEqual(m, { Draft: null, Created: null, Sending: null, Sent: 'waiting', Pending: 'waiting', Viewed: 'viewed', Completed: 'completing', 'Manually completed': 'completing', Declined: 'declined', Canceled: 'cancelled', Bounced: 'failed', Blocked: 'failed', Error: 'failed', Expired: 'expired' });
  assert.equal(ctx.signwellStateOf_('Something new'), undefined);
});

test('the create body: embedded signing, no emails, no reminders, no reassigning, metadata as strings', () => {
  const ctx = load();
  const b = ctx.signwellCreateBody_('QUJD', 'a.pdf', { name: 'כלה', email: 'b@example.com' }, { ref: 1042, event_id: 'abc@google.com', nonce: 'n', env: 'staging' }, { expiresDays: 30 });
  assert.equal(b.test_mode, true);
  assert.equal(b.embedded_signing, true);
  assert.equal(b.embedded_signing_notifications, false);
  assert.equal(b.reminders, false);
  assert.equal(b.allow_reassign, false);
  assert.equal(b.allow_decline, true);
  assert.equal(b.text_tags, true);
  assert.equal(b.recipients[0].send_email, false);
  assert.equal(b.api_application_id, 'app-1');
  assert.equal(b.metadata.ref, '1042');
  assert.equal(b.expires_in, 30);
});

test('webhook events: the hash of type@time keyed with the hook ID, and nothing older than a day', () => {
  const ctx = load();
  const now = Date.now();
  const time = Math.floor(now / 1000);
  const hash = (type, t, key = 'hook-123') => crypto.createHmac('sha256', key).update(`${type}@${t}`).digest('hex');
  assert.equal(ctx.signwellEventCheck_({ type: 'document_completed', time, hash: hash('document_completed', time) }, 'hook-123', now), '');
  assert.equal(ctx.signwellEventCheck_({ type: 'document_completed', time, hash: hash('document_completed', time, 'other') }, 'hook-123', now), 'bad_hash');
  assert.equal(ctx.signwellEventCheck_({ type: 'document_viewed', time, hash: hash('document_completed', time) }, 'hook-123', now), 'bad_hash');
  const old = time - 2 * 86400;
  assert.equal(ctx.signwellEventCheck_({ type: 'document_completed', time: old, hash: hash('document_completed', old) }, 'hook-123', now), 'stale');
  assert.equal(ctx.signwellEventCheck_({ type: 'x', time, hash: 'nothex' }, 'hook-123', now), 'malformed');
  assert.equal(ctx.signwellEventCheck_({ type: 'x', time, hash: hash('x', time) }, '', now), 'no_hook');
});

// A booking store and a SignWell stand-in, for the state machine end to end.
function world() {
  const ctx = load();
  const booking = { id: 'ev1', iCalUID: 'uid1@google.com', status: 'confirmed', created: '2026-12-11T10:00:00Z', start: { date: '2027-04-12' }, end: { date: '2027-04-14' }, extendedProperties: { shared: { source: 'website', ref: '1042' }, private: { request: JSON.stringify({ stayType: 'bride_night_day', checkIn: '2027-04-13', name: 'כלה', phone: '0501234567', email: 'b@example.com' }) } } };
  const store = { booking, docs: {}, deleted: [], events: [], mails: [], history: [] };
  ctx.findBooking_ = (id) => (id === booking.iCalUID && store.booking ? JSON.parse(JSON.stringify(store.booking)) : null);
  ctx.calendarRequest_ = (key, method, p, q, payload) => ({ method, payload });
  ctx.calendarCall_ = (r) => {
    if (r.method === 'patch') Object.assign(store.booking.extendedProperties.private, r.payload.extendedProperties.private);
    return {};
  };
  ctx.signwellGet_ = (id) => (store.docs[id] ? { code: 200, json: JSON.parse(JSON.stringify(store.docs[id])) } : { code: 404 });
  ctx.signwellDelete_ = (id) => {
    store.deleted.push(id);
    delete store.docs[id];
    return { done: true };
  };
  ctx.signwellCompletedPdf_ = () => ({ code: 200, bytes: { setName() { return this; } } });
  ctx.agreementSaveSigned_ = () => 'file-1';
  ctx.agreementAlert_ = (t) => store.mails.push(t);
  ctx.logEvent_ = (t) => store.events.push(t);
  ctx.historyAdd_ = (...a) => store.history.push(a);
  ctx.guestEmail_ = (to, lang, subject) => (store.mails.push('guest:' + subject), { ok: true });
  ctx.DriveApp = { getFileById: () => ({ getBlob: () => ({}), getParents: () => { let n = 1; return { hasNext: () => n-- > 0, next: () => ({ getId: () => 'f' }) }; } }) };
  ctx.agreementData_ = () => ({ ok: false, error: 'x' });
  const cache = new Map();
  ctx.CacheService = { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) };
  // Script Properties in memory: the durable once-claims, the lists and the reconcile's clock.
  const props = new Map();
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k), getProperties: () => Object.fromEntries(props) }) };
  store.props = props;
  store.cache = cache;
  const state = () => JSON.parse(store.booking.extendedProperties.private.agreement || '{"state":"none"}');
  const setState = (a) => (store.booking.extendedProperties.private.agreement = JSON.stringify({ since: Date.now(), ...a }));
  const doc = (id, status, meta) => (store.docs[id] = { id, status, test_mode: true, metadata: { ref: '1042', event_id: 'uid1@google.com', env: 'staging', ...meta }, recipients: [{ embedded_signing_url: 'https://www.signwell.com/docs/x' }] });
  return { ctx, store, state, setState, doc };
}

test('adoption: a lost create is adopted by its nonce, and waits for Sent before the invitation', () => {
  const w = world();
  w.setState({ state: 'sending', nonce: 'n1' });
  w.ctx.agreementApply_(w.doc('d1', 'Created', { nonce: 'n1' }), 'document_created');
  assert.equal(w.state().state, 'sending', 'Created changes nothing but the stored ID');
  assert.equal(w.state().docId, 'd1');
  w.ctx.agreementApply_(w.doc('d1', 'Sent', { nonce: 'n1' }), 'document_sent');
  assert.equal(w.state().state, 'waiting');
  assert.deepEqual(w.store.deleted, []);
});

test('a late created or sent for a document already further on does nothing', () => {
  const w = world();
  w.setState({ state: 'viewed', docId: 'd1', nonce: 'n1' });
  w.ctx.agreementApply_(w.doc('d1', 'Viewed', { nonce: 'n1' }), 'document_created');
  w.ctx.agreementApply_(w.doc('d1', 'Sent', { nonce: 'n1' }), 'document_sent');
  assert.equal(w.state().state, 'viewed');
  assert.deepEqual(w.store.deleted, [], 'never deleted as an orphan');
});

test('an orphan (no booking holds it, nonce unknown) is deleted; a completed one never is', () => {
  const w = world();
  w.setState({ state: 'waiting', docId: 'd1', nonce: 'n1' });
  w.ctx.agreementApply_(w.doc('d9', 'Sent', { nonce: 'other' }), 'document_created');
  assert.deepEqual(w.store.deleted, ['d9']);
  w.ctx.agreementApply_(w.doc('d8', 'Completed', { nonce: 'other' }), 'document_completed');
  assert.ok(!w.store.deleted.includes('d8'));
  assert.ok(w.store.mails.some((m) => /שכבר אינה פעילה/.test(m)), 'the owner hears of it');
});

test('completed: one winner saves the copy and emails the bride; a duplicate does nothing', () => {
  const w = world();
  w.setState({ state: 'viewed', docId: 'd1', nonce: 'n1' });
  w.ctx.agreementApply_(w.doc('d1', 'Completed', { nonce: 'n1' }), 'document_completed');
  assert.equal(w.state().state, 'completed');
  assert.equal(w.state().signedFileId, 'file-1');
  const mails = w.store.mails.length;
  w.ctx.agreementApply_(w.doc('d1', 'Completed', { nonce: 'n1' }), 'document_signed');
  assert.equal(w.store.mails.length, mails, 'no second email or alert');
  assert.equal(w.store.mails.filter((m) => m.startsWith('guest:')).length, 1);
});

test('a later Completed finishes a signed_pdf_pending', () => {
  const w = world();
  w.setState({ state: 'signed_pdf_pending', docId: 'd1' });
  w.ctx.agreementApply_(w.doc('d1', 'Completed'), 'document_completed');
  assert.equal(w.state().state, 'completed');
});

test('declined and expired end an open agreement; another environment or booking is ignored', () => {
  const w = world();
  w.setState({ state: 'waiting', docId: 'd1' });
  w.ctx.agreementApply_(w.doc('d1', 'Declined'), 'document_declined');
  assert.equal(w.state().state, 'declined');
  w.setState({ state: 'waiting', docId: 'd2' });
  w.ctx.agreementApply_(w.doc('d2', 'Expired', { event_id: 'other@google.com' }), 'document_expired');
  assert.equal(w.state().state, 'waiting', 'another booking: not this one');
});

test('cancelling a booking deletes an open document, queues an unsaved signed copy, never deletes a signed one', () => {
  const w = world();
  const queued = [];
  w.ctx.agreementListAdd_ = (k, e) => queued.push([k, e]);
  w.doc('d1', 'Sent');
  w.ctx.agreementOnBookingCancelled_({ ref: '1042', agreement: JSON.stringify({ state: 'waiting', docId: 'd1', since: Date.now() }) });
  assert.deepEqual(w.store.deleted, ['d1']);
  w.ctx.agreementOnBookingCancelled_({ ref: '1042', agreement: JSON.stringify({ state: 'signed_pdf_pending', docId: 'd2', since: Date.now() }) });
  assert.equal(queued[0][0], 'agreement:pdfToSave');
  w.ctx.agreementOnBookingCancelled_({ ref: '1042', agreement: JSON.stringify({ state: 'completed', docId: 'd3', since: Date.now() }) });
  assert.ok(!w.store.deleted.includes('d3'));
});

test('cancel from the console: only waiting, viewed or sending', () => {
  const w = world();
  w.setState({ state: 'completed', docId: 'd1' });
  assert.equal(w.ctx.agreementCancel_('uid1@google.com').ok, false);
  w.setState({ state: 'waiting', docId: 'd1' });
  w.doc('d1', 'Sent');
  assert.equal(w.ctx.agreementCancel_('uid1@google.com').ok, true);
  assert.equal(w.state().state, 'cancelled');
  assert.deepEqual(w.store.deleted, ['d1']);
});

test('agreementData_: a corrected time is printed, and the same corrections give the same hash (no false "out of date")', () => {
  const ctx = load();
  const booking = { id: 'ev1', iCalUID: 'uid1@google.com', status: 'confirmed', created: '2026-12-11T10:00:00Z', start: { dateTime: '2027-04-12T17:30:00+03:00' }, end: { dateTime: '2027-04-13T16:00:00+03:00' },
    extendedProperties: { shared: { source: 'website', ref: '1042' }, private: { pricing: JSON.stringify({ base: 2650, addedNights: 0, extras: [{ label: 'קישוט', price: 100 }], discountPct: 0, manualPrice: null, final: 2650, agreed: true }), request: JSON.stringify({ stayType: 'bride_night_day', checkIn: '2027-04-13', start: '2027-04-12', end: '2027-04-13', name: 'כלה', phone: '0501234567', email: 'b@example.com' }) } } };
  ctx.findBooking_ = () => JSON.parse(JSON.stringify(booking));
  ctx.fmt_ = (d, p) => new Date(d).toISOString().slice(0, 10);
  const plain = ctx.agreementData_('uid1@google.com', {});
  assert.equal(plain.ok, true, plain.error);
  assert.equal(plain.d.line, 'bride_night_day');
  assert.equal(plain.d.stay.exit.time, ctx.PREP_END);
  assert.equal(plain.d.extras, 'קישוט');
  // The package arrives at 15:00 (P2); the owner corrects it to 16:00.
  const fixed = ctx.agreementData_('uid1@google.com', { entryTime: '16:00' });
  assert.equal(fixed.d.stay.entry.time, '16:00');
  assert.equal(fixed.d.times.in, '16:00', 'the ticked line prints the corrected time too');
  assert.equal(fixed.d.times.out, ctx.PREP_END, 'the other end is untouched');
  assert.notEqual(ctx.agreementHash_(fixed.d), ctx.agreementHash_(plain.d));
  assert.equal(ctx.agreementHash_(ctx.agreementData_('uid1@google.com', fixed.d.fix).d), ctx.agreementHash_(fixed.d), 'the status check recomputes with the issued corrections');
  // an approved booking's price counts as agreed, even one never marked so (owner, 19.12)
  booking.extendedProperties.private.pricing = JSON.stringify({ base: 2650, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 2650, agreed: false });
  assert.equal(ctx.agreementData_('uid1@google.com', {}).ok, true);
  // no price at all: refused
  booking.extendedProperties.private.pricing = JSON.stringify({ base: null, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: null, agreed: false });
  assert.equal(ctx.agreementData_('uid1@google.com', {}).error, 'price_not_agreed');
});

test('the status op: a live agreement is checked under its issued corrections; one that can no longer be built is out of date; a new send reads the booking afresh', () => {
  const ctx = load();
  const booking = { id: 'ev1', iCalUID: 'uid1@google.com', status: 'confirmed', created: '2026-12-11T10:00:00Z', start: { dateTime: '2027-04-12T17:30:00+03:00' }, end: { dateTime: '2027-04-13T16:00:00+03:00' },
    extendedProperties: { shared: { source: 'website', ref: '1042' }, private: { pricing: JSON.stringify({ base: 2650, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 2650, agreed: true }), request: JSON.stringify({ stayType: 'bride_night_day', checkIn: '2027-04-13', start: '2027-04-12', end: '2027-04-13', name: 'כלה', phone: '0501234567', email: 'b@example.com' }) } } };
  ctx.findBooking_ = () => JSON.parse(JSON.stringify(booking));
  ctx.fmt_ = (d) => new Date(d).toISOString().slice(0, 10);
  const issuedWith = (fix) => {
    const d = ctx.agreementData_('uid1@google.com', fix).d;
    return { hash: ctx.agreementHash_(d), issued: { fix: d.fix } };
  };
  const status = () => ctx.agreementConsoleCall_({ op: 'agreementStatus', id: 'uid1@google.com' });
  booking.extendedProperties.private.agreement = JSON.stringify({ state: 'waiting', since: Date.now(), docId: 'd1', ...issuedWith({ entryTime: '15:00' }) });
  assert.equal(status().agreement.outOfDate, false, 'the same corrections: current');
  // the price is gone: the live agreement can't be rebuilt, so it is out of date
  const pricing = booking.extendedProperties.private.pricing;
  booking.extendedProperties.private.pricing = JSON.stringify({ ...JSON.parse(pricing), final: null });
  const s = status();
  assert.equal(s.agreement.outOfDate, true);
  assert.equal(s.agreement.outOfDateWhy, 'price_not_agreed');
  booking.extendedProperties.private.pricing = pricing;
  // a cancelled one: a new send starts from the booking, without the old corrections
  booking.extendedProperties.private.agreement = JSON.stringify({ state: 'cancelled', since: Date.now(), docId: 'd1', ...issuedWith({ entryTime: '15:00' }) });
  const c = status();
  assert.equal(c.eligible, true);
  assert.equal(c.agreement.outOfDate, undefined);
  // a wedding date outside the stay is ignored, and other stay types never take one
  assert.equal(ctx.agreementData_('uid1@google.com', { wedding: '2030-01-01' }).d.wedding, '2027-04-13');
});

test('a send whose document the webhook adopted and moved on first is the send’s success, with its invite and a WhatsApp link', () => {
  const w = world();
  w.ctx.signwellConfigured_ = () => true;
  w.ctx.agreementConfig_ = () => ({ templateId: 't', folderId: 'f', fallbackEmail: 'x@example.com', expiresDays: 30, signatureName: 'שרי מרון', signatureFont: 'Gveret Levin', signatureSize: 22 });
  const d = { name: 'כלה', phone: '0501234567', email: '', approved: '2026-12-11', wedding: '2027-04-13', price: 2650, extras: '', line: 'bride_night_day', times: { in: '17:30', out: '16:00' }, fix: {}, ref: '1042',
    stay: { entry: { date: '2027-04-12', time: '17:30' }, exit: { date: '2027-04-13', time: '16:00' }, ext: null } };
  w.ctx.agreementData_ = () => ({ ok: true, item: w.ctx.findBooking_('uid1@google.com'), d });
  w.ctx.agreementPdf_ = () => ({ getBytes: () => [1, 2, 3] });
  w.ctx.signwellCreate_ = (body) => {
    // The webhook gets there first: it adopts the document and moves it to waiting.
    w.doc('d1', 'Sent', { nonce: body.metadata.nonce });
    w.ctx.agreementApply_(w.store.docs.d1, 'document_sent');
    return { code: 201, json: { id: 'd1' } };
  };
  const r = w.ctx.agreementSend_('uid1@google.com', {});
  assert.equal(r.ok, true);
  assert.equal(r.state, 'waiting');
  assert.match(r.whatsapp || '', /^https:\/\/wa\.me\//, 'no email: the owner gets the WhatsApp link');
  assert.equal(w.state().state, 'waiting');
  assert.ok(w.state().hash && w.state().issued, 'stored with the claim');
  assert.ok(w.store.events.includes('agreement.created'));
  assert.deepEqual(w.store.deleted, []);
});

test('the status op: a live agreement whose wedding date no longer fits the booking is out of date', () => {
  const ctx = load();
  const booking = { id: 'ev1', iCalUID: 'uid1@google.com', status: 'confirmed', created: '2026-12-11T10:00:00Z', start: { dateTime: '2027-04-13T15:00:00+03:00' }, end: { dateTime: '2027-04-15T13:00:00+03:00' },
    extendedProperties: { shared: { source: 'website', ref: '1042' }, private: { pricing: JSON.stringify({ base: 2650, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 2650, agreed: true }), request: JSON.stringify({ stayType: 'wedding_night', checkIn: '2027-04-13', checkOut: '2027-04-15', start: '2027-04-13', end: '2027-04-15', name: 'כלה', phone: '0501234567', email: 'b@example.com' }) } } };
  ctx.findBooking_ = () => JSON.parse(JSON.stringify(booking));
  ctx.fmt_ = (dt) => new Date(dt).toISOString().slice(0, 10);
  // issued for a one-night stay: no wedding date in its corrections
  booking.extendedProperties.private.agreement = JSON.stringify({ state: 'waiting', since: Date.now(), docId: 'd1', hash: 'h', issued: { fix: {} } });
  const s = ctx.agreementConsoleCall_({ op: 'agreementStatus', id: 'uid1@google.com' });
  assert.equal(s.agreement.outOfDate, true);
  assert.equal(s.agreement.outOfDateWhy, 'wedding_date_needed');
  // a stored wedding date outside the moved stay
  booking.extendedProperties.private.agreement = JSON.stringify({ state: 'completed', since: Date.now(), docId: 'd1', hash: 'h', issued: { fix: { wedding: '2027-03-01' } } });
  assert.equal(ctx.agreementConsoleCall_({ op: 'agreementStatus', id: 'uid1@google.com' }).agreement.outOfDate, true);
});

test('a document the bride signed just before it was cancelled is never deleted, and its signed copy is kept', () => {
  const w = world();
  const queued = [];
  w.ctx.agreementListAdd_ = (k, e) => queued.push([k, e]);
  w.ctx.agreementListRemove_ = (k, id) => queued.push(['removed:' + k, id]);
  w.setState({ state: 'waiting', docId: 'd1' });
  w.doc('d1', 'Completed');
  assert.equal(w.ctx.agreementCancel_('uid1@google.com').ok, true);
  assert.deepEqual(w.store.deleted, [], 'signed: not deleted');
  assert.equal(queued[0][0], 'agreement:pdfToSave');
  // the completed webhook that follows keeps the copy on the cancelled agreement, once
  w.ctx.agreementApply_(w.store.docs.d1, 'document_completed');
  assert.equal(w.state().state, 'cancelled');
  assert.equal(w.state().signedFileId, 'file-1');
  const alerts = w.store.mails.length;
  w.ctx.agreementApply_(w.store.docs.d1, 'document_completed');
  assert.equal(w.store.mails.length, alerts, 'no second save or alert');
});

test('an older booking whose number lives inside the request is still matched by the webhook', () => {
  const w = world();
  const priv = w.store.booking.extendedProperties.private;
  delete w.store.booking.extendedProperties.shared.ref;
  priv.request = JSON.stringify({ ...JSON.parse(priv.request), ref: 'SH-OLD1' });
  w.setState({ state: 'waiting', docId: 'd1' });
  w.ctx.agreementApply_(w.doc('d1', 'Viewed', { ref: 'SH-OLD1' }), 'document_viewed');
  assert.equal(w.state().state, 'viewed');
  assert.deepEqual(w.store.deleted, []);
  // adoption still cross-checks the number
  w.setState({ state: 'sending', nonce: 'n2' });
  w.ctx.agreementApply_(w.doc('d2', 'Sent', { nonce: 'n2', ref: 'SH-OTHER' }), 'document_sent');
  assert.equal(w.state().state, 'sending', 'another number: not this booking');
});

test('a signed agreement is replaced only when it no longer matches the booking', () => {
  const w = world();
  w.ctx.signwellConfigured_ = () => true;
  w.ctx.agreementConfig_ = () => ({ templateId: 't', folderId: 'f', fallbackEmail: 'x@example.com', expiresDays: 30 });
  const d = { name: 'כלה', phone: '0501234567', email: 'b@example.com', approved: '2026-12-11', wedding: '2027-04-13', price: 2650, extras: '', line: 'bride_night_day', times: { in: '17:30', out: '16:00' }, fix: {}, ref: '1042',
    stay: { entry: { date: '2027-04-12', time: '17:30' }, exit: { date: '2027-04-13', time: '16:00' }, ext: null } };
  w.ctx.agreementData_ = () => ({ ok: true, item: w.ctx.findBooking_('uid1@google.com'), d });
  w.setState({ state: 'completed', docId: 'd1', signedFileId: 'f1', hash: w.ctx.agreementHash_(d) });
  assert.equal(w.ctx.agreementSend_('uid1@google.com', { newAgreement: true }).error, 'already');
});

// D15: with full Drive access in an anonymous web app, no request may name a Drive file. IDs come from
// the config or from what the server stored, and a stored one must be in the agreements folder.
function driveSpy(ctx, folderOf) {
  const touched = [];
  ctx.DriveApp = {
    getFileById: (id) => {
      touched.push(id);
      return { getParents: () => { const p = folderOf[id] ? [{ getId: () => folderOf[id] }] : []; let i = 0; return { hasNext: () => i < p.length, next: () => p[i++] }; }, getName: () => 'x.pdf', getBlob: () => ({ getBytes: () => [37, 80, 68, 70] }) };
    },
    getFolderById: (id) => { touched.push('folder:' + id); return { createFile: () => ({ getId: () => 'saved-1' }) }; },
  };
  ctx.UrlFetchApp = { fetch: (url) => { touched.push('fetch:' + url); return { getResponseCode: () => 204 }; } };
  ctx.ScriptApp = { getOAuthToken: () => 't' };
  return touched;
}

test('D15: a forged Drive file ID in a console call, the webhook or the purge hook never reaches Drive', () => {
  const w = world();
  const touched = driveSpy(w.ctx, { 'stored-file-1': 'f' });
  delete w.ctx.agreementSaveSigned_;
  // console: the download takes only the booking, never a file ID from the payload
  w.setState({ state: 'completed', docId: 'd1', signedFileId: 'stored-file-1' });
  const r = w.ctx.agreementConsoleCall_({ op: 'agreementPdf', id: 'uid1@google.com', args: { fileId: 'forged-file-9999' } });
  assert.equal(r.ok, true);
  assert.ok(!touched.includes('forged-file-9999'));
  // a stored ID outside the agreements folder (a changed property) is refused
  w.setState({ state: 'completed', docId: 'd1', signedFileId: 'someone-elses-file-1' });
  assert.equal(w.ctx.agreementConsoleCall_({ op: 'agreementPdf', id: 'uid1@google.com' }).error, 'no_pdf');
  // the webhook: a body naming a file reaches SignWell's GET only; the copy is created in the config folder
  w.setState({ state: 'viewed', docId: 'd1' });
  w.doc('d1', 'Completed');
  w.ctx.signwellCompletedPdf_ = () => ({ code: 200, bytes: { setName() { return this; } } });
  w.ctx.agreementApply_({ ...w.store.docs.d1, fileId: 'forged-file-9999', signedFileId: 'forged-file-9999' }, 'document_completed');
  assert.ok(!touched.some((t) => String(t).includes('forged')), JSON.stringify(touched));
  assert.ok(touched.includes('folder:f'));
  // the staging purge ignores any file IDs it is sent and deletes only what the server saved
  const props = new Map([['agreement:testFiles', JSON.stringify(['stored-file-1'])]]);
  w.ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, v), deleteProperty: (k) => props.delete(k) }) };
  touched.length = 0;
  const purged = w.ctx.testAgreement_({ op: 'purge', docIds: [], fileIds: ['forged-file-9999'] });
  assert.equal(purged.purged.files, 1);
  assert.ok(!touched.some((t) => String(t).includes('forged')), JSON.stringify(touched));
});

test('D15: every Drive and Docs call in the agreement takes an ID from the config, from its own copy, or through agreementOwnFile_', () => {
  const src = fs.readFileSync(path.join(here, 'src', 'Agreement.js'), 'utf8');
  const calls = [...src.matchAll(/(DriveApp\.get(?:File|Folder)ById|DocumentApp\.openById)\(((?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[2].trim());
  const allowed = ['c.folderId', 'c.templateId', 'docId', 'String(fileId)', 'agreementConfig_().folderId', 'reviewId'];
  // reviewId: the public review copy's own file, only ever the ID the server stored when it created it
  assert.match(src, /function agreementReviewFile_\(\) \{\n  var reviewId = PropertiesService\.getScriptProperties\(\)\.getProperty\(AGREEMENT_REVIEW_ID\) \|\| '';/);
  assert.equal([...src.matchAll(/var reviewId = /g)].length, 2, 'read in agreementReviewFile_, and the copy\'s own from what it returned');
  assert.equal([...src.matchAll(/DriveApp\.getFileById\(reviewId\)/g)].length, 1);
  assert.match(src, /function agreementReviewFile_\(\) \{[^]*?DriveApp\.getFileById\(reviewId\)[^]*?\n\}/);
  assert.equal([...src.matchAll(/setProperty\(AGREEMENT_REVIEW_ID,/g)].length, 1, 'set only from the file it created');
  assert.deepEqual(calls.filter((a) => !allowed.includes(a)), []);
  // docId there is the copy makeCopy just made (agreementPdf_), never an argument
  assert.match(src, /var docId = copy\.getId\(\);/);
  // the one place that opens a stored ID is agreementOwnFile_, which checks the folder
  assert.equal([...src.matchAll(/DriveApp\.getFileById\(String\(fileId\)\)/g)].length, 1);
  assert.match(src, /function agreementOwnFile_\(fileId\)[\s\S]*?parents\.next\(\)\.getId\(\) === folderId/);
  // the Drive v3 delete: the draft copy agreementPdf_ made, or a purge entry agreementOwnFile_ accepted
  const deletes = [...src.matchAll(/agreementDeleteForever_\(([^)]*)\)/g)].map((m) => m[1]).filter((a) => a !== 'fileId');
  assert.deepEqual(deletes, ['docId', 'f']);
  assert.match(src, /if \(agreementOwnFile_\(f\) && agreementDeleteForever_\(f\)\)/);
});

test('a delete is never blind: when SignWell can’t be read, nothing is deleted and the delete waits', () => {
  const w = world();
  const queued = [];
  w.ctx.agreementListAdd_ = (k, e) => queued.push([k, e]);
  w.ctx.signwellGet_ = () => ({ code: 500 });
  w.setState({ state: 'waiting', docId: 'd1' });
  w.doc('d1', 'Sent');
  assert.equal(w.ctx.agreementCancel_('uid1@google.com').ok, true);
  assert.deepEqual(w.store.deleted, []);
  assert.deepEqual(JSON.parse(JSON.stringify(queued[0])), ['agreement:pendingDeletes', { docId: 'd1', ref: '1042' }]);
  // a document SignWell no longer has counts as deleted
  w.ctx.signwellGet_ = () => ({ code: 404 });
  assert.equal(w.ctx.agreementDeleteDoc_('d1', '1042'), true);
});

test('a booking without an email still gets an agreement: SignWell’s recipient defaults to the owner', () => {
  const ctx = load({});
  ctx.CONFIG.notifyEmail = 'notify@example.com';
  assert.equal(ctx.agreementConfig_().fallbackEmail, 'notify@example.com');
});

test('SignWell returns metadata keys in snake_case: the booking is found by event_id (and by an older eventId)', () => {
  const w = world();
  w.setState({ state: 'waiting', docId: 'd1' });
  w.ctx.agreementApply_(w.doc('d1', 'Viewed'), 'document_viewed');
  assert.equal(w.state().state, 'viewed');
  w.setState({ state: 'waiting', docId: 'd3' });
  const legacy = w.doc('d3', 'Viewed');
  legacy.metadata = { ref: '1042', eventId: 'uid1@google.com', env: 'staging' };
  w.ctx.agreementApply_(legacy, 'document_viewed');
  assert.equal(w.state().state, 'viewed');
  assert.deepEqual(w.store.deleted, []);
});

// Review round 2 (P2 plan §12.3): an older regular booking on a Friday or holiday eve keeps its own
// package's line and hours; the Friday packages tick their own lines.
test('agreementData_ on a Friday and a holiday eve: older regular bookings print their own line and stored hours; the Friday packages theirs', () => {
  const ctx = load();
  ctx.fmt_ = (d) => new Date(d).toISOString().slice(0, 10);
  const pricing = JSON.stringify({ base: 2650, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 2650, agreed: true });
  const booking = (stayType, wedding) => ({
    id: 'ev1', iCalUID: 'uid1@google.com', status: 'confirmed', created: '2026-12-11T10:00:00Z',
    start: { date: ctx.addDays(wedding, -1) }, end: { date: ctx.addDays(wedding, 1) },
    extendedProperties: { shared: { source: 'website', ref: '1050' }, private: { pricing, request: JSON.stringify({ stayType, checkIn: wedding, start: ctx.addDays(wedding, -1), end: ctx.addDays(wedding, 1), name: 'כלה', phone: '0501234567', email: 'b@example.com' }) } },
  });
  for (const wedding of ['2027-04-16', '2027-04-21']) {
    assert.equal(ctx.fridayRules(wedding), true);
    for (const type of ['bride_day', 'bride_night_day', 'bride_day_wedding_night', 'bride_combined', 'bride_friday', 'bride_friday_wedding_night']) {
      ctx.findBooking_ = () => booking(type, wedding);
      const r = ctx.agreementData_('uid1@google.com', {});
      assert.equal(r.ok, true, `${type} on ${wedding}: ${r.error}`);
      assert.equal(r.d.line, type, `${type} on ${wedding}: its own line`);
      const span = ctx.storedSpan({ stayType: type, checkIn: wedding }, ctx.addDays(wedding, -1), ctx.addDays(wedding, 1));
      assert.deepEqual([r.d.stay.entry.date + 'T' + r.d.stay.entry.time, r.d.stay.exit.date + 'T' + r.d.stay.exit.time], [span.start, span.end], `${type} on ${wedding}: the stored hours`);
      assert.deepEqual([r.d.times.in, r.d.times.out], [span.start.slice(11), span.end.slice(11)], `${type} on ${wedding}: the line's hours`);
    }
  }
  // The older night before + prep day on a Friday leaves at 16:00, as booked, not at the Friday 11:00.
  ctx.findBooking_ = () => booking('bride_night_day', '2027-04-16');
  assert.equal(ctx.agreementData_('uid1@google.com', {}).d.stay.exit.time, '16:00');
});

test('the template speaks to the guest without gender (המזמין/ה) and names the guest at their signature', () => {
  const src = fs.readFileSync(path.join(here, 'agreement_template.py'), 'utf8');
  assert.doesNotMatch(src, /המזמינה|על ידה |מטעמה|\("הכלה"\)/);
  // the date at the top; one symmetric column per signee: who, the signature over a line, the name
  assert.match(src, /"שנערך ונחתם ביום \[\[signature\.date\]\]"/);
  assert.match(src, /\("head", \["שורשים", "", "המזמין\/ה"\]\)/);
  assert.match(src, /\("sign", \["\[\[signature\]\]", "", "\{\{signature:1:y\}\}"\]\)/);
  assert.match(src, /\("name", \["\[\[signature\.name\]\]", "", "\[\[name\]\]"\]\)/);
  assert.doesNotMatch(src, /date:1:y/);
  // the guest's name field is the one filled from the booking
  const ctx = load();
  assert.ok('name' in ctx.agreementFields_({ name: 'א', phone: '1', email: '', approved: '2026-12-18', wedding: '2027-04-13', price: 1, extras: '', line: 'bride_day', times: { in: '08:00', out: '16:00' }, hours: {}, stay: { entry: { date: '2027-04-13', time: '08:00' }, exit: { date: '2027-04-13', time: '16:00' }, ext: null }, signatureName: 'שרי מרון', signedOn: '2026-12-18' }));
  assert.equal(ctx.agreementConfig_().signatureFont, 'Gveret Levin');
  assert.equal(ctx.agreementConfig_().signatureSize, 22);
});


test('a completion delivered again 7 hours later (after any cache has expired) saves nothing and alerts nobody', () => {
  const w = world();
  let saves = 0;
  w.ctx.agreementSaveSigned_ = (docId) => { saves++; w.ctx.agreementMark_('saved:' + docId); return 'file-' + saves; };
  w.setState({ state: 'viewed', docId: 'd1' });
  w.ctx.agreementApply_(w.doc('d1', 'Completed'), 'document_completed');
  assert.equal(w.state().state, 'completed');
  assert.equal(saves, 1);
  // The booking is cancelled (gone), then SignWell redelivers: 2 minutes later and 7 hours later.
  w.store.booking = null;
  const alerts = w.store.mails.length;
  w.ctx.agreementApply_(w.store.docs.d1, 'document_completed');
  w.store.cache.clear(); // CacheService keeps nothing for 7 hours
  w.ctx.agreementApply_(w.store.docs.d1, 'document_completed');
  assert.equal(saves, 1, 'the signed copy is saved once');
  assert.equal(w.store.mails.length, alerts, 'no "booking no longer active" alert');
});

test('an orphan signed document (never saved) is saved and alerted once, also across a cache expiry', () => {
  const w = world();
  let saves = 0;
  w.ctx.agreementSaveSigned_ = (docId) => { saves++; w.ctx.agreementMark_('saved:' + docId); return 'file-x'; };
  w.store.booking = null;
  w.ctx.agreementApply_(w.doc('d7', 'Completed'), 'document_completed');
  w.store.cache.clear();
  w.ctx.agreementApply_(w.store.docs.d7, 'document_completed');
  assert.equal(saves, 1);
  assert.equal(w.store.mails.filter((m) => /שכבר אינה פעילה/.test(m)).length, 1);
});

test('once-claims are durable and pruned after their time', () => {
  const w = world();
  assert.equal(w.ctx.agreementClaimOnce_('k1'), true);
  assert.equal(w.ctx.agreementClaimOnce_('k1'), false);
  w.store.cache.clear();
  assert.equal(w.ctx.agreementClaimOnce_('k1'), false, 'not the cache');
  w.store.props.set('agreement:once:gone:old', String(Date.now() - 61 * 86400000));
  assert.equal(w.ctx.agreementPruneOnce_(Date.now()), 1);
  assert.equal(w.ctx.agreementSeen_('gone:old'), false);
  assert.equal(w.ctx.agreementSeen_('k1'), true);
});

test('the reconcile: due every 6 hours; applies what SignWell says, cancels what it deleted, saves queued copies once, retries deletes', () => {
  const w = world();
  w.ctx.signwellConfigured_ = () => true;
  let saves = 0;
  w.ctx.agreementSaveSigned_ = (docId) => { saves++; w.ctx.agreementMark_('saved:' + docId); return 'file-r'; };
  const now = Date.now();
  // the booking's agreement is waiting, but SignWell says completed (the webhook never arrived)
  w.setState({ state: 'waiting', docId: 'd1' });
  w.doc('d1', 'Completed');
  w.ctx.listEvents_ = () => ({ bookings: [w.ctx.findBooking_('uid1@google.com')] });
  // a queued signed copy and a queued delete
  w.doc('q1', 'Completed', { event_id: 'gone@google.com' });
  w.doc('x1', 'Sent', { event_id: 'gone@google.com' });
  w.store.props.set('agreement:pdfToSave', JSON.stringify([{ docId: 'q1', ref: '9' }]));
  w.store.props.set('agreement:pendingDeletes', JSON.stringify(['x1']));
  w.ctx.agreementListAdd_ = (k, e) => { const l = JSON.parse(w.store.props.get(k) || '[]'); l.push(e); w.store.props.set(k, JSON.stringify(l)); };
  w.ctx.agreementListRemove_ = (k, id) => { const l = JSON.parse(w.store.props.get(k) || '[]'); w.store.props.set(k, JSON.stringify(l.filter((x) => (x && x.docId ? x.docId : x) !== id))); };
  const r = w.ctx.agreementReconcileDue_(now);
  assert.equal(w.state().state, 'completed', 'applied through the webhook code');
  assert.equal(r.saved, 1);
  assert.equal(r.deleted, 1);
  assert.deepEqual(w.store.deleted, ['x1']);
  assert.equal(JSON.parse(w.store.props.get('agreement:pdfToSave')).length, 0);
  assert.equal(saves, 2, 'the booking\'s copy and the queued one');
  // not due again within 6 hours; due after
  assert.equal(w.ctx.agreementReconcileDue_(now + 3600000), null);
  // deleted at SignWell: one 404 (maybe an outage) changes nothing; a second, 6+ hours later, cancels
  w.setState({ state: 'waiting', docId: 'gone1' });
  const alerts = w.store.mails.length;
  const r2 = w.ctx.agreementReconcileDue_(now + 7 * 3600000);
  assert.equal(r2.gone, 0);
  assert.equal(w.state().state, 'waiting', 'a single 404 never cancels');
  const r3 = w.ctx.agreementReconcileDue_(now + 14 * 3600000);
  assert.equal(r3.gone, 1);
  assert.equal(w.state().state, 'cancelled');
  assert.equal(w.store.mails.length, alerts + 1);
  assert.equal(saves, 2, 'nothing saved twice');
  // a 404 followed by the document back (an outage) clears the first sighting
  w.setState({ state: 'waiting', docId: 'flaky' });
  const realGet = w.ctx.signwellGet_;
  w.ctx.signwellGet_ = () => ({ code: 404 });
  w.ctx.agreementReconcileDue_(now + 21 * 3600000);
  w.ctx.signwellGet_ = realGet;
  w.doc('flaky', 'Sent');
  w.ctx.agreementReconcileDue_(now + 28 * 3600000);
  w.ctx.signwellGet_ = () => ({ code: 404 });
  w.ctx.agreementReconcileDue_(now + 35 * 3600000);
  assert.equal(w.state().state, 'waiting', 'the 404 count started over after the document came back');
});

test('one guarded save: a copy the reconcile saved is not saved again by a later completion on the cancelled path', () => {
  const w = world();
  let saves = 0;
  w.ctx.agreementSaveSigned_ = () => { saves++; return 'file-' + saves; };
  // the owner cancelled a just-signed document: it is queued; the reconcile saves it
  w.setState({ state: 'cancelled', docId: 'd1' });
  w.doc('d1', 'Completed');
  const r = w.ctx.agreementSaveSignedOnce_('d1', '1042');
  assert.equal(r.fileId, 'file-1');
  // SignWell's retry reaches the cancelled path hours later
  w.store.cache.clear();
  w.ctx.agreementApply_(w.store.docs.d1, 'document_completed');
  assert.equal(saves, 1, 'reused, not saved again');
  assert.equal(w.state().signedFileId, 'file-1', 'linked to the booking');
});

test('one guarded save: while one run saves, another neither saves nor alerts; a stale claim is taken over', () => {
  const w = world();
  let saves = 0;
  w.ctx.agreementSaveSigned_ = () => { saves++; return 'file-x'; };
  w.store.props.set('agreement:once:saving:d9', String(Date.now()));
  assert.equal(w.ctx.agreementSaveSignedOnce_('d9', '7').inFlight, true);
  w.store.booking = null;
  w.ctx.agreementApply_(w.doc('d9', 'Completed'), 'document_completed');
  assert.equal(saves, 0);
  assert.equal(w.store.mails.length, 0, 'no alert while another run saves');
  w.store.props.set('agreement:once:saving:d9', String(Date.now() - 11 * 60000));
  assert.equal(w.ctx.agreementSaveSignedOnce_('d9', '7').fileId, 'file-x');
  assert.equal(saves, 1);
});

test('a completion whose record failed after the save reuses the saved copy, and emails the bride and the owner once', () => {
  const w = world();
  let saves = 0;
  w.ctx.agreementSaveSigned_ = () => { saves++; return 'file-1'; };
  w.setState({ state: 'viewed', docId: 'd1' });
  w.doc('d1', 'Completed');
  // the first run saved the copy but died before its record: the state reads signed_pdf_pending
  w.ctx.agreementSaveSignedOnce_('d1', '1042');
  w.setState({ state: 'signed_pdf_pending', docId: 'd1' });
  w.ctx.agreementApply_(w.store.docs.d1, 'reconcile');
  assert.equal(saves, 1, 'not saved a second time');
  assert.equal(w.state().state, 'completed');
  assert.equal(w.state().signedFileId, 'file-1');
  const guest = w.store.mails.filter((m) => m.startsWith('guest:')).length;
  assert.equal(guest, 1);
  // and again (another delivery after a reset to pending, say): no second email or alert
  w.setState({ state: 'signed_pdf_pending', docId: 'd1', signedFileId: '' });
  const before = w.store.mails.length;
  w.ctx.agreementApply_(w.store.docs.d1, 'reconcile');
  assert.equal(w.store.mails.length, before);
});

test('a save is recorded even when the lock is busy or the claim cleanup fails afterwards: no second copy', () => {
  const w = world();
  let saves = 0;
  w.ctx.agreementSaveSigned_ = () => { saves++; return 'file-1'; };
  // the global lock is free for the claim, then busy for anything after the save
  let calls = 0;
  const realLock = w.ctx.scriptLock_;
  w.ctx.scriptLock_ = (where) => (++calls > 1 ? { waitLock() { throw new Error('busy'); }, tryLock: () => false, releaseLock() {} } : realLock(where));
  const realProps = w.ctx.PropertiesService;
  const base = realProps.getScriptProperties();
  w.ctx.PropertiesService = { getScriptProperties: () => ({ ...base, deleteProperty: (k) => { if (k.includes('saving:')) throw new Error('quota'); return base.deleteProperty(k); } }) };
  const r = w.ctx.agreementSaveSignedOnce_('d5', '1042');
  assert.equal(r.fileId, 'file-1');
  w.ctx.scriptLock_ = realLock;
  w.ctx.PropertiesService = realProps;
  assert.match(w.store.props.get('agreement:once:saved:d5'), /\|file-1$/);
  assert.deepEqual({ ...w.ctx.agreementSaveSignedOnce_('d5', '1042') }, { fileId: 'file-1', already: true });
  assert.equal(saves, 1);
});

test('saved records are never pruned; a signed document on the delete list leaves it; a queued mark never blocks the save', () => {
  const w = world();
  // a saved record 61 days old survives the prune; an old alert claim goes
  w.store.props.set('agreement:once:saved:old', String(Date.now() - 61 * 86400000) + '|file-old');
  w.store.props.set('agreement:once:alert:orphan:old', String(Date.now() - 61 * 86400000));
  w.store.props.set('agreement:once:gone:old', String(Date.now() - 61 * 86400000));
  w.ctx.agreementPruneOnce_(Date.now());
  assert.ok(w.store.props.get('agreement:once:saved:old'));
  assert.ok(w.store.props.get('agreement:once:alert:orphan:old'), 'alert claims stay: never alerted again');
  assert.equal(w.store.props.get('agreement:once:gone:old'), undefined, 'a 404 sighting is passing');
  // a signed document on the delete list: kept, off the list
  w.doc('s1', 'Completed');
  w.store.props.set('agreement:once:saved:s1', Date.now() + '|f');
  assert.equal(w.ctx.agreementDeleteDocQuiet_('s1', '7'), true);
  assert.ok(!w.store.deleted.includes('s1'));
  // a queued mark whose list entry was lost: the orphan path still saves (once), with no second alert
  let saves = 0;
  w.ctx.agreementSaveSigned_ = () => { saves++; return 'file-q'; };
  w.store.props.set('agreement:once:agreement:queued:q2', String(Date.now()));
  w.store.booking = null;
  const before = w.store.mails.length;
  w.ctx.agreementApply_(w.doc('q2', 'Completed'), 'document_completed');
  w.ctx.agreementApply_(w.store.docs.q2, 'document_completed');
  assert.equal(saves, 1);
  assert.equal(w.store.mails.length, before, 'the cancel already told the owner');
});

test('the save-failed alert is sent once; a queued copy survives a single 404 and is dropped, with one alert, only after a second 6+ hours later', () => {
  const w = world();
  w.ctx.signwellConfigured_ = () => true;
  w.ctx.agreementSaveSigned_ = () => '';
  w.setState({ state: 'viewed', docId: 'd1' });
  w.ctx.agreementApply_(w.doc('d1', 'Completed'), 'document_completed');
  w.setState({ state: 'signed_pdf_pending', docId: 'd1' });
  w.ctx.agreementApply_(w.store.docs.d1, 'reconcile');
  assert.equal(w.store.mails.filter((m) => /שמירת העותק החתום נכשלה/.test(m)).length, 1);
  // a queued copy: SignWell answers 404 once (an outage), then again 7 hours later
  w.ctx.listEvents_ = () => ({ bookings: [] });
  w.store.props.set('agreement:pdfToSave', JSON.stringify([{ docId: 'q9', ref: '5' }]));
  w.ctx.agreementListRemove_ = (k, id) => { const l = JSON.parse(w.store.props.get(k) || '[]'); w.store.props.set(k, JSON.stringify(l.filter((x) => (x && x.docId ? x.docId : x) !== id))); };
  const now = Date.now();
  w.ctx.agreementReconcileDue_(now);
  assert.equal(JSON.parse(w.store.props.get('agreement:pdfToSave')).length, 1, 'kept after one 404');
  const before = w.store.mails.length;
  w.ctx.agreementReconcileDue_(now + 7 * 3600000);
  assert.equal(JSON.parse(w.store.props.get('agreement:pdfToSave')).length, 0);
  assert.equal(w.store.mails.length, before + 1);
});

test('when the saved record cannot be written, the in-flight claim stays, so no run saves the copy again blind', () => {
  const w = world();
  let saves = 0;
  w.ctx.agreementSaveSigned_ = () => { saves++; return 'file-1'; };
  const realProps = w.ctx.PropertiesService;
  const base = realProps.getScriptProperties();
  w.ctx.PropertiesService = { getScriptProperties: () => ({ ...base, setProperty: (k, v) => { if (k.includes('saved:')) throw new Error('quota'); return base.setProperty(k, v); } }) };
  assert.equal(w.ctx.agreementSaveSignedOnce_('d6', '1').fileId, 'file-1');
  w.ctx.PropertiesService = realProps;
  assert.ok(w.store.props.get('agreement:once:saving:d6'), 'the claim stays');
  assert.equal(w.ctx.agreementSaveSignedOnce_('d6', '1').inFlight, true);
  assert.equal(saves, 1);
});


test('the delete-failed alert is sent once, however often SignWell redelivers the orphan', () => {
  const w = world();
  w.ctx.signwellDelete_ = () => ({ done: false });
  w.setState({ state: 'waiting', docId: 'd1' });
  const before = w.store.mails.length;
  w.ctx.agreementApply_(w.doc('o1', 'Sent', { nonce: 'x' }), 'document_sent');
  w.ctx.agreementApply_(w.store.docs.o1, 'document_sent');
  assert.equal(w.store.mails.length, before + 1);
});


test('an approved website booking whose only price is the site estimate can be sent an agreement (owner, 19.12)', () => {
  const ctx = load();
  const booking = { id: 'ev1', iCalUID: 'uid1@google.com', status: 'confirmed', created: '2026-12-11T10:00:00Z', start: { dateTime: '2027-04-12T17:30:00+03:00' }, end: { dateTime: '2027-04-13T16:00:00+03:00' },
    extendedProperties: { shared: { source: 'website', ref: 'SH-ABC' }, private: { request: JSON.stringify({ stayType: 'bride_night_day', checkIn: '2027-04-13', start: '2027-04-12', end: '2027-04-13', name: 'כלה', phone: '0501234567', email: 'b@example.com', estimate: 3800 }) } } };
  ctx.findBooking_ = () => JSON.parse(JSON.stringify(booking));
  ctx.fmt_ = (d) => new Date(d).toISOString().slice(0, 10);
  const r = ctx.agreementData_('uid1@google.com', {});
  assert.equal(r.ok, true, r.error);
  assert.equal(r.d.price, 3800);
  // a pending request is not a booking: its estimate stays an estimate
  assert.deepEqual({ ...ctx.priceOf_({ estimate: 3800 }, { status: 'pending' }) }, { amount: 3800, agreed: false });
  // the guest's summary email keeps its opening wording
  assert.equal(ctx.agreedBooking_({ estimate: 3800 }, { source: 'website' }), false);
});

// ---------------------------------------------------------------------------
// The public review copy (owner, 25.12.2026). A stand-in template carries the real template's
// placeholders (read from agreement_template.py), so a placeholder the template gains is filled or fails.

const TEMPLATE_TEXT = (() => {
  const py = fs.readFileSync(path.join(here, 'agreement_template.py'), 'utf8');
  const marks = [...new Set(py.match(/\[\[[a-z_.]+\]\]/g))];
  return 'הסכם אירוח\n' + marks.join(' | ') + '\n{{signature:1:y}}';
})();

function reviewWorld({ commit = 'abc1234' } = {}) {
  const ctx = load();
  ctx.CONFIG.commit = commit;
  const props = new Map();
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k) }) };
  const s = { edited: new Date('2026-12-20T10:00:00Z'), copies: [], created: [], patches: [], gets: [], getCode: 200, trashed: false, sharing: 'ANYONE_WITH_LINK', patchCode: 200, mails: [], events: [], texts: [], banner: null, signed: 0 };
  const pub = (id) => ({
    getId: () => id,
    setName(n) { this.name = n; return this; },
    setSharing: (a, p) => { s.sharing = a; s.shared = (s.shared || 0) + 1; },
    getSharingAccess: () => s.sharing,
    getSharingPermission: () => 'VIEW',
    setTrashed: (t) => { s.trashed = t; s.restored = (s.restored || 0) + 1; },
  });
  ctx.DriveApp = {
    Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', PRIVATE: 'PRIVATE' },
    Permission: { VIEW: 'VIEW' },
    getFolderById: () => ({}),
    getFileById: (id) => {
      if (id === 't') return { getLastUpdated: () => s.edited, makeCopy: (name) => { s.copies.push(name); return { getId: () => 'copy-' + s.copies.length }; } };
      if (String(id).startsWith('copy-')) return { getAs: () => ({ getBytes: () => [37, 80, 68, 70], text: s.texts.at(-1) }) };
      return pub(id);
    },
    createFile: (blob) => { const f = pub('pub-' + (s.created.length + 1)); s.created.push(blob); return f; },
  };
  ctx.DocumentApp = {
    ParagraphHeading: { NORMAL: 'NORMAL' },
    HorizontalAlignment: { CENTER: 'CENTER' },
    openById: () => {
      let text = TEMPLATE_TEXT;
      const body = {
        replaceText: (pattern, repl) => { text = text.replace(new RegExp(pattern, 'g'), () => repl.replace(/\\(.)/g, '$1')); },
        // Shorashim's signature (agreementSignHere_): the found place replaced by the inserted name.
        findText: (pattern) => (new RegExp(pattern).test(text) ? { getElement: () => ({ asText: () => ({ deleteText() {}, insertText: (at, name) => { text = text.replace(new RegExp(pattern), () => name); }, setFontFamily() {}, setFontSize() {} }) }), getStartOffset: () => 0, getEndOffsetInclusive: () => 0 } : null),
        getText: () => text,
        getChild: () => ({ asParagraph: () => ({ editAsText: () => ({ getFontFamily: (at) => (at === 0 ? 'David' : null) }) }) }),
        insertParagraph: (at, t) => {
          text = t + '\n' + text;
          const b = (s.banner = { text: t, calls: [] });
          const para = { setHeading: (h) => b.calls.push('heading:' + h), setAlignment: (a) => b.calls.push('align:' + a), setLeftToRight: (v) => b.calls.push('ltr:' + v), editAsText: () => ({ setBold: (v) => b.calls.push('bold:' + v), setFontFamily: (f) => b.calls.push('font:' + f) }) };
          return para;
        },
      };
      return { getBody: () => body, saveAndClose: () => s.texts.push(text) };
    },
  };
  const origSign = ctx.agreementSignHere_;
  ctx.agreementSignHere_ = (...a) => { s.signed++; return origSign(...a); };
  ctx.agreementDeleteForever_ = () => true;
  ctx.ScriptApp = { getOAuthToken: () => 'tok' };
  ctx.UrlFetchApp = {
    fetch: (url, o = {}) => {
      if (/\/upload\//.test(url)) { s.patches.push({ url, o }); return { getResponseCode: () => s.patchCode }; }
      s.gets.push(url);
      return { getResponseCode: () => s.getCode, getContentText: () => JSON.stringify({ trashed: s.trashed }) };
    },
  };
  ctx.agreementAlert_ = (t) => s.mails.push(t);
  ctx.logEvent_ = (type, f) => s.events.push({ type, ...f });
  ctx.Session = { getActiveUser: () => ({ getEmail: () => s.user || '' }) };
  return { ctx, s, props, run: (force = false) => ({ ...ctx.agreementReviewCopy_(force) }) };
}

test('the review copy\'s fields: every booking detail blank, every box empty with its line\'s hours from the rules', () => {
  const { ctx } = reviewWorld();
  const f = ctx.agreementReviewFields_();
  for (const k of ['name', 'phone', 'email', 'price', 'extras', 'approved', 'wedding', 'entry.date', 'entry.time', 'exit.date', 'exit.time', 'signature.date']) assert.equal(f[k], ctx.AGREEMENT_REVIEW_BLANK, k);
  assert.equal(f['ext.line'], '');
  const hours = ctx.agreementRulesHours_();
  for (const line of ctx.AGREEMENT_LINES) {
    assert.equal(f['box.' + line.key], '☐', line.key);
    assert.deepEqual([f[line.key + '.in'], f[line.key + '.out']], [hours[line.key].in, hours[line.key].out], line.key);
  }
  assert.equal(f['signature.name'], 'שרי מרון', 'the plain name under the line stays');
});

test('the first run builds the copy from the template, creates the public file once, shares it and tells the owner its link', () => {
  const w = reviewWorld();
  const r = w.run();
  assert.deepEqual([r.ok, r.built, r.created, r.link], [true, true, true, 'https://drive.google.com/file/d/pub-1/view']);
  assert.deepEqual(w.s.copies, ['הסכם כלה (לעיון)'], 'the PDF\'s title');
  assert.equal(w.s.signed, 0, 'Shorashim\'s signature is left blank (owner)');
  const text = w.s.texts[0];
  assert.doesNotMatch(text, /\[\[|\{\{|☒/);
  assert.equal((text.match(/☐/g) || []).length, w.ctx.AGREEMENT_LINES.length);
  assert.ok(text.startsWith(w.ctx.AGREEMENT_REVIEW_BANNER + '\n'), 'the notice comes first');
  assert.deepEqual(w.s.banner.calls.sort(), ['align:CENTER', 'bold:true', 'font:David', 'heading:NORMAL', 'ltr:false']);
  assert.equal(w.s.created.length, 1);
  assert.equal(w.s.sharing, 'ANYONE_WITH_LINK');
  assert.equal(w.props.get('agreement:review:fileId'), 'pub-1');
  assert.ok(w.props.get('agreement:review:fp'));
  assert.equal(w.s.mails.length, 1);
  assert.match(w.s.mails[0], /נוצר\. הקישור: https:\/\/drive\.google\.com\/file\/d\/pub-1\/view/);
  assert.equal(w.s.events.at(-1).link, r.link);
  // through the real event log: the link and the result are kept, not dropped
  const rec = JSON.parse(w.ctx.logRecord_('agreement.review_copy', w.s.events.at(-1)));
  assert.deepEqual([rec.ok, rec.result, rec.link], [true, 'created', r.link]);
});

test('nothing changed: nothing is built; a template edit, an hour or a deploy rebuilds once into the same file', () => {
  const w = reviewWorld();
  w.run();
  const again = w.run();
  assert.deepEqual([again.ok, again.built], [true, false]);
  assert.equal(w.s.copies.length, 1);
  assert.equal(w.s.patches.length, 0);
  w.s.edited = new Date('2026-12-26T09:00:00Z');
  assert.equal(w.run().built, true, 'the template was edited');
  assert.equal(w.run().built, false);
  const hours = w.ctx.agreementRulesHours_;
  w.ctx.agreementRulesHours_ = () => ({ ...hours(), bride_day: { ...hours().bride_day, out: '15:00' } });
  assert.equal(w.run().built, true, 'an hour changed');
  w.ctx.CONFIG.commit = 'def5678';
  assert.equal(w.run().built, true, 'a deploy');
  assert.equal(w.run().built, false);
  assert.equal(w.s.created.length, 1, 'always the same file');
  assert.equal(w.s.patches.length, 3);
  const p = w.s.patches[0];
  assert.match(p.url, /^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\/pub-1\?uploadType=media$/);
  assert.deepEqual([p.o.method, p.o.contentType, p.o.headers.Authorization, p.o.muteHttpExceptions], ['patch', 'application/pdf', 'Bearer tok', true]);
  assert.equal(w.s.mails.length, 1, 'only the first link');
});

test('a trashed file is restored with its link, and sharing turned off by hand is turned back on, even with nothing to rebuild', () => {
  const w = reviewWorld();
  w.run();
  w.s.trashed = true;
  w.s.sharing = 'PRIVATE';
  const r = w.run();
  assert.deepEqual([r.ok, r.built], [true, false]);
  assert.equal(w.s.trashed, false);
  assert.equal(w.s.sharing, 'ANYONE_WITH_LINK');
  assert.equal(w.s.created.length, 1, 'no new file, no new link');
});

test('only a definite 404 makes a new file (and tells the owner the new link); any other Drive error fails without one', () => {
  const w = reviewWorld();
  w.run();
  w.s.getCode = 500;
  const failed = w.run(true);
  assert.equal(failed.ok, false);
  assert.equal(w.s.created.length, 1, 'a passing error never changes the link');
  w.s.getCode = 404;
  const r = w.run();
  assert.deepEqual([r.ok, r.created, r.link], [true, true, 'https://drive.google.com/file/d/pub-2/view']);
  assert.equal(w.props.get('agreement:review:fileId'), 'pub-2');
  assert.match(w.s.mails.find((m) => /מחדש/.test(m)), /נוצר מחדש עם קישור חדש\. יש לעדכן את הקישור באתר: https:\/\/drive\.google\.com\/file\/d\/pub-2\/view/);
});

test('a failure is retried 6 hours later, the owner hears once when it starts and once when it works again', () => {
  const w = reviewWorld();
  w.s.getCode = 200;
  w.run();
  w.s.edited = new Date('2026-12-27T09:00:00Z');
  w.s.patchCode = 500;
  const before = w.props.get('agreement:review:fp');
  assert.equal(w.run().ok, false);
  assert.equal(w.props.get('agreement:review:fp'), before, 'no fingerprint stored: the next run retries');
  assert.equal(w.run().ok, false);
  const failMails = w.s.mails.filter((m) => /לא עודכן/.test(m));
  assert.equal(failMails.length, 1, 'once, not on every failure');
  assert.match(failMails[0], /upload 500.*העדכון האחרון שהצליח: 20\d\d-/);
  assert.equal(w.s.events.filter((e) => e.ok === false).length, 2);
  const failRec = JSON.parse(w.ctx.logRecord_('agreement.review_copy', w.s.events.filter((e) => e.ok === false)[0]));
  assert.deepEqual([failRec.ok, failRec.why], [false, 'upload 500']);
  assert.match(failRec.goodAt, /^20\d\d-/, 'the last good build is in the log');
  w.s.patchCode = 200;
  const ok = w.run();
  assert.deepEqual([ok.ok, ok.built], [true, true], 'retried and built');
  assert.equal(w.s.mails.filter((m) => /מתעדכן שוב/.test(m)).length, 1);
  w.run();
  assert.equal(w.s.mails.filter((m) => /מתעדכן שוב/.test(m)).length, 1);
});

test('the first failure ever is alerted too, and a broken template never reaches the public file', () => {
  const w = reviewWorld();
  const hours = w.ctx.agreementRulesHours_;
  w.ctx.agreementRulesHours_ = () => { const h = hours(); delete h.bride_friday; return h; };
  const r = w.run();
  assert.equal(r.ok, false);
  assert.match(r.why, /hours:bride_friday/);
  assert.equal(w.s.created.length, 0);
  assert.equal(w.s.mails.length, 1);
});

test('agreementReviewCopyNow: only the owner, and it rebuilds even when nothing changed', () => {
  const w = reviewWorld();
  w.run();
  w.s.user = 'someone@example.com';
  assert.throws(() => w.ctx.agreementReviewCopyNow(), /signed in as owner@example\.com/);
  assert.equal(w.s.copies.length, 1);
  w.s.user = 'owner@example.com';
  const r = w.ctx.agreementReviewCopyNow();
  assert.deepEqual([r.ok, r.built, r.link], [true, true, 'https://drive.google.com/file/d/pub-1/view']);
  assert.equal(w.s.copies.length, 2);
});

test('the review copy runs in the 6-hourly agreement slot, even when the reconcile throws, and never breaks it', () => {
  const w = reviewWorld();
  w.ctx.signwellConfigured_ = () => true;
  let reviews = 0;
  w.ctx.agreementReconcile_ = () => { throw new Error('signwell down'); };
  w.ctx.agreementReviewCopy_ = () => { reviews++; throw new Error('should be caught'); };
  assert.equal(w.ctx.agreementReconcileDue_(Date.now()), null);
  assert.equal(reviews, 1);
  assert.equal(w.ctx.agreementReconcileDue_(Date.now() + 1000), null, 'not due again');
  assert.equal(reviews, 1);
});

test('a real agreement goes through the same fill: Shorashim signs, the real check, the booking\'s draft name', () => {
  const w = reviewWorld();
  w.ctx.fmt_ = () => '2026-12-25';
  const d = { name: 'כלה', phone: '0501234567', email: 'b@example.com', approved: '2026-12-11', wedding: '2027-04-13', price: 2650, extras: '', line: 'bride_night_day', times: { in: '17:30', out: '16:00' }, fix: {}, ref: '1042',
    hours: w.ctx.agreementRulesHours_(), stay: { entry: { date: '2027-04-12', time: '17:30' }, exit: { date: '2027-04-13', time: '16:00' }, ext: null } };
  // the stand-in template has no SignWell styling, so the signature tag is the only {{…}}: the real check passes
  w.ctx.agreementPdf_(d);
  assert.deepEqual(w.s.copies, ['הסכם 1042 (טיוטה)']);
  assert.equal(w.s.signed, 1);
  assert.equal(w.s.banner, null, 'no review notice');
  const text = w.s.texts[0];
  assert.equal((text.match(/☒/g) || []).length, 1);
  assert.match(text, /\{\{signature:1:y\}\}/, 'the bride signs at SignWell');
});

test('the agreement\'s slot rides on the daily gtCheck trigger, before its early return, and nowhere else', () => {
  const read = (f) => fs.readFileSync(path.join(here, 'src', f), 'utf8');
  const body = (src, fn) => src.slice(src.indexOf('function ' + fn + '('), src.indexOf('\n}\n', src.indexOf('function ' + fn + '(')));
  assert.doesNotMatch(body(read('Code.js'), 'onSnapshotTimer'), /agreementReconcileDue_/);
  assert.doesNotMatch(body(read('Prices.js'), 'onPricesBackstop'), /agreementReconcileDue_/);
  const daily = body(read('GtCheck.js'), 'gtCheck');
  assert.ok(daily.indexOf('agreementReconcileDue_()') > 0);
  assert.ok(daily.indexOf('agreementReconcileDue_()') < daily.indexOf('gtCheckConfigured_()'), 'before the check\'s early return');
  // a throwing agreement step never stops the check
  const ctx = load();
  vm.runInContext(read('GtCheck.js'), ctx);
  let ran = 0;
  ctx.agreementReconcileDue_ = () => { throw new Error('boom'); };
  ctx.gtCheckConfigured_ = () => true;
  ctx.gtCheckRun_ = () => { ran++; };
  ctx.gtCheck();
  assert.equal(ran, 1);
});
