import { defineConfig } from '@playwright/test';
// Importing env.ts sets E2E_RUN_ID and E2E_RUN_DATE once, here, so every worker shares them.
import './tests/e2e/lib/env';
import { consentState } from './tests/e2e/lib/consent';

// Two targets (tests/e2e/PLAN.md):
// - staging: the working tree, built against the staging backend and served on localhost;
// - smoke: read-only checks of the live site and production backend.
const smoke = process.env.E2E_TARGET === 'smoke';
const PORT = 4173;

// Playwright's bundled Chromium 153 never runs requestAnimationFrame or IntersectionObserver under
// this WSL setup (checked 2026-09-27), so the site never loads reCAPTCHA. Chrome 147 works. Use
// E2E_CHROME (set in .env) when given, else the bundled browser.
// The test site reads the suite's test prices instead of a prices sheet, and the staging backend:
// scripts/e2e-site.ts builds it (only when its inputs changed) with those VITE_* values.
const executablePath = process.env.E2E_CHROME || undefined;

/** A shell step that appends a timing stamp to $E2E_STAMPS when set (scripts/e2e-stamps.ts's format), else does nothing. */
const shellStamp = (label: string) => `{ [ -z "$E2E_STAMPS" ] || printf '%s\\t%s\\n' "$(date +%s.%N)" '${label}' >> "$E2E_STAMPS"; }`;

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  retries: 0,
  timeout: 10 * 60_000,
  expect: { timeout: 30_000 },
  // The JSON report keeps every test's steps, which scripts/e2e-timings.mjs summarises (scripts/e2e.sh).
  // scripts/e2e-stamps.ts, first and last, stamps the run's phases when scripts/e2e.sh sets E2E_STAMPS.
  reporter: smoke
    ? [['list'], ['html', { open: 'never' }]]
    : [
        ['./scripts/e2e-stamps.ts', { role: 'first' }],
        ['list'],
        ['html', { open: 'never' }],
        ['json', { outputFile: '.e2e-timings/last.json' }],
        ['./scripts/e2e-stamps.ts', { role: 'last' }],
      ],
  use: {
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { executablePath },
  },
  projects: [
    // Once per run, around the staging files: setup sweeps earlier runs and resets the staging switches,
    // teardown removes this run's data (tests/e2e/global.setup.ts, global.teardown.ts). `--project=staging`
    // runs both, also with a filter (-g); test:a11y skips them with --no-deps.
    { name: 'setup', testMatch: 'global.setup.ts', teardown: 'teardown' },
    { name: 'teardown', testMatch: 'global.teardown.ts' },
    {
      name: 'staging',
      testMatch: ['a11y.spec.ts', 'booking.spec.ts', 'console.spec.ts', 'eventlog.spec.ts', 'agreement.spec.ts', 'export.spec.ts', 'gtcheck.spec.ts'],
      dependencies: ['setup'],
      // A saved "decline" keeps the cookie banner away (tests/e2e/lib/consent.ts).
      use: { baseURL: `http://localhost:${PORT}`, storageState: consentState([`http://localhost:${PORT}`]) },
    },
    {
      name: 'smoke',
      testMatch: 'smoke.spec.ts',
      // Smoke never accepts the banner, so it never sends events to Meta.
      use: { baseURL: 'https://shorashimstay.com', storageState: consentState(['https://shorashimstay.com', 'https://www.shorashimstay.com']) },
    },
  ],
  webServer: smoke
    ? undefined
    : {
        // Builds only when the site's inputs changed (scripts/e2e-site.ts), then serves the build. The
        // stamps (only with E2E_STAMPS, from scripts/e2e.sh) time the two steps for the summary.
        command: `${shellStamp('webServer: command starts')} && npx tsx scripts/e2e-site.ts build && ${shellStamp('webServer: vite preview starts')} && npx vite preview --outDir .e2e-dist --port ${PORT} --strictPort`,
        // Ready when Vite prints its address, not by polling a url: under WSL's mirrored networking a
        // connection to 127.0.0.1 on a port nobody listens on is dropped, not refused, so Playwright's
        // check that the port is free (made before it starts the command) hung ~2.5 min until the
        // kernel gave up. --strictPort still fails the start when the port is taken.
        wait: { stdout: new RegExp(`Local:\\s+http://localhost:${PORT}/`) },
        reuseExistingServer: false,
        timeout: 5 * 60_000,
      },
});
