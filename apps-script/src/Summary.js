/**
 * The booking summary emailed to the guest (ClickUp z8r3fec8mu), and the helpers it needs:
 * - reading a stored request (its notes now live in their own property, see requestOf_);
 * - guarding calendar property sizes (Google keeps 1024 characters of a value and silently drops the
 *   rest, measured on staging 15.12.2026, so an over-long value is refused before it is written);
 * - finding a booking by its number (the `ref` property index);
 * - the read-only hours report the hours change (P2) is gated on.
 * The email goes out through guestEmail_ (GuestMail.js), never inside the script lock, and never
 * undoes the approval or booking that sent it.
 */

var PROPERTY_MAX_CHARS = 1024;
var SUMMARY_PENDING_PREFIX = 'summaryPending:';
var SUMMARY_PENDING_DAYS = 14;
var TERMS_URL = 'https://shorashimstay.com/terms/';

/** The history's words for an email (summary, hold reminder) that was not sent. */
var SUMMARY_REASONS = { quota: 'מכסת הדואר היומית נגמרה', send: 'השליחה נכשלה', invalid: 'כתובת לא תקינה' };

/**
 * The request stored on an event. Its guest notes are a separate property (`notes`) on events made
 * since 16.12.2026, because notes full of quotes or line breaks could push the request's JSON past the
 * property limit; older events still carry them inside the JSON.
 */
function requestOf_(props) {
  var req;
  try {
    req = JSON.parse((props && props.request) || '{}');
  } catch (e) {
    req = {};
  }
  if (!req || typeof req !== 'object') req = {};
  if (props && typeof props.notes === 'string') req.notes = props.notes;
  return req;
}

/** The request's JSON without its notes, and the notes on their own: what an event stores. */
function splitRequest_(req) {
  var copy = {};
  Object.keys(req).forEach(function (k) {
    if (k !== 'notes') copy[k] = req[k];
  });
  return { request: JSON.stringify(copy), notes: String(req.notes || '') };
}

/** Throws when a property value would be cut by Google, naming the key; never writes a cut value. */
function assertPropsFit_(props) {
  Object.keys(props || {}).forEach(function (k) {
    var v = props[k];
    if (v !== null && v !== undefined && String(v).length > PROPERTY_MAX_CHARS) throw new Error('property_too_long:' + k);
  });
}

/** Every extended-property map of an event body, checked. */
function assertEventFits_(body) {
  var ext = (body && body.extendedProperties) || {};
  assertPropsFit_(ext.shared);
  assertPropsFit_(ext.private);
}

/**
 * The booking event with this number in the bookings calendar, or null. New events carry a private
 * `ref` property, which the Calendar API can filter on. Older ones (made before the index) only have it
 * inside the request; with `start`/`end` (the stay's dates) those are found by reading just those
 * nights, a day either side, so a lookup under the script lock stays small.
 */
function findBookingByRef_(ref, start, end) {
  ref = String(ref || '');
  if (!ref) return null;
  var page = calendarCall_(calendarRequest_('bookings', 'get', '', {
    privateExtendedProperty: 'ref=' + ref,
    showDeleted: 'false',
    singleEvents: 'true',
    fields: 'items(id,iCalUID,status,summary,created,start,end,extendedProperties,attendees(email),recurringEventId)',
  }));
  var hit = (page.items || []).filter(function (item) {
    return item.status !== 'cancelled';
  })[0];
  if (hit) return hit;
  // A booking renumbered from its card keeps its old number as `refAlias`.
  if (/^SH-/.test(ref)) {
    var aliased = calendarCall_(calendarRequest_('bookings', 'get', '', { privateExtendedProperty: 'refAlias=' + ref, showDeleted: 'false', singleEvents: 'true', fields: 'items(id,iCalUID,status,summary,created,start,end,extendedProperties,attendees(email),recurringEventId)' }));
    var found = (aliased.items || []).filter(function (item) {
      return item.status !== 'cancelled';
    })[0];
    if (found) return found;
  }
  if (!isRealDate(start) || !isRealDate(end)) return null;
  var lists = listEvents_(['bookings'], localDate_(addDays(start, -1)), localDate_(addDays(end, 1)));
  return (lists.bookings || []).filter(function (item) {
    return requestOf_(eventProps_(item)).ref === ref;
  })[0] || null;
}

