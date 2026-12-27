/**
 * Shorashim booking web app. Google Calendar is the single record:
 * - bookings: confirmed stays and manual blocks (anything here blocks its nights), including the
 *   closings made in the owner console; a console hold stops blocking when it runs out
 * - requests: website requests, holding their nights for HOLD_HOURS
 * - channels: bookings imported from OTAs
 * Two spreadsheets mirror the calendars. The admin sheet is private: tabs בקשות / הזמנות / ערוצים
 * with all details and approve/decline, rebuilt from the calendars, and ביטולים, a log of cancelled
 * bookings that is only ever appended to (a cancelled booking's event is deleted, so the log is
 * its only record). The availability sheet is a separate file, viewable by
 * anyone with the link, holding blocked dates only; the website reads it because it answers fast.
 * Keeping them apart means guest details can never be exposed through the public file.
 * CONFIG comes from Config.js, which deploy.py generates and which is never committed.
 */

var TZ = 'Asia/Jerusalem';
var AVAILABILITY_CACHE_KEY = 'availability:v3';
var PRICES_TAB = 'מחירים';
var PRICES_LAST_GOOD_KEY = 'pricesLastGood';
var PRICES_OVERRIDE_KEY = 'pricesOverride';
var ADDRESS = 'משק פויזנר, המייסדים 71, זכרון יעקב';
var CONTACT_PHONE = '051-500-6613';
// The owner console. The owner email's button opens it on the request, not the web app's decision
// page: on Android the Drive app claims script.google.com links and fails to open them. Staging
// emails link here too; the suite opens the console against staging itself.
var CONSOLE_URL = 'https://shorashimstay.com/admin/';

function doGet(e) {
  timingStart_();
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'availability') return json_(getAvailability_());
    if (p.action === 'check') return json_(checkDates_(p.start, p.end, p.stayType ? { stayType: p.stayType, checkIn: p.checkIn, checkOut: p.checkOut } : null));
    // The signed decision page. Owner emails sent before they linked to the console still open it.
    if (p.action === 'decide') return decisionPage_(p.id, p.sig);
    if (p.action === 'diag' && validSig_('diag:' + p.t, p.sig) && Math.abs(Date.now() - Number(p.t)) < 300000) return json_(diagnose_(p.pv));
    return json_({ ok: true, service: 'shorashim-booking' });
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    logEvent_('error', { where: 'doGet', action: p.action, message: logMessage_(err) });
    return json_({ ok: false, error: 'server_error' });
  }
}

function doPost(e) {
  timingStart_();
  // SignWell's webhook (Agreement.js): its body has no `action`, so it is routed by the URL.
  if (e && e.parameter && e.parameter.action === 'signwell') {
    try {
      return json_(signwellWebhook_(e));
    } catch (err) {
      console.error(err && err.stack ? err.stack : err);
      logEvent_('error', { where: 'signwellWebhook', message: logMessage_(err) });
      return json_({ ok: false });
    }
  }
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'bad_request' });
  }
  try {
    if (body.action === 'request') return json_(createRequest_(body));
    if (body.action === 'approve' || body.action === 'decline') return json_(decide(body.action, body.id, body.sig));
    if (body.action === 'pruneDecisions' && validSig_('prune:' + body.t, body.sig) && Math.abs(Date.now() - Number(body.t)) < 300000) {
      return json_(pruneDecisions_(body.refs));
    }
    if (body.action === 'testFireSheetEdit' && validTestSig_(body)) {
      return json_(testFireSheetEdit_(body.row, body.expectId, body.requestId));
    }
    // Staging only: rebuilds the snapshot and the admin sheet now, instead of waiting for the trigger.
    if (body.action === 'testRefreshMirrors' && validTestSig_(body)) {
      return json_(testRefreshMirrors_());
    }
    // Staging only: the trigger runs' lock times, mirror rebuilds and reCAPTCHA scores (Timing.js).
    if (body.action === 'testTimings' && validTestSig_(body)) {
      return json_({ ok: true, records: timingRingRead_() });
    }
    // Signed price actions (Prices.js): publishPrices, applyPriceChanges, restoreStructure,
    // setPricesFlag, and the staging test hooks.
    var priced = pricesSignedAction_(body);
    if (priced) return json_(priced);
    if (body.action === 'console') return json_(consoleRequest_(body));
    // The WhatsApp bot's status report, signed with its own secret (BotStatus.js).
    if (body.action === 'botStatus') return json_(receiveBotStatus_(body));
    // The bot's signed bridge: hold reminders (Reminders.js).
    if (body.action === 'bot') return json_(receiveBotBridge_(body));
    if (body.action === 'testFireHoldReminder' && validTestSig_(body)) {
      return json_(testFireHoldReminder_(String(body.ref || '')));
    }
    // Staging only: the emails recorded instead of sent (Mail.js), by a ref or the run's tag.
    if (body.action === 'testMailbox' && validTestSig_(body)) {
      return json_({ ok: true, mails: mailboxSearch_(String(body.q || '')) });
    }
    // Staging only: what each Calendar write of one event asked Google to send (Mail.js).
    if (body.action === 'testCalendarWrites' && validTestSig_(body)) {
      return json_({ ok: true, writes: calendarWritesFor_(String(body.id || '')) });
    }
    if (body.action === 'testFailRequestDelete' && validTestSig_(body)) {
      PropertiesService.getScriptProperties().setProperty(TEST_FAIL_REQUEST_DELETE_KEY, String(Date.now()));
      return json_({ ok: true });
    }
    if (body.action === 'testResetConsoleLock' && validTestSig_(body)) {
      CacheService.getScriptCache().remove(CONSOLE_FAILS_KEY);
      return json_({ ok: true, reset: true });
    }
    if (body.action === 'testHistory' && validTestSig_(body)) {
      return json_(testHistory_(String(body.op || '')));
    }
    if (body.action === 'testPruneHistory' && validTestSig_(body)) {
      return json_(testPruneHistory_(body.keys || [], body.tag));
    }
    if (body.action === 'testPrunePayments' && validTestSig_(body)) {
      return json_(testPrunePayments_(body.keys || [], body.tag));
    }
    if (body.action === 'testPruneCancellations' && validTestSig_(body)) {
      return json_(testPruneCancellations_(body.tag));
    }
    if (body.action === 'testSetPrices' && validTestSig_(body)) {
      return json_(testSetPrices_(body.file));
    }
    // Staging only: the bride agreement's test hooks (Agreement.js).
    if (body.action === 'testAgreement' && validTestSig_(body)) {
      return json_(testAgreement_(body));
    }
    if (body.action === 'testEventLog' && validTestSig_(body)) {
      return json_(testEventLog_(body.op, body.count));
    }
    // Staging only: the ground-truth check, run now (GtCheck.js); reset clears its state first.
    if (body.action === 'testGtCheck' && validTestSig_(body)) {
      return json_(testGtCheck_(body));
    }
    return json_({ ok: false, error: 'bad_request' });
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    logEvent_('error', { where: 'doPost', action: body && body.action, message: logMessage_(err) });
    return json_({ ok: false, error: 'server_error' });
  }
}

/**
 * Timings of the slow parts, for troubleshooting. Needs a fresh signed timestamp. `pricesVersion`
 * (the ?pv= parameter) is the version the caller expects, as a request's would be.
 */
function diagnose_(pricesVersion) {
  var out = {};
  out.pricesVersion = currentPrices_(String(pricesVersion || '')).version;
  // Staging's test hooks: on, every email is recorded instead of sent (Mail.js). Production must say false.
  out.testHooks = CONFIG.testHooks === true;
  // Emails left today (MailApp): a consumer account sends to about 100 recipients a day.
  try {
    out.mailQuota = MailApp.getRemainingDailyQuota();
  } catch (quotaErr) {
    out.mailQuota = null;
  }
  var t = Date.now();
  var lock = scriptLock_('diagnose');
  lock.waitLock(30000);
  out.lockWaitMs = Date.now() - t;
  try {
    t = Date.now();
    invalidateAvailability_();
    getAvailability_();
    out.availabilityMs = Date.now() - t;
    t = Date.now();
    refreshAvailabilitySnapshot_();
    out.snapshotWriteMs = Date.now() - t;
    t = Date.now();
    syncAdminSheet_();
    out.adminSheetSyncMs = Date.now() - t;
  } catch (err) {
    out.error = String(err);
  } finally {
    lock.releaseLock();
  }
  out.eventLog = eventLogStatus_();
  out.exports = exportStatus_();
  out.triggers = ScriptApp.getProjectTriggers().map(function (tr) {
    return tr.getHandlerFunction() + ':' + tr.getEventType();
  });
  return out;
}

/** A JSON answer. On staging only, a copy of it carries the call's timings as `_t` (Timing.js). */
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(timingAttach_(obj))).setMimeType(ContentService.MimeType.JSON);
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function fmt_(date, pattern) {
  return Utilities.formatDate(date, TZ, pattern);
}

/** Midnight of a 'YYYY-MM-DD' date in the script time zone (Asia/Jerusalem, set in the manifest). */
function localDate_(dateStr) {
  var parts = dateStr.split('-').map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function heDate_(dateStr) {
  return dateStr.split('-').reverse().join('.');
}

function esc_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function calendar_(key) {
  return CalendarApp.getCalendarById(CONFIG.calendars[key]);
}

function invalidateAvailability_() {
  var cache = CacheService.getScriptCache();
  cache.removeAll([AVAILABILITY_CACHE_KEY, CHECK_CACHE_KEY]);
  // A check that started reading before this change must not store what it read (liveBlocked_).
  cache.put(CHECK_GENERATION_KEY, String(Date.now()) + Math.random(), 21600);
}

// The prices: Prices.js (currentPrices_, priceRun_ and the signed price actions).

// ---------------------------------------------------------------------------
// Calendar REST API. CalendarApp needs a round trip per event and per tag; the REST API creates an
// event together with its private properties in one call, and UrlFetchApp.fetchAll lists several
// calendars in parallel. CalendarApp's tags are the event's *shared* extended properties, and an
// event's iCalUID is what CalendarApp's getId() returns, so both APIs see the same events.

var CALENDAR_EVENTS_FIELDS = 'items(id,iCalUID,summary,created,start,end,extendedProperties,attendees(email),recurringEventId),nextPageToken';

/** The calendar a key names: bookings, requests or channels, or an outgoing one as 'export:checkin' (ChannelExport.js). */
function calendarId_(key) {
  return key.indexOf('export:') === 0 ? CONFIG.exports[key.slice(7)] : CONFIG.calendars[key];
}

function calendarRequest_(key, method, path, query, payload) {
  var url = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendarId_(key)) + '/events' + (path || '');
  var params = Object.keys(query || {}).map(function (name) {
    return encodeURIComponent(name) + '=' + encodeURIComponent(query[name]);
  });
  var request = {
    url: params.length ? url + '?' + params.join('&') : url,
    method: method,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  };
  if (payload) {
    request.contentType = 'application/json';
    request.payload = JSON.stringify(payload);
  }
  return request;
}

