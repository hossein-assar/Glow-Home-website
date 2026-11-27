# Glow Home — project context for a fresh session

Farsi (RTL) storefront for a small handmade home-decor studio (pottery lamps,
candles, decor). Static front-end + real Supabase backend, deployed on
Vercel. This file exists so a new session doesn't have to reverse-engineer
decisions from code alone — read this before making structural changes.

## Stack

- **Hosting (moving, 2026-11)**: the storefront is on Vercel and is being
  moved to the Iranian VPS (nginx), with Vercel kept as an instant rollback.
  See "Serving from the VPS" below and `deploy/RUNBOOK.md`.
- **Front end**: plain HTML/CSS/JS, no framework, no build step. `index.html`
  loads `data.js` (fallback catalog + copy) then `app.js` (all screens/logic)
  then fetches the real catalog from Supabase and re-renders.
- **Backend**: Supabase (Postgres + RLS). Schema/history lives entirely in
  `supabase/*.sql` — these are NOT auto-applied; each one had to be run by
  hand in the Supabase SQL Editor, in the order they were created. There is
  no migration tool tracking what's already run — check the live schema via
  the Supabase dashboard if unsure whether one landed.
- **Order creation**: only through online payment — the payment server's
  `POST /api/checkout` (below), with the Supabase **service role** key
  (`SUPABASE_SERVICE_ROLE_KEY`, in the VPS's `.env`, never in code). The
  browser only sends *which* products and *how many*; the server re-fetches
  real prices/stock from the DB itself, so nobody can tamper with pricing
  from devtools. Never let the browser write directly to
  `orders`/`order_items`. `/api/orders.js` (Vercel) used to create
  «کارت به کارت» orders this way; it is **retired** (2026-10) and answers
  every POST with 410 — see "Card-to-card" below. It keeps only the pricing
  helpers, as the third hand-copied set the tests compare.
- **Card-to-card («کارت به کارت»)**: places no order, saves nothing, sends
  no email, and leaves the cart as it is. Choosing it at checkout replaces
  the order button with a calm box (`payByContactHtml()` in `app.js`):
  «برای پرداخت کارت به کارت، لطفاً از طریق واتساپ، تلگرام یا اینستاگرام
  به ما پیام بدهید», then, in this order, «ارسال پیام در واتساپ» (main
  button, cart prefilled), «پیام در تلگرام», «پیام در اینستاگرام» and
  «صفحه‌ی تماس با ما». WhatsApp and Telegram each show only while
  `data.js` has them; the first button shown is the main (accent) one. On
  phones the sticky action bar's button (`payByContactBarHtml()`) is «پیام
  در واتساپ» with the same prefilled link, or «ارتباط برای پرداخت» opening
  Instagram when there is no WhatsApp number. With `contactPhone` set (it
  isn't) a «یا تماس بگیرید: …» `tel:` line would appear under the box. The
  WhatsApp link is `https://wa.me/98…?text=…` (`whatsAppHref()`, `""` with
  no number), the text `encodeURIComponent`-encoded — a greeting, each
  cart line (name, size / shade / colour when chosen, quantity), the total
  in تومان, and the city if typed; never the name, phone, address,
  postcode or note. The city field updates the page without a re-render,
  so the link is rebuilt the moment it is pressed or clicked
  (`refreshWhatsAppLink`) — still no render and no request. The browser
  never sent a payment method, so `/api/orders` could not refuse only
  card-to-card orders; it refuses all of them instead.
- **Shop contact details** (all in `COPY`, `data.js`; no copy anywhere
  else). The old call number was taken off the whole site (2026-10-31)
  because of non-stop calls; since 2026-11-01 customers message the shop
  on WhatsApp (messages only), Telegram or Instagram.
  - `contactPhone` — calls: **empty, and must stay empty** for the
    messages-only number. When set, the number row in the footer and on
    the contact page, «یا تماس بگیرید» (`tel:`) and WhatsApp (if
    `contactWhatsapp` is empty) come back by themselves.
  - `contactWhatsapp` — the messages-only WhatsApp number (set). Checkout
    WhatsApp uses it (before `contactPhone`), and the footer and contact
    page show «پیام در واتساپ» (`messageOnlyWhatsAppHref()`, plain
    `wa.me`) — never the digits, never a `tel:` link.
  - `telegram` (handle, no `@`) and `telegramUrl` (`https://t.me/…`):
    «پیام در تلگرام» at checkout, and «پیام در تلگرام» + `@handle` in the
    footer and on the contact page (`telegramHref()`: the URL, else
    `t.me/<handle>`; `telegramIcon()` is a filled inline SVG like
    `whatsappIcon()`). Both empty → every Telegram button and row hides.
  - `instagram` / `instagramUrl` — always shown.
  Footer and contact-page order: WhatsApp, Telegram, Instagram, (phone),
  hours; nothing empty leaves a row or icon behind. Numbers take any
  digits/spacing (`phoneIntl()`: Persian/Arabic → Latin, non-digits
  dropped, leading 0 → 98). Tests:
  - `old-phone-number.test.js` fails if the old number shows up in any
    file of the repo in any digit form (it never spells it out). It is
    still in git history and earlier deploys; that can't be undone
    without rewriting pushed history.
  - `whatsapp-number.test.js` fails if the WhatsApp number (read from
    `data.js`) is written anywhere but its `contactWhatsapp` line, admin.js
    `SHOP_SENDER_PHONE` and the `wa.me` href of index.html's load fallback
    (see "Load fallback" under Known gotchas), in any digit form;
    `card-to-card.test.js` checks it is never rendered as digits or in a
    `tel:` link — only inside `wa.me` links.
  Nothing a customer sees says to call («تماس بگیرید») — it says «از طریق
  واتساپ، تلگرام یا اینستاگرام به ما پیام بدهید» (WhatsApp first):
  `CARD_TO_CARD_MSG`, `ONLINE_OFF_MSG`, the failed-payment page, the
  tracking notice for a failed payment, `RETIRED_ERROR` in
  `api/orders.js`, the card option's note in `data.js` («از طریق واتساپ،
  تلگرام یا اینستاگرام پیام بدهید؛ سفارش در سایت ثبت نمی‌شود»), and the
  payment server's "amount not allowed" error (live only after the VPS is
  updated). These texts are fixed, so if WhatsApp or Telegram is ever
  removed from `data.js`, change them too. The one exception is the «یا
  تماس بگیرید» line, shown only while `contactPhone` is set; a test in
  `card-to-card.test.js` enforces this (admin-only texts that point staff
  to the developer are left as they are).
