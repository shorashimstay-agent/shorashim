// Mail.js: production always sends its emails and passes Calendar's sendUpdates as asked; staging
// records every message (checked as MailApp would) and every Calendar write's sendUpdates for the
// regression suite (testMailbox, testCalendarWrites), sends nothing and tells Calendar 'none'. Run in
// Node with stand-ins for MailApp, UrlFetchApp, the lock and the script cache.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));

function load(testHooks, { lockWon = true } = {}) {
  const sent = [];
  const fetched = [];
  const cache = new Map();
  const props = new Map();
  let clock = Date.parse('2026-12-16T10:00:00Z');
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { ownerEmail: 'owner@example.com', notifyEmail: 'notify@example.com', testHooks, calendars: { bookings: 'cal@group' } },
    MailApp: { sendEmail: (o) => sent.push(o), getRemainingDailyQuota: () => -1 },
    UrlFetchApp: {
      fetch: (url, params) => {
        fetched.push({ url, params });
        return { getResponseCode: () => (params.method === 'delete' ? 204 : 200), getContentText: () => JSON.stringify({ id: 'newid', iCalUID: 'newid@google.com' }) };
      },
    },
    ScriptApp: { getOAuthToken: () => 'token' },
    LockService: { getUserLock: () => ({ tryLock: () => (typeof lockWon === 'function' ? lockWon() : lockWon), releaseLock() {} }) },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => cache.get(k) ?? null,
        put: (k, v) => cache.set(k, v),
        getAll: (keys) => Object.fromEntries(keys.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])),
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => props.set(k, String(v)),
        deleteProperty: (k) => props.delete(k),
        getProperties: () => Object.fromEntries(props),
      }),
    },
    ContentService: { createTextOutput: (text) => ({ setMimeType: () => text }), MimeType: { JSON: 'json' } },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [clock])); }
      static now() { return clock; }
    },
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Code.js', 'EventLog.js', 'Mail.js', 'GuestMail.js', 'Summary.js', 'Bookings.js', 'History.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  ctx.logEvent_ = () => {};
  return { ctx, sent, fetched, cache, tick: (ms = 1) => { clock += ms; } };
}

const owner = (h, name) => {
  h.ctx.ownerLines_ = (req) => [`שם: ${req.name}`, `מספר בקשה: ${req.ref}`];
  h.ctx.stayDatesShort_ = () => '02.09–04.09';
  h.ctx.waLink_ = () => 'https://wa.me/972521234567';
  h.ctx.notifyOwner_('ev1@google.com', { ref: 'SH-AAAAA', name, phone: '0521234567' }, null, '');
};

const summary = (h, name) => {
  const req = { stayType: 'couple', checkIn: '2027-09-02', checkOut: '2027-09-04', adults: 2, name, email: 'guest@example.com', ref: 'SH-BBBBB' };
  return h.ctx.sendBookingSummary_({ extendedProperties: { private: { request: JSON.stringify(req), ref: 'SH-BBBBB', pricing: JSON.stringify({ final: 1600, agreed: true }) } } }, 'console');
};

test('every email goes through sendMail_: no other MailApp or GmailApp send in the script', () => {
  for (const f of fs.readdirSync(path.join(here, 'src')).filter((f) => f.endsWith('.js') && f !== 'Mail.js')) {
    assert.doesNotMatch(fs.readFileSync(path.join(here, 'src', f), 'utf8'), /\b(MailApp|GmailApp)\b[\s\S]{0,20}send|createDraft/, f);
  }
});

