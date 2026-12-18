// The ground-truth registry (shared/gt-map.js) against the code and against committed exports of the
// owner's guest-facing Docs (shared/fixtures/gt/*.export.md, Google's text/markdown export, public
// facts only). Editing the registry without the code, or the code without the registry, fails here.
// The fixtures are refreshed in the pull request that changes a fact's values.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as rules from './rules.js';
import {
  GT_CONST_ROOTS, GT_MAP, GT_MAP_VERSION, gtCompareFact, gtCompareHours, gtFactTokens, gtHash, gtInlineText, gtMapData, gtMapJson,
  gtMismatchKey, gtParseExport, gtRenderConst, gtResolveConst, gtRoots, gtValidMap,
} from './gt-map.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const FIXTURES = path.join(here, 'fixtures/gt');
const GUEST_FIXTURES = ['cancellation-policy', 'hours-and-packages', 'house-rules-and-property', 'prices-and-booking'];
const exportOf = (name) => fs.readFileSync(path.join(FIXTURES, `${name}.export.md`), 'utf8');
const parsed = GUEST_FIXTURES.map((name) => ({ name, ...gtParseExport(exportOf(name)) }));
const folderFacts = parsed.flatMap((p) => p.facts);
const roots = gtRoots(rules);
const ASK = 'business text: ask the owner before changing it';
const source = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('token grammar: times, percentages, dates, ranges, signs and currency', () => {
  assert.deepEqual(gtFactTokens('מ־15:00 עד 8:00'), ['15:00', '08:00']);
  assert.deepEqual(gtFactTokens('25% ו־50 %'), ['25%', '50%']);
  assert.deepEqual(gtFactTokens('לפי החלטת 17.12.2026'), ['17.12.2026']);
  assert.deepEqual(gtFactTokens('16–17.12.2026'), ['16', '17.12.2026'], 'the date rule comes before the en-dash split');
  assert.deepEqual(gtFactTokens('08:00–16:00'), ['08:00', '16:00']);
  assert.deepEqual(gtFactTokens('בין 15 ל־29 ימים, בין 8 ל-14'), ['15', '29', '8', '14'], 'a maqaf or hyphen is a separator');
  assert.deepEqual(gtFactTokens('-1 ו־\\-1'), ['1', '1'], 'never a sign, escaped or not');
  assert.deepEqual(gtFactTokens('100 ₪ או ₪100'), ['100', '100']);
  assert.deepEqual(gtFactTokens('051-500-6613'), ['051', '500', '6613']);
  assert.deepEqual(gtFactTokens('חדר \\#2, 1\\. אחד'), ['2', '1'], 'export escapes are removed first');
  assert.deepEqual(gtFactTokens('שלושה מבוגרים'), [], 'numbers in words are not tokens');
});

test('inline formatting is removed in the bot order: a link keeps its text, not its address', () => {
  assert.equal(gtInlineText('**15:00**'), '15:00');
  assert.deepEqual(gtFactTokens(gtInlineText('**15:00** ו־*11:00*')), ['15:00', '11:00']);
  assert.equal(gtInlineText('ראו [התקנון](https://shorashimstay.com/terms/2026/12) כאן'), 'ראו התקנון כאן');
  assert.deepEqual(gtFactTokens(gtInlineText('[הסעיף](https://example.com/a/30/25) שלנו')), [], 'a numeric link address gives no token');
  assert.equal(gtInlineText('a\\*b, snake\\_case, x \\| y, \\[ס\\], \\`ק\\`'), 'a*b, snake_case, x | y, [ס], `ק`', 'an escaped mark is text');
  assert.equal(gtInlineText('`קוד 30`'), 'קוד 30');
  assert.equal(gtInlineText('~~קו חוצה~~ ו־&amp;'), 'קו חוצה ו־&');
  assert.equal(gtInlineText('[shorashimstay@gmail.com](mailto:shorashimstay@gmail.com)'), 'shorashimstay@gmail.com');
});

