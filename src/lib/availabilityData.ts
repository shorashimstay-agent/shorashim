// The public availability as the page reads it: the snapshot's row or the web app's JSON, turned into
// taken nights, busy time and occupied time (shared/rules.js, "Spans and footprints"). Pure: no
// network and no build settings, so the CI tests read it directly.
import { addDays, nightsSpan, parseSpans } from '../../shared/rules.js';

/** Local 'YYYY-MM-DDTHH:mm' times, end exclusive. */
export interface Span {
  start: string;
  end: string;
}

export interface Availability {
  /** First date covered (today in Israel). */
  from: string;
  /** Exclusive end of the covered window. */
  to: string;
  /** Nights a couple stay cannot take. */
  blocked: Set<string>;
  /** The time no new guest may be in (guests and closed zones), sorted. */
  busy: Span[];
  /** The time guests are in: a new stay's closed zones may overlap anything else. */
  occupied: Span[];
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const SNAPSHOT_MAX_AGE_MS = 30 * 60 * 1000;

/** Busy time from taken nights alone, for an answer from a backend that sends no spans. */
export const spansOfNights = (nights: Iterable<string>): Span[] => [...nights].sort().map((n) => nightsSpan(n, addDays(n, 1)));

/** An answer's busy spans; from a backend that sends none, the taken nights as couple stays. */
export function busyOf(spans: unknown, blocked: Set<string>): Span[] {
  if (Array.isArray(spans)) return spans.filter((sp) => sp && typeof sp.start === 'string' && typeof sp.end === 'string');
  if (typeof spans === 'string' && spans) return parseSpans(spans);
  return spansOfNights(blocked);
}

/**
 * An answer's occupied spans. From a backend or snapshot that sends none (or an empty column), the
 * busy time stands in: more cautious, never less (a closed zone then can't meet another one).
 */
export function occupiedOf(spans: unknown, busy: Span[]): Span[] {
  if (Array.isArray(spans)) return spans.filter((sp) => sp && typeof sp.start === 'string' && typeof sp.end === 'string');
  if (typeof spans === 'string' && spans) return parseSpans(spans);
  return busy;
}

/**
 * The snapshot's data row: from, to, generatedAt, the comma-separated blocked nights, the busy spans
 * and the occupied spans (A–F). Throws when it is unreadable or older than SNAPSHOT_MAX_AGE_MS.
 */
export function availabilityFromRow(row: string[], now: number): Availability {
  const [from, to, generatedAt, blockedText = '', busyText, occupiedText] = row;
  if (!DATE_RE.test(from ?? '') || !DATE_RE.test(to ?? '')) throw new Error('snapshot unreadable');
  if (!(now - Date.parse(generatedAt) < SNAPSHOT_MAX_AGE_MS)) throw new Error('snapshot stale');
  const blocked = new Set(blockedText.split(',').filter((d) => DATE_RE.test(d)));
  // A snapshot written before the spans has no busy column; its nights stand in for them. One written
  // before the footprints has no occupied column (or an empty one); its busy time stands in.
  const busy = busyOf(busyText === undefined ? undefined : busyText, blocked);
  return { from, to, blocked, busy, occupied: occupiedOf(occupiedText || undefined, busy) };
}

/** The web app's availability JSON (?action=availability, or a check's window). */
export function availabilityFromJson(data: { from: string; to: string; blocked: string[]; busy?: unknown; occupied?: unknown }): Availability {
  const blocked = new Set<string>(data.blocked);
  const busy = busyOf(data.busy, blocked);
  return { from: data.from, to: data.to, blocked, busy, occupied: occupiedOf(data.occupied, busy) };
}
