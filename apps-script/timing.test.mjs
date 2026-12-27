// Timing.js and the staging hooks the regression suite's speed-up uses (testRefreshMirrors,
// testFireSheetEdit's expectId and branches, testTimings), run in Node with stand-ins for the Google
// services. The rule they check: production (CONFIG.testHooks not true) behaves exactly as before —
// the raw lock, answers without `_t`, nothing recorded, expectId ignored.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const SECRET = 'test-secret';

/** A lock stand-in whose waits move the clock; `log` records what the code did with it. */
function rawLock(h, { waitMs = 0, free = true, throws = false } = {}) {
  const lock = {
    log: [],
    waitLock(ms) {
      lock.log.push(['waitLock', ms]);
      h.tick(waitMs);
      if (throws) throw new Error('Lock timeout');
    },
    tryLock(ms) {
      lock.log.push(['tryLock', ms]);
      h.tick(waitMs);
      return free;
    },
    releaseLock() {
      lock.log.push(['releaseLock']);
      h.order?.push('release');
    },
    hasLock: () => true,
  };
  return lock;
}

function load(testHooks, { scriptLock, userLock } = {}) {
  const cache = new Map();
  const props = new Map();
  const h = { clock: Date.parse('2026-12-16T10:00:00Z'), tick: (ms = 1) => (h.clock += ms) };
  h.scriptLock = scriptLock ?? rawLock(h);
  h.userLock = userLock ?? rawLock(h);
  h.cache = cache;
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { testHooks, hmacSecret: SECRET, adminSheetId: 'admin', ownerEmail: 'owner@example.com', calendars: {} },
    LockService: { getScriptLock: () => h.scriptLock, getUserLock: () => h.userLock },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => cache.get(k) ?? null,
        put: (k, v) => {
          h.order?.push(`put ${k}`);
          cache.set(k, v);
        },
        remove: (k) => cache.delete(k),
        getAll: (keys) => Object.fromEntries(keys.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])),
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => props.set(k, String(v)),
        setProperties: (o) => Object.entries(o).forEach(([k, v]) => props.set(k, String(v))),
        deleteProperty: (k) => props.delete(k),
        getProperties: () => Object.fromEntries(props),
      }),
    },
    Utilities: {
      computeHmacSha256Signature: (value, key) => [...crypto.createHmac('sha256', key).update(String(value)).digest()],
      computeDigest: (alg, value) => [...crypto.createHash('sha256').update(String(value)).digest()],
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString('base64url'),
      getUuid: () => crypto.randomUUID(),
      sleep: (ms) => h.tick(ms),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF-8' },
    },
    ContentService: { createTextOutput: (text) => ({ setMimeType: () => text }), MimeType: { JSON: 'json' } },
    Date: class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [h.clock]));
      }
      static now() {
        return h.clock;
      }
    },
  });
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/rules.js'), 'utf8').replace(/^export /gm, ''), ctx);
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'Mail.js', 'History.js', 'ChannelExport.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  ctx.logEvent_ = () => {};
  ctx.countLogNoise_ = () => {};
  // Prices.js's signed actions are not loaded here: none of these calls is one.
  ctx.pricesSignedAction_ = () => null;
  h.ctx = ctx;
  return h;
}

/** A signed staging hook call through doPost, as tests/e2e/lib/backend.ts makes it; the parsed answer. */
function hook(h, action, fields = {}) {
  const t = String(h.clock);
  const sig = crypto.createHmac('sha256', SECRET).update(`test:${action}:${t}`).digest('base64url');
  return JSON.parse(h.ctx.doPost({ postData: { contents: JSON.stringify({ action, t, sig, ...fields }) } }));
}

const ringRecords = (h) => [...h.cache].filter(([k]) => k.startsWith('timings:') && k !== 'timings:next').map(([, v]) => JSON.parse(v));

test('production: scriptLock_ and userLock_ are the raw LockService locks', () => {
  const h = load(false);
  assert.equal(h.ctx.scriptLock_('decideOnce'), h.scriptLock);
  assert.equal(h.ctx.userLock_('consoleOnce'), h.userLock);
  // Also with testHooks absent or truthy but not true.
  const absent = load(undefined);
  assert.equal(absent.ctx.scriptLock_('x'), absent.scriptLock);
  const truthy = load('true');
  assert.equal(truthy.ctx.scriptLock_('x'), truthy.scriptLock);
});

