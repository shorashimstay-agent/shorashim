// The bride agreement (docs/private/bride-agreement-plan.md, ClickUp epic z8r3fedg39).
//
// The owner sends it from the booking card (no automatic send). We fill a Google Doc template from the
// booking and the hour rules in shared/rules.js (agreementRulesHours_), sign it for Shorashim ("שרי מרון" in a handwriting font),
// export a PDF and hand it to SignWell (SignWell.js), which collects the bride's signature only. We
// send her the link ourselves (email, or the console's WhatsApp button). SignWell tells us what
// happened through a passive webhook (doPost ?action=signwell); the morning cleanup (z8r3fedcyd)
// reconciles anything missed.
//
// The agreement's state is one private property, `agreement` (JSON), on the booking's event:
//   { state, since, nonce, docId, reason, invite, sentAt, hash, issued, signedFileId, signedAt }
// Every change is a check-and-set under a short script lock that never covers UrlFetch, Docs or Drive.
//
// CONFIG.agreement (booking-config): { templateId, folderId, signatureName, signatureFont,
// fallbackEmail, expiresDays }.

var AGREEMENT_PROP = 'agreement';
var AGREEMENT_STALE_MS = 15 * 60 * 1000;
var AGREEMENT_PENDING_DELETES = 'agreement:pendingDeletes';
var AGREEMENT_PDF_TO_SAVE = 'agreement:pdfToSave';
var AGREEMENT_LIST_MAX = 100;
var AGREEMENT_TEST_FILES = 'agreement:testFiles';

// The package lines of the template, in order. Offsets are days from the wedding date (entry, exit);
// `stayTypes` are the booking types that tick the line: the Friday lines only the Friday packages. An
// older regular package booked for a Friday or holiday eve keeps its own line and hours (P2 plan §12.3).
var AGREEMENT_LINES = [
  { key: 'wedding_night', label: 'ליל כלולות', inDay: 0, outDay: 1, stayTypes: ['wedding_night'] },
  { key: 'bride_day', label: 'התארגנות כלה', inDay: 0, outDay: 0, stayTypes: ['bride_day'] },
  { key: 'bride_night_day', label: 'לילה לפני ויום התארגנות', inDay: -1, outDay: 0, stayTypes: ['bride_night_day'] },
  { key: 'bride_day_wedding_night', label: 'התארגנות וליל כלולות', inDay: 0, outDay: 1, stayTypes: ['bride_day_wedding_night'] },
  { key: 'bride_combined', label: 'המסלול המשולב', inDay: -1, outDay: 1, stayTypes: ['bride_combined'] },
  { key: 'bride_friday', label: 'התארגנות ביום שישי', inDay: -1, outDay: 0, stayTypes: ['bride_friday'] },
  { key: 'bride_friday_wedding_night', label: 'התארגנות ביום שישי וליל כלולות', inDay: -1, outDay: 1, stayTypes: ['bride_friday_wedding_night'] },
];

// States: from which a new document may be created, which are "open" at SignWell, and which end.
var AGREEMENT_CAN_SEND = ['none', 'failed', 'cancelled', 'declined', 'expired'];
var AGREEMENT_OPEN = ['sending', 'waiting', 'viewed'];
var AGREEMENT_LABELS = {
  none: 'לא נשלח',
  sending: 'בשליחה',
  waiting: 'ממתין לחתימה',
  viewed: 'נצפה',
  completing: 'נחתם',
  signed_pdf_pending: 'נחתם, העותק בדרך',
  completed: 'נחתם',
  failed: 'נכשל',
  cancelled: 'בוטל',
  declined: 'המזמין/ה סירב/ה לחתום',
  expired: 'פג תוקף',
};

function agreementConfig_() {
  var c = (typeof CONFIG !== 'undefined' && CONFIG.agreement) || {};
  return {
    templateId: String(c.templateId || ''),
    folderId: String(c.folderId || ''),
    signatureName: String(c.signatureName || 'שרי מרון'),
    signatureFont: String(c.signatureFont || 'Gveret Levin'),
    signatureSize: Number(c.signatureSize) || 22,
    // SignWell needs a recipient address; with send_email off it writes to nobody, so the owner's will do.
    fallbackEmail: String(c.fallbackEmail || CONFIG.notifyEmail || CONFIG.ownerEmail || ''),
    expiresDays: Number(c.expiresDays) || 30,
  };
}

/** Which environment this script is, as written into each document's metadata. */
function agreementEnv_() {
  return CONFIG.testHooks === true ? 'staging' : 'production';
}

// ---------------------------------------------------------------------------
// Pure parts (tested in Node: apps-script/agreement.test.mjs)

function agreementLine_(key) {
  for (var i = 0; i < AGREEMENT_LINES.length; i++) if (AGREEMENT_LINES[i].key === key) return AGREEMENT_LINES[i];
  return null;
}

/**
 * The line a booking ticks: its stay type's own (the Friday packages their Friday lines; an older
 * regular package on a Friday or holiday eve its own line, with its own hours). A couple stay, or an
 * unknown type, has none. `wedding` and `hours` are kept for callers.
 */
function agreementLineFor_(stayType, wedding, hours) {
  for (var i = 0; i < AGREEMENT_LINES.length; i++) if (AGREEMENT_LINES[i].stayTypes.indexOf(stayType) >= 0) return AGREEMENT_LINES[i].key;
  return null;
}

/**
 * Each line's hours and day offsets, { key: { in, out, inDay, outDay } }, from the one hours table the
 * site and the calendar use (shared/rules.js stayHours, P2): the Friday lines included. `wedding` is
 * kept for callers; the hours do not depend on the date (which line is ticked does: agreementLineFor_).
 */
function agreementRulesHours_(wedding) {
  var out = {};
  AGREEMENT_LINES.forEach(function (line) {
    var h = stayHours(line.stayTypes[0] || line.key);
    if (h) out[line.key] = { in: h.in, out: h.out, inDay: h.inDay, outDay: h.outDay };
  });
  return out;
}

/**
 * The stay the agreement prints. `span` is the stored span (storedSpan: what the calendar holds now),
 * `times` the ticked line's { in, out, inDay, outDay }, `fix` the owner's corrections of the top
 * entry and exit times ({ entryTime, exitTime }, each optional). Returns { entry: {date, time},
 * exit: {date, time}, ext, fit, line: {in, out} } where fit is 'equal', 'extended' or 'mismatch'
 * (dates compared with the package's own span) and `line` the hours the ticked line prints.
 * A correction of an end that is the package's own end changes the line too, so the two never differ.
 */
function agreementStay_(lineKey, wedding, span, times, fix) {
  var line = agreementLine_(lineKey);
  var inDay = typeof times.inDay === 'number' ? times.inDay : line.inDay;
  var outDay = typeof times.outDay === 'number' ? times.outDay : line.outDay;
  var ownIn = addDays(wedding, inDay);
  var ownOut = addDays(wedding, outDay);
  var stayIn = String(span.start).slice(0, 10);
  var stayOut = String(span.end).slice(0, 10);
  var fit;
  if (stayIn === ownIn && stayOut === ownOut) fit = 'equal';
  else if (stayIn <= ownIn && stayOut >= ownOut) fit = 'extended';
  else fit = 'mismatch';
  var hhmmRe = /^\d{2}:\d{2}$/;
  var fixIn = fix && hhmmRe.test(String(fix.entryTime || '')) ? fix.entryTime : '';
  var fixOut = fix && hhmmRe.test(String(fix.exitTime || '')) ? fix.exitTime : '';
  var lineHours = { in: times.in, out: times.out };
  var entry = { date: stayIn, time: stayIn === ownIn ? times.in : String(span.start).slice(11, 16) };
  var exit = { date: stayOut, time: stayOut === ownOut ? times.out : String(span.end).slice(11, 16) };
  if (fixIn) {
    entry.time = fixIn;
    if (stayIn === ownIn) lineHours.in = fixIn;
  }
  if (fixOut) {
    exit.time = fixOut;
    if (stayOut === ownOut) lineHours.out = fixOut;
  }
  return { entry: entry, exit: exit, ext: fit === 'extended' ? { in: stayIn, out: stayOut } : null, fit: fit, line: lineHours };
}

/** The booking's added services (P5 pricing extras), by name: what "תוספות והסכמות" lists. */
function agreementExtras_(props) {
  var p = pricingOf_(props);
  var list = p && Array.isArray(p.extras) ? p.extras : [];
  return list
    .map(function (x) {
      return String((x && x.label) || '').trim();
    })
    .filter(Boolean)
    .join(', ');
}

/** dd/MM/yyyy for a yyyy-MM-dd date. */
function agreementDate_(date) {
  var p = String(date || '').split('-');
  return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : '';
}

/**
 * Every placeholder's value: `[[name]]` in the template. `d` is { name, phone, email, approved,
 * wedding, price, line, stay, hours (the rules', for the lines not ticked), signedOn }.
 */
function agreementFields_(d) {
  var f = {
    name: d.name,
    phone: d.phone,
    email: d.email || '—',
    approved: agreementDate_(d.approved),
    wedding: agreementDate_(d.wedding),
    price: String(d.price),
    extras: d.extras || '—',
    'entry.date': agreementDate_(d.stay.entry.date),
    'entry.time': d.stay.entry.time,
    'exit.date': agreementDate_(d.stay.exit.date),
    'exit.time': d.stay.exit.time,
    'ext.in_date': d.stay.ext ? agreementDate_(d.stay.ext.in) : '',
    'ext.out_date': d.stay.ext ? agreementDate_(d.stay.ext.out) : '',
    'ext.line': d.stay.ext ? 'האירוח כולל לילות נוספים: מ־' + agreementDate_(d.stay.ext.in) + ' ועד ' + agreementDate_(d.stay.ext.out) + ', כמפורט במועדי הכניסה והיציאה לעיל.' : '',
    signature: d.signatureName,
    'signature.name': d.signatureName,
    'signature.date': agreementDate_(d.signedOn),
  };
  AGREEMENT_LINES.forEach(function (line) {
    var ticked = line.key === d.line;
    var h = ticked ? d.times : d.hours[line.key];
    f['box.' + line.key] = ticked ? '☒' : '☐';
    f[line.key + '.in'] = h ? h.in : '—';
    f[line.key + '.out'] = h ? h.out : '—';
  });
  return f;
}