test('the parser on the real exports: escapes, RTL marks, soft line breaks and the hours table', () => {
  const chars = gtParseExport(exportOf('char-test'));
  assert.deepEqual(chars.facts.map((f) => [f.id, f.label]), [['G-TST-01', 'בדיקה'], ['G-TST-02', 'עיצוב']]);
  assert.equal(chars.facts[0].text, 'חדר #2, מחיר > 500, ~80 מטר, 3 < 4, כניסה -> יציאה, 50% הנחה, a*b, snake_case, x | y, [סוגריים], `קוד`, \\ לוכסן, "מרכאות", ש״ח, 10-12, 1. אחד');
  assert.equal(chars.facts[1].text, 'שורה ראשונה שורה שנייה, מודגש, נטוי, קו תחתון, קו חוצה, קישור לאתר שורשים', 'a soft break joins with one space');
  const rtl = gtParseExport('\u200f### G-HRS-01 \\| שעות\n\n\u200fהכניסה מ־15:00,\u200e והיציאה עד 11:00.  \nשורה שנייה\n');
  assert.deepEqual(rtl.facts.map((f) => [f.id, f.label, f.text]), [['G-HRS-01', 'שעות', 'הכניסה מ־15:00, והיציאה עד 11:00. שורה שנייה']]);
  const hours = parsed.find((p) => p.name === 'hours-and-packages').tables;
  assert.deepEqual(hours.map((t) => t.name), ['package-hours']);
  assert.deepEqual(hours[0].header, ['package', 'arrive_day', 'arrive', 'leave_day', 'leave']);
  assert.deepEqual(hours[0].rows.find((r) => r[0] === 'bride_night_day'), ['bride_night_day', '-1', '15:00', '0', '16:00']);
  assert.equal(hours[0].rows.length, 8);
  // A change of wording changes the hash; the same text with other whitespace or marks does not.
  const a = gtParseExport('### G-X-01 \\| x\n\nטקסט  אחד\n').facts;
  assert.equal(gtParseExport('### G-XX-01 \\| x\n\nטקסט אחד\n').facts[0].hash, gtParseExport('### G-XX-01 \\| x\n\n\u200fטקסט   אחד\n').facts[0].hash);
  assert.notEqual(gtParseExport('### G-XX-01 \\| x\n\nטקסט אחד\n').facts[0].hash, gtParseExport('### G-XX-01 \\| x\n\nטקסט שני\n').facts[0].hash);
  assert.deepEqual(a, [], 'an ID that is not G-XX(XX)-NN is not a fact');
});

test('every fact in the folder is registered, and every registered fact is in the folder', () => {
  const inFolder = folderFacts.map((f) => f.id).sort();
  assert.equal(new Set(inFolder).size, inFolder.length, 'no ID twice');
  assert.deepEqual(Object.keys(GT_MAP.facts).sort(), inFolder);
});

test('every fact’s numbers in the folder equal its registered values', () => {
  for (const fact of folderFacts) {
    assert.deepEqual(gtCompareFact(fact.id, fact.text, GT_MAP, null), [], `${fact.id} (${fact.label}): the folder says ${gtFactTokens(fact.text).join(' ') || 'no numbers'}`);
  }
});

test('the package-hours table equals STAY_HOURS under the normalisation', () => {
  const table = parsed.flatMap((p) => p.tables).find((t) => t.name === 'package-hours');
  assert.deepEqual(gtCompareHours(table, rules.STAY_HOURS), []);
  // The normalisation, pinned: couple's `nights` is outDay 1; a changed row is named by its field.
  const changed = { ...table, rows: table.rows.map((r) => (r[0] === 'bride_day' ? ['bride_day', '0', '8:00', '0', '17:00'] : r)) };
  assert.deepEqual(gtCompareHours(changed, rules.STAY_HOURS), [{ unit: 'package-hours', kind: 'hours', consumer: 'STAY_HOURS.bride_day.out', expected: '17:00', actual: '16:00' }]);
  const nights = { ...table, rows: table.rows.map((r) => (r[0] === 'couple' ? ['couple', '0', '15:00', '2', '11:00'] : r)) };
  assert.deepEqual(gtCompareHours(nights, rules.STAY_HOURS).map((m) => m.consumer), ['STAY_HOURS.couple.outDay']);
  const missing = { ...table, rows: table.rows.filter((r) => r[0] !== 'bride_friday') };
  assert.deepEqual(gtCompareHours(missing, rules.STAY_HOURS).map((m) => [m.consumer, m.expected]), [['STAY_HOURS.bride_friday', 'חסר']]);
  assert.deepEqual(gtCompareHours({ ...table, header: ['package', 'arrive'] }, rules.STAY_HOURS).map((m) => m.consumer), ['STAY_HOURS']);
});

