/**
 * The LoRA trainer command and script come only from the server's settings
 * (TRAINER_COMMAND / TRAINER_KOHYA_SCRIPT). A command or script named in the request is refused
 * and never run; the env values are what /api/lora-train starts.
 */
import assert from 'node:assert/strict';
import * as realChildProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { requestedTrainerProgramFields } from './train-job';

type SpawnCall = { bin: string; args: string[] };
const spawnCalls: SpawnCall[] = [];

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('node:child_process', {
  namedExports: {
    ...realChildProcess,
    spawn: (bin: string, args: string[]) => {
      spawnCalls.push({ bin, args: [...args] });
      return fakeChild();
    },
  },
});

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'TRAINER_URL',
  'TRAINER_COMMAND',
  'TRAINER_KOHYA_SCRIPT',
  'TRAINER_PYTHON',
  'PYTHON',
] as const;

async function start(body: Record<string, unknown>) {
  const { POST } = await import('../../app/api/lora-train/route');
  const response = await POST(
    new Request('http://app/api/lora-train', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', trigger: 'ohwx', ...body }),
    })
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

describe('LoRA trainer program comes only from the server', () => {
  const saved = new Map<string, string | undefined>();
  let tempDir = '';

  beforeEach(() => {
    for (const key of ENV_KEYS) saved.set(key, process.env[key]);
    for (const key of ENV_KEYS) delete process.env[key];
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-lora-train-route-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    spawnCalls.length = 0;
  });

  afterEach(() => {
    closeStudioDb();
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('never spawns a trainerCommand sent in the request (no TRAINER_COMMAND)', async () => {
    const { status, json } = await start({ trainerCommand: '/bin/echo from-the-page' });
    assert.equal(status, 400);
    assert.match(String(json.error), /TRAINER_COMMAND \/ TRAINER_KOHYA_SCRIPT on the server/);
    assert.deepEqual(spawnCalls, []);
  });

  it('never uses a kohyaScript sent in the request, .py or not (no TRAINER_KOHYA_SCRIPT)', async () => {
    for (const kohyaScript of ['/bin/echo', '/tmp/anything.py']) {
      const { status, json } = await start({
        kohyaScript,
        templateId: 'kohya-sdxl',
        datasetPath: path.join(tempDir, 'dataset'),
        baseModel: '/models/base.safetensors',
      });
      assert.equal(status, 400, kohyaScript);
      assert.match(String(json.error), /TRAINER_KOHYA_SCRIPT/);
    }
    assert.deepEqual(spawnCalls, []);
  });

  it('refuses a request command even when TRAINER_COMMAND is set, and runs nothing', async () => {
    process.env.TRAINER_COMMAND = '/opt/trainer/run';
    const { status } = await start({ trainerCommand: '/bin/echo from-the-page' });
    assert.equal(status, 400);
    assert.deepEqual(spawnCalls, []);
  });

  it('spawns TRAINER_COMMAND from the server env', async () => {
    process.env.TRAINER_COMMAND = '/opt/trainer/run --config "a b.toml"';
    const { status, json } = await start({ outputPath: 'mine.safetensors' });
    assert.equal(status, 200);
    assert.equal((json.job as { status?: string }).status, 'running');
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0]!.bin, '/opt/trainer/run');
    assert.deepEqual(spawnCalls[0]!.args.slice(0, 2), ['--config', 'a b.toml']);
  });

  it('TRAINER_COMMAND writes under the data folder: the request only names the file', async () => {
    process.env.TRAINER_COMMAND = '/opt/trainer/run';
    // A path outside the trainer output folders is refused at start (train-route-install.test.ts).
    const { status, json } = await start({ outputPath: 'some/where/mine.safetensors' });
    assert.equal(status, 200);
    const args = spawnCalls[0]!.args;
    const output = args[args.indexOf('--output') + 1]!;
    assert.ok(output.startsWith(path.join(tempDir, 'lora-output') + path.sep), output);
    assert.equal(path.basename(output), 'mine.safetensors');
    assert.equal((json.job as { outputPath?: string }).outputPath, output);
  });

  it('runs TRAINER_KOHYA_SCRIPT from the server env with the server python', async () => {
    process.env.TRAINER_KOHYA_SCRIPT = '/opt/sd-scripts/train_network.py';
    process.env.TRAINER_PYTHON = '/opt/venv/bin/python';
    const { status } = await start({
      templateId: 'kohya-sdxl',
      datasetPath: path.join(tempDir, 'dataset'),
      baseModel: '/models/base.safetensors',
    });
    assert.equal(status, 200);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0]!.bin, '/opt/venv/bin/python');
    assert.equal(spawnCalls[0]!.args[0], '/opt/sd-scripts/train_network.py');
  });

  it('with nothing set on the server, start records a manual job and runs nothing', async () => {
    const { status, json } = await start({ templateId: 'kohya-sdxl' });
    assert.equal(status, 200);
    assert.equal((json.job as { status?: string }).status, 'manual');
    assert.deepEqual(spawnCalls, []);
  });

  it('GET shows what the server runs, for the read-only Settings fields', async () => {
    process.env.TRAINER_COMMAND = '/opt/trainer/run';
    process.env.TRAINER_KOHYA_SCRIPT = '/opt/sd-scripts/train_network.py';
    const { GET } = await import('../../app/api/lora-train/route');
    const response = await GET(new Request('http://app/api/lora-train'));
    const json = (await response.json()) as { trainer: Record<string, unknown> };
    assert.equal(json.trainer.command, '/opt/trainer/run');
    assert.equal(json.trainer.kohyaScript, '/opt/sd-scripts/train_network.py');
    assert.equal(json.trainer.envCommand, true);
    assert.equal(json.trainer.envKohya, true);
  });
});

describe('requestedTrainerProgramFields', () => {
  it('flags any non-empty trainerCommand / kohyaScript, of any type', () => {
    assert.deepEqual(requestedTrainerProgramFields({}), []);
    assert.deepEqual(requestedTrainerProgramFields({ trainerCommand: '  ', kohyaScript: '' }), []);
    assert.deepEqual(requestedTrainerProgramFields({ trainerCommand: null }), []);
    assert.deepEqual(requestedTrainerProgramFields({ trainerCommand: 'x' }), ['trainerCommand']);
    assert.deepEqual(requestedTrainerProgramFields({ kohyaScript: ['a.py'] }), ['kohyaScript']);
    assert.deepEqual(requestedTrainerProgramFields(null), []);
  });
});
