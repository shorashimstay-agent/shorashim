// Booking regression suite against the staging backend. Scenario IDs match tests/e2e/PLAN.md.
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  addDays,
  bookingEvents,
  bookingRows,
  cancellationRows,
  guestA,
  guestB,
  heDate,
  israelToday,
  nights,
  owner,
  calendarWrites,
  capturedOwnerNotification,
  isHoldReminder,
  isSummary,
  mailbox,
  mailboxNow,
  GVIZ_POLL,
  paymentRows,
  randomPhone,
  refreshMirrors,
  requestEvents,
  requestRows,
  SHEETS_POLL,
  snapshot,
  timingOf,
  waitFor,
  webApp,
} from './lib/backend';
import { e2e, pricesCsvUrl, runDate, runId, runTag, staging as cfg } from './lib/env';
import { parseCsv } from '../../src/lib/csv';
import { buildPriceList, checkPriceList, estimatePrice, fridayRules, quoteStay } from '../../shared/rules.js';
import { bookingScenarioDates, regularBrideDate, regularBrideDays } from './lib/brideDates.js';
import { decisionFrame, isSelectable, openDecision, isShownBooked, openBooking, pickInBar, recaptchaToken, submitBooking } from './lib/site';
import { fileBase } from './lib/slots';

const api = webApp(cfg);

// Every scenario gets its own nights, 5 days apart, from this file's window: a day 245–259 days after
// the run date, fixed per run (tests/e2e/lib/windows.js). After slot 13, G14, G18 and G19 have regions
// of their own that leave room to move off Fridays and holiday eves, and C1, M and H come last
// (bookingScenarioDates); the last night is base+105, inside the 365-day booking window (day 364). Regular bride packages can't be booked for a
// Friday or holiday eve: their dates go through tests/e2e/lib/brideDates.js.
const base = fileBase('booking.spec.ts');
const LAST_SLOT = 13;
const slot = (i: number) => {
  if (i > LAST_SLOT) throw new Error(`slot ${i} is past LAST_SLOT; raise it only if it stays within the booking window`);
  return addDays(base, i * 5);
};
if (addDays(base, 106) > addDays(runDate, 365)) throw new Error('the scenario nights run past the booking window');

const guestName = (who: string) => `${runTag} ${who}`;

/** G14's, G18's and G19's dates, and the last scenarios' first night (tests/e2e/lib/brideDates.js). */
const scenario = () => bookingScenarioDates(base);
/** C1, M and H: five nights after G19's region. */
const late = () => scenario().late;

// The site under test is built with the suite's test prices (playwright.config.ts); the suite pins the
// staging web app to the same prices so both agree (testSetPrices_).
const pricesFile = JSON.parse(fs.readFileSync('tests/e2e/fixtures/prices.json', 'utf8'));

async function blocked(date: string[]): Promise<boolean> {
  const a = await api.availability();
  return date.every((d) => a.blocked.includes(d));
}

async function free(date: string[]): Promise<boolean> {
  const a = await api.availability();
  return date.every((d) => !a.blocked.includes(d));
}

/**
 * Waits until the public snapshot (what the site reads first) agrees about `dates`. After a request or
 * a decision the caller forces the rebuild first (refreshMirrors); this poll then covers only gviz's
 * cache of the published CSV.
 */
function snapshotShows(dates: string[], shouldBlock: boolean) {
  return waitFor(`snapshot ${shouldBlock ? 'blocks' : 'frees'} ${dates.join(',')}`, async () => {
    const s = await snapshot(cfg);
    return dates.every((d) => s.blocked.includes(d) === shouldBlock);
  }, 240_000, GVIZ_POLL);
}

async function postRequest(page: Page, fields: Record<string, unknown>) {
  const token = await recaptchaToken(page, cfg.recaptchaSiteKey);
  return api.post({ action: 'request', requestId: `e2e-${runTag}-${Math.random().toString(36).slice(2, 10)}`, recaptchaToken: token, ...fields });
}

async function onlyRequestEvent(name: string) {
  const events = await waitFor(`request event for ${name}`, async () => {
    const list = await requestEvents(cfg, name);
    return list.length ? list : null;
  }, 60_000);
  expect(events).toHaveLength(1);
  return events[0];
}

// The pin is this file's: idempotent, so a worker restarted after a failure pins again. Earlier runs'
// leftovers are swept by the global setup and this run's data by the global teardown
// (tests/e2e/global.setup.ts, global.teardown.ts), once per run.
test.beforeAll(async () => {
  expect(await api.setPrices(pricesFile)).toMatchObject({ ok: true, version: pricesFile.version });
});

// Unpinned again, so console.spec.ts's price checks (O10, O16) read the real published list.
test.afterAll(async () => {
  await api.setPrices(null);
});

test('P: preflight — accounts, staging backend and triggers', async () => {
  expect(await owner.whoami()).toBe(cfg.ownerEmail);
  if (guestA) expect(await guestA.whoami()).toBe(e2e.guestA.email);
  // Guest B may be a +alias of another mailbox; the token belongs to the base address.
  if (guestB) expect(await guestB.whoami()).toBe(e2e.guestB.email.replace(/\+[^@]*@/, '@'));
  expect(cfg.testHooks, 'the suite must only run against a staging config').toBe(true);
  expect((await api.ping()).service).toBe('shorashim-booking');
  const diag = await api.diag();
  expect(diag.error).toBeUndefined();
  expect(diag.triggers).toEqual(expect.arrayContaining(['onSheetEdit:ON_EDIT', 'onSnapshotTimer:CLOCK']));
  // MailApp is authorised for the script: the quota can only be read when it is (R3's check, made
  // here once: diag holds the script lock and rebuilds both mirrors).
  expect(typeof diag.mailQuota, 'MailApp authorised').toBe('number');
  expect(diag.mailQuota).toBeGreaterThanOrEqual(0);
  expect(diag.testHooks).toBe(true);
  console.log(`[P2] staging triggers: ${diag.triggers.join(', ')}; timings: availability ${diag.availabilityMs}ms, snapshot ${diag.snapshotWriteMs}ms, admin sheet ${diag.adminSheetSyncMs}ms`);
});

test('A + G1: a manual block shows in the web app, the snapshot and the date picker; overlapping requests are refused', async ({ page }) => {
  const [start, end] = [slot(0), addDays(slot(0), 2)];
  const blockNights = nights(start, end);
  await test.step('A1/A3: owner adds a manual block to הזמנות', async () => {
    await owner.insertEvent(cfg.calendars.bookings, { summary: `${runTag} חסימה ידנית`, start: { date: start }, end: { date: end } });
    await waitFor('web app blocks the manual block', () => blocked(blockNights), 180_000);
    await snapshotShows(blockNights, true);
  });
  await test.step('A2: the snapshot is fresh, with the busy time (cleaning included) and the occupied time', async () => {
    const s = await snapshot(cfg);
    expect(Date.now() - Date.parse(s.generatedAt)).toBeLessThan(15 * 60_000);
    // The closing: its nights from 15:00 to 11:00 as occupied, with 3 hours of cleaning as busy.
    expect(s.occupied).toContain(`${start}T15:00/${end}T11:00`);
    expect(s.busy).toContain(`${start}T15:00/${end}T14:00`);
    const live = await api.availability();
    expect(live.occupied).toContainEqual({ start: `${start}T15:00`, end: `${end}T11:00` });
  });
  await test.step('A1: the date picker shows those nights as taken and refuses them', async () => {
    await openBooking(page);
    for (const d of blockNights) {
      expect(await isShownBooked(page, d)).toBe(true);
      expect(await isSelectable(page, d)).toBe(false);
    }
    expect(await isShownBooked(page, addDays(end, 1))).toBe(false);
  });
  await test.step('G1: a request over the blocked nights returns unavailable', async () => {
    const res = await postRequest(page, { stayType: 'couple', checkIn: addDays(start, 1), checkOut: addDays(end, 1), adults: 2, name: guestName('חפיפה'), phone: randomPhone() });
    expect(res).toMatchObject({ ok: false, error: 'unavailable' });
    expect(res.nights).toEqual([addDays(start, 1)]);
  });
});

test('R + E: guest books on the site, owner is emailed and approves from the email', async ({ page }) => {
  // The staging backend records its emails and Calendar notifications instead of sending them
  // (apps-script/src/Mail.js): the suite checks what our code sends, never Google's delivery.
  const name = guestName('אורחת א אישור');
  const [checkIn, checkOut] = [slot(1), addDays(slot(1), 2)];
  const stay = nights(checkIn, checkOut);
  let ref = '';
  let link = '';
  let id = '';

  await test.step('R1: submit the booking form', async () => {
    await openBooking(page);
    ref = await submitBooking(page, { stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone(), email: e2e.guestA.email, notes: `${runTag} בדיקת אישור במייל` });
  });
  await test.step('R2: one pending ⏳ event in בקשות', async () => {
    const ev = await onlyRequestEvent(name);
    expect(ev.summary).toBe(`⏳ ${name} · אירוח זוגי בוטיק`);
    expect(ev.start.date).toBe(checkIn);
    expect(ev.end.date).toBe(checkOut);
    const props = ev.extendedProperties!.shared!;
    expect(props.status).toBe('pending');
    expect(JSON.parse(props.request)).toMatchObject({ ref, name, stayType: 'couple', checkIn, checkOut, adults: 2, email: e2e.guestA.email });
  });
  await test.step('R3: owner email with the details and a link to the request in the console', async () => {
    // That MailApp is authorised (diag's mailQuota) and the test hooks are on is checked once, in P.
    const n = await capturedOwnerNotification(cfg, ref);
    expect(n.mail.to).toBe(cfg.notifyEmail ?? cfg.ownerEmail);
    expect(n.mail.subject).toBe(`בקשת הזמנה ${ref}: ${heDate(checkIn)}–${heDate(checkOut)} · ${name}`);
    for (const line of [`שם: ${name}`, `הגעה: ${heDate(checkIn)}`, `עזיבה: ${heDate(checkOut)}`, `אימייל: ${e2e.guestA.email}`, `מספר בקשה: ${ref}`]) expect(n.mail.text).toContain(line);
    expect(n.link).toBeTruthy();
    id = n.id!;
    expect(id).toBe((await onlyRequestEvent(name)).iCalUID);
    expect(n.link).toBe(`https://shorashimstay.com/admin/?request=${encodeURIComponent(id)}&ref=${ref}`);
    // The console itself is covered in console.spec.ts (O9); the steps below decide on the signed
    // decision page, which owner emails sent before the console link still open.
    link = api.decideUrl(id);
  });
  await test.step('R4: the nights are held in the web app, the snapshot and the picker', async () => {
    expect(await blocked(stay)).toBe(true);
    // The rebuild the request queued, forced now (E5 waits for the trigger itself, unaided).
    await refreshMirrors(cfg);
    await snapshotShows(stay, true);
    await openBooking(page);
    for (const d of stay) expect(await isShownBooked(page, d)).toBe(true);
  });
  await test.step('R5: the admin sheet lists the pending request', async () => {
    const row = await waitFor('admin sheet row', async () => (await requestRows(cfg)).find((r) => r.ref === ref), 180_000, SHEETS_POLL);
    expect(row.status).toBe('ממתינה – התאריכים שמורים');
    expect(row.name).toBe(name);
    expect(row.confirm).toBe(false);
  });
  await test.step('R6: the guest has had no email yet', async () => {
    expect(await mailboxNow(cfg, ref, (m) => m.to.includes(e2e.guestA.email))).toHaveLength(0);
  });

  await test.step('E1/E2: owner opens the signed decision page and approves', async () => {
    const frame = await openDecision(page, link, `בקשת הזמנה ${ref}`);
    await expect(frame.getByText(`שם: ${name}`)).toBeVisible();
    await frame.locator('#approve').click();
    await expect(frame.getByText('ההזמנה אושרה ונוספה ליומן ההזמנות.')).toBeVisible({ timeout: 90_000 });
    await expect(frame.getByText('קיבל/ה זימון ליומן במייל')).toBeVisible();
  });
  await test.step('E3: the request moved from בקשות to הזמנות with the guest invited', async () => {
    expect(await requestEvents(cfg, name)).toHaveLength(0);
    const [booking] = await bookingEvents(cfg, name);
    expect(booking.summary).toBe(`שורשים · ${name}`);
    expect(booking.start.date).toBe(checkIn);
    expect(booking.end.date).toBe(checkOut);
    expect(booking.extendedProperties?.shared?.source).toBe('website');
    expect(booking.attendees?.map((a) => a.email)).toEqual([e2e.guestA.email]);
    expect(booking.description).toContain(`מספר הזמנה: ${ref}`);
    expect(booking.description).not.toContain('טלפון:');
  });
  await test.step('E4: guest A, and only guest A, is invited to the stay by Calendar', async () => {
    // What our code asked Calendar to send (staging records it and tells Calendar 'none').
    const [booking] = await bookingEvents(cfg, name);
    const writes = await calendarWrites(cfg, booking.id);
    expect([writes[0].method, writes[0].sendUpdates, writes[0].attendees]).toEqual(['post', 'all', [e2e.guestA.email]]);
    expect(writes.filter((w) => w.sendUpdates !== 'none'), 'no other notice').toHaveLength(1);
  });
  await test.step('E5: the admin sheet shows it approved and lists the booking', async () => {
    // The suite's one check that the queued trigger rebuilds the sheet unaided: no forced refresh here.
    await waitFor('approved row', async () => (await requestRows(cfg)).find((r) => r.ref === ref && r.status === 'אושרה ✓'), 240_000, SHEETS_POLL);
    await waitFor('booking row', async () => (await bookingRows(cfg)).find((r) => r.ref === ref), 60_000, SHEETS_POLL);
  });
  await test.step('E6: the nights stay blocked', async () => {
    expect(await blocked(stay)).toBe(true);
  });
  await test.step('E7: the link now says handled; repeat approve is idempotent, decline is refused', async () => {
    await openDecision(page, link, 'הבקשה כבר טופלה');
    expect(await api.decide('approve', id)).toMatchObject({ ok: true, result: 'approved' });
    expect(await api.decide('decline', id)).toMatchObject({ ok: false, error: 'not_found' });
  });
  await test.step('E8: guest A is sent the booking summary: Hebrew, right to left, the number and the hours, no price', async () => {
    const [mail] = await mailbox(cfg, ref, isSummary(ref));
    expect(mail.to).toBe(e2e.guestA.email);
    expect(mail.from).toBe('שורשים');
    expect(mail.text).toContain(`שלום ${name},`);
    expect(mail.text).toContain(`מספר הזמנה: ${ref}`);
    expect(mail.text).toContain('מ-15:00');
    expect(mail.text).toContain('051-500-6613');
    expect(mail.text, 'no price in guest messages').not.toMatch(/₪|מחיר/);
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.html).toContain(`>${ref}<`);
  });
});