test('every Calendar request goes through calendarRequest_ and calendarCall_: nothing invites or notifies around them', () => {
  const files = fs.readdirSync(path.join(here, 'src')).filter((f) => f.endsWith('.js'));
  const src = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(here, 'src', f), 'utf8')]));
  for (const [f, text] of Object.entries(src)) {
    // No CalendarApp or advanced-service write that can invite or notify.
    assert.doesNotMatch(text, /\.(addGuest|removeGuest|sendInvites|createEvent|createAllDayEvent|createEventSeries)\(|\bCalendar\.Events\./, f);
    // CalendarApp is used on the requests calendar only (no guests there; its deleteEvent notifies nobody).
    for (const m of text.matchAll(/calendar_\('(\w+)'\)/g)) assert.equal(m[1], 'requests', `${f}: CalendarApp on ${m[1]}`);
    // The REST API's address is built in one place, and sendUpdates is never put into a URL by hand.
    if (f !== 'Code.js') assert.doesNotMatch(text, /calendar\/v3/, f);
    if (f !== 'Mail.js') {
      for (const line of text.split('\n').filter((l) => /sendUpdates=/.test(l))) assert.match(line, /request\.url\.replace/, `${f}: ${line.trim()}`);
    }
    // sendUpdates only as a query for calendarRequest_ (inline, or a query object handed to it).
    for (const line of text.split('\n').filter((l) => /sendUpdates:/.test(l))) {
      if (f === 'Mail.js') continue;
      assert.match(line, /calendarRequest_\(|var query = \{|query: \{/, `${f}: ${line.trim()}`);
    }
    // Parallel fetches are Calendar reads only; single fetches outside calendarCall_ never reach Calendar.
    for (const m of text.matchAll(/UrlFetchApp\.fetchAll\(([\s\S]{0,200})/g)) assert.match(m[1], /calendarRequest_\(\w+, 'get'/, `${f}: fetchAll`);
    for (const m of text.matchAll(/UrlFetchApp\.fetch\(([^,)]*)/g)) {
      if (f === 'Code.js' && m[1].trim() === 'url') continue; // calendarCall_ itself
      assert.doesNotMatch(m[1], /calendar/i, `${f}: ${m[1]}`);
    }
  }
  const code = src['Code.js'];
  assert.equal((code.match(/calendar\/v3/g) || []).length, 1);
  const builder = code.slice(code.indexOf('function calendarRequest_('), code.indexOf('function calendarResponse_('));
  assert.match(builder, /calendar\/v3/, 'only inside calendarRequest_');
  assert.equal((code.match(/UrlFetchApp\.fetch\(url,/g) || []).length, 1, 'one fetch of a built Calendar URL: calendarCall_');
});

test('production sends every email, records nothing and serves no mailbox', () => {
  for (const testHooks of [false, undefined]) {
    const h = load(testHooks);
    assert.deepEqual({ ...h.ctx.sendMail_({ to: 'a@example.com', subject: 's', body: 'b' }) }, { captured: false });
    owner(h, 'E2E-ABC אורחת א דואר');
    assert.deepEqual({ ...h.ctx.guestEmail_('g@example.com', 'he', 'נושא', ['x']) }, { ok: true });
    assert.equal(h.sent.length, 3);
    assert.equal(h.cache.size, 0, 'nothing recorded');
    assert.deepEqual({ ...summary(h, 'E2E-ABC') }, { ok: false, emailed: false, error: 'quota' }, 'the quota is checked');
    h.cache.set('mailbox:0', JSON.stringify({ to: 'a', subject: 'planted', text: '', seq: 0 }));
    assert.equal(h.ctx.mailboxSearch_('').length, 0, 'nothing served');
  }
});

test('staging records every email instead of sending it, with the same answers, and finds them by a ref', () => {
  const h = load(true);
  owner(h, 'E2E-ABC אורחת א דואר');
  h.tick();
  assert.deepEqual({ ...summary(h, 'E2E-ABC אורחת') }, { ok: true, emailed: true }, 'as if sent, and no quota needed');
  h.tick();
  assert.deepEqual({ ...h.ctx.sendMail_({ to: 'owner@example.com', subject: 'בוט שורשים: אין דיווח', body: 'x' }) }, { captured: true });
  assert.equal(h.sent.length, 0, 'nothing sent, whatever the name');
  const all = h.ctx.mailboxSearch_('');
  assert.deepEqual([...all.map((m) => m.subject.slice(0, 10))], ['בקשת הזמנה', 'פרטי ההזמנ', 'בוט שורשים']);
  const [note] = h.ctx.mailboxSearch_('SH-AAAAA');
  assert.equal(note.to, 'notify@example.com');
  assert.match(note.text, /\?request=ev1%40google\.com&ref=SH-AAAAA/);
  assert.match(note.html, /dir="rtl"/);
  const [mail] = h.ctx.mailboxSearch_('SH-BBBBB');
  assert.equal(mail.to, 'guest@example.com');
  assert.equal(mail.from, 'שורשים');
  assert.equal(mail.replyTo, 'owner@example.com');
  assert.match(mail.subject, /פרטי ההזמנה שלכם בשורשים · מספר SH-BBBBB/);
  assert.match(mail.text, /מספר הזמנה: SH-BBBBB/);
  assert.doesNotMatch(mail.text, /₪|1600/, 'no price');
  assert.match(mail.html, /dir="rtl"[\s\S]*<table/);
  assert.equal(h.ctx.mailboxSearch_('nothing-like-this').length, 0);
});

test('staging refuses what MailApp would refuse, by throwing, and guestEmail_ says so as it would', () => {
  const h = load(true);
  const ok = { to: 'a@example.com', subject: 's', body: 'b' };
  for (const [bad, why] of [
    [{ ...ok, to: '' }, /no recipient/],
    [{ ...ok, to: 'not-an-address' }, /Invalid email: not-an-address/],
    [{ ...ok, to: 'a@example.com, b@' }, /Invalid email: b@/],
    [{ ...ok, to: Array.from({ length: 51 }, (_, i) => `u${i}@example.com`).join(',') }, /too many recipients/],
    [{ ...ok, replyTo: 'nobody' }, /Invalid email: nobody/],
    [{ ...ok, subject: ' ' }, /no subject/],
    [{ ...ok, body: 'א'.repeat(110 * 1024) }, /Argument too large: body/],
    [{ ...ok, htmlBody: 'x'.repeat(201 * 1024) }, /Argument too large: body/],
    [{ ...ok, name: 'n'.repeat(257) }, /Argument too large: name/],
  ]) assert.throws(() => h.ctx.sendMail_(bad), why);
  assert.equal(h.ctx.mailboxSearch_('').length, 0, 'nothing recorded');
  assert.doesNotThrow(() => h.ctx.sendMail_({ ...ok, to: 'a@example.com, b@example.com', replyTo: 'r@example.com', name: 'שורשים' }));
  // guestEmail_ catches the throw and answers 'send', as a refused MailApp call would make it.
  h.ctx.CONFIG.ownerEmail = 'broken';
  assert.deepEqual({ ...h.ctx.guestEmail_('g@example.com', 'he', 'נושא', ['x']) }, { ok: false, error: 'send' });
});

test('the mailbox keeps the newest 100 messages, oldest first by time', () => {
  const h = load(true);
  for (let i = 0; i < 105; i++) {
    h.ctx.sendMail_({ to: 'a@example.com', subject: `m${i}`, body: '' });
    h.tick();
  }
  const all = h.ctx.mailboxSearch_('');
  assert.equal(all.length, 100);
  assert.equal(all[0].subject, 'm5');
  assert.equal(all.at(-1).subject, 'm104');
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'big', body: '', htmlBody: 'x'.repeat(50000) });
  assert.equal(h.ctx.mailboxSearch_('big')[0].html.length, 20000, 'a long html body is cut to fit the cache');
  // Sent in the same millisecond: the sequence keeps their order.
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'same-1', body: '' });
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'same-2', body: '' });
  assert.deepEqual([...h.ctx.mailboxSearch_('same-').map((m) => m.subject)], ['same-1', 'same-2']);
});

