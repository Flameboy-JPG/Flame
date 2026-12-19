#!/bin/sh
# Prod build. Building straight into dist/ emptied the served site for the whole
# build, and postbuild's per-build salt renames every chunk, so tabs opened before
# a deploy 404'd on the lazy pages they hadn't visited yet (mod panel, profiles).
# React.lazy caches that failure, so the tab stayed blank until a hard reload.
# So: build aside, keep the last 14 days of old chunks, swap with two renames.
set -eu

# BRAND=fern builds the second site into dist-fern the same way, next to this
# one. The names are spelled out because vite.config.ts and postbuild take
# theirs from build/runtime-manifest.mjs, which a shell script cannot import.
case "${BRAND:-cherri}" in
  cherri) OUT=dist ;;
  fern) OUT=dist-fern ;;
  *) echo "BRAND must be \"cherri\" or \"fern\" (got \"$BRAND\")" >&2; exit 1 ;;
esac

rm -rf "$OUT-next"
VITE_OUT_DIR="$OUT-next" bunx vite build
# Not `bun run build`: its postbuild hook hardcodes dist.
node build/postbuild.mjs "$OUT-next"

# The salt is in every chunk name, so --ignore-existing never skips a new file.
# With STABLE_VENDOR_CHUNKS=1 a few vendor chunks have the same name in both
# trees; the new build's copy stays, and postbuild only keeps a name when the
# bytes behind it are the same, so nothing stale survives the swap.
# -a keeps mtime, so a carried chunk ages out 14 days after the build that made it.
if [ -d "$OUT/assets" ]; then
  (cd "$OUT/assets" && find . -type f -mtime -14) |
    rsync -a --ignore-existing --files-from=- "$OUT/assets/" "$OUT-next/assets/"
fi

chmod -R o+rX "$OUT-next"

# dist-prev is the instant rollback: mv dist dist-bad && mv dist-prev dist
rm -rf "$OUT-prev"
if [ -d "$OUT" ]; then mv "$OUT" "$OUT-prev"; fi
mv "$OUT-next" "$OUT"
