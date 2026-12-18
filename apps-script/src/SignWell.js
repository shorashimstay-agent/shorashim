// SignWell: the bride's signature on the agreement, and nothing else. We fill the agreement, sign it
// for Shorashim and send the PDF (Agreement.js); SignWell collects one signature, stamps its date and
// sends no messages (embedded signing, no emails, no reminders). docs/private/bride-agreement-plan.md
// has the design.
//
// CONFIG.signwell (booking-config, per environment): { apiKey, appId, hookId, testMode }.
// The key is never logged: errors carry the HTTP code and SignWell's message only.

var SIGNWELL_API = 'https://www.signwell.com/api/v1';
// The statuses a document's GET can return, and what each means for our agreement state
// (Agreement.js). null: no change.
var SIGNWELL_STATES = {
  Draft: null,
  Created: null,
  Sending: null,
  Sent: 'waiting',
  Pending: 'waiting',
  Viewed: 'viewed',
  Completed: 'completing',
  'Manually completed': 'completing',
  Declined: 'declined',
  Expired: 'expired',
  Canceled: 'cancelled',
  Bounced: 'failed',
  Blocked: 'failed',
  Error: 'failed',
};
// A webhook event older than this is dropped: its hash covers only type@time, so an old one could be
// replayed with any body.
var SIGNWELL_EVENT_MAX_AGE_MS = 24 * 3600 * 1000;

function signwellConfig_() {
  var c = (typeof CONFIG !== 'undefined' && CONFIG.signwell) || {};
  return { apiKey: String(c.apiKey || ''), appId: String(c.appId || ''), hookId: String(c.hookId || ''), testMode: c.testMode !== false };
}

function signwellConfigured_() {
  return !!signwellConfig_().apiKey;
}

/** Our state for a SignWell document status; undefined for a status SignWell doesn't document. */
function signwellStateOf_(status) {
  return Object.prototype.hasOwnProperty.call(SIGNWELL_STATES, status) ? SIGNWELL_STATES[status] : undefined;
}

/**
 * The create-document body. `pdfBase64` is the finished agreement; `signer` is { name, email };
 * `metadata` is { ref, eventId, nonce, env } (strings: SignWell keeps metadata values as strings).
 */
function signwellCreateBody_(pdfBase64, fileName, signer, metadata, opts) {
  var c = (opts && opts.config) || signwellConfig_();
  var body = {
    test_mode: c.testMode,
    name: String((opts && opts.name) || fileName),
    files: [{ name: fileName, file_base64: pdfBase64 }],
    recipients: [{ id: '1', name: String(signer.name || ''), email: String(signer.email || ''), send_email: false }],
    embedded_signing: true,
    embedded_signing_notifications: false,
    reminders: false,
    allow_reassign: false,
    allow_decline: true,
    text_tags: true,
    draft: false,
    expires_in: Number((opts && opts.expiresDays) || 30),
    metadata: {},
  };
  if (c.appId) body.api_application_id = c.appId;
  Object.keys(metadata || {}).forEach(function (k) {
    body.metadata[k] = String(metadata[k]);
  });
  return body;
}

/**
 * One API call. Returns { code, json, bytes, error }: never throws for an HTTP error (the callers
 * decide by the code), only for a network failure, which they treat like a timeout.
 */
function signwellCall_(method, path, payload, binary) {
  var c = signwellConfig_();
  if (!c.apiKey) return { code: 0, error: 'not_configured' };
  var params = { method: method, headers: { 'X-Api-Key': c.apiKey, Accept: binary ? 'application/pdf' : 'application/json' }, muteHttpExceptions: true };
  if (payload) {
    params.contentType = 'application/json';
    params.payload = JSON.stringify(payload);
  }
  var res = UrlFetchApp.fetch(SIGNWELL_API + path, params);
  var code = res.getResponseCode();
  var out = { code: code };
  if (binary && code === 200) {
    out.bytes = res.getBlob();
    return out;
  }
  var text = res.getContentText() || '';
  try {
    out.json = text ? JSON.parse(text) : null;
  } catch (e) {
    out.json = null;
  }
  if (code >= 300) out.error = signwellError_(code, out.json, text);
  return out;
}

