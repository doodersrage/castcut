import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CharacterRecord } from '../character/os';
import {
  collectCastPlateMediaTokens,
  galleryEntryMatchesCastPlate,
  collectGalleryReferencedEntryIds,
  galleryEntryIsReferenced,
  galleryMediaMatchTokens,
  galleryReferenceTokens,
  partitionGalleryForArchivePurge,
} from './protected-ids';
import { registerGalleryReferenceSource } from './reference-sources';

function character(overrides: Partial<CharacterRecord> = {}): CharacterRecord {
  return {
    id: 'char-1',
    name: 'Rin',
    version: 1,
    updatedAt: 1,
    activeLookId: 'look-1',
    looks: [
      {
        id: 'look-1',
        name: 'Main',
        createdAt: 1,
        keeperEntryIds: ['keeper-1'],
        reference: {
          originalUrl: '/api/gallery/media/plate-src?variant=original',
          originalFilename: 'ComfyUI_plate_00001_.png',
          isolatedUrl: '/api/gallery/media/identity?id=cut',
          isolatedFilename: 'plate-cut.png',
          isolated: true,
          isolateSubject: true,
        },
      },
    ],
    ...overrides,
  };
}

function entry(
  id: string,
  overrides: Partial<{
    favorite: boolean;
    reviewRating: 1 | 2 | 3 | 4 | 5;
    filename: string;
  }> = {}
) {
  return {
    id,
    queuedAt: 1,
    favorite: overrides.favorite,
    reviewRating: overrides.reviewRating,
    images: overrides.filename
      ? [{ filename: overrides.filename, subfolder: '', type: 'output' }]
      : [],
  };
}

describe('galleryMediaMatchTokens', () => {
  it('extracts gallery media entry ids', () => {
    const tokens = galleryMediaMatchTokens('/api/gallery/media/abc123?variant=original');
    assert.ok(tokens.includes('id:abc123'));
  });

  it('extracts filename query params', () => {
    const tokens = galleryMediaMatchTokens(
      '/api/comfyui/view?filename=ComfyUI_00001_.png&type=output'
    );
    assert.ok(tokens.includes('comfyui_00001_.png'));
  });

  it('skips identity media as an entry id', () => {
    const tokens = galleryMediaMatchTokens('/api/gallery/media/identity?id=cut');
    assert.ok(!tokens.some(token => token.startsWith('id:identity')));
  });
});

describe('partitionGalleryForArchivePurge', () => {
  it('keeps favorites, ratings, look keepers, and cast look plates', () => {
    const characters = [character()];
    const plateTokens = collectCastPlateMediaTokens(characters);
    assert.ok(plateTokens.has('id:plate-src'));
    assert.ok(plateTokens.has('comfyui_plate_00001_.png'));
    assert.ok(plateTokens.has('id:keeper-1'));

    const entries = [
      entry('junk-1'),
      entry('fav-1', { favorite: true }),
      entry('rated-1', { reviewRating: 5 }),
      entry('keeper-1'),
      entry('plate-src', { filename: 'other.png' }),
      entry('by-filename', { filename: 'ComfyUI_plate_00001_.png' }),
      entry('junk-2'),
    ];

    assert.equal(galleryEntryMatchesCastPlate(entries[4]!, plateTokens), true);
    assert.equal(galleryEntryMatchesCastPlate(entries[5]!, plateTokens), true);

    const { protected: kept, purgeable } = partitionGalleryForArchivePurge(entries, characters);
    assert.deepEqual(
      kept.map(e => e.id).sort(),
      ['by-filename', 'fav-1', 'keeper-1', 'plate-src', 'rated-1']
    );
    assert.deepEqual(
      purgeable.map(e => e.id).sort(),
      ['junk-1', 'junk-2']
    );
  });

  it('purges everything when Cast has no plates and nothing is rated', () => {
    const bare: CharacterRecord = {
      id: 'char-2',
      name: 'Bare',
      version: 1,
      updatedAt: 1,
      activeLookId: 'look-1',
      looks: [{ id: 'look-1', name: 'Main', createdAt: 1 }],
    };
    const entries = [entry('a'), entry('b')];
    const { protected: kept, purgeable } = partitionGalleryForArchivePurge(entries, [bare]);
    assert.equal(kept.length, 0);
    assert.deepEqual(
      purgeable.map(e => e.id).sort(),
      ['a', 'b']
    );
  });
});

