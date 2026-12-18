// Talks to a deployed booking web app and to the owner's copies of its calendars and sheets.
import crypto from 'node:crypto';
import { type BackendConfig, e2e, RUN_PREFIX, runId, snapshotCsvUrl, staging } from './env';
import { type CalendarEvent, currentTest, GoogleAccount, GVIZ_POLL, settle, SHEETS_POLL, timed, waitFor } from './google';
import { recordKeys, recordTiming } from './runfiles';

export const owner = new GoogleAccount('owner', e2e.owner.token);
export const guestA = e2e.guestA.token ? new GoogleAccount('guestA', e2e.guestA.token) : null;
export const guestB = e2e.guestB.token ? new GoogleAccount('guestB', e2e.guestB.token) : null;
// The owner is the staging account: every event it creates is this run's, for teardown's prunes.
owner.onCreated = (ids) => {
  if (staging.testHooks === true) recordKeys(runId, ids);
};

/** Same as the script's sign_: HMAC-SHA256, web-safe base64 without padding. */
export function sign(cfg: BackendConfig, id: string): string {
  return crypto.createHmac('sha256', cfg.hmacSecret).update(id).digest('base64url');
}

/** A staging test hook's time and signature, over its own action (the script's validTestSig_). */
export function testSig(cfg: BackendConfig, action: string): { t: string; sig: string } {
  const t = String(Date.now());
  return { t, sig: sign(cfg, `test:${action}:${t}`) };
}

/** What a staging answer's `_t` holds (apps-script/src/Timing.js); production answers have none. */
export interface CallTiming {
  ms: number;
  lockWaitMs: number;
  lockHeldMs: number;
  locks: number;
  userLockWaitMs: number;
  userLockHeldMs: number;
  replayed: boolean;
  sites?: Record<string, { w: number; h: number; n: number }>;
  recaptchaScore?: number | null;
}

// Each answer's `_t`, taken off it before any assertion sees the answer; timingOf reads it back.
const timings = new WeakMap<object, CallTiming>();
// How many answers this process read, and how many carried `_t` (the production smoke asserts none).
const presence = { calls: 0, withTiming: 0 };

/** The `_t` the backend sent with this answer (staging only), or undefined. */
export function timingOf(answer: unknown): CallTiming | undefined {
  return answer && typeof answer === 'object' ? timings.get(answer) : undefined;
}

/** Answers read so far in this worker, and how many of them carried `_t`. */
export function timingPresence(): { calls: number; withTiming: number } {
  return { ...presence };
}

/** The calls whose answers name something they created (a request, a booking, a closing, a number, a cancellation line): the run's keys. */
const CREATES = new Set(['api request', 'api approve', 'api decline', 'api console:block', 'api console:decide', 'api console:assignNumber', 'api console:cancelBooking', 'api console:addPayment']);

/** The step name of one web-app call: its action, and the console op (never ids or arguments). */
function callName(init: { query?: string; body?: any }): string {
  if (init.body) return `api ${init.body.action}${init.body.op ? ':' + init.body.op : ''}`;
  return `api ${new URLSearchParams((init.query ?? '').replace(/^\?/, '')).get('action') ?? 'get'}`;
}

/**
 * One web-app call, as a step of the running test. Its `_t` (staging) is recorded with the call's time
 * for the run's summary and removed from the answer; the refs and event ids the answer names are
 * recorded as this run's keys (staging only).
 */
function call(cfg: BackendConfig, init: { query?: string; body?: unknown }, accept: (json: any) => boolean): Promise<any> {
  const name = callName(init as any);
  return timed(name, async () => {
    const started = Date.now();
    const { json, attempts, rejected } = await callOnce(cfg, init, accept);
    presence.calls++;
    let t: CallTiming | undefined;
    if (json && typeof json === 'object' && '_t' in json) {
      presence.withTiming++;
      t = json._t as CallTiming;
      delete json._t;
      timings.set(json, t);
    }
    // A retried call keeps what the rejected attempts got back, so the summary can say why.
    recordTiming({ kind: 'api', name, ms: Date.now() - started, attempts, rejected: rejected.length ? rejected : undefined, test: currentTest()?.title, t });
    if (cfg.testHooks === true && CREATES.has(name) && json && typeof json === 'object') {
      recordKeys(runId, [json.ref, json.refAlias, json.id, json.iCalUID, json.eventId].map((k: unknown) => (typeof k === 'string' ? k : undefined)));
    }
    return json;
  });
}

