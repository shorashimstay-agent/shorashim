// Code.js run in Node with stand-ins for the Google services it touches, for the parts that must
// hold without a live backend: what `setup` keeps in the admin sheet, and what a cancellation does
// with its log line when the calendar delete fails. deploy.py uploads only src/, so this file stays
// here. The staging suite (tests/e2e, O13) covers the same feature against real Google services.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Code.js and the rules in one global scope, as Apps Script loads them. */
function load(globals = {}) {
  const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} }, CONFIG: { adminSheetId: 'sheet' }, ...globals });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Timing.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Code.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/EventLog.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Summary.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Mail.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/History.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Payments.js'), 'utf8'), ctx);
  return ctx;
}

/** Anything chainable: every method returns the same object, so builder calls just work. */
function chain(extra = {}) {
  const target = { ...extra };
  const proxy = new Proxy(target, {
    get(t, name) {
      if (name in t) return t[name];
      if (name === 'then') return undefined;
      return () => proxy;
    },
  });
  return proxy;
}

test('setup keeps the logs (cancellations, history) and any tab it does not know; it deletes only the default sheet', () => {
  const tabs = ['בקשות', 'הזמנות', 'ערוצים', 'ביטולים', 'היסטוריה', 'Sheet1', 'תשלומים מגרסה חדשה'].map((name) => chain({ getName: () => name, getMaxRows: () => 100, getProtections: () => [] }));
  const deleted = [];
  const ss = chain({
    getSheetByName: (name) => tabs.find((t) => t.getName() === name) ?? null,
    insertSheet: () => assert.fail('every tab exists already'),
    getSheets: () => tabs,
    deleteSheet: (t) => deleted.push(t.getName()),
  });
  const ctx = load({ SpreadsheetApp: { openById: () => ss, ProtectionType: { SHEET: 'SHEET' } } });
  ctx.prepareAdminSheet_();
  assert.deepEqual(deleted, ['Sheet1']);
});

/**
 * A cancellation whose calendar delete throws. `afterwards` is what a fresh lookup of the event
 * finds: the event (it survived), null (it is gone), or 'throws' (the lookup fails too).
 */
function cancelWithFailedDelete(afterwards) {
  const rows = [];
  const log = chain({
    appendRow: (r) => rows.push([...r]),
    getLastRow: () => rows.length + 1,
    deleteRow: (n) => rows.splice(n - 2, 1),
    getRange: (row, col) => ({ setValue: (v) => (rows[row - 2][col - 1] = v) }),
  });
  const event = {
    id: 'ev1',
    iCalUID: 'uid1',
    summary: 'שורשים · דנה',
    created: '2026-10-01T10:00:00Z',
    start: { date: '2026-12-01' },
    end: { date: '2026-12-03' },
    attendees: [{ email: 'guest@example.com' }],
    extendedProperties: { shared: { source: 'website', request: JSON.stringify({ ref: 'SH-1', name: 'דנה', phone: '0501234567', email: 'guest@example.com', stayType: 'couple', estimate: 1900 }) } },
  };
  const ctx = load({ LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) } });
  let lookups = 0;
  ctx.findBooking_ = () => {
    if (lookups++ === 0) return event;
    if (afterwards === 'throws') throw new Error('calendar unavailable');
    return afterwards;
  };
  ctx.cancellationsLog_ = () => log;
  ctx.calendarRequest_ = () => ({});
  ctx.calendarCall_ = () => {
    throw new Error('Calendar API 503');
  };
  ctx.fmt_ = (d, pattern) => (pattern.includes("'T'") ? '2026-10-14T09:00' : '14.10.2026 09:00');
  ctx.heDate_ = (d) => d;
  ctx.invalidateAvailability_ = () => {};
  ctx.refreshSnapshotQuietly_ = () => true;
  ctx.scheduleMirrorRefresh_ = () => {};
  ctx.waLink_ = () => 'https://wa.me/x';
  let result, error;
  try {
    result = ctx.cancelBooking_('uid1', { by: 'guest', notify: true, reason: '' });
  } catch (err) {
    error = err;
  }
  return { rows, result, error };
}

