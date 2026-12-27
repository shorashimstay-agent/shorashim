import { expect, test, type Page } from '@playwright/test';
import { addDays, blockedNights, buildPriceList, footprintConflicts, footprintEvent, busySpans, occupiedSpans, stayFootprint, stayNights, stayRange, stayTypeAllowed, validateBlock } from '../../shared/rules.js';

// The manual booking in the console (ClickUp z8r3fefyh3): the package first, then its dates; a bride
// package takes the wedding date alone. The fake web app checks and saves by the real shared rules.
// The one host the page may reach (its Content-Security-Policy).
const FAKE = 'https://script.google.com/macros/s/ci-fake/exec';
const TODAY = '2026-12-01';
const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750, bride_combined: 3800 };
type Stay = { stayType: string; wedding: string; name?: string };
type Opts = { booked?: Stay[]; hold?: [string, string]; check?: (n: number) => Promise<'fail' | void> | 'fail' | void; hidden?: Stay[]; request?: Stay };

const footprint = (s: Stay) => footprintEvent(stayFootprint(s.stayType as any, s.wedding, ''));
function item(s: Stay, id: string) {
  const fp = stayFootprint(s.stayType as any, s.wedding, ''), range = stayRange(s.stayType as any, s.wedding, '');
  return {
    id, ref: id, kind: 'phone', source: 'console', stayType: s.stayType, stayLabel: s.stayType, checkIn: s.wedding, checkOut: range.end, ...range, nights: stayNights(s.stayType as any, s.wedding, ''),
    held: blockedNights([footprintEvent(fp)], addDays(s.wedding, -3), addDays(s.wedding, 3)), stay: { start: fp.start, end: fp.end }, name: s.name ?? 'נועה', phone: '0501234567', email: '', adults: 2, participants: 0, estimate: 1000, notes: '', conflicts: [],
  };
}

