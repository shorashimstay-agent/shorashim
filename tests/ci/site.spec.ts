// What every design change must keep working (playwright.ci.config.ts). Failures here are reported to
// the designer by her Codex agent, so each assertion says in plain words what broke.
import { expect, test, type Page } from '@playwright/test';
import { FAKE_API } from '../../playwright.ci.config';
import fs from 'node:fs';
import { MAX_DAY_PARTICIPANTS, addDays, buildPriceList, busySpans, estimatePrice, spanConflicts, spanEvent, staySpan } from '../../shared/rules.js';
import { openBooking, submitBooking } from '../e2e/lib/site';
import type { StayType } from '../../src/lib/stay';

// A date whose day before and day after are in its own month, moving forward from the given one: tests that
// read the neighbouring days in the calendar need them on the month it shows (a date from "today + N" can
// fall on the 1st or the last of a month, and the test would then wait for a day that is not rendered).
const withNeighboursInMonth = (date: string): string => {
  let d = date;
  while (addDays(d, -1).slice(0, 7) !== d.slice(0, 7) || addDays(d, 1).slice(0, 7) !== d.slice(0, 7)) d = addDays(d, 1);
  return d;
};

const israelToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

interface Sent {
  body: Record<string, unknown> | null;
  /** The live checks the page ran, as "start..end". */
  checks: string[];
}

interface FakeOptions {
  /** Nights the live check reports as taken (the snapshot still shows them free, as when it is stale). */
  taken?: string[];
  /** Stays already booked, which both the availability and the live check report, by their spans. */
  booked?: { stayType: StayType; checkIn: string; checkOut?: string }[];
  /** The live check gets no usable answer (`true`), or none for its first N calls. */
  checkFails?: boolean | number;
  /** The live check gets no usable answer once a request has been sent. */
  checkFailsAfterPost?: boolean;
  /** The live check answers this late. */
  checkDelayMs?: number;
  /** What the request (POST) answers, instead of success: always, or only the first time (`postAnswerOnce`). */
  postAnswer?: Record<string, unknown>;
  postAnswerOnce?: boolean;
}

/** Answers the booking API and reCAPTCHA the way the real ones do; records the request the form sends. */
async function fakeBackend(page: Page, options: FakeOptions = {}): Promise<Sent> {
  const sent: Sent = { body: null, checks: [] };
  const bookedEvents = (options.booked ?? []).map((b) => spanEvent(staySpan(b.stayType, b.checkIn, b.checkOut ?? '')));
  await page.route('https://www.google.com/recaptcha/**', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: 'window.grecaptcha = { ready: (f) => f(), execute: () => Promise.resolve("ci-token") };',
    })
  );
  await page.route(`${FAKE_API}**`, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      const from = israelToday();
      const url = new URL(req.url());
      if (url.searchParams.get('action') === 'check') {
        const [start, end] = [url.searchParams.get('start')!, url.searchParams.get('end')!];
        sent.checks.push(`${start}..${end}`);
        const failing =
          options.checkFails === true ||
          (typeof options.checkFails === 'number' && sent.checks.length <= options.checkFails * 4) ||
          (options.checkFailsAfterPost && sent.body !== null);
        if (failing) return route.fulfill({ status: 500, body: '<html>error</html>' });
        if (options.checkDelayMs) await new Promise((r) => setTimeout(r, options.checkDelayMs));
        const taken = options.taken ?? [];
        // As the real check: by the stay's span when the page names the stay, by nights otherwise.
        const stayType = url.searchParams.get('stayType');
        const events = [...taken.map((d) => ({ allDay: true, start: d, end: addDays(d, 1) })), ...bookedEvents];
        const conflicts = stayType
          ? spanConflicts(events, staySpan(stayType as StayType, url.searchParams.get('checkIn')!, url.searchParams.get('checkOut') ?? ''))
          : taken.filter((d) => d >= start && d < end);
        return route.fulfill({ json: { ok: true, free: !conflicts.length, conflicts, from, to: addDays(from, 366), blocked: taken, busy: busySpans(events, from, addDays(from, 366)) } });
      }
      return route.fulfill({ json: { ok: true, from, to: addDays(from, 365), blocked: [], busy: busySpans(bookedEvents, from, addDays(from, 365)) } });
    }
    const first = sent.body === null;
    sent.body = JSON.parse(req.postData() ?? 'null');
    const answer = options.postAnswer && (first || !options.postAnswerOnce) ? options.postAnswer : { ok: true, ref: 'SH-CI000', holdHours: 24 };
    return route.fulfill({ json: answer });
  });
  return sent;
}