// R1b: renders the production uses (reference-sources.ts) are protected like keepers.
describe('production references', () => {
  const take = {
    ...entry('8a6c1f8e-0000-4000-8000-000000000001', { filename: 'ComfyUI_take_00007_.png' }),
    promptId: 'prompt-take-1',
  };
  const other = { ...entry('8a6c1f8e-0000-4000-8000-000000000002'), promptId: 'prompt-other' };

  it('matches an entry by prompt id, entry id, kept-copy URL or ComfyUI file', () => {
    const match = (value: string) => galleryEntryIsReferenced(take, galleryReferenceTokens([value]));
    assert.ok(match('prompt-take-1'));
    assert.ok(match('8a6c1f8e-0000-4000-8000-000000000001'));
    assert.ok(match('/api/gallery/media/8a6c1f8e-0000-4000-8000-000000000001?variant=original'));
    assert.ok(match('/api/comfyui/view?filename=ComfyUI_take_00007_.png&type=output'));
    assert.ok(!match('prompt-other'));
    assert.ok(!galleryEntryIsReferenced(take, new Set()));
  });

  it('stops Purge rest, Archive & purge, and size limit when a registered source throws, naming the list (#1079)', async () => {
    const {
      clearGalleryReferenceSourcesForTests,
      resetUnreadReferenceWarningsForTests,
    } = await import('./reference-sources');
    const { getSystemTrayMessagesSnapshot, clearSystemTrayMessages } = await import(
      '../app/system-tray-messages'
    );
    const { capGalleryForSavedWork, nothingToPurgeMessage } = await import('./protected-ids');
    const { archiveThenPurgeGalleryEntries, purgeGalleryRestOnly } = await import(
      './archive-purge'
    );

    // Provide a minimal window so pushSystemTrayMessage records the notice.
    const prevWindow = (globalThis as { window?: unknown }).window;
    const win = Object.assign(new EventTarget(), {
      setTimeout,
      clearTimeout,
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    });
    (globalThis as { window?: unknown }).window = win;
    try {
      clearSystemTrayMessages();
      resetUnreadReferenceWarningsForTests?.();
      clearGalleryReferenceSourcesForTests?.();

      registerGalleryReferenceSource(() => ['prompt-take-1', null, '  '], 'Healthy list');
      registerGalleryReferenceSource(() => {
        throw new Error('unreadable');
      }, 'Short seasons');

      // 1. partitionGalleryForArchivePurge deletes nothing and names the failed list.
      const { protected: kept, purgeable } = partitionGalleryForArchivePurge([take, other], []);
      assert.deepEqual(
        kept.map(item => item.id),
        [take.id, other.id]
      );
      assert.deepEqual(purgeable, []);
      assert.match(nothingToPurgeMessage(kept.length), /Short seasons/);

      // 2. Purge rest deletes nothing and names the failed list.
      const asFull = (item: typeof take) =>
        ({ ...item, prompt: '', comfyUrl: '', status: 'completed' }) as Parameters<
          typeof purgeGalleryRestOnly
        >[0][number];
      const removedRest: string[] = [];
      const restResult = purgeGalleryRestOnly([asFull(take), asFull(other)], {
        characters: [],
        removeEntries: ids => removedRest.push(...ids),
      });
      assert.equal(restResult.purged, 0);
      assert.deepEqual(removedRest, []);
      assert.match(restResult.message, /Short seasons/);

      // 3. Archive & purge deletes nothing and names the failed list.
      const removedArchive: string[] = [];
      const archiveResult = await archiveThenPurgeGalleryEntries([asFull(take), asFull(other)], {
        characters: [],
        readCurrent: () => ({ entries: [asFull(take), asFull(other)], characters: [] }),
        removeEntries: ids => removedArchive.push(...ids),
      });
      assert.equal(archiveResult.purged, 0);
      assert.deepEqual(removedArchive, []);
      assert.match(archiveResult.message, /Short seasons/);

      // 4. Size limit trims nothing and notifies once (not on repeated calls).
      const cap1 = capGalleryForSavedWork([take, other], 1, []);
      const cap2 = capGalleryForSavedWork([take, other], 1, []);
      assert.deepEqual(cap1.evicted, []);
      assert.deepEqual(cap2.evicted, []);
      assert.equal(cap1.kept.length, 2);
      const notices = getSystemTrayMessagesSnapshot().filter(m => /Short seasons/.test(m.text));
      assert.equal(notices.length, 1, 'size-limit warning fires once, not on every render');
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});
