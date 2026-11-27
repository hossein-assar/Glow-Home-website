#!/usr/bin/env bash
# Fallback for certificates when the VPS can't reach Cloudflare's API or
# Let's Encrypt (deploy/check-cloudflare-api.sh fails there): issue and renew
# them on your Mac with the same Cloudflare DNS-01 method, then copy them to
# the VPS. Nothing here needs the VPS to reach anything; it only needs ssh
# from the Mac to the VPS. See deploy/RUNBOOK.md, step 5 (fallback).
#
#   deploy/certs-from-mac.sh setup                  once: certbot in ~/glow-certbot (Python venv)
#   deploy/certs-from-mac.sh issue shop             shop.glow-home.ir
#   deploy/certs-from-mac.sh issue apex             glow-home.ir + www.glow-home.ir
#   deploy/certs-from-mac.sh push <ssh-target>      copy every issued certificate, reload nginx
#   deploy/certs-from-mac.sh renew <ssh-target>     certbot renew, then push what changed
#   deploy/certs-from-mac.sh status                 names and expiry dates
#
# <ssh-target> is what you type after `ssh`, e.g. ubuntu@94.184.45.190.
# Renewal: Let's Encrypt certificates last 90 days; `renew` replaces them
# once fewer than 30 days are left, so running it weekly (crontab line in
# the RUNBOOK) gives four tries. The Mac must be on and online for it.
# The Cloudflare token lives only in ~/glow-certbot/cloudflare.ini (mode 600).
set -euo pipefail

HOME_DIR="${GLOW_CERTBOT_HOME:-$HOME/glow-certbot}"
CERTBOT="$HOME_DIR/venv/bin/certbot"
CRED="$HOME_DIR/cloudflare.ini"
DIRS=(--config-dir "$HOME_DIR/etc" --work-dir "$HOME_DIR/work" --logs-dir "$HOME_DIR/logs")
REMOTE_DIR=/etc/nginx/ssl/glow

die() { echo "certs-from-mac: $*" >&2; exit 1; }
need_certbot() { [ -x "$CERTBOT" ] || die "run '$0 setup' first"; [ -r "$CRED" ] || die "put the token in $CRED (see setup)"; }
domains() {
  case "$1" in
    shop) echo "-d shop.glow-home.ir" ;;
    apex) echo "-d glow-home.ir -d www.glow-home.ir" ;;
    *) die "certificate name must be shop or apex" ;;
  esac
}
issued() { for n in shop apex; do [ -r "$HOME_DIR/etc/live/$n/fullchain.pem" ] && echo "$n"; done; return 0; }

push() {
  local target="$1" n changed=0 sum
  for n in $(issued); do
    sum="$(shasum -a 256 "$HOME_DIR/etc/live/$n/fullchain.pem" | cut -d' ' -f1)"
    if [ "${FORCE:-0}" != 1 ] && [ "$(cat "$HOME_DIR/pushed-$n.sha" 2>/dev/null)" = "$sum" ]; then
      echo "$n: unchanged since the last push"
      continue
    fi
    # Copy under .new names, then rename on the VPS: nginx never reads a half-written file.
    scp -q "$HOME_DIR/etc/live/$n/fullchain.pem" "$target:$REMOTE_DIR/$n/fullchain.pem.new"
    scp -q "$HOME_DIR/etc/live/$n/privkey.pem" "$target:$REMOTE_DIR/$n/privkey.pem.new"
    ssh "$target" "chmod 644 $REMOTE_DIR/$n/fullchain.pem.new && chmod 600 $REMOTE_DIR/$n/privkey.pem.new &&
      mv -f $REMOTE_DIR/$n/fullchain.pem.new $REMOTE_DIR/$n/fullchain.pem &&
      mv -f $REMOTE_DIR/$n/privkey.pem.new $REMOTE_DIR/$n/privkey.pem"
    echo "$sum" >"$HOME_DIR/pushed-$n.sha"
    echo "$n: copied to $target:$REMOTE_DIR/$n/"
    changed=1
  done
  if [ "$changed" = 1 ]; then
    ssh "$target" "sudo -n /usr/sbin/nginx -t -q && sudo -n /usr/bin/systemctl reload nginx" &&
      echo "nginx reloaded on $target" ||
      die "copied, but could not reload nginx: run 'sudo nginx -t && sudo systemctl reload nginx' on the VPS (RUNBOOK step 5 has the sudoers line)"
  fi
}

case "${1:-}" in
  setup)
    command -v python3 >/dev/null || die "python3 not found (xcode-select --install)"
    mkdir -p "$HOME_DIR"
    chmod 700 "$HOME_DIR"
    [ -x "$CERTBOT" ] || { python3 -m venv "$HOME_DIR/venv" && "$HOME_DIR/venv/bin/pip" install -q certbot certbot-dns-cloudflare; }
    if [ ! -e "$CRED" ]; then
      (umask 077; printf '# Cloudflare API token: Zone -> DNS -> Edit, glow-home.ir only.\ndns_cloudflare_api_token = PASTE_TOKEN_HERE\n' >"$CRED")
      echo "created $CRED — paste the token into it (mode 600)"
    fi
    "$CERTBOT" --version
    ;;
  issue)
    need_certbot
    n="${2:-}"
    d="$(domains "$n")"
    # shellcheck disable=SC2086
    "$CERTBOT" certonly "${DIRS[@]}" --non-interactive --agree-tos --register-unsafely-without-email \
      --dns-cloudflare --dns-cloudflare-credentials "$CRED" --dns-cloudflare-propagation-seconds 30 \
      --cert-name "$n" $d
    ;;
  push)
    [ -n "${2:-}" ] || die "usage: $0 push <ssh-target>"
    FORCE=1 push "$2"
    ;;
  renew)
    need_certbot
    [ -n "${2:-}" ] || die "usage: $0 renew <ssh-target>"
    echo "== $(date '+%Y-%m-%d %H:%M') renew"
    "$CERTBOT" renew "${DIRS[@]}" --non-interactive
    push "$2"
    ;;
  status)
    for n in $(issued); do
      printf '%s: %s\n' "$n" "$(openssl x509 -noout -enddate -in "$HOME_DIR/etc/live/$n/fullchain.pem")"
    done
    ;;
  *)
    sed -n '2,22p' "$0"
    exit 64
    ;;
esac