test('the home page loads without errors or broken files', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`script error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console error: ${m.text()}`));
  page.on('response', (r) => r.url().startsWith('http://localhost') && r.status() >= 400 && errors.push(`missing file (${r.status()}): ${r.url()}`));
  await fakeBackend(page);
  await page.goto('/');
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 600) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 50));
    }
  });
  expect(errors, 'the page shows errors in the browser').toEqual([]);
});

test('the booking form still sends a complete request', async ({ page }) => {
  const sent = await fakeBackend(page);
  await openBooking(page);
  const booking = page.locator('#booking');
  await expect(booking.locator('input[name="website"]'), 'the hidden anti-spam field (Honeypot) is missing from the booking form').toHaveCount(1);
  await expect(booking.locator('a[href="/terms/"]'), 'the link to the booking terms is missing next to the send button').not.toHaveCount(0);
  await expect(booking.locator('a[href="/privacy/"]'), 'the link to the privacy policy is missing next to the send button').not.toHaveCount(0);

  const checkIn = addDays(israelToday(), 40);
  const ref = await submitBooking(page, {
    stayType: 'couple',
    checkIn,
    checkOut: addDays(checkIn, 2),
    adults: 2,
    name: 'בדיקה אוטומטית',
    phone: '0501234567',
    email: 'ci@example.com',
    notes: 'CI',
  });
  expect(ref).toBe('SH-CI000');
  expect(sent.body, 'the booking form did not send the request').toMatchObject({
    action: 'request',
    stayType: 'couple',
    checkIn,
    checkOut: addDays(checkIn, 2),
    adults: 2,
    name: 'בדיקה אוטומטית',
    phone: '0501234567',
    email: 'ci@example.com',
    notes: 'CI',
    website: '',
    recaptchaToken: 'ci-token',
  });
});

test('a campaign tag on the landing link goes with the request, and only the utm_ fields', async ({ page }) => {
  const sent = await fakeBackend(page);
  await page.goto(`/?t=${Date.now()}&utm_source=meta&utm_medium=paid&utm_campaign=${encodeURIComponent('כלות אוקטובר')}&utm_content=video&fbclid=abc#booking`);
  await page.locator('#booking').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await expect(page.locator('#booking').getByText('הבחירה שלכם', { exact: true })).toBeVisible();
  const checkIn = addDays(israelToday(), 40);
  await submitBooking(page, { stayType: 'couple', checkIn, checkOut: addDays(checkIn, 2), adults: 2, name: 'בדיקה', phone: '0501234567' });
  expect(sent.body?.campaign, 'the ad campaign must be sent with the request').toEqual({ source: 'meta', medium: 'paid', campaign: 'כלות אוקטובר', content: 'video' });
  expect(JSON.stringify(sent.body)).not.toContain('abc');
});

test('without a campaign tag, the request carries none', async ({ page }) => {
  const sent = await fakeBackend(page);
  await openBooking(page);
  const checkIn = addDays(israelToday(), 40);
  await submitBooking(page, { stayType: 'couple', checkIn, checkOut: addDays(checkIn, 2), adults: 2, name: 'בדיקה', phone: '0501234567' });
  expect(sent.body).not.toHaveProperty('campaign');
});

test('the page passes the accessibility scan', async ({ page }) => {
  const { AxeBuilder } = await import('@axe-core/playwright');
  await fakeBackend(page);
  await page.goto('/');
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
  });
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(
    result.violations.map((v) => `${v.help} (${v.id}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`),
    'the page breaks accessibility rules (Israeli law requires them)'
  ).toEqual([]);
});

test('the legal pages are built in both languages', async ({ request }) => {
  for (const path of ['/terms/', '/privacy/', '/accessibility/', '/en/terms/', '/en/privacy/', '/en/accessibility/']) {
    expect((await request.get(path)).status(), `the page ${path} is missing`).toBe(200);
  }
});

