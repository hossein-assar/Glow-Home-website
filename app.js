/* ==========================================================================
   Glow Home — front-end prototype.
   No backend: nothing is sent, charged or stored on a server. Placing an
   order generates an order code locally and clears the cart.
   ========================================================================== */

/* ---- Helpers ------------------------------------------------------------ */

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩'; // Arabic-Indic — some keyboards/OSes produce these instead of ۰-۹

/** Convert Latin digits to Persian digits. */
const FA = (s) => String(s).replace(/[0-9]/g, (d) => FA_DIGITS[d]);

/** Convert Persian or Arabic-Indic digits to Latin digits (leaves everything else untouched). */
function toLatinDigits(s) {
  return String(s ?? '').replace(/[۰-۹٠-٩]/g, (d) => {
    const fa = FA_DIGITS.indexOf(d);
    if (fa !== -1) return String(fa);
    return String(AR_DIGITS.indexOf(d));
  });
}

/** Format a toman amount with Persian digits and Persian thousands marks. */
const money = (n) => FA(Number(n).toLocaleString('en-US').replace(/,/g, '٬')) + ' تومان';

/** Digits-only Iranian postal code check: exactly 10 digits after numeral normalization. */
function isValidPostcode(raw) {
  return /^[0-9]{10}$/.test(toLatinDigits(raw).trim());
}

/** Normalized 10-digit postal code (Latin digits) — call only after isValidPostcode() passes. */
function normalizePostcode(raw) {
  return toLatinDigits(raw).trim();
}

/** True if the string has any Persian (۰-۹) or Arabic-Indic (٠-٩) digit.
 * Phone numbers deliberately do NOT get auto-converted from these like
 * postcode does — see containsPersianOrArabicDigits() call sites. */
function containsPersianOrArabicDigits(raw) {
  return /[۰-۹٠-٩]/.test(String(raw ?? ''));
}

/** The checkout phone field shows a fixed "+98" prefix in the UI (the
 * customer only ever types the bare 10-digit subscriber part after it —
 * same "fixed prefix, customer only types the rest" pattern as /track's
 * order-code field, see buildOrderCode()), so this no longer needs to
 * guess between +98/0098/98/0-prefixed or bare input the way it used to.
 * It still tolerates an optional "+98" so it works equally whether it's
 * called on the bare digits or on the reconstructed "+98"+digits form
 * (placeOrder() sends the latter). Expects English digits only — callers
 * must reject Persian/Arabic-Indic digits themselves first
 * (containsPersianOrArabicDigits) rather than have this silently convert
 * them the way postcode's helpers do. */
function iranPhoneSubscriberPart(raw) {
  let v = String(raw ?? '').replace(/\s+/g, '');
  if (v.startsWith('+98')) v = v.slice(3);
  return /^9[0-9]{9}$/.test(v) ? v : null;
}

function isValidIranPhone(raw) {
  return iranPhoneSubscriberPart(raw) !== null;
}

/** Canonical stored format: 09XXXXXXXXX — same fixed prefix, just stored
 * as a leading 0 instead of "+98". Call only after isValidIranPhone() passes. */
function normalizeIranPhone(raw) {
  const sub = iranPhoneSubscriberPart(raw);
  return sub ? '0' + sub : String(raw ?? '').trim();
}

/** Trim, collapse whitespace, drop zero-width/direction marks, and unify the
 * Arabic vs. Persian Yeh/Kaf variants so close variants of a typed city name
 * compare equal (e.g. "تهران "، "ته‌ران" با نویسه‌ی عربی کاف/یاء). */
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

/** The /track order-code field only ever asks for the part after "GH-" —
 * this reconstructs the canonical GH-XXXX form the backend expects. Only
 * whitespace and a leading GH-/gh- prefix are stripped, NOT letters:
 * the normal code is numeric (GH-140001), but api/orders.js has a rare
 * base-36 fallback path (letters included) for when its DB sequence RPC
 * fails, and a customer stuck with one of those still needs to be able to
 * type and look it up. The prefix strip repeats so a doubled-up paste like
 * "GH-GH-140001" still reduces to "GH-140001" rather than "GH-GH-140001".
 * Returns '' if nothing was left to track. */
function buildOrderCode(raw) {
  const v = String(raw ?? '')
    .replace(/\s+/g, '')
    .replace(/^(?:gh-?)+/i, '');
  return v ? 'GH-' + v.toUpperCase() : '';
}

/* ---- Live digit-group formatting (phone / postcode) ----------------------
   Purely a display concern: the fields it's wired to (see the 'input'
   listener near the bottom of the file) always end up storing the plain,
   space-stripped digits in state — isValidIranPhone/normalizeIranPhone,
   isValidPostcode/normalizePostcode, and containsPersianOrArabicDigits all
   keep working exactly as before, unaware any of this exists. */

/** ۰-۹ / ٠-٩ count as digits for grouping purposes same as 0-9, but are
 * never converted here — containsPersianOrArabicDigits() still needs to
 * see them exactly as typed at validation time. */
function isDigitChar(ch) {
  return /[0-9۰-۹٠-٩]/.test(ch);
}

/** Groups a digit array into a space-separated string per `groups` sizes
 * (e.g. [3,3,4] -> "912 345 6789"), and works out where the caret should
 * land given how many digits logically precede it. Pure — no DOM — so the
 * same function formats both the live 'input' handler's result and a
 * plain render()-time display value. */
function groupDigits(digits, digitsBeforeCaret, groups) {
  const totalDigits = groups.reduce((a, b) => a + b, 0);
  const clipped = digits.slice(0, totalDigits);
  const parts = [];
  let i = 0;
  for (const size of groups) {
    if (i >= clipped.length) break;
    parts.push(clipped.slice(i, i + size).join(''));
    i += size;
  }
  const formatted = parts.join(' ');

  let caret = formatted.length;
  if (digitsBeforeCaret <= 0) {
    caret = 0;
  } else {
    let seen = 0;
    for (let j = 0; j < formatted.length; j++) {
      if (isDigitChar(formatted[j])) {
        seen++;
        if (seen === digitsBeforeCaret) {
          caret = j + 1;
          break;
        }
      }
    }
  }
  return { formatted, digits: clipped.join(''), caret };
}

/** For rendering a stored plain-digit value back into a formatted display
 * string (e.g. state.form.phone -> "912 345 6789" for the input's value
 * attribute) — same grouping as the live input handler, just without a
 * caret to place. */
function formatDigitsForDisplay(raw, groups) {
  const digits = Array.from(String(raw ?? '')).filter(isDigitChar);
  return groupDigits(digits, 0, groups).formatted;
}

/** Applies live digit-grouping to a text input as the customer types —
 * called from the delegated 'input' listener below, once per keystroke,
 * on the actual DOM element (never through the app's own render(), which
 * would replace the whole page and lose focus/cursor position). Regroups
 * with spaces per `groups`, keeping the cursor where the customer is
 * actually typing rather than snapping it to the end. Also detects a
 * backspace/delete that only ate an auto-inserted space (the digit count
 * didn't actually change) and removes the digit behind/ahead of it too,
 * so deleting never feels "stuck" on an invisible formatting character.
 * Returns the plain (space-stripped) digits, for the caller to store. */
function applyDigitGrouping(el, groups, inputType) {
  const raw = el.value;
  const caret = el.selectionStart;
  let digitsBeforeCaret = Array.from(raw.slice(0, caret)).filter(isDigitChar).length;
  let digits = Array.from(raw).filter(isDigitChar);

  const prevCount = Number(el.dataset.digitCount || 0);
  if (inputType === 'deleteContentBackward' && digits.length === prevCount && digitsBeforeCaret > 0) {
    digits.splice(digitsBeforeCaret - 1, 1);
    digitsBeforeCaret -= 1;
  } else if (inputType === 'deleteContentForward' && digits.length === prevCount && digitsBeforeCaret < digits.length) {
    digits.splice(digitsBeforeCaret, 1);
  }

  const { formatted, digits: plain, caret: newCaret } = groupDigits(digits, digitsBeforeCaret, groups);
  el.value = formatted;
  el.setSelectionRange(newCaret, newCaret);
  el.dataset.digitCount = String(plain.length);
  return plain;
}

/** Escape text before it goes into innerHTML. */
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ---- Icons (Lucide, stroke-width 2.75) ---------------------------------- */

const ICON_PATHS = {
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  bag: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  instagram:
    '<rect width="20" height="20" x="2" y="2" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37Z"/><path d="M17.5 6.5h.01"/>',
  truck:
    '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
  package:
    '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="m7.5 4.27 9 5.15"/>',
  shield:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  flame:
    '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  card: '<rect width="20" height="14" x="2" y="5" rx="2"/><path d="M2 10h20"/>',
  phone:
    '<path d="M13.83 16.57a1 1 0 0 0 1.21-.3l.36-.47A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.47.35a1 1 0 0 0-.29 1.23 14 14 0 0 0 6.39 6.39"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  menu: '<line x1="4" x2="20" y1="7" y2="7"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="17" y2="17"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
};

function icon(name, cls = 'icon') {
  const d = ICON_PATHS[name];
  if (!d) return '';
  return (
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  );
}

/* ---- Derived catalog -----------------------------------------------------
   ITEMS stays empty until the live Supabase catalog loads — see
   loadProductsFromSupabase() near the bottom of this file. The old catalog in
   data.js is never shown: its names and prices are out of date. */

let OUT = new Set(OUT_OF_STOCK);
let ITEMS = [];
// Running discount campaigns (discount_campaigns, read with the catalog —
// the database returns only the active ones). The payment server reads its
// own copy and decides the price charged; see the shared block above.
let CAMPAIGNS = [];
// The packaging amounts (shop_settings, set in the admin «تنظیمات» tab),
// read with the catalog only to show them — the payment server reads its own
// copy and decides what is charged. 0 (no fee) until they are read.
let PACKAGING_FEES = { tehran: 0, other: 0 };

function buildItems() {
  OUT = new Set(OUT_OF_STOCK);
  ITEMS = PRODUCTS.map((p) => {
    const heightFa =
      p.height === HEIGHT_UNKNOWN ? 'ارتفاع نامشخص' : p.height === 0 ? 'ست' : FA(p.height) + ' سانتی‌متر';
    const price = PRICE[p.id];
    if (price === undefined) {
      console.warn('[glow] no price for "' + p.id + '" — add it to PRICE in data.js');
    }
    const materialFa = MATERIALS[p.material] || p.material || '';
    const photos = (p.photos && p.photos.length ? p.photos : [p.photo_url || 'images/' + p.id + '.jpg']).map(
      proxiedPhotoUrl
    );
    // The campaign giving this product the largest discount (or null). The
    // base price and every size/shade price go through saleOf() with it.
    const campaign = bestCampaignFor({ slug: p.id, collection: p.col }, CAMPAIGNS);
    const sale = applyCampaign(price ?? 0, campaign);
    return {
      ...p,
      price: sale.price,
      priceFa: money(sale.price),
      listPrice: price ?? 0,
      campaign,
      provisional: PROVISIONAL[p.id] ?? PRICES_ARE_PROVISIONAL,
      heightFa,
      materialFa,
      meta: heightFa + ' · ' + materialFa,
      colFa: COLLECTIONS[p.col].fa,
      colEn: COLLECTIONS[p.col].en,
      img: photos[0],
      photos,
      subcategory: p.subcategory || null,
      style: p.style || null,
      variants: withBaseSize(p.variants, p.height, price ?? 0),
      colors: Array.isArray(p.colors) ? p.colors : [],
      inStock: !OUT.has(p.id),
    };
  });
}

const byId = (id) => ITEMS.find((p) => p.id === id);

/** One unit of product p at listPrice (a size's or a shade's own price),
 * after p's campaign: { price, listPrice, campaign }. */
function saleOf(p, listPrice) {
  return applyCampaign(Number(listPrice), (p && p.campaign) || null);
}

/** «٪۲۰ تخفیف» for a sale with a campaign, else ''. */
function saleBadgeHtml(sale) {
  return sale.campaign ? `<span class="sale-badge">٪${FA(sale.campaign.percent)} تخفیف</span>` : '';
}

/** A price: the new one in <b>, the old one struck through and the badge
 * when a campaign takes something off; else just the price. */
function salePriceHtml(sale) {
  if (!sale.campaign) return `<b>${money(sale.price)}</b>`;
  return `<s class="price-was" aria-label="قیمت قبل">${money(sale.listPrice)}</s><b>${money(sale.price)}</b>${saleBadgeHtml(sale)}`;
}

/* ---- State -------------------------------------------------------------- */

const STORE_KEY = 'glowhome.v1';

function loadStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch {
    return {};
  }
}

function saveStore() {
  try {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({ cart: state.cart, favs: state.favs, seq: state.seq })
    );
  } catch {
    /* private mode — the prototype still works, it just won't persist */
  }
}

const saved = loadStore();

const state = {
  route: 'home',
  param: null,
  filter: 'all',
  subFilter: 'all',
  styleFilter: 'all',
  sort: 'catalog',
  query: '',
  qty: 1,
  cart: saved.cart || {},
  favs: saved.favs || {},
  seq: saved.seq || 140000,
  code: '',
  appliedCode: null,
  codeMsg: '',
  ship: 'peyk', // placeholder until a city is entered — syncShippingToCity() then takes over
  pay: 'gateway',
  form: { name: '', phone: '', city: '', cityChoice: '', address: '', postcode: '', note: '' },
  // Per-field checkout errors (point 4) — kept separate from `error` below,
  // which stays for failures with no single field to attach to (empty
  // cart, network/server errors).
  formErrors: { name: '', phone: '', city: '', address: '', postcode: '' },
  error: '',
  faqOpen: 0,
  catalog: 'loading', // 'loading' | 'ready' | 'error' — see loadProductsFromSupabase()
  snappPayOpen: false, // checkout's اسنپ‌پی banner accordion — not persisted, resets each page load
  trackCode: '',
  trackPhone: '',
  trackLoading: false, // true while /api/track-order is in flight
  trackError: '',
  trackData: null, // { code, status, items, total, createdAt } from a matched lookup
  paymentResult: null, // { code, ok } for the informational #/payment/<code>/<ok|failed> page
  contact: { name: '', phone: '', msg: '', website: '' }, // website = hidden honeypot field
  contactSent: false,
  contactError: '',
  contactSending: false, // true while /api/contact is in flight
  menuOpen: false, // the hamburger's menu panel — applied to the header's nodes by applyMenu(), never through render()
  lightbox: null, // { id, index } while the full-screen photo popup is open
  selectedHeight: null, // chosen size on a product page with variants
  selectedColorIndex: 0, // chosen color on a product page with colors
  selectedShade: null, // chosen shade key on a product page with shades; null = the size's first available one
  placingOrder: false, // true while the payment server's /api/checkout is in flight
};

/* ---- Cart maths --------------------------------------------------------- */

function cartCount() {
  return Object.values(state.cart).reduce((a, b) => a + b, 0);
}

/** Cart keys are either a plain slug ("lale"), or for a product with size
 * and/or color choices, the slug plus "::h<height>" and/or "::c<colorIndex>"
 * so two different sizes/colors of the same product sit in the cart as
 * distinct, correctly-labelled lines instead of colliding. A product with
 * shade types (گیسو, دفرمه) also gets "::s<shade>", e.g. "gisoo::h140::splain". */
