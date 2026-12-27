/**
 * "Pick the best engine per pose" off reaches the queue the same way on the page and in a server
 * run (#321). The page used to read it only from a browser flag (the Day tool's copy, registered
 * by Play's features); a server run has no such flag, so a Qwen-Image 2.1 still the converter
 * hands to Rapid (a sex-pose duo) went out on Rapid's edit graph with the setting off — and with
 * 2.1's four pictures, failed on the encoder's image4. Each take now carries its own answer
 * (SendComfyUiOptions.keepPickedEngine), read the same by both paths.
 *
 * Needs --experimental-test-module-mocks (the unit runner, scripts/run-unit-tests.mjs, passes
 * it); plain `npx tsx --test` stops with "mock.module is not a function".
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

// A queued graph's untraced inputs start their picture check (comfyui/graph-job-sources-server.ts):
// a stand-in answers it, so no real model is asked.
before(async () => {
  const untraced = await import('../adult/untraced-file-check-server');
  untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ reply: 'FAIL', ok: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => undefined,
  });
});
after(async () => {
  const untraced = await import('../adult/untraced-file-check-server');
  await untraced.untracedChecksIdle();
  untraced.setUntracedCheckDepsForTests(null);
});

const MODEL = 'qwen-image-2.1-edit-turbo-8';

/** A sex-pose duo still as the 2.1 queue builds it before converting (Rapid's edit graph). */
const duoStill = () => ({
  '4': {
    class_type: 'TextEncodeQwenImageEditPlus',
    inputs: {
      prompt: 'Side view. The man lies on top of her, his penis inside her.',
      image1: ['900', 0],
      image2: ['904', 0],
    },
  },
  '8': { class_type: 'KSampler', inputs: { positive: ['4', 0], latent_image: ['906', 0] } },
  '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0] } },
  '10': { class_type: 'SaveImage', inputs: { images: ['9', 0] } },
  '900': { class_type: 'LoadImage', inputs: { image: 'day-nude-face-1.png' } },
  '904': { class_type: 'LoadImage', inputs: { image: 'day-pose-guide-missionary-d8c99b-x2-17.png' } },
  '906': { class_type: 'EmptySD3LatentImage', inputs: { width: 960, height: 1280 } },
});

async function serverSettings() {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
    '../settings/cache'
  );
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('./params-settings');
  const shared = { ...DEFAULT_SHARED_SETTINGS, model: MODEL };
  normalizeSharedSettingsInPlace(shared);
  return {
    shared,
    comfyUi: loadComfyUiSettings(),
    workflowFiles: [],
    queueParams: loadQueueParamsSettings(),
    samplerMemory: {},
  };
}

/** The engine a queue's runtime sends this still on: the converted graph's encoder. */
async function encoderFor(runtime: { qwenRenderer?: string; qwenImage21KeepEngine?: boolean }) {
  const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
  assert.equal(runtime.qwenRenderer, 'qwen-image-2.1');
  const { workflow } = convertQwenEditWorkflowToImage21(duoStill(), {
    keepEngine: runtime.qwenImage21KeepEngine === true,
  });
  return Object.values(workflow as Record<string, { class_type: string }>)
    .map(node => node.class_type)
    .filter(type => /^TextEncode/.test(type));
}

