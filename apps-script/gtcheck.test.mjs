// GtCheck.js run in Node with stand-ins for Drive (UrlFetchApp), Script Properties, the cache, the
// triggers and MailApp, over the committed exports of the real guest-facing Docs: the baseline, the
// emails only on news, failures that are never deletions, unread Docs, the bot's sync, the lease and
// the state's size.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, '../shared/fixtures/gt');
const GUEST = ['cancellation-policy', 'hours-and-packages', 'house-rules-and-property', 'prices-and-booking'];
const DOC = 'application/vnd.google-apps.document';
const FOLDER = 'application/vnd.google-apps.folder';
const MONDAY = Date.parse('2026-12-21T05:00:00Z');
const SUNDAY = Date.parse('2026-12-20T05:00:00Z');
const DAY = 86400000;
const exportOf = (name) => fs.readFileSync(path.join(FIXTURES, `${name}.export.md`), 'utf8');
const strip = (file) => fs.readFileSync(path.join(here, file), 'utf8').replace(/^export /gm, '');

function load({ config = {}, now = MONDAY } = {}) {
  const props = new Map();
  const mails = [];
  const triggers = [];
  const cache = new Map();
  const logged = [];
  const clock = { now };
  // The folder: root (README, internal/, sheets/, the guest-facing folder), each Doc's export.
  const drive = {
    folders: {
      rootFolder0001: [
        { id: 'readmeDoc0001', name: 'README', mimeType: DOC, version: '1' },
        { id: 'guestFolder001', name: 'guest-facing', mimeType: FOLDER },
        { id: 'internalFold01', name: 'internal', mimeType: FOLDER },
        { id: 'sheetsFolder01', name: 'sheets', mimeType: FOLDER },
      ],
      internalFold01: [{ id: 'decisionLog001', name: 'decision-log', mimeType: DOC, version: '7' }],
      sheetsFolder01: [{ id: 'sheetInSheets1', name: 'prices copy', mimeType: DOC, version: '1' }],
      guestFolder001: GUEST.map((name, i) => ({ id: `guestDoc000${i}`, name, mimeType: DOC, version: '1', modifiedTime: '2026-12-18T10:00:00.000Z' })),
    },
    docs: Object.fromEntries([
      ...GUEST.map((name, i) => [`guestDoc000${i}`, exportOf(name)]),
      ['readmeDoc0001', '# README\n\nמי קורא מה.\n'],
      ['decisionLog001', '# decision log\n\nD1.\n'],
      ['sheetInSheets1', '# never read\n'],
    ]),
    failList: false,
    failExport: new Set(),
    exports: [],
    map: null,
  };
  const response = (code, text) => ({ getResponseCode: () => code, getContentText: () => text });
  const UrlFetchApp = {
    fetch: (url, opts) => {
      if (url === 'https://site.example/gt-map.json') return drive.map ? response(200, drive.map) : response(404, 'no');
      assert.match(opts.headers.Authorization, /^Bearer /);
      assert.equal(opts.muteHttpExceptions, true);
      const u = new URL(url);
      const exported = /\/files\/([^/]+)\/export$/.exec(u.pathname);
      if (exported) {
        drive.exports.push(exported[1]);
        if (drive.failExport.has(exported[1])) return response(500, 'boom');
        return response(200, drive.docs[exported[1]]);
      }
      if (drive.failList) return response(503, 'unavailable');
      const folder = /^'([^']+)' in parents and trashed = false$/.exec(u.searchParams.get('q'))[1];
      return response(200, JSON.stringify({ files: drive.folders[folder] ?? [] }));
    },
  };
  const PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (key) => (props.has(key) ? props.get(key) : null),
      // Apps Script refuses a value over 9 KB (UTF-8).
      setProperty: (key, value) => {
        if (Buffer.byteLength(String(value), 'utf8') > 9 * 1024) throw new Error('Argument too large: value');
        props.set(key, String(value));
      },
      deleteProperty: (key) => props.delete(key),
    }),
  };
  const chain = (name, record) => {
    const t = { name };
    const step = { atHour: (h) => ((t.hour = h), step), nearMinute: (m) => ((t.minute = m), step), everyDays: (d) => ((t.days = d), step),
      inTimezone: (z) => ((t.zone = z), step), everyMinutes: () => step, create: () => record.push(t) };
    return { timeBased: () => step };
  };
  const ScriptApp = {
    getOAuthToken: () => 'token',
    getProjectTriggers: () => triggers.map((t) => ({ getHandlerFunction: () => t.name })),
    newTrigger: (name) => chain(name, triggers),
  };
  const CacheService = { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) };
  const MailApp = { sendEmail: (o) => mails.push({ to: o.to, subject: o.subject, body: o.body }) };
  const Utilities = {
    formatDate: (date, tz, pattern) => {
      assert.equal(pattern, 'u');
      const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(date);
      return String(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(day) + 1);
    },
  };
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} }, UrlFetchApp, PropertiesService, ScriptApp, CacheService, MailApp, Utilities, JSON, Math,
    CONSOLE_URL: 'https://x/admin/',
    CONFIG: { ownerEmail: 'owner@example.com', gtFolderId: 'rootFolder0001', gtGuestFolderId: 'guestFolder001', ...config },
    Date: class extends Date {
      constructor(...a) { super(...(a.length ? a : [clock.now])); }
      static now() { return clock.now; }
    },
  });
  vm.runInContext(strip('../shared/rules.js'), ctx);
  vm.runInContext(strip('../shared/gt-map.js'), ctx);
  for (const file of ['src/BotStatus.js', 'src/Mail.js', 'src/GtCheck.js']) vm.runInContext(fs.readFileSync(path.join(here, file), 'utf8'), ctx);
  ctx.logEvent_ = (type, fields) => logged.push({ type, ...fields });
  ctx.logMessage_ = (err) => String(err && err.message ? err.message : err).slice(0, 40);
  const state = () => JSON.parse(props.get('gtCheckState'));
  return { ctx, props, mails, triggers, cache, logged, clock, drive, state };
}

