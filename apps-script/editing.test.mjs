// Editing a booking (P5, docs/private/p5-editing-plan.md; Editing.js and the readers it changed),
// run in Node with stand-ins for the Google services: an in-memory bookings calendar whose PATCH
// merges extended properties (null removes a key) as Google's does, and a script lock that fails if
// it is taken twice or while the price list is read. The staging suite (tests/e2e/booking.spec.ts,
// scenario E) checks the real calendar, emails and availability.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildPriceList, priceEdit, seedPricing } from '../shared/rules.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };
const LIST = buildPriceList(BASE, [], '2026-11-17', false);
const clone = (x) => JSON.parse(JSON.stringify(x));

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

/** The bookings calendar in memory, the lock, and everything an edit calls out to, recorded. */
function harness({ events = [], others = [], requests = [], list = LIST, now = '2027-01-01T10:00', today = '2027-01-01', failInvite = false } = {}) {
  const props = memoryProps();
  const lock = { held: false, takes: 0 };
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { adminSheetId: 'sheet', ownerEmail: 'owner@example.com' },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => ({
      waitLock() { if (lock.held) throw new Error('the script lock taken twice'); lock.held = true; lock.takes++; },
      tryLock() { if (lock.held) throw new Error('the script lock taken twice'); lock.held = true; lock.takes++; return true; },
      releaseLock() { lock.held = false; },
    }) },
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'GuestMail.js', 'Summary.js', 'Bookings.js', 'History.js', 'Payments.js', 'Editing.js', 'Reminders.js', 'SignWell.js', 'Agreement.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  const cal = new Map(events.map((e) => [e.iCalUID, clone(e)]));
  const reqCal = new Map(requests.map((e) => [e.iCalUID, clone(e)]));
  const seen = { patches: [], posts: [], history: [], logs: [], summaries: [], listed: [], snapshot: 0, mirrors: 0, invalidated: 0 };
  ctx.currentPrices_ = () => {
    if (lock.held) throw new Error('the price list read under the lock');
    return { version: 'v1', prices: list };
  };
  ctx.fmt_ = (d, pattern) => (pattern.indexOf('T') >= 0 ? now : pattern === 'yyyy-MM-dd' ? today : '01.01.2027 10:00');
  ctx.today_ = () => today;
  ctx.calendarRequest_ = (key, method, p, query, body) => ({ key, method, p, query, body });
  const merge = (e, body) => {
    for (const k of ['start', 'end', 'summary', 'description', 'attendees']) if (body[k] !== undefined) e[k] = clone(body[k]);
    for (const side of ['private', 'shared']) {
      const add = body.extendedProperties && body.extendedProperties[side];
      if (!add) continue;
      e.extendedProperties = e.extendedProperties || {};
      const map = (e.extendedProperties[side] = e.extendedProperties[side] || {});
      for (const [k, v] of Object.entries(add)) if (v === null) delete map[k]; else map[k] = v;
    }
  };
  ctx.calendarCall_ = (r) => {
    const store = r.key === 'requests' ? reqCal : cal;
    if (r.method === 'get') {
      const e = store.get(r.query.iCalUID);
      if (!e) return { items: [] };
      // The `fields` mask, as Google applies it to attendee entries: only the keys asked for.
      const item = clone(e);
      const mask = /attendees\(([^)]*)\)/.exec(String(r.query.fields || ''));
      if (item.attendees && mask) {
        const keys = mask[1].split(',');
        item.attendees = item.attendees.map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => keys.includes(k))));
      }
      return { items: [item] };
    }
    if (r.method === 'patch') {
      seen.patches.push(clone(r));
      if (failInvite && r.body.attendees && r.query.sendUpdates === 'all') throw new Error('Calendar API 500');
      const e = [...store.values()].find((x) => x.id === decodeURIComponent(r.p.slice(1)));
      merge(e, r.body);
      return clone(e);
    }
    if (r.method === 'post') {
      seen.posts.push(clone(r));
      return { id: 'new', iCalUID: 'new' };
    }
    throw new Error('unexpected call ' + r.method);
  };
  ctx.listEvents_ = (keys) => {
    seen.listed.push(lock.held);
    return { bookings: [...cal.values(), ...others].map(clone), channels: [], requests: [] };
  };
  ctx.historyAdd_ = (ref, id, action, field, oldValue, newValue) => seen.history.push({ ref, id, action, field: field || '', old: oldValue === undefined ? '' : String(oldValue), new: newValue === undefined ? '' : String(newValue) });
  ctx.logEvent_ = (type, fields) => seen.logs.push({ type, fields });
  ctx.sendBookingSummary_ = (item) => { seen.summaries.push({ item: clone(item), locked: lock.held }); return { ok: true, emailed: true }; };
  ctx.refreshSnapshotQuietly_ = () => { seen.snapshot++; return true; };
  ctx.scheduleMirrorRefresh_ = () => { seen.mirrors++; };
  ctx.invalidateAvailability_ = () => { seen.invalidated++; };
  return { ctx, cal, reqCal, seen, lock, props, event: (id) => cal.get(id) };
}

/** A booking event: a console (phone) booking by default, or a website one. */
function booking(id, req, range, o = {}) {
  const { notes, ...rest } = req;
  const priv = { request: JSON.stringify(rest), ref: req.ref, ...(notes ? { notes } : {}), ...(o.pricing ? { pricing: JSON.stringify(o.pricing) } : {}), ...(o.priv || {}) };
  const shared = o.website ? { source: 'website', ...(o.shared || {}) } : { source: 'console', kind: 'phone', createdAt: '2026-12-01T10:00:00Z', ...(o.shared || {}) };
  return { id: 'e-' + id, iCalUID: id, status: 'confirmed', summary: 'שורשים · ' + req.name, description: 'תיאור ישן', start: { date: range[0] }, end: { date: range[1] }, ...(o.attendees ? { attendees: o.attendees } : {}), extendedProperties: { shared, private: priv } };
}

const W = '2027-03-09';
const couple = (extra = {}) => ({ stayType: 'couple', checkIn: '2027-03-09', checkOut: '2027-03-11', start: '2027-03-09', end: '2027-03-11', nights: 2, adults: 2, participants: 0, name: 'דנה כהן', phone: '0501234567', email: 'dana@example.com', notes: '', lang: 'he', estimate: 2100, ref: '1001', ...extra });
const bride = (stayType, extra = {}) => ({ stayType, checkIn: W, checkOut: '2027-03-10', start: '2027-03-08', end: '2027-03-10', nights: stayType === 'bride_combined' ? 2 : stayType === 'bride_day' ? 0 : 1, adults: 2, participants: 4, name: 'כלה בדיקה', phone: '0507654321', email: '', notes: '', lang: 'he', estimate: 2750, ref: '1002', ...extra });

/** The card's state for an event, as the console sends it back as `changes` (the target state). */
function form(h, id) {
  const card = h.ctx.getBooking_('', id).booking;
  return { card, changes: { ...card.edit, extras: (card.pricing && card.pricing.extras) || [], discountPct: card.pricing ? card.pricing.discountPct : 0, manualPrice: card.pricing ? card.pricing.manualPrice : null } };
}

function edit(h, id, patch, extra = {}) {
  const { card, changes } = form(h, id);
  return h.ctx.updateBooking_(id, { hash: card.hash, changes: { ...changes, ...patch }, requestId: 'r-' + Math.random(), ...extra });
}