test('a failed delete removes the log line only when the event is still there', () => {
  const survived = cancelWithFailedDelete({ id: 'ev1' });
  assert.match(String(survived.error), /503/);
  assert.equal(survived.rows.length, 0, 'nothing was cancelled, so nothing is logged');

  const gone = cancelWithFailedDelete(null);
  assert.equal(gone.error, undefined, 'the event is gone: the cancellation stands');
  assert.equal(gone.result.ok, true);
  assert.equal(gone.rows.length, 1);

  const unknown = cancelWithFailedDelete('throws');
  assert.match(String(unknown.error), /503/);
  assert.equal(unknown.rows.length, 1, 'when it cannot be told, the line stays');
  assert.match(unknown.rows[0][0], /לא ודאי/);
});

test('a cancellation needs an explicit email choice and refuses a stay that has started', () => {
  const ctx = load({ LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) } });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.cancelBooking_('x', { by: 'guest' }))), { ok: false, error: 'invalid', fields: { notify: 'required' } });
  assert.equal(ctx.cancelBooking_('x', { by: 'someone', notify: false }).error, 'invalid');

  // Arrival today: cancellable until check-in at 15:00, then refused.
  ctx.findBooking_ = () => ({
    id: 'ev1',
    iCalUID: 'uid1',
    start: { date: '2026-10-14' },
    end: { date: '2026-10-15' },
    extendedProperties: { shared: { source: 'console', kind: 'phone', request: JSON.stringify({ stayType: 'couple', name: 'דנה' }) } },
  });
  ctx.cancellationsLog_ = () => assert.fail('a refused cancellation writes nothing');
  ctx.fmt_ = () => '2026-10-14T15:00';
  assert.equal(ctx.cancelBooking_('uid1', { by: 'guest', notify: false }).error, 'started');
  ctx.fmt_ = () => '2026-10-14T14:59';
  ctx.cancellationsLog_ = () => {
    throw new Error('reached the log');
  };
  assert.throws(() => ctx.cancelBooking_('uid1', { by: 'guest', notify: false }), /reached the log/, 'before check-in it goes ahead');
});

/** checkDates_ with today fixed, the calendars stubbed and an in-memory script cache. */
function checker({ events = [] } = {}) {
  const store = {};
  const ctx = load({
    CacheService: {
      getScriptCache: () => ({
        get: (k) => store[k] ?? null,
        getAll: (keys) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
        put: (k, v) => (store[k] = v),
        remove: (k) => delete store[k],
        removeAll: (keys) => keys.forEach((k) => delete store[k]),
      }),
    },
  });
  ctx.today_ = () => '2026-10-15';
  const asked = [];
  ctx.blockingEvents_ = (from, to, opts) => {
    asked.push([from, to, JSON.stringify(opts)]);
    return events;
  };
  ctx.countLogNoise_ = () => {};
  ctx.logEvent_ = () => {};
  return { ctx, asked, store };
}

test('the live check reads the calendars read-only, and answers for the nights asked and the window around them', () => {
  const { ctx, asked } = checker({ events: [{ allDay: true, start: '2026-11-11', end: '2026-11-13' }, { allDay: true, start: '2027-03-01', end: '2027-03-02' }] });
  const taken = JSON.parse(JSON.stringify(ctx.checkDates_('2026-11-10', '2026-11-12')));
  // busy: the closing's nights and its cleaning; occupied: its nights only.
  assert.deepEqual(taken, { ok: true, free: false, conflicts: ['2026-11-11'], from: '2026-10-15', to: '2026-12-26', blocked: ['2026-11-11', '2026-11-12'], busy: [{ start: '2026-11-11T15:00', end: '2026-11-13T14:00' }], occupied: [{ start: '2026-11-11T15:00', end: '2026-11-13T11:00' }] });
  assert.deepEqual(asked, [['2026-10-15', '2027-10-16', '{}']], 'the whole window, read-only: nothing is expired or deleted');
  assert.equal(ctx.checkDates_('2026-11-13', '2026-11-15').free, true);
});

