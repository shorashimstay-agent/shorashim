#!/usr/bin/env node
// Summarises a staging run (scripts/e2e.sh writes it after every run, pass or fail):
// - the Playwright JSON report (default .e2e-timings/last.json): phases, files, tests and their steps,
//   with backend calls ("api …"), Google calls ("google …"), polls ("waitFor: …") and fixed waits
//   ("settle: …") as boxed steps (tests/e2e/lib/google.ts, backend.ts);
// - the run's records next to it (--dir, default the report's folder): records.jsonl (every backend
//   call with the staging answer's `_t`: lock wait and hold, replays, reCAPTCHA; every poll's count
//   and time), ring.jsonl (trigger runs' locks, mirror rebuilds and skips, reCAPTCHA scores, from the
//   testTimings hook), flush.jsonl (the background flusher), counts.json (drops, from teardown).
// Budget (phase 1): any test over 60 s and a total over 30 min are flagged; warnings, never a failure.
// Usage: node scripts/e2e-timings.mjs [report.json] [--dir=.e2e-timings] [--min=20] [--deploy=s] [--build=s] [--whole=s]
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : fallback;
};
const file = args.find((a) => !a.startsWith('--')) ?? '.e2e-timings/last.json';
const dir = opt('dir', path.dirname(file));
const minS = Number(opt('min', '20'));
const TEST_BUDGET_S = 60;
const TOTAL_BUDGET_MIN = 30;

const report = JSON.parse(fs.readFileSync(file, 'utf8'));
const jsonl = (name) => {
  try {
    return fs
      .readFileSync(path.join(dir, name), 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
};
const records = jsonl('records.jsonl');
const flushes = jsonl('flush.jsonl');
const ringSeen = new Set();
const ring = jsonl('ring.jsonl').filter((r) => {
  const key = `${r.t}:${r.seq}:${r.kind}:${r.where ?? r.why ?? ''}`;
  if (ringSeen.has(key)) return false;
  ringSeen.add(key);
  return true;
});
let counts = null;
try {
  counts = JSON.parse(fs.readFileSync(path.join(dir, 'counts.json'), 'utf8'));
} catch {
  counts = null;
}

const tests = [];
(function walk(suites, f) {
  for (const suite of suites ?? []) {
    const sf = suite.file ?? f;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        for (const r of t.results ?? []) {
          tests.push({ file: spec.file ?? sf, project: t.projectName ?? '', title: spec.title, status: r.status, ms: r.duration, start: Date.parse(r.startTime), steps: r.steps ?? [] });
        }
      }
    }
    walk(suite.suites, sf);
  }
})(report.suites);
tests.sort((a, b) => a.start - b.start);

const sec = (ms) => (ms / 1000).toFixed(1).padStart(7);
const s1 = (ms) => (ms / 1000).toFixed(1);
const kindOf = (title) => {
  if (title.startsWith('api ')) return title;
  if (title.startsWith('google ')) return title;
  if (title.startsWith('gviz ')) return 'gviz';
  if (title.startsWith('waitFor:')) return 'waitFor';
  if (title.startsWith('settle:')) return 'settle';
  return null;
};

/** Leaf kinds of one step tree. A waitFor's own polls count as "api" too; its wall time is "waitFor". */
function tally(steps, into = new Map()) {
  for (const st of steps) {
    const k = kindOf(st.title);
    if (k) {
      const v = into.get(k) ?? { n: 0, ms: 0 };
      v.n++;
      v.ms += st.duration;
      into.set(k, v);
    }
    tally(st.steps ?? [], into);
  }
  return into;
}
const sumOf = (m, pred) => [...m].filter(([k]) => pred(k)).reduce((a, [, v]) => ({ n: a.n + v.n, ms: a.ms + v.ms }), { n: 0, ms: 0 });
const warnings = [];

