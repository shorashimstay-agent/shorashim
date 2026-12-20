// The owner console's prices screen (admin/index.html, "מחירים") against a fake backend: the layout on
// phones (320 and 390 px), tap targets, the one update form for a single date with its two-night
// total, the preview, conflicts before saving, a stale save, and the form with the keyboard open.
// The staging suite (tests/e2e/console.spec.ts, O14) covers the same against the real backend.
import { expect, test, type Page } from '@playwright/test';
import { addDays, buildPriceList, busySpans, footprintEvent, occupiedSpans, spanConflicts, stayFootprint, stayTypeAllowed } from '../../shared/rules.js';
import { regularBrideDays } from '../e2e/lib/brideDates.js';
import fs from 'node:fs';
import { FAKE_API } from '../../playwright.ci.config';
import { openBooking } from '../e2e/lib/site';

// The console's CSP only lets it call script.google.com, so the fake backend lives at such a URL.
const FAKE = 'https://script.google.com/macros/s/ci-fake/exec';
const TODAY = '2026-11-17';
const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };
const DECEMBER = { id: 'udec2026', name: 'דצמבר 2026', from: '2026-12-01', to: '2026-12-31', weekday: 850, weekend: 1050 };

type Update = { id: string; name: string; from: string; to: string; weekday?: number; weekend?: number; minimum?: number; twoNight?: number };

/** A fake backend for the console: the overview and the price operations, kept in memory. */
type Booked = { stayType: string; checkIn: string; checkOut?: string };

async function fakeConsole(page: Page, { stale = false, copiedId = false, badBase = false, base = BASE as Record<string, number>, today = TODAY, booked = [] as Booked[], requests = [] as unknown[], bookings = [] as unknown[], checkDelayMs = 0 } = {}) {
  const TODAY = today;
  const state = { base: { ...base } as Record<string, number>, updates: [DECEMBER] as Update[], saves: [] as unknown[], token: 1, checks: [] as string[] };
  const bookedEvents = booked.map((b) => footprintEvent(stayFootprint(b.stayType as any, b.checkIn, b.checkOut ?? '')));
  const prices = () => ({
    ok: true, today: TODAY, minimumsEnabled: false, token: `t${state.token}`, updates: state.updates,
    // badBase: perNight typed as "1o50" in the sheet, so the base doesn't read until it is fixed.
    base: badBase && state.base.perNight === BASE.perNight ? null : state.base,
    // As the real reply: every cell as the sheet holds it, and the raw text only for one that doesn't read.
    sheetBase: Object.fromEntries(Object.entries(state.base).map(([k, v]) => [k, badBase && k === 'perNight' && v === BASE.perNight ? '1o50' : String(v)])),
    rawBase: badBase && state.base.perNight === BASE.perNight ? { perNight: '1o50' } : {},
    // copiedId: a pasted row that kept the id of December's row.
    invalidRows: copiedId ? [{ row: 24, id: 'udec2026', code: 'id', reason: 'מזהה שורה חסר או כפול', cells: ['udec2026', 'ינואר', '2027-01-05', '2027-01-10', '900', '', '', ''] }] : [],
    problems: copiedId ? ['שורה 24: מזהה שורה חסר או כפול'] : [], warnings: [], valid: !copiedId, structure: '', status: { valid: true }, notice: null,
    published: buildPriceList(state.base, state.updates, TODAY, false),
  });
  await page.addInitScript((url) => {
    (window as any).CONSOLE_API = url;
    localStorage.setItem('shorashim-console-token', 'ci-session');
  }, FAKE);
  await page.route(`${FAKE}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      // As the real check: by the stay's footprint when the console names the stay (refusing a package
      // that does not suit its date), else every night free.
      const url = new URL(req.url());
      state.checks.push(url.search);
      // checkDelayMs: the first availability answer arrives late, after the owner changed the check.
      if (checkDelayMs && state.checks.length === 1) await new Promise((r) => setTimeout(r, checkDelayMs));
      const stayType = url.searchParams.get('stayType');
      const conflicts = stayType ? spanConflicts(bookedEvents, stayFootprint(stayType as any, url.searchParams.get('checkIn')!, url.searchParams.get('checkOut') ?? '')) : [];
      const reason = stayType ? stayTypeAllowed(stayType, url.searchParams.get('checkIn')!) : '';
      return route.fulfill({ json: { ok: true, free: !conflicts.length && !reason, conflicts, ...(reason ? { reason } : {}) } });
    }
    const body = JSON.parse(req.postData() ?? '{}');
    const args = body.args ?? {};
    if (body.op === 'overview') {
      return route.fulfill({ json: {
        ok: true, today: TODAY, generatedAt: new Date().toISOString(), holdHours: 24, blockReasons: ['אחר'], holdChoices: [24],
        prices: state.base, priceList: prices().published, requests, decisions: [], bookings, channels: [],
        health: { staging: true, mirrorsRefreshedAt: '', pricesVersion: prices().published.version, triggers: [] },
      } });
    }
    if (body.op === 'prices') return route.fulfill({ json: prices() });
    state.saves.push({ op: body.op, args });
    if (stale || args.token !== `t${state.token}`) return route.fulfill({ json: { ok: false, error: 'stale', token: `t${state.token}` } });
    if (body.op === 'addUpdate') state.updates.push({ ...args.update, id: `unew${state.updates.length}abc` });
    if (body.op === 'editUpdate') state.updates = state.updates.map((u) => (u.id === args.update.id ? args.update : u));
    if (body.op === 'removeUpdate') state.updates = state.updates.filter((u) => u.id !== args.id);
    if (body.op === 'saveBase') Object.assign(state.base, args.base);
    state.token++;
    return route.fulfill({ json: { ok: true, valid: true, version: prices().published.version, token: `t${state.token}`, expected: `t${state.token}` } });
  });
  return state;
}

async function openPrices(page: Page) {
  await page.goto('/admin/');
  await page.getByRole('button', { name: 'מחירים' }).click();
  await expect(page.locator('#pb-perNight')).toHaveValue('1050');
  // On a phone the price check is folded into one row: open it, as the owner taps it.
  if ((await page.locator('#pc-fold').getAttribute('open')) === null) await page.locator('#pc-fold summary').click();
}

for (const width of [320, 390]) {
  // Buttons are drawn at 30px with a 44px tap zone (their ::after reaches past the edges); inputs are
  // 34px tall with 16px text.
  test(`the prices screen fits a ${width}px phone: no sideways scroll, tap zones of 44px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await fakeConsole(page);
    await openPrices(page);
    await page.getByRole('button', { name: '＋ הוספת עדכון' }).click();
    await page.locator('#pf-from').fill('2026-12-31');
    await page.locator('#pf-from').blur();
    await expect(page.locator('#pf-night')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll').toBe(true);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('#screen-prices button, #screen-prices input:not([type=checkbox]), nav.tabs button')]
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .map((el) => {
          const h = el.getBoundingClientRect().height;
          if (el.tagName === 'INPUT') return { el: (el as HTMLElement).id, h, min: 34 };
          const after = getComputedStyle(el, '::after');
          const reach = after.content !== 'none' && after.position === 'absolute' ? -(parseFloat(after.top) || 0) - (parseFloat(after.bottom) || 0) : 0;
          return { el: (el as HTMLElement).id || el.textContent?.trim(), h: h + Math.max(0, reach), min: 44 };
        })
        .filter((x) => x.h < x.min - 0.5)
    );
    expect(small, 'tap zones under 44px (inputs under 34px)').toEqual([]);
  });
}

