// Payments (P6, docs/private/p6-payments-plan.md; Payments.js and the readers it changed), run in
// Node with stand-ins for the Google services: an in-memory admin sheet whose cells keep what was
// written (a leading ' makes a cell text, as in Sheets) and read back as Sheets displays them, a
// bookings calendar, and a script lock that fails if it is taken twice or held during a calendar
// read. The staging suite (tests/e2e/booking.spec.ts, scenario P) checks the real sheet and calendar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const clone = (x) => JSON.parse(JSON.stringify(x));
const plain = (x) => JSON.parse(JSON.stringify(x));
const TODAY = '2027-01-01';

function memoryProps() {
  const m = new Map();
  return {
    getProperty: (k) => (m.has(k) ? m.get(k) : null),
    setProperty: (k, v) => m.set(k, String(v)),
    deleteProperty: (k) => m.delete(k),
    getProperties: () => Object.fromEntries(m),
    getKeys: () => [...m.keys()],
    map: m,
  };
}

/** A sheet in memory: `rows` holds what was written (row 1 is the header). */
function fakeSheet(name, rows = [], o = {}) {
  const s = {
    rows,
    maxCols: o.maxCols ?? 26,
    protections: [],
    deleted: [],
    getName: () => name,
    getLastRow: () => { if (o.failRead) throw new Error('Service Spreadsheets timed out'); return s.rows.length; },
    getMaxRows: () => 1000,
    getMaxColumns: () => s.maxCols,
    insertColumnsAfter: (after, n) => { s.maxCols += n; },
    appendRow: (r) => { if (o.failAppend) throw new Error('Service Spreadsheets failed'); s.rows.push([...r]); },
    deleteRow: (n) => { s.deleted.push(n); s.rows.splice(n - 1, 1); },
    setRightToLeft: () => s,
    setFrozenRows: () => s,
    protect: () => {
      const p = { description: '', setDescription: (d) => { p.description = d; return p; }, removeEditors: () => p, getEditors: () => [], canDomainEdit: () => false, setDomainEdit: () => p };
      s.protections.push(p);
      return p;
    },
    getRange: (row, col, nr = 1, nc = 1) => {
      if (o.failRead) throw new Error('Service Spreadsheets timed out');
      if (col + nc - 1 > s.maxCols) throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
      const r = {
        getDisplayValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
          const v = (s.rows[row - 1 + i] || [])[col - 1 + j];
          return v === undefined || v === null ? '' : String(v).replace(/^'/, '');
        })),
        setValues: (values) => { values.forEach((line, i) => line.forEach((v, j) => { (s.rows[row - 1 + i] = s.rows[row - 1 + i] || [])[col - 1 + j] = v; })); return r; },
        setValue: (v) => { (s.rows[row - 1] = s.rows[row - 1] || [])[col - 1] = v; return r; },
        setFontWeight: () => r,
        setBackground: () => r,
      };
      return r;
    },
  };
  return s;
}

/** A booking event: a website booking by default. */
function booking(id, o = {}) {
  const req = { stayType: 'couple', checkIn: '2027-02-10', checkOut: '2027-02-12', start: '2027-02-10', end: '2027-02-12', nights: 2, adults: 2, name: 'דנה כהן', phone: '0501234567', email: 'dana@example.com', estimate: 2100, ref: o.ref ?? '1001', ...(o.req || {}) };
  const shared = o.shared ?? { source: 'website', createdAt: '2026-12-01T10:00:00Z' };
  const priv = { request: JSON.stringify(req), ref: req.ref, ...(o.pricing ? { pricing: JSON.stringify(o.pricing) } : {}) };
  return { id: 'e-' + id, iCalUID: id, status: 'confirmed', summary: 'שורשים · ' + req.name, created: '2026-12-01T10:00:00Z', start: { date: o.start ?? req.start }, end: { date: o.end ?? req.end }, extendedProperties: { shared, private: priv } };
}

/** A ביטולים line (19 columns, as P6 writes it; `cols` 16 for an older one). */
function cancelLine(o = {}) {
  const line = ["'10.12.2026 09:00", "'" + (o.ref ?? '1009'), "'" + (o.name ?? 'רון בוטל'), "'050", "'", 'חופשה זוגית', '01.03.2027', '03.03.2027', 2, "'₪2,000 (מוסכם)", "'01.12.2026", 'האורח', "'" + (o.feeText ?? '50% · ₪1,000'), "'", 'אין מייל', "'" + (o.id ?? 'gone1')];
  if ((o.cols ?? 19) > 16) line.push("'" + (o.price ?? '2000'), "'" + (o.fee ?? '1000'), "'" + (o.paidAtCancel ?? '0'));
  return line;
}

