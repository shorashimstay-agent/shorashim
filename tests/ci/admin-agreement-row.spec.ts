// The bride agreement on the booking list row (admin/index.html agreementRowLine / agreementRowButton,
// owner 19.12.2026): the state on every bride booking's row, and "שליחת הסכם" that opens the card at the
// agreement's preview without sending anything. Against a fake backend; accessibility checked with axe.
// The staging suite (tests/e2e/agreement.spec.ts) covers the real send.
import { expect, test, type Page } from '@playwright/test';
import { buildPriceList } from '../../shared/rules.js';

const FAKE = 'https://script.google.com/macros/s/ci-fake/exec';
const TODAY = '2026-12-19';
const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };

function bride(extra: Record<string, unknown> = {}) {
  return {
    id: 'b-1', title: 'שורשים · כלה בדיקה', kind: 'website', source: 'website', start: '2027-01-12', end: '2027-01-14', nights: 2, held: ['2027-01-12', '2027-01-13'],
    stay: { start: '2027-01-12T17:30', end: '2027-01-14T16:00' }, stayType: 'bride_combined', stayLabel: 'משולב', adults: 2, participants: 3,
    name: 'כלה בדיקה', phone: '0507654321', email: 'bride@example.com', notes: '', estimate: 3800, priceNow: 3800, priceAgreed: true, ref: 'SH-ROW01',
    cancellable: true, whatsapp: 'https://wa.me/972507654321?text=x', summaryPending: false, agreement: '', ...extra,
  };
}

async function fakeConsole(page: Page, bookings: Array<Record<string, unknown>>, status: Record<string, Record<string, unknown>> = {}, slowStatus = '') {
  const calls: Array<{ op: string; id: string }> = [];
  const sent = new Set<string>();
  await page.addInitScript((url) => {
    (window as any).CONSOLE_API = url;
    localStorage.setItem('shorashim-console-token', 'ci-session');
    localStorage.setItem('shorashim-console-name', 'שרי');
  }, FAKE);
  await page.route(`${FAKE}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { ok: true, free: true, conflicts: [] } });
    const body = JSON.parse(req.postData() ?? '{}');
    if (body.op === 'overview') {
      const priceList = buildPriceList(BASE, [], TODAY, false);
      return route.fulfill({ json: {
        ok: true, today: TODAY, generatedAt: new Date().toISOString(), holdHours: 24, blockReasons: ['אחר'], holdChoices: [24],
        prices: BASE, priceList, requests: [], decisions: [], bookings, channels: [],
        health: { staging: true, mirrorsRefreshedAt: '', pricesVersion: priceList.version, triggers: [] },
      } });
    }
    calls.push({ op: body.op, id: body.id });
    const b = bookings.find((x) => x.id === body.id || x.ref === body.args?.ref);
    if (body.op === 'getBooking') return route.fulfill({ json: { ok: true, booking: { ...b, kind: 'booking', payments: [], payable: false } } });
    if (body.op === 'getHistory') return route.fulfill({ json: { ok: true, history: { rows: [], cut: false } } });
    if (body.op === 'agreementStatus') {
      if (slowStatus && body.id === slowStatus) await new Promise((r) => setTimeout(r, 1500));
      if (sent.has(body.id)) return route.fulfill({ json: { ok: true, agreement: { state: 'waiting', label: 'ממתין לחתימה', invite: 'emailed', sentAt: new Date().toISOString() }, eligible: true, why: '', needWedding: false } });
      return route.fulfill({ json: { ok: true, agreement: { state: 'none', label: 'לא נשלח' }, eligible: true, why: '', needWedding: false, ...(status[body.id] || {}) } });
    }
    if (body.op === 'agreementCancel') {
      sent.delete(body.id);
      status[body.id] = { agreement: { state: 'cancelled', label: 'בוטל' } };
      return route.fulfill({ json: { ok: true, state: 'cancelled' } });
    }
    if (body.op === 'agreementSend') {
      sent.add(body.id);
      return route.fulfill({ json: { ok: true, state: 'waiting', invite: 'emailed', whatsapp: 'https://wa.me/972507654321?text=x' } });
    }
    if (body.op === 'agreementPreview') return route.fulfill({ json: {
      ok: true, line: 'combined', lineLabel: 'משולב', entry: { date: '2027-01-12', time: '17:30' }, exit: { date: '2027-01-14', time: '16:00' }, ext: null,
      wedding: '2027-01-13', price: 3800, email: 'yes', warnings: [], agreement: { state: 'none', label: 'לא נשלח' },
    } });
    return route.fulfill({ json: { ok: false, error: 'bad_request' } });
  });
  return calls;
}

async function axe(page: Page) {
  const { AxeBuilder } = await import('@axe-core/playwright');
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
}

test('a bride booking\'s row shows the agreement state, and "שליחת הסכם" opens the card at the preview without sending', async ({ page }) => {
  const calls = await fakeConsole(page, [
    bride(),
    bride({ id: 'b-2', ref: 'SH-ROW02', name: 'כלה ממתינה', agreement: 'waiting' }),
    bride({ id: 'b-3', ref: 'SH-ROW03', name: 'כלה בלי מחיר', priceNow: null, priceAgreed: false }),
    bride({ id: 'b-4', ref: 'SH-ROW04', name: 'זוג', stayType: 'couple', stayLabel: 'חופשה זוגית' }),
  ]);
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const row = (ref: string) => page.locator(`#screen-bookings li[data-booking-ref="${ref}"]:has(p.ref)`);
  await expect(row('SH-ROW01')).toContainText('הסכם כלה: לא נשלח');
  await expect(row('SH-ROW02')).toContainText('הסכם כלה: ממתין לחתימה');
  await expect(row('SH-ROW02').getByRole('button', { name: /שליחת הסכם/ }), 'already waiting: no send button').toHaveCount(0);
  await expect(row('SH-ROW03')).toContainText('אין עדיין מחיר להסכם');
  await expect(row('SH-ROW03').getByRole('button', { name: /שליחת הסכם/ })).toHaveCount(0);
  await expect(row('SH-ROW04'), 'a couple stay has no agreement').not.toContainText('הסכם כלה');
  await axe(page);
  await row('SH-ROW01').getByRole('button', { name: 'שליחת הסכם לחתימה לכלה בדיקה' }).click();
  const box = page.locator('#card-agreement');
  await expect(box).toContainText('כך ייראה ההסכם');
  await expect(box.getByRole('button', { name: 'שליחה לחתימה' })).toBeVisible();
  expect(calls.map((c) => c.op), 'opened and previewed, nothing sent').not.toContain('agreementSend');
  expect(calls.map((c) => c.op)).toContain('agreementPreview');
});


