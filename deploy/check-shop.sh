#!/usr/bin/env bash
# Checks a shop hostname from wherever it runs (your Mac, the VPS, a laptop
# on a problem network): every request in HTTP/2 and in HTTP/1.1, printing
# the protocol actually used, the status and curl's time_total.
#
#   deploy/check-shop.sh https://shop.glow-home.ir
#   deploy/check-shop.sh https://glow-home.ir --ip 94.184.45.190 --www   # the VPS before the DNS switch
#   deploy/check-shop.sh https://glow-home.ir --www                      # whatever DNS gives now
#
# --ip IP  connect to IP instead of what DNS says (curl --resolve), for the
#          hostname and, with --www, www.<hostname>.
# --www    also check that www.<hostname> redirects to the hostname.
# --skip-forbidden  leave out the "never served" probes (/.env, /.git, …).
#          Use it against Vercel: those probes trip Vercel's firewall, which
#          then challenges your IP for a while. Always run them on the VPS.
# Read-only: GETs, HEAD-free, one OPTIONS preflight; it never places an
# order, sends a message or logs in. Exit code 0 = all passed, 1 = any failed.
# The expectations are the same for Vercel and the VPS (deploy/RUNBOOK.md).
set -uo pipefail

BASE="${1:-}"
[[ "$BASE" =~ ^https://[a-z0-9.-]+$ ]] || { echo "usage: $0 https://host [--ip IP] [--www] [--skip-forbidden]" >&2; exit 64; }
shift
IP=""
WWW=0
SKIP_FORBIDDEN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ip) IP="${2:-}"; shift 2 ;;
    --www) WWW=1; shift ;;
    --skip-forbidden) SKIP_FORBIDDEN=1; shift ;;
    *) echo "unknown option $1" >&2; exit 64 ;;
  esac
done
HOST="${BASE#https://}"
KEY='sb_publishable_A27vHVa_NH46_BdUbwSZXQ_wWSHebBz' # public (supabase-config.js)

RESOLVE=()
if [ -n "$IP" ]; then
  RESOLVE+=(--resolve "$HOST:443:$IP" --resolve "$HOST:80:$IP")
  [ "$WWW" = 1 ] && RESOLVE+=(--resolve "www.$HOST:443:$IP" --resolve "www.$HOST:80:$IP")
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILS=0
MITIGATED=0
echo "check-shop: $BASE${IP:+ (via $IP)} — $(date -u '+%Y-%m-%d %H:%M:%SZ')"

# check NAME URL STATUS [expectation ...]
#   'h:<regex>'  a response header line must match (case-insensitive)
#   'b:<text>'   the body must contain text
#   'H:<header>' send this request header
#   'X:<method>' request method (default GET)
check() {
  local name="$1" url="$2" want="$3"
  shift 3
  local hdrs=() method=GET e
  for e in "$@"; do
    case "$e" in
      H:*) hdrs+=(-H "${e#H:}") ;;
      X:*) method="${e#X:}" ;;
    esac
  done
  local proto
  for proto in --http2 --http1.1; do
    local out code ver t problems=""
    out="$(curl -sS -o "$TMP/body" -D "$TMP/head" -m 30 "$proto" -X "$method" ${RESOLVE[@]+"${RESOLVE[@]}"} \
      ${hdrs[@]+"${hdrs[@]}"} -w '%{http_version} %{http_code} %{time_total}' "$url" 2>"$TMP/err")"
    read -r ver code t <<<"$out"
    if [ -z "${code:-}" ] || [ "$code" = "000" ]; then
      problems=" curl: $(tr '\n' ' ' <"$TMP/err" | cut -c1-120)"
      code="---"
      ver="-"
      t="${t:--}"
    else
      [ "$code" = "$want" ] || problems+=" status ${code}≠${want}"
      # Vercel's firewall challenging this client (or, behind the relay,
      # the VPS): the shop's /sb and /api stop working. RUNBOOK step 2.
      if tr -d '\r' <"$TMP/head" | grep -qi '^x-vercel-mitigated:'; then
        problems+=" BLOCKED by Vercel's firewall ($(tr -d '\r' <"$TMP/head" | grep -i '^x-vercel-mitigated:' | cut -d' ' -f2))"
        MITIGATED=1
      fi
      if [ "$proto" = "--http2" ] && [[ "$url" == https://* ]] && [ "$ver" != "2" ]; then
        problems+=" HTTP/2 not negotiated (got $ver)"
      fi
      for e in "$@"; do
        case "$e" in
          h:*) tr -d '\r' <"$TMP/head" | grep -qiE "^${e#h:}" || problems+=" missing header /${e#h:}/" ;;
          b:*) grep -qF -- "${e#b:}" "$TMP/body" || problems+=" body lacks '${e#b:}'" ;;
        esac
      done
    fi
    if [ -z "$problems" ]; then
      printf '  ok    %-8s HTTP/%-3s %s %7.3fs  %s\n' "${proto#--}" "$ver" "$code" "$t" "$name"
    else
      printf '  FAIL  %-8s HTTP/%-3s %s %7.7ss  %s —%s\n' "${proto#--}" "$ver" "$code" "$t" "$name" "$problems"
      FAILS=$((FAILS + 1))
    fi
  done
}