const setDoc = (env, name, edit) => {
  const id = `guestDoc000${GUEST.indexOf(name)}`;
  env.drive.docs[id] = edit(env.drive.docs[id]);
};
const lateBrideDay = (text) => text.replace('| bride\\_day | 0 | 08:00 | 0 | 16:00 |', '| bride\\_day | 0 | 08:00 | 0 | 17:00 |');

test('dark without both folder IDs: no run, no trigger, nothing on the console', () => {
  for (const config of [{ gtFolderId: '' }, { gtGuestFolderId: undefined }, { gtFolderId: 'short' }]) {
    const env = load({ config });
    env.ctx.gtCheck();
    env.ctx.ensureGtCheck_();
    assert.deepEqual([env.mails.length, env.triggers.length, env.props.size, env.drive.exports.length], [0, 0, 0, 0]);
    assert.equal(env.ctx.gtCheckForConsole_(), null);
    assert.equal(env.ctx.gtCheckRun_({}).error, 'not_configured');
  }
});

test('the daily 07:00 trigger is ensured once, then cached', () => {
  const env = load();
  env.ctx.ensureGtCheck_();
  env.ctx.ensureGtCheck_();
  assert.deepEqual(env.triggers, [{ name: 'gtCheck', hour: 7, minute: 0, days: 1, zone: 'Asia/Jerusalem' }]);
  env.cache.clear();
  env.ctx.ensureGtCheck_();
  assert.equal(env.triggers.length, 1, 'an existing trigger is not added twice');
});

test('the first run is a baseline: one email, no change flood; an unchanged folder then sends nothing', () => {
  const env = load();
  const first = env.ctx.gtCheckRun_({});
  assert.equal(first.ok, true);
  assert.equal(first.baseline, true);
  assert.deepEqual([...first.open], []);
  assert.equal(env.mails.length, 1);
  assert.equal(env.mails[0].subject, 'מקור אמת: בדיקה ראשונה, 0 פערים');
  assert.equal(env.mails[0].to, 'owner@example.com');
  assert.doesNotMatch(env.mails[0].body, /השתנה|חדש ·/);
  const st = env.state();
  assert.ok(st.units['G-HRS-01'] && st.units['package-hours'] && st.units['doc:readmeDoc0001'] && st.units['doc:decisionLog001']);
  assert.ok(!st.units['doc:sheetInSheets1'], 'sheets/ is never read');
  assert.ok(!env.drive.exports.includes('sheetInSheets1'));
  assert.equal(Object.keys(st.units).filter((k) => /^G-/.test(k)).length, Object.keys(env.ctx.GT_MAP.facts).length);
  assert.equal(st.mapSource, 'deployed');
  assert.equal(env.logged.at(-1).type, 'gt.check');

  env.clock.now += DAY;
  env.drive.exports.length = 0;
  const second = env.ctx.gtCheckRun_({});
  assert.equal(second.mailed, false);
  assert.equal(env.mails.length, 1, 'nothing changed, no email');
  assert.ok(!env.drive.exports.includes('readmeDoc0001'), 'an internal Doc whose version is unchanged is not exported again');
});

