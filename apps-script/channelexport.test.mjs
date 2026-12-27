// ChannelExport.js run in Node against a stand-in Calendar: what the outside sites' calendars get, in what
// order, and what happens when an export fails, is interrupted, or has nothing to read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXPORT_ID = 'export@group.calendar.google.com';

function load({ exports = { checkin: EXPORT_ID }, fail } = {}) {
  const props = new Map();
  const cache = new Map();
  const h = { clock: Date.parse('2027-01-10T08:00:00Z'), events: [], calls: [], mails: [], logged: [], fail, props, cache, next: 1 };
  const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body ?? {}) });
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    CONFIG: { ownerEmail: 'owner@example.com', calendars: { bookings: 'b@x', requests: 'r@x', channels: 'c@x' }, exports, webAppUrl: 'https://x/exec' },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => props.get(k) ?? null,
        setProperty: (k, v) => props.set(k, String(v)),
        setProperties: (o) => Object.entries(o).forEach(([k, v]) => props.set(k, String(v))),
        deleteProperty: (k) => props.delete(k),
        getProperties: () => Object.fromEntries(props),
      }),
    },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
    Utilities: { getUuid: () => 'token', sleep: (ms) => (h.clock += ms), formatDate: (d) => d.toISOString(), parseDate: (s) => new Date(`${String(s).slice(0, 10)}T00:00:00+02:00`) },
    ScriptApp: { getOAuthToken: () => 't' },
    UrlFetchApp: {
      fetch(url, params) {
        const u = new URL(url);
        assert.equal(decodeURIComponent(u.pathname.split('/')[4]), EXPORT_ID, 'only the export calendar is ever called');
        const id = u.pathname.split('/')[6];
        const method = params.method;
        h.calls.push(method);
        const refused = h.fail?.(method, h);
        if (refused) return reply(refused, { error: 'גיא כהן 0521234567' });
        if (method === 'get') {
          // As Calendar does: events that end after timeMin, a page of two at a time.
          const from = u.searchParams.get('timeMin');
          const list = h.events.filter((ev) => new Date(`${ev.end.date}T00:00:00+02:00`) > new Date(from));
          const at = Number(u.searchParams.get('pageToken') ?? 0);
          return reply(200, { items: list.slice(at, at + 2), ...(at + 2 < list.length ? { nextPageToken: String(at + 2) } : {}) });
        }
        if (method === 'post') {
          const ev = { id: `e${h.next++}`, ...JSON.parse(params.payload) };
          h.events.push(ev);
          return reply(200, { id: ev.id });
        }
        h.events = h.events.filter((ev) => ev.id !== id);
        return reply(204);
      },
    },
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
  for (const f of ['Timing.js', 'Code.js', 'EventLog.js', 'Mail.js', 'ChannelExport.js']) vm.runInContext(fs.readFileSync(path.join(here, 'src', f), 'utf8'), ctx);
  ctx.logEvent_ = (type, fields) => h.logged.push({ type, ...JSON.parse(JSON.stringify(fields)) });
  ctx.sendMail_ = (o) => h.mails.push(o);
  ctx.timingRecord_ = () => {};
  ctx.syncAdminSheet_ = () => {};
  ctx.keepWarm_ = ctx.reminderTimerCheck_ = ctx.pricesEmailDue_ = ctx.ensureGtCheck_ = ctx.stampSnapshot_ = ctx.flushHistory_ = ctx.flushEventLog_ = () => {};
  ctx.mirrorsNeedRefresh_ = () => '';
  h.blocked = ['2027-01-12', '2027-01-13', '2027-02-01'];
  h.unreadable = false;
  ctx.getAvailability_ = ctx.refreshAvailabilitySnapshot_ = () => {
    if (h.unreadable) throw new Error('Calendar API 500: x');
    return vm.runInContext(`(${JSON.stringify({ ok: true, from: '2027-01-10', to: '2028-01-11', blocked: h.blocked })})`, ctx);
  };
  h.ctx = ctx;
  h.state = () => JSON.parse(props.get('channelExport:checkin') ?? '{}');
  h.spans = () => h.events.map((ev) => `${ev.start.date}/${ev.end.date}`).sort();
  h.timer = (minutes = 10) => {
    h.clock += minutes * 60 * 1000;
    h.calls = [];
    ctx.onSnapshotTimer();
  };
  return h;
}

test('a rebuild writes the blocked ranges, titled Blocked and tagged, and nothing else', () => {
  const h = load();
  assert.equal(h.ctx.refreshMirrors_('queued'), true);
  assert.deepEqual(h.spans(), ['2027-01-12/2027-01-14', '2027-02-01/2027-02-02']);
  for (const ev of h.events) {
    assert.deepEqual(Object.keys(ev).sort(), ['end', 'extendedProperties', 'id', 'reminders', 'start', 'summary', 'transparency']);
    assert.equal(ev.summary, 'Blocked');
    assert.equal(ev.transparency, 'opaque');
    assert.deepEqual(ev.extendedProperties, { private: { shorashimExport: '1' } });
  }
  assert.equal(h.state().okId, EXPORT_ID);
  assert.equal(h.state().dueSince, undefined);
  assert.deepEqual(h.logged.find((e) => e.type === 'export.sync'), { type: 'export.sync', ok: true, where: 'checkin', counts: { inserted: 2, deleted: 0 } });
});