test('z8r3fe7ecm: a one-night bride booking + a free night + a manual service: the same number, the event extended, the new total', () => {
  const h = harness({ events: [booking('b1', bride('bride_day_wedding_night'), ['2027-03-08', '2027-03-10'])] });
  const r = edit(h, 'b1', { extraNights: 1, extras: [{ label: 'ארוחת בוקר', price: 300 }] }, { final: 2750 + 1050 + 300 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.ref, '1002');
  assert.equal(h.seen.posts.length, 0, 'no second booking');
  const ev = h.event('b1');
  assert.deepEqual([ev.start.date, ev.end.date], ['2027-03-08', '2027-03-11'], 'the calendar shows the extension');
  const pricing = JSON.parse(ev.extendedProperties.private.pricing);
  assert.deepEqual([pricing.base, pricing.addedNights, pricing.final, pricing.agreed], [2750, 1050, 4100, true]);
  assert.equal(JSON.parse(ev.extendedProperties.private.request).estimate, 4100, "a console booking's estimate follows the final price");
  assert.deepEqual([JSON.parse(ev.extendedProperties.private.request).checkIn, JSON.parse(ev.extendedProperties.private.request).nights], [W, 1], 'the package nights stay stored; derived nights are not');
  const card = h.ctx.getBooking_('1002').booking;
  assert.deepEqual([card.ref, card.nights, card.priceNow, card.priceAgreed, card.extraNights], ['1002', 2, 4100, true, 1], 'reopened under the same number');
  assert.equal(r.hash, card.hash, 'the answer carries the new hash');
  assert.match(ev.description, /עזיבה: 11\.03\.2027 עד 12:00 \(2 לילות\)/);
  assert.doesNotMatch(ev.description + ev.summary, /₪|ארוחת בוקר|4,100|4100/, 'no price and no services where the guest reads');
  assert.match(decodeURIComponent(r.whatsapp.split('?text=')[1]), /^שלום כלה בדיקה, עדכנו את פרטי ההזמנה שלכם בשורשים \(יום התארגנות \+ ליל כלולות, חתונה 09\.03\.2027 · הגעה 09\.03\.2027 08:00 · יציאה 11\.03\.2027 עד 12:00\)\. מחכים לכם!$/);
});

test('the price list is read before the lock, the lock is taken once, and the summary goes out after it, from the PATCHed event', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])] });
  const r = edit(h, 'b1', { checkOut: '2027-03-12', name: 'דנה לוי' }, { sendSummary: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(h.lock.takes, 1);
  assert.equal(h.seen.summaries.length, 1);
  assert.equal(h.seen.summaries[0].locked, false, 'outside the lock');
  assert.equal(JSON.parse(h.seen.summaries[0].item.extendedProperties.private.request).name, 'דנה לוי', 'from the event the PATCH returned');
  assert.equal(r.emailed, true);
  assert.equal(h.seen.listed.every(Boolean), true, 'availability read under the lock');
});

test('stale: the event changed since the card loaded; nothing is written', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])] });
  const { card, changes } = form(h, 'b1');
  h.event('b1').extendedProperties.private.notes = 'נכתב ביומן';
  const r = h.ctx.updateBooking_('b1', { hash: card.hash, changes: { ...changes, name: 'אחר' } });
  assert.deepEqual({ ...r }, { ok: false, error: 'stale' });
  assert.equal(h.seen.patches.length, 0);
});

test('a retry of a save that went through is answered from the event: no second write, no history, no summary; before the stale check', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { attendees: [{ email: 'dana@example.com' }] })] });
  const { card, changes } = form(h, 'b1');
  const args = { hash: card.hash, changes: { ...changes, checkOut: '2027-03-12' }, sendSummary: true };
  assert.equal(h.ctx.updateBooking_('b1', args).ok, true);
  const written = h.seen.patches.length;
  const rows = h.seen.history.length;
  const again = h.ctx.updateBooking_('b1', args);
  assert.equal(again.ok, true, 'the old hash is not stale: the event already equals the target');
  assert.equal(again.retried, true);
  assert.equal(again.emailed, false, 'the console offers to send the summary again');
  assert.equal(h.seen.patches.length, written);
  assert.equal(h.seen.history.length, rows);
  assert.equal(h.seen.summaries.length, 1);
  assert.equal(h.lock.takes, 1, 'no lock either: nothing to write');
});

test('availability only on a span change; this booking and overlaps that exist today are not held against it', () => {
  const other = booking('o1', couple({ ref: '1090', name: 'אחר' }), ['2027-03-11', '2027-03-12']);
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])], others: [other] });
  const taken = edit(h, 'b1', { checkOut: '2027-03-12' });
  assert.deepEqual({ ...taken, nights: [...taken.nights] }, { ok: false, error: 'unavailable', nights: ['2027-03-11'] });
  assert.equal(h.seen.patches.length, 0, 'nothing changes');
  h.seen.listed.length = 0;
  assert.equal(edit(h, 'b1', { name: 'דנה ב' }).ok, true);
  assert.equal(h.seen.listed.length, 0, 'a name edit reads no availability');
  // Moved within its own nights (one night later in, the same out): only itself there.
  assert.equal(edit(h, 'b1', { checkIn: '2027-03-10' }).ok, true, 'its own nights never clash');
  // An overlap that exists today (made in Google Calendar) does not block an edit that keeps it.
  const clash = booking('o2', couple({ ref: '1091', name: 'חופף' }), ['2027-03-10', '2027-03-11']);
  const h2 = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])], others: [clash] });
  assert.equal(edit(h2, 'b1', { checkIn: '2027-03-08' }).ok, true);
});