test('New Year\'s Eve as one update: the night price in its weekday column, the two-night total, the preview and an edit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fakeConsole(page);
  await openPrices(page);
  await page.getByRole('button', { name: '＋ הוספת עדכון' }).click();
  await page.locator('#pf-name').fill('סילבסטר');
  await page.locator('#pf-from').fill('2026-12-31');
  await page.locator('#pf-from').blur();
  await expect(page.locator('#pf-to')).toHaveValue('2026-12-31');
  await expect(page.locator('#price-form')).toContainText('31.12.2026 הוא יום חמישי: המחיר נשמר בעמודת ה׳–ש׳');
  await page.locator('#pf-night').fill('1250');
  await page.locator('#pf-two').fill('2100');
  await expect(page.locator('#price-form')).toContainText('עזיבה ב־02.01.2027');
  await expect(page.locator('#pf-preview')).toContainText('₪1,250');
  await expect(page.locator('#pf-preview')).toContainText('₪2,100');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר, והמחירים באתר עודכנו');
  // The form closes, and adding is offered again, with focus on it.
  await expect(page.locator('#price-form')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '＋ הוספת עדכון' })).toBeVisible();
  await expect(page.getByRole('button', { name: '＋ הוספת עדכון' })).toBeFocused();
  expect(state.saves[0]).toMatchObject({ op: 'addUpdate', args: { update: { name: 'סילבסטר', from: '2026-12-31', to: '2026-12-31', weekend: 1250, twoNight: 2100 } } });
  const card = page.locator('.ucard', { hasText: 'סילבסטר' });
  await expect(card).toContainText('₪1,250');
  await expect(card).toContainText('₪2,100');
  // Reopened for editing, with both prices.
  await card.getByRole('button', { name: 'עריכת סילבסטר' }).click();
  await expect(page.locator('#pf-night')).toHaveValue('1250');
  await expect(page.locator('#pf-two')).toHaveValue('2100');
  await page.locator('#pf-night').fill('1300');
  await expect(page.locator('#pf-preview')).toContainText('₪1,300');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  // The price check, from the published list: 3 guests over New Year's.
  await page.locator('#pc-from').fill('2026-12-31');
  await page.locator('#pc-from').blur();
  await page.locator('#pc-to').fill('2027-01-02');
  await page.locator('#pc-to').blur();
  await page.getByRole('button', { name: '3 אורחים' }).click();
  await expect(page.getByRole('button', { name: '3 אורחים' })).toBeFocused();
  await expect(page.locator('#pc-out')).toContainText('₪2,835');
  await expect(page.locator('#pc-out')).toContainText('התאריכים פנויים');
  // Screen readers hear the price and the availability once the owner has changed the check.
  await expect(page.locator('#status')).toContainText('התאריכים פנויים');
});

