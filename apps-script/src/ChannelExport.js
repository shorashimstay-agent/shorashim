/**
 * The outgoing channel calendars: one Google calendar per outside site (CONFIG.exports, name → calendar
 * ID; checkin is checkin-il.com), holding only the nights the website shows as taken, as all-day events
 * titled "Blocked". The site reads the calendar's public busy/free iCal link. No guest details ever go in.
 *
 * refreshMirrors_ marks every export as due when it starts and runs them after the snapshot. The mark is
 * cleared only by a successful export, so a failed, skipped or interrupted one is run again by the
 * 10-minute timer (exportsTimer_), which also emails the owner once when an export stays due too long.
 * With no calendar configured nothing here does anything.
 */

// One property per export: { dueSince, okAt, okId, error, alerted } (times in ms).
var EXPORT_STATE_PREFIX = 'channelExport:';
// Marks the events this file made. It never touches an event without it.
var EXPORT_TAG = 'shorashimExport';
var EXPORT_TITLE = 'Blocked';
var EXPORT_LABELS = { checkin: 'CheckIn' };
var EXPORT_OVERDUE_MS = 2 * 3600 * 1000;

/** The configured exports: [{ key, id }]. */
function exportTargets_() {
  var list = CONFIG.exports || {};
  return Object.keys(list)
    .filter(function (key) {
      return !!list[key];
    })
    .map(function (key) {
      return { key: key, id: String(list[key]) };
    });
}

function exportState_(key) {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty(EXPORT_STATE_PREFIX + key) || '{}') || {};
  } catch (err) {
    return {};
  }
}

function saveExportState_(key, state) {
  PropertiesService.getScriptProperties().setProperty(EXPORT_STATE_PREFIX + key, JSON.stringify(state));
}

/** Marks every export as due. A mark already set keeps its time: that is how long the site has waited. Never throws. */
function markExportsDue_() {
  try {
    exportTargets_().forEach(function (target) {
      var state = exportState_(target.key);
      if (state.dueSince) return;
      state.dueSince = Date.now();
      saveExportState_(target.key, state);
    });
  } catch (err) {
    console.error('could not mark the channel exports as due', err);
  }
}

/** Whether an export has to run: marked, or this calendar was never exported to. */
function exportIsDue_(target) {
  var state = exportState_(target.key);
  return !!state.dueSince || state.okId !== target.id;
}

/**
 * Writes the availability's blocked nights to every export calendar. Called holding the refresh mutex,
 * whose token is `mutex`. Without `data` it reads the availability itself. Each failure, a failed read
 * included, is recorded and leaves the export due; it never throws, so the website's data is unaffected.
 */
function runExports_(data, mutex) {
  try {
    var targets = exportTargets_();
    if (!targets.length) return;
    var unreadable = null;
    if (!data) {
      try {
        data = getAvailability_();
      } catch (err) {
        unreadable = err;
      }
    }
    targets.forEach(function (target) {
      try {
        if (unreadable) throw unreadable;
        var changed = syncExport_(target, data, mutex);
        if (changed.inserted || changed.deleted || exportState_(target.key).error) logEvent_('export.sync', { ok: true, where: target.key, counts: changed }, 'system');
        saveExportState_(target.key, { okAt: Date.now(), okId: target.id });
      } catch (err) {
        exportFailed_(target.key, err);
      }
    });
  } catch (err) {
    console.error('channel exports failed', err);
  }
}

/** Records a failure on the state as it is now (the alert may have been sent meanwhile); it stays due. */
function exportFailed_(key, err) {
  console.error('channel export failed: ' + key, err);
  var state = exportState_(key);
  var message = logMessage_(err);
  // The same failure on every timer run is logged once.
  if (state.error !== message) logEvent_('export.sync', { ok: false, where: key, error: message }, 'system');
  state.error = message;
  state.dueSince = state.dueSince || Date.now();
  saveExportState_(key, state);
}

/**
 * Makes the calendar hold exactly the blocked ranges, changing only what differs: missing ranges are
 * added first and extra ones removed after, so a taken night never looks free in between.
 */