function calendarResponse_(res) {
  var code = res.getResponseCode();
  if (code === 204) return {};
  if (code >= 300) throw new Error('Calendar API ' + code + ': ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText());
}

function calendarCall_(request) {
  var params = {};
  Object.keys(request).forEach(function (name) {
    if (name !== 'url') params[name] = request[name];
  });
  // Staging only (Mail.js): the sendUpdates our code asked for is recorded, and Calendar notifies nobody.
  var asked = calendarNotifyAsked_(request.url);
  var url = asked ? request.url.replace(/([?&]sendUpdates=)[^&]*/, '$1none') : request.url;
  var out = calendarResponse_(UrlFetchApp.fetch(url, params));
  if (asked) calendarWriteRecord_(request, asked, out);
  return out;
}

/** Events per calendar key between two Dates, with the calendars fetched in parallel. */
function listEvents_(keys, from, to) {
  var query = { timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', maxResults: '2500', fields: CALENDAR_EVENTS_FIELDS };
  var responses = UrlFetchApp.fetchAll(
    keys.map(function (key) {
      return calendarRequest_(key, 'get', '', query);
    })
  );
  var out = {};
  keys.forEach(function (key, i) {
    var page = calendarResponse_(responses[i]);
    var items = page.items || [];
    while (page.nextPageToken) {
      page = calendarCall_(calendarRequest_(key, 'get', '', Object.assign({}, query, { pageToken: page.nextPageToken })));
      items = items.concat(page.items || []);
    }
    out[key] = items;
  });
  return out;
}

/** The event's tags: shared extended properties, which is where CalendarApp.setTag stores them. */
function eventProps_(item) {
  var ext = item.extendedProperties || {};
  var out = {};
  [ext.private || {}, ext.shared || {}].forEach(function (props) {
    Object.keys(props).forEach(function (name) {
      out[name] = props[name];
    });
  });
  return out;
}

/** All-day events carry dates (end exclusive); timed events are converted to local date-times. */
function itemRuleEvent_(item) {
  if (item.start.date) return { allDay: true, start: item.start.date, end: item.end.date };
  return {
    allDay: false,
    start: fmt_(new Date(item.start.dateTime), "yyyy-MM-dd'T'HH:mm"),
    end: fmt_(new Date(item.end.dateTime), "yyyy-MM-dd'T'HH:mm"),
  };
}

/**
 * What an item occupies, for availability: a stored stay (a request, a website or phone booking) by
 * its footprint (storedFootprint: its guest span and closed zones), so a bride package holds its
 * hours rather than whole nights; anything else (closings, holds, channel and manual events) as
 * itemRuleEvent_, a raw event that gets cleaning after it when read (eventFootprint).
 */
function itemSpanEvent_(item) {
  var props = eventProps_(item);
  if (props.request) {
    try {
      var req = requestOf_(props);
      if (req && STAY_TYPES[req.stayType]) {
        var range = itemRange_(item);
        // From the event's dates as they are now: the owner may have moved it in Google Calendar.
        return footprintEvent(storedFootprint(req, range.start, range.end));
      }
    } catch (ignored) {}
  }
  return itemRuleEvent_(item);
}

/**
 * Arrival and departure for the admin sheet: a stored stay's own hours (its span), so a bride
 * package shows when the guest comes, not the night before it keeps free; other items their dates.
 */
function whenCells_(item) {
  var ev = itemSpanEvent_(item);
  if (ev.allDay) return [text_(heDate_(ev.start)), text_(heDate_(ev.end))];
  return spanCells_(ev);
}

/** A span as the admin sheet's arrival and departure cells. */
function spanCells_(span) {
  return [text_(heDate_(span.start.slice(0, 10)) + ' ' + span.start.slice(11)), text_(heDate_(span.end.slice(0, 10)) + ' ' + span.end.slice(11))];
}

/** A recorded decision's stay span: decisions keep the stay type and the event's dates only. */
function decisionSpan_(d) {
  var type = STAY_TYPES[d.stayType];
  if (!type) return null;
  return storedSpan({ stayType: d.stayType, checkIn: type.wedding ? addDays(d.end, -1) : d.start, checkOut: d.end }, d.start, d.end);
}

/** A stored stay's own span ({ start, end } local times) for the console; null for anything else. */
function stayOf_(item) {
  var ev = itemSpanEvent_(item);
  return ev.allDay ? null : { start: ev.start, end: ev.end };
}

/**
 * The nights a stored stay's guest stays (stayNights): a bride package's own plus the nights derived
 * from its event (extra nights after it, P5), a couple stay's the event's (which the owner may have
 * stretched); the event's for anything else.
 */
function stayedNights_(req, range) {
  var type = STAY_TYPES[req.stayType];
  return type && type.wedding ? stayNights(req.stayType, req.checkIn, '') + derivedNights(req, range) : range.nights;
}

function itemRange_(item) {
  var d = itemRuleEvent_(item);
  var start = d.start.slice(0, 10);
  var end = d.end.slice(0, 10);
  return { start: start, end: end, nights: Math.max(daysBetween(start, end), 0) };
}

/**
 * Whether a bookings-calendar event blocks its nights now. Everything there does, except a console
 * hold whose expiresAt has passed. A hold with an unreadable expiresAt keeps blocking: a closing
 * must never vanish because of bad data.
 */
function bookingIsLive_(item, now) {
  var props = eventProps_(item);
  if (props.source !== 'console' || props.kind !== 'hold') return true;
  var expires = Date.parse(props.expiresAt);
  return isNaN(expires) || expires > now;
}

/**
 * Events that can block nights in [start, end): live bookings (console holds until they run out),
 * channel events, and active request holds. `excludeId` leaves one event out (the request being
 * approved, or the console hold being turned into a booking).
 */
function blockingEvents_(start, end, opts) {
  opts = opts || {};
  var lists = listEvents_(['bookings', 'channels', 'requests'], localDate_(addDays(start, -2)), localDate_(addDays(end, 2)));
  var now = Date.now();
  var bookings = lists.bookings.filter(function (item) {
    if (item.iCalUID === opts.excludeId) return false;
    if (bookingIsLive_(item, now)) {
      var props = eventProps_(item);
      var ends = props.source === 'console' && props.kind === 'hold' ? Date.parse(props.expiresAt) : NaN;
      // An unreadable expiresAt keeps the hold live but must not poison the next-expiry time.
      if (isFinite(ends) && opts.holdEnds) opts.holdEnds.push(ends);
      return true;
    }
    if (opts.expireStale) deleteExpiredHold_(item);
    return false;
  });
  var out = bookings.concat(lists.channels).map(itemSpanEvent_);
  lists.requests.forEach(function (item) {
    var props = eventProps_(item);
    if (item.iCalUID === opts.excludeId || props.status !== 'pending') return;
    if (isHoldActive(props.createdAt, now)) {
      out.push(itemSpanEvent_(item));
      if (opts.holdEnds) opts.holdEnds.push(Date.parse(props.createdAt) + HOLD_HOURS * 3600 * 1000);
    } else if (opts.expireStale) markExpired_(item);
  });
  return out;
}

/** A console hold that ran out is deleted, so other calendar readers stop seeing it too. */
function deleteExpiredHold_(item) {
  try {
    calendarCall_(calendarRequest_('bookings', 'delete', '/' + encodeURIComponent(item.id), { sendUpdates: 'none' }));
  } catch (err) {
    console.warn('could not delete an expired hold; it no longer blocks anyway', err);
    return;
  }
  try {
    var range = itemRange_(item);
    logEvent_('console.hold_expired', { id: item.iCalUID, start: range.start, end: range.end, nights: range.nights });
  } catch (ignored) {}
}

function markExpired_(item) {
  var props = eventProps_(item);
  // Only the status (a PATCH merges the map): writing the whole listed map back could undo a note
  // saved meanwhile, since this runs from the unlocked availability read too.
  calendarCall_(
    calendarRequest_('requests', 'patch', '/' + encodeURIComponent(item.id), { fields: 'id' }, {
      summary: String(item.summary || '').replace(/^⏳\s*/, '⌛ פג תוקף · '),
      extendedProperties: { shared: { status: 'expired' } },
    })
  );
  historyAdd_(String(props.ref || requestOf_(props).ref || ''), item.iCalUID, 'פג תוקף הבקשה', 'מצב', 'ממתינה לאישור', 'פג תוקף', 'מערכת');
  // This can run under the script lock (conflictsFor_). Logging adds tens of milliseconds, once per
  // expired request, so it stays here rather than being carried out of the lock.
  try {
    var req = requestOf_(props);
    logEvent_('request.expired', { ref: req.ref, id: item.iCalUID, start: req.start, end: req.end, nights: req.nights });
  } catch (ignored) {}
}

/** The nights a footprint clashes in (spanConflicts), against everything that blocks now. */
function conflictsFor_(fp, opts) {
  var end = fp.end;
  (fp.closed || []).forEach(function (c) {
    if (c.end > end) end = c.end;
  });
  return spanConflicts(blockingEvents_(fp.start.slice(0, 10), addDays(end.slice(0, 10), 1), opts), fp);
}

/** A console closing's guest span: a phone booking its stay's span, a block or hold its nights. */
function closingSpan_(c) {
  var fp = closingFootprint_(c);
  return { start: fp.start, end: fp.end };
}

/** What a console closing occupies: a phone booking its stay's footprint, a block or hold its nights and cleaning. */
function closingFootprint_(c) {
  if (c.kind !== 'phone') return eventFootprint({ allDay: true, start: c.start, end: c.end });
  var wedding = STAY_TYPES[c.stayType].wedding;
  return requestFootprint({ stayType: c.stayType, checkIn: wedding ? addDays(c.end, -1) : c.start, checkOut: c.end, start: c.start, end: c.end });
}

function getAvailability_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(AVAILABILITY_CACHE_KEY);
  if (hit) return JSON.parse(hit);
  var from = today_();
  var to = addDays(from, HORIZON_DAYS + 1);
  var holdEnds = [];
  var events = blockingEvents_(from, to, { expireStale: true, holdEnds: holdEnds });
  // blocked: the nights a couple stay cannot take (what pages from before the spans read);
  // busy: the time no new guest may be in (guests and closed zones); occupied: the guests' time. From
  // the last two the page tells which packages fit a date (footprintFits).
  var result = {
    ok: true,
    from: from,
    to: to,
    blocked: blockedNights(events, from, to),
    busy: busySpans(events, from, to),
    occupied: occupiedSpans(events, from, to),
    // The dates that follow the Friday rules, where only the Friday packages are offered to brides.
    fridayRuleDates: fridayRuleDates(from, to),
    generatedAt: new Date().toISOString(),
  };
  // The timer rebuilds when the first of these holds runs out (mirrorsNeedRefresh_).
  PropertiesService.getScriptProperties().setProperty(NEXT_EXPIRY_KEY, holdEnds.length ? String(Math.min.apply(null, holdEnds)) : '');
  cache.put(AVAILABILITY_CACHE_KEY, JSON.stringify(result), 120);
  return result;
}

// The live check the website runs before it opens or sends a request: are the nights [start, end)
// free, and which nights are taken in a window around them (for nearby dates). It reads the calendars
// directly, not the snapshot, and writes nothing: nothing expires or is deleted here, since anyone can
// call it. The whole booking window is read once per CHECK_CACHE_SECONDS (3 UrlFetch calls, one per
// calendar), and executions that miss the cache while a read is running answer from the last copy
// instead of reading too. In steady traffic that is about 8,600 calls a day, inside the account's
// 20,000; it is best effort, not a hard cap (the cache has no atomic claim, and a booking change
// forces a new read), as for ?action=availability. Every booking change this backend makes clears the
// copy (invalidateAvailability_), so requests show at once; a direct Google Calendar edit shows within
// the period.
var CHECK_CACHE_KEY = 'check:v3';
var CHECK_CACHE_SECONDS = 30;
var CHECK_GENERATION_KEY = 'check:generation';
// After a failed calendar read, checks answer server_error for this long without reading again.
var CHECK_FAILED_KEY = 'check:failed';
var CHECK_FAILED_SECONDS = 10;
// While one execution reads, the others answer from the last copy, as long as no booking change
// happened since it was read (single flight, best effort: the cache has no atomic claim).
var CHECK_READING_KEY = 'check:reading';
var CHECK_READING_SECONDS = 15;
var CHECK_LAST_KEY = 'check:last:v3';
var CHECK_LAST_SECONDS = 600;

/**
 * With `stay` ({ stayType, checkIn, checkOut }, from pages that know the spans), the answer is for
 * that stay's footprint, and [start, end) are the nights it is booked over (stayRange); without it,
 * for the nights [start, end) as a couple stay, as pages from before the spans ask. A bride package
 * that does not suit its wedding date (stayTypeAllowed) is not free, with that reason: the bot and
 * older pages must not call a regular package on a Friday available.
 */
function checkDates_(start, end, stay) {
  start = String(start || '');
  end = String(end || '');
  var today = today_();
  var horizonEnd = addDays(today, HORIZON_DAYS + 1);
  var nights = daysBetween(start, end);
  if (!isRealDate(start) || !isRealDate(end) || isNaN(nights) || nights < 1 || nights > MAX_NIGHTS || start < today || end > horizonEnd) {
    return { ok: false, error: 'invalid' };
  }
  var windowDays = ALTERNATIVE_SEARCH_DAYS + MAX_NIGHTS;
  var from = addDays(start, -windowDays) < today ? today : addDays(start, -windowDays);
  var to = addDays(end, windowDays) > horizonEnd ? horizonEnd : addDays(end, windowDays);
  var fp = null;
  var reason = '';
  if (stay) {
    var type = STAY_TYPES[String(stay.stayType || '')];
    var checkIn = String(stay.checkIn || '');
    var checkOut = String(stay.checkOut || '');
    if (!type || !isRealDate(checkIn) || (!type.wedding && !isRealDate(checkOut))) return { ok: false, error: 'invalid' };
    var range = stayRange(stay.stayType, checkIn, checkOut);
    if (range.start !== start || range.end !== end) return { ok: false, error: 'invalid' };
    fp = stayFootprint(stay.stayType, checkIn, checkOut);
    reason = stayTypeAllowed(stay.stayType, checkIn);
  }
  var all = liveAvailability_(today, horizonEnd);
  if (!all) return { ok: false, error: 'server_error' };
  var blocked = all.blocked.filter(function (d) {
    return d >= from && d < to;
  });
  var lo = from + 'T00:00';
  var hi = to + 'T00:00';
  var inWindow = function (sp) {
    return sp.end > lo && sp.start < hi;
  };
  var busy = all.busy.filter(inWindow);
  // A copy read before the footprints has no occupied list: its busy time stands in (more cautious).
  var occupied = (all.occupied || all.busy).filter(inWindow);
  var conflicts = fp ? footprintConflicts(busy, occupied, fp) : conflictingNights(blocked, start, end);
  countLogNoise_(conflicts.length || reason ? 'availability.taken' : 'availability.free');
  var out = { ok: true, free: !conflicts.length && !reason, conflicts: conflicts, from: from, to: to, blocked: blocked, busy: busy, occupied: occupied };
  if (reason) out.reason = reason;
  return out;
}

/**
 * Taken nights, busy and occupied spans in [from, to) ({ blocked, busy, occupied }), read-only, from a copy at most CHECK_CACHE_SECONDS old; null while the
 * calendars cannot be read (remembered for CHECK_FAILED_SECONDS, so a failing API is not hammered).
 * A copy is stored only if no booking change happened while it was read (CHECK_GENERATION_KEY).
 */
function liveAvailability_(from, to) {
  var cache = CacheService.getScriptCache();
  var hits = cache.getAll([CHECK_CACHE_KEY, CHECK_GENERATION_KEY, CHECK_FAILED_KEY, CHECK_READING_KEY, CHECK_LAST_KEY]);
  if (hits[CHECK_FAILED_KEY]) return null;
  var generation = hits[CHECK_GENERATION_KEY] || '';
  if (hits[CHECK_CACHE_KEY]) {
    var copy = JSON.parse(hits[CHECK_CACHE_KEY]);
    if (copy.from === from && copy.to === to) return { blocked: copy.blocked, busy: copy.busy, occupied: copy.occupied };
  }
  if (hits[CHECK_READING_KEY] && hits[CHECK_LAST_KEY]) {
    var last = JSON.parse(hits[CHECK_LAST_KEY]);
    if (last.from === from && last.to === to && last.generation === generation) return { blocked: last.blocked, busy: last.busy, occupied: last.occupied };
  }
  cache.put(CHECK_READING_KEY, '1', CHECK_READING_SECONDS);
  var blocked, busy, occupied;
  try {
    var events = blockingEvents_(from, to, {});
    blocked = blockedNights(events, from, to);
    busy = busySpans(events, from, to);
    occupied = occupiedSpans(events, from, to);
  } catch (err) {
    console.warn('live check: calendars unreadable', err);
    cache.remove(CHECK_READING_KEY);
    cache.put(CHECK_FAILED_KEY, '1', CHECK_FAILED_SECONDS);
    logEvent_('error', { where: 'checkDates_', message: logMessage_(err) });
    return null;
  }
  cache.remove(CHECK_READING_KEY);
  if ((cache.get(CHECK_GENERATION_KEY) || '') === generation) {
    var text = JSON.stringify({ from: from, to: to, blocked: blocked, busy: busy, occupied: occupied });
    cache.put(CHECK_CACHE_KEY, text, CHECK_CACHE_SECONDS);
    cache.put(CHECK_LAST_KEY, JSON.stringify({ from: from, to: to, blocked: blocked, busy: busy, occupied: occupied, generation: generation }), CHECK_LAST_SECONDS);
  }
  return { blocked: blocked, busy: busy, occupied: occupied };
}

// ---------------------------------------------------------------------------
// Availability snapshot: a separate spreadsheet, viewable by anyone with the link. The website
// reads it first because it answers in well under a second, while this web app often takes
// 10+ seconds to start. It holds dates only, never guest details.

// busy (formatSpans) came after blocked, and occupied after busy (P2); pages from before them read
// A1:D2 and never see them; pages from before occupied read A–E.
var SNAPSHOT_COLUMNS = ['from', 'to', 'generatedAt', 'blocked', 'busy', 'occupied'];

function refreshAvailabilitySnapshot_() {
  invalidateAvailability_();
  var data = getAvailability_();
  if (!CONFIG.availabilitySheetId) return data;
  var sheet = SpreadsheetApp.openById(CONFIG.availabilitySheetId).getSheets()[0];
  // Plain-text cells, so Sheets does not turn the ISO dates into its own date values.
  sheet
    .getRange(1, 1, 2, SNAPSHOT_COLUMNS.length)
    .setNumberFormat('@')
    .setValues([SNAPSHOT_COLUMNS, [data.from, data.to, data.generatedAt, data.blocked.join(','), formatSpans(data.busy), formatSpans(data.occupied || [])]]);
  return data;
}

/**
 * Rewrites the availability snapshot and the admin sheet. Failures are logged, never thrown.
 *
 * One rebuild at a time, but not under the script lock: a rebuild takes about 13 seconds, and guest
 * requests and owner decisions wait at most 20 for that lock, so a rebuild started by a calendar
 * change used to make them fail. A rebuild only reads the calendars and rewrites the sheets; a
 * decision made during one queues another rebuild, and the timer's change check catches anything
 * missed.
 */
function refreshMirrors_(why) {
  var asked = Date.now();
  // The outside sites' calendars wait for this rebuild, even if it is skipped or dies (ChannelExport.js).
  markExportsDue_();
  var mutex = acquireRefreshMutex_(30000);
  if (!mutex) {
    console.error('mirror refresh skipped: another one is still running');
    countLogNoise_('mirror.skipped');
    timingRecord_({ kind: 'mirror.skipped', why: why || '', waitMs: Date.now() - asked, execMs: timingExecMs_() });
    return;
  }
  try {
    // Taken before reading the calendars, so an edit made during the refresh is seen as new next time.
    var started = Date.now();
    var ok = true;
    var data = null;
    try {
      data = refreshAvailabilitySnapshot_();
    } catch (err) {
      ok = false;
      console.error('snapshot refresh failed', err);
    }
    // The outside sites' calendars need the calendars only, so a failed sheet write does not hold them
    // back. When the calendars cannot be read either, they stay as they are, still due.
    try {
      runExports_(data || getAvailability_(), mutex);
    } catch (err) {
      console.error('no availability for the channel exports', err);
    }
    try {
      syncAdminSheet_();
    } catch (err) {
      ok = false;
      console.error('admin sheet sync failed', err);
    }
    if (ok && data) {
      PropertiesService.getScriptProperties().setProperties({ [FULL_REFRESH_KEY]: String(started), [SNAPSHOT_FROM_KEY]: data.from });
    }
    logEvent_('mirror.rebuild', { ok: ok, ms: Date.now() - started, why: why || '' }, 'system');
    timingRecord_({ kind: 'rebuild', why: why || '', ok: ok, ms: Date.now() - started, waitMs: started - asked, execMs: timingExecMs_() });
    return ok && !!data;
  } finally {
    releaseRefreshMutex_(mutex);
  }
}

var REFRESH_MUTEX_KEY = 'mirrorRefreshRunning';
// Longer than any rebuild, so a crashed one cannot block the next for long.
var REFRESH_MUTEX_SECONDS = 120;

/** A best-effort "one rebuild at a time" flag in the script cache. Returns its token, or '' on timeout. */
function acquireRefreshMutex_(waitMs) {
  var cache = CacheService.getScriptCache();
  var token = Utilities.getUuid();
  var deadline = Date.now() + waitMs;
  while (true) {
    if (!cache.get(REFRESH_MUTEX_KEY)) {
      cache.put(REFRESH_MUTEX_KEY, token, REFRESH_MUTEX_SECONDS);
      // Two runs can both see it free; the one whose token stuck goes ahead.
      Utilities.sleep(200);
      if (cache.get(REFRESH_MUTEX_KEY) === token) return token;
    }
    if (Date.now() > deadline) return '';
    Utilities.sleep(1000);
  }
}

function releaseRefreshMutex_(token) {
  var cache = CacheService.getScriptCache();
  if (cache.get(REFRESH_MUTEX_KEY) === token) cache.remove(REFRESH_MUTEX_KEY);
}

/** Whether this run still has the mutex: it expires, so a very slow run can lose it to another. */
function holdsRefreshMutex_(token) {
  return CacheService.getScriptCache().get(REFRESH_MUTEX_KEY) === token;
}

var FULL_REFRESH_KEY = 'fullRefreshStartedAt';
var SNAPSHOT_FROM_KEY = 'snapshotFrom';
var NEXT_EXPIRY_KEY = 'nextHoldExpiry';
// A full rebuild at least this often, whatever the checks say.
var FULL_REFRESH_MAX_AGE_MS = 6 * 3600 * 1000;
// Calendar clocks and the "updated" stamp can disagree by a little; look back a minute further.
var CHANGE_SLACK_MS = 60 * 1000;

/**
 * Whether the spreadsheets may be out of date: never fully refreshed, the date rolled over (the
 * window moves), a hold has run out, the last full refresh is old, or any calendar event was added,
 * changed or deleted since it started. The calendar check asks each calendar for one event updated
 * since then, in parallel: about a second, against about 13 for a full rebuild.
 */
function mirrorsNeedRefresh_() {
  var props = PropertiesService.getScriptProperties().getProperties();
  var last = Number(props[FULL_REFRESH_KEY] || 0);
  var now = Date.now();
  if (!last || now - last > FULL_REFRESH_MAX_AGE_MS) return 'stale';
  if (props[SNAPSHOT_FROM_KEY] !== today_()) return 'new day';
  if (props[NEXT_EXPIRY_KEY] && now >= Number(props[NEXT_EXPIRY_KEY])) return 'hold expired';
  var query = { updatedMin: new Date(last - CHANGE_SLACK_MS).toISOString(), showDeleted: 'true', maxResults: '1', fields: 'items(id)' };
  var keys = ['bookings', 'requests', 'channels'];
  var responses = UrlFetchApp.fetchAll(
    keys.map(function (key) {
      return calendarRequest_(key, 'get', '', query);
    })
  );
  for (var i = 0; i < keys.length; i++) {
    if ((calendarResponse_(responses[i]).items || []).length) return keys[i] + ' changed';
  }
  return '';
}

/** Nothing changed: the snapshot is still correct, so only its time is renewed (the site treats an old one as stale). */
function stampSnapshot_() {
  if (!CONFIG.availabilitySheetId) return;
  SpreadsheetApp.openById(CONFIG.availabilitySheetId)
    .getSheets()[0]
    .getRange(2, 3)
    .setNumberFormat('@')
    .setValue(new Date().toISOString());
}

var MIRROR_TRIGGER = 'onMirrorsDue';
var MIRROR_QUEUED_KEY = 'mirrorRefreshQueuedAt';

/**
 * Refreshing both spreadsheets takes about 6 seconds, too long to make a visitor wait. This queues it
 * as a one-off trigger that runs within about a minute; the timer catches up if that fails.
 */
function scheduleMirrorRefresh_() {
  try {
    // A property read is much faster than listing the project's triggers.
    var props = PropertiesService.getScriptProperties();
    if (Date.now() - Number(props.getProperty(MIRROR_QUEUED_KEY) || 0) < 3 * 60 * 1000) return;
    props.setProperty(MIRROR_QUEUED_KEY, String(Date.now()));
    ScriptApp.newTrigger(MIRROR_TRIGGER).timeBased().after(1000).create();
  } catch (err) {
    console.error('could not queue the spreadsheet refresh; the timer will catch up', err);
  }
}

/** One-off trigger queued by scheduleMirrorRefresh_. */
function onMirrorsDue() {
  PropertiesService.getScriptProperties().deleteProperty(MIRROR_QUEUED_KEY);
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === MIRROR_TRIGGER) ScriptApp.deleteTrigger(trigger);
  });
  // Queued after every request and decision, so the hold reminder's trigger is armed here, first:
  // never in the guest's own request, and never behind a slow rebuild (Reminders.js).
  armReminderTrigger_();
  refreshMirrors_('queued');
}

