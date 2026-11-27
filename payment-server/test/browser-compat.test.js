// Old-browser guard for everything the browser runs: the storefront, the
// admin panel, the bundled Supabase client and the inline scripts in the
// HTML pages. Shop visitors come in through Instagram's in-app browser,
// which uses the phone's own WebView, so the oldest iPhones (iOS 14–15)
// matter. Each pattern below is a runtime API or regex feature that an old
// WebView lacks; one call is enough to stop a page (Object.hasOwn on
// iOS < 15.4 left product pages on «در حال بارگذاری محصولات…» forever).
// Plain Node on purpose — no package to install, so it runs on the VPS.
// The syntax-level scan (esbuild, targets safari14 + chrome80) is a manual
// script: payment-server/scripts/compat-scan.mjs, see PROJECT_CONTEXT.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ROOT = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');

const SCRIPTS = ['app.js', 'data.js', 'supabase-config.js', 'admin/admin.js', 'vendor/supabase.js', 'vendor/591.supabase.js'];
const PAGES = ['index.html', 'admin/index.html'];

/** [pattern, what it is, the oldest Safari/iOS and Chrome that have it, the replacement]. */
const BANNED = [
  [/\bObject\.hasOwn\s*\(/, 'Object.hasOwn', 'Safari 15.4 / Chrome 93', 'Object.prototype.hasOwnProperty.call(o, k)'],
  [/\.at\(/, 'Array/String .at()', 'Safari 15.4 / Chrome 92', 'a[a.length - 1] or a[i]'],
  [/\bstructuredClone\b/, 'structuredClone', 'Safari 15.4 / Chrome 98', 'JSON.parse(JSON.stringify(x)) for plain data'],
  [/\.replaceAll\(/, 'String .replaceAll()', 'Safari 13.1 / Chrome 85', '.replace(/x/g, …)'],
  [/\.findLast(?:Index)?\(/, 'Array .findLast() / .findLastIndex()', 'Safari 15.4 / Chrome 97', 'a loop from the end'],
  [/\.to(?:Sorted|Reversed|Spliced)\(/, 'Array .toSorted() / .toReversed() / .toSpliced()', 'Safari 16 / Chrome 110', '[...a].sort() etc.'],
  [/\(\?<[=!]/, 'regex lookbehind (?<= / (?<!', 'Safari 16.4 / Chrome 62 — a literal one is a SyntaxError for the whole file on older Safari', 'a capture group'],
];

/** The JS of each inline <script> (no src) in an HTML page. */
const inlineScripts = (html) => [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

const sources = () => [
  ...SCRIPTS.map((f) => [f, read(f)]),
  ...PAGES.flatMap((f) => inlineScripts(read(f)).map((js, i) => [`${f} (inline script ${i + 1})`, js])),
];

test('every pattern catches what it is meant to catch', () => {
  const samples = [
    'Object.hasOwn(o, k)', 'list.at(-1)', 'structuredClone(x)', "s.replaceAll('a', 'b')",
    'a.findLast(f)', 'a.findLastIndex(f)', 'a.toSorted()', 'a.toReversed()', 'a.toSpliced(0, 1)',
    '/(?<=x)y/', "new RegExp('(?<!x)y')",
  ];
  for (const s of samples) assert.ok(BANNED.some(([re]) => re.test(s)), s);
  for (const s of ['Object.prototype.hasOwnProperty.call(o, k)', 's.replace(/a/g, "b")', 'a.find(f)', 'a.slice().sort()', '/(?:x)y/', '/(?<name>x)/'])
    assert.ok(!BANNED.some(([re]) => re.test(s)), s);
});

test('the browser files were found (index.html has its inline fallback script)', () => {
  const names = sources().map(([n]) => n);
  for (const f of SCRIPTS) assert.ok(names.includes(f), f);
  assert.ok(names.includes('index.html (inline script 1)'), names.join(', '));
});

test('no browser file uses an API or regex feature old iOS / Android WebViews lack', () => {
  const hits = [];
  for (const [name, src] of sources()) {
    src.split('\n').forEach((line, i) => {
      for (const [re, what, since, instead] of BANNED) {
        if (re.test(line)) hits.push(`${name}:${i + 1}: ${what} (needs ${since}) — use ${instead}`);
      }
    });
  }
  assert.deepEqual(hits, []);
});