test('a new difference, then its resolution, each give one email; the console lists it while open', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  setDoc(env, 'hours-and-packages', lateBrideDay);
  env.clock.now += DAY;
  const run = env.ctx.gtCheckRun_({});
  const key = env.ctx.gtMismatchKey({ unit: 'package-hours', consumer: 'STAY_HOURS.bride_day.out', expected: '17:00', actual: '16:00' });
  assert.deepEqual([...run.newKeys], [key]);
  assert.equal(env.mails.length, 2);
  assert.equal(env.mails[1].subject, 'מקור אמת: 1 פערים חדשים, 1 שינויים');
  assert.match(env.mails[1].body, /package-hours · STAY_HOURS\.bride_day\.out · 17:00 → 16:00/);
  assert.match(env.mails[1].body, /package-hours · השתנה · לבדוק: rules\.js STAY_HOURS/);
  assert.match(env.mails[1].body, /עדיין פתוחים: 1/);
  const shown = env.ctx.gtCheckForConsole_();
  assert.deepEqual([...shown.open.map((o) => o.key)], [key]);
  assert.equal(shown.ok, true);

  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2, 'still open, nothing new: no email');

  setDoc(env, 'hours-and-packages', (t) => t.replace('| 0 | 17:00 |', '| 0 | 16:00 |'));
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 3);
  assert.match(env.mails[2].body, /פערים שנפתרו:\n• package-hours · STAY_HOURS\.bride_day\.out · 17:00 → 16:00/);
  assert.equal(env.ctx.gtCheckForConsole_().open.length, 0);
});

test('a changed fact without a number change is reported once, with its consumers', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  setDoc(env, 'house-rules-and-property', (t) => t.replace('מקום חניה אחד להזמנה.', 'מקום חניה אחד בלבד להזמנה.'));
  env.clock.now += DAY;
  const run = env.ctx.gtCheckRun_({});
  assert.deepEqual([...run.newKeys], []);
  assert.equal(env.mails.length, 2);
  assert.equal(env.mails[1].subject, 'מקור אמת: 0 פערים חדשים, 1 שינויים');
  assert.match(env.mails[1].body, /G-PRK-01 · חניה · השתנה · לבדוק: site, faq, terms, bot/);
  assert.doesNotMatch(env.mails[1].body, /מקום חניה אחד בלבד/, 'never quotes the paragraph');
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2);
});

test('a number changed in a fact is a difference against the registry', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  setDoc(env, 'hours-and-packages', (t) => t.replace('עד 5 משתתפות', 'עד 6 משתתפות'));
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.match(env.mails[1].body, /G-HRS-09 · משתתפות ביום ההתארגנות · site, terms, agreement, bot · 6 → 5/);
});

test('a backend behind main: a deployed constant that differs, or is missing, is a difference', () => {
  const env = load();
  vm.runInContext('STAY_HOURS.bride_day.out = "15:30"; HOLD_HOURS = undefined;', env.ctx);
  const run = env.ctx.gtCheckRun_({});
  const texts = run.open.map((o) => o.s);
  assert.ok(texts.includes('G-HRS-03 · התארגנות בלבד · STAY_HOURS.bride_day.out · 16:00 → 15:30'), texts.join('\n'));
  assert.ok(texts.includes('package-hours · STAY_HOURS.bride_day.out · 16:00 → 15:30'));
  assert.ok(texts.includes('G-BKG-01 · בקשה להזמנה · HOLD_HOURS · 24 → חסר בשרת'));
  assert.match(env.mails[0].subject, /^מקור אמת: בדיקה ראשונה, \d+ פערים$/);
});

test('the registry the site publishes is used when valid, else the deployed copy; its roots never reach other globals', () => {
  const env = load({ config: { gtMapUrl: 'https://site.example/gt-map.json' } });
  const published = JSON.parse(vm.runInContext('gtMapJson()', env.ctx));
  published.facts['G-HRS-09'].consts.push({ path: 'CONFIG', token: '5' });
  published.roots.push('CONFIG');
  env.drive.map = JSON.stringify(published);
  const run = env.ctx.gtCheckRun_({});
  assert.equal(run.mapSource, 'site');
  assert.deepEqual([...run.open.map((o) => o.s)], ['G-HRS-09 · משתתפות ביום ההתארגנות · CONFIG · 5 → חסר בשרת']);
  assert.match(env.mails[0].body, /\(מהאתר\)/);

  const broken = load({ config: { gtMapUrl: 'https://site.example/gt-map.json' } });
  broken.drive.map = '{"version":"nope"}';
  assert.equal(broken.ctx.gtCheckRun_({}).mapSource, 'deployed');
  const missing = load({ config: { gtMapUrl: 'https://site.example/gt-map.json' } });
  assert.equal(missing.ctx.gtCheckRun_({}).mapSource, 'deployed', 'a 404 falls back too');
});

