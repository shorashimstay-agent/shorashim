/**
 * Deposits, payments and refunds, the balance and the payment status (ClickUp z8r3fec8my,
 * z8r3fec8mw; plan P6, docs/private/p6-payments-plan.md).
 * - The ledger is the private admin sheet's `תשלומים` tab: protected, append-only, created on the first
 *   write. A row is never edited: a wrong one is cancelled by a `void` row. Every cell is text
 *   (text_()), amounts as digits.
 * - The site takes no payments; it tracks those the owner records by hand. How a payment was made is
 *   not recorded for now (user decision, 16.12.2026): the method column stays, empty, for later, and a
 *   method an older console page sends is ignored.
 * - Rows hold no guest name, address or free text. "Entered by" is the operator's display name, as
 *   the history keeps it (the owner's own label, not a guest's).
 * - A booking's rows are found by its event id (iCalUID), which never changes when it is edited or
 *   renumbered; the ref is kept for reading the tab by eye.
 * - The balance and the payment status are derived (shared/rules.js money), never stored. No amount
 *   is ever put in a guest message.
 * - A ledger write takes the script lock on its own, never inside a calendar critical section, and
 *   flushes before releasing it so the next duplicate or `too_much` check sees the row. The totals
 *   are read from the tab every time (no cache: one read per overview at this volume).
 */

var PAYMENTS_TAB = 'תשלומים';
var PAYMENTS_PROTECTION = 'יומן תשלומים: נכתב רק מהמסוף ואינו נערך. רישום שגוי מבוטל ברישום ביטול.';
var PAYMENT_COLUMNS = ['מזהה', 'מספר', 'אירוע', 'תאריך', 'סכום ₪', 'סוג', 'אמצעי', 'מבטל את', 'נרשם', 'נרשם על ידי'];
var PAYMENT_ID_RE = /^[\w-]{8,64}$/;

/** The ledger tab, made (and protected) the first time a payment is written. */
function paymentsTab_(ss) {
  var sheet = ss.getSheetByName(PAYMENTS_TAB);
  if (sheet) return sheet;
  sheet = adminTab_(ss, PAYMENTS_TAB, PAYMENT_COLUMNS);
  var protection = sheet.protect().setDescription(PAYMENTS_PROTECTION);
  protection.removeEditors(protection.getEditors());
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  return sheet;
}

/**
 * Every ledger row, in the tab's order. No tab yet is no rows; a failed read throws (the callers say
 * "התשלומים לא נטענו" rather than show a balance that may be wrong).
 * @returns {Array<{ id: string, ref: string, eventId: string, date: string, amount: number, kind: string, method: string, voids: string, at: string, by: string }>}
 */
function readPayments_() {
  if (!CONFIG.adminSheetId) return [];
  var sheet = SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(PAYMENTS_TAB);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, PAYMENT_COLUMNS.length).getDisplayValues().filter(function (r) {
    return r[0];
  }).map(function (r) {
    return { id: r[0], ref: r[1], eventId: r[2], date: r[3], amount: Number(String(r[4]).replace(/,/g, '')) || 0, kind: r[5], method: r[6], voids: r[7], at: r[8], by: r[9] };
  });
}

/** One booking's rows, by its event id. */
function paymentsFor_(all, eventId) {
  return all.filter(function (r) {
    return r.eventId === eventId;
  });
}

/**
 * The rows as the card lists them: every row (a void too), deduplicated by id, each with whether a
 * void cancelled it. No guest data: the date, amount, kind and who entered it.
 */
function paymentView_(rows) {
  var seen = {};
  var unique = rows.filter(function (r) {
    if (seen[r.id]) return false;
    seen[r.id] = true;
    return true;
  });
  var voided = {};
  unique.forEach(function (r) {
    if (r.kind === 'void' && r.voids && seen[r.voids]) voided[r.voids] = true;
  });
  return unique.map(function (r) {
    return { id: r.id, date: r.date, amount: r.amount, kind: r.kind, voids: r.voids, voided: !!voided[r.id], at: r.at, by: r.by };
  });
}

/** Paid per event id (Σ payments − Σ refunds, voids applied), from one read of the tab. Throws if it can't be read. */
function paidByEvent_() {
  var byEvent = {};
  readPayments_().forEach(function (r) {
    (byEvent[r.eventId] = byEvent[r.eventId] || []).push(r);
  });
  var paid = {};
  Object.keys(byEvent).forEach(function (id) {
    paid[id] = paidOf(byEvent[id]);
  });
  return { paid: paid, has: byEvent };
}

/** Whether a booking event can take payments: a website booking or a console (phone, manual) one. */
function payable_(props) {
  return props.source === 'website' || (props.source === 'console' && props.kind === 'phone');
}

/**
 * The fee a ביטולים line fixed at cancellation: its number column (P6), else, for an older line,
 * the band label of a free band (0), else the ₪ amount at the end of its fee text; null when not
 * known ("דמי ביטול לא ידועים").
 */