/** Installable trigger: any change in the booking calendars, including Saray's own edits. */
function onCalendarChange() {
  refreshMirrors_('calendar change');
}

/**
 * Installable trigger, every 10 minutes (5 without calendar triggers): keeps the web app warm, and
 * rebuilds both spreadsheets only when something changed. Most runs find nothing and take a few
 * seconds instead of 13, which matters on a free account: all its triggers share 90 minutes a day.
 * Each run ends by sending the event log's buffer to Firestore (EventLog.js).
 */
function onSnapshotTimer() {
  try {
    // First, so the alert goes out even if the rest of the run is killed (ChannelExport.js).
    exportsOverdue_();
    keepWarm_();
    // Hold reminders: one property read; catches a lost trigger and closes ended lines.
    try {
      reminderTimerCheck_();
    } catch (err) {
      console.error('hold reminder check failed', err);
    }
    // Cheap when nothing is pending: one property read (Prices.js).
    try {
      pricesEmailDue_();
    } catch (err) {
      console.error('price email failed', err);
    }
    // The ground-truth check's daily trigger, once it is configured (GtCheck.js; cached for 6 hours).
    try {
      ensureGtCheck_();
    } catch (err) {
      console.error('gt check trigger failed', err);
    }
    var reason;
    try {
      reason = mirrorsNeedRefresh_();
    } catch (err) {
      reason = 'check failed';
      console.warn('change check failed; rebuilding', err);
    }
    if (!reason) {
      // First: a Sheets outage fails the stamp, and must not hold the exports back.
      retryExports_();
      stampSnapshot_();
      markMirrorsChecked_();
      return;
    }
    console.log('rebuilding: ' + reason);
    if (refreshMirrors_(reason)) markMirrorsChecked_();
  } finally {
    // The change history first (it never throws), then the event log, last so a slow Firestore can
    // never delay the rebuild; neither stops the other.
    flushHistory_();
    flushEventLog_(false);
  }
}

/** Calls the web app so Google keeps it warm between visitors; a cold start adds several seconds. */
function keepWarm_() {
  try {
    UrlFetchApp.fetch(CONFIG.webAppUrl + '?action=ping', { muteHttpExceptions: true });
  } catch (err) {
    console.warn('keep-warm ping failed', err);
  }
}

/**
 * Run once from the Apps Script editor as the owner: formats the spreadsheet, writes every tab and
 * installs the triggers. Safe to re-run. Each step logs, so a failure in the editor log names its step.
 */
function setup() {
  if (Session.getActiveUser().getEmail() !== CONFIG.ownerEmail) {
    throw new Error('Run setup from the Apps Script editor, signed in as ' + CONFIG.ownerEmail);
  }
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    ScriptApp.deleteTrigger(trigger);
  });
  console.log('1/5 old triggers removed');

  if (CONFIG.adminSheetId) {
    prepareAdminSheet_();
    ScriptApp.newTrigger('onSheetEdit').forSpreadsheet(CONFIG.adminSheetId).onEdit().create();
    console.log('2/5 spreadsheet formatted, edit trigger installed');
  }

  // Calendar change triggers make Saray's own calendar edits show up at once. Google does not allow
  // them on every calendar, so a failure only means waiting for the timer instead.
  var calendarTriggers = 0;
  ['bookings', 'requests', 'channels'].forEach(function (key) {
    try {
      ScriptApp.newTrigger('onCalendarChange').forUserCalendar(CONFIG.calendars[key]).onEventUpdated().create();
      calendarTriggers++;
    } catch (err) {
      console.warn('calendar trigger not available for ' + key + ': ' + err.message);
    }
  });
  var minutes = calendarTriggers === 3 ? 10 : 5;
  ScriptApp.newTrigger('onSnapshotTimer').timeBased().everyMinutes(minutes).create();
  // The WhatsApp bot's watch: emails the owner when the bot goes quiet (BotStatus.js).
  ScriptApp.newTrigger('botWatch').timeBased().everyMinutes(15).create();
  // The ground-truth folder's daily check at 07:00, once it is configured (GtCheck.js).
  if (gtCheckConfigured_()) gtCheckTrigger_();
  console.log('3/5 calendar triggers: ' + calendarTriggers + ' of 3; timer every ' + minutes + ' minutes');

  // The prices spreadsheet: locale and time zone, the updates table, the published tab, warning-only
  // protections, its change and hourly triggers, and a first publish (Prices.js).
  pricesSetup_();
  console.log('4/5 prices: triggers installed, published');

  refreshMirrors_('setup');
  if (!validHoldReminder(HOLD_HOURS, HOLD_REMINDER_MINUTES)) {
    console.error('hold reminder settings invalid: HOLD_REMINDER_MINUTES must be at least ' + REMINDER_MIN_LEAD_MINUTES + ' and inside the hold');
  }
  // All triggers were deleted above: the hold reminder's is armed again (Reminders.js).
  PropertiesService.getScriptProperties().deleteProperty(REMINDER_ARMED_KEY);
  armReminderTrigger_();
  console.log('5/5 tabs written. Setup done.');
}

// ---------------------------------------------------------------------------
// Admin sheet: one tab per calendar. Pending requests are decided by choosing אישור/דחייה in
// the פעולה column and then ticking ביצוע (the tick is the confirmation, and works on phones).

var ADMIN_TABS = { requests: 'בקשות', bookings: 'הזמנות', channels: 'ערוצים', cancellations: 'ביטולים' };
// The only tabs setup deletes: the new spreadsheet's default sheet.
var OBSOLETE_ADMIN_TABS = ['Sheet1', 'גיליון1'];
// 'מקור' (the ad campaign) comes after the hidden ID column, so ID_COL and ACTION_COL stay put. A
// pending request shows the full label (source / campaign / ad); once decided, only the source,
// which is all the size-limited decisions list keeps.
var REQUEST_COLUMNS = ['מספר בקשה', 'סטטוס', 'סוג אירוח', 'הגעה', 'עזיבה', 'לילות', 'אורחים', 'שם', 'טלפון', 'אימייל', 'הערות', 'הערכת מחיר', 'התקבלה', 'פעולה', 'ביצוע', 'WhatsApp', 'מזהה', 'מקור'];
// The bride agreement's state is the 13th column (appended: readers by column are unchanged).
var BOOKING_COLUMNS = ['כותרת', 'הגעה', 'עזיבה', 'לילות', 'מקור', 'סוג אירוח', 'אורחים', 'טלפון', 'אימייל', 'הערות', 'מספר', 'WhatsApp', 'הסכם'];
var CHANNEL_COLUMNS = ['כותרת', 'הגעה', 'עזיבה', 'לילות'];
// P6 appends the price, the fee and the paid total at cancellation as numbers (columns Q–S); the
// first 16 stay where they were, so older lines and readers by column are unchanged.
var CANCEL_COLUMNS = ['בוטלה', 'מספר', 'שם', 'טלפון', 'אימייל', 'סוג אירוח', 'הגעה', 'עזיבה', 'לילות', 'מחיר (באתר: הערכה)', 'אושרה', 'ביוזמת', 'דמי ביטול לפי התנאים', 'סיבה', 'מייל ביטול לאורח', 'מזהה', 'מחיר ₪', 'דמי ביטול ₪', 'שולם בעת הביטול'];
var ACTION_COL = 14;
var CONFIRM_COL = 15;
var ID_COL = 17;
var ACTION_APPROVE = 'אישור';
var ACTION_DECLINE = 'דחייה';
var DECISIONS_KEY = 'recentDecisions';
var BOOKING_SOURCE_LABELS = { website: 'אתר', manual: 'ידני', phone: 'טלפון', block: 'סגור', hold: 'שמירה זמנית' };
var DECISION_DAYS = 3;

function prepareAdminSheet_() {
  var ss = SpreadsheetApp.openById(CONFIG.adminSheetId);
  ss.setSpreadsheetLocale('iw_IL');
  ss.setSpreadsheetTimeZone(TZ);
  [
    [ADMIN_TABS.requests, REQUEST_COLUMNS],
    [ADMIN_TABS.bookings, BOOKING_COLUMNS],
    [ADMIN_TABS.channels, CHANNEL_COLUMNS],
    // The cancellations log is never rewritten, only appended to, so it must survive every setup.
    [ADMIN_TABS.cancellations, CANCEL_COLUMNS],
  ].forEach(function (tab, index) {
    var sheet = adminTab_(ss, tab[0], tab[1]);
    ss.setActiveSheet(sheet);
    ss.moveActiveSheet(index + 1);
  });
  // The change history (History.js), created here too so it is protected with the rest.
  historyTab_(ss);
  // Only known leftovers are deleted (a deny-list): a tab this code doesn't know, such as a log a newer
  // version keeps, is never deleted by setup.
  ss.getSheets().forEach(function (sheet) {
    if (OBSOLETE_ADMIN_TABS.indexOf(sheet.getName()) !== -1 && ss.getSheets().length > 1) ss.deleteSheet(sheet);
  });
  var requests = ss.getSheetByName(ADMIN_TABS.requests);
  requests.hideColumns(ID_COL);
  requests.getRange(1, ACTION_COL).setNote('בחרי "אישור" או "דחייה", ואז סמני את תיבת הביצוע בעמודה הבאה.');
  requests.getRange(1, CONFIRM_COL).setNote('הסימון מבצע את הפעולה שנבחרה. זה שלב האישור.');
  protectAdminTabs_(ss);
  ss.setActiveSheet(requests);
}

/**
 * Only פעולה and ביצוע in בקשות are editable by others; everything else is rewritten from the
 * calendars, or (ביטולים) is a log only the web app writes.
 */
function protectAdminTabs_(ss) {
  [ADMIN_TABS.requests, ADMIN_TABS.bookings, ADMIN_TABS.channels, ADMIN_TABS.cancellations, HISTORY_TAB, PAYMENTS_TAB].forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) return; // not created yet (a log is created lazily)
    sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).forEach(function (protection) {
      protection.remove();
    });
    var protection = sheet.protect().setDescription(name === HISTORY_TAB ? HISTORY_PROTECTION : name === PAYMENTS_TAB ? PAYMENTS_PROTECTION : name === ADMIN_TABS.cancellations ? CANCEL_LOG_PROTECTION : 'נכתב אוטומטית מהיומנים. אפשר לערוך רק פעולה וביצוע בלשונית בקשות.');
    if (name === ADMIN_TABS.requests) {
      protection.setUnprotectedRanges([sheet.getRange(2, ACTION_COL, sheet.getMaxRows() - 1, CONFIRM_COL - ACTION_COL + 1)]);
    }
    protection.removeEditors(protection.getEditors());
    if (protection.canDomainEdit()) protection.setDomainEdit(false);
  });
}

function adminTab_(ss, name, columns) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.setRightToLeft(true);
  sheet.getRange(1, 1, 1, columns.length).setValues([columns]).setFontWeight('bold').setBackground('#F3ECE0');
  sheet.setFrozenRows(1);
  return sheet;
}

/** Guest-supplied text is written as literal text, so nothing can turn into a formula or a number. */
function text_(value) {
  return value === '' || value == null ? '' : "'" + String(value);
}

function sheetLink_(url, label) {
  return url ? '=HYPERLINK("' + url + '","' + label + '")' : '';
}

/** A script property holds at most 9 KB; the decisions list stays well under it. */
var DECISIONS_MAX_BYTES = 8000;

/**
 * The decisions list as stored: the newest first, at most 25, and dropping the oldest until it fits
 * the property size limit (an overflow would throw after the booking was already made).
 */
function fitDecisions_(list) {
  var kept = list.slice(0, 25);
  var json = JSON.stringify(kept);
  while (kept.length > 1 && utf8Bytes_(json) > DECISIONS_MAX_BYTES) {
    kept.pop();
    json = JSON.stringify(kept);
  }
  return json;
}

function recordDecision_(result, req, campaignSource) {
  var props = PropertiesService.getScriptProperties();
  var cutoff = Date.now() - DECISION_DAYS * 86400000;
  var list = JSON.parse(props.getProperty(DECISIONS_KEY) || '[]').filter(function (d) {
    return Date.parse(d.at) > cutoff;
  });
  var entry = {
    at: new Date().toISOString(),
    result: result,
    ref: req.ref,
    name: req.name,
    phone: req.phone,
    stayType: req.stayType,
    start: req.start,
    end: req.end,
    // Not the WhatsApp link (URL-encoded Hebrew is ~6 bytes a letter, and the list is capped at
    // DECISIONS_MAX_BYTES): the dates it is rebuilt from when the list is read.
    checkIn: req.checkIn,
    checkOut: req.checkOut,
  };
  if (campaignSource) entry.campaignSource = String(campaignSource).slice(0, 40);
  list.unshift(entry);
  props.setProperty(DECISIONS_KEY, fitDecisions_(list));
}

/**
 * A website booking's private properties: the request (notes in their own property), its number as an
 * index (`ref`, which the Calendar API can filter on), the campaign tag when there is one, and the
 * pricing when the owner set an agreed price on approval, in P5's shape: the agreed price is the
 * base, so nights and services added later go on top of it.
 */
function bookingPrivate_(req, campaignRaw, agreedPrice, internalNote, fromRequestId) {
  var parts = splitRequest_(req);
  var priv = { request: parts.request, ref: String(req.ref || '') };
  if (internalNote) priv.internalNote = String(internalNote);
  if (fromRequestId) priv.fromRequestId = String(fromRequestId);
  if (parts.notes) priv.notes = parts.notes;
  if (campaignOf_(campaignRaw)) priv.campaign = campaignRaw;
  if (Number(agreedPrice) > 0) priv.pricing = JSON.stringify(createPricing(Number(agreedPrice), 0));
  return priv;
}

/** The campaign tag stored on a calendar event (its own property), or null. */
function campaignOf_(raw) {
  try {
    var c = raw ? JSON.parse(raw) : null;
    return c && typeof c === 'object' ? c : null;
  } catch (e) {
    return null;
  }
}

/** Removes the given request numbers from the recent-decisions list (e.g. test requests) and rewrites the sheets. */
function pruneDecisions_(refs) {
  var remove = {};
  (refs || []).forEach(function (ref) {
    remove[String(ref)] = true;
  });
  var props = PropertiesService.getScriptProperties();
  var list = JSON.parse(props.getProperty(DECISIONS_KEY) || '[]');
  var kept = list.filter(function (d) {
    return !remove[d.ref];
  });
  props.setProperty(DECISIONS_KEY, JSON.stringify(kept));
  refreshMirrors_('decisions pruned');
  return {
    ok: true,
    removed: list.length - kept.length,
    kept: kept.map(function (d) {
      return d.ref + ' ' + d.name + ' ' + d.result;
    }),
  };
}

/** The admin sheet's אורחים cell: overnight guests, plus day participants for the bride-day packages. */
function guestsCell_(r) {
  return r.participants ? text_(r.adults + ' · ' + r.participants + ' ביום') : r.adults;
}

function writeTab_(sheet, width, rows) {
  var old = sheet.getMaxRows() - 1;
  if (old > 0) sheet.getRange(2, 1, old, width).clearDataValidations().clearContent().setBackground(null);
  if (rows.length) sheet.getRange(2, 1, rows.length, width).setValues(rows);
}