test('staging: the wrapped lock adds the wait and the held time, per site, and passes every call through', () => {
  const h = load(true);
  h.scriptLock = rawLock(h, { waitMs: 30 });
  h.ctx.timingStart_();
  const lock = h.ctx.scriptLock_('decideOnce');
  assert.notEqual(lock, h.scriptLock);
  lock.waitLock(20000);
  h.tick(50);
  lock.releaseLock();
  assert.deepEqual(h.scriptLock.log, [['waitLock', 20000], ['releaseLock']]);
  const t = JSON.parse(JSON.stringify(h.ctx.timing_));
  assert.equal(t.script.waitMs, 30);
  assert.equal(t.script.heldMs, 50);
  assert.equal(t.script.n, 1);
  assert.deepEqual(t.sites.decideOnce, { w: 30, h: 50, n: 1 });
  assert.equal(lock.hasLock(), true);
  // A second release (as some callers' finally after an early release) counts nothing twice.
  lock.releaseLock();
  assert.equal(h.ctx.timing_.script.heldMs, 50);
});

test('staging: tryLock keeps its boolean; a lock not taken holds nothing', () => {
  const h = load(true);
  h.ctx.timingStart_();
  h.scriptLock = rawLock(h, { waitMs: 5000, free: false });
  const busy = h.ctx.scriptLock_('priceRun');
  assert.equal(busy.tryLock(5000), false);
  assert.equal(h.ctx.timing_.script.waitMs, 5000);
  assert.equal(h.ctx.timing_.script.heldMs, 0);
  assert.equal(h.ctx.timing_.open.length, 0);
  h.scriptLock = rawLock(h, { waitMs: 10, free: true });
  const won = h.ctx.scriptLock_('priceRun');
  assert.equal(won.tryLock(5000), true);
  h.tick(7);
  won.releaseLock();
  assert.equal(h.ctx.timing_.script.heldMs, 7);
  assert.equal(h.ctx.timing_.sites.priceRun.n, 2);
});

test('staging: a waitLock that times out records its wait, then throws as before', () => {
  const h = load(true);
  h.ctx.timingStart_();
  h.scriptLock = rawLock(h, { waitMs: 20000, throws: true });
  const lock = h.ctx.scriptLock_('closeDates');
  assert.throws(() => lock.waitLock(20000), /Lock timeout/);
  assert.equal(h.ctx.timing_.script.waitMs, 20000);
  assert.equal(h.ctx.timing_.open.length, 0);
});

test('staging: the user lock is counted apart from the script lock', () => {
  const h = load(true);
  h.ctx.timingStart_();
  h.userLock = rawLock(h, { waitMs: 3 });
  const claim = h.ctx.userLock_('consoleOnce');
  claim.waitLock(10000);
  h.tick(2);
  claim.releaseLock();
  assert.equal(h.ctx.timing_.user.waitMs, 3);
  assert.equal(h.ctx.timing_.user.heldMs, 2);
  assert.equal(h.ctx.timing_.script.n, 0);
});

test('json_: staging answers carry _t on a copy; production answers are exactly as before', () => {
  const prod = load(false);
  const result = { ok: true, ref: '900001' };
  assert.equal(prod.ctx.json_(result), JSON.stringify(result));

  const h = load(true);
  h.scriptLock = rawLock(h, { waitMs: 4 });
  h.ctx.timingStart_();
  const lock = h.ctx.scriptLock_('createRequestOnce');
  lock.waitLock(20000);
  h.tick(9);
  // Still held when the answer is written: json_ closes it, so its held time counts.
  const stored = { ok: true, ref: '900001' };
  const out = JSON.parse(h.ctx.json_(stored));
  assert.deepEqual(stored, { ok: true, ref: '900001' }, 'the object itself is never changed');
  assert.equal(out.ref, '900001');
  assert.equal(out._t.lockWaitMs, 4);
  assert.equal(out._t.lockHeldMs, 9);
  assert.equal(out._t.locks, 1);
  assert.equal(out._t.replayed, false);
  assert.deepEqual(h.scriptLock.log.at(-1), ['releaseLock']);
  // Arrays and non-objects are left alone.
  assert.equal(h.ctx.json_([1, 2]), '[1,2]');
});

