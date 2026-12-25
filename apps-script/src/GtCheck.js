/**
 * The daily consistency check of the owner's ground-truth folder (docs: shared/gt-map.js). Every
 * morning at 07:00 it reads the folder's guest-facing Docs (Google's text/markdown export) and
 * compares each fact's numbers and the package-hours table with the registry the live site
 * publishes (CONFIG.gtMapUrl, else the copy deployed here) and with this backend's own rules.js
 * constants; it checks that the WhatsApp bot has synced the folder; and it hashes every unit, the
 * internal Docs included, to report what changed. The owner is emailed only when something is new:
 * a new or resolved difference, a changed, new or deleted fact or Doc, a Doc that could not be read,
 * or a failure that lasts two runs (and its end). A weekly reminder goes out on Sunday while
 * differences are open. The code side (the registry against the repo) is CI's (shared/gt-map.test.mjs).
 *
 * Dark until both CONFIG.gtFolderId and CONFIG.gtGuestFolderId are set (deploy.py CONFIG_KEYS).
 * Drive is read as the deploying owner through the existing drive scope; no ID ever comes from a
 * request (the staging hook takes none). The run never takes the booking locks: a Script Property
 * lease keeps the trigger and the staging hook apart, and the state is written with one setProperty
 * after the email went out (or was recorded, on staging).
 */
var GT_STATE_KEY = 'gtCheckState';
var GT_LEASE_KEY = 'gtCheckRunningUntil';
var GT_CHECKED_CACHE = 'gtCheckChecked';
var GT_STATE_VERSION = 1;
var GT_STATE_MAX_BYTES = 8000;
var GT_LEASE_MS = 5 * 60000;
var GT_RUN_CAP_MS = 4 * 60000;
var GT_EXPORT_MAX_CHARS = 300000;
var GT_MAP_MAX_CHARS = 200000;
var GT_LIST_PAGES = 5;
var GT_WALK_DEPTH = 4;
var GT_WALK_FILES = 40;
var GT_BOT_FRESH_MS = 3600000;
var GT_BOT_BEHIND_MS = 26 * 3600000;
var GT_FAIL_ALERT = 2;
var GT_REMINDER_GAP_MS = 6 * 86400000;
var GT_SUMMARY_CHARS = 140;
var GT_DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';
var GT_DOC_MIME = 'application/vnd.google-apps.document';
var GT_FOLDER_MIME = 'application/vnd.google-apps.folder';
var GT_ID = /^[A-Za-z0-9_-]{10,100}$/;
// Bot ground-truth states that mean its sync is not working (the bot alerts the owner itself).
var GT_BOT_BAD_STATES = ['failing', 'invalid', 'stale'];

function gtCheckConfigured_() {
  return GT_ID.test(String(CONFIG.gtFolderId || '')) && GT_ID.test(String(CONFIG.gtGuestFolderId || ''));
}

/** The daily trigger's handler. */
function gtCheck() {
  // The bride agreement's slot (the SignWell reconcile and the public review copy, Agreement.js) rides
  // on this daily 07:00 trigger, to save trigger minutes (owner, 25.12.2026). Before the check's own
  // early return, and isolated from it.
  try {
    agreementReconcileDue_();
  } catch (err) {
    console.error('agreement reconcile failed', err);
  }
  if (!gtCheckConfigured_()) return;
  try {
    gtCheckRun_({});
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    logEvent_('error', { where: 'gtCheck', message: logMessage_(err) });
  }
}

/** Creates the daily 07:00 trigger (setup, and ensureGtCheck_ when it is missing). */
function gtCheckTrigger_() {
  ScriptApp.newTrigger('gtCheck').timeBased().atHour(7).nearMinute(0).everyDays(1).inTimezone('Asia/Jerusalem').create();
}

/** The daily trigger exists once the check is configured (looked at most every 6 hours). */
function ensureGtCheck_() {
  if (!gtCheckConfigured_()) return;
  var cache = CacheService.getScriptCache();
  if (cache.get(GT_CHECKED_CACHE)) return;
  var exists = ScriptApp.getProjectTriggers().some(function (trigger) { return trigger.getHandlerFunction() === 'gtCheck'; });
  if (!exists) gtCheckTrigger_();
  cache.put(GT_CHECKED_CACHE, '1', 21600);
}

