// Rules the staging suite's specs keep (docs: tests/e2e/lib/windows.js, tests/e2e/lib/google.ts), checked
// on the source with TypeScript's parser, in `npm test` (so in CI too):
// 1. No fixed sleeps: no waitForTimeout or setTimeout in a spec, called or aliased, except inside code
//    that runs in the page (page.evaluate and the like) or on a line marked `e2e-lint: allow-sleep <why>`
//    (on that line or the one before). Waits poll with waitFor; a needed fixed wait is lib's settle(), named in the report.
// 2. No module-level randomness or mutable state: no `let`/`var` at module scope, no object or array
//    literal held there unless `as const` or frozen, no Map or Set, and no Math.random, Date.now,
//    new Date() or israelToday() while the module loads (the dates come from the run date). Every worker of a run, and a worker
//    restarted after a failure, must compute the same dates and refs.
// 3. The date table: every pair of files' windows is at least one night apart for every base (and the
//    check catches a table that is not), and each file takes its base from its own window.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { baseOffset, checkWindows, stableHash, WINDOWS } from '../e2e/lib/windows.js';

const E2E = path.join(path.dirname(fileURLToPath(import.meta.url)), '../e2e');
const SPECS = fs.readdirSync(E2E).filter((f) => /\.(spec|setup|teardown)\.ts$/.test(f)).sort();
const IN_PAGE = new Set(['evaluate', 'evaluateAll', 'evaluateHandle', 'waitForFunction', 'addInitScript', '$eval', '$$eval']);
const ALLOW = 'e2e-lint: allow-sleep';

const parse = (name, text) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;

/** True when `node` sits in a function handed to page.evaluate (or another call that runs in the page). */
function inPage(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && IN_PAGE.has(p.expression.name.text)) return true;
  }
  return false;
}

/** The fixed waits of one source: `file:line: what` for each that is not allowed. */
export function sleepFindings(name, text) {
  const sf = parse(name, text);
  const lines = text.split('\n');
  const out = [];
  // Every mention, not only calls: `const wait = setTimeout`, `{ setTimeout: t } = globalThis`,
  // `page['waitForTimeout']` and `globalThis.setTimeout` are the same sleep.
  (function visit(node) {
    const what = ts.isIdentifier(node) ? node.text : ts.isStringLiteral(node) ? node.text : '';
    if (what === 'setTimeout' || what === 'waitForTimeout') {
      const line = lineOf(sf, node);
      const allowed = lines[line].includes(ALLOW) || (line > 0 && lines[line - 1].includes(ALLOW));
      if (!allowed && !inPage(node)) out.push(`${name}:${line + 1}: ${what}`);
    }
    ts.forEachChild(node, visit);
  })(sf);
  return out;
}

/** Module-level state and randomness of one source: `file:line: what`. */
export function moduleStateFindings(name, text) {
  const sf = parse(name, text);
  const out = [];
  const at = (node, what) => out.push(`${name}:${lineOf(sf, node) + 1}: ${what}`);
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) {
      const flags = st.declarationList.flags;
      if (!(flags & ts.NodeFlags.Const)) at(st, 'let/var at module scope');
      for (const d of st.declarationList.declarations) {
        const init = d.initializer;
        // A table is fine when it cannot change: `as const`, or Object.freeze(…).
        const frozen = init && ((ts.isAsExpression(init) && init.type.getText(sf) === 'const') || (ts.isCallExpression(init) && init.expression.getText(sf) === 'Object.freeze'));
        if (init && !frozen && (ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init))) at(d, `a mutable ${ts.isArrayLiteralExpression(init) ? 'array' : 'object'} at module scope (make it \`as const\`)`);
        if (init && ts.isNewExpression(init) && ts.isIdentifier(init.expression) && /^(Map|Set|WeakMap|Array)$/.test(init.expression.text)) at(d, `a ${init.expression.text} held at module scope`);
      }
    }
    // Calls made while the module loads, outside any function.
    (function visit(node) {
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const obj = node.expression.expression.getText(sf);
        const fn = node.expression.name.text;
        if ((obj === 'Math' && fn === 'random') || (obj === 'Date' && fn === 'now') || (obj === 'crypto' && /^random/.test(fn))) at(node, `${obj}.${fn}() while the module loads`);
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'israelToday') at(node, 'israelToday() while the module loads (use the run date)');
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Date') at(node, 'new Date() while the module loads');
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) at(node, 'a counter while the module loads');
      ts.forEachChild(node, visit);
    })(st);
  }
  return out;
}

