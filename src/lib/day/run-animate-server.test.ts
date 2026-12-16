import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import type { RunBundle } from './run-bundle';
import type { RunTakeState, ServerTakeDeps } from './run-take-server';
import { createScene, type SavedScene, type SceneToolCache } from './scenes';
import type { CharacterRecord } from '@/lib/character/os';
import type { DaySlot, DaySlotStill } from './planner';
import type { DayToolCache } from '@/lib/play/settings';
import type { SharedToolSettings } from '@/lib/settings/cache';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
// Nothing is written, but any kept copy would go to a scratch folder, never a real data folder.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-animate-'));
process.env.PROMPT_DATA_DIR = scratch;

const NO_STILL = 'Its kept take has no still to animate.';

const shot = (overrides: Partial<SavedScene> = {}): SavedScene => ({
  ...createScene({
    castId: 'juno',
    name: '4B GARDEN PATH',
    id: 'scene-4b',
    slot: { id: 'evening', label: 'Evening', location: 'garden path' },
    now: 10,
  }),
  takes: [{ id: 'p-4b', promptId: 'p-4b', imageUrl: '/view?filename=p-4b.png', at: 20 }],
  keptTakeId: 'p-4b',
  ...overrides,
});

const animate = async (scene: SavedScene) => {
  const state: RunTakeState = {
    sceneTool: { scenes: [scene] } as SceneToolCache,
    patches: [],
  };
  // Nothing past the still is reached for real: ComfyUI answers nothing.
  const deps = {
    comfyUrl: 'http://127.0.0.1:9',
    inventory: null,
    catalog: [],
    fetchImpl: () => Promise.reject(new Error('offline')),
  } as unknown as ServerTakeDeps;
  const bundle = {
    castId: 'juno',
    cast: [],
    queue: { shared: { model: 'turbo' } },
  } as unknown as RunBundle;
  const { runServerAnimate } = await import('./run-animate-server');
  const result = await runServerAnimate(bundle, state, scene.id, deps, () => undefined);
  return { result, state };
};

describe('server animate: the kept take it starts from', () => {
  it('starts from the kept take', async () => {
    const { result, state } = await animate(shot());
    assert.notEqual(result.error, NO_STILL);
    assert.equal(state.patches[0]?.stills?.[0]?.status, 'completed');
  });

  // Test film run 1 (2026-12-11): 4B's kept take was also listed as rendering (a save from the
  // page's older copy), so the Shot opened with its take "running" and the clip never queued.
  it('starts from the kept take when a stale save still lists it as rendering', async () => {
    const { result, state } = await animate(shot({ renderingTakeIds: ['p-4b'] }));
    assert.notEqual(result.error, NO_STILL);
    const [still] = state.patches[0]?.stills ?? [];
    assert.equal(still?.promptId, 'p-4b');
    assert.equal(still?.status, 'completed');
    assert.equal(still?.imageUrl, '/view?filename=p-4b.png');
  });
});

describe('page and server queue the same delivery label (#281)', () => {
  it('the same LLM delivery, the read failing: the same prompt and label, kept on the server’s record', async () => {
    const { runDayAnimate } = await import('@/hooks/day-planner/day-animate-run');
    const { requestLineDeliveries } = await import('@/lib/film/line-delivery');
    const { preparedDeliveries, runDeliveryKey } = await import('./run-deliveries-server');
    const { serverClipQueued } = await import('./run-animate-server');
    type Steps = Parameters<typeof runDayAnimate>[0]['steps'];
    const line = 'You came back.';
    const delivery = 'whispering, close to tears';
    const lead = {
      id: 'juno',
      name: 'Juno',
      traits: { sex: 'woman' },
      voice: { sample: 'juno-sample.wav', clip: 'juno-clip.mp4', clipWords: 'Hi.' },
    } as unknown as CharacterRecord;
    const run = async (lineDeliveries: Steps['lineDeliveries']) => {
      let sent: { prompt: string; options: Record<string, unknown> } | undefined;
      const still = {
        slotId: 'evening',
        promptId: 'p-4b',
        imageUrl: '/still.png',
        status: 'completed',
      } as DaySlotStill;
      await runDayAnimate({
        slot: { id: 'evening', label: '4B', location: 'garden path', line } as DaySlot,
        still,
        imageUrl: '/still.png',
        stills: [still],
        slots: [],
        toolSettings: { dayMood: 'everyday' } as DayToolCache,
        shared: { activeCharacterId: 'juno', model: 'minimax-h3' } as SharedToolSettings,
        character: lead,
        lookup: id => (id === 'juno' ? lead : undefined),
        steps: {
          galleryEntry: () => ({ prompt: 'A woman on a garden path.' }),
          clipEngine: () => 'minimax-h3',
          videoTool: () => ({}),
          nodeTypes: async () => null,
          uploadInput: async () => undefined,
          framing: async () => 'close',
          framedStill: async () => null,
          stillBody: async () => null,
          lineDeliveries,
          // The voice engine is off, on both.
          readLine: async () => ({ notRead: 'the voice engine failed' }),
          ensureVoiceClip: async () => null,
          wideStill: async () => null,
          sendComfyUi: async (prompt, options) => {
            sent = { prompt, options: options as Record<string, unknown> };
            return 'clip-job';
          },
        },
      });
      return sent!;
    };
    // The page asks /api/film/line-delivery per clip; the server reads the pre-run deliveries.
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ deliveries: { line: delivery } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    let page: Awaited<ReturnType<typeof run>>;
    try {
      page = await run((asks, llm) => requestLineDeliveries(asks, llm));
    } finally {
      globalThis.fetch = original;
    }
    const server = await run(async asks =>
      preparedDeliveries({ [runDeliveryKey(line)]: delivery }, asks) ?? {}
    );
    const base = (sent: typeof page) => sent.options.queueParamsBase as Record<string, unknown>;
    assert.equal(base(page).videoLineDelivery, 'whispering');
    assert.equal(base(server).videoLineDelivery, base(page).videoLineDelivery);
    assert.equal(server.prompt, page.prompt);
    assert.equal(
      serverClipQueued(server.prompt, server.options).queueParams?.videoLineDelivery,
      'whispering'
    );
  });
});