test('a failed listing is never deletions: an incident after two failed runs, one email on recovery', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  const units = Object.keys(env.state().units).length;
  env.drive.failList = true;
  env.clock.now += DAY;
  assert.equal(env.ctx.gtCheckRun_({}).error, 'failed');
  assert.equal(env.mails.length, 1, 'one failed run: no email');
  assert.equal(Object.keys(env.state().units).length, units, 'the state is kept');
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2);
  assert.equal(env.mails[1].subject, 'מקור אמת: הבדיקה היומית נכשלת');
  assert.equal(env.ctx.gtCheckForConsole_().ok, false);
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2, 'one email per incident');
  env.drive.failList = false;
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 3);
  assert.match(env.mails[2].body, /הבדיקה היומית חזרה לפעול/);
  assert.doesNotMatch(env.mails[2].body, /נמחק/);
  assert.equal(env.ctx.gtCheckForConsole_().ok, true);
});

test('a Doc that cannot be read keeps its facts: no deletions, one line the first time only', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  env.drive.failExport.add('guestDoc0001');
  env.clock.now += DAY;
  const run = env.ctx.gtCheckRun_({});
  assert.equal(run.unread, 1);
  assert.deepEqual([...run.open], [], 'its facts are not "missing"');
  assert.equal(env.mails.length, 2);
  assert.match(env.mails[1].body, /מסמכים שלא נקראו הפעם:\n• hours-and-packages/);
  assert.doesNotMatch(env.mails[1].body, /נמחק/);
  assert.ok(env.state().units['G-HRS-01'], 'kept');
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2, 'the same unread Doc is not reported again');
});

test('an open difference of an unread Doc stays open; it is not resolved by not being read', () => {
  const env = load();
  setDoc(env, 'hours-and-packages', lateBrideDay);
  env.ctx.gtCheckRun_({});
  env.drive.failExport.add('guestDoc0001');
  env.clock.now += DAY;
  const run = env.ctx.gtCheckRun_({});
  assert.equal(run.open.length, 1);
  assert.doesNotMatch(env.mails.at(-1).body, /שנפתרו/);
});

test('a deleted fact: its difference is closed by the deletion, and a registered fact missing is a new difference', () => {
  const env = load();
  setDoc(env, 'hours-and-packages', (t) => t.replace('עד 5 משתתפות', 'עד 6 משתתפות'));
  env.ctx.gtCheckRun_({});
  setDoc(env, 'hours-and-packages', (t) => t.replace(/### G-HRS-09[^#]*/, ''));
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  const body = env.mails.at(-1).body;
  assert.match(body, /נסגרו כי העובדה נמחקה:\n• G-HRS-09/);
  assert.match(body, /פערים חדשים[^\n]*:\n• G-HRS-09 · site, terms, agreement, bot · נמחק מהתיקייה → רשום/);
  assert.match(body, /G-HRS-09 · נמחק/);
});

test('a new fact that is not registered is reported once', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  setDoc(env, 'house-rules-and-property', (t) => `${t}\n\n### G-HSE-12 \\| חדש\n\nעובדה חדשה.\n`);
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.match(env.mails[1].body, /G-HSE-12 · חדש · GT_MAP · רשום → לא רשום/);
  assert.match(env.mails[1].body, /G-HSE-12 · חדש · חדש/);
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2);
});

test('internal Docs: a change is one line by name; the README too', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  env.drive.folders.internalFold01[0].version = '8';
  env.drive.docs.decisionLog001 = '# decision log\n\nD1.\n\nD2.\n';
  env.drive.folders.rootFolder0001[0].version = '2';
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.match(env.mails[1].body, /מסמך פנימי: decision-log · השתנה/);
  assert.doesNotMatch(env.mails[1].body, /README/, 'a new version with the same text is no change');
});