async function open(page: Page, opts: Opts = {}) {
  const saved: any[] = [], checks: URLSearchParams[] = [], errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((url) => {
    (window as any).CONSOLE_API = url;
    localStorage.setItem('shorashim-console-token', 'ci-session');
  }, FAKE);
  const hold = opts.hold ? { id: 'hold-1', kind: 'hold', source: 'console', start: opts.hold[0], end: opts.hold[1], nights: 1, held: blockedNights([{ allDay: true, start: opts.hold[0], end: opts.hold[1] }], TODAY, '2027-06-01'), stay: null, holder: 'מאיה', blockNote: '', reopenable: true, expiresAt: new Date(Date.now() + 9e7).toISOString() } : null;
  const clashes = (stayType: string, checkIn: string, checkOut: string) => {
    const events = [...(opts.booked ?? []), ...(opts.hidden ?? []), ...(opts.request ? [opts.request] : [])].map(footprint);
    return footprintConflicts(busySpans(events, TODAY, '2027-12-01'), occupiedSpans(events, TODAY, '2027-12-01'), stayFootprint(stayType as any, checkIn, checkOut));
  };
  await page.route(`${FAKE}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      const q = new URL(req.url()).searchParams;
      checks.push(q);
      if ((await opts.check?.(checks.length)) === 'fail') return route.abort();
      // As the web app: the public check does not know a night taken since its last copy (`hidden`).
      const events = [...(opts.booked ?? []), ...(opts.request ? [opts.request] : [])].map(footprint);
      const conflicts = footprintConflicts(busySpans(events, TODAY, '2027-12-01'), occupiedSpans(events, TODAY, '2027-12-01'), stayFootprint(q.get('stayType') as any, q.get('checkIn')!, ''));
      return route.fulfill({ json: { ok: true, free: !conflicts.length && !stayTypeAllowed(q.get('stayType')!, q.get('checkIn')!), conflicts } });
    }
    const body = JSON.parse(req.postData() ?? '{}');
    if (body.op === 'overview') {
      const priceList = buildPriceList(BASE, [], TODAY, false);
      return route.fulfill({ json: {
        ok: true, today: TODAY, generatedAt: new Date().toISOString(), holdHours: 24, blockReasons: ['אחר'], holdChoices: [24], prices: BASE, priceList,
        requests: opts.request ? [{ ...item(opts.request, 'req-1'), holding: true, holdUntil: new Date(Date.now() + 7e7).toISOString() }] : [], decisions: [], channels: [],
        bookings: [...(opts.booked ?? []).map((s, i) => item(s, `b${i}`)), ...(hold ? [hold] : [])], health: { staging: true, mirrorsRefreshedAt: '', pricesVersion: priceList.version, triggers: [] },
      } });
    }
    if (body.op !== 'block') return route.fulfill({ json: { ok: false, error: 'bad_request' } });
    const a = body.args, v = validateBlock(a, TODAY);
    saved.push(a);
    if (!v.ok) return route.fulfill({ json: { ok: false, error: 'invalid', fields: (v as any).errors } });
    if (a.kind !== 'phone') return route.fulfill({ json: { ok: true, kind: a.kind, id: 'c1', start: a.start, end: a.end, nights: v.value.nights, snapshot: true } });
    const nights = a.weddingDate ? clashes(a.stayType, a.weddingDate, '') : clashes(a.stayType, a.start, a.end);
    if (nights.length) return route.fulfill({ json: { ok: false, error: 'unavailable', nights } });
    const fp = stayFootprint(a.stayType, a.weddingDate || a.start, a.end);
    return route.fulfill({ json: { ok: true, kind: 'phone', id: 'p1', ref: '1003', start: a.start, end: a.end, stay: { start: fp.start, end: fp.end }, nights: stayNights(a.stayType, a.start, a.end), snapshot: true, invited: false } });
  });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  await expect(page.locator('#cal [data-date]').first()).toBeVisible();
  return { saved, checks, errors };
}
async function day(page: Page, date: string) {
  const cell = page.locator(`#cal [data-date="${date}"]`);
  for (let i = 0; i < 14 && !(await cell.count()); i++) await page.getByRole('button', { name: 'החודש הבא' }).click();
  return cell;
}
const pack = (page: Page, type: string) => page.locator(`#block-panel [data-choice="stayType"][data-value="${type}"]`).click();
async function book(page: Page, type: string, wedding: string) {
  await page.locator('#book-start').click();
  await pack(page, type);
  await (await day(page, wedding)).click();
}
async function save(page: Page) {
  await page.locator('#bf-name').fill('דנה לוי');
  await page.locator('#bf-phone').fill('0501234567');
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
}
async function axe(page: Page) {
  const { AxeBuilder } = await import('@axe-core/playwright');
  const result = await new AxeBuilder({ page }).include('#screen-calendar').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}

test('each bride package is booked from its wedding date alone, a Friday or holiday eve by its Friday package', async ({ page }) => {
  const { saved, errors } = await open(page);
  // A Monday; Friday 29.1.2027; a holiday eve, Wednesday 21.4.2027.
  const cases: [string, string, string][] = [
    ['bride_day', '2027-01-25', 'bride_day'], ['bride_night_day', '2027-01-25', 'bride_night_day'], ['bride_day_wedding_night', '2027-01-25', 'bride_day_wedding_night'], ['bride_combined', '2027-01-25', 'bride_combined'],
    ['bride_day', '2027-01-29', 'bride_friday'], ['bride_combined', '2027-01-29', 'bride_friday_wedding_night'], ['bride_night_day', '2027-04-21', 'bride_friday'],
  ];
  for (const [type, wedding, stayType] of cases) {
    await book(page, type, wedding);
    await expect(page.locator('#bf-avail')).toHaveText('התאריך פנוי');
    await expect(page.locator('#bf-friday')).toHaveCount(stayType === type ? 0 : 1);
    await save(page);
    await expect(page.locator('#block-result')).toContainText('נשמרה');
    expect(saved.at(-1)).toMatchObject({ kind: 'phone', stayType, start: addDays(wedding, -1), end: addDays(wedding, 1), weddingDate: wedding });
    await page.locator('[data-block="done"]').click();
    await expect(page.locator('#book-start')).toBeFocused();
  }
  expect(errors).toEqual([]);
});

test('the night before + prep day of the 24th to the 25th reads as one night all the way, on a phone too', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await open(page);
  await page.locator('#book-start').click();
  await expect(page.locator('#block-panel [data-choice="stayType"]')).toHaveCount(6);
  await expect(page.locator('#block-panel [data-choice="stayType"]').first()).toBeFocused();
  await axe(page);
  await page.locator('#block-panel [data-value="bride_night_day"]').press('Enter');
  await expect(page.locator('#select-bar')).toContainText('לחצי על תאריך החתונה');
  await (await day(page, '2027-01-25')).press('Enter');
  const form = page.locator('#block-form');
  await expect(form.locator('h3')).toHaveText('לילה לפני + יום כלה · לילה אחד');
  await expect(form).toContainText('הגעה 24.01.2027 15:00 · יציאה 25.01.2027 16:00');
  await expect(form).toContainText('ליל ב׳ 25.1: חסום אחרי התארגנות (אוטומטי)');
  await expect(page.locator('[data-date="2027-01-24"]')).toHaveClass(/sel/);
  await expect(page.locator('[data-date="2027-01-25"]')).not.toHaveClass(/sel/);
  await expect(page.locator('[data-date="2027-01-25"]')).toHaveAttribute('aria-label', /ייחסם אוטומטית · תאריך החתונה/);
  await axe(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.locator('#bf-name').fill('דנה לוי');
  await page.locator('#bf-phone').fill('0501234567');
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await expect(page.locator('#block-panel .confirm')).toContainText('לילה אחד');
  await expect(page.locator('#block-panel')).not.toContainText('2 לילות');
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('לילה אחד');
});

test('another date or package keeps the details and the first choice; a package change clears a typed price', async ({ page }) => {
  await open(page);
  await book(page, 'bride_day', '2027-01-29');
  await expect(page.locator('#block-form h3')).toContainText('לילה לפני + התארגנות בשישי');
  await page.locator('#bf-name').fill('דנה לוי');
  await page.locator('#bf-price').fill('5000');
  await page.locator('[data-block="back"]').click();
  await expect(page.locator('[data-date="2027-01-29"]')).toBeFocused();
  await (await day(page, '2027-01-25')).click();
  await expect(page.locator('#block-form h3'), 'back to the prep day she chose').toHaveText('יום כלה · ללא לינה');
  await expect(page.locator('#bf-price')).toHaveValue('1850');
  await expect(page.locator('#bf-name')).toHaveValue('דנה לוי');
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="package"]').click();
  await pack(page, 'bride_combined');
  await expect(page.locator('#block-form h3'), 'the wedding date stays').toContainText('המסלול המשולב · 2 לילות');
  await expect(page.locator('#bf-name')).toHaveValue('דנה לוי');
});