const HEADER = ['מזהה', 'מספר', 'אירוע', 'תאריך', 'סכום ₪', 'סוג', 'אמצעי', 'מבטל את', 'נרשם', 'נרשם על ידי'];

function harness({ events = [], cancelled = [], ledger = null, failRead = false, failAppend = false, cancelCols = 26 } = {}) {
  const props = memoryProps();
  const lock = { held: false, takes: 0, flushedWhileHeld: 0 };
  const cacheMap = new Map();
  const tabs = new Map();
  const cancelHeader = ['בוטלה', 'מספר', 'שם', 'טלפון', 'אימייל', 'סוג אירוח', 'הגעה', 'עזיבה', 'לילות', 'מחיר (באתר: הערכה)', 'אושרה', 'ביוזמת', 'דמי ביטול לפי התנאים', 'סיבה', 'מייל ביטול לאורח', 'מזהה'];
  tabs.set('ביטולים', fakeSheet('ביטולים', [cancelHeader, ...cancelled], { maxCols: cancelCols }));
  if (ledger) tabs.set('תשלומים', fakeSheet('תשלומים', [HEADER, ...ledger], { failRead, failAppend }));
  const seen = { history: [], logs: [], calendarReads: [], inserted: [], flushes: 0 };
  const ss = {
    getSheetByName: (n) => tabs.get(n) ?? null,
    insertSheet: (n) => { seen.inserted.push(n); const s = fakeSheet(n, [], { failRead, failAppend }); tabs.set(n, s); return s; },
  };
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { adminSheetId: 'sheet', testHooks: true },
    PropertiesService: { getScriptProperties: () => props },
    SpreadsheetApp: { openById: () => ss, flush: () => { seen.flushes++; if (lock.held) lock.flushedWhileHeld++; } },
    CacheService: { getScriptCache: () => ({ get: (k) => cacheMap.get(k) ?? null, put: (k, v) => cacheMap.set(k, v), remove: (k) => cacheMap.delete(k) }) },
    LockService: {
      getScriptLock: () => ({
        waitLock() { if (lock.held) throw new Error('the script lock taken twice'); lock.held = true; lock.takes++; },
        releaseLock() { lock.held = false; },
      }),
      getUserLock: () => ({ waitLock() {}, releaseLock() {} }),
    },
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'GuestMail.js', 'Summary.js', 'Bookings.js', 'History.js', 'Payments.js', 'Editing.js', 'Reminders.js', 'SignWell.js', 'Agreement.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  const cal = new Map(events.map((e) => [e.iCalUID, clone(e)]));
  ctx.today_ = () => TODAY;
  // "Now" is TODAY at 10:00; any other moment is formatted as it is.
  ctx.fmt_ = (d, pattern) => {
    if (Math.abs(d.getTime() - Date.now()) > 60000) return pattern === 'yyyy-MM-dd' ? d.toISOString().slice(0, 10) : d.toISOString();
    return pattern.indexOf('T') >= 0 ? TODAY + 'T10:00' : pattern === 'yyyy-MM-dd' ? TODAY : pattern === 'yyyy-MM-dd HH:mm' ? TODAY + ' 10:00' : '01.01.2027 10:00';
  };
  ctx.findBookingByRef_ = (ref) => {
    seen.calendarReads.push(lock.held);
    const e = [...cal.values()].find((x) => x.extendedProperties?.private?.ref === ref);
    return e ? clone(e) : null;
  };
  ctx.findBooking_ = (id) => {
    seen.calendarReads.push(lock.held);
    const e = cal.get(id);
    return e ? clone(e) : null;
  };
  ctx.listEvents_ = (keys) => {
    seen.calendarReads.push(lock.held);
    return { bookings: keys.includes('bookings') ? [...cal.values()].map(clone) : [], requests: [], channels: [] };
  };
  ctx.historyAdd_ = (ref, id, action, field, oldValue, newValue) => seen.history.push({ ref, id, action, field: field || '', old: oldValue ?? '', new: newValue ?? '', locked: lock.held });
  ctx.logEvent_ = (type, fields) => seen.logs.push({ type, fields });
  ctx.setHistoryActor_(ctx.consoleActor_('שרי'));
  const ledgerRows = () => (tabs.get('תשלומים') ? tabs.get('תשלומים').rows.slice(1) : []);
  return { ctx, cal, seen, lock, props, tabs, ledgerRows, cacheMap };
}

let n = 0;
const rid = () => 'req-' + String(++n).padStart(6, '0');
const add = (h, id, o = {}) => plain(h.ctx.addPayment_(id, { kind: 'payment', amount: 500, date: TODAY, requestId: o.requestId ?? rid(), ...o }));
const row = (id, eventId, kind, amount, extra = {}) => ["'" + id, "'1001", "'" + eventId, "'2026-12-20", "'" + amount, "'" + kind, "'cash", "'" + (extra.voids ?? ''), "'2026-12-20 10:00", "'מסוף · שרי"];

