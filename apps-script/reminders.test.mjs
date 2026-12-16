// Reminders.js and the rules in one global scope, with stand-ins for Google's services: the hold
// reminder schedule, its single trigger, the email, and the bot bridge. The bridge's signature test
// vector is the same one the bot's tests check.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_SECRET = 'test-bridge-secret-0123456789-abcdef';
const VECTOR = { op: 'claimReminder', t: 1700000000000, args: { id: 'abc@google.com', dryRun: false }, sig: 'ACzNXpF0CCmg0bi9Rtv-XEmv_HDEGpj3bx3XmL2aG00' };
const HOUR = 3600000;
const T0 = Date.parse('2026-12-15T08:00:00Z'); // 10:00 in Israel

function load({ now = T0 } = {}) {
  const clock = { now };
  const props = new Map();
  const triggers = [];
  const mails = [];
  const logged = [];
  const cache = new Map();
  const events = new Map(); // iCalUID -> { status, extendedProperties: { shared } }
  const Utilities = {
    Charset: { UTF_8: 'UTF_8' },
    computeHmacSha256Signature: (value, key) => Array.from(createHmac('sha256', key).update(value, 'utf8').digest(), (b) => (b > 127 ? b - 256 : b)),
    base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => b & 255)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    getUuid: () => Math.random().toString(16).slice(2).padEnd(12, '0'),
  };
  const ScriptApp = {
    getProjectTriggers: () => triggers.slice(),
    deleteTrigger: (trigger) => triggers.splice(triggers.indexOf(trigger), 1),
    newTrigger: (name) => ({ timeBased: () => ({ at: (date) => ({ create: () => triggers.push({ name, at: date.getTime(), getHandlerFunction: () => name }) }) }) }),
  };
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { botBridgeSecret: BRIDGE_SECRET, ownerEmail: 'owner@example.com' },
    Utilities,
    ScriptApp,
    MailApp: { sendEmail: (mail) => mails.push(mail) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), getAll: (keys) => Object.fromEntries(keys.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])) }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (props.has(key) ? props.get(key) : null),
        getProperties: () => Object.fromEntries(props),
        getKeys: () => [...props.keys()],
        setProperty: (key, value) => props.set(key, String(value)),
        deleteProperty: (key) => props.delete(key),
      }),
    },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [clock.now])); }
      static now() { return clock.now; }
    },
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Timing.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Summary.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/History.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Reminders.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/GuestMail.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Mail.js'), 'utf8'), ctx);
  Object.assign(ctx, {
    logEvent_: (type, fields) => logged.push({ type, ...fields }),
    countLogNoise_: () => {},
    botStatusMeta_: () => ctx.botMeta ?? null,
    calendarRequest_: (cal, method, suffix, query) => ({ query }),
    calendarCall_: (request) => {
      const item = events.get(request.query.iCalUID);
      return { items: item ? [item] : [] };
    },
    fmt_: (date, pattern) => {
      const local = new Date(date.getTime() + 2 * HOUR); // Israel winter time
      const p = (n) => String(n).padStart(2, '0');
      return pattern
        .replace('yyyy', local.getUTCFullYear()).replace('MM', p(local.getUTCMonth() + 1)).replace('dd', p(local.getUTCDate()))
        .replace('HH', p(local.getUTCHours())).replace('mm', p(local.getUTCMinutes()));
    },
    today_: () => ctx.fmt_(new Date(clock.now), 'yyyy-MM-dd'),
    heDate_: (d) => d.split('-').reverse().join('.'),
    esc_: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    stayDatesShort_: (req) => req.checkIn.split('-').reverse().join('.') + '–' + req.checkOut.split('-').reverse().join('.'),
  });
  // A website request as createRequestOnce_ writes it, and its schedule line.
  function request(id, { phone = '0541234567', email = 'guest@example.com', lang = 'he', createdAt = new Date(clock.now).toISOString(), ref = 'SH-' + id.slice(0, 5).toUpperCase() } = {}) {
    const req = { ref, name: 'דנה כהן', phone, email, lang, stayType: 'couple', checkIn: '2027-01-10', checkOut: '2027-01-12' };
    events.set(id, { status: 'confirmed', extendedProperties: { shared: { request: JSON.stringify(req), createdAt, status: 'pending' } } });
    ctx.reminderAdd_(id, req, createdAt);
    return req;
  }
  const schedule = () => Object.fromEntries([...props].filter(([k]) => k.startsWith('hr:')).map(([k, v]) => [k.slice(3), JSON.parse(v)]));
  const sign = (op, t, args) => createHmac('sha256', BRIDGE_SECRET).update('bot:' + op + ':' + t + ':' + ctx.botCanonical_(args), 'utf8').digest('base64url');
  const bridge = (op, args) => {
    const t = clock.now + Math.floor(Math.random() * 1000);
    return JSON.parse(JSON.stringify(ctx.receiveBotBridge_({ action: 'bot', op, t, args, sig: sign(op, t, args) })));
  };
  return { ctx, clock, props, triggers, mails, logged, events, request, schedule, bridge };
}