/**
 * Google's redirect in front of Apps Script sometimes returns an HTML error page or turns a POST into
 * a GET (which answers with doGet's default). Retry until the answer has the shape the caller expects.
 */
async function callOnce(cfg: BackendConfig, init: { query?: string; body?: unknown }, accept: (json: any) => boolean): Promise<{ json: any; attempts: number; rejected: string[] }> {
  let last = '';
  let polls = 0;
  const rejected: string[] = [];
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      // Google sometimes never answers; give up on an attempt after a minute and retry.
      const res = await fetch(cfg.webAppUrl + (init.query ?? ''), init.body === undefined ? { signal: AbortSignal.timeout(60_000) } : {
        signal: AbortSignal.timeout(60_000),
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(init.body),
      });
      const text = await res.text();
      last = `${res.status} ${text.slice(0, 200)}`;
      const json = JSON.parse(text);
      // A retry that reaches a call still running (Google lost the first reply) gets in_progress; the
      // answer comes once it finishes, as the owner console polls for it. Not an attempt of its own.
      if (json?.ok === false && json.error === 'in_progress' && polls++ < 12) {
        attempt--;
        await settle(5000, 'the same call is still running');
        continue;
      }
      if (accept(json)) return { json, attempts: attempt, rejected };
    } catch (err) {
      last = String(err);
    }
    rejected.push(last.slice(0, 200));
    await settle(1000 * attempt, 'no usable answer, retry');
  }
  throw new Error(`web app gave no usable answer: ${last}`);
}

const notDefault = (j: any) => !(j.ok === true && j.service);

