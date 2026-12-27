// Each spec file's dates and fixture refs, the same for every worker of a run (tests/e2e/lib/windows.js
// holds the table and its rules). No randomness and no counters at module scope: a worker restarted
// after a failure computes the same dates, and the tests it has not run yet keep their own nights.
import { addDays } from './backend';
import { runDate, runId } from './env';
import { baseOffset, checkWindows, stableHash } from './windows.js';

// At spec load: a table whose windows meet fails every file at once, before anything is written.
checkWindows();

/** The first night of `file`'s window for this run (windows.js). */
export function fileBase(file: 'agreement.spec.ts' | 'eventlog.spec.ts' | 'export.spec.ts' | 'console.spec.ts' | 'booking.spec.ts'): string {
  return addDays(runDate, baseOffset(file, runId));
}

/**
 * A booking number for a fixture made outside the backend: `prefix` and an uppercase base-36 hash of
 * the test's title, `who` and the run id, so it is unique per test and per run without a counter, and
 * has the shape of the old numbers (/^SH-[A-Z0-9]+$/).
 */
export function stableRef(prefix: string, title: string, who: string): string {
  return `${prefix}${stableHash(`${title}|${who}|${runId}`).toString(36).toUpperCase()}`;
}
