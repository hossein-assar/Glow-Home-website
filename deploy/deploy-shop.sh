#!/usr/bin/env bash
# Publishes the storefront's static files from the current commit (HEAD) to
# the folder nginx serves (deploy/RUNBOOK.md). Only the paths in
# deploy/shop-files.txt are copied, with `git archive`, so uncommitted edits,
# .git and payment-server/.env can never end up there.
#
#   deploy/deploy-shop.sh              publish HEAD and switch to it
#   deploy/deploy-shop.sh --list       list releases, newest first (* = live)
#   deploy/deploy-shop.sh --to <sha>   switch back to a kept release (seconds)
#
# Layout: $GLOW_SHOP_DIR (default /var/www/glow-shop)/releases/<sha>/ and a
# `current` symlink that nginx's root points to, swapped in one rename. The
# last 5 releases are kept. No npm install, no nginx reload needed.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${GLOW_SHOP_DIR:-/var/www/glow-shop}"
KEEP=5

die() { echo "deploy-shop: $*" >&2; exit 1; }

switch_to() { # atomically point $DEST/current at releases/$1
  ln -sfn "releases/$1" "$DEST/current.new"
  if mv -T "$DEST/current.new" "$DEST/current" 2>/dev/null; then
    : # GNU mv (the VPS): one rename(2), never a moment without `current`
  else
    rm -f "$DEST/current.new" # BSD mv (a Mac, tests only)
    ln -sfn "releases/$1" "$DEST/current"
  fi
}

live() { basename "$(readlink "$DEST/current" 2>/dev/null || echo none)"; }

case "${1:-}" in
  --list)
    [ -d "$DEST/releases" ] || die "no releases in $DEST"
    cur="$(live)"
    for d in $(ls -1t "$DEST/releases"); do
      [ "$d" = "$cur" ] && echo "* $d" || echo "  $d"
    done
    exit 0
    ;;
  --to)
    sha="${2:-}"
    [ -n "$sha" ] && [ -d "$DEST/releases/$sha" ] || die "no release '$sha' (see --list)"
    switch_to "$sha"
    echo "deploy-shop: live is now $sha"
    exit 0
    ;;
  "") ;;
  *) die "unknown option $1" ;;
esac

cd "$REPO"
sha="$(git rev-parse --short=12 HEAD)"
paths=()
while IFS= read -r line; do
  case "$line" in ''|'#'*) continue ;; esac
  paths+=("$line")
done < deploy/shop-files.txt
[ "${#paths[@]}" -gt 0 ] || die "deploy/shop-files.txt is empty"

mkdir -p "$DEST/releases"
rel="$DEST/releases/$sha"
if [ ! -d "$rel" ]; then
  tmp="$DEST/releases/.tmp-$sha-$$"
  rm -rf "$tmp"
  mkdir -p "$tmp"
  git archive --format=tar HEAD -- "${paths[@]}" | tar -x -C "$tmp"
  for p in "${paths[@]}"; do
    [ -e "$tmp/$p" ] || { rm -rf "$tmp"; die "$p is not in HEAD"; }
  done
  chmod -R a+rX "$tmp"
  mv "$tmp" "$rel"
fi
touch "$rel"
switch_to "$sha"

# Keep the newest $KEEP releases, never the live one.
cur="$(live)"
ls -1t "$DEST/releases" | tail -n +"$((KEEP + 1))" | while IFS= read -r old; do
  [ "$old" = "$cur" ] || rm -rf "${DEST:?}/releases/$old"
done

[ -z "$(git status --porcelain -- "${paths[@]}")" ] ||
  echo "deploy-shop: note — uncommitted changes in published paths were NOT published (HEAD only)"
echo "deploy-shop: live is now $sha"
