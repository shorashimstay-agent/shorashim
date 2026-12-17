// BotStatus.js run in Node with stand-ins for Utilities and Script Properties: the WhatsApp bot's
// signed status report is checked, stored and shown to the console. The signature test vector is
// the same one the bot's own tests check, so both sides sign the same bytes the same way.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const SECRET = 'test-secret-0123456789-abcdefghijkl';

function load({ secret = SECRET, now = 1700000000000 } = {}) {
  const props = new Map();
  const logged = [];
  const noise = [];
  const Utilities = {
    Charset: { UTF_8: 'UTF_8' },
    // Apps Script returns signed bytes; base64EncodeWebSafe keeps the '=' padding.
    computeHmacSha256Signature: (value, key) => Array.from(createHmac('sha256', key).update(value, 'utf8').digest(), (b) => (b > 127 ? b - 256 : b)),
    base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => b & 255)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    newBlob: (text) => ({ getBytes: () => Array.from(Buffer.from(text, 'utf8')) }),
  };
  const PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (key) => (props.has(key) ? props.get(key) : null),
      setProperties: (values) => Object.entries(values).forEach(([key, value]) => props.set(key, String(value))),
      setProperty: (key, value) => props.set(key, String(value)),
      deleteProperty: (key) => props.delete(key),
    }),
  };
  const LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) };
  const mails = [];
  const triggers = [];
  const cache = new Map();
  const MailApp = { sendEmail: (o) => mails.push({ to: o.to, subject: o.subject, body: o.body }) };
  const ScriptApp = {
    getProjectTriggers: () => triggers.map((name) => ({ getHandlerFunction: () => name })),
    newTrigger: (name) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push(name) }) }) }),
  };
  const CacheService = { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) };
  const clock = { now };
  const ctx = vm.createContext({ console, Utilities, PropertiesService, LockService, MailApp, ScriptApp, CacheService, CONSOLE_URL: 'https://x/admin/',
    CONFIG: { botStatusSecret: secret, ownerEmail: 'owner@example.com' }, Date: class extends Date {
    static now() { return clock.now; }
  } });
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Timing.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/BotStatus.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(here, 'src/Mail.js'), 'utf8'), ctx);
  ctx.logEvent_ = (type, fields) => logged.push({ type, ...fields });
  ctx.countLogNoise_ = (name) => noise.push(name);
  return { ctx, props, logged, noise, mails, triggers, clock };
}

const sign = (t, status, secret = SECRET) => createHmac('sha256', secret).update(`botStatus:${t}:${status}`, 'utf8').digest('base64url');
const report = (t, fields = {}) => {
  const status = JSON.stringify({ v: 1, mode: 'LIVE', modeSetBy: 'command:9266', ...fields });
  return { action: 'botStatus', v: 1, t, status, sig: sign(t, status) };
};

test('the signature matches the bot: one fixed vector, web-safe base64 without padding', () => {
  const { ctx } = load();
  assert.equal(ctx.botStatusSign_(1700000000000, '{"v":1}'), 'QEqkAosF0Bt1GYlwFUoBRpBmj_X9mUy-uHs43gImbDc');
});

test('a valid report is stored, echoed by its t, and shown to the console', () => {
  const { ctx, props, logged } = load();
  // The reply also carries the WhatsApp hold reminders due (Reminders.js; none loaded here).
  const stored = ctx.receiveBotStatus_(report(1700000000000));
  assert.deepEqual({ ok: stored.ok, stored: stored.stored }, { ok: true, stored: 1700000000000 });
  assert.deepEqual([...stored.reminders], []);
  assert.equal(JSON.parse(props.get('botStatusMeta')).mode, 'LIVE');
  const shown = ctx.botStatusForConsole_();
  assert.equal(shown.status.mode, 'LIVE');
  assert.ok(shown.receivedAt);
  assert.deepEqual(logged.map((e) => [e.type, e.result, e.by]), [['bot.mode', 'LIVE', 'command:9266']]);
  ctx.receiveBotStatus_(report(1700000001000));
  assert.equal(logged.length, 1, 'the same mode is not logged again');
  ctx.receiveBotStatus_(report(1700000002000, { mode: 'OFF' }));
  assert.equal(logged.at(-1).result, 'OFF');
});

