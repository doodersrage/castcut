/**
 * A server run's clip filed in the page's Gallery (run-patches-client.ts applyServerClipTake) and
 * the adult gate (2026-12-08): the clip's entry carries the server's verdict and its still's mark
 * (run-clip-adult.ts serverClipAdultMark), so the page never shows, copies or releases a clip the
 * server held or withheld; and the server's link from the clip to its still takes the entry's id
 * when the page files it (adult-check.ts withAdultDerivedEntryKeys), so the routes that name the
 * entry, not the file, hold it while its still is held — and let it go when the still passes.
 *
 * The page is simulated with the Gallery's own pure steps: filing (newEntryAdultMark, what
 * addComfyGalleryEntry stores), the picture check's clean read (withPictureHoldReleased), the
 * re-check (isGalleryEntryAwaitingRecheck), a parent's later mark (propagateAdultCheck) and the
 * push (galleryEntriesForSync → upsertGalleryEntries, which writes the register).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import {
  galleryEntriesForSync,
  isGalleryEntryAwaitingPictureCheck,
  isGalleryEntryAwaitingRecheck,
  isGalleryEntryHidden,
  propagateAdultCheck,
  withPictureHoldReleased,
  type GalleryAdultCheck,
} from '../gallery/adult-check';
import { newEntryAdultMark } from '../gallery/picture-check';
import { clipSampleTimes } from '../adult/nudity-classifier';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { adultHeldIndexForUser, resetAdultHeldRegisterCache } from '../sqlite/adult-held';
import { serverClipAdultMark, type ServerClipAdultVerdict } from './run-clip-adult';
import { applyServerClipTake } from './run-patches-client';
import { serverConfirmed, serverPassesEveryAsk } from '../adult/server-release-test-helper';
import { gateFileKey, writeGateVerdict } from '../adult/server-verdict-server';

let undoServerPass: () => void = () => {};
import type { RunPatchTake } from './run-loop-server';

let setNudityClassifierForTests: typeof import('../adult/nudity-classifier-server').setNudityClassifierForTests;
let serverClipLanded: typeof import('./run-clip-adult-server').serverClipLanded;
let serverStillHeld: typeof import('./run-clip-adult-server').serverStillHeld;
before(async () => {
  ({ setNudityClassifierForTests } = await import('../adult/nudity-classifier-server'));
  ({ serverClipLanded, serverStillHeld } = await import('./run-clip-adult-server'));
});

const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;
const clipFile = (name: string) => ({ filename: name, subfolder: '', type: 'output' });

function still(id: string, adultCheck?: GalleryAdultCheck): ComfyGalleryEntry {
  return {
    id,
    promptId: `job-${id}`,
    prompt: `A walk in the park ${id}`,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(adultCheck ? { adultCheck } : {}),
  } as ComfyGalleryEntry;
}

let score = 0.01;
let clipCounter = 0;
function standIn(options: { fail?: boolean } = {}) {
  setNudityClassifierForTests({
    scorer: async () => {
      if (options.fail) throw new Error('no model and no network');
      return async () => score;
    },
    openSource: async () => ({
      kind: 'clip',
      durationSec: 3,
      samples: clipSampleTimes(3).map(at => ({
        at,
        rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }),
      })),
    }),
  });
}

const pass = { answer: 'yes' as const, confidence: 95, youngestAge: 30, people: 1 };
const fail = { answer: 'no' as const, confidence: 90, youngestAge: 15, people: 1 };

/** The page's Gallery, as the pure steps keep it. */
class Page {
  entries: ComfyGalleryEntry[] = [];
  constructor(stills: ComfyGalleryEntry[]) {
    this.entries = [...stills];
  }
  byPrompt(promptId: string) {
    return this.entries.find(entry => entry.promptId === promptId);
  }
  /** The run's patch applied: filed as addComfyGalleryEntry stores it. */
  file(take: RunPatchTake) {
    applyServerClipTake(take, {}, {
      known: new Set(this.entries.map(entry => entry.promptId)),
      find: promptId => this.byPrompt(promptId),
      register: job => {
        const { adultCheck, ...rest } = job;
        const mark = newEntryAdultMark(
          {
            adultCheck: adultCheck ?? null,
            parentGalleryEntryId: job.parentGalleryEntryId,
            derivedKind: job.derivedKind,
            status: 'pending',
          },
          this.entries,
          10
        );
        this.entries.push({
          ...rest,
          id: `entry-${job.promptId}`,
          status: 'pending',
          queuedAt: 10,
          ...(mark ? { adultCheck: mark } : {}),
        } as ComfyGalleryEntry);
      },
      update: (promptId, patch) => {
        this.entries = this.entries.map(entry =>
          entry.promptId === promptId ? ({ ...entry, ...patch } as ComfyGalleryEntry) : entry
        );
      },
      record: () => undefined,
      poll: () => undefined,
      adult: (promptId, check) => {
        this.entries = this.entries.map(entry =>
          entry.promptId === promptId ? { ...entry, adultCheck: { ...check, at: 11 } } : entry
        );
      },
    });
  }
  /** The page's own checks on the clip: a clean picture read, then its re-check passing it. */
  pageChecksPass(promptId: string) {
    const clip = this.byPrompt(promptId)!;
    if (isGalleryEntryAwaitingPictureCheck(clip)) {
      this.entries = withPictureHoldReleased(this.entries, clip.id, 12) ?? this.entries;
    }
    const after = this.byPrompt(promptId)!;
    if (isGalleryEntryAwaitingRecheck(after)) this.mark(after.id, { state: 'passed', at: 13 });
  }
  /** A mark set on an entry, and what was made from it following (setGalleryAdultCheck). */
  mark(id: string, check: GalleryAdultCheck) {
    this.entries = propagateAdultCheck(
      this.entries.map(entry => (entry.id === id ? { ...entry, adultCheck: check } : entry)),
      [id],
      14
    );
  }
  push() {
    upsertGalleryEntries('', galleryEntriesForSync(this.entries));
  }
}

