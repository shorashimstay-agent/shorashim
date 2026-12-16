// The event log (apps-script/src/EventLog.js) against the staging backend and its Firestore project
// (shorashim-log-staging). Scenario IDs match tests/e2e/PLAN.md §4 (L).
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { addDays, randomPhone, requestEvents, waitFor, webApp } from './lib/backend';
import { e2e, runTag, staging as cfg } from './lib/env';
import { logEvents, logEventsSince } from './lib/firestore';
import { FLUSH_PAUSE_FILE, TIMINGS_DIR } from './lib/runfiles';
import { openBooking, recaptchaToken } from './lib/site';
import { fileBase } from './lib/slots';

const api = webApp(cfg);
// Nights from this file's window (tests/e2e/lib/windows.js): a base 60–90 days after the run date,
// fixed per run, clear of console.spec.ts and booking.spec.ts by at least a night.
const base = fileBase('eventlog.spec.ts');

test.beforeAll(async () => {
  expect(cfg.firestore, 'booking-config.staging.json needs its firestore key').toBeTruthy();
  // scripts/e2e.sh's background flusher leaves the event log alone while this file breaks, fills and
  // flushes it.
  fs.mkdirSync(TIMINGS_DIR, { recursive: true });
  fs.writeFileSync(FLUSH_PAUSE_FILE, 'eventlog.spec.ts\n');
  // A run that crashed mid-way may have left the key "broken" (the global setup repairs it too).
  await api.eventLog('repair');
});

// The fill events and this run's data are removed by the global teardown (global.teardown.ts), which
// also removes the pause file if this never ran.
test.afterAll(async () => {
  fs.rmSync(FLUSH_PAUSE_FILE, { force: true });
});

test('L1: a request and its approval are logged by ref, with none of the guest’s details', async ({ page }) => {
  const name = `${runTag} יומן אירועים`;
  const phone = randomPhone();
  const notes = `${runTag} הערה פרטית`;
  // Guest B's alias, so approving sends a real invitation; cleanup removes it.
  const email = e2e.guestB.email;
  const [checkIn, checkOut] = [base, addDays(base, 2)];
  await openBooking(page);
  const created = await api.post({
    action: 'request',
    requestId: `e2e-log-${runTag}`.replace(/[^\w-]/g, ''),
    recaptchaToken: await recaptchaToken(page, cfg.recaptchaSiteKey),
    stayType: 'couple',
    checkIn,
    checkOut,
    adults: 2,
    name,
    phone,
    email,
    notes,
  });
  expect(created).toMatchObject({ ok: true });
  const [request] = await waitFor('the request event', async () => {
    const list = await requestEvents(cfg, name);
    return list.length ? list : null;
  }, 60_000, 3_000);
  expect(await api.decide('approve', request.iCalUID)).toMatchObject({ ok: true, result: 'approved' });

  const flushed = await api.eventLog('flush');
  expect(flushed.flush.ok, JSON.stringify(flushed)).toBe(true);
  const events = await waitFor('both events in Firestore', async () => {
    const list = await logEvents(cfg, 'ref', created.ref);
    return list.length >= 2 ? list : null;
  }, 60_000, 5_000);
  const byType = Object.fromEntries(events.map((e) => [e.fields.type, e.fields]));
  expect(byType['request.created']).toMatchObject({ actor: 'guest', class: 'business', start: checkIn, end: checkOut, nights: 2, stayType: 'couple', adults: 2 });
  expect(byType['request.approved']).toMatchObject({ actor: 'email', class: 'business', id: request.iCalUID, start: checkIn, end: checkOut, invited: true });
  expect(byType['request.created'].commit).toMatch(/^[0-9a-f]{7,}/);
  // Kept three years: business events.
  const days = (Date.parse(byType['request.created'].expireAt) - Date.parse(byType['request.created'].ts)) / 86400000;
  expect(days).toBe(3 * 365);

  const stored = JSON.stringify(events);
  for (const secret of [name, phone, phone.slice(1), notes, email, email.split('@')[0], 'wa.me']) expect(stored).not.toContain(secret);
});

test('L2: when Firestore is unreachable the buffer stops at its ceiling, bookings still work, and it drains afterwards', async () => {
  const since = new Date(Date.now() - 60_000).toISOString();
  await api.eventLog('break');
  // Repaired whatever happens: a failure here must not leave the event log unreachable for the rest.
  try {
    const filled = await api.eventLog('fill', 120);
    // A timer run may flush at the same moment, so the exact numbers can vary; the ceiling cannot.
    expect(filled.status.buffered).toBeLessThanOrEqual(100);
    const dropped = (s: any) => (s.noise['log.dropped'] ?? 0) + (s.pendingCounts['log.dropped'] ?? 0);
    expect(dropped(filled.status)).toBeGreaterThan(0);

    const failed = await api.eventLog('flush');
    expect(failed.flush.ok).toBe(false);
    expect(failed.status.bufferedTypes['test.fill']).toBeGreaterThan(0);
    expect(failed.status.buffered).toBeLessThanOrEqual(100);
    expect(failed.status.backoffUntil).not.toBe('');

    // The booking system does not notice: a closing is made and reopened as usual.
    const start = addDays(base, 10);
    const closed = await api.console('block', { args: { kind: 'block', start, end: addDays(start, 1), reason: 'אחר', note: `${runTag} יומן מלא` } });
    expect(closed).toMatchObject({ ok: true, result: 'blocked' });
    const unblocked = await api.console('unblock', { id: closed.id });
    expect(unblocked, JSON.stringify(unblocked)).toMatchObject({ ok: true, result: 'reopened' });
    // Test events stop at 80, so these owner actions still found room in the buffer.
    expect((await api.eventLog('status')).status.bufferedTypes['console.block']).toBeGreaterThan(0);

    await api.eventLog('repair');
    const drained = await api.eventLog('flush');
    expect(drained.flush.ok, JSON.stringify(drained)).toBe(true);
    // A timer run may have sent them first, so check Firestore rather than this flush's own count.
    expect((await logEventsSince(cfg, since)).filter((e) => e.fields.type === 'test.fill').length).toBeGreaterThan(0);
    // Rebuilds queued by the closing may log while it runs; what matters is that the fill is gone.
    expect(drained.status.bufferedTypes['test.fill'] ?? 0).toBe(0);
    expect(drained.status.backoffUntil).toBe('');

    // What was dropped while full is on record, as one counts event.
    const recent = await logEventsSince(cfg, since);
    expect(recent.some((e) => e.fields.type === 'log.counts' && (e.fields.counts?.['log.dropped'] ?? 0) > 0)).toBe(true);
    // Both closings are logged by their event ID: the one made during the outage waited in the buffer.
    const reopened = await api.console('block', { args: { kind: 'block', start, end: addDays(start, 1), reason: 'אחר', note: `${runTag} יומן ריק` } });
    expect(reopened).toMatchObject({ ok: true });
    expect(await api.console('unblock', { id: reopened.id })).toMatchObject({ ok: true });
    await api.eventLog('flush');
    const logged = await logEvents(cfg, 'id', reopened.id);
    expect(logged.map((e) => e.fields.type).sort()).toEqual(['console.block', 'console.unblock']);
    expect((await logEvents(cfg, 'id', closed.id)).map((e) => e.fields.type).sort()).toEqual(['console.block', 'console.unblock']);
  } finally {
    await api.eventLog('repair');
  }
});
