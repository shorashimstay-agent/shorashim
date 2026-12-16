// Mail.js, the one place the script sends email from: production always sends; staging records every
// message in its cache mailbox for the regression suite (testMailbox) and sends only the suite's one
// delivery smoke. Run in Node with stand-ins for MailApp and the script cache.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));

function load(testHooks) {
  const sent = [];
  const cache = new Map();
  const props = new Map();
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { ownerEmail: 'owner@example.com', notifyEmail: 'notify@example.com', testHooks },
    MailApp: { sendEmail: (o) => sent.push(o), getRemainingDailyQuota: () => -1 },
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
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Code.js', 'EventLog.js', 'Mail.js', 'GuestMail.js', 'Summary.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  ctx.logEvent_ = () => {};
  return { ctx, sent, cache };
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

test('every email goes through sendMail_: no other MailApp.sendEmail in the script', () => {
  for (const f of fs.readdirSync(path.join(here, 'src')).filter((f) => f.endsWith('.js') && f !== 'Mail.js')) {
    assert.doesNotMatch(fs.readFileSync(path.join(here, 'src', f), 'utf8'), /MailApp\.sendEmail/, f);
  }
});

test('production sends every email, records nothing and serves no mailbox', () => {
  for (const testHooks of [false, undefined]) {
    const h = load(testHooks);
    assert.deepEqual({ ...h.ctx.sendMail_({ to: 'a@example.com', subject: 's', body: 'b' }) }, { captured: false });
    owner(h, 'E2E-ABC אורחת');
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
  owner(h, 'E2E-ABC אורחת');
  assert.deepEqual({ ...summary(h, 'E2E-ABC אורחת') }, { ok: true, emailed: true }, 'as if sent, and no quota needed');
  assert.deepEqual({ ...h.ctx.sendMail_({ to: 'owner@example.com', subject: 'בוט שורשים: אין דיווח', body: 'x' }) }, { captured: true });
  assert.equal(h.sent.length, 0, 'nothing sent');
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

test('staging sends for real only the suite\'s delivery smoke: the owner notification of a דואר request', () => {
  const h = load(true);
  owner(h, 'E2E-ABC אורחת א דואר');
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0].subject, /SH-AAAAA/);
  summary(h, 'E2E-ABC אורחת א דואר');
  assert.equal(h.sent.length, 1, 'its guest emails are recorded');
  owner(h, 'דנה');
  assert.equal(h.sent.length, 1, 'any other name on staging is recorded');
  assert.equal(h.ctx.mailboxSearch_('').length, 2);
});

test('the mailbox keeps the newest 100 messages, oldest first', () => {
  const h = load(true);
  for (let i = 0; i < 105; i++) h.ctx.sendMail_({ to: 'a@example.com', subject: `m${i}`, body: '' });
  const all = h.ctx.mailboxSearch_('');
  assert.equal(all.length, 100);
  assert.equal(all[0].subject, 'm5');
  assert.equal(all.at(-1).subject, 'm104');
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'big', body: '', htmlBody: 'x'.repeat(50000) });
  assert.equal(h.ctx.mailboxSearch_('big')[0].html.length, 20000, 'a long html body is cut to fit the cache');
});

test('the testMailbox hook serves the mailbox on staging only, signed and within five minutes', () => {
  const h = load(true);
  h.ctx.sendMail_({ to: 'a@example.com', subject: 'בקשת הזמנה SH-CCCCC', body: '' });
  h.ctx.validSig_ = (id, sig) => sig === 'good' && /^test:\d+$/.test(id);
  h.ctx.pricesSignedAction_ = () => null; // Prices.js is not loaded here
  const post = (body) => JSON.parse(h.ctx.doPost({ postData: { contents: JSON.stringify({ action: 'testMailbox', q: 'SH-CCCCC', t: String(Date.now()), ...body }) } }));
  const served = post({ sig: 'good' });
  assert.equal(served.mails?.length, 1, JSON.stringify(served));
  assert.equal(post({ sig: 'good', q: 'SH-DDDDD' }).mails.length, 0);
  assert.equal(post({ sig: 'bad' }).error, 'bad_request');
  assert.equal(post({ sig: 'good', t: String(Date.now() - 600000) }).error, 'bad_request');
  h.ctx.CONFIG.testHooks = false;
  assert.equal(post({ sig: 'good' }).error, 'bad_request');
});
