#!/usr/bin/env bash
# The .deb smoke test's steps inside a clean ubuntu:24.04 container (#108). Started by
# scripts/deb-smoke.sh, which mounts the package at /pkg and an output folder at /out. Not meant
# to run on a desktop machine: it installs packages and adds a user.
#
# 1. apt-get install the .deb on a bare image, so a dependency the package forgot fails.
# 2. Every library the app and its bundled Node need resolves (ldd), before anything else is
#    installed; the picture check's onnxruntime-node (the hashed copy the server requires) loads.
# 3. Xvfb, then the app as a plain user with an empty HOME; wait for 127.0.0.1:47832 (the
#    container's own loopback); /api/health and / must answer 200.
# 4. The app-data folder, desktop.log and server.log exist, with no fatal lines.
# 5. A screenshot of the screen, then quit, apt-get remove, and check the files are gone.
# 6. A /usr/bin/node that is not Castcut's is the same file after the install and after the remove
#    (#468), with a hand-placed one and with Ubuntu's nodejs package.
# 7. With an older .deb at /old (one that owned /usr/bin/node): the upgrade to this one.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

OUT=/out
PORT=47832
FAILED=0
fail() {
  echo "FAIL: $*" | tee -a "$OUT/result.txt"
  FAILED=1
}
step() { echo "== $*"; }

shopt -s nullglob
debs=(/pkg/*.deb)
[ ${#debs[@]} -eq 1 ] || {
  echo "Expected one .deb in /pkg, found ${#debs[@]}."
  exit 1
}
DEB="${debs[0]}"
: >"$OUT/result.txt"

# A Node someone put there by hand: no package owns it, so dpkg would replace it without a word.
SYSTEM_NODE=/usr/bin/node
printf '#!/bin/sh\necho not-castcuts-node\n' >"$SYSTEM_NODE"
chmod 0755 "$SYSTEM_NODE"
node_sum() { sha256sum "$SYSTEM_NODE" 2>/dev/null | cut -d' ' -f1; }
owns_system_node() { dpkg -L castcut 2>/dev/null | grep -qx "$SYSTEM_NODE"; }
MARKER_SUM="$(node_sum)"
# A released package from before #468: named, not failed, when DEB_SMOKE_ALLOW_OLD_NODE=1.
OLD_NODE=0

step "Install ${DEB##*/} on a bare ubuntu:24.04"
apt-get update -qq
cp "$DEB" /tmp/castcut.deb
if ! apt-get install -y -qq --no-install-recommends /tmp/castcut.deb >"$OUT/apt-install.log" 2>&1; then
  tail -n 40 "$OUT/apt-install.log"
  echo "FAIL: apt-get install of the .deb failed" >>"$OUT/result.txt"
  exit 1
fi
dpkg -s castcut | grep -E '^(Package|Version|Depends):' | tee "$OUT/package.txt"
BIN="$(dpkg -L castcut | grep -E '^/usr/bin/[^/]+$' | grep -vE '/(castcut-)?node$' | head -n 1)"
if [ -z "$BIN" ] || [ ! -x "$BIN" ]; then
  echo "FAIL: no app binary in /usr/bin" >>"$OUT/result.txt"
  exit 1
fi
echo "App binary: $BIN"
NODE="$(dpkg -L castcut | grep -E '/castcut-node$' | head -n 1 || true)"
if owns_system_node; then
  NODE="${NODE:-$SYSTEM_NODE}"
  if [ "${DEB_SMOKE_ALLOW_OLD_NODE:-}" = 1 ]; then
    OLD_NODE=1
    echo "KNOWN: this package owns $SYSTEM_NODE (#468); its checks are skipped" | tee -a "$OUT/result.txt"
  else
    fail "the package owns $SYSTEM_NODE (#468)"
  fi
fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "FAIL: no bundled Node in the package" >>"$OUT/result.txt"
  exit 1
fi
echo "Bundled Node: $NODE"
[ "$OLD_NODE" = 1 ] || [ "$(node_sum)" = "$MARKER_SUM" ] || fail "$SYSTEM_NODE was replaced by the install"

step "Libraries resolve (before anything else is installed)"
for file in "$BIN" "$NODE"; do
  missing="$(ldd "$file" | grep 'not found' || true)"
  [ -z "$missing" ] || fail "$file: missing libraries: $missing"
done