test('the bot: behind by the 26-hour rule only with a fresh status; a stale status is skipped', () => {
  const report = (env, receivedAt, groundTruth) => {
    env.props.set('botStatus', JSON.stringify({ v: 1, mode: 'LIVE', groundTruth }));
    env.props.set('botStatusMeta', JSON.stringify({ t: 1, receivedAt: new Date(receivedAt).toISOString(), mode: 'LIVE' }));
  };
  const edited = Date.parse('2026-12-18T10:00:00.000Z');
  const env = load();
  report(env, MONDAY - 10 * 60000, { state: 'ok', syncedAt: '2026-12-18T02:00:00.000Z' });
  const run = env.ctx.gtCheckRun_({});
  assert.deepEqual([...run.open.map((o) => o.s)], ['bot · bot · עריכה מלפני 26 שעות → לא סונכרן']);
  // A further edit while it is behind does not reopen it: the key has no edit time.
  env.drive.folders.guestFolder001[0].modifiedTime = '2026-12-19T09:00:00.000Z';
  report(env, MONDAY + DAY - 10 * 60000, { state: 'ok', syncedAt: '2026-12-18T02:00:00.000Z' });
  env.clock.now += DAY;
  const again = env.ctx.gtCheckRun_({});
  assert.deepEqual([...again.newKeys], []);
  assert.equal(again.open.length, 1);

  const synced = load();
  report(synced, MONDAY - 10 * 60000, { state: 'ok', syncedAt: '2026-12-19T02:00:00.000Z' });
  assert.deepEqual([...synced.ctx.gtCheckRun_({}).open], []);

  const recent = load({ now: edited + 20 * 3600000 });
  report(recent, edited + 20 * 3600000 - 60000, { state: 'ok', syncedAt: '2026-12-18T02:00:00.000Z' });
  assert.deepEqual([...recent.ctx.gtCheckRun_({}).open], [], 'an edit under 26 hours old is not "behind" yet');

  const stale = load();
  report(stale, MONDAY - 2 * 3600000, { state: 'failing', syncedAt: '2026-12-01T02:00:00.000Z' });
  assert.deepEqual([...stale.ctx.gtCheckRun_({}).open], [], 'a status over an hour old is skipped');

  // A failing sync is listed, but on its own sends no email (the bot alerts the owner itself).
  const failing = load();
  failing.ctx.gtCheckRun_({});
  report(failing, MONDAY + DAY - 60000, { state: 'failing', syncedAt: '2026-12-19T02:00:00.000Z' });
  failing.clock.now += DAY;
  const listed = failing.ctx.gtCheckRun_({});
  assert.deepEqual([...listed.open.map((o) => o.s)], ['bot · bot · ok → failing']);
  assert.equal(failing.mails.length, 1);
  // Not checked (stale status): the open bot item is kept, not resolved.
  failing.clock.now += DAY;
  assert.equal(failing.ctx.gtCheckRun_({}).open.length, 1);
  // Quiet: no Sunday reminder for it alone, and its end is no news either.
  failing.clock.now = SUNDAY + 7 * DAY;
  failing.ctx.gtCheckRun_({});
  assert.equal(failing.mails.length, 1, 'no reminder for a quiet item');
  report(failing, failing.clock.now + DAY - 60000, { state: 'ok', syncedAt: new Date(failing.clock.now + DAY - 120000).toISOString() });
  failing.clock.now += DAY;
  assert.equal(failing.ctx.gtCheckRun_({}).open.length, 0);
  assert.equal(failing.mails.length, 1, 'its resolution sends nothing');
});

test('the lease: a run that finds one held exits busy, and never takes the booking locks', () => {
  const env = load();
  env.props.set('gtCheckRunningUntil', String(MONDAY + 60000));
  assert.deepEqual({ ...env.ctx.gtCheckRun_({}) }, { ok: false, busy: true });
  assert.equal(env.drive.exports.length, 0);
  env.clock.now += 2 * 60000;
  assert.equal(env.ctx.gtCheckRun_({}).ok, true, 'an expired lease is ignored');
  assert.equal(env.props.has('gtCheckRunningUntil'), false, 'released after the run');
  assert.equal(fs.readFileSync(path.join(here, 'src/GtCheck.js'), 'utf8').match(/scriptLock_|userLock_|LockService/g), null);
});

test('a real run with many differences keeps the stored state under 8 KB of UTF-8', () => {
  const env = load();
  // Every hour in the table and every fact's numbers off by one: dozens of differences, Hebrew labels.
  setDoc(env, 'hours-and-packages', (t) => t.replace(/(\d\d):00/g, (m, h) => `${String((Number(h) + 1) % 24).padStart(2, '0')}:00`));
  setDoc(env, 'cancellation-policy', (t) => t.replace(/(\d+)/g, (m) => String(Number(m) + 1)));
  const run = env.ctx.gtCheckRun_({});
  assert.ok(run.open.length > 20, String(run.open.length));
  assert.ok(Buffer.byteLength(env.props.get('gtCheckState'), 'utf8') <= 8000);
});

