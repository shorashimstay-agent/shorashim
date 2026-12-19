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

type Fake = {
  bookings?: unknown[]; summary?: Array<Record<string, unknown>>; decide?: Record<string, unknown>; found?: unknown[]; note?: Array<Record<string, unknown>>; history?: unknown; name?: string;
  // P5: the overview's pending requests, the edit's answers (each may replace the card that is read back), the preview's and the request edit's.
  requests?: unknown[] | (() => unknown[]); update?: Array<{ answer: Record<string, unknown>; card?: Record<string, unknown> }>; check?: Record<string, unknown>; requestEdit?: Array<Record<string, unknown>>; block?: Record<string, unknown>;
};

async function fakeConsole(page: Page, opts: Fake = {}) {
  const calls: Array<{ op: string; id: string; decision: string; args: any; actorName?: string }> = [];
  const summaryAnswers = [...(opts.summary ?? [{ ok: true, emailed: true }])];
  await page.addInitScript(([url, name]) => {
    (window as any).CONSOLE_API = url;
    localStorage.setItem('shorashim-console-token', 'ci-session');
    if (name) localStorage.setItem('shorashim-console-name', name);
  }, [FAKE, opts.name ?? 'שרי']);
  const noteAnswers = [...(opts.note ?? [])];
  const updates = [...(opts.update ?? [])];
  const requestEdits = [...(opts.requestEdit ?? [])];
  const cards = new Map<string, any>();
  await page.route(`${FAKE}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { ok: true, free: true, conflicts: [] } });
    const body = JSON.parse(req.postData() ?? '{}');
    if (body.op === 'overview') {
      const priceList = buildPriceList(BASE, [], TODAY, false);
      return route.fulfill({ json: {
        ok: true, today: TODAY, generatedAt: new Date().toISOString(), holdHours: 24, blockReasons: ['אחר'], holdChoices: [24],
        prices: BASE, priceList, requests: calls.some((c) => c.op === 'decide') ? [] : typeof opts.requests === 'function' ? opts.requests() : opts.requests ?? [REQUEST], decisions: [], bookings: opts.bookings ?? [], channels: [],
        health: { staging: true, mirrorsRefreshedAt: '', pricesVersion: priceList.version, triggers: [] },
      } });
    }
    calls.push({ op: body.op, id: body.id, decision: body.decision, args: body.args, actorName: body.actorName });
    if (body.op === 'decide') return route.fulfill({ json: opts.decide ?? { ok: true, result: 'approved', invited: true, emailed: true, ref: '1001', whatsapp: 'https://wa.me/972501234567?text=x', nights: 2 } });
    if (body.op === 'sendSummary') return route.fulfill({ json: summaryAnswers.shift() ?? { ok: true, emailed: true } });
    if (body.op === 'saveNote') return route.fulfill({ json: noteAnswers.shift() ?? { ok: true, note: body.args.note } });
    if (body.op === 'getHistory') return route.fulfill({ json: { ok: true, history: opts.history ?? { rows: [], cut: false } } });
    if (body.op === 'searchBookings') return route.fulfill({ json: { ok: true, results: (opts.found ?? []).filter((x: any) => x.ref === body.args.q || x.name.includes(body.args.q)), more: false } });
    if (body.op === 'getBooking') {
      const key = body.id || body.args.ref;
      return route.fulfill({ json: { ok: true, booking: cards.get(key) ?? (opts.found ?? []).find((x: any) => (body.id ? x.id === body.id : x.ref === body.args.ref)) } });
    }
    if (body.op === 'checkEdit') return route.fulfill({ json: opts.check ?? { ok: true, valid: true, conflicts: [], rows: [['מספר הזמנה', '1010'], ['עזיבה', '11.03.2027 עד 12:00 (2 לילות)']] } });
    if (body.op === 'updateBooking') {
      const next = updates.shift() ?? { answer: { ok: true, ref: '1010', hash: 'h2', whatsapp: 'https://wa.me/972501234567?text=x' } };
      if (next.card) {
        cards.set(String(next.card.id), next.card);
        cards.set(String(next.card.ref), next.card);
      }
      return route.fulfill({ json: next.answer });
    }
    if (body.op === 'updateRequest') return route.fulfill({ json: requestEdits.shift() ?? { ok: true, ref: '1001', hash: 'rh2' } });
    if (body.op === 'assignNumber') return route.fulfill({ json: { ok: true, ref: '1050', refAlias: 'SH-OLD12' } });
    if (body.op === 'block' && opts.block) return route.fulfill({ json: opts.block });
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

// The summary is sent from the booking's card (the redesign took it off the list row).
test('a booking with an email has "שליחת סיכום": one call per click, the outcome announced', async ({ page }) => {
  const cardOf = (b: any) => ({ ...b, kind: 'booking', status: 'מאושרת', historyKeys: [b.ref], numbered: true, payable: false });
  const calls = await fakeConsole(page, { bookings: [booking(), booking({ id: 'book-2', ref: '1004', name: 'בלי מייל', email: '' })], found: [cardOf(booking()), cardOf(booking({ id: 'book-2', ref: '1004', name: 'בלי מייל', email: '' }))], summary: [{ ok: true, emailed: true }, { ok: false, emailed: false, error: 'send' }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'בלי מייל', exact: true }).click();
  await expect(page.locator('#card-h')).toHaveText('בלי מייל');
  await expect(page.getByRole('button', { name: /שליחת סיכום הזמנה במייל לבלי מייל/ }), 'no email, no button').toHaveCount(0);
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  const button = page.getByRole('button', { name: 'שליחת סיכום הזמנה במייל לרון בדיקה' });
  await expect(button).toBeVisible();
  await axe(page);
  await button.click();
  await expect(page.locator('#booking-card')).toContainText('סיכום ההזמנה נשלח במייל.');
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  await button.click();
  await expect(page.locator('#booking-card')).toContainText('הסיכום לא נשלח: Google לא שלח את המייל');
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
  // The confirmation step is in the request's frame.
  await expect(page.locator('#request-frame')).toContainText('מחיר בשקלים שלמים, בין 1 ל-100,000');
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
  const frame = page.locator('#request-frame');
  await expect(frame).toContainText('יישמר כמחיר המוסכם: ₪21,000');
  await expect(frame).toContainText('המחיר רחוק מהערכת האתר');
  await price.fill('2000');
  await expect(frame).not.toContainText('המחיר רחוק');
  // Typing then tapping confirm at once: the page doesn't re-render on leaving the field (Playwright's
  // click waits for a stable button, so this checks the flow, not a layout shift).
  await card.getByRole('button', { name: 'כן, לאשר' }).click();
  await expect(page.locator('[data-result-for="req-1"]')).toContainText('המחיר המוסכם לא תקין');
  expect(calls.filter((c) => c.op === 'decide')).toHaveLength(1);
});

test('a booking row and its card still fit a 320px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fakeConsole(page, { bookings: [booking({ cancellable: true })], found: [{ ...booking({ cancellable: true }), kind: 'booking', status: 'מאושרת', historyKeys: ['1002'], numbered: true }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll').toBe(true);
  const who = await page.locator('#screen-bookings .bk .nm').first().boundingBox();
  expect(who!.width, 'the name keeps a readable width').toBeGreaterThan(90);
  // The summary is sent from the card (a sheet over the list).
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.getByRole('button', { name: 'שליחת סיכום הזמנה במייל לרון בדיקה' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll with the card open').toBe(true);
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

// The notes moved from the list row to the booking's card.
test('the booking card shows the internal note apart from the guest\'s note', async ({ page }) => {
  const b = booking({ notes: 'מגיעים עם תינוק', internalNote: 'להכין עריסה' });
  await fakeConsole(page, { bookings: [b], found: [{ ...b, kind: 'booking', status: 'מאושרת', historyKeys: ['1002'], numbered: true }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  const item = page.locator('#booking-card');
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

// ---- P5: editing a booking, adding nights and services, manual creation (docs/private/p5-editing-plan.md).
// A one-night bride booking (prep day + wedding night, Tuesday 9.3.2027), agreed at the list's 2,750.
const BRIDE_REQ = { stayType: 'bride_day_wedding_night', checkIn: '2027-03-09', checkOut: '2027-03-10', start: '2027-03-08', end: '2027-03-10', nights: 1, adults: 2, participants: 3, name: 'כלה בדיקה', phone: '0501234567', email: 'bride@example.com', notes: '', lang: 'he', estimate: 2750, ref: '1010' };
function brideCard(extra: Record<string, unknown> = {}) {
  return {
    kind: 'booking', id: 'bk-1', ref: '1010', refAlias: '', name: 'כלה בדיקה', stayLabel: 'יום התארגנות + ליל כלולות', start: '2027-03-08', end: '2027-03-10', status: 'מאושרת',
    phone: '0501234567', email: 'bride@example.com', notes: '', estimate: 2750, agreedPrice: 2750, numbered: true, adults: 2, participants: 3, nights: 1, source: 'console', stayType: 'bride_day_wedding_night', checkIn: '2027-03-09',
    historyKeys: ['1010', 'bk-1'], hash: 'h1', priceNow: 2750, priceAgreed: true, pricing: null, editable: true, stayShape: '', started: false, ended: false, extraNights: 0, origin: '',
    edit: { stayType: 'bride_day_wedding_night', checkIn: '2027-03-09', checkOut: '', extraNights: 0, adults: 2, participants: 3, name: 'כלה בדיקה', phone: '0501234567', email: 'bride@example.com', notes: '' },
    request: BRIDE_REQ, range: { start: '2027-03-08', end: '2027-03-10' },
    ...extra,
  };
}
const COUPLE_REQ = { stayType: 'couple', checkIn: '2027-03-09', checkOut: '2027-03-11', start: '2027-03-09', end: '2027-03-11', nights: 2, adults: 2, participants: 0, name: 'זוג בדיקה', phone: '0507654321', email: '', notes: '', lang: 'he', estimate: 2100, ref: '1011' };
function coupleCard(extra: Record<string, unknown> = {}) {
  return {
    kind: 'booking', id: 'bk-2', ref: '1011', refAlias: '', name: 'זוג בדיקה', stayLabel: 'אירוח זוגי בוטיק', start: '2027-03-09', end: '2027-03-11', status: 'מאושרת',
    phone: '0507654321', email: '', notes: '', estimate: 2100, agreedPrice: 0, numbered: true, adults: 2, participants: 0, nights: 2, source: 'console', stayType: 'couple', checkIn: '2027-03-09',
    historyKeys: ['1011'], hash: 'c1', priceNow: 2100, priceAgreed: true, pricing: null, editable: true, stayShape: '', started: false, ended: false, extraNights: 0, origin: 'whatsapp',
    edit: { stayType: 'couple', checkIn: '2027-03-09', checkOut: '2027-03-11', extraNights: 0, adults: 2, participants: 0, name: 'זוג בדיקה', phone: '0507654321', email: '', notes: '' },
    request: COUPLE_REQ, range: { start: '2027-03-09', end: '2027-03-11' },
    ...extra,
  };
}

async function openCard(page: Page, q: string, name: RegExp) {
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.getByLabel('חיפוש הזמנה לפי מספר או שם').fill(q);
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await page.locator('#search-results').getByRole('button', { name }).click();
  return page.locator('#booking-card');
}

test('z8r3fe7ecm: a night after and a service typed by hand: the preview, the save, and the card reopened with the new total', async ({ page }) => {
  const after = brideCard({
    hash: 'h2', nights: 2, end: '2027-03-11', range: { start: '2027-03-08', end: '2027-03-11' }, extraNights: 1, priceNow: 4100, estimate: 4100, agreedPrice: 4100,
    edit: { ...brideCard().edit, extraNights: 1 },
    pricing: { base: 2750, addedNights: 1050, extras: [{ label: 'ארוחת בוקר', price: 300 }], discountPct: 0, manualPrice: null, final: 4100, agreed: true },
  });
  const calls = await fakeConsole(page, { found: [brideCard()], update: [{ answer: { ok: true, ref: '1010', hash: 'h2', whatsapp: 'https://wa.me/972501234567?text=x', nights: 2 }, card: after }] });
  const card = await openCard(page, 'כלה', /כלה בדיקה/);
  await expect(card).toContainText('מחיר מוסכם');
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await expect(form).toContainText('שמירה כותבת מחדש את תיאור האירוע ביומן');
  await expect(form.getByRole('button', { name: 'שמירת השינויים' }), 'nothing changed yet').toBeDisabled();
  await expect(form).toContainText('אין שינוי לשמור');
  await form.getByLabel('לילות נוספים אחרי ליל החתונה').fill('1');
  await form.getByRole('button', { name: '＋ שירות נוסף' }).click();
  await form.getByLabel('שירות 1', { exact: true }).fill('ארוחת בוקר');
  await form.getByLabel('מחיר ₪').fill('300');
  const preview = form.locator('#edit-preview');
  await expect(preview).toContainText('2 לילות');
  await expect(preview).toContainText('תוספת לילות');
  await expect(preview).toContainText('₪1,050');
  await expect(preview).toContainText('₪4,100');
  await expect(preview).toContainText('התאריכים החדשים פנויים');
  await expect(preview.locator('details')).toContainText('הסיכום שיישלח לאורח/ת (בלי מחיר)');
  await axe(page);
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  const result = card.locator('#edit-result');
  await expect(result).toContainText('השינויים נשמרו');
  await expect(result.getByRole('link', { name: /שליחת עדכון ב-WhatsApp/ })).toBeVisible();
  await expect(card).toContainText('₪4,100');
  await expect(card.getByLabel('פירוט המחיר')).toContainText('ארוחת בוקר');
  await expect(card).toContainText('1010');
  const save = calls.find((c) => c.op === 'updateBooking')!;
  expect(save.id).toBe('bk-1');
  expect(save.args).toMatchObject({ hash: 'h1', final: 4100, changes: { stayType: 'bride_day_wedding_night', checkIn: '2027-03-09', extraNights: 1, extras: [{ label: 'ארוחת בוקר', price: 300 }], discountPct: 0, manualPrice: null } });
  expect(save.args.requestId).toBeTruthy();
  expect(calls.some((c) => c.op === 'checkEdit' && c.args.changes.extraNights === 1), 'the live check ran on the new stay').toBe(true);
  await axe(page);
});

test('a discount and a manual price separately; a manual total asks what to do after a change; each save its own requestId', async ({ page }) => {
  const manual = coupleCard({ pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: 2000, final: 2000, agreed: true }, priceNow: 2000, hash: 'c2' });
  const calls = await fakeConsole(page, { found: [coupleCard(), { ...manual, id: 'bk-3', ref: '1012', name: 'ידני בדיקה' }], update: [{ answer: { ok: true, ref: '1011', hash: 'c3' } }, { answer: { ok: true, ref: '1012', hash: 'c4' } }] });
  const card = await openCard(page, 'זוג', /זוג בדיקה/);
  await expect(card, 'the origin of a manual booking').toContainText('WhatsApp');
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByLabel('הנחה ב-%').fill('10');
  await expect(form.locator('#edit-preview')).toContainText('₪1,890');
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  expect(calls.filter((c) => c.op === 'updateBooking')[0].args).toMatchObject({ final: 1890, changes: { discountPct: 10, manualPrice: null } });

  const second = await openCard(page, 'ידני', /ידני בדיקה/);
  await second.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const f2 = second.getByRole('group', { name: 'עריכת ההזמנה' });
  await expect(f2.getByLabel('מחיר ידני ב-₪ (מחליף את החישוב; לא חובה)')).toHaveValue('2000');
  await f2.getByLabel('עזיבה').fill('2027-03-12');
  // A Thursday night is added to an agreed 2,100: +1,200 to the additions; the manual total waits for a choice.
  await expect(f2.getByRole('button', { name: /להוסיף את התוספות למחיר הידני \(₪3,200\)/ })).toBeVisible();
  await f2.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(f2).toContainText('יש מחיר ידני: צריך לבחור');
  expect(calls.filter((c) => c.op === 'updateBooking')).toHaveLength(1);
  await f2.getByRole('button', { name: /להוסיף את התוספות/ }).click();
  await expect(f2.locator('#edit-preview')).toContainText('₪3,200');
  await axe(page);
  await f2.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(second.locator('#edit-result')).toContainText('השינויים נשמרו');
  const saves = calls.filter((c) => c.op === 'updateBooking');
  expect(saves[1].args).toMatchObject({ final: 3200, changes: { checkOut: '2027-03-12', manualPrice: 3200, manualChoice: 'add' } });
  expect(saves[1].args.requestId).not.toBe(saves[0].args.requestId);
});

test('the edit is refused plainly: taken nights, a new clash, a stale card (reload), a stay that only Google Calendar can change', async ({ page }) => {
  await fakeConsole(page, {
    found: [brideCard(), coupleCard({ id: 'bk-4', ref: '1013', name: 'נמתח בדיקה', stayShape: 'stretched_before' })],
    check: { ok: true, valid: true, conflicts: ['2027-03-10'], rows: [] },
    update: [
      { answer: { ok: false, error: 'unavailable', nights: ['2027-03-10'] } },
      { answer: { ok: false, error: 'unavailable', nights: ['2027-03-08'] } },
      { answer: { ok: false, error: 'stale' } },
    ],
  });
  const card = await openCard(page, 'כלה', /כלה בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByLabel('לילות נוספים אחרי ליל החתונה').fill('1');
  await expect(form.locator('#edit-preview')).toContainText('תפוס: 10.03.2027');
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(form.getByRole('alert')).toContainText('אי אפשר לשמור: 10.03.2027 כבר תפוס. לא נשמר דבר.');
  await form.getByLabel('לילות נוספים אחרי ליל החתונה').fill('0');
  await form.getByLabel('לילה לפני החתונה (בחבילה)').check();
  // Adding the night before: every package with the night before arrives at 15:00, so no note about an arrival hour.
  await expect(form).not.toContainText('החבילה המשולבת מגיעה');
  // The combined package has no list price here: an agreed price is never dropped.
  await expect(form).toContainText('למסלול החדש אין מחיר במחירון');
  await form.getByRole('button', { name: /להשאיר את המחיר הקודם/ }).click();
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(form.getByRole('alert')).toContainText('אי אפשר לשמור: 08.03.2027 כבר תפוס. לא נשמר דבר.');
  await expect(form.getByRole('alert')).not.toContainText('החבילה המשולבת');
  await form.getByLabel('שם').fill('כלה בדיקה ב');
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(form.getByRole('alert')).toContainText('ההזמנה השתנתה בינתיים');
  await expect(form.getByRole('button', { name: 'טעינה מחדש' })).toBeVisible();
  await axe(page);
  const other = await openCard(page, 'נמתח', /נמתח בדיקה/);
  await other.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  await expect(other).toContainText('לשנות ביומן Google, או לבטל ולהזמין מחדש');
  await expect(other.getByLabel('הגעה')).toHaveCount(0);
});

test('an email change whose invitation failed offers to invite again, with the card\'s state and a new requestId', async ({ page }) => {
  const after = brideCard({ email: 'new@example.com', hash: 'h3', invitePending: true, edit: { ...brideCard().edit, email: 'new@example.com' }, request: { ...BRIDE_REQ, email: 'new@example.com' } });
  const calls = await fakeConsole(page, { found: [brideCard()], update: [{ answer: { ok: true, ref: '1010', hash: 'h3', invited: false, whatsapp: 'https://wa.me/972501234567?text=x' }, card: after }, { answer: { ok: true, ref: '1010', hash: 'h3', invited: true, retried: true }, card: { ...after, invitePending: false } }] });
  const card = await openCard(page, 'כלה', /כלה בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByLabel('מייל (לא חובה)').fill('new@example.com');
  await form.getByLabel('לשלוח לאורח/ת הודעת עדכון מ-Google').check();
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('הזימון ליומן לכתובת החדשה לא נשלח');
  await card.getByRole('button', { name: 'לשלוח את הזימון שוב' }).click();
  await expect(card).toContainText('הזימון נשלח.');
  await expect(card.getByRole('button', { name: 'לשלוח את הזימון שוב' }), 'sent: no longer offered').toHaveCount(0);
  const saves = calls.filter((c) => c.op === 'updateBooking');
  expect(saves[0].args).toMatchObject({ notifyGuest: true, changes: { email: 'new@example.com' } });
  expect(saves[1].args).toMatchObject({ hash: 'h3', changes: { email: 'new@example.com', name: 'כלה בדיקה' } });
  expect(saves[1].args.requestId).not.toBe(saves[0].args.requestId);
});

test('the bookings list shows the price now (agreed or an estimate) and a manual booking\'s origin; the card sends a summary', async ({ page }) => {
  const calls = await fakeConsole(page, {
    bookings: [booking({ priceNow: 1890, priceAgreed: true, kind: 'phone', source: 'console', origin: 'whatsapp' }), booking({ id: 'book-9', ref: '1009', name: 'אתר בדיקה', start: '2026-12-14', end: '2026-12-16', stay: { start: '2026-12-14T15:00', end: '2026-12-16T11:00' }, priceNow: 2100, priceAgreed: false })],
    found: [brideCard()],
  });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const items = page.locator('#bookings-upcoming li');
  await expect(items.first()).toContainText('מחיר מוסכם ₪1,890');
  await expect(items.first().locator('.nm .pill'), 'the origin pill (the labels are apart, P6)').toHaveText('WhatsApp');
  await expect(items.nth(1)).toContainText('הערכה ₪2,100');
  const card = await openCard(page, 'כלה', /כלה בדיקה/);
  await card.getByRole('button', { name: 'שליחת סיכום' }).click();
  await expect(card).toContainText('סיכום ההזמנה נשלח במייל.');
  expect(calls.filter((c) => c.op === 'sendSummary').map((c) => c.id)).toEqual(['bk-1']);
});

test('manual creation: the origin, a discount on the list\'s quote, the number; the list\'s quote is sent as such', async ({ page }) => {
  const calls = await fakeConsole(page, { block: { ok: true, result: 'booked', kind: 'phone', id: 'ph-2', ref: '1020', start: '2026-12-20', end: '2026-12-22', nights: 2, snapshot: true, invited: false, whatsapp: 'https://wa.me/972501111111?text=x' } });
  await phoneForm(page, '2026-12-20', '2026-12-22');
  const panel = page.locator('#block-panel');
  await expect(panel.locator('[data-choice="kind"][data-value="phone"]')).toContainText('הזמנה ידנית');
  await panel.locator('[data-choice="origin"][data-value="whatsapp"]').click();
  await panel.getByLabel('פרט קצר על המקור (לא חובה, פנימי)').fill('קבוצת כלות');
  // Sunday and Monday nights: 1,050 each on the list.
  await expect(panel.locator('#bf-total')).toContainText('₪2,100 (לפי המחירון)');
  await panel.getByLabel('הנחה ב-% (לא חובה)').fill('10');
  await expect(panel.locator('#bf-total')).toContainText('₪1,890');
  await axe(page);
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await expect(panel).toContainText('לשמור הזמנה ידנית של טל בדיקה');
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('מספר הזמנה: 1020');
  expect(calls.find((c) => c.op === 'block')!.args).toMatchObject({ kind: 'phone', origin: 'whatsapp', originNote: 'קבוצת כלות', discountPct: 10, useListPrice: true, price: 2100 });
});

test('a pending request: its details and an agreed price are edited; the stale check uses the request as the form opened it', async ({ page }) => {
  let hash = 'rh1';
  const calls = await fakeConsole(page, { requests: () => [{ ...REQUEST, hash, agreedPrice: 0 }], requestEdit: [{ ok: false, error: 'stale' }, { ok: true, ref: '1001', hash: 'rh3' }] });
  await page.goto('/admin/');
  // The request opens in the frame, where its details are edited.
  await page.locator('#pending [data-request-id="req-1"]').getByRole('button', { name: 'דנה בדיקה' }).click();
  const card = page.locator('#request-frame [data-request-id="req-1"]');
  await card.getByRole('button', { name: 'עריכת פרטים של דנה בדיקה' }).click();
  await expect(card.getByLabel('שם')).toBeFocused();
  await card.getByLabel('שם').fill('דנה לוי');
  await card.getByLabel('מחיר מוסכם ב-₪ (לא חובה; ממלא מראש את האישור)').fill('1900');
  await axe(page);
  // The request changes elsewhere while the form is open, and the list refreshes under it.
  hash = 'rh2';
  await Promise.all([
    page.waitForResponse((r) => r.url().startsWith(FAKE) && (r.request().postData() ?? '').includes('"op":"overview"')),
    page.locator('#refresh-btn').click(),
  ]);
  await expect(card.getByLabel('שם'), 'the refresh keeps the open form and what was typed').toHaveValue('דנה לוי');
  await card.getByRole('button', { name: 'שמירת הפרטים' }).click();
  await expect(card.getByRole('alert')).toContainText('הבקשה השתנתה בינתיים');
  await expect(card.getByLabel('שם'), 'the form shows the request as it is now').toHaveValue('דנה בדיקה');
  await card.getByLabel('שם').fill('דנה לוי');
  await card.getByRole('button', { name: 'שמירת הפרטים' }).click();
  await expect(card.getByRole('button', { name: 'עריכת פרטים של דנה בדיקה' })).toBeVisible();
  const edits = calls.filter((c) => c.op === 'updateRequest');
  expect(edits[0].args).toMatchObject({ hash: 'rh1', changes: { name: 'דנה לוי', phone: '0501234567', email: 'dana@example.com', agreedPrice: 1900 } });
  expect(edits[1].args).toMatchObject({ hash: 'rh2', changes: { name: 'דנה לוי' } });
  expect(edits[1].args.requestId).not.toBe(edits[0].args.requestId);
});

test('a manual total with "add" follows every later change: a night, then a service, saves manual + all the additions', async ({ page }) => {
  const manual = coupleCard({ id: 'bk-3', ref: '1012', name: 'ידני בדיקה', pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: 2000, final: 2000, agreed: true }, priceNow: 2000, hash: 'c2' });
  const calls = await fakeConsole(page, { found: [manual], update: [{ answer: { ok: true, ref: '1012', hash: 'c4' } }] });
  const card = await openCard(page, 'ידני', /ידני בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByLabel('עזיבה').fill('2027-03-12');
  await form.getByRole('button', { name: /להוסיף את התוספות למחיר הידני \(₪3,200\)/ }).click();
  await expect(form.getByLabel('מחיר ידני ב-₪ (מחליף את החישוב; לא חובה)')).toHaveValue('3200');
  await form.getByRole('button', { name: '＋ שירות נוסף' }).click();
  await form.getByLabel('שירות 1', { exact: true }).fill('יין');
  await form.getByLabel('מחיר ₪').fill('300');
  await expect(form.getByLabel('מחיר ידני ב-₪ (מחליף את החישוב; לא חובה)')).toHaveValue('3500');
  await expect(form.locator('#edit-preview')).toContainText('₪3,500');
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  expect(calls.find((c) => c.op === 'updateBooking')!.args).toMatchObject({ final: 3500, changes: { manualPrice: 3500, manualChoice: 'add', extras: [{ label: 'יין', price: 300 }] } });
});

test('a manual total kept as it is is asked about again after a later change', async ({ page }) => {
  const manual = coupleCard({ id: 'bk-3', ref: '1012', name: 'ידני בדיקה', pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: 2000, final: 2000, agreed: true }, priceNow: 2000, hash: 'c2' });
  const calls = await fakeConsole(page, { found: [manual] });
  const card = await openCard(page, 'ידני', /ידני בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByLabel('עזיבה').fill('2027-03-12');
  await form.getByRole('button', { name: 'להשאיר ₪2,000' }).click();
  await expect(form.getByRole('button', { name: 'להשאיר ₪2,000' })).toHaveAttribute('aria-pressed', 'true');
  await form.getByLabel('עזיבה').fill('2027-03-13');
  await expect(form.getByRole('button', { name: 'להשאיר ₪2,000' })).toHaveAttribute('aria-pressed', 'false');
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(form).toContainText('יש מחיר ידני: צריך לבחור');
  expect(calls.filter((c) => c.op === 'updateBooking')).toHaveLength(0);
});

test('approval with a price agreed on the request: the card is filled with it, and cleared it is sent as "none"', async ({ page }) => {
  const calls = await fakeConsole(page, { requests: [{ ...REQUEST, hash: 'rh1', agreedPrice: 1900 }] });
  await page.goto('/admin/');
  const card = page.locator('[data-request-id="req-1"]');
  await expect(card).toContainText('מחיר מוסכם');
  await card.getByRole('button', { name: '✓ אישור' }).click();
  const price = card.getByLabel('מחיר מוסכם ב-₪ (לא חובה)');
  await expect(price).toHaveValue('1900');
  await price.fill('');
  await card.getByRole('button', { name: 'כן, לאשר' }).click();
  await expect(page.locator('[data-result-for="req-1"]')).toContainText('אושרה');
  expect(calls.find((c) => c.op === 'decide')!.args).toEqual({ agreedPrice: 'none' });
});

test('a pending invitation is offered on the card itself, after the result was closed or on a later visit', async ({ page }) => {
  const pending = brideCard({ email: 'new@example.com', invitePending: true, edit: { ...brideCard().edit, email: 'new@example.com' }, request: { ...BRIDE_REQ, email: 'new@example.com' } });
  const calls = await fakeConsole(page, { found: [pending], update: [{ answer: { ok: true, ref: '1010', hash: 'h1', invited: true, retried: true }, card: { ...pending, invitePending: false } }] });
  const card = await openCard(page, 'כלה', /כלה בדיקה/);
  await expect(card).toContainText('הזימון ליומן לכתובת המעודכנת עוד לא נשלח');
  await axe(page);
  await card.getByRole('button', { name: 'לשלוח את הזימון שוב' }).click();
  await expect(card).toContainText('הזימון נשלח.');
  await expect(card.getByRole('button', { name: 'לשלוח את הזימון שוב' })).toHaveCount(0);
  expect(calls.find((c) => c.op === 'updateBooking')!.args).toMatchObject({ hash: 'h1', changes: { email: 'new@example.com' } });
});

test('field and service errors follow the form: a new service row is not an error until typed in; a fixed date clears its error', async ({ page }) => {
  await fakeConsole(page, { found: [coupleCard()] });
  const card = await openCard(page, 'זוג', /זוג בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByRole('button', { name: '＋ שירות נוסף' }).click();
  const extrasError = form.locator('#ef-extras-err');
  await expect(extrasError, 'no error for a row not typed in yet').toBeHidden();
  await form.getByLabel('שירות 1', { exact: true }).fill('יין');
  await expect(extrasError, 'a price is still missing').toBeVisible();
  await expect(form.locator('#ef-xp-0'), 'the bad cell is marked').toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('#ef-xl-0')).not.toHaveAttribute('aria-invalid', 'true');
  await form.getByLabel('מחיר ₪').fill('150');
  await expect(extrasError).toBeHidden();
  await expect(form.locator('#ef-xp-0')).not.toHaveAttribute('aria-invalid', 'true');
  // An empty row, then save: refused, and the focus lands on the row that is wrong.
  await form.getByRole('button', { name: '＋ שירות נוסף' }).click();
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(form.locator('#ef-xl-1')).toBeFocused();
  await expect(form.locator('#ef-xl-1')).toHaveAttribute('aria-describedby', 'ef-extras-err');
  await form.getByRole('button', { name: 'הסרה של שירות 2' }).click();
  await expect(extrasError).toBeHidden();
  const out = form.getByLabel('עזיבה');
  await out.fill('2027-03-08');
  await expect(out).toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('#ef-checkOut-err')).toBeVisible();
  await axe(page);
  await out.fill('2027-03-12');
  await expect(out).not.toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('#ef-checkOut-err')).toBeHidden();
  await expect(form.locator('#edit-preview')).toContainText('₪3,450');
});

test('an agreed night before + prep day switched to the combined package without a list price keeps its previous total', async ({ page }) => {
  const req = { ...BRIDE_REQ, stayType: 'bride_night_day', estimate: 2650 };
  const nightDay = brideCard({ stayType: 'bride_night_day', stayLabel: 'לילה לפני + יום כלה', estimate: 2650, agreedPrice: 2650, priceNow: 2650, request: req, edit: { ...brideCard().edit, stayType: 'bride_night_day' } });
  const calls = await fakeConsole(page, { found: [nightDay] });
  const card = await openCard(page, 'כלה', /כלה בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByLabel('ליל החתונה (לילה אחרי ההתארגנות)').check();
  await expect(form).toContainText('למסלול החדש אין מחיר במחירון');
  await form.getByRole('button', { name: 'להשאיר את המחיר הקודם (₪2,650)' }).click();
  await expect(form.getByRole('button', { name: /להוסיף את התוספות למחיר הידני/ }), 'no manual total before: no add/keep pair').toHaveCount(0);
  await expect(form.locator('#edit-preview')).toContainText('₪2,650');
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  expect(calls.find((c) => c.op === 'updateBooking')!.args).toMatchObject({ final: 2650, changes: { stayType: 'bride_combined', manualPrice: 2650, manualChoice: 'kept' } });
});

test('an amount typed as "1,500" is refused in every form, saving twice sends nothing, and the text stays as typed', async ({ page }) => {
  const calls = await fakeConsole(page, { requests: [{ ...REQUEST, hash: 'rh1', agreedPrice: 0 }], found: [coupleCard()] });
  await page.goto('/admin/');
  await page.locator('#pending [data-request-id="req-1"]').getByRole('button', { name: 'דנה בדיקה' }).click();
  const req = page.locator('#request-frame [data-request-id="req-1"]');
  await req.getByRole('button', { name: 'עריכת פרטים של דנה בדיקה' }).click();
  const agreed = req.getByLabel('מחיר מוסכם ב-₪ (לא חובה; ממלא מראש את האישור)');
  await agreed.fill('1,500');
  for (let click = 0; click < 2; click++) {
    await req.getByRole('button', { name: 'שמירת הפרטים' }).click();
    await expect(req).toContainText('מספר שלם בלבד');
    await expect(agreed).toHaveAttribute('aria-invalid', 'true');
    await expect(agreed, 'the typed text stays').toHaveValue('1,500');
  }
  expect(calls.filter((c) => c.op === 'updateRequest'), 'a second save sends nothing either').toHaveLength(0);

  const card = await openCard(page, 'זוג', /זוג בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  const discount = form.getByLabel('הנחה ב-%');
  await discount.fill('1,500');
  await expect(form.locator('#ef-discountPct-err')).toContainText('מספר שלם בלבד');
  await expect(discount).toHaveAttribute('aria-invalid', 'true');
  const manual = form.getByLabel('מחיר ידני ב-₪ (מחליף את החישוב; לא חובה)');
  await manual.fill('2e');
  for (let click = 0; click < 2; click++) {
    await form.getByRole('button', { name: 'שמירת השינויים' }).click();
    await expect(form.getByRole('alert')).toContainText('יש שדות לתקן');
    await expect(discount).toHaveValue('1,500');
    await expect(manual).toHaveValue('2e');
    await expect(form.locator('#ef-manualPrice-err')).toContainText('מספר שלם בלבד');
  }
  expect(calls.filter((c) => c.op === 'updateBooking'), 'nothing saved').toHaveLength(0);
});

test('removing a middle service whose price is wrong: the next one keeps its own price, and the save sends it', async ({ page }) => {
  const calls = await fakeConsole(page, { found: [coupleCard()] });
  const card = await openCard(page, 'זוג', /זוג בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  for (const [i, label, price] of [[0, 'א', '100'], [1, 'ב', '1,500'], [2, 'ג', '200']] as const) {
    await form.getByRole('button', { name: '＋ שירות נוסף' }).click();
    await form.locator(`#ef-xl-${i}`).fill(label);
    await form.locator(`#ef-xp-${i}`).fill(price);
  }
  await expect(form.locator('#ef-xp-1')).toHaveAttribute('aria-invalid', 'true');
  await form.getByRole('button', { name: 'הסרה של שירות 2' }).click();
  await expect(form.locator('#ef-xl-1'), 'the row now in its place').toBeFocused();
  await expect(form.locator('#ef-xl-1')).toHaveValue('ג');
  await expect(form.locator('#ef-xp-1')).toHaveValue('200');
  await expect(form.locator('#ef-extras-err')).toBeHidden();
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  expect(calls.find((c) => c.op === 'updateBooking')!.args).toMatchObject({ final: 2400, changes: { extras: [{ label: 'א', price: 100 }, { label: 'ג', price: 200 }] } });
});