test('consecutive prep days fit; a taken date is named and can still be changed; the save decides', async ({ page }) => {
  const { saved } = await open(page, { booked: [{ stayType: 'bride_day', wedding: '2027-01-25' }] });
  await book(page, 'bride_day', '2027-01-26');
  await expect(page.locator('#bf-avail'), 'the morning after another prep day').toHaveText('התאריך פנוי');
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="package"]').click();
  await pack(page, 'bride_night_day');
  await expect(page.locator('#bf-avail'), 'no arrival at 15:00 on a prep day').toContainText('התאריך תפוס (הלילה של ב׳ 25.1)');
  await expect(page.locator('[data-date="2027-01-25"]')).toHaveClass(/clash/);
  await axe(page);
  await save(page);
  await expect(page.locator('#block-panel .warnbox')).toContainText('ההזמנה לא נשמרה: התאריך כבר תפוס (הלילה של ב׳ 25.1)');
  await (await day(page, '2027-01-28')).click();
  await expect(page.locator('#bf-name'), 'the details stay').toHaveValue('דנה לוי');
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('נשמרה');
  expect(saved).toHaveLength(2);
  expect(saved[0].requestId).not.toBe(saved[1].requestId);
});

test('a refused save leads to the pending request that holds the date', async ({ page }) => {
  await open(page, { request: { stayType: 'bride_combined', wedding: '2027-01-25', name: 'כלה ממתינה' } });
  await book(page, 'bride_combined', '2027-01-25');
  await save(page);
  await page.locator('[data-block="open-request"]').click();
  await expect(page.locator('#rqx-title')).toHaveText('כלה ממתינה');
  await page.keyboard.press('Escape');
  await expect(page.locator('#book-start')).toBeFocused();
});

test('a failed check says so and the booking can be saved; a late answer for an earlier date is dropped', async ({ page }) => {
  let release = () => {};
  const late = new Promise<void>((r) => { release = r; });
  await open(page, { booked: [{ stayType: 'bride_combined', wedding: '2027-01-25' }], check: (n) => (n === 1 ? late : n === 3 ? 'fail' : undefined) });
  await book(page, 'bride_combined', '2027-01-25');
  await expect(page.locator('#bf-avail')).toHaveText('בודקים זמינות…');
  await page.locator('[data-block="back"]').click();
  await (await day(page, '2027-01-20')).click();
  await expect(page.locator('#bf-avail')).toHaveText('התאריך פנוי');
  await page.locator('#bf-name').fill('דנה');
  const answered = page.waitForResponse((r) => r.url().includes('checkIn=2027-01-25'));
  release();
  await answered;
  await page.waitForTimeout(200);
  await expect(page.locator('#bf-avail')).toHaveText('התאריך פנוי');
  await expect(page.locator('#bf-name')).toHaveValue('דנה');
  await page.locator('[data-block="back"]').click();
  await (await day(page, '2027-01-19')).click();
  await expect(page.locator('#bf-avail')).toContainText('לא ניתן לבדוק זמינות כרגע');
  await save(page);
  await expect(page.locator('#block-result')).toContainText('נשמרה');
});

