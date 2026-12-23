/**
 * An upload that needs the adult check is marked on the server before its kept copy is written,
 * so the copy is never served before the check passes it (2026-12-06).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { closeStudioDb } from '../sqlite/studio-db';
import { holdGalleryEntryOnServer, isGalleryEntryIdHidden, upsertGalleryEntries } from '../sqlite/gallery';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { serverPassesEveryAsk } from '../adult/server-release-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('uploads held for the adult check', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-upload-hold-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function upload(id: string, hold: boolean) {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#888' } })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append('kind', 'original');
    form.append('galleryEntryId', id);
    if (hold) form.append('adultHold', 'pending');
    form.append('file', new File([new Uint8Array(png)], 'holiday.png', { type: 'image/png' }));
    const { POST } = await import('../../app/api/gallery/media/persist/route');
    const response = await POST(
      new Request('http://app/api/gallery/media/persist', { method: 'POST', body: form })
    );
    assert.equal(response.status, 200);
  }
  async function served(id: string, variant: 'original' | 'thumb') {
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    const response = await GET(
      new Request(`http://app/api/gallery/media/${id}?variant=${variant}`),
      { params: Promise.resolve({ id }) }
    );
    return response.status;
  }

  it('a held upload is held on the server before the browser syncs: its owner only, withheld nobody', async () => {
    await upload('up-held', true);
    assert.equal(isGalleryEntryIdHidden('', 'up-held'), true);
    // Pending: served to its owner only (the user, 2026-12-06) — sign-in off, the local user;
    // another user's request is refused (adult-seal.test.ts, the readers' rule per user).
    assert.equal(await served('up-held', 'original'), 200);
    // The check withholds it: served to nobody.
    upsertGalleryEntries('', [
      {
        id: 'up-held',
        promptId: 'upload-up-held',
        prompt: '',
        comfyUrl: '',
        status: 'completed',
        queuedAt: 1,
        images: [],
        adultCheck: { state: 'withheld', reason: 'not clearly adult', at: 2 },
      } as ComfyGalleryEntry,
    ]);
    assert.equal(await served('up-held', 'original'), 404);
    assert.equal(await served('up-held', 'thumb'), 404);
    // The browser's re-check passes it and syncs it: served.
    // P3: the page's pass asks the server, whose own check passes it (stood in).
    const undo = serverPassesEveryAsk();
    try {
      upsertGalleryEntries('', [
        {
          id: 'up-held',
          promptId: 'upload-up-held',
          prompt: 'holiday',
          comfyUrl: '',
          status: 'completed',
          queuedAt: 1,
          images: [{ filename: 'holiday.png', subfolder: '', type: 'output' }],
          adultCheck: { state: 'passed', reason: 'no people shown', at: 2 },
        } as ComfyGalleryEntry,
      ]);
    } finally {
      undo();
    }
    assert.equal(await served('up-held', 'original'), 200);
  });

  it('an upload that needs no check is served as before', async () => {
    await upload('up-plain', false);
    assert.equal(await served('up-plain', 'original'), 200);
  });

  it('the hold never replaces a row already there', () => {
    upsertGalleryEntries('', [
      {
        id: 'kept',
        promptId: 'p',
        prompt: 'a lighthouse',
        comfyUrl: '',
        status: 'completed',
        queuedAt: 1,
        images: [],
      } as ComfyGalleryEntry,
    ]);
    holdGalleryEntryOnServer('', 'kept');
    assert.equal(isGalleryEntryIdHidden('', 'kept'), false);
  });

  it('the browser asks for the hold when it persists a held upload', async () => {
    const { persistGalleryOriginal } = await import('./media-client');
    const g = globalThis as { window?: unknown; fetch: typeof fetch };
    const originalWindow = g.window;
    const originalFetch = g.fetch;
    const sent: FormData[] = [];
    g.window = {};
    g.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent.push(init?.body as FormData);
      return Response.json({ url: '/api/gallery/media/x', originalUrl: '/x', originalPath: 'p' });
    }) as typeof fetch;
    try {
      const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });
      await persistGalleryOriginal('x', file, { adultHold: true });
      await persistGalleryOriginal('y', file);
      await persistGalleryOriginal('z', file, { madeFrom: { url: '/from?a=1', entryId: 'still' } });
      await persistGalleryOriginal('w', file, { madeFrom: { url: 'data:image/png;base64,AA' } });
    } finally {
      g.window = originalWindow;
      g.fetch = originalFetch;
    }
    assert.equal(sent[0]!.get('adultHold'), 'pending');
    assert.equal(sent[1]!.get('adultHold'), null);
    // What it was made from, when it has an address or an entry.
    const from = sent.map(form => [form.get('madeFromUrl'), form.get('madeFromEntryId')]);
    assert.deepEqual(from.slice(1), [
      [null, null],
      ['/from?a=1', 'still'],
      [null, null],
    ]);
  });

  it('a photo kept in the Gallery because its story is gone: held, and linked to its source (#741)', async () => {
    const { importLocalImagesToGallery } = await import('./local-import');
    const g = globalThis as { fetch: typeof fetch };
    const originalFetch = g.fetch;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const store = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: Object.assign(new EventTarget(), { localStorage: store, sessionStorage: store }),
    });
    const sent: FormData[] = [];
    g.fetch = (async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/media/persist')) sent.push(init?.body as FormData);
      return Response.json({ url: '/x', originalUrl: '/x', originalPath: 'p' });
    }) as typeof fetch;
    try {
      const file = () => new File([new Uint8Array([1, 2])], 'cut.png', { type: 'image/png' });
      const linked = await importLocalImagesToGallery([file()], { madeFromUrl: '/photo?a=1' });
      await importLocalImagesToGallery([file()], { madeFromUrl: 'blob:http://app/1' });
      assert.equal(linked.imported, 1);
      assert.ok(linked.entries[0]?.adultCheck, 'waits for its check in the Gallery too');
    } finally {
      g.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else delete (globalThis as { window?: unknown }).window;
    }
    assert.deepEqual(
      sent.map(form => [form.get('adultHold'), form.get('madeFromUrl')]),
      [
        ['pending', '/photo?a=1'],
        ['pending', null],
      ]
    );
  });
});
