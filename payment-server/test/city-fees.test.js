// The packaging fee rule: the amounts come from shop_settings (the admin
// «تنظیمات» tab) as { tehran, other } — Tehran's amount in Tehran, the other
// one everywhere else — and, when above 0, it is on the bill (the online
// total and the order total), never waived. A 0 amount means no line at all
// (packaging-settings.test.js covers 0 and the database read). These tests
// use a set amount (150,000 / 250,000) so the rule stays checked.
// TIPAX_EXTRA_FEE_TOMAN (outside Tehran only) is prepared but 0. One shared
// rule — identical in app.js, api/orders.js and payment-server/src/pricing.js
// — and the servers take the fee from the city alone. Stored as its own
// order line «هزینه بسته‌بندی» (no product).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  cityFees, isTehranCity, shippingMethodForCity, priceCart, validateCheckoutBody,
  PACKAGING_FEE_MAX_TOMAN, TIPAX_EXTRA_FEE_TOMAN, FREE_SHIP_OVER,
} from '../src/pricing.js';
import { tomanToGatewayAmount } from '../src/config.js';
import { createApp } from '../src/app.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const appJs = read('../../app.js');
const ordersJs = read('../../api/orders.js');
const pricingJs = read('../src/pricing.js');
const adminJs = read('../../admin/admin.js');

// A set amount, as if saved in the admin «تنظیمات» tab.
const FEES = { tehran: 150000, other: 250000 };

const FEE_LINE = { product_id: null, name_fa: 'هزینه بسته‌بندی', qty: 1, unit_price: 250000 };
const TEHRAN_FEE_LINE = { product_id: null, name_fa: 'هزینه بسته‌بندی', qty: 1, unit_price: 150000 };

// The live gisoo row (same as checkout-timeouts.test.js).
const gisoo = {
  id: 'g1', slug: 'gisoo', name_fa: 'گیسو', price: 9100000, height_cm: 100, colors: [], in_stock: true,
  variants: [
    { price: 12980000, height: 140, shades: { plain: 12980000, embroidered: 15450000 } },
    { price: 9980000, height: 120, shades: { plain: 9980000, embroidered: 12480000 } },
    { price: 9100000, height: 100, shades: { plain: 9100000, embroidered: 11600000 } },
  ],
};
const CART = [{ cartKey: 'gisoo::h140::sembroidered', qty: 1 }];

const TEHRAN = [
  'تهران', '  تهران ', 'تهران‌', '‏تهران', 'تهران  ', 'Tehran', 'TEHRAN', ' tehran ', 'Teheran',
  'شهر تهران', 'شهر  تهران', 'تهران - ونک', 'تهران-ونک', 'تهران – پاسداران', 'تهران، ونک', 'تهران,ونک', 'تهران (ونک)', 'تهران/سعادت‌آباد',
];
const OUTSIDE = ['کرج', 'Karaj', 'اصفهان', 'Isfahan', 'كرج', 'شيراز', 'شهریار', 'اسلامشهر', 'مشهد - احمدآباد'];

// ---- one shared rule ---------------------------------------------------------------

const block = (src) => {
  const m = src.match(/\/\/ ---- City fees \(shared rule\) -+\n[\s\S]*?\/\/ ---- end of city fees -+\n/);
  assert.ok(m, 'city fees block not found');
  return m[0].replace(/^export /gm, '');
};

test('the city-fee rule is the same block in app.js, api/orders.js and pricing.js', () => {
  assert.equal(block(appJs), block(pricingJs), 'app.js');
  assert.equal(block(ordersJs), block(pricingJs), 'api/orders.js');
  // and the normalisation it relies on is the same function body too
  const norm = (src) => src.match(/function normalizePersianText\(s\) \{[\s\S]*?\n\}\n/)[0];
  assert.equal(norm(appJs), norm(pricingJs));
  assert.equal(norm(ordersJs), norm(pricingJs));
});