test('C1: a request from an ad keeps its campaign tag apart, shows it to the owner, and the booking keeps guest data private', async ({ page }) => {
  const name = guestName('קמפיין');
  const [checkIn, checkOut] = [late(), addDays(late(), 1)];
  await openBooking(page);
  const campaign = { source: 'meta', medium: 'paid', campaign: 'כלות אוקטובר', content: 'וידאו' };
  const res = await api.post({ action: 'request', requestId: `e2e-utm-${runTag}`, recaptchaToken: await recaptchaToken(page, cfg.recaptchaSiteKey), stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone(), campaign });
  expect(res).toMatchObject({ ok: true });
  const [ev] = await waitFor('the request event', async () => {
    const found = await requestEvents(cfg, name);
    return found.length ? found : null;
  });
  const shared = ev.extendedProperties?.shared ?? {};
  expect(JSON.parse(shared.campaign), 'the tag is its own property').toEqual(campaign);
  expect(JSON.parse(shared.request).campaign, 'and never inside the request').toBeUndefined();
  // Recorded by the staging backend instead of sent (apps-script/src/Mail.js).
  const { mail } = await capturedOwnerNotification(cfg, res.ref);
  expect(mail.text, 'the owner sees where the request came from').toContain('מקור: meta / כלות אוקטובר / וידאו');
  expect(await api.decide('approve', ev.iCalUID)).toMatchObject({ ok: true, result: 'approved' });
  const [booking] = await waitFor('the booking event', async () => {
    const found = await bookingEvents(cfg, name);
    return found.length ? found : null;
  });
  const bShared = booking.extendedProperties?.shared ?? {};
  const bPrivate = booking.extendedProperties?.private ?? {};
  expect(bShared.request, 'guest data is not in the properties attendees can see').toBeUndefined();
  expect(JSON.parse(bPrivate.request).name).toBe(name);
  expect(JSON.parse(bPrivate.campaign)).toEqual(campaign);
});

test('D: owner declines from the email; the nights open again and the guest gets nothing', async ({ page }) => {
  const name = guestName('אורח ב דחייה');
  const [checkIn, checkOut] = [slot(2), addDays(slot(2), 1)];
  await openBooking(page);
  const ref = await submitBooking(page, { stayType: 'couple', checkIn, checkOut, adults: 1, name, phone: randomPhone(), email: e2e.guestB.email });
  // The owner's notification, recorded by the staging backend instead of sent; the decision page is
  // opened for the request its link names.
  const { id, mail } = await capturedOwnerNotification(cfg, ref);
  expect(mail.to).toBe(cfg.notifyEmail ?? cfg.ownerEmail);
  expect(mail.subject).toContain(ref);
  expect(id).toBe((await onlyRequestEvent(name)).iCalUID);
  expect(await blocked([checkIn])).toBe(true);

  await test.step('D1: decline on the decision page and confirm the dialog', async () => {
    const frame = await openDecision(page, api.decideUrl(id!), `בקשת הזמנה ${ref}`);
    page.once('dialog', (d) => d.accept());
    await frame.locator('#decline').click();
    await expect(frame.getByText('הבקשה נדחתה והתאריכים נפתחו שוב.')).toBeVisible({ timeout: 90_000 });
  });
  await test.step('D2: no event left, no booking, nights free, no guest email', async () => {
    expect(await requestEvents(cfg, name)).toHaveLength(0);
    expect(await bookingEvents(cfg, name)).toHaveLength(0);
    await waitFor('nights freed in the web app', () => free([checkIn]), 150_000);
    // The rebuild the decline queued, forced now; it rewrites the admin sheet too (D3).
    await refreshMirrors(cfg);
    await snapshotShows([checkIn], false);
    // No email recorded for him in the staging mailbox.
    expect(await mailboxNow(cfg, ref, (m) => m.to.includes(e2e.guestB.email))).toHaveLength(0);
  });
  await test.step('D3: the admin sheet shows it declined', async () => {
    // Rebuilt by D2's forced refresh; the poll covers the Sheets API's read-after-write lag.
    await waitFor('declined row', async () => (await requestRows(cfg)).find((r) => r.ref === ref && r.status === 'נדחתה ✗'), 240_000, SHEETS_POLL);
  });
});

test('H: the guest is emailed a hold reminder with the call number, once', async ({ page }) => {
  const name = guestName('אורחת תזכורת');
  // Night 3 of the last nights (late()), whose own scenario (C1) uses only its first night.
  const [checkIn, checkOut] = [addDays(late(), 3), addDays(late(), 4)];
  await openBooking(page);
  const ref = await submitBooking(page, { stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone(), email: e2e.guestA.email });
  await test.step('H1: the reminder is due now and goes out', async () => {
    const fired = await waitFor('reminder scheduled', async () => {
      const res = (await api.fireHoldReminder(ref)) as { ok: boolean };
      return res.ok && res;
    }, 120_000, 5_000);
    expect(fired.ok).toBe(true);
  });
  await test.step('H2: the guest is sent it, in Hebrew, with the number and the request, once', async () => {
    // Recorded by the staging backend instead of sent (apps-script/src/Mail.js).
    const mails = await mailbox(cfg, ref, isHoldReminder(ref), 1, 180_000);
    expect(mails).toHaveLength(1);
    // Once: the reminder, fired again, finds its email marked sent and sends nothing more. The first
    // send was recorded before its hook answered (Reminders.js), so this is a definite check.
    const event = await waitFor('request event', async () => (await requestEvents(cfg, ref, { exact: false }))[0], 60_000);
    const again = await api.fireHoldReminder(ref);
    expect(again.ok).toBe(true);
    expect(again.state?.[event.iCalUID]?.email, 'the reminder is marked sent').toBe('sent');
    expect(await mailboxNow(cfg, ref, isHoldReminder(ref))).toHaveLength(1);
    expect(mails[0].to).toBe(e2e.guestA.email);
    expect(mails[0].subject).toContain('התאריכים שמורים עבורך עד');
    expect(mails[0].text).toContain('051-500-6613');
    expect(mails[0].text).toContain('שמירת התאריכים תבוטל');
    expect(mails[0].html).toContain('dir="rtl"');
  });
  await test.step('H3: the request is declined, so no later scenario finds it', async () => {
    // Left pending, its description ("הערכת מחיר") matched G9's calendar search for "מחיר".
    const event = await waitFor('request event', async () => (await requestEvents(cfg, ref, { exact: false }))[0], 60_000);
    expect(await api.decide('decline', event.iCalUID)).toMatchObject({ ok: true });
  });
});

/**
 * Forces the rebuild the request queued, reads the request's pending row, then makes the owner's edit
 * and fires the real onSheetEdit for that row, naming the request it read there (expectId). Each
 * attempt has its own requestId, so a retry of a call whose answer was lost gets that call's answer
 * instead of running the handler again on a cell it already unticked.
 * A mirror rebuild landing between the read and the handler may rewrite the rows: the box is then
 * unticked (not_ticked), or the row holds another request and the handler undoes the edit (mismatch).
 * Then this reads again first: no pending row and no request event left means the decision was made
 * (as the owner would see it), otherwise it ticks again, for up to 60 seconds.
 */
/** No error, or only the toast an older hook (before testHook) could not show from the web app. */
const TOAST_ONLY = /^$|Cannot call SpreadsheetApp\.showNotification/;

async function decideInSheet(ref: string, choice: 'אישור' | 'דחייה' | '') {
  await refreshMirrors(cfg);
  const until = Date.now() + 60_000;
  const pendingRow = async () => (await requestRows(cfg)).find((r) => r.ref === ref && r.status.startsWith('ממתינה'));
  const tag = choice === 'אישור' ? 'a' : choice === 'דחייה' ? 'd' : 'n';
  let row = await waitFor(`admin sheet row for ${ref}`, pendingRow, 180_000, SHEETS_POLL);
  for (let attempt = 1; ; attempt++) {
    await owner.setValues(cfg.adminSheetId, `בקשות!N${row.row}:O${row.row}`, [[choice, true]]);
    const fired = await api.fireSheetEdit(row.row, row.id, `e2e-sheet-${runId}-${ref}-${tag}${attempt}`);
    // The handler's own error after it chose (a toast outside the Sheets UI): reported, not a failure.
    if (fired.error) console.log(`[S] onSheetEdit for ${ref} (${fired.branch}): ${fired.error}`);
    if (!['not_ticked', 'mismatch', 'no_id', 'error'].includes(fired.branch)) return { row, fired };
    const again = await pendingRow();
    if (!again && choice && (await requestEvents(cfg, ref, { exact: false })).length === 0) return { row, fired: { ...fired, branch: 'decided' } };
    if (Date.now() > until) return { row, fired };
    row = again ?? (await waitFor(`admin sheet row for ${ref}, again`, pendingRow, Math.max(1_000, until - Date.now()), SHEETS_POLL));
  }
}

