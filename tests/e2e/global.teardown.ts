// Runs once after the staging suite (the "teardown" project, playwright.config.ts), whatever passed or
// failed: puts the staging switches back and removes this run's data, by its tag and by the refs and
// event ids it recorded (.e2e-keys). It never fails the run: whatever it cannot do is logged as
// LEFT OVER, and the next run's setup sweeps it. It also saves the readings the timing summary uses.
import fs from 'node:fs';
import { test as teardown } from '@playwright/test';
import { cancellationRows, cleanup, paymentRows, webApp } from './lib/backend';
import { runId, runTag, staging as cfg } from './lib/env';
import { deleteLogEvents, logEvents, logEventsSince } from './lib/firestore';
import { FLUSH_PAUSE_FILE, readKeys, removeKeys, writeTimingFile } from './lib/runfiles';

const api = webApp(cfg);

teardown('put the staging switches back and remove this run', async () => {
  // Every step runs, and none fails the run.
  const left: string[] = [];
  const step = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      left.push(`LEFT OVER: ${what} (${String(err).slice(0, 200)})`);
    }
  };
  fs.rmSync(FLUSH_PAUSE_FILE, { force: true });
  await step('unpin the prices', () => api.setPrices(null));
  await step('repair the event log', () => api.eventLog('repair'));
  await step('reset the console lock', () => api.resetConsoleLock());
  await step('delete the fill events', async () => deleteLogEvents(cfg, await logEvents(cfg, 'type', 'test.fill', 500)));

  // Readings for the summary (scripts/e2e-timings.mjs): the trigger runs' ring, the event log's and
  // history's state, and the drop counts since the run started (Firestore's log.counts plus what is
  // still pending).
  await step('read the timings ring', async () => {
    const ring = await api.timings();
    if (ring.ok !== false) writeTimingFile('ring.jsonl', ring.records.map((r: unknown) => JSON.stringify(r)).join('\n') + '\n', true);
  });
  await step('read the drop counts', async () => {
    await api.history('flush');
    const flushed = await api.eventLog('flush');
    const since = process.env.E2E_RUN_STARTED;
    const counts: Record<string, number> = {};
    if (since) {
      for (const e of await logEventsSince(cfg, since, 2000)) {
        if (e.fields.type !== 'log.counts') continue;
        for (const [k, v] of Object.entries((e.fields.counts ?? {}) as Record<string, number>)) counts[k] = (counts[k] ?? 0) + Number(v || 0);
      }
    }
    const status = flushed.status ?? {};
    for (const source of [status.noise ?? {}, status.pendingCounts ?? {}]) {
      for (const [k, v] of Object.entries(source as Record<string, number>)) counts[k] = (counts[k] ?? 0) + Number(v || 0);
    }
    const history = await api.history('status');
    writeTimingFile('counts.json', JSON.stringify({ since: since ?? null, counts, historyPending: history.pending ?? null, eventLog: status }, null, 2));
  });

  const keys = readKeys(runId);
  let log: string[] = [];
  await step('remove this run\'s events and rows', async () => {
    log = await cleanup(cfg, runTag, keys);
  });
  // Rows still carrying one of the run's keys after the prunes: logged, never asserted.
  await step('check for rows left over', async () => {
    const want = new Set(keys);
    const [payments, cancellations] = await Promise.all([paymentRows(cfg), cancellationRows(cfg)]);
    const stale = [...payments.filter((r) => want.has(r.ref) || want.has(r.eventId)), ...cancellations.filter((r) => want.has(r.ref) || want.has(r.id) || r.name.includes(runTag))];
    if (stale.length) left.push(`LEFT OVER: ${stale.length} ledger or cancellation row(s) still match this run's keys`);
  });
  left.push(...log.filter((l) => l.startsWith('LEFT OVER')));
  console.log(`[teardown] ${runTag}: ${log.length} item(s) removed or checked`);
  if (left.length) console.warn(`[teardown] not cleaned (the next run's setup sweeps them):\n  ${left.join('\n  ')}`);
  else removeKeys(runId);
});
