/**
 * A run renders on ComfyUI only (settings-parity audit B12): with Settings → Engine on Diffusers
 * or a cloud engine, the page's own takes go there, so a run is refused at Start and says why —
 * never rendered on ComfyUI regardless.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-run-engine-'));
process.env.PROMPT_DATA_DIR = scratch;
delete process.env.PROMPT_ENGINE;
delete process.env.NEXT_PUBLIC_PROMPT_ENGINE;

describe('runs refuse an engine that isn’t ComfyUI (audit B12)', () => {
  after(async () => {
    (await import('../sqlite/studio-db')).closeStudioDb();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('ComfyUI, or never set: no refusal; Diffusers or a cloud engine: said, by name', async () => {
    const { runEngineRefusal } = await import('./run-engine');
    assert.equal(runEngineRefusal({ inferenceEngine: 'comfyui' }), null);
    assert.equal(runEngineRefusal({}), null);
    assert.equal(runEngineRefusal(null), null);
    assert.equal(
      runEngineRefusal({ inferenceEngine: 'diffusers' }),
      'Runs render on ComfyUI only, and Settings → Engine is Diffusers (stills only). Switch the engine to ComfyUI to start this run.'
    );
    assert.match(runEngineRefusal({ inferenceEngine: 'fal' }) ?? '', /^Runs render on ComfyUI only, and Settings → Engine is \S/);
  });

  it('the page’s engine read and the run’s agree (unset: the install’s default engine)', async () => {
    const { runEngineRefusal } = await import('./run-engine');
    const { loadEngineSettings } = await import('../engine/settings');
    // On the server the page's reader gives the install's default — the run reads the same.
    assert.equal(loadEngineSettings().engine === 'comfyui', runEngineRefusal({}) === null);
    process.env.PROMPT_ENGINE = 'diffusers';
    try {
      assert.equal(loadEngineSettings().engine, 'diffusers');
      assert.match(runEngineRefusal({}) ?? '', /Diffusers/, 'an install defaulting to Diffusers');
      assert.equal(runEngineRefusal({ inferenceEngine: 'comfyui' }), null, 'the page’s pick wins');
    } finally {
      delete process.env.PROMPT_ENGINE;
    }
  });

  it('Start on the server refuses it, before anything renders', async () => {
    const { writeRunBundle } = await import('../sqlite/scene-run-bundles');
    const { startServerRun, serverRunActive } = await import('./run-service-server');
    const { DEFAULT_SHARED_SETTINGS } = await import('../settings/cache');
    const bundle = {
      version: 1,
      runId: 'run-e',
      castId: 'cast-1',
      capturedAt: 1,
      settings: { model: 'qwen-image-2512' },
      cast: [],
      scenes: [],
      queue: {
        shared: { ...DEFAULT_SHARED_SETTINGS, inferenceEngine: 'diffusers' },
        comfyUi: {},
        workflowFiles: [],
        queueParams: {},
        samplerMemory: {},
      },
      page: { sceneTool: { scenes: [] }, gallery: [], leanChrome: false, locations: [] },
      metrics: { weakLayouts: [] },
    };
    assert.ok(writeRunBundle('global', 'run-e', bundle));
    const started = startServerRun('global', 'run-e', 'http://127.0.0.1:1');
    assert.equal(started.ok, false);
    assert.equal((started as { status?: number }).status, 409);
    assert.match((started as { error?: string }).error ?? '', /Runs render on ComfyUI only/);
    assert.equal(serverRunActive('global', 'run-e'), false, 'nothing rendering');
  });
});