test('the live check answers for a stay by its footprint, so a bride package fits around another', () => {
  // A prep day on Wednesday 18.11 (08:00-16:00, held from 16:00 the day before, closed to midnight), as a stored booking's footprint.
  const { ctx } = checker({ events: [{ allDay: false, start: '2026-11-18T08:00', end: '2026-11-18T16:00', closed: [{ start: '2026-11-18T16:00', end: '2026-11-18T19:00' }, { start: '2026-11-17T16:00', end: '2026-11-18T08:00' }, { start: '2026-11-18T16:00', end: '2026-11-19T00:00' }] }] });
  const ask = (stayType, checkIn, checkOut = '') => {
    const { start, end } = ctx.stayRange(stayType, checkIn, checkOut);
    return JSON.parse(JSON.stringify(ctx.checkDates_(start, end, { stayType, checkIn, checkOut })));
  };
  assert.equal(ask('bride_day', '2026-11-19').free, true, 'consecutive prep days: the next one\'s hold starts at 16:00');
  assert.deepEqual(ask('bride_night_day', '2026-11-19').conflicts, ['2026-11-18'], 'no 15:00 arrival on a prep day');
  assert.deepEqual(ask('couple', '2026-11-18', '2026-11-19').conflicts, ['2026-11-18'], 'no couple stay on the evening of a prep day');
  assert.deepEqual(ask('couple', '2026-11-17', '2026-11-18').conflicts, ['2026-11-17'], 'nor the night before it');
  assert.equal(ask('couple', '2026-11-16', '2026-11-17').free, true, 'a couple leaving the day before at 11:00');
  assert.equal(ask('bride_day_wedding_night', '2026-11-18').free, false);
  assert.equal(ctx.checkDates_('2026-11-20', '2026-11-21', { stayType: 'bride_day_wedding_night', checkIn: '2026-11-21' }).error, 'invalid', 'the nights must be the stay\'s own');
  assert.equal(ctx.checkDates_('2027-02-30', '2027-03-02', { stayType: 'bride_day', checkIn: '2027-02-31' }).error, 'invalid', 'a date that does not exist');
  assert.equal(ctx.checkDates_('2026-11-20', '2026-11-21', { stayType: 'nope', checkIn: '2026-11-20' }).error, 'invalid');
  // Friday 20.11: a regular bride package is not free there, with the reason; the Friday one is.
  const friday = ask('bride_day_wedding_night', '2026-11-20');
  assert.deepEqual([friday.ok, friday.free, friday.reason, friday.conflicts.length], [true, false, 'friday_package', 0]);
  assert.equal(ask('bride_friday_wedding_night', '2026-11-20').free, true);
  assert.equal(ask('bride_friday', '2026-11-25').reason, 'not_friday');
  // Asked by nights only (a page from before the spans), the same prep day takes both nights.
  assert.deepEqual([...ctx.checkDates_('2026-11-17', '2026-11-19').conflicts], ['2026-11-17', '2026-11-18']);
});

test('the live check: after a Friday package leaving at 11:00, a couple arrives at 15:00', () => {
  const fp = (() => {
    const c = load();
    return JSON.parse(JSON.stringify(c.footprintEvent(c.stayFootprint('bride_friday', '2026-11-20', ''))));
  })();
  const { ctx } = checker({ events: [fp] });
  const ask = (stayType, checkIn, checkOut = '') => {
    const { start, end } = ctx.stayRange(stayType, checkIn, checkOut);
    return JSON.parse(JSON.stringify(ctx.checkDates_(start, end, { stayType, checkIn, checkOut })));
  };
  assert.equal(ask('couple', '2026-11-20', '2026-11-22').free, true);
  assert.equal(ask('bride_night_day', '2026-11-21').free, true, 'a Saturday wedding with the night before from Friday 15:00');
  assert.deepEqual(ask('couple', '2026-11-19', '2026-11-20').conflicts, ['2026-11-19']);
  const r = ctx.checkDates_('2026-11-20', '2026-11-22');
  assert.deepEqual([...r.blocked], ['2026-11-19'], 'the nights an older page sees: only the night before');
});
test('checks share one calendar read per 30 seconds, and a booking change clears it', () => {
  const { ctx, asked } = checker();
  for (let i = 0; i < 50; i++) ctx.checkDates_('2026-11-10', '2026-11-12');
  assert.equal(asked.length, 1, 'a flood of checks costs one read');
  ctx.invalidateAvailability_();
  ctx.checkDates_('2026-11-10', '2026-11-12');
  assert.equal(asked.length, 2, 'after a new request, the next check reads afresh');
});

test('a check that read before a booking change does not store its copy', () => {
  const { ctx, asked, store } = checker();
  ctx.blockingEvents_ = (from, to, opts) => {
    asked.push([from, to]);
    // A request is created while this check reads the calendars.
    if (asked.length === 1) ctx.invalidateAvailability_();
    return [];
  };
  ctx.checkDates_('2026-11-10', '2026-11-12');
  assert.equal(store['check:v3'], undefined, 'the pre-change copy is not cached');
  ctx.checkDates_('2026-11-10', '2026-11-12');
  ctx.checkDates_('2026-11-10', '2026-11-12');
  assert.equal(asked.length, 2, 'the next read is cached as usual');
});

