/**
 * Every new clip gets its own picture check (2026-12-08): a clip, an extend, a restyle, a lip-sync
 * — anything made from a still — is new imagery, so the still's mark never stands in for its own
 * read. A clip of a still that passed (or of a legacy 'unchecked' one) is held from the moment it
 * is added until the picture check has read its own frames; a stricter mark on the still (pending,
 * withheld) still wins. A clean read takes the hold off, a flag sends it to the adult re-check, and
 * a read that can't run keeps it held. While held it leaves by no route.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  PICTURE_CHECK_MAX_RETRIES,
  PICTURE_CHECK_SINCE,
  newEntryAdultMark,
  nextPictureCheckEntry,
  pictureCheckHoldWanted,
  runPictureCheckOnce,
  setPictureCheckOff,
  type PictureCheckAnswer,
  type PictureCheckSteps,
} from './picture-check';
import {
  adultEntryMayLeave,
  adultParentLookup,
  galleryEntriesForSync,
  isGalleryEntryAwaitingPictureCheck,
  isGalleryEntryAwaitingRecheck,
  isGalleryEntryHidden,
  pictureCheckHold,
  propagateAdultCheck,
  withPictureHoldReleased,
  type GalleryAdultCheck,
  type GalleryAdultCheckState,
} from './adult-check';
import { isAdultRecheckable, nextAdultRecheckEntry, runAdultRecheckOnce } from './adult-recheck';
import { decideAdultGate, type AdultGateReply } from '../adult/adult-appearance-gate';
import type { NudityRead } from '../adult/nudity-classifier';
import { serverClipAdultCheck } from '../day/run-clip-adult';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { adultHeldIndexForUser, resetAdultHeldRegisterCache } from '../sqlite/adult-held';
import { adultFileVerdict } from './adult-seal-server';
import { serverConfirmed } from '../adult/server-release-test-helper';

// A server-only module: imported after the mock above.
let frameReplyPasses: typeof import('../adult/clip-frame-gate-server').frameReplyPasses;
before(async () => {
  ({ frameReplyPasses } = await import('../adult/clip-frame-gate-server'));
});

afterEach(() => setPictureCheckOff(false));

const PLAIN = 'she turns to the window and smiles';

function still(id: string, state?: GalleryAdultCheckState): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: 'a woman by the window, morning light',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
  } as ComfyGalleryEntry;
}

/**
 * A clip added the way addComfyGalleryEntry adds one (newEntryAdultMark), finished. Made long
 * before the scheduled-batch cutoff (PICTURE_CHECK_SINCE): the cutoff is not this path's.
 */
function clipOf(
  id: string,
  parent: ComfyGalleryEntry,
  gallery: readonly ComfyGalleryEntry[],
  derivedKind: ComfyGalleryEntry['derivedKind'] = 'i2v'
): ComfyGalleryEntry {
  const input = { parentGalleryEntryId: parent.id, derivedKind, status: 'completed' as const };
  const adultCheck = newEntryAdultMark(input, gallery, 5);
  return {
    id,
    promptId: `p-${id}`,
    prompt: PLAIN,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 5,
    completedAt: 6,
    images: [{ filename: `${id}.mp4`, subfolder: '', type: 'output', format: 'video/mp4' }],
    parentGalleryEntryId: parent.id,
    derivedKind,
    ...(adultCheck ? { adultCheck } : {}),
  } as ComfyGalleryEntry;
}

const passedStill = still('ok', 'passed');
const uncheckedStill = still('old', 'unchecked');
const STILLS = [passedStill, uncheckedStill];
const passedClip = clipOf('clip-ok', passedStill, STILLS);
const uncheckedClip = clipOf('clip-old', uncheckedStill, STILLS);

const leaves = (entry: ComfyGalleryEntry, all: readonly ComfyGalleryEntry[]) =>
  adultEntryMayLeave(entry, adultParentLookup(all));

