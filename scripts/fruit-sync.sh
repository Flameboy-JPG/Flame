#!/usr/bin/env sh
# Clones or updates the games library the backend serves at /fruit/
# (server/routes/fruit.ts). Run by `bun run update`.
#
#   sh scripts/fruit-sync.sh          the files only (what the server needs)
#   sh scripts/fruit-sync.sh --list   and rebuild public/assets/json/fruit.json, to commit
#
# The list is not rebuilt on the server: a changed tracked file there would
# stop the next `git pull`.
#
# FRUIT_REPO and FRUIT_DIR (from the environment or .env) override where it
# comes from and where it goes; the server reads FRUIT_DIR too.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# The server reads .env itself; a shell does not.
fromEnv() { [ -f "$ROOT/.env" ] && sed -n "s/^$1=\([^ #]*\).*/\1/p" "$ROOT/.env" | tail -1; }
FRUIT_REPO="${FRUIT_REPO:-$(fromEnv FRUIT_REPO || true)}"
FRUIT_DIR="${FRUIT_DIR:-$(fromEnv FRUIT_DIR || true)}"
REPO="${FRUIT_REPO:-https://github.com/x8rr/games.git}"
DIR="${FRUIT_DIR:-$ROOT/vendor/games}"

if [ -e "$DIR/.git" ]; then
  git -C "$DIR" pull -q --ff-only
else
  mkdir -p "$(dirname "$DIR")"
  # Shallow: the history is game files, and the server only needs the tip.
  git clone -q --depth 1 "$REPO" "$DIR"
fi
[ "${1:-}" = --list ] && FRUIT_DIR="$DIR" bun "$ROOT/scripts/build-fruit.ts"
exit 0
