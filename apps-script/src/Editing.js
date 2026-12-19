/**
 * Editing a booking from the console (ClickUp z8r3fe7ecm, z8r3fec8mv; plan P5,
 * docs/private/p5-editing-plan.md): its guest, dates, package, extra nights after a bride package,
 * extra services, discount and manual price, and the limited edit of a pending request.
 * - One booking stays one calendar event under the same number. The event is the truth: every
 *   PATCH writes the request as its event says it is (requestAtEvent), and the event's dates only
 *   when the stay itself changes.
 * - `changes` is the target state, never a step, so a retry of a save that went through finds the
 *   event already equal to it and writes nothing (`consoleOnce_` replays a lost answer as well).
 * - The price list is read before the script lock (currentPrices_ may take the lock itself), and
 *   the lock is never taken twice.
 * - Guest-facing texts (the description, the WhatsApp text, the summary, Google's invitation) carry
 *   facts only: no price, no terms, no internal note. The history records field names for the
 *   guest's details and notes, and old → new values for dates, package, guests and prices.
 */

/** The fields asked back from an edit's PATCH: what the hash, the summary and the answer need. */
var EDIT_PATCH_FIELDS = 'id,iCalUID,start,end,extendedProperties,attendees,description,summary';
var EDIT_HISTORY_ACTION = 'ההזמנה עודכנה';
var REQUEST_HISTORY_ACTION = 'הבקשה עודכנה';
var EDIT_FIELD_LABELS = { name: 'שם', phone: 'טלפון', email: 'אימייל', notes: 'הערות' };
/** Shapes whose description is kept on an edit: the form can't say what they hold (§13.4). */
var KEEP_DESCRIPTION_SHAPES = ['stretched_before', 'one_night', 'timed'];

/**
 * A request's shared `agreedPrice` (the price agreed on the phone while it waits): a whole number of
 * shekels from 1 to PHONE_PRICE_MAX, as args.agreedPrice is checked; anything else is ignored and
 * logged, never guessed.
 */
function sharedAgreedPrice_(props) {
  var raw = props && props.agreedPrice;
  if (raw === undefined || raw === null || raw === '') return 0;
  var n = typeof raw === 'number' || /^\d+$/.test(String(raw)) ? Number(raw) : NaN;
  if (n >= 1 && n <= PHONE_PRICE_MAX && Math.floor(n) === n) return n;
  console.warn('a request agreedPrice tag that is not a whole price was ignored');
  return 0;
}

/**
 * What a booking edit is checked against (D8): the merged properties' request, notes, pricing and
 * ref, and the event's dates. Not the internal note, its source request or the attendees, which
 * change for other reasons (a note saved, the guest answering the invitation).
 */
function bookingHash_(item) {
  var props = eventProps_(item);
  var range = itemRange_(item);
  return fnv1a(JSON.stringify([props.request || '', props.notes || '', props.pricing || '', props.ref || '', range.start, range.end]));
}

/** A pending request's hash: its request, notes, agreed price and number. */
function requestHash_(props) {
  return fnv1a(JSON.stringify([props.request || '', props.notes || '', props.agreedPrice || '', props.ref || '']));
}

/**
 * Whether a booking can be edited here: a website or console (phone, manual) booking with a valid
 * stored request. Events made by hand in Google Calendar, channel events and recurring events are
 * changed in Google Calendar (`not_editable`).
 */
function bookingEditable_(item, props, req) {
  if (item.recurrence || item.recurringEventId) return false;
  if (!(props.source === 'website' || (props.source === 'console' && props.kind === 'phone'))) return false;
  return !!(STAY_TYPES[req.stayType] && req.ref && isRealDate(req.checkIn));
}

/** A booking event as an edit sees it. `shape` names a stay the form can't express ('' when it can). */
function editCurrent_(item) {
  var props = eventProps_(item);
  var req = requestOf_(props);
  var range = itemRange_(item);
  var timed = !(item.start && item.start.date);
  return {
    item: item,
    props: props,
    req: req,
    range: range,
    shape: timed ? 'timed' : eventStayShape(req, range),
    editable: bookingEditable_(item, props, req),
    pricing: bookingPricingOf_(props),
    // Whether an edit rewrites the request's estimate with the new price (console bookings only).
    consoleBooking: props.source === 'console',
    // The estimate counts as agreed on any approved booking (Summary.js approvedBooking_).
    estimateAgreed: approvedBooking_(props),
  };
}