- **Online-payment switch**: `ONLINE_PAYMENT.enabled` in `data.js` (on in
  production). Setting it to `false` and deploying stops all ordering: every
  payment option then shows the same contact box with «پرداخت آنلاین فعلاً
  در دسترس نیست…». There is no fallback order path any more.
- **Payment server (ZarinPal)**: `payment-server/`, a Node server on an
  Iranian VPS (ZarinPal only accepts requests from a registered server IP),
  run by pm2 as `glow-payment` behind nginx at `pay.glow-home.ir`. It
  re-prices the cart from Supabase. **It reaches
  Supabase through `https://glow-home.ir/sb`, not `*.supabase.co`**: direct
  calls from the VPS stalled on writes (order number, saving the ZarinPal
  Authority) while reads worked, so checkout hung. `SUPABASE_URL` is set in
  the VPS's `payment-server/.env`, which is **not in git** (`.env.bak` there
  holds the old direct URL). The `server.started` log line shows the route
  in use (host/path only); `GET /health/deep` checks it. The `/sb` rewrites
  in `vercel.json` are therefore needed by the payment server too. Env
  checklist and timeouts: `payment-server/README.md`.
- **Checkout field validation**: کد پستی and شماره موبایل are both
  validated and normalized on *both* sides — `app.js` client-side, mirrored
  by hand in `payment-server/src/pricing.js` server-side (never trusts the client's own
  normalization, same reasoning as the pricing re-fetch above). کد پستی:
  exactly 10 digits; Persian/Arabic-Indic numerals (۰-۹ / ٠-٩) are silently
  converted to Latin before validating and storing
  (`isValidPostcode`/`normalizePostcode`). شماره موبایل: the checkout
  field shows a fixed "+98" prefix in the UI — the customer only ever
  types the bare 10-digit subscriber number, which gets reconstructed to
  `+98XXXXXXXXXX` before validating/sending
  (`isValidIranPhone`/`iranPhoneSubscriberPart`, simplified accordingly —
  no longer needs to guess between the old `+98`/`0098`/`98`/`0`-prefixed
  or bare shapes). The canonical **stored** format is unchanged,
  `09XXXXXXXXX` (`normalizeIranPhone`), specifically so existing orders,
  the admin panel, and `/track` matching all keep working with no changes
  on their end. The server only accepts the `+98` form the checkout sends,
  not the old `0098…`/bare-`98…`/leading-`0` shapes. Unlike postcode, phone numbers do **not** get Persian/Arabic digits silently
  converted: `containsPersianOrArabicDigits()` rejects them up front with a
  message asking for English digits instead, because the phone input
  doubles as the canonical stored value — see the gotcha below, this
  inconsistency with postcode is deliberate. Applied consistently across
  checkout, the contact form, and `/track`. The contact form requires an
  Iranian mobile (any common shape, normalized to `09XXXXXXXXX` by
  `contactMobile()` in app.js / `normalizeMobile()` in `api/contact.js`);
  `/track` keeps its own looser length-based check beyond the
  digit-rejection (it only needs to match an already-valid stored phone).
- **Checkout errors are inline, per-field, and live**: نام, شماره موبایل,
  شهر, نشانی and کد پستی each show their own error message directly under
  that field (`.field-error`, a true red — `--color-red-700` — chosen
  deliberately distinct from the site's existing warm `--color-accent-800`
  "error" tone that `.alert-error` uses elsewhere), not one shared box.
  Validated live on blur (`focusout`, not `change` — `change` alone misses
  a field left empty and never edited) via `FIELD_VALIDATORS` in `app.js`,
  and re-checked in full on submit so nothing skips validation just by
  never being blurred. The shared `state.error`/`.alert-error` box still
  exists for everything that isn't a single field's problem — empty cart,
  network/server failures. Checkout is guest-only: no login or OTP step.
- **Shipping method**: determined entirely by شهر, not chosen freely by the
  customer — تهران gets پیک تهران only, anywhere else (non-empty) gets
  تیپاکس only (`shippingMethodForCity()` in `app.js`, mirrored in
  the payment server and `api/orders.js`; `normalizePersianText()` handles whitespace/half-space
  and Arabic-vs-Persian ی/ک variants so close spellings still match). شهر
  itself is a تهران / شهرستان dropdown, not free text — picking شهرستان
  reveals a free-text city-name field, and that typed value is what
  actually feeds `shippingMethodForCity()`. Only these two methods exist —
  پست پیشتاز was retired from both `data.js`'s and `api/orders.js`'s
  `SHIPPING` once this rule made it permanently unreachable (no city could
  ever select it). The checkout UI disables (doesn't hide) the ineligible
  option with a reason, and reacts live to شهر edits. The payment server
  derives the shipping method solely from the validated city — it never
  trusts the client's own `shipping_method` choice, same "don't trust the
  client" pattern as pricing/stock. Both پیک تهران and تیپاکس are
  `payAtDoor` now — the courier/carrier collects in cash, so neither cost
  is added to the site's charged `total` (and `payAtDoor` alone already
  excludes a method from the `FREE_SHIP_OVER` discount too — there used to
  be a separate `neverFree` flag for پیک specifically, but it became dead
  weight once پیک also became `payAtDoor` and was removed). Customer-facing
  copy deliberately no longer states پیک's ۹۰,۰۰۰ تومان fee anywhere
  (checkout's order-summary hint, the cart page's equivalent, and the
  shipping option's own note in `data.js` all now read generically, the
  same as تیپاکس's phrasing always has) — but the real, known fee is still
  stored server-side: the payment server writes the method's cost (not the
  charged amount) into `shipping_cost`, so it isn't lost from the database,
  and the admin panel still surfaces it per-order and in the sales-summary
  COD note (see below).