test('a check that misses the cache while another reads answers from the last copy, unless a booking changed since', () => {
  const { ctx, asked, store } = checker({ events: [{ allDay: true, start: '2026-11-11', end: '2026-11-12' }] });
  ctx.checkDates_('2026-11-10', '2026-11-12');
  assert.equal(asked.length, 1);
  // The 30-second copy has expired and another execution is reading right now.
  delete store['check:v3'];
  store['check:reading'] = '1';
  assert.deepEqual([...ctx.checkDates_('2026-11-10', '2026-11-12').conflicts], ['2026-11-11'], 'answered from the last copy');
  assert.equal(asked.length, 1, 'without a second read');
  // After a booking change the last copy is not good enough: read again.
  ctx.invalidateAvailability_();
  store['check:reading'] = '1';
  ctx.checkDates_('2026-11-10', '2026-11-12');
  assert.equal(asked.length, 2);
  assert.equal(store['check:reading'], undefined, 'the reader clears its marker');
});

test('a failing calendar read answers server_error and is not retried for a few seconds', () => {
  const { ctx, asked } = checker();
  ctx.blockingEvents_ = () => {
    asked.push(1);
    throw new Error('Calendar API 503');
  };
  for (let i = 0; i < 5; i++) assert.deepEqual(JSON.parse(JSON.stringify(ctx.checkDates_('2026-11-10', '2026-11-12'))), { ok: false, error: 'server_error' });
  assert.equal(asked.length, 1);
});

test('cancelling a prep day + wedding night booking counts from the arrival on the wedding day', () => {
  const ctx = load({ LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) } });
  // Wedding on 2026-10-15: the event keeps the 14th and the 15th; the stay starts on the 15th at 08:00.
  ctx.findBooking_ = () => ({
    id: 'ev1',
    iCalUID: 'uid1',
    start: { date: '2026-10-14' },
    end: { date: '2026-10-16' },
    extendedProperties: { shared: { source: 'console', kind: 'phone', request: JSON.stringify({ stayType: 'bride_day_wedding_night', name: 'דנה', checkIn: '2026-10-15' }) } },
  });
  ctx.cancellationsLog_ = () => assert.fail('a refused cancellation writes nothing');
  ctx.fmt_ = () => '2026-10-15T08:00';
  assert.equal(ctx.cancelBooking_('uid1', { by: 'guest', notify: false }).error, 'started');
  ctx.fmt_ = () => '2026-10-15T07:59';
  ctx.cancellationsLog_ = () => {
    throw new Error('reached the log');
  };
  assert.throws(() => ctx.cancelBooking_('uid1', { by: 'guest', notify: false }), /reached the log/, 'before arrival it goes ahead');
});

test('the live check refuses bad ranges', () => {
  const { ctx, asked } = checker();
  for (const [start, end] of [['', ''], ['2026-10-14', '2026-10-16'], ['2026-11-10', '2026-11-10'], ['2026-11-10', '2026-11-30'], ['2027-10-16', '2027-10-18'], ['x', '2026-11-12']]) {
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.checkDates_(start, end))), { ok: false, error: 'invalid' }, `${start}..${end}`);
  }
  assert.equal(asked.length, 0);
});

test('the short dates carry each package\'s arrival and departure from the hours table', () => {
  const ctx = load();
  ctx.heDate_ = (d) => d;
  assert.equal(ctx.stayDatesShort_({ stayType: 'bride_day_wedding_night', checkIn: '2026-11-18' }), 'חתונה 2026-11-18 · הגעה 2026-11-18 08:00 · יציאה 2026-11-19 עד 12:00');
  assert.equal(ctx.stayDatesShort_({ stayType: 'bride_night_day', checkIn: '2026-11-18' }), 'חתונה 2026-11-18 · הגעה 2026-11-17 15:00');
  assert.equal(ctx.stayDatesShort_({ stayType: 'bride_day', checkIn: '2026-11-18' }), 'חתונה 2026-11-18');
  assert.equal(ctx.stayDatesShort_({ stayType: 'bride_friday', checkIn: '2026-11-20' }), 'חתונה 2026-11-20 · הגעה 2026-11-19 15:00 · יציאה 2026-11-20 עד 11:00');
  assert.equal(ctx.stayDatesShort_({ stayType: 'bride_friday_wedding_night', checkIn: '2026-11-20' }), 'חתונה 2026-11-20 · הגעה 2026-11-19 15:00 · יציאה 2026-11-21 עד 12:00');
});

