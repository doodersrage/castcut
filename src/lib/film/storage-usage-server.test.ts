/**
 * Which files each film and Cast member of one account names (film/storage-usage-server.ts), read
 * from that account's own saved rows only: a film is a script (its Shots' takes), Shots with no
 * script are one line, a Cast member is their Shots' takes plus their Cast record.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import { closeStudioDb } from '../sqlite/studio-db';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

let storageGroupsFor: typeof import('./storage-usage-server').storageGroupsFor;
let dir = '';
const savedDataDir = process.env.PROMPT_DATA_DIR;

const ENTRY = '44444444-4444-4444-8444-444444444444';
const PLATE_COPY = '55555555-5555-4555-8555-555555555555';
const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;

before(async () => {
  closeStudioDb();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-groups-'));
  process.env.PROMPT_DATA_DIR = dir;
  ({ storageGroupsFor } = await import('./storage-usage-server'));
  const { writeKv } = await import('../sqlite/kv');
  const { writeSceneScript } = await import('../sqlite/scene-scripts');
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  const scenes = [
    {
      id: 'scene-1',
      castId: 'cast-mia',
      name: 'Shot 1',
      fromScript: { scriptId: 'script-1', sceneId: 's', shotId: 'x' },
      takes: [{ id: 'prompt-take-1', imageUrl: view('take-1.png') }],
    },
    {
      id: 'scene-2',
      castId: 'cast-mia',
      name: 'Shot 2',
      takes: [{ id: 'prompt-take-2', imageUrl: view('take-2.png') }],
    },
  ];
  writeKv('user:alice', 'settings-cache', { tools: { scene: { scenes } } });
  writeKv('user:alice', 'studio-extras', {
    characters: [
      { id: 'cast-mia', name: 'Mia', reference: { imageUrl: `/api/gallery/media/${PLATE_COPY}` } },
    ],
  });
  writeSceneScript('user:alice', {
    id: 'script-1',
    castId: 'cast-mia',
    name: 'The pier',
    source: 'INT. PIER - DAY\nShe waits.',
    updatedAt: 1,
  });
  // The take's Gallery entry (found by its prompt id): its output and its kept copy.
  upsertGalleryEntries('alice', [
    {
      id: ENTRY,
      promptId: 'prompt-take-1',
      status: 'success',
      images: [{ filename: 'take-1-full.png', subfolder: '', type: 'output' }],
    },
  ]);
  // Another account's data: never read for alice.
  writeKv('user:bob', 'settings-cache', {
    tools: { scene: { scenes: [{ id: 'b', castId: 'cast-mia', takes: [{ id: 'p', imageUrl: view('bob.png') }] }] } },
  });
});

after(() => {
  closeStudioDb();
  fs.rmSync(dir, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = savedDataDir;
});

const names = (refs: { comfy: Array<{ filename?: string }> }) =>
  refs.comfy.map(file => file.filename).sort();

describe('storage groups (films and Cast) of one account', () => {
  it('a film is a script: its Shots’ takes, their Gallery entry and kept copy', () => {
    const { films } = storageGroupsFor('alice');
    const pier = films.find(film => film.id === 'script-1')!;
    assert.equal(pier.name, 'The pier (Mia)');
    assert.deepEqual(names(pier), ['take-1-full.png', 'take-1.png']);
    assert.deepEqual(pier.copies, [ENTRY]);
    const loose = films.find(film => film.id === 'no-script')!;
    assert.equal(loose.name, 'Shots with no script');
    assert.deepEqual(names(loose), ['take-2.png']);
  });

  it('a Cast member: their Shots’ takes and what their Cast record names', () => {
    const { casts } = storageGroupsFor('alice');
    assert.equal(casts.length, 1);
    const mia = casts[0]!;
    assert.equal(mia.name, 'Mia');
    assert.deepEqual(names(mia), ['take-1-full.png', 'take-1.png', 'take-2.png']);
    assert.deepEqual(mia.copies.sort(), [ENTRY, PLATE_COPY].sort());
  });

  it('reads only the account’s own rows', () => {
    const alice = JSON.stringify(storageGroupsFor('alice'));
    assert.ok(!alice.includes('bob.png'));
    const bob = storageGroupsFor('bob');
    assert.ok(!JSON.stringify(bob).includes('take-1'));
    assert.equal(bob.films.length, 1);
  });
});
