// The ground-truth folder's daily check (apps-script/src/GtCheck.js) against the staging backend and a
// fixture folder of the staging account: gtFolderId and gtGuestFolderId in the staging booking config
// point at a copy of the folder whose guest-facing Docs this file rewrites from the committed exports
// (shared/fixtures/gt/). Scenario IDs match tests/e2e/PLAN.md §4 (T). No booking, no nights.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { gtMismatchKey } from '../../shared/gt-map.js';
import { mailboxNow, owner, waitFor, webApp } from './lib/backend';
import { staging as cfg } from './lib/env';

const api = webApp(cfg);
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../shared/fixtures/gt');
const GUEST_DOCS = ['cancellation-policy', 'hours-and-packages', 'house-rules-and-property', 'prices-and-booking'] as const;
// The one deliberate difference: bride_day leaves at 17:00 in the hours table; the fact's text is unchanged.
const BRIDE_DAY_ROW = '| bride\\_day | 0 | 08:00 | 0 | 16:00 |';
const LATE_BRIDE_DAY_ROW = '| bride\\_day | 0 | 08:00 | 0 | 17:00 |';
const EXPECTED = Object.freeze({ unit: 'package-hours', consumer: 'STAY_HOURS.bride_day.out', expected: '17:00', actual: '16:00' });
const SUBJECT = 'מקור אמת:';
// Each run waits at most this long for the lease (a daily run holds it at most 5 minutes); T1 makes
// two runs and waits a minute for the email, so its timeout covers all of it.
const RUN_WAIT_MS = 6 * 60_000;
const T1_TIMEOUT_MS = 2 * RUN_WAIT_MS + 3 * 60_000;
test.describe.configure({ timeout: T1_TIMEOUT_MS });

/** Runs the check now, retrying while another run (the daily trigger) holds the lease. */
async function runCheck(reset: boolean) {
  return waitFor(`the ground-truth check${reset ? ' (reset)' : ''}`, async () => {
    const answer = await api.gtCheck(reset);
    return answer.busy ? null : answer;
  }, RUN_WAIT_MS, 15_000);
}

test.beforeAll(async () => {
  expect(cfg.gtFolderId && cfg.gtGuestFolderId, 'booking-config.staging.json needs gtFolderId and gtGuestFolderId (a fixture folder of the staging account)').toBeTruthy();
  // The fixture folder's guest-facing Docs, rewritten from the committed exports, then one unit altered.
  const docs = await owner.folderDocs(String(cfg.gtGuestFolderId));
  for (const name of GUEST_DOCS) {
    let markdown = fs.readFileSync(path.join(FIXTURES, `${name}.export.md`), 'utf8');
    if (name === 'hours-and-packages') {
      expect(markdown).toContain(BRIDE_DAY_ROW);
      markdown = markdown.replace(BRIDE_DAY_ROW, LATE_BRIDE_DAY_ROW);
    }
    await owner.writeDocMarkdown(String(cfg.gtGuestFolderId), name, markdown, docs.find((d) => d.name === name)?.id);
  }
});

test('T1: one difference in the folder gives one email naming it, a second run none, and the console lists it', async () => {
  const key = gtMismatchKey(EXPECTED);
  // The recorded emails already there (earlier runs) by their sequence number: this run's are the others.
  const earlier = new Set((await mailboxNow(cfg, SUBJECT)).map((m) => m.seq));
  const ours = (m: { subject: string; seq: number }) => m.subject.startsWith(SUBJECT) && !earlier.has(m.seq);

  const first = await runCheck(true);
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true, baseline: true, mailed: true });
  expect(first.open.map((o: { key: string }) => o.key)).toContain(key);
  const [mail] = await waitFor('the baseline email', async () => {
    const found = await mailboxNow(cfg, SUBJECT, ours);
    return found.length ? found : null;
  }, 60_000, 3_000);
  expect(mail.subject).toMatch(/^מקור אמת: בדיקה ראשונה, \d+ פערים$/);
  expect(mail.text).toContain('package-hours · STAY_HOURS.bride_day.out · 17:00 → 16:00');

  const second = await runCheck(false);
  expect(second).toMatchObject({ ok: true, baseline: false, mailed: false });
  expect(second.newKeys).toEqual([]);
  expect(second.open.map((o: { key: string }) => o.key)).toContain(key);
  expect(await mailboxNow(cfg, SUBJECT, ours)).toHaveLength(1);

  const overview = await api.console('overview');
  const shown = overview.health.gtCheck;
  expect(shown).toMatchObject({ configured: true, ok: true });
  expect(shown.open.map((o: { key: string }) => o.key)).toContain(key);
});