/**
 * Text as an edit compares it: trimmed, line breaks as \n (validateEdit writes it so), so a stored
 * value with spaces or CRLF is not a change.
 */
function normText_(v) {
  return String(v === undefined || v === null ? '' : v).replace(/\r\n?/g, '\n').trim();
}

/**
 * The address last invited (`invitedEmail`), or '' for none ('-': the current address is not invited
 * yet). Undefined while no email change was ever made.
 */
function invitedEmailOf_(props) {
  if (props.invitedEmail === undefined) return undefined;
  var v = String(props.invitedEmail);
  return v === '-' ? '' : v.toLowerCase();
}

/**
 * Everything an edit will do, computed from the event as read (before the lock, and again under
 * it): the validated target (validateEdit, priceEdit), whether the event already equals it (a retry
 * of a save that went through), the spans for the availability check and the PATCH.
 */
function editPlan_(cur, args, list) {
  var changes = args.changes || {};
  var nowLocal = fmt_(new Date(), "yyyy-MM-dd'T'HH:mm");
  var v = validateEdit({ req: cur.req, range: cur.range, shape: cur.shape }, changes, { today: today_(), now: nowLocal });
  if (!v.ok) return v.errors.stay === 'stay_not_editable' ? { error: 'stay_not_editable' } : { error: 'invalid', fields: v.errors };
  var current = { req: cur.req, range: cur.range, pricing: cur.pricing, estimate: Number(cur.req.estimate) || 0, consoleBooking: cur.estimateAgreed };
  var price = priceEdit(list, current, { req: v.req, range: v.range }, changes.extras, changes.discountPct, changes.manualPrice, { choice: changes.manualChoice });
  var req = v.req;
  // The event's new dates, as itemRange_ gives them (stayedNights_ reads `nights`).
  v.range = { start: v.range.start, end: v.range.end, nights: daysBetween(v.range.start, v.range.end) };
  // A console booking's estimate is its agreed price, rewritten on every price change.
  if (price.changed && cur.consoleBooking) req.estimate = price.pricing.final === null ? 0 : price.pricing.final;
  var oldEmail = normText_(cur.req.email);
  var newEmail = normText_(req.email);
  var plan = {
    v: v,
    price: price,
    req: req,
    range: v.range,
    nowLocal: nowLocal,
    equal: !v.changed.length && !price.changed,
    emailChanged: oldEmail.toLowerCase() !== newEmail.toLowerCase(),
    oldEmail: oldEmail,
    newEmail: newEmail,
    // The invitation a changed address still waits for: every email change writes `invitedEmail` '-'
    // (the new address is not invited yet), and a successful invitation writes the address. So an
    // address set back to one invited before still gets its invitation, while a booking whose
    // email never changed (none) or whose new address was invited is never re-invited by a retried
    // save, even when the owner removed the guest in Google Calendar.
    attendeesMatch: !newEmail || invitedEmailOf_(cur.props) === undefined || invitedEmailOf_(cur.props) === newEmail.toLowerCase(),
    oldSpan: storedSpan(cur.req, cur.range.start, cur.range.end),
    newSpan: storedSpan(req, v.range.start, v.range.end),
    // What each occupies (the guest span and its closed zones), for the availability check.
    oldFp: storedFootprint(cur.req, cur.range.start, cur.range.end),
    newFp: storedFootprint(req, v.range.start, v.range.end),
  };
  plan.spanChanged = plan.oldSpan.start !== plan.newSpan.start || plan.oldSpan.end !== plan.newSpan.end;
  if (!price.ok) {
    plan.error = 'invalid';
    plan.fields = price.errors;
  } else if (price.needs === 'price_needed' || price.needs === 'manual_choice') plan.error = price.needs;
  else if (args.final !== undefined && !plan.equal && (args.final === null ? null : Number(args.final)) !== price.pricing.final) {
    // The list changed since the preview: the owner sees the fresh figure before anything is saved.
    plan.error = 'price_changed';
  }
  return plan;
}