test('amounts: no packaging amount is written in the code — they are parameters (from shop_settings); the Tipax extra is prepared but off', () => {
  for (const [name, src] of [['app.js', appJs], ['api/orders.js', ordersJs], ['pricing.js', pricingJs]]) {
    assert.doesNotMatch(src, /\b(TEHRAN_)?PACKAGING_FEE_TOMAN\b/, name + ': the old constants are gone');
    assert.doesNotMatch(src, /(?<![0-9])(150000|250000)(?![0-9])|(?<![0-9,])(150,000|250,000)|۱۵۰٬۰۰۰|۲۵۰٬۰۰۰/, name + ': no old amount typed anywhere');
    assert.equal((src.match(/PACKAGING_FEE_MAX_TOMAN = 1000000;/g) || []).length, 1, name);
  }
  assert.equal(PACKAGING_FEE_MAX_TOMAN, 1000000);
  assert.equal(TIPAX_EXTRA_FEE_TOMAN, 0);
  assert.match(block(pricingJs), /const TIPAX_EXTRA_FEE_TOMAN = 0;/);
});

test('cityFees needs the amounts: missing or invalid amounts throw instead of charging a guessed fee', () => {
  for (const bad of [undefined, null, {}, { tehran: 0 }, { tehran: -1, other: 0 }, { tehran: 0, other: 1000001 }, { tehran: 1.5, other: 0 }, { tehran: '10a', other: 0 }]) {
    assert.throws(() => cityFees('تهران', bad), /packaging fees/, JSON.stringify(bad));
  }
  assert.deepEqual(cityFees('تهران', { tehran: '150000', other: '0' }), [{ label: 'هزینه بسته‌بندی', amount: 150000 }], 'a bigint as a digit string');
  assert.deepEqual(cityFees('کرج', { tehran: 0, other: 1000000 }), [{ label: 'هزینه بسته‌بندی', amount: 1000000 }], 'the maximum');
});

// ---- deciding "in Tehran" ---------------------------------------------------------------

test('every spelling of Tehran is Tehran: the Tehran packaging fee (150,000), courier پیک', () => {
  for (const city of TEHRAN) {
    assert.equal(isTehranCity(city), true, JSON.stringify(city));
    assert.deepEqual(cityFees(city, FEES), [{ label: 'هزینه بسته‌بندی', amount: 150000 }], JSON.stringify(city));
    assert.equal(shippingMethodForCity(city), 'peyk', JSON.stringify(city));
  }
});

test('outside Tehran (Karaj, Isfahan, Arabic ك/ي spellings, …): the packaging fee, courier تیپاکس', () => {
  for (const city of OUTSIDE) {
    assert.equal(isTehranCity(city), false, city);
    assert.deepEqual(cityFees(city, FEES), [{ label: 'هزینه بسته‌بندی', amount: 250000 }], city);
    assert.equal(shippingMethodForCity(city), 'tipax', city);
  }
  // a different city that merely starts with the letters of تهران is not Tehran
  assert.equal(isTehranCity('تهرانی‌ها'), false);
});

test('empty city: no fee from the rule — and the payment server refuses the order («شهر را وارد کنید.»)', () => {
  for (const city of ['', '   ', '‌', null, undefined]) assert.deepEqual(cityFees(city, FEES), [], String(city));
  const body = { customer: { name: 'سارا', phone: '+989121234567', city: '  ', address: 'خیابان ولیعصر، کوچه ۱۲، پلاک ۳', postcode: '' }, items: CART };
  assert.equal(validateCheckoutBody(body).error, 'شهر را وارد کنید.');
});

test('the Tipax extra, once set above 0, adds its own line outside Tehran only', () => {
  const src = block(pricingJs).replace('const TIPAX_EXTRA_FEE_TOMAN = 0;', 'const TIPAX_EXTRA_FEE_TOMAN = 100000;');
  const { cityFees: fees } = new Function(
    `function normalizePersianText(s) { return String(s ?? '').replace(/[\\u200c\\u200e\\u200f]/g, '').trim().replace(/\\s+/g, ' ').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک'); }
     ${src} return { cityFees };`
  )();
  assert.deepEqual(fees('کرج', FEES), [{ label: 'هزینه بسته‌بندی', amount: 250000 }, { label: 'هزینه اضافه تیپاکس', amount: 100000 }]);
  assert.deepEqual(fees('تهران', FEES), [{ label: 'هزینه بسته‌بندی', amount: 150000 }], 'Tehran: its packaging fee, no Tipax extra');
});