test('the combined switch: both arrive at 15:00, so it has no reason of its own; a new clash refuses it; in progress the start is kept', () => {
  // Another bride's prep day on 8.3 (08:00–16:00) and a night before + prep day for 9.3, from 15:00 on
  // 8.3: an overlap that exists already (booked under the old hours). The switch to the combined
  // package arrives at the same hour, so it adds no clash there and is not refused for it.
  const prep = booking('p1', bride('bride_day', { checkIn: '2027-03-08', checkOut: '2027-03-09', start: '2027-03-07', end: '2027-03-09', ref: '1095', name: 'אחרת' }), ['2027-03-07', '2027-03-09']);
  const h = harness({ events: [booking('b1', bride('bride_night_day', { estimate: 2650 }), ['2027-03-08', '2027-03-10'])], others: [prep] });
  const r = edit(h, 'b1', { stayType: 'bride_combined', manualPrice: 3500, manualChoice: 'typed' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.reason, undefined, 'no combined_arrival reason any more');
  // A prep day on 10.3, the morning after the wedding night the switch adds: refused, nights only.
  const next = booking('p2', bride('bride_day', { checkIn: '2027-03-10', checkOut: '2027-03-11', start: '2027-03-09', end: '2027-03-11', ref: '1096', name: 'אחרת' }), ['2027-03-09', '2027-03-11']);
  const h2 = harness({ events: [booking('b1', bride('bride_night_day', { estimate: 2650 }), ['2027-03-08', '2027-03-10'])], others: [next] });
  const refused = edit(h2, 'b1', { stayType: 'bride_combined', manualPrice: 3500, manualChoice: 'typed' });
  assert.deepEqual([refused.error, refused.reason], ['unavailable', undefined]);
  // Running (the guest arrived at 15:00 on 8.3): the switch is allowed, the past part is not checked.
  const live = harness({ events: [booking('b1', bride('bride_night_day', { estimate: 2650 }), ['2027-03-08', '2027-03-10'])], others: [prep], now: '2027-03-08T20:00', today: '2027-03-08' });
  const ok = edit(live, 'b1', { stayType: 'bride_combined', manualPrice: 3500, manualChoice: 'typed' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const req = JSON.parse(live.event('b1').extendedProperties.private.request);
  assert.deepEqual([req.stayType, req.switchedAfterStart], ['bride_combined', true]);
  assert.match(live.event('b1').description, /הגעה: 08\.03\.2027 מ-15:00/, 'the texts keep the arrival');
  assert.equal(live.ctx.storedSpan(req, '2027-03-08', '2027-03-10').start, '2027-03-08T15:00', 'the stored span is the combined one (in the past)');
});

test('a name-only edit on a moved couple stay and a moved bride package: dates untouched, every text from the event', () => {
  const movedCouple = booking('c1', couple(), ['2027-03-14', '2027-03-17']);
  const movedBride = booking('b1', bride('bride_combined'), ['2027-03-15', '2027-03-17']);
  const h = harness({ events: [movedCouple, movedBride] });
  const a = edit(h, 'c1', { name: 'דנה לוי' });
  assert.equal(a.ok, true);
  const pc = h.seen.patches.at(-1);
  assert.equal(pc.body.start, undefined, 'no dates written');
  assert.equal(pc.body.end, undefined);
  const reqC = JSON.parse(pc.body.extendedProperties.private.request);
  assert.deepEqual([reqC.checkIn, reqC.checkOut, reqC.nights], ['2027-03-14', '2027-03-17', 3], 'the request normalised to the event');
  assert.match(pc.body.description, /הגעה: 14\.03\.2027/);
  assert.match(decodeURIComponent(a.whatsapp), /14\.03\.2027–17\.03\.2027/);
  const b = edit(h, 'b1', { name: 'כלה לוי' });
  const pb = h.seen.patches.at(-1);
  assert.equal(pb.body.start, undefined);
  assert.equal(JSON.parse(pb.body.extendedProperties.private.request).checkIn, '2027-03-16');
  assert.match(pb.body.description, /תאריך החתונה: 16\.03\.2027/);
  assert.match(decodeURIComponent(b.whatsapp), /חתונה 16\.03\.2027/);
  assert.equal(pb.body.summary, 'שורשים · כלה לוי', 'the title follows a name change');
  assert.equal(edit(h, 'b1', { notes: 'הערה' }).ok, true);
  assert.equal(h.seen.patches.at(-1).body.summary, undefined, 'and only then');
});

test('read-only shapes: a stay change is refused; other edits keep the description of the stretched-before and shortened ones', () => {
  const before = booking('s1', bride('bride_combined'), ['2027-03-07', '2027-03-10']);
  const day = booking('s2', bride('bride_day'), ['2027-03-08', '2027-03-11']);
  const short = booking('s3', bride('bride_combined'), ['2027-03-09', '2027-03-10']);
  const h = harness({ events: [before, day, short] });
  for (const id of ['s1', 's2', 's3']) {
    const card = h.ctx.getBooking_('', id).booking;
    assert.notEqual(card.stayShape, '', id);
    assert.equal(edit(h, id, { extraNights: 1 }).error, 'stay_not_editable', id);
  }
  edit(h, 's1', { name: 'שם' });
  assert.equal(h.seen.patches.at(-1).body.description, undefined, 'stretched before: the description is kept');
  edit(h, 's3', { name: 'שם' });
  assert.equal(h.seen.patches.at(-1).body.description, undefined, 'shortened: the description is kept');
  const r = edit(h, 's2', { name: 'שם' });
  assert.match(h.seen.patches.at(-1).body.description, /עזיבה: 11\.03\.2027 עד 12:00 \(2 לילות\)/, 'a stretched prep day: the event\'s end at 12:00');
  assert.match(decodeURIComponent(r.whatsapp), /יציאה 11\.03\.2027 עד 12:00/);
});

test('not editable: an event made in Google Calendar, a recurring one, a closing', () => {
  const manual = { id: 'e-m1', iCalUID: 'm1', status: 'confirmed', summary: 'אורח', start: { date: '2027-03-09' }, end: { date: '2027-03-10' }, extendedProperties: {} };
  const recurring = { ...booking('r1', couple(), ['2027-03-09', '2027-03-10']), recurringEventId: 'x' };
  const block = { ...booking('k1', couple(), ['2027-03-09', '2027-03-10']), extendedProperties: { shared: { source: 'console', kind: 'block' }, private: {} } };
  const h = harness({ events: [manual, recurring, block] });
  for (const id of ['m1', 'r1', 'k1']) assert.equal(h.ctx.updateBooking_(id, { hash: '', changes: { name: 'x' } }).error, 'not_editable', id);
  assert.equal(h.ctx.updateBooking_('gone', { changes: {} }).error, 'not_found');
});

test('an older booking whose request is in shared properties: the edit moves it to private', () => {
  const req = couple();
  const ev = booking('b1', req, ['2027-03-09', '2027-03-11'], { website: true, shared: { request: JSON.stringify(req), notes: 'ישן' } });
  delete ev.extendedProperties.private.request;
  const h = harness({ events: [ev] });
  assert.equal(edit(h, 'b1', { name: 'דנה ל' }).ok, true);
  const p = h.seen.patches.at(-1);
  assert.deepEqual({ ...p.body.extendedProperties.shared }, { request: null, notes: null });
  assert.equal(h.event('b1').extendedProperties.shared.request, undefined);
  assert.equal(JSON.parse(h.event('b1').extendedProperties.private.request).name, 'דנה ל');
});

test('Google\'s update email only when ticked; an email change removes the old address quietly and invites only the new one', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { attendees: [{ email: 'dana@example.com' }] })] });
  edit(h, 'b1', { notes: 'x' });
  assert.equal(h.seen.patches.at(-1).query.sendUpdates, 'none');
  edit(h, 'b1', { notes: 'y' }, { notifyGuest: true });
  assert.equal(h.seen.patches.at(-1).query.sendUpdates, 'all');
  assert.ok(h.seen.history.some((x) => x.action === 'נשלחה הודעת עדכון מ-Google'));
  const before = h.seen.patches.length;
  const r = edit(h, 'b1', { email: 'new@example.com' }, { notifyGuest: true });
  assert.equal(r.invited, true);
  const [main, invite] = h.seen.patches.slice(before);
  assert.equal(main.query.sendUpdates, 'none', 'the removal never notifies the old address');
  assert.deepEqual(main.body.attendees, []);
  assert.equal(invite.query.sendUpdates, 'all');
  assert.deepEqual(invite.body.attendees, [{ email: 'new@example.com' }]);
  assert.ok(h.seen.history.some((x) => x.action === 'זימון ליומן נשלח'));
  const cleared = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { attendees: [{ email: 'dana@example.com' }] })] });
  edit(cleared, 'b1', { email: '' });
  assert.equal(cleared.seen.patches.length, 1, 'clearing the email is the first PATCH only');
  assert.deepEqual(cleared.seen.patches[0].body.attendees, []);
});

test('a failed invitation: ok with invited false; "invite again" sends the card\'s state with a new requestId and only invites', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { attendees: [{ email: 'dana@example.com' }] })], failInvite: true });
  const r = edit(h, 'b1', { email: 'new@example.com' });
  assert.deepEqual([r.ok, r.invited], [true, false]);
  assert.ok(h.seen.history.some((x) => x.action === 'זימון ליומן לא נשלח'));
  assert.deepEqual(h.event('b1').attendees, [], 'the main PATCH stood');
  const rows = h.seen.history.length;
  // The card reloads (new hash) and sends its own state again.
  const again = edit(h, 'b1', {});
  assert.equal(again.ok, true);
  assert.equal(again.invited, false, 'still failing: said again');
  const fixed = harness({ events: [clone(h.event('b1'))] });
  const third = edit(fixed, 'b1', {});
  assert.deepEqual([third.ok, third.invited, third.retried], [true, true, true]);
  assert.equal(fixed.seen.patches.length, 1, 'the invitation only');
  assert.deepEqual(fixed.seen.patches[0].body.attendees, [{ email: 'new@example.com' }]);
  assert.equal(fixed.lock.takes, 1, 'the attendee mismatch goes to the lock');
  assert.ok(h.seen.history.length > rows);
});

