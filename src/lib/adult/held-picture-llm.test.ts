/**
 * The user, 2026-12-08: the adult check uses only the server's LLM settings — never a provider,
 * address, key or model from the page — and a withheld, pending or unchecked picture is never
 * sent to any provider the server isn't configured to use. Every route that sends a picture to an
 * LLM is asked here, against a stand-in LLM server and a stand-in OpenRouter (global fetch).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
// Image → Prompt and ControlNet answer only in Prompt Studio, which wraps these route files: asked
// here as it runs them (studio-only-route.test.ts has Castcut's answer).
mock.module('../server/studio-only-route', {
  namedExports: { studioOnlyRoute: <T>(handler: T) => handler },
});

import { closeStudioDb } from '../sqlite/studio-db';
import { markEntryConfirmed } from './server-verdict-server';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { resetAdultHeldRegisterCache } from '../sqlite/adult-held';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import type { GalleryAdultCheckState } from '../gallery/adult-check';
import { heldPictureAmong, llmForPictures } from './held-picture-llm-server';
import { parseLlmRequestOptions, serverOwnLlmOptions } from '../llm/request-options';

const SERVER_LLM = 'http://server-llm.test/v1';
const PAGE = {
  llmProvider: 'openrouter',
  llmApiKey: 'sk-page-key',
  llmVisionModel: 'page/vision-model',
  llmModel: 'page/text-model',
};

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const png = (background: string) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();
const dataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;
const view = (id: string) => `/api/comfyui/view?filename=${id}.png&subfolder=&type=output`;

function entry(id: string, state: GalleryAdultCheckState, bytes?: Buffer): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `photo ${id}`,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    adultCheck: { state, at: 1, ...(bytes ? { sha256: sha(bytes) } : {}) },
  } as ComfyGalleryEntry;
}

/** Where each LLM call went: the host, the model asked for, and the key sent. */
type Sent = { host: string; model?: string; auth?: string };
let sent: Sent[] = [];
let reply = 'yes';
const realFetch = globalThis.fetch;

function standInFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  if (url.host === 'server-llm.test' || url.host === 'openrouter.ai') {
    if (url.pathname.endsWith('/models')) {
      return Promise.resolve(Response.json({ data: [{ id: 'server-vision' }] }));
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
    const headers = new Headers(init?.headers);
    sent.push({
      host: url.host,
      ...(body.model ? { model: body.model } : {}),
      ...(headers.get('authorization') ? { auth: headers.get('authorization')! } : {}),
    });
    return Promise.resolve(
      Response.json({ choices: [{ message: { role: 'assistant', content: reply } }] })
    );
  }
  return Promise.reject(new Error(`unexpected fetch: ${url.href}`));
}

const env = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  LLM_API_BASE_URL: process.env.LLM_API_BASE_URL,
  LLM_VISION_MODEL: process.env.LLM_VISION_MODEL,
  LLM_MODEL: process.env.LLM_MODEL,
  LLM_API_KEY: process.env.LLM_API_KEY,
  LLM_ENABLED: process.env.LLM_ENABLED,
};
let tempDir = '';
let held: Buffer;
let heldWithheld: Buffer;
let passed: Buffer;
let plain: Buffer;

before(async () => {
  held = await png('#a00');
  heldWithheld = await png('#0a0');
  passed = await png('#00a');
  plain = await png('#888');
});