function gtLoadState_(props) {
  try {
    var state = JSON.parse(props.getProperty(GT_STATE_KEY) || 'null');
    if (state && state.v === GT_STATE_VERSION && state.units && state.open) return state;
  } catch (err) {
    console.warn('gtCheckState unreadable; starting again', err);
  }
  return { v: GT_STATE_VERSION, units: {}, open: {}, unread: {}, failures: 0 };
}

/**
 * The state as stored, under GT_STATE_MAX_BYTES (a Script Property holds at most 9 KB, in UTF-8;
 * Hebrew takes 2 bytes a letter). What gives way, in order: the oldest open differences' summaries,
 * the internal Docs' names, the unread-Doc list, then the oldest open differences themselves
 * (counted in `openMore`). Throws when even that is not enough, so the run fails before any email.
 */
function gtFitState_(state) {
  var fits = function () { return utf8Bytes_(JSON.stringify(state)) <= GT_STATE_MAX_BYTES; };
  var oldest = function () {
    return Object.keys(state.open).sort(function (a, b) { return String(state.open[a].f).localeCompare(String(state.open[b].f)) || a.localeCompare(b); });
  };
  state.openMore = 0;
  var order = oldest();
  for (var i = 0; !fits() && i < order.length; i++) delete state.open[order[i]].s;
  var docs = Object.keys(state.units).filter(function (key) { return state.units[key].n !== undefined; });
  for (var j = 0; !fits() && j < docs.length; j++) delete state.units[docs[j]].n;
  if (!fits()) state.unread = {};
  order = oldest();
  for (var k = 0; !fits() && k < order.length; k++) {
    delete state.open[order[k]];
    state.openMore++;
  }
  if (!fits()) throw new Error('gt: state too large (' + utf8Bytes_(JSON.stringify(state)) + ' bytes)');
  return JSON.stringify(state);
}

function gtDrive_(url) {
  var r = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  return { code: r.getResponseCode(), text: r.getContentText() };
}

/** A folder's direct children (not trashed); throws when Drive does not answer with a list. */
function gtList_(folderId) {
  if (!GT_ID.test(folderId)) throw new Error('gt: bad folder id');
  var files = [];
  var token = '';
  for (var page = 0; page < GT_LIST_PAGES; page++) {
    var url = GT_DRIVE_FILES + '?q=' + encodeURIComponent("'" + folderId + "' in parents and trashed = false") +
      '&fields=' + encodeURIComponent('nextPageToken,files(id,name,mimeType,modifiedTime,version)') +
      '&pageSize=100&orderBy=name&supportsAllDrives=true&includeItemsFromAllDrives=true' + (token ? '&pageToken=' + encodeURIComponent(token) : '');
    var r = gtDrive_(url);
    if (r.code !== 200) throw new Error('Request failed: Drive listing ' + r.code);
    var body = JSON.parse(r.text);
    if (!body || !Array.isArray(body.files)) throw new Error('Request failed: Drive listing shape');
    files = files.concat(body.files.filter(function (f) { return f && GT_ID.test(String(f.id)); }));
    token = body.nextPageToken || '';
    if (!token) break;
  }
  return files;
}

/**
 * Every Doc under the root, outside the guest-facing folder and any folder named sheets (depth and
 * count capped). `docs.truncated` is true when the cap stopped the walk: the Docs it did not reach are
 * then not counted as deleted.
 */
function gtWalk_(rootId, guestId) {
  var docs = [];
  docs.truncated = false;
  var queue = [{ id: rootId, depth: 0 }];
  var seen = {};
  while (queue.length && docs.length < GT_WALK_FILES) {
    var folder = queue.shift();
    if (seen[folder.id]) continue;
    seen[folder.id] = true;
    gtList_(folder.id).forEach(function (f) {
      if (f.mimeType === GT_FOLDER_MIME) {
        if (f.id !== guestId && String(f.name).trim().toLowerCase() !== 'sheets' && folder.depth + 1 <= GT_WALK_DEPTH) queue.push({ id: f.id, depth: folder.depth + 1 });
      } else if (f.mimeType === GT_DOC_MIME) {
        if (docs.length < GT_WALK_FILES) docs.push(f);
        else docs.truncated = true;
      }
    });
  }
  if (queue.length) docs.truncated = true;
  return docs;
}

/** A Doc's markdown export, or null when it could not be read (status, size). */
function gtExport_(id) {
  var r = gtDrive_(GT_DRIVE_FILES + '/' + encodeURIComponent(id) + '/export?mimeType=' + encodeURIComponent('text/markdown'));
  if (r.code !== 200 || r.text.length > GT_EXPORT_MAX_CHARS) return null;
  return r.text;
}