test('a deposit, then the rest: balance 0 and paid in full; one row each, all text, no guest data; history rows with the status change', () => {
  const h = harness({ events: [booking('b1', { pricing: { base: 2000, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 2000, agreed: true } })] });
  const first = add(h, 'b1', { amount: 500, requestId: 'dep-000001' });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual([first.money.paid, first.money.balance, first.money.status], [500, 1500, 'שולמה מקדמה']);
  assert.deepEqual(h.seen.inserted, ['תשלומים'], 'the tab is made on the first write');
  assert.equal(h.tabs.get('תשלומים').protections[0].description.includes('יומן תשלומים'), true, 'and protected');
  // An older console page still sends a method: it is ignored (methods are out of scope, 16.12.2026).
  const rest = add(h, 'b1', { amount: 1500, method: 'bit', requestId: 'dep-000002' });
  assert.deepEqual([rest.money.paid, rest.money.balance, rest.money.status, rest.money.tone], [2000, 0, 'שולמה במלואה', 'ok']);
  const rows = h.ledgerRows();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], ["'dep-000001", "'1001", "'b1", "'2027-01-01", "'500", "'payment", '', '', "'2027-01-01 10:00", "'מסוף · שרי"], 'the method column stays, empty');
  assert.equal(rows[1][6], '', 'an older page’s method is not stored');
  for (const cell of rows.flat()) assert.ok(cell === '' || /^'/.test(cell), `every cell is text: ${cell}`);
  assert.doesNotMatch(JSON.stringify(rows), /דנה|0501234567|dana@/, 'no guest name, phone or email in the ledger');
  assert.deepEqual(h.seen.history.map((x) => [x.action, x.field, x.old, x.new, x.locked]), [
    ['תשלום נרשם · ₪500', 'תשלום', 'ממתינה לתשלום', 'שולמה מקדמה', false],
    ['תשלום נרשם · ₪1,500', 'תשלום', 'שולמה מקדמה', 'שולמה במלואה', false],
  ]);
  assert.deepEqual(rest.payments.map((p) => [p.id, p.amount, p.kind, p.by, p.voided, 'method' in p]), [['dep-000001', 500, 'payment', 'מסוף · שרי', false, false], ['dep-000002', 1500, 'payment', 'מסוף · שרי', false, false]]);
});

test('the lock: taken once per write, never during a calendar read, the row flushed before it is released', () => {
  const h = harness({ events: [booking('b1')], ledger: [] });
  add(h, 'b1');
  assert.equal(h.lock.takes, 1);
  assert.equal(h.lock.held, false);
  assert.equal(h.lock.flushedWhileHeld, 1, 'SpreadsheetApp.flush() under the lock');
  assert.ok(h.seen.calendarReads.length > 0 && h.seen.calendarReads.every((locked) => !locked), 'the booking is read before the lock');
  const v = plain(h.ctx.voidPayment_('b1', { paymentId: h.ledgerRows()[0][0].slice(1), requestId: rid() }));
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(h.lock.takes, 2);
  assert.equal(h.lock.flushedWhileHeld, 2);
  assert.ok(h.seen.calendarReads.every((locked) => !locked));
});

test('the same requestId: the same payment is a duplicate (no row, no history); anything else is id_reused', () => {
  const h = harness({ events: [booking('b1'), booking('b2', { ref: '1002' })], ledger: [] });
  const one = add(h, 'b1', { requestId: 'same-00001' });
  assert.equal(one.ok, true);
  const again = add(h, 'b1', { requestId: 'same-00001' });
  assert.deepEqual([again.ok, again.duplicate, again.money.paid], [true, true, 500]);
  assert.equal(h.ledgerRows().length, 1, 'one row');
  assert.equal(h.seen.history.length, 1, 'history only on the fresh append');
  assert.equal(add(h, 'b1', { requestId: 'same-00001', method: 'cash' }).duplicate, true, 'a method (ignored) makes no difference');
  for (const change of [{ amount: 600 }, { date: '2026-12-31' }, { kind: 'refund' }]) {
    assert.equal(add(h, 'b1', { requestId: 'same-00001', ...change }).error, 'id_reused', JSON.stringify(change));
  }
  assert.equal(add(h, 'b2', { requestId: 'same-00001' }).error, 'id_reused', 'another booking');
  assert.equal(h.ledgerRows().length, 1);
});