test('S1: owner approves from the admin sheet', async ({ page }) => {
  const name = guestName('אורחת א גיליון');
  const [checkIn, checkOut] = [slot(3), addDays(slot(3), 3)];
  await openBooking(page);
  const ref = await submitBooking(page, { stayType: 'wedding_night', checkIn, checkOut, adults: 2, name, phone: randomPhone(), email: e2e.guestA.email });
  const { fired } = await decideInSheet(ref, 'אישור');
  expect(fired.ok).toBe(true);
  expect(fired.branch).toBe('decided');
  expect(fired.error ?? '', 'the handler raised nothing but, at most, the toast it cannot show from the web app').toMatch(TOAST_ONLY);

  expect(await requestEvents(cfg, name)).toHaveLength(0);
  const [booking] = await bookingEvents(cfg, name);
  expect(booking.start.date).toBe(checkIn);
  expect(booking.attendees?.map((a) => a.email)).toEqual([e2e.guestA.email]);
  // The checkbox path refreshes the sheet before returning.
  expect((await requestRows(cfg)).find((r) => r.ref === ref)?.status).toBe('אושרה ✓');
  expect((await bookingRows(cfg)).some((r) => r.ref === ref)).toBe(true);
  // Calendar was asked to invite guest A and no one else (staging records it, apps-script/src/Mail.js).
  const writes = await calendarWrites(cfg, booking.id);
  expect([writes[0].method, writes[0].sendUpdates, writes[0].attendees]).toEqual(['post', 'all', [e2e.guestA.email]]);
  expect(writes.filter((w) => w.sendUpdates !== 'none')).toHaveLength(1);
});

test('S3 + S2: ticking ביצוע without an action does nothing; then the owner declines from the sheet', async ({ page }) => {
  const name = guestName('אורח ב גיליון');
  const [checkIn, checkOut] = [slot(4), addDays(slot(4), 2)];
  await openBooking(page);
  const ref = await submitBooking(page, { stayType: 'couple', checkIn, checkOut, adults: 3, name, phone: randomPhone(), email: e2e.guestB.email });

  await test.step('S3: ביצוע with no פעולה is unticked and nothing changes', async () => {
    const { row, fired } = await decideInSheet(ref, '');
    expect(fired.branch, 'no action chosen: unticked, nothing decided').toBe('no_action');
    expect(fired.confirmTicked).toBe(false);
    expect(await requestEvents(cfg, name)).toHaveLength(1);
    expect((await requestRows(cfg)).find((r) => r.row === row.row)?.ref).toBe(ref);
  });
  await test.step('S2: דחייה + ביצוע declines it', async () => {
    const { fired } = await decideInSheet(ref, 'דחייה');
    expect(fired.branch).toBe('decided');
    expect(fired.error ?? '').toMatch(TOAST_ONLY);
    expect(await requestEvents(cfg, name)).toHaveLength(0);
    expect(await bookingEvents(cfg, name)).toHaveLength(0);
    expect((await requestRows(cfg)).find((r) => r.ref === ref)?.status).toBe('נדחתה ✗');
    await waitFor('nights freed', () => free(nights(checkIn, checkOut)), 150_000);
  });
});

test('G2: when the nights are taken meanwhile, the decision page blocks approval', async ({ page }) => {
  const name = guestName('התנגשות');
  const [checkIn, checkOut] = [slot(5), addDays(slot(5), 2)];
  await openBooking(page);
  const res = await postRequest(page, { stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone() });
  expect(res.ok).toBe(true);
  const ev = await onlyRequestEvent(name);
  await owner.insertEvent(cfg.calendars.bookings, { summary: `${runTag} חסימה על בקשה`, start: { date: addDays(checkIn, 1) }, end: { date: checkOut } });

  const request = JSON.parse(ev.extendedProperties!.shared!.request);
  const frame = await openDecision(page, api.decideUrl(ev.iCalUID), `בקשת הזמנה ${request.ref}`);
  await expect(frame.getByText(`הלילות האלה כבר תפוסים ביומן: ${heDate(addDays(checkIn, 1))}`)).toBeVisible({ timeout: 60_000 });
  await expect(frame.locator('#approve')).toBeDisabled();
  expect(await api.decide('approve', ev.iCalUID)).toMatchObject({ ok: false, error: 'unavailable', nights: [heDate(addDays(checkIn, 1))] });
  expect(await api.decide('decline', ev.iCalUID)).toMatchObject({ ok: true, result: 'declined' });
});

test('G3: tampered signatures are refused', async ({ page }) => {
  await openDecision(page, api.decideUrl('someone-else@google.com', 'forged'), 'הקישור אינו תקין');
  expect(await api.decide('approve', 'someone-else@google.com', 'forged')).toMatchObject({ ok: false, error: 'forbidden' });
  const t = String(Date.now());
  expect(await api.post({ action: 'testFireSheetEdit', row: 2, t, sig: 'forged' })).toMatchObject({ ok: false, error: 'bad_request' });
});

test('G4 + G5: invalid input is rejected field by field; the honeypot stores nothing', async () => {
  const bad = await api.post({ action: 'request', stayType: 'couple', checkIn: addDays(israelToday(), -3), checkOut: israelToday(), adults: 4, name: 'x', phone: '' });
  expect(bad).toMatchObject({ ok: false, error: 'invalid' });
  expect(Object.keys(bad.fields).sort()).toEqual(['adults', 'checkIn', 'name', 'phone']);

  const name = guestName('בוט');
  const trap = await api.post({ action: 'request', website: 'http://spam.example', stayType: 'couple', checkIn: slot(9), checkOut: addDays(slot(9), 1), adults: 1, name, phone: randomPhone() });
  expect(trap.ok).toBe(true);
  expect(trap.ref, 'a plausible number, never stored').toMatch(/^\d{4}$/);
  expect(await requestEvents(cfg, name)).toHaveLength(0);
});

test('G6: two simultaneous submissions with the same requestId create one request', async ({ page }) => {
  const name = guestName('כפול');
  const [checkIn, checkOut] = [slot(6), addDays(slot(6), 1)];
  await openBooking(page);
  const body = { action: 'request', requestId: `e2e-dup-${runTag}`, recaptchaToken: await recaptchaToken(page, cfg.recaptchaSiteKey), stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone() };
  const results = await Promise.all([api.post(body), api.post(body)]);
  const settled = await Promise.all(
    results.map((r) => (r.error === 'in_progress' ? waitFor('stored result', async () => {
      const again = await api.post(body);
      return again.error === 'in_progress' ? null : again;
    }, 90_000) : r))
  );
  expect(settled[0].ok).toBe(true);
  expect(settled[1].ref).toBe(settled[0].ref);
  const events = await requestEvents(cfg, name);
  expect(events).toHaveLength(1);
  expect(await api.decide('decline', events[0].iCalUID)).toMatchObject({ ok: true });
});

test('G7: a hold older than 24h stops blocking, is marked expired, and can still be approved', async () => {
  const name = guestName('פג תוקף');
  const [checkIn, checkOut] = [slot(7), addDays(slot(7), 2)];
  const req = { stayType: 'couple', checkIn, checkOut, start: checkIn, end: checkOut, nights: 2, adults: 2, name, phone: randomPhone(), email: '', notes: '', estimate: 1000, ref: `SH-${runTag.slice(-5)}` };
  const ev = await owner.insertEvent(cfg.calendars.requests, {
    summary: `⏳ ${name} · אירוח זוגי בוטיק`,
    start: { date: checkIn },
    end: { date: checkOut },
    extendedProperties: { shared: { request: JSON.stringify(req), createdAt: new Date(Date.now() - 25 * 3600_000).toISOString(), status: 'pending' } },
  });
  await waitFor('expired hold is not blocking', () => free(nights(checkIn, checkOut)), 180_000);
  await waitFor('hold marked expired', async () => (await requestEvents(cfg, name))[0]?.summary?.startsWith('⌛ פג תוקף'), 180_000);
  expect((await requestEvents(cfg, name))[0].extendedProperties?.shared?.status).toBe('expired');
  expect(await api.decide('approve', ev.iCalUID)).toMatchObject({ ok: true, result: 'approved', invited: false });
  expect(await bookingEvents(cfg, name)).toHaveLength(1);
});

test('G8: a bride-day request holds the night before and the wedding night, with its day participants', async ({ page }) => {
  const name = guestName('יום כלה');
  // Moved off a Friday or holiday eve (brideDates.js), it may reach slot 8's night 2, which U3 uses. Safe only because the file runs
  // in order (workers: 1, not fullyParallel): this scenario declines its request before U runs. Reordering or parallel runs would need regions of their own.
  const wedding = regularBrideDate(addDays(slot(8), 1));
  await openBooking(page);
  const ref = await submitBooking(page, { stayType: 'bride_day', checkIn: wedding, adults: 2, participants: 4, name, phone: randomPhone() });
  const ev = await onlyRequestEvent(name);
  expect([ev.start.date, ev.end.date]).toEqual([addDays(wedding, -1), addDays(wedding, 1)]);
  expect(JSON.parse(ev.extendedProperties!.shared!.request)).toMatchObject({ ref, stayType: 'bride_day', checkIn: wedding, participants: 4 });
  expect(await blocked([addDays(wedding, -1), wedding])).toBe(true);
  expect(await api.decide('decline', ev.iCalUID)).toMatchObject({ ok: true });
});

test('G11: the prep day + wedding night package is one night from 08:00 to 12:00, keeps the night before free of guests, at its own price, through approval and cancellation', async ({ page }) => {
  const name = guestName('התארגנות וליל כלולות');
  // The wedding and the day before (a prep day there is checked) are ordinary days.
  // Moved off a Friday or holiday eve (brideDates.js), it may reach slot 12's first nights (G12, G17) and slot 11's nights 3–4 (Q). Safe only because the file runs
  // in order (workers: 1, not fullyParallel): this scenario cancels its booking before G12, G17 and Q run. Reordering or parallel runs would need regions of their own.
  const wedding = addDays(regularBrideDays(slot(11), 2), 1);
  await openBooking(page);
  const ref = await submitBooking(page, { stayType: 'bride_day_wedding_night', checkIn: wedding, adults: 3, participants: 5, name, phone: randomPhone() });
  const ev = await onlyRequestEvent(name);
  // The event keeps the night before from guests and the wedding night; the guest stays one night.
  expect([ev.start.date, ev.end.date]).toEqual([addDays(wedding, -1), addDays(wedding, 1)]);
  expect(JSON.parse(ev.extendedProperties!.shared!.request)).toMatchObject({
    ref, stayType: 'bride_day_wedding_night', checkIn: wedding, checkOut: addDays(wedding, 1), nights: 1, adults: 3, participants: 5,
    estimate: pricesFile.base.bride_day_wedding_night,
  });
  expect(ev.description).toContain('עד 12:00 (למחרת החתונה, לילה אחד)');
  expect(ev.description).toContain('מ-08:00 (יום החתונה)');
  expect(ev.description).not.toContain('06:00');
  expect(ev.description).toContain('הלילה שלפני חסום ללינה (לא נספר כלילה)');
  // No couple can take the night before (its morning is the 08:00 start) or the wedding night.
  expect(await blocked([addDays(wedding, -1), wedding])).toBe(true);
  // The live check sees the hold at once, with no snapshot in between.
  expect(await api.check(addDays(wedding, -1), addDays(wedding, 1))).toMatchObject({ ok: true, free: false, conflicts: [addDays(wedding, -1), wedding] });
  expect(await api.check(addDays(wedding, -1), wedding, { stayType: 'couple', checkIn: addDays(wedding, -1), checkOut: wedding })).toMatchObject({ ok: true, free: false });
  // A prep day the day before still fits: it ends at 16:00, and no one sleeps there that night.
  expect(await api.check(addDays(wedding, -2), wedding, { stayType: 'bride_day', checkIn: addDays(wedding, -1) })).toMatchObject({ ok: true, free: true });
  // Approved, it is a booking over the same one night; cancelled from the console, it is free.
  expect(await api.decide('approve', ev.iCalUID)).toMatchObject({ ok: true, result: 'approved' });
  const booked = await waitFor('the approved booking', async () => (await bookingEvents(cfg, name))[0], 60_000, 3_000);
  expect([booked.start.date, booked.end.date]).toEqual([addDays(wedding, -1), addDays(wedding, 1)]);
  const listed = (await api.console('overview')).bookings.find((x: any) => x.id === booked.iCalUID);
  expect(listed).toMatchObject({ cancellable: true, nights: 1, held: [addDays(wedding, -1), wedding] });
  const cancelled = await api.console('cancelBooking', { id: booked.iCalUID, args: { requestId: `${runTag}-g11`.replace(/[^\w-]/g, ''), by: 'us', notify: false, reason: '' } });
  expect(cancelled, JSON.stringify(cancelled)).toMatchObject({ ok: true, result: 'cancelled', start: addDays(wedding, -1), nights: 1 });
  expect(await api.check(addDays(wedding, -1), addDays(wedding, 1))).toMatchObject({ ok: true, free: true, conflicts: [] });
});