/** Whether a booking's stored request is this request's: same stay and the same guest. */
function sameStay_(a, b) {
  return !!a && !!b && a.stayType === b.stayType && a.start === b.start && a.end === b.end &&
    (String(a.phone || '') === String(b.phone || '') || String(a.name || '') === String(b.name || ''));
}

/**
 * The WhatsApp text the owner sends on approving a website request: the facts and a friendly line,
 * nothing from the terms (guest communication stays clean, user decision 15.12.2026).
 */
function approvalText_(req) {
  var what = STAY_TYPES[req.stayType].label + ', ' + stayDatesShort_(req);
  // No price either: prices are discussed with the owner, not stated in messages (user, 15.12.2026).
  return 'שלום ' + req.name + ', ההזמנה שלכם בשורשים אושרה (' + what + '). מחכים לכם!';
}

/** A booking's stored `pricing`, parsed, or null (none, or unreadable). */
function pricingOf_(props) {
  try {
    var p = props && props.pricing ? JSON.parse(props.pricing) : null;
    return p && typeof p === 'object' ? p : null;
  } catch (e) {
    return null;
  }
}

/**
 * Whether these are an approved booking's props: a website booking (approved) or one made in the
 * console; a pending request has neither. An approved booking's price counts as agreed, the site's
 * estimate included (owner decision, 19.12.2026): approving the booking accepts its price.
 */
function approvedBooking_(props) {
  return !!props && (props.source === 'website' || props.source === 'console');
}

/**
 * A booking's stored pricing, agreed when it is an approved website booking with a price. A console
 * booking's pricing already says whether it is agreed (createPricing): a phone booking saved without
 * a price holds the dates, and a list quote an edit later gives it stays unagreed.
 */
function bookingPricingOf_(props) {
  var p = pricingOf_(props);
  if (!p || !props || props.source !== 'website') return p;
  var hasFinal = Object.prototype.hasOwnProperty.call(p, 'addedNights') ? p.final !== null && p.final !== undefined && p.final !== '' : Number(p.final) > 0;
  if (hasFinal) p.agreed = true;
  return p;
}

/**
 * A booking's price and whether it is agreed (shared/rules.js priceAmount): P5's `pricing.final`
 * (0 counts; null is "no price"), else P1's agreed price, else the `estimate`, which is agreed on an
 * approved booking (website or console) and not on a pending request. Every reader of a booking's
 * price goes through it (the list, the card, the cancellation fee and its log line, the summary's
 * opening, the agreement). Never in a guest message.
 * @returns {{ amount: number | null, agreed: boolean }}
 */
function priceOf_(req, props) {
  return priceAmount(bookingPricingOf_(props), Number(req && req.estimate) || 0, approvedBooking_(props));
}

/** The agreed total stored on a booking, or 0 (the console page from before P5 reads it as `agreedPrice`). */
function agreedOf_(props) {
  var p = priceAmount(bookingPricingOf_(props), 0, false);
  return p.agreed && p.amount > 0 ? p.amount : 0;
}

/** The WhatsApp text for a declined request. */
function declineText_(req) {
  return 'שלום ' + req.name + ', תודה על הפנייה לשורשים. לצערנו התאריכים שביקשת אינם פנויים. נשמח לעזור למצוא מועד אחר.';
}

/** A recent decision's WhatsApp link, rebuilt from what recordDecision_ keeps. */
function decisionWhatsapp_(d) {
  if (!d || !d.phone || !STAY_TYPES[d.stayType]) return '';
  try {
    return waLink_(d.phone, d.result === 'approved' ? approvalText_(d) : declineText_(d));
  } catch (e) {
    // One odd entry must never break the console overview or the sheet mirror.
    return '';
  }
}


/**
 * Whether a booking's price is agreed: set on approval, or a booking made in the console (whose
 * amount is what was agreed). It decides the email's opening line; the price itself is never sent.
 */