/** The registry the live site publishes, checked; else the one deployed with this backend. */
function gtLoadMap_() {
  var url = String(CONFIG.gtMapUrl || '');
  if (/^https:\/\/[^\s]+$/.test(url)) {
    try {
      var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
      var text = r.getResponseCode() === 200 ? r.getContentText() : '';
      if (text && text.length <= GT_MAP_MAX_CHARS) {
        var map = JSON.parse(text);
        if (gtValidMap(map)) return { map: map, source: 'site' };
      }
      console.warn('gt-map.json from the site not usable (' + r.getResponseCode() + '); using the deployed copy');
    } catch (err) {
      console.warn('gt-map.json fetch failed; using the deployed copy', err);
    }
  }
  return { map: gtMapData(), source: 'deployed' };
}

/** The bot's sync, from its last status report; null (skipped) when the report is missing or over an hour old. */
function gtBotDifferences_(latestEdit, now) {
  var props = PropertiesService.getScriptProperties();
  var meta = botStatusMeta_(props);
  var raw = props.getProperty(BOT_STATUS_KEY);
  if (!meta || !raw || !(now - Date.parse(meta.receivedAt) <= GT_BOT_FRESH_MS)) return null;
  var gt;
  try {
    gt = JSON.parse(raw).groundTruth;
  } catch (err) {
    return null;
  }
  if (!gt || typeof gt !== 'object') return null;
  var out = [];
  if (GT_BOT_BAD_STATES.indexOf(gt.state) >= 0) out.push({ unit: 'bot', kind: 'bot_failing', consumer: 'bot', expected: 'ok', actual: String(gt.state), quiet: true });
  var synced = Date.parse(gt.syncedAt);
  if (latestEdit && isFinite(synced) && latestEdit > synced && now - latestEdit > GT_BOT_BEHIND_MS) {
    // Stable while it lasts: a later edit does not reopen it (the edit time is not part of the key).
    out.push({ unit: 'bot', kind: 'bot_behind', consumer: 'bot', expected: 'עריכה מלפני 26 שעות', actual: 'לא סונכרן' });
  }
  return out;
}

function gtSummary_(m, label) {
  var text = [m.unit, label, m.consumer, m.expected + ' → ' + m.actual].filter(function (x) { return x; }).join(' · ');
  return text.length > GT_SUMMARY_CHARS ? text.slice(0, GT_SUMMARY_CHARS - 1) + '…' : text;
}

/**
 * One run: read, compare, diff against the stored state, email when something is new, save.
 * opts.reset (staging hook only) clears the state first. Answers what the staging suite checks.
 */
function gtCheckRun_(opts) {
  opts = opts || {};
  if (!gtCheckConfigured_()) return { ok: false, error: 'not_configured' };
  var props = PropertiesService.getScriptProperties();
  var started = Date.now();
  // A read then a write, not atomic: two runs starting in the same instant could both pass. That is
  // accepted (the trigger runs once a day and the staging hook only from the suite); the booking locks
  // are deliberately not taken for it.
  if (Number(props.getProperty(GT_LEASE_KEY) || 0) > started) return { ok: false, busy: true };
  var lease = String(started + GT_LEASE_MS);
  props.setProperty(GT_LEASE_KEY, lease);
  try {
    if (opts.reset) props.deleteProperty(GT_STATE_KEY);
    var state = gtLoadState_(props);
    // Any failure, reading or evaluating (a Drive error, an empty guest-facing folder, the parser, the
    // mail quota, the state's size), is the failure path: the state is kept, nothing counts as deleted.
    try {
      var guest = gtList_(CONFIG.gtGuestFolderId).filter(function (f) { return f.mimeType === GT_DOC_MIME; });
      if (!guest.length) throw new Error('gt: no Docs in the guest-facing folder');
      var internal = gtWalk_(CONFIG.gtFolderId, CONFIG.gtGuestFolderId);
      return gtEvaluate_(props, state, guest, internal, started);
    } catch (err) {
      return gtFailed_(props, gtLoadState_(props), err, started);
    }
  } finally {
    // Only this run's lease: a run that outlived it must not release a newer run's.
    if (props.getProperty(GT_LEASE_KEY) === lease) props.deleteProperty(GT_LEASE_KEY);
  }
}