/** A short, key-free description of a failed call. */
function signwellError_(code, json, text) {
  var msg = '';
  if (json && typeof json === 'object') msg = json.message || (json.errors && JSON.stringify(json.errors)) || json.error || '';
  if (!msg) msg = String(text || '').slice(0, 120);
  return 'signwell ' + code + (msg ? ': ' + String(msg).slice(0, 200) : '');
}

function signwellCreate_(body) {
  return signwellCall_('post', '/documents', body);
}

function signwellGet_(id) {
  var r = signwellCall_('get', '/documents/' + encodeURIComponent(id));
  // Staging only: a status the suite set for this document (Agreement.js testAgreementSignwell_), so
  // the signed path runs end to end without a person signing in SignWell's page.
  var forced = signwellTestStatus_(id);
  if (forced && r.code === 200 && r.json) r.json.status = forced;
  return r;
}

/** Staging only: the status the suite forced for a document, or ''. */
function signwellTestStatus_(id) {
  if (CONFIG.testHooks !== true) return '';
  try {
    return CacheService.getScriptCache().get('signwellTest:' + id) || '';
  } catch (e) {
    return '';
  }
}

/** DELETE cancels signing and removes the document. Done on 204, and on 404 (already gone). */
function signwellDelete_(id) {
  var r = signwellCall_('delete', '/documents/' + encodeURIComponent(id));
  r.done = r.code === 204 || r.code === 200 || r.code === 404;
  return r;
}

/** The signed PDF with SignWell's audit page; { code, bytes } on success, 404 while not ready. */
function signwellCompletedPdf_(id) {
  // Staging only: a document the suite marked completed has no real signature; a stand-in PDF.
  if (signwellTestStatus_(id) === 'Completed') return { code: 200, bytes: Utilities.newBlob('%PDF-1.4\n% staging stand-in\n', 'application/pdf', 'signed.pdf') };
  return signwellCall_('get', '/documents/' + encodeURIComponent(id) + '/completed_pdf?url_only=false&audit_page=true', null, true);
}

/** The signer's link from a document (create or GET response), or ''. */
function signwellSigningUrl_(doc) {
  var r = (doc && doc.recipients) || [];
  for (var i = 0; i < r.length; i++) if (r[i] && r[i].embedded_signing_url) return String(r[i].embedded_signing_url);
  return '';
}

/**
 * A webhook event's authenticity: event.hash is HMAC-SHA256 of "type@time", keyed with the hook ID
 * (SignWell's Event Hash Verification). `now` in ms. Returns '' when it passes, or the reason.
 */
function signwellEventCheck_(event, hookId, now) {
  if (!event || typeof event !== 'object') return 'no_event';
  if (!hookId) return 'no_hook';
  var type = String(event.type || '');
  var time = event.time;
  if (!type || time === undefined || time === null || !/^[0-9a-f]{64}$/i.test(String(event.hash || ''))) return 'malformed';
  var expected = hexOf_(Utilities.computeHmacSha256Signature(type + '@' + time, hookId));
  if (!constantTimeEqual_(expected, String(event.hash).toLowerCase())) return 'bad_hash';
  var at = Number(time) * (Number(time) < 1e12 ? 1000 : 1);
  if (!(at > 0) || Math.abs(now - at) > SIGNWELL_EVENT_MAX_AGE_MS) return 'stale';
  return '';
}

function hexOf_(bytes) {
  return bytes
    .map(function (b) {
      var v = (b < 0 ? b + 256 : b).toString(16);
      return v.length === 1 ? '0' + v : v;
    })
    .join('');
}

function constantTimeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