test('a conflicting range is shown before saving, and a stale screen is refused', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fakeConsole(page, { stale: true });
  await openPrices(page);
  await page.getByRole('button', { name: '＋ הוספת עדכון' }).click();
  await page.locator('#pf-name').fill('חגים');
  await page.locator('#pf-from').fill('2026-12-20');
  await page.locator('#pf-from').blur();
  await page.locator('#pf-to').fill('2027-01-05');
  await page.locator('#pf-to').blur();
  await page.locator('#pf-weekday').fill('900');
  await expect(page.locator('#pf-error')).toContainText('העדכון סותר את "דצמבר 2026"');
  await page.getByRole('button', { name: 'שמירה' }).click();
  expect(state.saves, 'nothing sent').toHaveLength(0);
  // Nested inside December: fine. The fake backend then answers that the sheet changed meanwhile.
  await page.locator('#pf-to').fill('2026-12-27');
  await page.locator('#pf-to').blur();
  await expect(page.locator('#pf-error')).toHaveText('');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(page.locator('#prices-msg')).toContainText('המחירון השתנה מאז שנפתח המסך');
});

test('with the keyboard open (half the height), the error and the save button stay reachable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await fakeConsole(page);
  await openPrices(page);
  await page.getByRole('button', { name: '＋ הוספת עדכון' }).click();
  await page.locator('#pf-from').fill('2027-03-01');
  await page.locator('#pf-from').blur();
  await page.locator('#pf-night').fill('900');
  const save = page.getByRole('button', { name: 'שמירה' });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  await save.click();
  await expect(page.locator('#pf-error')).toContainText('צריך שם לעדכון');
  await page.locator('#pf-error').scrollIntoViewIfNeeded();
  await expect(page.locator('#pf-error')).toBeInViewport();
});

test('a double tap saves once, and typing in the form asks for availability only once per dates', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fakeConsole(page);
  let checks = 0;
  page.on('request', (r) => { if (r.method() === 'GET' && r.url().includes('action=check')) checks++; });
  await openPrices(page);
  await page.locator('#pc-from').fill('2027-02-01');
  await page.locator('#pc-from').blur();
  await expect(page.locator('#pc-out')).toContainText('התאריכים פנויים');
  const before = checks;
  await page.getByRole('button', { name: '＋ הוספת עדכון' }).click();
  await page.locator('#pf-name').pressSequentially('חורף');
  await page.locator('#pf-from').fill('2027-02-01');
  await page.locator('#pf-from').blur();
  await page.locator('#pf-night').pressSequentially('990');
  await expect(page.locator('#pc-out')).toContainText('כולל העדכון שבעריכה');
  expect(checks - before, 'no new availability checks while typing').toBe(0);
  await page.locator('#pb-perNight').fill('1060');
  await page.getByRole('button', { name: 'שמירת מחירי בסיס' }).dblclick();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  expect(state.saves.filter((x: any) => x.op === 'saveBase')).toHaveLength(1);
});

test('switching between one night and a range keeps the price, and a refused save keeps focus on its message', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeConsole(page, { stale: true });
  await openPrices(page);
  await page.getByRole('button', { name: '＋ הוספת עדכון' }).click();
  await page.locator('#pf-name').fill('אביב');
  await page.locator('#pf-from').fill('2027-03-01');
  await page.locator('#pf-from').blur();
  await page.locator('#pf-night').fill('900');
  await page.locator('#pf-to').fill('2027-03-03');
  await page.locator('#pf-to').blur();
  await expect(page.locator('#pf-weekday'), '1.3.2027 is a Monday: its price moves to א׳–ד׳').toHaveValue('900');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(page.locator('#prices-msg')).toContainText('המחירון השתנה');
  await expect(page.locator('#prices-msg')).toBeFocused();
  await expect(page.locator('#pf-weekday'), 'the form keeps the values').toHaveValue('900');
});

