import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CharacterRecord } from '../character/os';
import { capGalleryEntriesForLocalStorage, isGalleryCapKeeper, type GalleryCapEntry } from './cap';
import { partitionGalleryForArchivePurge, type GalleryProtectableEntry } from './protected-ids';
import {
  changeGalleryTake,
  galleryEntryIsFilmTake,
  galleryRatingTeaches,
  galleryLightboxNoteTarget,
  galleryTakeChangeMessage,
  galleryTakeMarksOf,
  readGalleryTakeMarks,
  galleryTakeKeeperKeys,
  rateGalleryTakes,
  registerGalleryTakeSource,
  type GalleryTakeMarks,
  type GalleryTakeSource,
} from './take-marks';

/**
 * Gallery item 5, PR 1 (2026-12-10): a film take kept, approved or rated 4★+ on its Shot stays
 * through the Gallery's local cap and Archive & purge, though its Gallery entry has no rating.
 * No reference source is registered here, so the takes are found by their marks alone.
 */
const entry = (
  id: string,
  at: number,
  extra: Partial<GalleryCapEntry & GalleryProtectableEntry> = {}
): GalleryCapEntry & GalleryProtectableEntry => ({
  id,
  promptId: `p-${id}`,
  queuedAt: at,
  completedAt: at,
  images: [],
  ...extra,
});

function source(
  marks: Record<string, GalleryTakeMarks>,
  rate: GalleryTakeSource['rate'] = () => ({ written: 0 })
): GalleryTakeSource {
  return { marks: () => new Map(Object.entries(marks)), rate };
}

const takes = {
  // Matched by the entry's prompt id (a take's id is its job id).
  'p-starred': { stars: 4 },
  'p-kept': { kept: true },
  'p-approved': { review: 'approved' as const },
  'p-three': { stars: 3 },
  'p-rejected': { review: 'rejected' as const },
};

// Oldest first: the keeper takes are the oldest, so a plain trim would drop them first.
const entries = [
  entry('starred', 1),
  entry('kept', 2),
  entry('approved', 3),
  entry('three', 4),
  entry('rejected', 5),
  entry('plain-1', 6),
  entry('plain-2', 7),
  entry('plain-3', 8),
];

afterEach(() => registerGalleryTakeSource(null));

describe('film takes that are keepers on their Shot stay through the local cap (cap.ts)', () => {
  it('4★+ take stars, the kept take and an approved take are kept; a 3★ or rejected take is not', () => {
    registerGalleryTakeSource(source(takes));
    const { kept, evicted } = capGalleryEntriesForLocalStorage(entries, 5);
    assert.deepEqual(kept.map(item => item.id).sort(), [
      'approved',
      'kept',
      'plain-2',
      'plain-3',
      'starred',
    ]);
    assert.deepEqual(evicted.map(item => item.id).sort(), ['plain-1', 'rejected', 'three']);
  });

  it('isGalleryCapKeeper reads the keeper takes it is given, by entry id or prompt id', () => {
    const keys = new Set(['p-starred', 'approved']);
    assert.equal(isGalleryCapKeeper(entry('starred', 1), undefined, keys), true);
    assert.equal(isGalleryCapKeeper(entry('approved', 1), undefined, keys), true);
    assert.equal(isGalleryCapKeeper(entry('three', 1), undefined, keys), false);
    // A Gallery 4★ is a keeper as before.
    assert.equal(isGalleryCapKeeper(entry('x', 1, { reviewRating: 4 }), undefined, keys), true);
  });

  it('when the Scene data would not read, nothing is trimmed (unknown is not "none")', () => {
    registerGalleryTakeSource({
      marks: () => {
        throw new Error('bad settings');
      },
      rate: () => ({ written: 0 }),
    });
    assert.equal(galleryTakeKeeperKeys(), null);
    const { kept, evicted } = capGalleryEntriesForLocalStorage(entries, 5);
    assert.equal(kept.length, entries.length);
    assert.equal(evicted.length, 0);
  });

  it('with no source registered (Prompt Studio), the cap is as before', () => {
    const { evicted } = capGalleryEntriesForLocalStorage(entries, 5);
    assert.deepEqual(evicted.map(item => item.id).sort(), ['approved', 'kept', 'starred']);
  });
});

describe('film takes that are keepers stay through Archive & purge (protected-ids.ts)', () => {
  const characters: CharacterRecord[] = [];

  it('keeper takes are protected; other takes and plain entries are purgeable', () => {
    registerGalleryTakeSource(source(takes));
    const { protected: kept, purgeable } = partitionGalleryForArchivePurge(entries, characters);
    assert.deepEqual(kept.map(item => item.id).sort(), ['approved', 'kept', 'starred']);
    assert.deepEqual(purgeable.map(item => item.id).sort(), [
      'plain-1',
      'plain-2',
      'plain-3',
      'rejected',
      'three',
    ]);
  });

  it('when the Scene data would not read, nothing is purged', () => {
    registerGalleryTakeSource({
      marks: () => {
        throw new Error('bad settings');
      },
      rate: () => ({ written: 0 }),
    });
    const { purgeable } = partitionGalleryForArchivePurge(entries, characters);
    assert.equal(purgeable.length, 0);
  });
});

