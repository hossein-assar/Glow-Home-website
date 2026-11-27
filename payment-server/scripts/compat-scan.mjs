// Manual syntax scan of everything the browser runs, for old WebViews
// (Instagram's in-app browser on old iPhones, old Android WebViews).
// Run by hand from the repo root — NOT part of `npm test`, because it needs
// esbuild, and the VPS runs `npm test` without `npm install`:
//
//   node payment-server/scripts/compat-scan.mjs
//
// esbuild rewrites ("lowers") syntax a target lacks instead of failing, so a
// clean build proves nothing. This compares each file's esnext output with
// its output for each target: any difference is syntax the target can't run
// (for a regex literal, e.g. lookbehind, esbuild switches to new RegExp —
// also a difference). Optional chaining is marked supported: Chrome has run
// it since 80, esbuild only lists 91 because of an old V8 edge-case bug.
// Runtime APIs (Object.hasOwn, .at(), …) are not syntax — those are checked
// in npm test by test/browser-compat.test.js.
// Exit code 0 = clean, 1 = something to fix (printed as a diff).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ESBUILD = 'esbuild@0.25.12'; // fetched by npx on first use
const TARGETS = ['safari14', 'chrome80'];
const FILES = ['app.js', 'data.js', 'supabase-config.js', 'admin/admin.js', 'vendor/supabase.js', 'vendor/591.supabase.js'];
const PAGES = ['index.html', 'admin/index.html'];

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');

function lower(code, target) {
  return execFileSync(
    'npx',
    ['--yes', ESBUILD, '--loader=js', `--target=${target}`, '--supported:optional-chain=true', '--log-level=error'],
    { input: code, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
}

const sources = [
  ...FILES.map((f) => [f, read(f)]),
  ...PAGES.flatMap((f) =>
    [...read(f).matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m, i) => [`${f} (inline script ${i + 1})`, m[1]])
  ),
];

let bad = 0;
for (const [name, code] of sources) {
  const base = lower(code, 'esnext').split('\n');
  for (const target of TARGETS) {
    const out = lower(code, target).split('\n');
    const diff = [];
    for (let i = 0; i < Math.max(base.length, out.length) && diff.length < 20; i++) {
      if (base[i] !== out[i]) diff.push(`  line ${i + 1}\n    esnext:  ${String(base[i]).slice(0, 160)}\n    ${target}: ${String(out[i]).slice(0, 160)}`);
    }
    if (diff.length) {
      bad++;
      console.log(`✖ ${name} — ${target} needs rewriting (first differences, esbuild output lines):\n${diff.join('\n')}`);
    } else {
      console.log(`✔ ${name} — ${target}`);
    }
  }
}
process.exit(bad ? 1 : 0);