test('a temporary hold becomes a bride booking: one night suggests the day after, a longer one says what opens', async ({ page }) => {
  const { saved, checks } = await open(page, { hold: ['2027-01-24', '2027-01-25'] });
  await (await day(page, '2027-01-24')).click();
  await page.locator('[data-day="convert"]').click();
  await pack(page, 'bride_night_day');
  await expect(page.locator('#bf-plan')).toContainText('תאריך החתונה: ב׳ 25.1');
  await expect(page.locator('#bf-avail')).toHaveText('הזמינות תיבדק בשמירה');
  await expect(page.locator('#bf-opened')).toHaveCount(0);
  expect(checks, 'the public check would count the hold itself').toHaveLength(0);
  await save(page);
  await expect(page.locator('#block-result')).toContainText('נשמרה');
  expect(saved[0]).toMatchObject({ replaceId: 'hold-1', stayType: 'bride_night_day', weddingDate: '2027-01-25' });
});

test('a longer hold: a bride package names the nights that open, a couple stay keeps them all', async ({ page }) => {
  const { saved } = await open(page, { hold: ['2027-01-24', '2027-01-28'] });
  await (await day(page, '2027-01-24')).click();
  await page.locator('[data-day="convert"]').click();
  await pack(page, 'bride_combined');
  await expect(page.locator('#bf-opened')).toContainText('ג׳ 26.1, ד׳ 27.1');
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="package"]').click();
  await pack(page, 'couple');
  await expect(page.locator('#block-form h3')).toHaveText('חופשה זוגית · 4 לילות');
  await save(page);
  await expect(page.locator('#block-result')).toContainText('נשמרה');
  expect(saved[0]).toMatchObject({ replaceId: 'hold-1', stayType: 'couple', start: '2027-01-24', end: '2027-01-28' });
});

test('couple nights: taken ones stop, free ones open the details; "+ טלפונית" starts at the packages', async ({ page }) => {
  await open(page, { booked: [{ stayType: 'bride_combined', wedding: '2027-01-25' }] });
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bk-phone').click();
  await pack(page, 'couple');
  await (await day(page, '2027-01-23')).click();
  await (await day(page, '2027-01-25')).click();
  await expect(page.locator('#block-panel .warnbox')).toContainText('חלק מהלילות תפוסים');
  await expect(page.locator('[data-block="trim"]')).toHaveCount(0);
  await page.locator('[data-block="restart"]').click();
  await (await day(page, '2027-01-27')).click();
  await (await day(page, '2027-01-29')).click();
  await expect(page.locator('#block-form h3')).toHaveText('חופשה זוגית · 2 לילות');
  await page.locator('[data-block="back"]').click();
  await page.locator('#select-bar [data-block="cancel"]').click();
  await expect(page.locator('#book-start')).toBeFocused();
});

test('closing dates offers no booking and still trims to the free nights', async ({ page }) => {
  const { saved } = await open(page, { booked: [{ stayType: 'bride_combined', wedding: '2027-01-25' }] });
  await page.locator('#block-start').click();
  await (await day(page, '2027-01-22')).click();
  await (await day(page, '2027-01-25')).click();
  await page.locator('[data-block="trim"]').click();
  await page.locator('[data-block="continue"]').click();
  await expect(page.locator('#block-panel [data-choice="kind"]')).toHaveCount(2);
  await expect(page.locator('#block-panel [data-choice="stayType"]')).toHaveCount(0);
  await page.locator('#block-form button[type="submit"]').click();
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('התאריכים נסגרו');
  expect(saved[0]).toMatchObject({ kind: 'block', start: '2027-01-22', end: '2027-01-24' });
  await page.locator('[data-block="done"]').click();
  await expect(page.locator('#block-start')).toBeFocused();
});

test('the calendar says which nights a bride package only keeps', async ({ page }) => {
  await open(page, { booked: [{ stayType: 'bride_night_day', wedding: '2027-01-25', name: 'נועה כהן' }], request: { stayType: 'bride_day', wedding: '2027-01-20', name: 'רות לוי' } });
  const cell = await day(page, '2027-01-25');
  await expect(cell).toHaveText(/חסום/);
  await expect(cell).toHaveAttribute('aria-label', /נועה כהן.*חסום אחרי התארגנות/);
  await expect(page.locator('[data-date="2027-01-24"]')).toHaveText(/נועה/);
  await expect(page.locator('[data-date="2027-01-19"]')).toHaveAttribute('aria-label', /רות לוי.*חסום לפני התארגנות/);
  await cell.click();
  await expect(page.locator('#day-panel')).toContainText('חסום אחרי התארגנות');
});
