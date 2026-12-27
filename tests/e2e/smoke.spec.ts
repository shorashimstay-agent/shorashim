// Read-only checks of the live site and production backend (tests/e2e/PLAN.md §5). Writes nothing.
import { expect, test } from '@playwright/test';
import { snapshot, timingPresence, waitFor, webApp } from './lib/backend';
import { e2e, pricesCsvUrl, production as cfg } from './lib/env';
import { exportEvents, exportNights, icsText } from './lib/exports';
import { GoogleAccount } from './lib/google';
import { recaptchaToken } from './lib/site';
import { checkPriceList } from '../../shared/rules.js';
import { parseCsv } from '../../src/lib/csv';

const api = webApp(cfg);

// Production answers never carry the staging suite's timings (`_t`, apps-script/src/Timing.js): every
// answer this file read is checked (tests/e2e/lib/backend.ts counts them).
test.afterAll(() => {
  const seen = timingPresence();
  expect(seen.withTiming, `${seen.withTiming} of ${seen.calls} production answers carried _t`).toBe(0);
});

test('the site answers on every address and ends at https://shorashimstay.com/', async ({ request }) => {
  for (const url of ['https://shorashimstay.com/', 'http://shorashimstay.com/', 'https://www.shorashimstay.com/', 'http://www.shorashimstay.com/']) {
    const res = await request.get(url);
    expect(res.status(), url).toBe(200);
    expect(res.url(), url).toBe('https://shorashimstay.com/');
  }
});

test('the page loads its assets and the booking calendar', async ({ page }) => {
  const failed: string[] = [];
  page.on('response', (r) => {
    if (r.url().startsWith('https://shorashimstay.com/') && r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
  });
  await page.goto('/#booking');
  await page.locator('#booking').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await expect(page.locator('.shorashim-calendar')).toBeVisible();
  await expect(page.locator('#booking').getByText('הבחירה שלכם', { exact: true })).toBeVisible({ timeout: 60_000 });
  expect(failed).toEqual([]);
});

test('production availability, snapshot and triggers are healthy', async () => {
  const a = await api.availability();
  expect(a.ok).toBe(true);
  const s = await snapshot(cfg);
  expect(Date.now() - Date.parse(s.generatedAt)).toBeLessThan(15 * 60_000);
  expect(s.blocked).toEqual(a.blocked);
  const diag = await api.diag();
  expect(diag.error).toBeUndefined();
  expect(diag.triggers).toEqual(expect.arrayContaining(['onSheetEdit:ON_EDIT', 'onSnapshotTimer:CLOCK']));
  // Production sends its emails: MailApp is authorised (the quota reads only then) and the staging
  // test hooks, which record emails instead of sending them, are off. Read-only: nothing is sent.
  expect(typeof diag.mailQuota, 'MailApp is not authorised for the script').toBe('number');
  // MailApp reports 0, never less, once the day's emails are used up: an alert, so the smoke fails.
  expect(diag.mailQuota, 'daily mail quota exhausted').toBeGreaterThan(0);
  expect(diag.testHooks, 'production must send its emails').toBe(false);
  // The event log reaches Firestore. One failed flush backs off an hour and may be a passing
  // hiccup; a longer backoff means it has failed twice or more in a row.
  expect(diag.eventLog).toMatchObject({ configured: true });
  expect(diag.eventLog.error).toBeUndefined();
  expect(diag.eventLog.backoffMs).toBeLessThanOrEqual(3600_000);
});

test('the CheckIn calendar holds exactly the nights the site shows as taken, and its link shows no details', async () => {
  const calendar = cfg.exports?.checkin ?? '';
  expect(calendar, 'booking-config.json needs exports.checkin').toBeTruthy();
  const account = new GoogleAccount('production', e2e.productionToken);
  // A booking change made a moment ago reaches the calendar with the next rebuild.
  await waitFor('the export calendar to match the availability', async () => {
    const a = await api.availability();
    const nights = exportNights(await exportEvents(calendar, a.from, account)).filter((n) => n >= a.from);
    return JSON.stringify(nights) === JSON.stringify(a.blocked);
  }, 120_000, 10_000);
  for (const ev of await exportEvents(calendar, new Date().toISOString().slice(0, 10), account)) {
    expect(ev.summary).toBe('Blocked');
    expect(ev.description).toBeUndefined();
  }
  // Google serves the link late, so only what it can show is checked, not its nights.
  const ics = await icsText(calendar);
  expect(ics).toContain('BEGIN:VCALENDAR');
  expect(ics).not.toMatch(/^(ATTENDEE|DESCRIPTION|ORGANIZER)/m);
});

test('the published price list is public, and the production web app prices from the same list', async ({ request }) => {
  // What every page reads: the published tab's one cell, with no login. gviz falls back to the
  // first tab when the gid is wrong, which would not parse as a price list.
  const cell = parseCsv(await (await request.get(pricesCsvUrl(cfg))).text())[0]?.[0] ?? '';
  const live = checkPriceList(JSON.parse(cell || 'null'));
  if (!live.ok) throw new Error(`the published price list fails the checks: ${live.error}`);
  expect((await api.diag()).pricesVersion).toBe(live.list.version);
  expect(typeof live.list.base.bride_day_wedding_night, 'the prep day + wedding night price is missing').toBe('number');
  // Entered before the merge (docs/private/bride-combined-package-plan.md). If the owner clears this
  // optional price on purpose, the page says "מחיר בתיאום אישי" and this check is the prompt to confirm it.
  expect(typeof live.list.base.bride_combined, 'the combined package price is missing').toBe('number');
});

test('the live availability check answers, and "להזמנה" without dates asks for them', async ({ page }) => {
  const start = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 201 * 86400000).toISOString().slice(0, 10);
  const res = await api.check(start, end);
  expect(res).toMatchObject({ ok: true });
  expect(typeof res.free).toBe('boolean');
  await page.goto('/');
  await page.locator('#booking').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await page.locator('#booking .booking-bar-continue').click();
  await expect(page.getByRole('alertdialog', { name: 'יש לבחור תאריכים פנויים לפני שממשיכים' })).toBeVisible();
  await expect(page.locator('.booking-request-screen')).not.toBeVisible();
});