test('a row recorded with a method (before methods were dropped), retried by its requestId without one, is a duplicate', () => {
  // row() writes 'cash' in the method column, as rows from before 16.12.2026 hold it.
  const h = harness({ events: [booking('b1')], ledger: [row('old-0000001', 'b1', 'payment', 500)] });
  assert.equal(h.ledgerRows()[0][6], "'cash");
  const again = add(h, 'b1', { requestId: 'old-0000001', amount: 500, date: '2026-12-20' });
  assert.deepEqual([again.ok, again.duplicate, again.money.paid], [true, true, 500]);
  assert.equal(h.ledgerRows().length, 1, 'no second row');
  assert.equal(h.seen.history.length, 0);
});

test('the same requestId twice through the console: one row (consoleOnce_ and then the ledger, once the cache has expired)', () => {
  const h = harness({ events: [booking('b1')], ledger: [] });
  const body = { op: 'addPayment', id: 'b1', actorName: 'שרי', args: { kind: 'payment', amount: 700, date: TODAY, requestId: 'cons-00001' } };
  assert.equal(h.ctx.consoleCall_(body).ok, true);
  assert.equal(h.ctx.consoleCall_(body).ok, true);
  assert.equal(h.ledgerRows().length, 1);
  h.cacheMap.clear();
  const late = plain(h.ctx.consoleCall_(body));
  assert.deepEqual([late.ok, late.duplicate], [true, true]);
  assert.equal(h.ledgerRows().length, 1);
});

test('a missing or malformed requestId is bad_request, for both ops; invalid fields are named', () => {
  const h = harness({ events: [booking('b1')], ledger: [] });
  for (const requestId of [undefined, '', 'short', 'has space 123', 'x'.repeat(65)]) {
    assert.equal(h.ctx.consoleCall_({ op: 'addPayment', id: 'b1', args: { kind: 'payment', amount: 5, date: TODAY, requestId } }).error, 'bad_request');
    assert.equal(h.ctx.consoleCall_({ op: 'voidPayment', id: 'b1', args: { paymentId: 'abcdefgh', requestId } }).error, 'bad_request');
  }
  assert.deepEqual(add(h, 'b1', { amount: 0, method: 'cheque', date: '2027-01-02' }), { ok: false, error: 'invalid', fields: { amount: 'invalid', date: 'future' } });
  assert.equal(h.ledgerRows().length, 0);
  assert.equal(h.lock.takes, 0, 'refused before the lock');
});

test('a refund beyond what was paid is too_much; a refund within it lowers the paid total', () => {
  const h = harness({ events: [booking('b1')], ledger: [] });
  add(h, 'b1', { amount: 500 });
  assert.deepEqual(add(h, 'b1', { kind: 'refund', amount: 600 }), { ok: false, error: 'too_much', paid: 500 });
  const r = add(h, 'b1', { kind: 'refund', amount: 200 });
  assert.deepEqual([r.ok, r.money.paid], [true, 300]);
  assert.equal(h.seen.history.at(-1).action, 'החזר נרשם · ₪200');
});

test('requests, closings, holds and events made by hand in Google Calendar are not_a_booking', () => {
  const h = harness({
    events: [
      booking('blk', { shared: { source: 'console', kind: 'block', reason: 'שיפוץ' } }),
      booking('hld', { shared: { source: 'console', kind: 'hold' } }),
      { id: 'e-hand', iCalUID: 'hand', summary: 'משפחת לוי', start: { date: '2027-02-01' }, end: { date: '2027-02-03' } },
      booking('ph', { shared: { source: 'console', kind: 'phone', createdAt: '2026-12-01T10:00:00Z' } }),
    ],
    ledger: [],
  });
  for (const id of ['blk', 'hld', 'hand', 'a-request-id', '']) assert.equal(add(h, id).error, 'not_a_booking', id);
  assert.equal(add(h, 'ph').ok, true, 'a phone (manual) booking takes payments');
  assert.equal(h.ledgerRows().length, 1);
});

test('a date more than a year before the booking was made is refused (a typo in the year)', () => {
  const h = harness({ events: [booking('b1')], ledger: [] });
  assert.deepEqual(add(h, 'b1', { date: '2025-11-30' }), { ok: false, error: 'invalid', fields: { date: 'too_early' } });
  assert.equal(add(h, 'b1', { date: '2025-12-01' }).ok, true);
});