- **Packaging fee** («هزینه بسته‌بندی») — an admin setting («تنظیمات» tab).
  Two amounts in Toman in the single row of table `shop_settings`
  (`supabase/migration-shop-settings.sql`, also in `schema.sql`):
  `packaging_fee_tehran` and `packaging_fee_other`, whole numbers 0 to
  1,000,000 (DB checks), **both 0 since this shipped (no fee)**. **0 means no
  fee at all**: no «هزینه بسته‌بندی» row in the cart, checkout, order lines,
  admin card, print or email; the total is the products only (ZarinPal still
  gets total × 10). RLS: anyone reads the row; only admins
  (`profiles.is_admin`, same check as products) update it; no insert/delete
  policy and those privileges are revoked, so the row always exists;
  `updated_at` is set by a trigger.
  - **Admin «تنظیمات»**: «هزینه بسته‌بندی — تهران» / «— سایر شهرها» with the
    price fields' thousands separators (`formatPrice`/`reformatPriceInput`,
    own `.fee-input` handler so a minus or letters are reported, not
    silently dropped), Persian errors for empty / not a whole number /
    negative / over 1,000,000 (`packagingFeesForm`), «ذخیره», a success
    message and «آخرین تغییر» (Tehran time). A refused update (no row back)
    is shown as an error, never "saved".
  - **The rule** — one shared block (`cityFees(city, { tehran, other })`,
    `isTehranCity()`, `packagingFeesFrom(row)`, `PACKAGING_FEE_MAX_TOMAN`)
    copied identically in `app.js`, `api/orders.js` (retired, copy only) and
    `payment-server/src/pricing.js`; `city-fees.test.js` fails if the copies
    differ and if any amount is typed in the code. Tehran's amount for every
    spelling `isTehranCity()` accepts (ي/ك, spaces, half-spaces, «Tehran»,
    «شهر تهران», «تهران - ونک», …), the other amount elsewhere; an empty city
    has no fee (the payment server refuses it). Above 0 the fee is its own
    summary row, follows the typed city live, is added after every discount
    (never discounted), never waived by `FREE_SHIP_OVER`, and stored as its
    own `order_items` row (`product_id` null). `cityFees` throws without
    valid amounts — never a default fee. `TIPAX_EXTRA_FEE_TOMAN` (outside
    Tehran only) is prepared but 0.
  - **Payment server = authority**: `db.fetchPackagingFees()` reads the row
    on every checkout (service-role key, step `fetch_fees`, one retry like
    the other reads). Missing table (SQL not run) = both 0; any other read
    error, **no row**, or an invalid amount → the checkout fails (502,
    generic message, no order). A fee sent by the browser is never read.
  - **Storefront** reads the row only to show it (`PACKAGING_FEES`, 0 until
    read; with the catalog and again in `refreshPrices()` after a 409).
    Missing table = 0; any other failure keeps the amounts it had. A
    different total is caught by the existing `expected_total` 409
    («مبلغ سفارش تغییر کرده است…»), which reloads prices and fees.
  - **Old orders** keep their stored lines: orders placed with 150,000
    (Tehran) / 250,000 (elsewhere) still show and print that row; nothing in
    the order tables is rewritten. The admin and email only show stored
    lines, they never work a fee out.
  - **Deploy order** for changes here: SQL in Supabase → push (Vercel) → VPS
    `git pull` + restart immediately (the VPS can only update after the
    push). Between push and VPS update the site and the server may disagree
    about the fee; the 409 refuses the payment with the server's total —
    never a wrong charge.
  - Tests: `packaging-settings.test.js`, `city-fees.test.js`,
    `checkout-city.test.js`, `tehran-fee.test.js`.
- **Discount campaigns («تخفیف‌ها» admin tab)**: Sahar runs occasion
  discounts (یلدا, نوروز…) with no code change. Table `discount_campaigns`
  (`supabase/migration-discount-campaigns.sql`): name (shown to customers),
  whole `percent` 1–90, `scope` `all` / `collections` (+ `collections[]`,
  the 4 collection keys) / `products` (+ `product_slugs[]`), optional
  `starts_at` / `ends_at`, `enabled`. The admin picks Jalali dates (year /
  month / day dropdowns, converted in admin.js, checked day by day against
  ICU's Persian calendar in the tests); a campaign starts 00:00 Tehran time
  on its first day and `ends_at` is 00:00 of the day after its last
  (exclusive). Tehran is fixed UTC+03:30 (no DST since 2022).
  - **One rule, four identical copies**: the `// ---- Campaign discounts
    (shared rule)` block in `app.js`, `admin/admin.js`, `api/orders.js` and
    `payment-server/src/pricing.js` (`discount-campaigns.test.js` keeps them
    equal): `campaignIsActive` (on, valid percent, `starts_at ≤ now <
    ends_at`), `campaignCovers`, `bestCampaignFor` (the larger percent
    wins, never stacked; tie = first), `discountedPrice` (rounded to the
    nearest 1,000 Toman, never below 1,000 nor above the price, unpriced
    untouched, capped at 90%), `applyCampaign`. It is applied to each
    size's and each shade's OWN price, so stored prices never change.
  - **The payment server is the authority**: it reads the campaigns itself
    (service role, `fetchActiveCampaigns`; a missing table = none, any
    other error fails the checkout), filters them with its own clock and
    prices every line. A discounted line stores `unit_price` = the price
    charged plus `list_price` and `campaign_name` (nullable columns on
    `order_items`; undiscounted lines don't send them, so orders work as
    before). The packaging fee is added after discounts, never discounted;
    ZarinPal still gets `total × 10`. The browser sends `expected_total`
    (the total on screen); if the server's total differs (a campaign ended
    or started, a price changed) it answers **409 `price_changed`** with
    its total — no order, no ZarinPal call — and the storefront reloads
    prices + campaigns (`refreshPrices()`), shows the new total and asks
    the customer to press «پرداخت آنلاین» again. `expected_total` is never
    used to price anything; a request without it (an old tab) is priced
    as before.
  - **Storefront**: reads `discount_campaigns` with the catalog; RLS
    returns only active rows (database `now()`), so the visitor's clock is
    never used. Unreadable → full prices (the server's 409 covers any
    difference). Cards, the product page (+ «تخفیف «name» — روی همه‌ی
    اندازه‌ها و شیدها», and the size/shade pickers) and cart rows show the
    old price struck through, the new price and «٪N تخفیف»; «جمع کالاها» is
    at list prices and «تخفیف» is the amount saved. Cart keys don't change.
  - **Admin tab**: form with Persian validation errors, a preview table
    (product, price now, price after, notes: no price / a bigger campaign
    wins / all sizes and shades / provisional / out of stock), list with
    status (فعال / زمان‌بندی‌شده / پایان‌یافته / خاموش — display only) and
    edit / stop-start / delete. At ≤ 600 px both tables become cards.
  - **Orders**: the admin card, the printed order and the paid-order email
    show «قیمت اصلی … — تخفیف «name»» under a discounted line, and the totals
    «جمع اقلام با قیمت اصلی» + «تخفیف مناسبت (name)» so they add up to the
    total. Old orders (no `list_price`) look exactly as before. Revenue
    (`orders.total`) and best-sellers (name + qty) are unchanged.
  - **Deploy order**: SQL → payment server → site; only then create a
    campaign. Discount codes stay none (`DISCOUNT_CODES = {}`).
  Tests: `discount-campaigns.test.js`.
