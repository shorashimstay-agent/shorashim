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
var PRIVACY_URL = 'https://shorashimstay.com/privacy/';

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
 * The WhatsApp text the owner sends on approving a website request (the confirmation the terms speak
 * of): the package and dates, and either the agreed total with the terms, or the site's estimate and
 * that the booking is set once price and cancellation terms are agreed.
 */
function approvalText_(req, agreedPrice) {
  var what = STAY_TYPES[req.stayType].label + ', ' + stayDatesShort_(req);
  if (Number(agreedPrice) > 0) {
    return 'שלום ' + req.name + ', כפי שסיכמנו, ההזמנה שלכם בשורשים נקבעה (' + what + '), במחיר כולל של ' + shekels_(agreedPrice) + '. ' + cancelShort_() +
      ' התנאים המלאים: ' + TERMS_URL + ' · נשמח לאישור קצר בהודעה חוזרת; אם משהו לא מדויק, כתבו לנו. מחכים לכם!';
  }
  var estimate = Number(req.estimate) || 0;
  return 'שלום ' + req.name + ', אישרנו את בקשת ההזמנה שלכם בשורשים (' + what + '). ' +
    (estimate > 0 ? 'הערכת המחיר לפי האתר: ' + shekels_(estimate) + '. ' : 'המחיר ייקבע איתכם. ') +
    'ההזמנה תיקבע סופית כשנסכם על המחיר ותנאי הביטול; עד אז כל צד רשאי לוותר ללא חיוב. התנאים: ' + TERMS_URL;
}

/** The agreed total stored on a booking, or 0. */
function agreedOf_(props) {
  try {
    var p = props && props.pricing ? JSON.parse(props.pricing) : null;
    return p && p.agreed && Number(p.final) > 0 ? Number(p.final) : 0;
  } catch (e) {
    return 0;
  }
}

/** The cancellation terms in short, for the confirmations (the full terms: TERMS_URL). */
function cancelShort_() {
  return 'תנאי ביטול: ביטול לפחות ' + CANCEL_FREE_DAYS + ' ימים לפני תחילת האירוח ללא חיוב; כשנותרו לפחות ' + CANCEL_HALF_DAYS +
    ' ופחות מ־' + CANCEL_FREE_DAYS + ' ימים: 50% מהמחיר; פחות מ־' + CANCEL_HALF_DAYS + ' ימים או אי־הגעה: 100%. לפי חוק הגנת הצרכן, ביטול תוך 14 ימים מאישור ההזמנה, כשנותרו לפחות 7 ימים שאינם ימי מנוחה עד ההגעה, כרוך בדמי ביטול של 5% מהמחיר או 100 ₪, הנמוך מביניהם. זכויות ביטול לפי הדין גוברות.';
}

/** The WhatsApp text for a declined request. */
function declineText_(req) {
  return 'שלום ' + req.name + ', תודה על הפנייה לשורשים. לצערנו התאריכים שביקשת אינם פנויים. נשמח לעזור למצוא מועד אחר.';
}

/** A recent decision's WhatsApp link, rebuilt from what recordDecision_ keeps. */
function decisionWhatsapp_(d) {
  if (!d || !d.phone || !STAY_TYPES[d.stayType]) return '';
  return waLink_(d.phone, d.result === 'approved' ? approvalText_(d, d.agreed) : declineText_(d));
}

/** ₪1,234 */
function shekels_(n) {
  return '₪' + Number(n).toLocaleString('en-US');
}

/**
 * The price line of a summary. An agreed price (set on approval, or a booking made in the console,
 * whose amount is what was agreed) is the total; a website estimate is labelled as one; no price at
 * all (0 or missing) says it will be agreed.
 */
function summaryPriceRow_(req, props) {
  var pricing = null;
  try {
    pricing = props && props.pricing ? JSON.parse(props.pricing) : null;
  } catch (e) {
    pricing = null;
  }
  if (pricing && pricing.agreed && Number(pricing.final) > 0) return ['מחיר כולל', shekels_(pricing.final)];
  var estimate = Number(req.estimate) || 0;
  if (props && props.source === 'console' && estimate > 0) return ['מחיר כולל', shekels_(estimate)];
  if (estimate > 0) return ['מחיר', 'הערכת מחיר לפי האתר: ' + shekels_(estimate) + '. המחיר הסופי ייקבע איתכם.'];
  return ['מחיר', 'המחיר ייקבע איתכם'];
}

