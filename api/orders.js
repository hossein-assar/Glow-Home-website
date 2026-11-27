// POST /api/orders — retired: refuses every order.
//
// This endpoint used to create «کارت به کارت» orders (and, with
// ONLINE_PAYMENT switched off in data.js, every order) straight into the
// database. Card-to-card no longer places an order at all: checkout asks the
// customer to contact the shop instead (see payByContactHtml() in app.js).
// The only way to order on the site is online payment, which goes to the
// payment server (payment-server/, POST /api/checkout) and never here.
//
// The browser never sent a payment method, so this endpoint could not tell a
// card-to-card order from any other: it refuses them all, before reading the
// body, touching the database or sending any email.
//
// The pricing helpers below are kept as the third hand-copied set of the
// shop's rules (with data.js and payment-server/src/pricing.js) — `npm test`
// in payment-server/ checks the copies still match.

const RETIRED_ERROR =
  'ثبت سفارش از این مسیر انجام نمی‌شود. برای خرید از «پرداخت آنلاین» در صفحه‌ی تکمیل خرید استفاده کنید؛ برای پرداخت کارت به کارت از طریق واتساپ، تلگرام یا اینستاگرام به ما پیام بدهید.';

// Mirrors data.js — kept in sync by hand since this is server-side business
// logic, not sensitive data, and duplicating it here avoids needing a build
// step to share code between the browser bundle and this function.
//
// Only two methods exist: which one applies is decided entirely by شهر (see
// shippingMethodForCity below) — پست پیشتاز was retired because the
// Tehran/non-Tehran rule left no city that could ever reach it.
//
// Both are payAtDoor — the courier/carrier collects in cash, so neither
// cost is added to the site's charged total (see freeShip/shipCost
// below), which already excludes a payAtDoor method from ever being
// "free" too (no separate neverFree flag needed for that).
const SHIPPING = {
  peyk: { label: 'پیک تهران', cost: 90000, payAtDoor: true },
  tipax: { label: 'تیپاکس', cost: 0, payAtDoor: true },
};
const FREE_SHIP_OVER = 3000000;
// ⚠ SHIPPING, FREE_SHIP_OVER and DISCOUNT_CODES are also copied in
// payment-server/src/pricing.js (online payment) and data.js. Change all
// three together. `npm test` in payment-server/ fails if they differ.
const DISCOUNT_CODES = {}; // none for now — see data.js