export const webApp = (cfg: BackendConfig) => ({
  ping: () => call(cfg, { query: '?action=ping' }, (j) => j.service === 'shorashim-booking'),
  availability: () => call(cfg, { query: '?action=availability' }, (j) => Array.isArray(j.blocked)),
  /**
   * The live check the site runs before the details, straight from the calendars: for the nights
   * [start, end) as a couple stay, or with `stay` for that stay's span (start and end its stayRange).
   */
  check: (start: string, end: string, stay?: { stayType: string; checkIn: string; checkOut?: string }) => {
    const extra = stay ? `&stayType=${stay.stayType}&checkIn=${stay.checkIn}&checkOut=${stay.checkOut ?? ''}` : '';
    return call(cfg, { query: `?action=check&start=${start}&end=${end}${extra}` }, (j) => typeof j.free === 'boolean' || j.ok === false);
  },
  /** `pricesVersion` is the prices version the caller expects, as a page would send it. */
  diag: (pricesVersion = '') => {
    const t = String(Date.now());
    const pv = pricesVersion ? `&pv=${encodeURIComponent(pricesVersion)}` : '';
    return call(cfg, { query: `?action=diag&t=${t}&sig=${sign(cfg, 'diag:' + t)}${pv}` }, (j) => Array.isArray(j.triggers));
  },
  post: (body: Record<string, unknown>) => call(cfg, { body }, notDefault),
  decide: (action: 'approve' | 'decline', id: string, sig = sign(cfg, id)) => call(cfg, { body: { action, id, sig } }, notDefault),
  /**
   * Staging only: hands row `row`'s ticked box to the real onSheetEdit. `expectId` is the request the
   * suite read in that row; the answer's `branch` says what the handler did (decided, refused,
   * no_action, or mismatch/not_ticked/no_id, which decideInSheet retries).
   */
  fireSheetEdit: (row: number, expectId?: string, requestId?: string) => {
    return call(cfg, { body: { action: 'testFireSheetEdit', row, expectId, requestId, ...testSig(cfg, 'testFireSheetEdit') } }, (j) => 'confirmTicked' in j);
  },
  /** Staging only: rebuilds the snapshot and the admin sheet now (refreshMirrors_), instead of waiting for the trigger. */
  refreshMirrors: () => {
    return call(cfg, { body: { action: 'testRefreshMirrors', ...testSig(cfg, 'testRefreshMirrors') } }, (j) => 'refreshed' in j || j.ok === false);
  },
  /** Staging only: the trigger runs' lock times, the mirror rebuilds and the reCAPTCHA scores (Timing.js's ring). */
  timings: () => {
    return call(cfg, { body: { action: 'testTimings', ...testSig(cfg, 'testTimings') } }, (j) => Array.isArray(j.records) || j.ok === false);
  },
  /** Staging only: makes one request's hold reminder due now and runs it (apps-script/src/Reminders.js). */
  fireHoldReminder: (ref: string) => {
    return call(cfg, { body: { action: 'testFireHoldReminder', ref, ...testSig(cfg, 'testFireHoldReminder') } }, (j) => 'ok' in j && ('state' in j || j.ok === false));
  },
  /** Staging only: the prices the web app uses instead of reading its prices sheet; null clears them. */
  setPrices: (file: unknown) => {
    return call(cfg, { body: { action: 'testSetPrices', file, ...testSig(cfg, 'testSetPrices') } }, (j) => j.ok === false || 'version' in j || 'cleared' in j);
  },
  /** Staging only: runs the prices sheet's change handler, as a hand edit in the Sheets UI would. */
  firePriceEdit: () => {
    return call(cfg, { body: { action: 'testFirePriceEdit', ...testSig(cfg, 'testFirePriceEdit') } }, (j) => 'version' in j);
  },
  /** Staging only: clears the pending price edits and republishes the sheet as an operator change. */
  resetPrices: () => {
    return call(cfg, { body: { action: 'testResetPrices', ...testSig(cfg, 'testResetPrices') } }, (j) => 'ok' in j);
  },
  /** The signed operator action that writes price changes (Prices.js applyPriceChanges). */
  applyPrices: (changes: unknown, requestId: string, dryRun = false, quotes?: { stayType: string; start: string; nights?: number; adults?: number }[]) => {
    const t = String(Date.now());
    // The quotes a dry run prices from the resulting list are signed too (Prices.js pricesSignedAction_).
    const sig = sign(cfg, `applyPrices:${t}:${requestId}:${dryRun ? 1 : 0}:${JSON.stringify(changes)}${quotes ? ':' + JSON.stringify(quotes) : ''}`);
    return call(cfg, { body: { action: 'applyPriceChanges', changes, requestId, dryRun, t, sig, ...(quotes ? { quotes } : {}) } }, (j) => 'ok' in j);
  },
  /** The signed operator action that rebuilds the prices tab's layout; dryRun only reports. */
  restorePrices: (dryRun: boolean) => {
    const t = String(Date.now());
    return call(cfg, { body: { action: 'restoreStructure', dryRun, t, sig: sign(cfg, `restorePrices:${t}:${dryRun ? 1 : 0}`) } }, (j) => 'ok' in j);
  },
  /** The signed operator action that turns minimum nights on or off. */
  setPricesFlag: (value: boolean) => {
    const t = String(Date.now());
    return call(cfg, { body: { action: 'setPricesFlag', value, t, sig: sign(cfg, `pricesFlag:${t}:${value ? 1 : 0}`) } }, (j) => 'minimumsEnabled' in j);
  },
  /** Staging only: the published version, the sheet's status and the pending hand edits. */
  priceState: () => {
    return call(cfg, { body: { action: 'testPriceState', ...testSig(cfg, 'testPriceState') } }, (j) => 'version' in j);
  },
  /** Staging only: removes the ביטולים lines whose guest name carries `tag`. */
  pruneCancellations: (tag: string) => {
    // A backend without the hook answers bad_request: accept it, so the rest of the cleanup still runs.
    return call(cfg, { body: { action: 'testPruneCancellations', tag, ...testSig(cfg, 'testPruneCancellations') } }, (j) => 'removed' in j || j.ok === false);
  },
  pruneDecisions: (refs: string[]) => {
    const t = String(Date.now());
    return call(cfg, { body: { action: 'pruneDecisions', refs, t, sig: sign(cfg, 'prune:' + t) } }, (j) => 'removed' in j);
  },
  /**
   * A console call signed with the HMAC secret, as tools and this suite may make it. The page itself
   * uses a session token from `consoleLogin` instead. The signature covers the operation and its
   * arguments; `sig` overrides it to test refusals.
   */
  console: (op: string, args: { id?: string; decision?: string; args?: Record<string, unknown> } = {}, sig?: string) => {
    const t = String(Date.now());
    const body: Record<string, unknown> = { action: 'console', op, t, id: args.id ?? '', decision: args.decision ?? '' };
    // Structured arguments (closing dates) are covered by the signature as JSON, as consoleSigned_ does.
    let signed = ['console', t, op, body.id, body.decision].join(':');
    if (args.args) {
      body.args = args.args;
      signed += ':' + JSON.stringify(args.args);
    }
    return call(cfg, { body: { ...body, sig: sig ?? sign(cfg, signed) } }, notDefault);
  },
  consoleLogin: (password: string) => call(cfg, { body: { action: 'console', op: 'login', password } }, notDefault),
  consoleWithToken: (op: string, token: string) => call(cfg, { body: { action: 'console', op, token } }, notDefault),
  /** Staging only: the bride agreement's test hook (state, a forced SignWell status run as the webhook would, purge; Agreement.js testAgreement_). */
  agreement: (op: 'state' | 'webhook' | 'purge', extra: Record<string, unknown> = {}) => {
    return call(cfg, { body: { action: 'testAgreement', op, ...extra, ...testSig(cfg, 'testAgreement') } }, (j) => 'ok' in j);
  },
  /** Staging only: the event log's test hook (flush, break, repair, fill, status; EventLog.js testEventLog_). */
  eventLog: (op: 'flush' | 'break' | 'repair' | 'fill' | 'status', count?: number) => {
    return call(cfg, { body: { action: 'testEventLog', op, count, ...testSig(cfg, 'testEventLog') } }, (j) => 'status' in j || j.ok === false);
  },
  /**
   * Staging only: the ground-truth folder's check, run now (GtCheck.js testGtCheck_); `reset` clears its
   * state first, so the run is a new baseline. Answers { busy: true } while another run holds the lease.
   */
  gtCheck: (reset = false) =>
    call(cfg, { body: { action: 'testGtCheck', reset, ...testSig(cfg, 'testGtCheck') } }, (j) => 'ok' in j),
  /**
   * Staging only: the emails the backend recorded instead of sending (apps-script/src/Mail.js) whose
   * recipient, subject or text contains `q` (a ref, or the run's tag), oldest first.
   */
  mailbox: (q: string) => {
    return call(cfg, { body: { action: 'testMailbox', q, ...testSig(cfg, 'testMailbox') } }, (j) => Array.isArray(j.mails) || j.ok === false);
  },
  /**
   * Staging only: each Calendar write of one event (by id or iCalUID) with the sendUpdates our code
   * asked for and the attendees it wrote; Calendar itself was told 'none' (apps-script/src/Mail.js).
   */
  calendarWrites: (id: string) =>
    call(cfg, { body: { action: 'testCalendarWrites', id, ...testSig(cfg, 'testCalendarWrites') } }, (j) => Array.isArray(j.writes) || j.ok === false),
  /** Staging only: the change history (P4): flush the pending rows now, or count them. */
  history: (op: 'flush' | 'status') =>
    call(cfg, { body: { action: 'testHistory', op, ...testSig(cfg, 'testHistory') } }, (j) => 'ok' in j),
  /** Staging only: removes the history rows of these refs and event ids, and of the tag's decided and cancelled ones. */
  pruneHistory: (keys: string[], tag = '') =>
    call(cfg, { body: { action: 'testPruneHistory', keys, tag, ...testSig(cfg, 'testPruneHistory') } }, (j) => 'ok' in j),
  /** Staging only: removes the payments ledger's rows of these refs and event ids, and of the tag's decided and cancelled ones (P6). */
  // A backend without the hook answers bad_request: accept it, so the rest of the cleanup still runs.
  prunePayments: (keys: string[], tag: string) =>
    call(cfg, { body: { action: 'testPrunePayments', keys, tag, ...testSig(cfg, 'testPrunePayments') } }, (j) => 'removed' in j || j.ok === false),
  /** Staging only: the next approval fails after creating the booking, before deleting the request. */
  failRequestDelete: () => {
    return call(cfg, { body: { action: 'testFailRequestDelete', ...testSig(cfg, 'testFailRequestDelete') } }, (j) => 'ok' in j);
  },
  /** Staging only: clears the console's wrong-password lockout. */
  resetConsoleLock: () => {
    return call(cfg, { body: { action: 'testResetConsoleLock', ...testSig(cfg, 'testResetConsoleLock') } }, (j) => 'reset' in j);
  },
  decideUrl: (id: string, sig = sign(cfg, id)) => `${cfg.webAppUrl}?action=decide&id=${encodeURIComponent(id)}&sig=${sig}`,
});