/** What is wrong with the filled text before upload, or ''. */
function agreementFillProblem_(text) {
  var left = /\[\[[^\]]*\]\]/.exec(text);
  if (left) return 'placeholder_left:' + left[0];
  var tags = String(text).match(/\{\{[^}]*\}\}/g) || [];
  // One tag: the guest's signature. The agreement's date is at its top ("שנערך ונחתם ביום …"); SignWell's
  // audit page records when each side signed.
  if (tags.length !== 1 || tags[0] !== '{{signature:1:y}}') return 'tags';
  var ticked = (String(text).match(/☒/g) || []).length;
  if (ticked !== 1) return 'boxes:' + ticked;
  return '';
}

/** A short digest of what the agreement says about the booking: a change means it is out of date. */
function agreementHash_(v) {
  var parts = [v.name, v.phone, v.email || '', v.approved, v.wedding, v.line, v.stay.entry.date, v.stay.entry.time, v.stay.exit.date, v.stay.exit.time, v.stay.ext ? v.stay.ext.in + '>' + v.stay.ext.out : '', v.price, v.extras || ''];
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, parts.join('|'), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).slice(0, 22);
}

/** The stored agreement of a booking's props, with the lazy timeouts applied. */
function agreementOf_(props, now) {
  var a;
  try {
    a = JSON.parse((props && props[AGREEMENT_PROP]) || 'null');
  } catch (e) {
    a = null;
  }
  if (!a || typeof a !== 'object' || !AGREEMENT_LABELS[a.state]) a = { state: 'none' };
  var age = now - (Number(a.since) || 0);
  if (a.state === 'sending' && age > AGREEMENT_STALE_MS) {
    a.state = 'failed';
    a.reason = a.reason || 'timeout';
  } else if (a.state === 'completing' && age > AGREEMENT_STALE_MS) {
    a.state = 'signed_pdf_pending';
  }
  return a;
}

// ---------------------------------------------------------------------------
// Reading what the agreement needs

/**
 * Everything the agreement prints for a booking, before the owner's corrections. Returns
 * { ok: false, error } when the booking can't have one, else { ok: true, item, props, req, d }.
 */
function agreementData_(id, opts) {
  var item = findBooking_(String(id || ''));
  if (!item) return { ok: false, error: 'not_found' };
  var props = eventProps_(item);
  if (!isCancellable_(item, props)) return { ok: false, error: 'not_a_booking' };
  var req = requestOf_(props);
  if (!req || !STAY_TYPES[req.stayType] || req.stayType === 'couple') return { ok: false, error: 'no_agreement_for_type' };
  var range = itemRange_(item);
  var atEvent = requestAtEvent(req, range);
  var price = priceOf_(req, props);
  if (!price.agreed || price.amount === null) return { ok: false, error: 'price_not_agreed' };
  // Only a wedding night of more than one night needs the owner to name the wedding date: one of its nights.
  var askWedding = req.stayType === 'wedding_night' && range.nights > 1;
  var given = opts && /^\d{4}-\d{2}-\d{2}$/.test(String(opts.wedding || '')) && String(opts.wedding) >= range.start && String(opts.wedding) < range.end ? String(opts.wedding) : '';
  if (askWedding && !given) return { ok: false, error: 'wedding_date_needed' };
  var wedding = askWedding ? given : atEvent.checkIn;
  var hours = agreementRulesHours_(wedding);
  var line = agreementLineFor_(req.stayType, wedding, hours);
  if (!line) return { ok: false, error: 'no_agreement_for_type' };
  var times = hours[line] || null;
  if (!times || !times.in || !times.out) return { ok: false, error: 'hours_missing:' + line };
  var fix = {};
  if (opts && /^\d{2}:\d{2}$/.test(String(opts.entryTime || ''))) fix.entryTime = String(opts.entryTime);
  if (opts && /^\d{2}:\d{2}$/.test(String(opts.exitTime || ''))) fix.exitTime = String(opts.exitTime);
  if (askWedding) fix.wedding = wedding;
  var span = storedSpan(req, range.start, range.end);
  var stay = agreementStay_(line, wedding, span, times, fix);
  if (stay.fit === 'mismatch') return { ok: false, error: 'stay_does_not_match_package' };
  var email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(req.email || '')) ? String(req.email) : '';
  var d = {
    name: String(req.name || ''),
    phone: String(req.phone || ''),
    email: email,
    approved: bookingConfirmed_(item, props),
    wedding: wedding,
    price: price.amount,
    extras: agreementExtras_(props),
    line: line,
    times: stay.line,
    fix: fix,
    hours: hours,
    stay: stay,
    ref: String(props.ref || req.ref || ''),
    lang: req.lang === 'en' ? 'en' : 'he',
  };
  return { ok: true, item: item, props: props, req: req, d: d };
}

/** A booking's agreement state for the lists (overview, sheet): '' when none was ever sent. */
function agreementListState_(props) {
  if (!props || !props[AGREEMENT_PROP]) return '';
  var a = agreementOf_(props, Date.now());
  return a.state === 'none' ? '' : a.state;
}

/** The console's preview: what the agreement would print, and the warnings, without sending. */
function agreementPreview_(id, args) {
  var r = agreementData_(id, args || {});
  if (!r.ok) return r;
  var d = r.d;
  var warnings = [];
  var rulesTimes = r.d.hours[d.line];
  if (rulesTimes && (rulesTimes.in !== d.times.in || rulesTimes.out !== d.times.out || d.fix.entryTime || d.fix.exitTime)) warnings.push('times_corrected');
  return {
    ok: true,
    line: d.line,
    lineLabel: agreementLine_(d.line).label,
    entry: d.stay.entry,
    exit: d.stay.exit,
    ext: d.stay.ext,
    wedding: d.wedding,
    price: d.price,
    email: d.email ? 'yes' : 'no',
    warnings: warnings,
    agreement: agreementPublic_(agreementOf_(r.props, Date.now()), r.props, d),
  };
}