var MIRRORS_REFRESHED_KEY = 'mirrorsRefreshedAt';
// When the timer last confirmed the mirrors are current (rebuilt or found unchanged). The
// console judges health by this: the full rebuild runs only on a change or every 6 hours.
var MIRRORS_CHECKED_KEY = 'mirrorsCheckedAt';

function markMirrorsChecked_() {
  PropertiesService.getScriptProperties().setProperty(MIRRORS_CHECKED_KEY, new Date(Date.now()).toISOString());
}

/**
 * What the admin sheet and the owner console show, read from the calendars: pending and expired
 * requests, decisions of the last DECISION_DAYS days, bookings (website and manual) and channel
 * bookings, from 30 days back to the end of the booking window. Both views are built from this, so
 * they cannot disagree. `lists` keeps the raw calendar items for callers that need more.
 * Each booking carries its status and, unless `opts.payments` is false (the sheet mirror, which has
 * no payment column), what was paid and its payment status, from one read of the ledger; a failed
 * read leaves them out and sets `paymentsError`.
 */
function adminData_(opts) {
  opts = opts || {};
  var today = today_();
  var now = Date.now();
  var nowLocal = fmt_(new Date(now), "yyyy-MM-dd'T'HH:mm");
  var lists = listEvents_(['requests', 'bookings', 'channels'], localDate_(addDays(today, -30)), localDate_(addDays(today, HORIZON_DAYS + 1)));
  // A console hold that ran out no longer exists for anyone; the next availability rebuild deletes it.
  lists.bookings = lists.bookings.filter(function (item) {
    return bookingIsLive_(item, now);
  });
  var stayLabel = function (type) {
    return STAY_TYPES[type] ? STAY_TYPES[type].label : '';
  };
  var reminders = remindersForConsole_();
  var requests = lists.requests.map(function (item) {
    var props = eventProps_(item);
    var req = requestOf_(props);
    var range = itemRange_(item);
    var createdAt = props.createdAt || '';
    return {
      id: item.iCalUID,
      ref: req.ref || '',
      holding: props.status === 'pending' && isHoldActive(createdAt, now),
      holdUntil: createdAt ? new Date(Date.parse(createdAt) + HOLD_HOURS * 3600000).toISOString() : '',
      reminder: reminders[item.iCalUID] || null,
      stayType: req.stayType || '',
      stayLabel: stayLabel(req.stayType),
      checkIn: req.checkIn || range.start,
      checkOut: req.checkOut || range.end,
      start: range.start,
      end: range.end,
      nights: stayedNights_(req, range),
      held: heldNights_(item),
      when: whenCells_(item),
      stay: stayOf_(item),
      adults: req.adults || '',
      participants: req.participants || 0,
      name: req.name || item.summary || '',
      phone: req.phone || '',
      email: req.email || '',
      notes: req.notes || '',
      // The host's internal note (P4), apart from the guest's notes.
      internalNote: internalNoteOf_(props),
      estimate: req.estimate || 0,
      // The price agreed on the phone while the request waits (P5, a shared property): the approval
      // card starts from it. And the hash the request's limited edit is checked against.
      agreedPrice: sharedAgreedPrice_(props),
      hash: requestHash_(props),
      // pending or expired (both may still be approved and edited).
      status: String(props.status || ''),
      createdAt: createdAt,
      whatsapp: req.phone ? waLink_(req.phone, 'שלום ' + req.name + ', קיבלנו את בקשת ההזמנה שלך בשורשים') : '',
      campaign: campaignLabel(campaignOf_(props.campaign)),
    };
  });
  var cutoff = now - DECISION_DAYS * 86400000;
  var decisions = JSON.parse(PropertiesService.getScriptProperties().getProperty(DECISIONS_KEY) || '[]')
    .filter(function (d) {
      return Date.parse(d.at) > cutoff;
    })
    .map(function (d) {
      return {
        at: d.at,
        result: d.result,
        ref: d.ref || '',
        name: d.name || '',
        phone: d.phone || '',
        stayType: d.stayType || '',
        stayLabel: stayLabel(d.stayType),
        start: d.start,
        end: d.end,
        nights: STAY_TYPES[d.stayType] && STAY_TYPES[d.stayType].wedding ? stayNights(d.stayType, '', '') : daysBetween(d.start, d.end),
        stay: decisionSpan_(d),
        whatsapp: d.whatsapp || decisionWhatsapp_(d),
        campaignSource: d.campaignSource || '',
      };
    });
  var pendingSummary = {};
  try {
    pendingSummary = pendingSummaries_();
  } catch (markerErr) {
    console.error('summary markers not read', markerErr);
  }
  var paidMap = null;
  var paymentsError = false;
  if (opts.payments !== false) {
    try {
      paidMap = paidByEvent_().paid;
    } catch (payErr) {
      console.error('payments not read for the lists', payErr);
      paymentsError = true;
    }
  }
  var bookings = lists.bookings.map(function (item) {
    var props = eventProps_(item);
    var req = requestOf_(props);
    var range = itemRange_(item);
    var startsAt = itemSpanEvent_(item).start;
    var cancellable = isCancellable_(item, props) && nowLocal < startsAt;
    var confirmed = bookingConfirmed_(item, props);
    var price = priceOf_(req, props);
    var payable = payable_(props);
    var paid = payable && paidMap ? paidMap[item.iCalUID] || 0 : null;
    return {
      id: item.iCalUID,
      title: item.summary || '',
      // The booking status (Bookings.js) and, for bookings that take payments, what was paid and the
      // payment status (P6); null when the ledger was not read.
      status: bookingStatus_('booking', range.end, today),
      payable: payable,
      paid: paid,
      payment: paid === null ? null : paymentStatus(price.amount, paid),
      start: range.start,
      end: range.end,
      nights: stayedNights_(req, range),
      held: heldNights_(item),
      when: whenCells_(item),
      stay: stayOf_(item),
      source: props.source === 'website' ? 'website' : props.source === 'console' ? 'console' : 'manual',
      // website, manual (made in Google Calendar), or a console closing: block, phone, hold.
      kind: props.source === 'website' ? 'website' : props.source === 'console' ? props.kind : 'manual',
      reason: props.reason || '',
      holder: props.holder || '',
      blockNote: props.kind === 'phone' ? '' : props.note || '',
      expiresAt: props.expiresAt || '',
      createdAt: props.createdAt || '',
      // Only console closings and holds can be reopened from the console. Bookings, and manual events
      // made in Google Calendar (which may be a guest's stay), are changed in the calendar itself.
      reopenable: isReopenable_(item, props),
      // Website and phone bookings can be cancelled from the console until the stay starts.
      // cancelFees is what the terms set if the guest cancels now, and if we do.
      cancellable: cancellable,
      confirmedAt: confirmed,
      cancelFees: cancellable ? cancelFees_(startsAt, confirmed, nowLocal, price.amount) : null,
      stayType: req.stayType || '',
      stayLabel: stayLabel(req.stayType),
      adults: req.adults || '',
      participants: req.participants || 0,
      name: req.name || '',
      phone: req.phone || '',
      email: req.email || '',
      // A phone booking's internal note is a private property (the guest's copy never has it).
      // The guest's own notes, and the host's internal note apart (P4; a phone booking's older `note`).
      notes: req.notes || '',
      internalNote: internalNoteOf_(props),
      estimate: req.estimate || 0,
      // The price agreed on approval (website bookings), shown like a phone booking's price. Kept for
      // the console page from before P5; the page now shows priceNow (agreed or an estimate).
      agreedPrice: agreedOf_(props),
      priceNow: price.amount,
      priceAgreed: price.agreed,
      // A manual booking's origin (P5): whatsapp or other; a phone booking has none.
      origin: props.source === 'console' && props.kind === 'phone' ? String(props.origin || '') : '',
      ref: String(props.ref || req.ref || ''),
      // The summary email was started and never finished (an execution that died mid-send).
      summaryPending: !!(pendingSummary[String(props.ref || req.ref || '')] || (props.refAlias && pendingSummary[props.refAlias])),
      whatsapp: req.phone ? waLink_(req.phone, 'שלום ' + req.name + ', ') : '',
      // The bride agreement's state (Agreement.js): '' when none was ever sent.
      agreement: agreementListState_(props),
    };
  });
  var channels = lists.channels.map(function (item) {
    var range = itemRange_(item);
    return { id: item.iCalUID, title: item.summary || '', start: range.start, end: range.end, nights: range.nights, held: heldNights_(item) };
  });
  return { today: today, lists: lists, requests: requests, decisions: decisions, bookings: bookings, channels: channels, paymentsError: paymentsError };
}

/**
 * The nights an item keeps from couple stays, for the console's calendar: its own nights, and for a
 * bride package also the night before (a prep day + wedding night does not count it as a night).
 */
function heldNights_(item) {
  var ev = itemSpanEvent_(item);
  return blockedNights([ev], addDays(ev.start.slice(0, 10), -1), addDays(ev.end.slice(0, 10), 1));
}

function syncAdminSheet_() {
  if (!CONFIG.adminSheetId) return;
  var ss = SpreadsheetApp.openById(CONFIG.adminSheetId);
  var data = adminData_({ payments: false });
  var money = function (n) {
    return n ? text_('₪' + Number(n).toLocaleString('en-US')) : '';
  };

  // Requests: keep a choice made in פעולה that has not been confirmed yet.
  var requests = adminTab_(ss, ADMIN_TABS.requests, REQUEST_COLUMNS);
  var chosen = {};
  if (requests.getLastRow() > 1) {
    requests
      .getRange(2, 1, requests.getLastRow() - 1, ID_COL)
      .getValues()
      .forEach(function (row) {
        if (row[ID_COL - 1] && row[ACTION_COL - 1]) chosen[row[ID_COL - 1]] = row[ACTION_COL - 1];
      });
  }
  var pending = data.requests.map(function (r) {
    return [
      text_(r.ref),
      r.holding ? 'ממתינה – התאריכים שמורים' : 'ממתינה – פג תוקף השמירה',
      r.stayLabel,
      r.when[0],
      r.when[1],
      r.nights,
      guestsCell_(r),
      text_(r.name),
      text_(r.phone),
      text_(r.email),
      text_(r.notes),
      money(r.estimate),
      r.createdAt ? text_(fmt_(new Date(r.createdAt), 'dd.MM.yyyy HH:mm')) : '',
      chosen[r.id] || '',
      false,
      sheetLink_(r.whatsapp, 'WhatsApp'),
      r.id,
      text_(r.campaign),
    ];
  });
  var decided = data.decisions.map(function (d) {
    var approved = d.result === 'approved';
    return [
      text_(d.ref),
      approved ? 'אושרה ✓' : 'נדחתה ✗',
      d.stayLabel,
      d.stay ? spanCells_(d.stay)[0] : text_(heDate_(d.start)),
      d.stay ? spanCells_(d.stay)[1] : text_(heDate_(d.end)),
      d.nights,
      '',
      text_(d.name),
      text_(d.phone),
      '',
      '',
      '',
      text_('טופלה ' + fmt_(new Date(d.at), 'dd.MM.yyyy HH:mm')),
      '',
      '',
      sheetLink_(d.whatsapp, approved ? 'שליחת אישור ב-WhatsApp' : 'שליחת דחייה ב-WhatsApp'),
      '',
      text_(d.campaignSource),
    ];
  });
  writeTab_(requests, REQUEST_COLUMNS.length, pending.concat(decided));
  if (pending.length) {
    requests
      .getRange(2, ACTION_COL, pending.length, 1)
      .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList([ACTION_APPROVE, ACTION_DECLINE], true).setAllowInvalid(false).build());
    requests.getRange(2, CONFIRM_COL, pending.length, 1).insertCheckboxes();
  }
  if (decided.length) requests.getRange(pending.length + 2, 1, decided.length, REQUEST_COLUMNS.length).setBackground('#F4F1EC');

  // Bookings: website bookings carry the request details; manual events only have a title.
  var bookings = adminTab_(ss, ADMIN_TABS.bookings, BOOKING_COLUMNS);
  writeTab_(
    bookings,
    BOOKING_COLUMNS.length,
    data.bookings.map(function (b) {
      return [
        text_(b.title),
        b.when[0],
        b.when[1],
        b.nights,
        (b.origin && ORIGINS[b.origin]) || BOOKING_SOURCE_LABELS[b.kind] || 'ידני',
        b.stayLabel,
        guestsCell_(b),
        text_(b.phone),
        text_(b.email),
        text_([b.reason, b.holder, b.notes || b.blockNote, b.internalNote ? 'פנימי: ' + b.internalNote : '', b.expiresAt ? 'נפתח לבד ' + fmt_(new Date(b.expiresAt), 'dd.MM.yyyy HH:mm') : ''].filter(Boolean).join(' · ')),
        text_(b.ref),
        sheetLink_(b.whatsapp, 'WhatsApp'),
        text_(b.agreement ? AGREEMENT_LABELS[b.agreement] || '' : ''),
      ];
    })
  );

  var channels = adminTab_(ss, ADMIN_TABS.channels, CHANNEL_COLUMNS);
  writeTab_(
    channels,
    CHANNEL_COLUMNS.length,
    data.channels.map(function (c) {
      return [text_(c.title), text_(heDate_(c.start)), text_(heDate_(c.end)), c.nights];
    })
  );
  PropertiesService.getScriptProperties().setProperty(MIRRORS_REFRESHED_KEY, new Date().toISOString());
}

// ---------------------------------------------------------------------------
// Owner console: the page at shorashimstay.com/admin (admin/index.html, built by Vite). The page is public
// and holds no secrets. The owner logs in with a password checked here against a salted hash in
// CONFIG (from booking-config.json, never in the repo), and gets a session token signed with the
// HMAC secret. Sessions do not expire; "log out everywhere" bumps a version that every token names.
// Every console decision goes through decideAndRecord_, like the email link and the sheet.

var CONSOLE_FAILS_KEY = 'console:fails';
var CONSOLE_MAX_FAILS = 5;
var CONSOLE_LOCK_SECONDS = 15 * 60;
var CONSOLE_SESSION_VERSION_KEY = 'consoleSessionVersion';

/**
 * A console call is allowed with a session token from the login, or with an HMAC signature over the
 * operation and its arguments (the test suite and tools, which hold the secret).
 */
function consoleRequest_(body) {
  if (body.op === 'login') return consoleLogin_(body.password);
  var signed = body.sig && validSig_(consoleSigned_(body), body.sig) && Math.abs(Date.now() - Number(body.t)) < 300000;
  if (!signed && !validSession_(body.token)) return { ok: false, error: 'unauthorized' };
  return consoleCall_(body);
}

/**
 * What a console call's signature covers: the operation and its arguments, not only the time. Calls
 * with structured arguments (closing dates) have them appended as JSON, so they are covered too.
 */
function consoleSigned_(body) {
  var signed = ['console', body.t, body.op, body.id || '', body.decision || ''].join(':');
  return body.args ? signed + ':' + JSON.stringify(body.args) : signed;
}

function consoleCall_(body) {
  setHistoryActor_(consoleActor_(body.actorName));
  if (body.op === 'overview') return consoleOverview_();
  if (body.op === 'decide') return decideAndRecord_(body.decision, String(body.id || ''), false, 'console', body.args || {});
  // The booking summary, on demand from the bookings list (unlimited, once per click).
  if (body.op === 'sendSummary') return consoleOnce_('sendSummary', body.args && body.args.requestId, function () {
    var item = findBooking_(String(body.id || ''));
    if (!item) return { ok: false, error: 'not_found' };
    return logConsole_('sendSummary', body.id, sendBookingSummary_(item, 'console'));
  });
  // Search, the booking card, numbering (Bookings.js). The search and the card are read-only.
  if (body.op === 'searchBookings') return searchBookings_(body.args && body.args.q);
  // Internal notes and the card's history (History.js).
  if (body.op === 'saveNote') return consoleOnce_('saveNote', body.args && body.args.requestId, function () {
    return logConsole_('saveNote', body.id, saveNote_(Object.assign({ id: body.id }, body.args || {})));
  });
  if (body.op === 'getHistory') {
    var keys = body.args && body.args.keys;
    if (!Array.isArray(keys) || keys.length > 6 || keys.some(function (k) { return typeof k !== 'string' || k.length > 1024; })) return { ok: false, error: 'bad_request' };
    return { ok: true, history: historyOf_(keys) };
  }
  if (body.op === 'getBooking') return getBooking_(body.args && body.args.ref, body.id);
  // Editing (Editing.js): the read-only preview, the booking's edit and a pending request's.
  if (body.op === 'checkEdit') return checkEdit_(String(body.id || ''), body.args || {});
  if (body.op === 'updateBooking') return consoleOnce_('updateBooking', body.args && body.args.requestId, function () {
    return logConsole_('updateBooking', body.id, updateBooking_(String(body.id || ''), body.args || {}));
  });
  if (body.op === 'updateRequest') return consoleOnce_('updateRequest', body.args && body.args.requestId, function () {
    return logConsole_('updateRequest', body.id, updateRequest_(String(body.id || ''), body.args || {}));
  });
  if (body.op === 'assignNumber') return consoleOnce_('assignNumber', body.args && body.args.requestId, function () {
    return logConsole_('assignNumber', body.id, assignNumber_(String(body.id || '')));
  });
  if (body.op === 'indexRefs') return consoleOnce_('indexRefs', body.args && body.args.requestId, function () {
    return indexRefs_(!(body.args && body.args.dryRun === false));
  });
  // Logged inside consoleOnce_, so a retry that only replays the stored result is not logged again.
  if (body.op === 'block') return consoleOnce_('block', body.args && body.args.requestId, function () {
    return logConsole_('block', '', closeDates_(body.args || {}));
  });
  // Both run once per requestId too: a retried "extend" must not add the hours twice.
  if (body.op === 'unblock') return consoleOnce_('unblock', body.args && body.args.requestId, function () {
    return logConsole_('unblock', body.id, reopenDates_(String(body.id || '')));
  });
  if (body.op === 'extendHold') return consoleOnce_('extendHold', body.args && body.args.requestId, function () {
    return logConsole_('extendHold', body.id, extendHold_(String(body.id || ''), body.args || {}));
  });
  if (body.op === 'cancelBooking') return consoleOnce_('cancelBooking', body.args && body.args.requestId, function () {
    return logConsole_('cancelBooking', body.id, cancelBooking_(String(body.id || ''), body.args || {}));
  });
  // Payments (Payments.js). The requestId is required: it is the ledger row's id, so the ledger's own
  // duplicate check works even when consoleOnce_'s cached answer has expired.
  if (body.op === 'addPayment' || body.op === 'voidPayment') {
    var payOp = body.op;
    var payArgs = body.args || {};
    if (!/^[\w-]{8,64}$/.test(String(payArgs.requestId || ''))) return { ok: false, error: 'bad_request' };
    return consoleOnce_(payOp, payArgs.requestId, function () {
      return logConsole_(payOp, body.id, payOp === 'addPayment' ? addPayment_(String(body.id || ''), payArgs) : voidPayment_(String(body.id || ''), payArgs));
    });
  }
  // The bride agreement (Agreement.js). Kept apart from the other ops; results carry no signing link
  // except the WhatsApp link the owner opens, so they are logged by the functions, not logConsole_.
  var agreed = agreementConsoleCall_(body);
  if (agreed) return agreed;
  // The prices screen (Prices.js).
  var priced = pricesConsoleCall_(body);
  if (priced) return priced;
  if (body.op === 'logoutAll') {
    var props = PropertiesService.getScriptProperties();
    props.setProperty(CONSOLE_SESSION_VERSION_KEY, String(Number(props.getProperty(CONSOLE_SESSION_VERSION_KEY) || 1) + 1));
    logEvent_('console.logout_all', {}, 'console');
    return { ok: true, loggedOut: true };
  }
  return { ok: false, error: 'bad_request' };
}