function cancelFeeOf_(row) {
  var fixed = String(row.feeAmount || '').replace(/,/g, '');
  if (/^\d+$/.test(fixed)) return Number(fixed);
  var text = String(row.feeText || '');
  if (text.indexOf(FEE_BAND_LABELS.ours) === 0 || text.indexOf(FEE_BAND_LABELS.free) === 0) return 0;
  var m = text.match(/ · ₪([\d,]+)$/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/**
 * A cancelled booking's money from its ביטולים line and its ledger rows, as information only: the fee
 * fixed at cancellation, what is paid now, and the credit to return. No payment label (16.12.2026).
 */
function cancelMoneyOf_(row, rows) {
  return cancelledMoney(cancelFeeOf_(row), paidOf(rows));
}

/**
 * What a payment is recorded on: a website or phone booking in the bookings calendar, or a cancelled
 * one through its ביטולים line's event id (refunds after a cancellation). Everything else is
 * `not_a_booking`: requests (a deposit is recorded once approved), closings and holds, and events
 * made by hand in Google Calendar (no request, no price).
 */
function paymentTarget_(id) {
  if (!id) return { ok: false, error: 'not_a_booking' };
  var item = findBooking_(id);
  if (item) {
    var props = eventProps_(item);
    if (!payable_(props)) return { ok: false, error: 'not_a_booking' };
    var req = requestOf_(props);
    return { ok: true, kind: 'booking', id: item.iCalUID, ref: String(props.ref || req.ref || ''), price: priceOf_(req, props), created: bookingConfirmed_(item, props) };
  }
  var row = cancelledRows_().filter(function (r) {
    return r.id === id;
  })[0];
  if (row) return { ok: true, kind: 'cancelled', id: row.id, ref: String(row.ref || ''), row: row };
  return { ok: false, error: 'not_a_booking' };
}

/**
 * The history's before/after of a payment: the payment status, or for a cancelled booking (which has
 * no payment status) what is paid.
 */
function paymentStatusText_(target, rows) {
  if (target.kind === 'cancelled') return 'שולם ₪' + paidOf(rows).toLocaleString('en-US');
  return money(target.price, rows).status;
}

/** The answer of a payment op: the booking's rows as the card lists them, and its money. */
function paymentAnswer_(target, rows, extra) {
  var out = { ok: true, payments: paymentView_(rows) };
  if (target.kind === 'cancelled') out.cancelMoney = cancelMoneyOf_(target.row, rows);
  else out.money = money(target.price, rows);
  Object.keys(extra || {}).forEach(function (k) {
    out[k] = extra[k];
  });
  return out;
}

/** Appends one ledger row (every cell text) and flushes it, under the caller's lock. */
function appendPayment_(row) {
  var sheet = paymentsTab_(SpreadsheetApp.openById(CONFIG.adminSheetId));
  // The method column (G) stays empty: methods are out of scope for now.
  sheet.appendRow([row.id, row.ref, row.eventId, row.date, String(row.amount), row.kind, '', row.voids || '', row.at, row.by].map(text_));
  SpreadsheetApp.flush();
}

/**
 * Records a payment or a refund (console `addPayment`): args { kind, amount, date, requestId } (a
 * `method` from an older page is ignored); `id` is the booking's iCalUID. The requestId is the row's id: the same one again is a
 * success with nothing written (`duplicate`) when it is the same payment, and `id_reused` when it is
 * not. A refund may not take the paid total below 0 (`too_much`).
 */
function addPayment_(id, args) {
  args = args || {};
  var requestId = String(args.requestId || '');
  if (!PAYMENT_ID_RE.test(requestId)) return { ok: false, error: 'bad_request' };
  var v = validatePayment(args, today_());
  if (!v.ok) return { ok: false, error: 'invalid', fields: v.errors };
  if (!CONFIG.adminSheetId) return { ok: false, error: 'not_configured' };
  var p = v.payment;
  var target = paymentTarget_(id);
  if (!target.ok) return target;
  // A typo'd year is caught: not more than a year before the booking was made. (A cancelled booking's
  // line keeps no creation date.)
  if (target.kind === 'booking' && target.created && p.date < addDays(target.created, -365)) return { ok: false, error: 'invalid', fields: { date: 'too_early' } };
  var rows;
  var before;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var all = readPayments_();
    var same = all.filter(function (r) {
      return r.id === requestId;
    })[0];
    if (same) {
      var equal = same.eventId === target.id && same.kind === p.kind && same.amount === p.amount && same.date === p.date;
      if (!equal) return { ok: false, error: 'id_reused' };
      return paymentAnswer_(target, paymentsFor_(all, target.id), { duplicate: true });
    }
    rows = paymentsFor_(all, target.id);
    if (p.kind === 'refund' && paidOf(rows) - p.amount < 0) return { ok: false, error: 'too_much', paid: paidOf(rows) };
    before = paymentStatusText_(target, rows);
    var row = { id: requestId, ref: target.ref, eventId: target.id, date: p.date, amount: p.amount, kind: p.kind, voids: '', at: fmt_(new Date(), 'yyyy-MM-dd HH:mm'), by: HISTORY_ACTOR_ };
    appendPayment_(row);
    rows.push(row);
  } finally {
    lock.releaseLock();
  }
  // The row is saved: whatever happens now, the answer is ok.
  try {
    var after = paymentStatusText_(target, rows);
    var action = (p.kind === 'refund' ? 'החזר נרשם' : 'תשלום נרשם') + ' · ₪' + p.amount.toLocaleString('en-US');
    historyAdd_(target.ref, target.id, action, 'תשלום', before, after);
    return paymentAnswer_(target, rows);
  } catch (err) {
    console.error('the payment is saved; its answer was not built', err);
    return { ok: true };
  }
}

/**
 * Cancels a wrong ledger row with a `void` row (console `voidPayment`): args { paymentId, requestId }.
 * In this order: the requestId already used for this same void → success (`duplicate`), for anything
 * else → `id_reused`; the target must be this booking's, not a void (`invalid`), and not voided yet
 * (`already_voided`); voiding a payment may not take the paid total below 0 (`too_much`). The void
 * copies the target's amount, dated today.
 */
function voidPayment_(id, args) {
  args = args || {};
  var requestId = String(args.requestId || '');
  if (!PAYMENT_ID_RE.test(requestId)) return { ok: false, error: 'bad_request' };
  var paymentId = String(args.paymentId || '');
  if (!PAYMENT_ID_RE.test(paymentId)) return { ok: false, error: 'invalid', fields: { paymentId: 'invalid' } };
  if (!CONFIG.adminSheetId) return { ok: false, error: 'not_configured' };
  var target = paymentTarget_(id);
  if (!target.ok) return target;
  var rows;
  var before;
  var voided;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var all = readPayments_();
    var same = all.filter(function (r) {
      return r.id === requestId;
    })[0];
    if (same) {
      if (same.kind === 'void' && same.voids === paymentId && same.eventId === target.id) return paymentAnswer_(target, paymentsFor_(all, target.id), { duplicate: true });
      return { ok: false, error: 'id_reused' };
    }
    rows = paymentsFor_(all, target.id);
    voided = rows.filter(function (r) {
      return r.id === paymentId;
    })[0];
    if (!voided) return { ok: false, error: 'invalid', fields: { paymentId: 'not_found' } };
    if (voided.kind === 'void') return { ok: false, error: 'invalid', fields: { paymentId: 'is_void' } };
    var already = rows.some(function (r) {
      return r.kind === 'void' && r.voids === paymentId;
    });
    if (already) return { ok: false, error: 'already_voided' };
    if (voided.kind === 'payment' && paidOf(rows) - voided.amount < 0) return { ok: false, error: 'too_much', paid: paidOf(rows) };
    before = paymentStatusText_(target, rows);
    var row = { id: requestId, ref: target.ref, eventId: target.id, date: today_(), amount: voided.amount, kind: 'void', voids: paymentId, at: fmt_(new Date(), 'yyyy-MM-dd HH:mm'), by: HISTORY_ACTOR_ };
    appendPayment_(row);
    rows.push(row);
  } finally {
    lock.releaseLock();
  }
  try {
    historyAdd_(target.ref, target.id, 'רישום תשלום בוטל', 'תשלום', before, paymentStatusText_(target, rows));
    return paymentAnswer_(target, rows);
  } catch (err) {
    console.error('the void is saved; its answer was not built', err);
    return { ok: true };
  }
}

