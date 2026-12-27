// The outgoing channel calendars (apps-script/src/ChannelExport.js): what they hold, read through the
// Calendar API as their owner, and the public iCal link the outside site reads, which can lag behind.
import { addDays, owner } from './backend';
import type { GoogleAccount, CalendarEvent } from './google';

/** The export calendar's events that end after `from` (YYYY-MM-DD). */
export function exportEvents(calendarId: string, from: string, account: GoogleAccount = owner): Promise<CalendarEvent[]> {
  return account.events(calendarId, { timeMin: `${from}T12:00:00Z` });
}

/** The nights those events block, sorted. */
export function exportNights(events: CalendarEvent[]): string[] {
  const nights = new Set<string>();
  for (const ev of events) {
    if (!ev.start?.date || !ev.end?.date) throw new Error('an export event that is not all-day');
    for (let d = ev.start.date; d < ev.end.date; d = addDays(d, 1)) nights.add(d);
  }
  return [...nights].sort();
}

/** The link the outside site gets, opened as it does: with no login. */
export async function icsText(calendarId: string): Promise<string> {
  const res = await fetch(`https://calendar.google.com/calendar/ical/${encodeURIComponent(calendarId)}/public/basic.ics`);
  if (!res.ok) throw new Error(`the export link answered ${res.status}`);
  return res.text();
}