/** The public snapshot's data row (A–F): the dates, the blocked nights, and the busy and occupied spans as `start/end` texts. */
export async function snapshot(cfg: BackendConfig): Promise<{ from: string; to: string; generatedAt: string; blocked: string[]; busy: string[]; occupied: string[] }> {
  const csv = await timed('gviz snapshot', async () => (await fetch(snapshotCsvUrl(cfg))).text());
  const cells = csv.split('\n')[1].split('","').map((c) => c.replace(/^"|"$/g, ''));
  const list = (cell: string | undefined) => (cell ? cell.split(',') : []);
  return { from: cells[0], to: cells[1], generatedAt: cells[2], blocked: list(cells[3]), busy: list(cells[4]), occupied: list(cells[5]) };
}

// ---- Dates (Israel-local calendar dates as YYYY-MM-DD)

export function israelToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function nights(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d < end; d = addDays(d, 1)) out.push(d);
  return out;
}

export const heDate = (d: string) => d.split('-').reverse().join('.');

export function randomPhone(): string {
  return '05' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
}

// ---- Owner-side lookups

/**
 * Whether an event's title names exactly this guest: one of its " · " parts, after any leading symbol
 * (⏳, ⌛), is the name. Calendar's `q` search matches words, so "… אלון" also finds "… אלונה"; this
 * keeps only the event the test means.
 */