/** A run that could not list the folder: nothing is counted as deleted; an incident after two such runs. */
function gtFailed_(props, state, err, now) {
  console.error(err && err.stack ? err.stack : err);
  state.failures = (state.failures || 0) + 1;
  state.lastRunAt = new Date(now).toISOString();
  var mailed = false;
  var to = CONFIG.notifyEmail || CONFIG.ownerEmail;
  if (state.failures >= GT_FAIL_ALERT && !state.failing) {
    // The email may fail for the same reason as the run (the quota): the incident is still recorded,
    // and the email is tried again on the next failed run.
    try {
      if (to) {
        sendMail_({ to: to, subject: 'מקור אמת: הבדיקה היומית נכשלת', body: 'הבדיקה היומית של תיקיית מקור האמת נכשלה ' + state.failures +
          ' פעמים ברציפות. הפערים הידועים נשמרים; שום עובדה לא נחשבת כמחוקה.\n\n' + CONSOLE_URL });
        mailed = true;
      }
      state.failing = true;
    } catch (mailErr) {
      console.error('gt failure email failed', mailErr);
    }
  }
  props.setProperty(GT_STATE_KEY, gtFitState_(state));
  logEvent_('gt.check', { ok: false, error: logMessage_(err), counts: { failures: state.failures } });
  return { ok: false, error: 'failed', mailed: mailed };
}

