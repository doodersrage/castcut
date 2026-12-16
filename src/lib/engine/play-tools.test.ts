/**
 * Film, Short, Shot, Outfit and Story render on ComfyUI only, on the page and on the server, by
 * one rule (play-tools.ts; settings-parity audit B12). Before it, a page take followed Settings →
 * Engine (Diffusers, a cloud engine) while a run of the same shot rendered on ComfyUI.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

/** The engine setting, as a server or a test without a window reads it (settings.ts). */
function withEngine(engine: string) {
  process.env.PROMPT_ENGINE = engine;
}
afterEach(() => {
  delete process.env.PROMPT_ENGINE;
});

const OTHER_ENGINES = ['diffusers', 'fal', 'replicate'] as const;

describe('Play tools render on ComfyUI only (audit B12)', () => {
  // Short and Shot takes and Film's cut room ('day'), Shot's settings ('scene'), Outfit
  // ('fitting'), Story and Film's stills ('roleplay').
  for (const [route, tool] of [
    ['a Short or Shot take', 'day'],
    ['Shot', 'scene'],
    ['an Outfit still', 'fitting'],
    ['a Story or Film still', 'roleplay'],
  ] as const) {
    it(`${route} (${tool}) goes to ComfyUI with Diffusers or a cloud engine set`, async () => {
      const { getEngineAdapter } = await import('./index');
      const { comfyEngineAdapter } = await import('./comfy-adapter');
      for (const engine of OTHER_ENGINES) {
        withEngine(engine);
        assert.equal(getEngineAdapter(tool), comfyEngineAdapter, `${tool} with ${engine}`);
      }
    });
  }

  it('Generate, Video and Compose still follow the setting', async () => {
    const { getEngineAdapter } = await import('./index');
    for (const engine of OTHER_ENGINES) {
      withEngine(engine);
      for (const tool of ['generate', 'video', 'compose', 'image-prompt', undefined]) {
        assert.equal(getEngineAdapter(tool).id, engine, `${tool} with ${engine}`);
      }
    }
  });

  it('ComfyUI offline: no fallback to another engine (the adapter is ComfyUI’s, whatever answers)', async () => {
    const { getEngineAdapter } = await import('./index');
    withEngine('diffusers');
    const adapter = getEngineAdapter('day');
    assert.equal(adapter.id, 'comfyui');
    // The adapter is picked without asking any engine: an offline ComfyUI fails with its own
    // message (the queue route's), never a Diffusers or cloud take.
    const index = read('./index.ts');
    const body = index.slice(index.indexOf('export function getEngineAdapter('));
    assert.doesNotMatch(body.slice(0, body.indexOf('\n}')), /health|fetch|fallback/i);
  });

  it('the page and the server decide by the same function', async () => {
    const { getEngineAdapter } = await import('./index');
    const { engineIdForTool } = await import('./play-tools');
    for (const engine of ['comfyui', ...OTHER_ENGINES]) {
      withEngine(engine);
      for (const tool of ['day', 'scene', 'fitting', 'roleplay', 'generate', 'video', 'compose']) {
        assert.equal(getEngineAdapter(tool).id, engineIdForTool(tool, engine), `${tool} ${engine}`);
      }
    }
    // The server's request reads it too, and a run's take (tool 'day') is queued with a cloud
    // engine set; a tool that would render elsewhere is refused rather than sent to ComfyUI.
    const server = read('../queue/queue-request-server.ts');
    assert.match(server, /engineIdForTool\(config\.tool, shared\.inferenceEngine\)/);
    const { buildServerQueueRequest } = await import('../queue/queue-request-server');
    const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
      '../settings/cache'
    );
    const { loadComfyUiSettings } = await import('../comfyui/settings');
    const { loadQueueParamsSettings } = await import('../queue/params-settings');
    const settings = (inferenceEngine: string) => {
      const shared = { ...DEFAULT_SHARED_SETTINGS, inferenceEngine } as never;
      normalizeSharedSettingsInPlace(shared);
      return {
        shared,
        comfyUi: loadComfyUiSettings(),
        workflowFiles: [],
        queueParams: loadQueueParamsSettings(),
        samplerMemory: {},
      } as never;
    };
    const model = DEFAULT_SHARED_SETTINGS.model as string;
    const take = await buildServerQueueRequest('A kitchen.', undefined, { model, tool: 'day' }, {
      settings: settings('fal'),
      inventory: null,
    });
    assert.ok(take.prompt);
    await assert.rejects(
      buildServerQueueRequest('A kitchen.', undefined, { model, tool: 'generate' }, {
        settings: settings('fal'),
        inventory: null,
      }),
      /ComfyUI only; generate renders on fal/
    );
  });

  it('each page queue path asks with its tool', () => {
    const single = read('../../hooks/prompt-result/usePromptResultComfyUiQueueSingle.ts');
    assert.match(single, /getEngineAdapter\(config\.tool\)/);
    assert.equal((single.match(/pageTool: config\.tool/g) ?? []).length, 2, 'inputs + post');
    assert.match(read('../../hooks/prompt-result/usePromptResultComfyUiBatchQueue.ts'), /getEngineAdapter\(config\.tool\)/);
    assert.match(read('../../hooks/prompt-result/queue-single-inputs.ts'), /tool: input\.pageTool/);
    assert.match(read('../comfyui/image-upload.ts'), /getEngineAdapter\(input\.tool\)/);
    assert.match(read('../../hooks/day-planner/day-take-run.ts'), /tool: TOOL_ID/);
    assert.match(read('../../hooks/roleplay/useRoleplayBeatQueuePart2.ts'), /engineIdForTool\('roleplay'/);
    const requeue = read('../comfyui/requeue.ts');
    assert.match(requeue, /getEngineAdapter\(input\.tool\)\.postPrompt/);
    assert.doesNotMatch(read('../../hooks/prompt-result/usePromptResultComfyUiQueueSingle.ts'), /getEngineAdapter\(\)/);
  });

  it('a take’s note when the setting isn’t ComfyUI: one sentence, its path from the menus’ labels', async () => {
    const { comfyOnlyTakeNote, engineSettingPath } = await import('./play-tools');
    const { UI_LABELS } = await import('../app/ui-labels');
    assert.equal(comfyOnlyTakeNote('day', 'comfyui'), null);
    assert.equal(comfyOnlyTakeNote('generate', 'fal'), null);
    assert.equal(
      engineSettingPath(),
      `${UI_LABELS.settings} → ${UI_LABELS.settingsComfyUiTab} → ${UI_LABELS.engineSection}`
    );
    assert.equal(
      comfyOnlyTakeNote('fitting', 'diffusers'),
      'Rendered on ComfyUI, as Film, Short, Outfit and Story always are: Settings → ComfyUI → Engine for Generate & Video applies to Generate, Video and Compose.'
    );
    const post = read('../../hooks/prompt-result/queue-single-post-prompt.ts');
    assert.match(post, /comfyOnlyTakeNote\(input\.pageTool, engineSettings\.engine\)/);
    // The section the path names is that title, in the ComfyUI tab.
    assert.match(
      read('../../components/settings/panels/SettingsInferenceEnginePanel.tsx'),
      /APP_HAS_PLAY \? UI_LABELS\.engineSection/
    );
    assert.match(read('../../components/settings/tabs/SettingsComfyUiTab.tsx'), /SettingsInferenceEnginePanel/);
  });
});
