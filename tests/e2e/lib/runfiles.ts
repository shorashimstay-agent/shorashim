// Files a staging run leaves next to the repo, all under git-ignored folders (.gitignore) and outside
// the site build's hash (scripts/e2e-site.ts):
// - .e2e-timings/: the JSON report, the per-call and per-poll records (records.jsonl), the flusher's
//   and teardown's readings, and the summary (scripts/e2e-timings.mjs);
// - .e2e-keys/<runId>.jsonl: every ref and event id the run created, for teardown's prunes (and the
//   next run's setup, when a run never tore down).
// Nothing here reads a config or calls Google, so any script can import it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const TIMINGS_DIR = path.join(ROOT, '.e2e-timings');
export const KEYS_DIR = path.join(ROOT, '.e2e-keys');
/** While it exists the background flusher (scripts/e2e-flush.ts) leaves the buffers alone: eventlog.spec breaks and fills them. */
export const FLUSH_PAUSE_FILE = path.join(TIMINGS_DIR, 'flush.pause');

/** Appends one record to .e2e-timings/records.jsonl when the run keeps timings (scripts/e2e.sh sets E2E_TIMINGS=1). */
export function recordTiming(record: Record<string, unknown>): void {
  if (process.env.E2E_TIMINGS !== '1') return;
  try {
    fs.mkdirSync(TIMINGS_DIR, { recursive: true });
    fs.appendFileSync(path.join(TIMINGS_DIR, 'records.jsonl'), JSON.stringify({ at: Date.now(), ...record }) + '\n');
  } catch {
    // Timing is never worth failing a test over.
  }
}

/** Writes one of the run's readings (the flusher's, teardown's) as .e2e-timings/<name>. */
export function writeTimingFile(name: string, text: string, append = false): void {
  fs.mkdirSync(TIMINGS_DIR, { recursive: true });
  (append ? fs.appendFileSync : fs.writeFileSync)(path.join(TIMINGS_DIR, name), text);
}

const keysFile = (runId: string) => path.join(KEYS_DIR, `${runId.replace(/[^\w-]/g, '')}.jsonl`);

/** Records refs and event ids this run created (staging only: the caller checks the config). */
export function recordKeys(runId: string, keys: (string | undefined | null)[]): void {
  const list = keys.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 1024);
  if (!list.length) return;
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  fs.appendFileSync(keysFile(runId), list.map((k) => JSON.stringify(k)).join('\n') + '\n');
}

/** The keys a run recorded (none if it recorded nothing). */
export function readKeys(runId: string): string[] {
  try {
    return [...new Set(fs.readFileSync(keysFile(runId), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string))];
  } catch {
    return [];
  }
}

/** Runs that left a keys file (never tore down), other than `exceptRunId`. */
export function otherRunsWithKeys(exceptRunId: string): string[] {
  try {
    return fs
      .readdirSync(KEYS_DIR)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => f.slice(0, -'.jsonl'.length))
      .filter((id) => id !== exceptRunId);
  } catch {
    return [];
  }
}

export function removeKeys(runId: string): void {
  fs.rmSync(keysFile(runId), { force: true });
}
