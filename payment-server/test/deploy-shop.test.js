// The storefront on the VPS (deploy/, deploy/RUNBOOK.md): the committed
// nginx files must do what Vercel does today, serve nothing but the shop,
// and the publish script must copy exactly the whitelisted files. nginx is
// not installed where the tests run, so this parses the config and applies
// nginx's location-selection rules itself; `sudo nginx -t` on the VPS
// (RUNBOOK step 6) is the syntax check. Plain Node + git + bash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const vercel = JSON.parse(read('vercel.json'));

/* ---- A small nginx config parser ----------------------------------------- */

function parse(src) {
  const tokens = [];
  const re = /#[^\n]*|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([{};])|([^\s{};"'#]+)/g;
  for (const m of src.matchAll(re)) {
    if (m[0].startsWith('#')) continue;
    tokens.push(m[3] ? { p: m[3] } : { w: m[1] ?? m[2] ?? m[4] });
  }
  let i = 0;
  const block = () => {
    const out = { directives: [], locations: [] };
    while (i < tokens.length) {
      if (tokens[i].p === '}') { i++; return out; }
      const words = [];
      while (tokens[i] && !tokens[i].p) words.push(tokens[i++].w);
      const end = tokens[i++];
      if (end.p === '{') {
        const body = block();
        if (words[0] === 'location') {
          const [mod, path] = words.length === 3 ? [words[1], words[2]] : ['', words[1]];
          out.locations.push({ mod, path, ...body });
        } else {
          out.directives.push({ name: words[0], args: words.slice(1), ...body });
        }
      } else {
        out.directives.push({ name: words[0], args: words.slice(1) });
      }
    }
    return out;
  };
  return block();
}

const locConf = parse(read('deploy/nginx/glow-shop-locations.conf'));
const httpConf = parse(read('deploy/nginx/glow-shop-http.conf'));
const relayConf = parse(read('deploy/nginx/glow-shop-relay.conf'));
const all = (b, name) => b.directives.filter((d) => d.name === name);
const one = (b, name) => {
  const ds = all(b, name);
  assert.equal(ds.length, 1, `${name} once in ${b.path || 'block'}`);
  return ds[0].args;
};

/** nginx's choice of location for a URI (exact, then longest prefix — kept
 * if ^~ — else the first matching regex, else that prefix), then the same
 * again among the chosen location's nested locations. */
function pick(locs, uri) {
  const exact = locs.find((l) => l.mod === '=' && l.path === uri);
  if (exact) return exact;
  const prefixes = locs.filter((l) => (l.mod === '' || l.mod === '^~') && uri.startsWith(l.path));
  const longest = prefixes.sort((a, b) => b.path.length - a.path.length)[0] || null;
  let chosen = longest;
  if (!longest || longest.mod !== '^~') {
    const rx = locs.find((l) => (l.mod === '~' || l.mod === '~*') && new RegExp(l.path, l.mod === '~*' ? 'i' : '').test(uri));
    if (rx) chosen = rx;
  }
  if (chosen && chosen.locations.length) {
    const nested = pick(chosen.locations, uri);
    if (nested) return nested;
  }
  return chosen;
}
const route = (uri) => {
  const l = pick(locConf.locations, uri);
  assert.ok(l, 'no location for ' + uri);
  return l;
};
const header = (l, name) => all(l, 'add_header').filter((d) => d.args[0].toLowerCase() === name.toLowerCase()).map((d) => d.args[1]);
const returns = (l) => all(l, 'return').map((d) => d.args.join(' '))[0] || null;
const includes = (l, file) => all(l, 'include').some((d) => d.args[0] === file);

/* ---- What gets published ------------------------------------------------- */

