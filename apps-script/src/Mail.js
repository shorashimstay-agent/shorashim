/**
 * Every email the script sends goes through sendMail_: guest emails (guestEmail_, GuestMail.js), the
 * owner's notification of a new request (notifyOwner_, Code.js), the price-sheet alert (Prices.js) and
 * the bot alerts (BotStatus.js). Calendar invitations and cancellations are sent by Google Calendar,
 * not here, and do not count against MailApp's daily quota.
 *
 * Production (CONFIG.testHooks false) always sends. Staging (CONFIG.testHooks true) sends nothing: it
 * records each message in a short-lived mailbox in the script cache (MAILBOX_SLOTS messages, six
 * hours) and answers as if it had sent it, so the regression suite (tests/e2e) checks what every email
 * says through the signed testMailbox hook without spending the staging account's ~100 emails a day.
 * The one exception is the suite's delivery smoke: the owner's notification of a request named
 * "E2E-… דואר" (realTestMail_) is sent for real, so a full run sends one email.
 */

var MAILBOX_PREFIX = 'mailbox:';
var MAILBOX_NEXT_KEY = 'mailbox:next';
var MAILBOX_SLOTS = 100;
var MAILBOX_SECONDS = 21600;
var MAILBOX_HTML_CHARS = 20000;

/** Whether this deployment records emails instead of sending them (staging only). */
function mailCaptured_() {
  return CONFIG.testHooks === true;
}

/**
 * Staging only: the suite's opt-in to one real delivery, for a request named "E2E-…" that says
 * "דואר" (only test R+E uses such a name).
 */
function realTestMail_(req) {
  var name = String((req && req.name) || '');
  return CONFIG.testHooks === true && /^E2E-/.test(name) && name.indexOf('דואר') >= 0;
}

/**
 * Sends one email (MailApp.sendEmail's options: to, subject, body, htmlBody, name, replyTo), or on
 * staging records it. `real` (staging only) sends it anyway: the suite's delivery smoke. Throws what
 * MailApp throws (the quota), as a direct call would.
 * @returns {{ captured: boolean }}
 */
function sendMail_(options, real) {
  if (!mailCaptured_() || real === true) {
    MailApp.sendEmail(options);
    return { captured: false };
  }
  mailboxRecord_(options);
  return { captured: true };
}

/**
 * Staging only: keeps one message in the next of MAILBOX_SLOTS cache slots (the oldest is
 * overwritten). Never throws: recording must not fail the work that sent the email. Like
 * countLogNoise_, two sends at the same moment may share a slot and lose one; the suite sends one at a
 * time.
 */
function mailboxRecord_(options) {
  try {
    var cache = CacheService.getScriptCache();
    var next = Number(cache.get(MAILBOX_NEXT_KEY)) || 0;
    if (!(next >= 0)) next = 0;
    var html = String(options.htmlBody || '');
    var record = {
      to: String(options.to || ''),
      subject: String(options.subject || ''),
      text: String(options.body || ''),
      html: html.length > MAILBOX_HTML_CHARS ? html.slice(0, MAILBOX_HTML_CHARS) : html,
      from: String(options.name || ''),
      replyTo: String(options.replyTo || ''),
      at: new Date().toISOString(),
      seq: next,
    };
    cache.put(MAILBOX_PREFIX + (next % MAILBOX_SLOTS), JSON.stringify(record), MAILBOX_SECONDS);
    cache.put(MAILBOX_NEXT_KEY, String(next + 1), MAILBOX_SECONDS);
  } catch (err) {
    console.error('staging mailbox: message not recorded', err);
  }
}

/**
 * Staging only: the recorded messages whose recipient, subject or text contains `q` (all of them for
 * an empty `q`), oldest first. [] in production.
 */
function mailboxSearch_(q) {
  if (!mailCaptured_()) return [];
  q = String(q || '');
  var keys = [];
  for (var i = 0; i < MAILBOX_SLOTS; i++) keys.push(MAILBOX_PREFIX + i);
  var found = CacheService.getScriptCache().getAll(keys) || {};
  var out = [];
  Object.keys(found).forEach(function (k) {
    try {
      var m = JSON.parse(found[k]);
      if (!q || m.to.indexOf(q) >= 0 || m.subject.indexOf(q) >= 0 || m.text.indexOf(q) >= 0) out.push(m);
    } catch (e) {
      // A slot that does not read is skipped.
    }
  });
  return out.sort(function (a, b) {
    return a.seq - b.seq;
  });
}