test('the bridge signature matches the shared test vector', () => {
  const { ctx } = load();
  assert.equal(ctx.botCanonical_(VECTOR.args), '{"dryRun":false,"id":"abc@google.com"}');
  assert.equal(ctx.botBridgeSign_(VECTOR.op, VECTOR.t, VECTOR.args), VECTOR.sig);
});

test('a new request gets one line; one trigger is armed at the earliest reminder', () => {
  const h = load();
  h.request('aaa@google.com');
  const line = h.schedule()['aaa@google.com'];
  assert.equal(line.remindAt, T0 + 23 * HOUR);
  assert.equal(line.holdEnd, T0 + 24 * HOUR);
  assert.equal(line.email, 'pending');
  assert.equal(line.whatsapp, 'pending');
  assert.equal(line.last4, '4567');
  assert.ok(!JSON.stringify(line).includes('guest@example.com') && !JSON.stringify(line).includes('דנה'), 'no personal data but last4');
  h.ctx.armReminderTrigger_();
  assert.deepEqual(h.triggers.map((t) => t.at), [T0 + 23 * HOUR]);
  h.clock.now += HOUR;
  h.request('bbb@google.com');
  h.ctx.armReminderTrigger_();
  assert.deepEqual(h.triggers.map((t) => t.at), [T0 + 23 * HOUR], 'a later request does not move the trigger');
});

test('deciding the earliest request moves the trigger to the next; the last one leaves none', () => {
  const h = load();
  h.request('aaa@google.com');
  h.clock.now += HOUR;
  h.request('bbb@google.com');
  h.ctx.armReminderTrigger_();
  h.ctx.reminderRemove_('aaa@google.com');
  h.ctx.armReminderTrigger_();
  assert.deepEqual(h.triggers.map((t) => t.at), [T0 + 24 * HOUR]);
  h.ctx.reminderRemove_('bbb@google.com');
  h.ctx.armReminderTrigger_();
  assert.deepEqual(h.triggers, []);
  assert.equal(h.props.get('holdReminderTriggerAt'), undefined);
});

test('at the reminder time a pending request\'s guest is emailed once, in Hebrew, with the number and the hold end', () => {
  const h = load();
  h.request('aaa@google.com');
  h.ctx.armReminderTrigger_();
  h.clock.now = T0 + 23 * HOUR - 5 * 60000; // the trigger fires early
  h.ctx.onHoldReminderDue();
  assert.equal(h.mails.length, 0);
  assert.deepEqual(h.triggers.map((t) => t.at), [T0 + 23 * HOUR], 'fired trigger deleted, re-armed for the same time');
  h.clock.now = T0 + 23 * HOUR;
  h.ctx.onHoldReminderDue();
  h.ctx.onHoldReminderDue();
  assert.equal(h.mails.length, 1);
  const mail = h.mails[0];
  assert.equal(mail.to, 'guest@example.com');
  assert.match(mail.subject, /שמורים עבורך עד 10:00/);
  assert.match(mail.body, /^שלום דנה,/);
  assert.doesNotMatch(mail.body + mail.subject, /🌿|תשלום/, 'the email avoids emoji and "payment"');
  assert.match(mail.htmlBody, /dir="rtl"/);
  assert.match(mail.body, /051-500-6613/);
  assert.match(mail.body, /שמירת התאריכים תבוטל/);
  assert.match(mail.body, /SH-AAA@G/);
  assert.doesNotMatch(mail.body, /שרי|Saray|יפתחו/);
  assert.equal(h.schedule()['aaa@google.com'].email, 'sent');
  assert.deepEqual(h.triggers, [], 'nothing else pending');
});

