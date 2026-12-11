import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';
import { writeNamespaceStorage } from '../sqlite/namespace-storage';
import { galleryUsageIndex, type GalleryUseRecord } from '../gallery/usage';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

/**
 * Gallery item 3 (2026-12-10): /api/gallery/usage reads the saved work from the server store,
 * runs the film's places (Play's source, which the route loads), and says whether the answer is
 * complete; with no server store it says it can't read, never "not used".
 */

let dir = '';
const savedDataDir = process.env.PROMPT_DATA_DIR;

beforeEach(() => {
  closeStudioDb();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-usage-'));
  process.env.PROMPT_DATA_DIR = dir;
});

afterEach(() => {
  closeStudioDb();
  fs.rmSync(dir, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = savedDataDir;
});

const entry = (id: string, promptId: string) => ({
  id,
  promptId,
  prompt: id,
  comfyUrl: 'http://127.0.0.1:1',
  status: 'completed',
  queuedAt: 1,
  completedAt: 1,
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
});

function seed() {
  writeNamespaceStorage('settings-cache', {
    tools: {
      scene: {
        scenes: [
          {
            id: 'cafe',
            castId: 'cast-1',
            name: 'Cafe',
            slot: { id: 'evening', label: 'Evening' },
            takes: [{ id: 'job-kept', promptId: 'job-kept', imageUrl: '/k.png', at: 1 }],
            keptTakeId: 'job-kept',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
      cut: { extras: [{ id: 'x', kind: 'media', media: { url: '/api/gallery/media/e-cut' } }] },
      day: { stills: { morning: { promptId: 'job-short' } } },
    },
  });
  writeNamespaceStorage('studio-extras', { characters: [] });
  writeNamespaceStorage('comfy-gallery', [
    entry('e-kept', 'job-kept'),
    entry('e-cut', 'job-cut'),
    entry('e-short', 'job-short'),
    entry('e-loose', 'job-loose'),
  ]);
}

async function get(query = ''): Promise<Record<string, unknown>> {
  const { GET } = await import('../../app/api/gallery/usage/route');
  const response = await GET(new Request(`http://localhost/api/gallery/usage${query}`));
  assert.equal(response.status, 200);
  return (await response.json()) as Record<string, unknown>;
}

describe('/api/gallery/usage', () => {
  it('returns the film’s places, complete', async () => {
    seed();
    const body = await get();
    assert.equal(body.available, true);
    assert.equal(body.complete, true);
    assert.deepEqual(body.sources, ['films', 'cast-plates', 'play']);
    const index = galleryUsageIndex(
      [entry('e-kept', 'job-kept'), entry('e-cut', 'job-cut'), entry('e-short', 'job-short')],
      body.records as GalleryUseRecord[]
    );
    assert.equal(index.get('e-kept')?.[0]?.kind, 'kept-take');
    assert.equal(index.get('e-cut')?.[0]?.kind, 'cut-version');
    assert.equal(index.get('e-short')?.[0]?.kind, 'reference');
  });

  it('counts used and unused over the server’s Gallery rows', async () => {
    seed();
    const body = await get('?counts=1');
    assert.equal(body.complete, true);
    assert.equal(body.serverOnly, true);
    const counts = body.counts as { total: number; used: number; unused: number };
    assert.deepEqual([counts.total, counts.used, counts.unused], [4, 3, 1]);
  });

  it('with no server store: unavailable, with a reason', async () => {
    delete process.env.PROMPT_DATA_DIR;
    const body = await get();
    assert.equal(body.available, false);
    assert.match(String(body.reason), /Server storage is off/);
  });
});

describe('galleryUsageComplete', () => {
  it('is false when an expected source did not run or one failed', async () => {
    const { galleryUsageComplete } = await import('../gallery/usage-server');
    assert.equal(galleryUsageComplete({ sources: ['films', 'cast-plates'], failed: [] }, ['play']), false);
    assert.equal(galleryUsageComplete({ sources: ['films', 'play'], failed: ['x'] }, ['play']), false);
    assert.equal(galleryUsageComplete({ sources: ['films', 'play'], failed: [] }, ['play']), true);
  });
});