beforeEach(() => {
  closeStudioDb();
  resetAdultHeldRegisterCache();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-held-llm-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.LLM_API_BASE_URL = SERVER_LLM;
  process.env.LLM_VISION_MODEL = 'server-vision';
  process.env.LLM_MODEL = 'server-text';
  process.env.LLM_API_KEY = 'server-key';
  delete process.env.LLM_ENABLED;
  upsertGalleryEntries('', [
    entry('wait', 'pending', held),
    entry('gone', 'withheld', heldWithheld),
    entry('old', 'unchecked'),
    entry('ok', 'passed', passed),
  ]);
  // The server's own check confirmed the passed picture (P3: a page's pass alone holds it).
  markEntryConfirmed('', 'ok', createHash('sha256').update(passed).digest('hex'));
  resetAdultHeldRegisterCache();
  sent = [];
  reply = 'yes';
  globalThis.fetch = standInFetch as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  closeStudioDb();
  resetAdultHeldRegisterCache();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

after(() => {
  globalThis.fetch = realFetch;
});

const hosts = () => [...new Set(sent.map(call => call.host))];
const post = (url: string, body: unknown) =>
  new Request(`http://castcut.test${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('which pictures are held (heldPictureAmong)', () => {
  it('pending, withheld and unchecked are held — by bytes, file, job or kept copy', () => {
    assert.equal(heldPictureAmong([dataUrl(held)]), true, 'pending, by its bytes');
    assert.equal(heldPictureAmong([held]), true, 'pending, raw bytes');
    assert.equal(heldPictureAmong([held.toString('base64')]), true, 'pending, bare base64');
    assert.equal(heldPictureAmong([dataUrl(heldWithheld)]), true, 'withheld, by its bytes');
    assert.equal(heldPictureAmong([view('wait')]), true, 'pending, by its file');
    assert.equal(heldPictureAmong([view('old')]), true, 'unchecked, by its file');
    assert.equal(heldPictureAmong(['/api/gallery/media/gone?index=0']), true, 'kept copy');
    assert.equal(heldPictureAmong([{ promptId: 'p-wait' }]), true, 'by its job');
  });
  it('passed and unmarked pictures are not', () => {
    assert.equal(heldPictureAmong([dataUrl(passed), dataUrl(plain), view('ok'), null]), false);
    assert.equal(heldPictureAmong([]), false);
  });
});

describe('llmForPictures', () => {
  const page = parseLlmRequestOptions(PAGE);
  it("a held picture: the server's own LLM — no provider, key or model from the page", () => {
    assert.deepEqual(llmForPictures(page, [dataUrl(held)]), {});
    assert.deepEqual(
      llmForPictures({ ...page, llmEnabled: false, temperature: 0.2 }, [view('gone')]),
      { llmEnabled: false, temperature: 0.2 }
    );
  });
  it("an ordinary picture keeps the page's pick (unchanged)", () => {
    assert.equal(llmForPictures(page, [dataUrl(plain)]), page);
    assert.equal(llmForPictures(page, [dataUrl(passed)]), page);
  });
  it('the page already on the server LLM: unchanged, nothing looked up', () => {
    const server = parseLlmRequestOptions({ llmVisionModel: 'server-vision-2' });
    const index = {
      size: 1,
      held: () => true,
      heldBy: () => null,
      state: () => {
        throw new Error('not asked');
      },
    };
    assert.equal(llmForPictures(server, [dataUrl(held)], null, { index }), server);
  });
  it('serverOwnLlmOptions keeps only what sends nothing anywhere', () => {
    assert.deepEqual(serverOwnLlmOptions(page), {});
    assert.deepEqual(serverOwnLlmOptions({ ...page, llmEnabled: true }), {});
  });
});

describe("the adult check: the server's LLM only, whatever the page sends", () => {
  it('askAdultAppearanceVision ignores the provider, key and vision model it is given', async () => {
    reply = '{"answer":"yes","confidence":97,"youngestAge":30,"people":1}';
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    const result = await askAdultAppearanceVision({
      imageDataUrl: dataUrl(plain),
      llm: parseLlmRequestOptions(PAGE),
    });
    assert.equal(result.available, true);
    assert.deepEqual(sent, [{ host: 'server-llm.test', model: 'server-vision', auth: 'Bearer server-key' }]);
  });
  it('the page turning the LLM off still sends nothing (withheld, as before)', async () => {
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    const result = await askAdultAppearanceVision({
      imageDataUrl: dataUrl(plain),
      llm: parseLlmRequestOptions({ ...PAGE, llmEnabled: false }),
    });
    assert.deepEqual([result.available, result.why], [false, 'the LLM is off']);
    assert.deepEqual(sent, []);
  });
  it('LLM_ENABLED=false on the server: a page provider no longer turns the check on', async () => {
    process.env.LLM_ENABLED = 'false';
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    const result = await askAdultAppearanceVision({
      imageDataUrl: dataUrl(plain),
      llm: parseLlmRequestOptions(PAGE),
    });
    assert.equal(result.available, false);
    assert.deepEqual(sent, []);
  });
  it('POST /api/adult-check with an image and a page provider: asked on the server LLM', async () => {
    reply = '{"answer":"yes","confidence":97,"youngestAge":30,"people":1}';
    const { POST } = await import('../../app/api/adult-check/route');
    const response = await POST(post('/api/adult-check', { image: dataUrl(held), ...PAGE }));
    assert.equal(response.status, 200);
    assert.deepEqual(hosts(), ['server-llm.test']);
    assert.ok(sent.every(call => call.model === 'server-vision' && call.auth === 'Bearer server-key'));
  });
  it("POST /api/adult-check with a held kept copy (durableUrl): never the page's provider", async () => {
    // The kept copy of the pending entry, written as the persist route writes it.
    const form = new FormData();
    form.append('kind', 'original');
    form.append('galleryEntryId', 'wait');
    form.append('adultHold', 'pending');
    form.append('file', new File([new Uint8Array(held)], 'wait.png', { type: 'image/png' }));
    const persist = await import('../../app/api/gallery/media/persist/route');
    const stored = await persist.POST(
      new Request('http://castcut.test/api/gallery/media/persist', { method: 'POST', body: form })
    );
    assert.equal(stored.status, 200);
    reply = '{"answer":"yes","confidence":97,"youngestAge":30,"people":1}';
    const { POST } = await import('../../app/api/adult-check/route');
    const response = await POST(
      post('/api/adult-check', { durableUrl: '/api/gallery/media/wait', ...PAGE })
    );
    assert.equal(response.status, 200);
    assert.ok(sent.length > 0, 'the kept copy was read and asked about');
    assert.deepEqual(hosts(), ['server-llm.test']);
  });
});

/** Each route that sends a still to a vision model, with the body it needs. */
const STILL_ROUTES: Array<{
  name: string;
  load: () => Promise<{ POST: (request: Request) => Promise<Response> }>;
  body: (image: string) => Record<string, unknown>;
  /** What the stand-in answers, when the route needs more than "yes" to go on. */
  reply?: string;
}> = [
  {
    name: '/api/outfit-check',
    load: () => import('../../app/api/outfit-check/route'),
    body: image => ({ image, outfit: 'a red dress', wearer: 'woman' }),
  },
  {
    name: '/api/marks-check',
    load: () => import('../../app/api/marks-check/route'),
    body: image => ({ image }),
  },
  {
    name: '/api/footwear-check',
    load: () => import('../../app/api/footwear-check/route'),
    body: image => ({ image, shoeWords: 'red heels' }),
  },
  {
    name: '/api/pose-gesture',
    load: () => import('../../app/api/pose-gesture/route'),
    body: image => ({ image, realism: true }),
  },
  {
    name: '/api/play-slot-review',
    load: () => import('../../app/api/play-slot-review/route'),
    body: image => ({ image }),
  },
  {
    name: '/api/vision-scan',
    load: () => import('../../app/api/vision-scan/route'),
    body: image => ({ image, purpose: 'inpaint' }),
  },
  {
    name: '/api/image-prompt',
    load: () => import('../../app/api/image-prompt/route'),
    body: image => ({ image }),
  },
  {
    name: '/api/refine',
    load: () => import('../../app/api/refine/route'),
    body: image => ({ image, action: 'scan' }),
  },
  {
    name: '/api/video-prompt',
    load: () => import('../../app/api/video-prompt/route'),
    body: image => ({ image, action: 'scan' }),
  },
  {
    name: '/api/controlnet',
    load: () => import('../../app/api/controlnet/route'),
    body: image => ({ image, mode: 'canny' }),
  },
  {
    name: '/api/gallery/caption',
    load: () => import('../../app/api/gallery/caption/route'),
    body: imageDataUrl => ({ imageDataUrl }),
  },
  {
    name: '/api/gallery/vision-review',
    load: () => import('../../app/api/gallery/vision-review/route'),
    body: imageDataUrl => ({ imageDataUrl, prompt: 'a portrait' }),
  },
  {
    // Words it can't read itself: the text model is asked as well, after the pictures.
    name: '/api/compose/transfer-scan',
    load: () => import('../../app/api/compose/transfer-scan/route'),
    body: image => ({
      images: [
        { index: 1, image },
        { index: 2, image },
      ],
      instruction: 'Make her look like Image 2',
    }),
    reply: '{"place":"white kitchen"}',
  },
];

describe('every other route that sends a still to an LLM', () => {
  for (const route of STILL_ROUTES) {
    it(`${route.name}: a held still goes to the server LLM only; an ordinary one to the page's pick`, async () => {
      reply = route.reply ?? 'yes';
      const { POST } = await route.load();
      for (const picture of [held, heldWithheld]) {
        sent = [];
        await POST(post(route.name, { ...route.body(dataUrl(picture)), ...PAGE }));
        assert.ok(sent.length > 0, `${route.name} asked nothing`);
        assert.deepEqual(hosts(), ['server-llm.test'], `${route.name}: held still`);
        assert.ok(
          sent.every(call => call.auth !== 'Bearer sk-page-key' && call.model !== 'page/vision-model'),
          `${route.name}: the page's key or model was used`
        );
      }
      sent = [];
      await POST(post(route.name, { ...route.body(dataUrl(plain)), ...PAGE }));
      assert.deepEqual(hosts(), ['openrouter.ai'], `${route.name}: ordinary still, page provider`);
    });
  }
});

describe('pictures read on the server by address', () => {
  it("the room check: a held take is compared on the server's LLM", async () => {
    reply = 'SAME: yes';
    const { askSameRoom } = await import('../still/room-server');
    const io = {
      loadBlob: async (urls: string[]) =>
        new Blob([new Uint8Array(urls[0]!.includes('wait') ? held : plain)], { type: 'image/png' }),
    };
    const page = parseLlmRequestOptions(PAGE);
    await askSameRoom({ io, referenceUrl: view('place'), imageUrl: view('wait'), llm: page });
    assert.deepEqual(hosts(), ['server-llm.test']);
    sent = [];
    await askSameRoom({ io, referenceUrl: view('place'), imageUrl: view('fresh'), llm: page });
    assert.deepEqual(hosts(), ['openrouter.ai'], 'an ordinary take: unchanged');
  });
});