test('doPost and doGet: staging answers carry _t, production answers never do', () => {
  for (const testHooks of [false, true]) {
    const h = load(testHooks);
    const post = JSON.parse(h.ctx.doPost({ postData: { contents: JSON.stringify({ action: 'nothing' }) } }));
    assert.equal(post.error, 'bad_request');
    assert.equal('_t' in post, testHooks, `doPost, testHooks ${testHooks}`);
    const get = JSON.parse(h.ctx.doGet({ parameter: { action: 'ping' } }));
    assert.equal(get.service, 'shorashim-booking');
    assert.equal('_t' in get, testHooks, `doGet, testHooks ${testHooks}`);
  }
});

test('replays are marked: consoleOnce_, createRequest_ and decideAndRecord_ answering from their store', () => {
  const h = load(true);
  h.ctx.timingStart_();
  let runs = 0;
  const first = h.ctx.consoleOnce_('sendSummary', 'e2e-resend-1', () => ({ ok: true, emailed: true, run: ++runs }));
  assert.equal(h.ctx.timing_.replayed, false);
  h.ctx.timingStart_();
  const again = h.ctx.consoleOnce_('sendSummary', 'e2e-resend-1', () => ({ ok: true, emailed: true, run: ++runs }));
  assert.equal(runs, 1);
  assert.deepEqual({ ...again }, { ...first });
  assert.equal(h.ctx.timing_.replayed, true);
  // An answer still in progress is not a replay.
  h.cache.set('console:block:e2e-block-1', 'in_progress');
  h.ctx.timingStart_();
  assert.equal(h.ctx.consoleOnce_('block', 'e2e-block-1', () => assert.fail('not run')).error, 'in_progress');
  assert.equal(h.ctx.timing_.replayed, false);

  h.ctx.createRequestOnce_ = () => ({ ok: true, ref: '900001' });
  h.ctx.timingStart_();
  h.ctx.createRequest_({ requestId: 'e2e-req-12345' });
  assert.equal(h.ctx.timing_.replayed, false);
  h.ctx.timingStart_();
  assert.equal(h.ctx.createRequest_({ requestId: 'e2e-req-12345' }).ref, '900001');
  assert.equal(h.ctx.timing_.replayed, true);

  h.ctx.decideOnce_ = () => ({ ok: true, result: 'declined', ref: '900002' });
  h.ctx.scheduleMirrorRefresh_ = () => {};
  h.ctx.timingStart_();
  h.ctx.decideAndRecord_('decline', 'req1@google.com', false, 'email');
  assert.equal(h.ctx.timing_.replayed, false);
  h.ctx.timingStart_();
  assert.equal(h.ctx.decideAndRecord_('decline', 'req1@google.com', false, 'email').result, 'declined');
  assert.equal(h.ctx.timing_.replayed, true);
  // The other action on a decided request is not a replay of its answer.
  h.ctx.timingStart_();
  assert.equal(h.ctx.decideAndRecord_('approve', 'req1@google.com', false, 'email').error, 'not_found');
  assert.equal(h.ctx.timing_.replayed, false);
});

test('production: a replay leaves no mark and the stored answer is unchanged', () => {
  const h = load(false);
  h.ctx.consoleOnce_('sendSummary', 'e2e-resend-1', () => ({ ok: true }));
  const again = h.ctx.consoleOnce_('sendSummary', 'e2e-resend-1', () => assert.fail('not run'));
  assert.deepEqual({ ...again }, { ok: true });
  assert.equal(h.ctx.timing_.replayed, false);
  assert.equal(h.ctx.json_(again), '{"ok":true}');
});