test('every GT_CONST_ROOTS name is an `export var` of rules.js (a global on the backend)', () => {
  const text = source('shared/rules.js');
  for (const root of GT_CONST_ROOTS) assert.match(text, new RegExp(`^export var ${root} =`, 'm'), root);
});

test('every const is under GT_CONST_ROOTS, resolves, renders as its token, and the token is a value', () => {
  for (const [id, fact] of Object.entries(GT_MAP.facts)) {
    for (const c of fact.consts ?? []) {
      const root = c.path.split('.')[0];
      assert.ok(GT_CONST_ROOTS.includes(root), `${id}: ${root} is not in GT_CONST_ROOTS`);
      assert.ok(root in rules, `${id}: rules.js has no ${root}`);
      const got = gtResolveConst(c.path, roots);
      assert.ok(got.ok, `${id}: ${c.path} does not resolve`);
      assert.equal(gtRenderConst(c, got.value), c.token, `${id}: ${c.path}${c.plus ? ` ${c.plus > 0 ? '+' : ''}${c.plus}` : ''} is ${got.value}`);
      assert.ok(fact.values.includes(c.token), `${id}: the token ${c.token} is not one of its values`);
    }
    assert.ok(!(fact.textOnly && fact.consts), `${id}: a textOnly fact carries no consts`);
  }
  assert.deepEqual(gtResolveConst('STAY_HOURS.couple.nope', roots), { ok: false });
  assert.deepEqual(gtResolveConst('STAY_HOURS.couple', roots), { ok: false }, 'an object is not a value');
  assert.deepEqual(gtResolveConst('CONFIG.hmacSecret', roots), { ok: false }, 'only the listed roots');
  assert.equal(gtRenderConst({ token: '25%' }, 25), '25%');
  assert.equal(gtRenderConst({ token: '08:00' }, '8:00'), '08:00');
  assert.equal(gtRenderConst({ token: '29', plus: -1 }, 30), '29');
});

