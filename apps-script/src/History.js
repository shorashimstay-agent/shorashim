/**
 * The change history of bookings (ClickUp z8r3fec8n0; plan P4) and the internal notes
 * (z8r3fec8n1).
 * - A row is written as one Script Property (`hist:<ISO ms>-<seq>-<uuid>`) with no lock, so recording
 *   never slows or blocks the action it records, and never throws. The 10-minute timer flushes the
 *   pending rows to the private admin sheet's `היסטוריה` tab.
 * - Rows hold who did what and when, and old → new values for statuses and the number (P5 adds the
 *   booking's fields). By the user's decision (15.12.2026) they hold no email addresses and no note
 *   texts.
 * - A row belongs to a booking by its ref, its old alias, its event id (iCalUID) or the request it was
 *   approved from (`fromRequestId`).
 */

var HISTORY_PREFIX = 'hist:';
var HISTORY_TAB = 'היסטוריה';
var HISTORY_PROTECTION = 'היסטוריית שינויים: נכתבת רק מהמערכת.';
var HISTORY_COLUMNS = ['מזהה', 'זמן ISO', 'זמן', 'מספר', 'אירוע', 'מי', 'פעולה', 'שדה', 'קודם', 'חדש'];
var HISTORY_MAX_PENDING = 150;
var HISTORY_MAX_ROWS_SHOWN = 100;
var HISTORY_FLUSH_MUTEX_KEY = 'historyFlush';
var HISTORY_SEQ_ = 0;

// Who is acting in this execution, set at the entry points; the default is the system itself.
var HISTORY_ACTOR_ = 'מערכת';

/** Sets this execution's actor label. */
function setHistoryActor_(label) {
  HISTORY_ACTOR_ = String(label || 'מערכת').slice(0, 60);
}

/** The console's actor label: "מסוף · <name>", or "מסוף" without a name. */
function consoleActor_(name) {
  var n = cleanName(String(name || '')).replace(/\s+/g, ' ').trim().slice(0, 30);
  return n ? 'מסוף · ' + n : 'מסוף';
}

/**
 * Records one history row. Never throws. Called after the calendar write it describes has succeeded.
 * @param {string} ref @param {string} eventId the iCalUID @param {string} action
 * @param {string} [field] @param {string} [oldValue] @param {string} [newValue] @param {string} [actor]
 */
function historyAdd_(ref, eventId, action, field, oldValue, newValue, actor) {
  try {
    var store = PropertiesService.getScriptProperties();
    var pending = store.getKeys().filter(function (k) {
      return k.indexOf(HISTORY_PREFIX) === 0;
    });
    if (pending.length >= HISTORY_MAX_PENDING) {
      countLogNoise_('history.dropped');
      return;
    }
    var ts = new Date().toISOString();
    HISTORY_SEQ_++;
    var key = HISTORY_PREFIX + ts + '-' + ('000' + HISTORY_SEQ_).slice(-4) + '-' + Utilities.getUuid().slice(0, 8);
    store.setProperty(key, JSON.stringify({
      ts: ts,
      ref: String(ref || ''),
      eventId: String(eventId || ''),
      actor: String(actor || HISTORY_ACTOR_),
      action: String(action || ''),
      field: String(field || ''),
      old: String(oldValue === undefined || oldValue === null ? '' : oldValue).slice(0, 200),
      new: String(newValue === undefined || newValue === null ? '' : newValue).slice(0, 200),
    }));
  } catch (err) {
    console.error('history row not recorded', err);
  }
}

/** The pending rows, as { id, ...row }, oldest first. */
function pendingHistory_() {
  var all = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(all).filter(function (k) {
    return k.indexOf(HISTORY_PREFIX) === 0;
  }).sort().map(function (k) {
    var row = {};
    try {
      row = JSON.parse(all[k] || '{}');
    } catch (e) {
      row = {};
    }
    row.id = k;
    return row;
  });
}

/** The history tab, created (and protected) when missing. */
function historyTab_(ss) {
  var sheet = ss.getSheetByName(HISTORY_TAB);
  if (sheet) return sheet;
  sheet = adminTab_(ss, HISTORY_TAB, HISTORY_COLUMNS);
  var protection = sheet.protect().setDescription(HISTORY_PROTECTION);
  protection.removeEditors(protection.getEditors());
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  return sheet;
}

/**
 * Writes the pending rows to the tab: one append, then deletes exactly those keys. A flush already
 * running elsewhere is skipped (the next timer catches up), and rows already in the tab's last 300
 * lines are not appended again (a flush that died between the append and the delete). Never throws.
 */