function agreedBooking_(req, props) {
  // By the stored flag, as before the owner's rule (19.12.2026) that an approved booking's price is
  // agreed: a website booking with only its estimate opens with "אושרה"; one whose price was set on
  // approval or by an edit, with "שמחים לאשר". Both confirm the booking; neither states a price.
  return priceAmount(pricingOf_(props), Number(req && req.estimate) || 0, !!(props && props.source === 'console')).agreed;
}

/**
 * The summary's subject, lines and rows for a stored booking. `range`: the event's dates, which the
 * stay lines are read from (requestAtEvent), extra nights included.
 */
function summaryContent_(req, props, range) {
  var rows = [['מספר הזמנה', String(req.ref || '')]];
  stayLines_(req, range).forEach(function (line) {
    var at = line.indexOf(': ');
    if (at > 0) rows.push([line.slice(0, at), line.slice(at + 2)]);
    else rows.push(['', line]);
  });
  // The guest's own notes, as the booking's description shows them (never the internal note).
  if (req.notes) rows.push(['הערות שלכם', String(req.notes)]);
  // The price decides the opening line only; it is not stated in the email (user decision, 15.12.2026).
  var agreed = agreedBooking_(req, props);
  rows.push(['כתובת', ADDRESS]);
  rows.push(['טלפון ו-WhatsApp', CONTACT_PHONE]);
  rows.push(['תנאי ההזמנה', TERMS_URL]);
  var phoneHold = !agreed && props && props.source === 'console';
  return {
    subject: 'פרטי ההזמנה שלכם בשורשים · מספר ' + req.ref,
    // guestEmail_ puts the lines first and the table after them, so everything said in prose comes first.
    lines: [
      'שלום ' + req.name + ',',
      agreed
        ? 'שמחים לאשר את ההזמנה שלכם בשורשים. הפרטים מופיעים למטה.'
        : phoneHold
        ? 'שמרנו עבורכם את התאריכים בשורשים. הפרטים מופיעים למטה.'
        : 'ההזמנה שלכם בשורשים אושרה. הפרטים מופיעים למטה.',
      'לשינויים או לשאלות אפשר להשיב למייל הזה או לכתוב לנו ב-WhatsApp למספר ' + CONTACT_PHONE + '. מחכים לכם!',
    ],
    rows: rows,
  };
}

/**
 * Emails the summary of a booking event to its guest. Never throws. Marks the booking "summary
 * pending" (a Script Property) before sending and clears it after, so if the execution dies mid-way
 * the console shows the summary was not sent. Logged without personal data.
 * @returns {{ ok: boolean, emailed: boolean, error?: string }}
 */
function sendBookingSummary_(item, actor) {
  try {
    return sendBookingSummaryOnce_(item, actor);
  } catch (err) {
    // Never throws: the approval or booking that called it is already saved.
    console.error('booking summary failed', err);
    return { ok: false, emailed: false, error: 'send' };
  }
}

