// Runs once before the staging suite (the "setup" project, playwright.config.ts), so the files can run
// without cleaning up between themselves: it sweeps every earlier run's leftovers and resets the
// staging switches a crashed run may have left set. Never run for test:smoke or test:a11y (--no-deps).
import { expect, test as setup } from '@playwright/test';
import { cleanup, owner, webApp } from './lib/backend';
import { RUN_PREFIX, runId, staging as cfg } from './lib/env';
import { otherRunsWithKeys, readKeys, removeKeys } from './lib/runfiles';

const api = webApp(cfg);

setup('sweep earlier runs and reset the staging switches', async () => {
  expect(cfg.testHooks, 'the suite must only run against a staging config').toBe(true);
  expect(await owner.whoami()).toBe(cfg.ownerEmail);
  // A pin left by a run that stopped before booking.spec.ts's afterAll (booking.spec.ts pins again).
  await api.setPrices(null);
  // A broken event log, a console lockout, rows waiting in the history buffer.
  await Promise.all([api.eventLog('repair'), api.resetConsoleLock(), api.history('flush')]);
  // Every E2E- event of earlier runs, and the rows of runs that never tore down (their keys files).
  const earlier = otherRunsWithKeys(runId);
  const keys = earlier.flatMap(readKeys);
  const log = await cleanup(cfg, RUN_PREFIX, keys);
  for (const id of earlier) removeKeys(id);
  if (log.length) console.log(`[setup] removed leftovers of earlier runs (${earlier.length} keys file(s)):\n  ${log.join('\n  ')}`);
});