function flushHistory_() {
  var rows;
  try {
    rows = pendingHistory_();
  } catch (err) {
    console.error('history not listed', err);
    return { ok: false, flushed: 0 };
  }
  if (!rows.length || !CONFIG.adminSheetId) return { ok: true, flushed: 0 };
  var cache;
  try {
    cache = CacheService.getScriptCache();
    if (cache.get(HISTORY_FLUSH_MUTEX_KEY)) return { ok: true, flushed: 0, busy: true };
    cache.put(HISTORY_FLUSH_MUTEX_KEY, '1', 120);
  } catch (err) {
    console.error('history flush mutex unavailable', err);
    return { ok: false, flushed: 0 };
  }
  try {
    var sheet = historyTab_(SpreadsheetApp.openById(CONFIG.adminSheetId));
    var last = sheet.getLastRow();
    var known = {};
    if (last > 1) {
      var from = Math.max(2, last - 299);
      sheet.getRange(from, 1, last - from + 1, 1).getDisplayValues().forEach(function (r) {
        known[r[0]] = true;
      });
    }
    // A row that does not parse (no time) would stop every flush: it is dropped with the others.
    var fresh = rows.filter(function (r) {
      return !known[r.id] && r.ts && !isNaN(Date.parse(r.ts));
    });
    if (fresh.length) {
      // getRange never grows a sheet (a new tab has 1000 rows): add rows first, or the flush fails forever.
      var need = last + fresh.length - sheet.getMaxRows();
      if (need > 0) sheet.insertRowsAfter(sheet.getMaxRows(), Math.max(need, 500));
      sheet.getRange(last + 1, 1, fresh.length, HISTORY_COLUMNS.length).setValues(fresh.map(function (r) {
        return [r.id, r.ts, fmt_(new Date(r.ts), 'dd.MM.yyyy HH:mm:ss'), r.ref, r.eventId, r.actor, r.action, r.field, r.old, r.new].map(text_);
      }));
    }
    var store = PropertiesService.getScriptProperties();
    rows.forEach(function (r) {
      store.deleteProperty(r.id);
    });
    return { ok: true, flushed: fresh.length };
  } catch (err) {
    console.error('history flush failed; the rows stay pending', err);
    return { ok: false, flushed: 0 };
  } finally {
    try {
      cache.remove(HISTORY_FLUSH_MUTEX_KEY);
    } catch (e) {
      console.error('history flush mutex not released', e);
    }
  }
}

/**
 * A booking's history: the tab rows and the still-pending ones that match any of `keys` (its ref,
 * alias, event id, the request it came from), deduplicated by id, oldest first, the last
 * HISTORY_MAX_ROWS_SHOWN. "אושרה" and "פג תוקף" are kept once.
 */
function historyOf_(keys) {
  var partial = false;
  var want = {};
  keys.filter(Boolean).forEach(function (k) {
    want[String(k)] = true;
  });
  // Pending rows first: a flush between the two reads then moves rows into the tab, never out of both.
  var rows = pendingHistory_().filter(function (r) {
    return want[r.ref] || want[r.eventId];
  });
  if (CONFIG.adminSheetId) {
    try {
      var sheet = SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(HISTORY_TAB);
      if (sheet && sheet.getLastRow() > 1) {
        var seen = {};
        var found = [];
        Object.keys(want).forEach(function (k) {
          sheet.getRange(2, 4, sheet.getLastRow() - 1, 2).createTextFinder(k).matchEntireCell(true).findAll().forEach(function (cell) {
            var r = cell.getRow();
            if (!seen[r]) found.push(r);
            seen[r] = true;
          });
        });
        if (found.length) {
          // One read of the block that holds them, not one call per row.
          var lo = Math.min.apply(null, found);
          var block = sheet.getRange(lo, 1, Math.max.apply(null, found) - lo + 1, HISTORY_COLUMNS.length).getDisplayValues();
          found.forEach(function (r) {
            var v = block[r - lo];
            rows.push({ id: v[0], ts: v[1], ref: v[3], eventId: v[4], actor: v[5], action: v[6], field: v[7], old: v[8], new: v[9] });
          });
        }
      }
    } catch (err) {
      console.error('history not read', err);
      partial = true;
    }
  }
  var byId = {};
  var once = {};
  var out = [];
  rows.sort(function (a, b) {
    return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1;
  }).forEach(function (r) {
    if (byId[r.id]) return;
    byId[r.id] = true;
    if (r.action === 'אושרה' || r.action === 'פג תוקף הבקשה') {
      if (once[r.action]) return;
      once[r.action] = true;
    }
    out.push({ ts: r.ts, actor: r.actor, action: r.action, field: r.field, old: r.old, new: r.new });
  });
  return { rows: out.slice(-HISTORY_MAX_ROWS_SHOWN), cut: out.length > HISTORY_MAX_ROWS_SHOWN, partial: partial };
}

// ---------------------------------------------------------------------------------------------
// Internal notes: private `internalNote` on bookings, shared on requests (no attendees). A phone
// booking's older private `note` is its internal note until the first save moves it.

/** A booking's or request's internal note. */
function internalNoteOf_(props) {
  if (props && typeof props.internalNote === 'string') return props.internalNote;
  return props && props.source === 'console' && props.kind === 'phone' ? String(props.note || '') : '';
}

/** The request event (REST item) with this iCalUID, or null. */
function findRequest_(id) {
  if (!id) return null;
  var page = calendarCall_(calendarRequest_('requests', 'get', '', { iCalUID: id, showDeleted: 'false', fields: 'items(id,iCalUID,status,summary,start,end,extendedProperties)' }));
  return (page.items || []).filter(function (item) {
    return item.status !== 'cancelled';
  })[0] || null;
}