test('an error inside the evaluation (the mail quota) is a failure: state kept, the incident email on the second day', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  const units = env.state().units;
  setDoc(env, 'hours-and-packages', lateBrideDay);
  const sent = env.ctx.MailApp.sendEmail;
  let quota = true;
  env.ctx.MailApp.sendEmail = (o) => { if (quota) throw new Error('Service invoked too many times'); sent(o); };
  env.clock.now += DAY;
  assert.deepEqual({ ...env.ctx.gtCheckRun_({}) }, { ok: false, error: 'failed', mailed: false });
  assert.deepEqual(env.state().units, units, 'the state is kept: the new difference is not recorded without its email');
  assert.equal(env.state().failures, 1);
  assert.equal(env.props.has('gtCheckRunningUntil'), false);
  // A parser or Drive error the next day: the second failure in a row sends the incident email.
  quota = false;
  env.ctx.gtParseExport = () => { throw new Error('parser'); };
  env.clock.now += DAY;
  assert.equal(env.ctx.gtCheckRun_({}).mailed, true);
  assert.equal(env.mails.at(-1).subject, 'מקור אמת: הבדיקה היומית נכשלת');
  assert.equal(env.ctx.gtCheckForConsole_().ok, false);
  // Recovered: the difference is reported now, with the recovery.
  vm.runInContext(fs.readFileSync(path.join(here, '../shared/gt-map.js'), 'utf8').replace(/^export /gm, ''), env.ctx);
  env.clock.now += DAY;
  const back = env.ctx.gtCheckRun_({});
  assert.equal(back.ok, true);
  assert.equal(back.baseline, false);
  assert.match(env.mails.at(-1).body, /הבדיקה היומית חזרה לפעול[\s\S]*STAY_HOURS\.bride_day\.out · 17:00 → 16:00/);
});

test('a failed first run leaves no baseline behind it: the next good run is the baseline', () => {
  for (const fail of ['listing', 'mail']) {
    const env = load();
    if (fail === 'listing') env.drive.failList = true;
    const sent = env.ctx.MailApp.sendEmail;
    if (fail === 'mail') env.ctx.MailApp.sendEmail = () => { throw new Error('quota'); };
    assert.equal(env.ctx.gtCheckRun_({}).ok, false);
    assert.ok(env.state().lastRunAt && !env.state().lastOkAt);
    env.drive.failList = false;
    env.ctx.MailApp.sendEmail = sent;
    env.clock.now += DAY;
    const good = env.ctx.gtCheckRun_({});
    assert.equal(good.baseline, true, fail);
    assert.equal(env.mails.length, 1);
    assert.match(env.mails[0].subject, /בדיקה ראשונה/);
    assert.doesNotMatch(env.mails[0].body, /חדש ·|השתנה/, 'no flood of "new"');
  }
});

test('an empty guest-facing folder, or Docs with no facts, is a failed read, never mass deletions', () => {
  for (const empty of ['no Docs', 'no facts']) {
    const env = load();
    env.ctx.gtCheckRun_({});
    const before = env.props.get('gtCheckState');
    if (empty === 'no Docs') env.drive.folders.guestFolder001 = [];
    else for (const id of Object.keys(env.drive.docs)) if (/^guestDoc/.test(id)) env.drive.docs[id] = '# ריק\n\nאין כאן כלום.\n';
    env.clock.now += DAY;
    assert.equal(env.ctx.gtCheckRun_({}).error, 'failed', empty);
    assert.equal(env.mails.length, 1, `${empty}: no email after one failure`);
    const after = env.state();
    assert.deepEqual(after.units, JSON.parse(before).units, `${empty}: every unit kept`);
    assert.deepEqual(after.open, {});
    assert.equal(after.failures, 1);
  }
});

test('the state fits the 9 KB property: forty internal Docs with long names lose their names, not their hashes', () => {
  const env = load();
  env.drive.folders.internalFold01 = Array.from({ length: 45 }, (_, i) => ({ id: `internalDoc${String(i).padStart(20, '0')}`, name: 'מסמך פנימי עם שם ארוך מאוד שמגיע לארבעים תווים'.slice(0, 40) + i, mimeType: DOC, version: '1' }));
  for (const f of env.drive.folders.internalFold01) env.drive.docs[f.id] = `# ${f.name}\n`;
  setDoc(env, 'hours-and-packages', (t) => t.replace(/(\d\d):00/g, (m, h) => `${String((Number(h) + 1) % 24).padStart(2, '0')}:00`));
  const run = env.ctx.gtCheckRun_({});
  assert.equal(run.ok, true);
  const text = env.props.get('gtCheckState');
  assert.ok(Buffer.byteLength(text, 'utf8') <= 8000, String(Buffer.byteLength(text, 'utf8')));
  const st = JSON.parse(text);
  const docs = Object.keys(st.units).filter((k) => k.startsWith('doc:'));
  assert.ok(docs.length >= 39 && docs.length <= 41, `the walk stops at 40 Docs: ${docs.length}`);
  assert.ok(docs.every((k) => st.units[k].h), 'every hash kept');
  assert.ok(docs.some((k) => !st.units[k].n), 'names dropped until it fits');
  assert.equal(env.mails.length, 1);
  // The summaries the fit dropped from the stored state are still in the email.
  assert.ok(run.open.length > 5);
  assert.doesNotMatch(env.mails[0].body, /undefined/);
  assert.match(env.mails[0].body, /STAY_HOURS\.bride_day\.out · 17:00 → 16:00/);
});