test('the terms state the cancellation bands of 17.12.2026 and the parking, in both languages', async ({ page }) => {
  await page.goto('/terms/');
  for (const text of ['ביטול 30 ימים או יותר לפני יום תחילת האירוח – ללא חיוב.', 'ביטול כשנותרו בין 15 ל-29 ימים עד יום תחילת האירוח – 25% ממחיר ההזמנה.',
    'ביטול כשנותרו בין 8 ל-14 ימים עד יום תחילת האירוח – 50% ממחיר ההזמנה.', 'ביטול 7 ימים או פחות לפני יום תחילת האירוח, או אי-הגעה – 100% ממחיר ההזמנה.',
    'הימים נספרים כימים קלנדריים', 'מקום חניה אחד להזמנה בתוך המשק.']) {
    await expect(page.getByText(text, { exact: false }).first(), text).toBeVisible();
  }
  await expect(page.getByText('ביטול לפחות 14 ימים לפני תחילת האירוח'), 'the old free band is gone').toHaveCount(0);
  await page.goto('/en/terms/');
  for (const text of ['Cancel 30 days or more before the day the stay begins – free of charge.', 'Cancel with 15 to 29 days to go before the day the stay begins – 25% of the booking price.',
    'Cancel with 8 to 14 days to go before the day the stay begins – 50% of the booking price.', 'Cancel 7 days or fewer before the day the stay begins, or not arriving – 100% of the booking price.',
    'Days are counted as calendar days', 'One parking space per booking on the farm']) {
    await expect(page.getByText(text, { exact: false }).first(), text).toBeVisible();
  }
});

test('the FAQ states the cancellation bands of 17.12.2026 and the one parking space', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('shorashim:show-faq')));
  const faq = page.locator('#faq');
  await faq.getByRole('button', { name: 'מהי מדיניות הביטולים?' }).click();
  for (const text of ['ביטול 30 ימים או יותר לפני יום תחילת האירוח: ללא חיוב.', 'ביטול כשנותרו בין 15 ל־29 ימים: 25% ממחיר ההזמנה.',
    'ביטול כשנותרו בין 8 ל־14 ימים: 50% ממחיר ההזמנה.', 'ביטול 7 ימים או פחות לפני יום תחילת האירוח, או אי־הגעה: 100% ממחיר ההזמנה.', 'הימים נספרים כימים קלנדריים']) {
    await expect(faq, text).toContainText(text);
  }
  await faq.getByRole('button', { name: 'האם יש חניה מסודרת?' }).click();
  await expect(faq).toContainText('יש מקום חניה פרטי אחד להזמנה');
  await expect(faq).toContainText('יעבץ');
  await expect(faq).not.toContainText('חניה פרטית צמודה בתוך מתחם המשק, כך ש');
});

// The test site's price list (playwright.ci.config.ts builds it in).
const testPrices = JSON.parse(fs.readFileSync('tests/e2e/fixtures/prices.json', 'utf8'));

/** The home page with the booking bar as a visitor sees it (not the #booking direct link). */
async function openBar(page: Page) {
  await page.goto('/');
  const booking = page.locator('#booking');
  await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  await expect(booking.locator('.booking-bar-continue'), 'the booking bar has no "להזמנה" button').toBeVisible();
  return booking;
}

/** Opens the dates panel and picks days in the calendar. */
async function pickDates(page: Page, dates: string[]) {
  const panel = page.locator('#booking .booking-bar-dates');
  for (const date of dates) {
    if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator('summary').click();
    const cell = page.locator(`.shorashim-calendar [data-day="${date}"]`);
    for (let i = 0; i < 14 && !(await cell.isVisible()); i++) await page.locator('.shorashim-calendar .rdp-button_next').click();
    await cell.locator('button').click();
  }
}