test('the owner console at /admin is live and its backend refuses calls without a login', async ({ request }) => {
  const page = await (await request.get('/admin/')).text();
  expect(page).toContain('כניסה למסוף');
  expect(page).toContain(`content="${cfg.webAppUrl}"`);
  expect(page).toContain('noindex');
  expect(await api.consoleWithToken('overview', 'v1-x.forged.token.sig')).toMatchObject({ ok: false, error: 'unauthorized' });
  // Signed with the secret (as tools may call it): read-only. Only the shape is checked; the guest
  // details it holds are not printed.
  const o = await api.console('overview');
  expect(o.ok).toBe(true);
  expect(o.health.staging).toBe(false);
  for (const key of ['requests', 'decisions', 'bookings', 'channels']) expect(Array.isArray(o[key])).toBe(true);
});

test('reCAPTCHA tokens from the live page verify for shorashimstay.com', async ({ page }) => {
  await page.goto('/#booking');
  await page.locator('#booking').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  const token = await recaptchaToken(page, cfg.recaptchaSiteKey);
  expect(token.length).toBeGreaterThan(100);
  // Verification needs the secret, which only the backend config holds; it is read locally, never sent anywhere but Google.
  const secret = (cfg as unknown as { recaptchaSecret: string }).recaptchaSecret;
  const res = await (await fetch('https://www.google.com/recaptcha/api/siteverify', { method: 'POST', body: new URLSearchParams({ secret, response: token }) })).json();
  expect(res).toMatchObject({ success: true, hostname: 'shorashimstay.com', action: 'booking_request' });
  // No check on res.score: it rates this automated browser, not the site, and drops to 0.1 after a few
  // runs in a day. The backend still enforces the threshold for real visitors (recaptchaMinScore).
});

test('the legal pages are live in both languages', async ({ request }) => {
  for (const path of ['/terms/', '/privacy/', '/accessibility/', '/en/terms/', '/en/privacy/', '/en/accessibility/']) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
  }
});

test('the live home page passes the axe accessibility scan', async ({ page }) => {
  const { AxeBuilder } = await import('@axe-core/playwright');
  await page.goto('/');
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
  });
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('iframe[src*="recaptcha"]').analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
});

test('a first visit shows the cookie banner and sends nothing to Meta before a choice', async ({ browser }) => {
  // A fresh context without the saved decline; smoke never accepts, so nothing is ever sent.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const meta: string[] = [];
  page.on('request', (r) => /connect\.facebook\.net|facebook\.com\/tr/.test(r.url()) && meta.push(r.url()));
  await page.goto('https://shorashimstay.com/');
  await expect(page.getByRole('region', { name: 'עוגיות' })).toBeVisible();
  // e2e-lint: allow-sleep proving a negative: nothing reaches Meta in the first seconds without a choice.
  await page.waitForTimeout(3000);
  expect(meta, 'nothing may reach Meta before the visitor accepts').toEqual([]);
  await context.close();
});
