/**
 * The shared shot reader (fetchFilmShotBytes: film stitching and assembly, Cut, clip and still
 * steps) gives the adult verdict the view routes give: a cloud engine's output (Fal, Replicate,
 * Runway, Luma) or a kept Gallery copy that was withheld — by its name, its entry or its content
 * under another name — is never read into a film; the refusal is "Not found." and nothing falls
 * back to another way of reading it. Unmarked media read as before.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

/** What each cloud engine has made, by file name. */
let outputs: Record<string, string> = {};
const ensureOutput = async (input: { filename: string }) => {
  const body = outputs[input.filename];
  return body === undefined ? null : { bytes: Buffer.from(body), mimeType: 'video/mp4' };
};
mock.module('@/lib/cloud/fal-client', { namedExports: { ensureFalOutput: ensureOutput } });
mock.module('@/lib/cloud/replicate-client', {
  namedExports: { ensureReplicateOutput: ensureOutput },
});
mock.module('@/lib/cloud/runway-client', { namedExports: { ensureRunwayOutput: ensureOutput } });
mock.module('@/lib/cloud/luma-client', { namedExports: { ensureLumaOutput: ensureOutput } });

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import type { GalleryAdultCheckState } from '../gallery/adult-check';

let m: {
  check: typeof import('../gallery/adult-check');
  db: typeof import('../sqlite/studio-db');
  gallery: typeof import('../sqlite/gallery');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
  store: typeof import('../gallery/media-store');
  shot: typeof import('./shot-fetch');
};
before(async () => {
  m = {
    check: await import('../gallery/adult-check'),
    db: await import('../sqlite/studio-db'),
    gallery: await import('../sqlite/gallery'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
    store: await import('../gallery/media-store'),
    shot: await import('./shot-fetch'),
  };
});

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const WITHHELD = 'withheld clip bytes';

function entry(id: string, state: GalleryAdultCheckState, sha256?: string): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: 'clip',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1_000,
    completedAt: 10_000,
    images: [{ filename: `${id}.mp4`, subfolder: 'sub', type: 'output' }],
    adultCheck: { state, at: 20_000, ...(sha256 ? { sha256 } : {}) },
  } as ComfyGalleryEntry;
}

const ENGINES = ['fal', 'replicate', 'runway', 'luma'] as const;
const read = (url: string, extra: { entryId?: string } = {}) =>
  m.shot.fetchFilmShotBytes({ url, requestOrigin: 'http://castcut.test', userId: null, ...extra });

describe('the shot reader: the adult check on engine outputs and kept copies', () => {
  const saved = {
    dir: process.env.PROMPT_DATA_DIR,
    auth: process.env.PROMPT_AUTH_ENABLED,
  };
  let tempDir = '';
  beforeEach(() => {
    m.db.closeStudioDb();
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-shot-held-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    delete process.env.PROMPT_AUTH_ENABLED;
    outputs = { 'gone.mp4': WITHHELD, 'copy.mp4': WITHHELD, 'plain.mp4': 'plain bytes' };
    // Withheld by the Gallery's check: its name, its entry and its content.
    m.gallery.upsertGalleryEntries('', m.check.galleryEntriesForSync([entry('gone', 'withheld', sha(WITHHELD))]));
  });
  afterEach(() => {
    m.db.closeStudioDb();
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
    if (saved.dir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = saved.dir;
    if (saved.auth === undefined) delete process.env.PROMPT_AUTH_ENABLED;
    else process.env.PROMPT_AUTH_ENABLED = saved.auth;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  for (const engine of ENGINES) {
    it(`${engine}: a withheld output is not read, by name or by content; a plain one is`, async () => {
      await assert.rejects(read(`/api/${engine}/view?filename=gone.mp4&subfolder=sub`), /Not found/);
      await assert.rejects(read(`/api/${engine}/view?filename=copy.mp4&subfolder=sub`), /Not found/);
      const plain = await read(`/api/${engine}/view?filename=plain.mp4&subfolder=sub`);
      assert.equal(plain.buffer.toString(), 'plain bytes');
    });
  }

  it('a kept Gallery copy that was withheld is not read, by entry id or by its address', async () => {
    m.store.persistGalleryOriginalFile({
      userId: null,
      entryId: 'gone',
      buffer: Buffer.from(WITHHELD),
      contentType: 'video/mp4',
      filename: 'gone.mp4',
    });
    // Its content kept under another entry: refused by content.
    m.store.persistGalleryOriginalFile({
      userId: null,
      entryId: 'kept-copy',
      buffer: Buffer.from(WITHHELD),
      contentType: 'video/mp4',
      filename: 'kept-copy.mp4',
    });
    m.store.persistGalleryOriginalFile({
      userId: null,
      entryId: 'kept-plain',
      buffer: Buffer.from('plain kept'),
      contentType: 'video/mp4',
      filename: 'kept-plain.mp4',
    });
    await assert.rejects(read('/api/fal/view?filename=plain.mp4', { entryId: 'gone' }), /Not found/);
    await assert.rejects(read('/api/gallery/media/gone?variant=original'), /Not found/);
    await assert.rejects(read('/api/gallery/media/kept-copy?variant=original'), /Not found/);
    const plain = await read('/api/gallery/media/kept-plain?variant=original');
    assert.equal(plain.buffer.toString(), 'plain kept');
  });
});