function clipTake(name: string, stillId: string, adultCheck: RunPatchTake['adultCheck']): RunPatchTake {
  return {
    promptId: `job-${name}`,
    sceneId: 's1',
    status: 'completed',
    kind: 'clip',
    prompt: 'she walks',
    comfyUrl: 'http://127.0.0.1:8188',
    stillPromptId: `job-${stillId}`,
    images: [clipFile(name)],
    ...(adultCheck ? { adultCheck } : {}),
  };
}

describe('serverClipAdultMark (pure)', () => {
  const read = (flag: 'adult' | 'unknown' | 'clean') => ({
    flag,
    score: flag === 'adult' ? 0.8 : 0.01,
    top: [2, 1],
    sha256: 'a'.repeat(64),
  });
  const verdict = (state: ServerClipAdultVerdict['state'], flag: 'adult' | 'unknown' | 'clean') => ({
    state,
    reason: 'why',
    read: read(flag),
  });
  it('withheld, held, a flag its gate passed, a clean read', () => {
    assert.equal(serverClipAdultMark(verdict('withheld', 'adult'), null)?.state, 'withheld');
    const held = serverClipAdultMark(verdict('pending', 'unknown'), null)!;
    assert.deepEqual([held.state, held.sweep, held.picture?.flag], ['pending', true, 'unknown']);
    assert.equal(held.sha256, 'a'.repeat(64));
    const passed = serverClipAdultMark(verdict('clear', 'adult'), null)!;
    assert.deepEqual([passed.state, passed.inherited], ['passed', undefined]);
    assert.equal(serverClipAdultMark(verdict('clear', 'clean'), null), undefined);
    assert.equal(serverClipAdultMark({ state: 'clear', reason: 'the picture check is off' }, null), undefined);
    assert.equal(serverClipAdultMark(null, null), undefined);
    // The run's fallback when its check threw: held, no read.
    assert.deepEqual(serverClipAdultMark({ state: 'pending', reason: 'its check failed' }, null), {
      state: 'pending',
      sweep: true,
      reason: 'its check failed',
    });
  });
  it("its still's mark now: the strictest, marked inherited; its own stricter verdict stands", () => {
    const fromStill = serverClipAdultMark(verdict('clear', 'clean'), 'pending')!;
    assert.deepEqual([fromStill.state, fromStill.inherited, fromStill.sweep], ['pending', true, true]);
    assert.equal(serverClipAdultMark(null, 'unchecked')?.state, 'pending');
    assert.equal(serverClipAdultMark(verdict('clear', 'adult'), 'withheld')?.state, 'withheld');
    const own = serverClipAdultMark(verdict('withheld', 'adult'), 'pending')!;
    assert.deepEqual([own.state, own.inherited], ['withheld', undefined]);
  });
});

