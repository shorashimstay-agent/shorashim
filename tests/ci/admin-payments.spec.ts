// Payments in the owner console (admin/index.html; backend apps-script/src/Payments.js, ClickUp
// z8r3fec8my and z8r3fec8mw) against a fake backend: the card's money block (original, discount,
// final, paid, balance), the payment form (its validation, focus and announcements, a new requestId
// after a definite answer and the same one through an uncertain one), the undo with its confirm step,
// both labels with their prefixes on the card, the lists and the search, a failed ledger read, a
// cancelled booking's credit, and the cancel dialog's paid line. Accessibility checked with axe. The
// staging suite (tests/e2e/booking.spec.ts, P) covers the real ledger.
import { expect, test, type Page } from '@playwright/test';
import { buildPriceList, createPricing, priceLines } from '../../shared/rules.js';

const FAKE = 'https://script.google.com/macros/s/ci-fake/exec';
const TODAY = '2026-11-17';
const BASE = { perNight: 1050, weekendPerNight: 1200, thirdGuestPercent: 35, bride_day: 1850, bride_night_day: 2650, wedding_night: 1150, bride_day_wedding_night: 2750 };

type Row = { id: string; date: string; amount: number; kind: string; voids?: string; voided?: boolean; by?: string };
const pay = (id: string, amount: number, extra: Partial<Row> = {}): Row => ({ id, date: '2026-11-10', amount, kind: 'payment', voids: '', voided: false, by: 'מסוף · שרי', ...extra });

/** A website booking with an agreed price of 2,000 and a 10% discount (P5), and what it has paid. */
function card(extra: Record<string, unknown> = {}) {
  const pricing = createPricing(2000, 10);
  return {
    kind: 'booking', id: 'book-1', ref: '1002', refAlias: '', name: 'רון בדיקה', stayLabel: 'חופשה זוגית', start: '2026-12-10', end: '2026-12-12', status: 'מאושרת',
    nights: 2, adults: 2, participants: 0, phone: '0507654321', email: 'ron@example.com', notes: '', internalNote: '', historyKeys: ['1002', 'book-1'], numbered: true,
    source: 'website', editable: false, estimate: 2100, priceNow: 1800, priceAgreed: true, pricing, payable: true,
    priceLines: priceLines({ pricing, estimate: 2100, consoleBooking: false }), payments: [pay('dep-1', 500)], whatsapp: '',
    ...extra,
  };
}

function listItem(extra: Record<string, unknown> = {}) {
  return {
    id: 'book-1', title: 'שורשים · רון בדיקה', kind: 'website', source: 'website', start: '2026-12-10', end: '2026-12-12', nights: 2, held: ['2026-12-10', '2026-12-11'],
    stay: { start: '2026-12-10T15:00', end: '2026-12-12T11:00' }, stayType: 'couple', stayLabel: 'חופשה זוגית', adults: 2, participants: 0,
    name: 'רון בדיקה', phone: '0507654321', email: 'ron@example.com', notes: '', estimate: 2100, ref: '1002', cancellable: true,
    cancelFees: { guest: { band: 'half', percent: 50, fee: 900, daysBefore: 10, statutory: false }, us: { band: 'ours', percent: 0, fee: 0, daysBefore: 10, statutory: false } },
    priceNow: 1800, priceAgreed: true, whatsapp: 'https://wa.me/972507654321?text=x', summaryPending: false,
    status: 'מאושרת', payable: true, paid: 500, payment: { key: 'deposit', label: 'שולמה מקדמה', tone: 'ota' }, ...extra,
  };
}

type Answer = Record<string, unknown> | 'abort';
type Fake = { delays?: Record<string, number[]>; getBookingFail?: boolean[]; bookingsAfter?: unknown[]; bookings?: unknown[]; cards?: Record<string, any>[]; add?: Answer[]; void?: Answer[]; found?: unknown[]; paymentsError?: boolean; searchError?: boolean; bot?: unknown; gtCheck?: unknown };