test('G18: the combined package holds 15:00 the day before to 12:00 the day after, two nights at its own price; a prep day the day before still clashes with it', async ({ page }) => {
  const name = guestName('מסלול משולב');
  // Three ordinary days: a prep day two days before (checked), one the day before (booked), the wedding.
  const wedding = scenario().g18Wedding;
  await openBooking(page);
  const ref = await submitBooking(page, { stayType: 'bride_combined', checkIn: wedding, adults: 3, participants: 5, name, phone: randomPhone() });
  const ev = await onlyRequestEvent(name);
  expect([ev.start.date, ev.end.date]).toEqual([addDays(wedding, -1), addDays(wedding, 1)]);
  expect(JSON.parse(ev.extendedProperties!.shared!.request)).toMatchObject({
    ref, stayType: 'bride_combined', checkIn: wedding, checkOut: addDays(wedding, 1), nights: 2, adults: 3, participants: 5,
    estimate: pricesFile.base.bride_combined,
  });
  expect(ev.description).toContain('מ-15:00 (יום לפני החתונה)');
  expect(ev.description).toContain('עד 12:00 (למחרת החתונה, שני לילות)');
  expect(await blocked([addDays(wedding, -1), wedding])).toBe(true);
  // Against the stored package, by its footprint: a couple on the night before and a prep day the day
  // before clash; a prep day two days before and a couple from the day after (15:00, after the 12:00
  // departure and its cleaning) fit.
  expect(await api.check(addDays(wedding, -1), wedding, { stayType: 'couple', checkIn: addDays(wedding, -1), checkOut: wedding })).toMatchObject({ ok: true, free: false });
  expect(await api.check(addDays(wedding, -2), wedding, { stayType: 'bride_day', checkIn: addDays(wedding, -1) })).toMatchObject({ ok: true, free: false });
  expect(await api.check(addDays(wedding, -3), addDays(wedding, -1), { stayType: 'bride_day', checkIn: addDays(wedding, -2) })).toMatchObject({ ok: true, free: true });
  expect(await api.check(addDays(wedding, 1), addDays(wedding, 2), { stayType: 'couple', checkIn: addDays(wedding, 1), checkOut: addDays(wedding, 2) })).toMatchObject({ ok: true, free: true });
  expect(await api.decide('decline', ev.iCalUID)).toMatchObject({ ok: true });
  // The reverse order: a stored prep day the day before, then the combined package is taken.
  const prepName = guestName('התארגנות לפני משולב');
  expect(await postRequest(page, { stayType: 'bride_day', checkIn: addDays(wedding, -1), checkOut: '', adults: 2, participants: 3, name: prepName, phone: randomPhone() })).toMatchObject({ ok: true });
  expect(await api.check(addDays(wedding, -1), addDays(wedding, 1), { stayType: 'bride_combined', checkIn: wedding, checkOut: '' })).toMatchObject({ ok: true, free: false });
  const prep = await onlyRequestEvent(prepName);
  expect(await api.decide('decline', prep.iCalUID)).toMatchObject({ ok: true });
});

test('G14: consecutive prep days fit; no 15:00 arrival and no couple on a prep day; cancelling the first frees only its own time', async ({ page }) => {
  const prep = scenario().g14Prep;
  // Names that share no word with each other or the package names: the calendar search matches words.
  const first = guestName('ראשונה ברצף');
  const second = guestName('שנייה ברצף');
  await openBooking(page); // loads reCAPTCHA for the direct requests below
  expect(await postRequest(page, { stayType: 'bride_day', checkIn: prep, checkOut: '', adults: 2, participants: 3, name: first, phone: randomPhone() })).toMatchObject({ ok: true });
  // A couple on the prep day's evening clashes with its guests and the rest of its day; the server refuses it.
  const couple = await postRequest(page, { stayType: 'couple', checkIn: prep, checkOut: addDays(prep, 1), adults: 2, name: guestName('זוג אחרי יום כלה'), phone: randomPhone() });
  expect(couple).toMatchObject({ ok: false, error: 'unavailable', nights: [prep] });
  // The next bride's night before + prep day would arrive at 15:00, during the prep day: refused.
  expect(await api.check(prep, addDays(prep, 2), { stayType: 'bride_night_day', checkIn: addDays(prep, 1) })).toMatchObject({ ok: true, free: false });
  // A prep day the next morning fits: its hold starts at 16:00, when the first one ends.
  expect(await api.check(prep, addDays(prep, 2), { stayType: 'bride_day', checkIn: addDays(prep, 1) })).toMatchObject({ ok: true, free: true });
  expect(await postRequest(page, { stayType: 'bride_day', checkIn: addDays(prep, 1), checkOut: '', adults: 2, participants: 4, name: second, phone: randomPhone() })).toMatchObject({ ok: true });
  // Both pending: approving the first still finds no clash with the second.
  const a = await onlyRequestEvent(first);
  const b = await onlyRequestEvent(second);
  expect(await api.decide('approve', a.iCalUID)).toMatchObject({ ok: true, result: 'approved' });
  expect(await api.decide('approve', b.iCalUID)).toMatchObject({ ok: true, result: 'approved' });
  // Cancelling the first frees only its own time: a couple leaving on its morning fits again, but the
  // prep day's evening is still the second bride's hold.
  const booked = await waitFor('the approved prep day', async () => (await bookingEvents(cfg, first))[0], 60_000, 3_000);
  const cancelled = await api.console('cancelBooking', { id: booked.iCalUID, args: { requestId: `${runTag}-g14`.replace(/[^\w-]/g, ''), by: 'us', notify: false, reason: '' } });
  expect(cancelled, JSON.stringify(cancelled)).toMatchObject({ ok: true, result: 'cancelled' });
  expect(await api.check(addDays(prep, -1), prep, { stayType: 'couple', checkIn: addDays(prep, -1), checkOut: prep })).toMatchObject({ ok: true, free: true });
  expect(await api.check(prep, addDays(prep, 1), { stayType: 'couple', checkIn: prep, checkOut: addDays(prep, 1) })).toMatchObject({ ok: true, free: false, conflicts: [prep] });
});

test('G19: a Friday wedding books the Friday package: from Thursday 15:00 to Friday 11:00, at its row\'s price; a couple arrives at 15:00; a regular package is refused', async ({ page }) => {
  const friday = scenario().g19Friday;
  const thursday = addDays(friday, -1);
  const name = guestName('כלה בשישי');
  await openBooking(page); // loads reCAPTCHA for the direct requests below
  // An older page's regular package for a Friday wedding: refused by its type, nothing stored.
  const regular = await postRequest(page, { stayType: 'bride_night_day', checkIn: friday, checkOut: '', adults: 2, participants: 3, name: guestName('רגיל בשישי'), phone: randomPhone() });
  expect(regular).toMatchObject({ ok: false, error: 'invalid' });
  expect(regular.fields?.stayType).toBe('friday_package');
  // The live check says the same for a regular package, with no nights to blame.
  expect(await api.check(thursday, addDays(friday, 1), { stayType: 'bride_night_day', checkIn: friday })).toMatchObject({ ok: true, free: false, reason: 'friday_package', conflicts: [] });
  const res = await api.post({ action: 'request', requestId: `e2e-fri-${runTag}`, recaptchaToken: await recaptchaToken(page, cfg.recaptchaSiteKey), stayType: 'bride_friday', checkIn: friday, checkOut: '', adults: 2, participants: 4, name, phone: randomPhone(), email: e2e.guestA.email });
  expect(res).toMatchObject({ ok: true });
  const ref: string = res.ref;
  const ev = await onlyRequestEvent(name);
  expect([ev.start.date, ev.end.date]).toEqual([thursday, addDays(friday, 1)]);
  expect(JSON.parse(ev.extendedProperties!.shared!.request)).toMatchObject({
    ref, stayType: 'bride_friday', checkIn: friday, nights: 1, participants: 4, estimate: pricesFile.base.bride_night_day,
  });
  expect(ev.description).toContain('מ-15:00 (יום לפני החתונה)');
  expect(ev.description).toContain('עד 11:00 (יום החתונה)');
  // It holds Thursday 15:00 to Friday 11:00: a couple arriving on Friday at 15:00 fits; a prep day on
  // Thursday (until 16:00) does not; the nights older pages see: only Thursday's.
  expect(await api.check(friday, addDays(friday, 1), { stayType: 'couple', checkIn: friday, checkOut: addDays(friday, 1) })).toMatchObject({ ok: true, free: true });
  expect(await api.check(addDays(thursday, -1), friday, { stayType: 'bride_day', checkIn: thursday })).toMatchObject({ ok: true, free: false });
  expect(await blocked([thursday])).toBe(true);
  expect(await free([friday])).toBe(true);
  // Approved, the guest's summary gives 15:00 and 11:00, and no price.
  const decided = await api.console('decide', { id: ev.iCalUID, decision: 'approve', args: {} });
  expect(decided, `summary outcome: ${decided.emailError ?? 'sent'}`).toMatchObject({ ok: true, result: 'approved', emailed: true });
  const [mail] = await mailbox(cfg, ref, isSummary(ref), 1);
  expect(mail.text).toContain('לילה לפני + התארגנות בשישי');
  expect(mail.text).toContain('מ-15:00');
  expect(mail.text).toContain('עד 11:00');
  expect(mail.text, 'no price in guest messages').not.toMatch(/₪|מחיר/);
  const booked = await waitFor('the approved Friday booking', async () => (await bookingEvents(cfg, name))[0], 60_000, 3_000);
  const cancelled = await api.console('cancelBooking', { id: booked.iCalUID, args: { requestId: `${runTag}-g19`.replace(/[^\w-]/g, ''), by: 'us', notify: false, reason: '' } });
  expect(cancelled, JSON.stringify(cancelled)).toMatchObject({ ok: true, result: 'cancelled' });
  expect(fridayRules(friday)).toBe(true);
});

test('G12: the live check answers from the calendars and refuses bad ranges', async () => {
  const start = slot(12);
  const res = await api.check(start, addDays(start, 2));
  expect(res).toMatchObject({ ok: true, free: true, conflicts: [] });
  expect(res.from <= start && res.to > addDays(start, 2)).toBe(true);
  expect(await api.check(addDays(israelToday(), -2), israelToday())).toMatchObject({ ok: false, error: 'invalid' });
  expect(await api.check(start, start)).toMatchObject({ ok: false, error: 'invalid' });
});