for (const viewport of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 375, height: 800 }]) {
  test.describe(`"להזמנה" on ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('without dates it explains, sends back to the calendar, and never opens the details', async ({ page }) => {
      const sent = await fakeBackend(page);
      const booking = await openBar(page);
      await booking.locator('.booking-bar-continue').click();
      const gate = page.getByRole('alertdialog', { name: 'יש לבחור תאריכים פנויים לפני שממשיכים' });
      await expect(gate, '"להזמנה" without dates must open the date notice').toBeVisible();
      await expect(page.locator('.booking-request-screen'), 'the details screen opened without dates').not.toBeVisible();
      await gate.getByRole('button', { name: 'לבחירת תאריכים' }).click();
      await expect(gate).not.toBeVisible();
      await expect(page.locator('.shorashim-calendar'), '"לבחירת תאריכים" must open the calendar').toBeVisible();
      await expect(page.locator('.shorashim-calendar :focus'), 'focus must move into the calendar').toHaveCount(1);
      // Half a range is not enough either.
      const checkIn = addDays(israelToday(), 40);
      await pickDates(page, [checkIn]);
      await booking.locator('.booking-bar-continue').click();
      await expect(gate.getByText('בחרו גם תאריך עזיבה.')).toBeVisible();
      await gate.getByRole('button', { name: 'סגירה' }).click();
      expect(sent.checks, 'incomplete dates must not be checked').toEqual([]);
    });

    test('free dates open the details, saying so, with the price wording', async ({ page }) => {
      const sent = await fakeBackend(page);
      const booking = await openBar(page);
      const checkIn = addDays(israelToday(), 40);
      await pickDates(page, [checkIn, addDays(checkIn, 2)]);
      await booking.locator('.booking-bar-continue').click();
      const details = page.locator('.booking-request-screen');
      await expect(details.getByText('התאריכים שבחרתם פנויים'), 'free dates must say so on the details screen').toBeVisible();
      await expect(details.getByText('השאירו פרטים ונחזור אליכם לאישור סופי ולתיאום האירוח.')).toBeVisible();
      await expect(details.getByText('זוהי הערכת מחיר עבור האירוח שבחרתם, בהתאם לתאריכים ולמספר האורחים. המחיר הסופי נקבע באישור ההזמנה, וההזמנה כפופה לאישור זמינות.')).toBeVisible();
      expect(sent.checks).toEqual([`${checkIn}..${addDays(checkIn, 2)}`]);
    });

    test('taken holiday dates offer nearby ones; choosing one checks it again and opens the details', async ({ page }) => {
      const checkIn = addDays(israelToday(), 40);
      const sent = await fakeBackend(page, { taken: [checkIn, addDays(checkIn, 1)] });
      const booking = await openBar(page);
      await pickDates(page, [checkIn, addDays(checkIn, 2)]);
      await booking.locator('.booking-bar-continue').click();
      const gate = page.getByRole('alertdialog', { name: 'התאריכים שבחרתם תפוסים.' });
      await expect(gate.getByText('מצאנו לכם מועדים קרובים:')).toBeVisible();
      const options = gate.locator('[data-alternative]');
      await expect(options).toHaveCount(3);
      // Two nights, the closest free start: two days later.
      const first = addDays(checkIn, 2);
      await expect(options.first()).toHaveAttribute('data-alternative', first);
      // Each is priced for its own nights, weekend nights included.
      for (let i = 0; i < 3; i++) {
        const altIn = (await options.nth(i).getAttribute('data-alternative'))!;
        const price = estimatePrice('couple', 2, 2, testPrices, altIn)!;
        await expect(options.nth(i)).toContainText(price.toLocaleString('he-IL'));
      }
      await options.first().click();
      const details = page.locator('.booking-request-screen');
      await expect(details.getByText('התאריכים שבחרתם פנויים')).toBeVisible();
      expect(sent.checks).toEqual([`${checkIn}..${addDays(checkIn, 2)}`, `${first}..${addDays(first, 2)}`]);
      await expect(details.locator('.request-facts'), 'the summary must show the chosen alternative').toContainText(first.split('-').reverse().join('.'));
    });

    test('a failed check is never shown as free and offers WhatsApp', async ({ page }) => {
      await fakeBackend(page, { checkFails: true });
      const booking = await openBar(page);
      const checkIn = addDays(israelToday(), 40);
      await pickDates(page, [checkIn, addDays(checkIn, 1)]);
      await booking.locator('.booking-bar-continue').click();
      const gate = page.getByRole('alertdialog', { name: 'לא הצלחנו לבדוק זמינות כרגע' });
      await expect(gate).toBeVisible({ timeout: 40_000 });
      await expect(gate.getByRole('button', { name: /WhatsApp/ })).toBeVisible();
      await expect(page.locator('.booking-request-screen')).not.toBeVisible();
      await expect(page.getByText('התאריכים שבחרתם פנויים')).toHaveCount(0);
    });

    test('a taken wedding date is not moved for the bride', async ({ page }) => {
      const wedding = addDays(israelToday(), 50);
      await fakeBackend(page, { taken: [wedding] });
      // The bridal page, where the bar opens on the bride packages.
      await page.goto('/#bride-page');
      const booking = page.locator('#booking');
      await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      await booking.locator('[data-stay-type="bride_day_wedding_night"]').click();
      await pickDates(page, [wedding]);
      await booking.locator('.booking-bar-continue').click();
      const gate = page.getByRole('alertdialog', { name: 'המועד שבחרת אינו פנוי.' });
      await expect(gate.getByText('פני אלינו לבדיקת אפשרויות נוספות.')).toBeVisible();
      await expect(gate.locator('[data-alternative]')).toHaveCount(0);
    });

    test('the prep day + wedding night needs the night before free of guests, though it books one night', async ({ page }) => {
      const wedding = addDays(israelToday(), 50);
      const sent = await fakeBackend(page, { taken: [addDays(wedding, -1)] });
      await page.goto('/#bride-page');
      const booking = page.locator('#booking');
      await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      await booking.locator('[data-stay-type="bride_day_wedding_night"]').click();
      await pickDates(page, [wedding]);
      await booking.locator('.booking-bar-continue').click();
      await expect(page.getByRole('alertdialog', { name: 'המועד שבחרת אינו פנוי.' }), 'a guest on the night before clashes with the 08:00 start').toBeVisible();
      expect(sent.checks).toEqual([`${addDays(wedding, -1)}..${addDays(wedding, 1)}`]);
    });

    test('after a prep day, the calendar offers the next bride at 17:30 but no couple stay that evening', async ({ page }) => {
      // A weekday prep day: Friday's and Saturday's prep days have their own hours (shared/rules.js),
      // so a date 50 days out that lands on one made this test depend on the day it ran.
      let prep = withNeighboursInMonth(addDays(israelToday(), 50));
      while ([5, 6].includes(new Date(`${prep}T12:00:00Z`).getUTCDay())) prep = withNeighboursInMonth(addDays(prep, 1));
      const sent = await fakeBackend(page, { booked: [{ stayType: 'bride_day', checkIn: prep }] });
      // A couple cannot check in on the prep day's evening, nor stay the night before it.
      await openBar(page);
      await page.locator('#booking .booking-bar-dates summary').click();
      const day = (d: string) => page.locator(`.shorashim-calendar [data-day="${d}"] button`);
      for (let i = 0; i < 14 && !(await day(prep).isVisible()); i++) await page.locator('.shorashim-calendar .rdp-button_next').click();
      await expect(day(prep), 'no couple check-in on the evening of a prep day').toBeDisabled();
      await expect(day(addDays(prep, -1)), 'nor on the night before it').toBeDisabled();
      // The night before + prep day for the next day checks in at 17:30, after the prep day ends.
      await page.goto('/#bride-page');
      const booking = page.locator('#booking');
      await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      await booking.locator('[data-stay-type="bride_night_day"]').click();
      await pickDates(page, [addDays(prep, 1)]);
      await booking.locator('.booking-bar-continue').click();
      await expect(page.locator('.booking-request-screen').getByText('התאריכים שבחרתם פנויים')).toBeVisible();
      expect(sent.checks.at(-1)).toBe(`${prep}..${addDays(prep, 2)}`);
    });
  });
}

test('retry after a failed check runs it again, and opens the details when it answers', async ({ page }) => {
  const sent = await fakeBackend(page, { checkFails: 1 });
  const booking = await openBar(page);
  const checkIn = addDays(israelToday(), 40);
  await pickDates(page, [checkIn, addDays(checkIn, 1)]);
  await booking.locator('.booking-bar-continue').click();
  const gate = page.getByRole('alertdialog', { name: 'לא הצלחנו לבדוק זמינות כרגע' });
  await expect(gate).toBeVisible({ timeout: 40_000 });
  await gate.getByRole('button', { name: 'לנסות שוב' }).click();
  await expect(page.locator('.booking-request-screen').getByText('התאריכים שבחרתם פנויים')).toBeVisible();
  expect(sent.checks.length).toBeGreaterThan(1);
});

test('a check overtaken by new dates is dropped: nothing opens for the old dates', async ({ page }) => {
  await fakeBackend(page, { checkDelayMs: 2500 });
  const booking = await openBar(page);
  const checkIn = addDays(israelToday(), 40);
  await pickDates(page, [checkIn, addDays(checkIn, 1)]);
  await booking.locator('.booking-bar-continue').click();
  await expect(booking.locator('.booking-bar-continue')).toHaveAttribute('aria-busy', 'true');
  await pickDates(page, [addDays(checkIn, 5), addDays(checkIn, 7)]);
  await page.waitForTimeout(3500);
  await expect(page.locator('.booking-request-screen'), 'the old dates\' answer must not open the details').not.toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(booking.locator('.booking-bar-continue')).toHaveText('להזמנה');
});

test('the #booking direct link sends nothing until a check finds the dates free', async ({ page }) => {
  const checkIn = addDays(israelToday(), 40);
  const sent = await fakeBackend(page, { taken: [addDays(checkIn, 1)] });
  await openBooking(page);
  const booking = page.locator('#booking');
  await booking.locator('[data-stay-type="couple"]').click();
  await pickDates(page, [checkIn, addDays(checkIn, 2)]);
  await booking.locator('input[name="guest-name"]').fill('בדיקה אוטומטית');
  await booking.locator('input[name="phone"]').fill('0501234567');
  await page.locator('#submit-booking-request').click();
  const gate = page.getByRole('alertdialog', { name: 'התאריכים שבחרתם תפוסים.' });
  await expect(gate, 'taken dates must stop the request before it is sent').toBeVisible();
  expect(sent.body, 'a request was sent without a confirmed check').toBeNull();
  // A nearby stay is checked, and the guest sends it from the same form.
  await gate.locator('[data-alternative]').first().click();
  await expect(gate).not.toBeVisible();
  await page.locator('#submit-booking-request').click();
  await expect(booking.getByText('מספר הבקשה:')).toBeVisible();
  expect(sent.body).toMatchObject({ action: 'request', name: 'בדיקה אוטומטית' });
});

test('a request the server finds taken shows the taken dates at once, with nearby ones', async ({ page }) => {
  const checkIn = addDays(israelToday(), 40);
  // The check's copy has not caught up (free), but the server refuses the request.
  const sent = await fakeBackend(page, { postAnswer: { ok: false, error: 'unavailable', nights: [checkIn] }, postAnswerOnce: true });
  const booking = await openBar(page);
  await pickDates(page, [checkIn, addDays(checkIn, 2)]);
  await booking.locator('.booking-bar-continue').click();
  const details = page.locator('.booking-request-screen');
  await details.locator('input[name="guest-name"]').fill('בדיקה אוטומטית');
  await details.locator('input[name="phone"]').fill('0501234567');
  await page.locator('#submit-booking-request').click();
  const gate = page.getByRole('alertdialog', { name: 'התאריכים שבחרתם תפוסים.' });
  await expect(gate, 'a refused request must say the dates are taken').toBeVisible();
  await expect(details).not.toBeVisible();
  await expect(gate.locator('[data-alternative]').first()).toBeVisible();
  expect(sent.body).toMatchObject({ action: 'request' });
  // The refused nights are never offered back.
  for (const alt of await gate.locator('[data-alternative]').all()) {
    const from = (await alt.getAttribute('data-alternative'))!;
    expect([from, addDays(from, 1)]).not.toContain(checkIn);
  }
  // A nearby stay reopens the details with what the guest already typed, and sends it.
  await gate.locator('[data-alternative]').first().click();
  await expect(details.getByText('התאריכים שבחרתם פנויים')).toBeVisible();
  await expect(details.locator('input[name="guest-name"]')).toHaveValue('בדיקה אוטומטית');
  await expect(details.locator('input[name="phone"]')).toHaveValue('0501234567');
  await page.locator('#submit-booking-request').click();
  await expect(details.getByText('מספר הבקשה:')).toBeVisible();
});

test('a refusal whose re-check gets no answer still says the dates are taken, without claiming a search', async ({ page }) => {
  const checkIn = addDays(israelToday(), 40);
  await fakeBackend(page, { postAnswer: { ok: false, error: 'unavailable', nights: [checkIn] }, checkFailsAfterPost: true });
  await openBooking(page);
  const booking = page.locator('#booking');
  await booking.locator('[data-stay-type="couple"]').click();
  await pickDates(page, [checkIn, addDays(checkIn, 2)]);
  await booking.locator('input[name="guest-name"]').fill('בדיקה אוטומטית');
  await booking.locator('input[name="phone"]').fill('0501234567');
  // The check before sending says free; the server refuses; the re-check gets no answer.
  await page.locator('#submit-booking-request').click();
  const gate = page.getByRole('alertdialog', { name: 'התאריכים שבחרתם אינם פנויים.' });
  await expect(gate).toBeVisible({ timeout: 40_000 });
  await expect(gate.getByText('לא מצאנו מועד קרוב')).toHaveCount(0);
});

for (const viewport of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 375, height: 800 }]) {
  test.describe(`the new package and the dialog's accessibility on ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
  test('the prep day + wedding night package is bookable, with its one night and up to 3 overnight guests', async ({ page }) => {
  const sent = await fakeBackend(page);
  await openBooking(page);
  const wedding = addDays(israelToday(), 45);
  const booking = page.locator('#booking');
  await expect(booking.getByText('אינו זמין להזמנה דרך האתר'), 'the package is no longer inquiry-only').toHaveCount(0);
  const ref = await submitBooking(page, {
    stayType: 'bride_day_wedding_night',
    checkIn: wedding,
    adults: 3,
    participants: 5,
    name: 'בדיקה אוטומטית',
    phone: '0501234567',
  });
  expect(ref).toBe('SH-CI000');
  expect(sent.body).toMatchObject({ action: 'request', stayType: 'bride_day_wedding_night', checkIn: wedding, checkOut: '', adults: 3, participants: 5 });
  // One night: from the wedding day to the morning after, not from the day before.
  const facts = booking.locator('.request-facts');
  await expect(facts).toContainText(wedding.split('-').reverse().join('.'));
  await expect(facts).toContainText(addDays(wedding, 1).split('-').reverse().join('.'));
  await expect(facts).not.toContainText(addDays(wedding, -1).split('-').reverse().join('.'));
  await expect(booking.getByText('לילה אחד: הגעה ב־').first()).toBeVisible();
  await expect(booking.getByText('יציאה עד 13:00 למחרת החתונה').first()).toBeVisible();
});

  test('the date notice and the nearby dates pass the accessibility scan', async ({ page }) => {
  const { AxeBuilder } = await import('@axe-core/playwright');
  const checkIn = addDays(israelToday(), 40);
  await fakeBackend(page, { taken: [checkIn] });
  const booking = await openBar(page);
  await booking.locator('.booking-bar-continue').click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  const scan = async () => (await new AxeBuilder({ page }).include('.booking-gate').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map((v) => `${v.help} (${v.id})`);
  expect(await scan(), 'the date notice breaks accessibility rules').toEqual([]);
  await page.getByRole('alertdialog').getByRole('button', { name: 'סגירה' }).click();
  await pickDates(page, [checkIn, addDays(checkIn, 1)]);
  await booking.locator('.booking-bar-continue').click();
  await expect(page.locator('[data-alternative]').first()).toBeVisible();
  expect(await scan(), 'the nearby dates break accessibility rules').toEqual([]);
});
  });
}

