/**
 * Every email the script sends goes through sendMail_: guest emails (guestEmail_, GuestMail.js), the
 * owner's notification of a new request (notifyOwner_, Code.js), the price-sheet alert (Prices.js) and
 * the bot alerts (BotStatus.js). Every Calendar write that can notify attendees goes through
 * calendarCall_ (Code.js) with its sendUpdates flag.
 *
 * Production (CONFIG.testHooks false) always sends, and passes sendUpdates to Calendar as asked.
 * Staging (CONFIG.testHooks true) sends nothing: it records each message, checked as MailApp would
 * check it, in a short-lived mailbox in the script cache and answers as if it had sent it; and it
 * records the sendUpdates each Calendar write asked for and tells Calendar 'none'. The regression
 * suite (tests/e2e) checks our side through the signed testMailbox and testCalendarWrites hooks, so
 * a full run sends no email and no invitation, and spends none of the staging account's quota.
 * deploy.py refuses to deploy production with testHooks set.
 */

var MAILBOX_PREFIX = 'mailbox:';
var CALENDAR_WRITES_PREFIX = 'calwrites:';
var CAPTURE_SLOTS = 100;
var CAPTURE_SPARE_SLOTS = 20;
var CAPTURE_SECONDS = 21600;
var MAILBOX_HTML_CHARS = 20000;
var MAILBOX_TEXT_CHARS = 20000;
// A cache value holds at most 100 KB; a record is kept under this, cut and flagged if it must be.
var CAPTURE_MAX_BYTES = 90000;
var CALENDAR_RECORD_ATTENDEES = 200;
// What MailApp refuses (Apps Script quotas, 2026): at most 50 recipients a message, a body (plain or
// HTML) of at most 200 KB.
var MAIL_MAX_RECIPIENTS = 50;
var MAIL_MAX_BODY_BYTES = 200 * 1024;
var MAIL_MAX_NAME_CHARS = 256;
var MAIL_ADDRESS = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** Whether this deployment records emails and Calendar notifications instead of sending them (staging only). */
function mailCaptured_() {
  return CONFIG.testHooks === true;
}

/**
 * Sends one email (MailApp.sendEmail's options: to, subject, body, htmlBody, name, replyTo), or on
 * staging records it. In production it throws what MailApp throws (the quota among them). Staging
 * never checks the quota (nothing is sent), but throws as MailApp would for a message MailApp would
 * refuse (an address, the subject, a size), so the callers' error paths behave the same.
 * @returns {{ captured: boolean }}
 */
function sendMail_(options) {
  var redact = options.captureRedact ? String(options.captureRedact) : '';
  delete options.captureRedact;
  if (!mailCaptured_()) {
    MailApp.sendEmail(options);
    return { captured: false };
  }
  checkMail_(options);
  var html = String(options.htmlBody || '');
  var text = String(options.body || '');
  if (redact) {
    html = html.split(redact).join('[link]').split(esc_(redact)).join('[link]');
    text = text.split(redact).join('[link]');
  }
  captureRecord_(MAILBOX_PREFIX, {
    to: String(options.to || ''),
    subject: String(options.subject || ''),
    text: text.length > MAILBOX_TEXT_CHARS ? text.slice(0, MAILBOX_TEXT_CHARS) : text,
    html: html.length > MAILBOX_HTML_CHARS ? html.slice(0, MAILBOX_HTML_CHARS) : html,
    truncated: text.length > MAILBOX_TEXT_CHARS || html.length > MAILBOX_HTML_CHARS,
    from: String(options.name || ''),
    replyTo: String(options.replyTo || ''),
    attachments: (options.attachments || []).map(function (b) {
      return { name: String(b.getName ? b.getName() : ''), size: b.getBytes ? b.getBytes().length : 0 };
    }),
  });
  return { captured: true };
}

/** A text's length in UTF-8 bytes (Code.js's decisions list uses it too). */
function utf8Bytes_(text) {
  return unescape(encodeURIComponent(String(text || ''))).length;
}

/** Throws, as MailApp does, for a message it would refuse. */
function checkMail_(options) {
  var to = String((options && options.to) || '').split(',').map(function (a) {
    return a.trim();
  }).filter(Boolean);
  if (!to.length) throw new Error('Failed to send email: no recipient');
  if (to.length > MAIL_MAX_RECIPIENTS) throw new Error('Failed to send email: too many recipients');
  to.forEach(function (a) {
    if (!MAIL_ADDRESS.test(a)) throw new Error('Invalid email: ' + a);
  });
  if (options.replyTo && !MAIL_ADDRESS.test(String(options.replyTo).trim())) throw new Error('Invalid email: ' + options.replyTo);
  if (!String(options.subject || '').trim()) throw new Error('Failed to send email: no subject');
  if (utf8Bytes_(options.body) > MAIL_MAX_BODY_BYTES || utf8Bytes_(options.htmlBody) > MAIL_MAX_BODY_BYTES) throw new Error('Argument too large: body');
  if (String(options.name || '').length > MAIL_MAX_NAME_CHARS) throw new Error('Argument too large: name');
}

/**
 * Staging only: what a Calendar write asked Google to send (its sendUpdates), or '' when there is
 * nothing to record (production, or a call without sendUpdates).
 */
function calendarNotifyAsked_(url) {
  if (!mailCaptured_()) return '';
  var m = /[?&]sendUpdates=([^&]*)/.exec(String(url || ''));
  return m ? decodeURIComponent(m[1]) : '';
}

