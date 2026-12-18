import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  galleryUsageCounts,
  galleryUsageIndex,
  galleryUseLine,
  type GalleryMatchableEntry,
  type GalleryUseRecord,
} from './usage';

const entry = (
  id: string,
  extra: Partial<GalleryMatchableEntry> & { filename?: string } = {}
): GalleryMatchableEntry => ({
  id,
  promptId: extra.promptId,
  images: [{ filename: extra.filename ?? `${id}.png`, subfolder: '', type: 'output' }],
  ...(extra.durableOriginalPath ? { durableOriginalPath: extra.durableOriginalPath } : {}),
});

describe('galleryUsageIndex', () => {
  it('matches by prompt id, entry id, media URL and file name', () => {
    const entries = [
      entry('11111111-1111-4111-8111-111111111111', { promptId: 'job-a' }),
      entry('22222222-2222-4222-8222-222222222222'),
      entry('e3', { filename: 'Room_0001.png' }),
      entry('e4'),
      entry('e5'),
    ];
    const records: GalleryUseRecord[] = [
      { kind: 'take', label: 'Shot “Cafe”', href: '/scene?scene=s1', refs: ['job-a'] },
      {
        kind: 'cast-plate',
        label: 'Cast plate',
        refs: ['/api/gallery/media/22222222-2222-4222-8222-222222222222?i=0'],
      },
      {
        kind: 'room',
        label: 'Room of “Park”',
        refs: ['/api/comfyui/view?filename=Room_0001.png&type=input'],
      },
      { kind: 'reference', label: 'Reference', refs: ['e4'] },
    ];
    const index = galleryUsageIndex(entries, records);
    assert.deepEqual(index.get('11111111-1111-4111-8111-111111111111'), [
      { kind: 'take', label: 'Shot “Cafe”', href: '/scene?scene=s1' },
    ]);
    assert.equal(index.get('22222222-2222-4222-8222-222222222222')?.[0]?.kind, 'cast-plate');
    assert.equal(index.get('e3')?.[0]?.kind, 'room');
    assert.equal(index.get('e4')?.[0]?.kind, 'reference');
    assert.equal(index.has('e5'), false, 'an entry nothing names is not used');
  });

  it('lists a place once, sorted by kind, and ignores words and empty refs', () => {
    const entries = [entry('e1', { promptId: 'job-1' })];
    const records: GalleryUseRecord[] = [
      { kind: 'film', label: 'Film “B”', refs: ['job-1'] },
      { kind: 'kept-take', label: 'Shot “A”', refs: ['job-1', 'e1', null, '', undefined] },
      { kind: 'kept-take', label: 'Shot “A”', refs: ['e1.png'] },
      { kind: 'reference', label: 'Nothing', refs: ['hands wrong'] },
    ];
    const uses = galleryUsageIndex(entries, records).get('e1');
    assert.deepEqual(
      uses?.map(use => use.kind),
      ['kept-take', 'film']
    );
  });

  it('is empty with no records', () => {
    assert.equal(galleryUsageIndex([entry('e1')], []).size, 0);
  });
});

describe('galleryUsageCounts', () => {
  it('counts used, unused and each kind', () => {
    const entries = [entry('a'), entry('b'), entry('c')];
    const index = galleryUsageIndex(entries, [
      { kind: 'take', label: 'T', refs: ['a'] },
      { kind: 'film', label: 'F', refs: ['a', 'b'] },
    ]);
    const counts = galleryUsageCounts(entries, index);
    assert.equal(counts.total, 3);
    assert.equal(counts.used, 2);
    assert.equal(counts.unused, 1);
    assert.equal(counts.byKind.take, 1);
    assert.equal(counts.byKind.film, 2);
    assert.equal(counts.byKind.room, 0);
    assert.equal(counts.films, 0);
  });

  it('never counts a finished film as unused', () => {
    const film = { ...entry('f'), derivedKind: 'film' as const };
    const counts = galleryUsageCounts([film, entry('x')], new Map());
    assert.deepEqual([counts.unused, counts.films, counts.used], [1, 1, 0]);
  });
});

describe('galleryUseLine', () => {
  it('names the kind and the place', () => {
    assert.equal(galleryUseLine({ kind: 'outfit-plate', label: 'Red dress' }), 'Dressed plate · Red dress');
    // docs/glossary.md: the Cast's base picture is the plate (was Cast plate).
    assert.equal(galleryUseLine({ kind: 'cast-plate', label: 'Default' }), 'Plate · Default');
  });
});