describe('a Gallery rating goes to the take (rateGalleryTakes)', () => {
  it('sends every id the entries answer to, and the stars', () => {
    const calls: Array<{ keys: string[]; stars: number | null }> = [];
    registerGalleryTakeSource(
      source({}, (keys, stars) => {
        calls.push({ keys: [...keys].sort(), stars });
        return { written: 1 };
      })
    );
    assert.deepEqual(rateGalleryTakes([entry('a', 1), entry('b', 2)], 5), { written: 1 });
    assert.deepEqual(calls, [{ keys: ['a', 'b', 'p-a', 'p-b'], stars: 5 }]);
  });

  it('a write that fails says so; no source writes nothing', () => {
    assert.deepEqual(rateGalleryTakes([entry('a', 1)], 4), { written: 0 });
    registerGalleryTakeSource(
      source({}, () => {
        throw new Error('quota');
      })
    );
    assert.deepEqual(rateGalleryTakes([entry('a', 1)], 4), { failed: 'quota' });
  });
});

describe('a take’s marks and changes from the Gallery (Gallery item 5, PR 1 remainder)', () => {
  it('finds an entry’s take by its id or prompt id; no source: no entry is a take', () => {
    assert.equal(readGalleryTakeMarks()?.size, 0);
    registerGalleryTakeSource(source({ 'p-kept': { kept: true, note: 'good' } }));
    const marks = readGalleryTakeMarks();
    assert.deepEqual(galleryTakeMarksOf(entry('kept', 1), marks), { kept: true, note: 'good' });
    assert.equal(galleryTakeMarksOf(entry('plain', 1), marks), undefined);
  });

  it('a source that won’t read: null, never "no marks"', () => {
    registerGalleryTakeSource({
      marks: () => {
        throw new Error('bad data');
      },
      rate: () => ({ written: 0 }),
    });
    assert.equal(readGalleryTakeMarks(), null);
  });

  it('passes the entry’s keys and the change on; a throw is a failure, said', () => {
    const seen: Array<[string[], unknown]> = [];
    registerGalleryTakeSource({
      ...source({}),
      change: (keys, change) => {
        seen.push([[...keys], change]);
        return { written: 1 };
      },
    });
    assert.deepEqual(changeGalleryTake(entry('a', 1), { kind: 'keep' }), { written: 1 });
    assert.deepEqual(seen, [[['a', 'p-a'], { kind: 'keep' }]]);
    registerGalleryTakeSource({
      ...source({}),
      change: () => {
        throw new Error('quota');
      },
    });
    const failed = changeGalleryTake(entry('a', 1), { kind: 'keep' });
    assert.deepEqual(failed, { failed: 'quota' });
    assert.match(galleryTakeChangeMessage(failed) ?? '', /could not be updated: quota/);
  });

  it('says why nothing was written', () => {
    assert.equal(galleryTakeChangeMessage({ written: 1 }), null);
    assert.match(galleryTakeChangeMessage({ refused: 'kept' }) ?? '', /kept take/);
    assert.match(galleryTakeChangeMessage({ refused: 'note-changed', note: 'x' }) ?? '', /nothing was written over it/);
    assert.match(galleryTakeChangeMessage({ refused: 'run-busy' }) ?? '', /run is working/);
    assert.match(galleryTakeChangeMessage({ written: 0 }) ?? '', /no longer a take/);
    // No source that writes: nothing.
    registerGalleryTakeSource(source({}));
    assert.deepEqual(changeGalleryTake(entry('a', 1), { kind: 'keep' }), { written: 0 });
  });
});

describe('which note the lightbox edits', () => {
  it('a take’s own, an entry’s own, or none while the Shots would not read', () => {
    const marks = new Map([['p-kept', { kept: true }]]);
    assert.equal(galleryLightboxNoteTarget(entry('kept', 1), marks), 'take');
    assert.equal(galleryLightboxNoteTarget(entry('plain', 1), marks), 'entry');
    assert.equal(galleryLightboxNoteTarget(entry('plain', 1), new Map()), 'entry');
    assert.equal(galleryLightboxNoteTarget(entry('kept', 1), null), 'none');
  });
});

describe('a film take’s rating teaches nothing unless the setting says so (Gallery item 5, PR 2)', () => {
  it('a plain picture teaches; a take does not, unless filmTakeRatingsTeach is on', () => {
    registerGalleryTakeSource(source({ 'p-take': { stars: 4 } }));
    assert.equal(galleryRatingTeaches(entry('plain', 1), {}), true);
    assert.equal(galleryRatingTeaches(entry('take', 1), {}), false);
    assert.equal(galleryRatingTeaches(entry('take', 1), { filmTakeRatingsTeach: false }), false);
    assert.equal(galleryRatingTeaches(entry('take', 1), { filmTakeRatingsTeach: true }), true);
    assert.equal(galleryEntryIsFilmTake(entry('take', 1)), true);
    assert.equal(galleryEntryIsFilmTake(entry('plain', 1)), false);
  });

  it('no take source (Studio without Play): every rating teaches, as before', () => {
    assert.equal(galleryRatingTeaches(entry('take', 1), {}), true);
    assert.equal(galleryEntryIsFilmTake(entry('take', 1)), false);
  });

  it('Shots that would not read: nothing is taught (a take can’t be told apart)', () => {
    registerGalleryTakeSource({
      marks: () => {
        throw new Error('bad data');
      },
      rate: () => ({ written: 0 }),
    });
    assert.equal(galleryRatingTeaches(entry('plain', 1), {}), false);
    assert.equal(galleryRatingTeaches(entry('plain', 1), { filmTakeRatingsTeach: true }), true);
    assert.equal(galleryEntryIsFilmTake(entry('plain', 1)), true);
  });
});