// ---- The run and its phases
const total = report.stats?.duration ?? 0;
const inTests = tests.reduce((n, t) => n + t.ms, 0);
const before = tests.length ? tests[0].start - Date.parse(report.stats.startTime) : 0;
console.log(`run (Playwright) ${s1(total)} s = before the first test (web server, browser) ${s1(before)} s + in tests ${s1(inTests)} s + hooks ${s1(total - before - inTests)} s`);
const whole = Number(opt('whole', '')) * 1000;
const deploy = opt('deploy', '');
const build = opt('build', '');
if (whole) console.log(`whole e2e.sh run ${s1(whole)} s; staging deploy ${deploy || '?'} s; site build, beside the deploy, ${build || '?'} s`);
const byProject = new Map();
for (const t of tests) byProject.set(t.project, (byProject.get(t.project) ?? 0) + t.ms);
console.log('\nper phase (project)');
for (const [p, ms] of byProject) console.log(`${sec(ms)} s  ${p || '(none)'}`);
if ((whole || total) > TOTAL_BUDGET_MIN * 60_000) warnings.push(`the run took ${s1(whole || total)} s, over the ${TOTAL_BUDGET_MIN}-minute budget`);

// ---- Files
const byFile = new Map();
for (const t of tests) byFile.set(t.file, (byFile.get(t.file) ?? 0) + t.ms);
console.log('\nper file');
for (const [f, ms] of [...byFile].sort((a, b) => b[1] - a[1])) console.log(`${sec(ms)} s  ${f}`);

// ---- Tests
const overall = new Map();
const failed = tests.filter((t) => t.status !== 'passed' && t.status !== 'skipped');
console.log(`\ntests: ${tests.length} (${failed.length} not passed). Over ${minS} s: total | api (n, s) | google (n, s) | waitFor (n, s) | settle s`);
for (const t of [...tests].sort((a, b) => b.ms - a.ms)) {
  const m = tally(t.steps);
  for (const [k, v] of m) {
    const o = overall.get(k) ?? { n: 0, ms: 0 };
    o.n += v.n;
    o.ms += v.ms;
    overall.set(k, o);
  }
  if (t.ms > TEST_BUDGET_S * 1000) warnings.push(`${t.title.slice(0, 60)}: ${s1(t.ms)} s, over ${TEST_BUDGET_S} s`);
  if (t.ms < minS * 1000) continue;
  const api = sumOf(m, (k) => k.startsWith('api '));
  const g = sumOf(m, (k) => k.startsWith('google '));
  const w = m.get('waitFor') ?? { n: 0, ms: 0 };
  const z = m.get('settle') ?? { n: 0, ms: 0 };
  console.log(`${sec(t.ms)} s ${t.status === 'passed' ? ' ' : '✘'}${t.ms > TEST_BUDGET_S * 1000 ? '!' : ' '} ${t.title.slice(0, 70)}`);
  console.log(`          api ${api.n} / ${s1(api.ms)} s | google ${g.n} / ${s1(g.ms)} s | waitFor ${w.n} / ${s1(w.ms)} s | settle ${s1(z.ms)} s`);
  for (const st of t.steps) if (st.duration >= 2000 && !kindOf(st.title)) console.log(`          ${sec(st.duration)} s  ${st.title.slice(0, 80)}`);
}

// ---- The slowest steps of all, scenario steps and waits alike
const allSteps = [];
for (const t of tests) {
  (function collect(steps) {
    for (const st of steps) {
      if (!st.title.startsWith('api ') && !st.title.startsWith('google ') && !st.title.startsWith('gviz ')) allSteps.push({ test: t.title, title: st.title, ms: st.duration });
      collect(st.steps ?? []);
    }
  })(t.steps);
}
console.log('\nslowest steps (scenario steps, waits, settles)');
for (const st of allSteps.sort((a, b) => b.ms - a.ms).slice(0, 20)) console.log(`${sec(st.ms)} s  ${st.title.slice(0, 70)}  [${st.test.slice(0, 30)}]`);

