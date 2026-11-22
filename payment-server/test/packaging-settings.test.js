// The packaging fee as a shop setting (supabase/migration-shop-settings.sql,
// the admin «تنظیمات» tab). Both amounts are 0 at launch: no «هزینه
// بسته‌بندی» line anywhere and the total is the products only. The payment
// server reads the single shop_settings row on every checkout (missing table
// = 0; any other failure, no row or a bad amount = the checkout fails) and
// never takes a fee from the browser; the storefront reads it only to show
// it, and a different total is caught by the existing expected_total 409.
// Orders already stored keep their own fee lines.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { priceCart, packagingFeesFrom } from '../src/pricing.js';
import { createDb } from '../src/db.js';
import { createApp, PRICE_CHANGED_ERROR } from '../src/app.js';
import { tomanToGatewayAmount } from '../src/config.js';
import { paidOrderHtml } from '../src/email.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const appJs = read('../../app.js');
const adminJs = read('../../admin/admin.js');
const adminHtml = read('../../admin/index.html');
const sql = read('../../supabase/migration-shop-settings.sql');
const schema = read('../../supabase/schema.sql');

const grab = (src, re) => {
  const m = src.match(re);
  assert.ok(m, 'not found: ' + re);
  return m[0];
};
const fnIn = (src, name) => grab(src, new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n}\\n`));
const cityBlock = (src) => grab(src, /\/\/ ---- City fees \(shared rule\) -+\n[\s\S]*?\/\/ ---- end of city fees -+\n/);

const ZERO = { tehran: 0, other: 0 };
const lale = { id: 'p-lale', slug: 'lale', name_fa: 'لاله', price: 6500000, height_cm: 40, variants: [], colors: [], in_stock: true };
const CART = [{ cartKey: 'lale', qty: 2 }];
const CUSTOMER = (city) => ({ name: 'سارا محمدی', phone: '+989121234567', city, address: 'خیابان ولیعصر، کوچه ۱۲، پلاک ۳', postcode: '' });

// ---- pricing ----------------------------------------------------------------------------

test('both fees 0: no fee line in any city, total = products only, ZarinPal gets total × 10', () => {
  for (const city of ['تهران', 'Tehran', 'شهر تهران', 'کرج', 'مشهد', 'كرج']) {
    const r = priceCart({ items: CART, products: [lale], discountCode: null, city, packagingFees: ZERO });
    assert.deepEqual(r.fees, [], city);
    assert.deepEqual(r.orderItems, [{ product_id: 'p-lale', name_fa: 'لاله', qty: 2, unit_price: 6500000 }], city);
    assert.equal(r.total, 13000000, city);
    assert.equal(tomanToGatewayAmount(r.total), 130000000, city);
  }
});

test('a custom amount per city: Tehran and elsewhere each get their own, a 0 side adds nothing', () => {
  const fees = { tehran: 95000, other: 0 };
  const tehran = priceCart({ items: CART, products: [lale], discountCode: null, city: 'تهران - ونک', packagingFees: fees });
  assert.deepEqual(tehran.orderItems.at(-1), { product_id: null, name_fa: 'هزینه بسته‌بندی', qty: 1, unit_price: 95000 });
  assert.equal(tehran.total, 13095000);
  const isfahan = priceCart({ items: CART, products: [lale], discountCode: null, city: 'اصفهان', packagingFees: fees });
  assert.equal(isfahan.orderItems.length, 1);
  assert.equal(isfahan.total, 13000000);
  const other = priceCart({ items: CART, products: [lale], discountCode: null, city: 'رشت', packagingFees: { tehran: 0, other: 410000 } });
  assert.equal(other.total, 13410000);
  assert.equal(other.orderItems.at(-1).unit_price, 410000);
});

test('the fee is added after discounts and never discounted, with any amount', () => {
  const campaign = { id: 'c1', name: 'یلدا', percent: 20, scope: 'all', collections: [], product_slugs: [], starts_at: null, ends_at: null, enabled: true };
  const r = priceCart({ items: CART, products: [lale], discountCode: null, city: 'کرج', campaigns: [campaign], packagingFees: { tehran: 0, other: 120000 } });
  assert.equal(r.subtotal, 2 * 5200000);
  assert.equal(r.total, 2 * 5200000 + 120000);
  assert.equal(r.orderItems.at(-1).unit_price, 120000);
});

test('packagingFeesFrom: whole Toman 0…1,000,000 (a bigint may be a digit string); anything else is null', () => {
  assert.deepEqual(packagingFeesFrom({ packaging_fee_tehran: 0, packaging_fee_other: 0 }), ZERO);
  assert.deepEqual(packagingFeesFrom({ packaging_fee_tehran: '150000', packaging_fee_other: 1000000 }), { tehran: 150000, other: 1000000 });
  for (const bad of [null, undefined, {}, { packaging_fee_tehran: 0 }, { packaging_fee_tehran: -1, packaging_fee_other: 0 }, { packaging_fee_tehran: 0, packaging_fee_other: 1000001 }, { packaging_fee_tehran: 1.5, packaging_fee_other: 0 }, { packaging_fee_tehran: '', packaging_fee_other: 0 }, { packaging_fee_tehran: null, packaging_fee_other: 0 }]) {
    assert.equal(packagingFeesFrom(bad), null, JSON.stringify(bad));
  }
});

// ---- the database read (real createDb against a fake PostgREST) ----------------------------

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function feesDb(answer) {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const a = typeof answer === 'function' ? answer(urls.length) : answer;
    return jsonRes(a.body, a.status ?? 200);
  };
  const db = createDb({ supabaseUrl: 'https://glow-home.ir/sb', serviceRoleKey: 'test-key', fetchImpl, attemptMs: 200, retryDelayMs: 5, timeoutMs: 300 });
  return { db, urls };
}

test('db.fetchPackagingFees: reads the single shop_settings row (service-role key) and returns { tehran, other }', async () => {
  const { db, urls } = feesDb({ body: [{ packaging_fee_tehran: 150000, packaging_fee_other: '250000' }] });
  assert.deepEqual(await db.fetchPackagingFees(), { tehran: 150000, other: 250000 });
  assert.match(urls[0], /\/rest\/v1\/shop_settings\?select=packaging_fee_tehran%2Cpackaging_fee_other&id=eq\.true$/);
});

test('db.fetchPackagingFees: the table not there yet (SQL not run) = no fee, both 0', async () => {
  for (const body of [
    { code: 'PGRST205', message: "Could not find the table 'public.shop_settings' in the schema cache" },
    { code: '42P01', message: 'relation "public.shop_settings" does not exist' },
  ]) {
    const { db } = feesDb({ body, status: 404 });
    assert.deepEqual(await db.fetchPackagingFees(), ZERO, body.code);
  }
});

test('db.fetchPackagingFees: a read error, no row, or a bad amount throws — never a guessed fee', async () => {
  const cases = [
    [{ body: { code: 'XX000', message: 'internal error' }, status: 500 }, /fetch packaging fees: internal error/],
    [{ body: { code: '42501', message: 'permission denied for table shop_settings' }, status: 403 }, /permission denied/],
    [{ body: [] }, /no shop_settings row/],
    [{ body: [{ packaging_fee_tehran: -5, packaging_fee_other: 0 }] }, /invalid amount/],
    [{ body: [{ packaging_fee_tehran: 0, packaging_fee_other: null }] }, /invalid amount/],
  ];
  for (const [answer, re] of cases) {
    const { db, urls } = feesDb(answer);
    await assert.rejects(db.fetchPackagingFees(), re);
    assert.equal(urls.length, 2, 'tried once more, like the products read');
  }
});

// ---- the checkout route --------------------------------------------------------------------

const servers = [];
after(() => servers.forEach((s) => s.close()));

async function payServer(fetchPackagingFees) {
  const orders = [];
  const requested = [];
  const logs = [];
  const app = createApp({
    config: { publicSiteUrl: 'https://glow-home.ir', callbackUrl: 'https://pay.glow-home.ir/api/verify', zarinpal: { mode: 'sandbox' } },
    db: {
      fetchProductsBySlugs: async () => [lale],
      fetchActiveCampaigns: async () => [],
      fetchPackagingFees,
      nextOrderCode: async () => 'GH-' + (1200 + orders.length),
      createOrder: async (o, items) => (orders.push({ ...o, items }), { id: 'o' + orders.length, code: o.code }),
      setAuthority: async () => {},
      markFailed: async () => {},
    },
    zarinpal: { startPayUrl: (a) => 'https://sandbox.zarinpal.com/pg/StartPay/' + a, requestPayment: async (args) => (requested.push(args), 'S' + '0'.repeat(35)) },
    logger: (level, event, fields) => logs.push({ level, event, ...fields }),
  });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const checkout = async (body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://glow-home.ir' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  return { checkout, orders, requested, logs };
}

test('checkout with both fees 0: the order has no fee line, ZarinPal gets the products × 10', async () => {
  const s = await payServer(async () => ZERO);
  for (const city of ['تهران', 'کرج']) {
    const r = await s.checkout({ customer: CUSTOMER(city), items: CART, expected_total: 13000000 });
    assert.equal(r.status, 200, city);
    const o = s.orders.at(-1);
    assert.equal(o.total, 13000000, city);
    assert.equal(o.payment_amount_rial, 130000000, city);
    assert.equal(s.requested.at(-1).amount, 130000000, city);
    assert.deepEqual(o.items, [{ product_id: 'p-lale', name_fa: 'لاله', qty: 2, unit_price: 6500000 }], city);
  }
});

test('checkout with a custom amount: the city decides (Tehran 70,000 / elsewhere 330,000)', async () => {
  const s = await payServer(async () => ({ tehran: 70000, other: 330000 }));
  for (const [city, fee] of [['Tehran', 70000], ['شیراز', 330000]]) {
    const r = await s.checkout({ customer: CUSTOMER(city), items: CART, expected_total: 13000000 + fee });
    assert.equal(r.status, 200, city);
    assert.deepEqual(s.orders.at(-1).items.at(-1), { product_id: null, name_fa: 'هزینه بسته‌بندی', qty: 1, unit_price: fee });
    assert.equal(s.requested.at(-1).amount, (13000000 + fee) * 10);
  }
});

test('the server ignores any fee the browser sends: only shop_settings counts', async () => {
  const s = await payServer(async () => ({ tehran: 150000, other: 250000 }));
  const r = await s.checkout({
    customer: CUSTOMER('تهران'),
    items: [{ ...CART[0], packaging_fee: 0 }],
    packaging_fee: 0,
    packaging_fee_tehran: 0,
    packagingFees: { tehran: 0, other: 0 },
    fees: [],
    total: 13000000,
  });
  assert.equal(r.status, 200);
  assert.equal(s.orders[0].total, 13150000);
  assert.equal(s.orders[0].items.at(-1).unit_price, 150000);
  assert.match(read('../src/app.js'), /const packagingFees = await guard\.run\('fetch_fees', \(\) => db\.fetchPackagingFees\(\)\);/);
  assert.doesNotMatch(read('../src/app.js'), /req\.body\.[a-z_]*fee/i);
});

test('the page showed no fee but the server charges one (or the reverse): 409 with the server total, no order, nothing charged', async () => {
  const s = await payServer(async () => ({ tehran: 150000, other: 250000 }));
  const r = await s.checkout({ customer: CUSTOMER('کرج'), items: CART, expected_total: 13000000 });
  assert.equal(r.status, 409);
  assert.deepEqual(r.json, { ok: false, code: 'price_changed', total: 13250000, error: PRICE_CHANGED_ERROR });
  const z = await payServer(async () => ZERO);
  const r2 = await z.checkout({ customer: CUSTOMER('تهران'), items: CART, expected_total: 13150000 }); // an old page still adding the fee
  assert.equal(r2.status, 409);
  assert.equal(r2.json.total, 13000000);
  assert.equal(s.orders.length + z.orders.length, 0);
  assert.equal(s.requested.length + z.requested.length, 0);
});

test('the fee read fails → the checkout fails (502, generic message), no order and no payment', async () => {
  for (const err of [new Error('fetch packaging fees: internal error'), new Error('fetch packaging fees: no shop_settings row'), new Error('fetch packaging fees: invalid amount in shop_settings')]) {
    const s = await payServer(async () => { throw err; });
    const r = await s.checkout({ customer: CUSTOMER('تهران'), items: CART, expected_total: 13000000 });
    assert.equal(r.status, 502, err.message);
    assert.equal(r.json.ok, false);
    assert.doesNotMatch(r.json.error, /shop_settings|packaging/);
    assert.equal(s.orders.length, 0);
    assert.equal(s.requested.length, 0);
    assert.equal(s.logs.find((l) => l.event === 'checkout.failed').step, 'fetch_fees');
  }
});

// ---- storefront ----------------------------------------------------------------------------

function storefrontFees() {
  const warnings = [];
  const code = [
    fnIn(appJs, 'normalizePersianText'),
    cityBlock(appJs),
    fnIn(appJs, 'fetchPackagingFees'),
    'return { fetchPackagingFees };',
  ].join('\n');
  const api = new Function('console', code)({ warn: (...a) => warnings.push(a.join(' ')) });
  const sb = (result) => {
    const q = { from: (t) => (q.table = t, q), select: (c) => (q.cols = c, q), eq: (k, v) => (q.where = [k, v], q), abortSignal: () => Promise.resolve(result) };
    return q;
  };
  return { ...api, sb, warnings };
}

test('storefront reads the two amounts from shop_settings, only to show them', async () => {
  const sf = storefrontFees();
  const q = sf.sb({ data: [{ packaging_fee_tehran: 150000, packaging_fee_other: '250000' }], error: null });
  assert.deepEqual(await sf.fetchPackagingFees(q, ZERO), { tehran: 150000, other: 250000 });
  assert.equal(q.table, 'shop_settings');
  assert.equal(q.cols, 'packaging_fee_tehran, packaging_fee_other');
  assert.deepEqual(q.where, ['id', true]);
});

test('storefront: the table not there yet = no fee (0); another error or a bad row keeps what it had', async () => {
  const sf = storefrontFees();
  const prev = { tehran: 150000, other: 250000 };
  assert.deepEqual(await sf.fetchPackagingFees(sf.sb({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.shop_settings'" } }), prev), ZERO);
  assert.deepEqual(await sf.fetchPackagingFees(sf.sb({ data: null, error: { code: '42P01', message: 'relation does not exist' } }), prev), ZERO);
  assert.equal(await sf.fetchPackagingFees(sf.sb({ data: null, error: { message: 'TypeError: Failed to fetch' } }), prev), prev);
  assert.equal(await sf.fetchPackagingFees(sf.sb({ data: [], error: null }), prev), prev);
  assert.equal(await sf.fetchPackagingFees(sf.sb({ data: [{ packaging_fee_tehran: -1, packaging_fee_other: 0 }], error: null }), prev), prev);
  assert.equal(sf.warnings.length, 3);
});

test('storefront: 0 until read; the catalog load and refreshPrices() (after a 409) both reload the fees', () => {
  assert.match(appJs, /let PACKAGING_FEES = \{ tehran: 0, other: 0 \};/);
  assert.match(fnIn(appJs, 'loadProductsFromSupabase'), /PACKAGING_FEES = await fetchPackagingFees\(getSupabaseClient\(\), PACKAGING_FEES\);\n  applyCatalog\(data\);/);
  const refresh = fnIn(appJs, 'refreshPrices');
  assert.match(refresh, /PACKAGING_FEES = await fetchPackagingFees\(sb, PACKAGING_FEES\);\n  applyCatalog\(data\);/);
  assert.match(fnIn(appJs, 'priceChanged'), /return refreshPrices\(\)\.then\(\(\) => fail\(msg\), \(\) => fail\(msg\)\);/);
  assert.match(fnIn(appJs, 'priceChanged'), /هزینه بسته‌بندی تغییر کرده است/);
  assert.match(fnIn(appJs, 'totals'), /const fees = cityFees\(state\.form\.city, PACKAGING_FEES\);/);
  // the browser never sends a fee: only the total it showed
  const place = fnIn(appJs, 'placeOrder');
  assert.match(place, /expected_total: t\.total,/);
  assert.doesNotMatch(grab(place, /const payload = \{[\s\S]*?\n  \};/), /fee/i);
});

// ---- admin: «تنظیمات» ------------------------------------------------------------------------

function adminSettings(sbAnswer) {
  const el = {};
  const node = (id) => (el[id] ||= { id, value: '', textContent: '', className: '', innerHTML: '', disabled: false, listeners: {}, addEventListener(t, f) { this.listeners[t] = f; } });
  const document = { getElementById: node };
  const calls = [];
  const sb = {
    from(table) {
      const q = {
        select: (cols) => (calls.push(['select', table, cols]), q),
        update: (row) => (calls.push(['update', table, row]), q),
        eq: (k, v) => (calls.push(['eq', k, v]), q),
        then: (res, rej) => Promise.resolve(sbAnswer(calls)).then(res, rej),
      };
      return q;
    },
  };
  const consts = [
    /const NETWORK_ERROR = [^\n]*\n/,
    /const TEHRAN_UTC_OFFSET_MIN = [^\n]*\n/,
    /const JALALI_MONTHS = [^\n]*\n/,
    /const PACKAGING_FEE_MAX_TOMAN = [^\n]*\n/,
    /const SETTINGS_FIELDS = \[[\s\S]*?\n\];\n/,
    /const MISSING_SETTINGS_TABLE =\n[^\n]*\n/,
    /const MISSING_SETTINGS_ROW =\n[^\n]*\n/,
  ].map((re) => grab(adminJs, re));
  const fns = ['isNetworkError', 'adminErrorText', 'showRetry', 'toLatinDigits', 'unformatPrice', 'formatPrice', 'faNum', 'money', 'escapeHtml', 'escapeAttr', 'gregorianToJalali', 'tehranJalaliOf', 'campaignDateFa',
    'packagingFeeField', 'packagingFeesForm', 'settingsChangedFa', 'settingsFormHtml', 'setSettingsMsg', 'settingsErrorText', 'loadSettings', 'saveSettings'].map((n) => fnIn(adminJs, n));
  const api = new Function('document', 'sb', [...consts, 'let SETTINGS_CACHE = null;', ...fns, 'return { packagingFeesForm, settingsFormHtml, settingsChangedFa, loadSettings, saveSettings };'].join('\n'))(document, sb);
  return { ...api, el: node, calls };
}

test('admin validation: empty, not a number, negative, decimals, too large — each a Persian message; 0 and 1,000,000 are fine', () => {
  const { packagingFeesForm } = adminSettings(() => ({}));
  const T = 'هزینه بسته‌بندی — تهران';
  const O = 'هزینه بسته‌بندی — سایر شهرها';
  const cases = [
    [{ packaging_fee_tehran: '', packaging_fee_other: '0' }, `«${T}» را وارد کنید (برای بدون هزینه، صفر بنویسید).`],
    [{ packaging_fee_tehran: '   ', packaging_fee_other: '0' }, `«${T}» را وارد کنید (برای بدون هزینه، صفر بنویسید).`],
    [{ packaging_fee_tehran: '0', packaging_fee_other: '' }, `«${O}» را وارد کنید (برای بدون هزینه، صفر بنویسید).`],
    [{ packaging_fee_tehran: 'abc', packaging_fee_other: '0' }, `«${T}»: فقط عدد صحیح به تومان وارد کنید (بدون حروف و اعشار).`],
    [{ packaging_fee_tehran: '150000.5', packaging_fee_other: '0' }, `«${T}»: فقط عدد صحیح به تومان وارد کنید (بدون حروف و اعشار).`],
    [{ packaging_fee_tehran: '0', packaging_fee_other: '-50,000' }, `«${O}» نمی‌تواند منفی باشد.`],
    [{ packaging_fee_tehran: '−1', packaging_fee_other: '0' }, `«${T}» نمی‌تواند منفی باشد.`],
    [{ packaging_fee_tehran: '1,000,001', packaging_fee_other: '0' }, `«${T}» حداکثر ۱٬۰۰۰٬۰۰۰ تومان است.`],
    [{ packaging_fee_tehran: '0', packaging_fee_other: '99999999999999999999' }, `«${O}» حداکثر ۱٬۰۰۰٬۰۰۰ تومان است.`],
  ];
  for (const [values, error] of cases) assert.deepEqual(packagingFeesForm(values), { error }, JSON.stringify(values));
  assert.deepEqual(packagingFeesForm({ packaging_fee_tehran: '0', packaging_fee_other: '0' }), { row: { packaging_fee_tehran: 0, packaging_fee_other: 0 } });
  assert.deepEqual(packagingFeesForm({ packaging_fee_tehran: '۱۵۰٬۰۰۰', packaging_fee_other: '1,000,000' }), { row: { packaging_fee_tehran: 150000, packaging_fee_other: 1000000 } });
});

test('admin form: both fields with thousands separators, the Persian note, «ذخیره», the date of the last change', () => {
  const { settingsFormHtml, settingsChangedFa } = adminSettings(() => ({}));
  const html = settingsFormHtml({ packaging_fee_tehran: 150000, packaging_fee_other: 0, updated_at: '2026-11-22T10:15:00Z' });
  assert.match(html, /<label for="st-fee-tehran">هزینه بسته‌بندی — تهران<\/label>/);
  assert.match(html, /<label for="st-fee-other">هزینه بسته‌بندی — سایر شهرها<\/label>/);
  assert.match(html, /id="st-fee-tehran" value="150,000"/);
  assert.match(html, /id="st-fee-other" value="0"/);
  assert.equal((html.match(/inputmode="numeric"/g) || []).length, 2);
  assert.match(html, /<button class="btn" type="button" id="st-save">ذخیره<\/button>/);
  assert.equal(settingsChangedFa('2026-11-22T10:15:00Z'), '۱ آذر ۱۴۰۵، ساعت ۱۳:۴۵');
  assert.match(html, /آخرین تغییر: ۱ آذر ۱۴۰۵، ساعت ۱۳:۴۵/);
  assert.match(adminHtml, /<button class="tab-btn" data-tab="discounts">تخفیف‌ها<\/button>\s*<button class="tab-btn" data-tab="settings">تنظیمات<\/button>/);
  assert.match(adminHtml, /<div id="tab-settings" class="tab-panel">/);
  assert.match(adminHtml, /صفر یعنی بدون هزینه بسته‌بندی\. روی سفارش‌های جدید اعمال می‌شود؛ سفارش‌های قبلی تغییر نمی‌کنند\./);
  assert.match(adminJs, /if \(btn\.dataset\.tab === 'settings'\) loadSettings\(\);/);
  // phones: tappable, one column
  assert.match(adminHtml, /\.st-actions \.btn \{ min-height: 44px;/);
  assert.match(adminHtml, /\.st-input input \{[^}]*min-height: 44px;/);
  assert.match(adminHtml, /\.tab-btn \{ min-height: 40px;/);
  // reuses the price-field formatting
  assert.match(fnIn(adminJs, 'settingsFormHtml'), /formatPrice\(row \? row\[f\.key\] : ''\)/);
  assert.match(adminJs, /if \(!el\.classList \|\| !el\.classList\.contains\('fee-input'\)\) return;\n  if \(![^\n]*\.test\(el\.value\)\) return;\n  const \{ value, caret \} = reformatPriceInput\(/);
});

test('admin save: the exact update (two whole numbers, the single row), then a success message and the new date', async () => {
  const saved = { packaging_fee_tehran: 120000, packaging_fee_other: 0, updated_at: '2026-11-22T20:30:00Z' };
  const a = adminSettings(() => ({ data: [saved], error: null }));
  a.el('st-fee-tehran').value = '120,000';
  a.el('st-fee-other').value = '0';
  await a.saveSettings();
  assert.deepEqual(a.calls, [
    ['update', 'shop_settings', { packaging_fee_tehran: 120000, packaging_fee_other: 0 }],
    ['eq', 'id', true],
    ['select', 'shop_settings', 'packaging_fee_tehran, packaging_fee_other, updated_at'],
  ]);
  assert.equal(a.el('st-msg').className, 'msg ok');
  assert.equal(a.el('st-msg').textContent, 'ذخیره شد. تهران: ۱۲۰٬۰۰۰ تومان — سایر شهرها: بدون هزینه. از همین حالا روی سفارش‌های جدید اعمال می‌شود.');
  assert.equal(a.el('st-updated').textContent, 'آخرین تغییر: ۲ آذر ۱۴۰۵، ساعت ۰۰:۰۰');
  assert.equal(a.el('st-save').disabled, false);
});

test('admin save: a validation error sends nothing; a refused or failed update is never shown as saved', async () => {
  const a = adminSettings(() => { throw new Error('must not be called'); });
  a.el('st-fee-tehran').value = '-1';
  a.el('st-fee-other').value = '0';
  await a.saveSettings();
  assert.deepEqual(a.calls, []);
  assert.equal(a.el('st-msg').className, 'msg error');

  const refused = adminSettings(() => ({ data: [], error: null })); // RLS: not an admin
  refused.el('st-fee-tehran').value = '0';
  refused.el('st-fee-other').value = '0';
  await refused.saveSettings();
  assert.equal(refused.el('st-msg').className, 'msg error');
  assert.match(refused.el('st-msg').textContent, /^ذخیره نشد/);

  const missing = adminSettings(() => ({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.shop_settings' in the schema cache" } }));
  missing.el('st-fee-tehran').value = '0';
  missing.el('st-fee-other').value = '0';
  await missing.saveSettings();
  assert.match(missing.el('st-msg').textContent, /^خطا: جدول تنظیمات هنوز ساخته نشده است\. اول فایل supabase\/migration-shop-settings\.sql/);
});

test('admin load: fills the form from the row; a missing table or row says what to do', async () => {
  const a = adminSettings(() => ({ data: [{ packaging_fee_tehran: 0, packaging_fee_other: 250000, updated_at: '2026-11-22T10:15:00Z' }], error: null }));
  await a.loadSettings();
  assert.deepEqual(a.calls, [['select', 'shop_settings', 'packaging_fee_tehran, packaging_fee_other, updated_at'], ['eq', 'id', true]]);
  assert.match(a.el('settings-box').innerHTML, /id="st-fee-other" value="250,000"/);
  assert.equal(typeof a.el('st-save').listeners.click, 'function');
  const noTable = adminSettings(() => ({ data: null, error: { code: '42P01', message: 'relation "shop_settings" does not exist' } }));
  await noTable.loadSettings();
  assert.match(noTable.el('settings-box').innerHTML, /جدول تنظیمات هنوز ساخته نشده است/);
  const noRow = adminSettings(() => ({ data: [], error: null }));
  await noRow.loadSettings();
  assert.match(noRow.el('settings-box').innerHTML, /ردیف تنظیمات در پایگاه داده پیدا نشد/);
});

// ---- stored orders: admin card, print, email -------------------------------------------------

const fnAdmin = (name) => fnIn(adminJs, name);
const admin = new Function(
  [
    grab(adminJs, /const STATUS_LABEL = \{[\s\S]*?\n\};\n/),
    grab(adminJs, /const UNPAID_ONLINE = [^\n]*\n/),
    grab(adminJs, /const SHIPPING_LABEL = [^\n]*\n/),
    grab(adminJs, /const SHOP_INSTAGRAM = [^\n]*\n/),
    grab(adminJs, /const SHOP_SENDER_NAME = [^\n]*\n/),
    grab(adminJs, /const SHOP_SENDER_PHONE = [^\n]*\n/),
    ...['money', 'escapeHtml', 'faNum', 'phoneDisplay', 'orderPaymentState', 'lineListPrice', 'lineDiscountNote', 'orderPrintHtml', 'orderCardHtml', 'paymentInfoHtml'].map(fnAdmin),
    'return { orderPrintHtml, orderCardHtml, money };',
  ].join('\n')
)();
const money = admin.money;
const baseOrder = (over) => ({
  id: 'o-x', code: 'GH-1300', created_at: '2026-11-22T09:30:00Z', paid_at: '2026-11-22T09:32:00Z',
  customer_name: 'سارا محمدی', phone: '09121234567', city: 'تهران', address: 'ونک، پلاک ۱۲', postcode: '', note: '',
  shipping_method: 'peyk', shipping_cost: 90000, subtotal: 13000000, status: 'paid', payment_method: 'zarinpal', payment_ref_id: '501', payment_card_pan: null,
  ...over,
});
const LALE_LINE = { product_id: 'p-lale', name_fa: 'لاله', qty: 2, unit_price: 6500000 };

test('old orders keep their stored fee row: 150,000 (Tehran) and 250,000 (elsewhere) in the card, print and email', () => {
  const fa = (n) => new Intl.NumberFormat('fa-IR').format(n);
  for (const [city, method, fee] of [['تهران', 'peyk', 150000], ['کرج', 'tipax', 250000]]) {
    const o = baseOrder({ city, shipping_method: method, total: 13000000 + fee });
    const items = [LALE_LINE, { product_id: null, name_fa: 'هزینه بسته‌بندی', qty: 1, unit_price: fee }];
    assert.ok(admin.orderCardHtml(o, items).includes(`<div class="order-item-row"><span>هزینه بسته‌بندی × 1</span><span>${money(fee)}</span></div>`), city);
    const print = admin.orderPrintHtml(o, items);
    assert.ok(print.includes(`<div><span>هزینه بسته‌بندی</span><span>${money(fee)}</span></div>`), city);
    assert.ok(print.includes(`<div class="grand"><span>مبلغ پرداخت‌شده</span><span>${money(13000000 + fee)}</span></div>`), city);
    const email = paidOrderHtml(o, items);
    assert.match(email, new RegExp(`<td[^>]*>هزینه بسته‌بندی</td><td[^>]*>${fa(fee)} تومان</td>`), city);
    assert.match(email, new RegExp(`مبلغ پرداخت‌شده</td><td[^>]*>${fa(13000000 + fee)} تومان</td>`), city);
    assert.doesNotMatch(email, /تخفیف/, 'the old fee is not mistaken for a discount');
  }
});

test('new orders placed with the fee at 0: no fee row in the card, print or email; total = products', () => {
  const priced = priceCart({ items: CART, products: [lale], discountCode: null, city: 'تهران', packagingFees: ZERO });
  const o = baseOrder({ total: priced.total, subtotal: priced.subtotal });
  for (const html of [admin.orderCardHtml(o, priced.orderItems), admin.orderPrintHtml(o, priced.orderItems), paidOrderHtml(o, priced.orderItems)]) {
    assert.ok(!html.includes('هزینه بسته‌بندی'));
    assert.doesNotMatch(html, /تخفیف/);
  }
  assert.ok(admin.orderPrintHtml(o, priced.orderItems).includes(`<div class="grand"><span>مبلغ پرداخت‌شده</span><span>${money(13000000)}</span></div>`));
  // neither the admin nor the email works a fee out: they only show stored lines
  for (const src of [fnAdmin('orderCardHtml'), fnAdmin('orderPrintHtml'), read('../src/email.js')]) {
    assert.doesNotMatch(src, /shop_settings|cityFees|PACKAGING_FEES|packagingFees/);
  }
});

// ---- SQL -------------------------------------------------------------------------------------

const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('SQL: one transaction, idempotent, one row with both amounts 0, nothing else touched', () => {
  const c = code(sql);
  assert.equal((c.match(/^\s*begin;/gm) || []).length, 1);
  assert.equal((c.match(/^commit;/gm) || []).length, 1);
  assert.match(c, /create table if not exists public\.shop_settings \(\n  id boolean primary key default true,\n  packaging_fee_tehran bigint not null default 0,\n  packaging_fee_other bigint not null default 0,\n  updated_at timestamptz not null default now\(\)\n\);/);
  assert.match(c, /check \(id\)/);
  assert.match(c, /check \(packaging_fee_tehran between 0 and 1000000\)/);
  assert.match(c, /check \(packaging_fee_other between 0 and 1000000\)/);
  assert.equal((c.match(/if not exists \(select 1 from pg_constraint where conname = /g) || []).length, 3, 'checks only added when missing');
  assert.match(c, /insert into public\.shop_settings \(id, packaging_fee_tehran, packaging_fee_other\)\nvalues \(true, 0, 0\)\non conflict \(id\) do nothing;/);
  assert.equal((c.match(/insert into/g) || []).length, 1);
  assert.doesNotMatch(c, /\b(products|orders|order_items|discount_campaigns)\b/, 'no other table');
  assert.doesNotMatch(c, /\bdrop table\b|\bdelete from\b|\btruncate\s+(table\s+)?public/i);
  const created = [...c.matchAll(/create policy "([^"]+)"/g)].map((m) => m[1]);
  const dropped = [...c.matchAll(/drop policy if exists "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(dropped, created);
  assert.deepEqual(created, ['shop_settings: public read', 'shop_settings: admin update']);
  // the rollback is there, commented out
  assert.match(sql, /^-- Rollback/m);
  assert.match(sql, /^--   drop table if exists public\.shop_settings;$/m);
});

test('SQL: RLS — everyone may read; only admins update (the products check); no insert or delete from the browser', () => {
  const c = code(sql);
  assert.match(c, /alter table public\.shop_settings enable row level security;/);
  assert.match(c, /create policy "shop_settings: public read" on public\.shop_settings for select\n  using \(true\);/);
  const adminCheck = 'exists (select 1 from public.profiles where id = auth.uid() and is_admin)';
  assert.ok(c.includes(`create policy "shop_settings: admin update" on public.shop_settings for update\n  using (${adminCheck})\n  with check (${adminCheck});`));
  assert.doesNotMatch(c, /for (insert|delete|all)\b/);
  assert.match(c, /revoke insert, delete, truncate on public\.shop_settings from anon, authenticated;/);
  assert.match(c, /before update on public\.shop_settings/, 'updated_at from the database clock');
});

test('schema.sql has the same table, row, checks and policies', () => {
  assert.match(schema, /create table if not exists shop_settings \(/);
  for (const s of ['check (id)', 'check (packaging_fee_tehran between 0 and 1000000)', 'check (packaging_fee_other between 0 and 1000000)',
    'insert into shop_settings (id, packaging_fee_tehran, packaging_fee_other) values (true, 0, 0) on conflict (id) do nothing;',
    'alter table shop_settings enable row level security;',
    'create policy "shop_settings: public read" on shop_settings for select using (true);',
    'create policy "shop_settings: admin update" on shop_settings for update',
    'revoke insert, delete, truncate on shop_settings from anon, authenticated;']) {
    assert.ok(schema.includes(s), s);
  }
});
