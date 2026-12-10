/**
 * Settings → Storage → Clear caches on a seeded data folder (storage/cache-clear-server.ts): the
 * preview removes nothing; a clear removes only the listed caches' items — never a take, a film, a
 * Gallery copy, ComfyUI's output or input, a backup or any other file — and never the folder of an
 * encode that is running.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { StorageCacheId } from './cache-clear';
import { clearCaches, previewCacheClear, type CacheClearDeps } from './cache-clear-server';
import { holdWorkFolder, isWorkFolderHeld } from './work-folders-server';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const HEX = 'c'.repeat(64);
const ALL: StorageCacheId[] = ['film-cache', 'view-cache', 'cut-renders', 'film-work', 'film-temp'];

let root: string;
let dataDir: string;
let tempDir: string;
let viewDir: string;
let comfyDir: string;
let cutCleared: number;

function put(at: string, bytes: number, ageMs = 0) {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, Buffer.alloc(bytes));
  const when = new Date(NOW - ageMs);
  fs.utimesSync(at, when, when);
}

/** Age a folder and everything in it (deepest first: writing a child touches its folder). */
function age(dir: string, ageMs: number) {
  const when = new Date(NOW - ageMs);
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.lstatSync(full).isDirectory()) age(full, ageMs);
    else fs.utimesSync(full, when, when);
  }
  fs.utimesSync(dir, when, when);
}

/** Every file, folder and link under `dir` (links not followed), with file sizes. */
function snapshot(dir: string, rel = ''): Map<string, string> {
  const out = new Map<string, string>();
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const key = rel ? `${rel}/${name}` : name;
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) out.set(key, 'link');
    else if (stat.isDirectory()) {
      out.set(key, 'dir');
      for (const [k, v] of snapshot(full, key)) out.set(k, v);
    } else out.set(key, String(stat.size));
  }
  return out;
}