test('an unchanged export writes nothing; a changed one adds before it removes', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.calls = [];
  h.ctx.refreshMirrors_('queued');
  assert.deepEqual(h.calls, ['get']);
  h.blocked = ['2027-01-12', '2027-01-13', '2027-01-14'];
  h.calls = [];
  h.ctx.refreshMirrors_('queued');
  assert.deepEqual(h.calls, ['get', 'post', 'delete', 'delete']);
  assert.deepEqual(h.spans(), ['2027-01-12/2027-01-15']);
  h.blocked = [];
  h.ctx.refreshMirrors_('queued');
  assert.deepEqual(h.spans(), []);
});

test('a double of a range is removed, and events without the tag are never touched', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.events.push({ ...h.events[0], id: 'double' }, { id: 'manual', summary: 'by hand', start: { date: '2027-01-20' }, end: { date: '2027-01-21' } });
  h.ctx.refreshMirrors_('queued');
  assert.deepEqual(h.events.map((ev) => ev.id), ['e1', 'e2', 'manual']);
});

test('past events stay, every page is read, and an event already deleted is no failure', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.events.unshift({ ...h.events[0], id: 'past', start: { date: '2027-01-02' }, end: { date: '2027-01-04' } });
  h.blocked = ['2027-01-12', '2027-01-14', '2027-01-16', '2027-01-18', '2027-01-20'];
  h.ctx.refreshMirrors_('queued');
  const before = h.spans();
  assert.equal(before.length, 6);
  assert.ok(before.includes('2027-01-02/2027-01-04'));
  h.calls = [];
  h.ctx.refreshMirrors_('queued');
  assert.deepEqual(h.calls, ['get', 'get', 'get'], 'all three pages, and nothing to change');
  h.blocked = [];
  h.fail = (method) => method === 'delete' && 410;
  h.ctx.refreshMirrors_('queued');
  assert.equal(h.state().dueSince, undefined);
});

test('the first run with a new calendar happens on the timer even when nothing changed, once', () => {
  const h = load();
  h.timer();
  assert.equal(h.events.length, 2);
  h.timer();
  assert.deepEqual(h.calls, []);
  // Another calendar ID counts as never exported to.
  h.props.set('channelExport:checkin', JSON.stringify({ okAt: 1, okId: 'old@x' }));
  h.timer();
  assert.deepEqual(h.calls, ['get']);
});

test('a failure leaves the website rebuild done and the export due; the timer retries only the export', () => {
  const h = load({ fail: (method) => method === 'post' && 403 });
  let admin = 0;
  h.ctx.syncAdminSheet_ = () => admin++;
  assert.equal(h.ctx.refreshMirrors_('queued'), true);
  const due = h.state().dueSince;
  assert.ok(due);
  assert.match(h.state().error, /Calendar API 403/);
  assert.doesNotMatch(JSON.stringify(h.logged) + JSON.stringify(h.state()), /גיא|0521234567/);
  h.timer();
  assert.equal(h.state().dueSince, due, 'the mark keeps its original time');
  assert.equal(h.logged.filter((e) => e.type === 'export.sync').length, 1, 'the same failure is logged once');
  h.fail = undefined;
  h.timer();
  assert.equal(h.events.length, 2);
  assert.deepEqual(Object.keys(h.state()).sort(), ['okAt', 'okId']);
  assert.equal(admin, 1, 'no full rebuild for a retry');
});

test('an interrupted run and a skipped rebuild both leave the export due', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.blocked = ['2027-03-01'];
  const runExports = h.ctx.runExports_;
  // Killed by Google part-way: the export's own failure handling never runs.
  h.ctx.runExports_ = () => {
    throw new Error('killed');
  };
  assert.throws(() => h.ctx.refreshMirrors_('queued'), /killed/);
  assert.ok(h.state().dueSince, 'marked before the export began');
  h.ctx.runExports_ = runExports;
  h.timer();
  assert.deepEqual(h.spans(), ['2027-03-01/2027-03-02']);

  h.cache.set('mirrorRefreshRunning', 'someone-else');
  assert.equal(h.ctx.refreshMirrors_('queued'), undefined);
  assert.ok(h.state().dueSince);
  // The retry respects the one-at-a-time lock too.
  h.timer();
  assert.deepEqual(h.calls, []);
  h.cache.delete('mirrorRefreshRunning');
  h.timer();
  assert.equal(h.state().dueSince, undefined);
});

test('when the availability cannot be read the calendar stays as it is, and the export stays due', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.unreadable = true;
  h.calls = [];
  h.ctx.refreshMirrors_('queued');
  h.timer();
  assert.deepEqual(h.calls, []);
  assert.equal(h.events.length, 2);
  assert.ok(h.state().dueSince);
  // Why is recorded, once.
  assert.match(h.ctx.exportStatus_().checkin.error, /Calendar API 500/);
  assert.equal(h.logged.filter((e) => e.type === 'export.sync' && !e.ok).length, 1);
});

