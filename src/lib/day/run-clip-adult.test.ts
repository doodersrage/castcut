/**
 * A server run's clip and the adult check (2026-12-08): linked to its still (held while the still
 * is, a hold after the clip was made too), read by the picture check as it lands (about one frame
 * a second, at least 8, first and last), a flag put to the gate whatever the still's mark, a read
 * that can't run held. Then every egress route refuses a held clip by its ComfyUI address, and a
 * kept film follows its shots. The register is filled the way a gallery push fills it.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import {
  adultHeldIndex,
  emptyAdultHeldRegister,
  galleryEntriesForSync,
  nextAdultHeldRegister,
  withAdultDerivedLinks,
  type GalleryAdultCheckState,
} from '../gallery/adult-check';
import { clipSampleTimes, CLIP_MIN_FRAMES } from '../adult/nudity-classifier';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { adultHeldIndexForUser, readAdultHeldRegister, resetAdultHeldRegisterCache } from '../sqlite/adult-held';
import { serverClipAdultCheck } from './run-clip-adult';

// Server-only modules: imported after the mock above (before()).
let setNudityClassifierForTests: typeof import('../adult/nudity-classifier-server').setNudityClassifierForTests;
let serverClipLanded: typeof import('./run-clip-adult-server').serverClipLanded;
let serverStillHeld: typeof import('./run-clip-adult-server').serverStillHeld;
before(async () => {
  ({ setNudityClassifierForTests } = await import('../adult/nudity-classifier-server'));
  ({ serverClipLanded, serverStillHeld } = await import('./run-clip-adult-server'));
});

function entry(
  id: string,
  state?: GalleryAdultCheckState,
  extra?: Partial<ComfyGalleryEntry>
): ComfyGalleryEntry {
  return {
    id,
    promptId: `job-${id}`,
    prompt: `A walk in the park ${id}`,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;
const clipFile = (name: string) => ({ filename: name, subfolder: '', type: 'output' });

/** Each clip's bytes differ (the picture check keeps reads by content hash). */
let clipCounter = 0;
const clipBytes = () => new TextEncoder().encode(`clip bytes ${(clipCounter += 1)}`);

type ScoreBy = (at: number) => number;
let scoreBy: ScoreBy = () => 0.01;
let readTimes: number[] = [];

function standIn(options: { durationSec?: number; fail?: boolean } = {}) {
  readTimes = [];
  setNudityClassifierForTests({
    scorer: async () => {
      if (options.fail) throw new Error('no model and no network');
      return async image => scoreBy((image.width - 1) / 100);
    },
    openSource: async () => ({
      kind: 'clip',
      durationSec: options.durationSec ?? 5,
      samples: clipSampleTimes(options.durationSec ?? 5).map(at => ({
        at,
        rgb: async () => {
          readTimes.push(at);
          // The frame's time rides in its width (a stand-in picture, one pixel high).
          const width = Math.round(at * 100) + 1;
          return { data: new Uint8Array(width * 3), width, height: 1 };
        },
      })),
    }),
  });
}

const yes = { answer: 'yes' as const, confidence: 95, youngestAge: 30, people: 1 };
const no = { answer: 'no' as const, confidence: 90, youngestAge: 15, people: 1 };

async function land(
  still: { promptId?: string; url?: string },
  name: string,
  ask?: (url: string) => Promise<{ available: boolean; reply: unknown; why?: string }>
) {
  const bytes = clipBytes();
  return serverClipLanded(
    null,
    { still, clip: { file: clipFile(name), promptId: `job-${name}`, url: view(name) } },
    {
      load: async () => bytes,
      ...(ask ? { ask: ask as never } : {}),
    }
  );
}

