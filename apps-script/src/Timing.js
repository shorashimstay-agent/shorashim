/**
 * Staging-only measurements for the regression suite (tests/e2e, scripts/e2e-timings.mjs): how long
 * each web-app call waited for and held the script lock, whether its answer was a replay of a stored
 * one, the reCAPTCHA score, and, for trigger runs, the same lock figures and the mirror rebuilds in a
 * small ring of cache keys (the mailbox's, Mail.js) that the testTimings hook reads.
 *
 * No production behaviour change: with CONFIG.testHooks !== true, scriptLock_ and userLock_ return the
 * raw LockService lock, json_ answers exactly what it is given (no `_t`), and nothing is recorded.
 */

var TIMINGS_PREFIX = 'timings:';

/** This execution's figures. Apps Script starts every execution with fresh globals. */
var timing_ = timingFresh_(false);

function timingFresh_(web) {
  return {
    web: web,
    startedAt: Date.now(),
    script: { waitMs: 0, heldMs: 0, n: 0 },
    user: { waitMs: 0, heldMs: 0, n: 0 },
    sites: {},
    open: [],
    replayed: false,
    recaptchaScore: undefined,
    recording: false,
  };
}

/** Whether this deployment measures (staging only). */
function timingOn_() {
  return typeof CONFIG !== 'undefined' && !!CONFIG && CONFIG.testHooks === true;
}

/** Called first in doGet and doPost: a web-app call, measured on its own. */
function timingStart_() {
  if (timingOn_()) timing_ = timingFresh_(true);
}

/** The script lock (the booking lock). `where` names the call site in the measurements. */
function scriptLock_(where) {
  return timedLock_('script', where);
}

/** The user lock (the short claims of consoleOnce_ and createRequest_, the mailbox's slots). */
function userLock_(where) {
  return timedLock_('user', where);
}

/**
 * In production the raw lock. On staging a wrapper with the same methods (tryLock keeps its boolean,
 * waitLock its throw) that adds the wait and the held time to this execution's figures.
 */
function timedLock_(kind, where) {
  var raw = kind === 'user' ? LockService.getUserLock() : LockService.getScriptLock();
  if (!timingOn_() || timing_.recording) return raw;
  where = String(where || '?');
  var since = 0;
  var waited = 0;
  var lock = {
    waitLock: function (ms) {
      var t = Date.now();
      try {
        raw.waitLock(ms);
      } catch (err) {
        timingWaited_(kind, where, Date.now() - t);
        timingTriggerLock_(kind, where, Date.now() - t, 0, true);
        throw err;
      }
      waited = Date.now() - t;
      timingWaited_(kind, where, waited);
      since = Date.now();
      timing_.open.push(lock);
    },
    tryLock: function (ms) {
      var t = Date.now();
      var got = false;
      try {
        got = raw.tryLock(ms);
      } finally {
        waited = Date.now() - t;
        timingWaited_(kind, where, waited);
      }
      if (got) {
        since = Date.now();
        timing_.open.push(lock);
      } else {
        timingTriggerLock_(kind, where, waited, 0, true);
      }
      return got;
    },
    releaseLock: function () {
      if (since) {
        var held = Date.now() - since;
        since = 0;
        var i = timing_.open.indexOf(lock);
        if (i >= 0) timing_.open.splice(i, 1);
        timing_[kind].heldMs += held;
        if (kind === 'script') timingSite_(where).h += held;
        // Released before the ring entry is written: recording never lengthens the lock.
        raw.releaseLock();
        timingTriggerLock_(kind, where, waited, held, false);
        return;
      }
      raw.releaseLock();
    },
    hasLock: function () {
      return raw.hasLock();
    },
  };
  return lock;
}

function timingSite_(where) {
  if (!timing_.sites[where]) timing_.sites[where] = { w: 0, h: 0, n: 0 };
  return timing_.sites[where];
}

function timingWaited_(kind, where, ms) {
  timing_[kind].waitMs += ms;
  timing_[kind].n++;
  if (kind === 'script') {
    var site = timingSite_(where);
    site.w += ms;
    site.n++;
  }
}

/** A trigger run's script lock (web calls report theirs in `_t` instead). */
function timingTriggerLock_(kind, where, waitMs, heldMs, failed) {
  if (timing_.web || kind !== 'script') return;
  timingRecord_({ kind: 'lock', where: where, waitMs: waitMs, heldMs: heldMs, failed: failed || undefined });
}

/** The answer is a stored one, replayed (consoleOnce_, createRequest_, decideAndRecord_). */
function timingReplayed_() {
  if (timingOn_()) timing_.replayed = true;
}

/** The score Google gave a request's reCAPTCHA token. */
function timingRecaptcha_(score, action) {
  if (!timingOn_()) return;
  timing_.recaptchaScore = score == null ? null : Number(score);
  timingRecord_({ kind: 'recaptcha', score: timing_.recaptchaScore, action: String(action || '') });
}

/**
 * What json_ sends: in production `obj` itself. On staging a shallow copy with `_t`, after closing any
 * lock still held (so its held time counts); the object itself, which may be a stored result, is
 * never changed.
 */
function timingAttach_(obj) {
  if (!timingOn_() || !obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  timing_.open.slice().forEach(function (lock) {
    try {
      lock.releaseLock();
    } catch (err) {
      console.warn('timing: could not release a lock still held', err);
    }
  });
  var out = {};
  Object.keys(obj).forEach(function (k) {
    out[k] = obj[k];
  });
  out._t = {
    ms: Date.now() - timing_.startedAt,
    lockWaitMs: timing_.script.waitMs,
    lockHeldMs: timing_.script.heldMs,
    locks: timing_.script.n,
    userLockWaitMs: timing_.user.waitMs,
    userLockHeldMs: timing_.user.heldMs,
    replayed: timing_.replayed,
    sites: timing_.sites,
  };
  if (timing_.recaptchaScore !== undefined) out._t.recaptchaScore = timing_.recaptchaScore;
  return out;
}

/**
 * How long this execution has run (staging records only): a trigger run's globals are fresh, so
 * startedAt is its start; a web call's is reset by timingStart_.
 */
function timingExecMs_() {
  return Date.now() - timing_.startedAt;
}

/** Staging only: one record in the timings ring (Mail.js captureRecord_); never throws. */
function timingRecord_(record) {
  if (!timingOn_() || typeof captureRecord_ !== 'function' || timing_.recording) return;
  timing_.recording = true;
  try {
    record.web = timing_.web;
    captureRecord_(TIMINGS_PREFIX, record);
  } catch (err) {
    console.warn('timing: not recorded', err);
  } finally {
    timing_.recording = false;
  }
}

/** Staging only (the testTimings hook): the ring's records, oldest first. */
function timingRingRead_() {
  if (!timingOn_() || typeof captureRead_ !== 'function') return [];
  return captureRead_(TIMINGS_PREFIX, function () {
    return true;
  });
}