test('messages for the prep day + wedding night package give the wedding-day arrival and the 12:00 departure, no 06:00', () => {
  const ctx = load();
  ctx.heDate_ = (d) => d;
  const lines = ctx.stayLines_({ stayType: 'bride_day_wedding_night', checkIn: '2026-11-20', checkOut: '2026-11-21', start: '2026-11-19', end: '2026-11-21', adults: 3, participants: 5 });
  assert.deepEqual([...lines], [
    'סוג האירוח: יום התארגנות + ליל כלולות',
    'תאריך החתונה: 2026-11-20',
    'הגעה: 2026-11-20 מ-08:00 (יום החתונה)',
    'עזיבה: 2026-11-21 עד 12:00 (למחרת החתונה, לילה אחד)',
    'מספר אורחים: 3',
    'משתתפי יום (כולל הכלה, מלוות ואנשי מקצוע): 5',
  ]);
});

test('the owner text gives the hours a bride package holds, and the night before it keeps free', () => {
  const ctx = load();
  ctx.heDate_ = (d) => d;
  const lines = [...ctx.ownerLines_({ stayType: 'bride_day_wedding_night', checkIn: '2026-11-20', checkOut: '2026-11-21', start: '2026-11-19', end: '2026-11-21', adults: 3, participants: 5, estimate: 2800, name: 'דנה', phone: '0501234567', ref: 'SH-T1' })];
  assert.ok(lines.includes('שמור ביומן: 2026-11-20 08:00 עד 2026-11-21 12:00 · הלילה שלפני חסום ללינה (לא נספר כלילה)'));
  const owner = (stayType, checkIn) => [...ctx.ownerLines_({ stayType, checkIn, start: ctx.addDays(checkIn, -1), end: ctx.addDays(checkIn, 1), adults: 2, name: 'דנה', phone: '0501234567', ref: 'SH-T2' })];
  const bride = owner('bride_night_day', '2026-11-18');
  assert.ok(bride.includes('שמור ביומן: 2026-11-17 15:00 עד 2026-11-18 16:00 · אין כניסה נוספת ביום ההתארגנות'), 'the night before + prep day is its own night, from 15:00; nobody else that day');
  assert.ok(bride.includes('הגעה: 2026-11-17 מ-15:00 (יום לפני החתונה)'));
  assert.ok(bride.includes('עזיבה: 2026-11-18 עד 16:00 (יום החתונה)'));
  assert.ok(owner('bride_day', '2026-11-18').includes('שמור ביומן: 2026-11-18 08:00 עד 2026-11-18 16:00 · הלילה שלפני חסום ללינה (לא נספר כלילה) · אין כניסה נוספת ביום ההתארגנות'));
  assert.ok(owner('bride_night_day', '2026-11-20').includes('שמור ביומן: 2026-11-19 15:00 עד 2026-11-20 16:00'), 'an older regular package on a Friday: no closure');
  const friday = owner('bride_friday', '2026-11-20');
  assert.ok(friday.includes('שמור ביומן: 2026-11-19 15:00 עד 2026-11-20 11:00'), friday.join('\n'));
  assert.ok(friday.includes('הגעה: 2026-11-19 מ-15:00 (יום לפני החתונה)'));
  assert.ok(friday.includes('עזיבה: 2026-11-20 עד 11:00 (יום החתונה)'));
  assert.ok(owner('bride_friday_wedding_night', '2026-11-20').includes('עזיבה: 2026-11-21 עד 12:00 (למחרת החתונה, שני לילות)'));
});