test('testRefreshMirrors: rebuilds now and says whether it did; refused without testHooks', () => {
  const h = load(true);
  const whys = [];
  h.ctx.refreshMirrors_ = (why) => {
    whys.push(why);
    h.tick(1200);
    return true;
  };
  const done = hook(h, 'testRefreshMirrors');
  assert.deepEqual([done.ok, done.refreshed, done.ms], [true, true, 1200]);
  assert.equal(done.startedAt, '2026-12-16T10:00:00.000Z');
  assert.deepEqual(whys, ['test']);
  h.ctx.refreshMirrors_ = () => undefined; // skipped: another rebuild held the mutex too long
  assert.equal(hook(h, 'testRefreshMirrors').refreshed, false);

  const prod = load(false);
  prod.ctx.refreshMirrors_ = () => assert.fail('never in production');
  assert.deepEqual(hook(prod, 'testRefreshMirrors'), { ok: false, error: 'bad_request' });
  assert.deepEqual(hook(prod, 'testTimings'), { ok: false, error: 'bad_request' });
});

test('refreshMirrors_: a skipped and a finished rebuild go to the timings ring on staging only', () => {
  for (const testHooks of [true, false]) {
    const h = load(testHooks);
    h.cache.set('mirrorRefreshRunning', 'someone-else');
    assert.equal(h.ctx.refreshMirrors_('queued'), undefined);
    h.cache.delete('mirrorRefreshRunning');
    h.ctx.refreshAvailabilitySnapshot_ = () => ({ from: '2026-12-16' });
    h.ctx.syncAdminSheet_ = () => h.tick(800);
    assert.equal(h.ctx.refreshMirrors_('test'), true);
    const ring = ringRecords(h).map((r) => [r.kind, r.why]);
    assert.deepEqual(ring, testHooks ? [['mirror.skipped', 'queued'], ['rebuild', 'test']] : []);
  }
  const h = load(true);
  h.cache.set('mirrorRefreshRunning', 'x');
  h.ctx.refreshMirrors_('queued');
  assert.equal(hook(h, 'testTimings').records[0].kind, 'mirror.skipped');
});

test('refreshMirrors_ on staging: the rebuild and skip records carry the mutex wait and the execution time so far', () => {
  const h = load(true);
  // A trigger run: its globals were set at load, so the execution started at load.
  h.tick(500);
  h.cache.set('mirrorRefreshRunning', 'someone-else');
  h.ctx.refreshMirrors_('calendar change');
  h.cache.delete('mirrorRefreshRunning');
  h.ctx.refreshAvailabilitySnapshot_ = () => ({ from: '2026-12-16' });
  h.ctx.syncAdminSheet_ = () => h.tick(800);
  h.ctx.refreshMirrors_('queued');
  const [skipped, rebuild] = ringRecords(h);
  assert.equal(skipped.kind, 'mirror.skipped');
  assert.equal(skipped.web, false);
  // The 30 s wait gave up: at least 30 s, in 1 s polls.
  assert.ok(skipped.waitMs >= 30000 && skipped.waitMs < 32000, String(skipped.waitMs));
  assert.equal(skipped.execMs, 500 + skipped.waitMs);
  assert.equal(rebuild.kind, 'rebuild');
  assert.equal(rebuild.ms, 800);
  // A free mutex: only the 200 ms check that the token stuck.
  assert.equal(rebuild.waitMs, 200);
  assert.ok(rebuild.execMs >= 500 + skipped.waitMs + 200 + 800, String(rebuild.execMs));
  // A web call (testRefreshMirrors) counts from its own start, and says it is one.
  h.tick(5000);
  hook(h, 'testRefreshMirrors');
  const web = ringRecords(h).find((r) => r.kind === 'rebuild' && r.why === 'test');
  assert.equal(web.web, true);
  assert.equal(web.waitMs, 200);
  assert.ok(web.execMs >= 1000 && web.execMs < 5000, String(web.execMs));
});