test('G13: taken dates the page still shows as free are caught by the live check, with real nearby dates', async ({ page }) => {
  const name = guestName('חלופות');
  const [checkIn, checkOut] = [slot(13), addDays(slot(13), 2)];
  await openBooking(page);
  expect(await postRequest(page, { stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone() })).toMatchObject({ ok: true });
  const ev = await onlyRequestEvent(name);
  try {
    // The page's own availability is stale: the snapshot is unreachable and the web app's list is
    // answered as empty. Only the live check reaches the real calendars.
    await page.route((url) => url.hostname === 'docs.google.com' && url.searchParams.get('range') === 'A1:F2', (route) => route.abort());
    await page.route((url) => url.searchParams.get('action') === 'availability', (route) =>
      route.fulfill({ json: { ok: true, from: israelToday(), to: addDays(israelToday(), 366), blocked: [] } })
    );
    await page.goto(`/?t=${Date.now()}`);
    const booking = page.locator('#booking');
    await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
    // The legend appears once availability has loaded; in the bar it sits in the closed dates panel.
    await expect(booking.getByText('הבחירה שלכם', { exact: true })).toBeAttached({ timeout: 60_000 });
    await pickInBar(page, [checkIn, checkOut]);
    await booking.locator('.booking-bar-continue').click();
    const gate = page.getByRole('alertdialog', { name: 'התאריכים שבחרתם תפוסים.' });
    await expect(gate).toBeVisible({ timeout: 60_000 });
    const options = gate.locator('[data-alternative]');
    await expect(options.first()).toBeVisible();
    const offered = await options.evaluateAll((els) => els.map((el) => el.getAttribute('data-alternative')!));
    const real = await api.availability();
    for (const from of offered) {
      expect(nights(from, addDays(from, 2)).some((d) => real.blocked.includes(d)), `${from} is offered but taken`).toBe(false);
    }
    await options.first().click();
    await expect(page.locator('.booking-request-screen').getByText('התאריכים שבחרתם פנויים')).toBeVisible({ timeout: 60_000 });
  } finally {
    expect(await api.decide('decline', ev.iCalUID)).toMatchObject({ ok: true });
  }
});

test('G10: the web app publishes the prices sheet, and follows a hand edit', async ({ request }) => {
  test.skip(!cfg.pricesSheetId || !cfg.pricesPublishedGid, 'staging has no prices sheet or published gid');
  await api.setPrices(null);
  // What every page reads: the published tab's one cell, through gviz, with the tab hidden.
  const publishedList = async () => {
    const cell = parseCsv(await (await request.get(pricesCsvUrl(cfg))).text())[0]?.[0];
    const checked = cell ? checkPriceList(JSON.parse(cell)) : { ok: false as const };
    return checked.ok ? checked.list : null;
  };
  const start = await api.resetPrices();
  expect(start).toMatchObject({ ok: true, valid: true });
  const rows = await owner.values(cfg.pricesSheetId!, 'מחירים!A1:C20');
  const row = rows.findIndex((r) => r[0] === 'perNight') + 1;
  const original = Number(rows[row - 1][2]);
  try {
    expect((await api.diag()).pricesVersion).toBe(start.version);
    await waitFor('the published tab serves the web app\'s version', async () => (await publishedList())?.version === start.version, 120_000, GVIZ_POLL);
    // The owner edits the sheet by hand. Sheets API writes may not fire the change trigger, so the
    // test fires it as the Sheets UI would; a real trigger run as well does no harm.
    await owner.setValues(cfg.pricesSheetId!, `מחירים!C${row}`, [[original + 7]]);
    const edited = await api.firePriceEdit();
    expect(edited.version).not.toBe(start.version);
    expect((await api.diag()).pricesVersion).toBe(edited.version);
    await waitFor('the published tab follows the edit', async () => (await publishedList())?.base.perNight === original + 7, 120_000, GVIZ_POLL);
    const state = await api.priceState();
    expect(state.status).toMatchObject({ valid: true });
    expect(state.pending.items.length, 'a hand edit is recorded for the owner\'s email').toBeGreaterThan(0);
    // An invalid hand edit keeps the last valid list.
    await owner.setValues(cfg.pricesSheetId!, `מחירים!C${row}`, [['לא מספר']]);
    const broken = await api.firePriceEdit();
    expect(broken.version).toBe(edited.version);
    expect((await api.priceState()).status).toMatchObject({ valid: false });
  } finally {
    await owner.setValues(cfg.pricesSheetId!, `מחירים!C${row}`, [[original]]);
    await api.resetPrices();
    await api.setPrices(pricesFile);
  }
});

test('G15: a deleted published tab comes back under the same gid, and gviz serves a near-full cell', async ({ request }) => {
  test.skip(!cfg.pricesSheetId || !cfg.pricesPublishedGid, 'staging has no prices sheet or published gid');
  const gid = cfg.pricesPublishedGid!;
  const cellOf = async () => parseCsv(await (await request.get(pricesCsvUrl(cfg))).text())[0]?.[0] ?? '';
  await api.setPrices(null);
  const start = await api.resetPrices();
  expect(start).toMatchObject({ ok: true, valid: true });
  try {
    // gviz returns the whole cell at the size cap the web app keeps to (PUBLISHED_MAX_CHARS).
    const big = 'x'.repeat(45_000);
    await owner.setValues(cfg.pricesSheetId!, `'מחירון פעיל'!A1`, [[big]]);
    await waitFor('gviz serves the whole 45,000-character cell', async () => (await cellOf()).length === big.length, 120_000, GVIZ_POLL);
    // The web app repairs a hand edit of the published tab.
    await api.resetPrices();
    await waitFor('the published tab is repaired', async () => (await cellOf()).includes(start.version), 120_000, GVIZ_POLL);
    // Someone deletes the hidden tab: it comes back with the same gid, so the site's URL still works.
    await owner.deleteTab(cfg.pricesSheetId!, gid);
    // The recreate is throttled to once a minute; the run that hits the throttle leaves it to a retry.
    await waitFor('the published tab is recreated', async () => {
      await api.resetPrices();
      return (await owner.tabs(cfg.pricesSheetId!)).some((t) => t.sheetId === gid);
    }, 180_000, 20_000);
    const tab = (await owner.tabs(cfg.pricesSheetId!)).find((t) => t.sheetId === gid)!;
    expect(tab.hidden).toBe(true);
    await waitFor('gviz serves the recreated tab', async () => (await cellOf()).includes(start.version), 120_000, GVIZ_POLL);
  } finally {
    await api.resetPrices();
    await api.setPrices(pricesFile);
  }
});

test('G16: the operator actions write and publish through real Google: apply (dry run, run, replay, remove), restore, minimums', async ({ request }) => {
  test.skip(!cfg.pricesSheetId || !cfg.pricesPublishedGid, 'staging has no prices sheet or published gid');
  const publishedList = async () => {
    const cell = parseCsv(await (await request.get(pricesCsvUrl(cfg))).text())[0]?.[0];
    const checked = cell ? checkPriceList(JSON.parse(cell)) : { ok: false as const };
    return checked.ok ? checked.list : null;
  };
  await api.setPrices(null);
  const start = await api.resetPrices();
  expect(start).toMatchObject({ ok: true, valid: true });
  const id = `ue2e${runId.toLowerCase()}`;
  const from = addDays(israelToday(), 300);
  const update = { id, name: `E2E ${runTag}`, from, to: addDays(from, 2), weekday: 1234, weekend: 1432 };
  const before = await owner.values(cfg.pricesSheetId!, 'מחירים!A1:I60');
  try {
    const dry = await api.applyPrices({ upserts: [update] }, `e2e-dry-${runId}`, true);
    expect(dry).toMatchObject({ ok: true, dryRun: true });
    expect(dry.list.updates.some((u: { id: string }) => u.id === id)).toBe(true);
    expect(await owner.values(cfg.pricesSheetId!, 'מחירים!A1:I60'), 'a dry run writes nothing').toEqual(before);
    const rid = `e2e-apply-${runId}`;
    const real = await api.applyPrices({ upserts: [update] }, rid);
    expect(real).toMatchObject({ ok: true, valid: true });
    expect(real.version).toBe(dry.list.version);
    expect((await api.diag()).pricesVersion).toBe(real.version);
    await waitFor('the site sees the update', async () => (await publishedList())?.updates.some((u) => u.id === id) ?? false, 120_000, GVIZ_POLL);
    const replay = await api.applyPrices({ upserts: [update] }, rid);
    expect(replay.version, 'a replay is a no-op').toBe(real.version);
    const rows = await owner.values(cfg.pricesSheetId!, 'מחירים!A1:I60');
    expect(rows.filter((r) => r[0] === id)).toHaveLength(1);
    expect(rows.find((r) => r[0] === id)?.[4], 'written as text, as the RAW write keeps it').toBe('1234');
    const removed = await api.applyPrices({ removes: [id] }, `e2e-remove-${runId}`);
    expect(removed).toMatchObject({ ok: true, valid: true, version: start.version });
    expect(await api.restorePrices(true)).toMatchObject({ ok: true, dryRun: true });
    expect(await api.setPricesFlag(true)).toMatchObject({ minimumsEnabled: true });
    expect(await api.setPricesFlag(false)).toMatchObject({ minimumsEnabled: false });
    expect((await api.priceState()).pending, 'operator changes are not hand edits').toBeNull();
  } finally {
    await api.setPricesFlag(false);
    await api.applyPrices({ removes: [id] }, `e2e-cleanup-${runId}`).catch(() => undefined);
    await api.resetPrices();
    await api.setPrices(pricesFile);
  }
});

test('G17: a stay below its minimum: price_changed with the minimum for a new page, invalid for an old one; a changed price is refused', async ({ page }) => {
  const checkIn = slot(12);
  // The pinned list (as a published list with minimums on): 2 nights at least from checkIn.
  const withMinimum = buildPriceList(pricesFile.base, [{ id: `umin${runId.toLowerCase()}`, name: 'מינימום', from: checkIn, to: checkIn, minimum: 2 }], '', true);
  expect(await api.setPrices(withMinimum)).toMatchObject({ ok: true, version: withMinimum.version });
  try {
    await openBooking(page);
    const base = { stayType: 'couple', checkIn, checkOut: addDays(checkIn, 1), adults: 2, phone: randomPhone(), pricesVersion: withMinimum.version };
    const v2 = await postRequest(page, { ...base, name: guestName('מינימום חדש'), pricingV2: true, shownPrice: estimatePrice('couple', 1, 2, withMinimum, checkIn) });
    expect(v2).toMatchObject({ ok: false, error: 'price_changed', minimum: 2 });
    const old = await postRequest(page, { ...base, name: guestName('מינימום ישן'), phone: randomPhone() });
    expect(old).toMatchObject({ ok: false, error: 'invalid', fields: { checkOut: 'minimum' }, minimum: 2 });
    // Two nights meet the minimum, but the page showed a different price: price_changed, nothing booked.
    const twoNights = { ...base, checkOut: addDays(checkIn, 2), name: guestName('מחיר שונה'), phone: randomPhone(), pricingV2: true };
    const real = estimatePrice('couple', 2, 2, withMinimum, checkIn)!;
    expect(await postRequest(page, { ...twoNights, shownPrice: real + 1 })).toMatchObject({ ok: false, error: 'price_changed', price: real });
    expect(await requestEvents(cfg, guestName('מחיר שונה'))).toHaveLength(0);
  } finally {
    await api.setPrices(pricesFile);
  }
});