test('the history: one row per changed field with old and new values, and the guest\'s details by field name only', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])] });
  edit(h, 'b1', { checkOut: '2027-03-12', adults: 3, name: 'דנה לוי', phone: '0509999999', email: 'other@example.com', notes: 'סוד', extras: [{ label: 'יין', price: 150 }], discountPct: 10 });
  const rows = h.seen.history.filter((x) => x.action === 'ההזמנה עודכנה');
  const by = Object.fromEntries(rows.map((x) => [x.field, x]));
  assert.deepEqual([by['תאריכים'].old, by['תאריכים'].new], ['09.03.2027–11.03.2027', '09.03.2027–12.03.2027']);
  assert.deepEqual([by['אורחים'].old, by['אורחים'].new], ['2', '3']);
  assert.deepEqual([by['שירותים נוספים'].old, by['שירותים נוספים'].new], ['אין', '1 · ₪150']);
  assert.deepEqual([by['הנחה'].old, by['הנחה'].new], ['0%', '10%']);
  // 2,100 agreed + 1,200 (Thursday) + the third guest's 35% of 3,300 = 1,155 → 4,455; + 150; −10%.
  assert.deepEqual([by['מחיר סופי'].old, by['מחיר סופי'].new], ['₪2,100', '₪4,145']);
  for (const f of ['שם', 'טלפון', 'אימייל', 'הערות']) assert.deepEqual([by[f].old, by[f].new], ['', ''], f);
  const text = JSON.stringify(h.seen.history);
  for (const secret of ['other@example.com', 'dana@example.com', 'סוד', '0509999999', 'דנה לוי']) assert.doesNotMatch(text, new RegExp(secret), secret);
  const log = h.seen.logs.find((x) => x.type === 'booking.updated');
  assert.deepEqual(Object.keys(log.fields).sort(), ['end', 'id', 'nights', 'ref', 'start']);
});

test('prices: the server\'s own figure wins (price_changed), an agreed price is never dropped, a manual total asks first', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])] });
  const changed = edit(h, 'b1', { checkOut: '2027-03-12' }, { final: 3000 });
  assert.deepEqual({ ...changed }, { ok: false, error: 'price_changed', final: 3300 });
  assert.equal(h.seen.patches.length, 0);
  const b = harness({ events: [booking('b1', bride('bride_day_wedding_night'), ['2027-03-08', '2027-03-10'])] });
  assert.equal(edit(b, 'b1', { stayType: 'bride_combined' }).error, 'price_needed', 'the combined package has no list price');
  assert.equal(edit(b, 'b1', { stayType: 'bride_combined', manualPrice: 2750, manualChoice: 'keep' }).ok, true);
  const m = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: 2000, final: 2000, agreed: true } })] });
  assert.equal(edit(m, 'b1', { checkOut: '2027-03-12' }).error, 'manual_choice');
  assert.equal(edit(m, 'b1', { checkOut: '2027-03-12', manualPrice: 3200, manualChoice: 'add' }).ok, true);
  assert.equal(JSON.parse(m.event('b1').extendedProperties.private.pricing).final, 3200);
});

test('a website booking: a name-only edit writes no pricing; a night added goes on top of its estimate, agreed on approval (owner, 19.12)', () => {
  const h = harness({ events: [booking('w1', couple(), ['2027-03-09', '2027-03-11'], { website: true })] });
  edit(h, 'w1', { name: 'דנה ל' });
  assert.equal(h.seen.patches.at(-1).body.extendedProperties.private.pricing, undefined);
  edit(h, 'w1', { checkOut: '2027-03-12' });
  const p = JSON.parse(h.event('w1').extendedProperties.private.pricing);
  assert.deepEqual([p.base, p.addedNights, p.final, p.agreed], [2100, 1200, 3300, true]);
  assert.equal(JSON.parse(h.event('w1').extendedProperties.private.request).estimate, 2100, 'a website booking keeps its site estimate');
  const card = h.ctx.getBooking_('', 'w1').booking;
  assert.deepEqual([card.priceNow, card.priceAgreed, card.estimate], [3300, true, 2100]);
});

test('checkEdit: the price, the conflicts (nothing expired, no lock), the nights and the summary rows without a price', () => {
  const other = booking('o1', couple({ ref: '1090', name: 'אחר' }), ['2027-03-11', '2027-03-12']);
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])], others: [other] });
  let expired = 0;
  const realBlocking = h.ctx.blockingEvents_;
  h.ctx.blockingEvents_ = (a, b, opts) => { if (opts.expireStale) expired++; return realBlocking(a, b, opts); };
  const { changes } = form(h, 'b1');
  const r = h.ctx.checkEdit_('b1', { changes: { ...changes, checkOut: '2027-03-12', extras: [{ label: 'יין', price: 150 }] } });
  assert.deepEqual([r.ok, [...r.conflicts], r.nights, r.price.pricing.final], [true, ['2027-03-11'], 3, 3450]);
  assert.equal(expired, 0);
  assert.equal(h.lock.takes, 0);
  const text = r.rows.map((x) => x.join(' ')).join(' ');
  assert.match(text, /עזיבה 12\.03\.2027|12\.03\.2027/);
  assert.doesNotMatch(text, /₪|יין|3,450/);
  assert.equal(h.ctx.checkEdit_('b1', { changes: { ...changes, email: 'bad' } }).fields.email, 'invalid');
});

test('the card: hash, the price now, the stored pricing and what may change', () => {
  const h = harness({ events: [booking('b1', bride('bride_combined'), ['2027-03-08', '2027-03-11'], { pricing: { base: 3600, addedNights: 1050, extras: [], discountPct: 0, manualPrice: null, final: 4650, agreed: true } })] });
  const card = h.ctx.getBooking_('1002').booking;
  assert.deepEqual([card.priceNow, card.priceAgreed, card.estimate, card.agreedPrice, card.editable, card.stayShape, card.extraNights, card.nights], [4650, true, 2750, 4650, true, '', 1, 3]);
  assert.deepEqual({ ...card.edit }, { stayType: 'bride_combined', checkIn: W, checkOut: '', extraNights: 1, adults: 2, participants: 4, name: 'כלה בדיקה', phone: '0507654321', email: '', notes: '' });
  assert.equal(typeof card.hash, 'string');
  assert.equal(card.started, false);
});

test('a pending request\'s limited edit: name, contact, notes and an agreed price; the texts rewritten; history by field name', () => {
  const req = couple({ ref: '1050', estimate: 2100 });
  const { notes, ...rest } = req;
  const ev = { id: 'e-q1', iCalUID: 'q1', status: 'confirmed', summary: '⏳ דנה כהן · אירוח זוגי בוטיק', description: 'הערכת מחיר: ... · מחיר השתנה', start: { date: '2027-03-09' }, end: { date: '2027-03-11' }, extendedProperties: { shared: { request: JSON.stringify(rest), ref: '1050', status: 'pending', createdAt: new Date().toISOString() } } };
  const h = harness({ requests: [ev] });
  const hash = h.ctx.requestHash_(ev.extendedProperties.shared);
  const r = h.ctx.updateRequest_('q1', { hash, changes: { name: 'דנה לוי', phone: '0509999999', agreedPrice: 1900 } });
  assert.equal(r.ok, true, JSON.stringify(r));
  const written = h.reqCal.get('q1');
  assert.equal(written.summary, '⏳ דנה לוי · אירוח זוגי בוטיק', 'only the name changes in the title; the pending mark stays');
  assert.match(written.description, /שם: דנה לוי/);
  assert.doesNotMatch(written.description, /מחיר השתנה/, 'the original price-note line is dropped');
  assert.equal(written.extendedProperties.shared.agreedPrice, '1900');
  assert.equal(r.hash, h.ctx.requestHash_(written.extendedProperties.shared));
  assert.deepEqual(h.seen.history.map((x) => [x.action, x.field, x.old, x.new]), [['הבקשה עודכנה', 'שם', '', ''], ['הבקשה עודכנה', 'טלפון', '', ''], ['הבקשה עודכנה', 'מחיר מוסכם', '', '']]);
  assert.equal(h.ctx.updateRequest_('q1', { hash, changes: { name: 'דנה לוי', phone: '0509999999', agreedPrice: 1900 } }).unchanged, true, 'a retry');
  assert.equal(h.ctx.updateRequest_('q1', { hash, changes: { name: 'שוב' } }).error, 'stale');
  assert.equal(h.ctx.updateRequest_('q1', { hash: r.hash, changes: { agreedPrice: 1.5 } }).fields.agreedPrice, 'invalid');
  assert.equal(h.ctx.updateRequest_('q1', { hash: r.hash, changes: { email: 'x' } }).fields.email, 'invalid');
  h.reqCal.get('q1').extendedProperties.shared.status = 'expired';
  h.reqCal.get('q1').summary = '⌛ פג תוקף · דנה לוי · אירוח זוגי בוטיק';
  const expired = h.ctx.updateRequest_('q1', { hash: r.hash, changes: { name: 'שוב' } });
  assert.equal(expired.ok, true, 'a request whose hold ran out may still be approved, and edited');
  assert.equal(h.reqCal.get('q1').summary, '⌛ פג תוקף · שוב · אירוח זוגי בוטיק', 'its expired mark kept as read');
  h.reqCal.get('q1').extendedProperties.shared.status = 'declined';
  assert.equal(h.ctx.updateRequest_('q1', { hash: expired.hash, changes: { name: 'שוב ושוב' } }).error, 'not_pending', 'anything else is decided');
  assert.equal(h.ctx.updateRequest_('nope', { changes: {} }).error, 'not_found');
});

