// Once glow-home.ir is served from the VPS (deploy/RUNBOOK.md), nginx sends
// ZarinPal's return, https://glow-home.ir/api/pay-callback, to this server,
// which must answer exactly like Vercel's function api/pay-callback.js —
// it runs that very handler. Also: checkout accepts the VPS staging copy's
// origin (shop.glow-home.ir) and still nothing else.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

import { createApp } from '../src/app.js';
import { ALLOWED_ORIGINS } from '../src/config.js';

const vercelHandler = createRequire(import.meta.url)('../../api/pay-callback.js');
const config = {
  publicSiteUrl: 'https://glow-home.ir',
  publicApiUrl: 'https://pay.example.ir',
  callbackUrl: 'https://glow-home.ir/api/pay-callback',
  zarinpal: { mode: 'sandbox' },
};
let server, base;

before(async () => {
  const app = createApp({ config, db: {}, zarinpal: {}, logger: () => {} });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** The answer of the Vercel function itself, for the same request. */
function vercel(method, url) {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end() {} };
  vercelHandler({ method, url }, res);
  return res;
}

const QUERIES = [
  '?Authority=A000000000000000000000000000000000001&Status=OK',
  '?Authority=A000000000000000000000000000000000001&Status=NOK',
  '', // missing
  '?Authority=A1&Status=MAYBE',
  '?Authority=A1&Authority=A2&Status=OK', // repeated
  '?Authority=../evil&Status=OK',
  '?Authority=A1&Status=OK&next=https://evil.example', // extra params dropped
];

test('GET /api/pay-callback answers exactly like the Vercel function', async () => {
  for (const q of QUERIES) {
    const res = await fetch(base + '/api/pay-callback' + q, { redirect: 'manual' });
    const want = vercel('GET', '/api/pay-callback' + q);
    assert.equal(res.status, want.statusCode, q);
    assert.equal(res.headers.get('location'), want.headers.location ?? null, q);
    assert.equal(res.headers.get('cache-control'), 'no-store', q);
  }
});

test('a valid return goes to the payment server\'s own /api/verify, nowhere else', async () => {
  const res = await fetch(base + '/api/pay-callback?Authority=A000000000000000000000000000000000001&Status=OK', { redirect: 'manual' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), 'https://pay.glow-home.ir/api/verify?Authority=A000000000000000000000000000000000001&Status=OK');
});

test('other methods: 405 with Allow: GET, as on Vercel', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await fetch(base + '/api/pay-callback?Authority=A1&Status=OK', { method, redirect: 'manual' });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'GET');
  }
});

test('the route runs the repo\'s api/pay-callback.js, not a copy', () => {
  const src = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(src, /createRequire\(import\.meta\.url\)\('\.\.\/\.\.\/api\/pay-callback\.js'\)/);
  assert.match(src, /app\.all\('\/api\/pay-callback', \(req, res\) => payCallback\(req, res\)\);/);
});

test('checkout CORS: the staging origin is allowed, look-alikes are not', async () => {
  assert.deepEqual(ALLOWED_ORIGINS, ['https://glow-home.ir', 'https://www.glow-home.ir', 'https://shop.glow-home.ir']);
  const pre = (origin) =>
    fetch(base + '/api/checkout', {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
  assert.equal((await pre('https://shop.glow-home.ir')).headers.get('access-control-allow-origin'), 'https://shop.glow-home.ir');
  for (const origin of ['http://shop.glow-home.ir', 'https://shop.glow-home.ir.evil.example', 'https://evil.example']) {
    assert.equal((await pre(origin)).headers.get('access-control-allow-origin'), null, origin);
  }
});