test('two sends at once never share a slot: the counter is read under the lock, and a busy lock records to a spare slot', () => {
  // A cache whose counter both sends would read as 0 without the lock: the lock serialises them.
  const h = load(true);
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'first', body: '' });
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'second', body: '' });
  assert.equal(h.ctx.mailboxSearch_('').length, 2, 'two slots for two sends');
  // The lock busy for the second send: it still records (in a spare slot) and throws nothing.
  let calls = 0;
  const b = load(true, { lockWon: () => calls++ === 0 });
  b.ctx.sendMail_({ to: 'a@example.com', subject: 'won', body: '' });
  b.tick();
  assert.doesNotThrow(() => b.ctx.sendMail_({ to: 'a@example.com', subject: 'busy', body: '' }));
  assert.deepEqual([...b.ctx.mailboxSearch_('').map((m) => m.subject)], ['won', 'busy']);
  // A lock service that throws still records.
  const c = load(true);
  c.ctx.LockService.getUserLock = () => { throw new Error('no lock'); };
  c.ctx.sendMail_({ to: 'a@example.com', subject: 'no-lock', body: '' });
  assert.equal(c.ctx.mailboxSearch_('no-lock').length, 1);
});

test('a record too large for the cache is cut and flagged, never lost', () => {
  const h = load(true);
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'long', body: 'א'.repeat(60000), htmlBody: 'x'.repeat(30000) });
  const [m] = h.ctx.mailboxSearch_('long');
  assert.equal(m.text.length, 20000);
  assert.equal(m.html.length, 20000);
  assert.equal(m.truncated, true);
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'נושא ' + 'ש'.repeat(80000), body: 'short' });
  const [big] = h.ctx.mailboxSearch_('נושא');
  assert.ok(big, 'kept');
  assert.equal(big.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= 90000 + 200);
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'small', body: 'x' });
  assert.equal(h.ctx.mailboxSearch_('small')[0].truncated, false);
});

