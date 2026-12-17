// The change history and internal notes (History.js; plan P4), in Node with stand-ins for Google's
// services. The staging suite (scenario Q) checks them against the real calendars and sheet.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));

function memoryProps() {
  const m = new Map();
  return {
    getProperty: (k) => (m.has(k) ? m.get(k) : null), setProperty: (k, v) => m.set(k, String(v)), deleteProperty: (k) => m.delete(k),
    getProperties: () => Object.fromEntries(m), getKeys: () => [...m.keys()], map: m,
  };
}

/** A sheet in memory: rows of strings, with the few Range calls History.js makes. */
function memorySheet(name, maxRows = 1000) {
  const rows = [];
  let max = maxRows;
  const sheet = {
    name, rows,
    getMaxRows: () => max,
    insertRowsAfter: (after, n) => { max += n; },
    getLastRow: () => rows.length,
    getName: () => name,
    protect: () => ({ setDescription() { return this; }, removeEditors() {}, getEditors: () => [], canDomainEdit: () => false }),
    deleteRow: (n) => rows.splice(n - 1, 1),
    getRange: (row, col, nr = 1, nc = 1) => {
      if (row + nr - 1 > max) throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
      return {
      // Sheets shows a text cell without the apostrophe text_() puts before it.
      getDisplayValues: () => rows.slice(row - 1, row - 1 + nr).map((r) => r.slice(col - 1, col - 1 + nc).map((v) => String(v ?? '').replace(/^'/, ''))),
      setValues: (vals) => vals.forEach((v, i) => { rows[row - 1 + i] = v.map(String); }),
      createTextFinder: (text) => ({
        matchEntireCell: () => ({
          findAll: () => {
            const out = [];
            for (let r = row - 1; r < row - 1 + nr; r++) for (let c = col - 1; c < col - 1 + nc; c++) if (rows[r] && String(rows[r][c] ?? '').replace(/^'/, '') === text) out.push({ getRow: () => r + 1 });
            return out;
          },
        }),
      }),
    }; },
  };
  return sheet;
}

function load(extra = {}) {
  const props = memoryProps();
  const cache = new Map();
  const tabs = new Map();
  const ss = {
    getSheetByName: (n) => tabs.get(n) ?? null,
    insertSheet: (n) => { const t = memorySheet(n); tabs.set(n, t); return t; },
  };
  let uuid = 0;
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { adminSheetId: 'sheet' },
    PropertiesService: { getScriptProperties: () => props },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { getUuid: () => `u${++uuid}0000000`, formatDate: (d) => d.toISOString() },
    SpreadsheetApp: { openById: () => ss },
    ...extra,
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'GuestMail.js', 'Summary.js', 'Bookings.js', 'History.js', 'Payments.js', 'Editing.js', 'Reminders.js', 'SignWell.js', 'Agreement.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  ctx.logEvent_ = () => {};
  ctx.countLogNoise_ = (k) => { ctx.noise = (ctx.noise ?? []).concat(k); };
  ctx.adminTab_ = (s, n, cols) => { const t = s.insertSheet(n); t.rows.push(cols.map(String)); return t; };
  ctx.fmt_ = (d) => d.toISOString();
  return { ctx, props, tabs, cache, ss };
}

const pending = (props) => [...props.map.keys()].filter((k) => k.startsWith('hist:'));

test('a history row is one property, carries the actor, and is never thrown from', () => {
  const { ctx, props } = load();
  ctx.setHistoryActor_(ctx.consoleActor_('  שרי  '));
  ctx.historyAdd_('1001', 'ev1', 'אושרה', 'מצב', 'ממתינה לאישור', 'מאושרת');
  ctx.historyAdd_('1001', 'ev1', 'פג תוקף הבקשה', '', '', '', 'מערכת');
  const keys = pending(props).sort();
  assert.equal(keys.length, 2);
  const [a, b] = keys.map((k) => JSON.parse(props.getProperty(k)));
  assert.equal(a.actor, 'מסוף · שרי');
  assert.equal(b.actor, 'מערכת', 'an explicit actor wins');
  assert.equal(ctx.consoleActor_(''), 'מסוף');
  const broken = load({ PropertiesService: { getScriptProperties: () => { throw new Error('down'); } } });
  assert.doesNotThrow(() => broken.ctx.historyAdd_('1', 'e', 'x'));
});

test('past 150 pending rows a row is dropped and counted', () => {
  const { ctx, props } = load();
  for (let i = 0; i < 150; i++) props.setProperty(`hist:x${i}`, '{}');
  ctx.historyAdd_('1', 'e', 'x');
  assert.equal(pending(props).length, 150);
  assert.deepEqual([...ctx.noise], ['history.dropped']);
});

test('the flush appends the pending rows once, deletes exactly those keys, and skips rows already in the tab', () => {
  const { ctx, props, tabs } = load();
  ctx.historyAdd_('1001', 'ev1', 'בקשה נשלחה מהאתר');
  ctx.historyAdd_('1001', 'ev1', 'אושרה', 'מצב', 'ממתינה לאישור', 'מאושרת');
  const before = pending(props).sort();
  // A flush that died after appending the first row: it is in the tab, its key still pending.
  const tab = ctx.historyTab_(tabs.size ? null : { getSheetByName: () => null, insertSheet: (n) => { const t = memorySheet(n); tabs.set(n, t); return t; } });
  tab.rows.push([before[0], 'ts', '', '1001', 'ev1', 'מערכת', 'בקשה נשלחה מהאתר', '', '', '']);
  const r = ctx.flushHistory_();
  assert.equal(r.flushed, 1, 'the row already in the tab is not appended again');
  assert.equal(pending(props).length, 0);
  assert.equal(tabs.get('היסטוריה').rows.length, 3, 'header + two rows');
  assert.equal(ctx.flushHistory_().flushed, 0, 'nothing pending: no sheet work');
});

test('a busy flush is skipped; a failed append keeps the rows pending', () => {
  const { ctx, props, cache } = load();
  ctx.historyAdd_('1', 'e', 'x');
  cache.set('historyFlush', '1');
  assert.equal(ctx.flushHistory_().busy, true);
  cache.clear();
  ctx.historyTab_ = () => { throw new Error('sheet down'); };
  assert.equal(ctx.flushHistory_().ok, false);
  assert.equal(pending(props).length, 1);
});

test('a booking\'s history: tab and pending rows by ref, alias, event id or the request it came from, deduped, oldest first', () => {
  const { ctx, props, tabs } = load();
  const t = memorySheet('היסטוריה'); tabs.set('היסטוריה', t);
  t.rows.push(['מזהה', 'ts', 'זמן', 'מספר', 'אירוע', 'מי', 'פעולה', 'שדה', 'קודם', 'חדש']);
  t.rows.push(['hist:A', '2026-12-16T10:00:00.000Z', '', 'SH-OLD12', 'req1', 'אורח/ת (אתר)', 'בקשה נשלחה מהאתר', '', '', '']);
  t.rows.push(['hist:B', '2026-12-16T11:00:00.000Z', '', '1050', 'bk1', 'מסוף', 'אושרה', 'מצב', 'ממתינה לאישור', 'מאושרת']);
  t.rows.push(['hist:Z', '2026-12-16T09:00:00.000Z', '', '9999', 'other', 'מסוף', 'אושרה', '', '', '']);
  props.setProperty('hist:B', JSON.stringify({ ts: '2026-12-16T11:00:00.000Z', ref: '1050', eventId: 'bk1', actor: 'מסוף', action: 'אושרה' }));
  props.setProperty('hist:C', JSON.stringify({ ts: '2026-12-16T11:00:00.000Z', ref: '1050', eventId: 'bk1', actor: 'קישור מהמייל', action: 'אושרה' }));
  props.setProperty('hist:D', JSON.stringify({ ts: '2026-12-16T12:00:00.000Z', ref: '1050', eventId: 'bk1', actor: 'מסוף', action: 'הערה פנימית עודכנה' }));
  const h = ctx.historyOf_(['1050', 'SH-OLD12', 'bk1', 'req1']);
  assert.deepEqual([...h.rows].map((r) => r.action), ['בקשה נשלחה מהאתר', 'אושרה', 'הערה פנימית עודכנה'], 'the duplicate (mid-flush) and the second approval row show once');
  assert.equal(h.cut, false);
});

test('the internal note: saved on a request (shared) or a booking (private, the old phone note removed); stale and retry', () => {
  const { ctx } = load();
  const reqEv = { id: 'r1', iCalUID: 'req1', extendedProperties: { shared: { request: JSON.stringify({ ref: '1060', stayType: 'couple' }), ref: '1060', status: 'pending' } } };
  const bkEv = { id: 'b1', iCalUID: 'bk1', extendedProperties: { shared: { source: 'console', kind: 'phone' }, private: { request: JSON.stringify({ ref: '1061' }), ref: '1061', note: 'ישן' } } };
  const patches = [];
  ctx.calendarRequest_ = (cal, method, p, q, body) => ({ cal, body });
  ctx.calendarCall_ = (r) => { patches.push(r); return {}; };
  ctx.findRequest_ = (id) => (id === 'req1' ? reqEv : null);
  ctx.findBooking_ = (id) => (id === 'bk1' ? bkEv : null);
  ctx.findBookingByRef_ = () => null;
  assert.deepEqual({ ...ctx.saveNote_({ id: 'req1', note: 'אלרגיה לאגוזים', shown: '' }) }, { ok: true, note: 'אלרגיה לאגוזים' });
  assert.equal(patches[0].cal, 'requests');
  assert.deepEqual({ ...patches[0].body.extendedProperties.shared }, { internalNote: 'אלרגיה לאגוזים' });
  assert.equal(ctx.saveNote_({ id: 'bk1', note: 'חדש', shown: 'ישן' }).ok, true);
  assert.deepEqual({ ...patches[1].body.extendedProperties.private }, { internalNote: 'חדש', note: null }, 'the phone note moves');
  bkEv.extendedProperties.private.internalNote = 'חדש';
  assert.equal(ctx.saveNote_({ id: 'bk1', note: 'אחר', shown: 'ישן' }).error, 'stale');
  assert.equal(ctx.saveNote_({ id: 'bk1', note: 'חדש', shown: 'ישן' }).unchanged, true, 'a retry that already saved is a success');
  assert.equal(ctx.saveNote_({ id: 'bk1', note: 'א'.repeat(451), shown: 'חדש' }).error, 'invalid');
  assert.equal(patches.length, 2);
});

test('the history row of a note holds no text; the note never reaches the guest', () => {
  const { ctx, props } = load();
  const bkEv = { id: 'b1', iCalUID: 'bk1', extendedProperties: { shared: { source: 'website' }, private: { request: JSON.stringify({ ref: '1062', stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-03', name: 'דנה', email: 'g@example.com' }), ref: '1062' } } };
  ctx.calendarRequest_ = () => ({});
  ctx.calendarCall_ = () => ({});
  ctx.findRequest_ = () => null;
  ctx.findBooking_ = () => bkEv;
  ctx.saveNote_({ id: 'bk1', note: 'סוד של המארחת', shown: '' });
  const rows = pending(props).map((k) => props.getProperty(k)).join(' ');
  assert.doesNotMatch(rows, /סוד/);
  bkEv.extendedProperties.private.internalNote = 'סוד של המארחת';
  const req = ctx.requestOf_(ctx.eventProps_(bkEv));
  const content = ctx.summaryContent_(req, ctx.eventProps_(bkEv));
  assert.doesNotMatch(JSON.stringify(content) + ctx.guestDescription_(req) + ctx.approvalText_(req), /סוד/);
});

test('approval carries the request\'s internal note to the booking, privately, with the request it came from', () => {
  const { ctx } = load();
  const priv = ctx.bookingPrivate_({ ref: '1063', notes: 'אורח' }, '', 0, 'פנימי', 'req9');
  assert.equal(priv.internalNote, 'פנימי');
  assert.equal(priv.fromRequestId, 'req9');
  assert.equal(priv.notes, 'אורח');
});

test('expiring a request patches only its status, never the listed map', () => {
  const { ctx } = load();
  let body;
  ctx.calendarRequest_ = (cal, m, p, q, b) => { body = b; return {}; };
  ctx.calendarCall_ = () => ({});
  ctx.markExpired_({ id: 'r', iCalUID: 'req2', summary: '⏳ דנה', extendedProperties: { shared: { request: '{"ref":"1064"}', internalNote: 'ישנה', status: 'pending' } } });
  assert.deepEqual({ ...body.extendedProperties.shared }, { status: 'expired' });
});

test('new phone bookings keep their note as the internal note; closings keep note', () => {
  const { ctx } = load();
  const phone = ctx.closingEvent_({ kind: 'phone', stayType: 'couple', start: '2027-09-02', end: '2027-09-03', name: 'טל', phone: '050', email: '', adults: 2, price: 900, note: 'מגיעים מאוחר' }, '1065');
  assert.equal(phone.extendedProperties.private.internalNote, 'מגיעים מאוחר');
  assert.equal(phone.extendedProperties.private.note, undefined);
  const block = ctx.closingEvent_({ kind: 'block', reason: 'שיפוץ', start: '2027-09-02', end: '2027-09-03', note: 'צבע' }, '');
  assert.equal(block.extendedProperties.private.note, 'צבע');
});

test('pruning the suite\'s rows takes them out of the tab and the pending keys', () => {
  const { ctx, props, tabs } = load();
  const t = memorySheet('היסטוריה'); tabs.set('היסטוריה', t);
  t.rows.push(['h'], ['a', '', '', '900001', 'e1'], ['b', '', '', '1', 'keep']);
  props.setProperty('hist:p', JSON.stringify({ ref: '900001', eventId: 'e1' }));
  const r = ctx.testPruneHistory_(['900001']);
  assert.deepEqual([r.removed, r.dropped], [1, 1]);
  assert.equal(t.rows.length, 2);
});

test('after approval a note saved from the old request card reaches the booking by its number', () => {
  const { ctx } = load();
  const bkEv = { id: 'b9', iCalUID: 'bk9', extendedProperties: { private: { request: JSON.stringify({ ref: '1090' }), ref: '1090', internalNote: 'א' } } };
  const patches = [];
  ctx.calendarRequest_ = (cal, method, p, q, body) => ({ cal, p, body });
  ctx.calendarCall_ = (r) => { patches.push(r); return {}; };
  ctx.findRequest_ = () => null;
  ctx.findBooking_ = () => null;
  ctx.findBookingByRef_ = (ref) => (ref === '1090' ? bkEv : null);
  assert.equal(ctx.saveNote_({ id: 'req-gone', ref: '1090', note: 'ב', shown: 'א' }).ok, true);
  assert.equal(patches[0].cal, 'bookings');
  assert.equal(patches[0].p, '/b9');
  assert.equal(patches[0].body.extendedProperties.private.internalNote, 'ב');
});

test('the flush creates the tab when it is missing', () => {
  const { ctx, tabs } = load();
  ctx.historyAdd_('1001', 'ev1', 'בקשה נשלחה מהאתר');
  assert.equal(tabs.has('היסטוריה'), false);
  assert.equal(ctx.flushHistory_().flushed, 1);
  assert.equal(tabs.get('היסטוריה').rows.length, 2, 'header + the row');
});

test('pruning by the suite\'s tag also finds declined and cancelled requests, through the decisions and cancellation lines', () => {
  const { ctx, props, tabs } = load();
  props.setProperty('recentDecisions', JSON.stringify([{ ref: '900010', name: 'E2E-run7 דנה' }, { ref: '1010', name: 'אורחת אמיתית' }]));
  const c = memorySheet('ביטולים'); tabs.set('ביטולים', c);
  const line = Array(16).fill(''); line[1] = '900011'; line[2] = 'E2E-run7 רות'; line[15] = 'evC';
  c.rows.push(Array(16).fill('h'), line);
  const t = memorySheet('היסטוריה'); tabs.set('היסטוריה', t);
  t.rows.push(['h'], ['a', '', '', '900010', 'x'], ['b', '', '', '', 'evC'], ['c', '', '', '1010', 'y']);
  const r = ctx.testPruneHistory_([], 'E2E-run7');
  assert.equal(r.removed, 2);
  assert.deepEqual(t.rows.map((x) => x[0]), ['h', 'c'], 'the real guest\'s row stays');
});

test('a note saved on a booking whose approval is half done reaches its leftover request too; closings and holds are refused', () => {
  const { ctx } = load();
  const bkEv = { id: 'b5', iCalUID: 'bk5', extendedProperties: { private: { request: JSON.stringify({ ref: '1095' }), ref: '1095', internalNote: 'A', fromRequestId: 'req5' } } };
  const hold = { id: 'h1', iCalUID: 'hold1', extendedProperties: { shared: { source: 'console', kind: 'hold', note: 'שמירה לדנה' } } };
  const patches = [];
  ctx.calendarRequest_ = (cal, method, p, q, body) => ({ cal, p, body });
  ctx.calendarCall_ = (r) => { patches.push(r); return {}; };
  ctx.findRequest_ = (id) => (id === 'req5' ? { id: 'r5', iCalUID: 'req5' } : null);
  ctx.findBooking_ = (id) => ({ bk5: bkEv, hold1: hold })[id] ?? null;
  ctx.findBookingByRef_ = () => null;
  assert.equal(ctx.saveNote_({ id: 'bk5', note: 'B', shown: 'A' }).ok, true);
  assert.deepEqual(patches.map((r) => [r.cal, r.p]), [['bookings', '/b5'], ['requests', '/r5']]);
  assert.equal(patches[1].body.extendedProperties.shared.internalNote, 'B');
  assert.equal(ctx.saveNote_({ id: 'hold1', note: 'x', shown: '' }).error, 'not_a_booking');
  assert.equal(patches.length, 2);
});

test('the flush grows a full tab instead of failing forever', () => {
  const { ctx, tabs } = load();
  const t = memorySheet('היסטוריה', 3); tabs.set('היסטוריה', t);
  t.rows.push(['h'], ['a'], ['b']);
  ctx.historyAdd_('1001', 'ev1', 'בקשה נשלחה מהאתר');
  ctx.historyAdd_('1001', 'ev1', 'אושרה');
  assert.equal(ctx.flushHistory_().flushed, 2);
  assert.equal(t.rows.length, 5);
});

test('a tab that cannot be read gives the pending rows and says the history is partial', () => {
  const { ctx } = load({ SpreadsheetApp: { openById: () => { throw new Error('down'); } } });
  ctx.historyAdd_('1001', 'ev1', 'אושרה');
  const h = ctx.historyOf_(['1001']);
  assert.equal(h.partial, true);
  assert.equal(h.rows.length, 1);
});

test('rows the flush wrote are read back by ref and not written twice', () => {
  const { ctx } = load();
  ctx.historyAdd_('1001', 'ev1', 'בקשה נשלחה מהאתר');
  ctx.historyAdd_('1002', 'ev2', 'אחר');
  ctx.historyAdd_('1001', 'ev1', 'אושרה', 'מצב', 'ממתינה לאישור', 'מאושרת');
  assert.equal(ctx.flushHistory_().flushed, 3);
  const h = ctx.historyOf_(['1001']);
  assert.deepEqual([...h.rows.map((r) => r.action)], ['בקשה נשלחה מהאתר', 'אושרה']);
  assert.equal(h.partial, false);
});
