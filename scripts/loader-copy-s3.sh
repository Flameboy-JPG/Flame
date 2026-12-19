#!/usr/bin/env bash
# Puts a thin loader copy (BUILD.md, "Loader") into S3 buckets that already
# exist: the bootstrap page as index.svg and index.html, and the loader worker
# beside them. The copy then follows the mirror by itself, so a bucket is
# uploaded to once, not once per build.
#
#   bash scripts/loader-copy-s3.sh [--profile NAME] [--dry-run] bucket [bucket ...]
#   bash scripts/loader-copy-s3.sh --profile personal --list buckets.json:personal
#
# --list FILE:KEY reads the bucket names from a JSON file ({ "KEY": [names] }).
# LOADER_REPO / LOADER_WORKER pick another mirror (default: Fern's).
#
# Nothing in a bucket is deleted or listed. A bucket that held an older site
# keeps its files: a returning visitor's browser may still ask for them.
set -euo pipefail

REPO="${LOADER_REPO:-frnlol/frn}"
# The worker has to keep this exact name: copies register it by name.
WORKER="${LOADER_WORKER:-v7m.js}"
PROFILE=""
DRY=""
BUCKETS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --list)
      file="${2%%:*}"; key="${2##*:}"
      while IFS= read -r name; do BUCKETS+=("$name"); done < <(
        python3 -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1]))[sys.argv[2]]))' "$file" "$key"
      )
      shift 2 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 1 ;;
    *) BUCKETS+=("$1"); shift ;;
  esac
done
[ ${#BUCKETS[@]} -gt 0 ] || { echo "no buckets given" >&2; exit 1; }

AWS=(aws)
[ -z "$PROFILE" ] || AWS+=(--profile "$PROFILE")
if [ -z "$DRY" ]; then
  "${AWS[@]}" sts get-caller-identity >/dev/null 2>&1 \
    || { echo "not signed in to AWS${PROFILE:+ (profile $PROFILE)}: run aws login${PROFILE:+ --profile $PROFILE} first" >&2; exit 1; }
fi

# By commit, not by branch: a branch address can serve the publish before last.
SHA="$(git ls-remote "https://github.com/$REPO.git" main | cut -f1)"
[ -n "$SHA" ] || { echo "could not read $REPO" >&2; exit 1; }
DIR="$(mktemp -d)"
trap 'rm -rf "$DIR"' EXIT
for f in index.svg index.html "$WORKER" version.json; do
  curl -fsSL "https://raw.githubusercontent.com/$REPO/$SHA/$f" -o "$DIR/$f"
done
# Stored gzipped, like everything else these buckets serve: S3 does not
# compress, and every browser that can run the app takes gzip.
for f in index.svg index.html "$WORKER"; do gzip -9 -n -c "$DIR/$f" > "$DIR/$f.gz"; done
echo "copy of $REPO at ${SHA:0:12}, build $(cat "$DIR/version.json"), for ${#BUCKETS[@]} bucket(s)"

put() { # bucket region file content-type
  [ -z "$DRY" ] || { echo "  would upload $3 ($(wc -c < "$DIR/$3.gz" | tr -d ' ') B gzipped) as $4"; return; }
  # no-cache: the pages and the worker are the two things a copy has to be
  # able to replace; everything else it loads is named by its hash.
  "${AWS[@]}" s3 cp "$DIR/$3.gz" "s3://$1/$3" --region "$2" --acl public-read \
    --content-type "$4" --content-encoding gzip --cache-control "no-cache" --only-show-errors
}

failed=()
for bucket in "${BUCKETS[@]}"; do
  if [ -n "$DRY" ]; then region="us-east-1"; else
    region="$("${AWS[@]}" s3api get-bucket-location --bucket "$bucket" --query LocationConstraint --output text 2>/dev/null)" \
      || { echo "$bucket: cannot be read with this sign-in, skipped"; failed+=("$bucket"); continue; }
    # us-east-1 is reported as no constraint at all.
    case "$region" in None|null|"") region="us-east-1" ;; esac
  fi
  echo "$bucket ($region)"
  # The worker first and index.html last: a visitor who gets the new page
  # must find the worker it registers.
  if put "$bucket" "$region" "$WORKER" text/javascript \
    && put "$bucket" "$region" index.svg image/svg+xml \
    && put "$bucket" "$region" index.html text/html; then
    [ -n "$DRY" ] || for f in "$WORKER" index.svg index.html; do
      echo "  $f: $(curl -s -o /dev/null -m 15 -w '%{http_code} %{content_type}' "https://s3.$region.amazonaws.com/$bucket/$f")"
    done
  else
    echo "  upload refused"; failed+=("$bucket")
  fi
done

[ ${#failed[@]} -eq 0 ] || { echo "failed: ${failed[*]}"; exit 1; }
