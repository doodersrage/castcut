/**
 * /api/lora-train installs a trained LoRA only from the data folder's lora-output (or
 * TRAINER_OUTPUT_DIRS), never over a different LoRA with the same name, and says so in the job.
 */
import assert from 'node:assert/strict';
import * as realChildProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { TRAIN_OUTPUT_OUTSIDE_MESSAGE } from './train-install';

const children: EventEmitter[] = [];

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('node:child_process', {
  namedExports: {
    ...realChildProcess,
    spawn: () => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      children.push(child);
      return child;
    },
  },
});

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'COMFYUI_ROOT',
  'TRAINER_URL',
  'TRAINER_COMMAND',
  'TRAINER_KOHYA_SCRIPT',
  'TRAINER_OUTPUT_DIRS',
] as const;

type Json = Record<string, unknown> & { job?: { status?: string; error?: string; outputPath?: string } };

async function post(body: Record<string, unknown>) {
  const { POST } = await import('../../app/api/lora-train/route');
  const response = await POST(
    new Request('http://app/api/lora-train', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
  return { status: response.status, json: (await response.json()) as Json };
}

async function job(id: string) {
  const { getDurableTrainJob } = await import('./train-store');
  return getDurableTrainJob(id);
}

describe('LoRA train install source', () => {
  const saved = new Map<string, string | undefined>();
  let tempDir = '';
  let outDir = '';
  let loras = '';

  beforeEach(() => {
    for (const key of ENV_KEYS) saved.set(key, process.env[key]);
    for (const key of ENV_KEYS) delete process.env[key];
    closeStudioDb();
    tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cps-lora-install-route-')));
    process.env.PROMPT_DATA_DIR = path.join(tempDir, 'data');
    outDir = path.join(tempDir, 'data', 'lora-output');
    fs.mkdirSync(outDir, { recursive: true });
    const comfy = path.join(tempDir, 'comfy');
    loras = path.join(comfy, 'models', 'loras');
    fs.mkdirSync(loras, { recursive: true });
    process.env.COMFYUI_ROOT = comfy;
    children.length = 0;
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

  it('complete refuses a file outside lora-output: 409, the job says why, nothing copied', async () => {
    const outside = path.join(tempDir, 'outside.safetensors');
    fs.writeFileSync(outside, 'weights');
    const { status, json } = await post({
      action: 'complete',
      jobId: 'job-outside',
      outputPath: outside,
      library: [],
    });
    assert.equal(status, 409);
    assert.equal(json.error, TRAIN_OUTPUT_OUTSIDE_MESSAGE);
    assert.equal(json.job?.status, 'error');
    assert.equal((await job('job-outside'))?.error, TRAIN_OUTPUT_OUTSIDE_MESSAGE);
    assert.deepEqual(fs.readdirSync(loras), []);
  });

  it('complete refuses to replace a different LoRA with the same name', async () => {
    fs.writeFileSync(path.join(loras, 'mine.safetensors'), 'installed before');
    fs.writeFileSync(path.join(outDir, 'mine.safetensors'), 'new weights');
    const { status, json } = await post({
      action: 'complete',
      jobId: 'job-same-name',
      outputPath: path.join(outDir, 'mine.safetensors'),
      library: [],
    });
    assert.equal(status, 409);
    assert.match(String(json.error), /already in ComfyUI's models\/loras/);
    assert.match((await job('job-same-name'))?.error ?? '', /was not replaced/);
    assert.equal(fs.readFileSync(path.join(loras, 'mine.safetensors'), 'utf8'), 'installed before');
  });

  it('complete installs and registers a file from lora-output', async () => {
    fs.writeFileSync(path.join(outDir, 'fresh.safetensors'), 'weights');
    const { status, json } = await post({
      action: 'complete',
      jobId: 'job-fresh',
      outputPath: path.join(outDir, 'fresh.safetensors'),
      library: [],
    });
    assert.equal(status, 200);
    assert.equal(json.registered, true);
    assert.equal(fs.readFileSync(path.join(loras, 'fresh.safetensors'), 'utf8'), 'weights');
  });

  async function startCommandJob(outputPath: string) {
    process.env.TRAINER_COMMAND = '/opt/trainer/run';
    const started = await post({ action: 'start', trigger: 'ohwx', outputPath });
    assert.equal(started.status, 200);
    const jobId = String((started.json.job as { id?: string }).id);
    // The trainer writes where it is told (--output under lora-output/<job>/).
    const output = String((await job(jobId))?.outputPath);
    return { jobId, output };
  }

  it('start refuses an output path outside the trainer output folders, and runs nothing', async () => {
    process.env.TRAINER_COMMAND = '/opt/trainer/run';
    const { status, json } = await post({
      action: 'start',
      trigger: 'ohwx',
      outputPath: path.join(tempDir, 'elsewhere', 'mine.safetensors'),
    });
    assert.equal(status, 400);
    assert.equal(json.error, TRAIN_OUTPUT_OUTSIDE_MESSAGE);
    assert.equal(children.length, 0);
    const { listDurableTrainJobs } = await import('./train-store');
    assert.deepEqual(listDurableTrainJobs(), []);
  });

  it('progress cannot move the output outside lora-output before the trainer exits', async () => {
    const { jobId, output } = await startCommandJob('kept.safetensors');
    const outside = path.join(tempDir, 'outside.safetensors');
    fs.writeFileSync(outside, 'weights');
    const moved = await post({ action: 'progress', jobId, progress: 0.5, outputPath: outside });
    assert.equal(moved.status, 400);
    assert.equal(moved.json.error, TRAIN_OUTPUT_OUTSIDE_MESSAGE);
    assert.equal((await job(jobId))?.outputPath, output);

    fs.writeFileSync(output, 'weights');
    children[0]!.emit('exit', 0, null);
    assert.equal((await job(jobId))?.status, 'completed');
    assert.ok(fs.existsSync(path.join(loras, 'kept.safetensors')));
    assert.equal(fs.existsSync(path.join(loras, 'outside.safetensors')), false);
  });

  it('a trainer exit that would replace another LoRA leaves the job in error, not replaced', async () => {
    const { jobId, output } = await startCommandJob('taken.safetensors');
    fs.writeFileSync(path.join(loras, 'taken.safetensors'), 'installed before');
    fs.writeFileSync(output, 'new weights');
    children[0]!.emit('exit', 0, null);
    const after = await job(jobId);
    assert.equal(after?.status, 'error');
    assert.match(after?.error ?? '', /was not replaced/);
    assert.equal(fs.readFileSync(path.join(loras, 'taken.safetensors'), 'utf8'), 'installed before');
  });

  it('a file error while installing at trainer exit leaves the job in error, not running', async () => {
    const { jobId, output } = await startCommandJob('unreadable.safetensors');
    fs.writeFileSync(path.join(loras, 'unreadable.safetensors'), 'xxxxxxx');
    fs.writeFileSync(output, 'weights');
    fs.chmodSync(output, 0o000);
    try {
      children[0]!.emit('exit', 0, null);
    } finally {
      fs.chmodSync(output, 0o600);
    }
    const after = await job(jobId);
    assert.equal(after?.status, 'error');
    assert.match(after?.error ?? '', /could not be installed .*\(EACCES\)/);
    assert.doesNotMatch(after?.error ?? '', new RegExp(tempDir));
  });

  it('complete answers the would-overwrite reason when another copy lands first, no server path', async () => {
    fs.writeFileSync(path.join(outDir, 'raced.safetensors'), 'weights');
    const copy = mock.method(fs, 'copyFileSync', () => {
      throw Object.assign(
        new Error(`EEXIST: file already exists, copyfile -> ${path.join(loras, 'raced.safetensors')}`),
        { code: 'EEXIST' }
      );
    });
    try {
      const { status, json } = await post({
        action: 'complete',
        jobId: 'job-raced',
        outputPath: path.join(outDir, 'raced.safetensors'),
        library: [],
      });
      assert.equal(status, 409);
      assert.match(String(json.error), /a different raced\.safetensors is already in ComfyUI's models\/loras/);
      assert.doesNotMatch(String(json.error), new RegExp(tempDir));
      assert.equal((await job('job-raced'))?.status, 'error');
    } finally {
      copy.mock.restore();
    }
  });

  it('a complete that reports an error keeps the old output path unless the new one is allowed', async () => {
    const { jobId, output } = await startCommandJob('reported.safetensors');
    const failed = await post({
      action: 'complete',
      jobId,
      error: 'trainer crashed',
      outputPath: path.join(tempDir, 'elsewhere.safetensors'),
    });
    assert.equal(failed.status, 200);
    const after = await job(jobId);
    assert.equal(after?.status, 'error');
    assert.equal(after?.outputPath, output);
  });
});
