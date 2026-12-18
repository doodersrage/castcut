/**
 * A kept clip (Make it 30 s, Add voice, lip-sync, moves, dance…) is a new clip: its copy is marked
 * held on the server before it is written whenever the entry will be held — and every new clip is
 * held until its own frames are read, even when its still passed (clip-own-read.test.ts).
 */

import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';

let gallery: ComfyGalleryEntry[] = [];
type KeepOptions = { adultHold?: boolean; madeFrom?: { url?: string; entryId?: string } };
const persistCalls: Array<{ id: string; options?: KeepOptions }> = [];
const added: Array<Record<string, unknown>> = [];

mock.module('../gallery/comfyui-gallery', {
  namedExports: {
    loadComfyGallery: () => gallery,
    addComfyGalleryEntry: (input: Record<string, unknown>) => {
      added.push(input);
      return input;
    },
  },
});
mock.module('../gallery/media-client', {
  namedExports: {
    persistGalleryOriginal: async (id: string, _file: File, options?: KeepOptions) => {
      persistCalls.push({ id, options });
      return {
        originalPath: `gallery-media/_global/${id}/original.mp4`,
        originalUrl: `/api/gallery/media/${id}?variant=original`,
      };
    },
  },
});
mock.module('../comfyui/settings', {
  namedExports: { loadComfyUiSettings: () => ({ apiUrl: 'http://127.0.0.1:1' }) },
});

let keep: typeof import('./gallery-keep');
let pictureCheck: typeof import('../gallery/picture-check');
before(async () => {
  keep = await import('./gallery-keep');
  pictureCheck = await import('../gallery/picture-check');
});

const still = (state?: 'passed' | 'pending'): ComfyGalleryEntry =>
  ({
    id: 'still',
    promptId: 'p-still',
    prompt: 'a woman by the window',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: 'still.png', subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
  }) as ComfyGalleryEntry;

const fetchImpl = (async () => new Response(new Uint8Array([0, 0, 0, 24]))) as typeof fetch;

describe('a kept clip’s copy is held before it is written', () => {
  beforeEach(() => {
    persistCalls.length = 0;
    added.length = 0;
    pictureCheck.setPictureCheckOff(false);
  });

  it('a lip-sync of a still that passed: held for its own read, copy marked held', async () => {
    gallery = [still('passed')];
    const kept = await keep.keepClipInGallery({
      url: '/api/comfyui/view?filename=ls.mp4&type=output',
      kind: 'lip-sync',
      prompt: 'she says hello',
      tool: 'day',
      sourceEntryId: 'still',
      fetchImpl,
    });
    assert.ok(kept.entryId);
    assert.equal(persistCalls[0]?.options?.adultHold, true);
    assert.equal(added[0]?.parentGalleryEntryId, 'still');
    // What it was made from goes with it: the server links the copy before it writes it.
    assert.deepEqual(persistCalls[0]?.options?.madeFrom, {
      url: '/api/comfyui/view?filename=ls.mp4&type=output',
      entryId: 'still',
    });
  });

  it('an upscale kept from a still that passed is held the same way', async () => {
    gallery = [still('passed')];
    await keep.keepStillInGallery({
      url: '/api/comfyui/view?filename=up.png&type=output',
      kind: 'upscale',
      prompt: 'upscaled',
      tool: 'day',
      sourcePromptId: 'p-still',
      fetchImpl,
    });
    assert.equal(persistCalls[0]?.options?.adultHold, true);
    assert.deepEqual(persistCalls[0]?.options?.madeFrom, {
      url: '/api/comfyui/view?filename=up.png&type=output',
      entryId: 'still',
    });
  });

  it('the picture check switched off (a release build): the clip is still held for its own read', async () => {
    pictureCheck.setPictureCheckOff(true);
    gallery = [still('passed')];
    await keep.keepClipInGallery({
      url: '/x.mp4',
      kind: 'extend',
      prompt: 'longer',
      tool: 'day',
      sourceEntryId: 'still',
      fetchImpl,
    });
    assert.equal(persistCalls[0]?.options?.adultHold, true);
  });

  it('words only (the e2e harness, a Playwright build) and the still passed: not held (judged by its still)', async () => {
    const build = process.env.NEXT_PUBLIC_PLAYWRIGHT;
    process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
    try {
      pictureCheck.setPictureCheckOff(true);
      gallery = [still('passed')];
      await keep.keepClipInGallery({
        url: '/x.mp4',
        kind: 'extend',
        prompt: 'longer',
        tool: 'day',
        sourceEntryId: 'still',
        fetchImpl,
      });
      assert.equal(persistCalls[0]?.options?.adultHold, false);
    } finally {
      pictureCheck.setPictureCheckOff(false);
      if (build === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
      else process.env.NEXT_PUBLIC_PLAYWRIGHT = build;
    }
  });
});