/**
 * Saves the internal note of a request or booking. `shown` is the note the card displayed: if the
 * note changed since, the answer is `stale` (unless it already equals the new one: a retry).
 */
function saveNote_(args) {
  var note = String(args.note === undefined || args.note === null ? '' : args.note).replace(/\r\n?/g, '\n').trim();
  if (note.length > NOTES_MAX) return { ok: false, error: 'invalid', fields: { note: 'too_long' } };
  var shown = String(args.shown || '');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var id = String(args.id || '');
    var ref = String(args.ref || '');
    var cal = 'requests';
    var item = findRequest_(id);
    if (!item) {
      cal = 'bookings';
      item = findBooking_(id) || (ref ? findBookingByRef_(ref, '', '') : null);
    }
    if (!item) return { ok: false, error: 'not_found' };
    var props = eventProps_(item);
    // Closings and holds keep their own `note` (a hold's description is rebuilt from it).
    if (cal === 'bookings' && props.source === 'console' && props.kind !== 'phone') return { ok: false, error: 'not_a_booking' };
    var current = internalNoteOf_(props);
    if (current === note) return { ok: true, note: note, unchanged: true };
    if (current !== shown) return { ok: false, error: 'stale', note: current };
    var patch = cal === 'requests'
      ? { extendedProperties: { shared: { internalNote: note || null } } }
      : { extendedProperties: { private: { internalNote: note || null, note: null } } };
    assertEventFits_(patch);
    calendarCall_(calendarRequest_(cal, 'patch', '/' + encodeURIComponent(item.id), { sendUpdates: 'none', fields: 'id' }, patch));
    // A booking whose approval is half done (its request still there): the request gets the note too,
    // so the approval's retry, which copies the request's note over, keeps this one.
    if (cal === 'bookings' && props.fromRequestId) {
      try {
        var leftover = findRequest_(props.fromRequestId);
        if (leftover) calendarCall_(calendarRequest_('requests', 'patch', '/' + encodeURIComponent(leftover.id), { sendUpdates: 'none', fields: 'id' }, { extendedProperties: { shared: { internalNote: note || null } } }));
      } catch (err) {
        console.error('leftover request note not updated', err);
      }
    }
    historyAdd_(String(props.ref || requestOf_(props).ref || ref), item.iCalUID, 'הערה פנימית עודכנה');
    return { ok: true, note: note };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------------------------
// Staging only (CONFIG.testHooks).

/** Flushes now, or reports how many rows are pending. */
function testHistory_(op) {
  if (op === 'flush') return flushHistory_();
  return { ok: true, pending: pendingHistory_().length };
}

/**
 * The keys a staging prune removes rows by: the refs and ids the suite gives, and, with a tag, the
 * refs of the decided requests and the refs and event ids of the cancellation lines whose name holds
 * the tag (their events are gone). Shared by the history's and the payments' prunes.
 */
function testKeys_(keys, tag) {
  var want = {};
  (keys || []).forEach(function (k) {
    if (k) want[String(k)] = true;
  });
  tag = String(tag || '');
  if (tag.length >= 4) {
    JSON.parse(PropertiesService.getScriptProperties().getProperty(DECISIONS_KEY) || '[]').forEach(function (d) {
      if (d.ref && String(d.name || '').indexOf(tag) !== -1) want[d.ref] = true;
    });
    var cancelled = CONFIG.adminSheetId && SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(ADMIN_TABS.cancellations);
    if (cancelled && cancelled.getLastRow() > 1) {
      // Columns B (number), C (name) … P (event id).
      cancelled.getRange(2, 2, cancelled.getLastRow() - 1, 15).getDisplayValues().forEach(function (row) {
        if (row[1].indexOf(tag) === -1) return;
        if (row[0]) want[row[0]] = true;
        if (row[14]) want[row[14]] = true;
      });
    }
  }
  return want;
}

/**
 * Removes the suite's rows from the tab and the pending keys, by testKeys_. Run before the decisions
 * and the cancellation lines are pruned.
 */
function testPruneHistory_(keys, tag) {
  if (!CONFIG.adminSheetId) return { ok: false, error: 'no_sheet' };
  var want = testKeys_(keys, tag);
  var store = PropertiesService.getScriptProperties();
  var dropped = 0;
  pendingHistory_().forEach(function (r) {
    if (want[r.ref] || want[r.eventId]) {
      store.deleteProperty(r.id);
      dropped++;
    }
  });
  var removed = 0;
  var sheet = SpreadsheetApp.openById(CONFIG.adminSheetId).getSheetByName(HISTORY_TAB);
  if (sheet && sheet.getLastRow() > 1) {
    var values = sheet.getRange(2, 4, sheet.getLastRow() - 1, 2).getDisplayValues();
    for (var i = values.length - 1; i >= 0; i--) {
      if (want[values[i][0]] || want[values[i][1]]) {
        sheet.deleteRow(i + 2);
        removed++;
      }
    }
  }
  return { ok: true, removed: removed, dropped: dropped };
}
