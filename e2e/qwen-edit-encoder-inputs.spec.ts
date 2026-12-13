import { test, expect, request as apiRequest, type Page } from '@playwright/test';
import { ensureAuthenticated, e2eApiHeaders } from './helpers/auth';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, startFakeComfyUi, undeclaredLinkedInput } from './helpers/fake-comfyui';

/**
 * A still whose edit encoder had a fourth picture linked failed at ComfyUI with
 * "TextEncodeQwenImageEditPlus.execute() got an unexpected keyword argument 'image4'": ComfyUI
 * passes every linked input to execute(), and Edit 2511 / Rapid's encoder declares image1–image3.
 * The stand-in fails such a job the same way. The app queues only the inputs the encoder declares
 * (its ReferenceLatent still carries the picture); Qwen-Image 2.1's encoder keeps all its pictures.
 */

test.describe.configure({ mode: 'serial' });

let fake: Awaited<ReturnType<typeof startFakeComfyUi>>;
test.beforeAll(async () => {
  fake = await startFakeComfyUi({ renderMs: 300, port: Number(new URL(FAKE_COMFY_URL).port) });
});
test.afterAll(async () => {
  await fake?.close();
});

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

/** A finished graph (queued as it is) whose encoder links `slots` pictures. */
function stillGraph(encoder: Record<string, unknown>): Record<string, unknown> {
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'm.safetensors' } },
    '2': { class_type: 'EmptyImage', inputs: { width: 64, height: 64, batch_size: 1, color: 0 } },
    '3': { class_type: 'VAEEncode', inputs: { pixels: ['2', 0], vae: ['1', 2] } },
    '4': encoder,
    '5': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['3', 0] } },
    '6': { class_type: 'EmptySD3LatentImage', inputs: { width: 64, height: 64, batch_size: 1 } },
    '7': {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0],
        positive: ['5', 0],
        negative: ['5', 0],
        latent_image: ['6', 0],
        seed: 1,
        steps: 4,
        cfg: 1,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1,
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['1', 2] } },
    '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'castcut' } },
  };
}

/** Queue a finished graph through the app and wait for its end; the stand-in's copy and status. */
async function queueGraph(page: Page, graph: Record<string, unknown>) {
  const origin = test.info().project.use.baseURL!;
  const fresh = await apiRequest.newContext({
    baseURL: origin,
    storageState: await page.context().storageState(),
    extraHTTPHeaders: e2eApiHeaders(),
  });
  try {
    const response = await fresh.post('/api/comfyui', {
      headers: { origin },
      data: {
        prompt: 'three people in the bedroom doorway',
        model: 'qwen-image-edit-2511',
        comfy: { workflowJson: JSON.stringify(graph), workflowFinal: true },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const { promptId } = (await response.json()) as { promptId: string };
    let status = '';
    await expect
      .poll(
        async () => {
          status =
            ((await (
              await fresh.get(`/api/comfyui/status?promptId=${promptId}`, { headers: { origin } })
            ).json()) as { status?: string }).status ?? '';
          return ['completed', 'error'].includes(status);
        },
        { timeout: 30_000 }
      )
      .toBe(true);
    const job = fake.jobs.find(entry => entry.id === promptId);
    return { status, prompt: job?.prompt as Record<string, { inputs: Record<string, unknown> }> };
  } finally {
    await fresh.dispose();
  }
}

test('the stand-in fails a link on an input the encoder lacks, as ComfyUI does', () => {
  expect(
    undeclaredLinkedInput({
      '4': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { image4: ['2', 0] } },
    })
  ).toBe("TextEncodeQwenImageEditPlus.execute() got an unexpected keyword argument 'image4'");
});

test('Edit 2511: a fourth picture on the encoder no longer fails the take', async ({ page }) => {
  const { status, prompt } = await queueGraph(
    page,
    stillGraph({
      class_type: 'TextEncodeQwenImageEditPlus',
      inputs: {
        clip: ['1', 1],
        prompt: 'Image 4 is the room',
        image1: ['2', 0],
        image2: ['2', 0],
        image3: ['2', 0],
        image4: ['2', 0],
      },
    })
  );
  expect(status).toBe('completed');
  const encoder = prompt['4']!.inputs;
  expect(Object.keys(encoder).filter(key => /^image\d+$/.test(key))).toEqual([
    'image1',
    'image2',
    'image3',
  ]);
  // The picture still reaches the sampler through its reference latent.
  expect(prompt['5']!.inputs.latent).toEqual(['3', 0]);
});

test('Qwen-Image 2.1: the fifth picture (a room photo) still reaches its encoder', async ({
  page,
}) => {
  const { status, prompt } = await queueGraph(
    page,
    stillGraph({
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['1', 1],
        prompt: 'the room in <image5>',
        negative_prompt: '',
        resolution: 1024,
        'images.image_1': ['2', 0],
        'images.image_2': ['2', 0],
        'images.image_3': ['2', 0],
        'images.image_4': ['2', 0],
        'images.image_5': ['2', 0],
      },
    })
  );
  expect(status).toBe('completed');
  expect(
    Object.values(prompt).some(node => (node.inputs ?? {})['images.image_5'] !== undefined)
  ).toBe(true);
});
