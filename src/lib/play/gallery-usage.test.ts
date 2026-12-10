import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CharacterRecord } from '../character/os';
import { galleryUsageIndex, type GalleryMatchableEntry } from '../gallery/usage';
import { playGalleryUseRecords } from './gallery-usage';

/**
 * Gallery item 3 (2026-12-10): each film place a Gallery file can be used in, read from one
 * account's saved data, and matched to the entry the way the Gallery does.
 */

const entry = (id: string, promptId?: string, filename = `${id}.png`): GalleryMatchableEntry => ({
  id,
  promptId,
  images: [{ filename, subfolder: '', type: 'output' }],
});

const take = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  promptId: id,
  imageUrl: `/api/comfyui/view?filename=${id}.png&type=output`,
  at: 1,
  ...extra,
});

const scene = (id: string, extra: Record<string, unknown>) => ({
  id,
  castId: 'cast-1',
  name: id,
  slot: { id: 'evening', label: 'Evening', location: 'cafe' },
  takes: [],
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

function usesOf(data: Parameters<typeof playGalleryUseRecords>[0], entries: GalleryMatchableEntry[]) {
  return galleryUsageIndex(entries, playGalleryUseRecords(data));
}

describe('playGalleryUseRecords', () => {
  it('a Shot’s take, its kept take and a master', () => {
    const scenes = [
      scene('cafe', { takes: [take('job-take'), take('job-kept')], keptTakeId: 'job-kept' }),
      scene('park · Establishing', {
        takes: [take('job-master')],
        keptTakeId: 'job-master',
        allowCompanions: true,
        fromScript: { scriptId: 'script-1', sceneId: 'ext-park-day', shotId: 'shot-1' },
      }),
    ];
    const index = usesOf({ settings: { tools: { scene: { scenes } } }, extras: null }, [
      entry('e-take', 'job-take'),
      entry('e-kept', 'job-kept'),
      entry('e-master', 'job-master'),
    ]);
    assert.deepEqual(
      index.get('e-take')?.map(use => [use.kind, use.label]),
      [['take', 'Shot “cafe”']]
    );
    assert.equal(index.get('e-take')?.[0]?.href, '/scene?character=cast-1&scene=cafe');
    assert.deepEqual(index.get('e-kept')?.map(use => use.kind), ['kept-take']);
    assert.ok(index.get('e-master')?.some(use => use.kind === 'master'));
  });

  it('a take’s chain points at another take: it is a reference there, not that Shot’s take', () => {
    const scenes = [
      scene('a', { takes: [take('job-a')], keptTakeId: 'job-a' }),
      scene('b', {
        takes: [take('job-b', { clipUrl: '/b.mp4',
            chainFrom: { sceneId: 'a', clipUrl: '/api/gallery/media/e-a?i=0', atSec: 4 }, })],
      }),
    ];
    const index = usesOf({ settings: { tools: { scene: { scenes } } }, extras: null }, [
      entry('e-a', 'job-a'),
    ]);
    const uses = index.get('e-a') ?? [];
    assert.ok(uses.some(use => use.kind === 'kept-take' && use.label === 'Shot “a”'));
    assert.ok(uses.some(use => use.kind === 'reference' && use.label === 'Shot “b”'));
    assert.ok(!uses.some(use => use.kind === 'take' && use.label === 'Shot “b”'));
  });

  it('a Cut version: an added shot, a pin, and a script’s kept takes', () => {
    const scenes = [
      scene('s1', {
        takes: [take('job-s1')],
        keptTakeId: 'job-s1',
        fromScript: { scriptId: 'script-9', sceneId: 'int-flat', shotId: 'x' },
      }),
    ];
    const cut = {
      extras: [{ id: 'x1', kind: 'media', media: { url: '/api/gallery/media/e-added?i=0' } }],
      versions: [
        {
          id: 'v1',
          name: 'First',
          savedAt: 1,
          scripts: ['script-9'],
          options: { shotEdits: { shots: { 'scenes:s1': { pin: { url: '/x.mp4', kind: 'video', entryId: 'e-pinned' } } } } },
        },
      ],
    };
    const index = usesOf({ settings: { tools: { scene: { scenes }, cut } }, extras: null }, [
      entry('e-added'),
      entry('e-pinned'),
      entry('e-s1', 'job-s1'),
    ]);
    assert.deepEqual(index.get('e-added')?.map(use => use.label), ['The edit now']);
    assert.deepEqual(index.get('e-pinned')?.map(use => use.label), ['Version “First”']);
    assert.ok(index.get('e-s1')?.some(use => use.kind === 'cut-version' && use.label === 'Version “First”'));
  });

  it('an outfit plate (the kept try-on), a dressed plate and a room by file name', () => {
    const characters = [
      {
        id: 'cast-1',
        name: 'Lead',
        looks: [{ id: 'look-1', name: 'Day', keptOutfit: { entryId: 'e-tryon' } }],
      },
    ] as unknown as CharacterRecord[];
    const index = usesOf(
      {
        settings: { tools: { scene: { scriptRooms: { 'script-1|ext-park': 'scene-room-park.png' } } } },
        extras: {
          characters,
          dressPlates: [{ key: 'dress|a|b|c', filename: 'day-dress-plate-1.png', at: 1 }],
          locations: [{ id: 'l1', name: 'Flat', photo: 'location-l1.png' }],
        },
      },
      [
        entry('e-tryon'),
        entry('e-plate', undefined, 'day-dress-plate-1.png'),
        entry('e-room', undefined, 'scene-room-park.png'),
        entry('e-loc', undefined, 'location-l1.png'),
      ]
    );
    assert.deepEqual(index.get('e-tryon')?.map(use => [use.kind, use.label]), [['outfit-plate', 'Lead · Day']]);
    assert.equal(index.get('e-plate')?.[0]?.kind, 'outfit-plate');
    assert.equal(index.get('e-room')?.[0]?.kind, 'room');
    assert.equal(index.get('e-loc')?.[0]?.label, 'Location “Flat”');
  });

  it('a reference: a Short still, the open story and a saved story', () => {
    const index = usesOf(
      {
        settings: {
          tools: {
            day: { stills: { morning: { promptId: 'job-short', imageUrl: '/a.png' } } },
            roleplay: { story: [{ id: 'beat-1', promptId: 'job-story' }] },
          },
        },
        extras: {
          roleplayLibrary: [{ id: 's', title: 'Saved', snapshot: { story: [{ promptId: 'job-saved' }] } }],
        },
      },
      [entry('e-short', 'job-short'), entry('e-story', 'job-story'), entry('e-saved', 'job-saved')]
    );
    assert.deepEqual(index.get('e-short')?.map(use => use.label), ['Short']);
    assert.deepEqual(index.get('e-story')?.map(use => use.label), ['Story (open)']);
    assert.deepEqual(index.get('e-saved')?.map(use => use.label), ['Story “Saved”']);
  });

  it('nothing saved: no places', () => {
    assert.deepEqual(playGalleryUseRecords({ settings: null, extras: null }), []);
  });
});