test('with the lock busy, sends in the same millisecond take different spare slots; full spares lose only the oldest', () => {
  const h = load(true, { lockWon: false });
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'busy-1', body: '' });
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'busy-2', body: '' });
  assert.deepEqual([...h.ctx.mailboxSearch_('busy-').map((m) => m.subject)].sort(), ['busy-1', 'busy-2']);
  for (let i = 0; i < 25; i++) {
    h.tick();
    h.ctx.sendMail_({ to: 'a@example.com', subject: `spare-${i}`, body: '' });
  }
  const kept = h.ctx.mailboxSearch_('');
  assert.equal(kept.length, 20, 'every spare slot used');
  assert.equal(kept.at(-1).subject, 'spare-24');
  assert.equal(kept[0].subject, 'spare-5', 'the oldest went first');
});

test('staging records each Calendar write\'s sendUpdates and tells Calendar none; production passes it as asked', () => {
  const h = load(true);
  h.ctx.calendarCall_(h.ctx.calendarRequest_('bookings', 'post', '', { sendUpdates: 'all', fields: 'id' }, { summary: 'x', attendees: [{ email: 'guest@example.com' }] }));
  h.tick();
  h.ctx.calendarCall_(h.ctx.calendarRequest_('bookings', 'delete', '/' + encodeURIComponent('newid'), { sendUpdates: 'all' }));
  h.tick();
  h.ctx.calendarCall_(h.ctx.calendarRequest_('bookings', 'get', '', { q: 'x' }));
  assert.deepEqual(h.fetched.map((f) => /sendUpdates=([^&]*)/.exec(f.url)?.[1] ?? '-'), ['none', 'none', '-'], 'Calendar notifies nobody on staging');
  const writes = h.ctx.calendarWritesFor_('newid');
  assert.deepEqual([...writes.map((w) => [w.method, w.sendUpdates, w.attendees ? [...w.attendees] : null])], [['post', 'all', ['guest@example.com']], ['delete', 'all', null]]);
  assert.equal(h.ctx.calendarWritesFor_('newid@google.com').length, 1, 'found by iCalUID too');
  assert.equal(h.ctx.calendarWritesFor_('').length, 0);

  const p = load(false);
  p.ctx.calendarCall_(p.ctx.calendarRequest_('bookings', 'post', '', { sendUpdates: 'all', fields: 'id' }, { summary: 'x' }));
  p.ctx.calendarCall_(p.ctx.calendarRequest_('bookings', 'delete', '/newid', { sendUpdates: 'none' }));
  assert.deepEqual(p.fetched.map((f) => /sendUpdates=([^&]*)/.exec(f.url)[1]), ['all', 'none'], 'production unchanged');
  assert.equal(p.cache.size, 0);
  assert.equal(p.ctx.calendarWritesFor_('newid').length, 0);
});

test('test hooks are signed over their own action and a fresh time, on staging only', () => {
  const h = load(true);
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'בקשת הזמנה SH-CCCCC', body: '' });
  h.ctx.calendarCall_(h.ctx.calendarRequest_('bookings', 'delete', '/ev9', { sendUpdates: 'all' }));
  const signed = new Set();
  h.ctx.validSig_ = (id, sig) => sig === 'good' && signed.has(id);
  h.ctx.pricesSignedAction_ = () => null; // Prices.js is not loaded here
  const post = (body) => {
    const t = body.t ?? String(h.ctx.Date.now());
    signed.clear();
    signed.add(`test:${body.signedAs ?? body.action}:${t}`);
    return JSON.parse(h.ctx.doPost({ postData: { contents: JSON.stringify({ ...body, t }) } }));
  };
  const served = post({ action: 'testMailbox', q: 'SH-CCCCC', sig: 'good' });
  assert.equal(served.mails?.length, 1, JSON.stringify(served));
  assert.equal(post({ action: 'testMailbox', q: 'SH-DDDDD', sig: 'good' }).mails.length, 0);
  assert.equal(post({ action: 'testCalendarWrites', id: 'ev9', sig: 'good' }).writes[0].sendUpdates, 'all');
  assert.equal(post({ action: 'testMailbox', q: 'SH-CCCCC', sig: 'good', signedAs: 'testEventLog' }).error, 'bad_request', 'another hook\'s signature');
  assert.equal(post({ action: 'testMailbox', q: 'SH-CCCCC', sig: 'bad' }).error, 'bad_request');
  assert.equal(post({ action: 'testMailbox', q: 'SH-CCCCC', sig: 'good', t: String(h.ctx.Date.now() - 600000) }).error, 'bad_request', 'five minutes at most');
  h.ctx.CONFIG.testHooks = false;
  assert.equal(post({ action: 'testMailbox', q: 'SH-CCCCC', sig: 'good' }).error, 'bad_request');
  assert.equal(post({ action: 'testCalendarWrites', id: 'ev9', sig: 'good' }).error, 'bad_request');
});