- **Snapp Pay installment banner**: a blue banner at the very top of
  checkout (above ورود), `snappPayBannerHtml()` in `app.js` — the two Snapp
  Pay logos (plain images, never links), the line "برای خرید اقساطی با
  اسنپ‌پی در ۴ قسط..." and a بیشتر/بستن toggle (`state.snappPayOpen`, same
  accordion pattern as the FAQ page's `state.faqOpen`). Open, it pushes the
  page down and shows only `SNAPP_PAY_MSG` («...یا اینستاگرام پیام بدهید تا خرید
  شما را با هم نهایی کنیم.») and the checkout's own contact buttons,
  `contactLinksHtml()` (shared with `payByContactHtml()`): WhatsApp with the
  cart prefilled plus `SNAPP_PAY_WA_LINE` (`whatsAppHref('snapp')`, link
  marked `data-wa="snapp"` so `refreshWhatsAppLink` keeps that line),
  Telegram, Instagram — each hidden when its `COPY` value is empty. There
  is deliberately no link to Snapp Pay's website anywhere, no order is
  created and nothing is sent; Sahar finalises the instalment purchase in
  the chat. The old 7-step list and its button to Snapp Pay are gone.
  Tests: `snapp-pay.test.js` (also scans the repo for any Snapp Pay URL).
- **Email**: two emails, both to the shop, via Resend's API (plain
  `fetch()`, no SDK), from two copies of the same small sender:
  - the contact form, through `api/_email.js` on Vercel (env vars in
    Vercel);
  - **«سفارش جدید پرداخت‌شده — GH-…»**, from the payment server
    (`payment-server/src/email.js`, a copy of `api/_email.js` because the
    VPS deploys only `payment-server/`; env vars in the VPS
    `payment-server/.env`). `/api/orders.js` no longer takes orders, so
    this is the only new-order email.
  Both need `RESEND_API_KEY` and `ORDER_NOTIFY_EMAIL` (the recipient) —
  never in code. The sender is `EMAIL_FROM` (e.g. `Glow Home
  <orders@glow-home.ir>`, domain verified in Resend); only when that is
  unset does it fall back to `onboarding@resend.dev`, which Resend refuses
  (403) for anyone but the account owner — so it must be set.
  `email-from.test.js` allows that fallback (and a direct Resend call)
  only in these two files.
- **Paid-order email** (payment server): sent exactly once per order, at
  its first transition to paid. `/api/verify` calls
  `notifyPaid(order.id, code)` only when `db.markPaid()` returns `'paid'`
  — the result of `mark_order_paid()`'s own row-locked update that sets
  `paid_at`; a repeated or concurrent callback, a refresh or a retry gets
  `'already_paid'` and sends nothing (no in-memory flag). It starts after
  the redirect and is never awaited, so it can't delay or change the
  payment; every failure (order read, Resend down or refusing, 10 s
  timeout, a bug) is caught and logged as one `email.paid_failed` line
  with the order code and the error name/status — never the body, the
  recipient, the key or Resend's reply. Success logs `email.paid_sent`.
  Missing `RESEND_API_KEY` / `ORDER_NOTIFY_EMAIL`: one `email.disabled`
  line at startup (names only), then nothing. No email for failed or
  cancelled payments, none to the customer. The order is re-read by
  `db.fetchOrderForEmail()`, which never selects the card number. Body:
  Persian RTL HTML, every value escaped — code, paid date/time (Tehran,
  Persian digits), name, mobile, address, city, postcode, note, method
  (پیک تهران / تیپاکس, no courier amount), item lines (name with its
  options, qty, unit price, line total), packaging fee, total paid, کد
  پیگیری, and «glow-home.ir/admin (سفارش‌ها ← چاپ سفارش)». No card number,
  no shop phone, no «تماس بگیرید». One-off check from the VPS, no DB
  access at all: `node scripts/send-test-email.js` (sends one email
  marked «[آزمایشی]», order `TEST-0000`). Tests: `paid-email.test.js`.
- **Contact form**: `/api/contact.js` emails the shop through that shared
  sender, subject «پیام جدید از فرم تماس». A missing key or failed
  send returns a generic error to the page (the email is the whole job, so
  it must not pretend to succeed). Origin must be exactly
  `https://glow-home.ir` (www redirects there; Vercel preview URLs are
  refused), hidden honeypot field `website`, per-IP rate limit (in memory,
  per warm instance — a brake, not a guarantee), every value HTML-escaped.
- **Order tracking**: `/track` + `/api/track-order.js`. Requires BOTH the
  order code and the phone used at checkout to match — order codes are
  sequential and easily guessable, so code alone must never be enough;
  a mismatch on either one returns the identical generic error so it can't
  be used to probe which half was wrong. Returns order contents + status
  only, never the customer's name/phone/address. The code field only asks
  the customer for the part after "GH-" — `buildOrderCode()` in `app.js`
  reconstructs the full canonical form client-side (case-insensitive,
  handles a pasted "GH-"/"gh-" prefix, even doubled-up, gracefully).
  Letters are deliberately still accepted there, not just digits: rare as
  it is, the payment server has a base-36 fallback order-code path (letters
  included) for when its DB sequence RPC fails, and a customer with one of
  those still needs to be able to look it up.