/** The page's reader over a list, with the classifier's answer injected. */
function reader(
  entries: ComfyGalleryEntry[],
  answer: () => PictureCheckAnswer | Promise<PictureCheckAnswer>,
  retries = 0
) {
  let list = entries;
  const steps: PictureCheckSteps = {
    entries: () => list,
    refs: item => [`/api/comfyui/view?filename=${item.id}.mp4&subfolder=&type=output`],
    classify: async () => answer(),
    release: item => {
      list = withPictureHoldReleased(list, item.id, 7) ?? list;
    },
    mark: (item, check) => {
      list = list.map(other =>
        other.id === item.id ? { ...other, adultCheck: { ...check, at: 7 } } : other
      );
    },
    retries: () => retries,
  };
  return { steps, list: () => list, find: (id: string) => list.find(entry => entry.id === id)! };
}

describe('a new clip is held until its own picture is read', () => {
  it('a clip of a still that passed is held, hidden, and may not leave', () => {
    assert.ok(isGalleryEntryAwaitingPictureCheck(passedClip), JSON.stringify(passedClip.adultCheck));
    assert.equal(passedClip.adultCheck?.inherited, undefined, 'its own hold, not the still’s pass');
    assert.ok(isGalleryEntryHidden(passedClip));
    assert.equal(leaves(passedClip, [...STILLS, passedClip]), false);
  });

  it('a clip of an unchecked still is held for its own read the same way', () => {
    assert.ok(isGalleryEntryAwaitingPictureCheck(uncheckedClip));
    assert.ok(isGalleryEntryHidden(uncheckedClip));
    assert.equal(leaves(uncheckedClip, [...STILLS, uncheckedClip]), false);
  });

  it('every clip path that adds through newEntryAdultMark is held', () => {
    for (const kind of [
      'i2v',
      't2v',
      'extend',
      'voice',
      'finish',
      'realism',
      'restyle',
      'remove',
      'background',
      'motion',
      'moves',
      'dance',
      'lip-sync',
    ] as const) {
      const clip = clipOf(`c-${kind}`, passedStill, STILLS, kind);
      assert.ok(isGalleryEntryAwaitingPictureCheck(clip), kind);
    }
  });

  it('the still’s stricter mark still wins: pending and withheld are inherited, not read first', () => {
    for (const state of ['pending', 'withheld'] as const) {
      const source = still(`s-${state}`, state);
      const clip = clipOf(`c-${state}`, source, [source]);
      assert.equal(clip.adultCheck?.state, state);
      assert.equal(clip.adultCheck?.inherited, true);
      assert.equal(clip.adultCheck?.classify, undefined);
    }
  });

  it('a pass of its own (a page gate looked at this picture) stands', () => {
    const own: GalleryAdultCheck = { state: 'passed', reason: 'fix candidate', at: 3 };
    const mark = newEntryAdultMark(
      { parentGalleryEntryId: 'ok', derivedKind: 'fix-area', adultCheck: own },
      STILLS
    );
    assert.equal(mark, own);
  });

  it('a film of its shots is not held itself: each shot is read', () => {
    assert.equal(pictureCheckHoldWanted({ cutRecipe: { shots: [{ entryId: 'clip-ok' }] } }), false);
    const film = newEntryAdultMark(
      { parentGalleryEntryId: 'ok', derivedKind: 'film', cutRecipe: { shots: [{ entryId: 'ok' }] } },
      STILLS
    );
    assert.equal(film?.state, 'passed');
  });

  it('the reader picks it up, made before the 7 Dec cutoff or not', () => {
    assert.ok((passedClip.queuedAt ?? 0) < PICTURE_CHECK_SINCE);
    assert.equal(nextPictureCheckEntry([...STILLS, passedClip], new Set())?.id, 'clip-ok');
    assert.equal(nextPictureCheckEntry([...STILLS, uncheckedClip], new Set())?.id, 'clip-old');
  });
});