describe('"Pick the best engine per pose" off: page and server queue the same engine', () => {
  it('a server run keeps a sex-pose duo on Qwen-Image 2.1 (no browser flag to read)', async () => {
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const request = await buildServerQueueRequest(
      'Side view. The man lies on top of her.',
      { keepPickedEngine: true },
      { model: MODEL, tool: 'image-prompt' },
      { settings: await serverSettings(), inventory: null }
    );
    assert.equal(request.comfy?.qwenImage21KeepEngine, true);
    assert.deepEqual(await encoderFor(request.comfy ?? {}), ['TextEncodeQwenImage21']);
  });

  it('a server run sends the rating of its scene, and none when it has none', async () => {
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const settings = await serverSettings();
    const sent = async (tool: string, rating?: string) =>
      (
        await buildServerQueueRequest(
          'A woman stands by the window.',
          { rating },
          { model: MODEL, tool },
          { settings, inventory: null }
        )
      ).rating;
    assert.equal(await sent('image-prompt', 'sultry'), 'sultry');
    assert.equal(await sent('image-prompt'), undefined);
    assert.equal(await sent('nsfw-generator'), 'explicit');
  });

  it('a server run names the job it repeats, or whose still it edits, and none when it has none', async () => {
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const settings = await serverSettings();
    const sent = async (repeatOf?: string) =>
      (
        await buildServerQueueRequest(
          'A woman stands by the window.',
          { repeatOf },
          { model: MODEL, tool: 'image-prompt' },
          { settings, inventory: null }
        )
      ).repeatOf;
    assert.equal(await sent(' take-1 '), 'take-1');
    assert.equal(await sent(), undefined);
  });

  it('the page and the server build the same runtime for the same take', async () => {
    const { registerAppFlag } = await import('../app/flags');
    const { resolveRuntimeForQueue } = await import('../comfyui/runtime-for-model');
    const { buildServerQueueRequest } = await import('./queue-request-server');
    const settings = await serverSettings();
    for (const keepPickedEngine of [true, false]) {
      // The page's browser flag says the opposite (the Day tool's copy): the take's own wins.
      registerAppFlag('render.keepPickedEngine', () => !keepPickedEngine);
      const page = resolveRuntimeForQueue(MODEL as never, 'image-prompt', {
        keepPickedEngine,
        settings,
        inventory: null,
      });
      const server = (
        await buildServerQueueRequest(
          'Side view. The man lies on top of her.',
          { keepPickedEngine },
          { model: MODEL, tool: 'image-prompt' },
          { settings, inventory: null }
        )
      ).comfy!;
      assert.equal(page.qwenImage21KeepEngine === true, keepPickedEngine);
      assert.equal(server.qwenImage21KeepEngine === true, keepPickedEngine);
      assert.deepEqual(await encoderFor(server), await encoderFor(page));
    }
    registerAppFlag('render.keepPickedEngine', () => false);
  });

  it('page and server ask the queue runtime the same of a take (one helper)', async () => {
    const { queueRuntimeOptionsFor } = await import('./queue-runtime-options');
    assert.deepEqual(queueRuntimeOptionsFor({ keepPickedEngine: true }), { keepPickedEngine: true });
    assert.deepEqual(queueRuntimeOptionsFor({ keepPickedEngine: false }), {
      keepPickedEngine: false,
    });
    // A caller that says nothing (a single-person edit): the browser flag decides, as before.
    assert.deepEqual(queueRuntimeOptionsFor(undefined), {});
  });

  it('a still handed to Rapid by the per-pose setting says so on the take', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
    const handedOff = convertQwenEditWorkflowToImage21(duoStill()).workflow;
    assert.equal(
      qwenImage21HandOffNote(handedOff, {}),
      'Rendered on Rapid AIO, not Qwen-Image 2.1: “Pick the best engine per pose” hands this pose to Rapid. To keep Qwen-Image 2.1, turn it off on the Short or Shot page, under Quality → Advanced → Checks.'
    );
    const kept = convertQwenEditWorkflowToImage21(duoStill(), { keepEngine: true }).workflow;
    assert.equal(qwenImage21HandOffNote(kept, { qwenImage21KeepEngine: true }), null);
  });

  it('Fibo picked, a nude still handed to Rapid: the note says what turning the switch off does', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
    const nudeDuo = duoStill();
    nudeDuo['4'].inputs.prompt =
      'Side view, both nude. The man lies on top of her, his penis inside her.';
    const handedOff = convertQwenEditWorkflowToImage21(nudeDuo).workflow;
    const lead =
      'Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: “Pick the best engine per pose” hands this pose to Rapid.';
    // Turbo installed: off, config.ts's Fibo pass renders this nude still on 2.1 Turbo.
    assert.equal(
      qwenImage21HandOffNote(handedOff, { fibo2: true }, true),
      `${lead} If you turn that off (Short or Shot page, Quality → Advanced → Checks), this pose renders on Qwen-Image 2.1 Turbo instead, because Fibo doesn’t draw nude stills.`
    );
    // No Turbo: off, it stays on Rapid — so the install step.
    assert.equal(
      qwenImage21HandOffNote(handedOff, { fibo2: true }, false),
      `${lead} Turning that off (Short or Shot page, Quality → Advanced → Checks) won’t change it yet: Fibo doesn’t draw nude stills, and Qwen-Image 2.1 Turbo isn’t installed. To install it, go to Settings → ComfyUI → Models → Get models and choose “Qwen-Image 2.1 Turbo (8-step)”.`
    );
    // The node list wasn't read: whether Turbo is here isn't known.
    assert.equal(
      qwenImage21HandOffNote(handedOff, { fibo2: true }, null),
      `${lead} If you turn that off (Short or Shot page, Quality → Advanced → Checks), this pose renders on Qwen-Image 2.1 Turbo if it’s installed, or stays on Rapid if not, because Fibo doesn’t draw nude stills.`
    );
    for (const turbo of [true, false, null]) {
      assert.doesNotMatch(
        qwenImage21HandOffNote(handedOff, { fibo2: true }, turbo) ?? '',
        /To keep Fibo/
      );
    }
  });

  it('Fibo picked, a handed-off duo with no nude word outside the locks: off, Fibo draws it', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
    const { isNudePrompt } = await import('../engine/qwen-image-21-renderer');
    // The penetration duo hand-off reads the raw prompt; Fibo's own check (fibo2RendersStill)
    // reads it with the locks taken out — here, a lock is the only place "nude" appears.
    const lockedDuo = duoStill();
    lockedDuo['4'].inputs.prompt =
      'Side view. The man lies on top of her, his penis inside her. Never a nude crowd.';
    assert.equal(isNudePrompt(lockedDuo['4'].inputs.prompt), false);
    const handedOff = convertQwenEditWorkflowToImage21(lockedDuo).workflow;
    for (const turbo of [true, false, null]) {
      assert.equal(
        qwenImage21HandOffNote(handedOff, { fibo2: true }, turbo),
        'Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: “Pick the best engine per pose” hands this pose to Rapid. To keep Fibo 2.0 Edit Turbo, turn it off on the Short or Shot page, under Quality → Advanced → Checks.'
      );
    }
  });

  it('Fibo without 2.1 Turbo: a nude still stays on Rapid, and the note doesn’t blame the setting', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    // A nude solo standing (no hand-off pose); the setting off (keep the picked engine).
    const nudeSolo = {
      ...duoStill(),
      '4': {
        class_type: 'TextEncodeQwenImageEditPlus',
        inputs: { prompt: 'She stands by the window, nude.', image1: ['900', 0] },
      },
    };
    const note = qwenImage21HandOffNote(nudeSolo, { fibo2: true, qwenImage21KeepEngine: true });
    assert.equal(
      note,
      'Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: a nude still renders on Qwen-Image 2.1 Turbo, which isn’t installed here. Install “Qwen-Image 2.1 Turbo (8-step)” from Settings → ComfyUI → Models → Get models.'
    );
    assert.doesNotMatch(note ?? '', /Pick the best engine/);
    // Even a hand-off pose: with the setting off it isn't the cause.
    assert.doesNotMatch(
      qwenImage21HandOffNote(duoStill(), { fibo2: true, qwenImage21KeepEngine: true }) ?? '',
      /Pick the best engine/
    );
  });

  it('no main sampler: stayed on Rapid, said plainly — on Fibo too, never "Turbo isn’t installed"', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { '8': _sampler, ...noSampler } = duoStill();
    assert.equal(
      qwenImage21HandOffNote(noSampler, { qwenImage21KeepEngine: true }),
      'Rendered on Rapid AIO, not Qwen-Image 2.1: this engine’s workflow couldn’t be adapted for this shot.'
    );
    assert.equal(
      qwenImage21HandOffNote(noSampler, { fibo2: true, qwenImage21KeepEngine: true }),
      'Rendered on Rapid AIO, not Fibo 2.0 Edit Turbo: this engine’s workflow couldn’t be adapted for this shot.'
    );
  });
});