/**
 * Logs a console write's outcome and returns the result unchanged. The log keeps only its
 * allowlisted fields (EventLog.js), so the guest's name and the WhatsApp link stay out.
 */
function logConsole_(op, id, result) {
  var fields = {};
  Object.keys(result || {}).forEach(function (k) {
    fields[k] = result[k];
  });
  if (!fields.id && id) fields.id = String(id);
  if (result && result.fee && typeof result.fee === 'object') {
    fields.fee = result.fee.fee;
    fields.band = result.fee.band;
  }
  logEvent_('console.' + op, fields, 'console');
  return result;
}

/**
 * CONFIG.consolePasswordHash is "salt$hash": web-safe base64 of HMAC-SHA256 over the password, keyed
 * with the salt and the HMAC secret (deploy.py --set-console-password makes it). After
 * CONSOLE_MAX_FAILS wrong passwords, logins pause for CONSOLE_LOCK_SECONDS. Apps Script cannot see
 * who is calling, so the pause applies to everyone; the sheet and the email links still work.
 */
function consoleLogin_(password) {
  var stored = String(CONFIG.consolePasswordHash || '');
  var salt = stored.split('$')[0];
  if (!salt || stored.indexOf('$') < 0) return { ok: false, error: 'not_configured' };
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get(CONSOLE_FAILS_KEY) || 0);
  if (fails >= CONSOLE_MAX_FAILS) {
    countLogNoise_('console.login_locked');
    return { ok: false, error: 'locked', minutes: CONSOLE_LOCK_SECONDS / 60 };
  }
  var hash = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(String(password || ''), salt + CONFIG.hmacSecret)).replace(/=+$/, '');
  if (salt + '$' + hash !== stored) {
    cache.put(CONSOLE_FAILS_KEY, String(fails + 1), CONSOLE_LOCK_SECONDS);
    logEvent_('console.login_failed', { result: fails + 1 >= CONSOLE_MAX_FAILS ? 'locked' : '' }, 'console');
    return { ok: false, error: 'wrong_password', attemptsLeft: CONSOLE_MAX_FAILS - fails - 1 };
  }
  cache.remove(CONSOLE_FAILS_KEY);
  logEvent_('console.login', {}, 'console');
  var payload = sessionVersion_() + '.' + Date.now().toString(36) + '.' + Utilities.getUuid().slice(0, 8);
  return { ok: true, token: payload + '.' + sign_('session:' + payload) };
}

/**
 * What every current token must name: the "log out everywhere" counter and the password's salt. A
 * new password (deploy.py --set-console-password, which makes a new salt) therefore logs out every
 * device, as does bumping the counter.
 */
function sessionVersion_() {
  var counter = PropertiesService.getScriptProperties().getProperty(CONSOLE_SESSION_VERSION_KEY) || '1';
  return 'v' + counter + '-' + String(CONFIG.consolePasswordHash || '').split('$')[0].replace(/[^\w]/g, '');
}

/** A token is "<version>.<issued>.<nonce>.<signature>" and is valid while its version is current. */
function validSession_(token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 4) return false;
  var payload = parts.slice(0, 3).join('.');
  if (!validSig_('session:' + payload, parts[3])) return false;
  return parts[0] === sessionVersion_();
}

/**
 * Everything the console shows. Each pending request carries the nights that now block it (other
 * bookings, channel bookings and active holds), so the console can refuse approval the way the
 * decision page does.
 */
function consoleOverview_() {
  var data = adminData_();
  var overviewPrices = currentPrices_('');
  var now = Date.now();
  var fixed = data.lists.bookings.concat(data.lists.channels).map(itemSpanEvent_);
  var holds = data.lists.requests.filter(function (item) {
    var props = eventProps_(item);
    return props.status === 'pending' && isHoldActive(props.createdAt, now);
  });
  data.requests.forEach(function (r) {
    var others = fixed.concat(
      holds
        .filter(function (item) {
          return item.iCalUID !== r.id;
        })
        .map(itemSpanEvent_)
    );
    r.conflicts = spanConflicts(others, storedFootprint(r, r.start, r.end));
  });
  var props = PropertiesService.getScriptProperties();
  return {
    ok: true,
    today: data.today,
    generatedAt: new Date().toISOString(),
    holdHours: HOLD_HOURS,
    // For the console's closing form: the reasons and hold lengths it offers, and the prices it
    // uses to suggest a phone booking's price (the backend stores whatever price is entered).
    blockReasons: BLOCK_REASONS,
    holdChoices: HOLD_CHOICES,
    // `prices` stays the flat key → price map (the console live before a merge reads it); the
    // console prices with `priceList` (shared/rules.js quoteStay).
    prices: overviewPrices.prices ? overviewPrices.prices.base : null,
    priceList: overviewPrices.prices,
    requests: data.requests,
    decisions: data.decisions,
    bookings: data.bookings,
    channels: data.channels,
    // The ledger could not be read: the lists show no payment labels, and say so.
    paymentsError: data.paymentsError,
    health: {
      staging: CONFIG.testHooks === true,
      mirrorsRefreshedAt: props.getProperty(MIRRORS_REFRESHED_KEY) || '',
      mirrorsCheckedAt: props.getProperty(MIRRORS_CHECKED_KEY) || '',
      pricesVersion: overviewPrices.version,
      // The WhatsApp bot's last status report (BotStatus.js), or null before the first one.
      bot: botStatusForConsole_(),
      // The ground-truth folder's daily check (GtCheck.js): open differences and the last run, or null.
      gtCheck: gtCheckForConsole_(),
      triggers: ScriptApp.getProjectTriggers().map(function (tr) {
        return tr.getHandlerFunction();
      }),
    },
  };
}

/**
 * Staging only (CONFIG.testHooks): Google fires onEdit only for edits typed in the Sheets UI, never for
 * API edits, so the regression suite makes its edit through the Sheets API and then hands that cell
 * to the real handler here. `expectId` is the request the suite saw in that row: a rebuild may have
 * moved another request there since, and onSheetEdit then decides nothing (`mismatch`). The answer's
 * `branch` is the way onSheetEdit went. The handler shows no toast when run from here (`testHook`:
 * a toast throws inside the web app); should it still throw after choosing its branch, the branch it
 * reached is answered with the error, since what it did stands.
 * With a `requestId` it runs once, like consoleOnce_: a retry after a lost answer gets the first
 * result instead of handling a cell the first run already unticked.
 */
function testFireSheetEdit_(row, expectId, requestId) {
  var key = /^[\w-]{8,64}$/.test(String(requestId || '')) ? 'test:sheetEdit:' + requestId : '';
  var cache = CacheService.getScriptCache();
  if (key) {
    var claim = userLock_('testFireSheetEdit');
    claim.waitLock(10000);
    try {
      var previous = cache.get(key);
      if (previous && previous !== IN_PROGRESS) timingReplayed_();
      if (previous) return previous === IN_PROGRESS ? { ok: false, error: IN_PROGRESS } : JSON.parse(previous);
      cache.put(key, IN_PROGRESS, 300);
    } finally {
      claim.releaseLock();
    }
  }
  // Until the handler is entered nothing has changed: a throw frees the requestId for a retry, as in
  // consoleOnce_. Once it was entered, what it did stands, and the answer says how far it got.
  var entered = false;
  var branch;
  var error;
  var confirmTicked = null;
  try {
    var sheet = SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(ADMIN_TABS.requests);
    var range = sheet.getRange(Number(row), CONFIRM_COL);
    sheetEditBranch_ = '';
    entered = true;
    try {
      branch = onSheetEdit({ range: range, testExpectId: expectId ? String(expectId) : '', testHook: true });
    } catch (err) {
      error = String((err && err.message) || err).slice(0, 300);
      branch = sheetEditBranch_ || 'error';
    }
    confirmTicked = range.getValue() === true;
  } catch (err) {
    if (!entered) {
      if (key) cache.remove(key);
      throw err;
    }
    error = error || String((err && err.message) || err).slice(0, 300);
  }
  var result = { ok: true, branch: branch || 'ignored', confirmTicked: confirmTicked };
  if (error) result.error = error;
  if (key) cache.put(key, JSON.stringify(result), 3600);
  return result;
}

/** The branch onSheetEdit has taken so far in this execution, for the staging hook (above). */
var sheetEditBranch_ = '';

/**
 * Installable trigger on the admin sheet: ticking ביצוע runs the action chosen in פעולה. Returns the
 * branch it took (ignored, not_ticked, no_id, mismatch, no_action, refused, decided), which only the
 * staging hook reads. `e.testExpectId` is read only on staging (the hook's event object); Google's
 * own events never carry it.
 */
function onSheetEdit(e) {
  setHistoryActor_('גיליון');
  if (!e || !e.range || typeof e.range.getSheet !== 'function') return 'ignored';
  var sheet = e.range.getSheet();
  var ss = sheet.getParent();
  if (ss.getId() !== CONFIG.adminSheetId || sheet.getName() !== ADMIN_TABS.requests) return 'ignored';
  if (e.range.getColumn() !== CONFIRM_COL || e.range.getNumRows() !== 1 || e.range.getRow() < 2) return 'ignored';
  if (e.range.getValue() !== true) return 'not_ticked';
  var expectId = CONFIG.testHooks === true && e.testExpectId ? String(e.testExpectId) : '';
  // Staging's test hook runs this inside the web app, where a toast throws ("Cannot call
  // SpreadsheetApp.showNotification() from this context"): there it shows none. Real edits always do.
  var toast = CONFIG.testHooks === true && e.testHook === true ? function () {} : function (text, title, seconds) {
    ss.toast(text, title, seconds);
  };

  var row = sheet.getRange(e.range.getRow(), 1, 1, ID_COL).getValues()[0];
  var id = row[ID_COL - 1];
  var choice = row[ACTION_COL - 1];
  if (!id) {
    e.range.setValue(false);
    return 'no_id';
  }
  if (expectId && String(id) !== expectId) {
    // Staging only: the row holds another request now. Undo the suite's edit; it reads and retries.
    e.range.setValue(false);
    sheet.getRange(e.range.getRow(), ACTION_COL).setValue('');
    return 'mismatch';
  }
  if (choice !== ACTION_APPROVE && choice !== ACTION_DECLINE) {
    e.range.setValue(false);
    sheetEditBranch_ = 'no_action';
    toast('קודם בחרי "אישור" או "דחייה" בעמודת פעולה, ואז סמני ביצוע.', 'שורשים', 8);
    return 'no_action';
  }
  var result = decideAndRecord_(choice === ACTION_APPROVE ? 'approve' : 'decline', id, true, 'sheet');
  sheetEditBranch_ = result.ok ? 'decided' : 'refused';
  if (!result.ok) {
    e.range.setValue(false);
    var messages = { not_found: 'הבקשה כבר טופלה.', unavailable: 'חלק מהלילות כבר תפוסים, אי אפשר לאשר.', already_approved: 'הבקשה כבר אושרה וההזמנה ביומן; אי אפשר לדחות אותה מכאן. לביטול, או לשליחת סיכום ההזמנה: לשונית ההזמנות במסוף.' };
    toast(messages[result.error] || 'משהו השתבש, נסי שוב.', 'שורשים', 10);
    refreshMirrors_('sheet decision refused');
    return 'refused';
  }
  toast(
    result.result === 'approved'
      ? 'ההזמנה אושרה ועברה ללשונית הזמנות.' + (result.invited ? (result.emailed === true ? ' נשלח לאורח/ת סיכום הזמנה במייל.' : result.emailed === false ? ' סיכום ההזמנה לא נשלח; אפשר לשלוח שוב מהמסוף.' : ' לא ידוע אם סיכום ההזמנה נשלח; כדאי לבדוק בלשונית ההזמנות במסוף.') : '')
      : 'הבקשה נדחתה והתאריכים נפתחו.',
    'שורשים',
    8
  );
  return 'decided';
}

/**
 * Staging only (CONFIG.testHooks): the mirrors' rebuild, run now and synchronously instead of waiting
 * for the queued trigger. It takes the same mutex as the trigger, so it waits for a rebuild already
 * running and then makes its own; `refreshed` is false only when it could not (the suite retries).
 */
function testRefreshMirrors_() {
  var startedAt = Date.now();
  var refreshed = refreshMirrors_('test') === true;
  return { ok: true, refreshed: refreshed, startedAt: new Date(startedAt).toISOString(), ms: Date.now() - startedAt };
}

// ---------------------------------------------------------------------------
// Closing dates from the console (shared/rules.js validateBlock). A closing is an all-day event in
// the bookings calendar, the calendar every reader already treats as taken, so the website, the
// console, the admin sheet and any channel feed built from that calendar see it with no extra wiring.
// Its details are shared extended properties: source "console", kind, reason or guest, note, and
// for a hold its expiresAt.

/**
 * Runs a console write once per requestId, like createRequest_: the page retries when Google loses
 * an answer, and a retry must not close the dates twice. Without a requestId it just runs.
 */
function consoleOnce_(op, requestId, fn) {
  var key = /^[\w-]{8,64}$/.test(String(requestId || '')) ? 'console:' + op + ':' + requestId : '';
  if (!key) return fn();
  var cache = CacheService.getScriptCache();
  var claim = userLock_('consoleOnce');
  claim.waitLock(10000);
  try {
    var previous = cache.get(key);
    if (previous && previous !== IN_PROGRESS) timingReplayed_();
    if (previous) return previous === IN_PROGRESS ? { ok: false, error: IN_PROGRESS } : JSON.parse(previous);
    cache.put(key, IN_PROGRESS, 300);
  } finally {
    claim.releaseLock();
  }
  var result;
  try {
    result = fn();
  } catch (err) {
    cache.remove(key);
    throw err;
  }
  cache.put(key, JSON.stringify(result), 3600);
  return result;
}

/**
 * The event that stores a validated closing. A manual (phone) booking also stores its `pricing` (P5
 * shape, from createPricing) and its origin, all private.
 */