test('a state that cannot fit fails the run before any email', () => {
  const env = load();
  // Hundreds of facts the registry does not know: their units alone are over the limit.
  const many = Array.from({ length: 260 }, (_, i) => `### G-ZZZ-${String(i % 100).padStart(2, '0')} \\| עובדה\n\nטקסט ${i}.\n`).join('\n');
  setDoc(env, 'house-rules-and-property', (t) => t + '\n' + many.replace(/G-ZZZ-/g, (m, off) => `G-Z${'ABCDEFGHIJ'[Math.floor(off / 4000) % 10]}${'ABCDEFGHIJ'[Math.floor(off / 400) % 10]}-`));
  const run = env.ctx.gtCheckRun_({});
  assert.equal(run.error, 'failed');
  assert.equal(env.mails.length, 0, 'no email from a run whose state could not be stored');
  assert.ok(Buffer.byteLength(env.props.get('gtCheckState'), 'utf8') <= 9 * 1024);
  assert.throws(() => env.ctx.gtFitState_({ v: 1, open: {}, unread: {}, units: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`G-XX-${i}`, { h: 'abcdefgh', d: 'abcdefgh' }])) }), /state too large/);
});

test('the lease is released only while it is still this run\'s', () => {
  const env = load();
  const real = env.ctx.gtLoadMap_;
  env.ctx.gtLoadMap_ = () => { env.props.set('gtCheckRunningUntil', String(MONDAY + 999999)); return real(); };
  env.ctx.gtCheckRun_({});
  assert.equal(env.props.get('gtCheckRunningUntil'), String(MONDAY + 999999), 'a newer run\'s lease is left alone');
});

test('a "missing" difference closes once its fact leaves the registry too: one email, no reminders after', () => {
  const env = load({ config: { gtMapUrl: 'https://site.example/gt-map.json' }, now: SUNDAY - 6 * DAY });
  const published = JSON.parse(vm.runInContext('gtMapJson()', env.ctx));
  env.drive.map = JSON.stringify(published);
  env.ctx.gtCheckRun_({});
  setDoc(env, 'hours-and-packages', (t) => t.replace(/### G-HRS-08[^#]*/, ''));
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2);
  assert.match(env.mails[1].body, /G-HRS-08 · site, terms, bot · נמחק מהתיקייה → רשום/);
  delete published.facts['G-HRS-08'];
  env.drive.map = JSON.stringify(published);
  env.clock.now += DAY;
  const run = env.ctx.gtCheckRun_({});
  assert.equal(run.open.length, 0);
  assert.equal(env.mails.length, 3);
  assert.match(env.mails[2].body, /פערים שנפתרו:\n• G-HRS-08/);
  env.clock.now = SUNDAY;
  env.ctx.gtCheckRun_({});
  env.clock.now = SUNDAY + 7 * DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 3, 'nothing open, no reminders');
});

test('a run that could read no guest-facing Doc is a failure, never a flood of "missing", also as the first run', () => {
  const env = load();
  for (let i = 0; i < 4; i++) env.drive.failExport.add(`guestDoc000${i}`);
  assert.equal(env.ctx.gtCheckRun_({}).error, 'failed');
  assert.equal(env.mails.length, 0);
  assert.deepEqual(env.state().open, {});
  assert.ok(!env.state().lastOkAt);
  env.drive.failExport.clear();
  env.clock.now += DAY;
  assert.equal(env.ctx.gtCheckRun_({}).baseline, true);
  const later = load();
  later.ctx.gtCheckRun_({});
  for (let i = 0; i < 4; i++) later.drive.failExport.add(`guestDoc000${i}`);
  later.clock.now += DAY;
  assert.equal(later.ctx.gtCheckRun_({}).error, 'failed');
  assert.equal(later.mails.length, 1);
});

test('a walk stopped at its cap deletes no internal Doc', () => {
  const env = load();
  env.ctx.gtCheckRun_({});
  env.drive.folders.internalFold01 = Array.from({ length: 45 }, (_, i) => ({ id: `internalDoc${String(i).padStart(20, '0')}`, name: `doc ${i}`, mimeType: DOC, version: '1' }));
  for (const f of env.drive.folders.internalFold01) env.drive.docs[f.id] = `# ${f.name}\n`;
  env.clock.now += DAY;
  env.ctx.gtCheckRun_({});
  // decision-log is gone from the listing, but the walk stopped at its cap: nothing is reported deleted.
  assert.doesNotMatch(env.mails.at(-1).body, /נמחק/);
  assert.ok(env.state().units['doc:decisionLog001']);
});

test('the same table in two Docs is a difference', () => {
  const env = load();
  const table = exportOf('hours-and-packages').slice(exportOf('hours-and-packages').indexOf('## data: package-hours'));
  setDoc(env, 'prices-and-booking', (t) => `${t}\n\n${table}`);
  const run = env.ctx.gtCheckRun_({});
  assert.deepEqual([...run.open.map((o) => o.s)], ['package-hours · folder · פעם אחת → פעמיים']);
});