test('a request\'s email or phone change updates its hold reminder: unclaimed lines recomputed, last4 updated, claims left alone', () => {
  const req = couple({ ref: '1051', email: '' });
  const { notes, ...rest } = req;
  const ev = { id: 'e-q2', iCalUID: 'q2', status: 'confirmed', summary: '⏳ דנה כהן · אירוח זוגי בוטיק', start: { date: '2027-03-09' }, end: { date: '2027-03-11' }, extendedProperties: { shared: { request: JSON.stringify(rest), ref: '1051', status: 'pending', createdAt: new Date().toISOString() } } };
  const h = harness({ requests: [ev] });
  const line = (extra) => JSON.stringify({ ref: '1051', last4: '4567', createdAt: 'x', remindAt: 1, holdEnd: 2, email: 'none', whatsapp: 'not_sent:bad_number', claimedAt: 0, ...extra });
  h.props.setProperty('hr:q2', line());
  const hash = h.ctx.requestHash_(ev.extendedProperties.shared);
  assert.equal(h.ctx.updateRequest_('q2', { hash, changes: { email: 'new@example.com', phone: '0521112233' } }).ok, true);
  assert.deepEqual(JSON.parse(h.props.getProperty('hr:q2')), { ...JSON.parse(line()), email: 'pending', whatsapp: 'pending', last4: '2233' });
  h.props.setProperty('hr:q2', line({ whatsapp: 'claimed', email: 'sent' }));
  const again = h.ctx.requestHash_(h.reqCal.get('q2').extendedProperties.shared);
  assert.equal(h.ctx.updateRequest_('q2', { hash: again, changes: { phone: '0533334444' } }).ok, true);
  assert.deepEqual(JSON.parse(h.props.getProperty('hr:q2')), { ...JSON.parse(line()), email: 'sent', whatsapp: 'claimed', last4: '4444' }, 'no second send');
  assert.equal(h.lock.takes, 2, 'inside the one lock');
});

test('approval: the card\'s price wins, a cleared one ("none") stores none, else the request\'s shared price', () => {
  const run = (cardPrice, sharedTag) => {
    const cache = new Map();
    const h = harness();
    h.ctx.CacheService = { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) };
    h.ctx.Utilities = { base64EncodeWebSafe: (b) => String(b), computeDigest: (_a, s) => s, DigestAlgorithm: { SHA_256: 'sha' } };
    const req = couple({ ref: '1060', email: '' });
    h.ctx.requestIsLive_ = () => true;
    h.ctx.findBookingByRef_ = () => null;
    h.ctx.conflictsFor_ = () => [];
    h.ctx.forgetReminder_ = () => {};
    h.ctx.recordDecision_ = () => {};
    h.ctx.testFailRequestDeleteOnce_ = () => {};
    h.ctx.calendar_ = () => ({ getEventById: () => ({ getTag: (k) => (k === 'request' ? JSON.stringify(req) : k === 'agreedPrice' ? sharedTag : null), deleteEvent() {} }) });
    h.ctx.decideAndRecord_('approve', 'rq', false, 'console', cardPrice === undefined ? {} : { agreedPrice: cardPrice });
    const priv = h.seen.posts[0].body.extendedProperties.private;
    return priv.pricing ? JSON.parse(priv.pricing).final : null;
  };
  assert.equal(run(2500, '1900'), 2500, 'the approval card wins');
  assert.equal(run(undefined, '1900'), 1900, 'no price on the card (an email link, the sheet, an old page): the shared one');
  assert.equal(run('none', '1900'), null, 'cleared on the card: none stored');
  assert.equal(run(undefined, 'abc'), null, 'a bad shared tag is ignored');
  assert.equal(run(undefined, null), null);
});

