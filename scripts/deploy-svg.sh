#!/usr/bin/env bash
# Publish the svg/ build to the public mirror repo.
#
# The main repo is closed source; this pushes ONLY the build output, as a
# single orphan commit with no history. History is discarded on purpose: the
# tree is ~100MB, so accumulating commits would add that much per deploy until
# the repo hits GitHub's limits.
#
# The backend baked into the build comes from backends.json, not from flags:
#
#   bun run build:svg -- --list              # show the configured backends
#   bun run build:svg -- --profile prod
#   ./scripts/deploy-svg.sh
set -euo pipefail

# HTTPS to match the credential setup the main repo already uses. Override with
# SVG_REPO=git@github.com:cherriunblocked/svg.git if you'd rather push over SSH.
#
# Each site has its own mirror, and BRAND=fern publishes svg-fern/ to Fern's
# (FERN_SVG_REPO or the first argument to send it elsewhere). The two sites read
# different variables so that one left exported in a shell cannot send the
# other site's deploy to its repo, which would replace a live build with the
# other site.
BRAND="${BRAND:-cherri}"
case "$BRAND" in
  cherri) SUFFIX=""; TAG=""; REPO="${SVG_REPO:-https://github.com/cherriunblocked/svg.git}" ;;
  fern) SUFFIX="-fern"; TAG=":fern"; REPO="${FERN_SVG_REPO:-${1:-https://github.com/frnlol/frn.git}}" ;;
  *) echo "BRAND must be \"cherri\" or \"fern\" (got \"$BRAND\")" >&2; exit 1 ;;
esac
SLUG="$(printf '%s' "$REPO" | sed -E 's#(\.git)?/?$##; s#^.*[:/]([^/]+/[^/]+)$#\1#')"
if [ "$BRAND" = fern ] && [ "$(printf '%s' "$SLUG" | tr '[:upper:]' '[:lower:]')" = cherriunblocked/svg ]; then
  echo "REFUSING TO PUBLISH: $REPO is Cherri's mirror and this is a Fern build" >&2
  exit 1
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/svg$SUFFIX"
# An S3 build names the mirror ref its index.html will load from (backends.json
# "cdn": ".../svg@<ref>/"). Push there, so a build can never be published to a
# branch its own loader is not looking at. Builds without a cdn go to main.
CDN_REF="$(grep -o '"cdn":"https://cdn\.jsdelivr\.net/gh/[^"@]*@[^"/]*/"' "$SRC/index.html" 2>/dev/null | sed -E 's#.*@([^/]+)/"$#\1#' | head -1 || true)"
BRANCH="${SVG_BRANCH:-${CDN_REF:-main}}"

[ -f "$SRC/index.svg" ] || { echo "no build at $SRC — run bun run build:svg$TAG first" >&2; exit 1; }

# A loader mirror (BUILD.md, "Loader"): scripts/loader-pack.ts left the build
# under b/ and an unsigned manifest beside it.
LOADER=""
[ -f "$SRC/m.draft.json" ] && LOADER=1
KEY="$ROOT/build/.release-key$SUFFIX.json"
if [ -n "$LOADER" ] && [ ! -f "$KEY" ]; then
  echo "no release key at $KEY: every copy would refuse this build (bun scripts/loader-key.ts makes one; restore yours from its backup)" >&2
  exit 1
fi

# backends.json marks a mirror that does not exist yet with REPLACE-ME, and
# build-svg.ts refuses to build such a profile. This is the same refusal for a
# tree that got here some other way.
if grep -q 'REPLACE-ME' "$SRC/index.html" 2>/dev/null; then
  echo "REFUSING TO PUBLISH: the build in $SRC/ names a REPLACE-ME placeholder host (see backends.json)" >&2
  exit 1
fi

# Refuse to publish user images. The vite plugin strips these, but this build
# artifact goes to a PUBLIC repo, so verify rather than trust.
if find "$SRC" -path '*uploads*' -type f | grep -q .; then
  echo "REFUSING TO PUBLISH: user uploads present in $SRC/" >&2
  find "$SRC" -path '*uploads*' -type f >&2
  exit 1
fi
if find "$SRC" -name '*.map' | grep -q .; then
  echo "REFUSING TO PUBLISH: source maps present in $SRC/ (would leak source)" >&2
  exit 1
