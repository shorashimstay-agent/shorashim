/**
 * Booking numbers, search and the booking card (ClickUp z8r3fec8mr, z8r3feb5cw, z8r3fec8mt; plan P3).
 * - Numbers are digits only, sequential, never reused, always strings: 1001, 1002, ... in production
 *   and 900001, ... on staging, so the two never look alike. Older bookings keep their "SH-XXXXX";
 *   the owner can give one a number from its card, and the old value stays searchable as `refAlias`.
 * - Every booking event carries its number as a private `ref` property (requests: shared), which the
 *   Calendar API filters on; `indexRefs` writes it on bookings made before the index, without
 *   renumbering them.
 * - A number alone never authorizes anything: every operation here is behind the console session or
 *   a signature.
 */

var BOOKING_SEQ_KEY = 'bookingSeq';
var SEARCH_MAX = 20;

/** The first number of this environment. */
function bookingSeqStart_() {
  return CONFIG.testHooks === true ? 900001 : 1001;
}

/**
 * The next booking number. Call it under the script lock (createRequestOnce_ and closeDates_ hold
 * it), so two requests never get the same number.
 */
function nextBookingNumber_() {
  var store = PropertiesService.getScriptProperties();
  var raw = store.getProperty(BOOKING_SEQ_KEY);
  var last = raw === null ? 0 : Number(raw);
  if (!(last >= 0) || Math.floor(last) !== last) throw new Error('bookingSeq is not a whole number: ' + raw);
  var next = Math.max(last + 1, bookingSeqStart_());
  store.setProperty(BOOKING_SEQ_KEY, String(next));
  return String(next);
}

/** The honeypot's answer: a plausible number that is never stored and never reads the counter. */
function honeypotRef_() {
  return String(1000 + Math.floor(Math.random() * 9000));
}

/** Whether a ref is one of the new numeric ones. */
function isNumericRef_(ref) {
  return /^\d+$/.test(String(ref || ''));
}

/**
 * A name as search compares it: trimmed, spaces collapsed, Hebrew final letters folded to their
 * regular form, lower case (for Latin letters).
 */
