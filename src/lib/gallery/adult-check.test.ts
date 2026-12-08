/**
 * A still the adult-appearance gate holds (pending) or withheld never appears: not in the
 * Gallery list, a film, an export or a sync push — and the server keeps no copy of it.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultParentLookup,
  galleryEntriesForSync,
  heldGalleryPromptIds,
  inheritedAdultCheck,
  isGalleryEntryHidden,
  isGalleryEntryHiddenIn,
  withoutHiddenGalleryEntries,
  type GalleryAdultCheckState,
} from './adult-check';
import { filterComfyGalleryEntries } from './comfyui-gallery';
import { isFilmSourceStill, resolveFilmPlaylist } from '../film/character-film';
import { isGalleryStitchableVideo } from './video-stitch';
import { selectLoraDatasetEntries } from './lora-dataset-export';
import { mergeGalleryWithServer } from './server-sync';
import { mergeDaySlotStills } from '../day/planner';
import { mergeRoleplayStoryStills } from '../story/roleplay-gallery-takes';
import { resetServerStorageFingerprints, syncNamespaceToServer } from '../storage/sync';
import { closeStudioDb, getStudioDb } from '../sqlite/studio-db';
import {
  isGalleryEntryIdHidden,
  readGalleryEntries,
  upsertGalleryEntries,
} from '../sqlite/gallery';

function entry(id: string, state?: GalleryAdultCheckState, extra?: Partial<ComfyGalleryEntry>) {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `Explicit sex photo ${id}`,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    favorite: true,
    reviewRating: 5,
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

const visible = entry('ok', 'passed');
const unchecked = entry('free', 'unchecked');
const plain = entry('plain');
const pending = entry('wait', 'pending');
const withheld = entry('gone', 'withheld');
const ALL = [visible, unchecked, plain, pending, withheld];

describe('gallery adult check (withheld / pending entries)', () => {
  it('hides pending, withheld and legacy unchecked entries (2026-12-06)', () => {
    assert.deepEqual(
      ALL.map(isGalleryEntryHidden),
      [false, true, false, true, true]
    );
    assert.deepEqual(withoutHiddenGalleryEntries(ALL).map(e => e.id), ['ok', 'plain']);
  });

  it('never lists them in the Gallery, whatever the filter', () => {
    for (const filter of [{}, { status: 'all' as const }, { favoritesOnly: true }, { minRating: 5 as const }]) {
      assert.deepEqual(
        filterComfyGalleryEntries(ALL, filter).map(e => e.id),
        ['ok', 'plain'],
        JSON.stringify(filter)
      );
    }
  });

  it('never puts them in a film', () => {
    const refs = ALL.map(e => ({ ...e, viewUrl: `/view/${e.id}.png` }));
    assert.deepEqual(refs.filter(isFilmSourceStill).map(e => e.id), ['ok', 'plain']);
    const playlist = resolveFilmPlaylist(
      { items: refs.map(e => ({ entryId: e.id, included: true })), stillHoldSec: 2, updatedAt: 0 },
      refs
    );
    assert.deepEqual(playlist.map(shot => shot.entryId), ['ok', 'plain']);
    const clip = { ...withheld, viewUrl: '/view/gone.mp4' };
    assert.equal(isGalleryStitchableVideo(clip), false);
    assert.equal(isGalleryStitchableVideo({ ...clip, adultCheck: undefined }), true);
  });

  it('never exports them (LoRA dataset, even when picked)', () => {
    // A stored 'unchecked' one may not leave the app either (2026-12-06).
    assert.deepEqual(selectLoraDatasetEntries(ALL).map(e => e.id), ['ok', 'plain']);
    assert.deepEqual(
      selectLoraDatasetEntries(ALL, { selectedIds: ['gone', 'wait', 'ok'] }).map(e => e.id),
      ['ok']
    );
  });

  it('syncs them only as bare stubs (no prompt, no images)', () => {
    const synced = galleryEntriesForSync(ALL);
    assert.deepEqual([synced[0], synced[2]], [visible, plain]);
    for (const stub of [synced[1]!, ...synced.slice(3)]) {
      assert.equal(stub.prompt, '');
      assert.deepEqual(stub.images, []);
      assert.equal(stub.comfyUrl, '');
      assert.equal('favorite' in stub, false);
      assert.ok(isGalleryEntryHidden(stub));
    }
  });

  it('pushes the stubs through storage sync', async () => {
    resetServerStorageFingerprints();
    const bodies: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return { ok: true, json: async () => ({}) } as Response;
    }) as typeof fetch;
    try {
      await syncNamespaceToServer('comfy-gallery', ALL);
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(bodies.length, 1);
    assert.match(bodies[0]!, /Explicit sex photo ok/);
    // Never a held take's prompt; a withheld one's file name never either (2026-12-08: a take
    // waiting for the check sends only its file's address, for the server's own check — the
    // server queues it and keeps it in no Gallery row).
    assert.doesNotMatch(bodies[0]!, /Explicit sex photo (?:wait|gone|free)|gone\.png/);
    const sent = JSON.parse(bodies[0]!) as { data: Array<Record<string, unknown>> };
    for (const stub of sent.data.filter(entry => entry.id === 'wait' || entry.id === 'free')) {
      const { adultCheckRef, ...rest } = stub;
      assert.match(String(adultCheckRef), /^\/api\/comfyui\/view\?filename=(?:wait|free)\.png&/);
      assert.doesNotMatch(JSON.stringify(rest), /wait\.png|free\.png/);
    }
  });

  it('keeps a local hidden entry hidden when the server has an older copy', () => {
    const serverCopy = { ...withheld, adultCheck: undefined, completedAt: 9999 };
    const { merged } = mergeGalleryWithServer([withheld], [serverCopy]);
    assert.equal(merged.length, 1);
    assert.ok(isGalleryEntryHidden(merged[0]));
  });

  it('hides what is made from a hidden picture — a variation too (2026-12-06)', () => {
    assert.equal(inheritedAdultCheck(withheld, 'soft-pass', 5)?.state, 'withheld');
    assert.equal(inheritedAdultCheck(pending, 'i2v', 5)?.state, 'pending');
    assert.equal(inheritedAdultCheck(withheld, 'variation', 5)?.state, 'withheld');
    assert.equal(inheritedAdultCheck(visible, 'refine', 5)?.state, 'passed');
    assert.equal(inheritedAdultCheck(plain, 'refine', 5), undefined);
  });

  it('hides an older clip, upscale or film of a held take — up the chain, nothing stored changed', () => {
    // Made before marks were inherited: no mark of their own.
    const clip = entry('clip', undefined, { parentGalleryEntryId: 'gone', derivedKind: 'i2v' });
    const upscale = entry('up', undefined, { parentGalleryEntryId: 'clip', derivedKind: 'upscale' });
    const ofUnchecked = entry('of-free', undefined, { parentGalleryEntryId: 'free' });
    const ofPending = entry('of-wait', 'passed', { parentGalleryEntryId: 'wait' });
    const ofPassed = entry('of-ok', undefined, { parentGalleryEntryId: 'ok' });
    const film = entry('film', undefined, {
      derivedKind: 'film',
      cutRecipe: { version: 1, shots: [{ entryId: 'ok' }, { entryId: 'gone' }] },
    } as Partial<ComfyGalleryEntry>);
    const gallery = [...ALL, clip, upscale, ofUnchecked, ofPending, ofPassed, film];
    const before = JSON.stringify(gallery);
    assert.deepEqual(
      withoutHiddenGalleryEntries(gallery).map(e => e.id),
      ['ok', 'plain', 'of-ok']
    );
    assert.deepEqual(
      filterComfyGalleryEntries(gallery, {}).map(e => e.id).sort(),
      ['of-ok', 'ok', 'plain']
    );
    assert.deepEqual(
      [...heldGalleryPromptIds(gallery)].sort(),
      ['p-clip', 'p-film', 'p-free', 'p-gone', 'p-of-free', 'p-of-wait', 'p-up', 'p-wait']
    );
    // Without its source known, only its own mark counts.
    assert.equal(isGalleryEntryHiddenIn(clip), false);
    assert.equal(isGalleryEntryHiddenIn(clip, adultParentLookup(gallery)), true);
    assert.equal(JSON.stringify(gallery), before, 'display only: no stored mark changes');
  });

  it('keeps the mark that a take is the one no-scene redo (so a reload still knows)', () => {
    const redo = { ...pending, adultCheck: { state: 'pending' as const, backdrop: true, at: 1 } };
    assert.equal(inheritedAdultCheck(redo, 'i2v', 5)?.backdrop, true);
    assert.equal(inheritedAdultCheck(pending, 'i2v', 5)?.backdrop, undefined);
  });

  describe('server storage', () => {
    const previousDataDir = process.env.PROMPT_DATA_DIR;
    let tempDir = '';
    beforeEach(() => {
      closeStudioDb();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-check-'));
      process.env.PROMPT_DATA_DIR = tempDir;
    });
    afterEach(() => {
      closeStudioDb();
      if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
      else process.env.PROMPT_DATA_DIR = previousDataDir;
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('drops its copy when a hidden stub arrives: only a text-free stub stays, never read', () => {
      upsertGalleryEntries('', [visible, { ...withheld, adultCheck: undefined }, unchecked]);
      assert.deepEqual(readGalleryEntries('').map(e => e.id).sort(), ['gone', 'ok']);
      upsertGalleryEntries('', galleryEntriesForSync([withheld, pending]));
      assert.deepEqual(readGalleryEntries('').map(e => e.id), ['ok']);
      // Nothing of its text stays on the server.
      const rows = getStudioDb().prepare('SELECT json FROM gallery_entries').all() as {
        json: string;
      }[];
      assert.ok(rows.every(row => !/Explicit sex photo (?:gone|wait|free)|gone\.png/.test(row.json)));
    });

    it("refuses a hidden entry's kept copies (withheld, pending, legacy unchecked), for its owner and shared rows", () => {
      upsertGalleryEntries('', [visible, withheld, unchecked]);
      upsertGalleryEntries('user-1', [pending]);
      assert.equal(isGalleryEntryIdHidden('', 'ok'), false);
      assert.equal(isGalleryEntryIdHidden('', 'gone'), true);
      assert.equal(isGalleryEntryIdHidden('', 'free'), true, 'legacy unchecked: withheld until re-checked');
      assert.equal(isGalleryEntryIdHidden('user-1', 'wait'), true);
      assert.equal(isGalleryEntryIdHidden('user-1', 'gone'), true, 'a shared row counts');
      assert.equal(isGalleryEntryIdHidden('', 'never-synced'), false);
      // Re-checked and passed: served again.
      upsertGalleryEntries('', [{ ...unchecked, adultCheck: { state: 'passed', at: 2 } }]);
      assert.equal(isGalleryEntryIdHidden('', 'free'), false);
      assert.deepEqual(readGalleryEntries('').map(e => e.id).sort(), ['free', 'ok']);
    });
  });
});

describe('Day board and Story reel never show a held still', () => {
  it('Day: checking while held, withheld as failed, the image once it passes', () => {
    const stills = [{ slotId: 'morning' as const, promptId: 'p1', status: 'queued' as const }];
    const gallery = (adultCheck?: 'pending' | 'passed' | 'withheld') => [
      { promptId: 'p1', status: 'completed', imageUrl: '/view/p1.png', adultCheck },
    ];
    const checking = mergeDaySlotStills(stills, gallery('pending')).stills[0]!;
    assert.equal(checking.adultHold, 'checking');
    assert.equal(checking.status, 'running');
    assert.equal(checking.imageUrl, undefined);
    const gone = mergeDaySlotStills([checking], gallery('withheld')).stills[0]!;
    assert.equal(gone.adultHold, 'withheld');
    assert.equal(gone.status, 'error');
    assert.equal(gone.imageUrl, undefined);
    const passed = mergeDaySlotStills([checking], gallery('passed')).stills[0]!;
    assert.equal(passed.adultHold, undefined);
    assert.equal(passed.status, 'completed');
    assert.equal(passed.imageUrl, '/view/p1.png');
    // A withheld take whose card showed an image (before the gate ran) loses it.
    const shown = { ...stills[0]!, status: 'completed' as const, imageUrl: '/view/p1.png' };
    assert.equal(mergeDaySlotStills([shown], gallery('withheld')).stills[0]!.imageUrl, undefined);
  });

  it('a legacy unchecked take is held like a pending one until its re-check (2026-12-06)', () => {
    const stills = [{ slotId: 'morning' as const, promptId: 'p1', status: 'completed' as const, imageUrl: '/view/p1.png' }];
    const held = mergeDaySlotStills(stills, [
      { promptId: 'p1', status: 'completed', imageUrl: '/view/p1.png', adultCheck: 'unchecked' },
    ]).stills[0]!;
    assert.equal(held.adultHold, 'checking');
    assert.equal(held.imageUrl, undefined);
    const beat = {
      id: 'b1',
      title: 'Couch',
      blurb: 'couch',
      at: 1,
      promptId: 'p1',
      stillStatus: 'completed' as const,
      imageUrl: '/view/p1.png',
      stillTakes: [{ promptId: 'p1', stillStatus: 'completed' as const, imageUrl: '/view/p1.png' }],
      stillTakeIndex: 0,
    };
    const story = mergeRoleplayStoryStills([beat], [
      { promptId: 'p1', status: 'completed' as const, imageUrl: '/view/p1.png', adultCheck: 'unchecked' },
    ]).story[0]!;
    assert.equal(story.imageUrl, undefined);
    assert.equal(story.stillTakes?.[0]?.adultHold, 'checking');
  });

  it('Story: the take is held the same way', () => {
    const beat = {
      id: 'b1',
      title: 'Couch',
      blurb: 'reverse cowgirl',
      at: 1,
      promptId: 'p1',
      stillStatus: 'queued' as const,
      stillTakes: [{ promptId: 'p1', stillStatus: 'queued' as const }],
      stillTakeIndex: 0,
    };
    const still = (adultCheck?: 'pending' | 'passed' | 'withheld') => [
      { promptId: 'p1', status: 'completed' as const, imageUrl: '/view/p1.png', adultCheck },
    ];
    const held = mergeRoleplayStoryStills([beat], still('pending')).story[0]!;
    assert.equal(held.imageUrl, undefined);
    assert.equal(held.stillTakes?.[0]?.adultHold, 'checking');
    const gone = mergeRoleplayStoryStills([held], still('withheld')).story[0]!;
    assert.equal(gone.imageUrl, undefined);
    assert.equal(gone.stillStatus, 'error');
    assert.equal(gone.stillTakes?.[0]?.adultHold, 'withheld');
    const passed = mergeRoleplayStoryStills([held], still('passed')).story[0]!;
    assert.equal(passed.imageUrl, '/view/p1.png');
    assert.equal(passed.stillTakes?.[0]?.adultHold, undefined);
  });
});