function normalizePersianText(s) {
  return String(s ?? '')
    .replace(/[‌‎‏]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک');
}

// ---- City fees (shared rule) -------------------------------------------------
// ⚠ This block is identical in app.js, api/orders.js and
// payment-server/src/pricing.js (`npm test` in payment-server/ checks it).
// Amounts in Toman. The two packaging amounts are set by the shop in the
// admin «تنظیمات» tab (table shop_settings: packaging_fee_tehran,
// packaging_fee_other) and passed in as { tehran, other } — no amount is
// written in the code. Tehran's amount applies in Tehran, the other one
// everywhere else, decided from the city alone. A fee of 0 adds no line
// (no fee at all). Above 0 it is on the bill: the free-shipping threshold
// never waives it, and it is added after every discount and never
// discounted; delivery itself stays pay-at-door. Each fee is stored as its
// own order line (order_items, no product), so an order keeps the fee it
// was placed with. Outside Tehran the courier is always Tipax, so
// TIPAX_EXTRA_FEE_TOMAN applies to the same orders — it is OFF (0) until
// confirmed.
const PACKAGING_FEE_MAX_TOMAN = 1000000;
const TIPAX_EXTRA_FEE_TOMAN = 0;
const PACKAGING_FEE_LABEL = 'هزینه بسته‌بندی';
const TIPAX_EXTRA_FEE_LABEL = 'هزینه اضافه تیپاکس';
const TEHRAN_NAMES = ['تهران', 'tehran', 'teheran'];

/** True for «تهران» in any spelling the city field can hold: ي/ك variants,
 * extra spaces, half-spaces, «Tehran», «شهر تهران», «تهران - ونک»,
 * «تهران، ونک», «تهران (ونک)». */
function isTehranCity(rawCity) {
  const city = normalizePersianText(rawCity).toLowerCase().replace(/^شهر\s+/, '');
  return TEHRAN_NAMES.includes(city.split(/\s*[-–—,،(/]\s*/)[0].trim());
}

/** One packaging amount: a whole number of Toman from 0 to
 * PACKAGING_FEE_MAX_TOMAN (a bigint column may arrive as a digit string),
 * else null. */
function packagingFeeAmount(v) {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : v;
  return Number.isSafeInteger(n) && n >= 0 && n <= PACKAGING_FEE_MAX_TOMAN ? n : null;
}

/** A shop_settings row → { tehran, other }, or null when either amount is
 * missing or not valid (never a guessed amount). */
function packagingFeesFrom(row) {
  if (!row || typeof row !== 'object') return null;
  const tehran = packagingFeeAmount(row.packaging_fee_tehran);
  const other = packagingFeeAmount(row.packaging_fee_other);
  return tehran == null || other == null ? null : { tehran, other };
}

/** The fees a city adds to the bill, as [{ label, amount }]: the packaging
 * fee (packagingFees.tehran in Tehran, packagingFees.other everywhere else)
 * when above 0 and, outside Tehran, the Tipax extra. None for an empty city
 * (the payment server rejects an empty city). Throws without valid amounts. */
function cityFees(rawCity, packagingFees) {
  const tehranFee = packagingFeeAmount(packagingFees && packagingFees.tehran);
  const otherFee = packagingFeeAmount(packagingFees && packagingFees.other);
  if (tehranFee == null || otherFee == null) throw new Error('cityFees: packaging fees { tehran, other } are required');
  if (!normalizePersianText(rawCity)) return [];
  const tehran = isTehranCity(rawCity);
  const fees = [];
  const packaging = tehran ? tehranFee : otherFee;
  if (packaging > 0) fees.push({ label: PACKAGING_FEE_LABEL, amount: packaging });
  if (!tehran && TIPAX_EXTRA_FEE_TOMAN > 0) fees.push({ label: TIPAX_EXTRA_FEE_LABEL, amount: TIPAX_EXTRA_FEE_TOMAN });
  return fees;
}
// ---- end of city fees ----------------------------------------------------------

// ---- Campaign discounts (shared rule) -------------------------------------------
// ⚠ This block is identical in app.js, admin/admin.js, api/orders.js and
// payment-server/src/pricing.js (`npm test` in payment-server/ checks it).
// A campaign (table discount_campaigns, edited in the admin «تخفیف‌ها» tab)
// takes a whole percent (1–90) off every size and every shade of the
// products it covers: all of them, some collections, or chosen products
// (by slug). Each unit price is discounted on its own and rounded to the
// nearest 1,000 Toman; fees are never discounted. Two campaigns on one
// product never stack: the larger percent wins (on a tie, the first one).
// Active = switched on and starts_at ≤ now < ends_at (an empty date is no
// limit); the payment server decides with its own clock.
const DISCOUNT_MAX_PERCENT = 90;
const DISCOUNT_ROUND_TOMAN = 1000;
const DISCOUNT_SCOPES = ['all', 'collections', 'products'];

/** True when campaign c is valid and running at `now` (ms). now == null
 * skips the dates (the storefront: its database read returns only running
 * campaigns, and the visitor's clock may be wrong). */
function campaignIsActive(c, now) {
  if (!c || c.enabled !== true || !DISCOUNT_SCOPES.includes(c.scope)) return false;
  const percent = Number(c.percent);
  if (!Number.isInteger(percent) || percent < 1 || percent > DISCOUNT_MAX_PERCENT) return false;
  if (now == null) return true;
  const start = c.starts_at ? Date.parse(c.starts_at) : null;
  const end = c.ends_at ? Date.parse(c.ends_at) : null;
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  return (start == null || start <= now) && (end == null || now < end);
}

/** True when campaign c covers product p ({ slug, collection }). */
function campaignCovers(c, p) {
  if (c.scope === 'all') return true;
  if (c.scope === 'collections') return Array.isArray(c.collections) && c.collections.includes(p.collection);
  if (c.scope === 'products') return Array.isArray(c.product_slugs) && c.product_slugs.includes(p.slug);
  return false;
}

/** The covering campaign with the largest percent, or null. `campaigns`
 * must already be the active ones. */
function bestCampaignFor(p, campaigns) {
  let best = null;
  for (const c of Array.isArray(campaigns) ? campaigns : []) {
    if (campaignCovers(c, p) && (!best || Number(c.percent) > Number(best.percent))) best = c;
  }
  return best;
}

/** price less percent, rounded to the nearest DISCOUNT_ROUND_TOMAN, never
 * below DISCOUNT_ROUND_TOMAN nor above price. An unpriced (0, missing,
 * not a whole number) price is returned as it is. */
function discountedPrice(price, percent) {
  if (!Number.isSafeInteger(price) || price <= 0) return price;
  const pct = Math.min(DISCOUNT_MAX_PERCENT, Math.max(0, Math.floor(Number(percent) || 0)));
  const rounded = Math.round((price * (100 - pct)) / 100 / DISCOUNT_ROUND_TOMAN) * DISCOUNT_ROUND_TOMAN;
  return Math.min(price, Math.max(DISCOUNT_ROUND_TOMAN, rounded));
}

/** One unit at listPrice under campaign c (or none): { price, listPrice,
 * campaign } — campaign is null when nothing comes off. */
function applyCampaign(listPrice, c) {
  const price = c ? discountedPrice(listPrice, c.percent) : listPrice;
  if (!c || !(price < listPrice)) return { price: listPrice, listPrice, campaign: null };
  return { price, listPrice, campaign: c };
}
// ---- end of campaign discounts ---------------------------------------------------

// Which courier a city gets: پیک in Tehran, تیپاکس everywhere else.
function shippingMethodForCity(rawCity) {
  return isTehranCity(rawCity) ? 'peyk' : 'tipax';
}

function parseCartKey(key) {
  const parts = String(key).split('::');
  const id = parts[0];
  let height = null;
  let colorIndex = null;
  let shade = null;
  for (const part of parts.slice(1)) {
    if (part[0] === 'h') height = Number(part.slice(1));
    if (part[0] === 'c') colorIndex = Number(part.slice(1));
    if (part[0] === 's') shade = part.slice(1);
  }
  return { id, height, colorIndex, shade };
}

// Shades are data (supabase/migration-shade-types.sql): products.shade_types
// lists them in display order as [{key, name_fa, name_en, in_stock}], and
// each size stores the FULL price per shade in variants[].shades
// ({"height": 140, "price": <first shade>, "shades": {"plain": …, "k3x9a": …}}).
// `key` never changes (cart keys use it: "gisoo::h140::splain"); the name
// can. SHADE_TYPES is only the fallback for a row whose shade_types is
// still empty (the three original types, by the keys in its variants).
// ⚠ shadeTypesOf and shadeLine are the same in app.js (shadeTypesOf),
// admin/admin.js (shadeTypesOf), api/orders.js and
// payment-server/src/pricing.js — `npm test` in payment-server/ checks.
const SHADE_TYPES = { plain: 'شید ساده', embroidered: 'شید گلدوزی', macrame: 'شید مکرومه' };

function hasShadeTypes(p) {
  return Array.isArray(p.variants) && p.variants.some((v) => v && v.shades && typeof v.shades === 'object');
}

function shadeTypesOf(p) {
  const stored = Array.isArray(p.shade_types) ? p.shade_types : [];
  if (stored.length) {
    return stored
      .filter((t) => t && typeof t.key === 'string' && /^[a-z][a-z0-9]{0,31}$/.test(t.key) && String(t.name_fa ?? '').trim())
      .map((t) => ({ key: t.key, name_fa: String(t.name_fa).trim(), name_en: String(t.name_en ?? '').trim(), in_stock: t.in_stock !== false }));
  }
  const variants = Array.isArray(p.variants) ? p.variants : [];
  return Object.keys(SHADE_TYPES)
    .filter((k) => variants.some((v) => v && v.shades && typeof v.shades === 'object' && Object.prototype.hasOwnProperty.call(v.shades, k)))
    .map((k) => ({ key: k, name_fa: SHADE_TYPES[k], name_en: '', in_stock: true }));
}

function shadeLine(p, height, shade) {
  const v = height == null ? null : p.variants.find((x) => x && x.shades && x.height === height);
  const type = shade == null ? null : shadeTypesOf(p).find((t) => t.key === shade);
  if (!v || !type || !Object.prototype.hasOwnProperty.call(v.shades, shade)) {
    return { error: `اندازه یا نوع شید «${p.name_fa}» در سبد شما دیگر معتبر نیست. لطفاً آن را از سبد حذف کنید و دوباره انتخاب کنید.` };
  }
  if (!type.in_stock) return { error: `«${p.name_fa}» با «${type.name_fa}» فعلاً موجود نیست. لطفاً شید دیگری انتخاب کنید.` };
  const price = Number(v.shades[shade]);
  if (!Number.isSafeInteger(price) || price <= 0) return { error: `قیمت «${p.name_fa}» هنوز مشخص نشده است.` };
  return { price, label: `${p.name_fa} (${v.height} سانتی‌متر) — ${type.name_fa}` };
}

// The complete size list of a product without shade types: its `variants`,
// plus the base size (height_cm + products.price) first when no variant has
// that height. Older rows store only the *other* sizes in `variants` (the
// schema once described it that way), so «مهتاب», base 40 / variants [50],
// is two sizes, not one. Shade-type products and products with no variants
// are returned unchanged — their sizes are exactly what is stored.
// ⚠ Same function in app.js, admin/admin.js, api/orders.js and
// payment-server/src/pricing.js; `npm test` in payment-server/ checks them.
function withBaseSize(variants, baseHeight, basePrice) {
  const list = Array.isArray(variants) ? variants : [];
  if (!list.length || list.some((v) => v && v.shades && typeof v.shades === 'object')) return list;
  const price = Number(basePrice);
  if (!Number.isSafeInteger(baseHeight) || baseHeight < 0 || !Number.isSafeInteger(price) || price <= 0) return list;
  if (list.some((v) => v && v.height === baseHeight)) return list;
  return [{ height: baseHeight, price }, ...list];
}

// Strict, same as sizeLine in payment-server/src/pricing.js: a key naming a
// height must name one of withBaseSize()'s sizes, or it is rejected; no
// height is the base size. Returns { price, label } or { error }.
function sizeLine(p, height) {
  if (height == null) return { price: p.price, label: p.name_fa };
  const v = withBaseSize(p.variants, p.height_cm, p.price).find((x) => x && x.height === height);
  if (!v) return { error: `اندازه‌ی «${p.name_fa}» در سبد شما دیگر معتبر نیست. لطفاً آن را از سبد حذف کنید و دوباره انتخاب کنید.` };
  return { price: Number(v.price), label: `${p.name_fa} (${v.height} سانتی‌متر)` };
}

module.exports = (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }
  res.status(410).json({ ok: false, error: RETIRED_ERROR });
};

// Pricing helpers, exposed only so payment-server's tests can check this copy.
module.exports.parseCartKey = parseCartKey;
module.exports.shadeLine = shadeLine;
module.exports.hasShadeTypes = hasShadeTypes;
module.exports.SHADE_TYPES = SHADE_TYPES;
module.exports.shadeTypesOf = shadeTypesOf;
module.exports.withBaseSize = withBaseSize;
module.exports.sizeLine = sizeLine;
module.exports.cityFees = cityFees;
module.exports.packagingFeesFrom = packagingFeesFrom;
module.exports.PACKAGING_FEE_MAX_TOMAN = PACKAGING_FEE_MAX_TOMAN;
module.exports.shippingMethodForCity = shippingMethodForCity;
module.exports.campaignIsActive = campaignIsActive;
module.exports.campaignCovers = campaignCovers;
module.exports.bestCampaignFor = bestCampaignFor;
module.exports.discountedPrice = discountedPrice;
module.exports.applyCampaign = applyCampaign;
module.exports.DISCOUNT_MAX_PERCENT = DISCOUNT_MAX_PERCENT;
module.exports.RETIRED_ERROR = RETIRED_ERROR;