/**
 * The card's payments: the rows, and the money they give (a booking's balance and status, or a
 * cancelled booking's fee, credit and label). A failed read gives `paymentsError` and nothing else, so
 * the card shows no label, balance or form.
 */
function cardPayments_(card, target) {
  try {
    var rows = paymentsFor_(readPayments_(), target.id);
    card.payments = paymentView_(rows);
    if (target.kind === 'cancelled') card.cancelMoney = cancelMoneyOf_(target.row, rows);
    else card.money = money(target.price, rows);
  } catch (err) {
    console.error('payments not read for the card', err);
    card.paymentsError = true;
  }
}

/**
 * Staging only (CONFIG.testHooks): removes the suite's ledger rows by event id only: the ids given,
 * and, with a tag, the event ids of the tag's cancelled bookings (testKeys_, as the history's prune).
 * Never by ref: a ref is not unique across a renumbering, and a row is a booking's by its event id.
 * Run before the cancellation lines are pruned.
 */
function testPrunePayments_(keys, tag) {
  if (!CONFIG.adminSheetId) return { ok: false, error: 'no_sheet' };
  var want = testKeys_(keys, tag);
  var sheet = SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(PAYMENTS_TAB);
  if (!sheet || sheet.getLastRow() < 2) return { ok: true, removed: 0 };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var removed = 0;
  try {
    // Column C (event id); bottom up, so the rows still to check keep their numbers.
    var values = sheet.getRange(2, 3, sheet.getLastRow() - 1, 1).getDisplayValues();
    for (var i = values.length - 1; i >= 0; i--) {
      if (values[i][0] && want[values[i][0]]) {
        sheet.deleteRow(i + 2);
        removed++;
      }
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { ok: true, removed: removed };
}