test('manual creation: kind phone, the origin, the server\'s own price from the list, estimate = final, history with the origin\'s kind only', () => {
  const h = harness();
  h.ctx.newRef_ = () => '1070';
  h.ctx.conflictsFor_ = () => [];
  const base = { kind: 'phone', start: '2027-03-09', end: '2027-03-11', stayType: 'couple', name: 'טל בדיקה', phone: '0501111111', email: '', adults: 2, note: '' };
  const r = h.ctx.closeDates_({ ...base, origin: 'whatsapp', originNote: 'קבוצת כלות', useListPrice: true, price: 1, discountPct: 10 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const body = h.seen.posts[0].body;
  assert.equal(body.extendedProperties.shared.kind, 'phone', 'cancelling, search and older pages rely on it');
  const priv = body.extendedProperties.private;
  assert.deepEqual([priv.origin, priv.originNote], ['whatsapp', 'קבוצת כלות']);
  assert.deepEqual({ ...JSON.parse(priv.pricing) }, { base: 2100, addedNights: 0, extras: [], discountPct: 10, manualPrice: null, final: 1890, agreed: true }, 'quoted by the server itself, not the typed 1');
  assert.equal(JSON.parse(priv.request).estimate, 1890);
  assert.deepEqual(h.seen.history[0], { ref: '1070', id: 'new', action: 'הזמנה ידנית נשמרה', field: 'מקור', old: '', new: 'WhatsApp' });
  assert.doesNotMatch(JSON.stringify(h.seen.history), /קבוצת כלות/, 'never the origin note');
  assert.doesNotMatch(body.description + body.summary, /קבוצת|₪/);
  assert.match(decodeURIComponent(r.whatsapp), /נקבעה/);
  const none = harness();
  none.ctx.newRef_ = () => '1071';
  none.ctx.conflictsFor_ = () => [];
  const held = none.ctx.closeDates_({ ...base, price: '' });
  assert.match(decodeURIComponent(held.whatsapp), /שמרנו עבורכם את התאריכים/, 'no price: the dates are held');
  const p = JSON.parse(none.seen.posts[0].body.extendedProperties.private.pricing);
  assert.deepEqual([p.base, p.final, p.agreed], [null, null, false]);
  assert.equal(JSON.parse(none.seen.posts[0].body.extendedProperties.private.request).estimate, 0);
  const content = none.ctx.summaryContent_(JSON.parse(none.seen.posts[0].body.extendedProperties.private.request), { source: 'console', pricing: none.seen.posts[0].body.extendedProperties.private.pricing });
  assert.equal(content.lines[1], 'שמרנו עבורכם את התאריכים בשורשים. הפרטים מופיעים למטה.');
  assert.equal(none.seen.history[0].new, 'טלפון', 'an older page: a phone booking');
});

test('a manual booking\'s summary history row carries its event id', () => {
  const h = harness();
  h.ctx.newRef_ = () => '1072';
  h.ctx.conflictsFor_ = () => [];
  h.ctx.closeDates_({ kind: 'phone', start: '2027-03-09', end: '2027-03-10', stayType: 'couple', name: 'טל', phone: '0501111111', email: 'tal@example.com', adults: 2, price: 900, note: '', sendSummary: true });
  assert.equal(h.seen.summaries[0].item.iCalUID, 'new');
});

test('cancelling: the fee and the log\'s price cell come from the price now (agreed, with its discount), and the text from the event', () => {
  const pricing = { base: 4000, addedNights: 0, extras: [], discountPct: 10, manualPrice: null, final: 3600, agreed: true };
  const ev = booking('b1', bride('bride_day_wedding_night'), ['2027-03-08', '2027-03-11'], { pricing });
  const h = harness({ events: [ev], now: '2027-03-05T10:00', today: '2027-03-05' });
  const rows = [];
  h.ctx.cancellationsLog_ = () => ({ appendRow: (row) => rows.push(row), getLastRow: () => 2, deleteRow() {}, getRange: () => ({ setValue() {} }) });
  h.ctx.calendarCall_ = () => ({});
  h.ctx.findBooking_ = () => clone(ev);
  const r = h.ctx.cancelBooking_('b1', { by: 'guest', notify: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.fee.fee, 3600, 'under 7 days: 100% of the price now');
  assert.equal(r.estimated, false);
  assert.equal(rows[0][9], "'₪3,600 (מוסכם, הנחה 10%)", 'as text (text_)');
  assert.equal(rows[0][8], 2, 'the nights include the extra night');
  assert.match(decodeURIComponent(r.whatsapp), /יציאה 11\.03\.2027 עד 12:00/);
  assert.equal(h.ctx.cancelPriceCell_({ amount: 2100, agreed: false }, null), '₪2,100 (הערכה)');
  assert.equal(h.ctx.cancelPriceCell_({ amount: null, agreed: false }, null), '');
});

test('the readers count derived nights; the list shows the price now and the origin', () => {
  const h = harness();
  const req = bride('bride_combined');
  assert.equal(h.ctx.stayedNights_(req, { start: '2027-03-08', end: '2027-03-12', nights: 4 }), 4);
  assert.equal(h.ctx.stayedNights_(bride('bride_day'), { start: '2027-03-08', end: '2027-03-11', nights: 3 }), 2, 'a stretched prep day: the wedding night and the next');
  const lines = h.ctx.stayLines_(req, { start: '2027-03-08', end: '2027-03-12' });
  assert.ok(lines.includes('עזיבה: 12.03.2027 עד 12:00 (4 לילות)'), lines.join(' | '));
  assert.ok(h.ctx.stayLines_(req).includes('עזיבה: 10.03.2027 עד 12:00 (למחרת החתונה, שני לילות)'), 'without a range: the request\'s own dates');
  assert.equal(h.ctx.stayDatesShort_(req, { start: '2027-03-08', end: '2027-03-12' }), 'חתונה 09.03.2027 · הגעה 08.03.2027 15:00 · יציאה 12.03.2027 עד 12:00');
});

test('the console routes the edit ops: the preview read-only, the edits once per requestId', () => {
  const h = harness();
  const once = [];
  h.ctx.consoleOnce_ = (op, id, fn) => { once.push(op); return fn(); };
  h.ctx.checkEdit_ = () => ({ ok: true, preview: true });
  h.ctx.updateBooking_ = (id, args) => ({ ok: true, id, hash: args.hash });
  h.ctx.updateRequest_ = () => ({ ok: true, ref: '1' });
  assert.equal(h.ctx.consoleCall_({ op: 'checkEdit', id: 'b1', args: {} }).preview, true);
  assert.equal(h.ctx.consoleCall_({ op: 'updateBooking', id: 'b1', args: { requestId: 'abcdefgh1', hash: 'h' } }).hash, 'h');
  assert.equal(h.ctx.consoleCall_({ op: 'updateRequest', id: 'q1', args: { requestId: 'abcdefgh2' } }).ok, true);
  assert.deepEqual(once, ['updateBooking', 'updateRequest']);
});

test('the console overview: the price now and its fee preview from the stored pricing, the origin; a request\'s agreed price and hash', () => {
  const pricing = { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: 1500, agreed: true };
  const phone = booking('b1', couple(), ['2027-03-09', '2027-03-11'], { pricing, priv: { origin: 'whatsapp' } });
  const site = booking('w1', couple({ ref: '1003' }), ['2027-03-20', '2027-03-22'], { website: true });
  const req = couple({ ref: '1004' });
  const { notes, ...rest } = req;
  const pending = { id: 'e-q1', iCalUID: 'q1', summary: '⏳ x', start: { date: '2027-04-01' }, end: { date: '2027-04-03' }, extendedProperties: { shared: { request: JSON.stringify(rest), ref: '1004', status: 'pending', createdAt: new Date().toISOString(), agreedPrice: '1900' } } };
  const h = harness({ events: [phone, site], now: '2027-03-05T10:00', today: '2027-03-05' });
  h.ctx.listEvents_ = () => ({ bookings: [clone(phone), clone(site)], requests: [clone(pending)], channels: [] });
  const d = h.ctx.adminData_();
  const [a, b] = d.bookings;
  assert.deepEqual([a.priceNow, a.priceAgreed, a.agreedPrice, a.origin, a.cancelFees.guest.fee], [1500, true, 1500, 'whatsapp', 1500], 'under 7 days: 100% of the price now');
  assert.deepEqual([b.priceNow, b.priceAgreed, b.agreedPrice, b.origin], [2100, true, 0, ''], 'an approved website booking: its estimate is agreed (owner, 19.12)');
  assert.deepEqual([d.requests[0].agreedPrice, d.requests[0].hash], [1900, h.ctx.requestHash_(pending.extendedProperties.shared)]);
});

test('a guest the owner removed in Google Calendar is not re-added by a retried name save; only a changed address waits for its invitation', () => {
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'])] });
  const { card, changes } = form(h, 'b1');
  const args = { hash: card.hash, changes: { ...changes, name: 'דנה ב' } };
  assert.equal(h.ctx.updateBooking_('b1', args).ok, true);
  const again = h.ctx.updateBooking_('b1', args);
  assert.deepEqual([again.ok, again.retried, again.invited], [true, true, undefined]);
  assert.equal(h.seen.patches.filter((p) => p.body.attendees).length, 0, 'no invitation');
  // An email change records the old address as the last one invited, then the new one once invited.
  const c = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { attendees: [{ email: 'dana@example.com' }] })] });
  edit(c, 'b1', { email: 'new@example.com' });
  assert.equal(c.event('b1').extendedProperties.private.invitedEmail, 'new@example.com');
  c.event('b1').attendees = [];
  const later = edit(c, 'b1', { notes: 'x' });
  assert.equal(later.invited, undefined, 'removed in Google Calendar after the invitation: left as it is');
  assert.equal(edit(c, 'b1', {}).invited, undefined);
});

test('read-only shapes: a notes edit changes only the notes line of the description', () => {
  const desc = 'סוג האירוח: x\nשורה שהמארחת כתבה ביומן\nהערות: ישן\n\nכתובת: משק\nמספר הזמנה: 1002';
  const ev = { ...booking('s1', bride('bride_combined', { notes: 'ישן' }), ['2027-03-07', '2027-03-10']), description: desc };
  const h = harness({ events: [ev] });
  edit(h, 's1', { notes: 'חדש' });
  assert.equal(h.event('s1').description, desc.replace('הערות: ישן', 'הערות: חדש'));
  edit(h, 's1', { notes: '' });
  assert.equal(h.event('s1').description, 'סוג האירוח: x\nשורה שהמארחת כתבה ביומן\n\nכתובת: משק\nמספר הזמנה: 1002', 'cleared: the line goes');
  edit(h, 's1', { notes: 'שוב' });
  assert.equal(h.event('s1').description, 'סוג האירוח: x\nשורה שהמארחת כתבה ביומן\nהערות: שוב\n\nכתובת: משק\nמספר הזמנה: 1002', 'added before the address');
  assert.equal(h.ctx.notesInDescription_('א<br>הערות: ישן<br><br>כתובת: ב', 'ישן', 'ח<ד'), 'א<br>הערות: ח&lt;ד<br><br>כתובת: ב', 'an HTML description');
});

test('a pending request opened from search shows its agreed price', () => {
  const req = couple({ ref: '1080' });
  const { notes, ...rest } = req;
  const ev = { id: 'e-q9', iCalUID: 'q9', summary: '⏳ x', start: { date: '2027-03-09' }, end: { date: '2027-03-11' }, extendedProperties: { shared: { request: JSON.stringify(rest), ref: '1080', status: 'pending', createdAt: new Date().toISOString(), agreedPrice: '1900' } } };
  const h = harness();
  h.ctx.listEvents_ = () => ({ bookings: [], requests: [clone(ev)], channels: [] });
  h.ctx.cancelledRows_ = () => [];
  const card = h.ctx.getBooking_('1080').booking;
  assert.deepEqual([card.priceNow, card.priceAgreed, card.agreedPrice], [1900, true, 1900]);
});