test('a cancelled booking takes a refund through its ביטולים line; its card shows the facts (fee, paid, credit), no label', () => {
  const h = harness({ cancelled: [cancelLine({ id: 'gone1', fee: '1000', paidAtCancel: '1500' })], ledger: [row('p-0000001', 'gone1', 'payment', 1500)] });
  const card = h.ctx.getBooking_('1009').booking;
  assert.deepEqual(plain([card.kind, card.payable, card.cancelMoney]), ['cancelled', true, { fee: 1000, paid: 1500, credit: 500 }], 'cancelled in the 50% band, opened later');
  const r = add(h, 'gone1', { kind: 'refund', amount: 500, date: '2020-01-01' });
  assert.equal(r.ok, true, 'no creation-date check for a cancelled booking');
  assert.deepEqual(r.cancelMoney, { fee: 1000, paid: 1000, credit: 0 });
  assert.deepEqual(h.seen.history.map((x) => [x.ref, x.id, x.action, x.old, x.new]), [['1009', 'gone1', 'החזר נרשם · ₪500', 'שולם ₪1,500', 'שולם ₪1,000']], 'what is paid, not a label');
  assert.equal(add(h, 'gone1', { kind: 'refund', amount: 1001 }).error, 'too_much');
});

test('voidPayment: back to the deposit; a retry with the same requestId is a duplicate, even after the cache; reused, void of a void, already voided', () => {
  const price = { base: 2000, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 2000, agreed: true };
  const h = harness({ events: [booking('b1', { pricing: price }), booking('b2', { ref: '1002' })], ledger: [] });
  add(h, 'b1', { amount: 500, requestId: 'pay-000001' });
  add(h, 'b1', { amount: 1500, requestId: 'pay-000002' });
  const v = plain(h.ctx.voidPayment_('b1', { paymentId: 'pay-000002', requestId: 'void-00001' }));
  assert.deepEqual([v.ok, v.money.paid, v.money.status], [true, 500, 'שולמה מקדמה']);
  const voidRow = h.ledgerRows().at(-1);
  assert.deepEqual(voidRow.slice(0, 8), ["'void-00001", "'1001", "'b1", "'2027-01-01", "'1500", "'void", '', "'pay-000002"], 'the amount copied, dated today, no method');
  assert.deepEqual(h.seen.history.at(-1), { ref: '1001', id: 'b1', action: 'רישום תשלום בוטל', field: 'תשלום', old: 'שולמה במלואה', new: 'שולמה מקדמה', locked: false });
  assert.deepEqual(v.payments.map((p) => [p.id, p.voided]), [['pay-000001', false], ['pay-000002', true], ['void-00001', false]]);
  const again = plain(h.ctx.voidPayment_('b1', { paymentId: 'pay-000002', requestId: 'void-00001' }));
  assert.deepEqual([again.ok, again.duplicate], [true, true], 'a void retried after the cache expired');
  assert.equal(h.ctx.voidPayment_('b1', { paymentId: 'pay-000001', requestId: 'void-00001' }).error, 'id_reused');
  assert.equal(h.ctx.voidPayment_('b1', { paymentId: 'pay-000001', requestId: 'pay-000002' }).error, 'id_reused', 'a payment id is not a void id');
  assert.deepEqual(plain(h.ctx.voidPayment_('b1', { paymentId: 'void-00001', requestId: rid() })), { ok: false, error: 'invalid', fields: { paymentId: 'is_void' } }, 'a void cannot be voided');
  assert.equal(h.ctx.voidPayment_('b1', { paymentId: 'pay-000002', requestId: rid() }).error, 'already_voided');
  assert.deepEqual(plain(h.ctx.voidPayment_('b2', { paymentId: 'pay-000001', requestId: rid() })), { ok: false, error: 'invalid', fields: { paymentId: 'not_found' } }, 'another booking’s row');
  assert.equal(h.ledgerRows().length, 3, 'nothing more was written');
});

test('voiding a payment that would take the paid total below 0 is too_much; a refund may be voided', () => {
  const h = harness({ events: [booking('b1')], ledger: [] });
  add(h, 'b1', { amount: 500, requestId: 'pay-000011' });
  add(h, 'b1', { kind: 'refund', amount: 500, requestId: 'ref-000011' });
  assert.equal(plain(h.ctx.voidPayment_('b1', { paymentId: 'pay-000011', requestId: rid() })).error, 'too_much');
  const v = plain(h.ctx.voidPayment_('b1', { paymentId: 'ref-000011', requestId: rid() }));
  assert.deepEqual([v.ok, v.money.paid], [true, 500]);
});

test('a saved row always answers ok, even when the work after it fails', () => {
  const h = harness({ events: [booking('b1')], ledger: [] });
  h.ctx.historyAdd_ = () => { throw new Error('boom'); };
  assert.deepEqual(add(h, 'b1'), { ok: true });
  assert.equal(h.ledgerRows().length, 1);
  assert.equal(h.lock.held, false);
});

test('a failed append writes nothing and releases the lock (the console treats it as uncertain)', () => {
  const h = harness({ events: [booking('b1')], ledger: [], failAppend: true });
  assert.throws(() => h.ctx.addPayment_('b1', { kind: 'payment', amount: 5, date: TODAY, requestId: rid() }), /Spreadsheets/);
  assert.equal(h.lock.held, false);
  assert.equal(h.seen.history.length, 0);
});