test('a manual-price choice replaces a wrongly typed total and clears its error', async ({ page }) => {
  const manual = coupleCard({ id: 'bk-3', ref: '1012', name: 'ידני בדיקה', pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 0, manualPrice: 2000, final: 2000, agreed: true }, priceNow: 2000, hash: 'c2' });
  await fakeConsole(page, { found: [manual] });
  const card = await openCard(page, 'ידני', /ידני בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  const field = form.getByLabel('מחיר ידני ב-₪ (מחליף את החישוב; לא חובה)');
  await field.fill('2,000');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await form.getByLabel('עזיבה').fill('2027-03-12');
  await form.getByRole('button', { name: /להוסיף את התוספות למחיר הידני \(₪3,200\)/ }).click();
  await expect(field).toHaveValue('3200');
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('#ef-manualPrice-err')).toBeHidden();
});

test('the manual booking form keeps a wrongly typed discount through a kind switch and going back, and refuses it until fixed', async ({ page }) => {
  const calls = await fakeConsole(page);
  await phoneForm(page, '2026-12-20', '2026-12-21');
  const disc = () => page.locator('#bf-discountPct');
  await disc().fill('1,500');
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await expect(page.locator('#bf-discountPct-err')).toContainText('מספר שלם בלבד');
  await expect(disc()).toHaveValue('1,500');
  await page.locator('[data-choice="kind"][data-value="hold"]').click();
  await page.locator('[data-choice="kind"][data-value="phone"]').click();
  await expect(disc(), 'a kind switch keeps it').toHaveValue('1,500');
  await page.locator('[data-block="back"]').click();
  await page.locator('[data-block="continue"]').click();
  await expect(disc(), 'going back keeps it').toHaveValue('1,500');
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await expect(page.locator('#bf-discountPct-err')).toContainText('מספר שלם בלבד');
  expect(calls.filter((c) => c.op === 'block')).toHaveLength(0);
  await disc().fill('10');
  await page.getByRole('button', { name: 'שמירת ההזמנה' }).click();
  await page.getByRole('button', { name: 'כן, לשמור' }).click();
  await expect(page.locator('#block-result')).toContainText('נשמרה');
  expect(calls.find((c) => c.op === 'block')!.args.discountPct).toBe(10);
});

