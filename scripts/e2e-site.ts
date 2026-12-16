// The staging suite's copy of the site (A5 of the speed plan): built from the working tree against the
// staging backend into .e2e-dist, and rebuilt only when its inputs changed.
//
//   npx tsx scripts/e2e-site.ts build   builds unless .e2e-build-hash matches the inputs and .e2e-dist exists
//   npx tsx scripts/e2e-site.ts hash    prints the inputs' hash
//
// The inputs: every tracked and untracked (not ignored) file of the site, that is the repo without
// tests/, apps-script/, docs/ and the runner's own files (EXCLUDED: they never change the page), plus the VITE_* values
// the build reads: the four computed here from the staging config and the fixture prices, and any other
// VITE_* in the environment. The hash is written only after a successful build. Playwright's webServer
// (playwright.config.ts) runs `build` before `vite preview`; scripts/e2e.sh runs it in the background
// while the backend deploys, so the webServer usually finds it done.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { snapshotCsvUrl, staging } from '../tests/e2e/lib/env';
import { ROOT } from '../tests/e2e/lib/runfiles';

export const OUT_DIR = '.e2e-dist';
const HASH_FILE = path.join(ROOT, '.e2e-build-hash');
// Never part of the page: the suite, the backend, the docs, the CI and the suite's own runner files.
const EXCLUDED = ['tests/', 'apps-script/', 'docs/', '.github/', 'scripts/e2e', 'playwright.config.ts', 'playwright.ci.config.ts', 'README.md', 'AGENTS.md'];

/** The test prices, as the site reads the published tab's one cell (tests/e2e/booking.spec.ts pins the web app to them). */
function testPricesCsv(): string {
  return `"${fs.readFileSync(path.join(ROOT, 'tests/e2e/fixtures/prices.json'), 'utf8').replace(/"/g, '""')}",""`;
}

/** The VITE_* values of the staging build: the four the suite sets, and any other in the environment. */
export function siteEnv(): Record<string, string> {
  const extra = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => k.startsWith('VITE_') && v !== undefined) as [string, string][]);
  return {
    ...extra,
    VITE_BOOKING_API_URL: staging.webAppUrl,
    VITE_AVAILABILITY_SNAPSHOT_URL: snapshotCsvUrl(staging),
    VITE_RECAPTCHA_SITE_KEY: staging.recaptchaSiteKey,
    VITE_PRICES_CSV_URL: `data:text/csv;charset=utf-8,${encodeURIComponent(testPricesCsv())}`,
  };
}

/** The site's input files, sorted (git's view: tracked, and untracked but not ignored). */
export function siteInputs(): string[] {
  const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(out.split('\0').filter((f) => f && !EXCLUDED.some((d) => f.startsWith(d))))].sort();
}

export function siteHash(): string {
  const h = crypto.createHash('sha256');
  for (const f of siteInputs()) {
    h.update(`${f}\0`);
    try {
      h.update(fs.readFileSync(path.join(ROOT, f)));
    } catch {
      h.update('(missing)');
    }
    h.update('\0');
  }
  const env = siteEnv();
  for (const k of Object.keys(env).sort()) h.update(`${k}=${env[k]}\0`);
  return h.digest('hex');
}

function build(): number {
  const hash = siteHash();
  const built = fs.existsSync(path.join(ROOT, OUT_DIR, 'index.html'));
  if (built && fs.existsSync(HASH_FILE) && fs.readFileSync(HASH_FILE, 'utf8').trim() === hash) {
    console.log(`[e2e-site] ${OUT_DIR} is up to date (${hash.slice(0, 12)}): no build`);
    return 0;
  }
  fs.rmSync(HASH_FILE, { force: true });
  const started = Date.now();
  const res = spawnSync('npm', ['run', 'build', '--', '--outDir', OUT_DIR, '--emptyOutDir'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...siteEnv() } });
  if (res.status !== 0) return res.status ?? 1;
  // Written only now: an interrupted or failed build is always redone.
  fs.writeFileSync(HASH_FILE, hash + '\n');
  console.log(`[e2e-site] built ${OUT_DIR} in ${Math.round((Date.now() - started) / 1000)} s (${hash.slice(0, 12)})`);
  return 0;
}

const command = process.argv[2];
if (command === 'build') process.exit(build());
else if (command === 'hash') console.log(siteHash());
else {
  console.error('usage: npx tsx scripts/e2e-site.ts build|hash');
  process.exit(2);
}