- **Admin panel**: `/admin/` — plain Supabase-auth login, `is_admin` flag on
  `profiles`. Can edit every product field (price, stock, subcategory, style,
  variants, colors) and view/update order status. This is the only place
  product data is edited now — don't hand-write SQL for routine catalog
  edits, use the panel. Both the products table and the orders list have a
  live client-side search box (`admin/admin.js`) filtering the already-
  loaded list in memory — no extra Supabase query per keystroke. Products
  match against name_fa/name_en/slug/category; orders match against
  code/customer_name/phone/city. The sales-summary stats above the orders
  list always reflect *all* orders regardless of the search box — they run
  their own separate, unfiltered query and never read the search term.
  Courier fees (پس‌کرایه, paid to the courier at the door) appear nowhere in
  the orders tab: an order card shows only «روش ارسال: پیک تهران / تیپاکس»,
  and the summary note only says revenue excludes them. The packaging fee
  (set in «تنظیمات», 0 = none) is different — when an order has one it was
  charged on the site, is its own order line (`product_id` null), part of
  `total` (older orders show their stored 150,000 / 250,000 row).
- **Printable order** («چاپ سفارش» on each order card): `printOrder()` opens
  a new window (not a hidden iframe — Safari prints the parent page instead)
  and writes `orderPrintHtml(order, items, location.origin)` into it, built
  only from the order already loaded in the panel (no request), then opens
  the print dialog once IRANSansX and both watermark images have loaded —
  at most `PRINT_WAIT_MS` (3 s), so it never hangs; a watermark that fails
  to load is removed. A4 portrait, black on white, in this order: header
  (Glow Home / برگه سفارش, order code, date); the parcel label in
  `.label-area` (white background, above the watermark) — a small
  «فرستنده» box (1.5px border, 12pt, one line «فرستنده: سحر راد — +98 935 …»
  with the number in `.ltr`), 3 mm below it the «گیرنده» heading and the
  bordered recipient box (name 19pt, mobile, address, city, postcode,
  method), then any customer note; a ✂ cut line (everything above it is
  the label); then the slip (`.slip`): items table with جمع اقلام /
  packaging fee / discount / total, the payment line (online paid + کد
  پیگیری, or «پرداخت‌نشده» for pending/failed online orders), two tick boxes
  (بسته‌بندی شد / ارسال شد) and a footer with glow-home.ir and the Instagram
  handle (`SHOP_INSTAGRAM`, mirrored from data.js; a test keeps them equal).
  The sender is `SHOP_SENDER_NAME` / `SHOP_SENDER_PHONE` in admin.js, the
  number mirrored from data.js `COPY.contactWhatsapp` (admin.js can't load
  data.js — its globals clash; `admin-orders.test.js` keeps them equal), and
  its spaced form comes from `phoneDisplay()`, never typed. **This print is
  the one place the WhatsApp number appears as digits**; the storefront only
  links to it, and `whatsapp-number.test.js` allows the number in exactly
  three lines: data.js `contactWhatsapp`, admin.js `SHOP_SENDER_PHONE` and
  index.html's load-fallback `wa.me` href (a link labelled «واتس‌اپ», never
  the digits).
  Every order value is escaped. Never printed: the card number, and any
  phone number but the customer's and the sender's (never the old one).
  **Two watermarks:** the storefront's line-art daffodil, the same file
  `images/motif-flower.png` (183 KB, no copy; `motif-flower-light.png` is
  the cream variant for the dark footer and would vanish on paper), as two
  `<img class="watermark">` elements — never in the label — with an
  absolute URL from the admin's origin like the fonts. The shared
  `.watermark` rule gives both `filter: grayscale(1)`, `opacity: 0.3`
  (the PNG's lines are themselves only ~42% opaque, so this prints them like
  solid lines at ~0.12: measured grey ~238/255) and `print-color-adjust:
  exact` (elements, not CSS backgrounds, which browsers drop). Each is
  clipped by its own box (`overflow: clip`), so neither can add a page:
  - top-right (`.watermark-top`, 100 mm, `scaleX(-1) rotate(-8deg)`) inside
    `.top`, the box around the header (Glow Home / برگه سفارش, code, date);
    it bleeds off the top and right, only the bloom shows, and it is cut at
    the header's bottom edge — above the sender box. First page only.
  - bottom-left (`.slip > .watermark`, 120 mm) inside `.slip`, behind the
    totals and footer.
  On a cheap printer that drops light greys they simply disappear; the text
  is unaffected.
  Up to 8 items fit one page (with no customer note; with a note, 7 — at 8
  only the footer moves to page 2); rows don't split, longer orders
  continue on a second page. Tests: `admin-orders.test.js`.

## Serving from the VPS (in progress, 2026-11)

Some Iranian networks drop or throttle connections to Vercel
(`net::ERR_HTTP2_PING_FAILED`; works with a VPN), so glow-home.ir is moving
to the VPS that runs the payment server. Everything is in `deploy/`; the
step list (each step with its test, the rollback and the risks) is
`deploy/RUNBOOK.md`. In short:

- **nginx serves a whitelist, never the checkout.** `deploy/deploy-shop.sh`
  publishes the paths in `deploy/shop-files.txt` from HEAD (`git archive`)
  to `/var/www/glow-shop/releases/<sha>`, switching a `current` symlink;
  `--to <sha>` rolls back in seconds. The checkout holds `.git` and
  `payment-server/.env`, so it is never the web root. New static files the
  pages need must be added to `shop-files.txt`; `deploy-shop.test.js` fails
  otherwise.