test('the same fact ID in two Docs is a difference', () => {
  const env = load();
  setDoc(env, 'prices-and-booking', (t) => `${t}\n\n### G-HRS-01 \\| שעות לינה רגילה\n\nהכניסה מ־15:00, והיציאה עד 11:00.\n`);
  const run = env.ctx.gtCheckRun_({});
  assert.deepEqual([...run.open.map((o) => o.s)], ['G-HRS-01 · שעות לינה רגילה · folder · פעם אחת → פעמיים']);
});

test('a weekly reminder on Sunday only while differences are open', () => {
  const env = load({ now: SUNDAY - 6 * DAY });
  setDoc(env, 'hours-and-packages', lateBrideDay);
  env.ctx.gtCheckRun_({});
  env.clock.now = SUNDAY - DAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 1, 'Saturday: nothing');
  env.clock.now = SUNDAY;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2);
  assert.equal(env.mails[1].subject, 'מקור אמת: תזכורת, 1 פערים פתוחים');
  assert.match(env.mails[1].body, /פתוחים:\n• package-hours/);
  env.clock.now = SUNDAY + 3600000;
  env.ctx.gtCheckRun_({});
  assert.equal(env.mails.length, 2, 'once a week');

  const clean = load({ now: SUNDAY - DAY });
  clean.ctx.gtCheckRun_({});
  clean.clock.now = SUNDAY;
  clean.ctx.gtCheckRun_({});
  assert.equal(clean.mails.length, 1, 'nothing open: no reminder');
});

test('the state stays under 8 KB: the oldest summaries go first, then the oldest entries, counted', () => {
  const env = load();
  const state = { v: 1, units: {}, open: {}, unread: {}, failures: 0, lastRunAt: '2026-12-01T00:00:00Z' };
  // Hebrew summaries: 2 bytes a letter, so the limit is on bytes, not characters.
  for (let i = 0; i < 400; i++) state.open[`k${String(i).padStart(7, '0')}`] = { u: `G-XX-${i}`, f: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}`, s: 'ש'.repeat(130) };
  const text = env.ctx.gtFitState_(state);
  assert.ok(Buffer.byteLength(text, 'utf8') <= 8000, String(Buffer.byteLength(text, 'utf8')));
  const fitted = JSON.parse(text);
  assert.ok(fitted.openMore > 0);
  assert.equal(Object.keys(fitted.open).length + fitted.openMore, 400);
  assert.ok(Object.values(fitted.open).every((o) => !o.s), 'every summary dropped before any entry');
  assert.ok(Object.values(fitted.open).every((o) => o.f >= '2026-12-01'));

  const few = { v: 1, units: {}, open: {}, unread: {}, failures: 0 };
  for (let i = 0; i < 40; i++) few.open[`k${i}`] = { u: 'u', f: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}`, s: 'ש'.repeat(130) };
  const kept = JSON.parse(env.ctx.gtFitState_(few));
  assert.equal(kept.openMore, 0);
  assert.ok(Object.values(kept.open).some((o) => o.s) && Object.values(kept.open).some((o) => !o.s), 'only the oldest summaries dropped');
  const withSummary = Object.values(kept.open).filter((o) => o.s).map((o) => o.f);
  const without = Object.values(kept.open).filter((o) => !o.s).map((o) => o.f);
  assert.ok(without.every((f) => withSummary.every((g) => f <= g)));
});

test('the staging hook: only with test hooks on; reset starts a new baseline; it takes no ID', () => {
  const prod = load();
  assert.equal(prod.ctx.testGtCheck_({ reset: true }).error, 'bad_request');
  const env = load({ config: { testHooks: true } });
  env.ctx.sendMail_ = (o) => env.mails.push(o);
  setDoc(env, 'hours-and-packages', lateBrideDay);
  const first = env.ctx.testGtCheck_({ reset: true, gtFolderId: 'evilFolder0001', fileId: 'evilFile000001' });
  assert.equal(first.baseline, true);
  assert.ok(!env.drive.exports.some((id) => /evil/.test(id)));
  const key = env.ctx.gtMismatchKey({ unit: 'package-hours', consumer: 'STAY_HOURS.bride_day.out', expected: '17:00', actual: '16:00' });
  assert.deepEqual([...first.open.map((o) => o.key)], [key]);
  assert.equal(env.ctx.testGtCheck_({}).mailed, false, 'a second call: no new email');
  assert.equal(env.ctx.testGtCheck_({ reset: true }).baseline, true);
  assert.equal(env.mails.length, 2);
});
