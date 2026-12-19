#!/usr/bin/env sh
# Clones or updates the browser check package the backend loads from
# vendor/ahki (server/lib/check.ts). Run by `bun run update`.
#
# The package is its own repository on purpose: none of its code is kept in
# this one. Without it the server still boots, with the check switched off.
#
# AHKI_REPO (from the environment or .env) is where it comes from; AHKI_DIR
# where it goes, which the server reads too.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# The server reads .env itself; a shell does not.
fromEnv() { [ -f "$ROOT/.env" ] && sed -n "s/^$1=\([^ #]*\).*/\1/p" "$ROOT/.env" | tail -1; }
REPO="${AHKI_REPO:-$(fromEnv AHKI_REPO || true)}"
AHKI_DIR="${AHKI_DIR:-$(fromEnv AHKI_DIR || true)}"
DIR="${AHKI_DIR:-$ROOT/vendor/ahki}"

if [ -e "$DIR/.git" ]; then
  git -C "$DIR" pull -q --ff-only
elif [ -n "$REPO" ]; then
  mkdir -p "$(dirname "$DIR")"
  git clone -q "$REPO" "$DIR"
else
  echo "AHKI_REPO is not set: the browser check stays off" >&2
fi
exit 0