// The combined package (ClickUp z8r3fe82ff): the night before, the prep day and the wedding night,
// 15:30 the day before the wedding to 13:00 the day after. Kept in one block so that a site rollback
// can revert it with the page (docs/private/bride-combined-package-plan.md, "Compatibility").
const fixturePrices = JSON.parse(fs.readFileSync('tests/e2e/fixtures/prices.json', 'utf8'));
const heDate = (d: string) => d.split('-').reverse().join('.');

for (const viewport of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 375, height: 800 }]) {
  test.describe(`bride combined: site, on ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('the bride page has exactly one control for the combined package, and it selects the package', async ({ page }) => {
      await fakeBackend(page);
      await page.goto('/#bride-page');
      const booking = page.locator('#booking');
      await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      const button = page.locator('[data-stay-type="bride_combined"]');
      await expect(button, 'one button for the combined package on the bride page, not two').toHaveCount(1);
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      // The calendar marks the stay itself: arrival the day before the wedding, departure the day after.
      const wedding = withNeighboursInMonth(addDays(israelToday(), 45));
      await pickDates(page, [wedding]);
      const label = (d: string) => page.locator(`.shorashim-calendar [data-day="${d}"] button`).getAttribute('aria-label');
      expect(await label(addDays(wedding, -1))).toContain('תאריך ההגעה שנבחר');
      expect(await label(addDays(wedding, 1))).toContain('תאריך העזיבה שנבחר');
    });

    test('the bride page with the combined package chosen passes the accessibility scan', async ({ page }) => {
      const { AxeBuilder } = await import('@axe-core/playwright');
      await fakeBackend(page);
      await page.goto('/#bride-page');
      const booking = page.locator('#booking');
      await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      await booking.locator('[data-stay-type="bride_combined"]').click();
      await pickDates(page, [addDays(israelToday(), 45)]);
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(
        result.violations.map((v) => `${v.help} (${v.id}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`),
        'the bride page breaks accessibility rules (Israeli law requires them)'
      ).toEqual([]);
    });

    test('a taken night before the wedding, or the wedding night itself, makes the combined package unavailable', async ({ page }) => {
      const wedding = addDays(israelToday(), 52);
      for (const taken of [addDays(wedding, -1), wedding]) {
        await fakeBackend(page, { taken: [taken] });
        await page.goto(`/?t=${taken}#bride-page`);
        const booking = page.locator('#booking');
        await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
        await booking.locator('[data-stay-type="bride_combined"]').click();
        await pickDates(page, [wedding]);
        await booking.locator('.booking-bar-continue').click();
        await expect(page.getByRole('alertdialog', { name: 'המועד שבחרת אינו פנוי.' }), `the night of ${taken} is taken`).toBeVisible();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });

    test('the combined package is booked by the wedding date over its two nights, at its own price', async ({ page }) => {
      const wedding = addDays(israelToday(), 45);
      const sent = await fakeBackend(page);
      // The home page's form lists every package, the combined one included.
      await openBooking(page);
      const booking = page.locator('#booking');
      const ref = await submitBooking(page, { stayType: 'bride_combined', checkIn: wedding, adults: 3, participants: 5, name: 'בדיקה אוטומטית', phone: '0501234567' });
      expect(ref).toBe('SH-CI000');
      expect(sent.body).toMatchObject({ action: 'request', stayType: 'bride_combined', checkIn: wedding, checkOut: '', adults: 3, participants: 5 });
      expect(sent.checks.at(-1), 'availability is checked over both nights').toBe(`${addDays(wedding, -1)}..${addDays(wedding, 1)}`);
      const facts = booking.locator('.request-facts');
      await expect(facts).toContainText(heDate(addDays(wedding, -1)));
      await expect(facts).toContainText(heDate(addDays(wedding, 1)));
      await expect(facts.locator('.quote-total')).toContainText(fixturePrices.base.bride_combined.toLocaleString('he-IL'));
      const note = booking.getByTestId('combined-note');
      await expect(note).toContainText('שני לילות');
      await expect(note).toContainText('15:30');
      await expect(note).toContainText('עד 13:00');
    });

    test('a prep day of another bride on the day before makes the combined package unavailable', async ({ page }) => {
      let wedding = withNeighboursInMonth(addDays(israelToday(), 50));
      while ([5, 6].includes(new Date(`${addDays(wedding, -1)}T12:00:00Z`).getUTCDay())) wedding = withNeighboursInMonth(addDays(wedding, 1));
      await fakeBackend(page, { booked: [{ stayType: 'bride_day', checkIn: addDays(wedding, -1) }] });
      await page.goto('/#bride-page');
      const booking = page.locator('#booking');
      await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      await booking.locator('[data-stay-type="bride_combined"]').click();
      await page.locator('#booking .booking-bar-dates summary').click();
      const day = (d: string) => page.locator(`.shorashim-calendar [data-day="${d}"] button`);
      for (let i = 0; i < 14 && !(await day(wedding).isVisible()); i++) await page.locator('.shorashim-calendar .rdp-button_next').click();
      await expect(day(wedding), 'the house is held until 16:00 after a prep day; the package arrives at 15:30').toBeDisabled();
      await expect(day(addDays(wedding, 1)), 'a day later it fits: the prep day is two days before').toBeEnabled();
    });

    test('without its price row, the combined package says the price is set personally', async ({ page }) => {
      const { bride_combined: _dropped, ...base } = fixturePrices.base;
      const list = buildPriceList(base, [], '', false);
      await page.addInitScript((csv) => {
        const real = window.fetch.bind(window);
        window.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
          String(input instanceof Request ? input.url : input).startsWith('data:text/csv') ? Promise.resolve(new Response(csv, { status: 200 })) : real(input, init);
      }, `"${JSON.stringify(list).replace(/"/g, '""')}",""`);
      await fakeBackend(page);
      await openBooking(page);
      const booking = page.locator('#booking');
      await submitBooking(page, { stayType: 'bride_combined', checkIn: addDays(israelToday(), 45), adults: 2, name: 'בדיקה אוטומטית', phone: '0501234567' });
      await expect(booking.locator('.request-facts .quote-total')).toContainText('מחיר בתיאום אישי');
    });

    test('every prep-day package takes up to 5 day participants, and says so', async ({ page }) => {
      await fakeBackend(page);
      await page.goto('/#bride-page');
      const booking = page.locator('#booking');
      await booking.evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      for (const type of ['bride_day', 'bride_night_day', 'bride_day_wedding_night', 'bride_combined']) {
        const button = booking.locator(`[data-stay-type="${type}"]`);
        if (!(await button.isVisible())) await booking.locator('.booking-bride-entry summary').click();
        await button.click();
        const options = await booking.locator('select[name="participants"] option').evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
        expect(options.at(-1), `${type}: the day participants go up to ${MAX_DAY_PARTICIPANTS}`).toBe(String(MAX_DAY_PARTICIPANTS));
      }
      await expect(page.getByText(`עד ${MAX_DAY_PARTICIPANTS} משתתפים`).first()).toBeVisible();
      await expect(page.getByText('עד 6 משתתפים'), 'no text still says 6 participants').toHaveCount(0);
    });
  });
}
