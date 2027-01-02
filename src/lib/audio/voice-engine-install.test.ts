import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  installedVoiceEngineDir,
  resolveVoiceEngineDir,
  startVoiceEngineInstall,
  voiceEngineAbsentReason,
  voiceEngineAvailability,
} from './voice-engine-install';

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

describe(
  'failed reinstall keeps the working engine only when proven (#1113)',
  { skip: process.platform === 'win32' },
  () => {
    const realCwd = process.cwd();
    const realPath = process.env.PATH;

    const waitForDone = async () => {
      for (let i = 0; i < 150; i += 1) {
        const state = voiceEngineAvailability();
        if (state.job.phase === 'done' || state.job.phase === 'failed') return state;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return voiceEngineAvailability();
    };

    const seedInstalled = (engine: string, probeExit = 0, withVenv = true) => {
      fs.mkdirSync(engine, { recursive: true });
      if (withVenv) {
        fs.mkdirSync(path.join(engine, '.venv', 'bin'), { recursive: true });
        fs.writeFileSync(
          path.join(engine, '.venv', 'bin', 'python'),
          `#!/bin/sh\nexit ${probeExit}\n`,
          { mode: 0o755 }
        );
      }
      for (const file of ['server.py', 'install.sh', 'run.sh', 'requirements.txt', 'VERSION']) {
        fs.writeFileSync(path.join(engine, file), `old-${file}\n`, { mode: 0o755 });
      }
      fs.writeFileSync(path.join(engine, '.castcut-version'), '1.0\n');
    };

    const makeFakeSource = (root: string, includeAll: boolean) => {
      const src = path.join(root, 'addons', 'voice');
      fs.mkdirSync(src, { recursive: true });
      const files = includeAll
        ? ['server.py', 'install.sh', 'run.sh', 'requirements.txt', 'VERSION']
        : ['server.py'];
      for (const file of files) {
        fs.writeFileSync(path.join(src, file), `new-${file}\n`, { mode: 0o755 });
      }
    };

    const makeFakeBin = (root: string, bashBody: string) => {
      const bin = path.join(root, 'bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'python3'), '#!/bin/sh\necho True\n', { mode: 0o755 });
      fs.writeFileSync(path.join(bin, 'bash'), `#!/bin/sh\n${bashBody}\n`, { mode: 0o755 });
      return bin;
    };

    afterEach(() => {
      process.chdir(realCwd);
      process.env.PATH = realPath;
    });

    it('a run during the install sees no engine and .castcut-version.previous exists', async () => {
      const engine = installedVoiceEngineDir();
      seedInstalled(engine, 0);
      makeFakeSource(dir, true);
      const bin = makeFakeBin(
        dir,
        'if [ -e .castcut-version ]; then echo LIVE_MARKER_PRESENT >&2; exit 9; fi\n' +
          'if [ ! -e .castcut-version.previous ]; then echo PREVIOUS_MISSING >&2; exit 8; fi\n' +
          'echo 2.0 > .castcut-version\nexit 0'
      );
      process.chdir(dir);
      process.env.PATH = `${bin}:${realPath}`;

      startVoiceEngineInstall();
      const state = await waitForDone();

      assert.equal(state.job.phase, 'done');
      assert.equal(resolveVoiceEngineDir(), engine);
      assert.equal(state.version, '2.0');
      assert.equal(fs.existsSync(path.join(engine, '.castcut-version.previous')), false);
    });

    it('install.sh fails and probe passes: restores old files, marker, and says still in use', async () => {
      const engine = installedVoiceEngineDir();
      seedInstalled(engine, 0);
      makeFakeSource(dir, true);
      const bin = makeFakeBin(dir, 'echo offline >&2; exit 1');
      process.chdir(dir);
      process.env.PATH = `${bin}:${realPath}`;

      startVoiceEngineInstall();
      const state = await waitForDone();

      assert.equal(state.job.phase, 'failed');
      assert.equal(resolveVoiceEngineDir(), engine);
      assert.equal(state.installed, true);
      assert.equal(state.version, '1.0');
      assert.equal(fs.existsSync(path.join(engine, '.castcut-version.previous')), false);
      assert.equal(fs.readFileSync(path.join(engine, 'server.py'), 'utf8'), 'old-server.py\n');
      assert.match(state.job.error ?? '', /previous version \(1\.0\) is still in use/i);
    });

    it('packages half replaced (probe fails): no marker, asks to install again', async () => {
      const engine = installedVoiceEngineDir();
      seedInstalled(engine, 1);
      makeFakeSource(dir, true);
      const bin = makeFakeBin(dir, 'exit 1');
      process.chdir(dir);
      process.env.PATH = `${bin}:${realPath}`;

      startVoiceEngineInstall();
      const state = await waitForDone();

      assert.equal(state.job.phase, 'failed');
      assert.equal(resolveVoiceEngineDir(), null);
      assert.equal(state.installed, false);
      assert.equal(fs.existsSync(path.join(engine, '.castcut-version')), false);
      assert.equal(fs.existsSync(path.join(engine, '.castcut-version.previous')), true);
      assert.match(state.job.error ?? '', /could not be verified and needs installing again/i);
    });

    it('Castcut closed in the middle: .castcut-version.previous does not auto-enable', () => {
      const engine = installedVoiceEngineDir();
      fs.mkdirSync(engine, { recursive: true });
      fs.writeFileSync(path.join(engine, 'run.sh'), '', { mode: 0o755 });
      fs.writeFileSync(path.join(engine, '.castcut-version.previous'), '1.0\n');

      const state = voiceEngineAvailability();
      assert.equal(state.installed, false);
      assert.equal(resolveVoiceEngineDir(), null);
      assert.equal(state.interruptedVersion, '1.0');
    });

    it('a file that cannot be written back: no marker and error names the file', async () => {
      const engine = installedVoiceEngineDir();
      seedInstalled(engine, 0);
      makeFakeSource(dir, true);
      const bin = makeFakeBin(
        dir,
        'rm -f server.py; mkdir server.py; exit 1'
      );
      process.chdir(dir);
      process.env.PATH = `${bin}:${realPath}`;

      startVoiceEngineInstall();
      const state = await waitForDone();

      assert.equal(state.job.phase, 'failed');
      assert.equal(resolveVoiceEngineDir(), null);
      assert.equal(state.installed, false);
      assert.equal(fs.existsSync(path.join(engine, '.castcut-version')), false);
      assert.match(state.job.error ?? '', /Could not restore server\.py/i);
    });

    it('a file that could not be kept before the install: no marker, and the error names it', async () => {
      const engine = installedVoiceEngineDir();
      seedInstalled(engine, 0);
      fs.rmSync(path.join(engine, 'server.py'), { force: true });
      fs.mkdirSync(path.join(engine, 'server.py'));
      makeFakeSource(dir, true);
      const bin = makeFakeBin(dir, 'exit 1');
      process.chdir(dir);
      process.env.PATH = `${bin}:${realPath}`;

      startVoiceEngineInstall();
      const state = await waitForDone();

      assert.equal(state.job.phase, 'failed');
      assert.equal(state.installed, false);
      assert.equal(fs.existsSync(path.join(engine, '.castcut-version')), false);
      assert.match(state.job.error ?? '', /Could not restore server\.py/i);
    });

    it('no .venv/bin/python before install: does not restore marker on failure', async () => {
      const engine = installedVoiceEngineDir();
      seedInstalled(engine, 0, false);
      makeFakeSource(dir, true);
      const bin = makeFakeBin(dir, 'exit 1');
      process.chdir(dir);
      process.env.PATH = `${bin}:${realPath}`;

      startVoiceEngineInstall();
      const state = await waitForDone();

      assert.equal(state.job.phase, 'failed');
      assert.equal(resolveVoiceEngineDir(), null);
      assert.equal(state.installed, false);
      assert.equal(fs.existsSync(path.join(engine, '.castcut-version')), false);
    });
  }
);