test('the lint catches what it should, and lets page code and marked waits through', () => {
  const sample = [
    "import { test } from '@playwright/test';",
    'let seq = 0;',
    'const seen = [];',
    "const PATHS = ['/terms/', '/privacy/'] as const;",
    'const cache = new Map();',
    'const base = 245 + Math.floor(Math.random() * 36);',
    'const stamp = Date.now();',
    'const ok = () => Math.random();',
    "test('x', async ({ page }) => {",
    '  await new Promise((r) => setTimeout(r, 30_000));',
    '  await page.waitForTimeout(500);',
    '  await page.evaluate(async () => { await new Promise((r) => setTimeout(r, 60)); });',
    `  // ${ALLOW} proving a negative`,
    '  await page.waitForTimeout(3000);',
    `  await page.waitForTimeout(100); // ${ALLOW} why`,
    '  seq++;',
    '});',
    'const wait = setTimeout;',
    "const later = globalThis['setTimeout'];",
    "const TABLE = { a: 1 };",
    "const FROZEN = Object.freeze({ a: 1 });",
    'const base = addDays(israelToday(), 245);',
    'const now = new Date();',
  ].join('\n');
  assert.deepEqual(sleepFindings('x.spec.ts', sample), ['x.spec.ts:10: setTimeout', 'x.spec.ts:11: waitForTimeout', 'x.spec.ts:18: setTimeout', 'x.spec.ts:19: setTimeout']);
  assert.deepEqual(moduleStateFindings('x.spec.ts', sample), [
    'x.spec.ts:2: let/var at module scope',
    'x.spec.ts:3: a mutable array at module scope (make it `as const`)',
    'x.spec.ts:5: a Map held at module scope',
    'x.spec.ts:6: Math.random() while the module loads',
    'x.spec.ts:7: Date.now() while the module loads',
    'x.spec.ts:20: a mutable object at module scope (make it `as const`)',
    'x.spec.ts:22: israelToday() while the module loads (use the run date)',
    'x.spec.ts:23: new Date() while the module loads',
  ]);
});

test('no fixed sleeps in the specs, outside page code and marked waits', () => {
  assert.ok(SPECS.includes('booking.spec.ts') && SPECS.includes('global.setup.ts'), SPECS.join(', '));
  const found = SPECS.flatMap((f) => sleepFindings(f, fs.readFileSync(path.join(E2E, f), 'utf8')));
  assert.deepEqual(found, [], 'wait with waitFor, or settle() in tests/e2e/lib with a reason');
});

test('no module-level randomness, counters or mutable state in the specs', () => {
  const found = SPECS.flatMap((f) => moduleStateFindings(f, fs.readFileSync(path.join(E2E, f), 'utf8')));
  assert.deepEqual(found, []);
});

test('the date table: every pair of windows a night apart for every base, inside the booking window', () => {
  const list = checkWindows();
  assert.deepEqual(list.map((w) => w.file), ['agreement.spec.ts', 'eventlog.spec.ts', 'export.spec.ts', 'console.spec.ts', 'booking.spec.ts']);
  // The check itself refuses windows that meet, or that run past the booking window.
  assert.throws(() => checkWindows({ ...WINDOWS, 'console.spec.ts': { offset: [150, 191], span: [-40, 54] } }), /console\.spec\.ts.*booking\.spec\.ts.*not 1 night/);
  assert.throws(() => checkWindows({ ...WINDOWS, 'eventlog.spec.ts': { offset: [60, 99], span: [0, 11] } }), /not 1 night/);
  assert.throws(() => checkWindows({ ...WINDOWS, 'booking.spec.ts': { offset: [245, 281], span: [0, 85] } }), /past the 365-day/);
  // Every base each file can get stays in its own range, and the same run id always gives the same one.
  for (const [file, w] of Object.entries(WINDOWS)) {
    for (const id of ['ABC123', 'ZZZZZZ', '000001', 'K9X2QW']) {
      const b = baseOffset(file, id);
      assert.ok(b >= w.offset[0] && b <= w.offset[1], `${file} ${id}: ${b}`);
      assert.equal(baseOffset(file, id), b);
    }
  }
  assert.equal(stableHash('x'), stableHash('x'));
  assert.notEqual(stableHash('a'), stableHash('b'));
});

test('each spec file that writes nights takes its base from its own window', () => {
  for (const file of Object.keys(WINDOWS)) {
    const text = fs.readFileSync(path.join(E2E, file), 'utf8');
    const bases = [...text.matchAll(/const base = fileBase\('([^']+)'\)/g)].map((m) => m[1]);
    assert.deepEqual(bases, [file], `${file}: const base = fileBase('${file}')`);
  }
});
