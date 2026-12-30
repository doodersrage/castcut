import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';

const SCRIPT = resolve('scripts/report-port-holder.sh');

describe('scripts/report-port-holder.sh (#988)', () => {
  it('prints ss output for the given port and reserved-ports sysctl', () => {
    const dir = mkdtempSync(join(tmpdir(), 'castcut-port-holder-'));
    const bin = join(dir, 'bin');
    spawnSync('mkdir', ['-p', bin]);
    const fakeSs = join(bin, 'ss');
    writeFileSync(
      fakeSs,
      `#!/usr/bin/env bash
echo "FAKE_SS $*"
echo "LISTEN 0 511 *:47832 *:* users:((\\"node\\",pid=1234,fd=20))"
`
    );
    chmodSync(fakeSs, 0o755);
    const fakeSysctl = join(bin, 'sysctl');
    writeFileSync(
      fakeSysctl,
      `#!/usr/bin/env bash
echo "net.ipv4.ip_local_reserved_ports = 47832"
`
    );
    chmodSync(fakeSysctl, 0o755);

    const res = spawnSync('bash', [SCRIPT, '47832'], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
    });
    rmSync(dir, { recursive: true, force: true });

    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /FAKE_SS -tanp \( sport = :47832 or dport = :47832 \)/);
    assert.match(res.stdout, /users:\(\("node",pid=1234,fd=20\)\)/);
    assert.match(res.stdout, /net\.ipv4\.ip_local_reserved_ports = 47832/);
  });

  it('exits 0 gracefully when ss is missing', () => {
    const res = spawnSync('/bin/bash', [SCRIPT, '47832'], {
      env: { PATH: '/nonexistent' },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /ss not available/);
  });
});