/** The summary's subject, lines and rows for a stored booking. */
function summaryContent_(req, props) {
  var rows = [['מספר הזמנה', String(req.ref || '')]];
  stayLines_(req).forEach(function (line) {
    var at = line.indexOf(': ');
    if (at > 0) rows.push([line.slice(0, at), line.slice(at + 2)]);
    else rows.push(['', line]);
  });
  var priceRow = summaryPriceRow_(req, props);
  var agreedRow = priceRow[0] === 'מחיר כולל';
  rows.push(priceRow);
  rows.push(['כתובת', ADDRESS]);
  rows.push(['טלפון ו-WhatsApp', CONTACT_PHONE]);
  rows.push([agreedRow ? 'תנאי ביטול' : 'תנאי ביטול (משיסוכמו המחיר והתנאים)', cancelShort_().replace(/^תנאי ביטול: /, '')]);
  rows.push(['תנאי ההזמנה והביטול', TERMS_URL]);
  rows.push(['מדיניות הפרטיות', PRIVACY_URL]);
  // "We're happy to confirm" only with an agreed price; otherwise the email says the booking is approved
  // on our side and is set by what is agreed with the guest (the terms: confirmed by both sides).
  var agreed = summaryPriceRow_(req, props)[0] === 'מחיר כולל';
  var phoneHold = !agreed && props && props.source === 'console';
  return {
    subject: 'פרטי ההזמנה שלכם בשורשים · מספר ' + req.ref,
    // guestEmail_ puts the lines first and the table after them, so everything said in prose comes first.
    lines: [
      'שלום ' + req.name + ',',
      agreed
        ? 'שמחים לאשר את ההזמנה שלכם בשורשים, כפי שסיכמנו איתכם. הפרטים מופיעים למטה.'
        : phoneHold
        ? 'שמרנו עבורכם את התאריכים בשורשים. הפרטים מופיעים למטה; ההזמנה תיקבע סופית כשנסכם על המחיר ותנאי הביטול, בדרך כלל ב-WhatsApp. עד אז כל צד רשאי לוותר ללא חיוב.'
        : 'ההזמנה שלכם בשורשים אושרה מצדנו. הפרטים מופיעים למטה; ההזמנה נקבעת סופית לפי מה שנסכם איתכם (כולל המחיר ותנאי הביטול), בדרך כלל ב-WhatsApp. עד אז כל צד רשאי לוותר ללא חיוב.',
      agreed ? 'אם משהו בסיכום שונה ממה שסיכמנו איתכם, קובע מה שסוכם. כתבו לנו ונתקן.' : 'אם משהו בסיכום שונה ממה שנסכם איתכם, קובע מה שסוכם. כתבו לנו ונתקן.',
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
  // The owner may have moved the event in Google Calendar since it was booked. A couple stay or a
  // wedding night is summarised with the event's dates as they are now; a bride package whose event no
  // longer matches its wedding date is not summarised (its hours would be guesswork) until it is edited.
  if (item && item.start && item.start.date && item.end && item.end.date) {
    var range = itemRange_(item);
    if (!STAY_TYPES[req.stayType].wedding || req.stayType === 'wedding_night') {
      req.checkIn = range.start;
      req.checkOut = range.end;
    } else {
      var own = stayRange(req.stayType, req.checkIn, req.checkOut);
      if (own.start !== range.start || own.end !== range.end) return { ok: false, emailed: false, error: 'dates_changed' };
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
  var left = null;
  try {
    left = MailApp.getRemainingDailyQuota();
  } catch (quotaErr) {
    left = null;
  }
  if (typeof left === 'number' && left <= 0) {
    try {
      store.deleteProperty(marker);
    } catch (e) {
      console.error('summary marker not cleared', e);
    }
    logEvent_('summary.failed', { ref: req.ref, emailed: false, error: 'quota' }, actor || 'console');
    return { ok: false, emailed: false, error: 'quota' };
  }
  var content = summaryContent_(req, props);
  // Hebrew only for now: the stay lines are Hebrew, and the form doesn't send lang 'en' yet.
  var sent = guestEmail_(req.email, 'he', content.subject, content.lines, { rows: content.rows });
  try {
    store.deleteProperty(marker);
  } catch (e) {
    console.error('summary marker not cleared', e);
  }
  logEvent_(sent.ok ? 'summary.sent' : 'summary.failed', { ref: req.ref, emailed: !!sent.ok, error: sent.error || '' }, actor || 'console');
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

// ---------------------------------------------------------------------------------------------
// Hours report (read-only). The owner's new hours rules (ClickUp z8r3feb5cv, 15.12.2026) take effect
// in a later release; this report shows, before that release, which future bookings and requests
// would change and whether any would clash. NEW_HOURS_ is a copy of the new rules kept here on
// purpose, so the report can compare the live rules with them.

var NEW_HOURS_ = {
  prepStart: '08:00',
  prepEnd: '16:00',
  nightBeforeIn: '15:00',
  combinedIn: '15:00',
  weddingNightOut: '13:00',
  fridayIn: '15:00',
  fridayNoNightOut: '11:00',
};

/** The span a stay type would hold under the new rules, keyed by the wedding date. */
function newStaySpan_(stayType, checkIn, checkOut) {
  var h = NEW_HOURS_;
  var type = STAY_TYPES[stayType];
  if (type && type.wedding && stayType !== 'wedding_night') {
    var friday = new Date(toDayNumber(checkIn) * 86400000).getUTCDay() === 5;
    var withNight = stayType === 'bride_day_wedding_night' || stayType === 'bride_combined';
    if (friday) {
      return withNight
        ? { start: addDays(checkIn, -1) + 'T' + h.fridayIn, end: addDays(checkIn, 1) + 'T' + h.weddingNightOut }
        : { start: addDays(checkIn, -1) + 'T' + h.fridayIn, end: checkIn + 'T' + h.fridayNoNightOut };
    }
    if (stayType === 'bride_day') return { start: checkIn + 'T' + h.prepStart, end: checkIn + 'T' + h.prepEnd };
    if (stayType === 'bride_night_day') return { start: addDays(checkIn, -1) + 'T' + h.nightBeforeIn, end: checkIn + 'T' + h.prepEnd };
    if (stayType === 'bride_day_wedding_night') return { start: checkIn + 'T' + h.prepStart, end: addDays(checkIn, 1) + 'T' + h.weddingNightOut };
    return { start: addDays(checkIn, -1) + 'T' + h.combinedIn, end: addDays(checkIn, 1) + 'T' + h.weddingNightOut };
  }
  return staySpan(stayType, checkIn, checkOut);
}

/**
 * Future bookings and requests: each one's span now and under the new rules, the ones that change,
 * and every pair that would overlap under the new rules. No personal data beyond the ref and type.
 */
function hoursReport_() {
  var today = today_();
  var lists = listEvents_(['bookings', 'requests', 'channels'], localDate_(today), localDate_(addDays(today, 800)));
  var rows = [];
  ['bookings', 'requests', 'channels'].forEach(function (key) {
    (lists[key] || []).forEach(function (item) {
      var props = eventProps_(item);
      if (key === 'requests' && (props.status === 'expired' || !isHoldActive(props.createdAt, Date.now()))) return;
      if (key === 'bookings' && !bookingIsLive_(item, Date.now())) return;
      var range = itemRange_(item);
      var now = itemSpanEvent_(item);
      var req = requestOf_(props);
      var next = now;
      var type = STAY_TYPES[req.stayType];
      // A couple stay or a wedding night by the event's dates as they are now (the owner may have moved
      // it); a bride package by its wedding date while its event still covers it.
      if (type && (!type.wedding || req.stayType === 'wedding_night')) next = spanEvent(newStaySpan_(req.stayType, range.start, range.end));
      else if (type && range.nights <= 2 && range.start < req.checkIn && req.checkIn < range.end) next = spanEvent(newStaySpan_(req.stayType, req.checkIn, req.checkOut));
      rows.push({
        calendar: key,
        ref: req.ref || '',
        kind: props.kind || (props.source === 'website' ? 'website' : ''),
        stayType: req.stayType || '',
        weddingDate: STAY_TYPES[req.stayType] && STAY_TYPES[req.stayType].wedding ? req.checkIn : '',
        friday: !!(STAY_TYPES[req.stayType] && STAY_TYPES[req.stayType].wedding && new Date(toDayNumber(req.checkIn) * 86400000).getUTCDay() === 5),
        now: { start: now.start, end: now.end },
        next: { start: next.start, end: next.end },
        changes: now.start !== next.start || now.end !== next.end,
      });
    });
  });
  // clashes: pairs the new hours would make overlap; overlapping: pairs that overlap already today
  // (a note over a booking, channel events), listed apart so they don't read as caused by the change.
  var clashes = [];
  var overlapping = [];
  var meets = function (a, b) {
    return a.start < b.end && b.start < a.end;
  };
  for (var i = 0; i < rows.length; i++) {
    for (var j = i + 1; j < rows.length; j++) {
      var pair = [rows[i].ref || rows[i].calendar, rows[j].ref || rows[j].calendar];
      if (meets(rows[i].now, rows[j].now)) overlapping.push(pair);
      else if (meets(rows[i].next, rows[j].next)) clashes.push(pair);
    }
  }
  return { ok: true, today: today, rows: rows, changed: rows.filter(function (r) { return r.changes; }), clashes: clashes, overlapping: overlapping };
}

/**
 * Staging only: the suite's requests (names starting "E2E-") send the owner no notification unless
 * the name says "דואר", which only the scenarios that check that email use. The staging account sends
 * about 100 emails a day, and a full run would otherwise spend ~25 of them on unread notifications.
 */
function quietTestRequest_(req) {
  return CONFIG.testHooks === true && /^E2E-/.test(String(req.name || '')) && String(req.name).indexOf('דואר') < 0;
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