/** The event body of an edit's main PATCH, and its query. */
function editPatch_(cur, plan, args) {
  var parts = splitRequest_(plan.req);
  var priv = { request: parts.request, notes: parts.notes || null };
  if (plan.price.changed) priv.pricing = JSON.stringify(plan.price.pricing);
  var patch = { extendedProperties: { private: priv } };
  // Bookings approved before 15.11.2026 hold the request in a shared property, which invited guests
  // can read and which eventProps_ prefers: it moves to private in the same PATCH.
  var shared = (cur.item.extendedProperties || {}).shared || {};
  if (shared.request !== undefined || shared.notes !== undefined) patch.extendedProperties.shared = { request: null, notes: null };
  if (plan.v.stayChanged) {
    patch.start = { date: plan.range.start };
    patch.end = { date: plan.range.end };
  }
  // A title the owner edited in Google Calendar is kept unless the name changes.
  if (normText_(plan.req.name) !== normText_(cur.req.name)) patch.summary = 'שורשים · ' + plan.req.name;
  if (KEEP_DESCRIPTION_SHAPES.indexOf(cur.shape) === -1) patch.description = guestDescription_(plan.req, plan.range);
  else {
    // A shape the form can't express keeps its description; only the lines of what changed (the
    // guest's notes, guests, day participants) are written in it, as stayLines_ words them.
    var rebuild = function () {
      return guestDescription_(plan.req, plan.range);
    };
    var desc = String(cur.item.description || '');
    var kept = desc;
    if (normText_(plan.req.notes) !== normText_(cur.req.notes)) desc = notesInDescription_(desc, normText_(cur.req.notes), normText_(plan.req.notes), rebuild);
    if (Number(plan.req.adults) !== Number(cur.req.adults)) desc = lineInDescription_(desc, 'מספר אורחים:', cur.req.adults, plan.req.adults, rebuild);
    if (Number(plan.req.participants || 0) !== Number(cur.req.participants || 0)) desc = lineInDescription_(desc, 'משתתפי יום (כולל הכלה, מלוות ואנשי מקצוע):', cur.req.participants || '', plan.req.participants || '', rebuild, 'הערות:');
    if (desc !== kept) patch.description = desc;
  }
  // An email change removes the old address quietly (it never gets a cancellation); the new one is
  // invited by a second PATCH after this one.
  if (plan.emailChanged) {
    // Until the new address is invited, the last one invited (inviteGuest_ moves it on).
    // Not invited yet ('-': an empty property value is not kept reliably); inviteGuest_ moves it on.
    priv.invitedEmail = '-';
    patch.attendees = (cur.item.attendees || [])
      .filter(function (a) {
        return String(a.email || '').toLowerCase() !== plan.oldEmail.toLowerCase();
      });
  }
  var notify = !plan.emailChanged && args.notifyGuest === true;
  return { body: patch, query: { sendUpdates: notify ? 'all' : 'none', fields: EDIT_PATCH_FIELDS }, notified: notify };
}

/**
 * The description of a shape the form can't express (kept as it is) with one of its lines changed:
 * the line `label + oldValue` replaced by `label + newValue`, removed when the new value is empty, or
 * added before the address. A description edited in Google Calendar's web page is HTML, its lines
 * broken by <br> and its text escaped, so the old line is also looked for in its escaped forms. When
 * the old line can't be found at all, the description is rebuilt (`rebuild`) rather than left with
 * two such lines or the old one. A new line goes before `beforeLabel`'s line when there is one.
 */