test('an English request gets the English email', () => {
  const h = load();
  h.request('aaa@google.com', { lang: 'en' });
  h.clock.now = T0 + 23 * HOUR;
  h.ctx.onHoldReminderDue();
  assert.match(h.mails[0].subject, /^Shorashim · your dates are held until 10:00$/);
  assert.match(h.mails[0].body, /^Hi דנה,/);
  assert.match(h.mails[0].body, /\+972 51-500-6613, and we will guide you/);
  assert.match(h.mails[0].htmlBody, /dir="ltr"/);
});

test('a request approved, declined or deleted by hand is never reminded', () => {
  const h = load();
  h.request('aaa@google.com');
  h.events.delete('aaa@google.com'); // deleted in the calendar; the line is still there
  h.clock.now = T0 + 23 * HOUR;
  h.ctx.onHoldReminderDue();
  assert.equal(h.mails.length, 0);
  assert.equal(h.schedule()['aaa@google.com'], undefined);
  const r2 = load();
  r2.request('bbb@google.com');
  r2.events.get('bbb@google.com').extendedProperties.shared.status = 'expired';
  r2.clock.now = T0 + 23 * HOUR;
  r2.ctx.onHoldReminderDue();
  assert.equal(r2.mails.length, 0);
});

test('without an email the line waits for WhatsApp only; the timer catches a lost trigger', () => {
  const h = load();
  h.request('aaa@google.com', { email: '' });
  assert.equal(h.schedule()['aaa@google.com'].email, 'none');
  const g = load();
  g.request('bbb@google.com');
  g.clock.now = T0 + 23 * HOUR + 10 * 60000; // no trigger ever fired
  g.ctx.reminderTimerCheck_();
  assert.equal(g.mails.length, 1);
});

test('at the hold\'s end the timer closes the line and logs an unsent WhatsApp reminder', () => {
  const h = load();
  h.request('aaa@google.com', { email: '' });
  h.ctx.botMeta = { mode: 'OFF', receivedAt: new Date(T0).toISOString() };
  h.clock.now = T0 + 24 * HOUR + 1000;
  h.ctx.reminderTimerCheck_();
  assert.deepEqual(h.schedule(), {});
  assert.ok(h.logged.some((e) => e.type === 'hold.reminder_whatsapp' && e.why === 'bot_off'));
});

test('the bot is offered pending reminders without any phone or name', () => {
  const h = load();
  h.request('aaa@google.com');
  const list = JSON.parse(JSON.stringify(h.ctx.remindersForBot_()));
  assert.deepEqual(list, [{ id: 'aaa@google.com', ref: 'SH-AAA@G', remindAt: T0 + 23 * HOUR, holdEnd: T0 + 24 * HOUR, last4: '4567' }]);
});

