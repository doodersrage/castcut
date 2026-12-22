/**
 * The job watcher (run-watcher-server.ts) queues a lost ComfyUI job again only for a run whose
 * account may still have work done for it (auth/run-owner-server.ts, the start's check): with
 * sign-in on, one disabled or without the ComfyUI API is not sent again, and the run says why in
 * What it did (and the server's log, once). With sign-in off there are no accounts: sent again.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { invalidateAuthStoreCache, upsertUser } from '@/lib/auth/store';
import { COMFY_PROMPT_LOST_MESSAGE, type ComfyPromptStatus } from '@/lib/comfyui/status';
import { markJobSeen } from '@/lib/sqlite/run-watch-jobs';
import { readSceneRun, writeSceneRun } from '@/lib/sqlite/scene-runs';
import { closeStudioDb } from '@/lib/sqlite/studio-db';
import { recordSubmittedGraph } from '@/lib/sqlite/submitted-graphs';
import { tickRunWatcher } from './run-watcher-server';

const COMFY = 'http://comfy.test:8188';
const ENV_KEYS = ['PROMPT_DATA_DIR', 'COMFYUI_API_URL', 'PROMPT_AUTH_ENABLED'] as const;

/** A ComfyUI that lost every job; what was sent to it again. */
function lostComfy() {
  const submitted: string[] = [];
  return {
    submitted,
    status: async (promptId: string): Promise<ComfyPromptStatus> => ({
      promptId,
      status: 'error',
      statusMessage: COMFY_PROMPT_LOST_MESSAGE,
      comfyUrl: COMFY,
    }),
    submit: async (graph: Record<string, unknown>): Promise<string | null> => {
      submitted.push(JSON.stringify(graph));
      return `q${submitted.length}`;
    },
  };
}

/** A Queue-all run handed off in `scope`, whose job p1 ComfyUI had and lost. */
function handedRunWithLostJob(scope: string) {
  writeSceneRun(scope, {
    id: 'run-1',
    castId: 'mara',
    items: [],
    state: 'handed',
    handOff: { sceneIds: ['s1'], handed: { s1: 'p1' } },
    log: [],
    updatedAt: Date.now(),
  });
  recordSubmittedGraph({
    promptId: 'p1',
    comfyUrl: COMFY,
    graph: { '1': { class_type: 'Take', inputs: { id: 'p1' } } },
  });
  markJobSeen('p1', { runId: 'run-1', sceneId: 's1', comfyUrl: COMFY });
}

function signInWith(bob: { enabled?: boolean; blocked?: string[] }) {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  invalidateAuthStoreCache();
  upsertUser({
    id: 'admin',
    username: 'admin',
    password: 'admin-password-long-enough',
    role: 'admin',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  upsertUser({
    id: 'bob',
    username: 'bob',
    password: 'bob-password-long-enough',
    role: 'user',
    groupIds: [],
    blockedFeatures: (bob.blocked ?? []) as never,
    enabled: bob.enabled ?? true,
  });
}

type Logged = { log?: Array<{ event: string; sceneId?: string; detail?: string }> };

describe('the job watcher re-queues a lost job only for an account that may still render', () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  const realWarn = console.warn;
  let warned: string[] = [];
  let tempDir = '';
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    closeStudioDb();
    invalidateAuthStoreCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-watch-owner-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = COMFY;
    warned = [];
    console.warn = (...args: unknown[]) => void warned.push(args.map(String).join(' '));
  });
  afterEach(() => {
    console.warn = realWarn;
    closeStudioDb();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    invalidateAuthStoreCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** Not sent again, now or on a later tick; the reason in What it did and the log, once. */
  async function assertNotSentAgain(why: RegExp) {
    handedRunWithLostJob('user:bob');
    const comfy = lostComfy();
    const deps = { status: comfy.status, submit: comfy.submit };
    assert.equal((await tickRunWatcher(deps)).requeued, 0);
    assert.equal((await tickRunWatcher(deps)).requeued, 0, 'not on a later tick either');
    assert.equal(comfy.submitted.length, 0, 'nothing sent to ComfyUI');
    const log = (readSceneRun('user:bob', 'run-1') as Logged).log ?? [];
    const said = log.filter(line => why.test(line.detail ?? ''));
    assert.equal(said.length, 1, `said once in What it did: ${JSON.stringify(log)}`);
    assert.equal(said[0].sceneId, 's1');
    assert.match(said[0].detail ?? '', /p1/);
    assert.equal(
      warned.filter(line => line.includes('run-1') && why.test(line)).length,
      1,
      `said once in the server log: ${warned.join(' | ')}`
    );
  }

  it('sign-in on: a disabled account’s lost job is not queued again', async () => {
    signInWith({ enabled: false });
    await assertNotSentAgain(/account is disabled/);
  });

  it('sign-in on: an account that lost the ComfyUI API has its lost job not queued again', async () => {
    signInWith({ blocked: ['comfyui-api'] });
    await assertNotSentAgain(/access to comfyui-api is blocked/);
  });

  it('sign-in on: an allowed account’s lost job is queued again', async () => {
    signInWith({});
    handedRunWithLostJob('user:bob');
    const comfy = lostComfy();
    assert.equal((await tickRunWatcher({ status: comfy.status, submit: comfy.submit })).requeued, 1);
    assert.equal(comfy.submitted.length, 1);
  });

  it('sign-in off: a lost job is queued again as before', async () => {
    handedRunWithLostJob('global');
    const comfy = lostComfy();
    assert.equal((await tickRunWatcher({ status: comfy.status, submit: comfy.submit })).requeued, 1);
    assert.equal(comfy.submitted.length, 1);
  });
});