/** Staging only: records one Calendar write's sendUpdates, with the attendees it wrote, if any. */
function calendarWriteRecord_(request, asked, response) {
  var path = /\/events\/([^?]+)/.exec(String(request.url || ''));
  var attendees = null;
  var cut = false;
  try {
    var payload = request.payload ? JSON.parse(request.payload) : null;
    if (payload && Array.isArray(payload.attendees)) {
      // At most CALENDAR_RECORD_ATTENDEES, so the record always fits (flagged when cut).
      cut = payload.attendees.length > CALENDAR_RECORD_ATTENDEES;
      attendees = payload.attendees.slice(0, CALENDAR_RECORD_ATTENDEES).map(function (a) {
        return String((a && a.email) || '').slice(0, 320);
      });
    }
  } catch (e) {
    attendees = null;
  }
  captureRecord_(CALENDAR_WRITES_PREFIX, {
    method: String(request.method || '').toLowerCase(),
    eventId: path ? decodeURIComponent(path[1]) : String((response && response.id) || ''),
    iCalUID: String((response && response.iCalUID) || ''),
    sendUpdates: asked,
    attendees: attendees,
    truncated: cut,
  });
}

/**
 * A record that fits a cache value: while its JSON is over CAPTURE_MAX_BYTES, its longest text field
 * is halved and the record flagged `truncated`, so it is cut, never lost.
 */
function fittedRecord_(record) {
  var json = JSON.stringify(record);
  for (var round = 0; utf8Bytes_(json) > CAPTURE_MAX_BYTES && round < 40; round++) {
    var longest = '';
    Object.keys(record).forEach(function (k) {
      if (typeof record[k] === 'string' && (!longest || record[k].length > record[longest].length)) longest = k;
    });
    if (!longest || !record[longest].length) break;
    record[longest] = record[longest].slice(0, Math.floor(record[longest].length / 2));
    record.truncated = true;
    json = JSON.stringify(record);
  }
  return json;
}

/**
 * Staging only: keeps one record in the next of CAPTURE_SLOTS cache slots (the oldest is
 * overwritten), under the user lock, so two sends at once never share a slot and hide one. Without
 * the lock (busy for 3 s) the record goes to a free one of CAPTURE_SPARE_SLOTS spare slots (else the
 * oldest), picked at random among the free ones so two such sends rarely meet.
 * Never throws: recording must not fail the work that sent the email.
 */
function captureRecord_(prefix, record) {
  try {
    var cache = CacheService.getScriptCache();
    record.t = Date.now();
    record.at = new Date(record.t).toISOString();
    var lock = null;
    try {
      lock = userLock_('captureRecord');
      if (!lock.tryLock(3000)) lock = null;
    } catch (lockErr) {
      lock = null;
    }
    if (!lock) {
      record.seq = -1;
      cache.put(spareSlot_(cache, prefix), fittedRecord_(record), CAPTURE_SECONDS);
      return;
    }
    try {
      var next = Number(cache.get(prefix + 'next')) || 0;
      if (!(next >= 0)) next = 0;
      record.seq = next;
      cache.put(prefix + (next % CAPTURE_SLOTS), fittedRecord_(record), CAPTURE_SECONDS);
      cache.put(prefix + 'next', String(next + 1), CAPTURE_SECONDS);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error('staging capture: not recorded', err);
  }
}

/** A spare slot's key: a random free one, else the one holding the oldest record. */
function spareSlot_(cache, prefix) {
  var keys = [];
  for (var i = 0; i < CAPTURE_SPARE_SLOTS; i++) keys.push(prefix + 'spare:' + i);
  var used = cache.getAll(keys) || {};
  var free = keys.filter(function (k) {
    return !(k in used);
  });
  if (free.length) return free[Math.floor(Math.random() * free.length)];
  var oldest = keys[0];
  var oldestT = Infinity;
  keys.forEach(function (k) {
    var t = Infinity;
    try {
      t = Number(JSON.parse(used[k]).t);
    } catch (e) {
      t = -Infinity;
    }
    if (t < oldestT) {
      oldestT = t;
      oldest = k;
    }
  });
  return oldest;
}

/** Staging only: every record under `prefix` that `keep` accepts, oldest first ([] in production). */
function captureRead_(prefix, keep) {
  if (!mailCaptured_()) return [];
  var keys = [];
  for (var i = 0; i < CAPTURE_SLOTS; i++) keys.push(prefix + i);
  for (var j = 0; j < CAPTURE_SPARE_SLOTS; j++) keys.push(prefix + 'spare:' + j);
  var found = CacheService.getScriptCache().getAll(keys) || {};
  var out = [];
  Object.keys(found).forEach(function (k) {
    try {
      var r = JSON.parse(found[k]);
      if (r && keep(r)) out.push(r);
    } catch (e) {
      // A slot that does not read is skipped.
    }
  });
  // By time; the sequence breaks ties within a millisecond (it restarts when the cache drops it).
  return out.sort(function (a, b) {
    return (a.t || 0) - (b.t || 0) || (a.seq || 0) - (b.seq || 0);
  });
}

/** Staging only: the recorded messages whose recipient, subject or text contains `q` (all for an empty `q`). */
function mailboxSearch_(q) {
  q = String(q || '');
  return captureRead_(MAILBOX_PREFIX, function (m) {
    return !q || String(m.to).indexOf(q) >= 0 || String(m.subject).indexOf(q) >= 0 || String(m.text).indexOf(q) >= 0;
  });
}

/** Staging only: the recorded Calendar writes of one event (by its id or iCalUID). */
function calendarWritesFor_(id) {
  id = String(id || '');
  return captureRead_(CALENDAR_WRITES_PREFIX, function (w) {
    return !!id && (w.eventId === id || w.iCalUID === id);
  });
}
