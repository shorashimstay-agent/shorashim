// The outgoing channel calendar (apps-script/src/ChannelExport.js) on staging: what blocks the website
// reaches the calendar an outside site reads, and leaves it again. Scenario X1 of tests/e2e/PLAN.md §4.
import { expect, test } from '@playwright/test';
import { addDays, owner, randomPhone, refreshMirrors, waitFor, webApp } from './lib/backend';
import { runTag, staging as cfg } from './lib/env';
import { exportEvents, exportNights, icsDetails, icsText } from './lib/exports';
import { fileBase, stableRef } from './lib/slots';

const api = webApp(cfg);
const base = fileBase('export.spec.ts');

test('X1: a request, a hold and an approved stay reach the CheckIn calendar as Blocked, and leave it when released', async () => {
  const calendar = cfg.exports?.checkin ?? '';
  expect(calendar, 'booking-config.staging.json needs exports.checkin').toBeTruthy();

  const request = async (who: string, start: string) => {
    const name = `${runTag} ${who}`;
    const end = addDays(start, 1);
    const ref = stableRef('SH-X', test.info().title, who);
    const req = { stayType: 'couple', checkIn: start, checkOut: end, start, end, nights: 1, adults: 2, name, phone: randomPhone(), email: '', notes: `${runTag} הערה לייצוא`, estimate: 950, ref };
    const ev = await owner.insertEvent(cfg.calendars.requests, {
      summary: `⏳ ${name} · אירוח זוגי בוטיק`,
      start: { date: start },
      end: { date: end },
      extendedProperties: { shared: { request: JSON.stringify(req), createdAt: new Date().toISOString(), status: 'pending' } },
    });
    return ev.iCalUID;
  };
  const [pendingNight, heldNight, bookedNight] = [base, addDays(base, 2), addDays(base, 4)];
  const taken = [pendingNight, heldNight, bookedNight];
  const between = [addDays(base, 1), addDays(base, 3)];

  const pending = await request('ייצוא ממתינה', pendingNight);
  const toApprove = await request('ייצוא מאושרת', bookedNight);
  expect(await api.decide('approve', toApprove)).toMatchObject({ ok: true, result: 'approved' });
  const hold = await api.console('block', { args: { kind: 'hold', start: heldNight, end: addDays(heldNight, 1), hours: 24, name: `${runTag} ייצוא שמירה` } });
  expect(hold).toMatchObject({ ok: true, result: 'held' });

  // Rebuilt again on each try: an export that failed is retried only by the 10-minute timer.
  const events = await waitFor('the three nights in the export calendar', async () => {
    await refreshMirrors(cfg);
    const list = await exportEvents(calendar, base);
    const nights = exportNights(list);
    return taken.every((n) => nights.includes(n)) ? list : undefined;
  }, 120_000, 5_000);
  const nights = exportNights(events);
  for (const n of between) expect(nights, 'a free night between two taken ones').not.toContain(n);
  // Nothing about the guests, in the calendar or in the link: the title is fixed, and no other text.
  for (const ev of events) {
    expect(ev.summary).toBe('Blocked');
    expect(ev.description).toBeUndefined();
    expect(ev.attendees).toBeUndefined();
    expect(ev.extendedProperties).toEqual({ private: { shorashimExport: '1' } });
  }
  // Google may serve the link minutes or hours late, so its nights are not checked, only what it can show.
  const ics = await icsText(calendar);
  expect(ics).toContain('BEGIN:VCALENDAR');
  expect(ics).not.toContain(runTag);
  expect(icsDetails(ics, calendar)).toEqual([]);
  expect((await api.console('overview')).bookings.some((b: any) => b.start === bookedNight)).toBe(true);

  expect(await api.decide('decline', pending)).toMatchObject({ ok: true, result: 'declined' });
  expect(await api.console('unblock', { id: hold.id })).toMatchObject({ ok: true });
  const booked = (await api.console('overview')).bookings.find((b: any) => b.start === bookedNight);
  expect(await api.console('cancelBooking', { id: booked.id, args: { requestId: `${runTag}-x1`.replace(/[^\w-]/g, ''), by: 'us', notify: false, reason: '' } })).toMatchObject({ ok: true });
  await waitFor('the released nights gone from the export calendar', async () => {
    await refreshMirrors(cfg);
    const left = exportNights(await exportEvents(calendar, base));
    return taken.every((n) => !left.includes(n));
  }, 120_000, 5_000);
});