describe('a server clip as it lands (run-clip-adult.ts, pure)', () => {
  const steps = () => {
    const holds: Array<string | null> = [];
    let linked = 0;
    return {
      holds,
      linked: () => linked,
      base: {
        linkToStill: () => void (linked += 1),
        hold: (state: 'pending' | 'withheld' | null) => void holds.push(state),
        passes: (reply: unknown) => reply === 'pass',
      },
    };
  };
  it('held from landing until read; clean: the hold comes off', async () => {
    const s = steps();
    const verdict = await serverClipAdultCheck({
      ...s.base,
      classify: async () => ({ flag: 'clean', score: 0.01 }),
    });
    assert.equal(verdict.state, 'clear');
    assert.deepEqual(s.holds, ['pending', null]);
    assert.equal(s.linked(), 1);
  });
  it('the picture check off: linked to its still only, never held for a read', async () => {
    const s = steps();
    const verdict = await serverClipAdultCheck(s.base);
    assert.equal(verdict.state, 'clear');
    assert.deepEqual(s.holds, []);
    assert.equal(s.linked(), 1);
  });
  it('a read that throws, or no gate here: held, with why', async () => {
    const s = steps();
    const thrown = await serverClipAdultCheck({
      ...s.base,
      classify: async () => {
        throw new Error('decoder gone');
      },
    });
    assert.equal(thrown.state, 'pending');
    assert.match(thrown.reason, /could not run \(decoder gone\)/);
    const flagged = await serverClipAdultCheck({
      ...s.base,
      classify: async () => ({ flag: 'adult', score: 0.6, top: [1] }),
    });
    assert.equal(flagged.state, 'pending');
    assert.match(flagged.reason, /read as adult .*can't run here/);
  });
});

describe('a server clip and the explicit check (adult content off)', () => {
  const base = () => {
    const holds: Array<string | null> = [];
    return {
      holds,
      steps: {
        linkToStill: () => {},
        hold: (state: 'pending' | 'withheld' | null) => void holds.push(state),
        passes: (reply: unknown) => reply === 'pass',
        classify: async () => ({ flag: 'adult' as const, score: 0.7, top: [2], sha256: 'e'.repeat(64) }),
        gate: async () => ({ available: true, reply: 'pass' as never }),
      },
    };
  };
  it('a frame confirmed explicit: withheld, whatever its age check said', async () => {
    const { holds, steps } = base();
    const verdict = await serverClipAdultCheck({
      ...steps,
      explicit: async () => ({ verdict: 'explicit', reason: 'explicit (90%): x', sha256: 'f'.repeat(64) }),
    });
    assert.equal(verdict.state, 'withheld');
    assert.equal(verdict.explicit, 'explicit');
    assert.doesNotMatch(verdict.reason, /: x/, 'the model words stay off the run log');
    assert.deepEqual(holds, ['pending', 'pending', 'withheld']);
  });
  it('the explicit question could not run: held until it can', async () => {
    const { holds, steps } = base();
    const verdict = await serverClipAdultCheck({
      ...steps,
      explicit: async () => ({ verdict: 'unchecked', reason: 'no vision model found' }),
    });
    assert.equal(verdict.state, 'pending');
    assert.equal(verdict.explicit, 'unchecked');
    assert.deepEqual(holds, ['pending', 'pending']);
    const threw = await serverClipAdultCheck({
      ...steps,
      explicit: async () => {
        throw new Error('gone');
      },
    });
    assert.equal(threw.state, 'pending');
  });
  it('read clean, but its still\'s prompt has adult words: the explicit question all the same', async () => {
    const { holds, steps } = base();
    const cleanRead = async () => ({ flag: 'clean' as const, score: 0.02, sha256: 'a'.repeat(64) });
    let asked = 0;
    const held = await serverClipAdultCheck({
      ...steps,
      classify: cleanRead,
      adultWords: true,
      explicit: async () => (asked++, { verdict: 'explicit' as const, sha256: 'b'.repeat(64) }),
    });
    assert.equal(asked, 1);
    assert.equal(held.state, 'withheld');
    assert.equal(held.explicit, 'explicit');
    assert.deepEqual(holds, ['pending', 'withheld']);
    const notYet = await serverClipAdultCheck({
      ...steps,
      classify: cleanRead,
      adultWords: true,
      explicit: async () => ({ verdict: 'unchecked' as const, reason: 'the LLM is off' }),
    });
    assert.equal(notYet.state, 'pending');
    assert.equal(notYet.explicit, 'unchecked');
    const fine = await serverClipAdultCheck({
      ...steps,
      classify: cleanRead,
      adultWords: true,
      explicit: async () => ({ verdict: 'clear' as const }),
    });
    assert.equal(fine.state, 'clear');
    // No adult words: a clean read is not asked.
    asked = 0;
    await serverClipAdultCheck({
      ...steps,
      classify: cleanRead,
      explicit: async () => (asked++, null),
    });
    assert.equal(asked, 0);
  });
  it('the picture check switched off (fail closed): every clip goes to the gate and the explicit question', async () => {
    const { holds, steps } = base();
    const { classify: _off, ...noRead } = steps;
    let gated = 0;
    let asked = 0;
    const verdict = await serverClipAdultCheck({
      ...noRead,
      checkOffGates: true,
      gate: async () => (gated++, { available: true, reply: 'pass' as never }),
      explicit: async () => (asked++, { verdict: 'explicit' as const }),
    });
    assert.equal(gated, 1);
    assert.equal(asked, 1);
    assert.equal(verdict.state, 'withheld');
    assert.equal(holds[0], 'pending', 'held from the moment it lands');
    // The gate can't run: held, never clear.
    const unrun = await serverClipAdultCheck({
      ...noRead,
      checkOffGates: true,
      gate: async () => ({ available: false, why: 'the LLM is off', reply: null }),
    });
    assert.equal(unrun.state, 'pending');
    assert.match(unrun.reason, /picture check is off/);
  });
  it('not confirmed, released, or adult content on (no step): clear as before', async () => {
    for (const explicit of [
      async () => ({ verdict: 'clear' as const }),
      async () => ({ verdict: 'released' as const, released: { by: 'admin', at: 1 } }),
      async () => null,
      undefined,
    ]) {
      const { holds, steps } = base();
      const verdict = await serverClipAdultCheck({ ...steps, ...(explicit ? { explicit } : {}) });
      assert.equal(verdict.state, 'clear');
      assert.equal(holds.at(-1), null);
    }
  });
});

describe('the server: a server run clip on the register', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  const passedStill = entry('still-ok', 'passed');
  const plainStill = entry('still-plain');
  const heldStill = entry('still-wait', 'pending');
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-server-clip-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    upsertGalleryEntries('', galleryEntriesForSync([passedStill, plainStill, heldStill]));
    scoreBy = () => 0.01;
    standIn();
  });
  afterEach(() => {
    setNudityClassifierForTests(null);
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const held = (name: string) => adultHeldIndexForUser(null).state({ url: view(name) });
  const stillOf = (e: ComfyGalleryEntry) => ({ promptId: e.promptId!, url: view(`${e.id}.png`) });

  it('a held still: the run asks the register by its job id or its file', () => {
    assert.equal(serverStillHeld(null, { promptId: 'job-still-wait' }), 'pending');
    assert.equal(serverStillHeld(null, { url: view('still-wait.png') }), 'pending');
    assert.equal(serverStillHeld(null, stillOf(passedStill)), null);
    assert.equal(serverStillHeld(null, stillOf(plainStill)), null);
  });

  it('frames read: about one a second, at least 8, the first and the last', async () => {
    standIn({ durationSec: 3 });
    await land(stillOf(plainStill), 'short.mp4');
    assert.equal(readTimes.length, CLIP_MIN_FRAMES);
    assert.equal(readTimes[0], 0);
    assert.ok(readTimes.at(-1)! >= 2.8, `last frame at ${readTimes.at(-1)}`);
    standIn({ durationSec: 20 });
    await land(stillOf(plainStill), 'long.mp4');
    assert.equal(readTimes.length, 20);
  });

  it('a clean clip of a clean still is not held (no over-blocking)', async () => {
    const verdict = await land(stillOf(passedStill), 'clean.mp4');
    assert.equal(verdict.state, 'clear');
    assert.equal(held('clean.mp4'), null);
  });

  it('a flagged clip of a passed still gets the gate whatever the still says: failed → withheld, passed → clear, could not run → held', async () => {
    scoreBy = at => (at > 2 ? 0.8 : 0.02);
    const asked: string[] = [];
    const withheld = await land(stillOf(passedStill), 'flag-a.mp4', async url => {
      asked.push(url);
      return { available: true, reply: no };
    });
    assert.equal(withheld.state, 'withheld');
    assert.equal(held('flag-a.mp4'), 'withheld');
    assert.ok(asked.length >= 1 && asked.every(url => url.startsWith('data:image/png;base64,')));
    // The still passed and is pushed again: its clip's own verdict stands.
    upsertGalleryEntries('', [passedStill]);
    assert.equal(held('flag-a.mp4'), 'withheld');

    const cleared = await land(stillOf(passedStill), 'flag-b.mp4', async () => ({ available: true, reply: yes }));
    assert.equal(cleared.state, 'clear');
    assert.equal(held('flag-b.mp4'), null);

    const noGate = await land(stillOf(passedStill), 'flag-c.mp4', async () => ({
      available: false,
      reply: null,
      why: 'no vision model',
    }));
    assert.equal(noGate.state, 'pending');
    assert.match(noGate.reason, /could not run \(no vision model\)/);
    assert.equal(held('flag-c.mp4'), 'pending');
  });

  it('the classifier unavailable: the clip is held', async () => {
    standIn({ fail: true });
    const verdict = await land(stillOf(passedStill), 'unread.mp4');
    assert.equal(verdict.state, 'pending');
    assert.match(verdict.reason, /picture check could not run/);
    assert.equal(held('unread.mp4'), 'pending');
  });

  it('a still held AFTER its clip was made: the clip is then held; passed again, it may leave (hole 2)', async () => {
    await land(stillOf(plainStill), 'later.mp4');
    assert.equal(held('later.mp4'), null);
    upsertGalleryEntries('', galleryEntriesForSync([{ ...plainStill, adultCheck: { state: 'withheld', at: 5 } }]));
    assert.equal(held('later.mp4'), 'withheld');
    upsertGalleryEntries('', [{ ...plainStill, adultCheck: { state: 'passed', at: 6 } }]);
    assert.equal(held('later.mp4'), null);
    upsertGalleryEntries('', galleryEntriesForSync([{ ...plainStill, adultCheck: { state: 'pending', at: 7 } }]));
    assert.equal(held('later.mp4'), 'pending', 'held again: followed again');
  });

  it('a held still that the run animated anyway (an older server): its clip is held as the still is', async () => {
    await land(stillOf(heldStill), 'of-held.mp4');
    assert.equal(held('of-held.mp4'), 'pending');
  });

  it('once the Gallery files the clip and its own gate passes it, the server hold comes off; an inherited pass does not', async () => {
    scoreBy = () => 0.9;
    await land(stillOf(passedStill), 'filed.mp4');
    assert.equal(held('filed.mp4'), 'pending');
    const filed = entry('clip-entry', 'passed', {
      promptId: 'job-filed.mp4',
      parentGalleryEntryId: 'still-ok',
      images: [clipFile('filed.mp4')],
      adultCheck: { state: 'passed', inherited: true, at: 8 },
    });
    upsertGalleryEntries('', [filed]);
    assert.equal(held('filed.mp4'), 'pending', 'a pass inherited from its still is not its own');
    upsertGalleryEntries('', [{ ...filed, adultCheck: { state: 'passed', at: 9 } }]);
    assert.equal(held('filed.mp4'), null);
  });

  it('page-run clips are unchanged by the links (the same register as before)', () => {
    const page = [
      passedStill,
      heldStill,
      entry('page-clip', undefined, { parentGalleryEntryId: 'still-ok', images: [clipFile('page.mp4')] }),
      entry('page-clip-held', undefined, { parentGalleryEntryId: 'still-wait', images: [clipFile('pageh.mp4')] }),
    ];
    const before = nextAdultHeldRegister(emptyAdultHeldRegister(), page, 1);
    const after = withAdultDerivedLinks(before, { v: 1, links: {} });
    assert.equal(after, before, 'no links: the register is the same object');
    const linked = withAdultDerivedLinks(before, {
      v: 1,
      links: { 'file:f:0000000000000000': { k: ['f:0000000000000000'], src: ['p:someone-else'], t: 1 } },
    });
    assert.deepEqual(linked.entries, before.entries, 'an unrelated link adds nothing');
    const index = adultHeldIndex(linked);
    assert.equal(index.held({ url: view('page.mp4') }), false);
    assert.equal(index.held({ url: view('pageh.mp4') }), true);
    assert.equal(Object.keys(readAdultHeldRegister(null).entries).some(id => id.startsWith('link:')), false);
  });
});