function parseCartKey(key) {
  const parts = key.split('::');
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

/** Shades are data, edited in the admin (supabase/migration-shade-types.sql):
 * p.shade_types lists them in display order as {key, name_fa, name_en,
 * in_stock}, and each size stores the FULL price per shade key in
 * variants[].shades. A size offers only the shades in its own map; an
 * unavailable one is shown but can't be chosen. SHADE_TYPES is only the
 * fallback for a row whose shade_types is still empty.
 * ⚠ shadeTypesOf is the same in admin/admin.js, api/orders.js and
 * payment-server/src/pricing.js; `npm test` in payment-server/ checks. */
const SHADE_TYPES = { plain: 'شید ساده', embroidered: 'شید گلدوزی', macrame: 'شید مکرومه' };

function hasShadeTypes(p) {
  return !!(p.variants && p.variants.some((v) => v && v.shades && typeof v.shades === 'object'));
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

/** The shades a size offers, in display order (available or not). */
function sizeShadesOf(p, variant) {
  return variant && variant.shades ? shadeTypesOf(p).filter((t) => Object.prototype.hasOwnProperty.call(variant.shades, t.key)) : [];
}

/** The size's first available shade key, or null when none is available. */
function defaultShade(p, height) {
  const v = (p.variants || []).find((x) => x && x.shades && x.height === height);
  const t = sizeShadesOf(p, v).find((x) => x.in_stock);
  return t ? t.key : null;
}

/** The complete size list of a product without shade types: its variants,
 * plus the base size (height + price) first when no variant has that height.
 * Older rows store only the *other* sizes, so «مهتاب», base 40 / variants
 * [50], is two sizes and gets a size picker. Shade-type products and products
 * with no variants are unchanged. Applied once in buildItems(), so the picker,
 * cards, cart keys and cartLineData() all see the same list.
 * ⚠ Same function in admin/admin.js, api/orders.js and payment-server. */
function withBaseSize(variants, baseHeight, basePrice) {
  const list = Array.isArray(variants) ? variants : [];
  if (!list.length || list.some((v) => v && v.shades && typeof v.shades === 'object')) return list;
  const price = Number(basePrice);
  if (!Number.isSafeInteger(baseHeight) || baseHeight < 0 || !Number.isSafeInteger(price) || price <= 0) return list;
  if (list.some((v) => v && v.height === baseHeight)) return list;
  return [{ height: baseHeight, price }, ...list];
}

/** The variant, shade and its price for a product with shades, or null when
 * the height or shade isn't a stored option (an old key, a deleted shade).
 * An unavailable shade still resolves — the line stays in the cart and the
 * payment server refuses it with a clear message, like an out-of-stock item. */
function shadeOption(p, height, shade) {
  const v = p.variants.find((x) => x && x.shades && x.height === height);
  const type = shade == null ? null : shadeTypesOf(p).find((t) => t.key === shade);
  if (!v || !type || !Object.prototype.hasOwnProperty.call(v.shades, shade)) return null;
  return { variant: v, price: Number(v.shades[shade]), type };
}

/** Resolve a cart key back to full product info, swapping in the chosen
 * variant's height/price and/or color when the key encodes them. */
function cartLineData(key) {
  const { id, height, colorIndex, shade } = parseCartKey(key);
  const p = byId(id);
  if (!p) return null;

  let line = { ...p, cartKey: key };
  let listPrice = p.listPrice ?? p.price;

  if (hasShadeTypes(p)) {
    // Strict, same as the server: an old key without a valid shade/size
    // is not a line we can price (it is dropped after the catalog loads).
    const o = shadeOption(p, height, shade);
    if (!o) return null;
    const heightFa = FA(o.variant.height) + ' سانتی‌متر';
    listPrice = o.price;
    line = { ...line, height: o.variant.height, heightFa, shadeFa: o.type.name_fa };
  } else if (height != null) {
    // Strict, same as both servers: a height that isn't one of the sizes (a
    // removed size, or any height on a product with no sizes) can't be priced.
    const v = (p.variants || []).find((x) => x.height === height);
    if (!v) return null;
    const heightFa = v.height === 0 ? 'ست' : FA(v.height) + ' سانتی‌متر';
    listPrice = v.price;
    line = { ...line, height: v.height, heightFa };
  }
  // This size/shade's own price, then the product's campaign on it.
  line.sale = saleOf(p, listPrice);
  line.listPrice = line.sale.listPrice;
  line.price = line.sale.price;
  line.priceFa = money(line.sale.price);

  if (colorIndex != null && p.colors && p.colors[colorIndex] != null) {
    line.color = p.colors[colorIndex];
  }

  line.meta =
    line.heightFa +
    (line.shadeFa ? ' · ' + line.shadeFa : '') +
    ' · ' +
    line.materialFa +
    (line.color ? ' · ' + line.color : '');
  return line;
}

/** The cart key a product's own "افزودن به سبد" button should use — plain id
 * normally, or with a ::h/::c suffix when the product has size and/or color
 * choices (so even the default choice is tracked distinctly). */
function cartKeyFor(p, height = p.height, colorIndex = 0, shade = hasShadeTypes(p) ? defaultShade(p, height) : null) {
  let key = p.id;
  if (p.variants && p.variants.length) key += '::h' + height;
  if (p.colors && p.colors.length > 1) key += '::c' + colorIndex;
  if (hasShadeTypes(p) && shade != null) key += '::s' + shade;
  return key;
}

/** The key a product card's own "افزودن به سبد" adds: the base size, plus
 * its first available shade for a product with shades. null when that isn't
 * a stored option (or no shade is available), so the card opens the product
 * page instead of adding a line the cart would drop. */
function cardCartKey(p) {
  const key = cartKeyFor(p);
  return hasShadeTypes(p) && !cartLineData(key) ? null : key;
}

/** Which SHIPPING id is the only valid choice for a given city — 'peyk' for
 * Tehran, 'tipax' for anywhere else, or null if city isn't filled in yet
 * (nothing forced until then). See PROJECT_CONTEXT.md's shipping note. */
function shippingMethodForCity(rawCity) {
  if (!normalizePersianText(rawCity)) return null;
  return isTehranCity(rawCity) ? 'peyk' : 'tipax';
}

/** Keep state.ship in lock-step with whatever shippingMethodForCity(city)
 * currently says — called wherever state.form.city can change, so a city
 * edit after a shipping method was already picked overrides it rather than
 * leaving a stale, now-invalid method selected. */
function syncShippingToCity() {
  const forced = shippingMethodForCity(state.form.city);
  if (forced) state.ship = forced;
}

/** One pure check per checkout field, all keyed the same as state.form /
 * state.formErrors — reused by the live per-field (blur) validation and by
 * placeOrder()'s full re-check on submit, so the two can never drift into
 * different rules. Returns '' when the field is valid. */
const FIELD_VALIDATORS = {
  name: (f) => (f.name.trim() ? '' : 'نام و نام خانوادگی را وارد کنید.'),
  phone: (f) => {
    if (containsPersianOrArabicDigits(f.phone)) return 'لطفاً شماره موبایل را با اعداد انگلیسی وارد کنید.';
    return isValidIranPhone(f.phone) ? '' : 'شماره موبایل معتبر نیست. مثال: 9121234567';
  },
  city: (f) => {
    if (!f.cityChoice) return 'شهر را انتخاب کنید.';
    if (f.cityChoice === 'other' && !f.city.trim()) return 'نام شهر را وارد کنید.';
    return '';
  },
  address: (f) => (f.address.trim().length >= 10 ? '' : 'نشانی را کامل‌تر بنویسید.'),
  postcode: (f) => {
    if (!f.postcode.trim()) return ''; // optional — nullable column, matches placeOrder()'s existing rule
    return isValidPostcode(f.postcode) ? '' : 'کد پستی باید دقیقاً ۱۰ رقم باشد.';
  },
};

/** Runs one field's validator against the live state.form and updates its
 * state.formErrors slot in place. Call after render() so the message shows. */
function validateCheckoutField(key) {
  const fn = FIELD_VALIDATORS[key];
  if (fn) state.formErrors[key] = fn(state.form);
}

function totals() {
  const rows = Object.keys(state.cart)
    .map((key) => {
      const p = cartLineData(key);
      if (!p) return null;
      const qty = state.cart[key];
      return { ...p, qty, line: p.price * qty, listLine: (p.listPrice ?? p.price) * qty };
    })
    .filter(Boolean);

  // «جمع کالاها» at list prices; «تخفیف» is what the campaigns (and a code,
  // if one ever exists) take off. A code applies to the discounted prices,
  // as on the payment server, so the two totals are the same number.
  const subtotal = rows.reduce((s, r) => s + r.listLine, 0);
  const saleSubtotal = rows.reduce((s, r) => s + r.line, 0);
  const campaignDiscount = subtotal - saleSubtotal;
  const rate = state.appliedCode ? DISCOUNT_CODES[state.appliedCode] : 0;
  const codeDiscount = Math.round(saleSubtotal * rate);
  const discount = campaignDiscount + codeDiscount;
  const base = saleSubtotal - codeDiscount;

  const method = SHIPPING.find((s) => s.id === state.ship) || SHIPPING[0];
  // Both پیک and تیپاکس are payAtDoor now, which already excludes a method
  // from ever being "free" on its own — no separate neverFree flag needed
  // (removed; it would've been dead weight now that payAtDoor covers it).
  const freeShip = !method.payAtDoor && base >= FREE_SHIP_OVER;
  const shipCost = method.payAtDoor || freeShip ? 0 : method.cost;

  // Pay-at-door methods are never "free" — the customer still pays the
  // courier, just not through the site. Check payAtDoor before the
  // free-shipping threshold.
  let shipLabel;
  if (method.payAtDoor) shipLabel = 'پس‌کرایه';
  else if (freeShip) shipLabel = 'رایگان';
  else shipLabel = money(method.cost);

  // The packaging fee for the city — Tehran's or everywhere else's amount
  // from shop_settings (see cityFees); none when that amount is 0.
  const fees = cityFees(state.form.city, PACKAGING_FEES);
  const feeTotal = fees.reduce((sum, f) => sum + f.amount, 0);

  return { rows, subtotal, campaignDiscount, codeDiscount, discount, base, method, freeShip, shipCost, shipLabel, fees, total: base + shipCost + feeTotal };
}

/** The «هزینه بسته‌بندی» row(s) of a summary — empty before a city is
 * chosen and whenever the city's packaging amount is 0. */
function feeRowsHtml(t) {
  return t.fees.map((f) => `<div class="sum-row"><span>${esc(f.label)}</span><span>${money(f.amount)}</span></div>`).join('');
}

/** Checkout «روش ارسال»: every courier, the one the city forces selected.
 * The forced method (see shippingMethodForCity) is the only one selectable
 * once a city is entered — everything else is disabled rather than removed,
 * so it's clear *why* it's not an option instead of it just vanishing. */
function shipOptionsHtml(f) {
  const forced = shippingMethodForCity(f.city);
  return `${
    !f.city.trim()
      ? `<div class="ship-hint" style="margin-top:0;margin-bottom:14px">روش ارسال بر اساس شهری که انتخاب می‌کنید تعیین می‌شود.</div>`
      : ''
  }
          <div class="option-stack">
            ${SHIPPING.map((s) => {
              const eligible = !forced || s.id === forced;
              const whyNot = s.id === 'peyk' ? 'فقط برای تهران' : 'فقط برای شهرهای غیر از تهران';
              return `
              <button class="option" data-act="ship" data-id="${s.id}" role="radio" aria-checked="${state.ship === s.id}" ${eligible ? '' : 'disabled'}>
                <div><b>${esc(s.label)}</b><span>${esc(eligible ? s.note : s.note + ' — ' + whyNot)}</span></div>
                <span class="opt-end">${s.payAtDoor ? 'پس‌کرایه' : money(s.cost)}</span>
              </button>`;
            }).join('')}
          </div>`;
}

/** Checkout summary «ارسال» row. */
function shipRowHtml(t) {
  return `<div class="sum-row"><span>ارسال</span><span class="${t.freeShip ? 'sage' : ''}">${esc(t.shipLabel)}</span></div>`;
}

/** The note under the checkout total: who collects the courier's fee. */
function shipHintHtml(t) {
  return t.method.payAtDoor ? `<div class="ship-hint">هزینه‌ی ${esc(t.method.label)} جداگانه هنگام تحویل پرداخت می‌شود.</div>` : '';
}

/** Updates only the parts of the visible summaries that follow the city
 * (data-sum: couriers, shipping row, hint, fee rows, totals), so the city
 * field can change them while it is being typed in without re-rendering
 * the form or moving the cursor. */
function refreshSummaryTotals() {
  const t = totals();
  $$('[data-sum="ship-options"]').forEach((el) => (el.innerHTML = shipOptionsHtml(state.form)));
  $$('[data-sum="ship-row"]').forEach((el) => (el.innerHTML = shipRowHtml(t)));
  $$('[data-sum="ship-hint"]').forEach((el) => (el.innerHTML = shipHintHtml(t)));
  $$('[data-sum="fees"]').forEach((el) => (el.innerHTML = feeRowsHtml(t)));
  $$('[data-sum="total"]').forEach((el) => (el.textContent = money(t.total)));
}

/** Returns false (and adds nothing) for a product with shade types when the
 * key isn't a stored size + shade — the cart would drop that line. */
function addToCart(id, n = 1) {
  const p = byId(parseCartKey(id).id);
  if (p && !cartLineData(id)) return false;
  state.cart[id] = (state.cart[id] || 0) + n;
  saveStore();
  return true;
}

function setQty(id, q) {
  if (q <= 0) delete state.cart[id];
  else state.cart[id] = q;
  saveStore();
}

/* ---- Routing ------------------------------------------------------------ */

const ROUTES = {
  '': ['home', null],
  shop: ['shop', null],
  cart: ['cart', null],
  checkout: ['checkout', null],
  about: ['about', null],
  contact: ['contact', null],
  faq: ['faq', null],
  track: ['track', null],
};

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [head, param, sub] = raw.split('/');
  if (head === 'c') return ['collection', param || 'lamps', sub ? decodeURIComponent(sub) : null];
  if (head === 'p') return ['product', param];
  if (head === 'payment') return ['payment', param || null, sub || null];
  const hit = ROUTES[head];
  return hit ? [hit[0], param || null] : ['home', null];
}

function go(path, opts = {}) {
  if (opts.reset) state.error = '';
  const target = '#/' + String(path).replace(/^\/+/, '');
  if (location.hash === target) onRouteChange();
  else location.hash = target;
}

function onRouteChange() {
  const [route, param, subParam] = parseHash();
  state.route = route;
  state.param = param;
  state.error = '';

  if (route === 'collection' && COLLECTIONS[param]) {
    if (state.filter !== param) {
      state.subFilter = 'all';
      state.styleFilter = 'all';
    }
    state.filter = param;
    if (subParam) state.subFilter = subParam;
  }
  if (route === 'product') {
    state.qty = 1;
    const p = byId(param);
    state.selectedHeight = p ? p.height : null;
    state.selectedColorIndex = 0;
    state.selectedShade = null;
  }

  // Landing page after ZarinPal (payment-server's /api/verify redirects
  // here). Informational only: the URL is not proof of payment, and /track
  // shows the real status. Only a well-formed order code is ever displayed.
  if (route === 'payment') {
    const code = /^GH-[A-Z0-9]{1,20}$/.test(param || '') ? param : null;
    const ok = subParam === 'ok';
    state.paymentResult = { code, ok };
    if (code) {
      state.trackCode = code.slice(3); // /track only asks for the part after GH-
      state.trackData = null;
      state.trackError = '';
    }
    if (ok) {
      state.cart = {};
      state.appliedCode = null;
      state.code = '';
      state.codeMsg = '';
      saveStore();
    }
  }

  render();
  window.scrollTo({ top: 0 });
}

/* ---- Media component ---------------------------------------------------- */

/**
 * Product image with a designed fallback for pieces that have no photo file.
 * Drop images/<id>.png into the folder and the photo replaces the placeholder
 * with no code change.
 */
function media(p, extraClass = '') {
  return (
    `<div class="media col-${p.col} ${extraClass}">` +
    `<img src="${esc(p.img)}" alt="${esc(p.fa)}" loading="lazy">` +
    `<div class="media-fallback">` +
    `<span class="fb-fa">${esc(p.fa)}</span>` +
    `<span class="fb-note">عکس به‌زودی</span>` +
    `</div></div>`
  );
}

/**
 * Product detail page gallery: the cover photo plus a thumbnail strip when a
 * product has more than one photo. Clicking any of them opens the full-screen
 * lightbox at that photo — see openLightbox() / renderLightbox().
 */
function gallery(p) {
  const photos = p.photos && p.photos.length ? p.photos : [p.img];
  const cover = `
    <button class="media col-${p.col} gallery-cover" data-act="open-lightbox" data-id="${p.id}" data-index="0" aria-label="بزرگ‌نمایی عکس">
      <img src="${esc(photos[0])}" alt="${esc(p.fa)}" loading="lazy">
      <div class="media-fallback">
        <span class="fb-fa">${esc(p.fa)}</span>
        <span class="fb-note">عکس به‌زودی</span>
      </div>
    </button>`;
  if (photos.length < 2) return cover;
  const thumbs = photos
    .map(
      (src, i) => `
    <button class="gallery-thumb" data-act="open-lightbox" data-id="${p.id}" data-index="${i}" aria-label="عکس ${FA(i + 1)}">
      <img src="${esc(src)}" alt="" loading="lazy">
    </button>`
    )
    .join('');
  return `${cover}<div class="gallery-thumbs">${thumbs}</div>`;
}

/**
 * Full-screen photo popup — every photo a product has, opened from the
 * gallery on its product page. Rendered as an overlay appended after the
 * rest of the page (see render()) so it sits on top regardless of route.
 */
function renderLightbox() {
  if (!state.lightbox) return '';
  const p = byId(state.lightbox.id);
  if (!p) return '';
  const photos = p.photos && p.photos.length ? p.photos : [p.img];
  const i = Math.max(0, Math.min(state.lightbox.index, photos.length - 1));

  return `
  <div class="lightbox-overlay" data-act="lightbox-close">
    <button class="lightbox-close" data-act="lightbox-close" aria-label="بستن">${icon('x')}</button>
    <div class="lightbox-stage" data-stop-close="1">
      ${
        photos.length > 1
          ? `<button class="lightbox-nav lightbox-prev" data-act="lightbox-prev" aria-label="عکس قبلی">${icon(
              'chevronRight',
              'icon'
            )}</button>`
          : ''
      }
      <img class="lightbox-img" src="${esc(photos[i])}" alt="${esc(p.fa)} — عکس ${FA(i + 1)}">
      ${
        photos.length > 1
          ? `<button class="lightbox-nav lightbox-next" data-act="lightbox-next" aria-label="عکس بعدی">${icon(
              'chevronLeft',
              'icon'
            )}</button>`
          : ''
      }
    </div>
    ${
      photos.length > 1
        ? `<div class="lightbox-thumbs" data-stop-close="1">
      ${photos
        .map(
          (src, idx) =>
            `<button class="lightbox-thumb ${idx === i ? 'is-active' : ''}" data-act="open-lightbox" data-id="${
              p.id
            }" data-index="${idx}"><img src="${esc(src)}" alt=""></button>`
        )
        .join('')}
    </div>`
        : ''
    }
    <div class="lightbox-count" data-stop-close="1">${FA(i + 1)} از ${FA(photos.length)}</div>
  </div>`;
}

/** Flip .media into placeholder mode when the photo file is missing. */
function hydrateMedia(root = document) {
  $$('.media img', root).forEach((img) => {
    const mark = () => img.closest('.media')?.classList.add('no-photo');
    if (img.complete && img.naturalWidth === 0) mark();
    img.addEventListener('error', mark, { once: true });
  });
}

/* ---- Shared chrome ------------------------------------------------------ */

/** Everything the menu lists: each category with all its subcategories,
 * then the quick links. Both layouts of the menu panel (desktop columns,
 * mobile drawer) are this one list. `key` is what syncNav() matches against
 * navCurrentKey() to mark the current page. */
function navItems() {
  const category = (col) => ({
    key: 'c:' + col,
    label: COLLECTIONS[col].fa,
    href: '#/c/' + col,
    section: col,
    subs: subcategoriesFor(col).map((s) => ({
      key: 'c:' + col + '/' + s,
      label: s,
      href: '#/c/' + col + '/' + encodeURIComponent(s),
    })),
  });
  return {
    categories: ['lamps', 'shades', 'candles', 'decor'].map(category),
    quick: [
      { key: 'home', label: 'خانه', href: '#/', icon: 'home' },
      { key: 'shop', label: 'همه‌ی محصولات', href: '#/shop', icon: 'grid' },
      { key: 'about', label: 'درباره ما', href: '#/about', icon: 'heart' },
      { key: 'faq', label: 'سوالات متداول', href: '#/faq', icon: 'help' },
      { key: 'contact', label: 'تماس', href: '#/contact', icon: 'phone' },
      { key: 'track', label: 'پیگیری سفارش', href: '#/track', icon: 'package' },
    ],
  };
}

// Nothing here depends on the route or on whether the menu is open:
// syncNav() marks the current page and applies the open/closed state on
// these nodes after every render, so neither ever changes header() — and the
// header, with the search input in it, stays in place while someone types.
function header() {
  const n = cartCount();
  const { categories, quick } = navItems();
  const navAttrs = (it) =>
    `data-nav="${esc(it.href)}" data-nav-key="${esc(it.key)}"${it.section ? ` data-nav-section="${it.section}"` : ''}`;

  const categoryBlock = (c) => `
          <section class="menu-cat">
            <button class="menu-cat-title" ${navAttrs(c)}>${esc(c.label)}</button>
            ${
              c.subs.length
                ? `<div class="menu-subs">${c.subs
                    .map((s) => `<button class="chip menu-sub" ${navAttrs(s)}>${esc(s.label)}</button>`)
                    .join('')}</div>`
                : ''
            }
          </section>`;

  return `
    <div class="notice">
      <img class="notice-motif" src="images/motif-flower-light.png" alt="">
      ${esc(COPY.noticeBar)}
    </div>
    <header class="header">
      <div class="shell">
        <div class="header-top">
          <div class="header-start">
            <button class="icon-btn menu-btn" id="menu-btn" data-act="menu" aria-label="باز کردن فهرست"
                    aria-expanded="false" aria-controls="site-menu">
              ${icon('menu', 'icon icon-open')}${icon('x', 'icon icon-close')}
            </button>
          </div>
          <a class="wordmark" href="#/" aria-label="Glow Home Decor — خانه">
            <img class="wordmark-badge" src="images/logo-badge.png" alt="">
            <span class="wordmark-caption">Glow Home Decor</span>
          </a>
          <div class="header-actions">
            <button class="icon-btn" data-act="track" aria-label="پیگیری سفارش">${icon('package')}</button>
            <button class="icon-btn" data-act="cart" aria-label="سبد خرید">
              ${icon('bag')}
              ${n ? `<span class="badge">${FA(n)}</span>` : ''}
            </button>
          </div>
        </div>
        <div class="header-search">
          <div class="search-box">
            ${icon('search', 'icon icon-sm')}
            <input id="q" type="search" placeholder="جست‌وجو در محصولات" aria-label="جست‌وجو در محصولات">
          </div>
        </div>
      </div>
      <div class="menu-backdrop" data-act="menu-close"></div>
      <div class="menu-panel" id="site-menu" role="dialog" aria-modal="true" aria-label="فهرست فروشگاه">
        <div class="menu-head">
          <span class="menu-title">فهرست</span>
          <button class="icon-btn" id="menu-close" data-act="menu-close" aria-label="بستن فهرست">${icon('x')}</button>
        </div>
        <div class="menu-body">
          <nav class="menu-cats" aria-label="دسته‌بندی محصولات">${categories.map(categoryBlock).join('')}
          </nav>
          <nav class="menu-quick" aria-label="بخش‌های سایت">
            ${quick
              .map((q) => `<button class="menu-quick-link" ${navAttrs(q)}>${icon(q.icon, 'icon icon-sm')}<span>${esc(q.label)}</span></button>`)
              .join('')}
            <button class="menu-quick-link menu-cart" data-nav="#/cart" data-nav-key="cart">${icon('bag', 'icon icon-sm')}<span>سبد خرید</span>
              ${n ? `<span class="menu-count">${FA(n)}</span>` : ''}
            </button>
          </nav>
        </div>
      </div>
    </header>`;
}

function footer() {
  return `
    <footer class="footer">
      <img class="footer-motif" src="images/motif-flower-light.png" alt="">
      <div class="shell">
        <div class="footer-grid">
          <div>
            <img class="footer-logo" src="images/logo-full-light.png" alt="Glow Home Decor">
            <p class="footer-blurb">${esc(COPY.footerBlurb)}</p>
            <!-- Lazy: trustseal.enamad.ir can hang for 30 s+ (e.g. through a VPN),
                 and an eager image keeps the page's load event — the browser's
                 progress bar — waiting. Below the fold, so lazy defers it. -->
            <div class="footer-trust">
              <a referrerpolicy='origin' target='_blank' href='https://trustseal.enamad.ir/?id=7848422&Code=UQNHki85HXENaGvJul3U4Uo9hp3sI29G'><img referrerpolicy='origin' loading='lazy' decoding='async' src='https://trustseal.enamad.ir/logo.aspx?id=7848422&Code=UQNHki85HXENaGvJul3U4Uo9hp3sI29G' alt='' style='cursor:pointer' code='UQNHki85HXENaGvJul3U4Uo9hp3sI29G'></a>
            </div>
          </div>
          <div>
            <h4>فروشگاه</h4>
            <div class="footer-links">
              <button data-nav="#/shop">همه‌ی محصولات</button>
              <button data-nav="#/c/lamps">${esc(COLLECTIONS.lamps.fa)}</button>
              <button data-nav="#/c/shades">${esc(COLLECTIONS.shades.fa)}</button>
              <button data-nav="#/c/candles">${esc(COLLECTIONS.candles.fa)}</button>
              <button data-nav="#/c/decor">${esc(COLLECTIONS.decor.fa)}</button>
            </div>
          </div>
          <div>
            <h4>راهنما</h4>
            <div class="footer-links">
              <button data-nav="#/faq">سوالات متداول</button>
              <button data-nav="#/track">پیگیری سفارش</button>
              <button data-nav="#/about">درباره ما</button>
              <button data-nav="#/contact">تماس</button>
            </div>
          </div>
          <div>
            <h4>تماس</h4>
            <div class="footer-links">
              ${
                messageOnlyWhatsAppHref()
                  ? `<a href="${esc(messageOnlyWhatsAppHref())}" target="_blank" rel="noopener noreferrer" style="display:flex;align-items:center;gap:7px">${whatsappIcon()}<span>پیام در واتساپ</span></a>`
                  : ''
              }
              ${
                telegramHref()
                  ? `<a href="${esc(telegramHref())}" target="_blank" rel="noopener noreferrer" style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">${telegramIcon()}<span>پیام در تلگرام</span>${
                      COPY.telegram ? `<span class="ltr">@${esc(String(COPY.telegram).replace(/^@/, ''))}</span>` : ''
                    }</a>`
                  : ''
              }
              <a href="${esc(COPY.instagramUrl)}" target="_blank" rel="noopener"
                 style="display:flex;align-items:center;gap:7px">
                ${icon('instagram', 'icon icon-sm')}<span class="ltr">@${esc(COPY.instagram)}</span>
              </a>
              ${contactPhoneIntl() ? `<span class="ltr" style="direction:ltr;text-align:right">${esc(COPY.contactPhone)}</span>` : ''}
              <span>${COPY.contactHours}</span>
            </div>
          </div>
        </div>
        <div class="footer-divider"></div>
      </div>
    </footer>`;
}

