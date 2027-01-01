import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { installedVoiceEngineDir, voiceEngineAbsentReason } from './voice-engine-install';

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-voice-install-'));
  process.env.PROMPT_DATA_DIR = dir;
  delete process.env.VOICE_ENGINE_URL;
  delete process.env.VOICE_ENGINE_DIR;
});
afterEach(() => {
  delete process.env.PROMPT_DATA_DIR;
  delete process.env.VOICE_ENGINE_URL;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('why the voice engine isn’t up', () => {
  it('not installed; an install that didn’t finish; installed or elsewhere: not running', () => {
    assert.equal(voiceEngineAbsentReason(), 'The voice engine is not installed.');
    const engine = installedVoiceEngineDir();
    fs.mkdirSync(engine, { recursive: true });
    fs.writeFileSync(path.join(engine, 'run.sh'), '');
    assert.match(voiceEngineAbsentReason(), /install didn’t finish/);
    fs.writeFileSync(path.join(engine, '.castcut-version'), '1');
    assert.equal(voiceEngineAbsentReason(), 'The voice engine is not running.');
    fs.rmSync(path.join(engine, '.castcut-version'));
    process.env.VOICE_ENGINE_URL = 'http://voice.test:8191';
    assert.equal(voiceEngineAbsentReason(), 'The voice engine is not running.');
  });
});

describe('install.sh run again', { skip: process.platform === 'win32' }, () => {
  /** install.sh with a uv that, as the real one since 2025, makes no environment over another. */
  const install = (python: 'none' | 'works' | 'broken') => {
    const engine = path.join(dir, 'engine');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(path.join(engine, '.venv', 'bin'), { recursive: true });
    fs.mkdirSync(bin);
    const root = path.join(process.cwd(), 'addons', 'voice');
    for (const file of ['install.sh', 'requirements.txt', 'VERSION']) {
      fs.copyFileSync(path.join(root, file), path.join(engine, file));
    }
    const script = (file: string, body: string) =>
      fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    if (python === 'none') fs.rmSync(path.join(engine, '.venv'), { recursive: true });
    else {
      script(path.join(engine, '.venv', 'bin', 'python'), `exit ${python === 'works' ? 0 : 1}`);
      fs.writeFileSync(path.join(engine, '.venv', 'mine'), '');
    }
    script(
      path.join(bin, 'uv'),
      'if [ "$1" = venv ]; then [ -e .venv ] && exit 2; mkdir -p .venv/bin; fi; exit 0'
    );
    const { status } = spawnSync('bash', [path.join(engine, 'install.sh')], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    return {
      status,
      finished: fs.existsSync(path.join(engine, '.castcut-version')),
      kept: fs.existsSync(path.join(engine, '.venv', 'mine')),
    };
  };

  for (const [python, kept] of [
    ['none', false],
    ['works', true],
    ['broken', false],
  ] as const) {
    it(`finishes; the environment there: ${python}`, () => {
      assert.deepEqual(install(python), { status: 0, finished: true, kept });
    });
  }
});