# v4.64.0: the server loads onnxruntime-node from Turbopack's hashed copy, which shipped without
# libonnxruntime.so.1 beside its binding, so the picture check ran on the WebAssembly fallback.
step "The picture check's onnxruntime-node loads (the copy the server requires)"
SERVER_DIR="$(dpkg -L castcut | grep -E '/resources/server$' | head -n 1)"
ORT_NAME="$(grep -rhoE 'onnxruntime-node-[0-9a-f]{16}' "$SERVER_DIR/.next/server/chunks" 2>/dev/null | head -n 1 || true)"
if [ -z "$SERVER_DIR" ] || [ -z "$ORT_NAME" ]; then
  fail "no server chunk names an onnxruntime-node copy (server: ${SERVER_DIR:-none})"
else
  ORT_DIR="$SERVER_DIR/.next/node_modules/$ORT_NAME"
  echo "  $ORT_DIR"
  for binding in "$ORT_DIR"/bin/napi-v6/linux/x64/onnxruntime_binding.node; do
    missing="$(ldd "$binding" | grep 'not found' || true)"
    [ -z "$missing" ] || fail "$binding: missing libraries: $missing"
  done
  if ! "$NODE" -e "const o = require(process.argv[1]); if (typeof o.InferenceSession !== 'function') throw new Error('no InferenceSession')" \
    "$ORT_DIR" >"$OUT/onnxruntime-node.log" 2>&1; then
    head -n 5 "$OUT/onnxruntime-node.log"
    fail "onnxruntime-node ($ORT_NAME) does not load: the picture check would fall back to WebAssembly"
  fi
fi

step "Display and probe tools"
apt-get install -y -qq --no-install-recommends xvfb xauth curl x11-apps netpbm \
  >"$OUT/apt-tools.log" 2>&1

# A plain user with an empty HOME, as on a fresh desktop.
SMOKE_HOME=/home/castcut-smoke
useradd -M -d "$SMOKE_HOME" -s /bin/bash castcut-smoke
mkdir -p "$SMOKE_HOME" && chown castcut-smoke: "$SMOKE_HOME"
DATA_DIR="$SMOKE_HOME/.local/share/app.promptstudio.desktop"

step "Start the app under Xvfb"
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >"$OUT/xvfb.log" 2>&1 &
XVFB=$!
sleep 2
# WebKitGTK's own sandbox (bubblewrap) can't make namespaces inside an unprivileged container;
# this is the test container's limit, not the app's. Software GL: there is no GPU here.
su castcut-smoke -s /bin/bash -c "cd ~ && DISPLAY=:99 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 \
  LIBGL_ALWAYS_SOFTWARE=1 exec '$BIN'" >"$OUT/app-stdout.log" 2>&1 &
APP=$!

up=0
for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/api/health" 2>/dev/null; then
    up=1
    break
  fi
  kill -0 "$APP" 2>/dev/null || break
  sleep 2
done
if [ "$up" -ne 1 ]; then
  head -n 20 "$OUT/app-stdout.log" || true
  fail "the app's server did not answer /api/health on 127.0.0.1:${PORT}"
else
  for path in /api/health /; do
    code="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}${path}" || echo 000)"
    echo "  ${path} ${code}" | tee -a "$OUT/result.txt"
    [ "$code" = "200" ] || fail "${path} answered ${code}"
  done
  curl -sS "http://127.0.0.1:${PORT}/api/version" >"$OUT/version.json" || true
fi

# Let the window load the app's first page before the screenshot.
sleep 15
if ! DISPLAY=:99 xwd -root -silent 2>/dev/null | xwdtopnm 2>/dev/null | pnmtopng >"$OUT/window.png" 2>/dev/null; then
  echo "(no screenshot)"
fi

step "App-data folder and logs"
for file in "$DATA_DIR" "$DATA_DIR/desktop.log" "$DATA_DIR/server.log"; do
  [ -e "$file" ] || fail "missing: $file"
done
cp "$DATA_DIR/desktop.log" "$OUT/desktop.log" 2>/dev/null || true
cp "$DATA_DIR/server.log" "$OUT/server.log" 2>/dev/null || true
grep -q 'Server ready on' "$OUT/desktop.log" 2>/dev/null || fail "desktop.log has no 'Server ready on' line"
grep -qF "Starting $NODE with" "$OUT/desktop.log" 2>/dev/null || fail "the app did not start its own Node ($NODE)"
# desktop.log's own failure lines (lib.rs), and the server's errors (Next prints ⨯ before one).
fatal="$(grep -hnE 'Could not|did not open port|missing next to|panicked|FATAL|Unhandled|uncaughtException|⨯|Error:' \
  "$OUT/desktop.log" "$OUT/server.log" "$OUT/app-stdout.log" 2>/dev/null || true)"
