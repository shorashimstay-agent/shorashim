// The booking summary in the owner console (admin/index.html; backend apps-script/src/Summary.js,
// ClickUp z8r3fec8mu) against a fake backend: the optional agreed price on approval and the summary's
// outcome, the "שליחת סיכום" button on a booking (one email per click, a failure said plainly), a
// summary that never finished, and the phone booking's summary checkbox. Accessibility checked with axe.
// The staging suite (tests/e2e/booking.spec.ts, M) covers the real email.
import { expect, test, type Page } from '@playwright/test';
import { buildPriceList } from '../../shared/rules.js';

const FAKE = 'https://script.google.com/macros/s/ci-fake/exec';
const TODAY = '2026-11-17';
const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };

const REQUEST = {
  id: 'req-1', ref: '1001', holding: true, holdUntil: new Date(Date.now() + 20 * 3600000).toISOString(), stayType: 'couple', stayLabel: 'חופשה זוגית',
  checkIn: '2026-12-02', checkOut: '2026-12-04', start: '2026-12-02', end: '2026-12-04', nights: 2, held: ['2026-12-02', '2026-12-03'],
  adults: 2, participants: 0, name: 'דנה בדיקה', phone: '0501234567', email: 'dana@example.com', notes: '', estimate: 2100, conflicts: [],
};

function booking(extra: Record<string, unknown> = {}) {
  return {
    id: 'book-1', title: 'שורשים · רון בדיקה', kind: 'website', source: 'website', start: '2026-12-10', end: '2026-12-12', nights: 2, held: ['2026-12-10', '2026-12-11'],
    stay: { start: '2026-12-10T15:00', end: '2026-12-12T11:00' }, stayType: 'couple', stayLabel: 'חופשה זוגית', adults: 2, participants: 0,
    name: 'רון בדיקה', phone: '0507654321', email: 'ron@example.com', notes: '', estimate: 2100, ref: '1002', cancellable: false,
    whatsapp: 'https://wa.me/972507654321?text=x', summaryPending: false, ...extra,
  };
}

