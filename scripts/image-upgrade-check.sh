#!/usr/bin/env bash
# Image-to-image upgrade test (#108): the previous release's image is started on a fresh volume
# and seeded with a made-up project (scripts/upgrade-seed.mjs); upgrade-check counts it; that
# container is stopped and the new image is started on the same volume; upgrade-check counts
# again and the two are compared. It fails on a count that went down, a 5xx from a page or API
# route it opens, or an error line in either server's log.
#
#   bash scripts/image-upgrade-check.sh <previous image> <new image>
#   bash scripts/image-upgrade-check.sh ghcr.io/doodersrage/castcut:4.43.0 castcut:check
#
# Environment (all optional):
#   UPGRADE_CHECK_PORT  host port, published on 127.0.0.1 only (default 47991; never 47832, the
#                       owner's own app on the dev machine)
#   UPGRADE_CHECK_OUT   folder for the reports and server logs (default: a new temp folder)
#
# Made-up data only, its own named volume, removed at the end. ComfyUI and the LLM point at dead
# ports. Sign-in is on with throwaway values made here, as a real install's would be.
set -euo pipefail

OLD_IMAGE="${1:?previous image (e.g. ghcr.io/doodersrage/castcut:4.43.0)}"
NEW_IMAGE="${2:?new image (e.g. castcut:check)}"
PORT="${UPGRADE_CHECK_PORT:-47991}"
if [ "$PORT" = "47832" ]; then
  echo "image-upgrade-check: refused — port 47832 is the owner's own app on the dev machine; pick another." >&2
  exit 3
fi
OUT="${UPGRADE_CHECK_OUT:-$(mktemp -d -t castcut-upgrade-check-XXXXXX)}"
mkdir -p "$OUT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="castcut-upgrade-check-$$"
VOLUME="${NAME}-data"
URL="http://127.0.0.1:${PORT}"

export CASTCUT_USERNAME="upgrade-check-admin"
CASTCUT_PASSWORD="$(openssl rand -hex 16)"
export CASTCUT_PASSWORD
SESSION_SECRET="$(openssl rand -hex 32)"
COOKIES="${OUT}/cookies.txt"
FAILED=0

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm -f "$VOLUME" >/dev/null 2>&1 || true
  rm -f "$COOKIES"
}
trap cleanup EXIT

fail() {
  echo "::error::$*"
  FAILED=1
}

start() {
  local image="$1"
  docker run -d --name "$NAME" \
    -p "127.0.0.1:${PORT}:47832" \
    -v "${VOLUME}:/data" \
    -e PROMPT_BIND_HOST=127.0.0.1 \
    -e PROMPT_AUTH_ENABLED=true \
    -e PROMPT_ADMIN_USERNAME="$CASTCUT_USERNAME" \
    -e PROMPT_ADMIN_PASSWORD="$CASTCUT_PASSWORD" \
    -e PROMPT_SESSION_SECRET="$SESSION_SECRET" \
    -e COMFYUI_API_URL=http://127.0.0.1:2 \
    -e COMFYUI_ALLOW_CLIENT_URL=false \
    -e LLM_API_BASE_URL=http://127.0.0.1:1/v1 \
    "$image" >/dev/null
  for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null "${URL}/api/health" 2>/dev/null; then
      echo "Started ${image}."
      return 0
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
      break
    fi
    sleep 2
  done
  docker logs "$NAME" 2>&1 | tail -n 50
  echo "::error::${image} did not answer /api/health."
  exit 1
}

stop() {
  local log="$1"
  docker stop -t 30 "$NAME" >/dev/null
  docker logs "$NAME" >"$log" 2>&1
  docker rm "$NAME" >/dev/null
}

schema_version() {
  docker exec "$NAME" node --no-warnings -e "
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync('/data/studio.sqlite', { readOnly: true });
    console.log(db.prepare('PRAGMA user_version').get().user_version);
  " 2>/dev/null || echo unknown
}

# Every page and data route a person opens first, signed in: any 5xx fails the test.
probe() {
  local label="$1"
  rm -f "$COOKIES"
  local login
  login="$(curl -sS -o /dev/null -w '%{http_code}' -c "$COOKIES" -H 'Content-Type: application/json' \
    --data "$(node -e 'console.log(JSON.stringify({username: process.env.CASTCUT_USERNAME, password: process.env.CASTCUT_PASSWORD}))')" \
    "${URL}/api/auth/login")"
  [ "$login" = "200" ] || fail "${label}: sign-in answered ${login}"
  local path code
  for path in / /gallery /scene /script /cut /day /settings /queue \
    /api/health /api/version /api/scene-scripts /api/auth/session; do
    code="$(curl -sS -o /dev/null -w '%{http_code}' -b "$COOKIES" "${URL}${path}" || echo 000)"
    echo "  ${label} ${path} ${code}"
    if [ "$code" -ge 500 ] || [ "$code" = "000" ]; then
      fail "${label}: ${path} answered ${code}"
    fi
  done
}

# Server log lines that mean something broke (Next prints ⨯ before a route's error).
log_errors() {
  local label="$1" log="$2"
  local found
  found="$(grep -nE '⨯|Unhandled|uncaughtException|unhandledRejection|SqliteError|TypeError|ReferenceError|SyntaxError|RangeError|FATAL| 5[0-9]{2} ' "$log" || true)"
  if [ -n "$found" ]; then
    echo "$found" | head -n 40
    fail "${label}: the server log has error lines (above)."
  fi
}

echo "Upgrade: ${OLD_IMAGE} → ${NEW_IMAGE} (volume ${VOLUME}, port ${PORT}, out ${OUT})"
docker volume create "$VOLUME" >/dev/null

start "$OLD_IMAGE"
echo "Schema before seeding: $(schema_version)"
node "${HERE}/upgrade-seed.mjs" --url "$URL"
node "${HERE}/upgrade-check.mjs" --url "$URL" --out "${OUT}/before.json"
probe before
BEFORE_SCHEMA="$(schema_version)"
stop "${OUT}/server-before.log"
log_errors before "${OUT}/server-before.log"

start "$NEW_IMAGE"
node "${HERE}/upgrade-check.mjs" --url "$URL" --out "${OUT}/after.json"
probe after
AFTER_SCHEMA="$(schema_version)"
stop "${OUT}/server-after.log"
log_errors after "${OUT}/server-after.log"

echo "Schema (user_version): ${BEFORE_SCHEMA} → ${AFTER_SCHEMA}"
if [ "$BEFORE_SCHEMA" != "unknown" ] && [ "$AFTER_SCHEMA" != "unknown" ] &&
  [ "$AFTER_SCHEMA" -lt "$BEFORE_SCHEMA" ]; then
  fail "the schema went down: ${BEFORE_SCHEMA} → ${AFTER_SCHEMA}"
fi
node "${HERE}/upgrade-check.mjs" --compare "${OUT}/before.json" "${OUT}/after.json" ||
  fail "a count went down (above)."

if [ "$FAILED" -ne 0 ]; then
  echo "Upgrade check FAILED. Reports and logs: ${OUT}"
  exit 1
fi
echo "Upgrade check passed. Reports and logs: ${OUT}"