REVAL='cache-control: public, max-age=0, must-revalidate'
IMMUT='cache-control: public, max-age=31536000, immutable'
HSTS='strict-transport-security: max-age=63072000'

echo "certificate"
CONNECT="$HOST:443"
[ -n "$IP" ] && CONNECT="$IP:443"
CERT="$(openssl s_client -connect "$CONNECT" -servername "$HOST" </dev/null 2>/dev/null | openssl x509 2>/dev/null)"
if [ -z "$CERT" ]; then
  echo "  FAIL  no certificate from $CONNECT for $HOST"
  FAILS=$((FAILS + 1))
elif ! openssl x509 -noout -checkend $((14 * 86400)) <<<"$CERT" >/dev/null; then
  echo "  FAIL  certificate expires within 14 days: $(openssl x509 -noout -enddate <<<"$CERT") — renewal not working?"
  FAILS=$((FAILS + 1))
else
  echo "  ok    $(openssl x509 -noout -enddate <<<"$CERT") ($(openssl x509 -noout -subject <<<"$CERT" | sed 's/^subject=//'))"
fi

echo "pages"
check "/" "$BASE/" 200 "h:$REVAL" "h:$HSTS" "h:content-type: text/html" "b:load-fallback"
check "/index.html -> /" "$BASE/index.html" 308 "h:location: (https://$HOST)?/$"
check "/admin" "$BASE/admin" 200 "h:$REVAL" "b:/admin/admin.js"
check "/admin/ -> /admin" "$BASE/admin/" 308 "h:location: (https://$HOST)?/admin$"
check "/admin/index.html -> /admin" "$BASE/admin/index.html" 308 "h:location: (https://$HOST)?/admin$"
check "unknown path" "$BASE/no-such-page" 404

echo "files"
for f in app.js data.js supabase-config.js styles.css vendor/supabase.js admin/admin.js images/hero.jpg favicon.png 38596880.txt; do
  check "/$f" "$BASE/$f" 200 "h:$REVAL"
done
check "/fonts/iransansx-400.woff2" "$BASE/fonts/iransansx-400.woff2" 200 "h:$IMMUT"

echo "supabase through /sb"
check "catalog read" "$BASE/sb/rest/v1/products?select=slug&limit=1" 200 "H:apikey: $KEY" "H:Authorization: Bearer $KEY" "h:cache-control: no-store" 'b:"slug"'
check "auth settings" "$BASE/sb/auth/v1/settings" 200 "H:apikey: $KEY" "h:cache-control: no-store"
check "other /sb path" "$BASE/sb/functions/v1/x" 404
PHOTO="$(curl -sS -m 30 ${RESOLVE[@]+"${RESOLVE[@]}"} -H "apikey: $KEY" -H "Authorization: Bearer $KEY" \
  "$BASE/sb/rest/v1/products?select=photo_url&photo_url=like.*supabase.co/storage/*&limit=1" 2>/dev/null |
  grep -oE 'https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/[^"]+' | head -1)"
if [ -n "$PHOTO" ]; then
  check "product photo" "$BASE/sb/storage/v1/${PHOTO#*/storage/v1/}" 200 "h:$IMMUT" "h:content-type: image/"
else
  echo "  FAIL  could not find a product photo URL in the catalog"
  FAILS=$((FAILS + 1))
fi

echo "api"
check "pay-callback, no params" "$BASE/api/pay-callback" 400
check "pay-callback -> payment server" "$BASE/api/pay-callback?Authority=A00000000000000000000000000000000TEST&Status=NOK" 303 \
  "h:location: https://pay\.glow-home\.ir/api/verify\?Authority=A00000000000000000000000000000000TEST&Status=NOK$" "h:cache-control: no-store"
check "contact preflight" "$BASE/api/contact" 204 "X:OPTIONS" "H:Origin: $BASE" "h:access-control-allow-origin: $BASE$"

echo "redirects"
check "http -> https" "http://$HOST/x?y=1" 308 "h:location: https://$HOST/x\?y=1$"
if [ "$WWW" = 1 ]; then
  check "www -> apex" "https://www.$HOST/x?y=1" 308 "h:location: https://$HOST/x\?y=1$"
  # Vercel goes http://www -> https://www -> apex in two hops; the VPS in one.
  check "http www -> https" "http://www.$HOST/x?y=1" 308 "h:location: https://(www\.)?$HOST/x\?y=1$"
fi

# Last on purpose: asking Vercel for /.env or /.git trips its firewall,
# which then challenges this client for a while (seen 2026-11-27). On the
# VPS these are answered by nginx itself and never reach Vercel.
if [ "$SKIP_FORBIDDEN" = 1 ]; then
  echo "never served: skipped (--skip-forbidden)"
else
echo "never served"
for f in .git/config .env payment-server/.env payment-server/package.json PROJECT_CONTEXT.md supabase/schema.sql deploy/RUNBOOK.md README.md package.json; do
  check "/$f" "$BASE/$f" 404
done
fi

echo
[ "$MITIGATED" = 0 ] || echo "check-shop: Vercel's firewall challenged requests (x-vercel-mitigated) — see RUNBOOK step 2"
if [ "$FAILS" = 0 ]; then echo "check-shop: all passed"; else echo "check-shop: $FAILS failed"; fi
[ "$FAILS" = 0 ]