function lineInDescription_(description, label, oldValue, newValue, rebuild, beforeLabel) {
  var text = String(description || '');
  var html = /<[a-z][^>]*>/i.test(text);
  var br = html ? '<br>' : '\n';
  var asHtml = function (v) {
    return esc_(v).replace(/\n/g, '<br>');
  };
  oldValue = oldValue === undefined || oldValue === null ? '' : String(oldValue);
  newValue = newValue === undefined || newValue === null ? '' : String(newValue);
  var line = newValue ? label + ' ' + (html ? asHtml(newValue) : newValue) : '';
  if (oldValue) {
    var forms = [oldValue, oldValue.replace(/\n/g, '<br>'), asHtml(oldValue), asHtml(oldValue).replace(/'/g, '&#39;'), asHtml(oldValue).replace(/'/g, '&#039;')];
    var old = '';
    forms.forEach(function (form) {
      [label + ' ', label + '&nbsp;'].forEach(function (start) {
        if (!old && text.indexOf(start + form) >= 0) old = start + form;
      });
    });
    if (!old) return rebuild ? rebuild() : text;
    if (line) return text.replace(old, function () { return line; });
    var at = text.indexOf(old);
    var after = text.slice(at + old.length);
    return text.slice(0, at) + (after.indexOf(br) === 0 ? after.slice(br.length) : after);
  }
  if (!line) return text;
  // A new line goes before `beforeLabel`'s line when there is one (stayLines_' order), else before the address.
  var next = beforeLabel ? text.indexOf(br + beforeLabel) : -1;
  if (next >= 0) return text.slice(0, next) + br + line + text.slice(next);
  var address = text.indexOf(br + br + 'כתובת:');
  if (address >= 0) return text.slice(0, address) + br + line + text.slice(address);
  return text ? text + br + line : line;
}

/** The guest's notes line (lineInDescription_). */
function notesInDescription_(description, oldNotes, newNotes, rebuild) {
  return lineInDescription_(description, 'הערות:', oldNotes, newNotes, rebuild);
}

/**
 * Invites the booking's (new) email address: Google emails only that address, and the booking
 * remembers it was invited (`invitedEmail`). Never throws.
 */
function inviteGuest_(item, email, oldEmail) {
  try {
    // The other attendees' entries as they are; the old address (if still there) and the new one out.
    var drop = [email.toLowerCase(), String(oldEmail || '').toLowerCase()];
    var keep = (item.attendees || []).filter(function (a) {
      return drop.indexOf(String(a.email || '').toLowerCase()) === -1;
    });
    calendarCall_(calendarRequest_('bookings', 'patch', '/' + encodeURIComponent(item.id), { sendUpdates: 'all', fields: 'id' }, { attendees: keep.concat([{ email: email }]), extendedProperties: { private: { invitedEmail: email } } }));
    return true;
  } catch (err) {
    console.error('the new guest address was not invited', err);
    return false;
  }
}

/**
 * The nights an edited stay would newly clash in: the new footprint (from now, for a stay already
 * running: its guest span and its closed zones clipped to now) against everything that blocks, this
 * booking left out, less the nights the old footprint already clashed in (an overlap that exists today
 * is not held against the edit). One calendar read. Used by updateBooking_ (under the lock, expiring
 * stale holds) and checkEdit_ (read-only).
 */
function editConflicts_(oldFp, newFp, excludeId, nowLocal, expireStale) {
  var edges = [oldFp, newFp].reduce(function (all, fp) {
    return all.concat([fp.start, fp.end], (fp.closed || []).map(function (c) { return c.start; }), (fp.closed || []).map(function (c) { return c.end; }));
  }, []).sort();
  var from = edges[0].slice(0, 10);
  var to = addDays(edges[edges.length - 1].slice(0, 10), 1);
  var events = blockingEvents_(from, to, { excludeId: excludeId, expireStale: !!expireStale });
  var before = {};
  spanConflicts(events, oldFp).forEach(function (n) {
    before[n] = true;
  });
  var check = newFp;
  if (newFp.start < nowLocal && nowLocal < newFp.end) {
    check = {
      start: nowLocal,
      end: newFp.end,
      closed: (newFp.closed || [])
        .filter(function (c) {
          return c.end > nowLocal;
        })
        .map(function (c) {
          return { start: c.start < nowLocal ? nowLocal : c.start, end: c.end };
        }),
    };
  }
  var out = spanConflicts(events, check).filter(function (n) {
    return !before[n];
  });
  return { nights: out, events: events, before: before };
}

/** The availability answer for an edit: null when the new stay fits, else the nights it clashes in. */
function editAvailability_(cur, plan, expireStale) {
  var found = editConflicts_(plan.oldFp, plan.newFp, cur.item.iCalUID, plan.nowLocal, expireStale);
  if (!found.nights.length) return null;
  return { ok: false, error: 'unavailable', nights: found.nights };
}

/** The WhatsApp text offered after an edit: the updated facts and a friendly line, nothing else. */
function editWhatsapp_(req, range) {
  if (!req.phone) return '';
  return waLink_(req.phone, 'שלום ' + req.name + ', עדכנו את פרטי ההזמנה שלכם בשורשים (' + STAY_TYPES[req.stayType].label + ', ' + stayDatesShort_(req, range) + '). מחכים לכם!');
}

/** A price for the history: "₪N", or "ללא" when there is none. */
function historyMoney_(n) {
  return n === null || n === undefined ? 'ללא' : '₪' + Number(n).toLocaleString('en-US');
}

/**
 * One history row per changed field (§5): dates, package, guests, extra nights, extras (count and
 * total), discount, manual price and final price with old and new values; the guest's name, phone,
 * email and notes by field name only (no addresses or note texts in the history).
 */
function editHistory_(ref, id, cur, plan) {
  var add = function (field, oldValue, newValue) {
    historyAdd_(ref, id, EDIT_HISTORY_ACTION, field, oldValue, newValue);
  };
  var oldReq = cur.req;
  var newReq = plan.req;
  var oldDates = stayDatesShort_(oldReq, cur.range);
  var newDates = stayDatesShort_(newReq, plan.range);
  if (oldDates !== newDates) add('תאריכים', oldDates, newDates);
  if (oldReq.stayType !== newReq.stayType) add('מסלול', STAY_TYPES[oldReq.stayType].label, STAY_TYPES[newReq.stayType].label);
  var oldExtra = derivedNights(oldReq, cur.range);
  var newExtra = derivedNights(newReq, plan.range);
  if (oldExtra !== newExtra) add('לילות נוספים', String(oldExtra), String(newExtra));
  if (Number(oldReq.adults) !== Number(newReq.adults)) add('אורחים', String(oldReq.adults), String(newReq.adults));
  if (Number(oldReq.participants || 0) !== Number(newReq.participants || 0)) add('משתתפי יום', String(oldReq.participants || 0), String(newReq.participants || 0));
  var seed = seedPricing(cur.pricing, Number(oldReq.estimate) || 0, cur.estimateAgreed);
  var p = plan.price.pricing;
  var extrasText = function (list) {
    var total = list.reduce(function (s, x) { return s + (Number(x.price) || 0); }, 0);
    return list.length ? list.length + ' · ' + historyMoney_(total) : 'אין';
  };
  if (plan.price.extrasChanged) add('שירותים נוספים', extrasText(seed.extras), extrasText(p.extras));
  if (seed.discountPct !== p.discountPct) add('הנחה', seed.discountPct + '%', p.discountPct + '%');
  if (seed.manualPrice !== p.manualPrice) add('מחיר ידני', historyMoney_(seed.manualPrice), historyMoney_(p.manualPrice));
  var before = priceOf_(oldReq, cur.props).amount;
  if (plan.price.changed && before !== p.final) add('מחיר סופי', historyMoney_(before), historyMoney_(p.final));
  ['name', 'phone', 'email', 'notes'].forEach(function (k) {
    if (normText_(oldReq[k]) !== normText_(newReq[k])) add(EDIT_FIELD_LABELS[k]);
  });
}

/**
 * The console's booking edit (updateBooking): args { hash, changes, final, notifyGuest, sendSummary,
 * requestId }. Answers { ok, ref, hash, whatsapp } (the new hash, so a second save from the same open
 * form is not stale), with `invited` after an email change and `emailed` when the summary was asked
 * for; or an error: not_found, not_editable, stay_not_editable, stale, invalid (+ fields),
 * unavailable (+ nights, reason), price_changed (+ final), price_needed, manual_choice.
 */
function updateBooking_(id, args) {
  args = args || {};
  // Before the lock: currentPrices_ may take it, and the lock is never nested.
  var list = currentPrices_('').prices;
  var first = findBooking_(id);
  if (!first) return { ok: false, error: 'not_found' };
  var cur = editCurrent_(first);
  if (!cur.editable) return { ok: false, error: 'not_editable' };
  var plan = editPlan_(cur, args, list);
  // Already the requested state, the invitation included: a retry of a save that went through.
  if (plan.equal && plan.attendeesMatch && !plan.error) return editDone_(cur, plan, args, first, { retried: true });
  // Anything that needs a write goes on to the lock: the same state missing only its invitation
  // too. Otherwise a changed event is stale, and an invalid target is refused before the lock.
  if (!(plan.equal && !plan.error)) {
    if (bookingHash_(first) !== String(args.hash || '')) return { ok: false, error: 'stale' };
    if (plan.error) return editError_(plan);
  }

  var lock = scriptLock_('updateBooking');
  lock.waitLock(20000);
  var patched;
  var invited;
  var notified = false;
  try {
    var item = findBooking_(id);
    if (!item) return { ok: false, error: 'not_found' };
    cur = editCurrent_(item);
    if (!cur.editable) return { ok: false, error: 'not_editable' };
    plan = editPlan_(cur, args, list);
    if (plan.equal && !plan.error) {
      // A run that died after its PATCH: only the invitation of a changed address may be missing.
      if (!plan.attendeesMatch) invited = inviteGuest_(item, plan.newEmail, cur.props.invitedEmail);
      invalidateAvailability_();
      patched = item;
    } else {
      if (bookingHash_(item) !== String(args.hash || '')) return { ok: false, error: 'stale' };
      if (plan.error) return editError_(plan);
      if (plan.spanChanged) {
        var refused = editAvailability_(cur, plan, true);
        if (refused) return refused;
      }
      var patch = editPatch_(cur, plan, args);
      assertEventFits_(patch.body);
      patched = calendarCall_(calendarRequest_('bookings', 'patch', '/' + encodeURIComponent(item.id), patch.query, patch.body));
      notified = patch.notified;
      if (plan.emailChanged && plan.newEmail) invited = inviteGuest_(patched, plan.newEmail, plan.oldEmail);
      invalidateAvailability_();
    }
  } finally {
    lock.releaseLock();
  }
  if (plan.equal) return editDone_(cur, plan, args, patched, { retried: true, invited: invited });
  var ref = String(cur.props.ref || cur.req.ref || '');
  try {
    editHistory_(ref, cur.item.iCalUID, cur, plan);
    if (notified) historyAdd_(ref, cur.item.iCalUID, 'נשלחה הודעת עדכון מ-Google');
  } catch (histErr) {
    console.error('edit history not recorded', histErr);
  }
  logEvent_('booking.updated', { ref: ref, id: cur.item.iCalUID, start: plan.range.start, end: plan.range.end, nights: stayedNights_(plan.req, plan.range) }, 'console');
  return editDone_(cur, plan, args, patched, { invited: invited, spanChanged: plan.spanChanged });
}

/** An edit's refusal as the console reads it. */
function editError_(plan) {
  var out = { ok: false, error: plan.error };
  if (plan.fields) out.fields = plan.fields;
  if (plan.error === 'price_changed') out.final = plan.price.pricing.final;
  return out;
}

/**
 * The answer after the calendar write (or for a retry, with none): the snapshot and mirrors, the
 * invitation's outcome, the summary when asked for (from the event the PATCH returned), the new hash
 * and the WhatsApp text. A retry sends no summary and says `emailed: false`, so the console offers
 * to send it again.
 */
function editDone_(cur, plan, args, item, o) {
  if (o.spanChanged || o.retried) refreshSnapshotQuietly_();
  scheduleMirrorRefresh_();
  var ref = String(cur.props.ref || cur.req.ref || '');
  var out = { ok: true, ref: ref, hash: bookingHash_(item), whatsapp: editWhatsapp_(plan.req, plan.range), nights: stayedNights_(plan.req, plan.range) };
  if (o.retried) out.retried = true;
  if (o.invited !== undefined) {
    out.invited = o.invited;
    try {
      historyAdd_(ref, cur.item.iCalUID, o.invited ? 'זימון ליומן נשלח' : 'זימון ליומן לא נשלח');
    } catch (histErr) {
      console.error('invitation history not recorded', histErr);
    }
  }
  if (args.sendSummary === true && plan.req.email) {
    if (o.retried) {
      out.emailed = false;
    } else {
      if (!item.iCalUID) item.iCalUID = cur.item.iCalUID;
      var sent = sendBookingSummary_(item, 'console');
      out.emailed = !!sent.emailed;
      if (!sent.emailed) out.emailError = sent.error || 'send';
    }
  }
  return out;
}

/**
 * The edit form's live check (checkEdit), read-only and without the lock: the price (priceEdit),
 * whether the new stay is free (the same spans and exclusions as the save, expiring nothing), the
 * nights, and the guest summary's rows as they would be sent (no price).
 */
function checkEdit_(id, args) {
  args = args || {};
  var list = currentPrices_('').prices;
  var item = findBooking_(id);
  if (!item) return { ok: false, error: 'not_found' };
  var cur = editCurrent_(item);
  if (!cur.editable) return { ok: false, error: 'not_editable' };
  var plan = editPlan_(cur, { changes: args.changes || {} }, list);
  if (plan.error === 'stay_not_editable' || (plan.error === 'invalid' && !plan.price)) return { ok: true, valid: false, error: plan.error, fields: plan.fields || {} };
  var out = {
    ok: true,
    valid: !plan.error,
    error: plan.error || '',
    fields: plan.fields || {},
    price: { pricing: plan.price.pricing, lines: plan.price.lines, needs: plan.price.needs, warnings: plan.price.warnings },
    nights: stayedNights_(plan.req, plan.range),
    span: plan.newSpan,
    conflicts: [],
    rows: summaryContent_(plan.req, cur.props, plan.range).rows,
  };
  if (plan.spanChanged) {
    var refused = editAvailability_(cur, plan, false);
    if (refused) {
      out.conflicts = refused.nights;
      if (refused.reason) out.reason = refused.reason;
    }
  }
  return out;
}

/**
 * The booking card's editing keys (getBooking_): the hash, the price now, the stored pricing, the
 * form's starting state and what may change.
 */
function editInfo_(item) {
  var cur = editCurrent_(item);
  var price = priceOf_(cur.req, cur.props);
  var span = itemSpanEvent_(item);
  var nowLocal = fmt_(new Date(), "yyyy-MM-dd'T'HH:mm");
  return {
    hash: bookingHash_(item),
    priceNow: price.amount,
    priceAgreed: price.agreed,
    pricing: cur.pricing,
    // The page seeds its price preview the way the server does (editPlan_), so the two agree.
    estimateAgreed: cur.estimateAgreed,
    editable: cur.editable,
    stayShape: cur.shape,
    edit: cur.editable ? editForm(cur.req, cur.range) : null,
    // An email change whose invitation has not gone out yet: the card offers to send it again.
    invitePending: !!normText_(cur.req.email) && invitedEmailOf_(cur.props) !== undefined && invitedEmailOf_(cur.props) !== normText_(cur.req.email).toLowerCase(),
    request: cur.editable ? cur.req : null,
    range: { start: cur.range.start, end: cur.range.end },
    stay: span.allDay ? null : { start: span.start, end: span.end },
    started: span.start <= nowLocal,
    ended: span.end <= nowLocal,
    extraNights: derivedNights(cur.req, cur.range),
    origin: String(cur.props.origin || ''),
  };
}

// ---------------------------------------------------------------------------------------------
// A pending request's limited edit (§4): the guest's details and an agreed price.

var REQUEST_EDIT_FIELDS = ['name', 'phone', 'email', 'notes'];

/**
 * The console's edit of a pending request (updateRequest): args { hash, changes: { name, phone,
 * email, notes, agreedPrice }, requestId }. Dates are not edited here (decline and rebook). The
 * request's description is rewritten with today's lines (its original price-note line is dropped;
 * the price is on the card) and only the name in its title; the hold reminder follows a new email
 * or phone. History: field names only.
 */
function updateRequest_(id, args) {
  args = args || {};
  var changes = args.changes || {};
  var lock = scriptLock_('updateRequest');
  lock.waitLock(20000);
  var item, req, next, changed;
  try {
    item = findRequest_(id);
    if (!item) return { ok: false, error: 'not_found' };
    var props = eventProps_(item);
    // A pending request, or one whose hold ran out (still approvable); anything else is decided.
    if (props.status !== 'pending' && props.status !== 'expired') return { ok: false, error: 'not_pending' };
    req = requestOf_(props);
    if (!req.stayType) return { ok: false, error: 'not_found' };
    var agreedNow = sharedAgreedPrice_(props);
    var agreedNext = agreedNow;
    var errors = {};
    if (changes.agreedPrice !== undefined) {
      var raw = changes.agreedPrice;
      agreedNext = raw === null || raw === '' || raw === 0 ? 0 : typeof raw === 'number' || /^\d+$/.test(String(raw)) ? Number(raw) : NaN;
      if (agreedNext !== 0 && !(agreedNext >= 1 && agreedNext <= PHONE_PRICE_MAX && Math.floor(agreedNext) === agreedNext)) errors.agreedPrice = 'invalid';
    }
    // validateEdit checks only the fields that differ; the stay is left as it is.
    var contact = {};
    REQUEST_EDIT_FIELDS.forEach(function (k) {
      if (changes[k] !== undefined) contact[k] = changes[k];
    });
    var v = validateEdit({ req: req, range: { start: req.start, end: req.end }, shape: '' }, contact, { today: today_(), now: '0000-00-00T00:00' });
    if (!v.ok) Object.keys(v.errors).forEach(function (k) { errors[k] = v.errors[k]; });
    if (Object.keys(errors).length) return { ok: false, error: 'invalid', fields: errors };
    changed = v.changed.filter(function (k) { return REQUEST_EDIT_FIELDS.indexOf(k) >= 0; });
    if (agreedNext !== agreedNow) changed.push('agreedPrice');
    if (!changed.length) return { ok: true, ref: String(req.ref || ''), hash: requestHash_(props), unchanged: true };
    if (requestHash_(props) !== String(args.hash || '')) return { ok: false, error: 'stale' };
    next = {};
    Object.keys(req).forEach(function (k) {
      next[k] = req[k];
    });
    REQUEST_EDIT_FIELDS.forEach(function (k) {
      next[k] = v.req[k];
    });
    var parts = splitRequest_(next);
    var shared = { request: parts.request, notes: parts.notes || null, agreedPrice: agreedNext ? String(agreedNext) : null };
    var patch = {
      description: ownerLines_(next, campaignOf_(props.campaign)).join('\n'),
      extendedProperties: { shared: shared },
    };
    // The title only when the name changes, with the mark of the request's state (as createRequestOnce_
    // and markExpired_ write it): pending, or expired (still approvable, so still editable).
    if (changed.indexOf('name') >= 0) patch.summary = (props.status === 'expired' ? '⌛ פג תוקף · ' : '⏳ ') + next.name + ' · ' + STAY_TYPES[next.stayType].label;
    assertEventFits_(patch);
    calendarCall_(calendarRequest_('requests', 'patch', '/' + encodeURIComponent(item.id), { sendUpdates: 'none', fields: 'id' }, patch));
    if (changed.indexOf('email') >= 0 || changed.indexOf('phone') >= 0) {
      try {
        reminderUpdateLocked_(item.iCalUID, next);
      } catch (remErr) {
        console.error('hold reminder not updated', remErr);
      }
    }
    // The properties as the PATCH left them (it merges the map; null removes a key).
    var after = {};
    Object.keys(props).forEach(function (k) {
      after[k] = props[k];
    });
    Object.keys(shared).forEach(function (k) {
      if (shared[k] === null) delete after[k];
      else after[k] = shared[k];
    });
    var newHash = requestHash_(after);
  } finally {
    lock.releaseLock();
  }
  scheduleMirrorRefresh_();
  var labels = { name: 'שם', phone: 'טלפון', email: 'אימייל', notes: 'הערות', agreedPrice: 'מחיר מוסכם' };
  changed.forEach(function (k) {
    historyAdd_(String(next.ref || ''), item.iCalUID, REQUEST_HISTORY_ACTION, labels[k]);
  });
  return { ok: true, ref: String(next.ref || ''), hash: newHash };
}