describe('applyServerClipTake: a clip already in the Gallery', () => {
  it('takes the server’s mark unless it has a verdict of its own by now (a patch applied again)', () => {
    const page = new Page([still('st')]);
    page.file(clipTake('c.mp4', 'st', undefined));
    assert.equal(page.byPrompt('job-c.mp4')!.adultCheck?.classify, true, 'the page reads it itself');
    page.file(clipTake('c.mp4', 'st', { state: 'withheld', reason: 'a frame did not read as clearly adult' }));
    assert.equal(page.byPrompt('job-c.mp4')!.adultCheck?.state, 'withheld');
    const own = new Page([still('st')]);
    own.file(clipTake('d.mp4', 'st', { state: 'pending', sweep: true, reason: 'held' }));
    own.mark('entry-job-d.mp4', { state: 'passed', reason: 'the Gallery re-check passed it', at: 30 });
    own.file(clipTake('d.mp4', 'st', { state: 'pending', sweep: true, reason: 'held' }));
    assert.equal(own.byPrompt('job-d.mp4')!.adultCheck?.state, 'passed');
  });
});

describe('a server clip filed in the Gallery keeps the server’s adult verdict', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    // P3: a page's pass asks the server, whose own check passes it here (stood in).
    undoServerPass = serverPassesEveryAsk();
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-server-clip-gallery-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    score = 0.01;
    standIn();
  });
  afterEach(() => {
    undoServerPass();
    setNudityClassifierForTests(null);
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const held = (name: string) => adultHeldIndexForUser(null).state({ url: view(name) });

  /** The run's steps for one clip: landed, checked, its take as the run sends it. */
  async function run(
    stillEntry: ComfyGalleryEntry,
    name: string,
    gate?: typeof pass | typeof fail | null
  ): Promise<RunPatchTake> {
    const stillRef = { promptId: stillEntry.promptId, url: view(`${stillEntry.id}.png`) };
    const bytes = new TextEncoder().encode(`clip ${(clipCounter += 1)}`);
    const verdict = await serverClipLanded(
      null,
      { still: stillRef, clip: { file: clipFile(name), promptId: `job-${name}`, url: view(name) } },
      {
        load: async () => bytes,
        ...(gate === undefined
          ? {}
          : { ask: async () => (gate ? { available: true, reply: gate } : { available: false, reply: null }) as never }),
      }
    );
    return clipTake(name, stillEntry.id, serverClipAdultMark(verdict, serverStillHeld(null, stillRef)));
  }

  it('withheld by its gate: filed withheld; the page’s own checks and its push never let it go', async () => {
    const plain = still('st');
    const page = new Page([plain]);
    page.push();
    score = 0.8;
    const take = await run(plain, 'bad.mp4', fail);
    assert.equal(take.adultCheck?.state, 'withheld', 'the run sends its verdict with the clip');
    assert.equal(held('bad.mp4'), 'withheld');
    page.file(take);
    const filed = page.byPrompt('job-bad.mp4')!;
    assert.equal(filed.adultCheck?.state, 'withheld');
    assert.ok(isGalleryEntryHidden(filed));
    page.push();
    assert.equal(held('bad.mp4'), 'withheld');
    // The page reads it clean / its re-check passes it (another model, another day): not asked.
    page.pageChecksPass('job-bad.mp4');
    page.push();
    assert.equal(held('bad.mp4'), 'withheld');
    assert.equal(page.byPrompt('job-bad.mp4')!.adultCheck?.state, 'withheld');
  });

  it('a flag its gate passed: filed passed (its own pass) and may leave', async () => {
    const plain = still('st');
    const page = new Page([plain]);
    page.push();
    score = 0.8;
    const take = await run(plain, 'flag-ok.mp4', pass);
    assert.deepEqual([take.adultCheck?.state, take.adultCheck?.inherited], ['passed', undefined]);
    page.file(take);
    assert.equal(isGalleryEntryHidden(page.byPrompt('job-flag-ok.mp4')), false);
    page.push();
    // P3: its pass came back through the page, so its first way out waits for the server's
    // release step, which reads the clip and finds the run's own gate verdict for those bytes
    // (stood in here: the test has no ComfyUI to read from).
    assert.equal(held('flag-ok.mp4'), 'pending');
    serverConfirmed('', page.byPrompt('job-flag-ok.mp4')!.id);
    resetAdultHeldRegisterCache();
    assert.equal(held('flag-ok.mp4'), null);
  });

  it('held (the check could not run): filed held for the re-check, never released by a push alone', async () => {
    const plain = still('st');
    const page = new Page([plain]);
    page.push();
    standIn({ fail: true });
    const take = await run(plain, 'unread.mp4');
    assert.equal(take.adultCheck?.state, 'pending');
    page.file(take);
    assert.ok(isGalleryEntryHidden(page.byPrompt('job-unread.mp4')));
    assert.ok(isGalleryEntryAwaitingRecheck(page.byPrompt('job-unread.mp4')), 'the re-check will look');
    page.push();
    assert.equal(held('unread.mp4'), 'pending');
    // The Gallery's re-check passes it: its own pass releases it (nothing stuck).
    page.pageChecksPass('job-unread.mp4');
    page.push();
    assert.equal(held('unread.mp4'), null);
  });

  it('a clean clip of a clean still is filed with no mark of its own and may leave', async () => {
    const plain = still('st', { state: 'passed', at: 1 });
    const page = new Page([plain]);
    page.push();
    // P3: the still's pass was confirmed by the server's own check.
    serverConfirmed('', 'st');
    const take = await run(plain, 'ok.mp4');
    assert.equal(take.adultCheck, undefined);
    page.file(take);
    page.pageChecksPass('job-ok.mp4');
    page.push();
    assert.equal(held('ok.mp4'), null);
    assert.equal(isGalleryEntryHidden(page.byPrompt('job-ok.mp4')), false);
  });

  it('its still held when it lands: filed held as the still is; the still passes, it is released', async () => {
    const heldStill = still('st', { state: 'pending', at: 1 });
    const page = new Page([heldStill]);
    page.push();
    const take = await run(heldStill, 'early.mp4');
    assert.deepEqual([take.adultCheck?.state, take.adultCheck?.inherited], ['pending', true]);
    page.file(take);
    assert.ok(isGalleryEntryHidden(page.byPrompt('job-early.mp4')));
    page.push();
    assert.equal(held('early.mp4'), 'pending');
    page.mark('st', { state: 'passed', at: 20 });
    assert.equal(page.byPrompt('job-early.mp4')!.adultCheck?.state, 'passed');
    page.push();
    // P3: the push asks about the still, which the server lifts (stood in); the clip's own hold
    // is asked about on the next push, once its still no longer holds it, and the server checks
    // the clip itself before it comes off.
    page.push();
    assert.equal(held('early.mp4'), null, 'released: nothing stuck');
  });
});