test('G9: the web app prices requests from the prices it is given, not from its own code', async ({ page }) => {
  const changed = buildPriceList({ ...pricesFile.base, perNight: pricesFile.base.perNight + 111 }, pricesFile.updates, '', false);
  expect(await api.setPrices(changed)).toMatchObject({ ok: true, version: changed.version });
  try {
    expect((await api.diag()).pricesVersion).toBe(changed.version);
    expect(await api.setPrices({ ...changed, base: { ...changed.base, bride_day: 5 } })).toMatchObject({ ok: false });
      // Not 'מחיר': every request's description says 'הערכת מחיר', and the calendar search matches words.
    const name = guestName('תמחור');
    const [checkIn, checkOut] = [slot(10), addDays(slot(10), 2)];
    await openBooking(page);
    expect(await postRequest(page, { stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone(), pricesVersion: changed.version })).toMatchObject({ ok: true });
    const ev = await onlyRequestEvent(name);
    // The dates are random, so they may include weekend nights (Thursday to Saturday).
    expect(JSON.parse(ev.extendedProperties!.shared!.request).estimate).toBe(estimatePrice('couple', 2, 2, changed, checkIn));
    expect(quoteStay(changed, 'couple', checkIn, 2, 3).price).toBe(estimatePrice('couple', 2, 3, changed, checkIn));
    expect(await api.decide('decline', ev.iCalUID)).toMatchObject({ ok: true });
  } finally {
    await api.setPrices(pricesFile);
  }
});

test('M: the approved guest gets the booking summary (no price); a half-done approval is finished on retry; the owner can resend; a phone booking can send one', async ({ page }) => {
  const name = guestName('סיכום הזמנה');
  // Nights 1-2 of the last nights, late() (C1 has night 0, H has night 3).
  const [checkIn, checkOut] = [addDays(late(), 1), addDays(late(), 2)];
  // The longest note the form takes, all quotes: as one JSON property it would pass Google's 1024
  // characters and be cut; the notes are their own property now.
  const notes = '"'.repeat(450);
  await openBooking(page);
  const res = await api.post({ action: 'request', requestId: `e2e-sum-${runTag}`, recaptchaToken: await recaptchaToken(page, cfg.recaptchaSiteKey), stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone(), email: e2e.guestA.email, notes });
  expect(res).toMatchObject({ ok: true });
  expect(typeof res.ref).toBe('string');
  const ref: string = res.ref;
  const [ev] = await waitFor('the request event', async () => {
    const found = await requestEvents(cfg, name);
    return found.length ? found : null;
  });
  await test.step('M1: the request keeps its notes whole, apart from the request, and its number as an index', async () => {
    const shared = ev.extendedProperties?.shared ?? {};
    expect(shared.notes).toBe(notes);
    expect(JSON.parse(shared.request).notes).toBeUndefined();
    expect(shared.ref).toBe(ref);
  });
  await test.step('M2: an approval that fails after creating the booking is finished by the retry, with the agreed price', async () => {
    await api.failRequestDelete();
    const first = await api.console('decide', { id: ev.iCalUID, decision: 'approve', args: { agreedPrice: 777 } });
    // The helper retries an answer it can't read (Google's redirect); such a retry would itself finish the
    // approval, so a successful first answer must come from the retry path.
    if (first.ok) expect(first.retried).toBe(true);
    else expect(first.error).toBe('server_error');
    const again = await api.console('decide', { id: ev.iCalUID, decision: 'approve', args: { agreedPrice: 777 } });
    expect(again, `summary outcome: ${again.emailError ?? 'sent'}`).toMatchObject({ ok: true, result: 'approved', invited: true, emailed: true });
    expect(await requestEvents(cfg, name)).toHaveLength(0);
    const bookings = await bookingEvents(cfg, name);
    expect(bookings).toHaveLength(1);
    const priv = bookings[0].extendedProperties?.private ?? {};
    expect(priv.ref).toBe(ref);
    expect(priv.notes).toBe(notes);
    expect(JSON.parse(priv.pricing)).toMatchObject({ final: 777, agreed: true });
    const shared = bookings[0].extendedProperties?.shared ?? {};
    expect(Object.keys(shared), 'nothing private where the invited guest can read it').toEqual(['source']);
  });
  // Recorded by the staging backend instead of sent (apps-script/src/Mail.js), so each summary
  // here is counted exactly and costs no email quota.
  const summaries = (count: number) => mailbox(cfg, ref, isSummary(ref), count);
  await test.step('M3: the guest gets the summary with the number and the hours, and no price', async () => {
    const [mail] = await summaries(1);
    expect(mail.to).toBe(e2e.guestA.email);
    expect(mail.subject).toContain(ref);
    expect(mail.text).toContain(`מספר הזמנה: ${ref}`);
    expect(mail.text).toContain('מ-15:00');
    expect(mail.text).toContain('עד 11:00');
    expect(mail.text, 'no price in guest messages').not.toMatch(/₪|מחיר/);
    expect(mail.text).toContain('051-500-6613');
    // The guest's own notes are a row of the summary since P5 (the internal note never is: Q2).
    expect(mail.text).toContain('הערות שלכם');
  });
  await test.step('M4: the owner resends it; a retried click is not another email', async () => {
    const booking = (await bookingEvents(cfg, name))[0];
    // One resend, then the same click retried.
    expect(await api.console('sendSummary', { id: booking.iCalUID, args: { requestId: `e2e-resend-${runTag}` } })).toMatchObject({ ok: true, emailed: true });
    // A retried click (same requestId) is not another email: the backend replays the stored answer.
    const retried = await api.console('sendSummary', { id: booking.iCalUID, args: { requestId: `e2e-resend-${runTag}` } });
    expect(retried).toMatchObject({ ok: true, emailed: true });
    expect(timingOf(retried)?.replayed, 'the retry is answered from the stored result, not sent again').toBe(true);
    // Exactly two: the approval's and the resend's. Every send is recorded before its call answers
    // (Mail.js), so nothing can arrive later.
    await summaries(2);
    expect(await mailboxNow(cfg, ref, isSummary(ref))).toHaveLength(2);
  });
  await test.step('M5: a phone booking sends a summary only when the owner ticks it', async () => {
    const phoneName = guestName('סיכום טלפוני');
    const start = addDays(late(), 2);
    const made = await api.console('block', { args: { requestId: `e2e-phone-sum-${runTag}`, kind: 'phone', start, end: addDays(start, 1), stayType: 'couple', name: phoneName, phone: randomPhone(), email: e2e.guestA.email, adults: 2, price: 900, note: '', sendSummary: true } });
    expect(made).toMatchObject({ ok: true, result: 'booked', invited: true, emailed: true });
    const [mail] = await mailbox(cfg, made.ref, isSummary(made.ref));
    expect(mail.to).toBe(e2e.guestA.email);
    expect(mail.subject).toContain(made.ref);
    expect(mail.text, 'no price in guest messages').not.toMatch(/₪|מחיר/);
    // Without the flag (an unticked box, or an older console page): booked, no summary.
    // The last night (H's ends that morning): G14's second prep day stays booked in slots 14–15.
    const quiet = await api.console('block', { args: { requestId: `e2e-phone-nosum-${runTag}`, kind: 'phone', start: addDays(late(), 4), end: addDays(late(), 5), stayType: 'couple', name: guestName('בלי סיכום'), phone: randomPhone(), email: e2e.guestA.email, adults: 2, price: 900, note: '' } });
    expect(quiet).toMatchObject({ ok: true, result: 'booked', invited: true });
    expect(quiet.emailed).toBeUndefined();
    expect(await mailboxNow(cfg, quiet.ref, isSummary(quiet.ref)), 'not even recorded').toHaveLength(0);
  });
});

test('N: numbers are digits in order; search finds a booking by number and by a shared partial name; the card opens; public answers carry no names', async ({ page }) => {
  // Nights 3 and 4 of slot 13 (G13 has nights 0-1). No email: no summary is spent on this scenario.
  const first = guestName('נומרי אלון');
  const second = guestName('נומרי אלונה');
  await openBooking(page);
  const a = await postRequest(page, { stayType: 'couple', checkIn: addDays(slot(13), 3), checkOut: addDays(slot(13), 4), adults: 2, name: first, phone: randomPhone() });
  const b = await postRequest(page, { stayType: 'couple', checkIn: addDays(slot(13), 4), checkOut: addDays(slot(13), 5), adults: 2, name: second, phone: randomPhone() });
  await test.step('N1: digits, as strings, from 900001 on staging, one after the other', async () => {
    expect(typeof a.ref).toBe('string');
    expect(a.ref).toMatch(/^9\d{5}$/);
    expect(Number(b.ref)).toBeGreaterThan(Number(a.ref));
  });
  await test.step('N2: search by number is exact; a partial name both share finds both', async () => {
    const byNumber = await api.console('searchBookings', { args: { q: a.ref } });
    expect(byNumber.results.map((x: any) => x.ref)).toEqual([a.ref]);
    const byName = await api.console('searchBookings', { args: { q: `${runTag} נומרי` } });
    expect(byName.results.map((x: any) => x.ref).sort()).toEqual([a.ref, b.ref].sort());
    expect(byName.results.every((x: any) => x.phone === undefined), 'results carry no contact details').toBe(true);
  });
  await test.step('N3: approved, the booking is indexed by its number and its card opens', async () => {
    const ev = await onlyRequestEvent(first);
    expect(await api.decide('approve', ev.iCalUID)).toMatchObject({ ok: true, result: 'approved' });
    const [booking] = await waitFor('the booking', async () => {
      const found = await bookingEvents(cfg, first);
      return found.length ? found : null;
    });
    expect(booking.extendedProperties?.private?.ref).toBe(a.ref);
    const card = await api.console('getBooking', { args: { ref: a.ref } });
    expect(card.booking).toMatchObject({ ref: a.ref, name: first, status: 'מאושרת', numbered: true, kind: 'booking' });
  });
  await test.step('N4: indexing older bookings is a dry run unless asked', async () => {
    expect(await api.console('indexRefs', { args: { requestId: `e2e-index-${runTag}` } })).toMatchObject({ ok: true, dryRun: true });
  });
  await test.step('N5: the public availability answer and snapshot carry no guest names', async () => {
    expect(JSON.stringify(await api.availability())).not.toContain('נומרי');
    expect(JSON.stringify(await snapshot(cfg))).not.toContain('נומרי');
  });
  const pending = await onlyRequestEvent(second);
  await api.decide('decline', pending.iCalUID);
});