test('claiming: early, then ok with the number and both texts; a claim is re-offered only after its lease', () => {
  const h = load();
  h.request('aaa@google.com');
  assert.equal(h.bridge('claimReminder', { id: 'aaa@google.com' }).error, 'early');
  h.clock.now = T0 + 23 * HOUR;
  const dry = h.bridge('claimReminder', { id: 'aaa@google.com', dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(h.schedule()['aaa@google.com'].whatsapp, 'pending', 'a dry run takes nothing');
  const claim = h.bridge('claimReminder', { id: 'aaa@google.com' });
  assert.equal(claim.ok, true);
  assert.equal(claim.op, 'claimReminder');
  assert.equal(claim.phone, '972541234567');
  assert.match(claim.textHe, /051-500-6613/);
  assert.match(claim.textEn, /\+972 51-500-6613/);
  assert.equal(h.ctx.remindersForBot_().length, 0, 'claimed: not offered again');
  h.clock.now += 31 * 60000;
  assert.equal(h.ctx.remindersForBot_().length, 1, 'lease over: offered again');
  assert.equal(h.bridge('reminderResult', { id: 'aaa@google.com', outcome: 'sent' }).ok, true);
  assert.equal(h.bridge('claimReminder', { id: 'aaa@google.com' }).error, 'done');
  assert.ok(h.logged.some((e) => e.type === 'hold.reminder_whatsapp' && e.result === 'sent'));
});

test('a claim re-checks the request: approved in between means gone', () => {
  const h = load();
  h.request('aaa@google.com');
  h.clock.now = T0 + 23 * HOUR;
  assert.equal(h.bridge('claimReminder', { id: 'aaa@google.com' }).ok, true);
  h.events.delete('aaa@google.com');
  assert.equal(h.bridge('claimReminder', { id: 'aaa@google.com' }).error, 'gone');
  assert.equal(h.bridge('reminderResult', { id: 'unknown', outcome: 'sent' }).ok, true, 'an unknown line is accepted and logged');
});

test('the bridge refuses a bad signature, an old time and a replay', () => {
  const h = load();
  const t = h.clock.now;
  const args = { id: 'x' };
  assert.equal(h.ctx.receiveBotBridge_({ op: 'claimReminder', t, args, sig: 'bad' }).error, 'bad_signature');
  const old = t - 10 * 60000;
  const sigOld = createHmac('sha256', BRIDGE_SECRET).update('bot:claimReminder:' + old + ':{"id":"x"}', 'utf8').digest('base64url');
  assert.equal(h.ctx.receiveBotBridge_({ op: 'claimReminder', t: old, args, sig: sigOld }).error, 'stale');
  const sig = createHmac('sha256', BRIDGE_SECRET).update('bot:claimReminder:' + t + ':{"id":"x"}', 'utf8').digest('base64url');
  assert.equal(h.ctx.receiveBotBridge_({ op: 'claimReminder', t, args, sig }).error, 'gone');
  assert.equal(h.ctx.receiveBotBridge_({ op: 'claimReminder', t, args, sig }).error, 'replay');
});

test('a reminder never goes to a number that could be a stranger\'s', () => {
  const { ctx } = load();
  assert.equal(ctx.reminderNumber('054-123-4567'), '972541234567');
  assert.equal(ctx.reminderNumber('+972 054-123-4567'), '972541234567', 'trunk 0 after the country code');
  assert.equal(ctx.reminderNumber('02-6543210'), '', 'an Israeli landline has no WhatsApp');
  assert.equal(ctx.reminderNumber('+972 54 123 4567'), '972541234567');
  assert.equal(ctx.reminderNumber('+44 7700 900123'), '447700900123');
  assert.equal(ctx.reminderNumber('0044 7700 900123'), '447700900123');
  assert.equal(ctx.reminderNumber('541234567'), '', 'no leading 0: could be +54…');
  assert.equal(ctx.reminderNumber('447700900123'), '', 'international without + or 00');
  assert.equal(ctx.whatsappNumber('0044 7700 900123'), '447700900123');
  assert.equal(ctx.whatsappNumber('054-123-4567'), '972541234567');
  const h = load();
  h.request('aaa@google.com', { phone: '541234567' });
  assert.equal(h.schedule()['aaa@google.com'].whatsapp, 'not_sent:bad_number');
});

test('each request has its own property, so many pending requests never outgrow a 9 KB value', () => {
  const h = load();
  for (let i = 0; i < 120; i++) h.request(`r${i}@google.com`);
  assert.equal(Object.keys(h.schedule()).length, 120);
  assert.ok([...h.props.values()].every((v) => v.length < 9000));
});

test('a handler that keeps failing re-arms a minute later, not in a tight loop', () => {
  const h = load();
  h.request('aaa@google.com');
  h.clock.now = T0 + 23 * HOUR;
  h.ctx.MailApp.sendEmail = () => { throw new Error('Service invoked too many times'); };
  h.ctx.reminderUpdate_ = () => { throw new Error('boom'); };
  h.ctx.onHoldReminderDue();
  assert.ok(h.triggers.every((t) => t.at >= h.clock.now + 10 * 60000), 'retried in 10 minutes, not every minute');
});

test('the reminder settings are valid and the call number has one source', () => {
  const { ctx } = load();
  assert.equal(ctx.validHoldReminder(ctx.HOLD_HOURS, ctx.HOLD_REMINDER_MINUTES), true);
  assert.equal(ctx.validHoldReminder(24, 10), false);
  assert.equal(ctx.callNumberLocal(ctx.REMINDER_CALL_NUMBER), '051-500-6613');
  assert.equal(ctx.callNumberIntl(ctx.REMINDER_CALL_NUMBER), '+972 51-500-6613');
  const contact = fs.readFileSync(path.join(here, '../shared/contact.js'), 'utf8');
  assert.match(contact, /WHATSAPP_NUMBER = REMINDER_CALL_NUMBER/);
});

test('the legal pages state the hold window from HOLD_HOURS, never as a literal', () => {
  const legal = fs.readFileSync(path.join(here, '../src/legal/content.ts'), 'utf8');
  assert.doesNotMatch(legal, /\b24\s*(שעות|hours)/);
  assert.match(legal, /HOLD_HOURS/);
});

test('guestEmail_ never throws, sets reply-to, and can add a table of rows', () => {
  const h = load();
  assert.deepEqual({ ...h.ctx.guestEmail_('guest@example.com', 'he', 'נושא', ['שלום', '', 'שורה'], { rows: [['תאריכים', '10.01–12.01'], ['מחיר', '₪2,000']] }) }, { ok: true });
  const mail = h.mails.at(-1);
  assert.equal(mail.replyTo, 'owner@example.com');
  assert.equal(mail.name, 'שורשים');
  assert.match(mail.body, /שלום\n\nשורה\n\nתאריכים: 10\.01–12\.01\nמחיר: ₪2,000/);
  assert.match(mail.htmlBody, /dir="rtl"[\s\S]*<table[\s\S]*מחיר/);
  assert.deepEqual({ ...h.ctx.guestEmail_('not-an-email', 'he', 's', ['x']) }, { ok: false, error: 'invalid' });
  h.ctx.MailApp.sendEmail = () => { throw new Error('Service invoked too many times for one day: email.'); };
  assert.deepEqual({ ...h.ctx.guestEmail_('guest@example.com', 'en', 's', ['x']) }, { ok: false, error: 'quota' });
  h.ctx.MailApp.sendEmail = () => { throw new Error('<script>'); };
  assert.deepEqual({ ...h.ctx.guestEmail_('guest@example.com', 'en', 's', ['<b>']) }, { ok: false, error: 'send' });
});

test('on staging the reminder email is recorded in the mailbox, not sent, and its line reads as sent; production sends it', () => {
  for (const testHooks of [true, false]) {
    const h = load();
    h.ctx.CONFIG.testHooks = testHooks;
    const req = h.request('aaa@google.com');
    h.clock.now = T0 + 23 * HOUR;
    h.ctx.onHoldReminderDue();
    assert.equal(h.mails.length, testHooks ? 0 : 1);
    assert.equal(h.schedule()['aaa@google.com'].email, 'sent');
    assert.deepEqual(h.logged.filter((l) => l.type === 'hold.reminder_email').map((l) => l.result), ['sent']);
    const recorded = h.ctx.mailboxSearch_(req.ref);
    assert.equal(recorded.length, testHooks ? 1 : 0);
    if (testHooks) {
      assert.equal(recorded[0].to, 'guest@example.com');
      assert.match(recorded[0].subject, /התאריכים שמורים עבורך עד/);
      assert.match(recorded[0].text, /051-500-6613/);
      assert.match(recorded[0].text, /שמירת התאריכים תבוטל/);
    }
  }
});

test('staging\'s test hook makes a reminder claimable now; without testHooks the request\'s own time rules', () => {
  const h = load();
  h.request('aaa@google.com');
  h.ctx.CONFIG.testHooks = true;
  h.ctx.testFireHoldReminder_('SH-AAA@G');
  const claim = h.bridge('claimReminder', { id: 'aaa@google.com' });
  assert.equal(claim.ok, true, JSON.stringify(claim));
  const p = load();
  p.request('bbb@google.com');
  const line = JSON.parse(p.props.get('hr:bbb@google.com'));
  line.testNow = true; line.remindAt = T0;
  p.props.set('hr:bbb@google.com', JSON.stringify(line));
  assert.equal(p.bridge('claimReminder', { id: 'bbb@google.com' }).error, 'early');
});

test('review round 1: a bare "failed" result is refused; a line stuck in sending is repaired by the timer', () => {
  const h = load();
  h.request('aaa@google.com');
  h.clock.now = T0 + 23 * HOUR;
  assert.equal(h.bridge('reminderResult', { id: 'aaa@google.com', outcome: 'failed' }).error, 'bad_request');
  const line = JSON.parse(h.props.get('hr:aaa@google.com'));
  line.email = 'sending'; line.emailAt = h.clock.now;
  h.props.set('hr:aaa@google.com', JSON.stringify(line));
  h.clock.now += 11 * 60000;
  h.ctx.reminderTimerCheck_();
  assert.equal(JSON.parse(h.props.get('hr:aaa@google.com')).email, 'sent', 'maybe sent: never resent');
  assert.equal(h.mails.length, 0);
  assert.equal(h.ctx.botSameText_('abc', 'abc'), true);
  assert.equal(h.ctx.botSameText_('abc', 'abd'), false);
  assert.equal(h.ctx.botSameText_('abc', 'abcd'), false);
});

test('review round 3: the greeting repeats a name only when it is letters, never a link or other chosen text', () => {
  const { ctx } = load();
  assert.equal(ctx.greetingName('דנה כהן'), 'דנה');
  assert.equal(ctx.greetingName("O'Brien Smith"), "O'Brien");
  assert.equal(ctx.greetingName('https://evil.example/x'), '');
  assert.equal(ctx.greetingName('www.x.co לחצו'), '');
  assert.equal(ctx.greetingName('<b>x</b>'), '');
  const he = ctx.holdReminderMessage('he', { name: 'https://evil.example/x', dates: 'd', holdEndTime: '10:00', ref: 'SH-1' });
  assert.match(he.text, /^שלום, כאן שורשים/);
  assert.doesNotMatch(he.text, /evil/);
  const en = ctx.holdReminderMessage('en', { name: 'www.x.co', dates: 'd', holdEndTime: '10:00', ref: 'SH-1' }, 'email');
  assert.match(en.text, /^Hi,\n/);
});

test('the WhatsApp outcome goes to the history once per change, in Hebrew; an unknown request adds none', () => {
  const h = load();
  h.request('ccc@google.com', { ref: '1077' });
  const rows = () => [...h.props].filter(([k]) => k.startsWith('hist:')).map(([, v]) => JSON.parse(v));
  h.ctx.reminderResult_('ccc@google.com', 'unconfirmed', '');
  h.ctx.reminderResult_('ccc@google.com', 'unconfirmed', '');
  h.ctx.reminderResult_('ccc@google.com', 'sent', '');
  h.ctx.reminderResult_('nobody@google.com', 'failed', '');
  assert.deepEqual(rows().map((r) => [r.ref, r.new, r.actor]), [['1077', 'לא ודאי שנשלחה', 'מערכת'], ['1077', 'נשלחה', 'מערכת']]);
});

test('a hold-reminder email that is not sent is recorded with a Hebrew reason', () => {
  const src = fs.readFileSync(path.join(here, 'src/Reminders.js'), 'utf8');
  assert.match(src, /SUMMARY_REASONS\[sent\.error\] \|\| SUMMARY_REASONS\.send/);
  const h = load();
  assert.equal(h.ctx.SUMMARY_REASONS.quota, 'מכסת הדואר היומית נגמרה');
});