test('a trigger run (no doGet or doPost) records its script lock in the ring; a web call reports it in _t', () => {
  const h = load(true);
  h.scriptLock = rawLock(h, { waitMs: 12 });
  const lock = h.ctx.scriptLock_('onHoldReminderDue');
  lock.waitLock(20000);
  h.tick(30);
  lock.releaseLock();
  const [rec] = ringRecords(h);
  assert.deepEqual([rec.kind, rec.where, rec.waitMs, rec.heldMs, rec.web], ['lock', 'onHoldReminderDue', 12, 30, false]);
  // The script lock is released before the ring entry is written.
  h.order = [];
  const again = h.ctx.scriptLock_('onMirrorsDue');
  again.waitLock(1);
  again.releaseLock();
  assert.equal(h.order[0], 'release');
  assert.ok(h.order.slice(1).some((x) => x.startsWith('put timings:')), JSON.stringify(h.order));

  const web = load(true);
  web.ctx.timingStart_();
  const l = web.ctx.scriptLock_('decideOnce');
  l.waitLock(1);
  l.releaseLock();
  assert.deepEqual(ringRecords(web), []);
});

test('the reCAPTCHA score goes into _t and the ring on staging, nowhere in production', () => {
  for (const testHooks of [true, false]) {
    const h = load(testHooks);
    h.ctx.UrlFetchApp = { fetch: () => ({ getContentText: () => JSON.stringify({ success: true, score: 0.3, action: 'booking_request' }) }) };
    h.ctx.CONFIG.recaptchaSecret = 's';
    h.ctx.CONFIG.recaptchaMinScore = 0;
    h.ctx.timingStart_();
    assert.equal(h.ctx.verifyRecaptcha_('token'), true);
    const out = JSON.parse(h.ctx.json_({ ok: true }));
    if (testHooks) {
      assert.equal(out._t.recaptchaScore, 0.3);
      assert.deepEqual(ringRecords(h).map((r) => [r.kind, r.score]), [['recaptcha', 0.3]]);
    } else {
      assert.deepEqual(out, { ok: true });
      assert.deepEqual(ringRecords(h), []);
    }
  }
});

/** The admin sheet's בקשות row `row` holding `id` and `choice`, ticked or not; what the handler wrote. */
function sheetRow(h, { id = 'req1@google.com', choice = 'אישור', ticked = true, sheetId = 'admin', column = 15 } = {}) {
  const written = [];
  const cells = { 14: choice, 15: ticked, 17: id };
  const cell = (row, col) => ({
    getSheet: () => sheet,
    getColumn: () => col,
    getNumRows: () => 1,
    getRow: () => row,
    getValue: () => cells[col],
    setValue: (v) => {
      written.push([row, col, v]);
      cells[col] = v;
    },
  });
  const sheet = {
    getName: () => 'בקשות',
    getParent: () => ({ getId: () => sheetId, toast: () => {} }),
    getRange: (row, col, rows, cols) => (rows ? { getValues: () => [Array.from({ length: cols }, (_, i) => cells[i + 1] ?? '')] } : cell(row, col)),
  };
  const range = cell(5, column);
  h.ctx.SpreadsheetApp = { openById: () => ({ getSheetByName: () => sheet }) };
  return { sheet, range, written, cells };
}

test('onSheetEdit answers the branch it took; testFireSheetEdit passes expectId and returns it', () => {
  const h = load(true);
  const decided = [];
  h.ctx.decideAndRecord_ = (action, id, sync, actor) => {
    decided.push([action, id, sync, actor]);
    return { ok: true, result: action === 'approve' ? 'approved' : 'declined' };
  };
  assert.equal(h.ctx.onSheetEdit(null), 'ignored');
  assert.equal(h.ctx.onSheetEdit({ range: sheetRow(h, { column: 14 }).range }), 'ignored');
  assert.equal(h.ctx.onSheetEdit({ range: sheetRow(h, { sheetId: 'other' }).range }), 'ignored');
  assert.equal(h.ctx.onSheetEdit({ range: sheetRow(h, { ticked: false }).range }), 'not_ticked');

  const noId = sheetRow(h, { id: '' });
  assert.equal(h.ctx.onSheetEdit({ range: noId.range }), 'no_id');
  assert.deepEqual(noId.written, [[5, 15, false]]);

  const none = sheetRow(h, { choice: '' });
  const s3 = hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com' });
  assert.deepEqual([s3.ok, s3.branch, s3.confirmTicked], [true, 'no_action', false]);
  assert.deepEqual(none.written, [[5, 15, false]]);

  // The row holds another request now: nothing is decided, the tick and the action are undone.
  const moved = sheetRow(h, { id: 'someone-else@google.com', choice: 'דחייה' });
  const mismatch = hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com' });
  assert.deepEqual([mismatch.branch, mismatch.confirmTicked], ['mismatch', false]);
  assert.deepEqual(moved.written, [[5, 15, false], [5, 14, '']]);
  assert.deepEqual(decided, []);

  sheetRow(h, { choice: 'אישור' });
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com' }).branch, 'decided');
  assert.deepEqual(decided, [['approve', 'req1@google.com', true, 'sheet']]);
  // Without expectId (an older suite) it decides as before.
  sheetRow(h, { choice: 'דחייה' });
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5 }).branch, 'decided');

  h.ctx.decideAndRecord_ = () => ({ ok: false, error: 'unavailable' });
  h.ctx.refreshMirrors_ = () => true;
  const refused = sheetRow(h);
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com' }).branch, 'refused');
  assert.deepEqual(refused.written, [[5, 15, false]]);
});

