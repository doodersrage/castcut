/**
 * Every engine's view route gives the verdict /api/comfyui/view gives (adult-view-server.ts): a
 * withheld file goes to nobody, by its name's mark or by its content under another name; a held
 * one to its owner only (sign-in off: the local user), never kept in a shared cache.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

/** What each cloud engine has made, by file name. */
let outputs: Record<string, string> = {};
const ensureOutput = async (input: { filename: string }) => {
  const body = outputs[input.filename];
  return body === undefined ? null : { bytes: Buffer.from(body), mimeType: 'image/png' };
};
mock.module('@/lib/cloud/fal-client', { namedExports: { ensureFalOutput: ensureOutput } });
mock.module('@/lib/cloud/replicate-client', {
  namedExports: { ensureReplicateOutput: ensureOutput },
});
mock.module('@/lib/cloud/runway-client', { namedExports: { ensureRunwayOutput: ensureOutput } });
mock.module('@/lib/cloud/luma-client', { namedExports: { ensureLumaOutput: ensureOutput } });

import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import type { GalleryAdultCheckState } from './adult-check';

// Loaded after the mocks above (static imports would run first).
let galleryEntriesForSync: typeof import('./adult-check').galleryEntriesForSync;
let closeStudioDb: typeof import('../sqlite/studio-db').closeStudioDb;
let upsertGalleryEntries: typeof import('../sqlite/gallery').upsertGalleryEntries;
let resetAdultHeldRegisterCache: typeof import('../sqlite/adult-held').resetAdultHeldRegisterCache;
let resetAdultSealCaches: typeof import('./adult-seal-server').resetAdultSealCaches;
let putLlmImageOutput: typeof import('../llm/image-cache').putLlmImageOutput;
let recordEngineJobOwner: typeof import('../engine/engine-file-owner-server').recordEngineJobOwner;
before(async () => {
  ({ recordEngineJobOwner } = await import('../engine/engine-file-owner-server'));
  ({ galleryEntriesForSync } = await import('./adult-check'));
  ({ closeStudioDb } = await import('../sqlite/studio-db'));
  ({ upsertGalleryEntries } = await import('../sqlite/gallery'));
  ({ resetAdultHeldRegisterCache } = await import('../sqlite/adult-held'));
  ({ resetAdultSealCaches } = await import('./adult-seal-server'));
  ({ putLlmImageOutput } = await import('../llm/image-cache'));
});

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function entry(
  id: string,
  state: GalleryAdultCheckState,
  sha256?: string
): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: 'photo',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1_000,
    completedAt: 10_000,
    images: [{ filename: `${id}.png`, subfolder: 'sub', type: 'output' }],
    adultCheck: { state, at: 20_000, ...(sha256 ? { sha256 } : {}) },
  } as ComfyGalleryEntry;
}

type Get = (request: Request) => Promise<Response>;
const ROUTES: Array<{ engine: string; load: () => Promise<{ GET: Get }> }> = [
  { engine: 'fal', load: () => import('../../app/api/fal/view/route') },
  { engine: 'replicate', load: () => import('../../app/api/replicate/view/route') },
  { engine: 'runway', load: () => import('../../app/api/runway/view/route') },
  { engine: 'luma', load: () => import('../../app/api/luma/view/route') },
  { engine: 'grok', load: () => import('../../app/api/grok/view/route') },
  { engine: 'gemini', load: () => import('../../app/api/gemini/view/route') },
  { engine: 'openai', load: () => import('../../app/api/openai/view/route') },
  { engine: 'diffusers', load: () => import('../../app/api/diffusers/view/route') },
];

const WITHHELD = 'withheld picture bytes';

describe('engine view routes: the adult check', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  const realFetch = globalThis.fetch;
  let tempDir = '';
  beforeEach(async () => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    resetAdultSealCaches();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-view-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    outputs = {
      'gone.png': WITHHELD,
      'copy.png': WITHHELD,
      'wait.png': 'pending bytes',
      'plain.png': 'plain bytes',
    };
    for (const engine of ['grok', 'gemini', 'openai']) {
      for (const [filename, body] of Object.entries(outputs)) {
        putLlmImageOutput({
          engineId: engine,
          subfolder: 'sub',
          filename,
          bytes: Buffer.from(body),
          mimeType: 'image/png',
        });
      }
    }
    // The Diffusers engine (its default address, configured): answers its /v1/view by name.
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const body = outputs[url.searchParams.get('filename') ?? ''];
      return body === undefined
        ? new Response('nope', { status: 404 })
        : new Response(body, { headers: { 'content-type': 'image/png' } });
    }) as typeof fetch;
    upsertGalleryEntries(
      '',
      galleryEntriesForSync([entry('gone', 'withheld', sha(WITHHELD)), entry('wait', 'pending')])
    );
    // Each output's job on record (the local user's, as every job queued since owners are
    // recorded): this is about the adult marks; a file no one could be traced to is
    // untraced-egress.test.ts's.
    for (const route of ROUTES) {
      for (const filename of Object.keys(outputs)) {
        await recordEngineJobOwner(
          route.engine as Parameters<typeof recordEngineJobOwner>[0],
          filename.replace(/\.png$/, ''),
          ''
        );
      }
    }
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    closeStudioDb();
    resetAdultHeldRegisterCache();
    resetAdultSealCaches();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  for (const route of ROUTES) {
    it(`GET /api/${route.engine}/view: withheld refused by name and by content; pending private; others served`, async () => {
      const { GET } = await route.load();
      const view = (name: string) =>
        GET(
          new Request(
            `http://castcut.test/api/${route.engine}/view?filename=${name}&subfolder=sub&type=output`
          )
        );
      assert.equal((await view('gone.png')).status, 404, 'withheld, by name');
      assert.equal((await view('copy.png')).status, 404, 'the withheld bytes under another name');
      const pending = await view('wait.png');
      assert.equal(pending.status, 200, 'pending: its owner (sign-in off: the local user)');
      assert.equal(pending.headers.get('cache-control'), 'private, no-store');
      const plain = await view('plain.png');
      assert.equal(plain.status, 200);
      assert.equal(plain.headers.get('cache-control'), 'private, max-age=3600');
    });
  }
});