export function titleNames(summary: string | undefined, name: string): boolean {
  return String(summary ?? '')
    .split(' · ')
    .some((part) => part.replace(/^[^\p{L}\p{N}]+/u, '') === name);
}

/**
 * The pending requests whose title names `text` exactly; `{ exact: false }` keeps every word match (a
 * search by ref or by a note, which is not in the title).
 */
export async function requestEvents(cfg: BackendConfig, text: string, { exact = true } = {}): Promise<CalendarEvent[]> {
  const found = await owner.events(cfg.calendars.requests, { q: text, showDeleted: false });
  return exact ? found.filter((ev) => titleNames(ev.summary, text)) : found;
}

/** The bookings calendar's events whose title names `text` exactly, or with `{ exact: false }` every word match. */
export async function bookingEvents(cfg: BackendConfig, text: string, { exact = true } = {}): Promise<CalendarEvent[]> {
  const found = await owner.events(cfg.calendars.bookings, { q: text, showDeleted: false });
  return exact ? found.filter((ev) => titleNames(ev.summary, text)) : found;
}

/**
 * Staging only: rebuilds the snapshot and the admin sheet now, instead of waiting up to minutes for
 * the trigger the backend queued. A call made after the action's answer that says `refreshed` has
 * rebuilt from the calendars as they are after it (the hook runs the rebuild itself, under the same
 * mutex); a call that could not get the mutex is repeated. Callers then read the sheet or the
 * snapshot with a short poll, for the read-after-write lag of the Sheets API and gviz.
 */
