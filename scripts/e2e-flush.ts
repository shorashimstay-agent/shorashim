// The staging suite's background flusher (scripts/e2e.sh starts it after the deploy and stops it on
// exit). Every 60 seconds it sends the staging history and event-log buffers on, so a run's ~25 minutes
// of requests never fill them (a full buffer drops rows), and saves what it saw for the timing summary:
// the buffers' state and drop counters (.e2e-timings/flush.jsonl) and the timings ring, the trigger
// runs' lock times, mirror rebuilds and reCAPTCHA scores (.e2e-timings/ring.jsonl).
// It leaves the buffers alone while eventlog.spec.ts runs (FLUSH_PAUSE_FILE), which breaks and fills
// the event log on purpose. Usage: npx tsx scripts/e2e-flush.ts [seconds]
import fs from 'node:fs';
import { webApp } from '../tests/e2e/lib/backend';
import { staging } from '../tests/e2e/lib/env';
import { FLUSH_PAUSE_FILE, writeTimingFile } from '../tests/e2e/lib/runfiles';
import { stamp } from './e2e-stamps';

const api = webApp(staging);
const everyMs = Number(process.argv[2] || 60) * 1000;

async function tick(): Promise<void> {
  const at = new Date().toISOString();
  try {
    const ring = await api.timings();
    if (ring.ok !== false && ring.records.length) writeTimingFile('ring.jsonl', ring.records.map((r: unknown) => JSON.stringify(r)).join('\n') + '\n', true);
    if (fs.existsSync(FLUSH_PAUSE_FILE)) {
      writeTimingFile('flush.jsonl', JSON.stringify({ at, paused: true }) + '\n', true);
      return;
    }
    // The state before the flush: drops counted since the last one are still in the counters.
    const before = await api.eventLog('status');
    // eventlog.spec.ts may have started while the status was read: leave the buffers alone then. A
    // race remains (it may start during the flush itself, a second or two); accepted: L2's checks allow
    // a timer flush at any moment too, as the staging timer flushes every 10 minutes anyway.
    if (fs.existsSync(FLUSH_PAUSE_FILE)) {
      writeTimingFile('flush.jsonl', JSON.stringify({ at, paused: true }) + '\n', true);
      return;
    }
    const history = await api.history('flush');
    const log = await api.eventLog('flush');
    writeTimingFile('flush.jsonl', JSON.stringify({ at, history, before: before.status, flush: log.flush }) + '\n', true);
  } catch (err) {
    writeTimingFile('flush.jsonl', JSON.stringify({ at, error: String(err).slice(0, 300) }) + '\n', true);
  }
}

// The stamps (scripts/e2e-stamps.ts) say when it was ready and when it was told to stop, and whether a
// tick was running then.
let ticking = false;
const stop = (signal: string) => {
  stamp(`flusher: ${signal}${ticking ? ' during a tick' : ''}, exits`);
  process.exit(0);
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
stamp('flusher: loaded, first tick in ' + everyMs / 1000 + ' s');
for (;;) {
  await new Promise((r) => setTimeout(r, everyMs));
  ticking = true;
  await tick();
  ticking = false;
}