// ---- payment-server pricing --------------------------------------------------------------

test('Karaj: total = products + 250,000 Toman; ZarinPal gets it ×10 in Rial; its own order line', () => {
  const r = priceCart({ packagingFees: FEES, items: CART, products: [gisoo], discountCode: null, city: 'کرج' });
  assert.equal(r.subtotal, 15450000); // products only
  assert.equal(r.total, 15700000);
  assert.equal(tomanToGatewayAmount(r.total), 157000000);
  assert.deepEqual(r.orderItems.at(-1), FEE_LINE);
  assert.equal(r.orderItems.length, 2);
  assert.deepEqual(r.fees, [{ label: 'هزینه بسته‌بندی', amount: 250000 }]);
});

test('Tehran: total = products + 150,000 Toman; ZarinPal gets it ×10 in Rial; its own order line', () => {
  const r = priceCart({ packagingFees: FEES, items: CART, products: [gisoo], discountCode: null, city: 'تهران' });
  assert.equal(r.subtotal, 15450000); // products only
  assert.equal(r.total, 15600000);
  assert.equal(tomanToGatewayAmount(r.total), 156000000);
  assert.deepEqual(r.orderItems.at(-1), TEHRAN_FEE_LINE);
  assert.equal(r.orderItems.length, 2);
  assert.deepEqual(r.fees, [{ label: 'هزینه بسته‌بندی', amount: 150000 }]);
  assert.equal(r.shippingMethod, 'peyk');
  assert.equal(r.shippingCost, 90000, 'the courier fee is stored for the admin, never charged');
});

test('every city: total = items + that city\'s fee, and the bank amount is exactly the total ×10', () => {
  for (const [cities, fee] of [[TEHRAN, 150000], [OUTSIDE, 250000]]) {
    for (const city of cities) {
      const r = priceCart({ packagingFees: FEES, items: [{ cartKey: 'gisoo::h120::splain', qty: 2 }], products: [gisoo], discountCode: null, city });
      const items = r.orderItems.filter((it) => it.product_id != null).reduce((sum, it) => sum + it.unit_price * it.qty, 0);
      const fees = r.orderItems.filter((it) => it.product_id == null);
      assert.deepEqual(fees, [{ product_id: null, name_fa: 'هزینه بسته‌بندی', qty: 1, unit_price: fee }], city);
      assert.equal(items, 2 * 9980000, city);
      assert.equal(r.total, items + fee, city);
      assert.equal(tomanToGatewayAmount(r.total), (items + fee) * 10, city);
    }
  }
});

test('the free-shipping threshold never waives the fee — in Tehran either', () => {
  for (const [city, fee] of [['اصفهان', 250000], ['تهران', 150000]]) {
    const r = priceCart({ packagingFees: FEES, items: [{ cartKey: 'gisoo::h140::sembroidered', qty: 3 }], products: [gisoo], discountCode: null, city });
    assert.ok(r.subtotal > FREE_SHIP_OVER, city);
    assert.equal(r.total, 3 * 15450000 + fee, city);
  }
});

test('a client-sent fee is ignored: it is not even read from the body', () => {
  for (const [city, expected] of [['کرج', 15700000], ['تهران', 15600000], ['Tehran', 15600000]]) {
    const v = validateCheckoutBody({
      customer: { name: 'سارا', phone: '+989121234567', city, address: 'خیابان ولیعصر، کوچه ۱۲، پلاک ۳', postcode: '' },
      items: [{ cartKey: CART[0].cartKey, qty: 1, packaging_fee: 0, fee: -150000 }],
      packaging_fee: city === 'کرج' ? 0 : -1000000,
      tehran_packaging_fee: 0,
      fees: [{ label: 'هزینه بسته‌بندی', amount: 0 }],
      total: 1,
    });
    assert.equal(v.error, undefined);
    assert.ok(!('packaging_fee' in v.value) && !('fees' in v.value));
    assert.equal(priceCart({ packagingFees: FEES, items: v.value.items, products: [gisoo], discountCode: null, city: v.value.city }).total, expected);
  }
});