test('bad signature, wrong t, a replay, oversize, bad JSON and a missing secret are refused', () => {
  const { ctx, noise } = load();
  const good = report(1700000000000);
  assert.equal(ctx.receiveBotStatus_({ ...good, sig: sign(good.t, good.status, 'another-secret-0123456789-abcdefgh') }).error, 'bad_signature');
  assert.equal(ctx.receiveBotStatus_({ ...good, t: 1700000000000.5 }).error, 'bad_request');
  assert.equal(ctx.receiveBotStatus_(report(1700000000000 - 10 * 60000)).error, 'stale');
  assert.equal(ctx.receiveBotStatus_(good).ok, true);
  assert.equal(ctx.receiveBotStatus_(good).error, 'stale', 'a replay of the same report');
  const big = JSON.stringify({ v: 1, queue: 'x'.repeat(7000) });
  assert.equal(ctx.receiveBotStatus_({ action: 'botStatus', v: 1, t: 1700000003000, status: big, sig: sign(1700000003000, big) }).error, 'bad_request');
  const broken = '{v:1';
  assert.equal(ctx.receiveBotStatus_({ action: 'botStatus', v: 1, t: 1700000004000, status: broken, sig: sign(1700000004000, broken) }).error, 'bad_request');
  assert.ok(noise.includes('botStatus.bad_signature'));
  assert.equal(load({ secret: 'short' }).ctx.receiveBotStatus_(good).error, 'not_configured');
});

test('a report of the maximum size with many quotes still fits a Script Property', () => {
  const { ctx, props } = load();
  let status = JSON.stringify({ v: 1, mode: 'LIVE', queue: [] });
  const queue = [];
  while (Buffer.byteLength(status, 'utf8') < 5900) {
    queue.push({ contact: '9266', state: 'needsHuman', reason: 'a"b"c', time: 1 });
    status = JSON.stringify({ v: 1, mode: 'LIVE', queue });
  }
  const t = 1700000005000;
  assert.equal(ctx.receiveBotStatus_({ action: 'botStatus', v: 1, t, status, sig: sign(t, status) }).ok, true);
  for (const value of props.values()) assert.ok(Buffer.byteLength(value, 'utf8') < 9 * 1024, 'each property under 9 KB');
});

test('the watch emails the owner once when the bot goes quiet or WhatsApp stays down, and once on recovery', () => {
  const { ctx, mails, triggers, clock } = load();
  assert.equal(ctx.receiveBotStatus_(report(1700000000000)).ok, true);
  assert.deepEqual(triggers, ['botWatch'], 'the trigger installs itself');
  clock.now += 30 * 60000;
  ctx.botWatch();
  assert.equal(mails.length, 0, 'half an hour quiet is fine (report backoff)');
  clock.now += 31 * 60000;
  ctx.botWatch();
  ctx.botWatch();
  assert.equal(mails.length, 1, 'one email per incident');
  assert.match(mails[0].subject, /אין דיווח/);
  const t = clock.now;
  assert.equal(ctx.receiveBotStatus_(report(t, { whatsapp: 'sync', whatsappSince: t })).ok, true);
  ctx.botWatch();
  assert.equal(mails.length, 2, 'recovered from silence');
  clock.now += 16 * 60000;
  ctx.botWatch();
  assert.equal(mails.length, 3);
  assert.match(mails[2].subject, /וואטסאפ לא מחובר/);
});

test('ASSIST is a known bot mode, so the silence watch keeps working in it', () => {
  const { ctx, props } = load();
  assert.equal(ctx.receiveBotStatus_(report(1700000000000, { mode: 'ASSIST' })).ok, true);
  assert.equal(JSON.parse(props.get('botStatusMeta')).mode, 'ASSIST');
});
