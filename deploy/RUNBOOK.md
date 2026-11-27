# Serving the storefront from the Iranian VPS — runbook

**Why:** some Iranian networks drop or throttle connections to Vercel
(Chrome: `net::ERR_HTTP2_PING_FAILED`, the page stays pending; works with a
VPN). The VPS (94.184.45.190, nginx, already serving pay.glow-home.ir) is
reachable from those networks. **Vercel stays as an instant rollback:** it
keeps deploying from GitHub on every push, and a DNS change sends visitors
back to it.

**Shop and payments now share one VPS.** Before, a VPS outage stopped
payments but the shop stayed browsable on Vercel; after the switch, the
shop, checkout and the payment return all depend on this one server.
**Set up an external uptime check on `https://pay.glow-home.ir/health`
before the switch** (step 8b), and add `https://glow-home.ir/` once it
points here.

## How it fits together

```
browser ──► glow-home.ir (VPS nginx)
              ├─ static files      /var/www/glow-shop/current  (deploy-shop.sh: whitelisted files only)
              ├─ /api/pay-callback ─► payment server 127.0.0.1:3000 (same handler as Vercel's api/pay-callback.js)
              ├─ /sb/{rest,auth,storage}/v1 ─► relay.glow-home.ir (Vercel, vercel.json rewrites) ─► Supabase
              └─ /api/contact, /api/track-order ─► relay.glow-home.ir (Vercel functions: Resend, service-role key)
payment server ── SUPABASE_URL=https://relay.glow-home.ir/sb ─► Supabase
```

- **Why a relay:** the VPS can't use supabase.co directly; reads came
  back but writes hung (payment-server README, "Supabase route"). Vercel can.
  `relay.glow-home.ir` is the same Vercel project under its own name, so
  nothing depends on where the apex points.
- **What nginx replicates** (tested in `payment-server/test/deploy-shop.test.js`):

  | Vercel today | VPS |
  |---|---|
  | `/` → index.html, `/index.html` → 308 `/` | same |
  | `/admin` → admin/index.html, `/admin/` and `/admin/index.html` → 308 `/admin` | same |
  | unknown paths → 404 | same; anything not whitelisted is 404 (Vercel also served `supabase/*.sql` and `PROJECT_CONTEXT.md` until 2026-11) |
  | html/js/css/images `public, max-age=0, must-revalidate` + ETag → 304 | same |
  | fonts `public, max-age=31536000, immutable` | same |
  | HSTS `max-age=63072000` (the only security header) | same |
  | http → https, www → apex, 308, path and query kept | same (www: one hop instead of two) |
  | brotli | gzip |
  | `/sb/*` rewrites, photos cached a year | via the relay; photos cached on the VPS 30 days, anonymous catalog reads kept as a stale-if-error copy for 7 days |
  | `api/pay-callback`, `api/contact`, `api/track-order` | pay-callback by the payment server; the other two via the relay |

- **Files:**

  | File | Installed as |
  |---|---|
  | `deploy/nginx/glow-shop-http.conf` | `/etc/nginx/conf.d/glow-shop.conf` |
  | `deploy/nginx/glow-shop-relay.conf` | `/etc/nginx/snippets/glow-shop-relay.conf` |
  | `deploy/nginx/glow-shop-locations.conf` | `/etc/nginx/snippets/glow-shop-locations.conf` |
  | `deploy/nginx/glow-shop-staging.conf` | `/etc/nginx/sites-available/glow-shop-staging` |
  | `deploy/nginx/glow-shop-live.conf` | `/etc/nginx/sites-available/glow-shop-live` |
  | `deploy/cert-hook-vps.sh` | `/usr/local/sbin/glow-cert-hook` (root-owned copy) |
  | `deploy/shop-files.txt`, `deploy/deploy-shop.sh` | run from the checkout |
  | `deploy/check-shop.sh` | run from anywhere (Mac, VPS, a laptop on a problem network) |
  | `deploy/check-cloudflare-api.sh`, `deploy/certs-from-mac.sh` | certificates, step 5 |

- **Certificates** are read from `/etc/nginx/ssl/glow/{shop,apex}/`,
  whichever way they were issued: certbot on the VPS (deploy hook copies
  them there) or certbot on the Mac (copied over ssh). Both use Cloudflare
  DNS-01, so Let's Encrypt never has to reach the VPS from abroad, and the
  apex certificate can exist before the DNS switch.

## Routine deploy on the VPS (from step 6 on)

```bash
cd ~/glow-home && git pull && (cd payment-server && npm test) && deploy/deploy-shop.sh && pm2 restart glow-payment
```

No `npm install`. Static files are published only after the tests pass,
from the commit (`git archive`), and switched in one rename. Bad static
deploy: `deploy/deploy-shop.sh --list`, then `deploy/deploy-shop.sh --to <sha>`
(seconds). Before step 6 the routine is the usual one, without `deploy-shop.sh`.