describe('a handed-off still that Diffusers turns down and ComfyUI renders', () => {
  const COMFY = 'http://127.0.0.1:18188';
  const DIFFUSERS = 'http://127.0.0.1:18190';
  const ENV_KEYS = ['PROMPT_DATA_DIR', 'COMFYUI_API_URL', 'COMFYUI_POOL'] as const;

  it('its notes: the hand-off once, then ComfyUI’s own limit (not the Diffusers engine’s)', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
    const realFetch = globalThis.fetch;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-keep-engine-'));
    process.env.PROMPT_DATA_DIR = dataDir;
    process.env.COMFYUI_API_URL = COMFY;
    delete process.env.COMFYUI_POOL;
    const asked: string[] = [];
    let queuedGraph: Record<string, { inputs?: Record<string, unknown> }> | null = null;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      asked.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
      if (url.origin === DIFFUSERS && url.pathname === '/v1/workflow/classify') {
        return Response.json({
          supported: false,
          family: 'unsupported',
          reason: 'Not this graph.',
          unsupported_nodes: [],
        });
      }
      if (url.origin === COMFY && url.pathname === '/prompt' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        queuedGraph = body.prompt;
        // ComfyUI runs the job under the id sent.
        return Response.json({
          prompt_id: body.prompt_id ?? 'p-fallback',
          number: 1,
          node_errors: {},
        });
      }
      return Response.json({});
    }) as typeof fetch;
    try {
      const { queuePromptToComfyUi } = await import('../comfyui/client');
      const { convertQwenEditWorkflowToImage21 } = await import(
        '../engine/qwen-image-21-renderer'
      );
      // The sex-pose duo with its room photo as Image 4; keep-engine unset, so 2.1 hands it to
      // Rapid's edit graph (TextEncodeQwenImageEditPlus, image1–image3 on stock ComfyUI).
      const still = duoStill();
      Object.assign(still['4'].inputs, { image3: ['901', 0], image4: ['902', 0] });
      Object.assign(still, {
        '901': { class_type: 'LoadImage', inputs: { image: 'day-partner-face-1.png' } },
        '902': { class_type: 'LoadImage', inputs: { image: 'day-room-1.png' } },
      });
      const handedOff = convertQwenEditWorkflowToImage21(still).workflow;
      const { parseComfyObjectInfoModelLists } = await import('../comfyui/object-info');
      // This ComfyUI's node list, read: stock core's encoder declares image1–image3.
      const objectInfo = {
        models: parseComfyObjectInfoModelLists({}),
        nodeTypes: new Set(
          Object.values(handedOff as Record<string, { class_type: string }>).map(
            node => node.class_type
          )
        ),
        supportsNeuralUpscaleTileSize: false,
        webpSaveAdapters: [],
        editEncoderImageSlots: { TextEncodeQwenImageEditPlus: 3 },
      };
      const result = await queuePromptToComfyUi(
        { prompt: 'Side view. The man lies on top of her.', model: MODEL },
        {
          apiUrl: COMFY,
          workflowJson: JSON.stringify(handedOff),
          workflowFinal: true,
          qwenRenderer: 'qwen-image-2.1',
        },
        {
          objectInfo,
          preferDiffusers: true,
          allowComfyFallback: true,
          diffusersUrl: DIFFUSERS,
        }
      );
      assert.equal(result.ok, true, result.error);
      assert.equal(result.workflowSource, 'comfy-fallback');
      assert.ok(asked.includes(`POST ${DIFFUSERS}/v1/workflow/classify`), asked.join('\n'));
      assert.deepEqual(result.queueNotes, [
        'Rendered on Rapid AIO, not Qwen-Image 2.1: “Pick the best engine per pose” hands this pose to Rapid. To keep Qwen-Image 2.1, turn it off on the Short or Shot page, under Quality → Advanced → Checks.',
        'Image 4 was left out: the edit model here reads 3 pictures.',
      ]);
      // What ComfyUI got: image1–image3 only.
      const sent = queuedGraph as Record<
        string,
        { class_type?: string; inputs?: Record<string, unknown> }
      > | null;
      const encoder = Object.values(sent ?? {}).find(
        node => node.class_type === 'TextEncodeQwenImageEditPlus'
      );
      assert.deepEqual(
        Object.keys(encoder?.inputs ?? {})
          .filter(key => /^image\d+$/.test(key))
          .sort(),
        ['image1', 'image2', 'image3']
      );
    } finally {
      globalThis.fetch = realFetch;
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('the next step a Rapid note gives names a real place in the app', () => {
  const source = async (file: string) =>
    (await import('node:fs')).readFileSync(
      (await import('node:path')).join(process.cwd(), file),
      'utf8'
    );

  it('“Pick the best engine per pose”: Short or Shot page → Quality → Advanced → Checks', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
    const note = qwenImage21HandOffNote(convertQwenEditWorkflowToImage21(duoStill()).workflow, {});
    assert.match(note ?? '', /turn it off on the Short or Shot page, under Quality → Advanced → Checks\.$/);
    // Each label is the menu's own (src/lib/app/ui-labels.test.ts); the drawer with the switch is
    // on the Short (/day) and Shot (/scene) pages.
    assert.match(await source('src/components/day-planner/DayBoardSection.tsx'), /<DayAdvancedDrawer/);
    assert.match(
      await source('src/components/day-planner/SceneToolSections.tsx'),
      /<DayAdvancedDrawer/
    );
  });

  it('Qwen-Image 2.1 Turbo: its name, under Settings → ComfyUI → Models → Get models', async () => {
    const { qwenImage21HandOffNote } = await import('../comfyui/client');
    const nudeSolo = {
      ...duoStill(),
      '4': {
        class_type: 'TextEncodeQwenImageEditPlus',
        inputs: { prompt: 'She stands by the window, nude.', image1: ['900', 0] },
      },
    };
    const note = qwenImage21HandOffNote(nudeSolo, { fibo2: true, qwenImage21KeepEngine: true });
    const [, name] = /Install “([^”]+)” from Settings → ComfyUI → Models → Get models\.$/.exec(note ?? '') ?? [];
    // The model by that name, and a download for it in the catalog "Get models" lists.
    const { COMFY_IMAGE_MODELS } = await import('../comfy-models/registry');
    const model = COMFY_IMAGE_MODELS.find(entry => entry.label === name);
    assert.equal(model?.id, 'qwen-image-2.1-edit-turbo-8');
    const { catalogAssetsForModel } = await import('../comfyui/comfy-asset-catalog');
    assert.ok(catalogAssetsForModel(model?.id ?? '').length > 0);
    // The labels on the way there are the menus' own (src/lib/app/ui-labels.test.ts); the Models
    // section is on Settings' ComfyUI tab.
    assert.match(
      await source('src/components/settings/tabs/SettingsComfyUiTab.tsx'),
      /SettingsModelAssetsPanel/
    );
  });
});