async function fakeConsole(page: Page, opts: Fake = {}) {
  const calls: Array<{ op: string; id: string; args: any }> & { answered?: Record<string, number> } = [];
  // How many answers each write op has been given (fulfilled, not only asked).
  const answered: Record<string, number> = (calls.answered = {});
  await page.addInitScript(([url]) => {
    (window as any).CONSOLE_API = url;
    localStorage.setItem('shorashim-console-token', 'ci-session');
    localStorage.setItem('shorashim-console-name', 'שרי');
  }, [FAKE]);
  const cards = (opts.cards ?? [card()]).map((c) => JSON.parse(JSON.stringify(c)));
  const adds = [...(opts.add ?? [])];
  const voids = [...(opts.void ?? [])];
  /** The fake ledger: an ok answer appends the row to the card, as the backend would. */
  const answerFor = (c: any, args: any, answer: Answer | undefined, row: Row) => {
    if (answer === 'abort') return 'abort';
    if (answer && answer.ok === false && !answer.recorded) return answer;
    if (!c.payments.some((p: Row) => p.id === row.id)) {
      c.payments.push(row);
      if (row.kind === 'void') c.payments.find((p: Row) => p.id === row.voids).voided = true;
    }
    // `recorded`: the row is written, but the answer is lost (an unclear answer for a saved row).
    if (answer && answer.recorded) { const { recorded, ...lost } = answer; return lost; }
    return { ok: true, payments: c.payments, ...(answer ?? {}) };
  };
  await page.route(`${FAKE}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { ok: true, free: true, conflicts: [] } });
    const body = JSON.parse(req.postData() ?? '{}');
    if (body.op === 'overview') {
      const priceList = buildPriceList(BASE, [], TODAY, false);
      return route.fulfill({ json: {
        ok: true, today: TODAY, generatedAt: new Date().toISOString(), holdHours: 24, blockReasons: ['אחר'], holdChoices: [24],
        prices: BASE, priceList, requests: [], decisions: [], bookings: (calls.some((c) => c.op === 'addPayment') && opts.bookingsAfter) || opts.bookings || [listItem()], channels: [], paymentsError: !!opts.paymentsError,
        health: { staging: true, mirrorsRefreshedAt: '', pricesVersion: priceList.version, triggers: [], ...(opts.bot ? { bot: opts.bot } : {}), ...(opts.gtCheck !== undefined ? { gtCheck: opts.gtCheck } : {}) },
      } });
    }
    calls.push({ op: body.op, id: body.id, args: body.args });
    // Answers that take a while, per call of an op, in order (ms).
    const wait = opts.delays?.[body.op]?.shift();
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (body.op === 'getHistory') return route.fulfill({ json: { ok: true, history: { rows: [], cut: false } } });
    if (body.op === 'getBooking' && opts.getBookingFail?.shift()) return route.fulfill({ json: { ok: false, error: 'server_error' } });
    if (body.op === 'getBooking') return route.fulfill({ json: { ok: true, booking: cards.find((c) => c.id === body.id || c.ref === body.args.ref) } });
    if (body.op === 'searchBookings') return route.fulfill({ json: { ok: true, results: opts.found ?? [], more: false, paymentsError: !!opts.searchError } });
    if (body.op === 'addPayment') {
      const c = cards.find((x) => x.id === body.id)!;
      const a = body.args;
      const out = answerFor(c, a, adds.shift(), { id: a.requestId, date: a.date, amount: a.amount, kind: a.kind, voids: '', voided: false, by: 'מסוף · שרי' });
      if (out === 'abort') return route.abort();
      await route.fulfill({ json: out });
      answered[body.op] = (answered[body.op] ?? 0) + 1;
      return;
    }
    if (body.op === 'voidPayment') {
      const c = cards.find((x) => x.id === body.id)!;
      const t = c.payments.find((p: Row) => p.id === body.args.paymentId);
      const out = answerFor(c, body.args, voids.shift(), { id: body.args.requestId, date: TODAY, amount: t.amount, kind: 'void', voids: t.id, by: 'מסוף · שרי' });
      if (out === 'abort') return route.abort();
      await route.fulfill({ json: out });
      answered[body.op] = (answered[body.op] ?? 0) + 1;
      return;
    }
    return route.fulfill({ json: { ok: false, error: 'bad_request' } });
  });
  return calls;
}

async function axe(page: Page) {
  const { AxeBuilder } = await import('@axe-core/playwright');
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
}

async function openCard(page: Page, name = 'רון בדיקה') {
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#bookings-upcoming').getByRole('button', { name, exact: true }).click();
  await expect(page.locator('#card-money')).toBeVisible();
}

const money = (page: Page) => page.locator('#card-money');
const labels = (page: Page) => page.locator('#booking-card dl.meta .labels');

test('the card: original, discount and final price, paid and balance; both labels in text with their prefixes', async ({ page }) => {
  await fakeConsole(page);
  await openCard(page);
  const lines = await money(page).locator('dl.lines').first().innerText();
  expect(lines.replace(/\s+/g, ' ')).toContain('מחיר מקורי ₪2,000 הנחה 10% −₪200 מחיר סופי ₪1,800 שולם ₪500 יתרה ₪1,300');
  await expect(labels(page)).toContainText('הזמנה: מאושרת');
  await expect(labels(page)).toContainText('תשלום: שולמה מקדמה');
  await expect(money(page).locator('ul.pays')).toContainText('10.11.2026 · תשלום ₪500 · מסוף · שרי');
  await expect(money(page), 'no payment method (out of scope)').not.toContainText('העברה');
  await axe(page);
});

test('the payment form: validation said and focused, then a payment recorded: paid in full, only the payment label changes', async ({ page }) => {
  const calls = await fakeConsole(page);
  await openCard(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await expect(page.locator('#pay-title')).toBeFocused();
  await expect(page.locator('#pay-date')).toHaveValue(TODAY);
  await expect(page.locator('#pay-amount')).toHaveAttribute('inputmode', 'numeric');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#pay-amount')).toBeFocused();
  await expect(page.locator('#pay-amount')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#pay-form')).toContainText('הזינו סכום.');
  await expect(page.locator('#pay-form'), 'no method field (out of scope)').not.toContainText('אמצעי תשלום');
  await expect(page.locator('#status')).toContainText('יש שדות לתקן');
  await axe(page);
  await page.locator('#pay-amount').fill('1,300');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#pay-form'), 'the whole-number fields’ own message').toContainText('מספר שלם בלבד, בלי פסיקים, רווחים או אותיות.');
  await page.locator('#pay-amount').fill('0');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#pay-form')).toContainText('סכום: מספר שלם בין 1 ל-100,000.');
  await expect(page.locator('#pay-amount')).not.toHaveAttribute('maxlength');
  await page.locator('#pay-date').fill('2026-11-18');
  await page.locator('#pay-amount').fill('1300');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#pay-date')).toBeFocused();
  await expect(page.locator('#pay-form')).toContainText('התאריך עוד לא הגיע.');
  expect(calls.filter((c) => c.op === 'addPayment'), 'nothing sent while invalid').toHaveLength(0);
  await page.locator('#pay-date').fill(TODAY);
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  await expect(labels(page)).toContainText('תשלום: שולמה במלואה');
  await expect(labels(page), 'the booking label is unchanged').toContainText('הזמנה: מאושרת');
  await expect(money(page)).toContainText('יתרה₪0');
  const sent = calls.find((c) => c.op === 'addPayment')!;
  expect(sent.args).toEqual({ requestId: sent.args.requestId, kind: 'payment', amount: 1300, date: TODAY });
  expect(sent.args.requestId).toMatch(/^[\w-]{8,64}$/);
  await expect(page.getByRole('button', { name: 'רישום תשלום' })).toBeFocused();
});

test('a refund beyond what was paid is refused plainly; the next attempt has a new requestId', async ({ page }) => {
  const calls = await fakeConsole(page, { add: [{ ok: false, error: 'too_much', paid: 500 }] });
  await openCard(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-form').getByRole('button', { name: 'החזר לאורח' }).click();
  await page.locator('#pay-amount').fill('600');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#pay-error')).toContainText('ההחזר גדול ממה ששולם (₪500). לא נרשם דבר.');
  await expect(page.locator('#pay-error')).toBeFocused();
  await page.locator('#pay-amount').fill('200');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#status')).toContainText('ההחזר נרשם.');
  const sent = calls.filter((c) => c.op === 'addPayment');
  expect(sent).toHaveLength(2);
  expect(sent[1].args.requestId, 'a new requestId after a definite answer').not.toBe(sent[0].args.requestId);
  await expect(money(page)).toContainText('שולם₪300');
});

/** Fills and saves the payment form. */
async function payForm(page: Page, amount: string) {
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-amount').fill(amount);
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
}
const pending = (page: Page) => page.locator('#pay-pending');

test('an unclear answer: the form closes, one notice with "בדיקה שוב", which sends the same requestId; a network retry inside one call resends it too', async ({ page }) => {
  const calls = await fakeConsole(page, { add: [{ ok: false, error: 'server_error' }, 'abort'] });
  await openCard(page);
  await payForm(page, '1300');
  await expect(pending(page)).toContainText('לא ידוע אם הרישום נשמר');
  await expect(page.locator('#pay-form'), 'no frozen form').toHaveCount(0);
  await expect(page.getByRole('button', { name: 'רישום תשלום' })).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('button', { name: 'רישום תשלום' })).toHaveAttribute('aria-describedby', 'pay-pending');
  await axe(page);
  await page.getByRole('button', { name: 'בדיקה שוב' }).click();
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  await expect(pending(page)).toHaveCount(0);
  const sent = calls.filter((c) => c.op === 'addPayment');
  expect(sent.length, 'the unclear answer, the aborted attempt and post()’s retry').toBe(3);
  expect(new Set(sent.map((c) => c.args.requestId)).size).toBe(1);
  await payForm(page, '10');
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  expect(calls.filter((c) => c.op === 'addPayment').at(-1)!.args.requestId, 'a new write, a new requestId').not.toBe(sent[0].args.requestId);
});

test('a void with no answer: "רישום תשלום" and the other undo buttons wait, described by the notice; "בדיקה שוב" sends the same requestId and clears it', async ({ page }) => {
  const calls = await fakeConsole(page, { cards: [card({ payments: [pay('dep-1', 500), pay('rest-1', 1300)] })], void: [{ ok: false, error: 'server_error' }] });
  await openCard(page);
  await page.getByRole('button', { name: 'רישום שגוי – לבטל: תשלום ₪1,300 מ-10.11.2026' }).click();
  await page.getByRole('button', { name: 'כן, לבטל את הרישום' }).click();
  await expect(pending(page)).toContainText('לא ידוע אם ביטול הרישום נשמר');
  const open = page.getByRole('button', { name: 'רישום תשלום' });
  await expect(open).toHaveAttribute('aria-disabled', 'true');
  await expect(open).toHaveAttribute('aria-describedby', 'pay-pending');
  await expect(page.getByRole('button', { name: 'רישום שגוי – לבטל: תשלום ₪500 מ-10.11.2026' })).toHaveAttribute('aria-disabled', 'true');
  await open.click({ force: true });
  await expect(page.locator('#pay-form'), 'no new write while one is unclear').toHaveCount(0);
  await page.getByRole('button', { name: 'בדיקה שוב' }).click();
  await expect(page.locator('#status')).toContainText('הרישום בוטל.');
  await expect(pending(page)).toHaveCount(0);
  await expect(labels(page)).toContainText('תשלום: שולמה מקדמה');
  const voids = calls.filter((c) => c.op === 'voidPayment');
  expect(voids).toHaveLength(2);
  expect(voids[1].args).toEqual(voids[0].args);
  await expect(open).not.toHaveAttribute('aria-disabled', 'true');
});

test('a payment with no answer whose card reload then fails: the notice says so with "בדיקה שוב", and nothing is frozen', async ({ page }) => {
  const calls = await fakeConsole(page, { add: [{ ok: false, error: 'server_error' }], getBookingFail: [false, true] });
  await openCard(page);
  await payForm(page, '700');
  await expect(pending(page)).toContainText('לא ידוע אם הרישום נשמר');
  await expect(pending(page)).toContainText('אין חיבור.');
  await expect(page.getByRole('button', { name: 'בדיקה שוב' })).toBeEnabled();
  await expect(page.locator('#pay-form')).toHaveCount(0);
  await expect(page.getByText('שומרים…')).toHaveCount(0);
  await page.getByRole('button', { name: 'בדיקה שוב' }).click();
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  await expect(money(page)).toContainText('שולם₪1,200');
  expect(new Set(calls.filter((c) => c.op === 'addPayment').map((c) => c.args.requestId)).size).toBe(1);
});

test('a replay with no answer keeps the entry: the notice stays and "בדיקה שוב" asks again', async ({ page }) => {
  const calls = await fakeConsole(page, { add: [{ ok: false, error: 'server_error' }, { ok: false, error: 'in_progress' }] });
  await openCard(page);
  await payForm(page, '700');
  await expect(pending(page)).toContainText('לא ידוע אם הרישום נשמר');
  await page.getByRole('button', { name: 'בדיקה שוב' }).click();
  await expect.poll(() => calls.filter((c) => c.op === 'addPayment').length).toBe(2);
  await expect(pending(page)).toContainText('לא ידוע אם הרישום נשמר');
  await expect(page.getByRole('button', { name: 'רישום תשלום' })).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'בדיקה שוב' }).click();
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  const sent = calls.filter((c) => c.op === 'addPayment');
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map((c) => c.args.requestId)).size).toBe(1);
});

test('closing and reopening the card keeps an unclear payment, and opening checks it once by itself', async ({ page }) => {
  const calls = await fakeConsole(page, { add: [{ ok: false, error: 'server_error' }] });
  await openCard(page);
  await payForm(page, '700');
  await expect(pending(page)).toContainText('לא ידוע אם הרישום נשמר');
  await page.locator('#booking-card [data-card="close"]').click();
  await expect(page.locator('#card-money')).toHaveCount(0);
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  await expect(money(page)).toContainText('שולם₪1,200');
  const sent = calls.filter((c) => c.op === 'addPayment');
  expect(sent).toHaveLength(2);
  expect(sent[1].args).toEqual(sent[0].args);
});

test('an answer that arrives after the card was closed and reopened lands on the card open now (by booking id)', async ({ page }) => {
  await fakeConsole(page, { delays: { addPayment: [3000] } });
  await openCard(page);
  await payForm(page, '700');
  await expect(pending(page)).toContainText('הרישום נשלח');
  await expect(page.getByRole('button', { name: 'בדיקה שוב' })).toHaveAttribute('aria-disabled', 'true');
  await page.locator('#booking-card [data-card="close"]').click();
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(pending(page), 'still in flight on the reopened card').toContainText('הרישום נשלח');
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  await expect(pending(page)).toHaveCount(0);
  await expect(money(page)).toContainText('שולם₪1,200');
});

test('"רישום שגוי – לבטל" asks before dropping a payment typed in and not saved; "רישום תשלום" waits while a void is sent', async ({ page }) => {
  const calls = await fakeConsole(page, { delays: { voidPayment: [3000] } });
  await openCard(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-amount').fill('300');
  const voidBtn = page.getByRole('button', { name: 'רישום שגוי – לבטל: תשלום ₪500 מ-10.11.2026' });
  page.once('dialog', (d) => d.dismiss());
  await voidBtn.click();
  await expect(page.locator('#pay-amount'), 'kept when the owner says no').toHaveValue('300');
  page.once('dialog', (d) => d.accept());
  await voidBtn.click();
  await expect(page.locator('#pay-form')).toHaveCount(0);
  await page.getByRole('button', { name: 'כן, לבטל את הרישום' }).click();
  await expect(pending(page)).toContainText('ביטול הרישום נשלח');
  await expect(page.getByRole('button', { name: 'רישום תשלום' })).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'רישום תשלום' }).click({ force: true });
  await expect(page.locator('#pay-form'), 'no form while the void is sent').toHaveCount(0);
  await expect(page.locator('#status')).toContainText('הרישום בוטל.');
  expect(calls.filter((c) => c.op === 'voidPayment')).toHaveLength(1);
});

test('a refusal that comes while the card is closed is said at once, and shown when the card opens again: the form back with its fields and reason', async ({ page }) => {
  await fakeConsole(page, { add: [{ ok: false, error: 'too_much', paid: 500 }], delays: { addPayment: [3000] } });
  await openCard(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-form').getByRole('button', { name: 'החזר לאורח' }).click();
  await page.locator('#pay-amount').fill('600');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(pending(page)).toContainText('נשלח');
  await page.locator('#booking-card [data-card="close"]').click();
  await expect(page.locator('#status')).toContainText('התשלום לא נרשם: ההחזר גדול ממה ששולם (₪500).');
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#pay-error')).toContainText('ההחזר גדול ממה ששולם (₪500). לא נרשם דבר.');
  await expect(page.locator('#pay-error')).toBeFocused();
  await expect(page.locator('#pay-amount')).toHaveValue('600');
  await expect(page.locator('#pay-form [data-pay-choice="kind"][data-value="refund"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(pending(page)).toHaveCount(0);
});

test('an unclear answer for a row that was saved: the reloaded card finds it, says "התשלום נרשם." and the list label changes', async ({ page }) => {
  await fakeConsole(page, {
    add: [{ ok: false, error: 'server_error', recorded: true }],
    bookingsAfter: [listItem({ paid: 1800, payment: { key: 'full', label: 'שולמה במלואה', tone: 'ok' } })],
  });
  await openCard(page);
  await expect(page.locator('#bookings-upcoming')).toContainText('תשלום: שולמה מקדמה');
  await payForm(page, '1300');
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  await expect(pending(page)).toHaveCount(0);
  await expect(labels(page)).toContainText('תשלום: שולמה במלואה');
  await expect(page.locator('#bookings-upcoming'), 'the lists refreshed').toContainText('תשלום: שולמה במלואה');
});

test('an answer for one booking that comes while another booking’s card is open lands on its own booking', async ({ page }) => {
  const other = { id: 'book-2', ref: '1003', name: 'נועה בדיקה', payments: [] };
  const calls = await fakeConsole(page, { cards: [card(), card(other)], bookings: [listItem(), listItem({ id: 'book-2', ref: '1003', name: 'נועה בדיקה', start: '2026-12-20', end: '2026-12-22', paid: 0 })], delays: { addPayment: [3000] } });
  await openCard(page);
  await payForm(page, '700');
  await expect(pending(page)).toContainText('נשלח');
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'נועה בדיקה', exact: true }).click();
  await expect(page.locator('#card-h')).toHaveText('נועה בדיקה');
  await expect(pending(page), 'not on the other booking').toHaveCount(0);
  await expect.poll(() => calls.answered!.addPayment ?? 0, { timeout: 15_000 }).toBe(1);
  await expect(page.locator('#status'), 'said at once').toContainText('התשלום נרשם.');
  await expect(page.locator('#card-h')).toHaveText('נועה בדיקה');
  await expect(money(page)).not.toContainText('התשלום נרשם');
  await expect(money(page)).toContainText('שולם₪0');
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(money(page)).toContainText('שולם₪1,200');
  await expect(money(page), 'and shown when its card opens').toContainText('התשלום נרשם.');
  await expect(pending(page)).toHaveCount(0);
});

test('an answer that comes while the owner types a note elsewhere on the card keeps the note’s focus and text', async ({ page }) => {
  const calls = await fakeConsole(page, { delays: { addPayment: [2500] } });
  await openCard(page);
  await payForm(page, '700');
  await expect(pending(page)).toContainText('נשלח');
  await page.locator('#booking-card [data-note="edit"]').click();
  const note = page.locator('#note-text');
  await expect(note).toBeFocused();
  await note.pressSequentially('מגיעים מאוחר', { delay: 80 });
  await expect.poll(() => calls.answered!.addPayment ?? 0, { timeout: 15_000 }).toBe(1);
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  await note.pressSequentially(' בערב', { delay: 20 });
  await expect(note).toBeFocused();
  await expect(note).toHaveValue('מגיעים מאוחר בערב');
  await expect(money(page)).toContainText('שולם₪1,200');
});

test('the card’s "סגירה" asks before dropping a payment typed in and not saved', async ({ page }) => {
  await fakeConsole(page);
  await openCard(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-amount').fill('250');
  page.once('dialog', (d) => d.dismiss());
  await page.locator('#booking-card [data-card="close"]').click();
  await expect(page.locator('#pay-amount')).toHaveValue('250');
  page.once('dialog', (d) => d.accept());
  await page.locator('#booking-card [data-card="close"]').click();
  await expect(page.locator('#card-money')).toHaveCount(0);
});

test('opening a card asks before dropping a payment typed in and not saved, the same booking too', async ({ page }) => {
  await fakeConsole(page);
  await openCard(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-amount').fill('250');
  page.once('dialog', (d) => d.dismiss());
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#pay-amount'), 'kept when the owner says no').toHaveValue('250');
  page.once('dialog', (d) => d.accept());
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await expect(page.locator('#card-h')).toBeFocused();
  await expect(page.locator('#pay-form')).toHaveCount(0);
});

test('a manual price over a 10% discount: the card shows the manual price and the discount it makes, not the percentage', async ({ page }) => {
  const pricing = { base: 900, addedNights: 0, extras: [], discountPct: 10, manualPrice: 750, final: 750, agreed: true };
  await fakeConsole(page, { cards: [card({ pricing, priceNow: 750, priceLines: priceLines({ pricing, estimate: 750, consoleBooking: true }) })] });
  await openCard(page);
  const lines = (await money(page).locator('dl.lines').first().innerText()).replace(/\s+/g, ' ');
  expect(lines).toContain('מחיר מקורי ₪900 מחיר ידני ₪750 הנחה (מחיר ידני) −₪150 מחיר סופי ₪750');
  expect(lines).not.toContain('10%');
});

test('a definite refusal the backend may give (not_configured) is said, and the next attempt has a new requestId', async ({ page }) => {
  const calls = await fakeConsole(page, { add: [{ ok: false, error: 'not_configured' }] });
  await openCard(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-amount').fill('100');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#pay-error')).toContainText('גיליון הניהול לא מוגדר');
  await expect(page.locator('#pay-amount'), 'not locked: nothing was written').toBeEnabled();
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#status')).toContainText('התשלום נרשם.');
  const sent = calls.filter((c) => c.op === 'addPayment');
  expect(sent[1].args.requestId).not.toBe(sent[0].args.requestId);
});

test('undo is "רישום שגוי – לבטל" with a confirm step; the void takes the label back to the deposit', async ({ page }) => {
  const calls = await fakeConsole(page, { cards: [card({ payments: [pay('dep-1', 500), pay('rest-1', 1300)] })] });
  await openCard(page);
  await expect(labels(page)).toContainText('תשלום: שולמה במלואה');
  await page.getByRole('button', { name: 'רישום שגוי – לבטל: תשלום ₪1,300 מ-10.11.2026' }).click();
  await expect(money(page)).toContainText('ההזמנה עצמה לא מתבטלת');
  await axe(page);
  await page.getByRole('button', { name: 'לא', exact: true }).click();
  expect(calls.filter((c) => c.op === 'voidPayment')).toHaveLength(0);
  await page.getByRole('button', { name: 'רישום שגוי – לבטל: תשלום ₪1,300 מ-10.11.2026' }).click();
  await page.getByRole('button', { name: 'כן, לבטל את הרישום' }).click();
  await expect(page.locator('#status')).toContainText('הרישום בוטל.');
  await expect(labels(page)).toContainText('תשלום: שולמה מקדמה');
  await expect(money(page).locator('ul.pays .voided')).toContainText('₪1,300');
  await expect(money(page).locator('ul.pays')).toContainText('(בוטל)');
  await expect(money(page).locator('ul.pays')).toContainText('ביטול רישום של תשלום ₪1,300');
  const v = calls.find((c) => c.op === 'voidPayment')!;
  expect(v.args.paymentId).toBe('rest-1');
  expect(v.args.requestId).toMatch(/^[\w-]{8,64}$/);
});

test('a failed ledger read: "התשלומים לא נטענו", no payment label, balance or form', async ({ page }) => {
  await fakeConsole(page, { cards: [card({ paymentsError: true, payments: undefined })] });
  await openCard(page);
  await expect(money(page)).toContainText('התשלומים לא נטענו');
  await expect(money(page)).toContainText('מחיר סופי');
  await expect(money(page).locator('dl.lines')).not.toContainText('שולם');
  await expect(money(page).locator('dl.lines')).not.toContainText('יתרה');
  await expect(money(page).locator('ul.pays')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'רישום תשלום' })).toHaveCount(0);
  await expect(labels(page)).toContainText('הזמנה: מאושרת');
  await expect(labels(page)).not.toContainText('תשלום:');
});

test('a cancelled booking: no payment label anywhere; its card shows the fee fixed at cancellation, the paid total and the credit to return, as information; a refund recorded on it', async ({ page }) => {
  const cancelled = {
    kind: 'cancelled', id: 'gone-1', ref: '1009', refAlias: '', name: 'מירה בוטלה', stayLabel: 'חופשה זוגית', start: '01.03.2027', end: '03.03.2027', status: 'בוטלה', historyKeys: ['1009', 'gone-1'],
    cancelledAt: '10.11.2026 09:00', price: '₪2,000 (מוסכם)', cancelledBy: 'האורח', nights: '2', payable: true, payments: [pay('dep-9', 1500)],
    cancelMoney: { fee: 1000, paid: 1500, credit: 500 },
  };
  const calls = await fakeConsole(page, { cards: [cancelled], found: [{ kind: 'cancelled', id: 'gone-1', ref: '1009', refAlias: '', name: 'מירה בוטלה', stayLabel: 'חופשה זוגית', start: '01.03.2027', end: '03.03.2027', status: 'בוטלה', payment: null }], add: [{ cancelMoney: { fee: 1000, paid: 1000, credit: 0 } }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#search-q').fill('1009');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  const result = page.locator('#search-results');
  await expect(result).toContainText('הזמנה: בוטלה');
  await expect(result, 'no payment label on a cancelled booking').not.toContainText('תשלום:');
  await result.getByRole('button').click();
  await expect(labels(page)).toContainText('הזמנה: בוטלה');
  await expect(labels(page)).not.toContainText('תשלום:');
  expect((await money(page).locator('dl.lines').innerText()).replace(/\s+/g, ' ')).toContain('דמי ביטול לפי התנאים (נקבעו בביטול) ₪1,000 שולם ₪1,500 זיכוי להחזרה ₪500');
  await expect(money(page)).toContainText('לידיעה בלבד');
  await expect(page.locator('#booking-card'), 'nothing marks it as owed').not.toContainText(/יתרה לגבייה|סגורה/);
  await axe(page);
  await page.getByRole('button', { name: 'רישום תשלום' }).click();
  await page.locator('#pay-form').getByRole('button', { name: 'החזר לאורח' }).click();
  await page.locator('#pay-amount').fill('500');
  await page.getByRole('button', { name: 'שמירת הרישום' }).click();
  await expect(page.locator('#status')).toContainText('ההחזר נרשם.');
  await expect(labels(page)).not.toContainText('תשלום:');
  expect((await money(page).locator('dl.lines').innerText()).replace(/\s+/g, ' ')).toContain('₪1,000 שולם ₪1,000');
  await expect(money(page).locator('dl.lines')).not.toContainText('זיכוי');
  expect(calls.find((c) => c.op === 'addPayment')!).toMatchObject({ id: 'gone-1', args: { kind: 'refund', amount: 500 } });
});

// The rows carry one status, the payment's ("תשלום:" for screen readers); "הזמנה: מאושרת" lives in the card.
test('the lists: the payment label on upcoming and past stays; checkout day is still upcoming; closings have none; at 320px nothing overflows', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await fakeConsole(page, { bookings: [
    listItem(),
    listItem({ id: 'book-2', ref: '1003', name: 'יוצאים היום', start: '2026-11-15', end: TODAY, stay: null, status: 'מאושרת', paid: 1800, payment: { key: 'full', label: 'שולמה במלואה', tone: 'ok' }, cancellable: false }),
    listItem({ id: 'book-3', ref: '1004', name: 'יצאו אתמול', start: '2026-11-14', end: '2026-11-16', stay: null, status: 'הסתיימה', paid: 0, payment: { key: 'waiting', label: 'ממתינה לתשלום', tone: 'warn' }, cancellable: false }),
    listItem({ id: 'blk-1', kind: 'block', source: 'console', ref: '', name: '', title: '🔒 סגור · שיפוץ', reason: 'שיפוץ', start: '2026-12-20', end: '2026-12-22', payable: false, paid: null, payment: null, status: 'מאושרת', cancellable: false, reopenable: true }),
  ] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  const upcoming = page.locator('#bookings-upcoming');
  const today = upcoming.locator('li', { hasText: 'יוצאים היום' });
  await expect(today, 'checkout day is still upcoming').toContainText('תשלום: שולמה במלואה');
  await expect(upcoming.locator('li', { hasText: 'רון בדיקה' })).toContainText('תשלום: שולמה מקדמה');
  const past = page.locator('#bookings-past li', { hasText: 'יצאו אתמול' });
  await expect(past).toContainText('תשלום: ממתינה לתשלום');
  await expect(page.locator('#blocks')).not.toContainText('תשלום:');
  await expect(page.locator('#payments-warn')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll at 320px').toBe(true);
  await axe(page);
});

test('a failed ledger read on the lists says so once, and shows no payment labels', async ({ page }) => {
  await fakeConsole(page, { paymentsError: true, bookings: [listItem({ paid: null, payment: null })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await expect(page.locator('#payments-warn')).toBeVisible();
  await expect(page.locator('#bookings-upcoming')).toContainText('רון בדיקה');
  await expect(page.locator('#bookings-upcoming')).not.toContainText('תשלום:');
});

test('the cancel dialog shows what was paid and the credit to return beside the fee', async ({ page }) => {
  await fakeConsole(page, { bookings: [listItem({ paid: 1500 })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  // Cancelling starts from the booking's card.
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.getByRole('button', { name: 'ביטול ההזמנה של רון בדיקה' }).click();
  await expect(page.locator('#cf-paid')).toContainText('שולם עד כה: ₪1,500.');
  await page.locator('#cancel-panel [data-choice="by"][data-value="guest"]').click();
  await expect(page.locator('#cf-paid')).toContainText('זיכוי להחזרה לאורח: ₪600.');
  await page.locator('#cancel-panel [data-choice="by"][data-value="us"]').click();
  await expect(page.locator('#cf-paid')).toContainText('זיכוי להחזרה לאורח: ₪1,500.');
});

test('paid below the guest’s fee: the cancel dialog says what was paid and marks nothing as owed', async ({ page }) => {
  await fakeConsole(page, { bookings: [listItem({ paid: 300 })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  // Cancelling starts from the booking's card.
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.getByRole('button', { name: 'ביטול ההזמנה של רון בדיקה' }).click();
  await page.locator('#cancel-panel [data-choice="by"][data-value="guest"]').click();
  await expect(page.locator('#cf-fee')).toContainText('₪900');
  await expect(page.locator('#cf-paid')).toHaveText('שולם עד כה: ₪300.');
  await expect(page.locator('#cancel-panel')).not.toContainText(/יתרה|לגבייה/);
});

test('a cancelled booking whose fee is more than was paid: what was paid, no credit row, nothing marked as owed', async ({ page }) => {
  const cancelled = {
    kind: 'cancelled', id: 'gone-2', ref: '1010', refAlias: '', name: 'דן בוטל', stayLabel: 'חופשה זוגית', start: '01.03.2027', end: '03.03.2027', status: 'בוטלה', historyKeys: ['1010', 'gone-2'],
    cancelledAt: '10.11.2026 09:00', price: '₪2,000 (מוסכם)', cancelledBy: 'האורח', nights: '2', payable: true, payments: [pay('dep-10', 400)],
    cancelMoney: { fee: 1000, paid: 400, credit: 0 },
  };
  await fakeConsole(page, { cards: [cancelled], found: [{ kind: 'cancelled', id: 'gone-2', ref: '1010', refAlias: '', name: 'דן בוטל', stayLabel: 'חופשה זוגית', start: '01.03.2027', end: '03.03.2027', status: 'בוטלה', payment: null }] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  await page.locator('#search-q').fill('1010');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await page.locator('#search-results').getByRole('button').click();
  const lines = (await money(page).locator('dl.lines').innerText()).replace(/\s+/g, ' ');
  expect(lines).toContain('דמי ביטול לפי התנאים (נקבעו בביטול) ₪1,000 שולם ₪400');
  await expect(money(page).locator('dl.lines')).not.toContainText('זיכוי');
  await expect(page.locator('#booking-card')).not.toContainText(/יתרה|לגבייה/);
  await expect(labels(page)).not.toContainText('תשלום:');
});

test('a price of 0 (a 100% discount): the cancel dialog says a fee of ₪0, as the cancellation line writes it', async ({ page }) => {
  const nullFees = { guest: { band: 'full', percent: 100, fee: null, daysBefore: 3, statutory: false }, us: { band: 'ours', percent: 0, fee: null, daysBefore: 3, statutory: false } };
  await fakeConsole(page, { bookings: [listItem({ priceNow: 0, paid: 0, payment: { key: 'full', label: 'שולמה במלואה', tone: 'ok' }, cancelFees: nullFees })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  // Cancelling starts from the booking's card.
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.getByRole('button', { name: 'ביטול ההזמנה של רון בדיקה' }).click();
  await page.locator('#cancel-panel [data-choice="by"][data-value="guest"]').click();
  await expect(page.locator('#cf-fee')).toContainText('סכום: ₪0.');
  await expect(page.locator('#cf-fee')).not.toContainText('לא נקבע מחיר');
});

test('the cancel dialog names the 25% band, and a band the page does not know shows its percent', async ({ page }) => {
  const quarter = { guest: { band: 'quarter', percent: 25, fee: 500, daysBefore: 20, statutory: false }, us: { band: 'ours', percent: 0, fee: 0, daysBefore: 20, statutory: false } };
  await fakeConsole(page, { bookings: [listItem({ cancelFees: quarter })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  // Cancelling starts from the booking's card.
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.getByRole('button', { name: 'ביטול ההזמנה של רון בדיקה' }).click();
  await page.locator('#cancel-panel [data-choice="by"][data-value="guest"]').click();
  await expect(page.locator('#cf-fee')).toContainText('25% ממחיר ההזמנה: נותרו 15 עד 29 ימים עד יום תחילת האירוח.');
  await expect(page.locator('#cf-fee')).toContainText('סכום: ₪500');
  await expect(page.locator('#cf-fee')).toContainText('מחושב ליום הביטול במערכת');
});

test('a fee band from a newer backend shows its percent, never "undefined"', async ({ page }) => {
  const unknown = { guest: { band: 'xyz', percent: 40, fee: 800, daysBefore: 20, statutory: false }, us: { band: 'ours', percent: 0, fee: 0, daysBefore: 20, statutory: false } };
  await fakeConsole(page, { bookings: [listItem({ cancelFees: unknown })] });
  await page.goto('/admin/');
  await page.locator('nav.tabs').getByRole('button', { name: 'הזמנות' }).click();
  // Cancelling starts from the booking's card.
  await page.locator('#bookings-upcoming').getByRole('button', { name: 'רון בדיקה', exact: true }).click();
  await page.getByRole('button', { name: 'ביטול ההזמנה של רון בדיקה' }).click();
  await page.locator('#cancel-panel [data-choice="by"][data-value="guest"]').click();
  await expect(page.locator('#cf-fee')).toContainText('40% ממחיר ההזמנה.');
  await expect(page.locator('#cf-fee')).not.toContainText('undefined');
});

test('the bot panel shows the ground-truth sync, and warns only when it is stale or failed', async ({ page }) => {
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const bot = (groundTruth: unknown) => ({ receivedAt: iso(60000), status: { mode: 'SHADOW', whatsapp: 'ready', counts: {}, ...(groundTruth === undefined ? {} : { groundTruth }) } });
  const open = async (b: unknown) => {
    await fakeConsole(page, { bot: b });
    await page.goto('/admin/');
    await page.locator('nav.tabs button[data-tab="bot"]').click();
  };
  await open(bot({ syncedAt: iso(2 * 3600000), ok: true, stale: false, files: 3, ageHours: 2, configured: true }));
  await expect(page.locator('#bot-panel')).toContainText('סנכרון מקור אמת');
  await expect(page.locator('#bot-gt-warning')).toHaveCount(0);
  await open(bot({ syncedAt: iso(2 * 3600000), ok: false, stale: false, files: 3, ageHours: 2, configured: true }));
  await expect(page.locator('#bot-gt-warning')).toHaveText('הסנכרון האחרון של מקור האמת נכשל; הבוט ממשיך עם הגרסה הקודמת');
  await open(bot({ syncedAt: iso(49 * 3600000), ok: false, stale: true, files: 3, ageHours: 49, configured: true }));
  await expect(page.locator('#bot-gt-warning')).toHaveText('הבוט לא סנכרן את מקור האמת יותר מ־48 שעות');
  for (const malformed of [undefined, 'x', { syncedAt: 'not a time', ok: true }, { syncedAt: null, ok: false }]) {
    await open(bot(malformed));
    await expect(page.locator('#bot-panel')).toContainText('מצב');
    await expect(page.locator('#bot-panel')).not.toContainText('סנכרון מקור אמת');
  }
});

// The ground-truth folder's daily check (apps-script/src/GtCheck.js): one row and its open differences.
test('the bot panel shows the ground-truth check: its open differences and when it ran, nothing before it is configured', async ({ page }) => {
  const open = async (gtCheck: unknown, bot: unknown = undefined) => {
    await fakeConsole(page, { gtCheck, bot });
    await page.goto('/admin/');
    await page.locator('nav.tabs button[data-tab="bot"]').click();
  };
  const row = page.locator('#gt-check');
  const items = page.locator('#bot-panel .gt-check-item');
  const ranAt = new Date(Date.now() - 3600000).toISOString();
  await open({ configured: true, lastRunAt: ranAt, ok: true, open: [{ key: 'fd448b01', since: '2026-12-21', text: 'package-hours · STAY_HOURS.bride_day.out · 17:00 → 16:00' }], more: 0 });
  await expect(row).toContainText('בדיקת מקור אמת');
  await expect(row).toContainText('1 פערים · נבדק');
  await expect(row.locator('.pill')).toHaveClass(/\bbad\b/);
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('package-hours · STAY_HOURS.bride_day.out · 17:00 → 16:00');
  await expect(items.first()).toContainText('2026-12-21');
  // With a bot report too, the row sits in the full panel.
  await open({ configured: true, lastRunAt: ranAt, ok: true, open: [], more: 0 }, { receivedAt: ranAt, status: { mode: 'SHADOW', whatsapp: 'ready', counts: {} } });
  await expect(row).toContainText('0 פערים · נבדק');
  await expect(row.locator('.pill')).toHaveClass(/\bok\b/);
  await expect(items).toHaveCount(0);
  await open({ configured: true, lastRunAt: ranAt, ok: false, open: [], more: 0 });
  await expect(row).toContainText('הבדיקה האחרונה נכשלה');
  await open({ configured: true, lastRunAt: '', ok: true, open: [], more: 0 });
  await expect(row).toContainText('טרם נבדק');
  for (const nothing of [null, 'x']) {
    await open(nothing);
    await expect(page.locator('#bot-panel')).toContainText('הבוט');
    await expect(row).toHaveCount(0);
  }
});

// D8: the bot's ground-truth `state` (bot plan M8), by the table of the P2 plan (§15.3).
test('the bot panel shows the ground-truth state where the sync line can\'t say it, and nothing for an unknown state', async ({ page }) => {
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const bot = (groundTruth: unknown) => ({ receivedAt: iso(60000), status: { mode: 'SHADOW', whatsapp: 'ready', counts: {}, groundTruth } });
  const open = async (gt: unknown) => {
    await fakeConsole(page, { bot: bot(gt) });
    await page.goto('/admin/');
    await page.locator('nav.tabs button[data-tab="bot"]').click();
    await expect(page.locator('#bot-panel')).toContainText('מצב');
  };
  const stateRow = page.locator('#bot-gt-state');
  const warning = page.locator('#bot-gt-warning');
  const syncLine = page.locator('#bot-panel').getByText('סנכרון מקור אמת');
  const recent = iso(2 * 3600000);
  // ok, with a good sync time: the sync line only.
  await open({ state: 'ok', syncedAt: recent, ok: true });
  await expect(syncLine).toHaveCount(1);
  await expect(stateRow).toHaveCount(0);
  await expect(warning).toHaveCount(0);
  // stale and failing, with a sync time: the existing warnings, no state row.
  await open({ state: 'stale', syncedAt: recent, ok: true });
  await expect(stateRow).toHaveCount(0);
  await expect(warning).toHaveText('הבוט לא סנכרן את מקור האמת יותר מ־48 שעות');
  await open({ state: 'failing', syncedAt: recent, ok: true });
  await expect(stateRow).toHaveCount(0);
  await expect(warning).toHaveText('הסנכרון האחרון של מקור האמת נכשל; הבוט ממשיך עם הגרסה הקודמת');
  // failing or stale without a sync time: the state row alone.
  for (const state of ['failing', 'stale']) {
    await open({ state, syncedAt: null, ok: false });
    await expect(stateRow).toHaveText('מקור אמתהסנכרון נכשל');
    await expect(stateRow.locator('.pill')).toHaveClass(/\bbad\b/);
    await expect(syncLine).toHaveCount(0);
    await expect(warning).toHaveCount(0);
  }
  // invalid: the state row, and the sync line when the time is valid.
  await open({ state: 'invalid', syncedAt: recent, ok: false });
  await expect(stateRow).toHaveText('מקור אמתקובץ מקור האמת לא תקין');
  await expect(stateRow.locator('.pill')).toHaveClass(/\bbad\b/);
  await expect(syncLine).toHaveCount(1);
  await open({ state: 'invalid', syncedAt: null });
  await expect(stateRow).toHaveText('מקור אמתקובץ מקור האמת לא תקין');
  await expect(syncLine).toHaveCount(0);
  // not configured: the state row only, whatever else is there.
  for (const syncedAt of [null, recent]) {
    await open({ state: 'not_configured', syncedAt, ok: true, configured: false });
    await expect(stateRow).toHaveText('מקור אמתלא מוגדר');
    await expect(stateRow.locator('.pill')).toHaveClass(/\bplain\b/);
    await expect(syncLine).toHaveCount(0);
    await expect(warning).toHaveCount(0);
  }
  // An unknown or missing state: as before (the sync line rules only).
  for (const state of ['weird', undefined]) {
    await open({ state, syncedAt: recent, ok: true });
    await expect(stateRow).toHaveCount(0);
    await expect(syncLine).toHaveCount(1);
    await open({ state, syncedAt: null, ok: true });
    await expect(stateRow).toHaveCount(0);
    await expect(syncLine).toHaveCount(0);
  }
});