/** What the console may see of a stored agreement: no links, no IDs. */
function agreementPublic_(a, props, d) {
  var out = { state: a.state, label: AGREEMENT_LABELS[a.state], invite: a.invite || '', sentAt: a.sentAt || '', reason: a.reason || '', signedAt: a.signedAt || '', hasPdf: !!(a.signedFileId || (a.previous && a.previous.signedFileId)) };
  if (d && a.hash && ['waiting', 'viewed', 'completed', 'signed_pdf_pending', 'completing'].indexOf(a.state) >= 0) {
    try {
      out.outOfDate = agreementHash_(d) !== a.hash;
    } catch (e) {
      out.outOfDate = false;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Storage: check-and-set on the booking's private property

/**
 * Under a short script lock: reads the booking, applies the lazy timeouts, and when `fn(a)` returns a
 * new agreement object writes it. `fn` returns null to refuse (nothing written). Returns
 * { ok, agreement, item } or { ok: false, error }.
 */
function agreementCas_(id, fn) {
  var lock = scriptLock_('agreement');
  lock.waitLock(20000);
  try {
    var item = findBooking_(String(id || ''));
    if (!item) return { ok: false, error: 'not_found' };
    var cur = agreementOf_(eventProps_(item), Date.now());
    var next = fn(JSON.parse(JSON.stringify(cur)));
    if (!next) return { ok: false, error: 'state:' + cur.state, agreement: cur, item: item };
    calendarCall_(calendarRequest_('bookings', 'patch', '/' + encodeURIComponent(item.id), { sendUpdates: 'none', fields: 'id' }, { extendedProperties: { private: (function () {
      var p = {};
      p[AGREEMENT_PROP] = JSON.stringify(next);
      return p;
    })() } }));
    return { ok: true, agreement: next, previous: cur, item: item };
  } finally {
    lock.releaseLock();
  }
}

function agreementSet_(a, state, extra) {
  a.state = state;
  a.since = Date.now();
  Object.keys(extra || {}).forEach(function (k) {
    a[k] = extra[k];
  });
  return a;
}

/** A Script Property list (pending deletes, PDFs to save): add once, capped. */
function agreementListAdd_(key, entry) {
  var lock = scriptLock_('agreementList');
  lock.waitLock(10000);
  try {
    var p = PropertiesService.getScriptProperties();
    var list = [];
    try {
      list = JSON.parse(p.getProperty(key) || '[]');
    } catch (e) {
      list = [];
    }
    if (!list.some(function (x) { return JSON.stringify(x) === JSON.stringify(entry); })) list.push(entry);
    p.setProperty(key, JSON.stringify(list.slice(-AGREEMENT_LIST_MAX)));
  } finally {
    lock.releaseLock();
  }
}

// "Once" claims are Script Properties (one per key, valued with the time it was taken), never the
// cache: CacheService keeps an entry 6 hours at most, and SignWell retries a delivery hours later
// (our web app answers its webhook with a 302, which it counts as a failure). The reconcile prunes
// claims older than AGREEMENT_ONCE_DAYS.
var AGREEMENT_ONCE_PREFIX = 'agreement:once:';
var AGREEMENT_ONCE_DAYS = 60;

/** True the first time a key is claimed, false ever after (until pruned): one save, one alert. */
function agreementClaimOnce_(key) {
  var p = PropertiesService.getScriptProperties();
  var lock = scriptLock_('agreementOnce');
  lock.waitLock(10000);
  try {
    if (p.getProperty(AGREEMENT_ONCE_PREFIX + key)) return false;
    p.setProperty(AGREEMENT_ONCE_PREFIX + key, String(Date.now()));
    return true;
  } finally {
    lock.releaseLock();
  }
}

/** Whether a key was claimed (or marked), without claiming it. */
function agreementSeen_(key) {
  return !!PropertiesService.getScriptProperties().getProperty(AGREEMENT_ONCE_PREFIX + key);
}

/** Marks a key as done (a saved signed copy), whether or not it was claimed before. */
function agreementMark_(key) {
  PropertiesService.getScriptProperties().setProperty(AGREEMENT_ONCE_PREFIX + key, String(Date.now()));
}

var AGREEMENT_SAVING_STALE_MS = 10 * 60 * 1000;

/**
 * The one way a signed copy is saved: at most once per document, ever. Under a short lock it reads
 * the durable record (`saved:<docId>` = "time|fileId") and an in-flight claim (`saving:<docId>`, stale
 * after 10 minutes); the download and the Drive save run outside the lock. Returns { fileId, already }
 * (the copy existed: its file ID), { inFlight: true } (another run is saving it) or { fileId: '' }.
 */
function agreementSaveSignedOnce_(docId, ref) {
  var p = PropertiesService.getScriptProperties();
  var savedKey = AGREEMENT_ONCE_PREFIX + 'saved:' + docId;
  var savingKey = AGREEMENT_ONCE_PREFIX + 'saving:' + docId;
  var lock = scriptLock_('agreementSave');
  lock.waitLock(10000);
  try {
    var saved = p.getProperty(savedKey);
    if (saved) return { fileId: String(saved).split('|')[1] || '', already: true };
    var saving = Number(p.getProperty(savingKey)) || 0;
    if (saving && Date.now() - saving < AGREEMENT_SAVING_STALE_MS) return { inFlight: true };
    p.setProperty(savingKey, String(Date.now()));
  } finally {
    lock.releaseLock();
  }
  var fileId = '';
  var recorded = false;
  try {
    fileId = agreementSaveSigned_(docId, ref);
  } finally {
    // The record first and without the lock (one property write is atomic, and a busy lock must
    // never lose it); then the in-flight claim goes, best effort (it goes stale on its own).
    if (fileId) {
      for (var i = 0; i < 3 && !recorded; i++) {
        try {
          if (i) Utilities.sleep(500);
          p.setProperty(savedKey, Date.now() + '|' + fileId);
          recorded = true;
        } catch (e) {
          console.error('saved record not written', e);
        }
      }
      if (!recorded) logEvent_('agreement.record_failed', { ref: ref, id: fileId, why: 'saved record' }, 'system');
    }
    // Without its record the copy must not be saved again blind: the in-flight claim then stays and
    // expires on its own (AGREEMENT_SAVING_STALE_MS), delaying any retry.
    if (!fileId || recorded) {
      try {
        p.deleteProperty(savingKey);
      } catch (e) {
        console.error('saving claim not cleared', e);
      }
    }
  }
  return { fileId: fileId, already: false };
}

/** Drops claims older than AGREEMENT_ONCE_DAYS. Returns how many. */
function agreementPruneOnce_(now) {
  var p = PropertiesService.getScriptProperties();
  var all = p.getProperties();
  var cutoff = now - AGREEMENT_ONCE_DAYS * 86400000;
  var n = 0;
  Object.keys(all).forEach(function (k) {
    // Only passing marks go: 404 sightings and stale in-flight claims. Saved records, the queued mark
    // and every alert and email claim stay for good (a few dozen bytes per document): an item the
    // reconcile keeps checking must never alert again, however long it stays.
    var passing = k.indexOf(AGREEMENT_ONCE_PREFIX + 'gone:') === 0 || k.indexOf(AGREEMENT_ONCE_PREFIX + 'saving:') === 0;
    if (passing && Number(String(all[k]).split('|')[0]) < cutoff) {
      p.deleteProperty(k);
      n++;
    }
  });
  return n;
}

/** Removes the entries for a document from a Script Property list (pending deletes, PDFs to save). */
function agreementListRemove_(key, docId) {
  var lock = scriptLock_('agreementList');
  lock.waitLock(10000);
  try {
    var p = PropertiesService.getScriptProperties();
    var list = [];
    try {
      list = JSON.parse(p.getProperty(key) || '[]');
    } catch (e) {
      list = [];
    }
    p.setProperty(key, JSON.stringify(list.filter(function (x) {
      return (x && x.docId ? x.docId : x) !== docId;
    })));
  } finally {
    lock.releaseLock();
  }
}

/** Deletes a SignWell document, or queues the delete for the morning cleanup. */
function agreementDeleteDoc_(docId, ref) {
  // Never delete what the bride has signed, and never delete blind: the document is read first, and
  // only one SignWell says is unsigned is deleted. A signed one has its copy queued to be saved; when
  // the read fails, the delete waits for the morning cleanup (which reads first too).
  var now;
  try {
    now = signwellGet_(docId);
  } catch (e) {
    now = { code: 0 };
  }
  if (now.code === 404) return true;
  var status = now.code === 200 && now.json ? String(now.json.status || '') : '';
  if (signwellStateOf_(status) === 'completing') {
    // Queued first (the list dedupes), then the claim, which only gates the alert.
    if (!agreementSeen_('saved:' + docId)) agreementListAdd_(AGREEMENT_PDF_TO_SAVE, { docId: docId, ref: ref || '' });
    if (agreementClaimOnce_('agreement:queued:' + docId)) agreementAlert_('הסכם ' + (ref || '') + ' נחתם לפני שבוטל; המסמך החתום לא נמחק והעותק יישמר.');
    return false;
  }
  var unsigned = ['Draft', 'Created', 'Sending', 'Sent', 'Pending', 'Viewed', 'Declined', 'Expired', 'Canceled', 'Bounced', 'Blocked', 'Error'];
  var r = { done: false };
  if (unsigned.indexOf(status) >= 0) {
    try {
      r = signwellDelete_(docId);
    } catch (e) {
      r = { done: false };
    }
  }
  if (!r.done) {
    agreementListAdd_(AGREEMENT_PENDING_DELETES, { docId: docId, ref: ref || '' });
    if (agreementClaimOnce_('alert:deleteFailed:' + docId)) agreementAlert_('הסכם ' + (ref || '') + ': מחיקת המסמך ב-SignWell לא הושלמה ותנוסה שוב בבוקר.');
  }
  return r.done;
}

// ---------------------------------------------------------------------------
// Sending (console button)

/**
 * Creates the agreement and sends the bride her link. `args`: { wedding?, entryTime?, exitTime?,
 * newAgreement? (true to replace a signed one that is out of date) }.
 */
function agreementSend_(id, args) {
  args = args || {};
  if (!signwellConfigured_() || !agreementConfig_().templateId) return { ok: false, error: 'not_configured' };
  var data = agreementData_(id, args);
  if (!data.ok) return data;
  var d = data.d;
  var nonce = Utilities.getUuid();
  var leftover = '';
  // What the agreement says is known before SignWell sees it: stored with the claim, so a webhook that
  // moves the agreement on first finds it there.
  var hash = agreementHash_(d);
  var issued = { line: d.line, entry: d.stay.entry, exit: d.stay.exit, ext: d.stay.ext, lineHours: d.times, price: d.price, wedding: d.wedding, fix: d.fix };
  var claim = agreementCas_(id, function (a) {
    // A signed agreement is replaced only when it no longer matches the booking.
    var replacing = args.newAgreement === true && a.state === 'completed' && a.hash !== hash;
    if (AGREEMENT_CAN_SEND.indexOf(a.state) < 0 && !replacing) return null;
    if (a.state === 'failed' && a.docId) leftover = a.docId;
    var next = { state: 'sending', since: Date.now(), nonce: nonce, hash: hash, issued: issued, previous: replacing || a.signedFileId ? { docId: a.docId, signedFileId: a.signedFileId, signedAt: a.signedAt, earlierFiles: ((a.previous && a.previous.earlierFiles) || []).concat(a.previous && a.previous.signedFileId ? [a.previous.signedFileId] : []).slice(-2) } : a.previous || null };
    return next;
  });
  if (!claim.ok) return claim.error === 'not_found' ? claim : { ok: false, error: 'already', agreement: agreementPublic_(claim.agreement || { state: 'none' }) };
  if (leftover) agreementDeleteDoc_(leftover, d.ref);

  var pdf;
  try {
    pdf = agreementPdf_(d);
  } catch (err) {
    return agreementFail_(id, nonce, 'pdf: ' + logMessage_(err));
  }
  var signer = { name: d.name, email: d.email || agreementConfig_().fallbackEmail };
  if (!signer.email) return agreementFail_(id, nonce, 'no_signer_email');
  var body = signwellCreateBody_(Utilities.base64Encode(pdf.getBytes()), 'הסכם שורשים ' + d.ref + '.pdf', signer, { ref: d.ref, event_id: data.item.iCalUID, nonce: nonce, env: agreementEnv_() }, { expiresDays: agreementConfig_().expiresDays });
  var created;
  try {
    created = signwellCreate_(body);
  } catch (err) {
    return agreementFail_(id, nonce, 'create: ' + logMessage_(err));
  }
  if (created.code !== 201 && created.code !== 200) return agreementFail_(id, nonce, created.error || 'create ' + created.code);
  var docId = String((created.json && created.json.id) || '');
  var movedOn = false;
  var stored = agreementCas_(id, function (a) {
    if (a.nonce !== nonce) return null;
    if (a.state === 'sending' && (!a.docId || a.docId === docId)) {
      a.docId = docId;
      return a;
    }
    // The webhook adopted it and moved it on first: that is this send's success.
    if (a.docId === docId && ['waiting', 'viewed', 'completing', 'signed_pdf_pending', 'completed'].indexOf(a.state) >= 0) movedOn = true;
    return null;
  });
  if (movedOn) {
    logEvent_('agreement.created', { ref: d.ref, line: d.line }, 'console');
    historyAdd_(d.ref, data.item.iCalUID, 'הסכם', 'הסכם', AGREEMENT_LABELS.none, AGREEMENT_LABELS.sending);
    return agreementSentAnswer_(stored.agreement, docId, d);
  }
  if (!stored.ok) {
    // Cancelled or deleted while sending: the new document goes.
    if (!stored.agreement || stored.agreement.docId !== docId) agreementDeleteDoc_(docId, d.ref);
    return { ok: false, error: 'changed_while_sending' };
  }
  logEvent_('agreement.created', { ref: d.ref, line: d.line }, 'console');
  historyAdd_(d.ref, data.item.iCalUID, 'הסכם', 'הסכם', AGREEMENT_LABELS.none, AGREEMENT_LABELS.sending);

  // The document is ready once SignWell says Sent (or Pending) and carries the link.
  for (var i = 0; i < 3; i++) {
    if (i) Utilities.sleep(2000);
    var got;
    try {
      got = signwellGet_(docId);
    } catch (e) {
      got = { code: 0 };
    }
    if (got.code === 200 && got.json && signwellStateOf_(got.json.status) === 'waiting' && signwellSigningUrl_(got.json)) {
      return agreementReady_(id, docId, got.json, d, data.item);
    }
  }
  return { ok: true, state: 'sending', note: 'waiting_for_signwell' };
}

function agreementFail_(id, nonce, reason) {
  agreementCas_(id, function (a) {
    if (a.state !== 'sending' || a.nonce !== nonce) return null;
    return agreementSet_(a, 'failed', { reason: String(reason).slice(0, 100) });
  });
  logEvent_('agreement.failed', { id: id, reason: String(reason).slice(0, 100) }, 'console');
  return { ok: false, error: 'send_failed', reason: String(reason).slice(0, 100) };
}

/**
 * sending → waiting, by whoever sees the document ready first (the sender or the webhook). The winner
 * sends the invitation. Returns what the console shows.
 */
function agreementReady_(id, docId, doc, d, item) {
  var won = agreementCas_(id, function (a) {
    if (a.state !== 'sending' || (a.docId && a.docId !== docId)) return null;
    a.docId = docId;
    return agreementSet_(a, 'waiting', { sentAt: new Date().toISOString(), invite: 'pending' });
  });
  if (!won.ok) return won.agreement ? agreementSentAnswer_(won.agreement, docId, d) : { ok: false, error: 'changed_while_sending' };
  var url = signwellSigningUrl_(doc);
  var invite = 'whatsapp_pending';
  if (d && d.email) invite = agreementInviteEmail_(d, url) ? 'emailed' : 'email_failed';
  agreementCas_(id, function (a) {
    if (a.docId !== docId) return null;
    a.invite = invite;
    return a;
  });
  var ref = d ? d.ref : '';
  logEvent_('agreement.sent', { ref: ref, invite: invite }, 'console');
  historyAdd_(ref, (item && item.iCalUID) || id, 'הסכם', 'הסכם', AGREEMENT_LABELS.sending, AGREEMENT_LABELS.waiting);
  var out = { ok: true, state: 'waiting', invite: invite };
  if (invite !== 'emailed' && d) out.whatsapp = waLink_(d.phone, agreementWhatsappText_(d, url));
  return out;
}

/**
 * The sender's answer when another run (the webhook) moved the agreement on first: its state, how the
 * link went out, and a WhatsApp link when it didn't go by email.
 */
function agreementSentAnswer_(a, docId, d) {
  var out = { ok: true, state: a.state, invite: a.invite || '' };
  if (d && (a.invite === 'whatsapp_pending' || a.invite === 'email_failed') && ['waiting', 'viewed'].indexOf(a.state) >= 0) {
    try {
      var got = signwellGet_(docId);
      var url = got.code === 200 ? signwellSigningUrl_(got.json) : '';
      if (url) out.whatsapp = waLink_(d.phone, agreementWhatsappText_(d, url));
    } catch (e) {
      // The console offers "resend link" instead.
    }
  }
  return out;
}

function agreementWhatsappText_(d, url) {
  return 'שלום ' + d.name + ', זה הקישור לחתימה על הסכם ההזמנה שלך בשורשים: ' + url;
}

/** The invitation email: the link and a friendly line, no price and no terms. */
function agreementInviteEmail_(d, url) {
  var r = guestEmail_(d.email, 'he', 'הסכם ההזמנה שלך בשורשים לחתימה', [
    'שלום ' + d.name + ',',
    'זה הקישור לחתימה על הסכם ההזמנה שלך בשורשים, לתאריך ' + agreementDate_(d.wedding) + '.',
    'אפשר לחתום בטלפון או במחשב, בלי להתקין דבר.',
    '',
    'נתראה בקרוב,',
    'שורשים',
  ], { rows: [['קישור לחתימה', url]], redact: url });
  return r.ok;
}

/** The owner's alert (the address notifyOwner_ uses). Never throws. */
function agreementAlert_(text) {
  try {
    sendMail_({ to: CONFIG.notifyEmail || CONFIG.ownerEmail, subject: 'הסכם כלה: ' + String(text).slice(0, 80), body: text, name: 'שורשים' });
  } catch (e) {
    console.error('agreement alert failed', e);
  }
}

// ---------------------------------------------------------------------------
// The PDF: the template filled, signed for Shorashim, exported, and the filled copy deleted.

function agreementPdf_(d) {
  var c = agreementConfig_();
  var signedOn = fmt_(new Date(), 'yyyy-MM-dd');
  var fields = agreementFields_(Object.assign({}, d, { signatureName: c.signatureName, signedOn: signedOn }));
  return agreementFill_(fields, 'הסכם ' + d.ref + ' (טיוטה)', {});
}

/**
 * The fill both PDFs share: a copy of the template in the agreements folder (named `name`, which is
 * the PDF's title), the fields written in, checked, exported, and the copy deleted for good. A real
 * agreement gets Shorashim's signature; the public review copy (opts.review) gets its marks instead.
 */
function agreementFill_(fields, name, opts) {
  var c = agreementConfig_();
  var folder = DriveApp.getFolderById(c.folderId);
  var copy = DriveApp.getFileById(c.templateId).makeCopy(name, folder);
  var docId = copy.getId();
  try {
    var doc = DocumentApp.openById(docId);
    var body = doc.getBody();
    // Shorashim's signature first: only that place gets the handwriting font (the name under the line is plain).
    if (opts && opts.review) agreementReviewMarks_(body);
    else agreementSignHere_(body, c.signatureName, c.signatureFont, c.signatureSize);
    Object.keys(fields).forEach(function (name) {
      if (name === 'signature') return;
      body.replaceText('\\[\\[' + name.replace(/[.]/g, '\\.') + '\\]\\]', String(fields[name]).replace(/[\\$]/g, '\\$&'));
    });
    var problem = opts && opts.review ? agreementReviewProblem_(body.getText(), fields) : agreementFillProblem_(body.getText());
    if (problem) throw new Error(problem);
    doc.saveAndClose();
    return DriveApp.getFileById(docId).getAs('application/pdf');
  } finally {
    agreementDeleteForever_(docId);
  }
}

/** Writes the signature name in the handwriting font where the template has [[signature]], and only there. */
function agreementSignHere_(body, name, font, size) {
  var found = body.findText('\\[\\[signature\\]\\]');
  if (!found) return;
  var t = found.getElement().asText();
  var at = found.getStartOffset();
  t.deleteText(at, found.getEndOffsetInclusive());
  t.insertText(at, name);
  t.setFontFamily(at, at + name.length - 1, font);
  t.setFontSize(at, at + name.length - 1, size || 22);
}

/** Deletes a Drive file for good (not to the trash: it holds guest details). Never throws; true when gone. */
function agreementDeleteForever_(fileId) {
  try {
    var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId), { method: 'delete', headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (res.getResponseCode() >= 300 && res.getResponseCode() !== 404) throw new Error('drive ' + res.getResponseCode());
    return true;
  } catch (e) {
    console.error('filled agreement not deleted', e);
    logEvent_('agreement.draft_left', { fileId: fileId }, 'system');
    return false;
  }
}

// ---------------------------------------------------------------------------
// Console operations besides sending

/** A fresh signing link (never stored): emailed again when there is an email, and for WhatsApp. */
function agreementResend_(id) {
  var item = findBooking_(String(id || ''));
  if (!item) return { ok: false, error: 'not_found' };
  var props = eventProps_(item);
  var a = agreementOf_(props, Date.now());
  if (['waiting', 'viewed'].indexOf(a.state) < 0 || !a.docId) return { ok: false, error: 'state:' + a.state };
  var got = signwellGet_(a.docId);
  var url = got.code === 200 ? signwellSigningUrl_(got.json) : '';
  if (!url) return { ok: false, error: 'no_link' };
  var req = requestOf_(props);
  var d = { name: String(req.name || ''), phone: String(req.phone || ''), email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(req.email || '')) ? String(req.email) : '', wedding: (a.issued && a.issued.wedding) || req.checkIn };
  var emailed = d.email ? agreementInviteEmail_(d, url) : false;
  if (emailed) agreementCas_(id, function (x) {
    if (x.docId !== a.docId) return null;
    x.invite = 'emailed';
    return x;
  });
  logEvent_('agreement.resent', { ref: props.ref || '', emailed: emailed }, 'console');
  return { ok: true, emailed: emailed, whatsapp: waLink_(d.phone, agreementWhatsappText_(d, url)) };
}

/** The owner tapped the WhatsApp button: the link is delivered. */
function agreementWhatsappSent_(id) {
  var r = agreementCas_(id, function (a) {
    if (['waiting', 'viewed'].indexOf(a.state) < 0) return null;
    a.invite = 'whatsapp_sent';
    if (!a.sentAt) a.sentAt = new Date().toISOString();
    return a;
  });
  if (r.ok) historyAdd_(eventProps_(r.item).ref || '', r.item.iCalUID, 'הסכם', 'קישור לחתימה', '', 'נשלח בוואטסאפ');
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

/** Cancels an open agreement: waiting or viewed → cancelled, and the document is deleted. */
function agreementCancel_(id) {
  var docId = '';
  var r = agreementCas_(id, function (a) {
    if (['waiting', 'viewed', 'sending'].indexOf(a.state) < 0) return null;
    docId = a.docId || '';
    return agreementSet_(a, 'cancelled', { reason: 'owner' });
  });
  if (!r.ok) return { ok: false, error: r.error };
  var ref = eventProps_(r.item).ref || '';
  if (docId) agreementDeleteDoc_(docId, ref);
  logEvent_('agreement.cancelled', { ref: ref }, 'console');
  historyAdd_(ref, r.item.iCalUID, 'הסכם', 'הסכם', AGREEMENT_LABELS[r.previous.state], AGREEMENT_LABELS.cancelled);
  return { ok: true, state: 'cancelled' };
}

/**
 * A Drive file the agreement may read: one in the agreements folder (CONFIG.agreement.folderId), or
 * null. Drive IDs here only ever come from the config or from what the server itself stored on the
 * booking, never from a request (D15); the folder check also refuses a stored ID that was changed.
 */
function agreementOwnFile_(fileId) {
  var folderId = agreementConfig_().folderId;
  if (!fileId || !folderId || !/^[\w-]{1,200}$/.test(String(fileId))) return null;
  try {
    var file = DriveApp.getFileById(String(fileId));
    var parents = file.getParents();
    while (parents.hasNext()) if (parents.next().getId() === folderId) return file;
  } catch (e) {
    console.error('agreement file not readable', e);
  }
  return null;
}

/** The signed PDF for the console's download, as base64. */
function agreementSignedPdfFile_(id) {
  var item = findBooking_(String(id || ''));
  if (!item) return { ok: false, error: 'not_found' };
  var a = agreementOf_(eventProps_(item), Date.now());
  var fileId = a.signedFileId || (a.previous && a.previous.signedFileId) || '';
  if (!fileId) return { ok: false, error: 'no_pdf' };
  var file = agreementOwnFile_(fileId);
  if (!file) return { ok: false, error: 'no_pdf' };
  return { ok: true, name: file.getName(), base64: Utilities.base64Encode(file.getBlob().getBytes()) };
}

/**
 * Called by cancelBooking_ with the booking's props, after its lock: deletes an open document, and
 * queues a signed copy that isn't saved yet. A completed agreement is never deleted.
 */
function agreementOnBookingCancelled_(props) {
  var a = agreementOf_(props, Date.now());
  if (!a.docId) return;
  if (AGREEMENT_OPEN.indexOf(a.state) >= 0 || a.state === 'failed') agreementDeleteDoc_(a.docId, props.ref || '');
  else if (a.state === 'completing' || a.state === 'signed_pdf_pending') {
    agreementListAdd_(AGREEMENT_PDF_TO_SAVE, { docId: a.docId, ref: props.ref || '' });
    agreementAlert_('הזמנה ' + (props.ref || '') + ' בוטלה אחרי שההסכם נחתם; העותק החתום יישמר בבוקר.');
  }
}

// ---------------------------------------------------------------------------
// The passive webhook (doPost ?action=signwell)

function signwellWebhook_(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return { ok: false };
  }
  var cfg = signwellConfig_();
  var why = signwellEventCheck_(body && body.event, cfg.hookId, Date.now());
  if (why) {
    countLogNoise_('signwell.' + why);
    return { ok: false };
  }
  var type = String(body.event.type);
  var docId = String((body.data && body.data.object && body.data.object.id) || '');
  if (!docId) return { ok: true };
  var got = signwellGet_(docId);
  if (got.code === 404) return { ok: true };
  if (got.code !== 200 || !got.json) return { ok: true };
  var doc = got.json;
  var meta = doc.metadata || {};
  if (String(meta.env || '') !== agreementEnv_() || !!doc.test_mode !== cfg.testMode) return { ok: true };
  agreementApply_(doc, type);
  return { ok: true };
}

/** Acts on a document as SignWell reports it now (from a GET, never from a webhook body). */
function agreementApply_(doc, type) {
  var meta = doc.metadata || {};
  var docId = String(doc.id);
  var next = signwellStateOf_(doc.status);
  // SignWell stores metadata keys in snake_case (eventId comes back as event_id).
  var eventId = String(meta.event_id || meta.eventId || '');
  var item = eventId ? findBooking_(eventId) : null;
  var props = item ? eventProps_(item) : null;
  var a = item ? agreementOf_(props, Date.now()) : null;
  // The event ID and the stored document ID identify the booking; the ref is a cross-check only for a
  // document not yet stored (adoption). An older booking may keep its number inside the request.
  if (item && !(a && a.docId === docId) && meta.ref) {
    var refs = [props.ref, props.refAlias, requestOf_(props).ref].map(function (r) {
      return String(r || '');
    });
    if (refs.indexOf(String(meta.ref)) < 0) {
      item = null;
      a = null;
    }
  }

  // Not (or no longer) this booking's document.
  if (!a || (a.docId && a.docId !== docId) || (!a.docId && !(a.state === 'sending' && a.nonce === meta.nonce))) {
    if (next === 'completing') {
      var savedBefore = a && a.previous && a.previous.docId === docId && a.previous.signedFileId;
      // Queued by a cancellation (agreementDeleteDoc_): the morning cleanup saves it, once.
      // Saved already (by the completion before the booking went, or an earlier delivery) or queued for
      // the reconcile: nothing more, not even an alert.
      if (!savedBefore) {
        // Always through the deduplicating save; a queued document (its cancel already told the owner)
        // gets no second alert.
        var orphan;
        try {
          orphan = agreementSaveSignedOnce_(docId, String(meta.ref || ''));
        } catch (saveErr) {
          // A busy lock: the reconcile can't see an orphan, so it is queued for it (best effort).
          try {
            agreementListAdd_(AGREEMENT_PDF_TO_SAVE, { docId: docId, ref: String(meta.ref || '') });
          } catch (e) {
            console.error('orphan not queued', e);
          }
          throw saveErr;
        }
        if (orphan.fileId) agreementListRemove_(AGREEMENT_PDF_TO_SAVE, docId);
        if (!orphan.inFlight && !orphan.already) {
          if (!orphan.fileId) agreementListAdd_(AGREEMENT_PDF_TO_SAVE, { docId: docId, ref: String(meta.ref || '') });
          if (!agreementSeen_('agreement:queued:' + docId) && agreementClaimOnce_('alert:orphan:' + docId)) agreementAlert_('הסכם חתום התקבל להזמנה ' + (meta.ref || '') + ' שכבר אינה פעילה' + (orphan.fileId ? '; העותק נשמר.' : '; שמירת העותק נכשלה.'));
        }
      }
    } else if (['Draft', 'Created', 'Sent', 'Pending'].indexOf(doc.status) >= 0) {
      logEvent_('agreement.orphan_deleted', { ref: String(meta.ref || ''), result: doc.status, kind: type, why: !item ? 'no_booking' : !a ? 'ref_mismatch' : a.docId ? 'other_doc' : 'nonce:' + (a.state === 'sending' ? 'mismatch' : a.state) }, 'system');
      agreementDeleteDoc_(docId, String(meta.ref || ''));
    }
    return;
  }
  var id = item.iCalUID;
  // Adoption: a create whose answer was lost.
  if (!a.docId) {
    agreementCas_(id, function (x) {
      if (x.state !== 'sending' || x.nonce !== meta.nonce || x.docId) return null;
      x.docId = docId;
      return x;
    });
  }
  if (next === null || next === undefined) return;
  if (next === 'waiting') {
    if (a.state === 'sending' && signwellSigningUrl_(doc)) {
      var data = agreementData_(id, (a.issued && a.issued.fix) || {});
      agreementReady_(id, docId, doc, data.ok ? data.d : null, item);
    }
    return;
  }
  if (next === 'viewed') {
    agreementCas_(id, function (x) {
      if (x.docId !== docId || ['waiting', 'sending'].indexOf(x.state) < 0) return null;
      return agreementSet_(x, 'viewed');
    });
    return;
  }
  if (next === 'completing') {
    if (a.state === 'cancelled' && a.docId === docId) {
      // Signed just as the owner cancelled it: keep the signed copy on the record and tell the owner.
      if (!a.signedFileId) {
        var keptR = agreementSaveSignedOnce_(docId, String(props.ref || ''));
        if (keptR.inFlight) return;
        var kept = keptR.fileId;
        if (!kept) agreementListAdd_(AGREEMENT_PDF_TO_SAVE, { docId: docId, ref: String(props.ref || '') });
        if (kept) agreementListRemove_(AGREEMENT_PDF_TO_SAVE, docId);
        if (kept) agreementCas_(id, function (x) {
          if (x.docId !== docId || x.signedFileId) return null;
          x.signedFileId = kept;
          x.signedAt = new Date().toISOString();
          return x;
        });
        if (agreementClaimOnce_('alert:cancelSigned:' + docId)) agreementAlert_('הסכם להזמנה ' + (props.ref || '') + ' נחתם בזמן שבוטל' + (kept ? '; העותק החתום נשמר בכרטיס.' : '; שמירת העותק נכשלה.'));
      }
      return;
    }
    agreementComplete_(id, docId, String(props.ref || ''), props);
    return;
  }
  // declined, expired, cancelled, failed
  var ended = agreementCas_(id, function (x) {
    if (x.docId !== docId || AGREEMENT_OPEN.indexOf(x.state) < 0) return null;
    return agreementSet_(x, next, { reason: next === 'failed' ? 'signwell: ' + doc.status : '' });
  });
  if (ended.ok) {
    logEvent_('agreement.' + next, { ref: props.ref || '' }, 'system');
    historyAdd_(props.ref || '', id, 'הסכם', 'הסכם', AGREEMENT_LABELS[ended.previous.state], AGREEMENT_LABELS[next]);
    if (next === 'declined' || next === 'failed') agreementAlert_('הסכם להזמנה ' + (props.ref || '') + ': ' + AGREEMENT_LABELS[next] + '.');
  }
}

/**
 * Completed: the run that wins → completing saves the signed PDF, sets completed, emails the bride her
 * copy and alerts the owner. Everyone else does nothing.
 */
function agreementComplete_(id, docId, ref, props) {
  var won = agreementCas_(id, function (x) {
    if (x.docId !== docId || ['waiting', 'viewed', 'sending', 'signed_pdf_pending'].indexOf(x.state) < 0) return null;
    return agreementSet_(x, 'completing');
  });
  if (!won.ok) return;
  var saved = agreementSaveSignedOnce_(docId, ref);
  if (saved.inFlight) return; // another run is saving it; it finishes the record
  var fileId = saved.fileId;
  if (!fileId) {
    agreementCas_(id, function (x) {
      if (x.docId !== docId || x.state !== 'completing') return null;
      return agreementSet_(x, 'signed_pdf_pending');
    });
    if (agreementClaimOnce_('alert:saveFailed:' + docId)) agreementAlert_('הסכם ' + ref + ' נחתם; שמירת העותק החתום נכשלה ותנוסה שוב בבוקר.');
    return;
  }
  try {
    agreementCas_(id, function (x) {
      if (x.docId !== docId || ['completing', 'signed_pdf_pending'].indexOf(x.state) < 0) return null;
      return agreementSet_(x, 'completed', { signedFileId: fileId, signedAt: new Date().toISOString() });
    });
  } catch (casErr) {
    // The copy is saved; only its record failed. The ID is logged so it isn't saved a second time blind.
    logEvent_('agreement.record_failed', { ref: ref, id: fileId, message: logMessage_(casErr) }, 'system');
    throw casErr;
  }
  logEvent_('agreement.completed', { ref: ref }, 'system');
  historyAdd_(ref, id, 'הסכם', 'הסכם', AGREEMENT_LABELS[won.previous.state], AGREEMENT_LABELS.completed);
  var req = requestOf_(props);
  var email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(req.email || '')) ? String(req.email) : '';
  // The bride's copy and the owner's alert, once each, whatever retries or reconciles follow.
  // The bride's copy: a failure here never stops the owner's alert below.
  try {
    var file = null;
    try {
      file = email && agreementClaimOnce_('email:signed:' + docId) ? agreementOwnFile_(fileId) : null;
    } catch (e) {
      console.error('signed copy for the email not read', e);
    }
    if (file) {
      guestEmail_(email, 'he', 'ההסכם החתום שלך מול שורשים', ['שלום ' + (req.name || '') + ',', 'תודה! מצורף העתק ההסכם החתום.', '', 'נתראה בקרוב,', 'שורשים'], { attachments: [file.getBlob()] });
    }
  } catch (mailErr) {
    console.error('signed copy email failed', mailErr);
  }
  if (agreementClaimOnce_('alert:signed:' + docId)) agreementAlert_('הסכם להזמנה ' + ref + ' נחתם' + (email ? ' והעותק נשלח למזמין/ה במייל.' : '; למזמין/ה אין מייל: אפשר להוריד את העותק מכרטיס ההזמנה ולשלוח בוואטסאפ.'));
}

/** Saves SignWell's signed PDF (with its audit page) in the private folder; its file ID, or ''. */
function agreementSaveSigned_(docId, ref) {
  for (var i = 0; i < 3; i++) {
    if (i) Utilities.sleep(3000);
    var r;
    try {
      r = signwellCompletedPdf_(docId);
    } catch (e) {
      r = { code: 0 };
    }
    if (r.code === 200 && r.bytes) {
      try {
        var blob = r.bytes.setName('הסכם חתום ' + ref + '.pdf');
        var savedId = DriveApp.getFolderById(agreementConfig_().folderId).createFile(blob).getId();
        // Staging only: the suite's purge deletes what the server itself saved, never IDs it is sent.
        if (CONFIG.testHooks === true) agreementListAdd_(AGREEMENT_TEST_FILES, savedId);
        return savedId;
      } catch (driveErr) {
        console.error('signed copy not saved', driveErr);
        logEvent_('agreement.save_failed', { ref: ref, message: logMessage_(driveErr) }, 'system');
        return '';
      }
    }
  }
  return '';
}

// ---------------------------------------------------------------------------
// The console's agreement ops (consoleCall_). null for any other op.

/**
 * consoleOnce_ without the WhatsApp link (it carries the signing URL) in the cached copy: the first
 * answer has it; a replay has none, and the console offers "resend link".
 */
function agreementOnceNoLink_(op, requestId, fn) {
  var link = '';
  var r = consoleOnce_(op, requestId, function () {
    var out = fn();
    link = (out && out.whatsapp) || '';
    var copy = Object.assign({}, out);
    delete copy.whatsapp;
    return copy;
  });
  return link ? Object.assign({}, r, { whatsapp: link }) : r;
}

function agreementConsoleCall_(body) {
  var id = String(body.id || '');
  var args = body.args || {};
  if (body.op === 'agreementPreview') return agreementPreview_(id, args);
  if (body.op === 'agreementSend') return agreementOnceNoLink_('agreementSend', args.requestId, function () {
    return agreementSend_(id, args);
  });
  if (body.op === 'agreementResend') return agreementOnceNoLink_('agreementResend', args.requestId, function () {
    return agreementResend_(id);
  });
  if (body.op === 'agreementWhatsappSent') return agreementWhatsappSent_(id);
  if (body.op === 'agreementCancel') return consoleOnce_('agreementCancel', args.requestId, function () {
    return agreementCancel_(id);
  });
  if (body.op === 'agreementPdf') return agreementSignedPdfFile_(id);
  if (body.op === 'agreementStatus') {
    var item = findBooking_(id);
    if (!item) return { ok: false, error: 'not_found' };
    var props = eventProps_(item);
    var stored = agreementOf_(props, Date.now());
    var live = ['waiting', 'viewed', 'completing', 'signed_pdf_pending', 'completed'].indexOf(stored.state) >= 0;
    // A live agreement is compared with the booking under the corrections it was issued with: only a
    // change in the booking makes it out of date. Otherwise the booking is read afresh for a new send.
    var data = agreementData_(id, live && stored.issued && stored.issued.fix ? stored.issued.fix : {});
    var needWedding = !data.ok && data.error === 'wedding_date_needed';
    var pub = agreementPublic_(stored, props, data.ok ? data.d : null);
    if (live && stored.hash && !data.ok) {
      pub.outOfDate = true;
      pub.outOfDateWhy = data.error;
    }
    return { ok: true, agreement: pub, eligible: data.ok || needWedding, needWedding: needWedding, why: data.ok || needWedding ? '' : data.error };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Staging test hooks (validTestSig_): the suite's view of an agreement, a forced SignWell status that
// runs the webhook's path, and the purge of its documents and files.

function testAgreement_(body) {
  var id = String(body.id || '');
  if (body.op === 'state') {
    var item = findBooking_(id);
    if (!item) return { ok: false, error: 'not_found' };
    var a = agreementOf_(eventProps_(item), Date.now());
    return { ok: true, state: a.state, invite: a.invite || '', hasDoc: !!a.docId, hasHash: !!a.hash, issued: a.issued || null, signedFileId: a.signedFileId || '', docId: a.docId || '' };
  }
  if (body.op === 'inspect') {
    // What the webhook's checks see for a document: status, link, metadata against this environment.
    var g = signwellGet_(String(body.docId || ''));
    var dj = g.json || {};
    var m = dj.metadata || {};
    var ev = String(m.event_id || m.eventId || '');
    var bk = ev ? findBooking_(ev) : null;
    var ag = bk ? agreementOf_(eventProps_(bk), Date.now()) : null;
    return { ok: true, code: g.code, status: dj.status || '', mapped: signwellStateOf_(dj.status), hasUrl: !!signwellSigningUrl_(dj), env: String(m.env || ''), myEnv: agreementEnv_(), testMode: !!dj.test_mode, myTestMode: signwellConfig_().testMode, booking: !!bk, state: ag ? ag.state : '', sameDoc: !!(ag && ag.docId === String(dj.id || '')) };
  }
  if (body.op === 'webhook') {
    // As SignWell's webhook would, after its hash check: GET the document (with the forced status) and act.
    var docId = String(body.docId || '');
    if (!docId) return { ok: false, error: 'bad_request' };
    if (body.status) CacheService.getScriptCache().put('signwellTest:' + docId, String(body.status), 3600);
    var got = signwellGet_(docId);
    if (got.code !== 200) return { ok: false, error: 'get ' + got.code };
    agreementApply_(got.json, 'test');
    return { ok: true };
  }
  if (body.op === 'purge') {
    // The run's SignWell test documents (only test-mode staging ones), and the signed copies the server
    // itself saved on staging (AGREEMENT_TEST_FILES). No Drive ID is taken from the request (D15).
    var out = { docs: 0, files: 0 };
    (body.docIds || []).forEach(function (d) {
      var got = signwellGet_(String(d));
      if (got.code !== 200 || !got.json || got.json.test_mode !== true || String((got.json.metadata || {}).env || '') !== 'staging') return;
      if (signwellDelete_(String(d)).done) out.docs++;
    });
    var p = PropertiesService.getScriptProperties();
    var files = [];
    try {
      files = JSON.parse(p.getProperty(AGREEMENT_TEST_FILES) || '[]');
    } catch (e) {
      files = [];
    }
    files.forEach(function (f) {
      if (agreementOwnFile_(f) && agreementDeleteForever_(f)) out.files++;
    });
    p.deleteProperty(AGREEMENT_TEST_FILES);
    return { ok: true, purged: out };
  }
  return { ok: false, error: 'bad_request' };
}

// ---------------------------------------------------------------------------
// The reconcile: the safety net under the webhook. SignWell retries what it counts as failed
// deliveries (all of ours: the web app answers with a 302) and may switch a failing callback URL off.
// So every AGREEMENT_RECONCILE_MS, from the existing hourly trigger (onPricesBackstop, no new trigger), the
// open agreements are read from SignWell and applied through the webhook's own code (agreementApply_),
// queued signed copies are saved and queued deletes retried. A disabled callback then costs latency,
// not data.

var AGREEMENT_RECONCILE_AT = 'agreement:reconcileAt';
var AGREEMENT_RECONCILE_MS = 6 * 3600 * 1000;
var AGREEMENT_RECONCILE_BUDGET_MS = 60000;
var AGREEMENT_RECONCILE_STATES = ['sending', 'waiting', 'viewed', 'completing', 'signed_pdf_pending'];

/** Called hourly by onPricesBackstop: one property read unless a reconcile is due. Never throws. */
function agreementReconcileDue_(now) {
  now = now || Date.now();
  if (!signwellConfigured_()) return null;
  var p = PropertiesService.getScriptProperties();
  var lock = scriptLock_('agreementReconcile');
  if (!lock.tryLock(5000)) return null;
  try {
    var last = Number(p.getProperty(AGREEMENT_RECONCILE_AT)) || 0;
    if (now - last < AGREEMENT_RECONCILE_MS) return null;
    p.setProperty(AGREEMENT_RECONCILE_AT, String(now));
  } finally {
    lock.releaseLock();
  }
  var result = null;
  try {
    result = agreementReconcile_(now);
  } catch (err) {
    console.error('agreement reconcile failed', err);
    logEvent_('error', { where: 'agreementReconcile', message: logMessage_(err) });
  }
  // The public review copy, in the same 6-hourly slot, whatever the reconcile did (it never throws).
  try {
    agreementReviewCopy_(false);
  } catch (err) {
    console.error('agreement review copy failed', err);
  }
  return result;
}

/** The open agreements of the bookings calendar, as [{ id, docId, state, ref }]. */
function agreementOpenList_(now) {
  var from = new Date(now - 120 * 86400000);
  var to = new Date(now + 400 * 86400000);
  var items = listEvents_(['bookings'], from, to).bookings || [];
  var out = [];
  items.forEach(function (item) {
    var props = eventProps_(item);
    if (!props[AGREEMENT_PROP]) return;
    var a = agreementOf_(props, now);
    if (a.docId && AGREEMENT_RECONCILE_STATES.indexOf(a.state) >= 0) out.push({ id: item.iCalUID, docId: a.docId, state: a.state, ref: String(props.ref || '') });
  });
  return out;
}

function agreementReconcile_(now) {
  var started = Date.now();
  var report = { checked: 0, gone: 0, saved: 0, deleted: 0, pruned: 0 };
  var inBudget = function () {
    return Date.now() - started < AGREEMENT_RECONCILE_BUDGET_MS;
  };
  // 1. Open agreements: as the webhook would, from a fresh GET.
  agreementOpenList_(now).forEach(function (o) {
    if (!inBudget()) return;
    agreementReconcileItem_(function () {
      agreementReconcileOne_(o, now, report);
    });
  });
  // 2. Signed copies queued by a cancellation or a failed save: saved once.
  agreementListRead_(AGREEMENT_PDF_TO_SAVE).forEach(function (e) {
    if (!inBudget() || !e || !e.docId) return;
    agreementReconcileItem_(function () {
      var got = signwellGet_(e.docId);
      var qGoneKey = AGREEMENT_ONCE_PREFIX + 'gone:' + e.docId;
      var qProps = PropertiesService.getScriptProperties();
      if (got.code === 404) {
        // As with an open agreement: one 404 may be an outage; a second, 6+ hours later, drops it.
        var qFirst = Number(qProps.getProperty(qGoneKey)) || 0;
        if (!qFirst) {
          qProps.setProperty(qGoneKey, String(now));
          return;
        }
        if (now - qFirst < AGREEMENT_RECONCILE_MS) return;
        agreementListRemove_(AGREEMENT_PDF_TO_SAVE, e.docId);
        qProps.deleteProperty(qGoneKey);
        if (agreementClaimOnce_('alert:queuedGone:' + e.docId)) agreementAlert_('הסכם ' + (e.ref || '') + ' נחתם, אבל המסמך כבר לא קיים ב-SignWell והעותק החתום לא נשמר. כדאי לבדוק בחשבון SignWell.');
        return;
      }
      qProps.deleteProperty(qGoneKey);
      if (got.code !== 200 || !got.json || signwellStateOf_(got.json.status) !== 'completing') return;
      var r = agreementSaveSignedOnce_(e.docId, String(e.ref || ''));
      if (r.fileId) agreementListRemove_(AGREEMENT_PDF_TO_SAVE, e.docId);
      if (r.fileId && !r.already) {
        report.saved++;
        if (agreementClaimOnce_('alert:queuedSaved:' + e.docId)) agreementAlert_('העותק החתום של הסכם ' + (e.ref || '') + ' נשמר בתיקיית ההסכמים.');
      }
    });
  });
  // 3. Deletes that failed: retried (agreementDeleteDoc_ reads first and never deletes a signed one).
  agreementListRead_(AGREEMENT_PENDING_DELETES).forEach(function (docId) {
    if (!inBudget() || !docId) return;
    agreementReconcileItem_(function () {
      var id = String(docId && docId.docId ? docId.docId : docId);
      // Off the list once it is gone (deleted, or 404) or signed (kept, its copy saved or queued); a
      // failure leaves it for the next run.
      if (agreementDeleteDocQuiet_(id, docId && docId.ref ? String(docId.ref) : '')) {
        agreementListRemove_(AGREEMENT_PENDING_DELETES, id);
        report.deleted++;
      }
    });
  });
  report.pruned = agreementPruneOnce_(now);
  logEvent_('agreement.reconcile', { ok: true, counts: JSON.stringify(report) }, 'system');
  return report;
}

/** One reconcile item: an error is logged and the run goes on with the next. */
function agreementReconcileItem_(fn) {
  try {
    fn();
  } catch (err) {
    console.error('agreement reconcile item failed', err);
    logEvent_('error', { where: 'agreementReconcileItem', message: logMessage_(err) });
  }
}

/** One open agreement: as the webhook would, from a fresh GET. */
function agreementReconcileOne_(o, now, report) {
  var got;
  try {
    got = signwellGet_(o.docId);
  } catch (e) {
    return;
  }
  report.checked++;
  var goneKey = AGREEMENT_ONCE_PREFIX + 'gone:' + o.docId;
  var props = PropertiesService.getScriptProperties();
  if (got.code === 200 && got.json) {
    props.deleteProperty(goneKey);
    var meta = got.json.metadata || {};
    // The same check as the webhook: this environment's documents only.
    if (String(meta.env || '') !== agreementEnv_() || !!got.json.test_mode !== signwellConfig_().testMode) return;
    agreementApply_(got.json, 'reconcile');
  } else if (got.code === 404 && (o.state === 'waiting' || o.state === 'viewed')) {
    // Deleted at SignWell (not by us: our own cancel moves the state first). One 404 may be an
    // outage: only a second one, on a run at least AGREEMENT_RECONCILE_MS after the first, cancels.
    var firstGone = Number(props.getProperty(goneKey)) || 0;
    if (!firstGone) {
      props.setProperty(goneKey, String(now));
      return;
    }
    if (now - firstGone < AGREEMENT_RECONCILE_MS) return;
    var r = agreementCas_(o.id, function (x) {
      if (x.docId !== o.docId || ['waiting', 'viewed'].indexOf(x.state) < 0) return null;
      return agreementSet_(x, 'cancelled', { reason: 'deleted at SignWell' });
    });
    props.deleteProperty(goneKey);
    if (r.ok) {
      report.gone++;
      agreementAlert_('הסכם להזמנה ' + o.ref + ' נמחק ב-SignWell ולכן סומן כמבוטל.');
    }
  } else if (got.code === 404 && (o.state === 'completing' || o.state === 'signed_pdf_pending')) {
    // Signed, its copy not saved, and gone at SignWell: told once, after a second 404 6+ hours on.
    var pFirst = Number(props.getProperty(goneKey)) || 0;
    if (!pFirst) {
      props.setProperty(goneKey, String(now));
      return;
    }
    if (now - pFirst < AGREEMENT_RECONCILE_MS) return;
    if (agreementClaimOnce_('alert:pendingGone:' + o.docId)) agreementAlert_('הסכם להזמנה ' + o.ref + ' נחתם, אבל המסמך כבר לא קיים ב-SignWell והעותק החתום לא נשמר. כדאי לבדוק בחשבון SignWell.');
  }
}

/** A Script Property list (pending deletes, PDFs to save), or []. */
function agreementListRead_(key) {
  try {
    var list = JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

/**
 * agreementDeleteDoc_ for the reconcile: a delete that still can't be done goes back on the list, but
 * the owner was already alerted the first time.
 */
function agreementDeleteDocQuiet_(docId, ref) {
  var got;
  try {
    got = signwellGet_(docId);
  } catch (e) {
    got = { code: 0 };
  }
  if (got.code === 404) return true;
  var status = got.code === 200 && got.json ? String(got.json.status || '') : '';
  if (signwellStateOf_(status) === 'completing') {
    // Signed: never deleted. It leaves the delete list; its copy is saved already or queued now.
    if (!agreementSeen_('saved:' + docId)) agreementListAdd_(AGREEMENT_PDF_TO_SAVE, { docId: docId, ref: ref || '' });
    return true;
  }
  var unsigned = ['Draft', 'Created', 'Sending', 'Sent', 'Pending', 'Viewed', 'Declined', 'Expired', 'Canceled', 'Bounced', 'Blocked', 'Error'];
  var r = { done: false };
  if (unsigned.indexOf(status) >= 0) {
    try {
      r = signwellDelete_(docId);
    } catch (e) {
      r = { done: false };
    }
  }
  return r.done;
}

// ---------------------------------------------------------------------------
// The public review copy (owner, 25.12.2026; docs/private/agreement-review-copy-plan.md): one Drive file
// anyone with the link can open, the agreement as we send it with the booking's details blank and
// Shorashim's signature blank, rebuilt from the live template and hours when they change.

var AGREEMENT_REVIEW_ID = 'agreement:review:fileId';
var AGREEMENT_REVIEW_FP = 'agreement:review:fp';
var AGREEMENT_REVIEW_LAST = 'agreement:review:last';
var AGREEMENT_REVIEW_NAME = 'הסכם כלה – שורשים (לעיון).pdf';
var AGREEMENT_REVIEW_DOC = 'הסכם כלה (לעיון)';
var AGREEMENT_REVIEW_BANNER = 'עותק לעיון בלבד. ההסכם לחתימה נשלח אישית לכל הזמנה.';
var AGREEMENT_REVIEW_BLANK = '__________';

/** The review copy's fields: no booking, so every box ☐ with its line's hours, and every detail blank. */
function agreementReviewFields_() {
  var c = agreementConfig_();
  var f = agreementFields_({ stay: { entry: {}, exit: {}, ext: null }, hours: agreementRulesHours_(), line: null, signatureName: c.signatureName, signedOn: '' });
  ['name', 'phone', 'email', 'price', 'extras', 'approved', 'wedding', 'entry.date', 'entry.time', 'exit.date', 'exit.time', 'signature.date'].forEach(function (k) {
    f[k] = AGREEMENT_REVIEW_BLANK;
  });
  f['ext.line'] = '';
  f.signature = '';
  return f;
}

/** The review copy's marks: both signature places blank (each cell draws its own line), and the notice on top. */
function agreementReviewMarks_(body) {
  body.replaceText('\\[\\[signature\\]\\]', '');
  body.replaceText('\\{\\{signature:1:y\\}\\}', '');
  // The title's font (Text holds it, not Paragraph), read before the notice goes in above it.
  var font = '';
  try {
    font = body.getChild(0).asParagraph().editAsText().getFontFamily(0) || '';
  } catch (e) {
    font = '';
  }
  var p = body.insertParagraph(0, AGREEMENT_REVIEW_BANNER);
  p.setHeading(DocumentApp.ParagraphHeading.NORMAL);
  p.setAlignment(DocumentApp.HorizontalAlignment.CENTER);
  p.setLeftToRight(false);
  var t = p.editAsText();
  t.setBold(true);
  if (font) t.setFontFamily(font);
}

/** What is wrong with the filled review copy, or '': nothing left to fill, no tag, no tick, every line timed. */
function agreementReviewProblem_(text, fields) {
  var left = /\[\[[^\]]*\]\]/.exec(text);
  if (left) return 'placeholder_left:' + left[0];
  if (/\{\{/.test(text)) return 'tags';
  if (/☒/.test(text)) return 'ticked';
  var boxes = (String(text).match(/☐/g) || []).length;
  if (boxes !== AGREEMENT_LINES.length) return 'boxes:' + boxes;
  for (var i = 0; i < AGREEMENT_LINES.length; i++) {
    var k = AGREEMENT_LINES[i].key;
    if (!/^\d{2}:\d{2}$/.test(String(fields[k + '.in'])) || !/^\d{2}:\d{2}$/.test(String(fields[k + '.out']))) return 'hours:' + k;
  }
  return '';
}

/** What the copy prints, as one hash: the template and its last edit, the hours, the signature name, the code. */
function agreementReviewFingerprint_() {
  var c = agreementConfig_();
  var edited = DriveApp.getFileById(c.templateId).getLastUpdated();
  var parts = [c.templateId, edited ? edited.getTime() : '', JSON.stringify(agreementRulesHours_()), c.signatureName, String(CONFIG.commit || '')];
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, parts.join('|'), Utilities.Charset.UTF_8));
}

/**
 * The stored review file kept fine: a trashed one restored, its link sharing reset. Returns
 * { reviewId } for a file that is there, { reviewId: '', had } when there is none (never stored, or
 * Drive answers 404), and throws on any other error, so a passing error never makes a new link.
 */
function agreementReviewFile_() {
  var reviewId = PropertiesService.getScriptProperties().getProperty(AGREEMENT_REVIEW_ID) || '';
  if (!reviewId) return { reviewId: '', had: false };
  var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(reviewId) + '?fields=trashed', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code === 404) return { reviewId: '', had: true };
  if (code >= 300) throw new Error('drive ' + code);
  var file = DriveApp.getFileById(reviewId);
  if (JSON.parse(res.getContentText() || '{}').trashed) file.setTrashed(false);
  if (file.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK || file.getSharingPermission() !== DriveApp.Permission.VIEW) {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }
  return { reviewId: reviewId };
}

function agreementReviewLink_(reviewId) {
  return 'https://drive.google.com/file/d/' + reviewId + '/view';
}

/**
 * Keeps the public review copy current: the file kept fine on every run; the PDF built and uploaded into
 * the same file only when it is new, the fingerprint changed, or `force` (the owner's editor run). Never
 * throws. The owner hears once when it starts failing, once when it works again, and of every new link.
 */
function agreementReviewCopy_(force) {
  var c = agreementConfig_();
  if (!c.templateId || !c.folderId) return null;
  var props = PropertiesService.getScriptProperties();
  var last = {};
  try {
    last = JSON.parse(props.getProperty(AGREEMENT_REVIEW_LAST) || '{}') || {};
  } catch (e) {
    last = {};
  }
  try {
    var kept = agreementReviewFile_();
    // Computed before the template is copied: an edit during the build is seen on the next run.
    var fp = agreementReviewFingerprint_();
    var reviewId = kept.reviewId;
    if (!force && reviewId && props.getProperty(AGREEMENT_REVIEW_FP) === fp) {
      agreementReviewResult_(props, last, true, '');
      return { ok: true, built: false, link: agreementReviewLink_(reviewId) };
    }
    var pdf = agreementFill_(agreementReviewFields_(), AGREEMENT_REVIEW_DOC, { review: true });
    var created = false;
    if (!reviewId) {
      var file = DriveApp.createFile(pdf).setName(AGREEMENT_REVIEW_NAME);
      reviewId = file.getId();
      // Stored first: if the sharing fails, the next run shares this file instead of making another.
      props.setProperty(AGREEMENT_REVIEW_ID, reviewId);
      created = true;
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } else {
      var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(reviewId) + '?uploadType=media', {
        method: 'patch',
        contentType: 'application/pdf',
        payload: pdf.getBytes(),
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        muteHttpExceptions: true,
      });
      if (res.getResponseCode() >= 300) throw new Error('upload ' + res.getResponseCode());
    }
    props.setProperty(AGREEMENT_REVIEW_FP, fp);
    var link = agreementReviewLink_(reviewId);
    logEvent_('agreement.review_copy', created ? { ok: true, result: 'created', link: link } : { ok: true, result: 'built' }, 'system');
    if (created) agreementAlert_('העותק הציבורי של ההסכם (לעיון) ' + (kept.had ? 'נוצר מחדש עם קישור חדש. יש לעדכן את הקישור באתר: ' : 'נוצר. הקישור: ') + link);
    agreementReviewResult_(props, last, true, new Date().toISOString());
    return { ok: true, built: true, created: created, link: link };
  } catch (err) {
    var why = agreementReviewWhy_(err);
    console.error('agreement review copy failed', err);
    logEvent_('agreement.review_copy', { ok: false, why: why, goodAt: String(last.goodAt || '') }, 'system');
    agreementReviewResult_(props, last, false, '', why);
    return { ok: false, why: why };
  }
}

/** Why the copy failed: one of its own codes as is (they hold no personal data), else the log's filtered name. */
function agreementReviewWhy_(err) {
  var text = String(err && err.message ? err.message : err || '');
  if (/^(drive|upload) \d{3}$/.test(text) || /^(placeholder_left:\[\[[a-z_.]+\]\]|tags|ticked|boxes:\d+|hours:[a-z_]+)$/.test(text)) return text;
  return logMessage_(err);
}

/** Records the run's result; tells the owner when it turns from ok (or never run) to failed, and back. */
function agreementReviewResult_(props, last, ok, goodAt, why) {
  var wasOk = last.ok !== false;
  try {
    props.setProperty(AGREEMENT_REVIEW_LAST, JSON.stringify({ ok: ok, goodAt: goodAt || last.goodAt || '' }));
  } catch (e) {
    console.error('review copy result not saved', e);
  }
  if (wasOk && !ok) agreementAlert_('העותק הציבורי של ההסכם (לעיון) לא עודכן: ' + why + '. העדכון האחרון שהצליח: ' + (last.goodAt || 'אין') + '. ננסה שוב בעוד 6 שעות.');
  if (!wasOk && ok) agreementAlert_('העותק הציבורי של ההסכם (לעיון) מתעדכן שוב.');
}

/** Run from the Apps Script editor as the owner: rebuilds the public review copy now and returns its link. */
function agreementReviewCopyNow() {
  if (Session.getActiveUser().getEmail() !== CONFIG.ownerEmail) {
    throw new Error('Run this from the Apps Script editor, signed in as ' + CONFIG.ownerEmail);
  }
  var r = agreementReviewCopy_(true);
  console.log(JSON.stringify(r));
  return r;
}