function deps(overrides: Partial<CacheClearDeps> = {}): CacheClearDeps {
  return {
    dataDir,
    filmTempDir: tempDir,
    viewCache: {
      measure: () => (fs.existsSync(viewDir) ? 300 : 0),
      clear: () => {
        const freed = fs.existsSync(viewDir) ? 300 : 0;
        fs.rmSync(viewDir, { recursive: true, force: true });
        return { freedBytes: freed };
      },
    },
    cutRenders: {
      pastWeek: async () => ({ renders: cutCleared ? 0 : 1, bytes: cutCleared ? 0 : 50, files: 1 }),
      clearPastWeek: async () => {
        cutCleared += 1;
        return { renders: 1, bytes: 50, files: 1 };
      },
    },
    busy: () => null,
    isHeld: isWorkFolderHeld,
    now: () => NOW,
    ...overrides,
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-clear-'));
  dataDir = path.join(root, 'data');
  tempDir = path.join(root, 'tmp', 'prompt-studio-film');
  viewDir = path.join(dataDir, 'comfy-view-cache');
  comfyDir = path.join(root, 'comfy');
  cutCleared = 0;
  const OLD = 30 * DAY;
  // What must stay, all of it old: takes and inputs in ComfyUI, Gallery copies, finished films,
  // Cut renders (the queue's own files), backups, exports, LoRA, the database, the last scan.
  put(path.join(comfyDir, 'output', 'take_00001_.png'), 11, OLD);
  put(path.join(comfyDir, 'input', 'castcut-plate.png'), 12, OLD);
  put(path.join(dataDir, 'gallery-media', '_global', 'entry-1', 'original'), 13, OLD);
  put(path.join(dataDir, 'film-output', 'film.mp4'), 14, OLD);
  put(path.join(dataDir, 'cut-renders', 'queue.json'), 15, OLD);
  put(path.join(dataDir, 'cut-renders', 'r1.mp4'), 16, OLD);
  put(path.join(dataDir, 'comfy-inputs', 'x.png'), 17, OLD);
  put(path.join(dataDir, 'backups', 'b.zip'), 18, OLD);
  put(path.join(dataDir, 'users', 'u1', 'exports', 'e.json'), 19, OLD);
  put(path.join(dataDir, 'lora-output', 'w.safetensors'), 20, OLD);
  put(path.join(dataDir, 'studio.sqlite'), 21, OLD);
  put(path.join(dataDir, 'storage-usage', 'last-scan.json'), 22, OLD);
  // Not the piece cache's (by name): left alone.
  put(path.join(dataDir, 'film-cache', 'notes.txt'), 23, OLD);
  // A link in a work folder to a film elsewhere: the link may never lead to the film.
  fs.mkdirSync(path.join(dataDir, 'film-work'), { recursive: true });
  fs.symlinkSync(path.join(dataDir, 'film-output'), path.join(dataDir, 'film-work', 'link'));

  // The caches.
  put(path.join(dataDir, 'film-cache', `${HEX}.mp4`), 1000);
  put(path.join(dataDir, 'film-cache', `${'d'.repeat(64)}.mov`), 500, OLD);
  put(path.join(viewDir, 'ab', 'cd.webp'), 300);
  put(path.join(dataDir, 'film-work', 'stale', 'shot-0.mp4'), 2000);
  put(path.join(dataDir, 'film-work', 'stale', 'inner', 'list.txt'), 10);
  age(path.join(dataDir, 'film-work', 'stale'), 3 * DAY);
  put(path.join(dataDir, 'film-work', 'fresh', 'shot-0.mp4'), 4000);
  put(path.join(tempDir, 'finish-old', 'a.wav'), 600);
  age(path.join(tempDir, 'finish-old'), 2 * DAY);
  put(path.join(tempDir, 'castcut-hear-old.mp4'), 70, 2 * DAY);
  put(path.join(tempDir, 'dub-new', 'b.wav'), 800);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const KEPT_ALWAYS = [
  'data/gallery-media/_global/entry-1/original',
  'data/film-output/film.mp4',
  'data/cut-renders/queue.json',
  'data/cut-renders/r1.mp4',
  'data/comfy-inputs/x.png',
  'data/backups/b.zip',
  'data/users/u1/exports/e.json',
  'data/lora-output/w.safetensors',
  'data/studio.sqlite',
  'data/storage-usage/last-scan.json',
  'data/film-cache/notes.txt',
  'data/film-work/link',
  'comfy/output/take_00001_.png',
  'comfy/input/castcut-plate.png',
];

describe('clearing rebuildable caches', () => {
  it('the preview shows the sizes and removes nothing', async () => {
    const before = snapshot(root);
    const preview = await previewCacheClear(ALL, deps());
    assert.deepEqual(snapshot(root), before);
    const by = new Map(preview.map(cache => [cache.id, cache]));
    assert.deepEqual(by.get('film-cache')!.clearable, { items: 2, bytes: 1500 });
    assert.deepEqual(by.get('view-cache')!.clearable, { items: 1, bytes: 300 });
    assert.deepEqual(by.get('cut-renders')!.clearable, { items: 1, bytes: 50 });
    assert.deepEqual(by.get('film-work')!.clearable, { items: 1, bytes: 2010 });
    assert.deepEqual(by.get('film-work')!.kept, [{ reason: 'recent', items: 1, bytes: 4000 }]);
    assert.deepEqual(by.get('film-temp')!.clearable, { items: 2, bytes: 670 });
    assert.deepEqual(by.get('film-temp')!.kept, [{ reason: 'recent', items: 1, bytes: 800 }]);
    // Nothing in the preview names a folder or a file.
    assert.equal(JSON.stringify(preview).includes(root), false);
  });

  it('removes only the caches’ items: everything else in the data folder and ComfyUI stays', async () => {
    const before = snapshot(root);
    const results = await clearCaches(ALL, deps());
    const after = snapshot(root);
    const removed = [...before.keys()].filter(key => !after.has(key)).sort();
    assert.deepEqual(removed, [
      'data/comfy-view-cache',
      'data/comfy-view-cache/ab',
      'data/comfy-view-cache/ab/cd.webp',
      `data/film-cache/${HEX}.mp4`,
      `data/film-cache/${'d'.repeat(64)}.mov`,
      'data/film-work/stale',
      'data/film-work/stale/inner',
      'data/film-work/stale/inner/list.txt',
      'data/film-work/stale/shot-0.mp4',
      'tmp/prompt-studio-film/castcut-hear-old.mp4',
      'tmp/prompt-studio-film/finish-old',
      'tmp/prompt-studio-film/finish-old/a.wav',
    ]);
    // Nothing new, nothing else changed.
    for (const [key, value] of after) assert.equal(before.get(key), value, key);
    for (const key of KEPT_ALWAYS) assert.ok(after.has(key), `${key} stays`);
    // The link's target, a film, is still there with its bytes.
    assert.equal(fs.readFileSync(path.join(dataDir, 'film-output', 'film.mp4')).length, 14);
    assert.equal(cutCleared, 1);
    const freed = Object.fromEntries(results.map(result => [result.id, result.freedBytes]));
    assert.deepEqual(freed, {
      'film-cache': 1500,
      'view-cache': 300,
      'cut-renders': 50,
      'film-work': 2010,
      'film-temp': 670,
    });
    assert.ok(results.every(result => result.failed === 0));
  });

  it('clears only the caches named', async () => {
    const before = snapshot(root);
    await clearCaches(['film-cache'], deps());
    const after = snapshot(root);
    const removed = [...before.keys()].filter(key => !after.has(key));
    assert.ok(removed.every(key => key.startsWith('data/film-cache/')));
    assert.equal(cutCleared, 0);
    assert.ok(fs.existsSync(viewDir));
  });

  it('a running encode’s folder is never offered, and never cleared', async () => {
    const encoding = path.join(dataDir, 'film-work', 'encoding');
    put(path.join(encoding, 'shot-0.mp4'), 5000);
    age(encoding, 10 * DAY);
    const release = holdWorkFolder(encoding);
    try {
      const [work] = await previewCacheClear(['film-work'], deps());
      assert.deepEqual(work!.clearable, { items: 1, bytes: 2010 });
      assert.deepEqual(work!.kept, [
        { reason: 'in-use', items: 1, bytes: 5000 },
        { reason: 'recent', items: 1, bytes: 4000 },
      ]);
      await clearCaches(['film-work'], deps());
      assert.ok(fs.existsSync(path.join(encoding, 'shot-0.mp4')));
      assert.ok(!fs.existsSync(path.join(dataDir, 'film-work', 'stale')));
    } finally {
      release();
    }
    // Once it has ended (its own clean-up failed), it is an old leftover like any other.
    const [after] = await previewCacheClear(['film-work'], deps());
    assert.deepEqual(after!.clearable, { items: 1, bytes: 5000 });
  });

  it('an encode that starts between the preview and the clear keeps its folder', async () => {
    const stale = path.join(dataDir, 'film-work', 'stale');
    let release: (() => void) | null = null;
    let checks = 0;
    // Held from the moment the clear has picked (as an encode starting then would be).
    const results = await clearCaches(
      ['film-work'],
      deps({
        isHeld: dir => {
          checks += 1;
          if (checks === 3 && !release) release = holdWorkFolder(stale);
          return isWorkFolderHeld(dir);
        },
      })
    );
    try {
      assert.ok(release, 'the hold was taken during the clear');
      assert.ok(fs.existsSync(path.join(stale, 'shot-0.mp4')));
      assert.equal(results[0]!.removed, 0);
      assert.deepEqual(results[0]!.kept[0], { reason: 'in-use', items: 1, bytes: 2010 });
    } finally {
      (release as (() => void) | null)?.();
    }
  });

  it('while a job runs, no work folder or temp file goes (the caches still do)', async () => {
    const before = snapshot(root);
    const results = await clearCaches(ALL, deps({ busy: () => 'a clip job is running' }));
    const after = snapshot(root);
    const removed = [...before.keys()].filter(key => !after.has(key));
    assert.ok(!removed.some(key => key.startsWith('data/film-work/')));
    assert.ok(!removed.some(key => key.startsWith('tmp/')));
    const work = results.find(result => result.id === 'film-work')!;
    assert.equal(work.busy, 'a clip job is running');
    assert.deepEqual(work.kept, [{ reason: 'job-running', items: 2, bytes: 6010 }]);
  });

  it('a cache folder that is a link is not cleared, and its target stays', async () => {
    fs.rmSync(path.join(dataDir, 'film-cache'), { recursive: true });
    const elsewhere = path.join(root, 'elsewhere');
    put(path.join(elsewhere, `${HEX}.mp4`), 99);
    fs.symlinkSync(elsewhere, path.join(dataDir, 'film-cache'));
    const [piece] = await previewCacheClear(['film-cache'], deps());
    assert.equal(piece!.unreadable, 'the folder is a link: not cleared');
    await clearCaches(['film-cache'], deps());
    assert.ok(fs.existsSync(path.join(elsewhere, `${HEX}.mp4`)));
  });

  it('folders not made yet clear nothing, and say so without an error', async () => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(tempDir, { recursive: true, force: true });
    const preview = await previewCacheClear(['film-cache', 'film-work', 'film-temp'], deps());
    for (const cache of preview) {
      assert.deepEqual(cache.clearable, { items: 0, bytes: 0 });
      assert.equal(cache.unreadable, undefined);
    }
  });
});
