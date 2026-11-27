#!/usr/bin/env bash
# Can this machine get certificates with the Cloudflare DNS-01 method?
# Run it ON THE VPS before step 5 of deploy/RUNBOOK.md (and on your Mac if
# you take the fallback). It needs both:
#   - Cloudflare's API (certbot writes the _acme-challenge TXT record there),
#     checked with the token's own verify endpoint;
#   - Let's Encrypt's ACME API (certbot asks for the certificate there).
# Each request has a 10 s limit. The token is read from the certbot
# credentials file and passed to curl in a temporary header file (mode 600),
# never on the command line (other users could see it in `ps`) and never
# printed.
#
#   deploy/check-cloudflare-api.sh /root/.secrets/cloudflare.ini        (on the VPS, with sudo)
#   deploy/check-cloudflare-api.sh ~/glow-certbot/cloudflare.ini        (on the Mac)
#
# Exit 0 = both reachable and the token is active -> certbot on this machine.
# Otherwise -> RUNBOOK step 5, fallback: deploy/certs-from-mac.sh.
set -uo pipefail

CRED="${1:-}"
[ -r "$CRED" ] || { echo "usage: $0 <cloudflare.ini> (readable)" >&2; exit 64; }
TOKEN="$(sed -nE 's/^[[:space:]]*dns_cloudflare_api_token[[:space:]]*=[[:space:]]*([^[:space:]]+).*/\1/p' "$CRED" | head -1)"
[ -n "$TOKEN" ] || { echo "no dns_cloudflare_api_token line in $CRED" >&2; exit 64; }

umask 077
HDR="$(mktemp)"
trap 'rm -f "$HDR"' EXIT
printf 'Authorization: Bearer %s\n' "$TOKEN" >"$HDR"
unset TOKEN

ok=0
out="$(curl -sS -m 10 -H @"$HDR" -w '\n%{http_code} %{time_total}' https://api.cloudflare.com/client/v4/user/tokens/verify 2>&1)"
meta="$(tail -n1 <<<"$out")"
if grep -q '"status":"active"' <<<"$out"; then
  echo "ok    api.cloudflare.com: token active ($meta s)"
else
  echo "FAIL  api.cloudflare.com: $(head -c 200 <<<"$out" | tr '\n' ' ')"
  ok=1
fi

out="$(curl -sS -m 10 -o /dev/null -w '%{http_code} %{time_total}' https://acme-v02.api.letsencrypt.org/directory 2>&1)"
if [ "${out%% *}" = "200" ]; then
  echo "ok    acme-v02.api.letsencrypt.org ($out s)"
else
  echo "FAIL  acme-v02.api.letsencrypt.org: $out"
  ok=1
fi

[ "$ok" = 0 ] && echo "-> use certbot on this machine (RUNBOOK step 5)" || echo "-> use the fallback: deploy/certs-from-mac.sh (RUNBOOK step 5)"
exit "$ok"