test('production: expectId on an event is ignored, so a real edit is decided as before', () => {
  const h = load(false);
  const decided = [];
  h.ctx.decideAndRecord_ = (action, id) => {
    decided.push([action, id]);
    return { ok: true, result: 'approved' };
  };
  const { range, written } = sheetRow(h, { id: 'req1@google.com' });
  assert.equal(h.ctx.onSheetEdit({ range, testExpectId: 'someone-else@google.com' }), 'decided');
  assert.deepEqual(decided, [['approve', 'req1@google.com']]);
  assert.deepEqual(written, []);
  // And the hook itself is refused.
  assert.deepEqual(hook(h, 'testFireSheetEdit', { row: 5, expectId: 'x' }), { ok: false, error: 'bad_request' });
});

test('every LockService lock in src goes through scriptLock_ or userLock_ (Timing.js is the one place it is taken)', () => {
  const found = [];
  for (const f of fs.readdirSync(path.join(here, 'src')).filter((f) => f.endsWith('.js') && f !== 'Timing.js')) {
    const src = fs.readFileSync(path.join(here, 'src', f), 'utf8');
    for (const m of src.matchAll(/LockService\.get\w+Lock\(/g)) found.push(`${f}: ${m[0]}`);
  }
  assert.deepEqual(found, []);
});

test('testFireSheetEdit with a requestId runs once: a retry gets the first answer, not the cell it unticked', () => {
  const h = load(true);
  let decisions = 0;
  h.ctx.decideAndRecord_ = () => {
    decisions++;
    return { ok: true, result: 'approved' };
  };
  sheetRow(h, { choice: 'אישור' });
  const first = hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com', requestId: 'e2e-sheet-abc12345' });
  assert.equal(first.branch, 'decided');
  assert.equal(first._t.replayed, false);
  // The retry: the cell is unticked now (as after the first run); the stored answer comes back.
  sheetRow(h, { choice: 'אישור', ticked: false });
  const retry = hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com', requestId: 'e2e-sheet-abc12345' });
  assert.equal(retry.branch, 'decided');
  assert.equal(retry._t.replayed, true);
  assert.equal(decisions, 1);
  // A new requestId is a new attempt.
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com', requestId: 'e2e-sheet-abc12346' }).branch, 'not_ticked');
});

test('testFireSheetEdit: the handler shows no toast from the hook; real edits still get theirs', () => {
  const h = load(true);
  h.ctx.decideAndRecord_ = () => ({ ok: true, result: 'approved' });
  for (const [choice, branch] of [['', 'no_action'], ['אישור', 'decided']]) {
    const row = sheetRow(h, { choice });
    row.sheet.getParent = () => ({ getId: () => 'admin', toast: () => { throw new Error('Cannot call SpreadsheetApp.showNotification() from this context'); } });
    const res = hook(h, 'testFireSheetEdit', { row: 5, expectId: 'req1@google.com', requestId: `e2e-toast-${branch}` });
    assert.deepEqual([res.ok, res.branch, 'error' in res], [true, branch, false]);
  }
  // A refused decision goes on to its rebuild, as in the Sheets UI.
  h.ctx.decideAndRecord_ = () => ({ ok: false, error: 'unavailable' });
  let rebuilt = 0;
  h.ctx.refreshMirrors_ = () => ++rebuilt;
  sheetRow(h);
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5, requestId: 'e2e-refused-1' }).branch, 'refused');
  assert.equal(rebuilt, 1);
  // Production (and a real edit on staging, without testHook) shows the toast.
  for (const testHooks of [false, true]) {
    const p = load(testHooks);
    p.ctx.decideAndRecord_ = () => ({ ok: true, result: 'approved' });
    const toasts = [];
    const row = sheetRow(p, { choice: 'אישור' });
    row.sheet.getParent = () => ({ getId: () => 'admin', toast: (t) => toasts.push(t) });
    assert.equal(p.ctx.onSheetEdit({ range: row.range, testHook: true }), 'decided');
    assert.equal(toasts.length, testHooks ? 0 : 1, `testHooks ${testHooks}: a testHook flag works on staging only`);
    p.ctx.onSheetEdit({ range: sheetRow(p, { choice: 'אישור' }).range });
  }
});