const rowOf = (page: Page, ref: string) => page.locator(`#screen-bookings li[data-booking-ref="${ref}"]:has(p.ref)`);
async function bookingsTab(page: Page) {
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
}

test('the preview gets focus, not the send button; opening by the name shows the card without a preview', async ({ page }) => {
  const calls = await fakeConsole(page, [bride()]);
  await bookingsTab(page);
  await rowOf(page, 'SH-ROW01').getByRole('button', { name: 'כלה בדיקה', exact: true }).click();
  await expect(page.locator('#card-agreement')).toContainText('שליחת הסכם לחתימה');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#card-agreement')).not.toContainText('כך ייראה ההסכם');
  expect(calls.map((c) => c.op)).not.toContain('agreementPreview');
  await rowOf(page, 'SH-ROW01').getByRole('button', { name: 'שליחת הסכם לחתימה לכלה בדיקה' }).click();
  await expect(page.locator('#card-agreement')).toContainText('כך ייראה ההסכם');
  await expect(page.locator('#card-agreement .panel')).toBeFocused();
  // a later reload of the same card's agreement (the preview's ביטול, then reopening by the name) opens no preview
  await page.locator('#card-agreement').getByRole('button', { name: 'ביטול' }).click();
  const previews = calls.filter((c) => c.op === 'agreementPreview').length;
  await rowOf(page, 'SH-ROW01').getByRole('button', { name: 'כלה בדיקה', exact: true }).click();
  await expect(page.locator('#card-agreement')).toContainText('שליחת הסכם לחתימה');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#card-agreement')).not.toContainText('כך ייראה ההסכם');
  expect(calls.filter((c) => c.op === 'agreementPreview').length).toBe(previews);
});

test('failed and declined agreements can be sent again from the row; a stay under way keeps its state line', async ({ page }) => {
  await fakeConsole(page, [
    bride({ agreement: 'failed' }),
    bride({ id: 'b-2', ref: 'SH-ROW02', name: 'כלה שסירבה', agreement: 'declined' }),
    bride({ id: 'b-3', ref: 'SH-ROW03', name: 'כלה באירוח', agreement: 'waiting', cancellable: false }),
    bride({ id: 'b-5', ref: 'SH-ROW05', name: 'סוג לא מוכר', stayType: 'legacy_type' }),
  ]);
  await bookingsTab(page);
  await expect(rowOf(page, 'SH-ROW01')).toContainText('הסכם כלה: השליחה נכשלה');
  await expect(rowOf(page, 'SH-ROW01').getByRole('button', { name: /^שליחת הסכם/ })).toBeVisible();
  await expect(rowOf(page, 'SH-ROW02').getByRole('button', { name: /^שליחת הסכם/ })).toBeVisible();
  await expect(rowOf(page, 'SH-ROW03')).toContainText('הסכם כלה: ממתין לחתימה');
  await expect(rowOf(page, 'SH-ROW05'), 'a stay type with no agreement').not.toContainText('הסכם כלה');
});