function sendBookingSummaryOnce_(item, actor) {
  var props = eventProps_(item || {});
  var req = requestOf_(props);
  if (!req.ref || !STAY_TYPES[req.stayType]) return { ok: false, emailed: false, error: 'not_a_booking' };
  // The owner may have moved, stretched or shortened the event in Google Calendar since it was
  // booked, and the console adds nights after a package (P5). The summary is read from the event as
  // it is now (requestAtEvent, in stayLines_), except for the shapes that can't be expressed that way:
  // a bride package stretched before its own range, or down to one night (its hours would be
  // guesswork); those are fixed in the console or in Google Calendar first.
  var range = null;
  if (item && item.start && item.start.date && item.end && item.end.date) {
    range = itemRange_(item);
    if (STAY_TYPES[req.stayType].wedding) {
      var own = stayRange(req.stayType, effectiveWedding(req, range), '');
      if (own.start !== range.start || range.end < own.end) return { ok: false, emailed: false, error: 'dates_changed' };
    }
  }
  if (!req.email) return { ok: false, emailed: false, error: 'no_email' };
  var store = PropertiesService.getScriptProperties();
  var marker = SUMMARY_PENDING_PREFIX + req.ref;
  try {
    store.setProperty(marker, new Date().toISOString());
  } catch (e) {
    console.error('summary marker not set', e);
  }
  // A consumer Gmail account sends to about 100 recipients a day; when they are used up, say so
  // rather than fail with a generic error (staging met this on 15.12.2026).
  // Over the quota Google reports a negative number (-1 measured on staging, 15.12.2026).
  // Staging records its emails instead of sending them (Mail.js), so it needs no quota.
  var left = null;
  if (!mailCaptured_()) {
    try {
      left = MailApp.getRemainingDailyQuota();
    } catch (quotaErr) {
      left = null;
    }
  }
  if (typeof left === 'number' && left <= 0) {
    try {
      store.deleteProperty(marker);
    } catch (e) {
      console.error('summary marker not cleared', e);
    }
    logEvent_('summary.failed', { ref: req.ref, emailed: false, error: 'quota' }, actor || 'console');
    historyAdd_(String(props.ref || req.ref), item.iCalUID || '', 'סיכום הזמנה לא נשלח', 'סיבה', '', SUMMARY_REASONS.quota);
    return { ok: false, emailed: false, error: 'quota' };
  }
  var content = summaryContent_(req, props, range);
  // Hebrew only for now: the stay lines are Hebrew, and the form doesn't send lang 'en' yet.
  var sent = guestEmail_(req.email, 'he', content.subject, content.lines, { rows: content.rows });
  try {
    store.deleteProperty(marker);
  } catch (e) {
    console.error('summary marker not cleared', e);
  }
  logEvent_(sent.ok ? 'summary.sent' : 'summary.failed', { ref: req.ref, emailed: !!sent.ok, error: sent.error || '' }, actor || 'console');
  // No address in the history (user decision, 15.12.2026): that it went out, or why not.
  historyAdd_(String(props.ref || req.ref), item.iCalUID || '', sent.ok ? 'סיכום הזמנה נשלח' : 'סיכום הזמנה לא נשלח', sent.ok ? '' : 'סיבה', '', sent.ok ? '' : SUMMARY_REASONS[sent.error] || SUMMARY_REASONS.send);
  return sent.ok ? { ok: true, emailed: true } : { ok: false, emailed: false, error: sent.error };
}

/** The refs whose summary was started and never finished (an execution that died mid-send). */
function pendingSummaries_() {
  var store = PropertiesService.getScriptProperties();
  var all = store.getProperties();
  var out = {};
  var stale = Date.now() - SUMMARY_PENDING_DAYS * 86400000;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(SUMMARY_PENDING_PREFIX) !== 0) return;
    // An old marker (a booking long past, or cancelled) is dropped rather than kept forever.
    if (!(Date.parse(all[k]) >= stale)) {
      try {
        store.deleteProperty(k);
      } catch (e) {
        console.error('old summary marker not removed', e);
      }
      return;
    }
    // Younger than two minutes: a send still running, not a failed one.
    if (Date.now() - Date.parse(all[k]) < 120000) return;
    out[k.slice(SUMMARY_PENDING_PREFIX.length)] = all[k];
  });
  return out;
}

/** The props, checked against the property limit (throws rather than letting Google cut a value). */
function fittedProps_(props) {
  assertPropsFit_(props);
  return props;
}

// Staging only: one approval fails right after creating the booking, before deleting the request, so
// the suite can check that the retry finishes the approval (tests/e2e). Armed by the signed
// testFailRequestDelete hook; never set in production (CONFIG.testHooks is false there).
var TEST_FAIL_REQUEST_DELETE_KEY = 'testFailRequestDelete';
function testFailRequestDeleteOnce_() {
  if (CONFIG.testHooks !== true) return;
  var store = PropertiesService.getScriptProperties();
  var armed = Number(store.getProperty(TEST_FAIL_REQUEST_DELETE_KEY));
  // Armed for 10 minutes only, so a flag nobody used can't fail a later approval.
  if (!(armed > 0) || Date.now() - armed > 600000) return;
  store.deleteProperty(TEST_FAIL_REQUEST_DELETE_KEY);
  throw new Error('test: request delete failed');
}