function searchFold_(s) {
  return String(s || '')
    .replace(/[ךםןףץ]/g, function (c) {
      return { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' }[c];
    })
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * A booking's status, derived (never stored). It ends (`הסתיימה`) the day after checkout: `end` is
 * the checkout day, which is still the stay's (P6; the console's lists split the same way).
 */
function bookingStatus_(kind, end, today, expired) {
  if (kind === 'request') return expired ? 'פג תוקף' : 'ממתינה לאישור';
  if (kind === 'cancelled') return 'בוטלה';
  return end < today ? 'הסתיימה' : 'מאושרת';
}

/** The rows of the cancellations log as objects (the log is the only record of a cancelled booking). */
function cancelledRows_() {
  var sheet;
  try {
    sheet = SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(ADMIN_TABS.cancellations);
  } catch (e) {
    return [];
  }
  if (!sheet || sheet.getLastRow() < 2) return [];
  // A tab from before P6 may be narrower than the columns it has now: the missing cells read as empty.
  var width = Math.min(CANCEL_COLUMNS.length, sheet.getMaxColumns());
  var values = sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getDisplayValues();
  return values.map(function (r) {
    var cell = function (i) {
      return r[i] === undefined ? '' : r[i];
    };
    // feeText, priceAmount, feeAmount and paidAtCancel (P6) give a cancelled booking's money (Payments.js).
    return { cancelledAt: r[0], ref: r[1], name: r[2], stayLabel: r[5], start: r[6], end: r[7], nights: r[8], price: r[9], by: r[11], feeText: cell(12), id: cell(15), priceAmount: cell(16), feeAmount: cell(17), paidAtCancel: cell(18) };
  });
}

/** Everything search and the card can find: requests, bookings (two years back) and cancellations. */
function findableItems_() {
  var today = today_();
  var lists = listEvents_(['bookings', 'requests'], localDate_(addDays(today, -730)), localDate_(addDays(today, 800)));
  return findableItemsOf_(lists.bookings || [], lists.requests || [], cancelledRows_());
}

/** Bookings, requests and cancellation rows as the search and the card see them. */
function findableItemsOf_(bookings, requests, cancelled) {
  var today = today_();
  var out = [];
  requests.forEach(function (item) {
    var props = eventProps_(item);
    var req = requestOf_(props);
    if (!req.ref) return;
    var range = itemRange_(item);
    var expired = props.status !== 'pending' || !isHoldActive(props.createdAt, Date.now());
    out.push({ kind: 'request', id: item.iCalUID, ref: String(req.ref), refAlias: '', name: req.name || '', stayType: req.stayType || '', start: range.start, end: range.end, status: bookingStatus_('request', range.end, today, expired), item: item, req: req, props: props });
  });
  bookings.forEach(function (item) {
    var props = eventProps_(item);
    if (props.source === 'console' && props.kind !== 'phone') return; // closings and holds
    var req = requestOf_(props);
    var range = itemRange_(item);
    var ref = String(props.ref || req.ref || '');
    out.push({ kind: 'booking', id: item.iCalUID, ref: ref, refAlias: String(props.refAlias || ''), name: req.name || (props.source ? '' : String(item.summary || '')), stayType: req.stayType || '', start: range.start, end: range.end, status: bookingStatus_('booking', range.end, today), item: item, req: req, props: props });
  });
  cancelled.forEach(function (row) {
    out.push({ kind: 'cancelled', id: row.id, ref: String(row.ref || ''), refAlias: '', name: row.name, stayType: '', stayLabel: row.stayLabel, start: row.start, end: row.end, status: 'בוטלה', row: row });
  });
  return out;
}

/** A search result as the console shows it (no phone or email: the card has them). */
function resultOf_(x) {
  return {
    kind: x.kind,
    id: x.id,
    ref: x.ref,
    refAlias: x.refAlias,
    name: x.name,
    stayLabel: x.stayLabel || (STAY_TYPES[x.stayType] ? STAY_TYPES[x.stayType].label : ''),
    start: x.start,
    end: x.end,
    status: x.status,
  };
}

/**
 * A result's payment label (P6), from the paid totals read once for the whole search: a booking that
 * takes payments gets its payment status, a cancelled one its credit, fee owed or "סגורה". Requests,
 * closings and events made by hand in Google Calendar get none.
 */
function paymentLabelOf_(x, paid) {
  if (x.kind === 'booking' && payable_(x.props)) return paymentStatus(priceOf_(x.req, x.props).amount, paid.paid[x.id] || 0);
  if (x.kind === 'cancelled' && x.id) {
    var m = cancelMoneyOf_(x.row, paid.has[x.id] || []);
    return m.label ? { key: m.key, label: m.label, tone: m.tone } : null;
  }
  return null;
}

/**
 * Search by number (new or "SH-…", exact) or by a full or partial name. At most SEARCH_MAX results,
 * nearest stays first, each with its booking status and payment label (none when the ledger could
 * not be read: `paymentsError`).
 */
function searchBookings_(q) {
  var query = String(q || '').trim();
  if (query.length < 2) return { ok: false, error: 'invalid', fields: { q: 'short' } };
  if (query.length > 80) query = query.slice(0, 80);
  var asRef = query.replace(/^#/, '').toUpperCase();
  var byRef = /^\d+$/.test(asRef) || /^SH-[A-Z0-9]+$/.test(asRef);
  var folded = searchFold_(query);
  var today = today_();
  var hits = findableItems_().filter(function (x) {
    if (byRef) return x.ref.toUpperCase() === asRef || x.refAlias.toUpperCase() === asRef;
    return searchFold_(x.name).indexOf(folded) >= 0;
  });
  // Nearest stays first; a cancellation's dates are display text in the log, so it sorts last.
  var distance = function (x) {
    return isRealDate(x.start) ? Math.abs(daysBetween(today, x.start)) : 1e9;
  };
  hits.sort(function (a, b) {
    return distance(a) - distance(b);
  });
  var shown = hits.slice(0, SEARCH_MAX);
  var paid = null;
  if (shown.some(function (x) { return x.kind !== 'request'; })) {
    try {
      paid = paidByEvent_();
    } catch (err) {
      console.error('payments not read for the search', err);
    }
  }
  return {
    ok: true,
    results: shown.map(function (x) {
      var out = resultOf_(x);
      if (paid) out.payment = paymentLabelOf_(x, paid);
      return out;
    }),
    more: hits.length > SEARCH_MAX,
    paymentsError: !paid && shown.some(function (x) { return x.kind !== 'request'; }),
  };
}

/** The booking card, read-only: everything about one booking, request or cancelled booking. */
function getBooking_(ref, id) {
  var key = String(ref || '').toUpperCase();
  // A booking opened from the list (by id) or by a new number: one indexed read, not the full scan.
  var direct = id ? findBooking_(String(id)) : isNumericRef_(key) ? findBookingByRef_(key, '', '') : null;
  var items = direct ? findableItemsOf_([direct], [], []) : findableItems_();
  var x = items.filter(function (i) {
    return id ? i.id === String(id) : i.ref.toUpperCase() === key || i.refAlias.toUpperCase() === key;
  })[0];
  if (!x) return { ok: false, error: 'not_found' };
  var card = resultOf_(x);
  if (x.kind === 'cancelled') {
    card.historyKeys = [x.ref, x.id].filter(Boolean);
    card.cancelledAt = x.row.cancelledAt;
    card.price = x.row.price;
    card.cancelledBy = x.row.by;
    card.nights = x.row.nights;
    // P6: the fee fixed at cancellation, what is paid now, and the credit or the fee owed. A refund can
    // still be recorded on it (a line without its event id cannot take payments).
    card.feeText = x.row.feeText;
    card.payable = !!x.id;
    if (card.payable) cardPayments_(card, { kind: 'cancelled', id: x.id, ref: x.ref, row: x.row });
    return { ok: true, booking: card };
  }
  var req = x.req;
  card.phone = req.phone || '';
  card.email = req.email || '';
  card.notes = req.notes || '';
  card.internalNote = internalNoteOf_(x.props);
  // What the card's history is found by (History.js): the ref, the old alias, this event, the request it came from.
  card.historyKeys = [x.ref, x.refAlias, x.id, x.props.fromRequestId || ''].filter(Boolean);
  card.adults = req.adults || '';
  card.participants = req.participants || 0;
  card.stayType = req.stayType || '';
  card.checkIn = req.checkIn || '';
  card.nights = x.kind === 'booking' ? stayedNights_(req, itemRange_(x.item)) : req.nights || 0;
  // `estimate` and `agreedPrice` keep their meaning for the console page from before P5; the price now
  // is priceNow (agreed or a site estimate, priceAgreed), and the stored pricing is `pricing`.
  card.estimate = Number(req.estimate) || 0;
  card.agreedPrice = x.kind === 'request' ? sharedAgreedPrice_(x.props) : agreedOf_(x.props);
  card.source = x.props.source || (x.kind === 'request' ? 'website' : 'manual');
  if (x.kind === 'booking') {
    var info = editInfo_(x.item);
    Object.keys(info).forEach(function (k) {
      card[k] = info[k];
    });
    // The wedding date (or arrival) as the event says it is now, which the edit form starts from.
    if (info.edit) card.checkIn = info.edit.checkIn;
  } else {
    // A pending request: the limited edit (its guest's details and an agreed price).
    card.hash = requestHash_(x.props);
    card.editable = x.status === 'ממתינה לאישור';
    // The price agreed on the phone while it waits (its shared agreedPrice), else the site's estimate.
    var agreedNow = sharedAgreedPrice_(x.props);
    card.priceNow = agreedNow || (Number(req.estimate) > 0 ? Number(req.estimate) : null);
    card.priceAgreed = !!agreedNow;
  }
  card.numbered = isNumericRef_(x.ref);
  // P6: the card's money. A website or phone booking takes payments; requests (a deposit is recorded
  // once approved) and events made by hand in Google Calendar don't.
  card.payable = x.kind === 'booking' && payable_(x.props);
  if (card.payable) {
    card.priceLines = priceLines({ req: x.req, range: itemRange_(x.item), pricing: pricingOf_(x.props), estimate: Number(x.req.estimate) || 0, consoleBooking: x.props.source === 'console' });
    cardPayments_(card, { kind: 'booking', id: x.id, ref: x.ref, price: priceOf_(x.req, x.props) });
  }
  var pendingNow = pendingSummaries_();
  card.summaryPending = !!((x.ref && pendingNow[x.ref]) || (x.refAlias && pendingNow[x.refAlias]));
  card.whatsapp = req.phone ? waLink_(req.phone, 'שלום ' + req.name + ', ') : '';
  return { ok: true, booking: card };
}

/**
 * Gives one booking (an old "SH-…" one, or an event made by hand in Google Calendar) a numeric
 * number, keeping the old value as `refAlias`, and rewrites the guest-visible description with it.
 * Under the script lock; idempotent per click through consoleOnce_.
 */
function assignNumber_(id) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var item = findBooking_(String(id || ''));
    if (!item) return { ok: false, error: 'not_found' };
    var props = eventProps_(item);
    if (props.source === 'console' && props.kind !== 'phone') return { ok: false, error: 'not_found' };
    var req = requestOf_(props);
    var current = String(props.ref || req.ref || '');
    if (isNumericRef_(current)) return { ok: true, ref: current, unchanged: true };
    var ref = 'pending';
    var priv = { ref: ref };
    if (current) priv.refAlias = current;
    var patch = { extendedProperties: { private: priv } };
    if (req.stayType) {
      req.ref = ref;
      // The notes stay with the request (older bookings keep them inside its JSON).
      var parts = splitRequest_(req);
      priv.request = parts.request;
      if (parts.notes) priv.notes = parts.notes;
      // Bookings approved before 15.11.2026 hold the request in a shared property, which invited guests
      // can read and which eventProps_ prefers: move it to private in the same PATCH.
      var shared = (item.extendedProperties || {}).shared || {};
      if (shared.request !== undefined || shared.notes !== undefined) patch.extendedProperties.shared = { request: null, notes: null };
      patch.description = numberedDescription_(item.description, ref);
    }
    assertEventFits_(patch);
    // The number is taken only now, once the patch is known to fit: a refused patch leaves no gap.
    ref = nextBookingNumber_();
    priv.ref = ref;
    if (priv.request) priv.request = JSON.stringify(Object.assign(JSON.parse(priv.request), { ref: ref }));
    if (patch.description) patch.description = numberedDescription_(item.description, ref);
    calendarCall_(calendarRequest_('bookings', 'patch', '/' + encodeURIComponent(item.id), { sendUpdates: 'none', fields: 'id' }, patch));
    logEvent_('booking.numbered', { ref: ref, id: item.iCalUID, why: current ? 'was ' + current : '' }, 'console');
    historyAdd_(ref, item.iCalUID, 'הוקצה מספר', 'מספר', current, ref);
    // An unfinished summary's marker follows the booking to its new number.
    var store = PropertiesService.getScriptProperties();
    var marker = current ? store.getProperty(SUMMARY_PENDING_PREFIX + current) : null;
    if (marker && Date.now() - Date.parse(marker) >= 120000) {
      store.setProperty(SUMMARY_PENDING_PREFIX + ref, marker);
      store.deleteProperty(SUMMARY_PENDING_PREFIX + current);
    }
    return { ok: true, ref: ref, refAlias: current };
  } finally {
    lock.releaseLock();
  }
}