// ---- payment-server route: the amount ZarinPal is asked for ------------------------------------

const servers = [];
after(() => servers.forEach((s) => s.close()));

for (const [city, rial, total, line] of [['کرج', 157000000, 15700000, FEE_LINE], ['تهران', 156000000, 15600000, TEHRAN_FEE_LINE]]) {
  test(`online checkout from ${city}: ZarinPal is asked for ${rial} Rial; the order stores the fee line; a sent fee is ignored`, async () => {
    const orders = [];
    let requested;
    const app = createApp({
      config: { publicSiteUrl: 'https://glow-home.ir', callbackUrl: 'https://pay.glow-home.ir/api/verify', zarinpal: { mode: 'sandbox' } },
      db: {
        fetchProductsBySlugs: async () => [gisoo],
        fetchActiveCampaigns: async () => [],
        fetchPackagingFees: async () => FEES,
        nextOrderCode: async () => 'GH-1020',
        createOrder: async (o, items) => (orders.push({ ...o, items }), { id: 'o1', code: o.code }),
        setAuthority: async () => {},
        markFailed: async () => {},
      },
      zarinpal: { startPayUrl: (a) => 'https://sandbox.zarinpal.com/pg/StartPay/' + a, requestPayment: async (args) => ((requested = args), 'S' + '0'.repeat(35)) },
      logger: () => {},
    });
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise((r) => server.once('listening', r));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://glow-home.ir' },
      body: JSON.stringify({
        customer: { name: 'سارا', phone: '+989121234567', city, address: 'خیابان ولیعصر، کوچه ۱۲، پلاک ۳', postcode: '' },
        items: CART,
        packaging_fee: 0, // ignored
        fees: [], // ignored
        total: 1, // ignored
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(requested.amount, rial);
    assert.equal(orders[0].total, total);
    assert.equal(orders[0].payment_amount_rial, rial);
    assert.equal(requested.amount, orders[0].total * 10, 'the bank amount is the order total');
    assert.deepEqual(orders[0].items.at(-1), line);
    assert.equal(orders[0].items.length, 2);
  });
}

// ---- storefront ------------------------------------------------------------------------------

function storefront(city) {
  const fnSrc = (name) => appJs.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`))[0];
  const state = { cart: { [CART[0].cartKey]: 1 }, appliedCode: null, ship: 'tipax', form: { city } };
  const nodes = { fees: [{ innerHTML: 'old' }], total: [{ textContent: 'old' }, { textContent: 'old' }] };
  const code = [
    block(appJs),
    appJs.match(/const money = [^\n]*\n/)[0],
    ...['normalizePersianText', 'shippingMethodForCity', 'totals', 'feeRowsHtml', 'shipOptionsHtml', 'shipRowHtml', 'shipHintHtml', 'refreshSummaryTotals'].map(fnSrc),
    'return { totals, feeRowsHtml, refreshSummaryTotals };',
  ].join('\n');
  const fns = new Function(
    'state', 'cartLineData', 'DISCOUNT_CODES', 'SHIPPING', 'FREE_SHIP_OVER', 'FA', 'esc', '$$', 'PACKAGING_FEES',
    code
  )(
    state,
    () => ({ price: 15450000 }),
    {},
    [{ id: 'peyk', label: 'پیک تهران', cost: 90000, payAtDoor: true }, { id: 'tipax', label: 'تیپاکس', cost: 0, payAtDoor: true }],
    3000000,
    (s) => String(s).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]),
    (s) => String(s),
    (sel) => (sel === '[data-sum="fees"]' ? nodes.fees : sel === '[data-sum="total"]' ? nodes.total : []),
    FEES
  );
  return { ...fns, state, nodes };
}

test('checkout summary: «هزینه بسته‌بندی» ۱۵۰٬۰۰۰ in Tehran, ۲۵۰٬۰۰۰ elsewhere, in the total; none before a city', () => {
  const out = storefront('اصفهان');
  const t = out.totals();
  assert.equal(t.total, 15700000);
  assert.equal(out.feeRowsHtml(t), '<div class="sum-row"><span>هزینه بسته‌بندی</span><span>۲۵۰٬۰۰۰ تومان</span></div>');
  for (const city of ['تهران', 'Tehran', 'تهران‌', 'شهر تهران']) {
    const sf = storefront(city);
    assert.equal(sf.totals().total, 15600000, city);
    assert.equal(sf.feeRowsHtml(sf.totals()), '<div class="sum-row"><span>هزینه بسته‌بندی</span><span>۱۵۰٬۰۰۰ تومان</span></div>', city);
  }
  const none = storefront('');
  assert.equal(none.totals().total, 15450000);
  assert.equal(none.feeRowsHtml(none.totals()), '', 'empty city: no line until a city is chosen');
});

test('typing the city updates the summary in place (fee rows, totals) — the form is never re-rendered', () => {
  const sf = storefront('');
  sf.state.form.city = 'کرج';
  sf.refreshSummaryTotals();
  assert.match(sf.nodes.fees[0].innerHTML, /هزینه بسته‌بندی/);
  assert.deepEqual(sf.nodes.total.map((n) => n.textContent), ['۱۵٬۷۰۰٬۰۰۰ تومان', '۱۵٬۷۰۰٬۰۰۰ تومان']);
  sf.state.form.city = 'تهران';
  sf.refreshSummaryTotals();
  assert.match(sf.nodes.fees[0].innerHTML, /<span>هزینه بسته‌بندی<\/span><span>۱۵۰٬۰۰۰ تومان<\/span>/);
  assert.deepEqual(sf.nodes.total.map((n) => n.textContent), ['۱۵٬۶۰۰٬۰۰۰ تومان', '۱۵٬۶۰۰٬۰۰۰ تومان']);
  sf.state.form.city = 'كرج'; // Arabic ك: still another city
  sf.refreshSummaryTotals();
  assert.match(sf.nodes.fees[0].innerHTML, /۲۵۰٬۰۰۰ تومان/);
  assert.deepEqual(sf.nodes.total.map((n) => n.textContent), ['۱۵٬۷۰۰٬۰۰۰ تومان', '۱۵٬۷۰۰٬۰۰۰ تومان']);
  sf.state.form.city = '';
  sf.refreshSummaryTotals();
  assert.equal(sf.nodes.fees[0].innerHTML, '');

  // The guarantee: refreshSummaryTotals only writes into [data-sum] summary
  // hooks (courier options, «ارسال» row, note, fee rows, totals) — none of
  // them contains a form field, so the city input and its cursor stay — and
  // neither it nor the #city input handler calls render().
  const refresh = appJs.match(/function refreshSummaryTotals\(\) \{[\s\S]*?\n}\n/)[0];
  const selectors = [...refresh.matchAll(/\$\$\('([^']*)'\)/g)].map((m) => m[1]);
  assert.deepEqual(selectors, ['[data-sum="ship-options"]', '[data-sum="ship-row"]', '[data-sum="ship-hint"]', '[data-sum="fees"]', '[data-sum="total"]']);
  assert.doesNotMatch(refresh, /render\(|innerHTML = .*<input|getElementById/);
  const handler = appJs.match(/document\.addEventListener\('input', \(e\) => \{\n  if \(e\.target\.id !== 'city' \|\| state\.route !== 'checkout'\) return;[\s\S]*?\n\}\);\n/)[0];
  assert.match(handler, /refreshSummaryTotals\(\);/);
  assert.doesNotMatch(handler.replace(/\/\/[^\n]*/g, ''), /render\(\)/);
  // (the input handler is run for real, with the cursor field, in checkout-city.test.js)

  // cart, checkout and the mobile bar all carry the hooks
  assert.equal((appJs.match(/<div data-sum="fees">\$\{feeRowsHtml\(t\)\}<\/div>/g) || []).length, 2);
  assert.equal((appJs.match(/data-sum="total">\$\{money\(t\.total\)\}/g) || []).length, 3);
});

test('admin best sellers count products only, not the fee line', () => {
  assert.match(adminJs, /\.not\('product_id', 'is', null\) \/\/ fee lines/);
});
