// The owner console's redesign (admin/index.html) against a fake backend: the frame (a sheet on a phone,
// a panel beside the list on a computer: Esc, back, the dimmed list, focus back to the opener, inert and
// aria-modal), "דורש טיפול", the chosen nights' strip, the prices in the calendar's cells and
// "+ טלפונית". Accessibility checked with axe.
import { expect, test, type Page } from '@playwright/test';
import { buildPriceList, estimatePrice } from '../../shared/rules.js';

const FAKE = 'https://script.google.com/macros/s/ci-fake/exec';
const TODAY = '2026-12-19';
const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };
const priceList = buildPriceList(BASE, [], TODAY, false);

function booking(extra: Record<string, unknown> = {}) {
  return {
    id: 'b-1', title: 'שורשים · רון בדיקה', kind: 'website', source: 'website', start: '2026-12-22', end: '2026-12-23', nights: 1, held: ['2026-12-22'],
    stay: { start: '2026-12-22T15:00', end: '2026-12-23T11:00' }, stayType: 'couple', stayLabel: 'חופשה זוגית', adults: 2, participants: 0,
    name: 'רון בדיקה', phone: '0507654321', email: 'ron@example.com', notes: '', estimate: 1050, priceNow: 1050, priceAgreed: true, ref: '1002',
    cancellable: true, whatsapp: 'https://wa.me/972507654321?text=x', summaryPending: false, status: 'מאושרת', payable: true, paid: 0,
    payment: { key: 'waiting', label: 'ממתינה לתשלום', tone: 'warn' }, ...extra,
  };
}
const BRIDE = booking({ id: 'b-2', ref: '1003', name: 'כלה ממתינה', title: 'שורשים · כלה ממתינה', start: '2027-02-04', end: '2027-02-05', held: ['2027-02-04'], stay: null, stayType: 'bride_night_day', stayLabel: 'לילה לפני + יום כלה', agreement: 'waiting', paid: 2650, priceNow: 2650, payment: { key: 'full', label: 'שולמה במלואה', tone: 'ok' } });
const REQUEST = {
  id: 'req-1', ref: '1001', holding: true, holdUntil: new Date(Date.now() + 3 * 3600000).toISOString(), stayType: 'couple', stayLabel: 'חופשה זוגית',
  checkIn: '2026-12-27', checkOut: '2026-12-29', start: '2026-12-27', end: '2026-12-29', nights: 2, held: ['2026-12-27', '2026-12-28'],
  adults: 2, participants: 0, name: 'דנה בדיקה', phone: '0501234567', email: 'dana@example.com', notes: '', estimate: 2100, conflicts: [],
};

const DECISIONS = [
  { ref: '0998', name: 'מיכל אישור', result: 'approved', at: new Date().toISOString(), start: '2026-12-20', end: '2026-12-21', stayLabel: 'חופשה זוגית', whatsapp: 'https://wa.me/1?text=x' },
  { ref: '0997', name: 'יוסי דחייה', result: 'declined', at: new Date().toISOString(), start: '2026-12-24', end: '2026-12-26', stayLabel: 'חופשה זוגית', whatsapp: 'https://wa.me/2?text=x' },
];
const PAYMENTS = [300, 400, 200].map((amount, i) => ({ id: `p${i}`, date: '2026-12-1' + i, amount, kind: 'payment', voids: '', voided: false, by: 'מסוף · שרי' }));

