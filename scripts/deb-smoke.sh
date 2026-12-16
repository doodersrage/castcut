#!/usr/bin/env bash
# .deb smoke test (#108): install the desktop app's .deb in a clean ubuntu:24.04 container, start
# it under Xvfb, check its server (/api/health and /), its app-data folder and logs, keep a
# screenshot, then uninstall. The steps are scripts/deb-smoke-inside.sh.
#
#   bash scripts/deb-smoke.sh <Castcut_X.Y.Z_amd64.deb> [output folder]
#
# DEB_SMOKE_IMAGE picks the image (default ubuntu:24.04; CI uses the same official image from the
# public ECR mirror, because Docker Hub pulls failed on GitHub's runners on 2026-12-16).
#
# The container keeps Docker's own network (apt needs it) and publishes no port: the app's
# 127.0.0.1:47832 is the container's loopback. Never run it with --network host — on the dev
# machine 47832 is the owner's own app.
set -euo pipefail

DEB="${1:?path to Castcut_*.deb}"
IMAGE="${DEB_SMOKE_IMAGE:-ubuntu:24.04}"
OUT="${2:-$(mktemp -d -t castcut-deb-smoke-XXXXXX)}"
[ -f "$DEB" ] || { echo "No such file: $DEB" >&2; exit 1; }
mkdir -p "$OUT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(mktemp -d -t castcut-deb-pkg-XXXXXX)"
NAME="castcut-deb-smoke-$$"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$PKG_DIR"
}
trap cleanup EXIT
cp "$DEB" "$PKG_DIR/"
chmod 0777 "$OUT"

echo "Smoke test: ${DEB##*/} in ${IMAGE} (output ${OUT})"
docker run --name "$NAME" --rm \
  -v "${PKG_DIR}:/pkg:ro" \
  -v "${HERE}/deb-smoke-inside.sh:/smoke.sh:ro" \
  -v "${OUT}:/out" \
  "$IMAGE" bash /smoke.sh