function closingEvent_(c, ref, pricing) {
  var props = { source: 'console', kind: c.kind, createdAt: new Date().toISOString() };
  // The note is a private property: Google copies shared properties to invited guests' events. A phone
  // booking's note is its internal note (P4); closings and holds keep `note`.
  var priv = c.note ? (c.kind === 'phone' ? { internalNote: c.note } : { note: c.note }) : {};
  if (c.kind === 'block') {
    props.reason = c.reason;
    return { summary: '🔒 סגור · ' + c.reason, description: [c.note, 'נסגר מהמסוף'].filter(Boolean).join('\n'), start: { date: c.start }, end: { date: c.end }, transparency: 'opaque', extendedProperties: { shared: props, private: priv } };
  }
  if (c.kind === 'hold') {
    props.expiresAt = new Date(Date.now() + c.hours * 3600 * 1000).toISOString();
    if (c.name) props.holder = c.name;
    return {
      summary: '⏳ שמירה זמנית' + (c.name ? ' · ' + c.name : ''),
      description: [c.note, 'נפתח לבד ב-' + fmt_(new Date(props.expiresAt), 'dd.MM.yyyy HH:mm')].filter(Boolean).join('\n'),
      start: { date: c.start },
      end: { date: c.end },
      extendedProperties: { shared: props, private: priv },
    };
  }
  // A phone booking is stored like an approved website booking, so every view treats it as one. The
  // guest may be invited, so the title and description are guest-safe; the note stays in the properties.
  var wedding = STAY_TYPES[c.stayType].wedding;
  var req = {
    stayType: c.stayType,
    checkIn: wedding ? addDays(c.end, -1) : c.start,
    checkOut: c.end,
    start: c.start,
    end: c.end,
    nights: stayNights(c.stayType, c.start, c.end),
    adults: c.adults,
    participants: c.participants || 0,
    name: c.name,
    phone: c.phone,
    email: c.email,
    notes: '',
    // A console booking's estimate is its agreed price (older readers and the WhatsApp texts use it).
    estimate: pricing ? Number(pricing.final) || 0 : c.price,
    ref: ref,
  };
  // Private: the guest may be invited, and attendees can see shared properties. The ref is an index.
  priv.request = splitRequest_(req).request;
  if (ref) priv.ref = String(ref);
  if (pricing) priv.pricing = JSON.stringify(pricing);
  // Where it came from: kept only for WhatsApp and other sources; a phone booking needs none.
  if (c.origin && c.origin !== 'phone') priv.origin = c.origin;
  if (c.originNote) priv.originNote = c.originNote;
  var booking = {
    summary: 'שורשים · ' + c.name,
    description: guestDescription_(req),
    location: ADDRESS,
    start: { date: c.start },
    end: { date: c.end },
    extendedProperties: { shared: props, private: priv },
  };
  if (c.email) booking.attendees = [{ email: c.email }];
  return booking;
}

/**
 * The console's "close dates": validates, refuses nights already taken (bookings, channel bookings,
 * active request holds and console holds), creates the event under the script lock, and rewrites
 * the website's availability snapshot before answering, so the site shows the nights as taken
 * within about a minute. args.replaceId turns that console hold into this closing.
 * A manual booking (kind phone, "הזמנה ידנית" since P5) is priced here: the typed price, or with
 * args.useListPrice the list's own quote for the stay, as the agreed base, less the discount. The
 * price list is read before the script lock (currentPrices_ may take it).
 */
function closeDates_(args) {
  var check = validateBlock(args, today_());
  if (!check.ok) return { ok: false, error: 'invalid', fields: check.errors };
  var c = check.value;
  var pricing = null;
  if (c.kind === 'phone') {
    var base = c.price;
    if (c.useListPrice) {
      var quoted = stayQuote(currentPrices_('').prices, { stayType: c.stayType, checkIn: STAY_TYPES[c.stayType].wedding ? addDays(c.end, -1) : c.start, checkOut: c.end, adults: c.adults }, { start: c.start, end: c.end });
      // No list to quote from (or no list price for the package): refused, so the owner types one.
      if (!quoted || quoted.price === null) return { ok: false, error: 'price_needed' };
      base = quoted.price;
    }
    pricing = createPricing(base, c.discountPct);
    if (pricing.final !== null && pricing.final > PHONE_PRICE_MAX) return { ok: false, error: 'invalid', fields: { price: 'invalid' } };
  }
  var replace = String(args.replaceId || '');
  var replaced = null;
  var lock = scriptLock_('closeDates');
  lock.waitLock(20000);
  var created;
  try {
    if (replace) {
      replaced = findBooking_(replace);
      var rp = replaced ? eventProps_(replaced) : {};
      if (!replaced || rp.source !== 'console' || rp.kind !== 'hold') return { ok: false, error: 'not_found' };
    }
    var conflicts = conflictsFor_(closingFootprint_(c), { expireStale: true, excludeId: replace || undefined });
    if (conflicts.length) return { ok: false, error: 'unavailable', nights: conflicts };
    var ref = c.kind === 'phone' ? newRef_() : '';
    var event = closingEvent_(c, ref, pricing);
    assertEventFits_(event);
    var query = { fields: 'id,iCalUID', sendUpdates: c.kind === 'phone' && c.email ? 'all' : 'none' };
    created = calendarCall_(calendarRequest_('bookings', 'post', '', query, event));
    if (replaced) calendarCall_(calendarRequest_('bookings', 'delete', '/' + encodeURIComponent(replaced.id), { sendUpdates: 'none' }));
    invalidateAvailability_();
  } finally {
    lock.releaseLock();
  }
  var snapshot = refreshSnapshotQuietly_();
  scheduleMirrorRefresh_();
  var result = { ok: true, result: c.kind === 'phone' ? 'booked' : c.kind === 'hold' ? 'held' : 'blocked', id: created.iCalUID, kind: c.kind, start: c.start, end: c.end, nights: c.kind === 'phone' ? stayNights(c.stayType, c.start, c.end) : c.nights, snapshot: snapshot };
  if (c.kind === 'phone') result.stay = closingSpan_(c);
  if (c.kind === 'hold') result.expiresAt = event.extendedProperties.shared.expiresAt;
  if (c.kind === 'phone') {
    // The origin's kind only, never its note (the note may name someone).
    historyAdd_(ref, created.iCalUID, 'הזמנה ידנית נשמרה', 'מקור', '', ORIGINS[c.origin] || ORIGINS.phone);
    if (c.email) historyAdd_(ref, created.iCalUID, 'זימון ליומן נשלח');
    result.ref = ref;
    result.invited = !!c.email;
    var phoneDates = STAY_TYPES[c.stayType].label + ', ' + stayDatesShort_({ stayType: c.stayType, checkIn: STAY_TYPES[c.stayType].wedding ? addDays(c.end, -1) : c.start, checkOut: c.end });
    // The facts and a friendly line (guest communication stays clean, user decision 15.12.2026).
    // With a price the booking is set; without one the dates are held, as the summary email says too:
    // both from the price stored, not the typed field.
    var stored = priceOf_(requestOf_(event.extendedProperties.private), { source: 'console', pricing: event.extendedProperties.private.pricing });
    result.priceNow = stored.amount;
    result.priceAgreed = stored.agreed;
    result.whatsapp = waLink_(c.phone, stored.agreed
      ? 'שלום ' + c.name + ', ההזמנה שלכם בשורשים נקבעה (' + phoneDates + '). מחכים לכם!'
      : 'שלום ' + c.name + ', שמרנו עבורכם את התאריכים בשורשים (' + phoneDates + '). מחכים לכם!');
    // The summary only when the owner ticked it; an older console page sends no flag and gets none.
    if (c.email && args.sendSummary === true) {
      // From the event body just written: a re-read that fails must not turn a saved booking into an error.
      // Its id goes with it, so the summary's history row belongs to this booking.
      event.iCalUID = created.iCalUID;
      var sent = sendBookingSummary_(event, 'console');
      result.emailed = !!sent.emailed;
      if (!sent.emailed) result.emailError = sent.error || 'send';
    }
  }
  return result;
}

/** Rewrites the availability snapshot now; a failure only means waiting for the queued refresh. */
function refreshSnapshotQuietly_() {
  try {
    refreshAvailabilitySnapshot_();
    return true;
  } catch (err) {
    console.error('snapshot refresh after a console change failed; the queued refresh will retry', err);
    return false;
  }
}

/** What an attendee entry holds, as far as this app writes the list back. */
var ATTENDEE_FIELDS = 'email,responseStatus,displayName,optional,additionalGuests,comment';

/** The bookings-calendar event with this iCalUID, or null. */
function findBooking_(id) {
  if (!id) return null;
  // Whole attendee entries: an edit writes the list back (P5), and must not strip the others' answers.
  var page = calendarCall_(calendarRequest_('bookings', 'get', '', { iCalUID: id, showDeleted: 'false', fields: 'items(id,iCalUID,status,summary,description,created,start,end,extendedProperties,attendees(' + ATTENDEE_FIELDS + '),recurrence,recurringEventId)' }));
  return (page.items || []).filter(function (item) {
    return item.status !== 'cancelled';
  })[0] || null;
}

/**
 * Console closings and holds can be reopened from the console. Everything else is refused: website
 * and phone bookings are cancelled instead (cancelBooking_), which logs them and lets the owner
 * choose whether Google tells the guest; a manual event made in Google Calendar may be a guest's
 * stay; and a recurring event would go as a whole series.
 */
function isReopenable_(item, props) {
  if (item.recurrence || item.recurringEventId) return false;
  return props.source === 'console' && (props.kind === 'block' || props.kind === 'hold');
}

/**
 * Website and phone bookings can be cancelled from the console. Closings and holds are reopened
 * instead; a manual event made in Google Calendar is changed there (it may not be a stay at all), and
 * a recurring event would go as a whole series. Channel bookings are not in this calendar: they are
 * cancelled on the booking site, or the next import would bring them back.
 */
function isCancellable_(item, props) {
  if (item.recurrence || item.recurringEventId) return false;
  return props.source === 'website' || (props.source === 'console' && props.kind === 'phone');
}

/** The local date a booking was confirmed: when its event was made (approval, or the phone booking). */
function bookingConfirmed_(item, props) {
  var at = Date.parse(props.createdAt || item.created || '');
  return isNaN(at) ? '' : fmt_(new Date(at), 'yyyy-MM-dd');
}

/** The fee the terms set for cancelling now, by the guest and by us (shared/rules.js cancellationFee). */
function cancelFees_(startsAt, confirmed, nowLocal, price) {
  var fee = function (by) {
    return zeroPriceFee_(cancellationFee({ startsAt: startsAt, confirmed: confirmed, now: nowLocal, price: Number(price) || 0, by: by }), price);
  };
  return { guest: fee('guest'), us: fee('us') };
}

/**
 * cancellationFee reads a price of 0 as "no price" (no amount); a booking priced at 0 (a 100%
 * discount) owes a fee of 0, which the console and the ביטולים line say.
 */
function zeroPriceFee_(fee, price) {
  if (price === 0 && fee.fee === null) fee.fee = 0;
  return fee;
}

var CANCEL_BY = { guest: 'האורח', us: 'אנחנו' };
var CANCEL_LOG_PROTECTION = 'יומן ביטולים: נכתב רק מהמסוף, ואינו נכתב מחדש מהיומנים.';
var FEE_BAND_LABELS = { ours: 'ללא (ביטול שלנו)', free: 'ללא חיוב', quarter: '25%', half: '50%', full: '100%', statutory: 'לפי החוק: 5% או 100 ₪, הנמוך' };

/** The fee as the log and the owner read it: the band, and the amount when the price is known. */
function feeText_(fee) {
  return FEE_BAND_LABELS[fee.band] + (fee.fee === null ? '' : ' · ₪' + Number(fee.fee).toLocaleString('en-US'));
}

/**
 * Cancels a website or phone booking: logs it in ביטולים, then deletes its event. args.by is 'guest'
 * or 'us'; args.notify must be given as true or false, because the owner decides each time whether
 * Google emails the guest a cancellation (it only can when the booking has an email). The log line
 * is written first, so a cancelled booking always has its record (see the delete's error handling).
 * A stay that has started (check-in time on its first night, stayStartsAt) is refused; shortening
 * one is a separate feature. The price is the booking's (priceOf_): agreed, or the site's estimate,
 * which the console and the log say.
 */
function cancelBooking_(id, args) {
  args = args || {};
  if (args.by !== 'guest' && args.by !== 'us') return { ok: false, error: 'invalid', fields: { by: 'invalid' } };
  if (typeof args.notify !== 'boolean') return { ok: false, error: 'invalid', fields: { notify: 'required' } };
  var reason = String(args.reason || '').trim();
  if (reason.length > NOTES_MAX) return { ok: false, error: 'invalid', fields: { reason: 'too_long' } };
  if (!CONFIG.adminSheetId) return { ok: false, error: 'not_configured' };
  // What was paid, read from the ledger before the lock (a snapshot for the line; the card shows the
  // paid total now). A failed read never blocks the cancellation: the cell is left blank.
  var paidAtCancel = '';
  try {
    paidAtCancel = paidOf(paymentsFor_(readPayments_(), String(id || '')));
  } catch (payErr) {
    console.error('payments not read for the cancellation line', payErr);
  }
  var lock = scriptLock_('cancelBooking');
  lock.waitLock(20000);
  var item, props, req, range, fee, emailed, price;
  try {
    item = findBooking_(id);
    if (!item) return { ok: false, error: 'not_found' };
    props = eventProps_(item);
    if (!isCancellable_(item, props)) return { ok: false, error: 'not_cancellable' };
    range = itemRange_(item);
    req = requestOf_(props);
    var nowLocal = fmt_(new Date(), "yyyy-MM-dd'T'HH:mm");
    var startsAt = itemSpanEvent_(item).start;
    if (nowLocal >= startsAt) return { ok: false, error: 'started' };
    var confirmed = bookingConfirmed_(item, props);
    price = priceOf_(req, props);
    fee = zeroPriceFee_(cancellationFee({ startsAt: startsAt, confirmed: confirmed, now: nowLocal, price: price.amount || 0, by: args.by }), price.amount);
    emailed = args.notify && (item.attendees || []).length > 0;
    var log = cancellationsLog_();
    log.appendRow([
      text_(fmt_(new Date(), 'dd.MM.yyyy HH:mm')),
      text_(req.ref),
      text_(req.name || item.summary),
      text_(req.phone),
      text_(req.email),
      STAY_TYPES[req.stayType] ? STAY_TYPES[req.stayType].label : '',
      whenCells_(item)[0],
      whenCells_(item)[1],
      stayedNights_(req, range),
      text_(cancelPriceCell_(price, pricingOf_(props))),
      confirmed ? text_(heDate_(confirmed)) : '',
      CANCEL_BY[args.by],
      text_(feeText_(fee)),
      text_(reason),
      emailed ? 'נשלח' : (item.attendees || []).length ? 'לא נשלח' : 'אין מייל',
      text_(item.iCalUID),
      // P6, as digits: the price used, the fee fixed now (the free bands are 0 whatever the price),
      // and what was paid.
      text_(price.amount === null ? '' : String(price.amount)),
      // A price of 0 (a 100% discount) is a fee of 0 too, though cancellationFee gives no amount without a price.
      text_(fee.band === 'ours' || fee.band === 'free' || price.amount === 0 ? '0' : fee.fee === null ? '' : String(fee.fee)),
      text_(paidAtCancel === '' ? '' : String(paidAtCancel)),
    ]);
    var row = log.getLastRow();
    try {
      calendarCall_(calendarRequest_('bookings', 'delete', '/' + encodeURIComponent(item.id), { sendUpdates: emailed ? 'all' : 'none' }));
    } catch (err) {
      // An error does not prove the event survived: Google may have deleted it and then answered
      // 5xx, timed out, or said 404/410 to a delete that already happened. Only an event that is
      // still there undoes the line; one that is gone was cancelled, so its line stays. When neither
      // is known, the line stays marked for checking: a line too many beats a cancellation without one.
      var survived;
      try {
        survived = !!findBooking_(id);
      } catch (checkErr) {
        survived = null;
      }
      if (survived === true) {
        log.deleteRow(row);
        throw err;
      }
      if (survived === null) {
        log.getRange(row, 1).setValue(text_(fmt_(new Date(), 'dd.MM.yyyy HH:mm') + ' · לא ודאי: לבדוק ביומן'));
        historyAdd_(String(props.ref || req.ref || ''), item.iCalUID, 'בוטלה (לא ודאי)', 'מצב', 'מאושרת', 'בוטלה?');
        throw err;
      }
      console.warn('the delete reported an error but the event is gone; the cancellation stands', err);
    }
    invalidateAvailability_();
    historyAdd_(String(props.ref || req.ref || ''), item.iCalUID, 'בוטלה', 'מצב', 'מאושרת', 'בוטלה (' + CANCEL_BY[args.by] + ')');
    if (emailed) historyAdd_(String(props.ref || req.ref || ''), item.iCalUID, 'הודעת ביטול נשלחה ביומן Google');
  } finally {
    lock.releaseLock();
  }
  // The bride agreement, read with the booking inside the lock, is dealt with after it (Agreement.js).
  try {
    agreementOnBookingCancelled_(props);
  } catch (agreementErr) {
    console.error('agreement after cancel', agreementErr);
    logEvent_('error', { where: 'agreementOnBookingCancelled', message: logMessage_(agreementErr) });
  }
  var snapshot = refreshSnapshotQuietly_();
  scheduleMirrorRefresh_();
  var name = req.name || item.summary || '';
  // Wedding packages are named by the wedding date, as in the approval message.
  var dates = STAY_TYPES[req.stayType] && STAY_TYPES[req.stayType].wedding ? stayDatesShort_(req, range) : heDate_(range.start) + '–' + heDate_(range.end);
  var text = args.by === 'us'
    ? 'שלום ' + name + ', לצערנו נאלצנו לבטל את ההזמנה שלך בשורשים (' + dates + '). נשמח לתאם מועד אחר, או להחזיר את מלוא התשלום.'
    : 'שלום ' + name + ', ההזמנה שלך בשורשים (' + dates + ') בוטלה לבקשתך.';
  return {
    ok: true,
    result: 'cancelled',
    id: id,
    ref: req.ref || '',
    name: name,
    start: range.start,
    end: range.end,
    nights: stayedNights_(req, range),
    stay: stayOf_(item),
    by: args.by,
    emailed: emailed,
    fee: fee,
    feeText: feeText_(fee),
    estimated: price.amount !== null && !price.agreed,
    paid: paidAtCancel === '' ? null : paidAtCancel,
    snapshot: snapshot,
    whatsapp: req.phone ? waLink_(req.phone, text) : '',
  };
}