test('the card: the price lines, the payments and the money; a request or a hand-made event has none; a failed read says so', () => {
  const pricing = { base: 2000, addedNights: 0, extras: [], discountPct: 10, manualPrice: null, final: 1800, agreed: true };
  const h = harness({ events: [booking('b1', { pricing }), { id: 'e-hand', iCalUID: 'hand', summary: 'ידני', start: { date: '2027-02-01' }, end: { date: '2027-02-03' }, extendedProperties: { private: { ref: '1500' } } }], ledger: [row('pay-000021', 'b1', 'payment', 500), row('pay-000022', 'other', 'payment', 900)] });
  const card = plain(h.ctx.getBooking_('', 'b1').booking);
  assert.deepEqual(card.priceLines.rows.map((r) => [r.label, r.amount]), [['מחיר מקורי', 2000], ['הנחה 10%', 200], ['מחיר סופי', 1800]]);
  assert.deepEqual([card.money.paid, card.money.balance, card.money.status], [500, 1300, 'שולמה מקדמה']);
  assert.deepEqual(card.payments.map((p) => p.id), ['pay-000021'], 'only this booking’s rows, by its event id');
  assert.equal(card.status, 'מאושרת');
  const hand = plain(h.ctx.getBooking_('', 'hand').booking);
  assert.deepEqual([hand.payable, hand.money, hand.payments], [false, undefined, undefined]);
  const broken = harness({ events: [booking('b1', { pricing })], ledger: [], failRead: true });
  const b = plain(broken.ctx.getBooking_('', 'b1').booking);
  assert.deepEqual([b.paymentsError, b.money, b.payments], [true, undefined, undefined], 'no label, balance or form');
  assert.equal(b.priceLines.rows.length, 3, 'the price is still shown');
});

test('a booking renumbered after a payment keeps its rows (found by its event id)', () => {
  const h = harness({ events: [booking('b1', { ref: 'SH-OLD12' })], ledger: [] });
  add(h, 'b1', { amount: 400 });
  const ev = h.cal.get('b1');
  ev.extendedProperties.private.ref = '1050';
  ev.extendedProperties.private.refAlias = 'SH-OLD12';
  const card = plain(h.ctx.getBooking_('1050').booking);
  assert.equal(card.money.paid, 400);
});

test('the lists: each booking’s status and payment label from one read of the ledger; closings and hand-made events get none; a failed read says so', () => {
  const events = [
    booking('b1', { start: '2027-02-10', end: '2027-02-12' }),
    booking('b2', { ref: '1002', start: '2026-12-29', end: '2027-01-01' }),
    booking('b3', { ref: '1003', start: '2026-12-29', end: '2026-12-31' }),
    booking('blk', { shared: { source: 'console', kind: 'block', reason: 'שיפוץ' } }),
  ];
  const h = harness({ events, ledger: [row('pay-000031', 'b1', 'payment', 700)] });
  h.ctx.pendingSummaries_ = () => ({});
  let reads = 0;
  const real = h.ctx.readPayments_;
  h.ctx.readPayments_ = () => { reads++; return real(); };
  const d = plain(h.ctx.adminData_());
  assert.equal(reads, 1, 'one read of the tab for the whole list');
  const by = Object.fromEntries(d.bookings.map((b) => [b.id, b]));
  assert.deepEqual([by.b1.status, by.b1.paid, by.b1.payment.label, by.b1.payment.tone], ['מאושרת', 700, 'שולמה מקדמה', 'ota']);
  assert.deepEqual([by.b2.status, by.b2.payment.label], ['מאושרת', 'ממתינה לתשלום'], 'checkout day: still מאושרת');
  assert.equal(by.b3.status, 'הסתיימה', 'the day after checkout');
  assert.deepEqual([by.blk.payable, by.blk.payment], [false, null]);
  assert.equal(d.paymentsError, false);
  const off = plain(h.ctx.adminData_({ payments: false }));
  assert.equal(reads, 1, 'the sheet mirror does not read the ledger');
  assert.equal(off.bookings[0].payment, null);
  const broken = harness({ events, ledger: [], failRead: true });
  broken.ctx.pendingSummaries_ = () => ({});
  const bd = plain(broken.ctx.adminData_());
  assert.equal(bd.paymentsError, true);
  assert.ok(bd.bookings.every((b) => b.payment === null && b.paid === null));
});