test('a failed invitation stays pending on the card until it goes out; the invitation keeps the other attendees\' entries', () => {
  const others = [{ email: 'dana@example.com', responseStatus: 'accepted' }, { email: 'friend@example.com', responseStatus: 'accepted' }];
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { attendees: others })], failInvite: true });
  const r = edit(h, 'b1', { email: 'new@example.com' });
  assert.equal(r.invited, false);
  assert.equal(h.ctx.getBooking_('', 'b1').booking.invitePending, true, 'still offered after the result is closed');
  const fixed = harness({ events: [clone(h.event('b1'))] });
  edit(fixed, 'b1', {});
  assert.deepEqual(fixed.seen.patches[0].body.attendees, [{ email: 'friend@example.com', responseStatus: 'accepted' }, { email: 'new@example.com' }], 'the friend\'s entry kept as it was');
  assert.equal(fixed.ctx.getBooking_('', 'b1').booking.invitePending, false);
  const plain = harness({ events: [booking('b2', couple({ ref: '1005' }), ['2027-03-09', '2027-03-11'])] });
  assert.equal(plain.ctx.getBooking_('', 'b2').booking.invitePending, false, 'an email never changed: nothing pending');
  const cased = harness({ events: [booking('b3', couple({ ref: '1006', email: 'New@Example.com' }), ['2027-03-09', '2027-03-11'], { priv: { invitedEmail: 'new@example.com' } })] });
  assert.equal(cased.ctx.getBooking_('', 'b3').booking.invitePending, false, 'case-insensitive');
});

test('a manual booking asked for the list\'s price is refused when there is no list price to quote', () => {
  const h = harness({ list: null });
  h.ctx.newRef_ = () => '1090';
  h.ctx.conflictsFor_ = () => [];
  const r = h.ctx.closeDates_({ kind: 'phone', start: '2027-03-09', end: '2027-03-10', stayType: 'couple', name: 'טל', phone: '0501111111', email: '', adults: 2, price: 1050, useListPrice: true, note: '' });
  assert.deepEqual({ ...r }, { ok: false, error: 'price_needed' });
  assert.equal(h.seen.posts.length, 0);
  const combined = harness();
  combined.ctx.conflictsFor_ = () => [];
  assert.equal(combined.ctx.closeDates_({ kind: 'phone', start: '2027-03-08', end: '2027-03-10', stayType: 'bride_combined', name: 'כלה', phone: '0501111111', email: '', adults: 2, price: 1, useListPrice: true, note: '' }).error, 'price_needed', 'the package has no list price');
});

test('the notes line is found in an escaped HTML description; one that can\'t be found has the description rebuilt', () => {
  const ctx = harness().ctx;
  const html = 'א<br>הערות:&nbsp;&quot;מאוחר&quot; &amp; שקט<br><br>כתובת: ב';
  assert.equal(ctx.notesInDescription_(html, '"מאוחר" & שקט', 'מוקדם'), 'א<br>הערות: מוקדם<br><br>כתובת: ב');
  assert.equal(ctx.notesInDescription_("א<br>הערות: it&#39;s<br>כתובת", "it's", ''), 'א<br>כתובת');
  assert.equal(ctx.notesInDescription_('א\nשונה ביד\n\nכתובת: ב', 'ישן', '', () => 'נבנה מחדש'), 'נבנה מחדש', 'cleared, the old line not there: rebuilt');
  assert.equal(ctx.notesInDescription_('א\nשונה ביד', 'ישן', 'חדש', () => 'נבנה מחדש'), 'נבנה מחדש', 'never two notes lines');
});

test('an email change writes back the other attendees\' whole entries (read in full, not masked to emails)', () => {
  const attendees = [{ email: 'dana@example.com', responseStatus: 'accepted' }, { email: 'friend@example.com', responseStatus: 'accepted', displayName: 'חברה', optional: true, additionalGuests: 1, comment: 'מגיעה' }];
  const h = harness({ events: [booking('b1', couple(), ['2027-03-09', '2027-03-11'], { attendees })] });
  assert.equal(edit(h, 'b1', { email: 'new@example.com' }).invited, true);
  const [main, invite] = h.seen.patches;
  assert.deepEqual(main.body.attendees, [attendees[1]], 'the old address out, the friend\'s entry whole');
  assert.deepEqual(invite.body.attendees, [attendees[1], { email: 'new@example.com' }]);
});

test('a booking without an email that gets one: the last address invited is "none" (stored as -), and its invitation is pending until sent', () => {
  const h = harness({ events: [booking('b1', couple({ email: '' }), ['2027-03-09', '2027-03-11'])], failInvite: true });
  assert.equal(edit(h, 'b1', { email: 'new@example.com' }).invited, false);
  assert.equal(h.event('b1').extendedProperties.private.invitedEmail, '-');
  assert.equal(h.ctx.getBooking_('', 'b1').booking.invitePending, true);
  const fixed = harness({ events: [clone(h.event('b1'))] });
  assert.equal(edit(fixed, 'b1', {}).invited, true, 'the retry invites it');
  assert.equal(fixed.ctx.getBooking_('', 'b1').booking.invitePending, false);
  const cleared = harness({ events: [booking('b2', couple({ ref: '1007' }), ['2027-03-09', '2027-03-11'], { priv: { invitedEmail: '-' } })] });
  assert.equal(cleared.ctx.getBooking_('', 'b2').booking.invitePending, true);
});

test('stored text with spaces or CRLF is not a change: no title, notes or history rows from it', () => {
  const h = harness({ events: [booking('b1', couple({ name: ' דנה כהן ', notes: 'שורה\r\nשנייה' }), ['2027-03-09', '2027-03-11'])] });
  edit(h, 'b1', { adults: 3 });
  const p = h.seen.patches.at(-1);
  assert.equal(p.body.summary, undefined);
  assert.deepEqual(h.seen.history.map((x) => x.field), ['אורחים', 'מחיר סופי']);
});

test('a request\'s title is rewritten only for a new name, with the mark of its state from its status', () => {
  const req = couple({ ref: '1085' });
  const { notes, ...rest } = req;
  const ev = { id: 'e-q5', iCalUID: 'q5', status: 'confirmed', summary: 'כותרת שהמארחת שינתה', start: { date: '2027-03-09' }, end: { date: '2027-03-11' }, extendedProperties: { shared: { request: JSON.stringify(rest), ref: '1085', status: 'pending', createdAt: new Date().toISOString() } } };
  const h = harness({ requests: [ev] });
  const first = h.ctx.updateRequest_('q5', { hash: h.ctx.requestHash_(ev.extendedProperties.shared), changes: { phone: '0509999999' } });
  assert.equal(first.ok, true);
  assert.equal(h.seen.patches.at(-1).body.summary, undefined, 'no new name: the title is left alone');
  const second = h.ctx.updateRequest_('q5', { hash: first.hash, changes: { name: 'דנה לוי' } });
  assert.equal(h.reqCal.get('q5').summary, '⏳ דנה לוי · אירוח זוגי בוטיק', 'the pending mark from the status');
  h.reqCal.get('q5').extendedProperties.shared.status = 'expired';
  h.ctx.updateRequest_('q5', { hash: second.hash, changes: { name: 'דנה כהן' } });
  assert.equal(h.reqCal.get('q5').summary, '⌛ פג תוקף · דנה כהן · אירוח זוגי בוטיק', 'the expired mark from the status');
});

