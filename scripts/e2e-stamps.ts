// Staging suite: wall-clock stamps of Playwright's own phases, for the timing summary
// (scripts/e2e-timings.mjs prints them with scripts/e2e.sh's stamps as one timeline). Measurement only.
//
// Appends "<epoch seconds>\t<label>" lines to the file named by E2E_STAMPS (scripts/e2e.sh sets it);
// without it the reporter does nothing. playwright.config.ts lists it twice, first and last among the
// reporters, so the two onEnd stamps bracket the list, HTML and JSON reporters' own end-of-run work.
import fs from 'node:fs';
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';

export function stamp(label: string, atMs = Date.now()): void {
  const file = process.env.E2E_STAMPS;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${(atMs / 1000).toFixed(3)}\t${label.replace(/[\t\n]/g, ' ')}\n`);
  } catch {
    // Measurement only: never fails the run.
  }
}

export default class StampsReporter implements Reporter {
  private readonly first: boolean;
  private began = false;
  private readonly projects = new Set<string>();
  private lastEnd = 0;
  private lastTitle = '';

  constructor(options: { role?: 'first' | 'last' } = {}) {
    this.first = options.role !== 'last';
    if (!this.first) return;
    // Playwright's run clock starts right after this, then the web server (its url check, then its command).
    stamp('playwright: reporters created (config loaded)');
    process.once('exit', (code) => stamp(`playwright: process exit (${code})`));
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(_config: FullConfig, suite: Suite): void {
    if (this.first) stamp(`playwright: onBegin (web server ready, ${suite.allTests().length} tests loaded)`);
  }

  onTestBegin(test: TestCase, _result: TestResult): void {
    if (!this.first) return;
    const project = test.parent.project()?.name ?? '';
    if (!this.began) {
      this.began = true;
      stamp(`playwright: first test begins [${project}] ${test.title.slice(0, 60)}`);
    }
    if (!this.projects.has(project)) {
      this.projects.add(project);
      if (this.projects.size > 1) stamp(`playwright: first ${project} test begins`);
    }
  }

  onTestEnd(test: TestCase, _result: TestResult): void {
    if (!this.first) return;
    this.lastEnd = Date.now();
    this.lastTitle = test.title.slice(0, 60);
  }

  async onEnd(result: FullResult): Promise<void> {
    if (!this.first) {
      stamp('playwright: onEnd done (list, HTML and JSON reporters finished)');
      return;
    }
    // Stamped now, at its own time: the summary sorts the stamps by time.
    if (this.lastEnd) stamp(`playwright: last test ends ${this.lastTitle}`, this.lastEnd);
    // Its duration is monotonic; this VM's monotonic clock can run slower than the wall clock (WSL), so
    // both are given and the summary reports the difference.
    const wallS = (Date.now() - result.startTime.getTime()) / 1000;
    stamp(`playwright: onEnd (${result.status}; run clock from ${result.startTime.toISOString()}: ${(result.duration / 1000).toFixed(1)} s monotonic, ${wallS.toFixed(1)} s wall)`);
  }

  async onExit(): Promise<void> {
    stamp(`playwright: onExit (${this.first ? 'first' : 'last'} reporter)`);
  }
}