describe('egress routes: a server run clip whose still is held, and a film whose shot is held after it was cut', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  const plainStill = entry('st');
  beforeEach(async () => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-server-clip-egress-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    upsertGalleryEntries('', galleryEntriesForSync([plainStill, entry('ok', 'passed')]));
    scoreBy = () => 0.01;
    standIn();
    // The run's clip, read clean, linked to its still; then the still is held (as the page's
    // gallery push holds it).
    await land({ promptId: 'job-st', url: view('st.png') }, 'run-clip.mp4');
    // A film kept on the server, cut while every shot could leave.
    upsertGalleryEntries('', [
      entry('film-1', undefined, {
        derivedKind: 'film',
        images: [clipFile('film-1.mp4')],
        cutRecipe: {
          version: 1,
          shots: [
            { url: view('ok.png'), title: 'Hello', kind: 'still', entryId: 'ok' },
            { url: view('st.png'), title: 'Walk', kind: 'still', entryId: 'st' },
          ],
        },
      } as Partial<ComfyGalleryEntry>),
    ]);
    const { persistGalleryOriginalFile } = await import('../gallery/media-store');
    persistGalleryOriginalFile({
      entryId: 'film-1',
      buffer: Buffer.from('film bytes'),
      contentType: 'video/mp4',
      filename: 'film-1.mp4',
    });
  });
  afterEach(() => {
    setNudityClassifierForTests(null);
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const holdStill = () =>
    upsertGalleryEntries('', galleryEntriesForSync([{ ...plainStill, adultCheck: { state: 'withheld', at: 5 } }]));
  const post = (url: string, body: unknown) =>
    new Request(`http://castcut.test${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const clipShot = { url: view('run-clip.mp4'), title: 'Run clip', kind: 'clip' as const, entryId: 'job-run-clip.mp4' };

  it('before the still is held, the clip and the film may leave (the control)', async () => {
    const { POST } = await import('../../app/api/film/assemble/route');
    const { adultHeldIndexFor, refuseAdultHeldShots } = await import('../gallery/adult-held-server');
    assert.equal(refuseAdultHeldShots(adultHeldIndexFor(null), [clipShot]), null);
    assert.equal(adultHeldIndexFor(null).held({ entryId: 'film-1' }), false);
    void POST;
  });

  it('POST /api/film/assemble: refused', async () => {
    holdStill();
    const { POST } = await import('../../app/api/film/assemble/route');
    const response = await POST(post('/api/film/assemble', { shots: [clipShot] }));
    assert.equal(response.status, 409);
    assert.match(((await response.json()) as { error: string }).error, /1 shot \(Run clip\)/);
  });

  it('POST /api/film/assemble: a shot naming its still by stillEntryId is refused (parser keeps it)', async () => {
    upsertGalleryEntries('', galleryEntriesForSync([entry('st2', 'pending')]));
    const { POST } = await import('../../app/api/film/assemble/route');
    const response = await POST(
      post('/api/film/assemble', {
        shots: [{ url: view('never-linked.mp4'), title: 'Clip', kind: 'clip', stillEntryId: 'job-st2' }],
      })
    );
    assert.equal(response.status, 409);
  });

  it('POST /api/cut/renders and the encode start: refused', async () => {
    holdStill();
    const { POST } = await import('../../app/api/cut/renders/route');
    assert.equal((await POST(post('/api/cut/renders', { request: { shots: [clipShot] } }))).status, 409);
    const { startFilmAssembleJob } = await import('../video/assemble-jobs');
    await assert.rejects(startFilmAssembleJob({ shots: [clipShot] } as never), /1 shot \(Run clip\)/);
  });

  it('POST /api/film/export (package from a kept recipe): refused', async () => {
    holdStill();
    const { POST } = await import('../../app/api/film/export/route');
    const response = await POST(post('/api/film/export', { recipe: { version: 1, shots: [clipShot] }, name: 'F' }));
    assert.equal(response.status, 409);
  });

  it('POST /api/cut/export-project: refused, by the clip or by its stillEntryId', async () => {
    holdStill();
    const { POST } = await import('../../app/api/cut/export-project/route');
    assert.equal((await POST(post('/api/cut/export-project', { shots: [clipShot] }))).status, 409);
    assert.equal(
      (
        await POST(
          post('/api/cut/export-project', {
            shots: [{ url: view('other.mp4'), title: 'C', kind: 'clip', stillEntryId: 'job-st' }],
          })
        )
      ).status,
      409
    );
  });

  it('the file reader verdict: a withheld clip goes to nobody', async () => {
    holdStill();
    const { adultFileVerdict } = await import('../gallery/adult-seal-server');
    assert.equal(adultFileVerdict(null, { file: clipFile('run-clip.mp4') }).verdict, 'refuse');
    assert.equal(adultFileVerdict('someone', { file: clipFile('run-clip.mp4') }).verdict, 'refuse');
  });

  it('cloud uploads and cloud extend: refused', async () => {
    holdStill();
    const { refuseAdultHeldCloudUpload } = await import('../gallery/adult-held-server');
    const request = new Request('http://castcut.test/api/fal/upload', { method: 'POST' });
    assert.equal((await refuseAdultHeldCloudUpload(request, { sourceUrl: view('run-clip.mp4') }))?.status, 409);
    assert.equal(
      (await refuseAdultHeldCloudUpload(request, { originalRef: { filename: 'run-clip.mp4', type: 'output' } }))?.status,
      409
    );
    const { readParentClip } = await import('../cloud/parent-clip-server');
    await assert.rejects(readParentClip(view('run-clip.mp4'), 'http://castcut.test', null), /cloud engine/);
  });

  it('Pictures backup: the clip file is left out', async () => {
    holdStill();
    const { POST } = await import('../../app/api/storage/media-backup/route');
    const response = await POST(
      post('/api/storage/media-backup', { comfyFiles: [clipFile('run-clip.mp4'), clipFile('ok.png')] })
    );
    const body = (await response.json()) as { comfyFiles: number; adultHeldLeftOut: number };
    assert.deepEqual([body.comfyFiles, body.adultHeldLeftOut], [1, 1]);
  });

  describe('a film whose shot is held after it was cut', () => {
    it('review links: not made; a live link stops playing it', async () => {
      const { createFilmReview } = await import('../film/review-store');
      const review = createFilmReview({ entryId: 'film-1', ownerId: null, title: 'F' });
      const context = { params: Promise.resolve({ token: review.token }) };
      const page = await import('../../app/api/review/[token]/route');
      assert.equal((await page.GET(new Request('http://castcut.test/x'), context)).status, 200, 'control');
      holdStill();
      const { POST } = await import('../../app/api/film/review/route');
      assert.equal((await POST(post('/api/film/review', { entryId: 'film-1' }))).status, 409);
      assert.equal((await page.GET(new Request('http://castcut.test/x'), context)).status, 410);
      const video = await import('../../app/api/review/[token]/video/route');
      assert.equal((await video.GET(new Request('http://castcut.test/x'), context)).status, 410);
    });

    it('the film reader (/api/gallery/media/[id]): served before, not after', async () => {
      const { GET } = await import('../../app/api/gallery/media/[id]/route');
      const read = () =>
        GET(new Request('http://castcut.test/api/gallery/media/film-1?variant=original'), { params: Promise.resolve({ id: 'film-1' }) });
      assert.equal((await read()).status, 200, 'control');
      holdStill();
      assert.equal((await read()).status, 404);
    });

    it('the register holds the film by its entry, job and file', () => {
      holdStill();
      const index = adultHeldIndexForUser(null);
      assert.equal(index.state({ entryId: 'film-1' }), 'withheld');
      assert.equal(index.held({ promptId: 'job-film-1' }), true);
      assert.equal(index.held({ url: view('film-1.mp4') }), true);
    });

    it('Gallery ZIP (archive): left out', async () => {
      holdStill();
      const { POST } = await import('../../app/api/gallery/archive/route');
      const film = entry('film-1', undefined, { images: [clipFile('film-1.mp4')] });
      const ok = entry('ok', 'passed');
      const response = await POST(
        post('/api/gallery/archive', {
          entries: [film, ok].map(e => ({
            id: e.id,
            promptId: e.promptId,
            status: e.status,
            comfyUrl: e.comfyUrl,
            images: e.images,
          })),
        })
      );
      const body = (await response.json()) as { total: number; adultHeldLeftOut: number };
      assert.deepEqual([body.total, body.adultHeldLeftOut], [1, 1]);
    });

    it('Pictures backup and Cast bundle: left out', async () => {
      holdStill();
      const { POST } = await import('../../app/api/storage/media-backup/route');
      const response = await POST(
        post('/api/storage/media-backup', { comfyFiles: [clipFile('film-1.mp4')], galleryEntryIds: ['film-1', 'ok'] })
      );
      const body = (await response.json()) as { comfyFiles: number; adultHeldLeftOut: number };
      assert.deepEqual([body.comfyFiles, body.adultHeldLeftOut], [0, 2]);
    });

    it('backup JSON: left out', async () => {
      holdStill();
      const { adultBackupGallery } = await import('../gallery/adult-held-server');
      const kept = adultBackupGallery(
        [entry('film-1'), entry('ok', 'passed')],
        adultHeldIndexForUser(null)
      ) as ComfyGalleryEntry[];
      assert.deepEqual(kept.map(e => e.id), ['ok']);
    });

    it('cloud uploads of the film: refused', async () => {
      holdStill();
      const { refuseAdultHeldCloudUpload } = await import('../gallery/adult-held-server');
      const request = new Request('http://castcut.test/api/fal/upload', { method: 'POST' });
      assert.equal(
        (await refuseAdultHeldCloudUpload(request, { sourceUrl: '/api/gallery/media/film-1?variant=original' }))?.status,
        409
      );
      assert.equal((await refuseAdultHeldCloudUpload(request, { sourceUrl: view('film-1.mp4') }))?.status, 409);
    });

    it('packages (film export from its recipe, editor project): refused', async () => {
      holdStill();
      const shots = [{ url: view('st.png'), title: 'Walk', kind: 'still', entryId: 'st' }];
      const exportRoute = await import('../../app/api/film/export/route');
      assert.equal((await exportRoute.POST(post('/api/film/export', { recipe: { version: 1, shots }, name: 'F' }))).status, 409);
      const project = await import('../../app/api/cut/export-project/route');
      assert.equal((await project.POST(post('/api/cut/export-project', { shots }))).status, 409);
    });

    it('the shot passes again: the film may leave again', () => {
      holdStill();
      upsertGalleryEntries('', [{ ...plainStill, adultCheck: { state: 'passed', at: 9 } }]);
      assert.equal(adultHeldIndexForUser(null).held({ entryId: 'film-1' }), false);
    });
  });
});