test('a row whose id was copied offers no buttons that would act on the original', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeConsole(page, { copiedId: true });
  await openPrices(page);
  const bad = page.locator('.ucard.bad');
  await expect(bad).toContainText('המזהה של השורה יתוקן אוטומטית');
  await expect(bad.getByRole('button')).toHaveCount(0);
});

test('an invalid base value is shown as typed in the sheet and can be fixed back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fakeConsole(page, { badBase: true });
  await page.goto('/admin/');
  await page.getByRole('button', { name: 'מחירים' }).click();
  await expect(page.locator('#pb-perNight')).toHaveValue('');
  await expect(page.locator('#pb-weekendPerNight'), 'the other base values still show').toHaveValue('1200');
  await expect(page.locator('#pb-perNight-raw'), 'what the sheet holds is shown').toContainText('1o50');
  await page.locator('#pb-perNight').fill('1050');
  await page.getByRole('button', { name: 'שמירת מחירי בסיס' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  expect(state.saves.at(-1)).toMatchObject({ op: 'saveBase', args: { base: { perNight: 1050 } } });
});

test('a base save leaves an open update form as it was', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeConsole(page);
  await openPrices(page);
  await page.getByRole('button', { name: '＋ הוספת עדכון' }).click();
  await page.locator('#pf-name').fill('טיוטה');
  await page.locator('#pb-perNight').fill('1060');
  await page.getByRole('button', { name: 'שמירת מחירי בסיס' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  await expect(page.locator('#pf-name')).toHaveValue('טיוטה');
});

test('conflicting updates are marked on their cards by name', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fakeConsole(page);
  state.updates.push({ id: 'uhol0001', name: 'חגים', from: '2026-12-20', to: '2027-01-05', weekday: 900 });
  await page.route('https://script.google.com/macros/s/ci-fake/exec**', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    if (body.op !== 'prices') return route.fallback();
    return route.fulfill({ json: {
      ok: true, today: TODAY, minimumsEnabled: false, token: 't1', base: BASE, updates: state.updates, invalidRows: [], warnings: [], structure: '',
      valid: false, problems: ['העדכונים ״דצמבר 2026״ ו־״חגים״ סותרים'], conflicts: [{ a: 'udec2026', b: 'uhol0001', field: 'weekday' }],
      status: { valid: false }, notice: null, published: buildPriceList(BASE, [DECEMBER], TODAY, false),
    } });
  });
  await openPrices(page);
  await expect(page.locator('.ucard.bad[data-update="udec2026"]')).toContainText('סותר את ״חגים״');
  await expect(page.locator('.ucard.bad[data-update="uhol0001"]')).toContainText('סותר את ״דצמבר 2026״');
});

test('an edit refused as stale reopens with the sheet\'s values, so the next save keeps the change it was refused for', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fakeConsole(page);
  await openPrices(page);
  await page.locator('.ucard', { hasText: 'דצמבר 2026' }).getByRole('button', { name: 'עריכת דצמבר 2026' }).click();
  await page.locator('#pf-name').fill('דצמבר 2026 מעודכן');
  // Meanwhile, someone changes December's weekend price in the sheet.
  state.updates = state.updates.map((u) => (u.id === 'udec2026' ? { ...u, weekend: 1111 } : u));
  state.token++;
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(page.locator('#prices-msg')).toContainText('המחירון השתנה');
  await expect(page.locator('#pf-weekend'), 'the form shows the sheet as it is now').toHaveValue('1111');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  expect(state.saves.at(-1)).toMatchObject({ op: 'editUpdate', args: { update: { id: 'udec2026', weekend: 1111 } } });
});