## Steps, in order, with the test after each

Keep these written down before you start (rollback values):
apex `A 216.198.79.1`, `www CNAME 5fd2dae96bd47fc6.vercel-dns-017.com`.
Every new Cloudflare record is **DNS only (grey cloud)**. An orange cloud
would put Cloudflare in front, and Cloudflare is throttled in Iran too.

### 1. Push (your approval)
Vercel deploys: `supabase/`, `PROJECT_CONTEXT.md` and `deploy/` are no longer
published, `X-Robots-Tag: noindex` on the relay hostname, contact accepts
shop.glow-home.ir.
**Test (Mac):** `deploy/check-shop.sh https://glow-home.ir --www --skip-forbidden`
→ all passed. Then once: `curl -sI https://glow-home.ir/PROJECT_CONTEXT.md | head -1`
and `curl -sI https://glow-home.ir/supabase/schema.sql | head -1` → 404.
(`--skip-forbidden`: probing `/.env`, `/.git` on Vercel trips its firewall,
which then challenges your IP for a while.)

### 2. Relay hostname
- Vercel → project → Settings → Domains → add `relay.glow-home.ir` (no redirect).
- Cloudflare → DNS → `CNAME relay` → the target Vercel shows, DNS only.
- **Vercel → Firewall:** add a custom rule *IP address equals 94.184.45.190 →
  Bypass* (Vercel's firewall saw this Mac as a bot after a burst of requests
  on 2026-11-27 and answered 403 `x-vercel-mitigated: challenge`. Behind
  the relay every visitor's `/sb` request comes from the VPS IP, so a
  challenge there would break the whole shop). If your plan has no Bypass
  action, keep watching for that header (check-shop.sh reports it).

**Test (Mac and VPS):**
```bash
curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' \
  -H 'apikey: sb_publishable_A27vHVa_NH46_BdUbwSZXQ_wWSHebBz' \
  'https://relay.glow-home.ir/sb/rest/v1/products?select=slug&limit=1'      # 200
curl -sI https://relay.glow-home.ir/ | grep -iE '^x-robots-tag|^x-vercel-mitigated'   # noindex, no mitigated
```

### 3. Payment server on the relay (VPS)
```bash
cd ~/glow-home && git pull && (cd payment-server && npm test)
cp payment-server/.env payment-server/.env.bak2
sed -i 's#^SUPABASE_URL=.*#SUPABASE_URL=https://relay.glow-home.ir/sb#' payment-server/.env
pm2 restart glow-payment --update-env
```
**Test:**
- `curl -s https://pay.glow-home.ir/health/deep` → `"supabase":"ok"`.
- `pm2 logs glow-payment --lines 50 | grep server.started` → `supabase_host` `relay.glow-home.ir`.
- `curl -sI 'https://pay.glow-home.ir/api/pay-callback?Authority=A1&Status=NOK' | grep -iE '^HTTP|^location'`
  → 303 to `https://pay.glow-home.ir/api/verify?...` (the new route).
- Undo if needed: `cp payment-server/.env.bak2 payment-server/.env && pm2 restart glow-payment --update-env`.

### 3b. A real small payment from the current site
On **https://glow-home.ir** (still Vercel), buy the cheapest item with a
real card. This confirms the whole payment path on the relay before staging.
**Test:** ZarinPal returns, the result page says paid, the order is in the
admin as paid, the «سفارش جدید پرداخت‌شده» email arrives, and `#/track` finds it.
If anything fails: undo step 3 (above) and stop.

### 4. Staging DNS
Cloudflare → `A shop → 94.184.45.190`, DNS only.
**Test:** `dig +short shop.glow-home.ir @1.1.1.1` → `94.184.45.190`.

### 5. Certificate for shop.glow-home.ir
Create the token once: Cloudflare → My Profile → API Tokens → Create Token →
*Edit zone DNS* template → Zone Resources: *Include → Specific zone →
glow-home.ir* → Create.