function gtEvaluate_(props, state, guest, internal, started) {
  var loaded = gtLoadMap_();
  var map = loaded.map;
  var roots = gtRoots(globalThis);
  var stayHours = typeof STAY_HOURS === 'object' ? STAY_HOURS : {};
  var units = {};
  var labels = {};
  var checked = {};
  var unread = {};
  var current = {};
  var add = function (m) { current[gtMismatchKey(m)] = m; checked[m.unit] = true; };
  var docKey = function (id) { return gtHash(id); };
  var latestEdit = 0;
  var timeUp = function () { return Date.now() - started > GT_RUN_CAP_MS; };
  var readGuest = 0;
  var factCount = 0;

  guest.forEach(function (doc) {
    var edited = Date.parse(doc.modifiedTime);
    if (isFinite(edited) && edited > latestEdit) latestEdit = edited;
    var text = timeUp() ? null : gtExport_(doc.id);
    if (text === null) { unread[docKey(doc.id)] = String(doc.name).slice(0, 40); return; }
    var parsed = gtParseExport(text);
    readGuest++;
    factCount += parsed.facts.length + parsed.tables.length;
    parsed.facts.forEach(function (fact) {
      // The same ID in two places: the first stands, the second is a difference of its own.
      if (units[fact.id]) {
        add({ unit: fact.id, kind: 'duplicate', consumer: 'folder', ref: 'duplicate', expected: 'פעם אחת', actual: 'פעמיים' });
        return;
      }
      units[fact.id] = { h: fact.hash, d: docKey(doc.id) };
      labels[fact.id] = fact.label;
      checked[fact.id] = true;
      gtCompareFact(fact.id, fact.text, map, roots).forEach(add);
    });
    parsed.tables.forEach(function (table) {
      if (units[table.name]) {
        add({ unit: table.name, kind: 'duplicate', consumer: 'folder', ref: 'duplicate', expected: 'פעם אחת', actual: 'פעמיים' });
        return;
      }
      units[table.name] = { h: table.hash, d: docKey(doc.id) };
      checked[table.name] = true;
      var entry = map.tables[table.name];
      if (!entry) add({ unit: table.name, kind: 'unregistered', consumer: 'GT_MAP', expected: 'רשום', actual: 'לא רשום' });
      else if (entry.compare === 'STAY_HOURS') gtCompareHours(table, stayHours).forEach(add);
    });
  });
  // Guest-facing Docs that were read but hold no fact or table at all: an export gone wrong, never a
  // folder whose every fact was deleted.
  if (readGuest && !factCount) throw new Error('gt: the guest-facing Docs gave no facts');
  // Not one guest-facing Doc could be read: nothing was compared, so the run is not a good one (and
  // on a first run there is no state to carry the registered facts, which would all look missing).
  if (!readGuest) throw new Error('gt: no guest-facing Doc could be read');
  internal.forEach(function (doc) {
    var key = 'doc:' + doc.id;
    var before = state.units[key];
    var name = String(doc.name).slice(0, 40);
    if (before && before.v === String(doc.version)) { units[key] = { h: before.h, d: docKey(doc.id), n: name, v: before.v }; return; }
    var text = timeUp() ? null : gtExport_(doc.id);
    if (text === null) { unread[docKey(doc.id)] = name; return; }
    units[key] = { h: gtParseExport(text).hash, d: docKey(doc.id), n: name, v: String(doc.version) };
  });
  // Units last seen in a Doc not read this run keep their state and are not counted as deleted; so do
  // internal Docs when the walk stopped at its cap.
  Object.keys(state.units).forEach(function (key) {
    if (!units[key] && (unread[state.units[key].d] || (internal.truncated && key.indexOf('doc:') === 0))) units[key] = state.units[key];
  });
  var deleted = Object.keys(state.units).filter(function (key) { return !units[key]; });
  // Coverage: a registered fact or table that is not in the folder.
  Object.keys(map.facts).concat(Object.keys(map.tables)).forEach(function (id) {
    if (units[id]) return;
    var entry = map.facts[id] || map.tables[id];
    add({ unit: id, kind: 'missing', consumer: (entry.consumers || []).join(', ') || 'GT_MAP', ref: 'missing', expected: 'נמחק מהתיקייה', actual: 'רשום' });
  });
  var bot = gtBotDifferences_(latestEdit, started);
  if (bot) { checked.bot = true; bot.forEach(add); }

  // A baseline until a run has succeeded: a failed first run leaves no folder state behind it.
  var baseline = !state.lastOkAt;
  var nowIso = new Date(started).toISOString();
  var open = {};
  var fresh = [];
  var resolved = [];
  var closed = [];
  // An item not seen this run stays open only while its unit still exists somewhere and was not
  // compared: in the folder (read or carried over), in the registry, or the bot. A "missing" item
  // whose fact has since left the registry too is resolved.
  var known = function (u) { return !!units[u] || !!map.facts[u] || !!map.tables[u] || u === 'bot'; };
  Object.keys(state.open).forEach(function (key) {
    var item = state.open[key];
    if (current[key]) open[key] = item;
    else if (deleted.indexOf(item.u) >= 0) closed.push(item);
    else if (!checked[item.u] && known(item.u)) open[key] = item;
    else resolved.push(item);
  });
  Object.keys(current).forEach(function (key) {
    if (open[key]) return;
    var m = current[key];
    var item = { u: m.unit, f: nowIso.slice(0, 10), s: gtSummary_(m, labels[m.unit] || '') };
    if (m.quiet) item.q = 1;
    open[key] = item;
    fresh.push(item);
  });
  var changes = [];
  if (!baseline) {
    Object.keys(units).forEach(function (key) {
      var before = state.units[key];
      var name = units[key].n ? 'מסמך פנימי: ' + units[key].n : key + (labels[key] ? ' · ' + labels[key] : '');
      var consumers = map.facts[key] ? (map.facts[key].consumers || []) : map.tables[key] ? (map.tables[key].consumers || []) : [];
      var who = consumers.length ? ' · לבדוק: ' + consumers.join(', ') : '';
      if (!before) changes.push(name + ' · חדש' + who);
      else if (before.h !== units[key].h) changes.push(name + ' · השתנה' + who);
    });
    deleted.forEach(function (key) {
      var before = state.units[key];
      changes.push((before.n ? 'מסמך פנימי: ' + before.n : key) + ' · נמחק');
    });
  }
  var unreadNew = Object.keys(unread).filter(function (key) { return !(state.unread && state.unread[key]); });
  var recovered = !!state.failing;
  // Quiet items (the bot's failing sync, which the bot reports itself) are listed, never news on their own.
  var loud = function (item) { return !item.q; };
  var openCount = Object.keys(open).length;
  var loudOpen = Object.keys(open).filter(function (key) { return loud(open[key]); }).length;

  var sunday = Utilities.formatDate(new Date(started), 'Asia/Jerusalem', 'u') === '7';
  var reminderDue = sunday && loudOpen > 0 && !(started - Date.parse(state.lastReminderAt || '') < GT_REMINDER_GAP_MS);
  var news = baseline || fresh.some(loud) || resolved.some(loud) || closed.some(loud) || changes.length || unreadNew.length || recovered;
  var to = CONFIG.notifyEmail || CONFIG.ownerEmail;
  var mailed = !!((news || reminderDue) && to);
  var next = {
    v: GT_STATE_VERSION, lastRunAt: nowIso, lastOkAt: nowIso, mapVersion: map.version, mapSource: loaded.source, units: units, open: open,
    unread: unread, failures: 0, lastReminderAt: mailed && loudOpen ? nowIso : state.lastReminderAt || '',
  };
  // Fitted before the email, so a state that cannot be stored fails the run instead of mailing twice.
  // A deep copy: fitting drops summaries, and the report still needs every one of them.
  var stored = gtFitState_(JSON.parse(JSON.stringify(next)));
  if (mailed) {
    sendMail_(gtReport_(to, { baseline: baseline, fresh: fresh, resolved: resolved, closed: closed, changes: changes, unread: unreadNew.map(function (k) { return unread[k]; }),
      recovered: recovered, open: open, openCount: openCount, reminder: !news, map: loaded }));
  }
  props.setProperty(GT_STATE_KEY, stored);
  logEvent_('gt.check', { ok: true, version: map.version, kind: loaded.source, emailed: mailed, ms: Date.now() - started,
    counts: { open: openCount, fresh: fresh.length, resolved: resolved.length + closed.length, changes: changes.length, unread: Object.keys(unread).length } });
  return {
    ok: true, baseline: baseline, mailed: mailed, mapSource: loaded.source, mapVersion: map.version,
    open: Object.keys(open).map(function (key) { return { key: key, s: open[key].s || '' }; }),
    newKeys: Object.keys(current).filter(function (key) { return !state.open[key]; }),
    unread: Object.keys(unread).length,
  };
}