if [ -n "$fatal" ]; then
  echo "$fatal" | head -n 40
  fail "fatal lines in the app's logs (above)"
fi

step "Quit and uninstall"
kill "$APP" 2>/dev/null || true
pkill -u castcut-smoke 2>/dev/null || true
sleep 3
kill "$XVFB" 2>/dev/null || true
apt-get remove -y -qq castcut >"$OUT/apt-remove.log" 2>&1 || fail "apt-get remove castcut failed"
if dpkg -s castcut 2>/dev/null | grep -q 'Status: install ok installed'; then
  fail "castcut is still installed after remove"
fi
[ ! -e "$BIN" ] || fail "$BIN is still there after remove"
[ ! -e /usr/lib/Castcut ] || fail "/usr/lib/Castcut is still there after remove"
[ ! -e "$NODE" ] || [ "$NODE" = "$SYSTEM_NODE" ] || fail "$NODE is still there after remove"
[ "$OLD_NODE" = 1 ] || [ "$(node_sum)" = "$MARKER_SUM" ] || fail "$SYSTEM_NODE is not the same file after remove"
rm -f "$SYSTEM_NODE"

if [ "$OLD_NODE" = 0 ]; then
  install_deb() { apt-get install -y -qq --no-install-recommends --allow-downgrades "$1" >>"$OUT/apt-node.log" 2>&1; }
  remove_pkg() { apt-get purge -y -qq "$1" >>"$OUT/apt-node.log" 2>&1; }

  step "A machine with Ubuntu's own nodejs"
  install_deb nodejs || fail "apt-get install nodejs failed"
  own_sum="$(node_sum)"
  if install_deb /tmp/castcut.deb; then
    dpkg -S "$SYSTEM_NODE" | grep -q '^nodejs:' || fail "$SYSTEM_NODE is no longer the nodejs package's"
    [ "$(node_sum)" = "$own_sum" ] || fail "the nodejs package's $SYSTEM_NODE changed on install"
    remove_pkg castcut || fail "remove beside nodejs failed"
    [ "$(node_sum)" = "$own_sum" ] || fail "the nodejs package's $SYSTEM_NODE changed on remove"
  else
    tail -n 5 "$OUT/apt-node.log"
    fail "castcut does not install beside the nodejs package"
    dpkg --purge --force-all castcut >/dev/null 2>&1 || true
  fi
  remove_pkg nodejs || true

  old_debs=(/old/*.deb)
  NEW_VERSION="$(dpkg-deb -f "$DEB" Version)"
  if [ ${#old_debs[@]} -ne 1 ]; then
    echo "(no older .deb given: the upgrade is not tested)"
  elif ! dpkg --compare-versions "$(dpkg-deb -f "${old_debs[0]}" Version)" lt "$NEW_VERSION"; then
    echo "(${old_debs[0]##*/} is not older than this one: the upgrade is not tested)"
  else
    cp "${old_debs[0]}" /tmp/castcut-old.deb
    step "Upgrade from ${old_debs[0]##*/}"
    install_deb /tmp/castcut-old.deb || fail "the older .deb does not install"
    owns_system_node || fail "the older .deb should be one that owned $SYSTEM_NODE"
    install_deb /tmp/castcut.deb || fail "the upgrade failed"
    [ "$(dpkg-query -W -f '${Version}' castcut)" = "$NEW_VERSION" ] || fail "the upgrade left the older version"
    "$NODE" --version >/dev/null || fail "$NODE does not run after the upgrade"
    [ ! -e "$SYSTEM_NODE" ] || fail "Castcut's old $SYSTEM_NODE is still there after the upgrade"
    # The older one blocked this package; now it installs, and stays when Castcut goes.
    install_deb nodejs || fail "nodejs does not install after the upgrade"
    own_sum="$(node_sum)"
    remove_pkg castcut || fail "remove after the upgrade failed"
    [ -n "$own_sum" ] && [ "$(node_sum)" = "$own_sum" ] || fail "the nodejs package's $SYSTEM_NODE changed when Castcut was removed"
  fi
fi

if [ "$FAILED" -ne 0 ]; then
  echo "== .deb smoke test FAILED"
  exit 1
fi
echo "PASS" >>"$OUT/result.txt"
echo "== .deb smoke test passed"