**5a. Can the VPS reach Cloudflare's API and Let's Encrypt?** (Don't assume it.)
```bash
sudo install -d -m 700 /root/.secrets
sudo sh -c 'umask 077; cat > /root/.secrets/cloudflare.ini'
#   paste:  dns_cloudflare_api_token = <token>     then Enter, Ctrl-D
sudo ~/glow-home/deploy/check-cloudflare-api.sh /root/.secrets/cloudflare.ini
```
Both `ok` → **5b**. Any `FAIL` → **5c** (and `sudo shred -u /root/.secrets/cloudflare.ini`).

**5b. On the VPS:**
```bash
sudo apt-get install -y python3-certbot-dns-cloudflare
sudo install -m 755 -o root -g root ~/glow-home/deploy/cert-hook-vps.sh /usr/local/sbin/glow-cert-hook
sudo certbot certonly --dns-cloudflare --dns-cloudflare-credentials /root/.secrets/cloudflare.ini \
  --dns-cloudflare-propagation-seconds 30 --cert-name shop -d shop.glow-home.ir \
  --deploy-hook /usr/local/sbin/glow-cert-hook
```
(The hook copies the certificate to `/etc/nginx/ssl/glow/shop/` and reloads
nginx; before step 6 that reload changes nothing.)
Renewal: certbot's own timer. **Test:** `systemctl list-timers | grep certbot`;
`sudo certbot renew --dry-run`; `sudo openssl x509 -noout -enddate -in /etc/nginx/ssl/glow/shop/fullchain.pem`.

**5c. Fallback: issue on the Mac, copy to the VPS.**
VPS, once (a folder you can write over ssh, and permission to reload nginx):
```bash
sudo install -d -m 755 /etc/nginx/ssl/glow
sudo install -d -m 700 -o "$USER" /etc/nginx/ssl/glow/shop /etc/nginx/ssl/glow/apex
echo "$USER ALL=(root) NOPASSWD: /usr/sbin/nginx -t -q, /usr/bin/systemctl reload nginx" | sudo tee /etc/sudoers.d/glow-certs
sudo chmod 440 /etc/sudoers.d/glow-certs && sudo visudo -c
```
Mac (needs `ssh <you>@94.184.45.190` to work with a key):
```bash
cd ~/Desktop/sahar-website/glow-home-site
deploy/certs-from-mac.sh setup                           # certbot in ~/glow-certbot; paste the token into ~/glow-certbot/cloudflare.ini
deploy/check-cloudflare-api.sh ~/glow-certbot/cloudflare.ini
deploy/certs-from-mac.sh issue shop
deploy/certs-from-mac.sh push <you>@94.184.45.190
```
Renewal (certificates last 90 days; `renew` replaces them with < 30 days
left and copies only what changed). macOS cron can't read `~/Desktop`, so
run a copy kept in `~/glow-certbot`:
```bash
cp deploy/certs-from-mac.sh ~/glow-certbot/
crontab -e
#   0 11 * * 1  ~/glow-certbot/certs-from-mac.sh renew <you>@94.184.45.190 >> ~/glow-certbot/renew.log 2>&1
```
The Mac must be on, online and able to ssh without a passphrase prompt
(cron has no ssh-agent: use a dedicated key without a passphrase, limited
to this VPS, or run `renew` by hand monthly). check-shop.sh fails when a
certificate has under 14 days left, so a stalled renewal shows up.
**Test:** `deploy/certs-from-mac.sh status`; on the VPS
`sudo openssl x509 -noout -enddate -in /etc/nginx/ssl/glow/shop/fullchain.pem`.

### 6. nginx for shop.glow-home.ir (VPS)
```bash
sudo install -d -m 755 -o "$USER" /var/www/glow-shop
sudo install -d -m 700 -o www-data /var/cache/nginx/glow-sb-rest /var/cache/nginx/glow-sb-photos
cd ~/glow-home && deploy/deploy-shop.sh
sudo cp deploy/nginx/glow-shop-http.conf /etc/nginx/conf.d/glow-shop.conf
sudo cp deploy/nginx/glow-shop-relay.conf deploy/nginx/glow-shop-locations.conf /etc/nginx/snippets/
sudo cp deploy/nginx/glow-shop-staging.conf /etc/nginx/sites-available/glow-shop-staging
sudo ln -s /etc/nginx/sites-available/glow-shop-staging /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```
(After later changes to `deploy/nginx/`, repeat the `cp` lines and `nginx -t && reload`.)
**Test:** from the Mac **and** on the VPS, `deploy/check-shop.sh https://shop.glow-home.ir`
→ all passed (both HTTP/2 and HTTP/1.1, times printed). `curl -s https://pay.glow-home.ir/health`
→ `{"ok":true}` (pay is unaffected). Note `listen 443 ssl http2` turns HTTP/2 on
for the whole port, so pay.glow-home.ir now also speaks HTTP/2.

### 7. From a failing network
On the problem network, **without a VPN**:
- Phone: Chrome, then Instagram's in-app browser: open `https://shop.glow-home.ir`,
  then `https://glow-home.ir`. Note which loads.
- Laptop on the same network (Mac/Linux, or Git Bash on Windows):
  `deploy/check-shop.sh https://shop.glow-home.ir` and
  `deploy/check-shop.sh https://glow-home.ir --skip-forbidden`. Keep both outputs.
  If HTTP/2 fails there but HTTP/1.1 works, remove `http2` from the
  `listen` lines (affects the whole port) and test again.

> **STOP here.** Compare the results and decide together before step 8.
> If shop.glow-home.ir doesn't load better than glow-home.ir on the
> failing network, the move won't help, and steps 8–12 are not worth doing.

### 8. Full run on staging
On `https://shop.glow-home.ir`: browse, product page, cart, **a real small
payment** (the checkout is from the staging origin; ZarinPal still returns via
glow-home.ir on Vercel, and you land back on glow-home.ir), admin login (log in
once more: logins are per hostname), an edit and a photo upload, the contact
form, order tracking. Leave it running a few days.
**Test:** the order is paid in the admin, both emails arrive, the photo shows on the shop.

### 8b. Uptime check (before the switch)
An external monitor on `https://pay.glow-home.ir/health` (expects
`{"ok":true}`), alerting you. Monitors abroad may see the VPS flap
during Iranian network disruptions; a check from inside Iran (if the
service offers one) is more telling. After step 11, add `https://glow-home.ir/`.

### 9. Lower the TTL (the day before)
Cloudflare: apex and `www` → TTL **1 min** (now 5 min, "Auto").
**Test:** `dig glow-home.ir @dara.ns.cloudflare.com | grep -A1 'ANSWER SECTION'` → `60`.

### 10. Apex certificate and live config, before the switch (VPS)
- 5b route: the same certbot command with `--cert-name apex -d glow-home.ir -d www.glow-home.ir`.
- 5c route: `deploy/certs-from-mac.sh issue apex && deploy/certs-from-mac.sh push <you>@94.184.45.190`.
```bash
sudo cp ~/glow-home/deploy/nginx/glow-shop-live.conf /etc/nginx/sites-available/glow-shop-live
sudo ln -s /etc/nginx/sites-available/glow-shop-live /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```
It does nothing yet: glow-home.ir still points to Vercel.
**Test (Mac):** `deploy/check-shop.sh https://glow-home.ir --ip 94.184.45.190 --www` → all passed.
This is the real site on the VPS, before any visitor sees it.

### 11. The switch
Cloudflare: apex `A` → `94.184.45.190`; `www` → `CNAME glow-home.ir`. Both DNS only.
Leave the domains in Vercel (it will say "invalid configuration"; ignore it).
**Test:**
- `dig +short glow-home.ir @1.1.1.1` and `@8.8.8.8` → the VPS.
- `deploy/check-shop.sh https://glow-home.ir --www` → all passed.
- A real small payment, the admin, the contact form; the failing network from step 7.
- `curl -s https://pay.glow-home.ir/health/deep`.

### 12. After a week without problems
TTL back to Auto. A commit from me removes `shop.glow-home.ir` from the
payment server's and contact's allowed origins (keep the staging site or
disable it: `sudo rm /etc/nginx/sites-enabled/glow-shop-staging && sudo systemctl reload nginx`).

## Rollback

**To Vercel:** Cloudflare: apex `A` → `216.198.79.1`, `www` → `CNAME 5fd2dae96bd47fc6.vercel-dns-017.com`.
Nothing else: the payment server uses the relay either way, and
`/api/pay-callback` is answered on both sides. **Expected:** with TTL 60 s,
most visitors are back within 1–5 minutes; resolvers that ignore short TTLs
up to about 30 minutes. Vercel can't renew its glow-home.ir certificate
while DNS points elsewhere: rolling back within ~60 days is instant, later
expect a few minutes of certificate errors while Vercel issues a new one.

**A bad static deploy on the VPS:** `deploy/deploy-shop.sh --to <previous sha>` (seconds).

**The payment server's Supabase route:** `cp payment-server/.env.bak2 payment-server/.env && pm2 restart glow-payment --update-env`.

## Risks

- **eNamad:** domain, meta tag, `/38596880.txt` and the badge's referrer are
  unchanged. Not known for certain whether eNamad records the server IP or
  host. Check the eNamad panel.
- **DNS:** the zone is on Cloudflare (dara/matt.ns.cloudflare.com), DNS only.
  NIC.ir holds only the NS records, which don't change.
- **Bandwidth:** about 0.4 MB of own files per first visit plus product photos
  (served from the VPS cache after the first fetch). Check the plan's quota.
- **Outside Iran:** Iranian datacenter IPs are slower from abroad and
  unreachable in international shutdowns (visitors abroad, Google, Instagram's
  link previews).
- **Domestic-only internet:** the shop stays browsable from the VPS cache;
  checkout fails (Supabase is abroad), with a clear error.
- **The relay:** Vercel's firewall (step 2) and the VPS → Vercel route are
  single points of failure, as they already are for the payment server today.
- **Contact rate limit:** Vercel sees the VPS as the client, so the per-IP
  limit (5 per 10 min) becomes shop-wide. Follow-up: move contact and order
  tracking into the payment server.
- **Checkout:** unaffected. The payment server re-reads prices; ZarinPal's
  callback domain doesn't change.