test('a discount that is not a whole number is a field error, not a missing price; under a manual total a discount is shown as not applied', async ({ page }) => {
  const after = coupleCard({ hash: 'c9', priceNow: 1800, pricing: { base: 2100, addedNights: 0, extras: [], discountPct: 10, manualPrice: 1800, final: 1800, agreed: true } });
  const calls = await fakeConsole(page, { found: [coupleCard()], update: [{ answer: { ok: true, ref: '1011', hash: 'c9' }, card: after }] });
  const card = await openCard(page, 'זוג', /זוג בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  const discount = form.getByLabel('הנחה ב-%');
  await discount.fill('1,5');
  await expect(form.locator('#ef-discountPct-err')).toContainText('מספר שלם בלבד');
  await expect(form, 'no false "no list price" box').not.toContainText('למסלול החדש אין מחיר במחירון');
  await expect(form.getByRole('button', { name: /להשאיר את המחיר הקודם/ })).toHaveCount(0);
  await discount.fill('10');
  await form.getByLabel('מחיר ידני ב-₪ (מחליף את החישוב; לא חובה)').fill('1800');
  await expect(form.locator('#edit-preview')).toContainText('לא חל: מחיר ידני');
  // The discount the manual total makes on the original, as the payable card's money block shows it (P6 §12.5).
  await expect(form.locator('#edit-preview')).toContainText('הנחה (מחיר ידני)−₪300');
  await expect(form.locator('#edit-preview')).toContainText('₪1,800');
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  await expect(card.getByLabel('פירוט המחיר')).toContainText('10% (לא חל: מחיר ידני)');
  expect(calls.find((c) => c.op === 'updateBooking')!.args).toMatchObject({ final: 1800, changes: { discountPct: 10, manualPrice: 1800 } });
});

// P2: on a Friday or holiday eve the night before is part of every bride package (ClickUp z8r3feb5cv).
test('the edit form on a Friday wedding: the night before is checked and fixed, and the Friday package is sent', async ({ page }) => {
  const calls = await fakeConsole(page, { found: [brideCard()], update: [{ answer: { ok: true, ref: '1010', hash: 'h2' } }] });
  const card = await openCard(page, 'כלה', /כלה בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  const before = form.getByLabel('לילה לפני החתונה (בחבילה)');
  await expect(before).not.toBeChecked();
  await expect(before).toBeEnabled();
  // The wedding moves to Friday 12.3.2027: the package becomes the Friday one with the wedding night.
  await form.getByLabel('תאריך החתונה').fill('2027-03-12');
  await expect(before).toBeChecked();
  await expect(before).toBeDisabled();
  await expect(form.locator('#ef-friday-hint')).toHaveText('בשישי ובערב חג הלילה שלפני הוא חלק מהמסלול');
  // Without the wedding night: the Friday package, priced as the night before + prep day.
  await form.getByLabel('ליל החתונה (לילה אחרי ההתארגנות)').uncheck();
  await expect(before).toBeChecked();
  // The live check (debounced) asks for the Friday package before anything is saved.
  await expect.poll(() => calls.some((c) => c.op === 'checkEdit' && c.args.changes.stayType === 'bride_friday'), { message: 'the live check asked for the Friday package' }).toBe(true);
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  const save = calls.find((c) => c.op === 'updateBooking')!;
  expect(save.args.changes).toMatchObject({ stayType: 'bride_friday', checkIn: '2027-03-12', extraNights: 0 });
});

test('the edit form: a Friday package moved to an ordinary day becomes its regular counterpart; an older regular Friday booking keeps its type', async ({ page }) => {
  const friday = brideCard({
    id: 'bk-5', ref: '1015', name: 'שישי בדיקה', stayType: 'bride_friday', stayLabel: 'לילה לפני + התארגנות בשישי', checkIn: '2027-03-12', start: '2027-03-11', end: '2027-03-13',
    edit: { ...brideCard().edit, stayType: 'bride_friday', checkIn: '2027-03-12', name: 'שישי בדיקה' },
    request: { ...BRIDE_REQ, stayType: 'bride_friday', checkIn: '2027-03-12', checkOut: '2027-03-13', start: '2027-03-11', end: '2027-03-13', name: 'שישי בדיקה', ref: '1015' }, range: { start: '2027-03-11', end: '2027-03-13' },
  });
  const old = brideCard({
    id: 'bk-6', ref: '1016', name: 'ישנה בדיקה', stayType: 'bride_night_day', stayLabel: 'לילה לפני + יום כלה', checkIn: '2027-03-12', start: '2027-03-11', end: '2027-03-13',
    edit: { ...brideCard().edit, stayType: 'bride_night_day', checkIn: '2027-03-12', name: 'ישנה בדיקה' },
    request: { ...BRIDE_REQ, stayType: 'bride_night_day', checkIn: '2027-03-12', checkOut: '2027-03-13', start: '2027-03-11', end: '2027-03-13', name: 'ישנה בדיקה', ref: '1016' }, range: { start: '2027-03-11', end: '2027-03-13' },
  });
  const calls = await fakeConsole(page, { found: [friday, old], update: [{ answer: { ok: true, ref: '1015', hash: 'h3' } }, { answer: { ok: true, ref: '1016', hash: 'h4' } }] });
  const card = await openCard(page, 'שישי', /שישי בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  await form.getByLabel('תאריך החתונה').fill('2027-03-16');
  await expect(form.getByLabel('לילה לפני החתונה (בחבילה)')).toBeEnabled();
  await expect(form.getByLabel('לילה לפני החתונה (בחבילה)')).toBeChecked();
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  expect(calls.filter((c) => c.op === 'updateBooking')[0].args.changes).toMatchObject({ stayType: 'bride_night_day', checkIn: '2027-03-16' });
  // An older regular package on a Friday: a name fix sends its own type.
  const second = await openCard(page, 'ישנה', /ישנה בדיקה/);
  await second.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const f2 = second.getByRole('group', { name: 'עריכת ההזמנה' });
  await f2.getByLabel('שם').fill('ישנה בדיקה ב');
  await f2.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(second.locator('#edit-result')).toContainText('השינויים נשמרו');
  expect(calls.filter((c) => c.op === 'updateBooking')[1].args.changes).toMatchObject({ stayType: 'bride_night_day', checkIn: '2027-03-12', name: 'ישנה בדיקה ב' });
});

test('the edit form remembers the package: a prep day moved to a Friday and back is a prep day again; an older regular Friday booking shows its own type; a Friday refusal is worded', async ({ page }) => {
  const prepOnly = brideCard({
    id: 'bk-7', ref: '1017', name: 'בוקר בדיקה', stayType: 'bride_day', stayLabel: 'יום כלה', edit: { ...brideCard().edit, stayType: 'bride_day', name: 'בוקר בדיקה' },
    request: { ...BRIDE_REQ, stayType: 'bride_day', nights: 0, name: 'בוקר בדיקה', ref: '1017' },
  });
  const oldFriday = brideCard({
    id: 'bk-8', ref: '1018', name: 'שישי ישנה', stayType: 'bride_day', stayLabel: 'יום כלה', checkIn: '2027-03-12', start: '2027-03-11', end: '2027-03-13',
    edit: { ...brideCard().edit, stayType: 'bride_day', checkIn: '2027-03-12', name: 'שישי ישנה' },
    request: { ...BRIDE_REQ, stayType: 'bride_day', checkIn: '2027-03-12', checkOut: '2027-03-13', start: '2027-03-11', end: '2027-03-13', nights: 0, name: 'שישי ישנה', ref: '1018' }, range: { start: '2027-03-11', end: '2027-03-13' },
  });
  const calls = await fakeConsole(page, { found: [prepOnly, oldFriday], update: [{ answer: { ok: true, ref: '1017', hash: 'h5' } }, { answer: { ok: false, error: 'invalid', fields: { stayType: 'friday_package' } } }] });
  const card = await openCard(page, 'בוקר', /בוקר בדיקה/);
  await card.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const form = card.getByRole('group', { name: 'עריכת ההזמנה' });
  const before = form.getByLabel('לילה לפני החתונה (בחבילה)');
  await form.getByLabel('תאריך החתונה').fill('2027-03-12');
  await expect(before).toBeChecked();
  await expect(before).toBeDisabled();
  await form.getByLabel('תאריך החתונה').fill('2027-03-16');
  await expect(before, 'back off Friday: the prep day alone again, not the night before + prep day').not.toBeChecked();
  await expect(before).toBeEnabled();
  await form.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(card.locator('#edit-result')).toContainText('השינויים נשמרו');
  expect(calls.filter((c) => c.op === 'updateBooking')[0].args.changes).toMatchObject({ stayType: 'bride_day', checkIn: '2027-03-16' });
  // An older prep day stored on a Friday: its own type (the box as stored) until the date changes, and back.
  const second = await openCard(page, 'שישי ישנה', /שישי ישנה/);
  await second.getByRole('button', { name: 'עריכת ההזמנה' }).click();
  const f2 = second.getByRole('group', { name: 'עריכת ההזמנה' });
  const box = f2.getByLabel('לילה לפני החתונה (בחבילה)');
  await expect(box).not.toBeChecked();
  await expect(box).toBeEnabled();
  await f2.getByLabel('תאריך החתונה').fill('2027-03-19');
  await expect(box).toBeChecked();
  await expect(box).toBeDisabled();
  await f2.getByLabel('תאריך החתונה').fill('2027-03-12');
  await expect(box, 'back on its stored date: the stored type again').not.toBeChecked();
  // A refusal for the package's date (from a server that says so): the Friday wording, not a generic one.
  await f2.getByLabel('שם').fill('שישי ישנה ב');
  await f2.getByRole('button', { name: 'שמירת השינויים' }).click();
  await expect(f2.getByRole('alert')).toContainText('בחתונה ביום שישי או בערב חג הלינה בלילה שלפני היא חלק מהמסלול');
});