export async function refreshMirrors(cfg: BackendConfig): Promise<void> {
  await waitFor('a forced rebuild of the snapshot and the admin sheet', async () => {
    const res = await webApp(cfg).refreshMirrors();
    if (res.ok === false) throw new Error(`testRefreshMirrors: ${res.error}`);
    return res.refreshed === true;
  }, 180_000, 2_000);
}

/** The admin sheet's בקשות tab as objects, with the 1-based sheet row of each. */
export async function requestRows(cfg: BackendConfig): Promise<{ row: number; ref: string; status: string; name: string; action: string; confirm: boolean; id: string }[]> {
  const values = await owner.values(cfg.adminSheetId, 'בקשות!A2:Q200');
  return values.map((v, i) => ({
    row: i + 2,
    ref: String(v[0] ?? ''),
    status: String(v[1] ?? ''),
    name: String(v[7] ?? ''),
    action: String(v[13] ?? ''),
    confirm: v[14] === (true as unknown as string),
    id: String(v[16] ?? ''),
  }));
}

/** The admin sheet's ביטולים tab (the cancellations log) as objects; P6's price, fee and paid columns (Q–S) too. */
export async function cancellationRows(cfg: BackendConfig): Promise<{ ref: string; name: string; start: string; by: string; fee: string; reason: string; emailed: string; id: string; priceAmount: string; feeAmount: string; paidAtCancel: string }[]> {
  const values = await owner.values(cfg.adminSheetId, 'ביטולים!A2:S500');
  return values.map((v) => ({
    ref: String(v[1] ?? ''),
    name: String(v[2] ?? ''),
    start: String(v[6] ?? ''),
    by: String(v[11] ?? ''),
    fee: String(v[12] ?? ''),
    reason: String(v[13] ?? ''),
    emailed: String(v[14] ?? ''),
    id: String(v[15] ?? ''),
    priceAmount: String(v[16] ?? ''),
    feeAmount: String(v[17] ?? ''),
    paidAtCancel: String(v[18] ?? ''),
  }));
}

/** The admin sheet's תשלומים tab (the payments ledger, P6) as objects; none before its first row. */
export async function paymentRows(cfg: BackendConfig): Promise<{ id: string; ref: string; eventId: string; date: string; amount: string; kind: string; method: string; voids: string; by: string }[]> {
  const tabs = await owner.tabs(cfg.adminSheetId);
  if (!tabs.some((t) => t.title === 'תשלומים')) return [];
  const values = await owner.values(cfg.adminSheetId, 'תשלומים!A2:J2000');
  return values.map((v) => ({
    id: String(v[0] ?? ''),
    ref: String(v[1] ?? ''),
    eventId: String(v[2] ?? ''),
    date: String(v[3] ?? ''),
    amount: String(v[4] ?? ''),
    kind: String(v[5] ?? ''),
    method: String(v[6] ?? ''),
    voids: String(v[7] ?? ''),
    by: String(v[9] ?? ''),
  }));
}

export async function bookingRows(cfg: BackendConfig): Promise<{ title: string; start: string; end: string; ref: string }[]> {
  const values = await owner.values(cfg.adminSheetId, 'הזמנות!A2:L200');
  return values.map((v) => ({ title: String(v[0] ?? ''), start: String(v[1] ?? ''), end: String(v[2] ?? ''), ref: String(v[10] ?? '') }));
}