test('a Sheets outage does not hold the export back: not a failed snapshot write, nor a failed stamp', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.blocked = ['2027-04-01'];
  h.ctx.refreshAvailabilitySnapshot_ = () => {
    throw new Error('Service Spreadsheets failed');
  };
  assert.ok(!h.ctx.refreshMirrors_('queued'), 'the rebuild itself still counts as failed');
  assert.deepEqual(h.spans(), ['2027-04-01/2027-04-02']);
  assert.equal(h.state().dueSince, undefined);

  h.ctx.markExportsDue_();
  h.blocked = ['2027-04-05'];
  h.ctx.stampSnapshot_ = () => {
    throw new Error('Service Spreadsheets failed');
  };
  assert.throws(() => h.timer(), /Spreadsheets/);
  assert.deepEqual(h.spans(), ['2027-04-05/2027-04-06']);
});

test('a run that lost the mutex removes nothing and stays due', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.blocked = ['2027-01-12', '2027-01-13'];
  // Another run takes the mutex while this one lists the calendar.
  h.fail = (method) => {
    if (method === 'get') h.cache.set('mirrorRefreshRunning', 'someone-else');
  };
  h.ctx.refreshMirrors_('queued');
  assert.equal(h.events.length, 2);
  assert.match(h.state().error, /export stopped/);
  assert.ok(h.state().dueSince);
});

test('one email after two hours without an export, whatever the cause, and again only for a new incident', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.unreadable = true;
  h.ctx.refreshMirrors_('queued');
  h.timer(110);
  assert.equal(h.mails.length, 0);
  h.timer(10);
  h.timer(60);
  assert.equal(h.mails.length, 1);
  assert.equal(h.mails[0].to, 'owner@example.com');
  assert.match(h.mails[0].subject, /CheckIn/);
  h.unreadable = false;
  h.timer();
  assert.equal(h.state().dueSince, undefined);
  h.unreadable = true;
  h.ctx.refreshMirrors_('queued');
  h.timer(3 * 60);
  assert.equal(h.mails.length, 2);
});

test('an email that fails to send is tried again on the next run', () => {
  const h = load({ fail: () => 500 });
  h.ctx.refreshMirrors_('queued');
  const send = h.ctx.sendMail_;
  h.ctx.sendMail_ = () => {
    throw new Error('quota');
  };
  h.timer(130);
  h.ctx.sendMail_ = send;
  h.timer();
  assert.equal(h.mails.length, 1);
});

test('an export that ends while the alert is being sent is not undone by it, and a failure keeps the alert', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  h.unreadable = true;
  h.ctx.refreshMirrors_('queued');
  const send = h.ctx.sendMail_;
  h.ctx.sendMail_ = (o) => {
    send(o);
    h.unreadable = false;
    h.ctx.runExports_(null, '');
  };
  h.timer(130);
  assert.deepEqual(Object.keys(h.state()).sort(), ['okAt', 'okId']);
  h.unreadable = true;
  h.ctx.refreshMirrors_('queued');
  h.ctx.sendMail_ = (o) => {
    send(o);
    h.ctx.runExports_(null, '');
  };
  h.timer(130);
  h.timer(130);
  assert.equal(h.mails.length, 2, 'one for each incident');
});

test('it refuses to write to the bookings, requests, channels or owner calendar', () => {
  for (const id of ['b@x', 'r@x', 'c@x', 'primary', 'owner@example.com']) {
    const h = load({ exports: { checkin: id } });
    assert.equal(h.ctx.refreshMirrors_('queued'), true);
    assert.deepEqual(h.calls, [], id);
    assert.ok(h.state().dueSince, id);
    assert.match(h.ctx.exportStatus_().checkin.error, /export refused/);
  }
});

test('with no export calendar configured nothing is stored, called or sent', () => {
  for (const exports of ['', undefined, {}, { checkin: '' }]) {
    const h = load({ exports: exports === undefined ? null : exports });
    h.ctx.refreshMirrors_('queued');
    h.timer(300);
    assert.deepEqual([h.calls.length, h.mails.length, h.props.has('channelExport:checkin')], [0, 0, false]);
    assert.deepEqual({ ...h.ctx.exportStatus_() }, {});
  }
});

test('diag shows the last success, how long one is due, and the error class only', () => {
  const h = load();
  h.ctx.refreshMirrors_('queued');
  const ok = h.ctx.exportStatus_().checkin;
  assert.deepEqual([ok.exported, ok.dueSince, ok.error], [true, '', '']);
  assert.match(ok.okAt, /^2027-01-10T/);
  h.fail = () => 500;
  h.ctx.refreshMirrors_('queued');
  const bad = h.ctx.exportStatus_().checkin;
  assert.ok(bad.dueSince);
  assert.match(bad.error, /Calendar API 500/);
});
