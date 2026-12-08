/**
 * Issue #142 and the adult hold: a scene-master cut ComfyUI wrote before its page went away is
 * still linked to its held master (recordAdultHeldDerived), so the server won't send it out. Only
 * the reply becomes a quiet 499. The cut itself is mocked here; that a result already written is
 * returned after an abort (keepResultOnAbort) is tested in comfy-abandoned-request.test.ts.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Cut = { filename: string; subfolder: string; type: string };
type FakeInput = { signal?: AbortSignal; onOutput?: (image: Cut) => void };
/** What the mocked cut does: written outputs, then the page goes, then its result. */
let fakeCut: (input: FakeInput) => Promise<unknown> = async () => ({
  available: false,
  reason: 'unset',
});
mock.module('./scene-master-server', {
  namedExports: { cutShotFromMaster: (input: FakeInput) => fakeCut(input) },
});

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { galleryEntriesForSync } from '../gallery/adult-check';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { adultHeldIndexForUser, resetAdultHeldRegisterCache } from '../sqlite/adult-held';
import { ABANDONED_STATUS } from '../server/request-abandoned';

let POST: (request: Request) => Promise<Response>;
before(async () => {
  ({ POST } = await import('../../app/api/scene-master/route'));
});

const master: ComfyGalleryEntry = {
  id: 'master-1',
  promptId: 'p-master-1',
  prompt: 'Explicit scene master',
  comfyUrl: 'http://127.0.0.1:9',
  status: 'completed',
  queuedAt: 1000,
  completedAt: 2000,
  images: [{ filename: 'master-1.png', subfolder: '', type: 'output' }],
  adultCheck: { state: 'pending', at: 1 },
} as ComfyGalleryEntry;
const masterUrl = '/api/comfyui/view?filename=master-1.png&subfolder=&type=output';
const viewOf = (cut: Cut) => `/api/comfyui/view?filename=${cut.filename}&type=${cut.type}`;

let tempDir = '';
const previousDataDir = process.env.PROMPT_DATA_DIR;
beforeEach(() => {
  closeStudioDb();
  resetAdultHeldRegisterCache();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-scene-master-abandoned-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  upsertGalleryEntries('', galleryEntriesForSync([master]));
});
afterEach(() => {
  closeStudioDb();
  resetAdultHeldRegisterCache();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function cutRequest(controller: AbortController) {
  return new Request('http://127.0.0.1/api/scene-master', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ masterUrl, masterEntryId: master.id, who: 'lead', shot: 'waist' }),
    signal: controller.signal,
  });
}

describe('POST /api/scene-master when the page goes away (issue #142)', () => {
  it('a cut ComfyUI finished is linked to its held master; the reply is a quiet 499', async () => {
    const crop: Cut = { filename: 'scene-master-crop_00001_.png', subfolder: '', type: 'output' };
    const detail: Cut = { filename: 'scene-master-cut_00001_.png', subfolder: '', type: 'output' };
    const controller = new AbortController();
    fakeCut = async input => {
      input.onOutput?.(crop);
      input.onOutput?.(detail);
      // ComfyUI finished the cut; the page went away as it did (keepResultOnAbort).
      controller.abort();
      return { available: true, image: detail };
    };
    const errors = mock.method(console, 'error', () => undefined);
    try {
      const response = await POST(cutRequest(controller));
      assert.equal(response.status, ABANDONED_STATUS);
      assert.equal(errors.mock.callCount(), 0);
    } finally {
      errors.mock.restore();
    }
    const index = adultHeldIndexForUser(null);
    assert.equal(index.held({ url: viewOf(detail) }), true, 'the cut is held as its master is');
    assert.equal(index.held({ url: viewOf(crop) }), true, 'and the crop written on the way');
  });

  it('a crop written before the page went away is linked even though no cut is returned', async () => {
    const crop: Cut = { filename: 'scene-master-crop_00002_.png', subfolder: '', type: 'output' };
    const controller = new AbortController();
    fakeCut = async input => {
      input.onOutput?.(crop);
      controller.abort();
      throw new Error('scene-master-detail was cancelled.');
    };
    const response = await POST(cutRequest(controller));
    assert.equal(response.status, ABANDONED_STATUS);
    assert.equal(adultHeldIndexForUser(null).held({ url: viewOf(crop) }), true);
  });

  it('a page still there gets its cut and the hold, as before', async () => {
    const detail: Cut = { filename: 'scene-master-cut_00003_.png', subfolder: '', type: 'output' };
    fakeCut = async input => {
      input.onOutput?.(detail);
      return { available: true, image: detail };
    };
    const response = await POST(cutRequest(new AbortController()));
    assert.equal(response.status, 200);
    const body = (await response.json()) as { available: boolean; adultHeld?: string };
    assert.equal(body.available, true);
    assert.equal(body.adultHeld, 'pending');
    assert.equal(adultHeldIndexForUser(null).held({ url: viewOf(detail) }), true);
  });
});