function syncExport_(target, data, mutex) {
  var ours = Object.keys(CONFIG.calendars).some(function (key) {
    return CONFIG.calendars[key] === target.id;
  });
  if (ours || target.id === 'primary' || target.id === CONFIG.ownerEmail) throw new Error('export refused: not an export calendar');
  if (!data || !Array.isArray(data.blocked) || !data.from) throw new Error('export refused: no availability');
  var calendar = 'export:' + target.key;
  var missing = {};
  nightRanges(data.blocked).forEach(function (r) {
    missing[r.start + '/' + r.end] = r;
  });
  var extra = [];
  exportEvents_(calendar, data.from).forEach(function (item) {
    var span = item.start && item.end ? item.start.date + '/' + item.end.date : '';
    // A second event for the same range is extra too.
    if (missing[span]) delete missing[span];
    else extra.push(item);
  });
  var spans = Object.keys(missing);
  spans.forEach(function (span) {
    var tag = {};
    tag[EXPORT_TAG] = '1';
    calendarCall_(calendarRequest_(calendar, 'post', '', { fields: 'id' }, {
      summary: EXPORT_TITLE,
      start: { date: missing[span].start },
      end: { date: missing[span].end },
      transparency: 'opaque',
      reminders: { useDefault: false },
      extendedProperties: { private: tag },
    }));
  });
  // A run that lost the mutex may be older than another's: what it calls extra may be wanted by now.
  if (extra.length && !holdsRefreshMutex_(mutex)) throw new Error('export stopped: another rebuild took over');
  extra.forEach(function (item) {
    try {
      calendarCall_(calendarRequest_(calendar, 'delete', '/' + encodeURIComponent(item.id)));
    } catch (err) {
      // Already deleted is as good as deleted.
      if (!/^Calendar API (404|410)\b/.test(err.message)) throw err;
    }
  });
  return { inserted: spans.length, deleted: extra.length };
}

/** This file's events that end after `from` (past ones are left alone). */
function exportEvents_(calendar, from) {
  var query = {
    timeMin: localDate_(from).toISOString(),
    singleEvents: 'true',
    maxResults: '2500',
    privateExtendedProperty: EXPORT_TAG + '=1',
    fields: 'items(id,start,end,extendedProperties),nextPageToken',
  };
  var items = [];
  var page;
  do {
    page = calendarCall_(calendarRequest_(calendar, 'get', '', page ? Object.assign({}, query, { pageToken: page.nextPageToken }) : query));
    items = items.concat(page.items || []);
  } while (page.nextPageToken);
  return items.filter(function (item) {
    return eventProps_(item)[EXPORT_TAG] === '1';
  });
}

/**
 * On the timer, when no rebuild was needed: runs the exports that are due, under the refresh mutex, from
 * the same availability the website gets. Never throws.
 */
function retryExports_() {
  try {
    if (!exportTargets_().some(exportIsDue_)) return;
    // Before the read, so a failure to read counts as waiting too.
    markExportsDue_();
    var mutex = acquireRefreshMutex_(0);
    if (!mutex) return;
    try {
      runExports_(null, mutex);
    } finally {
      releaseRefreshMutex_(mutex);
    }
  } catch (err) {
    console.error('channel export retry failed', err);
  }
}

/** On every timer run: one email per incident when an export has been due for EXPORT_OVERDUE_MS. Never throws. */
function exportsOverdue_() {
  try {
    exportTargets_().forEach(function (target) {
      var state = exportState_(target.key);
      if (!state.dueSince || state.alerted || Date.now() - state.dueSince < EXPORT_OVERDUE_MS) return;
      var label = EXPORT_LABELS[target.key] || target.key;
      sendMail_({
        to: CONFIG.notifyEmail || CONFIG.ownerEmail,
        subject: 'שורשים: התאריכים החסומים לא מתעדכנים ב-' + label,
        body: 'יותר משעתיים שהתאריכים החסומים שלנו לא מתעדכנים ביומן ש-' + label + ' קורא.\n' +
          'עד שזה יתוקן, תאריכים תפוסים עלולים להיראות שם פנויים. לפני אישור הזמנה משם כדאי לבדוק ביומן שלנו.\n\n' + CONSOLE_URL,
        name: 'שורשים',
      });
      // An export may have finished or failed while the email went out: only this incident is marked.
      var latest = exportState_(target.key);
      if (latest.dueSince === state.dueSince) {
        latest.alerted = true;
        saveExportState_(target.key, latest);
      }
      logEvent_('export.overdue', { where: target.key, error: state.error || '' }, 'system');
    });
  } catch (err) {
    console.error('channel export alert failed', err);
  }
}

/** For signed diag: per export, the last success, since when one is due, and the last error's class. */
function exportStatus_() {
  var out = {};
  exportTargets_().forEach(function (target) {
    var state = exportState_(target.key);
    out[target.key] = {
      exported: state.okId === target.id,
      okAt: state.okAt ? new Date(state.okAt).toISOString() : '',
      dueSince: state.dueSince ? new Date(state.dueSince).toISOString() : '',
      error: state.error || '',
    };
  });
  return out;
}