/** The report email: plain-text Hebrew, never whole paragraphs. */
function gtReport_(to, r) {
  var lines = [];
  var section = function (title, items) {
    if (!items.length) return;
    lines.push(title + ':');
    items.forEach(function (text) { lines.push('• ' + text); });
    lines.push('');
  };
  if (r.baseline) lines.push('בדיקה ראשונה של תיקיית מקור האמת: מצב התיקייה נרשם כבסיס, ומעכשיו יישלח מייל רק כשמשהו משתנה.', '');
  if (r.reminder) lines.push('תזכורת שבועית: יש פערים פתוחים בין תיקיית מקור האמת לבין האתר.', '');
  if (r.recovered) lines.push('הבדיקה היומית חזרה לפעול.', '');
  section('פערים חדשים (ערך בתיקייה → ערך בקוד)', r.fresh.map(function (item) { return item.s || item.u; }));
  section('פערים שנפתרו', r.resolved.map(function (item) { return item.s || item.u; }));
  section('נסגרו כי העובדה נמחקה', r.closed.map(function (item) { return item.s || item.u; }));
  section('שינויים בתיקייה (לבדוק את הצרכנים)', r.changes);
  section('מסמכים שלא נקראו הפעם', r.unread);
  if (r.reminder) section('פתוחים', Object.keys(r.open).map(function (key) { return r.open[key].s || r.open[key].u; }));
  lines.push('עדיין פתוחים: ' + r.openCount);
  lines.push('גרסת המפה: ' + r.map.map.version + (r.map.source === 'site' ? ' (מהאתר)' : ' (העותק שבשרת)'));
  lines.push('', CONSOLE_URL);
  var subject = r.baseline ? 'מקור אמת: בדיקה ראשונה, ' + r.openCount + ' פערים'
    : r.reminder ? 'מקור אמת: תזכורת, ' + r.openCount + ' פערים פתוחים'
      : 'מקור אמת: ' + r.fresh.filter(function (i) { return !i.q; }).length + ' פערים חדשים, ' + r.changes.length + ' שינויים';
  return { to: to, subject: subject, body: lines.join('\n') };
}

/** For the console's overview: null until the check is configured or has run. */
function gtCheckForConsole_() {
  var props = PropertiesService.getScriptProperties();
  var raw = props.getProperty(GT_STATE_KEY);
  if (!raw && !gtCheckConfigured_()) return null;
  var state = gtLoadState_(props);
  var open = Object.keys(state.open).map(function (key) { return { key: key, since: state.open[key].f, text: state.open[key].s || state.open[key].u }; })
    .sort(function (a, b) { return String(a.since).localeCompare(String(b.since)); });
  return {
    configured: gtCheckConfigured_(), lastRunAt: state.lastRunAt || '', lastOkAt: state.lastOkAt || '', ok: !state.failures,
    open: open, more: state.openMore || 0, mapVersion: state.mapVersion || '', mapSource: state.mapSource || '',
  };
}

/** Staging only (validTestSig_ in doPost): one run now; reset clears the state first. Takes no ID. */
function testGtCheck_(body) {
  if (CONFIG.testHooks !== true) return { ok: false, error: 'bad_request' };
  return gtCheckRun_({ reset: !!body && body.reset === true });
}
