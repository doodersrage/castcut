#!/usr/bin/env bash
# .deb smoke test (#108): install the desktop app's .deb in a clean ubuntu:24.04 container, start
# it under Xvfb, check its server (/api/health and /), its app-data folder and logs, keep a
# screenshot, then uninstall. The steps are scripts/deb-smoke-inside.sh.
#
#   bash scripts/deb-smoke.sh <Castcut_X.Y.Z_amd64.deb> [output folder]
#
# DEB_SMOKE_OLD_DEB: an older .deb that owned /usr/bin/node, to test the upgrade
# from it as well (#468). Without it that step is skipped.
# DEB_SMOKE_ALLOW_OLD_NODE=1: a package that itself owns /usr/bin/node is named, not failed.
#
# DEB_SMOKE_IMAGE picks the image (default ubuntu:24.04; CI uses the same official image from the
# public ECR mirror, because Docker Hub pulls failed on GitHub's runners on 2026-12-16).
# DEB_SMOKE_FALLBACK_IMAGE names a second registry's image to try if pulling DEB_SMOKE_IMAGE fails
# twice (#1004). DEB_SMOKE_PULL_DELAY is the pause in seconds before retrying a refused pull.
#
# The container keeps Docker's own network (apt needs it) and publishes no port: the app's
# 127.0.0.1:47832 is the container's loopback. Never run it with --network host — on the dev
# machine 47832 is the owner's own app.
set -euo pipefail

DEB="${1:?path to Castcut_*.deb}"
IMAGE="${DEB_SMOKE_IMAGE:-ubuntu:24.04}"
FALLBACK_IMAGE="${DEB_SMOKE_FALLBACK_IMAGE:-}"
PULL_DELAY="${DEB_SMOKE_PULL_DELAY:-15}"
OUT="${2:-$(mktemp -d -t castcut-deb-smoke-XXXXXX)}"
[ -f "$DEB" ] || { echo "No such file: $DEB" >&2; exit 1; }
OLD_DEB="${DEB_SMOKE_OLD_DEB:-}"
[ -z "$OLD_DEB" ] || [ -f "$OLD_DEB" ] || { echo "No such file: $OLD_DEB" >&2; exit 1; }
mkdir -p "$OUT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(mktemp -d -t castcut-deb-pkg-XXXXXX)"
OLD_DIR="$(mktemp -d -t castcut-deb-old-XXXXXX)"
NAME="castcut-deb-smoke-$$"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$PKG_DIR" "$OLD_DIR"
}
trap cleanup EXIT
cp "$DEB" "$PKG_DIR/"
[ -z "$OLD_DEB" ] || cp "$OLD_DEB" "$OLD_DIR/"
chmod 0777 "$OUT"

pull_with_retry() {
  local img="$1"
  local attempt
  for attempt in 1 2; do
    if docker pull "$img"; then
      return 0
    fi
    if [ "$attempt" -eq 1 ]; then
      echo "Pull of ${img} failed; waiting ${PULL_DELAY}s before trying again..." >&2
      sleep "$PULL_DELAY"
    fi
  done
  return 1
}

CHOSEN_IMAGE=""
CANDIDATES=("$IMAGE")
if [ -n "$FALLBACK_IMAGE" ] && [ "$FALLBACK_IMAGE" != "$IMAGE" ]; then
  CANDIDATES+=("$FALLBACK_IMAGE")
fi
for candidate in "${CANDIDATES[@]}"; do
  if pull_with_retry "$candidate"; then
    CHOSEN_IMAGE="$candidate"
    break
  fi
  echo "Could not pull ${candidate}." >&2
done
if [ -z "$CHOSEN_IMAGE" ]; then
  echo "Could not pull any smoke-test base image (${CANDIDATES[*]})." >&2
  exit 1
fi

echo "Smoke test: ${DEB##*/} in ${CHOSEN_IMAGE} (output ${OUT})"
docker run --name "$NAME" --rm \
  -e "DEB_SMOKE_ALLOW_OLD_NODE=${DEB_SMOKE_ALLOW_OLD_NODE:-}" \
  -v "${PKG_DIR}:/pkg:ro" \
  -v "${OLD_DIR}:/old:ro" \
  -v "${HERE}/deb-smoke-inside.sh:/smoke.sh:ro" \
  -v "${OUT}:/out" \
  "$CHOSEN_IMAGE" bash /smoke.sh