async function fakeConsole(page: Page, opts: { bookings?: unknown[]; summary?: Array<Record<string, unknown>>; decide?: Record<string, unknown>; found?: unknown[]; note?: Array<Record<string, unknown>>; history?: unknown; name?: string } = {}) {
  const calls: Array<{ op: string; id: string; decision: string; args: any; actorName?: string }> = [];
  const summaryAnswers = [...(opts.summary ?? [{ ok: true, emailed: true }])];
  await page.addInitScript(([url, name]) => {
    (window as any).CONSOLE_API = url;
    localStorage.setItem('shorashim-console-token', 'ci-session');
    if (name) localStorage.setItem('shorashim-console-name', name);
  }, [FAKE, opts.name ?? 'שרי']);
  const noteAnswers = [...(opts.note ?? [])];
  await page.route(`${FAKE}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { ok: true, free: true, conflicts: [] } });
    const body = JSON.parse(req.postData() ?? '{}');
    if (body.op === 'overview') {
      const priceList = buildPriceList(BASE, [], TODAY, false);
      return route.fulfill({ json: {
        ok: true, today: TODAY, generatedAt: new Date().toISOString(), holdHours: 24, blockReasons: ['אחר'], holdChoices: [24],
        prices: BASE, priceList, requests: calls.some((c) => c.op === 'decide') ? [] : [REQUEST], decisions: [], bookings: opts.bookings ?? [], channels: [],
        health: { staging: true, mirrorsRefreshedAt: '', pricesVersion: priceList.version, triggers: [] },
      } });
    }
    calls.push({ op: body.op, id: body.id, decision: body.decision, args: body.args, actorName: body.actorName });
    if (body.op === 'decide') return route.fulfill({ json: opts.decide ?? { ok: true, result: 'approved', invited: true, emailed: true, ref: '1001', whatsapp: 'https://wa.me/972501234567?text=x', nights: 2 } });
    if (body.op === 'sendSummary') return route.fulfill({ json: summaryAnswers.shift() ?? { ok: true, emailed: true } });
    if (body.op === 'saveNote') return route.fulfill({ json: noteAnswers.shift() ?? { ok: true, note: body.args.note } });
    if (body.op === 'getHistory') return route.fulfill({ json: { ok: true, history: opts.history ?? { rows: [], cut: false } } });
    if (body.op === 'searchBookings') return route.fulfill({ json: { ok: true, results: (opts.found ?? []).filter((x: any) => x.ref === body.args.q || x.name.includes(body.args.q)), more: false } });
    if (body.op === 'getBooking') return route.fulfill({ json: { ok: true, booking: (opts.found ?? []).find((x: any) => (body.id ? x.id === body.id : x.ref === body.args.ref)) } });
    if (body.op === 'assignNumber') return route.fulfill({ json: { ok: true, ref: '1050', refAlias: 'SH-OLD12' } });
    if (body.op === 'block') return route.fulfill({ json: { ok: true, result: 'booked', kind: 'phone', id: 'ph-1', start: body.args.start, end: body.args.end, nights: 1, snapshot: true, invited: true, emailed: true, ref: '1003', whatsapp: 'https://wa.me/972501111111?text=x' } });
    return route.fulfill({ json: { ok: false, error: 'bad_request' } });
  });
  return calls;
}

async function axe(page: Page) {
  const { AxeBuilder } = await import('@axe-core/playwright');
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
}

test('approval takes an optional agreed price and says the summary was emailed', async ({ page }) => {
  const calls = await fakeConsole(page);
  await page.goto('/admin/');
  const card = page.locator('[data-request-id="req-1"]');
  await card.getByRole('button', { name: '✓ אישור' }).click();
  const price = card.getByLabel('מחיר מוסכם ב-₪ (לא חובה)');
  await expect(price).toBeVisible();
  await axe(page);
  await price.fill('1990');
  await card.getByRole('button', { name: 'כן, לאשר' }).click();
  const result = page.locator('[data-result-for="req-1"]');
  await expect(result).toContainText('אושרה');
  await expect(result).toContainText('נשלח לאורח/ת סיכום הזמנה במייל.');
  await expect(result, 'the owner is reminded what the WhatsApp text leaves out').toContainText('ההודעה לא כוללת מחיר ותנאי ביטול');
  const decide = calls.find((c) => c.op === 'decide')!;
  expect(decide).toMatchObject({ id: 'req-1', decision: 'approve', args: { agreedPrice: 1990 } });
});

test('approval without a price sends none, and a failed summary is said plainly', async ({ page }) => {
  const calls = await fakeConsole(page, { decide: { ok: true, result: 'approved', invited: true, emailed: false, emailError: 'quota', ref: '1001', nights: 2 } });
  await page.goto('/admin/');
  const card = page.locator('[data-request-id="req-1"]');
  await card.getByRole('button', { name: '✓ אישור' }).click();
  await card.getByRole('button', { name: 'כן, לאשר' }).click();
  const result = page.locator('[data-result-for="req-1"]');
  await expect(result).toContainText('סיכום ההזמנה לא נשלח: הגענו למכסת המיילים היומית של Google');
  expect(calls.find((c) => c.op === 'decide')!.args).toBeUndefined();
});

test('a booking with an email has "שליחת סיכום": one call per click, the outcome announced', async ({ page }) => {
  const calls = await fakeConsole(page, { bookings: [booking(), booking({ id: 'book-2', ref: '1004', name: 'בלי מייל', email: '' })], summary: [{ ok: true, emailed: true }, { ok: false, emailed: false, error: 'send' }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const button = page.getByRole('button', { name: 'שליחת סיכום הזמנה במייל לרון בדיקה' });
  await expect(button).toBeVisible();
  await expect(page.getByRole('button', { name: /שליחת סיכום הזמנה במייל לבלי מייל/ }), 'no email, no button').toHaveCount(0);
  await axe(page);
  await button.click();
  await expect(page.locator('#screen-bookings')).toContainText('סיכום ההזמנה נשלח במייל.');
  await button.click();
  await expect(page.locator('#screen-bookings')).toContainText('הסיכום לא נשלח: Google לא שלח את המייל');
  const sends = calls.filter((c) => c.op === 'sendSummary');
  expect(sends).toHaveLength(2);
  expect(sends[0].id).toBe('book-1');
  expect(sends[0].args.requestId).not.toBe(sends[1].args.requestId);
});

test('a summary that never finished is flagged on the booking', async ({ page }) => {
  await fakeConsole(page, { bookings: [booking({ summaryPending: true })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await expect(page.locator('#screen-bookings')).toContainText('שליחת סיכום ההזמנה לא הושלמה');
});

test('a phone booking sends the summary flag only while the box is ticked and there is an email', async ({ page }) => {
  const calls = await fakeConsole(page);
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  await page.locator('#block-start').click();
  const day = async (date: string) => {
    const cell = page.locator(`[data-date="${date}"]`);
    for (let i = 0; i < 14 && !(await cell.count()); i++) await page.getByRole('button', { name: 'החודש הבא' }).click();
    return cell;
  };
  await (await day('2026-12-20')).click();
  await (await day('2026-12-21')).click();
  await page.locator('[data-block="continue"]').click();
  await page.locator('[data-choice="kind"][data-value="phone"]').click();
  const box = page.getByLabel('לשלוח לאורח סיכום הזמנה במייל (כשיש מייל)');
  await expect(box).toBeChecked();
  await page.locator('#bf-name').fill('טל בדיקה');
  await page.locator('#bf-phone').fill('0501111111');
  await page.locator('#bf-email').fill('tal@example.com');
  await axe(page);
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('נשלח לאורח/ת סיכום הזמנה במייל.');
  expect(calls.find((c) => c.op === 'block')!.args.sendSummary).toBe(true);
});

async function phoneForm(page: Page, from: string, to: string) {
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  await page.locator('#block-start').click();
  for (const date of [from, to]) {
    const cell = page.locator(`[data-date="${date}"]`);
    for (let i = 0; i < 14 && !(await cell.count()); i++) await page.getByRole('button', { name: 'החודש הבא' }).click();
    await cell.click();
  }
  await page.locator('[data-block="continue"]').click();
  await page.locator('[data-choice="kind"][data-value="phone"]').click();
  await page.locator('#bf-name').fill('טל בדיקה');
  await page.locator('#bf-phone').fill('0501111111');
}

test('unticked, or without an email, a phone booking asks for no summary and says nothing about one', async ({ page }) => {
  const calls = await fakeConsole(page);
  await phoneForm(page, '2026-12-20', '2026-12-21');
  await page.locator('#bf-email').fill('tal@example.com');
  await page.getByLabel('לשלוח לאורח סיכום הזמנה במייל (כשיש מייל)').uncheck();
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('נשמרה');
  await expect(page.locator('#block-result')).not.toContainText('סיכום');
  expect(calls.find((c) => c.op === 'block')!.args.sendSummary).toBeUndefined();
});

test('no email: no summary flag even with the box ticked', async ({ page }) => {
  const calls = await fakeConsole(page);
  await phoneForm(page, '2026-12-20', '2026-12-21');
  await expect(page.getByLabel('לשלוח לאורח סיכום הזמנה במייל (כשיש מייל)')).toBeChecked();
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('נשמרה');
  expect(calls.find((c) => c.op === 'block')!.args.sendSummary).toBeUndefined();
});

test('an agreed price that is not a whole positive number is refused before approving', async ({ page }) => {
  const calls = await fakeConsole(page);
  await page.goto('/admin/');
  const card = page.locator('[data-request-id="req-1"]');
  await card.getByRole('button', { name: '✓ אישור' }).click();
  await card.getByLabel('מחיר מוסכם ב-₪ (לא חובה)').fill('1500.5');
  await card.getByRole('button', { name: 'כן, לאשר' }).click();
  await expect(card).toContainText('מחיר בשקלים שלמים, בין 1 ל-100,000');
  await expect(card.getByLabel('מחיר מוסכם ב-₪ (לא חובה)')).toHaveAttribute('aria-invalid', 'true');
  expect(calls.filter((c) => c.op === 'decide')).toHaveLength(0);
});

test('an answer without the summary outcome (replayed while the first call was still sending): the console says it is not known', async ({ page }) => {
  await fakeConsole(page, { decide: { ok: true, result: 'approved', invited: true, ref: '1001', nights: 2 } });
  await page.goto('/admin/');
  const card = page.locator('[data-request-id="req-1"]');
  await card.getByRole('button', { name: '✓ אישור' }).click();
  await card.getByRole('button', { name: 'כן, לאשר' }).click();
  await expect(page.locator('[data-result-for="req-1"]')).toContainText('לא ידוע אם סיכום ההזמנה נשלח');
});

test('the agreed price is echoed as it will be stored, a price far from the estimate is flagged, and the server refusal is said', async ({ page }) => {
  const calls = await fakeConsole(page, { decide: { ok: false, error: 'invalid', fields: { agreedPrice: 'invalid' } } });
  await page.goto('/admin/');
  const card = page.locator('[data-request-id="req-1"]');
  await card.getByRole('button', { name: '✓ אישור' }).click();
  const price = card.getByLabel('מחיר מוסכם ב-₪ (לא חובה)');
  await price.fill('21000');
  await expect(card).toContainText('יישמר כמחיר המוסכם: ₪21,000');
  await expect(card).toContainText('המחיר רחוק מהערכת האתר');
  await price.fill('2000');
  await expect(card).not.toContainText('המחיר רחוק');
  // Typing then tapping confirm at once: the page doesn't re-render on leaving the field (Playwright's
  // click waits for a stable button, so this checks the flow, not a layout shift).
  await card.getByRole('button', { name: 'כן, לאשר' }).click();
  await expect(page.locator('[data-result-for="req-1"]')).toContainText('המחיר המוסכם לא תקין');
  expect(calls.filter((c) => c.op === 'decide')).toHaveLength(1);
});

test('a booking with the summary button still fits a 320px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fakeConsole(page, { bookings: [booking({ cancellable: true })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await expect(page.getByRole('button', { name: 'שליחת סיכום הזמנה במייל לרון בדיקה' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll').toBe(true);
  const who = await page.locator('#screen-bookings .item .who').first().boundingBox();
  expect(who!.width, 'the name keeps a readable width').toBeGreaterThan(90);
});

// ---- P3: search, the booking card, numbering, names on the calendar.
const FOUND = [
  { kind: 'booking', id: 'b-1', ref: '1001', refAlias: '', name: 'מרים כהן', stayLabel: 'חופשה זוגית', start: '2026-12-10', end: '2026-12-12', status: 'מאושרת', phone: '0501234567', email: 'm@example.com', estimate: 2100, agreedPrice: 1990, numbered: true, adults: 2, participants: 0, nights: 2, source: 'website' },
  { kind: 'booking', id: 'b-2', ref: 'SH-OLD12', refAlias: '', name: 'מרים לוי', stayLabel: 'חופשה זוגית', start: '2027-01-10', end: '2027-01-11', status: 'מאושרת', phone: '0507654321', email: '', estimate: 900, numbered: false, adults: 2, participants: 0, nights: 1, source: 'website' },
];

test('search by name lists the matches; a result opens its card; an old booking gets a number', async ({ page }) => {
  const calls = await fakeConsole(page, { found: FOUND });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('מרים');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  const results = page.locator('#search-results');
  await expect(results).toContainText('2 תוצאות');
  await expect(results.getByRole('button')).toHaveCount(2);
  await axe(page);
  await results.getByRole('button', { name: /מרים כהן/ }).click();
  const card = page.locator('#booking-card');
  await expect(card.getByRole('heading', { name: 'מרים כהן' })).toBeFocused();
  await expect(card).toContainText('1001');
  await expect(card).toContainText('מחיר מוסכם');
  await expect(card).toContainText('₪1,990');
  await expect(card.getByRole('button', { name: 'הקצאת מספר' }), 'a numbered booking has nothing to assign').toHaveCount(0);
  await axe(page);
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('SH-OLD12');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await results.getByRole('button', { name: /מרים לוי/ }).click();
  await card.getByRole('button', { name: 'הקצאת מספר' }).click();
  await expect(card).toContainText('הוקצה מספר 1050.');
  await expect(card).toContainText('1050 (קודם: SH-OLD12)');
  expect(calls.filter((c) => c.op === 'assignNumber')).toHaveLength(1);
});

test('search: too short, and nothing found, are said plainly', async ({ page }) => {
  await fakeConsole(page, { found: FOUND });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('מ');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await expect(page.locator('#search-results')).toContainText('כתבו לפחות שני תווים');
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('אין כזה');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await expect(page.locator('#search-results')).toContainText('לא נמצאו הזמנות');
});

test('the calendar shows the guest\'s first name on booked nights, and a booking in the list opens its card', async ({ page }) => {
  await fakeConsole(page, { bookings: [booking()], found: [{ ...FOUND[0], id: 'book-1', ref: '1002', name: 'רון בדיקה' }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'יומן' }).click();
  const day = page.locator('[data-date="2026-12-10"]');
  for (let i = 0; i < 3 && !(await day.count()); i++) await page.getByRole('button', { name: 'החודש הבא' }).click();
  await expect(day.locator('.who')).toHaveText('רון');
  await expect(day).toHaveAttribute('aria-label', /רון בדיקה/);
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#booking-card')).toContainText('1002');
});

// ---- P4: who did it, the internal note, the history.
test('a device restored from its session without a name is asked once; the name set in the header goes with every call', async ({ page }) => {
  const calls = await fakeConsole(page, { name: '' });
  await page.goto('/admin/');
  await expect(page.locator('#name-banner')).toBeVisible();
  page.once('dialog', (d) => d.accept('שרי'));
  await page.locator('#name-set').click();
  await expect(page.locator('#name-banner')).toBeHidden();
  await expect(page.locator('#name-btn')).toHaveAttribute('aria-label', 'השם שלך: שרי (לשינוי)');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('מרים');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  expect(calls.filter((c) => c.op === 'searchBookings').every((c) => c.actorName === 'שרי')).toBe(true);
  await page.reload();
  await expect(page.locator('#name-banner'), 'asked once').toBeHidden();
});

test('the card: the internal note is edited and saved; a stale save says what changed; the history is listed oldest first', async ({ page }) => {
  const history = { rows: [
    { ts: '2026-12-16T08:00:00.000Z', actor: 'אורח/ת (אתר)', action: 'בקשה נשלחה מהאתר', field: '', old: '', new: '' },
    { ts: '2026-12-16T09:00:00.000Z', actor: 'מסוף · שרי', action: 'אושרה', field: 'מצב', old: 'ממתינה לאישור', new: 'מאושרת' },
  ], cut: false };
  const calls = await fakeConsole(page, { found: [{ ...FOUND[0], internalNote: '' , historyKeys: ['1001', 'b-1'] }], history, note: [{ ok: false, error: 'stale', note: 'נכתב בטלפון' }, { ok: true, note: 'אלרגיה לאגוזים' }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('מרים');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await page.locator('#search-results').getByRole('button', { name: /מרים כהן/ }).click();
  const card = page.locator('#booking-card');
  const items = card.locator('ol.history li');
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText('בקשה נשלחה מהאתר');
  await expect(items.nth(1)).toContainText('מצב: ממתינה לאישור ← מאושרת');
  expect(calls.find((c) => c.op === 'getHistory')!.args.keys).toEqual(['1001', 'b-1']);
  await card.getByRole('button', { name: 'הוספה' }).click();
  const box = card.getByLabel('הערה פנימית');
  await expect(box).toBeFocused();
  await box.fill('אלרגיה לאגוזים');
  await expect(card).toContainText('14/450');
  await axe(page);
  await card.getByRole('button', { name: 'שמירה' }).click();
  await expect(card).toContainText('ההערה שונתה בינתיים במכשיר אחר. ההערה הנוכחית: "נכתב בטלפון"');
  await card.getByRole('button', { name: 'שמירה' }).click();
  await expect(card).toContainText('הערה פנימית: אלרגיה לאגוזים');
  const saves = calls.filter((c) => c.op === 'saveNote');
  expect(saves[0].args).toMatchObject({ note: 'אלרגיה לאגוזים', shown: '' });
  expect(saves[1].args).toMatchObject({ note: 'אלרגיה לאגוזים', shown: 'נכתב בטלפון' });
  expect(saves[1].args.requestId).not.toBe(saves[0].args.requestId);
});

test('the bookings list shows the internal note apart from the guest\'s note', async ({ page }) => {
  await fakeConsole(page, { bookings: [booking({ notes: 'מגיעים עם תינוק', internalNote: 'להכין עריסה' })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const item = page.locator('#bookings-upcoming li').first();
  await expect(item).toContainText('מגיעים עם תינוק');
  await expect(item).toContainText('הערה פנימית: להכין עריסה');
});

test('the note: a retry after an unclear answer keeps its requestId only while the text is the same', async ({ page }) => {
  const calls = await fakeConsole(page, { found: [{ ...FOUND[0], internalNote: '', historyKeys: ['1001'] }], note: [{ ok: false, error: 'in_progress' }, { ok: false, error: 'in_progress' }, { ok: true, note: 'שתיים' }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('מרים');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await page.locator('#search-results').getByRole('button', { name: /מרים כהן/ }).click();
  const card = page.locator('#booking-card');
  await card.getByRole('button', { name: 'הוספה' }).click();
  await card.getByLabel('הערה פנימית').fill('אחת');
  await card.getByRole('button', { name: 'שמירה' }).click();
  await expect(card).toContainText('לא ידוע אם נשמר');
  await card.getByRole('button', { name: 'שמירה' }).click();
  await expect(card).toContainText('לא ידוע אם נשמר');
  await card.getByLabel('הערה פנימית').fill('שתיים');
  await card.getByRole('button', { name: 'שמירה' }).click();
  await expect(card).toContainText('הערה פנימית: שתיים');
  const ids = calls.filter((c) => c.op === 'saveNote').map((c) => c.args.requestId);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[1]);
});

test('after a stale save, cancelling shows the note now saved, and editing starts from it', async ({ page }) => {
  const calls = await fakeConsole(page, { found: [{ ...FOUND[0], internalNote: 'ישן', historyKeys: ['1001'] }], note: [{ ok: false, error: 'stale', note: 'מהטלפון' }, { ok: true, note: 'חדש' }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill('מרים');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await page.locator('#search-results').getByRole('button', { name: /מרים כהן/ }).click();
  const card = page.locator('#booking-card');
  await card.getByRole('button', { name: 'עריכה' }).click();
  await card.getByLabel('הערה פנימית').fill('חדש');
  await card.getByRole('button', { name: 'שמירה' }).click();
  await expect(card).toContainText('ההערה שונתה בינתיים');
  await card.getByRole('button', { name: 'ביטול' }).click();
  await expect(card).toContainText('הערה פנימית: מהטלפון');
  await card.getByRole('button', { name: 'עריכה' }).click();
  await expect(card.getByLabel('הערה פנימית')).toHaveValue('מהטלפון');
  await card.getByLabel('הערה פנימית').fill('חדש');
  await card.getByRole('button', { name: 'שמירה' }).click();
  await expect(card).toContainText('הערה פנימית: חדש');
  expect(calls.filter((c) => c.op === 'saveNote')[1].args.shown).toBe('מהטלפון');
});
