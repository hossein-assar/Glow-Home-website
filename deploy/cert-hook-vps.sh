#!/usr/bin/env bash
# certbot --deploy-hook on the VPS (RUNBOOK step 5, when the VPS can reach
# Cloudflare's API): after every issue or renewal, copy the certificate to
# /etc/nginx/ssl/glow/<cert-name>/ — where the shop's nginx files read it,
# whichever way it was issued — and reload nginx. certbot runs it as root
# with RENEWED_LINEAGE=/etc/letsencrypt/live/<cert-name>.
set -euo pipefail
: "${RENEWED_LINEAGE:?run by certbot --deploy-hook only}"
name="$(basename "$RENEWED_LINEAGE")"
case "$name" in shop|apex) ;; *) exit 0 ;; esac # only the shop's certificates
dir="/etc/nginx/ssl/glow/$name"
install -d -m 755 /etc/nginx/ssl/glow
install -d -m 700 "$dir"
install -m 644 "$RENEWED_LINEAGE/fullchain.pem" "$dir/fullchain.pem.new"
install -m 600 "$RENEWED_LINEAGE/privkey.pem" "$dir/privkey.pem.new"
mv -f "$dir/fullchain.pem.new" "$dir/fullchain.pem"
mv -f "$dir/privkey.pem.new" "$dir/privkey.pem"
nginx -t -q && systemctl reload nginx