fi

STAGE="$(mktemp -d)"
PREV="$(mktemp -d)"
trap 'rm -rf "$STAGE" "$PREV"' EXIT

# Each deploy discards history, which also discards anything hand-authored in
# the mirror repo. Carry those files forward rather than silently deleting
# them; a public repo losing its LICENSE on every build would be quietly bad.
KEEP_GLOBS=(LICENSE 'LICENSE.*' README 'README.*' .gitattributes CNAME)

cp -a "$SRC/." "$STAGE/"

# Copied after the build output so a hand-written README wins over anything the
# build happens to emit under the same name.
if git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$PREV" 2>/dev/null; then
  # A copy fetches a build's files at the commit its manifest names. The push
  # below replaces history, so without this the build people are on right now
  # would stop being fetchable the moment the new one lands: a visitor halfway
  # through loading it, or opening an image later, would get nothing. A second
  # branch on the outgoing tip keeps exactly one previous build alive.
  if [ -n "$LOADER" ]; then
    git -C "$PREV" push -q --force "$REPO" "HEAD:refs/heads/$BRANCH-prev" \
      || echo "note: could not keep the previous build reachable (branch $BRANCH-prev)"
  fi
  for glob in "${KEEP_GLOBS[@]}"; do
    for f in "$PREV"/$glob; do
      [ -e "$f" ] || continue
      cp -a "$f" "$STAGE/"
      echo "carried forward: $(basename "$f")"
    done
  done
else
  echo "note: could not read $REPO@$BRANCH (new or empty repo?) — nothing to carry forward"
fi
# GitHub Pages runs Jekyll otherwise, which drops _redirects and any _-prefixed path.
touch "$STAGE/.nojekyll"

# Ads are bucket-only: the s3 profile bakes an ad-boot script into index.html
# for the S3 upload, wrapped in <!--ad-boot-->...<!--/ad-boot--> markers by
# build-svg.ts. Strip it from the copy going to the public jsDelivr mirror so
# the mirror never serves ads even when built from a profile that sets adZone.
if [ -f "$STAGE/index.html" ] && grep -q '<!--ad-boot-->' "$STAGE/index.html"; then
  perl -0777 -pi -e 's/<!--ad-boot-->.*?<!--\/ad-boot-->\n?//s' "$STAGE/index.html"
  echo "stripped ad-boot script from the mirror copy"
fi

cd "$STAGE"
# The draft is not published; it comes back below, once there is a commit to
# name. Parked in a directory the exit trap already removes.
DRAFT="$PREV/.m.draft.json"
[ -z "$LOADER" ] || mv "$STAGE/m.draft.json" "$DRAFT"
# Measured before git init, or .git's object copies double the reported figure.
SIZE="$(du -sh "$STAGE" | cut -f1)"
git init -q -b "$BRANCH"
git add -A
git -c user.name="${GIT_AUTHOR_NAME:-$(git -C "$ROOT" config user.name)}" \
    -c user.email="${GIT_AUTHOR_EMAIL:-$(git -C "$ROOT" config user.email)}" \
    commit -q -m "build $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# The manifest names the commit its files are at, so it can only be written
# after that commit exists: a second commit on top, with nothing else in it.
if [ -n "$LOADER" ]; then
  mv "$DRAFT" "$STAGE/m.draft.json"
  bun "$ROOT/scripts/loader-sign.ts" --out "$STAGE" --ref "$(git rev-parse HEAD)" --key "$KEY"
  git add m.json
  git -c user.name="${GIT_AUTHOR_NAME:-$(git -C "$ROOT" config user.name)}" \
      -c user.email="${GIT_AUTHOR_EMAIL:-$(git -C "$ROOT" config user.email)}" \
      commit -q -m "manifest"
fi

push_retrying() {
  for try in 1 2 3; do
    git push -q --force "$REPO" "$1" && return 0
    [ "$try" = 3 ] || { echo "push of $1 failed, retrying ($try/3)"; sleep 5; }
  done
  return 1
}

