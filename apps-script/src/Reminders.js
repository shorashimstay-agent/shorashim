/**
 * Hold reminders (plan M6). HOLD_REMINDER_MINUTES before a website request's hold ends, its guest
 * is reminded by email (here) and by WhatsApp (by the bot, through the bridge below) that the dates
 * are held until then, and is invited to call REMINDER_CALL_NUMBER to complete the booking.
 *
 * Nothing polls. Each request gets one line in the `holdReminders` schedule when it is created and
 * loses it when it is decided. One one-off trigger is armed at the earliest email still due; when it
 * fires it re-checks each request (still pending and inside its hold), emails, and re-arms. The
 * 10-minute timer only reads the schedule to catch a lost trigger and to close finished lines.
 *
 * The schedule keeps no personal data except the phone's last 4 digits; name, phone and email are
 * read from the request event when a reminder goes out.
 */
// One Script Property per request ('hr:' + event id), so no single value can outgrow Apps Script's
// 9 KB limit however many requests are pending.
var REMINDER_PREFIX = 'hr:';
var REMINDER_TRIGGER = 'onHoldReminderDue';
var REMINDER_ARMED_KEY = 'holdReminderTriggerAt';
// A WhatsApp claim the bot did not finish is offered to it again after this long.
var REMINDER_LEASE_MS = 30 * 60000;
// The bot hears of reminders due within this window, in each status report's reply.
var REMINDER_LIST_AHEAD_MS = 26 * 3600000;
var REMINDER_EARLY_MS = 2 * 60000;
var REMINDER_OVERDUE_MS = 5 * 60000;
var REMINDER_EMAIL_SENDING_MS = 10 * 60000;
var BOT_BRIDGE_MAX_SKEW_MS = 300000;

function readReminders_(props) {
  var all = props.getProperties();
  var map = {};
  Object.keys(all).forEach(function (key) {
    if (key.indexOf(REMINDER_PREFIX) !== 0) return;
    try {
      var entry = JSON.parse(all[key]);
      if (entry && typeof entry === 'object') map[key.slice(REMINDER_PREFIX.length)] = entry;
    } catch (err) {
      props.deleteProperty(key);
    }
  });
  return map;
}

/** Writes the lines that changed and deletes the ones gone (compared with `before`, as read). */
function writeReminders_(props, map, before) {
  var old = before || readReminders_(props);
  Object.keys(old).forEach(function (id) {
    if (!map[id]) props.deleteProperty(REMINDER_PREFIX + id);
  });
  Object.keys(map).forEach(function (id) {
    var text = JSON.stringify(map[id]);
    if (!old[id] || JSON.stringify(old[id]) !== text) props.setProperty(REMINDER_PREFIX + id, text);
  });
}

function copyReminders_(map) {
  return JSON.parse(JSON.stringify(map));
}

/**
 * Adds a new request's line. Called inside createRequestOnce_'s lock, after the event is written,
 * with the same createdAt the event carries. Arming happens later, in onMirrorsDue.
 */
function reminderAdd_(id, req, createdAt) {
  var times = holdReminderTimes(createdAt);
  if (!times || times.remindAt <= Date.now()) return;
  var number = reminderNumber(req.phone);
  var props = PropertiesService.getScriptProperties();
  var map = readReminders_(props);
  var before = copyReminders_(map);
  map[id] = {
    ref: req.ref,
    last4: whatsappNumber(req.phone).slice(-4),
    createdAt: createdAt,
    remindAt: times.remindAt,
    holdEnd: times.holdEnd,
    email: req.email ? 'pending' : 'none',
    whatsapp: number ? 'pending' : 'not_sent:bad_number',
    claimedAt: 0,
  };
  writeReminders_(props, map, before);
}

/** Drops a decided request's line (inside decideOnce_'s lock). */
function reminderRemove_(id) {
  var props = PropertiesService.getScriptProperties();
  if (!readReminders_(props)[id]) return;
  props.deleteProperty(REMINDER_PREFIX + id);
}

