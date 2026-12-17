/**
 * The WhatsApp guest bot's status report (the `botStatus` v1 message). The bot posts it every 20
 * minutes while it is on, when its mode or health changes, and once when it is switched off; the
 * owner console shows the latest one. Nothing here ever calls the bot: the console's buttons open
 * WhatsApp with an owner command typed in.
 *
 * The message: { action: 'botStatus', v: 1, t: <epoch ms>, status: '<JSON string>', sig }, where
 * sig is HMAC-SHA256 with CONFIG.botStatusSecret over 'botStatus:' + t + ':' + status (UTF-8),
 * web-safe base64 without '='. `status` holds states and the last 4 digits of numbers only, no
 * message text. Stored as two Script Properties written together: the raw status string, and
 * { t, receivedAt, mode, by } beside it.
 */
var BOT_STATUS_KEY = 'botStatus';
var BOT_STATUS_META_KEY = 'botStatusMeta';
var BOT_STATUS_MAX_BYTES = 6000;
var BOT_STATUS_MAX_SKEW_MS = 300000;

function botStatusSign_(t, status) {
  var bytes = Utilities.computeHmacSha256Signature('botStatus:' + t + ':' + status, String(CONFIG.botStatusSecret), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

/** Stores a valid report. Answers { ok: true, stored: t } so the bot can tell it from a GET's reply. */
function receiveBotStatus_(body) {
  if (typeof CONFIG.botStatusSecret !== 'string' || CONFIG.botStatusSecret.length < 32) return { ok: false, error: 'not_configured' };
  var t = body.t;
  var status = body.status;
  if (body.v !== 1 || !Number.isInteger(t) || typeof status !== 'string' || typeof body.sig !== 'string') {
    countLogNoise_('botStatus.bad_request');
    return { ok: false, error: 'bad_request' };
  }
  if (Utilities.newBlob(status).getBytes().length > BOT_STATUS_MAX_BYTES) {
    countLogNoise_('botStatus.bad_request');
    return { ok: false, error: 'bad_request' };
  }
  if (botStatusSign_(t, status) !== body.sig) {
    countLogNoise_('botStatus.bad_signature');
    return { ok: false, error: 'bad_signature' };
  }
  if (Math.abs(Date.now() - t) > BOT_STATUS_MAX_SKEW_MS) return { ok: false, error: 'stale' };
  var parsed;
  try {
    parsed = JSON.parse(status);
  } catch (err) {
    return { ok: false, error: 'bad_request' };
  }
  if (!parsed || parsed.v !== 1) return { ok: false, error: 'bad_request' };
  // A short lock around read-compare-write, so an older report can never replace a newer one even
  // when a retry overlaps a slow earlier call; booking work never waits more than 2 s on it.
  var lock = scriptLock_('receiveBotStatus');
  if (!lock.tryLock(2000)) return { ok: false, error: 'busy' };
  try {
    return storeBotStatus_(t, status, parsed);
  } finally {
    lock.releaseLock();
  }
}

function storeBotStatus_(t, status, parsed) {
  var props = PropertiesService.getScriptProperties();
  var previous = botStatusMeta_(props);
  if (previous && previous.t >= t) return { ok: false, error: 'stale' };
  var mode = ['OFF', 'SHADOW', 'REMIND', 'ASSIST', 'LIVE'].indexOf(parsed.mode) >= 0 ? parsed.mode : '';
  var meta = { t: t, receivedAt: new Date(Date.now()).toISOString(), mode: mode, by: String(parsed.modeSetBy || '').slice(0, 40) };
  var values = {};
  values[BOT_STATUS_KEY] = status;
  values[BOT_STATUS_META_KEY] = JSON.stringify(meta);
  props.setProperties(values);
  if (!previous || previous.mode !== mode) logEvent_('bot.mode', { result: mode, by: meta.by });
  ensureBotWatch_();
  // The WhatsApp hold reminders the bot still has to send (Reminders.js): no extra call.
  var reminders = [];
  try {
    reminders = remindersForBot_();
  } catch (err) {
    console.error('reminder list failed', err);
  }
  return { ok: true, stored: t, reminders: reminders };
}

// ---- The owner is emailed when the bot goes quiet, without relying on WhatsApp.
var BOT_WATCH_STATE_KEY = 'botWatchState';
var BOT_SILENT_MS = 60 * 60000;        // allows for the bot's report backoff (up to 20 minutes)
var BOT_WHATSAPP_MS = 15 * 60000;

/** Every 15 minutes (time trigger): one email per incident, and one when it is over. */
function botWatch() {
  var props = PropertiesService.getScriptProperties();
  var meta = botStatusMeta_(props);
  var raw = props.getProperty(BOT_STATUS_KEY);
  if (!meta || !raw) return;
  var status;
  try { status = JSON.parse(raw); } catch (err) { return; }
  var now = Date.now();
  var problem = '';
  if (meta.mode && meta.mode !== 'OFF' && now - Date.parse(meta.receivedAt) > BOT_SILENT_MS) problem = 'silent';
  else if (status.mode !== 'OFF' && status.whatsapp && status.whatsapp !== 'ready' && Number(status.whatsappSince) &&
    now - Number(status.whatsappSince) > BOT_WHATSAPP_MS) problem = 'whatsapp';
  var state = props.getProperty(BOT_WATCH_STATE_KEY) || '';
  if (problem === state) return;
  var to = CONFIG.notifyEmail || CONFIG.ownerEmail;
  if (problem) {
    var text = problem === 'silent'
      ? 'בוט הוואטסאפ של שורשים לא דיווח מעל שעה, אף שהוא אמור לפעול. כדאי לבדוק שהמחשב דולק ושהבוט רץ.'
      : 'הוואטסאפ של הבוט לא מחובר מעל רבע שעה (' + String(status.whatsapp) + '). כדאי לפתוח את וואטסאפ בטלפון העסקי.';
    // Recorded instead of sent on staging (Mail.js).
    if (to) sendMail_({ to: to, subject: 'בוט שורשים: ' + (problem === 'silent' ? 'אין דיווח' : 'וואטסאפ לא מחובר'), body: text + '\n\n' + CONSOLE_URL });
    props.setProperty(BOT_WATCH_STATE_KEY, problem);
  } else {
    if (to) sendMail_({ to: to, subject: 'בוט שורשים: חזר לפעול', body: 'הבוט מדווח שוב כרגיל.\n\n' + CONSOLE_URL });
    props.deleteProperty(BOT_WATCH_STATE_KEY);
  }
  logEvent_('bot.watch', { result: problem || 'recovered' });
}

/** The 15-minute trigger exists (checked at most every 6 hours); setup creates it too. */
function ensureBotWatch_() {
  var cache = CacheService.getScriptCache();
  if (cache.get('botWatchChecked')) return;
  try {
    var exists = ScriptApp.getProjectTriggers().some(function (trigger) { return trigger.getHandlerFunction() === 'botWatch'; });
    if (!exists) ScriptApp.newTrigger('botWatch').timeBased().everyMinutes(15).create();
    cache.put('botWatchChecked', '1', 21600);
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
  }
}

function botStatusMeta_(props) {
  try {
    return JSON.parse(props.getProperty(BOT_STATUS_META_KEY) || 'null');
  } catch (err) {
    return null;
  }
}

/** For the console's overview: the last report and when it came, or null. */
function botStatusForConsole_() {
  var props = PropertiesService.getScriptProperties();
  var meta = botStatusMeta_(props);
  var raw = props.getProperty(BOT_STATUS_KEY);
  if (!meta || !raw) return null;
  try {
    return { receivedAt: meta.receivedAt, status: JSON.parse(raw) };
  } catch (err) {
    return null;
  }
}
