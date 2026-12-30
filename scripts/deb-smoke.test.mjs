import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';

const SCRIPT = resolve('scripts/deb-smoke.sh');

function runWithFakeDocker({ behavior, primary, fallback }) {
  const dir = mkdtempSync(join(tmpdir(), 'castcut-deb-smoke-test-'));
  const bin = join(dir, 'bin');
  const log = join(dir, 'docker.log');
  const state = join(dir, 'pull-count');
  const deb = join(dir, 'Castcut_1.0.0_amd64.deb');
  const out = join(dir, 'out');
  writeFileSync(deb, 'fake-deb');
  writeFileSync(state, '0');
  writeFileSync(log, '');
  spawnSync('mkdir', ['-p', bin, out]);

  const fakeDocker = `#!/usr/bin/env bash
echo "$*" >> "${log}"
cmd="\${1:-}"
img="\${2:-}"
if [ "$cmd" = "pull" ]; then
  n=$(cat "${state}")
  n=$((n + 1))
  echo "$n" > "${state}"
  case "${behavior}" in
    ok)
      exit 0
      ;;
    retry-ok)
      if [ "$n" -eq 1 ]; then
        echo "error from registry: Data limit exceeded" >&2
        exit 125
      fi
      exit 0
      ;;
    fallback-ok)
      if [ "$img" = "${primary}" ]; then
        echo "error from registry: Data limit exceeded" >&2
        exit 125
      fi
      exit 0
      ;;
    run-fails)
      exit 0
      ;;
  esac
fi
if [ "$cmd" = "run" ]; then
  if [ "${behavior}" = "run-fails" ]; then
    exit 42
  fi
  exit 0
fi
exit 0
`;
  const dockerPath = join(bin, 'docker');
  writeFileSync(dockerPath, fakeDocker);
  chmodSync(dockerPath, 0o755);

  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    DEB_SMOKE_IMAGE: primary,
    DEB_SMOKE_PULL_DELAY: '0',
  };
  if (fallback !== undefined) env.DEB_SMOKE_FALLBACK_IMAGE = fallback;
  else delete env.DEB_SMOKE_FALLBACK_IMAGE;

  const result = spawnSync('bash', [SCRIPT, deb, out], { env, encoding: 'utf8' });
  const calls = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean);
  rmSync(dir, { recursive: true, force: true });
  return { result, calls };
}

describe('scripts/deb-smoke.sh image pull retry and fallback (#1004)', () => {
  const PRIMARY = 'public.ecr.aws/docker/library/ubuntu:24.04';
  const FALLBACK = 'ubuntu:24.04';

  it('retries the primary image after a refused pull', () => {
    const { result, calls } = runWithFakeDocker({
      behavior: 'retry-ok',
      primary: PRIMARY,
      fallback: FALLBACK,
    });
    assert.equal(result.status, 0, result.stderr);
    const pulls = calls.filter(c => c.startsWith('pull '));
    const runs = calls.filter(c => c.startsWith('run '));
    assert.deepEqual(pulls, [`pull ${PRIMARY}`, `pull ${PRIMARY}`]);
    assert.equal(runs.length, 1);
    assert.match(runs[0], new RegExp(PRIMARY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });

  it('falls back to the second registry when the primary image keeps failing', () => {
    const { result, calls } = runWithFakeDocker({
      behavior: 'fallback-ok',
      primary: PRIMARY,
      fallback: FALLBACK,
    });
    assert.equal(result.status, 0, result.stderr);
    const pulls = calls.filter(c => c.startsWith('pull '));
    const runs = calls.filter(c => c.startsWith('run '));
    assert.deepEqual(pulls, [`pull ${PRIMARY}`, `pull ${PRIMARY}`, `pull ${FALLBACK}`]);
    assert.equal(runs.length, 1);
    assert.match(runs[0], new RegExp(` ${FALLBACK} bash /smoke\\.sh$`));
  });

  it('fails at once when the smoke test itself fails (does not retry docker run)', () => {
    const { result, calls } = runWithFakeDocker({
      behavior: 'run-fails',
      primary: PRIMARY,
      fallback: FALLBACK,
    });
    assert.equal(result.status, 42);
    const pulls = calls.filter(c => c.startsWith('pull '));
    const runs = calls.filter(c => c.startsWith('run '));
    assert.deepEqual(pulls, [`pull ${PRIMARY}`]);
    assert.equal(runs.length, 1);
  });
});