/** An email the staging backend recorded instead of sending it (apps-script/src/Mail.js). */
export type CapturedMail = { to: string; subject: string; text: string; html: string; from: string; replyTo: string; at: string; seq: number; attachments?: { name: string; size: number }[] };

/**
 * The staging mailbox's messages containing `q` that also pass `match`, oldest first, once there are
 * at least `count`. Every email on staging is recorded there instead of sent. The backend records
 * before it answers, so the wait only covers the cache and the hold reminder's run.
 */
export async function mailbox(cfg: BackendConfig, q: string, match: (m: CapturedMail) => boolean = () => true, count = 1, timeoutMs = 60_000): Promise<CapturedMail[]> {
  return waitFor(`${count} recorded email(s) for ${q}`, async () => {
    const found = await mailboxNow(cfg, q, match);
    return found.length >= count ? found : null;
  }, timeoutMs);
}

/** The staging mailbox's messages for `q` and `match` now, without waiting. */
export async function mailboxNow(cfg: BackendConfig, q: string, match: (m: CapturedMail) => boolean = () => true): Promise<CapturedMail[]> {
  const res = await webApp(cfg).mailbox(q);
  if (res.ok === false) throw new Error(`testMailbox: ${res.error}`);
  return (res.mails as CapturedMail[]).filter(match);
}

/** Which recorded email is which. */
export const isOwnerNotice = (ref: string) => (m: CapturedMail) => m.subject.startsWith(`בקשת הזמנה ${ref}:`);
export const isSummary = (ref: string) => (m: CapturedMail) => m.subject === `פרטי ההזמנה שלכם בשורשים · מספר ${ref}`;
export const isHoldReminder = (ref: string) => (m: CapturedMail) => m.subject.includes('שמורים עבורך') && m.text.includes(ref);

/** A recorded owner notification, the console link inside it, and the request's event id from that link. */
export async function capturedOwnerNotification(cfg: BackendConfig, ref: string) {
  const [mail] = await mailbox(cfg, ref, isOwnerNotice(ref));
  const link = mail.text.match(/https:\/\/shorashimstay\.com\/admin\/\?request=[^\s]+/)?.[0];
  const id = link ? new URL(link).searchParams.get('request') ?? undefined : undefined;
  return { mail, link, id };
}

// ---- Calendar notifications (staging records what our code asked Calendar to send)

/** One Calendar write as staging recorded it: the sendUpdates our code asked for, and the attendees it wrote (null when it wrote none). */
export type CalendarWrite = { method: string; eventId: string; iCalUID: string; sendUpdates: string; attendees: string[] | null; at: string };

/** The recorded Calendar writes of one event (by id or iCalUID), oldest first, once there are at least `count`. */
export async function calendarWrites(cfg: BackendConfig, id: string, count = 1, timeoutMs = 60_000): Promise<CalendarWrite[]> {
  return waitFor(`${count} recorded Calendar write(s) for ${id}`, async () => {
    const res = await webApp(cfg).calendarWrites(id);
    if (res.ok === false) throw new Error(`testCalendarWrites: ${res.error}`);
    return res.writes.length >= count ? (res.writes as CalendarWrite[]) : null;
  }, timeoutMs);
}

// ---- Cleanup

/** Runs `fn` over `items`, at most `limit` at a time. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    })
  );
}

/**
 * Removes everything test runs created: staging events tagged `tag` (deleted with sendUpdates=none:
 * staging never invites anyone, apps-script/src/Mail.js), the references in the recent-decisions
 * list, the ביטולים lines, the history and payment rows, and the test events found in the guests'
 * calendars (Google may still add an event to a gmail.com attendee's calendar when told to send no
 * invitation). It reads no inbox: staging records its emails and invitations instead of sending them.
 * `keys` are refs and event ids a run recorded (.e2e-keys): they only widen the row prunes; Calendar
 * events are deleted only when they carry the tag. Called once per run, from the global setup (every
 * earlier run's leftovers, tag E2E-) and teardown (this run's tag).
 */