test('a wedding date needed, or a booking that can\'t be sent: no preview, the card says what is missing', async ({ page }) => {
  const calls = await fakeConsole(page, [bride(), bride({ id: 'b-2', ref: 'SH-ROW02', name: 'כלה לא מתאימה' })], {
    'b-1': { needWedding: true },
    'b-2': { eligible: false, why: 'stay_does_not_match_package' },
  });
  await bookingsTab(page);
  await rowOf(page, 'SH-ROW01').getByRole('button', { name: /^שליחת הסכם/ }).click();
  await expect(page.locator('#card-agreement').getByLabel('תאריך החתונה')).toBeVisible();
  await rowOf(page, 'SH-ROW02').getByRole('button', { name: /^שליחת הסכם/ }).click();
  await expect(page.locator('#card-agreement')).toContainText('לא ניתן לשלוח');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#card-agreement')).not.toContainText('כך ייראה ההסכם');
  expect(calls.map((c) => c.op)).not.toContain('agreementPreview');
});

test('the row\'s button, then another booking opened before the answer: no preview on the other card', async ({ page }) => {
  const calls = await fakeConsole(page, [bride(), bride({ id: 'b-2', ref: 'SH-ROW02', name: 'כלה שנייה' })], {}, 'b-1');
  await bookingsTab(page);
  const isFirst = (body: string | null) => !!body && body.includes('"agreementStatus"') && body.includes('"b-1"');
  const asked = page.waitForRequest((r) => isFirst(r.postData()));
  const late = page.waitForResponse((r) => isFirst(r.request().postData()));
  await rowOf(page, 'SH-ROW01').getByRole('button', { name: /^שליחת הסכם/ }).click();
  await asked; // the first card asked for its agreement; its answer is held back 1.5 s
  await rowOf(page, 'SH-ROW02').getByRole('button', { name: 'כלה שנייה', exact: true }).click();
  await expect(page.locator('#card-agreement')).toContainText('שליחת הסכם לחתימה');
  await late; // the first booking's answer has arrived, after the second card opened
  await expect(page.locator('#card-h')).toHaveText('כלה שנייה');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#card-agreement')).not.toContainText('כך ייראה ההסכם');
  expect(calls.map((c) => c.op)).not.toContain('agreementPreview');
});


test('after "שליחה לחתימה" in the card, the row shows the new state without a refresh, and the card\'s reload opens no second preview', async ({ page }) => {
  const calls = await fakeConsole(page, [bride()]);
  await bookingsTab(page);
  await rowOf(page, 'SH-ROW01').getByRole('button', { name: /^שליחת הסכם/ }).click();
  await page.locator('#card-agreement').getByRole('button', { name: 'שליחה לחתימה' }).click();
  await expect(page.locator('#card-agreement')).toContainText('ממתין לחתימה');
  await expect(rowOf(page, 'SH-ROW01')).toContainText('הסכם כלה: ממתין לחתימה');
  await expect(rowOf(page, 'SH-ROW01').getByRole('button', { name: /^שליחת הסכם/ })).toHaveCount(0);
  expect(calls.filter((c) => c.op === 'agreementPreview').length, 'one preview: the reload after the send took no auto-preview').toBe(1);
  expect(calls.filter((c) => c.op === 'agreementSend').length).toBe(1);
  // cancelled: the reload reads a sendable state, and still no preview opens unasked
  page.once('dialog', (d) => d.accept());
  await page.locator('#card-agreement').getByRole('button', { name: 'ביטול ההסכם' }).click();
  await expect(page.locator('#card-agreement')).toContainText('ההסכם בוטל.');
  await expect(rowOf(page, 'SH-ROW01')).toContainText('הסכם כלה: בוטל');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#card-agreement')).not.toContainText('כך ייראה ההסכם');
  expect(calls.filter((c) => c.op === 'agreementPreview').length).toBe(1);
  // closing the card: focus back on the booking's row (its name), though the row was redrawn
  await page.locator('#booking-card').getByRole('button', { name: 'סגירה' }).first().click();
  await expect(rowOf(page, 'SH-ROW01').getByRole('button', { name: 'כלה בדיקה', exact: true })).toBeFocused();
});
