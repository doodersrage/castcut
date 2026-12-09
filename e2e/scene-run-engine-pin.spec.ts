import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { allowOnTestServer, startFakeComfyUi } from './helpers/fake-comfyui';

/**
 * A run over Scenes each pinned to an engine ("Engine for this shot") renders each on its own
 * engine. 2026-11-12, castcut-s12: a run over Scenes pinned to Edit 2511 rendered every take on
 * Qwen-Image 2.1 Turbo — the install's default — 25 of 25.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-run-pin';



test('a run renders each Scene on the engine it is pinned to', async ({ page }) => {
  // Every run renders on the server (Script brief item 6), against this fake ComfyUI.
  // This machine's inventory (Edit 2511 as its fp8 build, Qwen-Image 2.1 Turbo), as ComfyUI lists it.
  const loader = (input: string, files: string[]) => ({
    input: { required: { [input]: [files] } },
    output: [],
  });
  const node = { input: { required: {} }, output: [] };
  const fake = await startFakeComfyUi({
    renderMs: 300,
    objectInfo: {
      UNETLoader: loader('unet_name', [
        'qwen_image_edit_2511_fp8mixed.safetensors',
        'qwen_image_2.1_turbo_int8_convrot.safetensors',
      ]),
      VAELoader: loader('vae_name', [
        'qwen_image_vae.safetensors',
        'qwen_image_2.1_vae_bf16.safetensors',
      ]),
      CLIPLoader: loader('clip_name', [
        'qwen_2.5_vl_7b_fp8_scaled.safetensors',
        'qwen3vl_8b_int8_convrot.safetensors',
      ]),
      LoraLoaderModelOnly: loader('lora_name', [
        'Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors',
      ]),
      CheckpointLoaderSimple: loader('ckpt_name', []),
      LoadImage: node,
      SaveImage: node,
      TextEncodeQwenImageEditPlus: node,
      TextEncodeQwenImage21: node,
      QwenImage21Cache: node,
    },
  });
  await allowOnTestServer(page, fake.url);
  const scene = (id: string, name: string, engine: string, at: number) => ({
    id,
    castId: CAST,
    name,
    slot: {
      id: 'morning',
      label: 'Morning',
      location: 'kitchen',
      sceneHints: 'pours coffee',
      engine,
    },
    dayMood: 'everyday',
    takes: [],
    createdAt: at,
    updatedAt: at,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [
          {
            id: CAST,
            name: 'Run Pin',
            version: 1,
            updatedAt: Date.now(),
            descriptor: 'a woman in her thirties with short dark hair',
            traits: { sex: 'woman' },
            ipAdapter: { imageFilename: 'e2e-run-pin.png', imageUrl: '/icon.svg' },
          },
        ],
        removedIds: [],
      },
      comfyUi: { apiUrl: fake.url },
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [
            scene('pin-2511', 'On 2511', 'qwen-edit-2511', 3),
            scene('pin-21', 'On 2.1', 'qwen-image-2.1', 4),
          ],
          activeSceneId: 'pin-2511',
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          run: {
            id: 'run-pin',
            castId: CAST,
            label: 'Pinned run',
            items: [
              { sceneId: 'pin-2511', include: true },
              { sceneId: 'pin-21', include: true },
            ],
            maxTakes: 8,
            maxMinutes: 60,
            skipKept: true,
            onServer: true,
            state: 'prepared',
            position: 0,
            log: [],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      },
    },
    { once: true }
  );
  try {
    await gotoStable(page, `/script?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-run-state')).toContainText('Ready · 0 of 2 done', {
      timeout: 60_000,
    });
    await page.getByTestId('scene-run-start').click();
    await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
      timeout: 120_000,
    });
    // The graphs the server sent, stills only (no dress plate): each on its pinned engine.
    // Each still's model files (its UNet / checkpoint names), as the server sent them.
    const models = fake.jobs
      .filter(job => !/outfit try-on/i.test(job.text))
      .map(job =>
        [...job.text.matchAll(/"(?:unet_name|ckpt_name)":"([^"]+)"/g)].map(m => m[1]).join(',')
      )
      // The server's own utility graphs (finding a face, the checks) load no model: not stills.
      .filter(Boolean);
    expect(models).toHaveLength(2);
    expect(models[0]).toMatch(/2511/i);
    // 2.1 queues on the Rapid AIO edit graph, converted at runtime (resolveModelForQueueTool).
    expect(models[1]).toMatch(/2\.1|2_1|rapid/i);
    expect(models[1]).not.toMatch(/2511/i);
  } finally {
    await fake.close();
  }
});