test('Q: the internal note goes from request to booking, never to the guest; the history records each step in order', async ({ page }) => {
  // Night 3 of slot 11 for the request (G16's bride package has nights 0-1), night 4 for a legacy phone booking.
  const name = guestName('הערות פנימיות');
  const checkIn = addDays(slot(11), 3);
  await openBooking(page);
  const res = await postRequest(page, { stayType: 'couple', checkIn, checkOut: addDays(checkIn, 1), adults: 2, name, phone: randomPhone(), email: e2e.guestA.email, notes: 'הערת האורחת' });
  expect(res).toMatchObject({ ok: true });
  const ref: string = res.ref;
  const reqEv = await onlyRequestEvent(name);
  const secret = `סוד המארחת ${runTag}`;
  await test.step('Q1: a note on the pending request, then approval carries it to the booking, privately', async () => {
    expect(await api.console('saveNote', { id: reqEv.iCalUID, args: { ref, note: secret, shown: '', requestId: `e2e-note1-${runTag}` } })).toMatchObject({ ok: true, note: secret });
    expect(await api.decide('approve', reqEv.iCalUID)).toMatchObject({ ok: true, result: 'approved' });
    const [booking] = await waitFor('the booking', async () => {
      const found = await bookingEvents(cfg, name);
      return found.length ? found : null;
    });
    expect(booking.extendedProperties?.private?.internalNote).toBe(secret);
    expect(booking.extendedProperties?.private?.fromRequestId).toBe(reqEv.iCalUID);
    expect(JSON.stringify(booking.extendedProperties?.shared ?? {})).not.toContain('סוד');
    expect(`${booking.summary} ${booking.description}`).not.toContain('סוד');
    expect(booking.description, "the guest's own note is where it was").toContain('הערת האורחת');
  });
  await test.step('Q2: edited on the booking; the resent summary has the guest\'s note context but never the internal note', async () => {
    const [booking] = await bookingEvents(cfg, name);
    expect(await api.console('saveNote', { id: booking.iCalUID, args: { ref, note: `${secret} 2`, shown: secret, requestId: `e2e-note2-${runTag}` } })).toMatchObject({ ok: true });
    expect(await api.console('sendSummary', { id: booking.iCalUID, args: { requestId: `e2e-q-sum-${runTag}` } })).toMatchObject({ ok: true, emailed: true });
    // The staging backend records guest emails instead of sending them (apps-script/src/Mail.js).
    const mails = await mailbox(cfg, ref, isSummary(ref), 2);
    for (const m of mails) expect(m.text + m.html).not.toContain('סוד');
    expect(JSON.stringify(await api.availability())).not.toContain('סוד');
  });
  await test.step('Q3: the history, flushed to the tab, lists every step in order and holds no note text or address', async () => {
    const [booking] = await bookingEvents(cfg, name);
    await api.history('flush');
    const h = await api.console('getHistory', { args: { keys: [ref, booking.iCalUID, reqEv.iCalUID] } });
    const actions: string[] = h.history.rows.map((r: any) => r.action);
    const expected = ['בקשה נשלחה מהאתר', 'הערה פנימית עודכנה', 'אושרה', 'זימון ליומן נשלח', 'סיכום הזמנה נשלח', 'הערה פנימית עודכנה', 'סיכום הזמנה נשלח'];
    let at = 0;
    for (const a of actions) if (a === expected[at]) at++;
    expect(at, `in order: ${actions.join(' › ')}`).toBe(expected.length);
    const text = JSON.stringify(h.history.rows);
    expect(text).not.toContain('סוד');
    expect(text).not.toContain(e2e.guestA.email);
    // Flushed to the tab (a timer flush running at the same moment makes ours skip: try again).
    await waitFor('the pending history flushed', async () => {
      await api.history('flush');
      return (await api.history('status')).pending === 0;
    }, 60_000, 5_000);
  });
  await test.step('Q4: a phone booking with an old-style note: saving its internal note removes `note` and keeps the rest', async () => {
    const legacyName = guestName('טלפון ישן');
    const start = addDays(slot(11), 4);
    const legacyRef = `SH-Q${runTag.slice(-4)}`;
    const reqJson = JSON.stringify({ stayType: 'couple', checkIn: start, checkOut: addDays(start, 1), start, end: addDays(start, 1), nights: 1, adults: 2, name: legacyName, phone: randomPhone(), email: '', notes: '', estimate: 900, ref: legacyRef });
    const ev = await owner.insertEvent(cfg.calendars.bookings, {
      summary: `שורשים · ${legacyName}`, start: { date: start }, end: { date: addDays(start, 1) },
      extendedProperties: { shared: { source: 'console', kind: 'phone', createdAt: new Date().toISOString() }, private: { request: reqJson, note: 'הערה ישנה', ref: legacyRef } },
    });
    expect(await api.console('saveNote', { id: ev.iCalUID, args: { ref: legacyRef, note: 'הערה חדשה', shown: 'הערה ישנה', requestId: `e2e-note3-${runTag}` } })).toMatchObject({ ok: true });
    const [after] = await bookingEvents(cfg, legacyName);
    const priv = after.extendedProperties?.private ?? {};
    expect(priv.note, 'the old key is removed by null').toBeUndefined();
    expect(priv.internalNote).toBe('הערה חדשה');
    expect(priv.request).toBe(reqJson);
    expect(priv.ref).toBe(legacyRef);
  });
});

test('U (P5 plan scenario E): a booking edited under its number: nights after a bride package, services, discount and manual price, a taken night refused, a manual WhatsApp booking, the summaries and the history', async () => {
  // Nights 2-4 of slots 5, 7, 8 and 9 (their own scenarios use nights 0-1). A bride package's extra
  // night ends at 12:00 on the next slot's first day, cleaned by that slot's 15:00 check-in. Its
  // wedding moves off a Friday or holiday eve (brideDates.js), into the next slot's first nights at most.
  const card = async (ref: string) => (await api.console('getBooking', { args: { ref } })).booking;
  const target = (b: any, patch: Record<string, unknown> = {}) => ({
    ...b.edit, extras: b.pricing?.extras ?? [], discountPct: b.pricing?.discountPct ?? 0, manualPrice: b.pricing?.manualPrice ?? null, ...patch,
  });
  /** One save, as the console makes it: the preview's total, a new requestId per attempt. */
  const save = async (ref: string, patch: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const b = await card(ref);
    const changes = target(b, patch);
    const preview = await api.console('checkEdit', { id: b.id, args: { changes } });
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    return api.console('updateBooking', { id: b.id, args: { hash: b.hash, changes, final: preview.price?.pricing?.final ?? null, requestId: `e2e-edit-${runTag}-${Math.random().toString(36).slice(2, 10)}`, ...extra } });
  };

  await test.step('U1 (z8r3fe7ecm): a one-night bride package + a free night + a manual service: the same number, the event extended, the night blocked, the summary', async () => {
    const name = guestName('עריכה כלה');
    // Moved off a Friday or holiday eve (brideDates.js), it may reach slot 6's first two nights with its extra night (G6's night). Safe only because the file runs
    // in order (workers: 1, not fullyParallel): G6 declines its request before U runs; PAY's night (slot 6 + 2) starts at 15:00, after the extra night's 12:00 departure and cleaning. Reordering or parallel runs would need regions of their own.
    const wedding = regularBrideDate(addDays(slot(5), 3));
    const made = await api.console('block', { args: { requestId: `e2e-u1-${runTag}`, kind: 'phone', origin: 'phone', start: addDays(wedding, -1), end: addDays(wedding, 1), weddingDate: wedding, stayType: 'bride_day_wedding_night', name, phone: randomPhone(), email: e2e.guestA.email, adults: 2, price: 2750, note: '' } });
    expect(made).toMatchObject({ ok: true, result: 'booked' });
    const r = await save(made.ref, { extraNights: 1, extras: [{ label: 'ארוחת בוקר', price: 300 }] }, { sendSummary: true });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, ref: made.ref, emailed: true });
    const events = await bookingEvents(cfg, name);
    expect(events, 'no second booking').toHaveLength(1);
    expect([events[0].start.date, events[0].end.date]).toEqual([addDays(wedding, -1), addDays(wedding, 2)]);
    expect(`${events[0].description} ${events[0].summary}`).not.toMatch(/₪|ארוחת בוקר/);
    expect(await blocked([addDays(wedding, 1)]), 'the extra night is taken on the site').toBe(true);
    const b = await card(made.ref);
    expect(b).toMatchObject({ ref: made.ref, nights: 2, extraNights: 1, priceAgreed: true });
    expect(b.pricing.extras).toEqual([{ label: 'ארוחת בוקר', price: 300 }]);
    expect(b.priceNow).toBe(2750 + b.pricing.addedNights + 300);
    // The staging backend records guest emails instead of sending them (apps-script/src/Mail.js).
    const [mail] = await mailbox(cfg, made.ref, isSummary(made.ref));
    expect(mail.text).toContain(`עזיבה: ${heDate(addDays(wedding, 2))} עד 12:00 (2 לילות)`);
    expect(mail.text, 'no price and no services in guest messages').not.toMatch(/₪|מחיר|ארוחת בוקר/);
  });

  await test.step('U2: a taken night is refused and nothing changes; a discount, then a manual price, each reopened; an email change invites only the new address', async () => {
    const name = guestName('עריכה תפוס');
    const start = addDays(slot(7), 2);
    const made = await api.console('block', { args: { requestId: `e2e-u2-${runTag}`, kind: 'phone', start, end: addDays(start, 1), stayType: 'couple', name, phone: randomPhone(), email: e2e.guestA.email, adults: 2, price: 900, note: '' } });
    expect(made).toMatchObject({ ok: true });
    const closed = await api.console('block', { args: { requestId: `e2e-u2b-${runTag}`, kind: 'block', start: addDays(start, 1), end: addDays(start, 2), reason: 'אחר', note: `E2E ${runTag}` } });
    expect(closed).toMatchObject({ ok: true });
    const before = (await bookingEvents(cfg, name))[0];
    const refused = await save(made.ref, { checkOut: addDays(start, 2) });
    expect(refused).toMatchObject({ ok: false, error: 'unavailable', nights: [addDays(start, 1)] });
    const after = (await bookingEvents(cfg, name))[0];
    expect([after.end.date, after.extendedProperties?.private?.request]).toEqual([before.end.date, before.extendedProperties?.private?.request]);
    await api.console('unblock', { id: closed.id, args: { requestId: `e2e-u2c-${runTag}` } });
    expect(await save(made.ref, { discountPct: 10 })).toMatchObject({ ok: true });
    expect(await card(made.ref)).toMatchObject({ priceNow: 810, priceAgreed: true });
    expect(await save(made.ref, { manualPrice: 750 })).toMatchObject({ ok: true });
    expect(await card(made.ref)).toMatchObject({ priceNow: 750, pricing: { manualPrice: 750, discountPct: 10 } });
    // The email change, as our code sent it to Calendar (staging records it and tells Calendar 'none'):
    // the old address removed quietly, then only the new one invited.
    const [ev] = await bookingEvents(cfg, name);
    const already = (await calendarWrites(cfg, ev.id)).length;
    expect(await save(made.ref, { email: e2e.guestB.email })).toMatchObject({ ok: true, invited: true });
    const [mine] = await bookingEvents(cfg, name);
    expect((mine.attendees ?? []).map((a) => a.email)).toEqual([e2e.guestB.email]);
    const writes = (await calendarWrites(cfg, ev.id, already + 2)).slice(already);
    expect(writes.filter((w) => w.attendees).map((w) => [w.method, w.sendUpdates, w.attendees])).toEqual([['patch', 'none', []], ['patch', 'all', [e2e.guestB.email]]]);
    expect(writes.filter((w) => w.sendUpdates !== 'none').map((w) => w.attendees), 'the old address is told nothing').toEqual([[e2e.guestB.email]]);
  });

  await test.step('U3: a night before + prep day with a night after becomes the combined package', async () => {
    const name = guestName('עריכה משולב');
    // Moved off a Friday or holiday eve (brideDates.js), it may reach slot 9's first night. Safe only because the file runs
    // in order (workers: 1, not fullyParallel): G4 writes nothing there and U4 (slot 9's nights 2–4) comes after it in this test. Reordering or parallel runs would need regions of their own.
    const wedding = regularBrideDate(addDays(slot(8), 3));
    const made = await api.console('block', { args: { requestId: `e2e-u3-${runTag}`, kind: 'phone', start: addDays(wedding, -1), end: addDays(wedding, 1), weddingDate: wedding, stayType: 'bride_night_day', name, phone: randomPhone(), email: '', adults: 2, price: 2650, note: '' } });
    expect(made).toMatchObject({ ok: true });
    const b = await card(made.ref);
    const preview = await api.console('checkEdit', { id: b.id, args: { changes: target(b, { stayType: 'bride_combined' }) } });
    // The suite's prices may have no combined price: the agreed one is then kept by choice.
    const patch = preview.price?.needs === 'price_needed' ? { stayType: 'bride_combined', manualPrice: 2650, manualChoice: 'keep' } : { stayType: 'bride_combined' };
    expect(await save(made.ref, patch)).toMatchObject({ ok: true });
    expect(await card(made.ref)).toMatchObject({ stayType: 'bride_combined', nights: 2 });
    const [ev] = await bookingEvents(cfg, name);
    expect(ev.description).toContain('מ-15:00 (יום לפני החתונה)');
  });

  await test.step('U4 (z8r3fec8mx): a manual WhatsApp booking with a discount: its number, its summary, an overlapping one refused; then name, notes, dates and price edited and summarised twice, in order in the history', async () => {
    const name = guestName('ידנית וואטסאפ');
    const start = addDays(slot(9), 2);
    const made = await api.console('block', { args: { requestId: `e2e-u4-${runTag}`, kind: 'phone', origin: 'whatsapp', originNote: 'E2E', start, end: addDays(start, 2), stayType: 'couple', name, phone: randomPhone(), email: e2e.guestA.email, adults: 2, price: 2000, discountPct: 10, note: '', sendSummary: true } });
    expect(made).toMatchObject({ ok: true, result: 'booked', invited: true, emailed: true });
    expect(made.ref).toMatch(/^9\d{5}$/);
    expect(await card(made.ref)).toMatchObject({ priceNow: 1800, priceAgreed: true, origin: 'whatsapp' });
    const overlap = await api.console('block', { args: { requestId: `e2e-u4b-${runTag}`, kind: 'phone', start: addDays(start, 1), end: addDays(start, 2), stayType: 'couple', name: guestName('חופפת'), phone: randomPhone(), email: '', adults: 2, price: 900, note: '' } });
    expect(overlap).toMatchObject({ ok: false, error: 'unavailable' });
    const renamed = `${name} שונה`;
    const edited = await save(made.ref, { name: renamed, notes: 'מגיעים מאוחר', checkOut: addDays(start, 1), manualPrice: 1500, manualChoice: 'typed' }, { sendSummary: true });
    expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true, ref: made.ref, emailed: true });
    expect(await api.console('sendSummary', { id: (await card(made.ref)).id, args: { requestId: `e2e-u4-sum-${runTag}` } })).toMatchObject({ ok: true, emailed: true });
    const b = await card(made.ref);
    expect(b).toMatchObject({ name: renamed, notes: 'מגיעים מאוחר', nights: 1, priceNow: 1500 });
    const mails = await mailbox(cfg, made.ref, isSummary(made.ref), 3, 240_000);
    const latest = mails.find((m) => m.text.includes(renamed));
    expect(latest, 'a summary carries the new name').toBeTruthy();
    expect(latest!.text).toContain('מגיעים מאוחר');
    expect(latest!.text).toContain(`עזיבה: ${heDate(addDays(start, 1))}`);
    for (const m of mails) expect(m.text).not.toMatch(/₪|מחיר/);
    await api.history('flush');
    const h = await api.console('getHistory', { args: { keys: b.historyKeys } });
    const actions: string[] = h.history.rows.map((r: any) => r.action);
    const expected = ['הזמנה ידנית נשמרה', 'זימון ליומן נשלח', 'סיכום הזמנה נשלח', 'ההזמנה עודכנה', 'סיכום הזמנה נשלח', 'סיכום הזמנה נשלח'];
    let at = 0;
    for (const a of actions) if (a === expected[at]) at++;
    expect(at, `in order: ${actions.join(' › ')}`).toBe(expected.length);
    const text = JSON.stringify(h.history.rows);
    expect(text).not.toContain(e2e.guestA.email);
    expect(text).not.toContain('מגיעים מאוחר');
    expect(text).not.toContain(renamed);
    expect(h.history.rows.find((r: any) => r.field === 'מקור')?.new).toBe('WhatsApp');
  });
});

