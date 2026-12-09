/**
 * Large imports (2026-12-07, the user): a ComfyUI history import, uploads, a Gallery import or a
 * Cast transfer is checked in the background — never during a run — in the order the picture
 * check reads it (flagged, then unknown, then clean, highest score first), with a progress line,
 * and its pictures are shown to their owner meanwhile as Checking… (never anywhere else).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultEntryMayLeave,
  adultParentLookup,
  galleryEntriesForSync,
  isGalleryEntryHidden,
  isGalleryEntryOwnerVisiblePending,
  type GalleryAdultCheck,
} from './adult-check';
import {
  importedEntryAdultMark,
  nextPictureCheckEntry,
  runPictureCheckOnce,
  setPictureCheckOff,
  type PictureCheckAnswer,
} from './picture-check';
import { adultRecheckOrder, nextAdultRecheckEntry, runAdultRecheckOnce } from './adult-recheck';
import {
  importCheckProgressLine,
  nextImportCheckProgress,
  pendingImportCount,
} from './import-check-progress';
import { filterComfyGalleryEntries } from './comfyui-gallery';

afterEach(() => setPictureCheckOff(false));

const take = (id: string, adultCheck?: GalleryAdultCheck, extra: Partial<ComfyGalleryEntry> = {}) =>
  ({
    id,
    promptId: `p-${id}`,
    prompt: '',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(adultCheck ? { adultCheck } : {}),
    ...extra,
  }) as ComfyGalleryEntry;

/** An import held for the full check, already read by the picture check. */
const importRead = (
  id: string,
  flag: 'adult' | 'unknown' | 'clean',
  score?: number
): ComfyGalleryEntry =>
  take(id, {
    state: 'pending',
    sweep: true,
    imported: true,
    reason: 'no prompt',
    picture: { flag, ...(score !== undefined ? { score } : {}) },
    at: 1,
  });