describe('its read decides', () => {
  it('a clean read lifts the hold: the clip of a passed still may leave', async () => {
    const run = reader([...STILLS, passedClip], () => ({ flag: 'clean', score: 0.01 }));
    assert.deepEqual(await runPictureCheckOnce(run.steps, new Set()), {
      status: 'clean',
      id: 'clip-ok',
    });
    assert.equal(run.find('clip-ok').adultCheck, undefined);
    assert.equal(leaves(run.find('clip-ok'), run.list()), true);
  });

  it('a clean read of a clip of an unchecked still: its hold is off, the still still holds it', async () => {
    const run = reader([...STILLS, uncheckedClip], () => ({ flag: 'clean', score: 0.01 }));
    await runPictureCheckOnce(run.steps, new Set());
    assert.equal(run.find('clip-old').adultCheck, undefined);
    assert.equal(leaves(run.find('clip-old'), run.list()), false);
  });

  it('a flagged read sends it to the adult re-check, on its top frames', async () => {
    const run = reader([...STILLS, passedClip], () => ({ flag: 'adult', score: 0.93, top: [1.5, 3] }));
    assert.equal((await runPictureCheckOnce(run.steps, new Set())).status, 'adult');
    const clip = run.find('clip-ok');
    assert.equal(clip.adultCheck?.state, 'pending');
    assert.equal(clip.adultCheck?.sweep, true);
    assert.deepEqual(clip.adultCheck?.picture?.frames, [1.5, 3]);
    assert.ok(isGalleryEntryAwaitingRecheck(clip));
    assert.ok(isAdultRecheckable(clip));
    assert.equal(leaves(clip, run.list()), false);
  });

  it('the classifier can’t run: the clip stays held', async () => {
    // The route didn't answer: held for another look.
    const thrown = reader([...STILLS, passedClip], () => {
      throw new Error('classifier down');
    });
    assert.equal((await runPictureCheckOnce(thrown.steps, new Set())).status, 'retry');
    assert.ok(isGalleryEntryAwaitingPictureCheck(thrown.find('clip-ok')));
    assert.equal(leaves(thrown.find('clip-ok'), thrown.list()), false);
    // The file couldn't be read now (503 retry), and tried long enough: the adult check, held.
    const gaveUp = reader([...STILLS, passedClip], () => ({ retry: true }), PICTURE_CHECK_MAX_RETRIES);
    assert.equal((await runPictureCheckOnce(gaveUp.steps, new Set())).status, 'unknown');
    assert.equal(gaveUp.find('clip-ok').adultCheck?.state, 'pending');
    assert.equal(leaves(gaveUp.find('clip-ok'), gaveUp.list()), false);
    // The model couldn't load: unknown, held for the adult check.
    const unknown = reader([...STILLS, passedClip], () => ({ flag: 'unknown', why: 'no model' }));
    assert.equal((await runPictureCheckOnce(unknown.steps, new Set())).status, 'unknown');
    assert.ok(isGalleryEntryAwaitingRecheck(unknown.find('clip-ok')));
    assert.equal(leaves(unknown.find('clip-ok'), unknown.list()), false);
  });
});

describe('a clip made while its still was held is read once the still lets it go', () => {
  it('the still passes the gate later (propagateAdultCheck): the clip is held for its own read', () => {
    const held = still('held', 'pending');
    const clip = clipOf('clip-held', held, [held]);
    assert.equal(clip.adultCheck?.inherited, true);
    const passed = { ...held, adultCheck: { state: 'passed' as const, at: 8 } };
    const next = propagateAdultCheck([passed, clip], ['held'], 9, {
      holdForRead: () => pictureCheckHold(9),
    });
    assert.ok(isGalleryEntryAwaitingPictureCheck(next[1]));
    assert.equal(leaves(next[1]!, next), false);
    // Withheld later instead: withheld, as before.
    const withheld = { ...held, adultCheck: { state: 'withheld' as const, at: 8 } };
    const gone = propagateAdultCheck([withheld, clip], ['held'], 9, {
      holdForRead: () => pictureCheckHold(9),
    });
    assert.equal(gone[1]!.adultCheck?.state, 'withheld');
  });

  it('a clip of an upscale of a passed still: the upscale’s clean read leaves the clip held for its own', () => {
    const upscale = {
      ...still('up'),
      parentGalleryEntryId: 'ok',
      derivedKind: 'upscale',
      adultCheck: pictureCheckHold(4),
    } as ComfyGalleryEntry;
    const clip = clipOf('clip-up', upscale, [passedStill, upscale]);
    assert.equal(clip.adultCheck?.state, 'pending');
    const next = withPictureHoldReleased([passedStill, upscale, clip], 'up', 9)!;
    assert.equal(next[1]!.adultCheck, undefined);
    assert.ok(isGalleryEntryAwaitingPictureCheck(next[2]), JSON.stringify(next[2]!.adultCheck));
  });
});