function tabbar() {
  const n = cartCount();
  const tabs = [
    ['#/', 'home', 'خانه', ['home']],
    ['#/shop', 'grid', 'فروشگاه', ['shop', 'collection', 'product']],
    ['#/cart', 'bag', 'سبد', ['cart', 'checkout']],
    ['#/track', 'package', 'پیگیری', ['track']],
    ['#/contact', 'user', 'تماس', ['contact', 'about', 'faq']],
  ];
  return `
    <nav class="tabbar" aria-label="ناوبری اصلی">
      ${tabs
        .map(
          ([href, ic, label, routes]) => `
        <button data-nav="${href}" aria-current="${routes.includes(state.route)}">
          ${icon(ic)}
          ${ic === 'bag' && n ? `<span class="badge">${FA(n)}</span>` : ''}
          <span>${esc(label)}</span>
        </button>`
        )
        .join('')}
    </nav>`;
}

/* ---- Product card ------------------------------------------------------- */

function card(p) {
  const fav = !!state.favs[p.id];
  const cartKey = cardCartKey(p);
  const inCart = !!cartKey && !!state.cart[cartKey];
  const label = !p.inStock
    ? 'اطلاع از موجودی'
    : !cartKey
    ? 'انتخاب اندازه'
    : inCart
    ? 'در سبد ✓ افزودن دوباره'
    : 'افزودن به سبد';
  const act = !p.inStock ? 'ask' : cartKey ? 'add' : 'open';
  return `
    <article class="card">
      <div class="card-media">
        ${!p.inStock ? '<span class="tag tag-out">ناموجود</span>' : ''}
        <button class="fav" data-act="fav" data-id="${p.id}" aria-pressed="${fav}"
                aria-label="${fav ? 'حذف از' : 'افزودن به'} علاقه‌مندی‌ها">${icon('heart', 'icon icon-sm')}</button>
        <div data-act="open" data-id="${p.id}">${media(p)}</div>
      </div>
      <div class="card-body">
        <div class="card-title-row" data-act="open" data-id="${p.id}">
          <span class="card-name">${esc(p.fa)}</span>
          ${p.en ? `<span class="latin-name">${esc(p.en)}</span>` : ''}
        </div>
        <span class="card-meta">${esc(p.meta)}${p.variants && p.variants.length > 1 ? ' · چند اندازه' : ''}</span>
        <div class="card-price">
          ${p.campaign ? salePriceHtml(saleOf(p, p.listPrice)) : `<b>${p.priceFa}</b>`}
          ${p.provisional ? '<span class="temp-flag">موقت</span>' : ''}
        </div>
        <button class="btn ${p.inStock ? 'btn-primary' : 'btn-ghost'} btn-block"
                data-act="${act}" data-id="${act === 'add' ? cartKey : p.id}">${esc(label)}</button>
      </div>
    </article>`;
}

/* ---- Screens ------------------------------------------------------------ */

function screenHome() {
  const featured = ['lale', 'parasto', 'raha', 'maha'].map(byId).filter(Boolean);
  const counts = Object.fromEntries(Object.keys(COLLECTIONS).map((k) => [k, 0]));
  ITEMS.forEach((p) => counts[p.col]++);

  return `
  <section class="shell hero">
    <div class="hero-photo" style="--w: 1620; --h: 1080">
      <img class="hero-bg" src="images/hero.jpg" width="1620" height="1080" alt="آباژور سفالی با شید طنابی کرم روی چهارپایه‌ی چوبی، کنار گلدان گیاه">
    </div>
    <div class="hero-copy">
      <h1>${esc(COPY.heroTitle)}</h1>
      <p class="lead">${COPY.heroBody}</p>
      <div class="hero-actions">
        <button class="btn btn-accent" data-nav="#/shop">دیدن همه‌ی محصولات</button>
        <button class="btn btn-ghost" data-nav="#/c/lamps">${esc(COLLECTIONS.lamps.fa)}</button>
      </div>
    </div>
  </section>

  <div class="shell screen">
    <img class="page-motif page-motif--mirror" src="images/motif-flower.png" alt="">
    <div class="assurances">
      ${COPY.assurances
        .map(
          (a) => `
        <div class="assurance">
          ${icon(a.icon)}
          <div><b>${esc(a.title)}</b><span>${esc(a.body)}</span></div>
        </div>`
        )
        .join('')}
    </div>

    <section class="block">
      <div class="section-head"><h2 class="section-title">دسته‌ها</h2></div>
      <div class="collections">
        ${Object.entries(COLLECTIONS)
          .map(([key, c]) => {
            const cover = byId(c.cover) || ITEMS[0];
            return `
          <button class="collection-card" data-nav="#/c/${key}">
            ${media({ ...cover, fa: c.fa, en: c.en, col: key })}
            <div>
              <b>${esc(c.fa)}</b>
              <div class="muted">${FA(counts[key])} قطعه</div>
            </div>
          </button>`;
          })
          .join('')}
      </div>
    </section>

    <section class="block">
      <div class="section-head">
        <h2 class="section-title">منتخب این فصل</h2>
        <button class="btn btn-ghost" data-nav="#/shop">همه</button>
      </div>
      <div class="grid-products">${featured.map(card).join('')}</div>
    </section>

    <section class="block">
      <div class="studio-strip">
        <div class="studio-note">
          <h3>${esc(COPY.studioTitle)}</h3>
          <p>${esc(COPY.studioBody)}</p>
          <div><button class="btn btn-accent" data-nav="#/about">درباره ما</button></div>
        </div>
        <div class="media"><img src="images/studio-1.jpg" alt="کار در استودیو"></div>
      </div>
    </section>
  </div>`;
}

function filteredItems() {
  const q = state.query.trim();
  const match = (p) =>
    !q ||
    p.fa.includes(q) ||
    p.en.toLowerCase().includes(q.toLowerCase()) ||
    p.colFa.includes(q);

  let list = ITEMS.filter(
    (p) =>
      (state.filter === 'all' || p.col === state.filter) &&
      (state.subFilter === 'all' || p.subcategory === state.subFilter) &&
      (state.styleFilter === 'all' || p.style === state.styleFilter) &&
      match(p)
  );

  if (state.sort === 'name') list = [...list].sort((a, b) => a.fa.localeCompare(b.fa, 'fa'));
  if (state.sort === 'cheap') list = [...list].sort((a, b) => a.price - b.price);
  if (state.sort === 'dear') list = [...list].sort((a, b) => b.price - a.price);
  return list;
}

const SORT_LABELS = {
  catalog: 'ترتیب کاتالوگ',
  name: 'ترتیب الفبا',
  cheap: 'ارزان‌ترین',
  dear: 'گران‌ترین',
};
const NEXT_SORT = { catalog: 'name', name: 'cheap', cheap: 'dear', dear: 'catalog' };

