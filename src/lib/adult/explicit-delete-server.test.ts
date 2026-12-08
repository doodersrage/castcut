/**
 * The administrator's Delete of a picture held as explicit removes its files: the ComfyUI file, the
 * Gallery's kept copies and thumbnails, the thumbnail cache — each checked against the held hash —
 * and keeps only the content block. Every file it couldn't remove is reported. Made-up bytes in
 * temporary folders only.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { explicitDeleteMessage } from '../gallery/explicit-decisions';

// Loaded after the mock above (they import 'server-only').
type Mods = {
  db: typeof import('../sqlite/studio-db');
  held: typeof import('../sqlite/adult-held');
  explicit: typeof import('../sqlite/adult-explicit');
  cache: typeof import('../comfyui/view-cache');
  del: typeof import('./explicit-delete-server');
};
let m: Mods;
before(async () => {
  m = {
    db: await import('../sqlite/studio-db'),
    held: await import('../sqlite/adult-held'),
    explicit: await import('../sqlite/adult-explicit'),
    cache: await import('../comfyui/view-cache'),
    del: await import('./explicit-delete-server'),
  };
});
const closeStudioDb = () => m.db.closeStudioDb();
const resetAdultHeldRegisterCache = () => m.held.resetAdultHeldRegisterCache();
const deleteExplicitHeld = (...a: Parameters<Mods['explicit']['deleteExplicitHeld']>) =>
  m.explicit.deleteExplicitHeld(...a);
const explicitDecisionsForOwner = (owner: string) => m.explicit.explicitDecisionsForOwner(owner);
const readExplicitHeld = () => m.explicit.readExplicitHeld();
const recordExplicitHold = (...a: Parameters<Mods['explicit']['recordExplicitHold']>) =>
  m.explicit.recordExplicitHold(...a);
const buildViewCacheKey = (...a: Parameters<Mods['cache']['buildViewCacheKey']>) =>
  m.cache.buildViewCacheKey(...a);
const readViewCache = (...a: Parameters<Mods['cache']['readViewCache']>) =>
  m.cache.readViewCache(...a);
const writeViewCache = (...a: Parameters<Mods['cache']['writeViewCache']>) =>
  m.cache.writeViewCache(...a);
const removeExplicitHeldFiles = (...a: Parameters<Mods['del']['removeExplicitHeldFiles']>) =>
  m.del.removeExplicitHeldFiles(...a);
const removeHeldComfyFile = (...a: Parameters<Mods['del']['removeHeldComfyFile']>) =>
  m.del.removeHeldComfyFile(...a);

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const held = Buffer.from('made-up held picture bytes');
const other = Buffer.from('made-up other picture bytes');
const h = sha(held);
const ref = '/api/comfyui/view?filename=take_00001_.png&subfolder=day&type=output';

describe("the administrator's Delete removes the files", () => {
  const previous = process.env.PROMPT_DATA_DIR;
  let dir = '';
  let output = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-explicit-delete-'));
    process.env.PROMPT_DATA_DIR = path.join(dir, 'data');
    fs.mkdirSync(process.env.PROMPT_DATA_DIR);
    output = path.join(dir, 'comfy', 'output');
    fs.mkdirSync(path.join(output, 'day'), { recursive: true });
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previous === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previous;
    fs.chmodSync(path.join(output, 'day'), 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const keptDir = (entryId: string) =>
    path.join(process.env.PROMPT_DATA_DIR!, 'gallery-media', 'user-b', entryId);

  function seed() {
    fs.writeFileSync(path.join(output, 'day', 'take_00001_.png'), held);
    fs.writeFileSync(path.join(output, 'day', 'take_00002_.png'), other);
    const kept = keptDir('entry-1');
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, 'original'), held);
    fs.writeFileSync(path.join(kept, 'original.meta.json'), '{"contentType":"image/png"}');
    fs.writeFileSync(path.join(kept, 'thumb.webp'), Buffer.from('made-up thumb'));
    // A batch sibling with other content, in another entry matched only by job id: kept.
    const sibling = keptDir('entry-2');
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, 'original'), other);
    fs.writeFileSync(path.join(sibling, 'thumb.webp'), Buffer.from('made-up sibling thumb'));
    const key = buildViewCacheKey({
      comfyUrl: 'http://127.0.0.1:8188',
      filename: 'take_00001_.png',
      subfolder: 'day',
      type: 'output',
      width: 320,
      format: 'webp',
    });
    writeViewCache(key, 'webp', {
      buffer: Buffer.from('made-up cached thumb'),
      contentType: 'image/webp',
      sha256: h,
    });
    recordExplicitHold({ owner: 'user:user-b', sha256: h, ref, promptId: 'job-1', kind: 'still' });
    return key;
  }

  const entries = () => [
    {
      id: 'entry-1',
      promptId: 'job-1',
      images: [{ filename: 'take_00001_.png', subfolder: 'day', type: 'output' }],
      adultCheck: { sha256: h },
    },
    {
      id: 'entry-2',
      promptId: 'job-1',
      images: [{ filename: 'take_00002_.png', subfolder: 'day', type: 'output' }],
      adultCheck: null,
    },
  ];

  it('removes the ComfyUI file, the kept copies, thumbnails and cache; keeps only the block', () => {
    const key = seed();
    const item = deleteExplicitHeld(h, 'admin-1');
    assert.ok(item);
    const files = removeExplicitHeldFiles(item, { folders: () => [output], entries });

    assert.equal(fs.existsSync(path.join(output, 'day', 'take_00001_.png')), false);
    assert.equal(fs.existsSync(keptDir('entry-1')), false);
    assert.equal(readViewCache(key, 'webp'), null);
    // Other content is never touched.
    assert.equal(fs.existsSync(path.join(output, 'day', 'take_00002_.png')), true);
    assert.equal(fs.existsSync(path.join(keptDir('entry-2'), 'original')), true);
    assert.equal(fs.existsSync(path.join(keptDir('entry-2'), 'thumb.webp')), true);

    assert.ok(files.every(file => file.removed));
    assert.deepEqual(
      files.map(file => file.what),
      ['comfyui', 'kept-copies', 'cache']
    );
    assert.equal(explicitDeleteMessage(files), 'Deleted from the Gallery, with its files.');

    // The block stays: the content hash, decided deleted, and nothing of the picture.
    const kept = readExplicitHeld().items[h];
    assert.equal(kept?.h, h);
    assert.equal(kept?.deleted?.by, 'admin-1');
    assert.deepEqual(
      explicitDecisionsForOwner('user:user-b').map(d => [d.h, d.decision]),
      [[h, 'deleted']]
    );
    // The same picture coming back is still held (not listed again).
    assert.equal(
      recordExplicitHold({ owner: 'user:user-b', sha256: h, ref, kind: 'still' }),
      'deleted'
    );
  });

  it('says so, per file, when the ComfyUI file cannot be removed', () => {
    seed();
    const item = deleteExplicitHeld(h, 'admin-1')!;
    // ComfyUI on another machine: no folder reachable from here.
    const away = removeExplicitHeldFiles(item, { folders: () => [path.join(dir, 'nowhere')], entries });
    const comfy = away.find(file => file.what === 'comfyui');
    assert.equal(comfy?.removed, false);
    assert.match(
      explicitDeleteMessage(away),
      /^Deleted from the Gallery; the ComfyUI file couldn't be removed: ComfyUI's output folder isn't reachable from this machine/
    );
    // The app's own copies still went.
    assert.equal(fs.existsSync(keptDir('entry-1')), false);
    assert.equal(fs.existsSync(path.join(output, 'day', 'take_00001_.png')), true);

    // Missing.
    fs.rmSync(path.join(output, 'day', 'take_00001_.png'));
    const missing = removeExplicitHeldFiles(item, { folders: () => [output], entries });
    assert.match(explicitDeleteMessage(missing), /the ComfyUI file couldn't be removed: the file is missing/);
  });

  it('says so when it has no permission to remove the file', { skip: process.getuid?.() === 0 }, () => {
    seed();
    const item = deleteExplicitHeld(h, 'admin-1')!;
    fs.chmodSync(path.join(output, 'day'), 0o555);
    const files = removeExplicitHeldFiles(item, { folders: () => [output], entries });
    assert.match(
      explicitDeleteMessage(files),
      /the ComfyUI file couldn't be removed: no permission to remove it/
    );
    assert.equal(fs.existsSync(path.join(output, 'day', 'take_00001_.png')), true);
  });

  it('refuses a crafted path outside the output folder', () => {
    const outside = path.join(dir, 'secret.png');
    fs.writeFileSync(outside, held);
    const attempts = [
      { filename: '../secret.png', subfolder: '', type: 'output' },
      { filename: 'secret.png', subfolder: '../..', type: 'output' },
      { filename: 'secret.png', subfolder: '/etc', type: 'output' },
      { filename: 'secret.png', subfolder: 'day/../..', type: 'output' },
      { filename: '..\\secret.png', subfolder: '', type: 'output' },
      { filename: 'secret.png', subfolder: '', type: 'temp' },
      { filename: '*.png', subfolder: '', type: 'output' },
    ];
    for (const attempt of attempts) {
      const outcome = removeHeldComfyFile(attempt, h, [output]);
      assert.equal(outcome.removed, false, JSON.stringify(attempt));
    }
    // A link inside the folder pointing out of it.
    fs.symlinkSync(outside, path.join(output, 'link.png'));
    const linked = removeHeldComfyFile({ filename: 'link.png', type: 'output' }, h, [output]);
    assert.deepEqual(linked, { removed: false, reason: 'it is a link, not a file' });
    // The same crafted path through a held item's address.
    const item = {
      h,
      o: 'user:user-b',
      ref: '/api/comfyui/view?filename=secret.png&subfolder=..%2F..&type=output',
    };
    const files = removeExplicitHeldFiles(item, { folders: () => [output], entries: () => [] });
    assert.equal(files.find(file => file.what === 'comfyui')?.removed, false);
    assert.equal(fs.existsSync(outside), true);
  });

  it('leaves a file whose content is no longer the held picture', () => {
    seed();
    fs.writeFileSync(path.join(output, 'day', 'take_00001_.png'), Buffer.from('made-up new take'));
    fs.writeFileSync(path.join(keptDir('entry-1'), 'original'), Buffer.from('made-up new take'));
    const item = deleteExplicitHeld(h, 'admin-1')!;
    // The entry matched by job id only (its mark has no hash): only copies that hash to it go.
    const files = removeExplicitHeldFiles(item, {
      folders: () => [output],
      entries: () => entries().map(entry => ({ ...entry, adultCheck: null })),
    });
    assert.equal(fs.existsSync(path.join(output, 'day', 'take_00001_.png')), true);
    assert.equal(fs.existsSync(path.join(keptDir('entry-1'), 'original')), true);
    assert.match(
      explicitDeleteMessage(files),
      /the ComfyUI file couldn't be removed: the file there is no longer the held picture/
    );
  });

  it('a held kept copy (no ComfyUI file): its copy goes, and the missing ComfyUI file is named', () => {
    seed();
    const item = { h, o: 'user:user-b', ref: '/api/gallery/media/entry-1?index=0' };
    const files = removeExplicitHeldFiles(item, { folders: () => [output], entries: () => [] });
    assert.equal(fs.existsSync(path.join(keptDir('entry-1'), 'original')), false);
    assert.equal(fs.existsSync(path.join(keptDir('entry-2'), 'original')), true);
    assert.equal(
      explicitDeleteMessage(files),
      "Deleted from the Gallery; the ComfyUI file couldn't be removed: no ComfyUI file is known for it."
    );
  });
});