test('saving one form leaves the other open form able to save', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fakeConsole(page);
  state.updates.push({ id: 'uwin0001', name: 'חורף', from: '2027-02-01', to: '2027-02-05', weekday: 900 });
  await openPrices(page);
  await page.getByRole('button', { name: 'עריכת דצמבר 2026' }).click();
  await page.locator('#pf-name').fill('דצמבר חדש');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'הסרת חורף' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  await page.locator('#pb-perNight').fill('1070');
  await page.getByRole('button', { name: 'שמירת מחירי בסיס' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  await expect(page.locator('#pf-name')).toHaveValue('דצמבר חדש');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await expect(page.locator('#prices-msg')).toContainText('נשמר');
  expect(state.saves.at(-1)).toMatchObject({ op: 'editUpdate', args: { update: { name: 'דצמבר חדש' } } });
});

// The bride packages in the price check (ClickUp z8r3fe82eu, docs/private/bride-combined-package-plan.md).
const israelToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const fixture = JSON.parse(fs.readFileSync('tests/e2e/fixtures/prices.json', 'utf8'));
const WITH_COMBINED = { ...BASE, bride_combined: 3800 };

async function checkPackage(page: Page, type: string, wedding: string) {
  await page.locator(`[data-pc-type="${type}"]`).click();
  await page.locator('#pc-wedding').fill(wedding);
  await page.locator('#pc-wedding').blur();
}

test('the price check offers the bride packages: the wedding date, the package price and its span', async ({ page }) => {
  const state = await fakeConsole(page, { base: WITH_COMBINED });
  await openPrices(page);
  await expect(page.locator('#prices-check [role="group"][aria-label="מסלול"] button')).toHaveCount(6);
  await expect(page.locator('[data-pc-type="couple"]')).toHaveAttribute('aria-pressed', 'true');
  await checkPackage(page, 'bride_combined', '2026-12-10');
  await expect(page.locator('[data-pc-type="bride_combined"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('label[for="pc-wedding"]')).toHaveText('תאריך החתונה');
  await expect(page.locator('#pc-to'), 'one date for a package').toHaveCount(0);
  await expect(page.locator('[data-adults]'), 'no guest choice: a package has a flat price').toHaveCount(0);
  const out = page.locator('#pc-out');
  await expect(out).toContainText('₪3,800');
  await expect(out).toContainText('2 לילות');
  await expect(out).toContainText('הגעה 09.12.2026 15:00 · יציאה 11.12.2026 עד 12:00');
  await expect(out).toContainText('שמור ביומן: 09.12.2026 15:00 עד 11.12.2026 12:00');
  await expect(out).toContainText('התאריך פנוי');
  await expect(out).not.toContainText('כולל העדכון שבעריכה');
  expect(state.checks.at(-1)).toBe('?action=check&start=2026-12-09&end=2026-12-11&stayType=bride_combined&checkIn=2026-12-10&checkOut=');
  // A wedding night is one night from the wedding date.
  await checkPackage(page, 'wedding_night', '2026-12-10');
  await expect(out).toContainText('₪1,150');
  expect(state.checks.at(-1)).toBe('?action=check&start=2026-12-10&end=2026-12-11&stayType=wedding_night&checkIn=2026-12-10&checkOut=2026-12-11');
  // Back to the couple check: its dates and guests come back as they were.
  await page.locator('[data-pc-type="couple"]').click();
  await expect(page.locator('#pc-from')).toBeVisible();
  await expect(page.locator('[data-adults="2"]')).toHaveAttribute('aria-pressed', 'true');
});

test('switching the package speaks the price with its availability', async ({ page }) => {
  await fakeConsole(page, { base: WITH_COMBINED, booked: [{ stayType: 'bride_day', checkIn: '2026-12-09' }] });
  await openPrices(page);
  await checkPackage(page, 'bride_day', '2026-12-10');
  await expect(page.locator('#status')).toHaveText('יום כלה: ₪1,850. התאריך פנוי', { timeout: 10_000 });
  // The date stays; switching the package alone must still say whether it is free.
  await page.locator('[data-pc-type="bride_combined"]').click();
  await expect(page.locator('#status')).toHaveText('המסלול המשולב: ₪3,800. התאריך תפוס', { timeout: 10_000 });
});

test('the price check says "by arrangement" without the package row, and refuses a wedding date of today', async ({ page }) => {
  const state = await fakeConsole(page);
  await openPrices(page);
  await checkPackage(page, 'bride_combined', '2026-12-10');
  await expect(page.locator('#pc-out')).toContainText('מחיר בתיאום אישי');
  const before = state.checks.length;
  await page.locator('#pc-wedding').fill(TODAY);
  await page.locator('#pc-wedding').blur();
  await expect(page.locator('#pc-out')).toContainText('אפשר לבחור תאריך חתונה החל ממחר.');
  await page.locator('#pc-wedding').fill(addDays(TODAY, 366));
  await page.locator('#pc-wedding').blur();
  await expect(page.locator('#pc-out')).toContainText('אפשר להזמין עד שנה מראש.');
  expect(state.checks.length, 'no availability call for a date the form would refuse').toBe(before);
  await page.locator('[data-pc-type="wedding_night"]').click();
  await page.locator('#pc-wedding').fill(TODAY);
  await page.locator('#pc-wedding').blur();
  await expect(page.locator('#pc-out'), 'a wedding night may start today').toContainText('₪1,150');
});

// The console and the booking form give the same answer for the same package and date, against the
// same stays: here a bride's prep day on one day and a couple stay on another.
test('bride combined: the price check matches the booking form for every package', async ({ browser }) => {
  test.setTimeout(420_000);
  const today = israelToday();
  // Four ordinary days (no Friday or holiday eve) from the prep day: the regular packages apply on each.
  const D = addDays(regularBrideDays(addDays(today, 60), 4), 1);
  const booked: Booked[] = [{ stayType: 'bride_day', checkIn: addDays(D, -1) }];
  const events = booked.map((b) => footprintEvent(stayFootprint(b.stayType as any, b.checkIn, b.checkOut ?? '')));
  const cases: [string, string][] = [['bride_combined', D], ['bride_day_wedding_night', D], ['bride_night_day', D], ['bride_day', D], ['bride_combined', addDays(D, 2)], ['wedding_night', D]];
  for (const [type, wedding] of cases) {
    // The form, on the site with the fixture prices.
    const site = await browser.newPage();
    await site.route('https://www.google.com/recaptcha/**', (route) => route.fulfill({ contentType: 'text/javascript', body: 'window.grecaptcha = { ready: (f) => f(), execute: () => Promise.resolve("ci-token") };' }));
    await site.route(`${FAKE_API}**`, (route) => {
      const url = new URL(route.request().url());
      const from = today;
      if (url.searchParams.get('action') === 'check') {
        const st = url.searchParams.get('stayType');
        const conflicts = st ? spanConflicts(events, stayFootprint(st as any, url.searchParams.get('checkIn')!, url.searchParams.get('checkOut') ?? '')) : [];
        return route.fulfill({ json: { ok: true, free: !conflicts.length, conflicts, from, to: addDays(from, 366), blocked: [], busy: busySpans(events, from, addDays(from, 366)), occupied: occupiedSpans(events, from, addDays(from, 366)) } });
      }
      return route.fulfill({ json: { ok: true, from, to: addDays(from, 365), blocked: [], busy: busySpans(events, from, addDays(from, 365)), occupied: occupiedSpans(events, from, addDays(from, 365)) } });
    });
    // A wedding night is on the home page's form; the bride packages on the bride page's.
    if (type === 'wedding_night') await openBooking(site);
    else await site.goto('/#bride-page');
    const booking = site.locator('#booking');
    await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
    await booking.locator(`[data-stay-type="${type}"]`).click();
    // The form either greys the date out in its calendar or, once asked, says it is taken.
    const days = type === 'wedding_night' ? [wedding, addDays(wedding, 1)] : [wedding];
    let formTaken = false;
    for (const d of days) {
      const panel = site.locator('#booking .booking-bar-dates');
      if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator('summary').click();
      const cell = site.locator(`.shorashim-calendar [data-day="${d}"]`);
      for (let i = 0; i < 14 && !(await cell.isVisible()); i++) await site.locator('.shorashim-calendar .rdp-button_next').click();
      const button = cell.locator('button');
      if (await button.isDisabled()) { formTaken = true; break; }
      await button.click();
    }
    let formPrice: string | null = null;
    if (!formTaken) {
      const taken = site.getByRole('alertdialog', { name: 'המועד שבחרת אינו פנוי.' });
      const screen = site.locator('.booking-request-screen .quote-total');
      // Picking a check-out date can open the next step by itself; otherwise "להזמנה" does.
      await site.waitForTimeout(1500);
      if (!(await taken.or(screen).isVisible())) await booking.locator('.booking-bar-continue').click();
      await expect(taken.or(screen)).toBeVisible();
      formTaken = await taken.isVisible();
      if (!formTaken) formPrice = (await screen.textContent())!.replace(/[^\d]/g, '') || null;
    }
    await site.close();
    // The console, with the same prices and the same stays.
    const admin = await browser.newPage();
    await fakeConsole(admin, { base: fixture.base, today, booked });
    await admin.goto('/admin/');
    await admin.getByRole('button', { name: 'מחירים' }).click();
    await checkPackage(admin, type, wedding);
    const out = admin.locator('#pc-out');
    await expect(admin.locator('#pc-avail')).toHaveText(/התאריך (פנוי|תפוס)/);
    const consoleTaken = (await admin.locator('#pc-avail').textContent()) === 'התאריך תפוס';
    expect(consoleTaken, `${type} on ${wedding}: the console and the form agree on availability`).toBe(formTaken);
    if (!formTaken) expect((await out.locator('b').first().textContent())!.replace(/[^\d]/g, ''), `${type} on ${wedding}: the same price`).toBe(formPrice);
    await admin.close();
  }
});

test('a stale availability answer for an earlier package choice is dropped', async ({ page }) => {
  // The first answer (the combined package on a taken date) arrives after the owner moved on.
  const D = '2026-12-10';
  await fakeConsole(page, { base: WITH_COMBINED, booked: [{ stayType: 'bride_day', checkIn: '2026-12-09' }], checkDelayMs: 3000 });
  await openPrices(page);
  await checkPackage(page, 'bride_combined', D);
  await checkPackage(page, 'bride_combined', '2026-12-20');
  await expect(page.locator('#pc-avail')).toHaveText('התאריך פנוי');
  await page.waitForTimeout(3500);
  await expect(page.locator('#pc-avail'), 'the late answer for the 10th does not overwrite the 20th').toHaveText('התאריך פנוי');
});

test('a combined request shows its wedding date and two nights; over held nights, the phone booking offers only the packages arriving that morning', async ({ page }) => {
  const D = '2026-12-10';
  const request = {
    id: 'req-combined', ref: 'SH-CI001', holding: true, holdUntil: new Date(Date.now() + 20 * 3600000).toISOString(), stayType: 'bride_combined',
    stayLabel: 'לילה לפני + יום התארגנות + ליל כלולות', checkIn: D, checkOut: '2026-12-11', start: '2026-12-09', end: '2026-12-11', nights: 2,
    held: ['2026-12-09', '2026-12-10'], adults: 2, participants: 5, name: 'כלה בדיקה', phone: '0501234567', email: '', notes: '', estimate: 3800, conflicts: [],
  };
  await fakeConsole(page, { base: WITH_COMBINED, requests: [request] });
  await page.goto('/admin/');
  // The request's details are in its frame (the row shows two lines).
  await page.locator('#pending [data-request-id="req-combined"]').getByRole('button', { name: 'כלה בדיקה' }).click();
  const card = page.locator('#request-frame [data-request-id="req-combined"]');
  await expect(card).toContainText('תאריך החתונה');
  await expect(card).toContainText('2 לילות');
  await expect(card).toContainText('5 משתתפי יום');
  await expect(card).toContainText('לילה לפני + יום התארגנות + ליל כלולות');
  // Over the nights it holds, the console offers a phone booking of a bride package arriving on the
  // wedding morning (a prep day may follow another); every package arriving at 15:00 the day before
  // takes the held night.
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  await page.locator('#block-start').click();
  const day = async (date: string) => {
    const cell = page.locator(`[data-date="${date}"]`);
    for (let i = 0; i < 14 && !(await cell.count()); i++) await page.getByRole('button', { name: 'החודש הבא' }).click();
    return cell;
  };
  await (await day('2026-12-09')).click();
  await (await day('2026-12-11')).click();
  await page.locator('[data-block="continue-phone"]').click();
  await expect(page.locator('#block-panel [data-choice="stayType"][data-value="bride_day"]')).toBeVisible();
  await expect(page.locator('#block-panel [data-choice="stayType"][data-value="bride_day"]'), 'the first that fits is chosen').toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#block-panel [data-choice="stayType"][data-value="bride_day_wedding_night"]')).toBeVisible();
  for (const type of ['bride_night_day', 'bride_combined', 'couple', 'bride_friday', 'bride_friday_wedding_night']) {
    await expect(page.locator(`#block-panel [data-choice="stayType"][data-value="${type}"]`), `${type} can't fit over a held night`).toHaveCount(0);
  }
  // The ordinary phone booking, over free nights, does offer it.
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="cancel"]').click();
  await page.locator('#block-start').click();
  await (await day('2026-12-20')).click();
  await (await day('2026-12-22')).click();
  await page.locator('[data-block="continue"]').click();
  await page.locator('#block-panel [data-choice="kind"]', { hasText: 'הזמנה ידנית' }).click();
  await expect(page.locator('#block-panel [data-choice="stayType"][data-value="bride_combined"]')).toBeVisible();
});

// P2: the Friday packages in the console (ClickUp z8r3feb5cv).
test('the price check offers the Friday packages only for a Friday wedding, priced from their rows, with their hours', async ({ page }) => {
  const state = await fakeConsole(page, { base: WITH_COMBINED });
  await openPrices(page);
  const types = () => page.locator('#prices-check [data-pc-type]').evaluateAll((els) => els.map((e) => e.getAttribute('data-pc-type')));
  expect(await types(), 'no Friday package without a wedding date').toEqual(['couple', 'bride_day', 'bride_night_day', 'wedding_night', 'bride_day_wedding_night', 'bride_combined']);
  await checkPackage(page, 'bride_day', '2026-12-11');
  expect(await types(), 'a Friday: the Friday packages replace the regular bride ones').toEqual(['couple', 'wedding_night', 'bride_friday', 'bride_friday_wedding_night']);
  await expect(page.locator('[data-pc-type="bride_friday"]'), 'the prep day became the Friday package').toHaveAttribute('aria-pressed', 'true');
  const out = page.locator('#pc-out');
  await expect(out).toContainText('₪2,650', { timeout: 10_000 });
  await expect(out).toContainText('הגעה 10.12.2026 15:00 · יציאה 11.12.2026 11:00');
  await expect(out).not.toContainText('אין כניסה נוספת');
  expect(state.checks.at(-1)).toBe('?action=check&start=2026-12-10&end=2026-12-12&stayType=bride_friday&checkIn=2026-12-11&checkOut=');
  await page.locator('[data-pc-type="bride_friday_wedding_night"]').click();
  await expect(out).toContainText('₪3,800');
  await expect(out).toContainText('הגעה 10.12.2026 15:00 · יציאה 12.12.2026 עד 12:00');
  // Back to a Wednesday: the regular counterpart.
  await page.locator('#pc-wedding').fill('2026-12-16');
  await page.locator('#pc-wedding').blur();
  await expect(page.locator('[data-pc-type="bride_combined"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-pc-type="bride_day"]').click();
  await expect(out).toContainText('התארגנות 16.12.2026 08:00–16:00');
  await expect(out).toContainText('· אין כניסה נוספת באותו יום');
});

test('the base prices say which rows also price a Friday package', async ({ page }) => {
  await fakeConsole(page, { base: WITH_COMBINED });
  await openPrices(page);
  await expect(page.locator('#pb-bride_night_day-friday')).toHaveText('מתמחר גם את מסלול שישי');
  await expect(page.locator('#pb-bride_combined-friday')).toHaveText('מתמחר גם את מסלול שישי');
  await expect(page.locator('[id$="-friday"]')).toHaveCount(2);
});

test('the manual booking offers the Friday packages only for a Friday wedding; over a held Friday it says none fits', async ({ page }) => {
  const held = {
    id: 'req-thu', ref: 'SH-CI002', holding: true, holdUntil: new Date(Date.now() + 20 * 3600000).toISOString(), stayType: 'couple',
    stayLabel: 'אירוח זוגי בוטיק', checkIn: '2026-12-10', checkOut: '2026-12-11', start: '2026-12-10', end: '2026-12-11', nights: 1,
    held: ['2026-12-10'], adults: 2, participants: 0, name: 'זוג בדיקה', phone: '0501234567', email: '', notes: '', estimate: 1200, conflicts: [],
  };
  await fakeConsole(page, { base: WITH_COMBINED, requests: [held] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  const day = async (date: string) => {
    const cell = page.locator(`[data-date="${date}"]`);
    for (let i = 0; i < 14 && !(await cell.count()); i++) await page.getByRole('button', { name: 'החודש הבא' }).click();
    return cell;
  };
  const choices = () => page.locator('#block-panel [data-choice="stayType"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-value')));
  // Free nights for a Friday wedding (11.12.2026): the couple stay, the wedding night and the Friday packages.
  await page.locator('#block-start').click();
  await (await day('2026-12-17')).click();
  await (await day('2026-12-19')).click();
  await page.locator('[data-block="continue"]').click();
  await page.locator('#block-panel [data-choice="kind"]', { hasText: 'הזמנה ידנית' }).click();
  expect(await choices(), 'a Friday wedding (18.12.2026): the Friday packages only').toEqual(['couple', 'wedding_night', 'bride_friday', 'bride_friday_wedding_night']);
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="cancel"]').click();
  // Over the held Thursday night, for a Friday wedding: nothing arriving that morning can be booked on a Friday.
  await page.locator('#block-start').click();
  await (await day('2026-12-10')).click();
  await (await day('2026-12-12')).click();
  await page.locator('[data-block="continue-phone"]').click();
  await expect(page.locator('#bf-stay-none')).toHaveText('אין מסלול כלה פנוי בתאריך הזה.');
  expect(await choices()).toEqual([]);
});

test('the base prices\' short labels carry their full names for screen readers', async ({ page }) => {
  await fakeConsole(page, { base: WITH_COMBINED });
  await openPrices(page);
  for (const [name, id] of [['א׳–ד׳ · לינה זוגית, ללילה, ₪', 'pb-perNight'], ['ה׳–ש׳ · לינה זוגית, ללילה, ₪', 'pb-weekendPerNight'], ['אורח שלישי, % מהלינה', 'pb-thirdGuestPercent'], ['המסלול המשולב · למסלול, ₪', 'pb-bride_combined']]) {
    await expect(page.getByRole('spinbutton', { name, exact: true })).toHaveAttribute('id', id);
  }
  await expect(page.locator('label[for="pb-perNight"]')).toBeVisible();
});