export async function cleanup(cfg: BackendConfig, tag = RUN_PREFIX, keys: string[] = []): Promise<string[]> {
  const log: string[] = [];
  const from = new Date(Date.now() - 400 * 86400000).toISOString();
  const refs = new Set<string>();
  const ids = new Set<string>(keys);
  const found: { key: 'requests' | 'bookings' | 'channels'; ev: CalendarEvent }[] = [];
  for (const key of ['requests', 'bookings', 'channels'] as const) {
    for (const ev of await owner.events(cfg.calendars[key], { q: tag, timeMin: from })) {
      // The number is a property since P1 (shared on requests, private on bookings), else in the request.
      const p = { ...(ev.extendedProperties?.private ?? {}), ...(ev.extendedProperties?.shared ?? {}) };
      const ref = p.ref || (p.request ? JSON.parse(p.request).ref : '');
      if (ref) refs.add(ref);
      if (ev.iCalUID) ids.add(ev.iCalUID);
      if (p.fromRequestId) ids.add(p.fromRequestId);
      found.push({ key, ev });
    }
  }
  // Four deletes at a time; Calendar's rate-limit answers are retried with backoff (google.ts).
  await pool(found, 4, async ({ key, ev }) => {
    try {
      await owner.deleteEvent(cfg.calendars[key], ev.id, 'none');
      log.push(`deleted ${key} event "${ev.summary}"`);
    } catch (err) {
      log.push(`LEFT OVER: ${key} event "${ev.summary}" (${String(err).slice(0, 120)})`);
    }
  });
  // Numbers recorded by the run (keys that are refs) count for the decisions list too.
  for (const k of keys) if (/^(SH-[A-Z0-9]+|\d{4,})$/.test(k)) refs.add(k);
  const api = webApp(cfg);
  const all = [...refs, ...ids];
  // The payments ledger (P6) and the change history (P4), by the same keys, and by the tag through the
  // decisions list and the cancellation lines: so before those two are pruned.
  const [payments, history] = await Promise.all([api.prunePayments(all, tag), api.pruneHistory(all, tag)]);
  if (payments.ok === false) log.push(`LEFT OVER: payment rows (the backend answered ${payments.error})`);
  else if (payments.removed) log.push(`removed ${payments.removed} payment row(s)`);
  if (history.ok === false) log.push(`LEFT OVER: history rows (the backend answered ${history.error})`);
  else if (history.removed || history.dropped) log.push(`removed ${history.removed + history.dropped} history row(s)`);
  // Cancelled test bookings have no event left; their only trace is a ביטולים line.
  const [pruned, cancelled] = await Promise.all([refs.size ? api.pruneDecisions([...refs]) : Promise.resolve(null), api.pruneCancellations(tag)]);
  if (pruned) log.push(`pruned ${pruned.removed} decision(s)`);
  if (cancelled.ok === false) log.push(`LEFT OVER: ביטולים lines (the backend answered ${cancelled.error})`);
  else if (cancelled.removed) log.push(`removed ${cancelled.removed} cancellation line(s)`);
  // Google may add a test event to a gmail.com attendee's own calendar even with sendUpdates=none.
  for (const [label, guest, conf] of [['guestA', guestA, e2e.guestA], ['guestB', guestB, e2e.guestB]] as const) {
    if (!guest || !conf.calendar) continue;
    await pool(await guest.events('primary', { q: tag, timeMin: from }), 4, async (ev) => {
      // deleteEvent takes 404 and 410 (already gone) as done.
      try {
        await guest.deleteEvent('primary', ev.id);
        log.push(`deleted ${label} calendar copy "${ev.summary}"`);
      } catch (err) {
        log.push(`LEFT OVER: ${label} calendar copy "${ev.summary}" (${String(err).slice(0, 120)})`);
      }
    });
  }
  return log;
}

export { GVIZ_POLL, settle, SHEETS_POLL, waitFor };