test('search results carry both labels for an active booking; a cancelled booking has no payment label; a failed read leaves them out and says so', () => {
  const events = [booking('b1', { req: { name: 'מרים כהן' } })];
  const h = harness({ events, cancelled: [cancelLine({ name: 'מרים בוטלה', id: 'gone1', fee: '1000', paidAtCancel: '400' })], ledger: [row('pay-000041', 'b1', 'payment', 2100), row('pay-000042', 'gone1', 'payment', 400)] });
  const res = plain(h.ctx.searchBookings_('מרים'));
  const by = Object.fromEntries(res.results.map((x) => [x.id, x]));
  assert.deepEqual([by.b1.status, by.b1.payment.label], ['מאושרת', 'שולמה במלואה']);
  assert.deepEqual([by.gone1.status, by.gone1.payment], ['בוטלה', null], 'nothing marks a fee as owed');
  assert.equal(res.paymentsError, false);
  const broken = harness({ events, ledger: [], failRead: true });
  const bres = plain(broken.ctx.searchBookings_('מרים'));
  assert.equal(bres.paymentsError, true);
  assert.equal(bres.results[0].payment, undefined);
});

test('the booking status ends the day after checkout', () => {
  const h = harness();
  assert.equal(h.ctx.bookingStatus_('booking', '2027-01-01', '2027-01-01'), 'מאושרת', 'checkout day');
  assert.equal(h.ctx.bookingStatus_('booking', '2026-12-31', '2027-01-01'), 'הסתיימה', 'the day after');
});

test('older ביטולים lines: the fee parsed from its text per band; unknown → none; facts only', () => {
  const h = harness();
  const fee = (feeText) => h.ctx.cancelFeeOf_({ feeText, feeAmount: '' });
  assert.equal(fee('ללא (ביטול שלנו) · ₪0'), 0);
  assert.equal(fee('ללא (ביטול שלנו)'), 0, 'our cancellation without a price: still 0');
  assert.equal(fee('ללא חיוב'), 0);
  assert.equal(fee('50% · ₪1,050'), 1050);
  assert.equal(h.ctx.FEE_BAND_LABELS.quarter, '25%', 'the 25% band of 17.12.2026 has its label');
  assert.equal(fee(h.ctx.FEE_BAND_LABELS.quarter + ' · ₪500'), 500, 'the 25% band');
  assert.equal(fee('100% · ₪2,100'), 2100);
  assert.equal(fee('לפי החוק: 5% או 100 ₪, הנמוך · ₪100'), 100, 'the statutory band');
  assert.equal(fee('לפי החוק: 5% או 100 ₪, הנמוך'), null, 'no price, no amount');
  assert.equal(fee('50%'), null);
  assert.equal(h.ctx.cancelFeeOf_({ feeText: '50% · ₪1,050', feeAmount: '900' }), 900, 'the number column wins');
  const old = harness({ cancelled: [cancelLine({ id: 'old1', cols: 16, feeText: '100% · ₪2,100' })], ledger: [], cancelCols: 16 });
  const card = plain(old.ctx.getBooking_('1009').booking);
  assert.deepEqual(card.cancelMoney, { fee: 2100, paid: 0, credit: 0 }, 'fee and paid only');
  const unknown = harness({ cancelled: [cancelLine({ id: 'old2', cols: 16, feeText: '50%' })], ledger: [row('pay-000051', 'old2', 'payment', 300)] });
  const u = plain(unknown.ctx.getBooking_('1009').booking);
  assert.deepEqual(u.cancelMoney, { fee: null, paid: 300, credit: 0 });
});