test('PAY (P6 plan scenario P): an approved booking with a discount, a deposit and the rest, a retried requestId, a void, a payment kept through renumbering, a cancelled booking refunded; no amounts in the summary', async ({ page }) => {
  // Nights 2-4 of slot 6 (G6 has night 0). The approval emails guest A the summary, checked for amounts.
  const card = async (ref: string) => (await api.console('getBooking', { args: { ref } })).booking;
  const payId = (what: string) => `e2e-pay-${what}-${runTag}`.replace(/[^\w-]/g, '').slice(0, 64);
  const name = guestName('תשלומים');
  const [checkIn, checkOut] = [addDays(slot(6), 2), addDays(slot(6), 3)];
  await openBooking(page);
  const req = await postRequest(page, { stayType: 'couple', checkIn, checkOut, adults: 2, name, phone: randomPhone(), email: e2e.guestA.email });
  expect(req).toMatchObject({ ok: true });
  const ref: string = req.ref;
  const today = israelToday();
  let id = '';

  await test.step('PAY1: approved with an agreed price, then a 10% discount: original, discount and final on the card; waiting for payment', async () => {
    const ev = await onlyRequestEvent(name);
    expect(await api.console('decide', { id: ev.iCalUID, decision: 'approve', args: { agreedPrice: 2000 } })).toMatchObject({ ok: true, result: 'approved' });
    const b = await card(ref);
    id = b.id;
    const changes = { ...b.edit, extras: b.pricing?.extras ?? [], discountPct: 10, manualPrice: b.pricing?.manualPrice ?? null };
    const preview = await api.console('checkEdit', { id, args: { changes } });
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    expect(await api.console('updateBooking', { id, args: { hash: b.hash, changes, final: preview.price?.pricing?.final ?? null, requestId: payId('discount') } })).toMatchObject({ ok: true });
    const after = await card(ref);
    expect(after.priceLines.rows.map((r: any) => [r.label, r.amount])).toEqual([['מחיר מקורי', 2000], ['הנחה 10%', 200], ['מחיר סופי', 1800]]);
    expect(after).toMatchObject({ status: 'מאושרת', payable: true, money: { price: 1800, paid: 0, status: 'ממתינה לתשלום' } });
  });

  await test.step('PAY2 (z8r3fec8mw): a deposit right after approval: מאושרת and שולמה מקדמה together, on the card and the list', async () => {
    const r = await api.console('addPayment', { id, args: { kind: 'payment', amount: 500, date: today, requestId: payId('deposit') } });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, money: { paid: 500, balance: 1300, status: 'שולמה מקדמה' } });
    expect(await card(ref)).toMatchObject({ status: 'מאושרת', money: { status: 'שולמה מקדמה' } });
    const listed = (await api.console('overview')).bookings.find((x: any) => x.id === id);
    expect(listed).toMatchObject({ status: 'מאושרת', paid: 500, payment: { label: 'שולמה מקדמה' } });
  });

  await test.step('PAY3 (z8r3fec8my): the rest paid: balance 0, שולמה במלואה; the booking label unchanged; the same requestId again writes no row', async () => {
    const body = { kind: 'payment', amount: 1300, date: today, requestId: payId('rest') };
    expect(await api.console('addPayment', { id, args: body })).toMatchObject({ ok: true, money: { balance: 0, status: 'שולמה במלואה' } });
    expect(await api.console('addPayment', { id, args: body })).toMatchObject({ ok: true });
    expect(await card(ref)).toMatchObject({ status: 'מאושרת', money: { paid: 1800, balance: 0, status: 'שולמה במלואה' } });
    const rows = (await paymentRows(cfg)).filter((r) => r.id === body.requestId);
    expect(rows, 'one row for one requestId').toHaveLength(1);
    expect(rows[0]).toMatchObject({ ref, eventId: id, amount: '1300', kind: 'payment', method: '' });
    expect(JSON.stringify(await paymentRows(cfg)), 'no guest name in the ledger').not.toContain(name);
  });

  await test.step('PAY4: a wrong row voided: back to שולמה מקדמה; the history records each step', async () => {
    const v = await api.console('voidPayment', { id, args: { paymentId: payId('rest'), requestId: payId('void') } });
    expect(v, JSON.stringify(v)).toMatchObject({ ok: true, money: { paid: 500, status: 'שולמה מקדמה' } });
    expect(await api.console('voidPayment', { id, args: { paymentId: payId('rest'), requestId: payId('void2') } })).toMatchObject({ ok: false, error: 'already_voided' });
    await api.history('flush');
    const h = await api.console('getHistory', { args: { keys: (await card(ref)).historyKeys } });
    const actions: string[] = h.history.rows.map((r: any) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['תשלום נרשם · ₪500', 'תשלום נרשם · ₪1,300', 'רישום תשלום בוטל']));
  });

  await test.step('PAY5: the summary email carries no amounts', async () => {
    // The staging backend records guest emails instead of sending them (apps-script/src/Mail.js).
    const [mail] = await mailbox(cfg, ref, isSummary(ref));
    expect(mail.text, 'no price, paid amount or balance in guest messages').not.toMatch(/₪|מחיר|שולם|יתרה/);
  });

  await test.step('PAY6: a payment on an older booking still counts after it is given a number', async () => {
    const legacyName = guestName('תשלום ישן');
    const start = addDays(slot(6), 3);
    const legacyRef = `SH-P${runTag.slice(-4)}`;
    const reqJson = JSON.stringify({ stayType: 'couple', checkIn: start, checkOut: addDays(start, 1), start, end: addDays(start, 1), nights: 1, adults: 2, name: legacyName, phone: randomPhone(), email: '', notes: '', estimate: 900, ref: legacyRef });
    const ev = await owner.insertEvent(cfg.calendars.bookings, {
      summary: `שורשים · ${legacyName}`, start: { date: start }, end: { date: addDays(start, 1) },
      extendedProperties: { shared: { source: 'console', kind: 'phone', createdAt: new Date().toISOString() }, private: { request: reqJson, ref: legacyRef } },
    });
    expect(await api.console('addPayment', { id: ev.iCalUID, args: { kind: 'payment', amount: 300, date: today, requestId: payId('legacy') } })).toMatchObject({ ok: true, money: { paid: 300 } });
    const numbered = await api.console('assignNumber', { id: ev.iCalUID, args: { requestId: payId('number') } });
    expect(numbered).toMatchObject({ ok: true, refAlias: legacyRef });
    expect(await card(numbered.ref)).toMatchObject({ ref: numbered.ref, money: { paid: 300, status: 'שולמה מקדמה' } });
  });

  await test.step('PAY7: a second booking paid, cancelled in the free band, then refunded: the facts (fee, paid, credit) and no payment label', async () => {
    const otherName = guestName('תשלום ביטול');
    const start = addDays(slot(6), 4);
    const made = await api.console('block', { args: { requestId: payId('phone'), kind: 'phone', start, end: addDays(start, 1), stayType: 'couple', name: otherName, phone: randomPhone(), email: '', adults: 2, price: 1000, note: '' } });
    expect(made).toMatchObject({ ok: true, result: 'booked' });
    expect(await api.console('addPayment', { id: made.id, args: { kind: 'payment', amount: 1000, date: today, requestId: payId('phone-pay') } })).toMatchObject({ ok: true, money: { status: 'שולמה במלואה' } });
    const cancelled = await api.console('cancelBooking', { id: made.id, args: { requestId: payId('cancel'), by: 'guest', notify: false, reason: '' } });
    expect(cancelled).toMatchObject({ ok: true, paid: 1000, fee: { band: 'free' } });
    const line = (await cancellationRows(cfg)).find((x) => x.id === made.id);
    expect(line).toMatchObject({ priceAmount: '1000', feeAmount: '0', paidAtCancel: '1000' });
    expect(await card(made.ref)).toMatchObject({ kind: 'cancelled', status: 'בוטלה', cancelMoney: { fee: 0, paid: 1000, credit: 1000 } });
    const refund = await api.console('addPayment', { id: made.id, args: { kind: 'refund', amount: 1000, date: today, requestId: payId('refund') } });
    expect(refund, JSON.stringify(refund)).toMatchObject({ ok: true, cancelMoney: { fee: 0, paid: 0, credit: 0 } });
    const found = await api.console('searchBookings', { args: { q: made.ref } });
    expect(found.results[0]).toMatchObject({ status: 'בוטלה' });
    expect(found.results[0].payment ?? null, 'a cancelled booking has no payment label').toBeNull();
  });
});