- **The nginx config replicates Vercel** (clean URLs, 308s, 404s, cache
  headers, HSTS) — `deploy/nginx/*.conf`, checked by
  `payment-server/test/deploy-shop.test.js` (it parses the config and
  applies nginx's location rules; `nginx -t` on the VPS is the syntax check).
- **/sb goes through a relay**, `relay.glow-home.ir`: the same Vercel
  project under its own name (vercel.json marks it noindex). The VPS can't
  use supabase.co directly (writes hang). The payment server's
  `SUPABASE_URL` moves there too, so nothing depends on where the apex
  points. Anonymous catalog reads and public photos are cached on the VPS
  as a stale-if-error copy; never auth, writes or a logged-in admin.
- **Vercel's firewall** challenged this Mac's IP (403,
  `x-vercel-mitigated: challenge`) after a burst of requests that included
  `/.env` and `/.git` probes. Behind the relay all customer `/sb` traffic
  comes from the VPS IP, so the runbook adds a Vercel firewall bypass for it,
  and `deploy/check-shop.sh` reports that header. Run check-shop against
  Vercel with `--skip-forbidden`.
- **ZarinPal's return** (`glow-home.ir/api/pay-callback`) is answered by
  Vercel's function or, on the VPS, by the payment server running the same
  file (`GET /api/pay-callback`), so the switch and its rollback need no
  payment change. `/api/contact` and `/api/track-order` stay Vercel
  functions, reached through the relay. Vercel then sees the VPS as the
  client, so contact's per-IP limit becomes shop-wide (follow-up: move both
  into the payment server).
- **Shop and payments share one VPS** after the switch: one outage takes
  both down (before, the shop stayed up on Vercel). An external uptime check
  on `https://pay.glow-home.ir/health` is recommended **before** the switch
  (RUNBOOK step 8b), and on `https://glow-home.ir/` after it.
- **Staging** is `shop.glow-home.ir`; the payment server and `api/contact.js`
  accept that origin until RUNBOOK step 12 removes it.
- **Certificates** use Cloudflare DNS-01 (the zone is on Cloudflare,
  DNS only, grey cloud). If the VPS can't reach Cloudflare's API
  (`deploy/check-cloudflare-api.sh`), they are issued and renewed on the Mac
  (`deploy/certs-from-mac.sh`) and copied over ssh. nginx reads them from
  `/etc/nginx/ssl/glow/{shop,apex}/` either way.
- **Not on Vercel any more:** `.vercelignore` now also excludes `supabase/`,
  `PROJECT_CONTEXT.md` and `deploy/`. Vercel had served the first two
  publicly. Checked: they held no keys, passwords or tokens.

## Catalog data model (products table)

- `collection`: lamps | shades | candles | decor (the 4 top-level nav items)
- `shade_types` (jsonb list) + `variants[].shades` (price per size): the
  product's shades («شیدها»), edited in the admin — see "Shades" below.
  (Not the `shades` *collection*, which is the شید category.)
- `subcategory`: material-based grouping *within* a collection (سفالی,
  پلی‌استر, چوبی for lamps; ساده/گلدوزی for shades; شاتی/قلمی for candles)
- `style`: placement-based, lamps only — رومیزی (desk) vs کنار سالنی
  (sofa-side/floor). A second, independent filter row from subcategory.
- `variants`: `[{height, price}]` jsonb — powers the size-picker dropdown on
  the product page. A product with 0-1 sizes shows no dropdown.
  **The base size is a size.** Older rows store only the *other* sizes here
  (schema.sql's comment still says so), so `withBaseSize()` — one function,
  copied in app.js, admin/admin.js, api/orders.js and payment-server — adds
  `height_cm` + `price` as the first size whenever the list is non-empty and
  no entry has that height. «شید گلدوزی مهتاب» (base 40, variants [50]) is
  two sizes because of it. Shade-type products are exempt: their sizes are
  exactly what is stored. The admin's «ویرایش کامل» shows the base size as a
  read-only first row that follows «ارتفاع پایه» and the price box, and saves
  the complete list; the quick «ذخیره» moves a stored base row's price with
  the price box, so the two never disagree.
- `colors`: `text[]` — powers the color-picker dropdown. Same price
  regardless of color (no per-color pricing exists).
- `photos`: ordered array, first element is always the "اصلی" (primary/hero)
  shot — when processing new product photos from a zip, a file with اصلی in
  its name goes first, everything else keeps its given order after it.
  The storefront shows `photos` (else `photo_url`, else
  `images/<slug>.jpg`), all of them — no limit, cover first, the rest in a
  scrolling thumbnail row and the lightbox.
- **Admin photo gallery** (`admin/admin.js`, «Photo gallery»): the same
  editor in «افزودن محصول» and «ویرایش کامل» — thumbnails (the first marked
  «عکس اصلی»), «افزودن عکس» (several files at once, or drag and drop onto
  the box), and per photo «حذف», «انتقال به قبل/بعد» and «انتخاب به عنوان
  عکس اصلی». At most `PHOTO_MAX_COUNT` = 8 (the shop has no limit). Every
  file goes through the unchanged pipeline (JPEG/PNG/WebP ≤ 15 MB, upright,
  ≤ 1600 px, JPEG 0.85 so no EXIF, safe ASCII name, `product-images`,
  `upsert: false`, canonical supabase.co URL) in `uploadPhotoFile()`, one
  file at a time (`addPhotoFiles()`); a failed file gets its own Persian
  error line with its name and never stops the others; saving waits for
  uploads. Saves write the whole ordered list in one update with
  `photo_url = photos[0]` (`galleryFields()` / `newProductPhotoFields()`),
  and only when the list changed, so an untouched product is never
  rewritten. A new product with no photo still sends `photo_url: null`
  only. «آدرس دستی (پیشرفته)» is the cover's address (`gallerySetCover()`).
  An existing product can't be saved with no photo. Removing a photo only
  takes it off the product; files in the bucket are never deleted. Tests:
  `admin-gallery.test.js`.

### Why some products are split and others are merged

اقاقیا is **two separate product rows** (اقاقیا رومیزی / اقاقیا کنار سالنی)
with entirely different photos — the business wanted these marketed as
visually distinct products, not size options of one listing. دفرمه and گیسو
are the opposite: **one product row each** with a `variants` array covering
their full size range (60→130cm), because they're the same design just
offered in different sizes, no separate marketing needed. If asked to
restructure a product family, ask which pattern applies rather than
assuming — it's been gotten wrong more than once in this project's history.

### Cart key format (front-end, app.js)

Cart lines are keyed by `slug`, or `slug::h<height>` and/or `slug::c<colorIndex>`
when the product has variants/colors selected (see `parseCartKey`/`cartKeyFor`
in app.js). This lets two sizes/colors of the same product sit as distinct,
correctly-priced cart lines. The payment server (and the kept copy in
`api/orders.js`) re-parses this same key format server-side to resolve
authoritative prices — if you change this format, update all of them.

**Shades («شیدها») are data, edited by Sahar** in «ویرایش کامل» → «شیدها»
(any product, mainly آباژور). Two parts on `products`
(`supabase/migration-shade-types.sql`):
- `shade_types jsonb` — the shades in display order,
  `[{"key","name_fa","name_en","in_stock"}]`;
- `variants[].shades` — the **full** price (not a surcharge) of that size
  with that shade, by key:
  `{"height":140,"price":<first shade>,"shades":{"plain":…,"k7f3q2a":…}}`.
  `price` on each size is its first shade's price, and `products.price` is
  the base size with the first shade (card price).
Prices differ per size (گیسو گلدوزی: 15,450,000 at 140 cm, 11,600,000 at
100 cm), so a shade row has one price per size — one «قیمت» for a one-size
product. `key` never changes once made (the original three keep `plain` /
`embroidered` / `macrame`; a new one gets `k` + 6 characters), so renaming
a shade never breaks a cart: cart key `gisoo::h140::splain`. The migration
gave گیسو / دفرمه / نیلا their original shades with today's names and
order, prices untouched; `SHADE_TYPES` (copied in app.js, admin.js,
api/orders.js, payment-server) is now only the fallback for a row whose
`shade_types` is still empty. `shadeTypesOf()` is the same function in all
four (a test compares them). Storefront: the picker lists the size's
shades from the data; an unavailable one is shown «(ناموجود)» and can't be
chosen; the default is the size's first available shade; with none
available the page offers no «افزودن به سبد». Payment server: a key must
name a stored height and a listed shade stored for that size, else it is
rejected (not guessed); an unavailable shade is refused with «… با «…» فعلاً
موجود نیست»; the price is always the DB's. The order line keeps its own
copy of the label («روشا (45 سانتی‌متر) — شید گلدوزی رز») and price in
`order_items`, so renaming or deleting a shade never changes an old order.
Admin: adding the first shade to a product with plain sizes turns its
sizes into that shade's prices (pre-filled); deleting the last shade turns
them back; «ذخیره همه» validates through `shadeFormToSave()` (Persian
name required, ≤ 40 characters, no duplicate name within a product —
ي/ی, ك/ک, spaces and case count as the same — every price a positive
whole number, base height among the sizes). Before the SQL has run, only
the original three, unchanged, can be saved (`shadesNeedMigration`). On a
phone the «ویرایش کامل» panel keeps the visible width of the sideways-
scrolling products table (`.edit-panel`, sticky, `100cqw`). Tests:
`shade-types.test.js`, plus gisoo / deforme / nila.

Sizes are strict the same way for every product: a key naming a height must
name one of `withBaseSize()`'s sizes, or the payment server rejects it (it used to
be priced at the base price, whatever the height). A key with no height is
the base size. The storefront drops any cart line it can't price —
`cartLineData()` returns null — when the catalog loads.