test('the ביטולים header gets its new cells on an existing tab (headers only), and a cancellation writes price, fee and paid as digits', () => {
  const h = harness({ events: [booking('b1', { start: '2027-01-05', end: '2027-01-07', pricing: { base: 2000, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 2000, agreed: true } })], cancelled: [cancelLine({ cols: 16, id: 'older' })], ledger: [row('pay-000061', 'b1', 'payment', 800)], cancelCols: 16 });
  h.ctx.calendarRequest_ = () => ({});
  h.ctx.calendarCall_ = () => { h.cal.delete('b1'); return {}; };
  h.ctx.invalidateAvailability_ = () => {};
  h.ctx.refreshSnapshotQuietly_ = () => true;
  h.ctx.scheduleMirrorRefresh_ = () => {};
  const r = plain(h.ctx.cancelBooking_('b1', { by: 'guest', notify: false }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.paid, 800);
  const tab = h.tabs.get('ביטולים');
  assert.deepEqual(tab.rows[0].slice(16), ['מחיר ₪', 'דמי ביטול ₪', 'שולם בעת הביטול']);
  assert.equal(tab.rows[1].length, 16, 'the older line is not touched');
  const line = tab.rows.at(-1);
  assert.deepEqual(line.slice(15), ["'b1", "'2000", "'2000", "'800"], 'under 7 days: 100%');
  assert.equal(h.lock.takes, 1, 'the cancellation’s own lock; the ledger read before it');
  const card = plain(h.ctx.getBooking_('1001').booking);
  assert.deepEqual(card.cancelMoney, { fee: 2000, paid: 800, credit: 0 }, 'less paid than the fee: nothing marked as owed');
});

test('a cancellation whose ledger read fails still goes ahead, with the paid cell blank; free bands write a fee of 0', () => {
  const h = harness({ events: [booking('b1', { start: '2027-03-01', end: '2027-03-03', req: { estimate: 0 } })], ledger: [], failRead: true });
  h.ctx.calendarRequest_ = () => ({});
  h.ctx.calendarCall_ = () => ({});
  h.ctx.invalidateAvailability_ = () => {};
  h.ctx.refreshSnapshotQuietly_ = () => true;
  h.ctx.scheduleMirrorRefresh_ = () => {};
  const r = plain(h.ctx.cancelBooking_('b1', { by: 'us', notify: false }));
  assert.equal(r.ok, true);
  assert.equal(r.paid, null);
  assert.deepEqual(h.tabs.get('ביטולים').rows.at(-1).slice(16), ['', "'0", ''], 'no price; our cancellation is 0; paid unknown');
});

test('a price of 0 (a 100% discount) writes a fee of 0, whatever the band', () => {
  const h = harness({ events: [booking('b1', { start: '2027-01-05', end: '2027-01-07', pricing: { base: 2000, addedNights: 0, extras: [], discountPct: 100, manualPrice: null, final: 0, agreed: true } })], ledger: [] });
  h.ctx.calendarRequest_ = () => ({});
  h.ctx.calendarCall_ = () => { h.cal.delete('b1'); return {}; };
  h.ctx.invalidateAvailability_ = () => {};
  h.ctx.refreshSnapshotQuietly_ = () => true;
  h.ctx.scheduleMirrorRefresh_ = () => {};
  const r = plain(h.ctx.cancelBooking_('b1', { by: 'guest', notify: false }));
  assert.equal(r.fee.band, 'full', 'under 7 days');
  assert.equal(r.fee.fee, 0, 'the answer says a fee of 0, as the line does');
  assert.equal(r.feeText, '100% · ₪0');
  assert.deepEqual([h.ctx.cancelFees_('2027-01-05T15:00', '', '2027-01-01T10:00', 0).guest.fee, h.ctx.cancelFees_('2027-01-05T15:00', '', '2027-01-01T10:00', null).guest.fee], [0, null], 'the list’s fee preview: 0 for a price of 0, none without a price');
  assert.deepEqual(h.tabs.get('ביטולים').rows.at(-1).slice(16), ["'0", "'0", "'0"]);
  const card = plain(h.ctx.getBooking_('1001').booking);
  assert.deepEqual(card.cancelMoney, { fee: 0, paid: 0, credit: 0 });
});

test('testPrunePayments_ removes the suite’s rows by event id (given, and the tag’s cancelled lines), never by ref, and flushes', () => {
  const h = harness({ cancelled: [cancelLine({ name: 'E2E-run1 בוטל', id: 'gone9', ref: '900009' })], ledger: [row('a-0000001', 'keep', 'payment', 1), row('b-0000001', 'ev-test', 'payment', 1), row('c-0000001', 'gone9', 'payment', 1), row('d-0000001', 'keep2', 'payment', 1)] });
  // '1001' is every row's ref here: a ref given must not remove rows by it.
  const r = plain(h.ctx.testPrunePayments_(['ev-test', '1001'], 'E2E-run1'));
  assert.deepEqual(r, { ok: true, removed: 2 });
  assert.deepEqual(h.ledgerRows().map((x) => x[0]), ["'a-0000001", "'d-0000001"]);
  assert.equal(h.lock.flushedWhileHeld, 1);
  assert.equal(h.lock.held, false);
});

test('setup protects the ledger once it exists, and keeps it', () => {
  const h = harness({ ledger: [] });
  const tabs = [...h.tabs.values()];
  const protections = [];
  const sheets = tabs.map((t) => Object.assign(t, { getProtections: () => [], protect: () => { const p = { name: t.getName(), setDescription: (d) => { p.d = d; return p; }, removeEditors: () => p, getEditors: () => [], canDomainEdit: () => false, setUnprotectedRanges: () => p }; protections.push(p); return p; } }));
  const ss = { getSheetByName: (name) => sheets.find((t) => t.getName() === name) ?? null };
  h.ctx.SpreadsheetApp.ProtectionType = { SHEET: 'SHEET' };
  h.ctx.protectAdminTabs_(ss);
  assert.ok(protections.some((p) => p.name === 'תשלומים' && /יומן תשלומים/.test(p.d)));
});