test('every phrase is in its file and every forbidden phrase is not (designer-editable files too)', () => {
  const problems = [];
  for (const [id, fact] of Object.entries(GT_MAP.facts)) {
    for (const { file, phrases } of fact.texts ?? []) {
      const text = source(file);
      for (const phrase of phrases) if (!text.includes(phrase)) problems.push(`${id}: ${file} no longer says "${phrase}" (${ASK})`);
    }
    for (const { file, phrases } of fact.forbidden ?? []) {
      const text = source(file);
      for (const phrase of phrases) if (text.includes(phrase)) problems.push(`${id}: ${file} says "${phrase}", which the folder does not allow (${ASK})`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every number in a phrase is one of the fact’s values', () => {
  for (const [id, fact] of Object.entries(GT_MAP.facts)) {
    for (const { file, phrases } of fact.texts ?? []) {
      for (const phrase of phrases) {
        for (const token of gtFactTokens(phrase)) assert.ok(fact.values.includes(token), `${id}: "${phrase}" in ${file} says ${token}, not one of ${fact.values.join(' ')} (${ASK})`);
      }
    }
  }
});

test('every value is backed by a const or a phrase, unless the fact is textOnly or botOnly', () => {
  for (const [id, fact] of Object.entries(GT_MAP.facts)) {
    if (fact.textOnly || fact.botOnly) continue;
    const backed = new Set([...(fact.consts ?? []).map((c) => c.token), ...(fact.texts ?? []).flatMap((t) => t.phrases.flatMap(gtFactTokens))]);
    for (const token of fact.values) assert.ok(backed.has(token), `${id}: ${token} is backed by no const or phrase`);
  }
});

test('the bot-only and text-only facts, listed', () => {
  const ids = (flag) => Object.keys(GT_MAP.facts).filter((id) => GT_MAP.facts[id][flag]);
  assert.deepEqual(ids('botOnly'), ['G-HSE-09', 'G-HSE-11']);
  assert.deepEqual(ids('textOnly'), ['G-HSE-01']);
  for (const id of ids('botOnly')) assert.ok(!GT_MAP.facts[id].texts && !GT_MAP.facts[id].consts, `${id}: bot-only, so nothing in the repo`);
});

test('the parking fact: the one private space stays, only the misleading claims are refused', () => {
  const parking = GT_MAP.facts['G-PRK-01'];
  assert.ok(source('src/components/StaySection.tsx').includes('חניה פרטית צמודה'));
  assert.ok(!parking.forbidden.some((f) => f.phrases.includes('חניה פרטית צמודה')));
});

test('/gt-map.json is the serialiser’s output, and the version is the hash of the data', () => {
  assert.equal(fs.readFileSync(path.join(ROOT, 'public/gt-map.json'), 'utf8'), gtMapJson(), 'run `npm run gt-map`');
  assert.equal(GT_MAP_VERSION, gtHash(JSON.stringify({ roots: GT_CONST_ROOTS, facts: GT_MAP.facts, tables: GT_MAP.tables })));
  assert.equal(gtMapData().version, GT_MAP_VERSION);
  assert.ok(gtValidMap(JSON.parse(gtMapJson())));
  assert.ok(!gtValidMap({ ...gtMapData(), version: 'x' }));
  assert.ok(!gtValidMap({ ...gtMapData(), facts: { 'G-HRS-01': { values: ['15:00'], consts: [{ path: 'globalThis.x', token: '1' }] } } }));
  assert.ok(!gtValidMap({ ...gtMapData(), facts: { nope: { values: [] } } }));
  assert.ok(!gtValidMap(null));
  // Public values only: no e-mail address, Drive ID or local path in what the site publishes.
  assert.doesNotMatch(gtMapJson(), /@|\/home\/|drive\.google|[A-Za-z0-9_-]{28,}/);
});

test('a difference has a stable key', () => {
  const m = { unit: 'package-hours', consumer: 'STAY_HOURS.bride_day.out', expected: '17:00', actual: '16:00' };
  assert.equal(gtMismatchKey(m), gtMismatchKey({ ...m, kind: 'hours' }));
  assert.notEqual(gtMismatchKey(m), gtMismatchKey({ ...m, actual: '15:30' }));
  assert.match(gtMismatchKey(m), /^[0-9a-f]{8}$/);
  // A fact's numbers: keyed by the fact, so editing its consumers list does not reopen it.
  const values = gtCompareFact('G-HRS-09', 'עד 6', GT_MAP, null)[0];
  const renamed = gtCompareFact('G-HRS-09', 'עד 6', { facts: { 'G-HRS-09': { ...GT_MAP.facts['G-HRS-09'], consumers: ['site'] } } }, null)[0];
  assert.notEqual(values.consumer, renamed.consumer);
  assert.equal(gtMismatchKey(values), gtMismatchKey(renamed));
  // An unregistered fact and a missing const are differences of their own.
  assert.equal(gtCompareFact('G-NEW-01', 'x', GT_MAP, roots)[0].kind, 'unregistered');
  const broken = { facts: { 'G-HRS-09': { values: ['5'], consts: [{ path: 'MAX_DAY_PARTICIPANTS', token: '5' }] } } };
  assert.equal(gtCompareFact('G-HRS-09', 'עד 5', broken, {})[0].kind, 'const_missing');
  assert.deepEqual(gtCompareFact('G-HRS-09', 'עד 6', broken, roots).map((d) => [d.kind, d.expected, d.actual]), [['values', '6', '5']]);
});