describe('an import’s mark', () => {
  it('held for the full check (no words): imported, and read first to order the queue', () => {
    const mark = importedEntryAdultMark({ prompt: '' }, 1)!;
    assert.equal(mark.sweep, true);
    assert.equal(mark.imported, true);
    assert.equal(mark.classify, true);
    // Plain words: the picture-check hold, imported.
    const plain = importedEntryAdultMark({ prompt: 'a lighthouse at dusk' }, 1)!;
    assert.deepEqual([plain.classify, plain.imported, plain.sweep], [true, true, undefined]);
    // A withheld mark it carries stays withheld (not shown, not counted).
    const withheld = { state: 'withheld' as const, at: 1 };
    assert.equal(importedEntryAdultMark({ prompt: '', adultCheck: withheld }), withheld);
    // Words only (the e2e harness's switch, a Playwright build): held for the check, not read.
    const build = process.env.NEXT_PUBLIC_PLAYWRIGHT;
    try {
      setPictureCheckOff(true);
      assert.equal(importedEntryAdultMark({ prompt: '' }, 1)?.classify, true, 'refused elsewhere');
      process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
      setPictureCheckOff(true);
      assert.equal(importedEntryAdultMark({ prompt: '' }, 1)?.classify, undefined);
    } finally {
      if (build === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
      else process.env.NEXT_PUBLIC_PLAYWRIGHT = build;
    }
  });

  it('a clean read of an import held for the full check orders it — never lets it go', async () => {
    const held = take('i', importedEntryAdultMark({ prompt: '' }, 1));
    const marks: Array<Omit<GalleryAdultCheck, 'at'>> = [];
    let released = 0;
    const result = await runPictureCheckOnce(
      {
        entries: () => [held],
        refs: () => ['/api/comfyui/view?filename=i.png&subfolder=&type=output'],
        classify: async (): Promise<PictureCheckAnswer> => ({ flag: 'clean', score: 0.03, top: [2] }),
        release: () => (released += 1),
        mark: (_entry, check) => marks.push(check),
      },
      new Set()
    );
    assert.equal(result.status, 'clean');
    assert.equal(released, 0, 'still needs the full check');
    assert.equal(marks[0]!.sweep, true);
    assert.equal(marks[0]!.imported, true);
    assert.equal(marks[0]!.classify, undefined, 'read: the re-check may take it now');
    assert.deepEqual(marks[0]!.picture, { flag: 'clean', score: 0.03, frames: [2] });
  });

  it('a plain import the picture check flags stays an import (shown as Checking…)', async () => {
    const held = take('i', importedEntryAdultMark({ prompt: 'a lighthouse' }, 1));
    const marks: Array<Omit<GalleryAdultCheck, 'at'>> = [];
    await runPictureCheckOnce(
      {
        entries: () => [held],
        refs: () => ['/api/comfyui/view?filename=i.png&subfolder=&type=output'],
        classify: async () => ({ flag: 'adult', score: 0.7 }),
        release: () => undefined,
        mark: (_entry, check) => marks.push(check),
      },
      new Set()
    );
    assert.equal(marks[0]!.sweep, true);
    assert.equal(marks[0]!.imported, true);
  });
});

describe('the re-check’s order', () => {
  it('new takes first; then imports flagged, unknown (or unread), clean — highest score first', () => {
    const entries = [
      importRead('clean-hi', 'clean', 0.09),
      importRead('unknown', 'unknown'),
      importRead('adult-lo', 'adult', 0.2),
      importRead('clean-lo', 'clean', 0.01),
      take('legacy-import', { state: 'pending', sweep: true, imported: true, at: 1 }),
      importRead('adult-hi', 'adult', 0.9),
      take('new-take', { state: 'pending', sweep: true, picture: { flag: 'unknown' }, at: 1 }),
    ];
    const order: string[] = [];
    const tried = new Set<string>();
    for (let next = nextAdultRecheckEntry(entries, tried); next; next = nextAdultRecheckEntry(entries, tried)) {
      order.push(next.id);
      tried.add(next.id);
    }
    assert.deepEqual(order, [
      'new-take',
      'adult-hi',
      'adult-lo',
      'unknown',
      'legacy-import',
      'clean-hi',
      'clean-lo',
    ]);
    assert.deepEqual(adultRecheckOrder(importRead('x', 'adult', 0.5)), [1, 0, -0.5]);
  });

  it('an import still being read is not the re-check’s yet', () => {
    const reading = take('r', importedEntryAdultMark({ prompt: '' }, 1));
    assert.equal(nextAdultRecheckEntry([reading], new Set()), null);
  });
});

describe('never during a run', () => {
  it('the re-check skips imports while a run renders; new takes are still checked', async () => {
    const entries = [importRead('imp', 'adult', 0.9), take('new', { state: 'pending', sweep: true, at: 1 })];
    const checked: string[] = [];
    const steps = {
      llmFree: async () => true,
      runGoing: () => true,
      entries: () => entries,
      imageUrl: (entry: ComfyGalleryEntry) => `/api/comfyui/view?filename=${entry.id}.png`,
      check: async (url: string) => {
        checked.push(url);
        return { verdict: 'pass' as const, reason: 'ok', reply: { answer: 'yes' as const, confidence: 95, people: 1 } };
      },
      setMark: () => undefined,
    };
    const tried = new Set<string>();
    assert.equal((await runAdultRecheckOnce(steps, tried)).status, 'passed');
    assert.equal((await runAdultRecheckOnce(steps, tried)).status, 'none', 'the import waits');
    assert.deepEqual(checked, ['/api/comfyui/view?filename=new.png']);
    // The run ended: the import is checked.
    assert.equal((await runAdultRecheckOnce({ ...steps, runGoing: () => false }, tried)).status, 'passed');
    assert.equal(checked.length, 2);
  });

  it('the picture check reads new takes first and leaves imports for after the run', () => {
    const imported = take('imp', importedEntryAdultMark({ prompt: '' }, 1));
    const fresh = take('new', { state: 'pending', classify: true, at: 1 });
    assert.equal(nextPictureCheckEntry([imported, fresh], new Set())?.id, 'new');
    assert.equal(nextPictureCheckEntry([imported], new Set(), { importsPaused: true }), null);
    assert.equal(nextPictureCheckEntry([imported], new Set())?.id, 'imp');
  });
});

describe('progress', () => {
  it('"Checking 120 imported pictures — 40 done"; more arriving adds to the total', () => {
    let progress = nextImportCheckProgress(null, 120);
    assert.equal(importCheckProgressLine(progress), 'Checking 120 imported pictures — 0 done');
    progress = nextImportCheckProgress(progress, 80);
    assert.equal(importCheckProgressLine(progress), 'Checking 120 imported pictures — 40 done');
    progress = nextImportCheckProgress(progress, 90); // 10 more brought in
    assert.equal(importCheckProgressLine(progress), 'Checking 130 imported pictures — 40 done');
    assert.equal(
      importCheckProgressLine(progress, { waitingForRun: true }),
      'Checking 130 imported pictures — 40 done (waiting for the run to finish)'
    );
    assert.equal(nextImportCheckProgress(progress, 0), null, 'all done: the line goes');
    assert.equal(importCheckProgressLine(nextImportCheckProgress(null, 1)), 'Checking 1 imported picture — 0 done');
  });

  it('counts imports still held — not new takes, not settled ones', () => {
    assert.equal(
      pendingImportCount([
        importRead('a', 'adult'),
        take('b', importedEntryAdultMark({ prompt: 'plain' }, 1)),
        take('c', { state: 'pending', sweep: true, at: 1 }),
        take('d', { state: 'passed', at: 1 }),
        take('e', { state: 'withheld', at: 1 }),
      ]),
      2
    );
  });
});

describe('shown to its owner meanwhile — and nowhere else', () => {
  const pending = importRead('imp', 'unknown');
  const withheldParent = take('w', { state: 'withheld', at: 1 });
  const fromWithheld = take('child', { ...pending.adultCheck! }, { parentGalleryEntryId: 'w' });
  const newTake = take('new', { state: 'pending', sweep: true, at: 1 });
  const all = [pending, withheldParent, fromWithheld, newTake, take('plain')];
  const parentOf = adultParentLookup(all);

  it('the owner’s Gallery lists the pending import; other held takes stay out', () => {
    assert.equal(isGalleryEntryOwnerVisiblePending(pending, parentOf), true);
    assert.equal(isGalleryEntryOwnerVisiblePending(fromWithheld, parentOf), false);
    assert.equal(isGalleryEntryOwnerVisiblePending(newTake, parentOf), false);
    assert.equal(isGalleryEntryOwnerVisiblePending(withheldParent, parentOf), false);
    assert.deepEqual(
      filterComfyGalleryEntries(all, { ownerPendingImports: true }).map(entry => entry.id),
      ['imp', 'plain']
    );
    // Any other list (a film, the Cut room, a picker): left out.
    assert.deepEqual(
      filterComfyGalleryEntries(all, {}).map(entry => entry.id),
      ['plain']
    );
  });

  it('it still never leaves the app: hidden, may not leave, synced as a bare stub', () => {
    assert.equal(isGalleryEntryHidden(pending), true);
    assert.equal(adultEntryMayLeave(pending, parentOf), false);
    const [stub] = galleryEntriesForSync([{ ...pending, prompt: 'secret words' }]);
    assert.equal(stub!.prompt, '');
    assert.deepEqual(stub!.images, []);
  });
});