test('testFireSheetEdit: a handler that throws after its choice answers the branch it reached, for the retry too', () => {
  const h = load(true);
  h.ctx.decideAndRecord_ = () => ({ ok: false, error: 'unavailable' });
  h.ctx.refreshMirrors_ = () => true;
  const row = sheetRow(h);
  const cellAt = row.sheet.getRange;
  row.sheet.getRange = (r, c, rows, cols) => (rows || c !== 15 ? cellAt(r, c, rows, cols) : row.range);
  row.range.setValue = () => {
    throw new Error('Service Spreadsheets failed');
  };
  const res = hook(h, 'testFireSheetEdit', { row: 5, requestId: 'e2e-throw-12345' });
  assert.deepEqual([res.ok, res.branch], [true, 'refused']);
  assert.match(res.error, /Service Spreadsheets failed/);
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5, requestId: 'e2e-throw-12345' }).branch, 'refused');
});

test('testFireSheetEdit: a throw before the handler frees the requestId; one after it is answered and kept', () => {
  const h = load(true);
  let decisions = 0;
  h.ctx.decideAndRecord_ = () => {
    decisions++;
    return { ok: true, result: 'approved' };
  };
  const row = sheetRow(h, { choice: 'אישור' });
  const working = h.ctx.SpreadsheetApp;
  let fail = true;
  h.ctx.SpreadsheetApp = { openById: (id) => {
    if (fail) {
      fail = false;
      throw new Error('Service unavailable');
    }
    return working.openById(id);
  } };
  const failed = hook(h, 'testFireSheetEdit', { row: 5, requestId: 'e2e-open-12345' });
  assert.deepEqual([failed.ok, failed.error], [false, 'server_error']);
  assert.equal(h.cache.has('test:sheetEdit:e2e-open-12345'), false, 'not left in_progress');
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5, requestId: 'e2e-open-12345' }).branch, 'decided');
  assert.equal(decisions, 1);

  // The final read of the box fails after the handler ran: answered, with confirmTicked unknown.
  const after = sheetRow(h, { choice: 'אישור' });
  let reads = 0;
  const getValue = after.range.getValue;
  after.range.getValue = () => {
    if (++reads > 1) throw new Error('read failed');
    return getValue();
  };
  const cellAt = after.sheet.getRange;
  after.sheet.getRange = (r, c, rows, cols) => (rows || c !== 15 ? cellAt(r, c, rows, cols) : after.range);
  const res = hook(h, 'testFireSheetEdit', { row: 5, requestId: 'e2e-read-12345' });
  assert.deepEqual([res.ok, res.branch, res.confirmTicked], [true, 'decided', null]);
  assert.match(res.error, /read failed/);
  assert.equal(hook(h, 'testFireSheetEdit', { row: 5, requestId: 'e2e-read-12345' }).branch, 'decided');
  assert.equal(decisions, 2);
});
