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
    const { promptId, queueNotes } = (await response.json()) as {
      promptId: string;
      queueNotes?: string[];
    };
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
    return {
      status,
      queueNotes: queueNotes ?? [],
      prompt: job?.prompt as Record<string, { inputs: Record<string, unknown> }>,
    };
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

/** The encoder's picture inputs as the stand-in received them. */
const encoderSlots = (prompt: Record<string, { inputs: Record<string, unknown> }>) =>
  Object.keys(prompt['4']!.inputs).filter(key => /^image\d+$/.test(key));

/** An Edit Plus encoder with `count` pictures linked. */
const editEncoder = (count: number) => ({
  class_type: 'TextEncodeQwenImageEditPlus',
  inputs: {
    clip: ['1', 1],
    prompt: 'Image 4 is the room',
    ...Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`image${index + 1}`, ['2', 0]])
    ),
  },
});

/** What the stand-in's /object_info answers from now on, read fresh by the app's server. */
async function installDeclares(page: Page, objectInfo: Record<string, unknown> | null) {
  fake.setObjectInfo(objectInfo);
  const origin = test.info().project.use.baseURL!;
  await page.request.get(`/api/comfyui/object-info?forceRefresh=1`, { headers: { origin } });
}

test('Edit 2511: a fourth picture on the encoder no longer fails the take', async ({ page }) => {
  // Reset any node list an earlier spec left cached on the server (#1008).
  await installDeclares(page, null);
  const { status, prompt, queueNotes } = await queueGraph(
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
  // … and the queue answer says so (no node list here: the limit was taken as core's).
  expect(queueNotes).toEqual([expect.stringMatching(/^Image 4 .*assumed to read 3 pictures; ComfyUI didn’t report its limit\.$/)]);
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
  // On the core node or, where ComfyUI lists the Castcut pack's, its cfg-1 encode (image_5).
  expect(
    Object.values(prompt).some(node => {
      const inputs = node.inputs ?? {};
      return inputs['images.image_5'] !== undefined || inputs.image_5 !== undefined;
    })
  ).toBe(true);
});

test('the limit is the install’s: its node list read, image4 kept where it is declared', async ({
  page,
}) => {
  // ComfyUI's own node: image1–image3 (the stand-in's repo node list declares them).
  await installDeclares(page, {});
  try {
    const core = await queueGraph(page, stillGraph(editEncoder(4)));
    expect(core.status).toBe('completed');
    expect(encoderSlots(core.prompt)).toEqual(['image1', 'image2', 'image3']);
    expect(core.queueNotes).toEqual([
      expect.stringMatching(/^Image 4 .*the edit model here reads 3 pictures\.$/),
    ]);

    // An install whose encoder takes four: image4 stays, only image5 comes off.
    await installDeclares(page, {
      TextEncodeQwenImageEditPlus: {
        input: {
          required: { clip: ['CLIP'], prompt: ['STRING'] },
          optional: Object.fromEntries(
            ['vae', 'image1', 'image2', 'image3', 'image4'].map(name => [name, ['*']])
          ),
        },
        output: ['CONDITIONING'],
      },
    });
    const wider = await queueGraph(page, stillGraph(editEncoder(5)));
    expect(wider.status).toBe('completed');
    expect(encoderSlots(wider.prompt)).toEqual(['image1', 'image2', 'image3', 'image4']);
    expect(wider.queueNotes).toEqual([expect.stringMatching(/^Image 5 .*the edit model here reads 4 pictures\.$/)]);
  } finally {
    await installDeclares(page, null);
  }
});