test('messages for the combined package give the 15:00 arrival the day before and the 12:00 departure the day after', () => {
  const ctx = load();
  ctx.heDate_ = (d) => d;
  const req = { stayType: 'bride_combined', checkIn: '2026-11-20', checkOut: '2026-11-21', start: '2026-11-19', end: '2026-11-21', adults: 3, participants: 5, estimate: 3800, name: 'דנה', phone: '0501234567', ref: 'SH-T3' };
  assert.deepEqual([...ctx.stayLines_(req)], [
    'סוג האירוח: לילה לפני + יום התארגנות + ליל כלולות',
    'תאריך החתונה: 2026-11-20',
    'הגעה: 2026-11-19 מ-15:00 (יום לפני החתונה)',
    'עזיבה: 2026-11-21 עד 12:00 (למחרת החתונה, שני לילות)',
    'מספר אורחים: 3',
    'משתתפי יום (כולל הכלה, מלוות ואנשי מקצוע): 5',
  ]);
  const owner = [...ctx.ownerLines_(req)];
  assert.ok(owner.includes('שמור ביומן: 2026-11-19 15:00 עד 2026-11-21 12:00'), owner.join('\n'));
  assert.ok(!owner.some((l) => l.includes('לא נספר כלילה')), 'the guest sleeps the night before');
  assert.equal(ctx.stayDatesShort_(req), 'חתונה 2026-11-20 · הגעה 2026-11-19 15:00 · יציאה 2026-11-21 עד 12:00');
});

test('every stay type has its own dates in the messages, from the hours table; none falls through to the couple text', () => {
  const ctx = load();
  ctx.heDate_ = (d) => d;
  for (const type of Object.keys(ctx.STAY_TYPES)) {
    if (type === 'couple') continue;
    const w = type.startsWith('bride_friday') ? '2026-11-20' : '2026-11-18';
    const lines = [...ctx.stayLines_({ stayType: type, checkIn: w, checkOut: ctx.addDays(w, 1), start: ctx.addDays(w, -1), end: ctx.addDays(w, 1), adults: 2 })];
    const text = lines.join(' | ');
    const h = ctx.stayHours(type);
    if (ctx.STAY_TYPES[type].wedding) assert.equal(lines[1], 'תאריך החתונה: ' + w, type + ': ' + text);
    // A package says when the guest arrives (or prepares) and when she leaves, at the table's hours.
    assert.ok(lines.some((l) => /^(הגעה|התארגנות): /.test(l)), type + ': no arrival line: ' + text);
    assert.ok(lines.some((l) => /^(הגעה|התארגנות): /.test(l) && l.includes('מ-' + h.in)), type + ': arrival hour: ' + text);
    assert.ok(text.includes('עד ' + h.out), type + ': departure hour: ' + text);
    for (const old of ['06:00', '15:30', '17:30', '13:00']) assert.ok(!text.includes(old), type + ': no ' + old + ': ' + text);
  }
});
const plain = (x) => JSON.parse(JSON.stringify(x));

test('a standalone wedding night\'s messages say 15:00 on the wedding day, the suite held from then, and 12:00', () => {
  const ctx = load();
  ctx.heDate_ = (d) => d;
  const lines = [...ctx.stayLines_({ stayType: 'wedding_night', checkIn: '2026-11-20', checkOut: '2026-11-21', adults: 2 })];
  assert.ok(lines.includes('הגעה: 2026-11-20 מ-15:00 (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר)'), lines.join('\n'));
  assert.ok(!lines.some((l) => /לאחר האירוע|בתיאום/.test(l)));
  assert.ok(lines.includes('עזיבה: 2026-11-21 עד 12:00'));
});