# A build is ~100 MB in one pack, and a flaky line drops a push that size
# partway (2026-10-18: a broken pipe, then a TLS error, two runs in a row).
# Nothing is saved by diffing against the last publish: postbuild stamps and
# renames every file. So the files go up first in slices on a scratch branch,
# each slice a commit on the one before, and the real push then sends only the
# objects the scratch branch does not already hold.
UPLOAD="$BRANCH-upload"
SLICE=$(( ${SVG_PUSH_SLICE_MB:-20} * 1048576 ))
SLICE_INDEX="$PREV/.slice-index"
parent=""
batch=()
batch_bytes=0
send_slice() {
  [ "${#batch[@]}" -gt 0 ] || return 0
  GIT_INDEX_FILE="$SLICE_INDEX" git add -- "${batch[@]}"
  tree="$(GIT_INDEX_FILE="$SLICE_INDEX" git write-tree)"
  parent="$(git -c user.name="${GIT_AUTHOR_NAME:-$(git -C "$ROOT" config user.name)}" \
    -c user.email="${GIT_AUTHOR_EMAIL:-$(git -C "$ROOT" config user.email)}" \
    commit-tree "$tree" ${parent:+-p "$parent"} -m "upload")"
  push_retrying "$parent:refs/heads/$UPLOAD"
  batch=()
  batch_bytes=0
}
echo "uploading $SIZE to $REPO in slices of ${SVG_PUSH_SLICE_MB:-20} MB"
while IFS= read -r -d '' file; do
  batch+=("$file")
  batch_bytes=$(( batch_bytes + $(wc -c < "$file") ))
  [ "$batch_bytes" -lt "$SLICE" ] || send_slice
done < <(git ls-files -z)
send_slice

echo "pushing $BRANCH, replacing history"
push_retrying "$BRANCH"
git push -q "$REPO" ":refs/heads/$UPLOAD" || echo "note: could not delete the scratch branch $UPLOAD"

# Our API serves the manifest to copies ahead of every mirror
# (server/routes/release.ts). Handed over now, copies hear of this build in
# seconds; if every host refuses, the server's own poll of GitHub picks it up
# within minutes. The hosts are the API ones the manifest itself lists.
if [ -n "$LOADER" ] && [ -f "$STAGE/m.json" ]; then
  told=""
  for head in $(bun -e 'const o = JSON.parse(await Bun.file(process.argv[1]).text()); for (const h of JSON.parse(o.m).src?.heads?.fresh ?? []) if (h.includes("/api/release/")) console.log(h)' "$STAGE/m.json"); do
    if curl -fsS -m 20 -X POST -H "content-type: text/plain" --data-binary "@$STAGE/m.json" "${head}m.json" >/dev/null 2>&1; then
      echo "handed the manifest to $head"
      told=1
      break
    fi
  done
  [ -n "$told" ] || echo "note: no API host took the manifest; copies hear of this build when the server next polls GitHub"
fi

# For deploy-s3.ts: the S3 index.html loads its scripts from this mirror, and
# pins them to this exact commit so it never waits on jsDelivr's branch cache.
# (A loader mirror is not something a bucket pins to.)
[ -n "$LOADER" ] || printf '{"stamp":"%s","repo":"%s","sha":"%s"}\n' "$(tr -d '\n' < "$SRC/build.txt")" "$SLUG" "$(git rev-parse HEAD)" \
  > "$ROOT/build/.cdn-ref$SUFFIX.json"
# These keep one name across deploys, so their cached copies are the things on
# the branch URL (and the versionless one, which follows main) that can be
# stale for hours: index.svg most of all, since it is what links point at.
# Best effort: a miss only means visitors see the previous build until jsDelivr's
# cache expires on its own.
PURGE="build.txt version.json index.svg index.html"
# For a loader mirror: the manifest is what tells every copy there is a new
# build, and the worker is what the official link itself runs.
[ -z "$LOADER" ] || PURGE="m.json index.svg index.html $(cd "$STAGE" && ls *.js)"
for f in $PURGE; do
  curl -fsS -m 20 "https://purge.jsdelivr.net/gh/$SLUG@$BRANCH/$f" >/dev/null \
    || echo "note: could not purge jsDelivr's cached $f (it expires by itself)"
  if [ "$BRANCH" = main ]; then
    curl -fsS -m 20 "https://purge.jsdelivr.net/gh/$SLUG/$f" >/dev/null || true
  fi
done
echo "done: https://cdn.jsdelivr.net/gh/$SLUG@$BRANCH/index.svg"