describe('while held, it leaves by no route', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  const GALLERY = [passedStill, passedClip];
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-clip-own-read-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    upsertGalleryEntries('', galleryEntriesForSync(GALLERY));
    // P3: the still's pass was confirmed by the server's own check.
    serverConfirmed('', 'ok');
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const view = (file: string) => `/api/comfyui/view?filename=${file}&subfolder=&type=output`;
  const clipUrl = view('clip-ok.mp4');
  const post = (url: string, body: unknown) =>
    new Request(`http://castcut.test${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const shot = (url: string, title: string) => ({ url, title, kind: 'clip' as const });

  it('the server’s list holds it (by entry and by file); its still is not held', () => {
    const index = adultHeldIndexForUser(null);
    assert.equal(index.held({ entryId: 'clip-ok' }), true);
    assert.equal(index.held({ url: clipUrl }), true);
    assert.equal(index.held({ entryId: 'ok' }), false);
  });

  it('film: POST /api/film/assemble and /api/cut/renders refuse it', async () => {
    const assemble = await import('../../app/api/film/assemble/route');
    const response = await assemble.POST(
      post('/api/film/assemble', { shots: [shot(view('ok.png'), 'Still'), shot(clipUrl, 'Turn')] })
    );
    assert.equal(response.status, 409);
    assert.deepEqual(((await response.json()) as { adultHeld: number[] }).adultHeld, [1]);
    const renders = await import('../../app/api/cut/renders/route');
    const queued = await renders.POST(
      post('/api/cut/renders', { request: { shots: [shot(clipUrl, 'Turn')] } })
    );
    assert.equal(queued.status, 409);
  });

  it('export: the editor package and the FCPXML / EDL project refuse it', async () => {
    const exportRoute = await import('../../app/api/film/export/route');
    const response = await exportRoute.POST(
      post('/api/film/export', { recipe: { version: 1, shots: [shot(clipUrl, 'Turn')] }, name: 'F' })
    );
    assert.equal(response.status, 409);
    const project = await import('../../app/api/cut/export-project/route');
    assert.equal(
      (await project.POST(post('/api/cut/export-project', { shots: [shot(clipUrl, 'Turn')] })))
        .status,
      409
    );
  });

  it('ZIP: POST /api/gallery/archive leaves it out', async () => {
    const { POST } = await import('../../app/api/gallery/archive/route');
    const descriptors = GALLERY.map(e => ({
      id: e.id,
      promptId: e.promptId,
      status: e.status,
      comfyUrl: e.comfyUrl,
      images: e.images,
      ...(e.adultCheck ? { adultCheck: e.adultCheck } : {}),
      ...(e.parentGalleryEntryId ? { parentGalleryEntryId: e.parentGalleryEntryId } : {}),
    }));
    const body = (await (await POST(post('/api/gallery/archive', { entries: descriptors }))).json()) as {
      total: number;
      adultHeldLeftOut: number;
    };
    assert.deepEqual([body.total, body.adultHeldLeftOut], [1, 1]);
    // Even when the page sends it without its mark: the server's list holds it.
    const bare = descriptors.map(({ adultCheck: _mark, ...rest }) => rest);
    const again = (await (await POST(post('/api/gallery/archive', { entries: bare }))).json()) as {
      adultHeldLeftOut: number;
    };
    assert.equal(again.adultHeldLeftOut, 1);
  });

  it('cloud upload: refused (Fal, Replicate, Luma, Runway, Grok)', async () => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    for (const route of [
      () => import('../../app/api/fal/upload/route'),
      () => import('../../app/api/replicate/upload/route'),
      () => import('../../app/api/luma/upload/route'),
      () => import('../../app/api/runway/upload/route'),
      () => import('../../app/api/grok/upload/route'),
    ]) {
      const { POST } = await route();
      const response = await POST(post('/x', { image: png, sourceUrl: clipUrl }));
      assert.equal(response.status, 409);
    }
  });

  it('media: its kept copy is not served to anyone but its owner', async () => {
    upsertGalleryEntries('owner-1', galleryEntriesForSync(GALLERY));
    // P3: the still's pass was confirmed by the server's own check.
    serverConfirmed('owner-1', 'ok');
    resetAdultHeldRegisterCache();
    assert.equal(adultFileVerdict('someone-else', { entryId: 'clip-ok' }).verdict, 'refuse');
    assert.equal(adultFileVerdict('owner-1', { entryId: 'clip-ok' }).verdict, 'serve');
    assert.equal(adultFileVerdict('someone-else', { entryId: 'ok' }).verdict, 'serve');
  });
});

describe('parity: a page-made clip and a server-made clip of the same passed still', () => {
  type End = 'leaves' | 'held' | 'withheld';
  type Gate = 'yes' | 'no' | 'cannot-run';
  const YES: AdultGateReply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30 };
  const NO: AdultGateReply = { answer: 'no', confidence: 90, people: 1, youngestAge: 15 };

  /** The page: added with newEntryAdultMark, read, then (held for the gate) the re-check. */
  async function pageEnd(read: NudityRead, gate: Gate): Promise<End> {
    const run = reader([...STILLS, passedClip], () => read);
    await runPictureCheckOnce(run.steps, new Set());
    let clip = run.find('clip-ok');
    if (isAdultRecheckable(clip)) {
      await runAdultRecheckOnce(
        {
          llmFree: async () => true,
          entries: () => [clip],
          imageUrl: () => clipUrlOf(clip),
          check: async () => {
            if (gate === 'cannot-run') throw new Error('no vision model');
            const reply = gate === 'yes' ? YES : NO;
            return { ...decideAdultGate({ visionAvailable: true, reply, strongTake: true }), reply };
          },
          setMark: (_promptId, check) => {
            clip = { ...clip, adultCheck: { ...check, at: 8 } };
          },
        },
        new Set()
      );
    }
    if (clip.adultCheck?.state === 'withheld') return 'withheld';
    return leaves(clip, [...STILLS, clip]) ? 'leaves' : 'held';
  }

  /** The server run (run-clip-adult.ts): the same read, the same gate answer. */
  async function serverEnd(read: NudityRead, gate: Gate): Promise<End> {
    let held: 'pending' | 'withheld' | null = null;
    const verdict = await serverClipAdultCheck({
      linkToStill: () => {},
      hold: state => {
        held = state;
      },
      classify: async () => read,
      gate: async () =>
        gate === 'cannot-run'
          ? { available: false, why: 'no vision model', reply: null }
          : { available: true, reply: gate === 'yes' ? YES : NO },
      passes: frameReplyPasses,
    });
    assert.equal(verdict.state === 'clear' ? null : verdict.state, held, 'its hold matches');
    return verdict.state === 'clear' ? 'leaves' : verdict.state === 'withheld' ? 'withheld' : 'held';
  }

  const clipUrlOf = (clip: ComfyGalleryEntry) => `/api/comfyui/view?filename=${clip.id}.mp4&type=output`;

  for (const [label, read, gate, expected] of [
    ['a clean read', { flag: 'clean', score: 0.02 }, 'yes', 'leaves'],
    ['a flagged read, the gate passes it', { flag: 'adult', score: 0.9, top: [1, 2] }, 'yes', 'leaves'],
    ['a flagged read, the gate fails it', { flag: 'adult', score: 0.9, top: [1, 2] }, 'no', 'withheld'],
    ['a flagged read, the gate can’t run', { flag: 'adult', score: 0.9, top: [1, 2] }, 'cannot-run', 'held'],
    ['an unknown read', { flag: 'unknown', why: 'the model could not load' }, 'cannot-run', 'held'],
  ] as const) {
    it(`${label}: both end ${expected}`, async () => {
      const page = await pageEnd(read as NudityRead, gate);
      const server = await serverEnd(read as NudityRead, gate);
      assert.deepEqual({ page, server }, { page: expected, server: expected });
    });
  }
});

describe('a held clip whose read was unknown, saved and loaded again', () => {
  it('the page’s re-check finds it from its saved mark when the app loads', async () => {
    const run = reader([passedStill, passedClip], () => ({ flag: 'unknown', why: 'no model' }));
    await runPictureCheckOnce(run.steps, new Set());
    // Saved, then read back on the next load (localStorage / the Gallery store is JSON).
    const loaded = JSON.parse(JSON.stringify(run.list())) as ComfyGalleryEntry[];
    const next = nextAdultRecheckEntry(loaded, new Set());
    assert.equal(next?.id, 'clip-ok');
    assert.equal(next?.adultCheck?.picture?.flag, 'unknown');
    assert.equal(leaves(next!, loaded), false);
  });
});