test('a stored stay holds its footprint from the event\'s dates, even after the owner moved it in Google Calendar', () => {
  const ctx = load();
  const item = (start, end, req) => ({ start: { date: start }, end: { date: end }, extendedProperties: { shared: { request: JSON.stringify(req) } } });
  const prep = { stayType: 'bride_day', checkIn: '2026-11-18' };
  assert.deepEqual(plain(ctx.itemSpanEvent_(item('2026-11-17', '2026-11-19', prep))), {
    allDay: false,
    start: '2026-11-18T08:00',
    end: '2026-11-18T16:00',
    closed: [{ start: '2026-11-18T16:00', end: '2026-11-18T19:00' }, { start: '2026-11-17T16:00', end: '2026-11-18T08:00' }, { start: '2026-11-18T16:00', end: '2026-11-19T00:00' }],
  });
  // Moved two days later in the calendar, onto a Friday: the prep day moves with it, without the closure.
  assert.deepEqual(plain(ctx.itemSpanEvent_(item('2026-11-19', '2026-11-21', prep))).closed, [{ start: '2026-11-20T16:00', end: '2026-11-20T19:00' }, { start: '2026-11-19T16:00', end: '2026-11-20T08:00' }]);
  // A couple stay stretched by a night keeps every night of the event, then cleaning.
  const couple = { stayType: 'couple', checkIn: '2026-11-20', checkOut: '2026-11-22' };
  assert.deepEqual(plain(ctx.itemSpanEvent_(item('2026-11-20', '2026-11-23', couple))), { allDay: false, start: '2026-11-20T15:00', end: '2026-11-23T11:00', closed: [{ start: '2026-11-23T11:00', end: '2026-11-23T14:00' }] });
  // Closings and manual events hold their nights, raw (cleaning is added when they are read).
  assert.deepEqual(plain(ctx.itemSpanEvent_({ start: { date: '2026-11-20' }, end: { date: '2026-11-21' } })), { allDay: true, start: '2026-11-20', end: '2026-11-21' });
});
test('the console\'s held nights include the night before a morning preparation', () => {
  const ctx = load();
  const item = { start: { date: '2026-11-19' }, end: { date: '2026-11-21' }, extendedProperties: { shared: { request: JSON.stringify({ stayType: 'bride_night_day', checkIn: '2026-11-20' }) } } };
  assert.deepEqual([...ctx.heldNights_(item)], ['2026-11-19', '2026-11-20']);
  const phone = (stayType, start, end) => plain(ctx.closingSpan_({ kind: 'phone', stayType, start, end }));
  assert.deepEqual(phone('bride_night_day', '2026-11-16', '2026-11-18'), { start: '2026-11-16T15:00', end: '2026-11-17T16:00' }, 'a phone booking holds its package\'s hours');
  assert.deepEqual(plain(ctx.closingSpan_({ kind: 'block', start: '2026-11-20', end: '2026-11-22' })), { start: '2026-11-20T15:00', end: '2026-11-22T11:00' });
  // What a closing is checked with: a phone booking its package's footprint, a block its nights and cleaning.
  const fp = (c) => plain(ctx.closingFootprint_(c));
  assert.deepEqual(fp({ kind: 'phone', stayType: 'bride_night_day', start: '2026-11-16', end: '2026-11-18' }), plain(ctx.stayFootprint('bride_night_day', '2026-11-17', '')));
  assert.deepEqual(fp({ kind: 'phone', stayType: 'couple', start: '2026-11-16', end: '2026-11-18' }).closed, [{ start: '2026-11-18T11:00', end: '2026-11-18T14:00' }]);
  assert.deepEqual(fp({ kind: 'hold', start: '2026-11-20', end: '2026-11-22' }), { start: '2026-11-20T15:00', end: '2026-11-22T11:00', closed: [{ start: '2026-11-22T11:00', end: '2026-11-22T14:00' }] });
});

test('the admin sheet and the console show a bride package\'s own hours, not the night before its event keeps', () => {
  const ctx = load();
  ctx.heDate_ = (d) => d;
  const item = { start: { date: '2026-11-19' }, end: { date: '2026-11-21' }, extendedProperties: { shared: { request: JSON.stringify({ stayType: 'bride_day_wedding_night', checkIn: '2026-11-20' }) } } };
  assert.deepEqual([...ctx.whenCells_(item)].map(String), [ctx.text_('2026-11-20 08:00'), ctx.text_('2026-11-21 12:00')].map(String));
  assert.deepEqual(plain(ctx.stayOf_(item)), { start: '2026-11-20T08:00', end: '2026-11-21T12:00' });
  assert.equal(ctx.stayedNights_({ stayType: 'bride_day_wedding_night', checkIn: '2026-11-20' }, { nights: 2 }), 1);
  assert.equal(ctx.stayedNights_({ stayType: 'bride_day', checkIn: '2026-11-20' }, { nights: 2 }), 0);
  assert.equal(ctx.stayOf_({ start: { date: '2026-11-19' }, end: { date: '2026-11-21' } }), null, 'a closing has no stay hours');
});

test('a decided bride request shows its own hours, not its event\'s nights', () => {
  const ctx = load();
  assert.deepEqual(plain(ctx.decisionSpan_({ stayType: 'bride_day_wedding_night', start: '2026-11-19', end: '2026-11-21' })), { start: '2026-11-20T08:00', end: '2026-11-21T12:00' });
  assert.deepEqual(plain(ctx.decisionSpan_({ stayType: 'couple', start: '2026-11-19', end: '2026-11-21' })), { start: '2026-11-19T15:00', end: '2026-11-21T11:00' });
  assert.equal(ctx.decisionSpan_({ stayType: '', start: '2026-11-19', end: '2026-11-21' }), null);
});