function earliestEmailDue_(map) {
  var earliest = 0;
  Object.keys(map).forEach(function (id) {
    var entry = map[id];
    if (entry.email === 'pending' && (!earliest || entry.remindAt < earliest)) earliest = entry.remindAt;
  });
  return earliest;
}

function deleteReminderTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === REMINDER_TRIGGER) ScriptApp.deleteTrigger(trigger);
  });
}

/**
 * Keeps exactly one trigger at the earliest email due. Cheap when nothing changed (property reads
 * only). Never in a guest's request path: onMirrorsDue, the handler and setup call it. A busy lock
 * is skipped; the timer's overdue check covers that case.
 */
function armReminderTrigger_() {
  var lock = scriptLock_('armReminderTrigger');
  if (!lock.tryLock(5000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    for (var round = 0; round < 2; round++) {
      var earliest = earliestEmailDue_(readReminders_(props));
      var armed = Number(props.getProperty(REMINDER_ARMED_KEY) || 0);
      if (earliest === armed) return;
      deleteReminderTriggers_();
      if (earliest) {
        // An email already overdue (the handler failed, e.g. Calendar is down) is retried in 10
        // minutes, not in a tight loop; the 10-minute timer may catch it sooner.
        ScriptApp.newTrigger(REMINDER_TRIGGER).timeBased().at(new Date(earliest > Date.now() ? earliest : Date.now() + 10 * 60000)).create();
        props.setProperty(REMINDER_ARMED_KEY, String(earliest));
      } else {
        props.deleteProperty(REMINDER_ARMED_KEY);
      }
    }
  } catch (err) {
    console.error('could not arm the hold reminder; the timer will catch up', err);
  } finally {
    lock.releaseLock();
  }
}

/**
 * The request event behind a line: { req, createdAt, live } or null when it is gone. live = the
 * event exists, is still pending and inside its hold (markExpired_ runs only in expireStale, so the
 * status alone is not enough).
 */
function reminderRecord_(id) {
  var page = calendarCall_(calendarRequest_('requests', 'get', '', { iCalUID: id, showDeleted: 'false', fields: 'items(status,extendedProperties)' }));
  var item = (page.items || []).filter(function (it) { return it.status !== 'cancelled'; })[0];
  if (!item) return null;
  var shared = (item.extendedProperties || {}).shared || {};
  // requestOf_ (Summary.js) reads the request with its notes kept apart, and never throws: an
  // unreadable request comes back empty and counts as gone, as before.
  var req = requestOf_(shared);
  if (!req.stayType) return null;
  var live = shared.status === 'pending' && isHoldActive(shared.createdAt, Date.now());
  return { req: req, createdAt: shared.createdAt, live: live };
}

/** The hold's end as the guest reads it: the time, and the date when it is not today. */
function reminderHoldEndText_(holdEnd, lang) {
  var end = new Date(holdEnd);
  var time = fmt_(end, 'HH:mm');
  if (fmt_(end, 'yyyy-MM-dd') === today_()) return time;
  return lang === 'en' ? time + ' on ' + fmt_(end, 'dd.MM.yyyy') : time + ' ב-' + fmt_(end, 'dd.MM.yyyy');
}

function reminderDatesEn_(req) {
  if (STAY_TYPES[req.stayType] && STAY_TYPES[req.stayType].wedding) return 'wedding day ' + heDate_(req.checkIn);
  return heDate_(req.checkIn) + '–' + heDate_(req.checkOut);
}

function reminderMessages_(record, holdEnd, channel) {
  var req = record.req;
  var base = { name: req.name, ref: req.ref };
  return {
    he: holdReminderMessage('he', { name: base.name, ref: base.ref, dates: stayDatesShort_(req), holdEndTime: reminderHoldEndText_(holdEnd, 'he') }, channel),
    en: holdReminderMessage('en', { name: base.name, ref: base.ref, dates: reminderDatesEn_(req), holdEndTime: reminderHoldEndText_(holdEnd, 'en') }, channel),
  };
}

/** One-off trigger, and the timer's catch-up: emails every guest whose reminder is due. */
function onHoldReminderDue() {
  var props = PropertiesService.getScriptProperties();
  // A fired one-off trigger stays listed until deleted, and would make the next arm a no-op.
  try {
    deleteReminderTriggers_();
  } catch (err) {
    console.error('could not delete the fired reminder trigger', err);
  }
  props.deleteProperty(REMINDER_ARMED_KEY);
  try {
    // The calendar is read before taking the lock, so a guest's request never waits on it.
    var now = Date.now();
    var records = {};
    var seen = readReminders_(props);
    Object.keys(seen).forEach(function (id) {
      if (seen[id].email === 'pending' && seen[id].remindAt <= now + 60000) records[id] = reminderRecord_(id);
    });
    var lock = scriptLock_('onHoldReminderDue');
    lock.waitLock(20000);
    var outbox = [];
    try {
      var map = readReminders_(props);
      var before = copyReminders_(map);
      now = Date.now();
      Object.keys(map).forEach(function (id) {
        var entry = map[id];
        if (entry.email === 'sending' && now - (entry.emailAt || 0) > REMINDER_EMAIL_SENDING_MS) {
          // Interrupted between marking and recording: maybe sent, never resent.
          entry.email = 'sent';
          logEvent_('hold.reminder_email', { ref: entry.ref, id: id, result: 'maybe_sent' }, 'system');
          historyAdd_(entry.ref, id, 'תזכורת לפני סוף השמירה', 'מייל', '', 'לא ודאי', 'מערכת');
        }
        if (entry.email !== 'pending' || entry.remindAt > now + 60000 || !(id in records)) return;
        var record = records[id];
        if (!record || !record.live) {
          delete map[id];
          return;
        }
        var times = holdReminderTimes(record.createdAt);
        entry.holdEnd = times.holdEnd;
        if (times.holdEnd <= now) {
          delete map[id];
          return;
        }
        if (times.remindAt > now + 60000 && !(entry.testNow && CONFIG.testHooks === true)) {
          entry.remindAt = times.remindAt;
          return;
        }
        if (!record.req.email) {
          entry.email = 'none';
          return;
        }
        entry.email = 'sending';
        entry.emailAt = now;
        var lang = record.req.lang === 'en' ? 'en' : 'he';
        outbox.push({ id: id, ref: entry.ref, to: record.req.email, lang: lang, message: reminderMessages_(record, times.holdEnd, 'email')[lang] });
      });
      writeReminders_(props, map, before);
    } finally {
      lock.releaseLock();
    }
    // Sent outside the lock: MailApp can be slow, and a guest's request must not wait for it.
    outbox.forEach(function (mail) {
      var sent = guestEmail_(mail.to, mail.lang, mail.message.subject, mail.message.text.split('\n'));   // GuestMail.js
      var result = sent.ok ? 'sent' : 'failed';
      logEvent_('hold.reminder_email', sent.ok ? { ref: mail.ref, id: mail.id, result: 'sent' } : { ref: mail.ref, id: mail.id, result: 'failed', error: sent.error }, 'system');
      historyAdd_(mail.ref, mail.id, 'תזכורת לפני סוף השמירה', 'מייל', '', sent.ok ? 'נשלחה' : 'לא נשלחה (' + (SUMMARY_REASONS[sent.error] || SUMMARY_REASONS.send) + ')', 'מערכת');
      reminderUpdate_(mail.id, { email: result });
    });
  } catch (err) {
    console.error('hold reminders failed', err);
  } finally {
    armReminderTrigger_();
  }
}

/**
 * A pending request's email or phone changed in the console (P5, under updateRequest_'s lock, which
 * the caller holds): an email added turns `none` into `pending` (the timer's overdue check sends it),
 * one removed turns an unsent `pending` into `none`; a WhatsApp reminder not yet claimed
 * (`pending`, `not_sent:bad_number`) is worked out again from the new number, and `last4` follows
 * it. `claimed`, `sent` and `failed` are left alone: no second send.
 */
function reminderUpdateLocked_(id, req) {
  var props = PropertiesService.getScriptProperties();
  var map = readReminders_(props);
  var entry = map[id];
  if (!entry) return false;
  var before = copyReminders_(map);
  if (req.email && entry.email === 'none') entry.email = 'pending';
  else if (!req.email && entry.email === 'pending') entry.email = 'none';
  if (entry.whatsapp === 'pending' || entry.whatsapp === 'not_sent:bad_number') entry.whatsapp = reminderNumber(req.phone) ? 'pending' : 'not_sent:bad_number';
  entry.last4 = whatsappNumber(req.phone).slice(-4);
  writeReminders_(props, map, before);
  return true;
}

/** Changes one line under the lock, if it still exists. */
function reminderUpdate_(id, changes) {
  var lock = scriptLock_('reminderUpdate');
  // Waits rather than gives up: a lost update would leave a failed email to be read as sent.
  if (!lock.tryLock(20000)) {
    console.error('hold reminder update lost the lock', id);
    return false;
  }
  try {
    var props = PropertiesService.getScriptProperties();
    var map = readReminders_(props);
    if (!map[id]) return false;
    var before = copyReminders_(map);
    Object.keys(changes).forEach(function (key) {
      map[id][key] = changes[key];
    });
    writeReminders_(props, map, before);
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Called by onSnapshotTimer: one property read. Runs the handler when an email is overdue (a lost
 * trigger, a race or a failed run), and closes lines whose hold has ended, logging an unfinished
 * WhatsApp reminder first.
 */
function reminderTimerCheck_() {
  var props = PropertiesService.getScriptProperties();
  var map = readReminders_(props);
  var ids = Object.keys(map);
  if (!ids.length) return;
  var now = Date.now();
  var overdue = ids.some(function (id) {
    var e = map[id];
    return (e.email === 'pending' && e.remindAt < now - REMINDER_OVERDUE_MS) ||
      (e.email === 'sending' && now - (e.emailAt || 0) > REMINDER_EMAIL_SENDING_MS);
  });
  if (overdue) onHoldReminderDue();
  var ended = ids.filter(function (id) {
    var times = holdReminderTimes(map[id].createdAt);
    return (times ? times.holdEnd : map[id].holdEnd) <= now;
  });
  if (!ended.length) return;
  var lock = scriptLock_('reminderTimerCheck');
  if (!lock.tryLock(5000)) return;
  try {
    map = readReminders_(props);
    var before = copyReminders_(map);
    var meta = botStatusMeta_(props);
    var botOff = !meta || meta.mode === 'OFF' || now - Date.parse(meta.receivedAt) > 3600000;
    ended.forEach(function (id) {
      var entry = map[id];
      if (!entry) return;
      if (['pending', 'claimed'].indexOf(entry.whatsapp) >= 0) {
        logEvent_('hold.reminder_whatsapp', { ref: entry.ref, id: id, result: 'not_sent', why: botOff ? 'bot_off' : 'too_late' }, 'system');
        historyAdd_(entry.ref, id, 'תזכורת לפני סוף השמירה', 'WhatsApp', '', 'לא נשלחה (' + (botOff ? 'הבוט כבוי' : 'מאוחר מדי') + ')', 'מערכת');
      }
      delete map[id];
    });
    writeReminders_(props, map, before);
  } finally {
    lock.releaseLock();
  }
}

/** For the console: the line of each pending request, by event id. */
function remindersForConsole_() {
  var map = readReminders_(PropertiesService.getScriptProperties());
  var out = {};
  Object.keys(map).forEach(function (id) {
    var e = map[id];
    out[id] = { remindAt: e.remindAt, email: e.email, whatsapp: e.whatsapp };
  });
  return out;
}

/** For the bot, in its status report's reply: WhatsApp reminders it still has to send. */
function remindersForBot_() {
  var map = readReminders_(PropertiesService.getScriptProperties());
  var now = Date.now();
  return Object.keys(map)
    .filter(function (id) {
      var e = map[id];
      if (!(e.remindAt < now + REMINDER_LIST_AHEAD_MS) || e.holdEnd <= now) return false;
      return e.whatsapp === 'pending' || (e.whatsapp === 'claimed' && now - e.claimedAt > REMINDER_LEASE_MS);
    })
    .map(function (id) {
      var e = map[id];
      return { id: id, ref: e.ref, remindAt: e.remindAt, holdEnd: e.holdEnd, last4: e.last4 };
    });
}

// ---------------------------------------------------------------------------
// The bot bridge: { action: 'bot', op, t, args, sig }, sig = HMAC-SHA256(CONFIG.botBridgeSecret,
// 'bot:' + op + ':' + t + ':' + canonical(args)), web-safe base64 without '='. canonical = JSON with
// object keys sorted at every level and no spaces. Replies echo op and t.

function botCanonical_(value) {
  if (Array.isArray(value)) return '[' + value.map(botCanonical_).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(function (key) {
      return JSON.stringify(key) + ':' + botCanonical_(value[key]);
    }).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** Compares two strings in time that does not depend on where they differ. */
function botSameText_(a, b) {
  a = String(a);
  b = String(b);
  var diff = a.length ^ b.length;
  for (var i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function botBridgeSign_(op, t, args) {
  var bytes = Utilities.computeHmacSha256Signature('bot:' + op + ':' + t + ':' + botCanonical_(args), String(CONFIG.botBridgeSecret), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function receiveBotBridge_(body) {
  var reply = function (result) {
    result.op = body && body.op;
    result.t = body && body.t;
    return result;
  };
  if (typeof CONFIG.botBridgeSecret !== 'string' || CONFIG.botBridgeSecret.length < 32) return reply({ ok: false, error: 'not_configured' });
  var op = body.op;
  var t = body.t;
  var args = body.args && typeof body.args === 'object' ? body.args : {};
  if (typeof op !== 'string' || !Number.isInteger(t) || typeof body.sig !== 'string') {
    countLogNoise_('bot.bad_request');
    return reply({ ok: false, error: 'bad_request' });
  }
  if (!botSameText_(botBridgeSign_(op, t, args), body.sig)) {
    countLogNoise_('bot.bad_signature');
    return reply({ ok: false, error: 'bad_signature' });
  }
  if (Math.abs(Date.now() - t) > BOT_BRIDGE_MAX_SKEW_MS) return reply({ ok: false, error: 'stale' });
  var cache = CacheService.getScriptCache();
  var seen = 'botsig:' + body.sig.slice(0, 40);
  if (cache.get(seen)) return reply({ ok: false, error: 'replay' });
  cache.put(seen, '1', 600);
  if (op === 'claimReminder') return reply(claimReminder_(String(args.id || ''), args.dryRun === true));
  if (op === 'reminderResult') return reply(reminderResult_(String(args.id || ''), String(args.outcome || ''), String(args.reason || '')));
  return reply({ ok: false, error: 'unknown_op' });
}

/**
 * The bot asks to send a request's WhatsApp reminder. Every claim re-checks the request. Answers
 * gone (no line, or no longer pending), done (already finished), early (with the current
 * remindAt), busy, or ok with the number and both texts. dryRun checks and answers without taking
 * the claim (SHADOW: the bot only needs to know whether the number is a test number).
 */
function claimReminder_(id, dryRun) {
  var lock = scriptLock_('claimReminder');
  if (!lock.tryLock(10000)) return { ok: false, error: 'busy' };
  try {
    var props = PropertiesService.getScriptProperties();
    var map = readReminders_(props);
    var before = copyReminders_(map);
    var entry = map[id];
    if (!entry) return { ok: false, error: 'gone' };
    if (entry.whatsapp !== 'pending' && entry.whatsapp !== 'claimed') return { ok: false, error: 'done', state: entry.whatsapp };
    var record = reminderRecord_(id);
    var now = Date.now();
    if (!record || !record.live) {
      delete map[id];
      writeReminders_(props, map, before);
      return { ok: false, error: 'gone' };
    }
    var times = holdReminderTimes(record.createdAt);
    // Staging's test hook marks a line due now (testNow); everywhere else the time comes from the request.
    if (entry.testNow && CONFIG.testHooks === true) times.remindAt = Math.min(times.remindAt, entry.remindAt);
    entry.remindAt = times.remindAt;
    entry.holdEnd = times.holdEnd;
    if (now < times.remindAt - REMINDER_EARLY_MS) {
      writeReminders_(props, map, before);
      return { ok: false, error: 'early', remindAt: times.remindAt, holdEnd: times.holdEnd };
    }
    var phone = reminderNumber(record.req.phone);
    if (!phone) {
      entry.whatsapp = 'not_sent:bad_number';
      writeReminders_(props, map, before);
      return { ok: false, error: 'done', state: entry.whatsapp };
    }
    if (!dryRun) {
      entry.whatsapp = 'claimed';
      entry.claimedAt = now;
    }
    writeReminders_(props, map, before);
    var messages = reminderMessages_(record, times.holdEnd);
    return {
      ok: true, id: id, ref: entry.ref, phone: phone, lang: record.req.lang === 'en' ? 'en' : 'he',
      textHe: messages.he.text, textEn: messages.en.text, remindAt: times.remindAt, holdEnd: times.holdEnd,
    };
  } finally {
    lock.releaseLock();
  }
}

// The bot reports a WhatsApp-failed bubble as not_sent:failed (final); a bare 'failed' is refused.
var REMINDER_OUTCOMES = ['sent', 'unconfirmed', 'not_sent'];

/** The bot's result. An unknown line (decided, or closed at the hold's end) is logged and accepted. */
function reminderResult_(id, outcome, reason) {
  if (REMINDER_OUTCOMES.indexOf(outcome) < 0) return { ok: false, error: 'bad_request' };
  var state = outcome === 'not_sent' ? 'not_sent:' + (reason.replace(/[^a-z_]/g, '').slice(0, 30) || 'other') : outcome;
  var lock = scriptLock_('reminderResult');
  if (!lock.tryLock(10000)) return { ok: false, error: 'busy' };
  var ref = '';
  var changed = false;
  try {
    var props = PropertiesService.getScriptProperties();
    var map = readReminders_(props);
    if (map[id]) {
      var before = copyReminders_(map);
      ref = map[id].ref;
      changed = map[id].whatsapp !== state;
      map[id].whatsapp = state;
      writeReminders_(props, map, before);
    }
  } finally {
    lock.releaseLock();
  }
  logEvent_('hold.reminder_whatsapp', { ref: ref, id: id, result: outcome, why: reason.slice(0, 30) }, 'system');
  // One row per change of the outcome, for a known request; a bot retry with the same outcome adds none.
  var said = { sent: 'נשלחה', unconfirmed: 'לא ודאי שנשלחה', failed: 'נכשלה', not_sent: 'לא נשלחה' };
  if (changed) historyAdd_(ref, id, 'תזכורת לפני סוף השמירה', 'WhatsApp', '', said[outcome] || 'לא נשלחה', 'מערכת');
  return { ok: true };
}

/** Staging only (testHooks): makes one request's reminder due now and runs the handler. */
function testFireHoldReminder_(ref) {
  var lock = scriptLock_('testFireHoldReminder');
  lock.waitLock(20000);
  var found = false;
  try {
    var props = PropertiesService.getScriptProperties();
    var map = readReminders_(props);
    var before = copyReminders_(map);
    Object.keys(map).forEach(function (id) {
      if (map[id].ref === ref) {
        map[id].remindAt = Date.now() - 1000;
        map[id].testNow = true;
        found = true;
      }
    });
    writeReminders_(props, map, before);
  } finally {
    lock.releaseLock();
  }
  if (found) onHoldReminderDue();
  return { ok: found, state: found ? remindersForConsole_() : null };
}
