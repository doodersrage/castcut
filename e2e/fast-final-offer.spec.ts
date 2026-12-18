import { test, expect, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiGet } from './helpers/read-retry';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, startFakeComfyUi } from './helpers/fake-comfyui';

/**
 * The fast Final (Fibo 2.0) is offered once ComfyUI's inventory has it, without a reload (#116: a
 * fresh install's Scene didn't offer Fibo; the panel read ComfyUI's inventory only once). The run
 * panel asks again while the inventory can't be read or lacks Fibo, and says when it can't be
 * read, with a Retry.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-fast-final';
/** The stand-in on the test server's own ComfyUI address (the page reads the server's default). */
const ON_SERVER_ADDRESS = { port: Number(new URL(FAKE_COMFY_URL).port) };

const loader = (input: string, files: string[]) => ({
  input: { required: { [input]: [files] } },
  output: [],
});

/** Edit 2511 only: ComfyUI before Fibo's files are there. */
const WITHOUT_FIBO = {
  UNETLoader: loader('unet_name', ['qwen_image_edit_2511_fp8mixed.safetensors']),
  VAELoader: loader('vae_name', ['qwen_image_vae.safetensors']),
  CLIPLoader: {
    input: {
      required: {
        clip_name: [['qwen_2.5_vl_7b_fp8_scaled.safetensors']],
        type: [['stable_diffusion', 'qwen_image']],
      },
    },
    output: [],
  },
};

/** With Fibo 2.0 on ComfyUI's built-in route: its file, the Qwen3-VL 4B encoder, the FLUX.2 VAE. */
const WITH_FIBO = {
  UNETLoader: loader('unet_name', [
    'qwen_image_edit_2511_fp8mixed.safetensors',
    'fibo2_edit_turbo_bf16.safetensors',
  ]),
  VAELoader: loader('vae_name', ['qwen_image_vae.safetensors', 'flux2-vae.safetensors']),
  CLIPLoader: {
    input: {
      required: {
        clip_name: [
          ['qwen_2.5_vl_7b_fp8_scaled.safetensors', 'qwen3vl_4b_int8_convrot.safetensors'],
        ],
        type: [['stable_diffusion', 'qwen_image', 'fibo2']],
      },
    },
    output: [],
  },
};

async function openFinalRun(page: Page, comfyUrl: string) {
  const at = Date.now();
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [
          {
            id: CAST,
            name: 'Fast Final',
            version: 1,
            updatedAt: at,
            descriptor: 'a woman in her thirties with short dark hair',
            traits: { sex: 'woman' },
            ipAdapter: { imageFilename: 'e2e-fast-final.png', imageUrl: '/icon.svg' },
          },
        ],
        removedIds: [],
      },
      comfyUi: { apiUrl: comfyUrl },
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [
            {
              id: 'ff-1',
              castId: CAST,
              name: 'Kitchen',
              slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
              dayMood: 'everyday',
              takes: [],
              createdAt: at,
              updatedAt: at,
            },
          ],
          activeSceneId: 'ff-1',
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          run: {
            id: 'run-ff',
            castId: CAST,
            label: 'Final run',
            items: [{ sceneId: 'ff-1', include: true }],
            maxTakes: 4,
            maxMinutes: 60,
            skipKept: true,
            onServer: true,
            tier: 'final',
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
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-run-state')).toBeVisible({ timeout: 60_000 });
}

test('the fast Final appears once ComfyUI lists Fibo, without a reload', async ({ page }) => {
  test.setTimeout(150_000);
  const fake = await startFakeComfyUi({ ...ON_SERVER_ADDRESS, objectInfo: WITHOUT_FIBO });
  try {
    const read = page.waitForResponse(
      response => response.url().includes('/api/comfyui/object-info') && response.ok(),
      { timeout: 90_000 }
    );
    await openFinalRun(page, FAKE_COMFY_URL);
    await read;
    // The inventory was read (Edit 2511 only): nothing to offer, and nothing said about it.
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId('scene-run-final-engine-fibo')).toHaveCount(0);
    await expect(page.getByTestId('scene-run-inventory-unreadable')).toHaveCount(0);
    // Fibo's files arrive: the panel's next ask (15 s on) offers it.
    fake.setObjectInfo(WITH_FIBO);
    await expect(page.getByTestId('scene-run-final-engine-fibo')).toBeVisible({ timeout: 60_000 });
  } finally {
    await fake.close();
  }
});

test("ComfyUI's models unreadable: said on the page, and Retry offers Fibo", async ({ page }) => {
  test.setTimeout(150_000);
  const fake = await startFakeComfyUi({ ...ON_SERVER_ADDRESS, objectInfo: WITHOUT_FIBO });
  try {
    // The server keeps ComfyUI's list for 5 minutes (another test's list with Fibo included):
    // read afresh now, without Fibo, so the page's first read can't already offer it.
    const refreshed = await apiGet(page.request, '/api/comfyui/object-info?forceRefresh=1', {
      headers: e2eApiHeaders(),
    });
    expect(((await refreshed.json()) as { models?: unknown }).models).toBeTruthy();
    // Then ComfyUI's list can't be read: the page's next read (15 s on) says so.
    fake.setObjectInfoFails(true);
    await openFinalRun(page, FAKE_COMFY_URL);
    const unreadable = page.getByTestId('scene-run-inventory-unreadable');
    await expect(unreadable).toContainText("Couldn't read ComfyUI's models", { timeout: 60_000 });
    await expect(page.getByTestId('scene-run-final-engine-fibo')).toHaveCount(0);
    fake.setObjectInfo(WITH_FIBO);
    fake.setObjectInfoFails(false);
    // From the keyboard: Retry takes focus and Enter asks again.
    const retry = page.getByTestId('scene-run-inventory-retry');
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('scene-run-final-engine-fibo')).toBeVisible({ timeout: 30_000 });
    await expect(unreadable).toHaveCount(0);
  } finally {
    await fake.close();
  }
});
