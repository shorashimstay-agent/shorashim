// Drives the real website (the booking form) and the Apps Script decision page in a browser.
import { expect, type FrameLocator, type Page } from '@playwright/test';

export type StayType = 'couple' | 'bride_day' | 'bride_night_day' | 'wedding_night' | 'bride_day_wedding_night' | 'bride_combined' | 'bride_friday' | 'bride_friday_wedding_night';

export interface GuestForm {
  stayType: StayType;
  /** Check-in, or the wedding date for wedding stays. */
  checkIn: string;
  checkOut?: string;
  adults: 1 | 2 | 3;
  /** Bride-day packages: people present during the day (1–6). */
  participants?: number;
  name: string;
  phone: string;
  email?: string;
  notes?: string;
}

/** The regular package each Friday package stands in for on the form (shared/rules.js REGULAR_PACKAGE_OF). */
const REGULAR_OF: Partial<Record<StayType, StayType>> = { bride_friday: 'bride_night_day', bride_friday_wedding_night: 'bride_combined' };

/** Opens the booking section and waits until availability has loaded. */
export async function openBooking(page: Page): Promise<void> {
  // A fresh query string forces a real reload, so the page re-reads availability.
  await page.goto(`/?t=${Date.now()}#booking`);
  await page.locator('#booking').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  // The legend appears once availability has loaded.
  await expect(page.locator('#booking').getByText('הבחירה שלכם', { exact: true })).toBeVisible({ timeout: 60_000 });
}

function dayCell(page: Page, date: string) {
  return page.locator(`.shorashim-calendar [data-day="${date}"]`);
}

/** Pages the date picker forward until `date` is on screen. */
export async function showMonthOf(page: Page, date: string): Promise<void> {
  for (let i = 0; i < 14 && !(await dayCell(page, date).isVisible()); i++) {
    await page.locator('.shorashim-calendar .rdp-button_next').click();
  }
  await expect(dayCell(page, date)).toBeVisible();
}

/** True when the picker marks the night of `date` as taken. */
export async function isShownBooked(page: Page, date: string): Promise<boolean> {
  await showMonthOf(page, date);
  return (await dayCell(page, date).getAttribute('class'))?.includes('stay-booked') ?? false;
}

export async function isSelectable(page: Page, date: string): Promise<boolean> {
  await showMonthOf(page, date);
  return (await dayCell(page, date).locator('button').isEnabled()) && !(await dayCell(page, date).getAttribute('class'))?.includes('rdp-disabled');
}

async function pickDay(page: Page, date: string): Promise<void> {
  await showMonthOf(page, date);
  await dayCell(page, date).locator('button').click();
}

/** The booking bar as a visitor sees it (not the #booking direct link): picks days, opening the dates panel as needed. */
export async function pickInBar(page: Page, dates: string[]): Promise<void> {
  const panel = page.locator('#booking .booking-bar-dates');
  for (const date of dates) {
    if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator('summary').click();
    await pickDay(page, date);
  }
}

/** Fills in and submits the booking form; returns the request reference from the success screen. */
export async function submitBooking(page: Page, g: GuestForm): Promise<string> {
  const booking = page.locator('#booking');
  // Controls are found by stable hooks (data-stay-type, data-adults, input names), not by their
  // wording: the section's design and text come from front-2 and change (docs/front-sync.md).
  // tests/e2e/a11y.spec.ts checks separately that each control has an accessible name.
  // A Friday package's card shows once a Friday or holiday-eve date is chosen: the regular package it
  // stands in for is chosen first, and the date makes it the Friday one (shared/rules.js, fridayRules).
  const regular = REGULAR_OF[g.stayType] ?? g.stayType;
  await booking.locator(`[data-stay-type="${regular}"]`).click();
  await pickDay(page, g.checkIn);
  if (regular !== g.stayType) await expect(booking.locator(`[data-stay-type="${g.stayType}"]`)).toHaveAttribute('aria-pressed', 'true');
  if (g.checkOut) await pickDay(page, g.checkOut);
  // The bride day has no overnight guests, so no guest picker.
  if (g.stayType !== 'bride_day') await booking.locator(`[data-adults="${g.adults}"]`).click();
  if (g.participants) await booking.locator('select[name="participants"]').selectOption(String(g.participants));
  await booking.locator('input[name="guest-name"]').fill(g.name);
  await booking.locator('input[name="phone"]').fill(g.phone);
  if (g.email) await booking.locator('input[name="email"]').fill(g.email);
  if (g.notes) await booking.locator('textarea[name="notes"]').fill(g.notes);
  await page.locator('#submit-booking-request').click();
  const success = booking.getByText('מספר הבקשה:');
  await expect(success).toBeVisible({ timeout: 150_000 });
  // Numbers are digits since P3 ("SH-XXXXX" before it); the dates on the same line hold digits too.
  const ref = (await success.textContent())?.match(/מספר הבקשה:\s*(SH-[A-Z0-9]{5}|\d+)/)?.[1];
  if (!ref) throw new Error('no request reference on the success screen');
  return ref;
}

/** A fresh reCAPTCHA token from the page, for direct web-app calls. */
export async function recaptchaToken(page: Page, siteKey: string): Promise<string> {
  await page.waitForFunction(() => typeof (window as any).grecaptcha?.execute === 'function', undefined, { timeout: 30_000 });
  return page.evaluate(
    (key) => new Promise<string>((resolve) => (window as any).grecaptcha.ready(() => (window as any).grecaptcha.execute(key, { action: 'booking_request' }).then(resolve))),
    siteKey
  );
}

/** The decision page's own document, inside Apps Script's two sandbox iframes. */
export function decisionFrame(page: Page): FrameLocator {
  return page.frameLocator('#sandboxFrame').frameLocator('#userHtmlFrame');
}

/**
 * Opens a decision link and waits for `heading`. Google's front end for Apps Script now and then
 * serves an error page or an empty frame, so this reloads up to three times, as a person would.
 */
export async function openDecision(page: Page, url: string, heading: string): Promise<FrameLocator> {
  for (let attempt = 1; ; attempt++) {
    await page.goto(url);
    const frame = decisionFrame(page);
    try {
      await expect(frame.getByRole('heading', { name: heading })).toBeVisible({ timeout: 30_000 });
      return frame;
    } catch (err) {
      if (attempt === 3) throw err;
    }
  }
}