async function fakeConsole(page: Page, opts: { healthy?: boolean; slowCard?: number; needWedding?: boolean } = {}) {
  // expired: every call from then on answers as a session that ended.
  const ctl = { expired: false };
  await page.addInitScript((url) => {
    (window as any).CONSOLE_API = url;
    localStorage.setItem('shorashim-console-token', 'ci-session');
    localStorage.setItem('shorashim-console-name', 'שרי');
  }, FAKE);
  await page.route(`${FAKE}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { ok: true, free: true, conflicts: [] } });
    const body = JSON.parse(req.postData() ?? '{}');
    if (ctl.expired) return route.fulfill({ json: { ok: false, error: 'unauthorized' } });
    const now = new Date().toISOString();
    if (body.op === 'overview') {
      return route.fulfill({ json: {
        ok: true, today: TODAY, generatedAt: now, holdHours: 24, blockReasons: ['אחר'], holdChoices: [24],
        prices: BASE, priceList, requests: [REQUEST], decisions: DECISIONS, bookings: [booking(), BRIDE], channels: [],
        health: opts.healthy
          ? { staging: true, mirrorsRefreshedAt: now, mirrorsCheckedAt: now, pricesVersion: priceList.version, triggers: ['onSheetEdit', 'onSnapshotTimer', 'onCalendarChange'] }
          // No triggers, and a bot that stopped reporting two hours ago: both are problems.
          : { staging: true, mirrorsRefreshedAt: '', pricesVersion: priceList.version, triggers: [], bot: { receivedAt: new Date(Date.now() - 2 * 3600000).toISOString(), status: { mode: 'SHADOW', whatsapp: 'ready', counts: {} } } },
      } });
    }
    const b = [booking(), BRIDE].find((x) => x.id === body.id || x.ref === body.args?.ref);
    if (body.op === 'getBooking') {
      if (opts.slowCard) await new Promise((r) => setTimeout(r, opts.slowCard));
      // The first booking has a ledger of three rows (each with its ✕), the other none.
      const ledger = b!.id === 'b-1' ? { payable: true, payments: PAYMENTS } : { payable: false, payments: [] };
      return route.fulfill({ json: { ok: true, booking: { ...b, kind: 'booking', ...ledger, historyKeys: [b!.ref], numbered: true, internalNote: '' } } });
    }
    if (body.op === 'getHistory') return route.fulfill({ json: { ok: true, history: { rows: [], cut: false } } });
    if (body.op === 'agreementStatus') return route.fulfill({ json: { ok: true, agreement: { state: 'none', label: 'לא נשלח' }, eligible: true, why: '', needWedding: !!opts.needWedding } });
    if (body.op === 'agreementPreview') return route.fulfill({ json: {
      ok: true, lineLabel: 'לילה לפני + יום כלה', entry: { date: '2027-02-04', time: '15:00' }, exit: { date: '2027-02-05', time: '16:00' }, ext: null,
      wedding: body.args?.wedding || '2027-02-05', price: 2650, email: 'yes', warnings: [], agreement: { state: 'none', label: 'לא נשלח' },
    } });
    if (body.op === 'cancelBooking') return route.fulfill({ json: { ok: true, result: 'cancelled', name: b!.name, start: b!.start, end: b!.end, nights: 1, ref: b!.ref, snapshot: true, emailed: false, fee: { band: 'ours', percent: 0, fee: 0 }, paid: 0 } });
    if (body.op === 'sendSummary') return route.fulfill({ json: { ok: true, emailed: true } });
    return route.fulfill({ json: { ok: false, error: 'bad_request' } });
  });
  return ctl;
}

async function axe(page: Page) {
  const { AxeBuilder } = await import('@axe-core/playwright');
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
}

const frameState = (page: Page) => page.evaluate(() => ({
  modal: document.getElementById('frame')!.getAttribute('aria-modal'),
  mainInert: document.querySelector('main')!.inert,
  navInert: (document.querySelector('nav.tabs') as HTMLElement).inert,
  statusInert: !!document.getElementById('status')!.closest('[inert]'),
  errorInert: !!document.getElementById('error')!.closest('[inert]'),
}));

test('on a phone the frame is a modal sheet: the page behind is inert but announcements are not; Esc, back and the dimmed list close it, focus back on the row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const name = page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true });
  await name.click();
  const frame = page.getByRole('dialog', { name: 'רון בדיקה' });
  await expect(frame).toBeVisible();
  await expect(page.locator('#card-h')).toBeFocused();
  expect(await frameState(page)).toEqual({ modal: 'true', mainInert: true, navInert: true, statusInert: false, errorInert: false });
  await expect(page.getByRole('status')).toBeAttached();
  await axe(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#frame')).toBeHidden();
  await expect(name).toBeFocused();
  expect((await frameState(page)).mainInert).toBe(false);
  // The browser's back button closes it, and the page stays where it was.
  const url = page.url();
  await name.click();
  await expect(frame).toBeVisible();
  await page.goBack();
  await expect(page.locator('#frame')).toBeHidden();
  await expect(name).toBeFocused();
  expect(page.url()).toBe(url);
  // A tap on the dimmed list.
  await name.click();
  await expect(frame).toBeVisible();
  await page.mouse.click(195, 20);
  await expect(page.locator('#frame')).toBeHidden();
  await expect(name).toBeFocused();
});

test('on a computer the frame is a panel beside the list: the list stays usable, another row swaps it, and an unsaved note is not dropped without asking', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  expect(await frameState(page)).toEqual({ modal: 'false', mainInert: false, navInert: false, statusInert: false, errorInert: false });
  await expect(page.locator('#frame-scrim')).toBeHidden();
  await axe(page);
  const second = page.locator('#bookings-upcoming').getByRole('button', { name: 'כלה ממתינה', exact: true });
  await second.click();
  await expect(page.locator('#card-h')).toHaveText('כלה ממתינה');
  // An internal note typed and not saved: Esc asks first; declined, the frame stays.
  await page.locator('#booking-card [data-note="edit"]').click();
  await page.locator('#note-text').fill('להכין פרחים');
  page.once('dialog', (d) => d.dismiss());
  await page.keyboard.press('Escape');
  await expect(page.locator('#frame')).toBeVisible();
  await expect(page.locator('#note-text')).toHaveValue('להכין פרחים');
  page.once('dialog', (d) => d.accept());
  await page.keyboard.press('Escape');
  await expect(page.locator('#frame')).toBeHidden();
  await expect(second).toBeFocused();
});

test('"דורש טיפול" lists a hold ending soon, a balance due, an agreement waiting and a system and a bot problem, each opening its place', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page);
  await page.goto('/admin/');
  const att = page.locator('#attention');
  await expect(att.getByRole('button', { name: /הבקשה של דנה בדיקה פגה/ })).toBeVisible();
  await expect(att.getByRole('button', { name: /רון בדיקה .*לא שולם/ })).toContainText('₪1,050');
  await expect(att.getByRole('button', { name: /כלה ממתינה · ממתין לחתימה/ })).toBeVisible();
  await expect(att.getByRole('button', { name: /יש בעיה במערכת/ })).toBeVisible();
  await expect(att.getByRole('button', { name: /הבוט: לא מדווח/ })).toBeVisible();
  await axe(page);
  await att.getByRole('button', { name: /הבקשה של דנה בדיקה פגה/ }).click();
  await expect(page.locator('#rqx-title')).toHaveText('דנה בדיקה');
  await att.getByRole('button', { name: /רון בדיקה .*לא שולם/ }).click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await att.getByRole('button', { name: /יש בעיה במערכת/ }).click();
  await expect(page.locator('#health-panel')).toBeVisible();
});

test('nothing to act on: no "דורש טיפול"', async ({ page }) => {
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await expect(page.locator('#attention')).not.toContainText('יש בעיה במערכת');
  await expect(page.locator('#attention')).not.toContainText('הבוט');
});

test('free nights show their price, past and taken ones don\'t; "+ טלפונית" starts choosing nights', async ({ page }) => {
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByRole('button', { name: '+ טלפונית' }).click();
  await expect(page.locator('nav.tabs [data-tab="calendar"]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#select-bar')).toContainText('בחירת לילות');
  for (const date of ['2026-12-23', '2026-12-24', '2026-12-30']) {
    const price = estimatePrice('couple', 1, 2, priceList, date)!;
    await expect(page.locator(`[data-date="${date}"] .pr`)).toHaveText(price.toLocaleString('en-US'));
    await expect(page.locator(`[data-date="${date}"]`)).toHaveAttribute('aria-label', new RegExp(`₪${price.toLocaleString('en-US')} ללילה`));
  }
  await expect(page.locator('[data-date="2026-12-10"] .pr'), 'past').toHaveCount(0);
  await expect(page.locator('[data-date="2026-12-22"] .pr'), 'booked').toHaveCount(0);
  await expect(page.locator('[data-date="2026-12-27"] .pr'), 'held by a request').toHaveCount(0);
  await expect(page.locator('[data-date="2026-12-27"] .who')).toHaveText('דנה?');
});

test('the chosen nights\' strip: the dates and the price, "הזמנה" opens a manual booking and "סגירה" a closing', async ({ page }) => {
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  const pick = async () => {
    await page.locator('#block-start').click();
    await page.locator('[data-date="2026-12-23"]').click();
    await page.locator('[data-date="2026-12-25"]').click();
  };
  await pick();
  const strip = page.locator('#block-panel .strip');
  await expect(strip).toContainText('23–25.12 · 2 ל׳');
  await expect(strip).toContainText(`זוגית ₪${estimatePrice('couple', 2, 2, priceList, '2026-12-23')!.toLocaleString('en-US')}`);
  await expect(page.locator('#select-bar'), 'the strip takes the bar\'s place').toBeEmpty();
  await axe(page);
  await strip.getByRole('button', { name: 'הזמנה' }).click();
  await expect(page.locator('#block-panel [data-choice="kind"][data-value="phone"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="cancel"]').click();
  await pick();
  await strip.getByRole('button', { name: 'סגירה' }).click();
  await expect(page.locator('#block-panel [data-choice="kind"][data-value="block"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="cancel"]').click();
  await expect(page.locator('#block-panel')).toBeEmpty();
  await expect(page.locator('#block-start')).toBeFocused();
});

test('a request opened from the calendar\'s selection closes back to the calendar', async ({ page }) => {
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  await page.locator('#block-start').click();
  await page.locator('[data-date="2026-12-27"]').click();
  await page.locator('[data-date="2026-12-29"]').click();
  await page.locator('[data-block="open-request"]').click();
  await expect(page.locator('#rqx-title')).toHaveText('דנה בדיקה');
  await page.keyboard.press('Escape');
  await expect(page.locator('#frame')).toBeHidden();
  await expect(page.locator('#block-start')).toBeFocused();
});

test('the frame shows one thing at a time: a card gives way to a request, a request to a card, and a cancellation of another booking leaves nothing behind', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'כלה ממתינה', exact: true }).click();
  await expect(page.locator('#card-h')).toHaveText('כלה ממתינה');
  await page.locator('nav.tabs').getByRole('button', { name: 'בקשות' }).click();
  await page.locator('#pending').getByRole('button', { name: 'דנה בדיקה' }).click();
  await expect(page.locator('#rqx-title')).toHaveText('דנה בדיקה');
  await expect(page.locator('#card-h'), 'the card closed, not hidden under the request').toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#frame')).toBeHidden();
  // The reviewer's case: a cancellation of another booking from the calendar's day panel, then Esc.
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  await page.locator('[data-date="2026-12-22"]').click();
  await page.locator('#day-panel').getByRole('button', { name: 'ביטול ההזמנה' }).click();
  await expect(page.locator('#cf-title')).toContainText('רון בדיקה');
  await page.keyboard.press('Escape');
  await expect(page.locator('#frame'), 'nothing was left under the cancellation').toBeHidden();
  // A request open in the frame gives way to a card, and its row loses its highlight.
  await page.locator('nav.tabs').getByRole('button', { name: 'בקשות' }).click();
  await page.locator('#pending').getByRole('button', { name: 'דנה בדיקה' }).click();
  await expect(page.locator('#pending [data-request-id="req-1"]')).toHaveClass(/\bopen\b/);
  await page.locator('#attention').getByRole('button', { name: /רון בדיקה .*לא שולם/ }).click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await expect(page.locator('#rqx-title')).toHaveCount(0);
  await expect(page.locator('#pending [data-request-id="req-1"]')).not.toHaveClass(/\bopen\b/);
  // A cancellation over its own card goes back to that card.
  await page.getByRole('button', { name: 'ביטול ההזמנה של רון בדיקה' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
});

test('on a computer, another row asks before dropping an unsaved note: declined, the note stays; accepted, the card swaps', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.locator('#booking-card [data-note="edit"]').click();
  await page.locator('#note-text').fill('להכין עריסה');
  const other = page.locator('#bookings-upcoming').getByRole('button', { name: 'כלה ממתינה', exact: true });
  page.once('dialog', (d) => d.dismiss());
  await other.click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await expect(page.locator('#note-text')).toHaveValue('להכין עריסה');
  page.once('dialog', (d) => d.accept());
  await other.click();
  await expect(page.locator('#card-h')).toHaveText('כלה ממתינה');
});

test('on a phone the loading card takes the focus at once, and its heading again when it has loaded', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeConsole(page, { healthy: true, slowCard: 1500 });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#card-h')).toHaveText('הזמנה');
  await expect(page.locator('#card-h')).toBeFocused();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await expect(page.locator('#card-h')).toBeFocused();
});

/**
 * Every visible control's own inner edges must be its own: a neighbour's 44px tap zone (its ::after)
 * reaching over them would take the tap. A fixed bar (the header, the tab bar) above a row is not a
 * control's zone and is skipped, as are the controls behind the modal sheet.
 */
async function overlaps(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = [];
    document.querySelectorAll('button, a.btn').forEach((btn) => {
      const r = btn.getBoundingClientRect();
      // A control behind the modal sheet (inert) is not tapped; the sheet's own controls are probed.
      if (!r.width || !r.height || !btn.getClientRects().length || getComputedStyle(btn).visibility === 'hidden' || btn.closest('[inert]')) return;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      for (const [x, y] of [[cx, r.top + 1], [cx, r.bottom - 1], [r.left + 1, cy], [r.right - 1, cy]]) {
        if (y < 0 || y >= innerHeight || x < 0 || x >= innerWidth) continue;
        const hit = document.elementFromPoint(x, y);
        const owner = hit && hit.closest('button, a.btn');
        if (owner && owner !== btn) bad.push(`${(btn.getAttribute('aria-label') || btn.textContent || '').trim().slice(0, 30)} ← ${(owner.getAttribute('aria-label') || owner.textContent || '').trim().slice(0, 30)}`);
      }
    });
    return [...new Set(bad)];
  });
}

test('no tap zone reaches over a neighbouring control: request and decision rows, booking rows, the card, the manual booking form, the bot', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1400 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await expect(page.locator('#decisions li')).toHaveCount(2);
  expect(await overlaps(page), 'requests').toEqual([]);
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  expect(await overlaps(page), 'bookings').toEqual([]);
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#booking-card ul.pays li')).toHaveCount(3);
  expect(await overlaps(page), 'the card').toEqual([]);
  await page.keyboard.press('Escape');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  await page.locator('#block-start').click();
  await page.locator('[data-date="2026-12-23"]').click();
  await page.locator('[data-date="2026-12-25"]').click();
  expect(await overlaps(page), 'the strip').toEqual([]);
  await page.locator('[data-block="continue-booking"]').click();
  await expect(page.locator('#block-panel [data-choice="stayType"]').first()).toBeVisible();
  expect(await overlaps(page), 'the manual booking form').toEqual([]);
  await page.locator('nav.tabs').getByRole('button', { name: 'בוט' }).click();
  expect(await overlaps(page), 'the bot').toEqual([]);
});

test('a session that ends with the card open: the frame goes, the page is not inert, and the login has the focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ctl = await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await page.waitForLoadState('networkidle');
  ctl.expired = true;
  await page.getByRole('button', { name: 'שליחת סיכום הזמנה במייל לרון בדיקה' }).click();
  await expect(page.getByRole('heading', { name: 'כניסה למסוף' })).toBeVisible();
  await expect(page.locator('#frame')).toBeHidden();
  expect(await page.evaluate(() => document.querySelector('main')!.inert)).toBe(false);
  await expect(page.locator('#password')).toBeFocused();
  await expect(page.locator('#booking-card')).toBeEmpty();
});

test('a tap anywhere on a row opens it, and the row\'s own buttons keep their job', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  // A request row: the amount, far from the name.
  const rq = page.locator('#pending [data-request-id="req-1"]');
  // A tap there (the mouse at that point: the name's overlay takes it, as it should).
  const tap = async (target: ReturnType<Page['locator']>) => { const r = (await target.boundingBox())!; await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2); };
  await tap(rq.locator('.amt'));
  await expect(page.locator('#rqx-title')).toHaveText('דנה בדיקה');
  await page.keyboard.press('Escape');
  // Its approve still asks to confirm, in the frame.
  await rq.getByRole('button', { name: '✓ אישור' }).click();
  await expect(page.locator('#request-frame [data-action="confirm"]')).toBeVisible();
  await page.keyboard.press('Escape');
  // A booking row: its nights and package line.
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const row = page.locator('#bookings-upcoming li[data-booking-ref="1002"]');
  await tap(row.locator('.sb'));
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await page.keyboard.press('Escape');
  // Its WhatsApp link is on top of the row's overlay.
  const wa = row.getByRole('link', { name: /WhatsApp/ });
  expect(await wa.evaluate((a) => { const r = a.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && a.contains(hit); })).toBe(true);
});

test('Esc on a finished cancellation closes the frame and does not bring back the cancelled booking\'s card', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.getByRole('button', { name: 'ביטול ההזמנה של רון בדיקה' }).click();
  await page.locator('#cancel-panel [data-choice="by"][data-value="us"]').click();
  await page.locator('#cancel-panel [data-choice="notify"][data-value="no"]').click();
  await page.getByRole('button', { name: 'כן, לבטל את ההזמנה' }).click();
  await expect(page.locator('#cancel-result')).toContainText('בוטלה');
  await page.keyboard.press('Escape');
  await expect(page.locator('#frame')).toBeHidden();
  await expect(page.locator('#card-h')).toHaveCount(0);
});

test('on a computer the frame closes with the tab, asking first about an unsaved note; kept, the tab stays', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.locator('#booking-card [data-note="edit"]').click();
  await page.locator('#note-text').fill('פרחים');
  const calendar = page.locator('nav.tabs').getByRole('button', { name: 'יומן' });
  page.once('dialog', (d) => d.dismiss());
  await calendar.click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await expect(page.locator('nav.tabs [data-tab="bookings"]')).toHaveAttribute('aria-current', 'page');
  page.once('dialog', (d) => d.accept());
  await calendar.click();
  await expect(page.locator('#frame')).toBeHidden();
  await expect(calendar).toHaveAttribute('aria-current', 'page');
  // "קרובות" counts the closed dates it lists, too (none here: two stays).
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await expect(page.locator('#n-upcoming')).toHaveText('2');
});

test('between the rail and 1000px the frame is still a modal sheet; from 1000px a panel beside the list', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const name = page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true });
  await name.click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  expect(await frameState(page)).toEqual({ modal: 'true', mainInert: true, navInert: true, statusInert: false, errorInert: false });
  await expect(page.locator('#frame-scrim')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(name).toBeFocused();
  await page.setViewportSize({ width: 1180, height: 800 });
  await name.click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  expect((await frameState(page)).modal).toBe('false');
  await expect(page.locator('#frame-scrim')).toBeHidden();
});

test('on a computer the system status opens above the frame, and its log-out button can be reached', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  await page.locator('#health-btn').click();
  const panel = page.locator('#health-panel');
  await expect(panel).toBeVisible();
  const on = (sel: string) => page.locator(sel).evaluate((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && el.contains(hit); });
  expect(await on('#health-panel'), 'the panel\'s centre is the panel').toBe(true);
  const logout = panel.getByRole('button', { name: 'ניתוק מכל המכשירים' });
  await expect(logout).toBeVisible();
  expect(await on('#logout-all'), 'nothing covers the log-out button').toBe(true);
});

test('a wedding date asked first: once the preview is open, the date field is gone', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true, needWedding: true });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'כלה ממתינה', exact: true }).click();
  await page.locator('#agr-wedding0').fill('2027-02-05');
  await page.locator('#card-agreement').getByRole('button', { name: 'המשך לשליחת הסכם' }).click();
  await expect(page.locator('#card-agreement')).toContainText('כך ייראה ההסכם');
  await expect(page.locator('#agr-wedding0')).toHaveCount(0);
});

test('a card opened from "דורש טיפול" and redrawn under it closes back to a visible control, never to nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await fakeConsole(page, { healthy: true });
  await page.goto('/admin/');
  await page.locator('#attention').getByRole('button', { name: /רון בדיקה .*לא שולם/ }).click();
  await expect(page.locator('#card-h')).toHaveText('רון בדיקה');
  // The refresh redraws the list: the button that opened the card is replaced.
  await Promise.all([
    page.waitForResponse((r) => r.url().startsWith(FAKE) && (r.request().postData() ?? '').includes('"op":"overview"')),
    page.locator('#refresh-btn').click(),
  ]);
  await page.locator('#booking-card [data-card="close"]').click();
  await expect(page.locator('#frame')).toBeHidden();
  await expect(page.locator('#attention [data-open-id="b-1"]')).toBeFocused();
});