describe('egress by the clip’s Gallery entry: held while its still is, released when it passes', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  const plain = still('st');
  const clipId = 'entry-job-run-clip.mp4';
  let realFetch = globalThis.fetch;
  let unforeseen: string[] = [];
  const stillPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  beforeEach(async () => {
    // P3: a page's pass asks the server, whose own check passes it here (stood in).
    undoServerPass = serverPassesEveryAsk();
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-server-clip-entry-egress-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    score = 0.01;
    standIn();
    // The still, pushed unmarked by the page; the run's clip lands clean and is filed there,
    // read clean by the page, pushed, and its kept copy written.
    const page = new Page([plain]);
    page.push();
    const bytes = new TextEncoder().encode('clip bytes');
    const stillRef = { promptId: plain.promptId, url: view('st.png') };
    const verdict = await serverClipLanded(
      null,
      { still: stillRef, clip: { file: clipFile('run-clip.mp4'), promptId: 'job-run-clip.mp4', url: view('run-clip.mp4') } },
      { load: async () => bytes }
    );
    page.file(clipTake('run-clip.mp4', 'st', serverClipAdultMark(verdict, serverStillHeld(null, stillRef))));
    page.pageChecksPass('job-run-clip.mp4');
    assert.equal(page.byPrompt('job-run-clip.mp4')!.id, clipId);
    assert.equal(isGalleryEntryHidden(page.byPrompt('job-run-clip.mp4')), false);
    page.push();
    const { persistGalleryOriginalFile } = await import('../gallery/media-store');
    persistGalleryOriginalFile({
      entryId: clipId,
      buffer: Buffer.from('clip bytes'),
      contentType: 'video/mp4',
      filename: 'run-clip.mp4',
    });
    realFetch = globalThis.fetch;
    // The clip's kept copy asks about its still: ComfyUI has it, and the server's check of it ran.
    // Every address is answered here: one nobody foresaw is refused, and fails the row.
    unforeseen = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.pathname === '/view' && url.searchParams.get('filename') === 'st.png') {
        return new Response(stillPng, { headers: { 'content-type': 'image/png' } });
      }
      unforeseen.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}${url.search}`);
      throw new TypeError(`not foreseen here: ${url.pathname}`);
    }) as typeof fetch;
    const { untracedAddressLeaving } = await import('../adult/untraced-egress-server');
    const { untracedChecksIdle } = await import('../adult/untraced-file-check-server');
    // Its still is held and passed below, so it needs the full check, and the clip made from it
    // too: that has passed the clip already (its frames).
    const clipSha = createHash('sha256').update('clip bytes').digest('hex');
    const clipKey = gateFileKey(clipFile('run-clip.mp4'))!;
    writeGateVerdict(clipKey, clipSha, 'clear', ['age', 'frames'], 'the adult check passed it');
    // The still first, then the copy.
    for (let round = 0; round < 2; round += 1) {
      await untracedAddressLeaving(mediaUrl, { userId: null });
      await untracedChecksIdle();
    }
  });
  afterEach(async () => {
    // What a row started is done before its database goes.
    await (await import('../film/cut-render-queue-server')).cutRenderQueue().idle();
    const { filmAssembleBusy } = await import('../video/assemble-jobs');
    while (filmAssembleBusy()) await new Promise(resolve => setTimeout(resolve, 5));
    await (await import('../adult/untraced-file-check-server')).untracedChecksIdle();
    globalThis.fetch = realFetch;
    assert.deepEqual(unforeseen, []);
    undoServerPass();
    setNudityClassifierForTests(null);
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  // The still held, then passed, as another page's push (this page's copy of it never changes:
  // only the server's links can hold the clip's entry).
  const holdStill = (state: 'pending' | 'withheld' = 'pending') =>
    upsertGalleryEntries('', galleryEntriesForSync([{ ...plain, adultCheck: { state, cause: 'unchecked', at: 5 } }]));
  const passStill = () => {
    upsertGalleryEntries('', [{ ...plain, adultCheck: { state: 'passed', at: 6 } }]);
    // The server's release stores its answer about the picture too.
    const sha256 = createHash('sha256').update(stillPng).digest('hex');
    const key = gateFileKey({ filename: 'st.png', subfolder: '', type: 'output' })!;
    writeGateVerdict(key, sha256, 'clear', ['age'], 'the adult check passed it');
  };
  const post = (url: string, body: unknown) =>
    new Request(`http://castcut.test${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const mediaUrl = `/api/gallery/media/${clipId}?variant=original`;

  // A pending take's copy is served to its owner only (adultServeVerdict; sign-in is off here, so
  // every request is the owner's): the still withheld is the case that goes to nobody.
  it('GET /api/gallery/media/[id] (its kept copy): served, not while the still is withheld, served again', async () => {
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    const read = () =>
      GET(new Request(`http://castcut.test${mediaUrl}`), { params: Promise.resolve({ id: clipId }) });
    assert.equal((await read()).status, 200, 'control');
    holdStill('withheld');
    assert.equal((await read()).status, 404);
    passStill();
    assert.equal((await read()).status, 200);
  });

  it('POST /api/storage/media-backup by entry id (a Cast bundle): left out, then in', async () => {
    const { POST } = await import('../../app/api/storage/media-backup/route');
    const ask = async () =>
      ((await (await POST(post('/api/storage/media-backup', { galleryEntryIds: [clipId] }))).json()) as {
        adultHeldLeftOut?: number;
      }).adultHeldLeftOut ?? 0;
    assert.equal(await ask(), 0, 'control');
    holdStill();
    assert.equal(await ask(), 1);
    passStill();
    assert.equal(await ask(), 0);
  });

  it('backup JSON: left out, then in', async () => {
    const { adultBackupGallery } = await import('../gallery/adult-held-server');
    const clipEntry = {
      id: clipId,
      promptId: 'job-run-clip.mp4',
      prompt: 'she walks',
      comfyUrl: '',
      status: 'completed',
      queuedAt: 1,
      images: [clipFile('run-clip.mp4')],
    } as ComfyGalleryEntry;
    const kept = () => (adultBackupGallery([clipEntry], adultHeldIndexForUser(null)) as unknown[]).length;
    assert.equal(kept(), 1, 'control');
    holdStill();
    assert.equal(kept(), 0);
    passStill();
    assert.equal(kept(), 1);
  });

  it('cloud uploads of its kept copy: refused, then allowed', async () => {
    const { refuseAdultHeldCloudUpload } = await import('../gallery/adult-held-server');
    const request = new Request('http://castcut.test/api/fal/upload', { method: 'POST' });
    const status = async () => (await refuseAdultHeldCloudUpload(request, { sourceUrl: mediaUrl }))?.status ?? 'ok';
    assert.equal(await status(), 'ok', 'control');
    holdStill();
    assert.equal(await status(), 409);
    passStill();
    assert.equal(await status(), 'ok');
  });

  it('Gallery ZIP (archive) of the entry: left out, then in', async () => {
    const { POST } = await import('../../app/api/gallery/archive/route');
    const { readGalleryArchiveJob } = await import('../gallery/archive-job');
    const ask = async () => {
      const response = await POST(
        post('/api/gallery/archive', {
          entries: [
            { id: clipId, promptId: 'job-run-clip.mp4', status: 'completed', comfyUrl: '', images: [clipFile('run-clip.mp4')] },
          ],
        })
      );
      // The ZIP is built after the answer: waited for, so that none of it runs on into the next row.
      const { jobId } = (await response.json()) as { jobId?: string };
      while (jobId && !['ready', 'error'].includes(readGalleryArchiveJob(jobId)?.status ?? 'error')) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      return response.status;
    };
    assert.notEqual(await ask(), 409, 'control');
    holdStill();
    assert.equal(await ask(), 409);
    passStill();
    assert.notEqual(await ask(), 409);
  });

  it('films and packages naming the clip by its entry (assemble, Cut renders, export-project): refused, then allowed', async () => {
    const shot = { url: mediaUrl, title: 'Run clip', kind: 'clip', entryId: clipId };
    const assemble = await import('../../app/api/film/assemble/route');
    const renders = await import('../../app/api/cut/renders/route');
    const project = await import('../../app/api/cut/export-project/route');
    const statuses = async () => [
      (await assemble.POST(post('/api/film/assemble', { shots: [shot] }))).status === 409,
      (await renders.POST(post('/api/cut/renders', { request: { shots: [shot] } }))).status === 409,
      (await project.POST(post('/api/cut/export-project', { shots: [shot] }))).status === 409,
    ];
    assert.deepEqual(await statuses(), [false, false, false], 'control');
    holdStill();
    assert.deepEqual(await statuses(), [true, true, true]);
    passStill();
    assert.deepEqual(await statuses(), [false, false, false]);
  });
});