/**
 * The ביטולים line's price cell (its column stays as it was): "₪N (מוסכם)", with the discount noted
 * when there is one, or "₪N (הערכה)" for a price not agreed (since 19.12.2026 an approved website
 * booking's estimate is agreed, so this is a phone booking's list quote); empty without a price.
 */
function cancelPriceCell_(price, pricing) {
  if (price.amount === null) return '';
  var pct = pricing && Number(pricing.discountPct) > 0 ? Number(pricing.discountPct) : 0;
  return '₪' + Number(price.amount).toLocaleString('en-US') + (price.agreed ? ' (מוסכם' + (pct ? ', הנחה ' + pct + '%' : '') + ')' : ' (הערכה)');
}

/**
 * The ביטולים tab, made with its header the first time it is needed (setup also makes it). On an
 * existing tab, header cells a newer version added (P6's Q–S) are written when missing: headers only,
 * never data, so production gets them without a setup run.
 */
function cancellationsLog_() {
  var ss = SpreadsheetApp.openById(CONFIG.adminSheetId);
  var sheet = ss.getSheetByName(ADMIN_TABS.cancellations);
  if (sheet) {
    fillCancelHeader_(sheet);
    return sheet;
  }
  sheet = adminTab_(ss, ADMIN_TABS.cancellations, CANCEL_COLUMNS);
  var protection = sheet.protect().setDescription(CANCEL_LOG_PROTECTION);
  protection.removeEditors(protection.getEditors());
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  return sheet;
}

/** Writes the missing header cells of the ביטולים tab (adding columns if the tab is too narrow). */
function fillCancelHeader_(sheet) {
  var width = CANCEL_COLUMNS.length;
  if (sheet.getMaxColumns() < width) sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
  var header = sheet.getRange(1, 1, 1, width).getDisplayValues()[0];
  header.forEach(function (cell, i) {
    if (cell === '') sheet.getRange(1, i + 1).setValue(CANCEL_COLUMNS[i]).setFontWeight('bold').setBackground('#F3ECE0');
  });
}

/** Staging only (CONFIG.testHooks): removes the suite's lines (names carrying `tag`) from ביטולים. */
function testPruneCancellations_(tag) {
  tag = String(tag || '');
  if (tag.length < 4 || !CONFIG.adminSheetId) return { ok: true, removed: 0 };
  var sheet = SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(ADMIN_TABS.cancellations);
  if (!sheet || sheet.getLastRow() < 2) return { ok: true, removed: 0 };
  var names = sheet.getRange(2, 3, sheet.getLastRow() - 1, 1).getValues();
  var removed = 0;
  // Bottom up, so the rows still to check keep their numbers.
  for (var i = names.length - 1; i >= 0; i--) {
    if (String(names[i][0]).indexOf(tag) !== -1) {
      sheet.deleteRow(i + 2);
      removed++;
    }
  }
  return { ok: true, removed: removed };
}

/** Reopens a console closing or hold by deleting its event. */
function reopenDates_(id) {
  var lock = scriptLock_('reopenDates');
  lock.waitLock(20000);
  try {
    var item = findBooking_(id);
    if (!item) return { ok: false, error: 'not_found' };
    if (!isReopenable_(item, eventProps_(item))) return { ok: false, error: 'is_booking' };
    calendarCall_(calendarRequest_('bookings', 'delete', '/' + encodeURIComponent(item.id), { sendUpdates: 'none' }));
    invalidateAvailability_();
  } finally {
    lock.releaseLock();
  }
  var range = itemRange_(item);
  var snapshot = refreshSnapshotQuietly_();
  scheduleMirrorRefresh_();
  return { ok: true, result: 'reopened', id: id, start: range.start, end: range.end, nights: range.nights, snapshot: snapshot };
}

/**
 * Gives a live console hold args.hours more, from its current end, up to HOLD_MAX_HOURS after it was
 * made. A hold that already ran out is not revived: its nights may have been requested since.
 */
function extendHold_(id, args) {
  var hours = Number(args.hours);
  if (!(hours >= 1 && hours <= HOLD_MAX_HOURS && Math.floor(hours) === hours)) return { ok: false, error: 'invalid' };
  var lock = scriptLock_('extendHold');
  lock.waitLock(20000);
  var until;
  try {
    var item = findBooking_(id);
    var props = item ? eventProps_(item) : {};
    if (!item || props.source !== 'console' || props.kind !== 'hold') return { ok: false, error: 'not_found' };
    var now = Date.now();
    var current = Date.parse(props.expiresAt);
    if (!(current > now)) return { ok: false, error: 'expired' };
    var created = Date.parse(props.createdAt);
    var cap = (isNaN(created) ? now : created) + HOLD_MAX_HOURS * 3600 * 1000;
    until = Math.min(current + hours * 3600 * 1000, cap);
    if (until <= current) return { ok: false, error: 'max_reached', expiresAt: props.expiresAt };
    var shared = (item.extendedProperties || {}).shared || {};
    shared.expiresAt = new Date(until).toISOString();
    calendarCall_(
      calendarRequest_('bookings', 'patch', '/' + encodeURIComponent(item.id), { fields: 'id', sendUpdates: 'none' }, {
        description: [props.note, 'נפתח לבד ב-' + fmt_(new Date(until), 'dd.MM.yyyy HH:mm')].filter(Boolean).join('\n'),
        extendedProperties: { shared: shared },
      })
    );
    invalidateAvailability_();
  } finally {
    lock.releaseLock();
  }
  scheduleMirrorRefresh_();
  return { ok: true, result: 'extended', id: id, expiresAt: new Date(until).toISOString() };
}

// ---------------------------------------------------------------------------
// Requests

var IN_PROGRESS = 'in_progress';

/**
 * Google sometimes loses a web app's response, even after the script has finished, so clients retry
 * with the same requestId. A retry that arrives while the first attempt is still running gets
 * in_progress; a later one gets the stored result. The work, including the one-time reCAPTCHA
 * check, runs only once.
 */
function createRequest_(body) {
  setHistoryActor_('אורח/ת (אתר)');
  var requestId = /^[\w-]{8,64}$/.test(String(body.requestId || '')) ? 'req:' + body.requestId : '';
  if (!requestId) return createRequestOnce_(body);
  var cache = CacheService.getScriptCache();
  // The user lock only guards this check-and-claim; the booking lock stays free for real work.
  var claim = userLock_('createRequest');
  claim.waitLock(10000);
  try {
    var previous = cache.get(requestId);
    if (previous && previous !== IN_PROGRESS) timingReplayed_();
    if (previous) return previous === IN_PROGRESS ? { ok: false, error: IN_PROGRESS } : JSON.parse(previous);
    cache.put(requestId, IN_PROGRESS, 300);
  } finally {
    claim.releaseLock();
  }
  var result;
  try {
    result = createRequestOnce_(body);
  } catch (err) {
    cache.remove(requestId);
    throw err;
  }
  cache.put(requestId, JSON.stringify(result), 3600);
  return result;
}

function createRequestOnce_(body) {
  // Honeypot field: bots get a plausible success and nothing is stored.
  if (body.website) {
    countLogNoise_('request.honeypot');
    return { ok: true, ref: honeypotRef_(), holdHours: HOLD_HOURS };
  }

  // Milliseconds per step, returned with the result so slow requests can be diagnosed.
  var timings = {};
  var started = Date.now();
  var last = started;
  function mark(step) {
    var now = Date.now();
    timings[step] = now - last;
    last = now;
  }

  // The current list from the web app's own copy, never a re-read on the caller's say. Only when the
  // copy is missing does currentPrices_ read the sheet here, at most once a minute.
  var priced = currentPrices_('');
  var check = validateRequest(body, today_(), priced.prices);
  if (!check.ok) {
    countLogNoise_('request.invalid');
    return { ok: false, error: 'invalid', fields: check.errors };
  }
  var req = check.value;
  mark('validate');

  if (CONFIG.recaptchaSecret && !verifyRecaptcha_(body.recaptchaToken)) {
    countLogNoise_('request.captcha');
    return { ok: false, error: 'captcha' };
  }
  mark('recaptcha');
  if (!withinRateLimit_(req.phone)) {
    countLogNoise_('request.rate_limited');
    return { ok: false, error: 'rate_limited' };
  }
  mark('rateLimit');

  // Minimums and changed prices, after reCAPTCHA and the rate limit (Prices.js).
  var priceCheck = requestPriceCheck_(body, req, priced);
  if (priceCheck.response) return priceCheck.response;
  var priceNote = priceCheck.note;

  var lock = scriptLock_('createRequestOnce');
  lock.waitLock(20000);
  mark('lockWait');
  var eventId;
  var conflicts;
  try {
    conflicts = conflictsFor_(requestFootprint(req), { expireStale: true });
    mark('conflictCheck');
    if (conflicts.length) return { ok: false, error: 'unavailable', nights: conflicts };
    req.ref = newRef_();
    // One createdAt for the event and its hold reminder.
    var createdAt = new Date().toISOString();
    eventId = calendarCall_(
      calendarRequest_('requests', 'post', '', { fields: 'iCalUID' }, {
        summary: '⏳ ' + req.name + ' · ' + STAY_TYPES[req.stayType].label,
        description: ownerLines_(req, check.campaign, priceNote).join('\n'),
        start: { date: req.start },
        end: { date: req.end },
        // The campaign tag is its own property, so it never grows the request's.
        extendedProperties: { shared: fittedProps_(requestProps_(req, check.campaign, createdAt)) },
      })
    ).iCalUID;
    mark('createEvent');
    try {
      reminderAdd_(eventId, req, createdAt);
    } catch (err) {
      console.error('hold reminder not scheduled', err);
    }
    invalidateAvailability_();
  } finally {
    lock.releaseLock();
    // Logged after the lock is released, so it never lengthens the booking's critical section.
    if (conflicts && conflicts.length) logEvent_('request.unavailable', { start: req.start, end: req.end, nights: req.nights, stayType: req.stayType }, 'guest');
  }
  historyAdd_(req.ref, eventId, 'בקשה נשלחה מהאתר');

  scheduleMirrorRefresh_();
  mark('scheduleRefresh');
  try {
    // Staging records it instead of sending it (Mail.js).
    notifyOwner_(eventId, req, check.campaign, priceNote);
  } catch (err) {
    console.error('owner notification failed', err);
  }
  mark('email');
  timings.total = Date.now() - started;
  console.log('request timings ' + JSON.stringify(timings));
  logEvent_('request.created', {
    ref: req.ref, id: eventId, start: req.start, end: req.end, nights: req.nights, stayType: req.stayType,
    adults: req.adults, participants: req.participants, estimate: req.estimate, ms: timings.total,
    campaignSource: check.campaign ? check.campaign.source || '' : '',
  }, 'guest');
  return { ok: true, ref: req.ref, holdHours: HOLD_HOURS, start: req.start, end: req.end, timings: timings };
}

/** A new booking number (Bookings.js): sequential digits, under the script lock the callers hold. */
function newRef_() {
  return nextBookingNumber_();
}

function verifyRecaptcha_(token) {
  if (!token) return false;
  var res = UrlFetchApp.fetch('https://www.google.com/recaptcha/api/siteverify', {
    method: 'post',
    payload: { secret: CONFIG.recaptchaSecret, response: token },
    muteHttpExceptions: true,
  });
  var data = JSON.parse(res.getContentText());
  timingRecaptcha_(data.score, data.action);
  // CONFIG.recaptchaMinScore defaults to 0.5. Staging sets 0: Google scores the test suite's
  // automated browser as a bot after a few runs, so there the token is still checked (genuine, this
  // site, this action) but the score is not. The production smoke test checks real scores.
  var minScore = CONFIG.recaptchaMinScore === '' || CONFIG.recaptchaMinScore == null ? 0.5 : Number(CONFIG.recaptchaMinScore);
  return data.success === true && (data.score == null || data.score >= minScore) && (!data.action || data.action === 'booking_request');
}

// Site-wide cap on booking requests per hour, across all guests. Switched off
// (0) on 2026-12-15: it guarded against a flood we have not had, and it
// blocked the staging tests. To restore it, set a number (it was 30). The
// per-phone cap below stays on.
var REQUESTS_PER_HOUR_ALL = 0;

function withinRateLimit_(phone) {
  var cache = CacheService.getScriptCache();
  var hourKey = 'rl:all:' + fmt_(new Date(), 'yyyyMMddHH');
  var phoneKey = 'rl:phone:' + whatsappNumber(phone);
  var counts = cache.getAll([hourKey, phoneKey]);
  var all = Number(counts[hourKey] || 0);
  var perPhone = Number(counts[phoneKey] || 0);
  if ((REQUESTS_PER_HOUR_ALL > 0 && all >= REQUESTS_PER_HOUR_ALL) || perPhone >= 5) return false;
  var updated = {};
  // The site-wide count is kept even while the cap is off, so it can be restored as is.
  updated[hourKey] = String(all + 1);
  updated[phoneKey] = String(perPhone + 1);
  // The hour key is unique per hour, so the longer lifetime does not stretch its window.
  cache.putAll(updated, 21600);
  return true;
}

// ---------------------------------------------------------------------------
// Text

/**
 * The stay's lines for guests and the owner. With `range` (the event's dates) the request is read as
 * its event says (requestAtEvent): the wedding date, arrival and departure the event has now, and
 * the real departure and night count of a package with nights added after it. Without one (request
 * texts, decisions, reminders) the request's own dates.
 */
function stayLines_(req, range) {
  var extra = range ? derivedNights(req, range) : 0;
  if (range) req = requestAtEvent(req, range);
  var nightsWord = function (n) {
    return n === 1 ? 'לילה אחד' : n + ' לילות';
  };
  // A package with nights after it leaves on the event's last day, at the wedding night's hour.
  var stretchedOut = extra ? 'עזיבה: ' + heDate_(range.end) + ' עד ' + WEDDING_NIGHT_CHECK_OUT + ' (' + nightsWord(stayNights(req.stayType, req.checkIn, '') + extra) + ')' : '';
  var lines = ['סוג האירוח: ' + STAY_TYPES[req.stayType].label];
  var h = stayHours(req.stayType);
  if (STAY_TYPES[req.stayType].wedding) {
    // A bride package's hours from the table (stayHours), counted from the wedding date.
    var w = req.checkIn;
    var arrive = heDate_(addDays(w, h.inDay)) + ' מ-' + (req.switchedAfterStart ? NIGHT_BEFORE_CHECK_IN : h.in);
    var leave = heDate_(addDays(w, h.outDay)) + ' עד ' + h.out;
    var own = stayNights(req.stayType, w, '');
    lines.push('תאריך החתונה: ' + heDate_(w));
    if (req.stayType === 'bride_day') {
      if (stretchedOut) {
        lines.push('התארגנות: ' + heDate_(w) + ' מ-' + h.in);
        lines.push(stretchedOut);
      } else lines.push('התארגנות: ' + heDate_(w) + ' מ-' + h.in + ' עד ' + h.out);
    } else {
      lines.push('הגעה: ' + arrive + ' (' + (h.inDay < 0 ? 'יום לפני החתונה' : 'יום החתונה') + ')');
      lines.push(stretchedOut || 'עזיבה: ' + leave + ' (' + (h.outDay > 0 ? 'למחרת החתונה, ' + (own === 2 ? 'שני לילות' : nightsWord(own)) : 'יום החתונה') + ')');
    }
  } else if (req.stayType === 'wedding_night') {
    // The suite is held from the check-in hour on the wedding day, even for a late arrival (G-HRS-02).
    lines.push('הגעה: ' + heDate_(req.checkIn) + ' מ-' + h.in + ' (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר)');
    lines.push('עזיבה: ' + heDate_(req.checkOut) + ' עד ' + h.out);
  } else {
    var nights = daysBetween(req.checkIn, req.checkOut);
    lines.push('הגעה: ' + heDate_(req.checkIn) + ' מ-' + hhmm(CHECK_IN_MINUTES));
    lines.push('עזיבה: ' + heDate_(req.checkOut) + ' עד ' + hhmm(CHECK_OUT_MINUTES) + ' (' + nightsWord(nights) + ')');
  }
  lines.push('מספר אורחים: ' + req.adults);
  if (req.participants) lines.push('משתתפי יום (כולל הכלה, מלוות ואנשי מקצוע): ' + req.participants);
  return lines;
}

/** The request event's properties: the request, its state, and the campaign tag when there is one. */
function requestProps_(req, campaign, createdAt) {
  // The notes are their own property, so a note full of quotes or line breaks can't push the request's
  // JSON past Google's 1024 characters; the ref is shared too, as an index for lookups.
  var parts = splitRequest_(req);
  var props = { request: parts.request, ref: String(req.ref || ''), createdAt: createdAt || new Date().toISOString(), status: 'pending' };
  if (parts.notes) props.notes = parts.notes;
  if (campaign) props.campaign = JSON.stringify(campaign);
  return props;
}