test('read-only shapes: a guests or participants change replaces only those lines of the description', () => {
  const desc = 'סוג האירוח: x\nשורה שהמארחת כתבה\nמספר אורחים: 2\nמשתתפי יום (כולל הכלה, מלוות ואנשי מקצוע): 4\n\nכתובת: משק\nמספר הזמנה: 1002';
  const ev = { ...booking('s1', bride('bride_combined'), ['2027-03-07', '2027-03-10']), description: desc };
  const h = harness({ events: [ev] });
  edit(h, 's1', { adults: 3, participants: 5 });
  assert.equal(h.event('s1').description, desc.replace('מספר אורחים: 2', 'מספר אורחים: 3').replace('מקצוע): 4', 'מקצוע): 5'));
  edit(h, 's1', { participants: 0 });
  assert.equal(h.event('s1').description, 'סוג האירוח: x\nשורה שהמארחת כתבה\nמספר אורחים: 3\n\nכתובת: משק\nמספר הזמנה: 1002', 'no participants: the line goes');
  edit(h, 's1', { name: 'שם' });
  assert.equal(h.seen.patches.at(-1).body.description, undefined, 'a name edit leaves it alone');
});

test('read-only shapes: a participants line added goes before the notes line, as the stay lines order them', () => {
  const desc = 'סוג האירוח: x\nמספר אורחים: 2\nהערות: מאוחר\n\nכתובת: משק';
  const ev = { ...booking('s1', bride('bride_combined', { participants: 0, notes: 'מאוחר' }), ['2027-03-07', '2027-03-10']), description: desc };
  const h = harness({ events: [ev] });
  edit(h, 's1', { participants: 3 });
  assert.equal(h.event('s1').description, 'סוג האירוח: x\nמספר אורחים: 2\nמשתתפי יום (כולל הכלה, מלוות ואנשי מקצוע): 3\nהערות: מאוחר\n\nכתובת: משק');
});

test('an address set back to one invited before, whose invitation then fails, is still invited by the retry', () => {
  const h = harness({ events: [booking('b1', couple({ email: 'a@example.com' }), ['2027-03-09', '2027-03-11'], { attendees: [{ email: 'a@example.com' }] })] });
  assert.equal(edit(h, 'b1', { email: 'b@example.com' }).invited, true);
  assert.equal(h.event('b1').extendedProperties.private.invitedEmail, 'b@example.com');
  const back = harness({ events: [clone(h.event('b1'))], failInvite: true });
  assert.equal(edit(back, 'b1', { email: 'a@example.com' }).invited, false);
  assert.equal(back.event('b1').extendedProperties.private.invitedEmail, '-', 'the new address waits for its invitation');
  assert.equal(back.ctx.getBooking_('', 'b1').booking.invitePending, true);
  const retry = harness({ events: [clone(back.event('b1'))] });
  assert.equal(edit(retry, 'b1', {}).invited, true, 'not taken for invited because it was once');
  assert.deepEqual(retry.event('b1').attendees, [{ email: 'a@example.com' }]);
});

test('edit conflicts are footprints: a running stay drops the closed zones already past and clips the rest to now', () => {
  const h = harness();
  // A guest on the evening before a prep day: it meets only the prep day's hold (16:00 to 08:00).
  h.ctx.blockingEvents_ = () => [{ allDay: false, start: '2027-03-08T17:00', end: '2027-03-08T18:00' }];
  const old = { start: '2027-03-09T08:00', end: '2027-03-09T16:00', closed: [] };
  const next = { start: '2027-03-09T08:00', end: '2027-03-10T12:00', closed: [{ start: '2027-03-08T16:00', end: '2027-03-09T08:00' }, { start: '2027-03-10T12:00', end: '2027-03-10T15:00' }] };
  assert.deepEqual([...h.ctx.editConflicts_(old, next, 'b1', '2027-03-01T10:00', false).nights], ['2027-03-08'], 'before the stay: the hold counts');
  assert.deepEqual([...h.ctx.editConflicts_(old, next, 'b1', '2027-03-09T10:00', false).nights], [], 'running: the hold is past');
  // A guest at 13:00 on the departure day meets the cleaning, which is still ahead.
  h.ctx.blockingEvents_ = () => [{ allDay: false, start: '2027-03-10T13:00', end: '2027-03-10T14:00' }];
  assert.deepEqual([...h.ctx.editConflicts_(old, next, 'b1', '2027-03-09T10:00', false).nights], ['2027-03-09']);
});

test('an estimate-only website booking whose estimate is not today\'s list quote: the page and the server price a date edit the same, and it saves (owner, 19.12)', () => {
  const h = harness({ events: [booking('w2', couple({ estimate: 1900 }), ['2027-03-09', '2027-03-11'], { website: true })] });
  const { card, changes } = form(h, 'w2');
  assert.equal(card.estimateAgreed, true);
  assert.equal(card.pricing, null);
  // the page's preview, as admin/index.html editCurrent and estimateAgreed seed it
  const pageCurrent = { req: card.request, range: card.range, pricing: card.pricing || null, estimate: Number(card.estimate) || 0, consoleBooking: card.estimateAgreed };
  const target = { ...changes, checkOut: '2027-03-12' };
  const v = h.ctx.validateEdit({ req: card.request, range: card.range, shape: card.stayShape }, target, { today: '2027-01-01', now: '2027-01-01T10:00' });
  const page = priceEdit(h.ctx.currentPrices_('').prices, pageCurrent, { req: v.req, range: v.range }, target.extras, target.discountPct, target.manualPrice, {});
  const r = h.ctx.updateBooking_('w2', { hash: card.hash, changes: target, requestId: 'r-w2' });
  assert.equal(r.ok, true, r.error);
  const p = JSON.parse(h.event('w2').extendedProperties.private.pricing);
  assert.equal(p.final, page.pricing.final, 'the same price on the page and on the server');
  assert.deepEqual([p.base, p.final, p.agreed], [1900, 1900 + 1200, true], 'the night goes on top of the agreed estimate');
  assert.equal(seedPricing(null, 1900, card.estimateAgreed).agreed, true);
});

test('a phone booking saved without a price stays "dates held" after a stay edit re-quotes it', () => {
  const h = harness({ events: [booking('c2', couple({ estimate: 0 }), ['2027-03-09', '2027-03-11'])] });
  edit(h, 'c2', { checkOut: '2027-03-12' });
  const ev = h.event('c2');
  const p = JSON.parse(ev.extendedProperties.private.pricing);
  assert.equal(p.agreed, false);
  const card = h.ctx.getBooking_('', 'c2').booking;
  assert.equal(card.priceAgreed, false, 'a list quote the owner never set is not agreed');
  const req = JSON.parse(ev.extendedProperties.private.request);
  const props = { ...ev.extendedProperties.shared, ...ev.extendedProperties.private };
  assert.match(h.ctx.summaryContent_(req, props).lines[1], /^שמרנו עבורכם את התאריכים/);
});

test('a website booking\'s summary email: "אושרה" on its estimate, "שמחים לאשר" once an edit stores its agreed price, never a price', () => {
  const h = harness({ events: [booking('w3', couple(), ['2027-03-09', '2027-03-11'], { website: true })] });
  const opening = () => {
    const ev = h.event('w3');
    return h.ctx.summaryContent_(JSON.parse(ev.extendedProperties.private.request), { ...ev.extendedProperties.shared, ...ev.extendedProperties.private }).lines[1];
  };
  assert.equal(opening(), 'ההזמנה שלכם בשורשים אושרה. הפרטים מופיעים למטה.');
  edit(h, 'w3', { checkOut: '2027-03-12' });
  assert.equal(opening(), 'שמחים לאשר את ההזמנה שלכם בשורשים. הפרטים מופיעים למטה.');
});

test('a pending request, as requestProps_ stores it, keeps its estimate as an estimate', () => {
  const h = harness();
  const req = couple({ estimate: 3800 });
  const parts = h.ctx.requestProps_(req, '', '2026-12-19T08:00:00Z');
  const props = parts.shared ? { ...parts.shared, ...(parts.private || {}) } : parts;
  assert.equal(h.ctx.approvedBooking_(props), false);
  assert.deepEqual({ ...h.ctx.priceOf_(req, props) }, { amount: 3800, agreed: false });
});