const shopPaths = read('deploy/shop-files.txt').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
const published = new Set(
  execFileSync('git', ['ls-files', '-z', '--', ...shopPaths], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
);
/** The file a URI is served from, or null when the location doesn't serve files. */
function servedFile(uri) {
  const l = route(uri);
  const tf = all(l, 'try_files')[0];
  if (!tf) return null;
  return (tf.args[0] === '$uri' ? uri : tf.args[0]).slice(1);
}

// Every file the pages ask for.
function referencedFiles() {
  const refs = new Set();
  const attr = (html) => [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of [...attr(read('index.html')), ...attr(read('admin/index.html'))]) {
    if (/^(https?:|mailto:|#|data:)/.test(ref)) continue;
    refs.add(ref.replace(/^\//, '').split(/[?#]/)[0]);
  }
  for (const m of read('styles.css').matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) if (!m[1].startsWith('data:')) refs.add(m[1]);
  for (const f of ['app.js', 'data.js', 'admin/admin.js']) {
    for (const m of read(f).matchAll(/['"`(/]\/?(images\/[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp|gif|svg))/g)) {
      if (!/^images\/x+\.jpg$/.test(m[1])) refs.add(m[1]); // admin.js help text uses images/x.jpg as an example
    }
  }
  return [...refs].sort();
}

/* ---- Tests ---------------------------------------------------------------- */

test('every file the storefront and admin reference is published and served', () => {
  const refs = referencedFiles();
  assert.ok(refs.length > 15, refs.join(' '));
  for (const f of refs) {
    assert.ok(published.has(f), `${f} is not in deploy/shop-files.txt (or not committed)`);
    assert.equal(servedFile('/' + f), f, `nginx does not serve /${f}`);
  }
});

test('every published font, script and image is reachable; licences and notes are not', () => {
  for (const f of published) {
    const servable = /^(fonts\/[^/]+\.woff2|vendor\/[^/]+\.js|images\/[^/]+\.(jpg|jpeg|png|webp|gif|svg|avif))$/.test(f);
    if (servable) assert.equal(servedFile('/' + f), f, f);
  }
  for (const uri of ['/fonts/LICENSE-IRANSansX.pdf', '/fonts/LICENSE-Farhang.txt', '/images/README.txt']) {
    assert.equal(returns(route(uri)), '404', uri);
  }
});

test('pages and clean URLs as on Vercel', () => {
  assert.equal(servedFile('/'), 'index.html');
  assert.equal(servedFile('/admin'), 'admin/index.html');
  assert.equal(returns(route('/index.html')), '308 /');
  assert.equal(returns(route('/admin/')), '308 /admin');
  assert.equal(returns(route('/admin/index.html')), '308 /admin');
  assert.equal(vercel.cleanUrls, true);
  assert.equal(vercel.trailingSlash, false);
  for (const uri of ['/no-such-page', '/track', '/app.js/', '/admin/x', '/index', '/styles.css.map']) {
    assert.equal(returns(route(uri)), '404', uri);
  }
});

test('nothing outside the shop is served: repo, secrets, docs, server code', () => {
  for (const uri of [
    '/.git/config', '/.env', '/.vercelignore', '/payment-server/.env', '/payment-server/src/config.js',
    '/payment-server/package.json', '/supabase/schema.sql', '/PROJECT_CONTEXT.md', '/README.md', '/package.json',
    '/deploy/RUNBOOK.md', '/deploy/shop-files.txt', '/node_modules/x/index.js', '/vercel.json', '/api.js',
    '/vendor/../payment-server/.env', '/sb/functions/v1/x', '/sb/', '/sb/rest/v2/products',
  ]) {
    const l = route(uri);
    assert.ok(returns(l) === '404' || (uri.startsWith('/vendor/') && servedFile(uri) === null), uri);
  }
  // And the publish list holds none of it.
  for (const f of published) assert.doesNotMatch(f, /^(\.|payment-server\/|supabase\/|deploy\/|api\/|node_modules\/)|\.md$|(^|\/)\.env/, f);
  assert.deepEqual(one(locConf, 'root'), ['/var/www/glow-shop/current']);
});

test('cache headers match vercel.json; every location that adds headers repeats HSTS', () => {
  const vh = (source) => vercel.headers.find((h) => h.source === source).headers.find((h) => h.key === 'Cache-Control').value;
  const reval = vh('/(.*)\\.(html|js|css)');
  assert.equal(vh('/images/(.*)'), reval);
  for (const uri of ['/', '/admin', '/app.js', '/data.js', '/supabase-config.js', '/styles.css', '/admin/admin.js', '/vendor/supabase.js', '/images/hero.jpg', '/favicon.png', '/38596880.txt']) {
    assert.deepEqual(header(route(uri), 'Cache-Control'), [reval], uri);
  }
  assert.deepEqual(header(route('/fonts/iransansx-400.woff2'), 'Cache-Control'), [vh('/fonts/(.*)')]);
  // Vercel's only security header (seen live): HSTS, max-age=63072000.
  const HSTS = 'max-age=63072000';
  assert.deepEqual(header(locConf, 'Strict-Transport-Security'), [HSTS]);
  const walk = (locs) => locs.flatMap((l) => [l, ...walk(l.locations)]);
  for (const l of walk(locConf.locations)) {
    if (all(l, 'add_header').length) assert.deepEqual(header(l, 'Strict-Transport-Security'), [HSTS], `${l.mod} ${l.path}`);
  }
  // Upstreams' own HSTS (Vercel's, helmet's with includeSubDomains) is dropped.
  assert.ok(all(relayConf, 'proxy_hide_header').some((d) => d.args[0] === 'Strict-Transport-Security'));
  assert.ok(all(route('/api/pay-callback'), 'proxy_hide_header').some((d) => d.args[0] === 'Strict-Transport-Security'));
});

test('/sb: exactly the three paths vercel.json rewrites, all through the relay', () => {
  const rewrites = vercel.rewrites.map((r) => r.source.replace(/:path\*$/, ''));
  assert.deepEqual(rewrites.sort(), ['/sb/auth/v1/', '/sb/rest/v1/', '/sb/storage/v1/']);
  for (const prefix of rewrites) {
    const l = route(prefix + 'x');
    assert.ok(includes(l, 'snippets/glow-shop-relay.conf'), prefix);
  }
  assert.deepEqual(one(relayConf, 'proxy_pass'), ['$glow_relay']);
  assert.deepEqual(one(locConf, 'set'), ['$glow_relay', 'https://relay.glow-home.ir']);
  assert.deepEqual(all(relayConf, 'proxy_set_header').find((d) => d.args[0] === 'Host').args, ['Host', 'relay.glow-home.ir']);
  assert.deepEqual(one(relayConf, 'proxy_ssl_name'), ['relay.glow-home.ir']);
  assert.deepEqual(one(relayConf, 'proxy_ssl_verify'), ['on']);
  assert.deepEqual(one(relayConf, 'proxy_ssl_server_name'), ['on']);
});

test('/sb caching: only anonymous catalog reads and public photos; never auth, writes or a logged-in admin', () => {
  // Catalog reads: cached, bypassed for anything but the public key.
  for (const t of ['products', 'discount_campaigns', 'shop_settings']) {
    const l = route('/sb/rest/v1/' + t);
    assert.deepEqual(one(l, 'proxy_cache'), ['glow_sb_rest'], t);
    assert.deepEqual(one(l, 'proxy_cache_bypass'), ['$glow_sb_private'], t);
    assert.deepEqual(one(l, 'proxy_no_cache'), ['$glow_sb_private'], t);
    assert.deepEqual(one(l, 'proxy_cache_methods'), ['GET', 'HEAD'], t);
    assert.deepEqual(one(l, 'proxy_cache_valid'), ['200', '1s'], t);
    assert.deepEqual(header(l, 'Cache-Control'), ['no-store'], t);
  }
  // Everything else under rest (orders, rpc, …) and auth: no cache.
  for (const uri of ['/sb/rest/v1/orders', '/sb/rest/v1/order_items', '/sb/rest/v1/rpc/nextval_order_code', '/sb/rest/v1/products_x', '/sb/auth/v1/token']) {
    const l = route(uri);
    assert.equal(all(l, 'proxy_cache').length, 0, uri);
    assert.deepEqual(header(l, 'Cache-Control'), ['no-store'], uri);
  }
  // Photos: public objects cached; uploads (not /public/) pass through, up to 6 MB.
  const photo = route('/sb/storage/v1/object/public/product-images/gisoo-1.jpg');
  assert.deepEqual(one(photo, 'proxy_cache'), ['glow_sb_photos']);
  assert.deepEqual(header(photo, 'Cache-Control'), ['public, max-age=31536000, immutable']);
  const upload = route('/sb/storage/v1/object/product-images/gisoo-2.jpg');
  assert.equal(all(upload, 'proxy_cache').length, 0);
  assert.deepEqual(one(upload, 'client_max_body_size'), ['6m']);
  // The admin caps uploads below that.
  assert.match(read('admin/admin.js'), /const PHOTO_UPLOAD_MAX_BYTES = 4 \* 1024 \* 1024;/);
});

test('the cache map lets through only no Authorization or the public key from supabase-config.js', () => {
  const key = read('supabase-config.js').match(/const SUPABASE_PUBLISHABLE_KEY = '([^']+)';/)[1];
  const map = all(httpConf, 'map')[0];
  assert.deepEqual(map.args, ['$http_authorization', '$glow_sb_private']);
  const entries = Object.fromEntries(map.directives.map((d) => [d.name, d.args[0]]));
  assert.deepEqual(entries, { default: '1', '': '0', ['Bearer ' + key]: '0' });
  // A logged-in admin's token is a JWT, never equal to the key.
  assert.ok(!key.startsWith('eyJ'));
  const zones = all(httpConf, 'proxy_cache_path').map((d) => d.args.find((a) => a.startsWith('keys_zone=')).split(/[=:]/)[1]);
  assert.deepEqual(zones.sort(), ['glow_sb_photos', 'glow_sb_rest']);
});

test('/api: pay-callback goes to the payment server on this VPS, the rest to the relay', () => {
  const pc = route('/api/pay-callback');
  assert.deepEqual(one(pc, 'proxy_pass'), ['http://127.0.0.1:3000']);
  assert.ok(all(pc, 'proxy_set_header').some((d) => d.args.join(' ') === 'X-Forwarded-For $remote_addr'));
  assert.match(read('payment-server/src/config.js'), /PORT[^\n]*3000/);
  for (const uri of ['/api/contact', '/api/track-order', '/api/orders']) assert.ok(includes(route(uri), 'snippets/glow-shop-relay.conf'), uri);
});

test('server blocks: certificates, redirects as on Vercel, the shared locations', () => {
  const staging = parse(read('deploy/nginx/glow-shop-staging.conf'));
  const live = parse(read('deploy/nginx/glow-shop-live.conf'));
  const servers = (c) => all(c, 'server');
  const by = (c, name, port) => servers(c).find((s) => one(s, 'server_name').includes(name) && all(s, 'listen').some((d) => d.args[0] === port));

  const s443 = by(staging, 'shop.glow-home.ir', '443');
  assert.deepEqual(one(s443, 'ssl_certificate'), ['/etc/nginx/ssl/glow/shop/fullchain.pem']);
  assert.deepEqual(one(s443, 'ssl_certificate_key'), ['/etc/nginx/ssl/glow/shop/privkey.pem']);
  assert.ok(includes(s443, 'snippets/glow-shop-locations.conf'));
  assert.deepEqual(one(by(staging, 'shop.glow-home.ir', '80'), 'return'), ['308', 'https://shop.glow-home.ir$request_uri']);

  const apex = by(live, 'glow-home.ir', '443');
  assert.deepEqual(one(apex, 'server_name'), ['glow-home.ir']);
  assert.deepEqual(one(apex, 'ssl_certificate'), ['/etc/nginx/ssl/glow/apex/fullchain.pem']);
  assert.ok(includes(apex, 'snippets/glow-shop-locations.conf'));
  const www = by(live, 'www.glow-home.ir', '443');
  assert.deepEqual(one(www, 'server_name'), ['www.glow-home.ir']);
  assert.deepEqual(one(www, 'return'), ['308', 'https://glow-home.ir$request_uri']);
  assert.deepEqual(one(www, 'ssl_certificate'), ['/etc/nginx/ssl/glow/apex/fullchain.pem']);
  const http = by(live, 'glow-home.ir', '80');
  assert.deepEqual(one(http, 'server_name'), ['glow-home.ir', 'www.glow-home.ir']);
  assert.deepEqual(one(http, 'return'), ['308', 'https://glow-home.ir$request_uri']);
  // The certificate scripts write where nginx reads.
  assert.match(read('deploy/cert-hook-vps.sh'), /dir="\/etc\/nginx\/ssl\/glow\/\$name"/);
  assert.match(read('deploy/certs-from-mac.sh'), /REMOTE_DIR=\/etc\/nginx\/ssl\/glow\n/);
});

test('ZarinPal\'s callback stays on glow-home.ir/api/pay-callback (both Vercel and the VPS answer it)', () => {
  assert.match(read('payment-server/.env.example'), /^CALLBACK_URL=https:\/\/glow-home\.ir\/api\/pay-callback$/m);
  assert.ok(existsSync(join(ROOT, 'api/pay-callback.js')));
});

test('Vercel: the relay hostname is not indexed; supabase/, PROJECT_CONTEXT.md and deploy/ are not deployed', () => {
  const relay = vercel.headers.find((h) => (h.has || []).some((c) => c.type === 'host' && c.value === 'relay.glow-home.ir'));
  assert.ok(relay);
  assert.deepEqual(relay.headers, [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }]);
  const ignore = read('.vercelignore').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  for (const p of ['payment-server/', 'supabase/', 'PROJECT_CONTEXT.md', 'deploy/']) assert.ok(ignore.includes(p), p);
  // Nothing the site needs is ignored.
  for (const f of published) assert.ok(!ignore.some((p) => f === p || f.startsWith(p)), f);
});

test('deploy-shop.sh publishes exactly the whitelisted committed files, switches atomically, rolls back', () => {
  const dest = mkdtempSync(join(tmpdir(), 'glow-shop-'));
  try {
    const run = (...args) => execFileSync('bash', [join(ROOT, 'deploy/deploy-shop.sh'), ...args], {
      cwd: ROOT, env: { ...process.env, GLOW_SHOP_DIR: dest }, encoding: 'utf8',
    });
    const sha = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    assert.match(run(), new RegExp('live is now ' + sha));
    assert.ok(lstatSync(join(dest, 'current')).isSymbolicLink());
    assert.equal(readlinkSync(join(dest, 'current')), 'releases/' + sha);
    const files = [];
    const walk = (dir, rel = '') => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) walk(join(dir, e.name), r); else files.push(r);
      }
    };
    walk(join(dest, 'releases', sha));
    // HEAD's copy of the whitelisted paths: the same list git archive used.
    const headFiles = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', ...shopPaths], { cwd: ROOT, encoding: 'utf8' })
      .split('\n').filter(Boolean);
    assert.deepEqual(files.sort(), headFiles.sort());
    assert.ok(!files.some((f) => /(^|\/)\.env|^payment-server\/|^\.git|^supabase\/|^deploy\/|\.md$/.test(f)));
    // Same commit again: same release, still live. Rollback to a missing release is refused.
    run();
    assert.deepEqual(readdirSync(join(dest, 'releases')), [sha]);
    assert.throws(() => run('--to', 'nope'), /no release 'nope'/);
    assert.match(run('--list'), new RegExp('^\\* ' + sha, 'm'));
    assert.match(run('--to', sha), new RegExp('live is now ' + sha));
  } finally {
    rmSync(dest, { recursive: true, force: true });
  }
});

test('the scripts are executable bash and never print the Cloudflare token', () => {
  for (const f of ['deploy-shop.sh', 'check-shop.sh', 'check-cloudflare-api.sh', 'cert-hook-vps.sh', 'certs-from-mac.sh']) {
    const p = join(ROOT, 'deploy', f);
    assert.ok(lstatSync(p).mode & 0o100, f + ' is not executable');
    assert.match(readFileSync(p, 'utf8'), /^#!\/usr\/bin\/env bash\n/, f);
    execFileSync('bash', ['-n', p]);
  }
  const cf = read('deploy/check-cloudflare-api.sh');
  assert.match(cf, /-H @"\$HDR"/); // header from a 600 file, not argv
  assert.doesNotMatch(cf, /echo[^\n]*\$TOKEN/);
  assert.match(cf, /-m 10 /);
});