console.log('\nwhere the test time went, all tests (api inside a waitFor counts in both)');
for (const [k, v] of [...overall].sort((a, b) => b[1].ms - a[1].ms).slice(0, 25)) {
  console.log(`${sec(v.ms)} s  ${String(v.n).padStart(4)} × ${s1(v.ms / v.n)} s  ${k}`);
}

// ---- Polls
const polls = records.filter((r) => r.kind === 'poll');
if (polls.length) {
  const n = polls.reduce((a, p) => a + p.polls, 0);
  console.log(`\nwaits: ${polls.length}, ${n} polls in all; ${polls.filter((p) => p.polls === 1).length} done on the first poll; ${polls.filter((p) => !p.ok).length} timed out. The longest:`);
  for (const p of [...polls].sort((a, b) => b.ms - a.ms).slice(0, 15)) console.log(`${sec(p.ms)} s  ${String(p.polls).padStart(3)} polls ${p.ok ? ' ' : '✘'} ${String(p.what).slice(0, 60)}  [${String(p.test ?? '').slice(0, 30)}]`);
}

// ---- Backend calls, with the staging answers' lock figures (replays left out of the lock figures)
// Calls made outside a test are the background flusher's (scripts/e2e-flush.ts): counted apart.
const calls = records.filter((r) => r.kind === 'api' && r.test);
const outside = records.filter((r) => r.kind === 'api' && !r.test);
if (outside.length) console.log(`\nbackend calls outside the tests (the flusher): ${outside.length}, ${s1(outside.reduce((a, c) => a + c.ms, 0))} s`);
if (calls.length) {
  const by = new Map();
  const sites = new Map();
  let held = 0;
  let replays = 0;
  for (const c of calls) {
    const v = by.get(c.name) ?? { n: 0, ms: 0, server: 0, timed: 0, wait: 0, waitMax: 0, held: 0, heldMax: 0, replays: 0, retried: 0 };
    v.n++;
    v.ms += c.ms;
    if ((c.attempts ?? 1) > 1) v.retried++;
    if (c.t) {
      v.server += c.t.ms ?? 0;
      if (c.t.replayed) {
        v.replays++;
        replays++;
      } else {
        v.timed++;
        v.wait += c.t.lockWaitMs ?? 0;
        v.waitMax = Math.max(v.waitMax, c.t.lockWaitMs ?? 0);
        v.held += c.t.lockHeldMs ?? 0;
        v.heldMax = Math.max(v.heldMax, c.t.lockHeldMs ?? 0);
        held += c.t.lockHeldMs ?? 0;
        for (const [site, s] of Object.entries(c.t.sites ?? {})) {
          const o = sites.get(site) ?? { n: 0, w: 0, h: 0 };
          o.n += s.n;
          o.w += s.w;
          o.h += s.h;
          sites.set(site, o);
        }
      }
    }
    by.set(c.name, v);
  }
  const callMs = calls.reduce((a, c) => a + c.ms, 0);
  console.log(`\nbackend calls: ${calls.length}, ${s1(callMs)} s in all; ${replays} replayed answers. Script lock held by web calls: ${s1(held)} s (the floor no number of workers removes)`);
  console.log('    n   total s   avg s  server s | lock wait avg/max s | lock held avg/max s | replays retried  action');
  for (const [name, v] of [...by].sort((a, b) => b[1].ms - a[1].ms)) {
    const avg = (x) => (v.timed ? s1(x / v.timed) : '-');
    console.log(
      `${String(v.n).padStart(5)} ${sec(v.ms)} ${sec(v.ms / v.n)} ${sec(v.server)} | ${avg(v.wait).padStart(6)} / ${s1(v.waitMax).padStart(5)} | ${avg(v.held).padStart(6)} / ${s1(v.heldMax).padStart(5)} | ${String(v.replays).padStart(4)} ${String(v.retried).padStart(7)}  ${name}`
    );
  }
  if (sites.size) {
    console.log('  script lock by site (web calls): n | wait s | held s');
    for (const [site, o] of [...sites].sort((a, b) => b[1].h - a[1].h)) console.log(`  ${String(o.n).padStart(5)} | ${sec(o.w)} | ${sec(o.h)}  ${site}`);
  }
  // Why call() retried: what the rejected attempts got back (an HTML error page, a server_error…).
  const why = new Map();
  for (const c of calls) for (const r of c.rejected ?? []) why.set(`${c.name}: ${r.slice(0, 100)}`, (why.get(`${c.name}: ${r.slice(0, 100)}`) ?? 0) + 1);
  if (why.size) {
    console.log('  retried attempts, by what came back:');
    for (const [k, n] of [...why].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${String(n).padStart(5)} × ${k}`);
  }
  const untimed = calls.filter((c) => !c.t).length;
  if (untimed) console.log(`  ${untimed} call(s) without _t (an older backend, or not a JSON object)`);
}

// ---- reCAPTCHA scores (staging accepts any; the figures say how Google rates the suite's browser)
const scores = [...calls.filter((c) => c.t && typeof c.t.recaptchaScore === 'number').map((c) => c.t.recaptchaScore)];
if (scores.length) {
  console.log(`\nreCAPTCHA scores (${scores.length}): min ${Math.min(...scores)}, avg ${(scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2)}, max ${Math.max(...scores)}`);
}

// ---- Trigger runs and mirror rebuilds (the timings ring)
if (ring.length) {
  const locks = new Map();
  const rebuilds = new Map();
  let skipped = 0;
  for (const r of ring) {
    if (r.kind === 'lock') {
      const o = locks.get(r.where) ?? { n: 0, w: 0, h: 0, failed: 0 };
      o.n++;
      o.w += r.waitMs ?? 0;
      o.h += r.heldMs ?? 0;
      if (r.failed) o.failed++;
      locks.set(r.where, o);
    } else if (r.kind === 'rebuild') {
      const o = rebuilds.get(r.why) ?? { n: 0, ms: 0, failed: 0 };
      o.n++;
      o.ms += r.ms ?? 0;
      if (!r.ok) o.failed++;
      rebuilds.set(r.why, o);
    } else if (r.kind === 'mirror.skipped') skipped++;
  }
  console.log(`\ntimings ring (approximate: ${ring.length} record(s) kept): mirror.skipped ${skipped}`);
  for (const [why, o] of rebuilds) console.log(`  rebuild "${why}": ${o.n}, avg ${s1(o.ms / o.n)} s${o.failed ? `, ${o.failed} not ok` : ''}`);
  for (const [where, o] of [...locks].sort((a, b) => b[1].h - a[1].h)) console.log(`  trigger lock ${where}: ${o.n}, wait ${s1(o.w)} s, held ${s1(o.h)} s${o.failed ? `, ${o.failed} not taken` : ''}`);
}

// ---- Buffers
if (counts || flushes.length) {
  console.log('\nbuffers');
  if (counts) {
    const c = counts.counts ?? {};
    console.log(`  since ${counts.since ?? '?'}: history.dropped ${c['history.dropped'] ?? 0}, log.dropped ${c['log.dropped'] ?? 0} (L2 drops some on purpose), mirror.skipped ${c['mirror.skipped'] ?? 0}; history pending at the end ${counts.historyPending ?? '?'}`);
    if ((c['history.dropped'] ?? 0) > 0) warnings.push(`history.dropped ${c['history.dropped']}: history rows were lost`);
  }
  if (flushes.length) {
    const errors = flushes.filter((f) => f.error).length;
    const paused = flushes.filter((f) => f.paused).length;
    const maxBuffered = Math.max(0, ...flushes.map((f) => f.before?.buffered ?? 0));
    console.log(`  flusher: ${flushes.length} tick(s), ${paused} paused (eventlog.spec.ts), ${errors} error(s); event log buffered at most ${maxBuffered} before a flush`);
  }
}

console.log(warnings.length ? `\nBUDGET WARNINGS (phase 1: not failures)\n  ${warnings.join('\n  ')}` : '\nwithin budget');
