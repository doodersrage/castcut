/**
 * Pictures a Cast, its looks and its films still use (#697): the clean-ups left the plates and
 * took the rest, and most weren't named when removed by hand.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { CharacterRecord } from '../character/os';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { capGalleryForSavedWork, partitionGalleryForArchivePurge } from './protected-ids';
import { galleryUsageIndex } from './usage';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const entry = (id: string, at: number, extra: Partial<ComfyGalleryEntry> = {}) =>
  ({
    id,
    promptId: `job-${id}`,
    prompt: id,
    status: 'completed',
    queuedAt: at,
    completedAt: at,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...extra,
  }) as ComfyGalleryEntry;
const url = (id: string) => `/api/gallery/media/${id}?variant=original`;
const film = (id: string, at: number, shots: string[], extra: Partial<ComfyGalleryEntry> = {}) =>
  entry(id, at, {
    characterId: 'wren',
    derivedKind: 'film',
    cutRecipe: {
      version: 1,
      shots: shots.map(shot => ({ title: shot, kind: 'clip', url: url(shot), entryId: shot })),
      titleCard: { title: 'Harbour' },
    } as ComfyGalleryEntry['cutRecipe'],
    ...extra,
  });

const wren = {
  id: 'wren',
  name: 'Wren',
  version: 1,
  updatedAt: 1,
  moodBoard: [{ id: 'pin', url: url('pin') }],
  biblePicture: {
    imageUrl: url('bible'),
    promptId: 'job-bible',
    at: 1,
    swapped: { imageUrl: url('swap'), at: 1, as: 'man' },
  },
  filmCut: {
    items: [
      { entryId: 'cut-in', included: true },
      { entryId: 'cut-out', included: false },
    ],
    stillHoldSec: 3,
    updatedAt: 1,
  },
  looks: [
    {
      id: 'day',
      name: 'Day look',
      createdAt: 1,
      referenceSheet: [{ id: 'side', label: 'Side', url: url('side'), at: 1 }],
      plateHistory: [{ replacedAt: 1, reference: { originalUrl: url('old-plate') } }],
    },
  ],
} as unknown as CharacterRecord;
const named = ['pin', 'bible', 'swap', 'cut-in', 'side', 'old-plate'];
const pictures = [...named, 'cut-out', 'loose'].map((id, i) => entry(id, i + 1));
const ids = (list: readonly { id: string }[]) => list.map(item => item.id).sort();

describe('a Cast’s pictures stay through Purge rest and Archive & purge (#697)', () => {
  it('its mood board, bible picture and swap, look views, earlier plates and film cut', () => {
    const { protected: kept, purgeable } = partitionGalleryForArchivePurge(pictures, [wren]);
    assert.deepEqual(ids(kept), [...named].sort());
    assert.deepEqual(ids(purgeable), ['cut-out', 'loose']);
  });

  it('removing one by hand names the place', async () => {
    const { galleryUseRecordsFrom } = await import('./usage-server');
    const { records } = galleryUseRecordsFrom({
      settings: null,
      extras: { characters: [wren] },
      entries: [],
    });
    const uses = galleryUsageIndex(pictures, records);
    assert.deepEqual(
      Object.fromEntries([...uses].map(([id, list]) => [id, list.map(use => use.label)])),
      {
        pin: ['Wren · mood board'],
        bible: ['Wren · bible picture'],
        swap: ['Wren · bible picture'],
        'cut-in': ['Wren · film cut'],
        side: ['Wren · Day look · side, back and expression views'],
        'old-plate': ['Wren · Day look · earlier plate'],
      }
    );
    assert.ok([...uses.values()].flat().every(use => use.href?.startsWith('/characters/wren')));
  });
});

describe('the shots of a film that can be cut again (#697)', () => {
  const shots = [entry('a', 1), entry('b', 2), entry('loose', 3)];

  it('stay with a film that stays', () => {
    const list = [film('kept', 9, ['a', 'b'], { favorite: true }), ...shots];
    assert.deepEqual(ids(partitionGalleryForArchivePurge(list, [wren]).purgeable), ['loose']);
  });

  it('go with a film that goes', () => {
    const list = [film('unkept', 9, ['a', 'b']), ...shots];
    assert.equal(partitionGalleryForArchivePurge(list, [wren]).purgeable.length, 4);
  });

  it('are free when the film’s Cast is gone: it can’t be cut again', () => {
    const list = [film('kept', 9, ['a', 'b'], { favorite: true }), ...shots];
    assert.deepEqual(ids(partitionGalleryForArchivePurge(list, []).protected), ['kept']);
  });

  it('stay when the film is not in the list being checked (Finish purge)', () => {
    const kept = film('kept', 9, ['a', 'b'], { favorite: true });
    const { purgeable } = partitionGalleryForArchivePurge(shots, [wren], [kept, ...shots]);
    assert.deepEqual(ids(purgeable), ['loose']);
  });
});

const values = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
  removeItem: (key: string) => void values.delete(key),
  key: (index: number) => [...values.keys()][index] ?? null,
  get length() {
    return values.size;
  },
};
const windowStub = {
  localStorage,
  sessionStorage: localStorage,
  setTimeout: () => 0,
  clearTimeout: () => {},
  addEventListener: () => {},
  dispatchEvent: () => true,
};

describe('a removed Cast (#697)', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const had = g.window;
  afterEach(() => {
    mock.timers.reset();
    g.window = had;
  });

  it('keeps its pictures while its Undo can run, then lets them go', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    g.window = windowStub;
    const { upsertCharacter } = await import('../character/os');
    const { forgetCastWithStorySession, REMOVED_CAST_HOLD_MS } =
      await import('../character/cast-remove');
    upsertCharacter(wren);
    assert.ok(forgetCastWithStorySession('wren'));
    const free = () => partitionGalleryForArchivePurge(pictures, []).purgeable.length;
    assert.equal(free(), 2);
    mock.timers.tick(REMOVED_CAST_HOLD_MS + 1);
    assert.equal(free(), pictures.length);
  });
});

describe('the Gallery’s size limit with films in it (#697)', () => {
  const renders = (n: number, from: number, name: string) =>
    Array.from({ length: n }, (_, i) => entry(`${name}-${i}`, from + i));

  it('keeps a kept film’s old shots over newer loose renders', () => {
    const list = [
      film('kept', 50, ['a', 'b'], { favorite: true }),
      entry('a', 1),
      entry('b', 2),
      ...renders(40, 100, 'new'),
    ];
    const { kept, evicted } = capGalleryForSavedWork(list, 40, [wren]);
    assert.equal(kept.length, 40);
    assert.deepEqual(ids(evicted), ['new-0', 'new-1', 'new-2']);
  });

  it('keeps finished films before loose renders', () => {
    const clips = renders(60, 1, 'clip');
    const list = [
      ...renders(5, 70, 'film').map(item => ({ ...item, derivedKind: 'film' as const })),
      ...clips,
      ...renders(60, 1000, 'new'),
    ];
    const cast = {
      ...wren,
      filmCut: {
        items: clips.map(clip => ({ entryId: clip.id, included: true })),
        stillHoldSec: 3,
        updatedAt: 1,
      },
    } as unknown as CharacterRecord;
    const { evicted } = capGalleryForSavedWork(list, 100, [cast]);
    assert.deepEqual(
      ids(evicted).filter(id => id.startsWith('film')),
      []
    );
  });

  it('still makes room for new renders when films use nearly everything', () => {
    const shots = renders(100, 1, 'shot');
    const list = [
      film('kept', 500, ids(shots), { favorite: true }),
      ...shots,
      ...renders(20, 1000, 'new'),
    ];
    const { kept } = capGalleryForSavedWork(list, 100, [wren]);
    assert.equal(kept.length, 100);
    assert.ok(kept.some(item => item.id === 'kept'));
    assert.deepEqual(
      ids(kept.filter(item => item.id.startsWith('new'))),
      ids(renders(10, 1010, 'x').map((_, i) => ({ id: `new-${i + 10}` })))
    );
  });
});