/**
 * The event's own description with its "מספר הזמנה:" line set to the new number (added if missing):
 * whatever else it says now (dates the owner moved, words she typed) stays as it is.
 */
function numberedDescription_(description, ref) {
  var text = String(description || '');
  var line = 'מספר הזמנה: ' + ref;
  // A description edited in Google Calendar's web page is HTML, its lines broken by <br>: the number
  // line is found after the start, a line break or a <br>, and ends at the next line break or tag.
  var found = /(^|\n|<br\s*\/?>|>)מספר הזמנה:(?: |&nbsp;)[^<\n]*/i;
  if (found.test(text)) return text.replace(found, function (all, before) { return before + line; });
  var html = /<[a-z][^>]*>/i.test(text);
  return text ? text + (html ? '<br>' : '\n') + line : line;
}

/**
 * Operator action: writes the `ref` index on every booking that has a number inside its request but
 * no indexed `ref` (bookings made before P3), past and future. No renumbering. dryRun lists only.
 */
function indexRefs_(dryRun) {
  var today = today_();
  var lists = listEvents_(['bookings'], localDate_(addDays(today, -730)), localDate_(addDays(today, 800)));
  var sharedOf = function (item) {
    return (item.extendedProperties || {}).shared || {};
  };
  var needs = function (item) {
    var props = eventProps_(item);
    return (!props.ref && !!requestOf_(props).ref) || sharedOf(item).request !== undefined;
  };
  // A shared request that no longer reads (cut by Google at 1024 characters) is the only copy of the
  // guest's details: never overwritten here, listed for handling by hand.
  var unreadable = function (item) {
    var raw = sharedOf(item).request;
    if (raw === undefined) return false;
    try {
      return !(JSON.parse(raw) || {}).stayType;
    } catch (e) {
      return true;
    }
  };
  var todo = (lists.bookings || []).filter(needs);
  var skipped = todo.filter(unreadable).map(function (item) {
    return item.iCalUID;
  });
  todo = todo.filter(function (item) {
    return !unreadable(item);
  });
  var done = 0;
  var moved = 0;
  if (!dryRun) {
    todo.forEach(function (listed) {
      // One booking at a time under the lock, so guests' requests and the owner's decisions never wait
      // for the whole run; re-read inside it, so an assignNumber_ meanwhile is not overwritten.
      var lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        var item = findBooking_(listed.iCalUID);
        if (!item || !needs(item) || unreadable(item)) return;
        var props = eventProps_(item);
        var req = requestOf_(props);
        var priv = {};
        if (!props.ref && req.ref) priv.ref = String(req.ref);
        var patch = { extendedProperties: { private: priv } };
        if (sharedOf(item).request !== undefined) {
          // Approved before 15.11.2026: the request (name, phone, notes) moves out of what attendees see.
          var parts = splitRequest_(req);
          priv.request = parts.request;
          if (parts.notes) priv.notes = parts.notes;
          patch.extendedProperties.shared = { request: null, notes: null };
          moved++;
        }
        assertEventFits_(patch);
        calendarCall_(calendarRequest_('bookings', 'patch', '/' + encodeURIComponent(item.id), { sendUpdates: 'none', fields: 'id' }, patch));
        done++;
      } finally {
        lock.releaseLock();
      }
    });
    logEvent_('booking.indexed', { result: String(done), why: 'moved ' + moved + ', skipped ' + skipped.length }, 'console');
  }
  return { ok: true, dryRun: !!dryRun, found: todo.length, indexed: done, moved: moved, skipped: skipped };
}