function ownerLines_(req, campaign, priceNote) {
  var lines = stayLines_(req);
  if (STAY_TYPES[req.stayType].wedding) {
    var fp = requestFootprint(req);
    var held = 'שמור ביומן: ' + heDate_(fp.start.slice(0, 10)) + ' ' + fp.start.slice(11) + ' עד ' + heDate_(fp.end.slice(0, 10)) + ' ' + fp.end.slice(11);
    // A preparation from 08:00 keeps the night before free of guests (from 16:00); it is not one of the
    // stay's nights. The packages with the night before sleep there that night.
    if (NIGHT_BEFORE_PACKAGES.indexOf(req.stayType) === -1) held += ' · הלילה שלפני חסום ללינה (לא נספר כלילה)';
    // On an ordinary day, nobody else checks in after a prep day (the closure; none on a Friday or eve).
    var closure = addDays(req.checkIn, 1) + 'T00:00';
    if (fp.closed.some(function (c) { return c.end === closure && c.start === fp.end; })) held += ' · אין כניסה נוספת ביום ההתארגנות';
    lines.push(held);
  }
  lines.push('הערכת מחיר: ' + (req.estimate ? '₪' + Number(req.estimate).toLocaleString('en-US') : 'לא חושבה (אין מחירים זמינים) — לתמחר ידנית'));
  if (priceNote) lines.push(priceNote);
  lines.push('שם: ' + req.name);
  lines.push('טלפון: ' + req.phone);
  if (req.email) lines.push('אימייל: ' + req.email);
  if (req.notes) lines.push('הערות: ' + req.notes);
  if (campaign) lines.push('מקור: ' + campaignLabel(campaign));
  lines.push('מספר בקשה: ' + req.ref);
  return lines;
}

/** The booking event's description, which an invited guest sees: facts only. `range`: the event's dates. */
function guestDescription_(req, range) {
  var lines = stayLines_(req, range);
  if (req.notes) lines.push('הערות: ' + req.notes);
  lines.push('', 'כתובת: ' + ADDRESS, 'לכל שאלה: ' + CONTACT_PHONE + ' (טלפון ו-WhatsApp)', 'מספר הזמנה: ' + req.ref);
  return lines.join('\n');
}

function waLink_(phone, text) {
  return 'https://wa.me/' + whatsappNumber(phone) + '?text=' + encodeURIComponent(text);
}

/**
 * The stay's dates in one short line (WhatsApp texts, subjects). With `range` (the event's dates) as
 * the event says now, a package's extra nights included; without one, the request's own dates.
 */
function stayDatesShort_(req, range) {
  var extra = range ? derivedNights(req, range) : 0;
  if (range) req = requestAtEvent(req, range);
  var out = extra ? ' · יציאה ' + heDate_(range.end) + ' עד ' + WEDDING_NIGHT_CHECK_OUT : '';
  var h = stayHours(req.stayType);
  var w = req.checkIn;
  if (req.stayType === 'bride_day') return 'חתונה ' + heDate_(w) + out;
  if (STAY_TYPES[req.stayType].wedding) {
    var arrive = ' · הגעה ' + heDate_(addDays(w, h.inDay)) + ' ' + (req.switchedAfterStart ? NIGHT_BEFORE_CHECK_IN : h.in);
    // The night before + prep day leaves on the wedding day, which the line already names.
    var leave = req.stayType === 'bride_night_day' ? '' : ' · יציאה ' + heDate_(addDays(w, h.outDay)) + ' עד ' + h.out;
    return 'חתונה ' + heDate_(w) + arrive + (out || leave);
  }
  return heDate_(req.checkIn) + '–' + heDate_(req.checkOut);
}

// ---------------------------------------------------------------------------
// Owner decisions

/**
 * HMAC over the UTF-8 bytes. Without the explicit charset Apps Script encodes strings with another
 * default, so signatures over Hebrew text (a closing's reason or note) would not match a tool's.
 * ASCII values sign the same either way, so earlier links and tokens stay valid.
 */
function sign_(id) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(String(id), CONFIG.hmacSecret, Utilities.Charset.UTF_8)).replace(/=+$/, '');
}

function validSig_(id, sig) {
  return !!id && !!sig && sign_(id) === String(sig);
}

/**
 * Staging only: a test hook's call, signed over 'test:' + its action + ':' + a timestamp at most five
 * minutes old, so a signature for one hook never opens another.
 */
function validTestSig_(body) {
  return CONFIG.testHooks === true && !!body && validSig_('test:' + body.action + ':' + body.t, body.sig) && Math.abs(Date.now() - Number(body.t)) < 300000;
}

/** The owner console, opened on one request. It needs the console login, so the link carries no signature. */
function consoleRequestUrl_(eventId, ref) {
  return CONSOLE_URL + '?request=' + encodeURIComponent(eventId) + '&ref=' + encodeURIComponent(ref);
}

function notifyOwner_(eventId, req, campaign, priceNote) {
  var rows = ownerLines_(req, campaign, priceNote)
    .map(function (line) {
      return '<div>' + esc_(line) + '</div>';
    })
    .join('');
  var button = 'display:inline-block;padding:12px 22px;border-radius:12px;text-decoration:none;font-weight:bold;';
  var html =
    '<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.7;color:#2C2926">' +
    '<h2 style="color:#8B6B48;margin:0 0 8px">בקשת הזמנה חדשה מהאתר</h2>' +
    '<p style="margin:0 0 12px">התאריכים שמורים ל-' + HOLD_HOURS + ' שעות. אם הבקשה לא תאושר עד אז, הם ייפתחו שוב.</p>' +
    rows +
    '<p style="margin:20px 0"><a href="' + esc_(consoleRequestUrl_(eventId, req.ref)) + '" style="' + button + 'background:#8B6B48;color:#fff">לאישור או דחייה</a></p>' +
    '<p><a href="' + esc_(waLink_(req.phone, 'שלום ' + req.name + ', קיבלנו את בקשת ההזמנה שלך בשורשים')) + '" style="color:#1E6B37">WhatsApp ל' + esc_(req.name) + '</a>' +
    ' · <a href="tel:' + esc_(req.phone.replace(/[^\d+]/g, '')) + '" style="color:#8B6B48">התקשרות</a></p>' +
    '</div>';
  sendMail_({
    to: CONFIG.notifyEmail || CONFIG.ownerEmail,
    subject: 'בקשת הזמנה ' + req.ref + ': ' + stayDatesShort_(req) + ' · ' + req.name,
    body: ownerLines_(req, campaign, priceNote).join('\n') + '\n\nלאישור או דחייה: ' + consoleRequestUrl_(eventId, req.ref),
    htmlBody: html,
    name: 'שורשים – הזמנות',
  });
}

function decisionPage_(id, sig) {
  var t = HtmlService.createTemplateFromFile('Decide');
  t.state = decisionState_(id, sig);
  // Safe to inline in a <script>: JSON with '<' escaped.
  t.argsJson = JSON.stringify({ id: id || '', sig: sig || '' }).replace(/</g, '\\u003c');
  return t
    .evaluate()
    .setTitle('שורשים · בקשת הזמנה')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Whether the request event still exists. CalendarApp.getEventById keeps returning an event after it
 * is deleted (approving or declining deletes it), so it cannot answer this; the REST API, which leaves
 * deleted events out, can. Found by the regression suite (tests/e2e, scenario E7).
 */
function requestIsLive_(id) {
  var page = calendarCall_(calendarRequest_('requests', 'get', '', { iCalUID: id, showDeleted: 'false', fields: 'items(status)' }));
  return (page.items || []).some(function (item) {
    return item.status !== 'cancelled';
  });
}

function decisionState_(id, sig) {
  if (!validSig_(id, sig)) return { status: 'forbidden' };
  if (!requestIsLive_(id)) return { status: 'not_found' };
  var ev = calendar_('requests').getEventById(id);
  if (!ev) return { status: 'not_found' };
  var req = requestOf_({ request: ev.getTag('request'), notes: ev.getTag('notes') });
  if (!req.stayType) return { status: 'not_found' };
  return {
    status: 'open',
    ref: req.ref,
    lines: ownerLines_(req, campaignOf_(ev.getTag('campaign'))),
    expired: ev.getTag('status') !== 'pending' || !isHoldActive(ev.getTag('createdAt'), Date.now()),
    conflicts: conflictsFor_(requestFootprint(req), { excludeId: id }).map(heDate_),
  };
}

/**
 * Called from the decision page (google.script.run) and from doPost. The signature authorizes it.
 * Repeating the same action returns the first result for an hour, so retried requests are safe.
 * The other action on an already-decided request reports it as handled.
 */
function decide(action, id, sig) {
  if (!validSig_(id, sig)) {
    countLogNoise_('request.forbidden');
    return { ok: false, error: 'forbidden' };
  }
  setHistoryActor_('קישור מהמייל');
  return decideAndRecord_(action, id, false, 'email');
}

/**
 * syncMirrors: refresh the spreadsheets before returning (the sheet's own checkbox) or shortly after.
 * actor (email, console or sheet) is where the owner decided, for the event log.
 * args.agreedPrice (console only): the price agreed with the guest, stored on the booking and shown in
 * the console (never in guest messages). 'none' means the owner cleared it: no price is stored, not
 * even one agreed on the request itself (its shared `agreedPrice`, P5), which every other approval
 * (an older console page, the email link, the sheet) falls back to.
 * After a fresh approval the guest gets the booking summary by email. It is sent after the decision
 * is cached and outside the lock: a retry replays the cached result and sends nothing, and a failed
 * send never undoes the approval. The cached result is then updated with the outcome.
 */
function decideAndRecord_(action, id, syncMirrors, actor, args) {
  if (action !== 'approve' && action !== 'decline') return { ok: false, error: 'bad_request' };
  var cache = CacheService.getScriptCache();
  var key = 'decided:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(id)));
  var previous = cache.get(key);
  if (previous) {
    var stored = JSON.parse(previous);
    if (stored.action === action) timingReplayed_();
    return stored.action === action ? stored.result : { ok: false, error: 'not_found' };
  }
  // An agreed price is a whole number of shekels up to the phone booking's ceiling, checked before the
  // lock; anything else is refused rather than rounded or emailed to the guest as the total.
  var agreed = 0;
  if (args && args.agreedPrice === 'none') agreed = null;
  else if (args && args.agreedPrice !== undefined && args.agreedPrice !== null && args.agreedPrice !== '') {
    agreed = typeof args.agreedPrice === 'number' || (typeof args.agreedPrice === 'string' && /^\d+$/.test(args.agreedPrice)) ? Number(args.agreedPrice) : NaN;
    if (!(agreed >= 1 && agreed <= PHONE_PRICE_MAX && Math.floor(agreed) === agreed)) return { ok: false, error: 'invalid', fields: { agreedPrice: 'invalid' } };
  }
  var result = decideOnce_(action, id, agreed);
  // The event body just written (or found), kept out of the cached and returned result.
  var booked = result.booked || null;
  delete result.booked;
  if (result.ok) logEvent_('request.' + result.result, { ref: result.ref, id: id, start: result.start, end: result.end, nights: result.nights, invited: result.invited }, actor);
  else if (result.error === 'already_approved') {
    // The decline met a half-done approval and finished it: the booking stands, the request is gone.
    logEvent_('request.approved', { ref: result.ref, id: id, why: 'finished on a decline' }, actor);
    scheduleMirrorRefresh_();
  } else logEvent_('request.decision_failed', { id: id, action: action, error: result.error }, actor);
  if (result.ok) {
    cache.put(key, JSON.stringify({ action: action, result: result }), 3600);
    if (result.result === 'approved' && result.invited && booked) {
      var sent = sendBookingSummary_(booked, actor);
      result.emailed = !!sent.emailed;
      if (!sent.emailed) result.emailError = sent.error || 'send';
      try {
        cache.put(key, JSON.stringify({ action: action, result: result }), 3600);
      } catch (cacheErr) {
        console.error('decision cache not updated with the summary outcome', cacheErr);
      }
    }
    if (syncMirrors) refreshMirrors_('sheet decision');
    else scheduleMirrorRefresh_();
  }
  return result;
}

/** A decided request's hold reminder is dropped; a failure only leaves it to the live check. */
function forgetReminder_(id) {
  try {
    reminderRemove_(id);
  } catch (err) {
    console.error('hold reminder not removed', err);
  }
}

function decideOnce_(action, id, agreedPrice) {
  var lock = scriptLock_('decideOnce');
  lock.waitLock(20000);
  try {
    if (!requestIsLive_(id)) return { ok: false, error: 'not_found' };
    var ev = calendar_('requests').getEventById(id);
    if (!ev) return { ok: false, error: 'not_found' };
    var req = requestOf_({ request: ev.getTag('request'), notes: ev.getTag('notes') });
    if (!req.stayType) return { ok: false, error: 'not_found' };
    var campaignRaw = ev.getTag('campaign');
    var campaign = campaignOf_(campaignRaw);
    var campaignSource = campaign ? campaign.source || '' : '';
    var approveLink = waLink_(req.phone, approvalText_(req));
    // No price from the approval card: the one agreed on the request while it waited (P5), unless the
    // owner cleared it on the card (null).
    if (agreedPrice === 0) agreedPrice = sharedAgreedPrice_({ agreedPrice: ev.getTag('agreedPrice') });

    // An earlier approval that created the booking and then failed to delete the request: the booking
    // exists, so finish that approval rather than refusing the retry as "unavailable". A decline in
    // this state can't undo the booking; it reports that and also releases the leftover request.
    var existing = null;
    try {
      // Requests made since P1 carry their ref as a property, and their bookings are indexed: the dated
      // scan is needed only for an older request. A failed lookup falls through to the normal path
      // (whose conflict check still refuses a double booking).
      var indexed = !!ev.getTag('ref');
      existing = req.ref ? findBookingByRef_(req.ref, indexed ? '' : req.start, indexed ? '' : req.end) : null;
    } catch (lookupErr) {
      console.error('booking lookup by ref failed', lookupErr);
    }
    // Old refs are random and never checked for uniqueness: a booking found by such a ref counts as
    // this request's only when its stored stay and guest match too. Numbers are unique (P3), so a
    // numeric match alone is enough, even after the booking was edited (P5).
    if (existing && !isNumericRef_(req.ref) && !sameStay_(requestOf_(eventProps_(existing)), req)) existing = null;
    if (existing) {
      // While the request exists the console edits its note, so it holds the latest one (cleared too):
      // it goes to the booking whenever the two differ.
      var lateNote = ev.getTag('internalNote') || '';
      if (lateNote !== (eventProps_(existing).internalNote || '')) {
        calendarCall_(calendarRequest_('bookings', 'patch', '/' + encodeURIComponent(existing.id), { sendUpdates: 'none', fields: 'id' }, { extendedProperties: { private: { internalNote: lateNote || null } } }));
      }
      ev.deleteEvent();
      forgetReminder_(id);
      invalidateAvailability_();
      recordDecision_('approved', req, campaignSource);
      // Written again by a retry or a decline that finishes it; the card shows it once.
      historyAdd_(req.ref, existing.iCalUID, 'אושרה', 'מצב', 'ממתינה לאישור', 'מאושרת');
      if (action === 'decline') return { ok: false, error: 'already_approved', ref: req.ref };
      // The booking was written by the first attempt; a price given only on this retry is not added.
      var done = { ok: true, result: 'approved', invited: !!req.email, whatsapp: approveLink, ref: req.ref, start: req.start, end: req.end, nights: req.nights, booked: existing, retried: true };
      if (agreedPrice) {
        var kept = null;
        try {
          kept = JSON.parse(eventProps_(existing).pricing || 'null');
        } catch (e) {
          kept = null;
        }
        if (!kept || Number(kept.final) !== Number(agreedPrice)) {
          done.agreedIgnored = true;
          done.agreedKept = kept && Number(kept.final) > 0 ? Number(kept.final) : 0;
        }
      }
      return done;
    }

    if (action === 'decline') {
      ev.deleteEvent();
      forgetReminder_(id);
      invalidateAvailability_();
      var declineLink = waLink_(req.phone, declineText_(req));
      recordDecision_('declined', req, campaignSource);
      historyAdd_(req.ref, id, 'נדחתה', 'מצב', 'ממתינה לאישור', 'נדחתה');
      return { ok: true, result: 'declined', whatsapp: declineLink, ref: req.ref, start: req.start, end: req.end, nights: req.nights };
    }

    var conflicts = conflictsFor_(requestFootprint(req), { excludeId: id });
    if (conflicts.length) return { ok: false, error: 'unavailable', nights: conflicts.map(heDate_) };

    var booking = {
      summary: 'שורשים · ' + req.name,
      description: guestDescription_(req),
      location: ADDRESS,
      start: { date: req.start },
      end: { date: req.end },
      // The guest is invited to this event and attendees can see shared properties: the request
      // (name, phone, notes), the ref index, the pricing and the campaign tag are private, readable
      // only from this account.
      extendedProperties: { shared: { source: 'website' }, private: bookingPrivate_(req, campaignRaw, agreedPrice, ev.getTag('internalNote'), id) },
    };
    assertEventFits_(booking);
    if (req.email) booking.attendees = [{ email: req.email }];
    var created = calendarCall_(calendarRequest_('bookings', 'post', '', { sendUpdates: req.email ? 'all' : 'none', fields: 'id,iCalUID' }, booking));
    testFailRequestDeleteOnce_();
    ev.deleteEvent();
    forgetReminder_(id);
    invalidateAvailability_();
    recordDecision_('approved', req, campaignSource);
    booking.iCalUID = created.iCalUID; // the summary's history row keys on it
    historyAdd_(req.ref, created.iCalUID, 'אושרה', 'מצב', 'ממתינה לאישור', 'מאושרת');
    if (req.email) historyAdd_(req.ref, created.iCalUID, 'זימון ליומן נשלח');
    return { ok: true, result: 'approved', invited: !!req.email, whatsapp: approveLink, ref: req.ref, start: req.start, end: req.end, nights: req.nights, booked: booking };
  } finally {
    lock.releaseLock();
  }
}