test('the decisions list always fits the 9 KB script property', () => {
  const ctx = load();
  const entry = (i) => ({ at: new Date().toISOString(), result: 'approved', ref: `SH-${i}`, name: 'א'.repeat(80), phone: '0501234567', stayType: 'bride_day_wedding_night', start: '2030-01-01', end: '2030-01-03', whatsapp: 'https://wa.me/972501234567?text=' + encodeURIComponent('ש'.repeat(150)), campaignSource: 'מ'.repeat(40) });
  const list = Array.from({ length: 25 }, (_, i) => entry(i));
  const json = ctx.fitDecisions_(list);
  assert.ok(ctx.utf8Bytes_(json) <= 8000, `stored ${ctx.utf8Bytes_(json)} bytes`);
  const kept = JSON.parse(json);
  assert.ok(kept.length >= 1 && kept.length < 25);
  assert.equal(kept[0].ref, 'SH-0', 'the newest decisions are kept');
});

test('the campaign tag is its own property, and a booking keeps the request private', () => {
  const ctx = load();
  const props = ctx.requestProps_({ ref: 'SH-1' }, { source: 'meta', campaign: 'כלות' });
  assert.equal(JSON.parse(props.request).ref, 'SH-1');
  assert.deepEqual(JSON.parse(props.campaign), { source: 'meta', campaign: 'כלות' });
  assert.equal(JSON.parse(props.request).campaign, undefined, 'the tag never grows the request property');
  assert.equal(ctx.requestProps_({ ref: 'SH-2' }, null).campaign, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.bookingPrivate_({ ref: 'SH-1' }, '{"source":"meta"}'))), { request: '{"ref":"SH-1"}', ref: 'SH-1', campaign: '{"source":"meta"}' });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.bookingPrivate_({ ref: 'SH-1' }, ''))), { request: '{"ref":"SH-1"}', ref: 'SH-1' });
  assert.equal(ctx.campaignOf_('not json'), null);
});

test('availability carries occupied spans, the snapshot a sixth column, and the caches new keys', () => {
  const store = {};
  const props = {};
  let written = null;
  const ctx = load({
    CacheService: { getScriptCache: () => ({ get: (k) => store[k] ?? null, put: (k, v) => (store[k] = v), remove: (k) => delete store[k], removeAll: (keys) => keys.forEach((k) => delete store[k]) }) },
    PropertiesService: { getScriptProperties: () => ({ setProperty: (k, v) => (props[k] = v), getProperty: (k) => props[k] ?? null }) },
    SpreadsheetApp: { openById: () => ({ getSheets: () => [{ getRange: () => ({ setNumberFormat() { return this; }, setValues: (v) => (written = v) }) }] }) },
  });
  ctx.CONFIG.availabilitySheetId = 'snapshot';
  ctx.today_ = () => '2026-11-01';
  const c = load();
  const prep = JSON.parse(JSON.stringify(c.footprintEvent(c.stayFootprint('bride_day', '2026-11-18', ''))));
  ctx.blockingEvents_ = () => [prep];
  const data = ctx.refreshAvailabilitySnapshot_();
  assert.deepEqual(plain(data.busy), [{ start: '2026-11-17T16:00', end: '2026-11-19T00:00' }]);
  assert.deepEqual(plain(data.occupied), [{ start: '2026-11-18T08:00', end: '2026-11-18T16:00' }]);
  // The Friday-rule dates of the whole window: every Friday (and holiday eve) from today.
  assert.deepEqual(plain(data.fridayRuleDates).slice(0, 3), ['2026-11-06', '2026-11-13', '2026-11-20']);
  assert.ok(data.fridayRuleDates.includes('2027-04-21'), 'the eve of Pesach 2027 (a Wednesday)');
  assert.ok(data.fridayRuleDates.every((d) => d >= data.from && d < data.to));
  assert.deepEqual(plain(written[0]), ['from', 'to', 'generatedAt', 'blocked', 'busy', 'occupied']);
  assert.equal(written[1][4], '2026-11-17T16:00/2026-11-19T00:00');
  assert.equal(written[1][5], '2026-11-18T08:00/2026-11-18T16:00');
  assert.deepEqual([ctx.AVAILABILITY_CACHE_KEY, ctx.CHECK_CACHE_KEY, ctx.CHECK_LAST_KEY], ['availability:v3', 'check:v3', 'check:last:v3'], 'old cached copies without occupied are never read');
  assert.ok(store['availability:v3']);
});