## Known gotchas (already fixed, don't reintroduce)

- **Image caching**: `vercel.json` sets images to `no-store`-equivalent
  (`max-age=0, must-revalidate`), matching html/js/css. It used to be a
  24-hour cache and caused repeated "I updated the photo and it's not
  showing" confusion. Don't re-add long-lived image caching without a
  cache-busting filename strategy.
- **Category banners**: `collectionBannerHtml()` in app.js (called from
  `screenCollection()`) has two kinds:
  - **Blur-fill** (the default — شید, شمع, اکسسوری): `.banner-photo-bg`
    blurred/cropped behind, `.banner-photo-fg` sharp/`contain` on top, in
    the ~3:1 banner, because those photos are portrait and a plain
    `object-fit: cover` crops them badly.
  - **Whole photo** (`bannerFit: 'whole'` plus `bannerImg`, `bannerWidth`,
    `bannerHeight` in `COLLECTIONS.<key>` — only آباژور): a rounded box
    shaped exactly like the photo (`aspect-ratio: var(--w) / var(--h)`
    from the real size, which is also the `<img>`'s width/height), at most
    `min(560px, 65vh)` tall, centred, with the photo `width: 100%; height:
    auto` — no cropping, no blur layer, no strips. The title and subtitle
    sit on the photo at the bottom, white over a dark gradient, at every
    width. At 760 px and below the caption is compact so it covers as
    little as possible: title 22px, subtitle 13px clamped to two lines,
    12px padding (18px on top, where the gradient fades out), and the
    gradient stays dark (0.85 → 0.72) behind the text, since the right
    side can be the bright curtain. At 390 px it covers the bottom ~42% of
    the photo (the text itself ~34%): the lamp shade stays clear, the
    base sits under the dark part. Text contrast measured over the real
    photo pixels: title ≥ 5.5:1 for 95% of points, subtitle ≥ 7.2:1.
    For another real landscape photo, set the same four keys.
  `banner-lamps.jpg` is also the photo on the «درباره ما» page (cropped to
  4:5 portrait there with `object-fit: cover`), so replacing it changes
  both, and `bannerWidth`/`bannerHeight` must be updated to its new size.
- **Home hero / banner photos** (replaced 2026-11-01): `images/hero.jpg`
  (rope-shade lamp on a wooden stool beside a plant, 1620×1080) and
  `images/banner-lamps.jpg` (lilac lamp on a wooden desk, 1600×1067). Both
  were prepared like every site photo: EXIF orientation applied, all
  EXIF/GPS/XMP removed, long side ≤ 2000 px (hero) / 1600 px (banner),
  JPEG quality 82, progressive — about 150 KB / 125 KB.
  The hero photo is **never cropped**: it sits in a rounded box
  (`.hero-photo`) inside the content width, shaped exactly like the photo
  (`--w: 1620; --h: 1080` and the `<img>`'s `width`/`height`), at most
  `min(640px, 72vh)` tall — no `object-fit`, no blur, not full-bleed. Above
  1000 px the headline and buttons are a 360 px column beside the photo
  (photo on the left, text on the right in RTL, centred together), so the
  text never covers the lamp; at 1000 px and below the photo takes the
  full content width and the text goes under it. A new hero photo needs
  `--w`/`--h` and `width`/`height` in `screenHome()` set to its real size
  (`payment-server/test/photo-boxes.test.js` checks both photos against
  the JPEG files). `og:image` in index.html is the absolute
  `https://glow-home.ir/images/hero.jpg` (link previews ignore relative
  URLs).
- **Persian/Arabic-digit handling is inconsistent on purpose**: کد پستی
  silently converts Persian/Arabic-Indic numerals (۰-۹ / ٠-٩) to Latin
  before validating (`toLatinDigits()`); شماره موبایل fields do the
  opposite on purpose — `containsPersianOrArabicDigits()` rejects them with
  a message asking for English digits, rather than converting. Don't
  "clean this up" into one consistent behavior later without realizing it
  was a deliberate choice: phone input doubles as the canonical stored
  value (`09XXXXXXXXX`), so a silent conversion there is one more place a
  subtle bug could creep into what actually gets saved, whereas postcode's
  conversion is low-risk since it's just digits either way.
- **Phone autofill vs. the fixed +98 field**: some browsers autofill an
  Iranian phone number in the old national format (leading `0`,
  `09121234567`) — since the checkout phone field now only accepts the
  bare 10-digit subscriber number (no leading `0`), an autofilled value
  can show as invalid until the customer deletes the leading `0` by hand.
  `autocomplete="tel-national"` is set as a partial mitigation (asks the
  browser to fill just the national significant number), but this isn't
  guaranteed across all browsers/autofill sources. Worth revisiting if
  real complaints come in — not something to "fix" reactively without
  first checking whether it's actually causing trouble.
- **Some copy strings intentionally contain raw HTML — don't esc() them**:
  `heroBody`, every `faq[].a` entry, `COLLECTIONS.decor.blurb`, and
  `contactHours` in `data.js` deliberately embed `<b>`/`<br>` for inline
  bold/line-breaks. Their render call sites in `app.js` interpolate these
  raw (`${COPY.heroBody}`, not `${esc(COPY.heroBody)}`) so the tags work
  as real markup instead of showing as literal text. `contactHours` was
  fixed to match this pattern (2026-09) — it used to go through `esc()`
  at both its call sites, so a `<br>` there would have rendered as visible
  "<br>" text. If you add a new render call site for any of these fields,
  or a new field that needs inline HTML, keep using raw interpolation —
  everything else in the codebase should still go through `esc()` as
  normal; this is a small, deliberate exception, not a new default.

- **Header markup must not depend on the route or the menu**: `render()`
  keeps the header (and the search input in it) in place only while
  `header()` returns the same HTML, and typing the first letter anywhere
  switches the route to the shop. So the main navigation — the hamburger's
  one menu panel (every category with all its subcategories, quick links,
  cart; a wide panel under the header >= 900px, a drawer below) — never
  bakes in the current page or open/closed state: `syncNav()` sets
  `aria-current` and the open classes on the existing nodes after each
  render, and opening/closing never calls `render()`.
  `test/storefront-nav.test.js` guards this.

- **Load fallback and old WebViews (2026-11)**: some visitors (Instagram's
  in-app browser on an iPhone, usually through a VPN since Instagram is
  filtered) saw only the beige page and the eNamad badge: app.js had not
  run yet (a stalled download), and nothing said so. Not reproduced on a
  real device; blocking app.js in Chrome gives exactly that screen.
  - **The fallback** is the inline ES5 `<script>` right after `<meta
    charset>` in index.html. If `#app > header` doesn't exist 10 s after the
    page starts, or a script fails first (runtime error, unhandled
    rejection, a `<script src>` that doesn't load — not image errors), it
    puts «بارگذاری سایت کامل نشد…», «تلاش دوباره» (reload) and Instagram /
    WhatsApp / Telegram links first in `#app`. app.js's first `render()`
    replaces `#app` and a MutationObserver removes it anyway, so it goes the
    moment the app draws. It must stay self-contained — no external file,
    no app.js/data.js, inline styles, sends nothing. Its three links are
    copies of `COPY.instagramUrl`, `messageOnlyWhatsAppHref()` and
    `telegramHref()`: change data.js and `load-fallback.test.js` fails until
    index.html matches.
  - **No API an old WebView lacks.** `Object.hasOwn` (Safari/iOS 15.4,
    Chrome 93) left shade product pages on «در حال بارگذاری محصولات…»
    forever on older phones; it is now `Object.prototype.hasOwnProperty.call`
    everywhere (also api/orders.js and payment-server/src/pricing.js, to
    keep the shared copies identical). `test/browser-compat.test.js` (plain
    Node, in `npm test`) fails on `Object.hasOwn`, `.at(`, `structuredClone`,
    `replaceAll`, `findLast*`, `toSorted`/`toReversed`/`toSpliced` and regex
    lookbehind in any browser file or inline script.
  - **Syntax scan (manual, not in npm test** — it needs esbuild and the VPS
    runs `npm test` without `npm install`): from the repo root,
    `node payment-server/scripts/compat-scan.mjs`. It fetches esbuild via
    npx and fails if any browser file needs rewriting for `safari14` or
    `chrome80` (optional chaining counted as supported). Run it after
    adding new syntax; it was clean on 2026-11-27.
  - **eNamad**: trustseal.enamad.ir can hang 30 s+ from a foreign IP (a
    VPN). It never blocks drawing, but an eager image holds the page's
    `load` event — the progress bar that never finishes. The footer copy is
    `loading='lazy'`; the static copy in index.html stays for crawlers.
  - **Caching stays `max-age=0, must-revalidate`** for html/js/css: Vercel
    answers the revalidation with 304 and no body, so a repeat visit doesn't
    download app.js again. `stale-while-revalidate` would serve an old
    app.js once after every deploy — don't.

## Not yet built

- **Snapp Pay API** — no Snapp Pay integration (ZarinPal online payment is
  built: see "Payment server"). Checkout's Snapp Pay banner (see above)
  only asks the customer to message Sahar on WhatsApp / Telegram /
  Instagram; the instalment purchase is arranged by hand in that chat.
- **Customer accounts** — guest checkout only, no login, no order history
  for customers.
