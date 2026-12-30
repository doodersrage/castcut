import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { nodeDistForTarget, sidecarBinaryName } from './targets.mjs';

describe('desktop node sidecar targets', () => {
  it('maps common rust triples to official Node distros', () => {
    assert.equal(nodeDistForTarget('x86_64-unknown-linux-gnu').platform, 'linux');
    assert.equal(nodeDistForTarget('aarch64-apple-darwin').arch, 'arm64');
    assert.equal(sidecarBinaryName('x86_64-pc-windows-msvc'), 'node-x86_64-pc-windows-msvc.exe');
    assert.equal(sidecarBinaryName('aarch64-apple-darwin'), 'node-aarch64-apple-darwin');
  });

  // The .deb installs a sidecar in /usr/bin under its own name: "node" there is the system's (#468).
  it('is never called node on Linux, in the package, the build and the app', () => {
    const read = file => readFileSync(new URL(`../src-tauri/${file}`, import.meta.url), 'utf8');
    assert.deepEqual(JSON.parse(read('tauri.linux.conf.json')).bundle?.externalBin, [
      'binaries/castcut-node',
    ]);
    for (const target of ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu']) {
      assert.equal(sidecarBinaryName(target), `castcut-node-${target}`);
    }
    assert.match(
      read('src/lib.rs'),
      /#\[cfg\(target_os = "linux"\)\]\nconst SIDECAR_NODE_NAMES: \[&str; 1\] = \["castcut-node"\];/
    );
  });
});