/** Unique subcategories within a collection, in first-seen catalog order. */
function subcategoriesFor(col) {
  const seen = [];
  ITEMS.forEach((p) => {
    if (p.col === col && p.subcategory && !seen.includes(p.subcategory)) seen.push(p.subcategory);
  });
  return seen;
}

/** Same idea, for the placement-style dimension (رومیزی / کنار سالنی) — a
 * second, independent filter shown alongside subcategory, currently only
 * meaningful for lamps. */
function stylesFor(col) {
  const seen = [];
  ITEMS.forEach((p) => {
    if (p.col === col && p.style && !seen.includes(p.style)) seen.push(p.style);
  });
  return seen;
}

/** Renders a "همه / option / option..." row of small filter chips. */
function chipRow(options, current, action) {
  if (!options.length) return '';
  return `<div class="chips subchips">
    <button class="chip chip-sm" data-act="${action}" data-id="all" aria-pressed="${current === 'all'}">همه</button>
    ${options
      .map(
        (s) =>
          `<button class="chip chip-sm" data-act="${action}" data-id="${esc(s)}" aria-pressed="${
            current === s
          }">${esc(s)}</button>`
      )
      .join('')}
  </div>`;
}

function toolbar() {
  const chips = [
    ['all', 'همه'],
    ['lamps', COLLECTIONS.lamps.fa],
    ['shades', COLLECTIONS.shades.fa],
    ['candles', COLLECTIONS.candles.fa],
    ['decor', COLLECTIONS.decor.fa],
  ];
  const subs = state.filter === 'all' ? [] : subcategoriesFor(state.filter);
  const styles = state.filter === 'all' ? [] : stylesFor(state.filter);
  return `
    <div class="toolbar">
      <div class="chips">
        ${chips
          .map(
            ([k, label]) =>
              `<button class="chip" data-act="filter" data-id="${k}" aria-pressed="${state.filter === k}">${esc(
                label
              )}</button>`
          )
          .join('')}
      </div>
      <button class="chip sort" data-act="sort">${esc(SORT_LABELS[state.sort])}</button>
    </div>
    ${chipRow(subs, state.subFilter, 'subfilter')}
    ${chipRow(styles, state.styleFilter, 'stylefilter')}`;
}

function emptyState() {
  return `
    <div class="empty">
      <h3 class="section-title">چیزی پیدا نشد</h3>
      <p>عبارت دیگری را امتحان کنید یا فیلتر را بردارید.</p>
      <button class="btn btn-primary" data-act="clear-search">دیدن همه‌ی محصولات</button>
    </div>`;
}

function screenShop() {
  const list = filteredItems();
  const q = state.query.trim();
  const title = state.filter === 'all' ? 'همه‌ی محصولات' : COLLECTIONS[state.filter].fa;
  return `
  <div class="shell screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <h1 class="page-title">${esc(title)}</h1>
    ${toolbar()}
    <p class="result-line">${FA(list.length)} قطعه${q ? ' برای «' + esc(q) + '»' : ''}${
    list.some((p) => p.provisional) ? ' · قیمت‌ها موقت است' : ''
  }</p>
    ${list.length ? `<div class="grid-products">${list.map(card).join('')}</div>` : emptyState()}
  </div>`;
}

/** A category's banner. bannerFit: 'whole' (a landscape photo with its
 * bannerWidth/bannerHeight): a box shaped exactly like the photo, shown
 * whole, with the caption on it (under it on phones). Otherwise the
 * blur-fill: the (portrait) photo sharp and contained, over a blurred copy
 * of itself. */
function collectionBannerHtml(c, cover) {
  const copy = `<div class="banner-copy">
        <h1 class="page-title banner-title">${esc(c.fa)}</h1>
        <p>${c.blurb}</p>
      </div>`;
  if (c.bannerFit === 'whole' && c.bannerImg && c.bannerWidth && c.bannerHeight) {
    return `<div class="banner banner--whole" style="--w: ${+c.bannerWidth}; --h: ${+c.bannerHeight}">
      <img class="banner-photo" src="${esc(c.bannerImg)}" width="${+c.bannerWidth}" height="${+c.bannerHeight}" alt="${esc(c.fa)}">
      ${copy}
    </div>`;
  }
  const bannerSrc = c.bannerImg || (cover && cover.img);
  return `<div class="banner">
      <div class="banner-photo-fill">
        <img class="banner-photo-bg" src="${esc(bannerSrc)}" alt="">
        <img class="banner-photo-fg" src="${esc(bannerSrc)}" alt="${esc(c.fa)}">
      </div>
      ${copy}
    </div>`;
}

function screenCollection() {
  const key = COLLECTIONS[state.filter] ? state.filter : 'lamps';
  const c = COLLECTIONS[key];
  const cover = byId(c.cover) || ITEMS[0];
  const subs = subcategoriesFor(key);
  const styles = stylesFor(key);
  const list = ITEMS.filter(
    (p) =>
      p.col === key &&
      (state.subFilter === 'all' || p.subcategory === state.subFilter) &&
      (state.styleFilter === 'all' || p.style === state.styleFilter)
  );
  return `
  <div class="shell screen">
    ${collectionBannerHtml(c, cover)}
    <div class="motif-anchor">
      <img class="page-motif" src="images/motif-flower.png" alt="">
      ${chipRow(subs, state.subFilter, 'subfilter')}
      ${chipRow(styles, state.styleFilter, 'stylefilter')}
      <p class="result-line">${FA(list.length)} قطعه · ${esc(c.material)}</p>
      <div class="grid-products">${list.map(card).join('')}</div>
    </div>
  </div>`;
}

/** Free-text body / shade size from the DB (e.g. 'ارتفاع ۱۰ / قطر ۲۵'),
 * shown with Persian digits and the same «سانتی‌متر» unit as the height row,
 * unless the text already names a unit. */
function sizeFa(s) {
  const v = FA(String(s).trim());
  return /سانتی|cm/i.test(v) ? v : v + ' سانتی‌متر';
}

function screenProduct() {
  const p = byId(state.param);
  if (!p) return `<div class="shell screen">${emptyState()}</div>`;

  const fav = !!state.favs[p.id];
  const related = ITEMS.filter((x) => x.col === p.col && x.id !== p.id).slice(0, 4);

  const hasVariants = p.variants && p.variants.length > 1;
  const hasShades = hasShadeTypes(p);
  let effectiveHeight = hasVariants ? state.selectedHeight ?? p.height : p.height;
  // A product with shade types must show and add a stored size; if the base
  // height isn't one, start on the first stored size instead.
  if (hasShades && !p.variants.some((v) => v && v.shades && v.height === effectiveHeight)) {
    effectiveHeight = p.variants.find((v) => v && v.shades).height;
  }
  // A product with shade types needs its size's variant for the shade picker
  // and price even when it has only one size (نیلا), and no size picker.
  const effectiveVariant = hasVariants || hasShades ? p.variants.find((v) => v.height === effectiveHeight) : null;
  // The chosen shade if this size offers it and it is available, else the
  // size's first available one; null when none is (then nothing can be added).
  const sizeShades = hasShades ? sizeShadesOf(p, effectiveVariant) : [];
  const effectiveShadeType =
    sizeShades.find((t) => t.key === state.selectedShade && t.in_stock) || sizeShades.find((t) => t.in_stock) || null;
  const effectiveShade = effectiveShadeType ? effectiveShadeType.key : null;
  // List price of a size (and shade); shown through saleOf() everywhere.
  const shadeListPrice = (v, shade) =>
    hasShades && v.shades && shade != null && Object.prototype.hasOwnProperty.call(v.shades, shade) ? Number(v.shades[shade]) : v.price;
  const shadePrice = (v, shade) => saleOf(p, shadeListPrice(v, shade)).price;
  const effectiveSale = saleOf(p, effectiveVariant ? shadeListPrice(effectiveVariant, effectiveShade) : p.listPrice ?? p.price);
  const effectivePrice = effectiveSale.price;
  // In stock, and for a product with shades, a shade available at this size.
  const canBuy = p.inStock && (!hasShades || effectiveShade != null);
  const effectivePriceFa = money(effectivePrice);
  const effectiveHeightFa =
    effectiveHeight === HEIGHT_UNKNOWN
      ? 'نامشخص'
      : effectiveHeight === 0
      ? 'ست'
      : FA(effectiveHeight) + ' سانتی‌متر';
  const hasColors = p.colors && p.colors.length > 1;
  const effectiveColorIndex = hasColors ? state.selectedColorIndex ?? 0 : 0;
  const cartKey = cartKeyFor(p, effectiveHeight, effectiveColorIndex, effectiveShade);

  return `
  <div class="shell screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <div class="crumbs">
      <button data-nav="#/shop">فروشگاه</button>
      ${icon('chevronLeft', 'icon icon-sm')}
      <button data-nav="#/c/${p.col}">${esc(p.colFa)}</button>
      ${icon('chevronLeft', 'icon icon-sm')}
      <span>${esc(p.fa)}</span>
    </div>

    <div class="product">
      <div>${gallery(p)}</div>
      <div>
        <h1 class="page-title">${esc(p.fa)}</h1>
        ${p.en ? `<div class="latin-name" style="font-size:19px;margin-top:4px">${esc(p.en)}</div>` : ''}

        <div class="price-row">
          ${effectiveSale.campaign ? salePriceHtml(effectiveSale) : `<b>${effectivePriceFa}</b>`}
          ${p.provisional ? '<span class="temp-flag">قیمت موقت</span>' : ''}
          ${!p.inStock ? '<span class="temp-flag" style="background:var(--color-neutral-200);color:var(--color-neutral-700)">ناموجود</span>' : ''}
        </div>
        ${effectiveSale.campaign ? `<div class="sale-note">تخفیف «${esc(effectiveSale.campaign.name)}» — روی همه‌ی اندازه‌ها و شیدها</div>` : ''}

        <p class="lead" style="margin-top:18px">${esc(p.desc)}</p>

        ${
          hasVariants
            ? `
        <div class="field" style="max-width:280px;margin-top:6px">
          <label for="height-picker">${p.style === 'کنار سالنی' ? 'اندازه با شید' : 'اندازه'}</label>
          <select id="height-picker" class="input" data-act="select-height">
            ${p.variants
              .map((v) => {
                const label =
                  (v.height === 0 ? 'ست' : FA(v.height) + ' سانتی‌متر') + ' — ' + money(shadePrice(v, effectiveShade));
                return `<option value="${v.height}" ${v.height === effectiveHeight ? 'selected' : ''}>${esc(label)}</option>`;
              })
              .join('')}
          </select>
        </div>`
            : ''
        }

        ${
          hasShades && effectiveVariant && effectiveVariant.shades
            ? `
        <div class="field" style="max-width:280px;margin-top:6px">
          <label for="shade-picker">نوع شید</label>
          <select id="shade-picker" class="input" data-act="select-shade">
            ${sizeShades
              .map((t) => {
                const label = t.name_fa + ' — ' + money(shadePrice(effectiveVariant, t.key)) + (t.in_stock ? '' : ' (ناموجود)');
                return `<option value="${esc(t.key)}" ${t.key === effectiveShade ? 'selected' : ''}${t.in_stock ? '' : ' disabled'}>${esc(label)}</option>`;
              })
              .join('')}
          </select>
        </div>`
            : ''
        }

        ${
          hasColors
            ? `
        <div class="field" style="max-width:280px;margin-top:6px">
          <label for="color-picker">رنگ</label>
          <select id="color-picker" class="input" data-act="select-color">
            ${p.colors
              .map(
                (c, i) =>
                  `<option value="${i}" ${i === effectiveColorIndex ? 'selected' : ''}>${esc(c)}</option>`
              )
              .join('')}
          </select>
        </div>`
            : ''
        }

        <dl class="spec-list">
          <div><dt>دسته</dt><dd>${esc(p.colFa)}</dd></div>
          <div><dt>جنس</dt><dd>${esc(p.materialFa)}</dd></div>
          <div><dt>ارتفاع</dt><dd>${esc(effectiveHeightFa)}</dd></div>
          ${hasShades ? `<div><dt>نوع شید</dt><dd>${esc(effectiveShadeType ? effectiveShadeType.name_fa : '—')}</dd></div>` : ''}
          ${p.body_size ? `<div><dt>اندازه بدنه</dt><dd>${esc(sizeFa(p.body_size))}</dd></div>` : ''}
          ${p.shade_size ? `<div><dt>اندازه شید</dt><dd>${esc(sizeFa(p.shade_size))}</dd></div>` : ''}
          <div><dt>ساخت</dt><dd>دست‌ساز، استودیو Glow Home</dd></div>
        </dl>

        ${
          canBuy
            ? `
        <div class="buy-row">
          <div class="qty">
            <button data-act="qty-dec" aria-label="کم کردن">${icon('minus', 'icon icon-sm')}</button>
            <span aria-live="polite">${FA(state.qty)}</span>
            <button data-act="qty-inc" aria-label="زیاد کردن">${icon('plus', 'icon icon-sm')}</button>
          </div>
          <button class="btn btn-primary" data-act="add-current" data-id="${cartKey}">افزودن به سبد</button>
          <button class="btn btn-accent" data-act="buy-now" data-id="${cartKey}">خرید فوری</button>
        </div>`
            : `
        <div class="alert alert-info">${
          p.inStock ? 'این اندازه فعلاً با هیچ شیدی موجود نیست. اندازه‌ی دیگری را ببینید یا نام‌تان را بگذارید تا خبرتان کنیم.' : 'این قطعه فعلاً موجود نیست. نام‌تان را بگذارید تا وقتی ساخته شد خبرتان کنیم.'
        }</div>
        <div class="buy-row">
          <button class="btn btn-primary" data-act="ask" data-id="${p.id}">اطلاع از موجودی</button>
        </div>`
        }

        <div style="margin-top:16px">
          <button class="btn btn-ghost" data-act="fav" data-id="${p.id}" aria-pressed="${fav}">
            ${icon('heart', 'icon icon-sm')} ${fav ? 'در علاقه‌مندی‌ها' : 'افزودن به علاقه‌مندی‌ها'}
          </button>
        </div>

        <div class="ship-hint">
          ارسال شهرستان با تیپاکس (پس‌کرایه)<br>
          داخل تهران (هماهنگی با پیک، ماشین ارسال می‌شود)
        </div>
      </div>
    </div>

    ${
      related.length
        ? `
    <section class="block">
      <div class="section-head"><h2 class="section-title">قطعه‌های مرتبط</h2></div>
      <div class="grid-products">${related.map(card).join('')}</div>
    </section>`
        : ''
    }
  </div>

  ${
    canBuy
      ? `
  <div class="action-bar">
    <div class="ab-info"><b>${effectivePriceFa}</b>${
      p.provisional
        ? 'قیمت موقت'
        : esc(effectiveHeightFa + (effectiveShadeType ? ' · ' + effectiveShadeType.name_fa : '') + ' · ' + p.materialFa)
    }</div>
    <button class="btn btn-accent" data-act="add-current" data-id="${cartKey}">افزودن به سبد</button>
  </div>`
      : `
  <div class="action-bar">
    <button class="btn btn-primary btn-block" data-act="ask" data-id="${p.id}">اطلاع از موجودی</button>
  </div>`
  }`;
}

function screenCart() {
  const t = totals();

  if (!t.rows.length) {
    return `
    <div class="shell screen">
      <img class="page-motif" src="images/motif-flower.png" alt="">
      <h1 class="page-title">سبد خرید</h1>
      <div class="empty" style="margin-top:24px">
        <h3 class="section-title">سبد خرید خالی است</h3>
        <p>هنوز چیزی اضافه نکرده‌اید.</p>
        <button class="btn btn-primary" data-nav="#/shop">دیدن محصولات</button>
      </div>
    </div>`;
  }

  return `
  <div class="shell screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <h1 class="page-title">سبد خرید</h1>
    <div class="cart-layout" style="margin-top:22px">
      <div>
        ${t.rows
          .map(
            (r) => `
          <div class="cart-row">
            <div data-act="open" data-id="${r.id}">${media(r)}</div>
            <div>
              <b data-act="open" data-id="${r.id}">${esc(r.fa)}</b>
              <div class="cart-meta">${esc(r.meta)} · واحد ${
                r.sale.campaign ? `<s class="price-was">${money(r.listPrice)}</s> ${r.priceFa} ${saleBadgeHtml(r.sale)}` : r.priceFa
              }</div>
              <div class="qty" style="margin-top:10px">
                <button data-act="row-dec" data-id="${r.cartKey}" aria-label="کم کردن">${icon('minus', 'icon icon-sm')}</button>
                <span>${FA(r.qty)}</span>
                <button data-act="row-inc" data-id="${r.cartKey}" aria-label="زیاد کردن">${icon('plus', 'icon icon-sm')}</button>
              </div>
            </div>
            <div class="cart-row-end">
              <b>${money(r.line)}</b>
              <button class="link-danger" data-act="row-del" data-id="${r.cartKey}">
                ${icon('trash', 'icon icon-sm')} حذف
              </button>
            </div>
          </div>`
          )
          .join('')}
      </div>

      <aside class="panel">
        <h3>خلاصه‌ی سفارش</h3>
        <div class="sum-row"><span>جمع کالاها</span><span>${money(t.subtotal)}</span></div>
        <div class="sum-row"><span>تخفیف</span><span class="${t.discount ? 'sage' : ''}" data-sum="discount">${
    t.discount ? '− ' + money(t.discount) : '—'
  }</span></div>
        <div class="sum-row"><span>ارسال (${esc(t.method.label)})</span><span class="${
    t.freeShip ? 'sage' : ''
  }">${esc(t.shipLabel)}</span></div>
        <div data-sum="fees">${feeRowsHtml(t)}</div>
        <div class="sum-row total"><span>قابل پرداخت</span><span data-sum="total">${money(t.total)}</span></div>

        <div class="ship-hint">${
          t.method.payAtDoor
            ? 'هزینه‌ی ' + esc(t.method.label) + ' را هنگام تحویل می‌پردازید و در مبلغ بالا حساب نشده است.'
            : t.freeShip
            ? 'ارسال این سفارش رایگان است.'
            : 'تا ارسال رایگان: ' + money(Math.max(0, FREE_SHIP_OVER - t.base))
        }</div>

        <div class="code-row">
          <input class="input" id="code" placeholder="کد تخفیف" value="${esc(state.code)}" aria-label="کد تخفیف">
          <button class="btn btn-ghost" data-act="apply-code">اعمال</button>
        </div>
        ${
          state.codeMsg
            ? `<div class="code-msg ${state.appliedCode ? '' : 'bad'}">${esc(state.codeMsg)}</div>`
            : ''
        }

        <button class="btn btn-accent btn-block" style="margin-top:18px" data-nav="#/checkout">ادامه‌ی خرید</button>
      </aside>
    </div>
  </div>

  <div class="action-bar">
    <div class="ab-info"><b>${money(t.total)}</b>${FA(cartCount())} قطعه</div>
    <button class="btn btn-accent" data-nav="#/checkout">ادامه</button>
  </div>`;
}

function screenCheckout() {
  syncShippingToCity(); // city may have changed since the last render (see the #city 'change' listener)
  const t = totals();
  if (!t.rows.length) {
    return `
    <div class="shell screen">
      <img class="page-motif" src="images/motif-flower.png" alt="">
      <h1 class="page-title">تسویه‌حساب</h1>
      <div class="empty" style="margin-top:24px">
        <h3 class="section-title">سبد خرید خالی است</h3>
        <p>برای تسویه‌حساب اول چند قطعه به سبد اضافه کنید.</p>
        <button class="btn btn-primary" data-nav="#/shop">دیدن محصولات</button>
      </div>
    </div>`;
  }

  const f = state.form;

  return `
  <div class="shell screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <h1 class="page-title">تسویه‌حساب</h1>
    ${snappPayBannerHtml()}
    <div class="checkout-layout" style="margin-top:22px">
      <div>
        <section class="checkout-step">
          <h3>نشانی تحویل</h3>
          <div class="form-grid">
            <div class="field">
              <label for="name">نام و نام خانوادگی</label>
              <input class="input" id="name" value="${esc(f.name)}" autocomplete="name">
              ${state.formErrors.name ? `<span class="field-error">${esc(state.formErrors.name)}</span>` : ''}
            </div>
            <div class="field">
              <label for="phone">شماره موبایل</label>
              <div class="input-prefixed ltr">
                <span class="input-prefix-badge">🇮🇷 +98</span>
                <input class="input-prefixed-field" id="phone" inputmode="tel" placeholder="912 123 4567" value="${esc(
                  formatDigitsForDisplay(f.phone, [3, 3, 4])
                )}" autocomplete="tel-national">
              </div>
              ${state.formErrors.phone ? `<span class="field-error">${esc(state.formErrors.phone)}</span>` : ''}
            </div>
            <div class="field">
              <label for="city-choice">شهر</label>
              <select class="input" id="city-choice">
                <option value="" ${!f.cityChoice ? 'selected' : ''} disabled>شهر خود را انتخاب کنید</option>
                <option value="tehran" ${f.cityChoice === 'tehran' ? 'selected' : ''}>تهران</option>
                <option value="other" ${f.cityChoice === 'other' ? 'selected' : ''}>شهرستان</option>
              </select>
              ${state.formErrors.city && f.cityChoice !== 'other' ? `<span class="field-error">${esc(state.formErrors.city)}</span>` : ''}
            </div>
            ${
              f.cityChoice === 'other'
                ? `<div class="field">
                     <label for="city">نام شهر</label>
                     <input class="input" id="city" value="${esc(f.city)}" autocomplete="address-level2">
                     ${state.formErrors.city ? `<span class="field-error">${esc(state.formErrors.city)}</span>` : ''}
                   </div>`
                : ''
            }
            <div class="field">
              <label for="postcode">کد پستی</label>
              <input class="input ltr" id="postcode" inputmode="numeric" value="${esc(
                formatDigitsForDisplay(f.postcode, [5, 5])
              )}" autocomplete="postal-code">
              ${state.formErrors.postcode ? `<span class="field-error">${esc(state.formErrors.postcode)}</span>` : ''}
            </div>
            <div class="field span-2">
              <label for="address">نشانی کامل</label>
              <textarea class="input" id="address" autocomplete="street-address">${esc(f.address)}</textarea>
              ${state.formErrors.address ? `<span class="field-error">${esc(state.formErrors.address)}</span>` : ''}
            </div>
            <div class="field span-2">
              <label for="note">یادداشت سفارش</label>
              <textarea class="input" id="note" placeholder="مثلاً ارتفاع دلخواه برای دفرمه بلند، یا پیام روی کارت هدیه">${esc(
                f.note
              )}</textarea>
            </div>
          </div>
        </section>

        <section class="checkout-step">
          <h3>روش ارسال</h3>
          <div data-sum="ship-options">${shipOptionsHtml(f)}</div>
        </section>

        <section class="checkout-step">
          <h3>روش پرداخت</h3>
          <div class="option-stack">
            ${PAYMENTS.map(
              (p) => `
              <button class="option" data-act="pay" data-id="${p.id}" role="radio" aria-checked="${state.pay === p.id}">
                <div><b>${esc(p.label)}</b><span>${esc(p.note)}</span></div>
              </button>`
            ).join('')}
          </div>
        </section>
      </div>

      <aside class="panel">
        <h3>سفارش شما</h3>
        ${t.rows
          .map(
            (r) => `
          <div class="sum-row">
            <span>${esc(r.fa)}${r.shadeFa ? ' (' + esc(r.heightFa + ' · ' + r.shadeFa) + ')' : ''} × ${FA(r.qty)}${saleBadgeHtml(r.sale)}</span>
            <span>${r.sale.campaign ? `<s class="price-was">${money(r.listLine)}</s> ` : ''}${money(r.line)}</span>
          </div>`
          )
          .join('')}
        <div class="sum-row" style="border-top:1px solid var(--color-divider);margin-top:8px;padding-top:12px">
          <span>جمع کالاها</span><span>${money(t.subtotal)}</span>
        </div>
        ${
          t.discount
            ? `<div class="sum-row"><span>تخفیف${state.appliedCode ? ' ' + esc(state.appliedCode) : ''}</span><span class="sage">− ${money(
                t.discount
              )}</span></div>`
            : ''
        }
        <div data-sum="ship-row">${shipRowHtml(t)}</div>
        <div data-sum="fees">${feeRowsHtml(t)}</div>
        <div class="sum-row total"><span>قابل پرداخت</span><span data-sum="total">${money(t.total)}</span></div>
        <div data-sum="ship-hint">${shipHintHtml(t)}</div>
        ${state.error ? `<div class="alert alert-error">${esc(state.error)}</div>` : ''}
        ${
          isOnlinePayment()
            ? `<button class="btn btn-accent btn-block" style="margin-top:18px" data-act="place-order" ${
                state.placingOrder ? 'disabled' : ''
              }>${state.placingOrder ? 'در حال انتقال به درگاه…' : 'پرداخت آنلاین'}</button>
        <p class="muted" style="margin-top:12px;font-size:13px">پس از ثبت سفارش به درگاه امن زرین‌پال منتقل می‌شوید.</p>`
            : payByContactHtml()
        }
      </aside>
    </div>
  </div>

  <div class="action-bar">
    <div class="ab-info"><b data-sum="total">${money(t.total)}</b>قابل پرداخت</div>
    ${
      isOnlinePayment()
        ? `<button class="btn btn-accent" data-act="place-order" ${state.placingOrder ? 'disabled' : ''}>${
            state.placingOrder ? 'در حال انتقال…' : 'پرداخت آنلاین'
          }</button>`
        : payByContactBarHtml()
    }
  </div>`;
}

/* ---- Paying by contacting the shop ----------------------------------------
   «کارت به کارت» places no order, saves nothing and sends nothing: checkout
   shows this box instead of the order button, and the cart stays as it is.
   The same box stands in for online payment if ONLINE_PAYMENT is switched
   off in data.js, since online payment is the only way to place an order. */

const CARD_TO_CARD_MSG = 'برای پرداخت کارت به کارت، لطفاً از طریق واتساپ، تلگرام یا اینستاگرام به ما پیام بدهید';
const ONLINE_OFF_MSG = 'پرداخت آنلاین فعلاً در دسترس نیست. برای خرید، لطفاً از طریق واتساپ، تلگرام یا اینستاگرام به ما پیام بدهید';

/** A number from data.js in international form without "+": Persian/Arabic
 * digits converted, anything but digits dropped, the leading 0 replaced by
 * 98. «۰۹۱۲ ۳۴۵ ۶۷۸۹» → "989123456789". No number → "". */
function phoneIntl(raw) {
  const digits = toLatinDigits(String(raw || '')).replace(/\D/g, '');
  if (!digits) return '';
  return digits.startsWith('98') ? digits : '98' + digits.replace(/^0/, '');
}

/** COPY.contactPhone, the number for calls (contact page, footer, «یا تماس
 * بگیرید»). Empty in data.js → "" and every place that uses it hides. */
function contactPhoneIntl() {
  return phoneIntl(COPY.contactPhone);
}

/** The WhatsApp number: COPY.contactWhatsapp (messages only) if set, else
 * COPY.contactPhone. Neither set → "" and no WhatsApp link anywhere. */
function contactWhatsappIntl() {
  return phoneIntl(COPY.contactWhatsapp) || contactPhoneIntl();
}

function contactTelHref() {
  const intl = contactPhoneIntl();
  return intl ? 'tel:+' + intl : '';
}

// The extra line in the WhatsApp message sent from the Snapp Pay banner.
const SNAPP_PAY_WA_LINE = 'می‌خواهم به صورت اقساطی با اسنپ‌پی پرداخت کنم.';

/** The prefilled WhatsApp message: a greeting, each cart line (name, size /
 * shade / colour when chosen, quantity), the total, and the city if typed —
 * nothing else from the form. */
function contactMessage(intent) {
  const t = totals();
  const lines = t.rows.map((r) => {
    const { height, shade } = parseCartKey(r.cartKey);
    const details = [height != null || shade ? r.heightFa : '', r.shadeFa, r.color].filter(Boolean).join(' · ');
    return '• ' + r.fa + (details ? ' (' + details + ')' : '') + ' × ' + FA(r.qty);
  });
  const city = String(state.form.city || '').trim().slice(0, 40);
  return [
    ...(intent === 'snapp'
      ? ['سلام، می‌خواهم این سفارش را ثبت کنم.', SNAPP_PAY_WA_LINE]
      : [
          state.pay === 'card' && ONLINE_PAYMENT.enabled
            ? 'سلام، می‌خواهم سفارشم را با کارت به کارت پرداخت کنم.'
            : 'سلام، می‌خواهم این سفارش را ثبت کنم.',
        ]),
    ...lines,
    'جمع: ' + money(t.total),
    ...(city ? ['شهر: ' + city] : []),
  ].join('\n');
}

/** A plain WhatsApp link for the footer and contact page — only for a
 * message-only number (COPY.contactWhatsapp), which is never shown as
 * digits or as a call link. "" when it is empty. */
function messageOnlyWhatsAppHref() {
  const intl = phoneIntl(COPY.contactWhatsapp);
  return intl ? 'https://wa.me/' + intl : '';
}

/** The checkout WhatsApp link with the cart prefilled; "" with no number.
 * intent 'snapp' (the Snapp Pay banner) adds the instalment line. */
function whatsAppHref(intent) {
  const intl = contactWhatsappIntl();
  return intl ? 'https://wa.me/' + intl + '?text=' + encodeURIComponent(contactMessage(intent)) : '';
}

/** WhatsApp's logo (filled, so not one of the stroke icons in icon()). */
function whatsappIcon(cls = 'icon icon-sm') {
  return (
    `<svg class="${cls}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.08-.3-.15-1.26-.46-2.39-1.48-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.18.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.21 3.07c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.7.63.71.22 1.36.19 1.87.12.57-.09 1.76-.72 2-1.42.25-.69.25-1.29.18-1.41-.08-.13-.28-.2-.57-.35m-5.42 7.4h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.74.98 1-3.65-.24-.37a9.86 9.86 0 0 1-1.51-5.26c0-5.45 4.44-9.88 9.89-9.88 2.64 0 5.12 1.03 6.99 2.9a9.83 9.83 0 0 1 2.89 6.99c0 5.45-4.44 9.88-9.89 9.88m8.41-18.3A11.82 11.82 0 0 0 12.05 0C5.5 0 .16 5.34.16 11.89c0 2.1.55 4.14 1.59 5.95L.06 24l6.3-1.65a11.88 11.88 0 0 0 5.68 1.45h.01c6.55 0 11.89-5.34 11.89-11.89a11.82 11.82 0 0 0-3.48-8.41Z"/></svg>`
  );
}

/** COPY.telegramUrl, or a t.me link made from COPY.telegram; "" when both
 * are empty, and every Telegram button and row hides. */
function telegramHref() {
  const handle = String(COPY.telegram || '').trim().replace(/^@/, '');
  return String(COPY.telegramUrl || '').trim() || (handle ? 'https://t.me/' + encodeURIComponent(handle) : '');
}

/** Telegram's logo (filled, like whatsappIcon()). */
function telegramIcon(cls = 'icon icon-sm') {
  return (
    `<svg class="${cls}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24Zm5.56 7.2-1.97 9.3c-.15.66-.54.82-1.09.51l-3-2.21-1.45 1.4c-.16.16-.3.29-.6.29l.21-3.05 5.56-5.02c.24-.21-.05-.33-.37-.12L7.98 12.6l-2.96-.92c-.64-.2-.66-.64.14-.95l11.57-4.46c.54-.2 1.01.13.83.93Z"/></svg>`
  );
}

/** The WhatsApp (`wa`, already made), Telegram and Instagram buttons, each
 * only while data.js has it; the first one shown is the main one. Used by
 * the checkout box and the Snapp Pay banner. `waAttr` marks the WhatsApp
 * link for refreshWhatsAppLink(). */
function contactLinksHtml(wa, waAttr = 'data-wa') {
  const tg = telegramHref();
  const ig = String(COPY.instagramUrl || '').trim();
  return [
    wa ? `<a class="btn btn-accent" ${waAttr} href="${esc(wa)}" target="_blank" rel="noopener noreferrer">${whatsappIcon()}ارسال پیام در واتساپ</a>` : '',
    tg ? `<a class="btn ${wa ? 'btn-ghost' : 'btn-accent'}" href="${esc(tg)}" target="_blank" rel="noopener noreferrer">${telegramIcon()}پیام در تلگرام</a>` : '',
    ig ? `<a class="btn ${wa || tg ? 'btn-ghost' : 'btn-accent'}" href="${esc(ig)}" target="_blank" rel="noopener">${icon('instagram', 'icon icon-sm')}پیام در اینستاگرام</a>` : '',
  ]
    .filter(Boolean)
    .join('\n            ');
}

/** The checkout box: WhatsApp (with the cart), Telegram, Instagram, the
 * contact page. WhatsApp, Telegram, Instagram and the «یا تماس بگیرید» line
 * each show only while data.js has them; the contact page is always there.
 * The first button shown is the main one. */
function payByContactHtml() {
  const tel = contactTelHref();
  return `
        <div class="pay-contact" role="note">
          <p>${state.pay === 'card' && ONLINE_PAYMENT.enabled ? CARD_TO_CARD_MSG : ONLINE_OFF_MSG}</p>
          <div class="pay-contact-links">
            ${contactLinksHtml(whatsAppHref())}
            <button class="btn btn-ghost" data-nav="#/contact">صفحه‌ی تماس با ما</button>
          </div>
        </div>${
          tel ? `\n        <p class="pay-contact-call">یا تماس بگیرید: <a class="ltr" href="${tel}">${esc(COPY.contactPhone)}</a></p>` : ''
        }`;
}

const SNAPP_PAY_MSG =
  'برای خرید اقساطی با اسنپ‌پی، از طریق تلگرام، واتساپ یا اینستاگرام پیام بدهید تا خرید شما را با هم نهایی کنیم.';

/** Checkout's Snapp Pay banner: the logos (plain images), a line and the
 * بیشتر/بستن toggle (state.snappPayOpen). Open, it shows SNAPP_PAY_MSG and
 * the WhatsApp (cart + instalment line), Telegram and Instagram buttons.
 * No link to Snapp Pay, no order, no request. */
function snappPayBannerHtml() {
  const open = state.snappPayOpen;
  return `<div class="alert alert-whatsapp snapp-pay-banner ${open ? 'open' : ''}" style="margin-top:18px">
      <div class="snapp-pay-logo-header">
        <img class="snapp-pay-logo" src="images/snapp-pay-logo.png" alt="Snapp Pay" onerror="this.style.display='none'">
        <img class="snapp-pay-logo snapp-pay-logo-fa" src="images/snapp-pay-logo-fa.png" alt="اسنپ‌پی" onerror="this.style.display='none'">
      </div>
      <span>برای خرید اقساطی با اسنپ‌پی در ۴ قسط گزینه بیشتر کلیک کن</span>
      <button
        class="snapp-pay-more"
        data-act="snapp-pay-toggle"
        aria-expanded="${open}"
        aria-controls="snapp-pay-body"
      >${open ? 'بستن' : 'بیشتر'}</button>
      <div class="snapp-pay-body" id="snapp-pay-body">
        <p>${SNAPP_PAY_MSG}</p>
        <div class="pay-contact-links">
          ${contactLinksHtml(whatsAppHref('snapp'), 'data-wa="snapp"')}
        </div>
      </div>
    </div>`;
}

/** The mobile action bar's button when online payment isn't the choice:
 * WhatsApp with the cart if there is a number, else Instagram. */
function payByContactBarHtml() {
  const wa = whatsAppHref();
  return wa
    ? `<a class="btn btn-accent" data-wa href="${esc(wa)}" target="_blank" rel="noopener noreferrer">${whatsappIcon()} پیام در واتساپ</a>`
    : `<a class="btn btn-accent" href="${esc(COPY.instagramUrl)}" target="_blank" rel="noopener">${icon('instagram', 'icon icon-sm')} ارتباط برای پرداخت</a>`;
}

// The city field and the cart update the page without re-rendering it, so a
// WhatsApp link made at render time could carry an old total or city: make
// it again the moment it is pressed or clicked (the Snapp Pay banner's one,
// data-wa="snapp", keeps its instalment line). Never renders, never sends.
function refreshWhatsAppLink(e) {
  const a = e.target && e.target.closest ? e.target.closest('a[data-wa]') : null;
  const href = a ? whatsAppHref(a.getAttribute && a.getAttribute('data-wa') === 'snapp' ? 'snapp' : undefined) : '';
  if (href) a.href = href;
}
document.addEventListener('pointerdown', refreshWhatsAppLink, true);
document.addEventListener('click', refreshWhatsAppLink, true);

function screenPayment() {
  const r = state.paymentResult || { code: null, ok: false };
  const trackBtn = `<button class="btn ${r.ok ? 'btn-primary' : 'btn-ghost'}" data-nav="#/track">پیگیری سفارش</button>`;
  return `
  <div class="shell-narrow screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <div class="done">
      <div class="done-mark">${icon(r.ok ? 'check' : 'x')}</div>
      <h1 class="page-title">${r.ok ? 'پرداخت انجام شد' : 'پرداخت انجام نشد'}</h1>
      <p class="lead" style="margin:12px auto 0">${
        r.ok
          ? 'از خرید شما سپاسگزاریم. سفارش شما پس از تأیید پرداخت آماده‌سازی می‌شود.'
          : 'پرداخت این سفارش کامل نشد. سبد خرید شما محفوظ است و می‌توانید دوباره تلاش کنید.'
      }</p>
      ${r.code ? `<div class="order-code ltr">${esc(r.code)}</div>` : ''}
    </div>

    <div class="alert alert-info" style="margin-top:24px">
      این صفحه فقط برای اطلاع‌رسانی است. وضعیت قطعی پرداخت و سفارش را در «پیگیری سفارش» با کد سفارش و شماره موبایل خود ببینید.
      ${r.ok ? ' هزینه‌ی ارسال جداگانه هنگام تحویل پرداخت می‌شود.' : ''}
    </div>
    ${
      r.ok
        ? ''
        : `<div class="alert alert-error" style="margin-top:12px">اگر مبلغی از حساب شما کسر شده ولی پرداخت تأیید نشده، مبلغ معمولاً ظرف ۷۲ ساعت توسط بانک بازگردانده می‌شود. در غیر این صورت از طریق واتساپ، تلگرام یا اینستاگرام به ما پیام بدهید.</div>`
    }

    <div style="display:flex;gap:12px;margin-top:24px;flex-wrap:wrap">
      ${r.ok ? trackBtn + '<button class="btn btn-ghost" data-nav="#/shop">ادامه‌ی خرید</button>'
             : '<button class="btn btn-primary" data-nav="#/checkout">تلاش دوباره</button>' + (r.code ? trackBtn : '') + '<button class="btn btn-ghost" data-nav="#/contact">تماس با ما</button>'}
    </div>
  </div>`;
}

function screenAbout() {
  return `
  <div class="shell screen">
    <div class="about-grid">
      <div class="about-body motif-anchor">
        <img class="page-motif page-motif--start" src="images/motif-flower.png" alt="">
        <h1 class="page-title">${esc(COPY.aboutTitle)}</h1>
        ${COPY.aboutBody.map((p) => `<p class="lead">${esc(p)}</p>`).join('')}
        <div class="stat-row">
          ${COPY.aboutStats
            .map((s) => `<div class="stat"><b>${esc(s.value)}</b><span>${esc(s.label)}</span></div>`)
            .join('')}
        </div>
      </div>
      <div class="media"><img src="images/banner-lamps.jpg" alt="آباژور سفالی یاسی با شید پارچه‌ای روی میز چوبی"></div>
    </div>

    <section class="block">
      <div class="studio-strip">
        <div class="media"><img src="images/studio-1.jpg" alt="قطعه‌های آماده در استودیو"></div>
        <div class="studio-note">
          <h3>${esc(COPY.studioTitle)}</h3>
          <p>${esc(COPY.studioBody)}</p>
          <div><button class="btn btn-accent" data-nav="#/contact">سفارش خاص دارید؟</button></div>
        </div>
      </div>
    </section>
  </div>`;
}

function screenFaq() {
  return `
  <div class="shell-narrow screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <h1 class="page-title">سوالات متداول</h1>
    <div style="margin-top:24px;border-top:1px solid var(--color-divider)">
      ${COPY.faq
        .map(
          (row, i) => `
        <div class="faq-item ${state.faqOpen === i ? 'open' : ''}">
          <button class="faq-q" data-act="faq" data-id="${i}" aria-expanded="${state.faqOpen === i}">
            <span>${esc(row.q)}</span>${icon('chevronDown', 'icon icon-sm')}
          </button>
          <div class="faq-a">${row.a}</div>
        </div>`
        )
        .join('')}
    </div>
    <div class="panel" style="margin-top:30px;display:flex;gap:18px;align-items:center;justify-content:space-between;flex-wrap:wrap">
      <div>
        <b style="font-size:17px">پاسخ‌تان را پیدا نکردید؟</b>
        <div class="muted">در اینستاگرام یا از فرم تماس بپرسید.</div>
      </div>
      <button class="btn btn-primary" data-nav="#/contact">تماس با ما</button>
    </div>
  </div>`;
}

/** Same limits and mobile rule as api/contact.js (which re-checks everything). */
const CONTACT_NAME_MAX = 100;
const CONTACT_MSG_MIN = 5;
const CONTACT_MSG_MAX = 2000;

/** Iranian mobile in any common shape (09…, +989…, 989…, 9…) → 09XXXXXXXXX, or null. */
function contactMobile(raw) {
  const v = String(raw ?? '').replace(/[\s-]/g, '');
  const m = v.match(/^(?:\+98|0098|98|0)?(9[0-9]{9})$/);
  return m ? '0' + m[1] : null;
}

function screenContact() {
  const c = state.contact;
  if (state.contactSent) {
    return `
    <div class="shell-narrow screen">
      <div class="done">
        <div class="done-mark">${icon('check')}</div>
        <h1 class="page-title">پیام شما ارسال شد</h1>
        <p class="lead" style="margin:12px auto 0">پیام‌تان به دست ما رسید. معمولاً ظرف یک روز کاری پاسخ می‌دهیم.</p>
      </div>
      <div style="display:flex;gap:12px;margin-top:22px;flex-wrap:wrap">
        <button class="btn btn-primary" data-nav="#/shop">بازگشت به فروشگاه</button>
        <button class="btn btn-ghost" data-act="contact-reset">نوشتن پیام دیگر</button>
      </div>
    </div>`;
  }

  return `
  <div class="shell-narrow screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <h1 class="page-title">تماس با ما</h1>
    <p class="lead" style="margin-top:12px">${esc(COPY.contactIntro)}</p>

    <div class="form-grid" style="margin-top:26px">
      <div class="field">
        <label for="c-name">نام</label>
        <input class="input" id="c-name" value="${esc(c.name)}" autocomplete="name">
      </div>
      <div class="field">
        <label for="c-phone">شماره موبایل</label>
        <input class="input ltr" id="c-phone" inputmode="tel" value="${esc(c.phone)}" autocomplete="tel" placeholder="09121234567">
      </div>
      <div class="field span-2">
        <label for="c-msg">پیام</label>
        <textarea class="input" id="c-msg" maxlength="${CONTACT_MSG_MAX}">${esc(c.msg)}</textarea>
      </div>
      <div aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden">
        <label for="c-website">وب‌سایت</label>
        <input id="c-website" tabindex="-1" autocomplete="off" value="${esc(c.website)}">
      </div>
    </div>
    ${state.contactError ? `<div class="alert alert-error">${esc(state.contactError)}</div>` : ''}
    <button class="btn btn-accent" style="margin-top:18px" data-act="send-contact" ${state.contactSending ? 'disabled' : ''}>${
      state.contactSending ? 'در حال ارسال...' : 'ارسال پیام'
    }</button>

    <div class="panel" style="margin-top:30px;display:flex;flex-direction:column;gap:14px">
      ${
        messageOnlyWhatsAppHref()
          ? `<div style="display:flex;align-items:center;gap:12px">
        ${whatsappIcon('icon')}<a href="${esc(messageOnlyWhatsAppHref())}" target="_blank" rel="noopener noreferrer">پیام در واتساپ</a>
      </div>`
          : ''
      }
      ${
        telegramHref()
          ? `<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        ${telegramIcon('icon')}<a href="${esc(telegramHref())}" target="_blank" rel="noopener noreferrer">پیام در تلگرام</a>${
              COPY.telegram ? `<a class="ltr" href="${esc(telegramHref())}" target="_blank" rel="noopener noreferrer">@${esc(String(COPY.telegram).replace(/^@/, ''))}</a>` : ''
            }
      </div>`
          : ''
      }
      <div style="display:flex;align-items:center;gap:12px">
        ${icon('instagram')}
        <a class="ltr" href="${esc(COPY.instagramUrl)}" target="_blank" rel="noopener">@${esc(COPY.instagram)}</a>
      </div>
      ${
        contactPhoneIntl()
          ? `<div style="display:flex;align-items:center;gap:12px">
        ${icon('phone')}<span class="ltr" style="direction:ltr">${esc(COPY.contactPhone)}</span>
      </div>`
          : ''
      }
      <div style="display:flex;align-items:center;gap:12px">
        ${icon('clock')}<span>${COPY.contactHours}</span>
      </div>
    </div>
  </div>`;
}

// Which status values light up which step of the three-step tracker.
// pending/paid -> step 1, preparing -> step 2, shipped/delivered -> step 3.
// 'cancelled' (and anything unrecognized) maps to 0 — no step highlighted.
// Online-payment statuses (pending_payment / payment_failed) also map to 0
// and get their own notice below instead.
const TRACK_STEP = { pending: 1, paid: 1, preparing: 2, shipped: 3, delivered: 3 };
const TRACK_PAYMENT_NOTICE = {
  pending_payment: 'پرداخت آنلاین این سفارش هنوز تأیید نشده است. اگر پرداخت را کامل نکرده‌اید، سفارش ارسال نمی‌شود.',
  payment_failed: 'پرداخت آنلاین این سفارش ناموفق بود و سفارش ارسال نمی‌شود. اگر مبلغی از حساب شما کسر شده، از طریق واتساپ، تلگرام یا اینستاگرام به ما پیام بدهید.',
};

function screenTrack() {
  const d = state.trackData;
  const step = d ? TRACK_STEP[d.status] || 0 : 0;
  const cancelled = d && d.status === 'cancelled';

  return `
  <div class="shell-narrow screen">
    <img class="page-motif" src="images/motif-flower.png" alt="">
    <h1 class="page-title">پیگیری سفارش</h1>
    <p class="lead" style="margin-top:12px">کد سفارش و شماره موبایلی که هنگام ثبت سفارش وارد کرده‌اید را وارد کنید.</p>

    <div style="display:flex;gap:12px;align-items:flex-end;margin-top:22px;flex-wrap:wrap">
      <div class="field" style="flex:1;min-width:220px">
        <label for="track">کد سفارش</label>
        <div class="input-prefixed ltr">
          <span class="input-prefix-badge">GH-</span>
          <input class="input-prefixed-field" id="track" placeholder="140001" value="${esc(state.trackCode)}">
        </div>
      </div>
      <div class="field" style="flex:1;min-width:220px">
        <label for="track-phone">شماره موبایل</label>
        <div class="input-prefixed ltr">
          <span class="input-prefix-badge">🇮🇷 +98</span>
          <input class="input-prefixed-field" id="track-phone" placeholder="912 123 4567" value="${esc(
            formatDigitsForDisplay(state.trackPhone, [3, 3, 4])
          )}">
        </div>
      </div>
      <button class="btn btn-primary" data-act="track-submit" ${state.trackLoading ? 'disabled' : ''}>${state.trackLoading ? 'در حال بررسی…' : 'پیگیری'}</button>
    </div>

    ${state.trackError ? `<div class="alert alert-error" style="margin-top:18px">${esc(state.trackError)}</div>` : ''}
    ${cancelled ? `<div class="alert alert-error" style="margin-top:18px">این سفارش لغو شده است.</div>` : ''}
    ${d && TRACK_PAYMENT_NOTICE[d.status] ? `<div class="alert alert-error" style="margin-top:18px">${esc(TRACK_PAYMENT_NOTICE[d.status])}</div>` : ''}

    ${d && !cancelled ? `
      <div class="track-items">
        <b>${esc(d.code)}</b>
        <ul>
          ${d.items.map((it) => `<li><span>${esc(it.name_fa)}</span><span>${FA(it.qty)} عدد</span></li>`).join('')}
        </ul>
        <div class="track-total"><span>جمع کل</span><span>${money(d.total)}</span></div>
      </div>
    ` : ''}

    <div class="track-steps ${d ? 'has-status' : ''}">
      <div class="track-step ${step >= 1 ? 'is-active' : ''}">${icon('check')}<div><b>ثبت سفارش</b><span>سفارش دریافت شد</span></div></div>
      <div class="track-step ${step >= 2 ? 'is-active' : ''}">${icon('package')}<div><b>آماده‌سازی</b><span>بسته‌بندی در استودیو، یک تا دو روز کاری</span></div></div>
      <div class="track-step ${step >= 3 ? 'is-active' : ''}">${icon('truck')}<div><b>ارسال</b><span>کد رهگیری پس از تحویل به پست پیامک می‌شود</span></div></div>
    </div>
  </div>`;
}

/* ---- Render ------------------------------------------------------------- */

const SCREENS = {
  home: screenHome,
  shop: screenShop,
  collection: screenCollection,
  product: screenProduct,
  cart: screenCart,
  checkout: screenCheckout,
  about: screenAbout,
  contact: screenContact,
  faq: screenFaq,
  track: screenTrack,
  payment: screenPayment,
};

const TITLES = {
  home: 'Glow Home — لوازم دست‌ساز خانه',
  shop: 'فروشگاه — Glow Home',
  collection: 'دسته — Glow Home',
  product: 'محصول — Glow Home',
  cart: 'سبد خرید — Glow Home',
  checkout: 'تسویه‌حساب — Glow Home',
  about: 'درباره ما — Glow Home',
  contact: 'تماس — Glow Home',
  faq: 'سوالات متداول — Glow Home',
  track: 'پیگیری سفارش — Glow Home',
  payment: 'نتیجه‌ی پرداخت — Glow Home',
};

/** Screens that list or price products: they wait for the live catalog. */
const CATALOG_SCREENS = new Set([screenHome, screenShop, screenCollection, screenProduct, screenCart, screenCheckout]);

const CATALOG_ERROR =
  'در حال حاضر دریافت محصولات ممکن نیست. لطفاً اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.';

function screenCatalogStatus() {
  if (state.catalog === 'error') {
    return `
  <div class="shell screen">
    <div class="empty" style="margin-top:24px" role="alert">
      <h3 class="section-title">محصولات بارگذاری نشد</h3>
      <p>${esc(CATALOG_ERROR)}</p>
      <button class="btn btn-primary" data-act="catalog-retry">تلاش دوباره</button>
    </div>
  </div>`;
  }
  return `
  <div class="shell screen">
    <div class="empty" style="margin-top:24px" role="status">
      <p>در حال بارگذاری محصولات…</p>
    </div>
  </div>`;
}

/** header() output from the last render. The search box's value is set on
 * the element (not in this HTML), so typing never changes it. */
let lastChrome = '';
/** True while render() replaces the page. Removing a focused field makes
 * Chrome fire focusout on it; the focusout handler ignores those. */
let rendering = false;

function render() {
  const screen = SCREENS[state.route] || screenHome;
  const body = (state.catalog !== 'ready' && CATALOG_SCREENS.has(screen) ? screenCatalogStatus : screen)();
  document.title = TITLES[state.route] || TITLES.home;

  const chrome = header();
  const rest = '<main>' + body + '</main>' + footer() + tabbar() + renderLightbox();
  const app = $('#app');
  const head = $('#app > header');
  const box = document.getElementById('q');
  rendering = true;
  try {
    if (head && box && chrome === lastChrome) {
      // Header unchanged: leave it — and the search input — in place, so the
      // input keeps focus, caret and any IME composition while typing.
      while (head.nextSibling) head.nextSibling.remove();
      head.insertAdjacentHTML('afterend', rest);
      if (box.value !== state.query) box.value = state.query;
    } else {
      // The header itself changed (cart badge, catalog loaded): rebuild everything, and
      // put focus and caret back if the search box had them.
      const focused = box && document.activeElement === box;
      const start = focused ? box.selectionStart : null;
      const end = focused ? box.selectionEnd : null;
      app.innerHTML = chrome + rest;
      const fresh = document.getElementById('q');
      if (fresh) {
        fresh.value = state.query;
        if (focused) {
          fresh.focus();
          if (start !== null) fresh.setSelectionRange(start, end);
        }
      }
    }
  } finally {
    rendering = false;
  }
  lastChrome = chrome;
  syncNav();

  document.body.classList.toggle('has-action-bar', !!$('.action-bar'));
  hydrateMedia();
}

/* ---- Events ------------------------------------------------------------- */

/** Read the live value of an input that exists on the current screen. */
function val(id) {
  const el = document.getElementById(id);
  return el ? el.value : '';
}

/** Pull checkout / contact field values out of the DOM before acting on them. */
function syncForm() {
  if (state.route === 'checkout') {
    // phone/postcode show live-formatted spaces (see applyDigitGrouping) —
    // strip them back out here so state.form always holds the plain digits
    // that isValidIranPhone/isValidPostcode/normalize* etc. expect.
    ['name', 'phone', 'city', 'address', 'postcode', 'note'].forEach((k) => {
      const el = document.getElementById(k);
      if (!el) return;
      state.form[k] = k === 'phone' || k === 'postcode' ? el.value.replace(/\s+/g, '') : el.value;
    });
    const cityChoiceEl = document.getElementById('city-choice');
    if (cityChoiceEl) state.form.cityChoice = cityChoiceEl.value;
    syncShippingToCity();
  }
  if (state.route === 'contact') {
    const map = { 'c-name': 'name', 'c-phone': 'phone', 'c-msg': 'msg', 'c-website': 'website' };
    Object.entries(map).forEach(([id, k]) => {
      const el = document.getElementById(id);
      if (el) state.contact[k] = el.value;
    });
  }
  if (state.route === 'cart') {
    const el = document.getElementById('code');
    if (el) state.code = el.value;
  }
  if (state.route === 'track') {
    const codeEl = document.getElementById('track');
    if (codeEl) state.trackCode = codeEl.value;
    const phoneEl = document.getElementById('track-phone');
    if (phoneEl) state.trackPhone = phoneEl.value.replace(/\s+/g, '');
  }
}

function placeOrder() {
  // Online payment is the only way to place an order: «کارت به کارت» shows
  // payByContactHtml() instead of a button, and nothing is sent for it.
  if (!isOnlinePayment()) return;
  // Already submitting: a second click (or tap on the other pay button) does
  // nothing at all — it can never start a second order.
  if (state.placingOrder) return;
  syncForm();
  const t = totals();
  const f = state.form;

  if (!t.rows.length) return fail('سبد خرید خالی است.');

  // Point 4: re-check every field at once on submit (not stop-at-the-first
  // failure) so a field never left/blurred still gets caught, and every
  // problem shows inline at the same time rather than one at a time.
  Object.keys(FIELD_VALIDATORS).forEach(validateCheckoutField);
  const hasFieldError = Object.values(state.formErrors).some(Boolean);

  state.error = '';

  if (hasFieldError || state.error) {
    render();
    if (state.error) $('.alert-error')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }

  // Reconstruct the full number from the fixed "+98" the UI shows plus the
  // bare digits the customer typed — same "fixed prefix, customer only
  // types the rest" pattern as buildOrderCode() for /track's order code.
  // f.phone itself is left as the bare digits (that's what the input keeps
  // showing); fullPhone is only used for what actually gets sent.
  const fullPhone = '+98' + f.phone.trim();
  if (f.postcode.trim()) f.postcode = normalizePostcode(f.postcode);

  state.placingOrder = true;
  state.error = '';
  render();

  const payload = {
    customer: { name: f.name, phone: fullPhone, city: f.city, address: f.address, postcode: f.postcode },
    note: f.note,
    items: t.rows.map((r) => ({ cartKey: r.cartKey, qty: r.qty })),
    shipping_method: state.ship,
    discount_code: state.appliedCode,
    // The total on screen. The payment server prices the order itself and
    // only compares: a different total (a campaign ended…) means no order.
    expected_total: t.total,
  };

  startOnlinePayment(payload, fail);

  function fail(msg) {
    state.error = msg;
    state.placingOrder = false;
    render();
    $('.alert-error')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

/* ---- Online payment (ZarinPal, behind ONLINE_PAYMENT.enabled) -----------
   «درگاه پرداخت آنلاین» — the only way to place an order. With the flag off
   (or «کارت به کارت» chosen) checkout shows payByContactHtml() instead. */

function isOnlinePayment() {
  return ONLINE_PAYMENT.enabled && state.pay === 'gateway';
}

const ZARINPAL_STARTPAY = /^https:\/\/(payment|sandbox)\.zarinpal\.com\/pg\/StartPay\/[A-Za-z0-9]+$/;
const GATEWAY_FAIL = 'اتصال به درگاه پرداخت برقرار نشد. لطفاً چند دقیقه بعد دوباره تلاش کنید.';

// The payment server answers within 25 s (its own limit); past this the
// customer gets an error and an enabled «پرداخت آنلاین» button to try again,
// not an endless «در حال انتقال به درگاه…». They have not paid anything yet.
const CHECKOUT_TIMEOUT_MS = 30000;
const GATEWAY_TIMEOUT =
  'پاسخی از درگاه پرداخت دریافت نشد. هیچ مبلغی از حساب شما کسر نشده است. لطفاً دوباره تلاش کنید.';

function startOnlinePayment(payload, fail) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CHECKOUT_TIMEOUT_MS);
  fetch(ONLINE_PAYMENT.apiUrl + '/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: ctrl.signal,
  })
    .then((r) => r.json())
    .then((res) => {
      if (res.code === 'price_changed') return priceChanged(res, fail);
      if (!res.ok) return fail(res.error || GATEWAY_FAIL);
      // Only ever leave the site for ZarinPal's own StartPay page.
      if (typeof res.url !== 'string' || !ZARINPAL_STARTPAY.test(res.url)) return fail(GATEWAY_FAIL);
      // The cart is kept on purpose: a cancelled payment shouldn't empty
      // it. It's cleared on the #/payment/<code>/ok page instead.
      location.href = res.url;
    })
    .catch(() => fail(ctrl.signal.aborted ? GATEWAY_TIMEOUT : GATEWAY_FAIL))
    .finally(() => clearTimeout(timer));
}

/** The payment server's total differs from the one shown (a campaign
 * ended or started, a price changed): nothing was ordered or charged.
 * Reload prices and campaigns, show the new total, and let the customer
 * press «پرداخت آنلاین» again. */
function priceChanged(res, fail) {
  const shown = Number.isSafeInteger(res.total) ? 'مبلغ جدید: ' + money(res.total) + '. ' : '';
  const msg =
    'مبلغ سفارش تغییر کرده است (مثلاً یک تخفیف یا هزینه بسته‌بندی تغییر کرده است). ' +
    shown +
    'هیچ مبلغی پرداخت نشده است؛ سبد را بررسی کنید و دوباره «پرداخت آنلاین» را بزنید.';
  return refreshPrices().then(() => fail(msg), () => fail(msg));
}

// Coming back from ZarinPal with the browser's Back button can restore this
// page from the back/forward cache with the button still disabled.
window.addEventListener('pageshow', (e) => {
  if (ONLINE_PAYMENT.enabled && e.persisted && state.placingOrder) {
    state.placingOrder = false;
    render();
  }
});

const ACTIONS = {
  cart: () => go('cart'),
  track: () => go('track'),

  // The menu never calls render(): see "Navigation menu" below.
  menu: () => setMenuOpen(!state.menuOpen),
  'menu-close': () => setMenuOpen(false),

  open: (id) => go('p/' + id),

  fav: (id) => {
    if (state.favs[id]) delete state.favs[id];
    else state.favs[id] = true;
    saveStore();
    render();
  },

  add: (id) => {
    if (!addToCart(id, 1)) return go('p/' + parseCartKey(id).id);
    render();
  },

  ask: (id) => {
    const p = byId(id);
    state.contact.msg = 'لطفاً موجودی «' + (p ? p.fa : id) + '» را به من اطلاع دهید.';
    state.contactSent = false;
    state.contactError = '';
    go('contact');
  },

  'add-current': (id) => {
    if (!addToCart(id, state.qty)) return render();
    go('cart');
  },

  'buy-now': (id) => {
    if (!addToCart(id, state.qty)) return render();
    go('checkout');
  },

  'qty-inc': () => {
    state.qty += 1;
    render();
  },
  'qty-dec': () => {
    state.qty = Math.max(1, state.qty - 1);
    render();
  },

  'row-inc': (id) => {
    setQty(id, (state.cart[id] || 0) + 1);
    render();
  },
  'row-dec': (id) => {
    setQty(id, (state.cart[id] || 0) - 1);
    render();
  },
  'row-del': (id) => {
    setQty(id, 0);
    render();
  },

  filter: (id) => {
    state.filter = id;
    state.subFilter = 'all';
    state.styleFilter = 'all';
    if (state.route !== 'shop') go('shop');
    else render();
  },

  subfilter: (id) => {
    state.subFilter = id;
    render();
  },

  stylefilter: (id) => {
    state.styleFilter = id;
    render();
  },

  sort: () => {
    state.sort = NEXT_SORT[state.sort];
    render();
  },

  'open-lightbox': (id, dataset) => {
    state.lightbox = { id, index: Number(dataset?.index || 0) };
    render();
  },
  'lightbox-close': () => {
    state.lightbox = null;
    render();
  },
  'lightbox-next': () => {
    if (!state.lightbox) return;
    const p = byId(state.lightbox.id);
    const n = (p?.photos?.length || 1);
    state.lightbox.index = (state.lightbox.index + 1) % n;
    render();
  },
  'lightbox-prev': () => {
    if (!state.lightbox) return;
    const p = byId(state.lightbox.id);
    const n = (p?.photos?.length || 1);
    state.lightbox.index = (state.lightbox.index - 1 + n) % n;
    render();
  },

  'catalog-retry': () => {
    if (state.catalog === 'loading') return;
    loadProductsFromSupabase();
  },

  'clear-search': () => {
    state.query = '';
    state.filter = 'all';
    go('shop');
  },

  'apply-code': () => {
    syncForm();
    const key = state.code.trim().toUpperCase();
    if (Object.prototype.hasOwnProperty.call(DISCOUNT_CODES, key)) {
      state.appliedCode = key;
      state.codeMsg = 'کد ' + key + ' اعمال شد: ' + FA(Math.round(DISCOUNT_CODES[key] * 100)) + '٪ تخفیف';
    } else {
      state.appliedCode = null;
      state.codeMsg = 'این کد معتبر نیست.';
    }
    render();
  },

  ship: (id) => {
    syncForm();
    state.ship = id;
    render();
  },
  pay: (id) => {
    syncForm();
    state.pay = id;
    render();
  },

  'place-order': placeOrder,

  faq: (id) => {
    const i = Number(id);
    state.faqOpen = state.faqOpen === i ? -1 : i;
    render();
  },

  'snapp-pay-toggle': () => {
    state.snappPayOpen = !state.snappPayOpen;
    render();
  },

  'send-contact': () => {
    if (state.contactSending) return;
    syncForm();
    const c = state.contact;
    const fail = (msg) => {
      state.contactError = msg;
      state.contactSending = false;
      render();
    };
    if (!c.name.trim()) return fail('نام را وارد کنید.');
    if (c.name.trim().length > CONTACT_NAME_MAX) return fail('نام بیش از حد طولانی است.');
    if (!c.phone.trim()) return fail('شماره موبایل را وارد کنید.');
    if (containsPersianOrArabicDigits(c.phone)) return fail('لطفاً شماره موبایل را با اعداد انگلیسی وارد کنید.');
    if (!contactMobile(c.phone)) return fail('شماره موبایل معتبر نیست (مثلاً 09121234567).');
    if (c.msg.trim().length < CONTACT_MSG_MIN) return fail('متن پیام را بنویسید.');
    if (c.msg.trim().length > CONTACT_MSG_MAX) return fail(`پیام نباید بیشتر از ${CONTACT_MSG_MAX} نویسه باشد.`);

    state.contactError = '';
    state.contactSending = true;
    render();

    fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: c.name, phone: c.phone, message: c.msg, website: c.website }),
    })
      .then((r) => r.json())
      .then((res) => {
        if (!res.ok) return fail(res.error || 'ارسال پیام با خطا مواجه شد. لطفاً دوباره تلاش کنید.');
        state.contactSending = false;
        state.contactSent = true;
        render();
      })
      .catch(() => fail('اتصال برقرار نشد. اینترنت خود را بررسی کنید و دوباره تلاش کنید.'));
  },

  'contact-reset': () => {
    state.contactSent = false;
    state.contact = { name: '', phone: '', msg: '', website: '' };
    render();
  },

  'track-submit': () => {
    syncForm();
    const code = buildOrderCode(state.trackCode); // customer only types the digits; GH- is reconstructed here
    const phone = state.trackPhone.trim();

    state.trackError = '';
    state.trackData = null;

    if (containsPersianOrArabicDigits(phone)) {
      state.trackError = 'لطفاً شماره موبایل را با اعداد انگلیسی وارد کنید.';
      render();
      return;
    }
    if (!code || phone.replace(/\D/g, '').length < 10) {
      state.trackError = 'کد سفارش و شماره موبایل را کامل وارد کنید.';
      render();
      return;
    }
    if (state.trackLoading) return; // already checking — ignore a double-click

    // Reconstruct with the fixed "+98" the UI shows, then normalize to the
    // SAME canonical 09XXXXXXXXX form checkout stores — api/track-order.js
    // matches by stripping non-digits and comparing directly against the
    // stored value, with no awareness of +98/country-code prefixes at all,
    // so sending the "+98" form as-is would never match a real order
    // (verified: normalizePhone('+989121234567') -> '989121234567', which
    // is NOT '09121234567', the actual stored value). Sending the
    // canonical form instead keeps api/track-order.js completely
    // untouched — it never sees anything but what it's always received.
    const canonicalPhone = normalizeIranPhone('+98' + phone);

    state.trackLoading = true;
    render();

    fetch('/api/track-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, phone: canonicalPhone }),
    })
      .then((r) => r.json())
      .then((res) => {
        state.trackLoading = false;
        if (!res.ok) {
          state.trackError = res.error || 'کد سفارش یا شماره موبایل مطابقت ندارد.';
        } else {
          state.trackData = res;
        }
        render();
      })
      .catch(() => {
        state.trackLoading = false;
        state.trackError = 'اتصال برقرار نشد. اینترنت خود را بررسی کنید و دوباره تلاش کنید.';
        render();
      });
  },
};

document.addEventListener('click', (e) => {
  // A click outside the open menu (and not on the hamburger) closes it.
  if (state.menuOpen && !e.target.closest('#site-menu, #menu-btn')) setMenuOpen(false);
  const navEl = e.target.closest('[data-nav]');
  if (navEl) {
    e.preventDefault();
    syncForm();
    setMenuOpen(false);
    go(navEl.dataset.nav.replace(/^#\//, ''));
    return;
  }

  const actEl = e.target.closest('[data-act]');
  if (!actEl) return;
  const fn = ACTIONS[actEl.dataset.act];
  if (fn) {
    e.preventDefault();
    fn(actEl.dataset.id, actEl.dataset);
  }
});

// Size-picker dropdown on a product page — changing it swaps which variant
// is shown/priced/added to cart, without leaving the page.
document.addEventListener('change', (e) => {
  if (e.target.id === 'height-picker') {
    state.selectedHeight = Number(e.target.value);
    render();
  }
  if (e.target.id === 'color-picker') {
    state.selectedColorIndex = Number(e.target.value);
    render();
  }
  if (e.target.id === 'shade-picker') {
    state.selectedShade = e.target.value;
    render();
  }
  // شهر determines the only valid shipping method (see shippingMethodForCity)
  // — a <select> fires 'change' the instant a new option is picked, so this
  // reacts immediately. Picking "تهران" needs no further input; picking
  // "شهرستان" reveals the #city text field, handled by the focusout
  // listener below once the customer actually types a city and leaves it.
  if (e.target.id === 'city-choice') {
    state.form.cityChoice = e.target.value;
    state.form.city = state.form.cityChoice === 'tehran' ? 'تهران' : '';
    syncShippingToCity();
    validateCheckoutField('city');
    render();
  }
});

/* ---- No re-render during a press ------------------------------------------
   A click only fires when the button released is the one pressed. Leaving a
   checkout field by pressing «پرداخت آنلاین» blurs the field first, and its
   focusout re-render used to replace the button between press and release:
   the first click did nothing, the second worked. While a press (mouse, touch
   or pen) is in progress, renderWhenIdle() only notes that a render is due;
   it runs right after that press's click (or 1 s later if no click comes),
   so the click always lands on the button that was pressed. */
const PRESS_FALLBACK_MS = 1000;
let pressActive = false;
let pressTimer = null;
let renderPending = false;

function endPress() {
  if (!pressActive) return;
  pressActive = false;
  clearTimeout(pressTimer);
  if (!renderPending) return;
  renderPending = false;
  // The press may have moved focus to another field: keep what's typed
  // there, and keep it focused (with its caret) after the render.
  syncForm();
  const active = document.activeElement;
  const id = active && active.id;
  const caret = id && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
  render();
  const el = id && document.getElementById(id);
  if (el && el !== document.activeElement) {
    el.focus();
    if (caret) {
      try {
        el.setSelectionRange(caret[0], caret[1]);
      } catch {
        /* inputs like <select> have no caret */
      }
    }
  }
}

function renderWhenIdle() {
  if (pressActive) renderPending = true;
  else render();
}

document.addEventListener(
  'pointerdown',
  () => {
    pressActive = true;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(endPress, PRESS_FALLBACK_MS);
  },
  true
);
// Capture phase: runs before the click's action; the pending render waits
// until after it.
document.addEventListener('click', () => setTimeout(endPress, 0), true);
document.addEventListener('pointercancel', endPress, true);

// Live, per-field checkout validation (point 4): runs each field's check
// the moment the customer leaves it, same "react on leaving the field, not
// on every keystroke" idea already used for شهر above. 'focusout' (unlike
// 'change') fires on every blur regardless of whether the value actually
// changed, so tabbing past a field left empty still surfaces its error —
// 'change' alone would silently miss that case.
document.addEventListener('focusout', (e) => {
  if (state.route !== 'checkout') return;
  // Chrome also fires focusout on a focused field that render() removes.
  // That is not the customer leaving the field: re-rendering for it would
  // replace the page again and throw away the focus just restored.
  if (rendering) return;
  const id = e.target.id;
  if (!['name', 'phone', 'city', 'address', 'postcode'].includes(id)) return;
  // phone/postcode show live-formatted spaces (applyDigitGrouping) — strip
  // them before storing, same as syncForm().
  state.form[id] = id === 'phone' || id === 'postcode' ? e.target.value.replace(/\s+/g, '') : e.target.value;
  validateCheckoutField(id);
  if (id === 'city') syncShippingToCity();
  renderWhenIdle(); // not render(): see "No re-render during a press" above
});

// Live digit-group formatting for the +98-prefixed phone fields and کد
// پستی — see applyDigitGrouping() for why this runs directly on the DOM
// element rather than through render(). No live 'q'-style focus/cursor
// restoration is needed here since applyDigitGrouping() sets the cursor
// itself and never calls render().
document.addEventListener('input', (e) => {
  if (e.target.id === 'phone') {
    state.form.phone = applyDigitGrouping(e.target, [3, 3, 4], e.inputType);
    return;
  }
  if (e.target.id === 'track-phone') {
    state.trackPhone = applyDigitGrouping(e.target, [3, 3, 4], e.inputType);
    return;
  }
  if (e.target.id === 'postcode') {
    state.form.postcode = applyDigitGrouping(e.target, [5, 5], e.inputType);
    return;
  }
});

// The city (شهرستان) decides the courier and the packaging fee: follow it as
// it is typed, without re-rendering the form. A «نام شهر را وارد کنید.» error
// goes as soon as the field has a value; an emptied field only shows it again
// when it is left (focusout above).
document.addEventListener('input', (e) => {
  if (e.target.id !== 'city' || state.route !== 'checkout') return;
  state.form.city = e.target.value;
  syncShippingToCity();
  if (state.formErrors.city && !FIELD_VALIDATORS.city(state.form)) {
    state.formErrors.city = '';
    e.target.closest('.field')?.querySelector('.field-error')?.remove();
  }
  refreshSummaryTotals();
});

/* ---- Navigation menu ------------------------------------------------------
   The hamburger, on every screen size, opens one panel listing every
   category with all its subcategories and the quick links: a wide panel
   under the header from 900px up, a full-height drawer below that (CSS
   only — same nodes). It opens and closes by changing classes and
   attributes on the header's existing nodes, never by render(): rebuilding
   the header would replace the search input while someone types in it. */

/** navItems() key of the current page, e.g. 'shop' or 'c:lamps/سفالی'. */
function navCurrentKey() {
  if (state.route === 'collection') {
    return 'c:' + state.filter + (state.subFilter && state.subFilter !== 'all' ? '/' + state.subFilter : '');
  }
  return state.route;
}

/** Category to mark: the collection being browsed, or the product's own
 * collection on a product page. */
function navCurrentSection() {
  if (state.route === 'collection') return state.filter;
  if (state.route === 'product') return byId(state.param)?.col || null;
  return null;
}

/** Mark the current page and re-apply the open/closed state — after every
 * render, since a rebuilt header comes back closed. */
function syncNav() {
  const key = navCurrentKey();
  const section = navCurrentSection();
  document.querySelectorAll('[data-nav-key]').forEach((el) => {
    el.setAttribute('aria-current', el.dataset.navKey === key ? 'page' : 'false');
    if (el.dataset.navSection) el.classList.toggle('in-section', el.dataset.navSection === section);
  });
  applyMenu();
}

function applyMenu() {
  const open = state.menuOpen;
  // .menu-open locks page scroll and lifts the header above the tab bar.
  document.documentElement.classList.toggle('menu-open', open);
  document.getElementById('site-menu')?.classList.toggle('is-open', open);
  const btn = document.getElementById('menu-btn');
  if (btn) {
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? 'بستن فهرست' : 'باز کردن فهرست');
  }
}

/** The panel's focusable items that are shown at this width (its own X
 * button is hidden on desktop, where the hamburger itself turns into an X). */
function menuFocusables(panel) {
  return [...panel.querySelectorAll('button, a[href], input')].filter((el) => el.getClientRects().length);
}

function setMenuOpen(open) {
  if (state.menuOpen === open) return;
  state.menuOpen = open;
  const panel = document.getElementById('site-menu');
  const hadFocus = !!panel && panel.contains(document.activeElement);
  applyMenu();
  if (open && panel) menuFocusables(panel)[0]?.focus();
  else if (hadFocus) document.getElementById('menu-btn')?.focus();
}

document.addEventListener('keydown', (e) => {
  if (!state.menuOpen) return;
  if (e.key === 'Escape') {
    setMenuOpen(false);
    return;
  }
  // Keep Tab inside the open menu (it is a modal dialog).
  if (e.key === 'Tab') {
    const panel = document.getElementById('site-menu');
    const els = panel ? menuFocusables(panel) : [];
    if (!els.length) return;
    const first = els[0];
    const last = els[els.length - 1];
    if (!panel.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
});

// Live search from the header, on every screen. render() leaves the header
// (and so this input) in place, so focus, caret and IME composition survive
// each keystroke — results update even mid-composition (Gboard composes
// almost every Persian word).
document.addEventListener('input', (e) => {
  if (e.target.id !== 'q') return;
  state.query = e.target.value;
  if (state.route !== 'shop') {
    state.filter = 'all';
    go('shop');
  } else {
    render();
  }
});

document.addEventListener('keydown', (e) => {
  if (state.lightbox) {
    if (e.key === 'Escape') { ACTIONS['lightbox-close'](); return; }
    if (e.key === 'ArrowLeft') { ACTIONS['lightbox-next'](); return; }
    if (e.key === 'ArrowRight') { ACTIONS['lightbox-prev'](); return; }
  }
  if (e.key !== 'Enter') return;
  if (e.target.id === 'code') ACTIONS['apply-code']();
  if (e.target.id === 'track' || e.target.id === 'track-phone') ACTIONS['track-submit']();
});

window.addEventListener('hashchange', onRouteChange);

onRouteChange();

/* ---- Live catalog from Supabase ------------------------------------------
   Product screens show «در حال بارگذاری محصولات…» until the live catalog
   arrives. One automatic retry; if both tries fail (or time out), they show
   CATALOG_ERROR with «تلاش دوباره». Never the old data.js catalog. */

// Per-try time limits: the error shows after 15 s at most.
const CATALOG_TRY_MS = [10000, 5000];
const CATALOG_RETRY_PAUSE_MS = 1000;

async function fetchCatalog(sb, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const { data, error } = await sb
      .from('products')
      .select('*')
      .order('sort_order', { ascending: true })
      .abortSignal(ctrl.signal);
    if (error) throw new Error(error.message);
    if (!data || !data.length) throw new Error('no products');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function loadProductsFromSupabase() {
  state.catalog = 'loading';
  render();
  let data = null;
  try {
    const sb = getSupabaseClient();
    for (let i = 0; i < CATALOG_TRY_MS.length && !data; i++) {
      if (i) await new Promise((r) => setTimeout(r, CATALOG_RETRY_PAUSE_MS));
      try {
        data = await fetchCatalog(sb, CATALOG_TRY_MS[i]);
      } catch (e) {
        console.warn('[glow] live catalog try ' + (i + 1) + ' failed:', e.message);
      }
    }
  } catch (e) {
    console.warn('[glow] live catalog unavailable:', e.message);
  }
  if (!data) {
    state.catalog = 'error';
    render();
    return;
  }

  CAMPAIGNS = await fetchCampaigns(getSupabaseClient());
  PACKAGING_FEES = await fetchPackagingFees(getSupabaseClient(), PACKAGING_FEES);
  applyCatalog(data);
  state.catalog = 'ready';
  render();
}

/** The running campaigns. The database's policy returns only active ones;
 * none (and full prices) if they can't be read — the payment server still
 * decides, and checkout then shows its total. */
async function fetchCampaigns(sb, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const { data, error } = await sb
      .from('discount_campaigns')
      .select('id, name, percent, scope, collections, product_slugs, starts_at, ends_at, enabled')
      .abortSignal(ctrl.signal);
    if (error) throw new Error(error.message);
    return (data || []).filter((c) => campaignIsActive(c, null));
  } catch (e) {
    console.warn('[glow] discount campaigns unavailable:', e.message);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** The packaging amounts { tehran, other } from shop_settings. Before
 * supabase/migration-shop-settings.sql has run there is no table: no fee
 * (both 0). Any other failure keeps `previous` (0 at the first load) — the
 * payment server still decides, and checkout then shows its total. */
async function fetchPackagingFees(sb, previous, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const { data, error } = await sb
      .from('shop_settings')
      .select('packaging_fee_tehran, packaging_fee_other')
      .eq('id', true)
      .abortSignal(ctrl.signal);
    if (error) {
      const m = String(error.message || '');
      if (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|could not find the table/i.test(m)) return { tehran: 0, other: 0 };
      throw new Error(m || error.code || 'error');
    }
    const fees = packagingFeesFrom(Array.isArray(data) ? data[0] : null);
    if (!fees) throw new Error('no valid shop_settings row');
    return fees;
  } catch (e) {
    console.warn('[glow] packaging fees unavailable:', e.message);
    return previous;
  } finally {
    clearTimeout(timer);
  }
}

/** Fresh prices, campaigns and packaging fees without the loading screen
 * (after the payment server reported a different total). */
async function refreshPrices() {
  const sb = getSupabaseClient();
  const data = await fetchCatalog(sb, CATALOG_TRY_MS[0]);
  CAMPAIGNS = await fetchCampaigns(sb);
  PACKAGING_FEES = await fetchPackagingFees(sb, PACKAGING_FEES);
  applyCatalog(data);
}

/** Turns catalog rows into PRODUCTS / ITEMS and drops cart lines that can
 * no longer be priced. */
function applyCatalog(data) {
  PRODUCTS = data.map((r) => ({
    id: r.slug,
    fa: r.name_fa,
    // Empty stays empty: no English line rather than a wrong or repeated one.
    en: String(r.name_en ?? '').trim(),
    col: r.collection,
    subcategory: r.subcategory || null,
    style: r.style || null,
    variants: Array.isArray(r.variants) ? r.variants : [],
    // [] until supabase/migration-shade-types.sql has run: shadeTypesOf()
    // then falls back to the original three types.
    shade_types: Array.isArray(r.shade_types) ? r.shade_types : [],
    colors: Array.isArray(r.colors) ? r.colors : [],
    height: r.height_cm ?? HEIGHT_UNKNOWN,
    body_size: String(r.body_size ?? '').trim() || null,
    shade_size: String(r.shade_size ?? '').trim() || null,
    material: r.material || '',
    desc: r.description || '',
    photo_url: r.photo_url || null,
    photos: Array.isArray(r.photos) && r.photos.length ? r.photos : null,
  }));
  PRICE = Object.fromEntries(data.map((r) => [r.slug, r.price]));
  PROVISIONAL = Object.fromEntries(data.map((r) => [r.slug, r.price_provisional]));
  OUT_OF_STOCK = data.filter((r) => !r.in_stock).map((r) => r.slug);

  buildItems();
  // Both servers accept only keys naming a real size (and, for shade-type
  // products, a stored shade), so drop old lines such as "gisoo::h100" or a
  // removed size instead of leaving the customer with an order that fails.
  let dropped = false;
  for (const key of Object.keys(state.cart)) {
    const p = byId(parseCartKey(key).id);
    if (p && !cartLineData(key)) {
      delete state.cart[key];
      dropped = true;
    }
  }
  if (dropped) saveStore();
  // A product page opened before the catalog arrived has no size picked yet.
  if (state.route === 'product' && state.selectedHeight == null) {
    const p = byId(state.param);
    if (p) state.selectedHeight = p.height;
  }
}

loadProductsFromSupabase();
