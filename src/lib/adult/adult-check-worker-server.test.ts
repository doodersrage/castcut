/**
 * The server's record of adult checks, end to end on a throwaway database: page pushes only
 * tighten, the server's own check lifts, a picture that can't be checked goes to the
 * administrator's list, a release is tied to the content, uploads are held whatever the page
 * says, and a picture still being checked is usable in the app (its derived stills wait with it).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import * as held from '../sqlite/adult-held';
import * as records from '../sqlite/adult-check-records';
import { adultFileVerdict } from '../gallery/adult-seal-server';
import { galleryEntriesForSync, adultFileKey } from '../gallery/adult-check';
import { newEntryAdultMark } from '../gallery/picture-check';

let worker: typeof import('./adult-check-worker-server');
before(async () => {
  worker = await import('./adult-check-worker-server');
});

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import type { AdultCheckWorkerDeps } from './adult-check-worker-server';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const FILE = { filename: 'take_00001_.png', subfolder: '', type: 'output' };
const REF = '/api/comfyui/view?filename=take_00001_.png&subfolder=&type=output';

function entry(patch: Partial<ComfyGalleryEntry>): ComfyGalleryEntry {
  return {
    id: 'e1',
    promptId: 'p1',
    prompt: 'a portrait',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    images: [FILE],
    ...patch,
  } as ComfyGalleryEntry;
}

/** A page push: hidden entries go as their sync stub (the address included), as the page sends. */
function push(...entries: ComfyGalleryEntry[]) {
  upsertGalleryEntries('', galleryEntriesForSync(entries));
}

const heldState = () => held.adultHeldIndexForUser('').state({ url: REF }) ?? null;

function deps(patch: Partial<AdultCheckWorkerDeps> = {}): AdultCheckWorkerDeps & {
  asked: number;
} {
  const out = {
    asked: 0,
    read: async () => ({ ok: true as const, bytes: Buffer.from('png'), sha256: SHA_A }),
    classify: async () => ({ flag: 'adult' as const, score: 0.9 }),
    askStill: async () => {
      out.asked += 1;
      return {
        available: true,
        reply: { answer: 'yes' as const, confidence: 95, people: 1 },
        model: 'vision',
      };
    },
    askClip: async () => null,
    free: () => true,
    now: Date.now,
    ...patch,
  };
  return out;
}

describe('the server’s record of adult checks', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    held.resetAdultHeldRegisterCache();
    worker.resetAdultCheckProgress();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-record-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    held.resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('a page’s "passed" keeps the hold; the server’s own pass lifts it', async () => {
    push(entry({ adultCheck: { state: 'pending', sweep: true, reason: 'adult words', at: 1 } }));
    assert.equal(heldState(), 'pending');
    // The held stub carried its file's address: queued for the server's check (age).
    const queued = records.readAdultCheckQueue();
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.ref, REF);
    assert.equal(queued[0]!.need, 'age');
    // The address is queued, never kept in the stub row.
    const row = JSON.stringify(
      (await import('../sqlite/studio-db')).getStudioDb().prepare('SELECT json FROM gallery_entries').all()
    );
    assert.doesNotMatch(row, /take_00001_/);
    // The page says passed: still held.
    push(entry({ adultCheck: { state: 'passed', reason: 'read as adult', at: 2 } }));
    held.resetAdultHeldRegisterCache();
    assert.equal(heldState(), 'pending');
    // The server checks it on its own LLM and lifts it.
    const run = deps();
    assert.equal(await worker.tickAdultCheckWorker(run), 'passed');
    assert.equal(run.asked, 1);
    assert.equal(heldState(), null);
    assert.equal(records.readAdultCheckQueue().length, 0);
    const recorded = records.readAdultCheckRow(SHA_A)!;
    assert.equal(recorded.age?.verdict, 'pass');
    assert.equal(recorded.age?.by.pid, process.pid);
    assert.equal(recorded.classifier?.flag, 'adult');
  });

  it('the server’s withhold holds it for everyone; a page can’t loosen it', async () => {
    push(entry({ adultCheck: { state: 'pending', sweep: true, at: 1 } }));
    const run = deps({
      askStill: async () => ({
        available: true,
        reply: { answer: 'no' as const, confidence: 80, people: 1 },
      }),
    });
    assert.equal(await worker.tickAdultCheckWorker(run), 'withheld');
    assert.equal(heldState(), 'withheld');
    push(entry({ adultCheck: { state: 'passed', at: 3 } }));
    held.resetAdultHeldRegisterCache();
    assert.equal(heldState(), 'withheld');
    // A stale page re-pushing the still with no mark at all: still withheld.
    upsertGalleryEntries('', [entry({})]);
    held.resetAdultHeldRegisterCache();
    assert.equal(heldState(), 'withheld');
    // By its entry and job too (not only by the content record the server added).
    assert.equal(held.adultHeldIndexForUser('').state({ entryId: 'e1' }), 'withheld');
    assert.equal(held.adultHeldIndexForUser('').state({ promptId: 'p1' }), 'withheld');
    // Withheld by content: its bytes under another name too.
    assert.equal(
      adultFileVerdict('', { file: { ...FILE, filename: 'copy.png' }, sha256: SHA_A }).verdict,
      'refuse'
    );
  });

  it('the "unchecked" bug: withheld only because the check couldn’t run stays readable by its owner', async () => {
    push(
      entry({
        adultCheck: {
          state: 'withheld',
          cause: 'unchecked',
          reason: 'the adult check could not run (no vision model found)',
          at: 1,
        },
      })
    );
    // Held from leaving — pending — so its owner (and the server's check) can read it.
    assert.equal(heldState(), 'pending');
    assert.equal(adultFileVerdict('', { file: FILE, sha256: SHA_A }).verdict, 'serve');
    // Signed in: its owner only.
    upsertGalleryEntries(
      'alice',
      galleryEntriesForSync([
        entry({
          id: 'e2',
          images: [{ ...FILE, filename: 'alice.png' }],
          adultCheck: { state: 'withheld', cause: 'unchecked', at: 1 },
        }),
      ])
    );
    const alices = { file: { ...FILE, filename: 'alice.png' } };
    assert.equal(adultFileVerdict('alice', alices).verdict, 'serve');
    assert.equal(adultFileVerdict('bob', alices).verdict, 'refuse');
    // And queued, whatever the page's LLM setting was (the page-LLM-off gap).
    assert.equal(records.readAdultCheckQueue()[0]?.need, 'age');
  });

  it('the page-LLM-off gap: the route queues the picture for the server instead of asking nothing', async () => {
    const { recordRouteAgeCheck } = await import('./adult-check-route-server');
    const decision = recordRouteAgeCheck({
      userId: null,
      ref: REF,
      sha256: SHA_A,
      vision: null,
      pageLlmOff: true,
    });
    assert.equal(decision?.state, 'pending');
    assert.equal(records.readAdultCheckQueue().length, 1);
    // Nothing was recorded for the content: the page's switch is not a "could not check".
    assert.equal(records.readAdultCheckRow(SHA_A), null);
  });

  it('nothing waits forever: no vision model → the administrator’s list, a release tied to the content', async () => {
    push(entry({ adultCheck: { state: 'pending', sweep: true, at: 1 } }));
    let now = Date.now();
    const run = deps({
      now: () => now,
      askStill: async () => ({ available: false, why: 'no vision model found', reply: null }),
    });
    let outcome = '';
    for (let tries = 0; tries < 12 && outcome !== 'review'; tries += 1) {
      outcome = await worker.tickAdultCheckWorker(run);
      now += 2 * 60 * 60_000;
    }
    assert.equal(outcome, 'review');
    assert.equal(heldState(), 'pending');
    const item = records.readAdultCheckQueue()[0]!;
    assert.equal(item.review, true);
    assert.match(item.lastWhy ?? '', /no vision model found/);
    const { heldReviewItems, releaseHeldReviewItem, adultCheckSummary } = await import(
      './adult-review-server'
    );
    const listed = heldReviewItems();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.id, SHA_A);
    assert.match(listed[0]!.reason, /no vision model found/);
    // Settings: the count waiting and why.
    const summary = adultCheckSummary({ admin: true, scope: 'global' });
    assert.equal(summary.waiting, 1);
    assert.equal(summary.review, 1);
    assert.match(summary.reasons[0]!.why, /no vision model found/);
    // A non-admin sees only their own (none here).
    assert.equal(adultCheckSummary({ admin: false, scope: 'user:bob' }).waiting, 0);
    // Released: who and when, on that content's row; its hold comes off.
    const released = releaseHeldReviewItem('server-check', SHA_A, 'admin-1');
    assert.equal(released?.by, 'admin-1');
    assert.equal(records.readAdultCheckRow(SHA_A)?.review?.released?.by, 'admin-1');
    assert.equal(heldState(), null);
    assert.equal(heldReviewItems().length, 0);
  });

  it('a release is for that content only: other bytes under the name are checked again', async () => {
    records.recordAdultReview(SHA_A, 'no vision model found');
    records.releaseAdultReview(SHA_A, 'admin-1');
    push(entry({ adultCheck: { state: 'pending', sweep: true, at: 1 } }));
    const run = deps({
      read: async () => ({ ok: true as const, bytes: Buffer.from('other'), sha256: SHA_B }),
      askStill: async () => ({ available: false, why: 'the LLM is off', reply: null }),
    });
    assert.equal(await worker.tickAdultCheckWorker(run), 'pending');
    assert.equal(heldState(), 'pending');
  });

  it('a "could not check" never replaces a pass already recorded for the same bytes', () => {
    records.recordAdultAge(SHA_A, { verdict: 'pass', reason: 'read as adult' });
    records.recordAdultAge(SHA_A, { verdict: 'unavailable', reason: 'the LLM is off' });
    assert.equal(records.readAdultCheckRow(SHA_A)?.age?.verdict, 'pass');
  });

  it('a take held for the picture check alone: a clean read lifts it, no LLM call', async () => {
    push(entry({ adultCheck: { state: 'pending', classify: true, at: 1 } }));
    assert.equal(records.readAdultCheckQueue()[0]?.need, 'classify');
    const run = deps({ classify: async () => ({ flag: 'clean' as const, score: 0.01 }) });
    assert.equal(await worker.tickAdultCheckWorker(run), 'passed');
    assert.equal(run.asked, 0);
    assert.equal(heldState(), null);
  });

  it('the picture check read through the route settles a queued take — never an unqueued one', async () => {
    const { recordRouteClassifierRead } = await import('./adult-check-route-server');
    // Not queued: only recorded.
    assert.equal(
      recordRouteClassifierRead({ userId: null, ref: REF, sha256: SHA_A, read: { flag: 'clean' } }),
      null
    );
    push(entry({ adultCheck: { state: 'pending', classify: true, at: 1 } }));
    const decision = recordRouteClassifierRead({
      userId: null,
      ref: REF,
      sha256: SHA_A,
      read: { flag: 'clean' },
    });
    assert.equal(decision?.state, 'passed');
    assert.equal(heldState(), null);
  });

  it('a run going or the LLM busy: the worker waits', async () => {
    push(entry({ adultCheck: { state: 'pending', sweep: true, at: 1 } }));
    assert.equal(await worker.tickAdultCheckWorker(deps({ free: () => false })), 'busy');
    assert.equal(heldState(), 'pending');
  });

  it('uploads are held whatever the page sends (the persist route’s adultHold is ignored)', async () => {
    const { holdUploadForServerCheck } = await import('./adult-upload-hold-server');
    // A page that pushed the entry as passed first.
    upsertGalleryEntries('', [
      entry({ id: 'up-1', promptId: 'upload-up-1', images: [], adultCheck: { state: 'passed', at: 1 } }),
    ]);
    holdUploadForServerCheck('', 'up-1');
    held.resetAdultHeldRegisterCache();
    const index = held.adultHeldIndexForUser('');
    assert.equal(index.state({ entryId: 'up-1' }), 'pending');
    const item = records.readAdultCheckQueue()[0]!;
    assert.equal(item.ref, '/api/gallery/media/up-1?variant=original');
    assert.ok(item.usedAt, 'just uploaded: its owner is using it — checked first');
  });

  it('a picture still being checked is usable in the app; what is made from it waits with it', async () => {
    const pendingUpload = entry({
      id: 'up-2',
      promptId: 'upload-up-2',
      images: [],
      adultCheck: { state: 'pending', sweep: true, imported: true, at: 1 },
    });
    const { holdUploadForServerCheck } = await import('./adult-upload-hold-server');
    holdUploadForServerCheck('', 'up-2');
    // Its owner may read it (a plate, a reference, an outfit or room photo — the readers serve it).
    held.resetAdultHeldRegisterCache();
    assert.equal(adultFileVerdict('', { entryId: 'up-2' }).verdict, 'serve');
    // A still rendered with it as the reference starts pending, inherited.
    const madeMark = newEntryAdultMark(
      { referenceImageUrls: ['/api/gallery/media/up-2?variant=original'] },
      [pendingUpload]
    );
    assert.equal(madeMark?.state, 'pending');
    assert.equal(madeMark?.inherited, true);
    const derivedFile = { filename: 'derived_00001_.png', subfolder: '', type: 'output' };
    const derived = entry({
      id: 'd1',
      promptId: 'p-d1',
      images: [derivedFile],
      referenceImageUrls: ['/api/gallery/media/up-2?variant=original'],
      adultCheck: madeMark,
    });
    push(derived);
    const derivedRef = { url: `/api/comfyui/view?filename=${derivedFile.filename}&subfolder=&type=output` };
    held.resetAdultHeldRegisterCache();
    assert.equal(held.adultHeldIndexForUser('').state(derivedRef), 'pending');
    // Its own check is the picture check (its hold is its reference's).
    const derivedItem = records
      .readAdultCheckQueue()
      .find(item => item.entryId === 'd1')!;
    assert.equal(derivedItem.need, 'classify');
    // Its own picture check passes — still held: its reference is.
    await worker.runAdultCheckItem(
      derivedItem,
      deps({
        read: async () => ({ ok: true as const, bytes: Buffer.from('d'), sha256: SHA_B }),
        classify: async () => ({ flag: 'clean' as const }),
      })
    );
    held.resetAdultHeldRegisterCache();
    assert.equal(held.adultHeldIndexForUser('').state(derivedRef), 'pending');
    // The reference passes on the server: the derived still clears with it.
    const uploadItem = records.readAdultCheckQueue().find(item => item.entryId === 'up-2')!;
    assert.equal(await worker.runAdultCheckItem(uploadItem, deps()), 'passed');
    held.resetAdultHeldRegisterCache();
    assert.equal(held.adultHeldIndexForUser('').state({ entryId: 'up-2' }), null);
    assert.equal(held.adultHeldIndexForUser('').state(derivedRef), null);
    void adultFileKey;
  });

  it('settings: "Re-check page-reported passes too" is off by default', () => {
    assert.equal(records.readAdultCheckSettings().recheckPagePasses, false);
    records.writeAdultCheckSettings({ recheckPagePasses: true });
    assert.equal(records.readAdultCheckSettings().recheckPagePasses, true);
  });

  it('a hold written by another copy of the module (another route, the worker) is seen at once', async () => {
    assert.equal(heldState(), null); // read once: this module has it cached
    // Another bundle writes the register straight to the store (this module's cache is behind).
    const { writeKv } = await import('../sqlite/kv');
    writeKv('global', 'adult-held-register', {
      v: 1,
      entries: { e1: { p: 'p1', k: [], s: 'pending', t: 1 } },
    });
    assert.equal(held.adultHeldIndexForUser('').state({ entryId: 'e1' }), 'pending');
  });

  it('the page’s question: passed only once the server checked it — unknown when it never did', async () => {
    const { POST } = await import('../../app/api/adult-check/record/route');
    const ask = async () => {
      const response = await POST(
        new Request('http://app/api/adult-check/record', {
          method: 'POST',
          body: JSON.stringify({ items: [{ ref: REF }] }),
        })
      );
      return ((await response.json()) as { answers: Array<{ state: string }> }).answers[0]!.state;
    };
    assert.equal(await ask(), 'unknown');
    push(entry({ adultCheck: { state: 'pending', sweep: true, at: 1 } }));
    assert.equal(await ask(), 'pending');
    await worker.tickAdultCheckWorker(deps());
    assert.equal(await ask(), 'passed');
  });

  it('a server clip’s hold survives a Gallery push of its entry, passed or with no mark', () => {
    const clip = { filename: 'run_clip_00001_.mp4', subfolder: '', type: 'output' };
    held.recordAdultHeldClip('', { file: clip, promptId: 'job-clip', sha256: SHA_B }, 'pending');
    const clipRef = { url: '/api/comfyui/view?filename=run_clip_00001_.mp4&subfolder=&type=output' };
    const filed = entry({ id: 'clip-entry', promptId: 'job-clip', images: [clip] });
    upsertGalleryEntries('', [{ ...filed, adultCheck: { state: 'passed', at: 2 } }]);
    held.resetAdultHeldRegisterCache();
    assert.equal(held.adultHeldIndexForUser('').state(clipRef), 'pending');
    upsertGalleryEntries('', [filed]);
    held.resetAdultHeldRegisterCache();
    assert.equal(held.adultHeldIndexForUser('').state(clipRef), 'pending');
  });

  it('the queue survives a restart (it is in the database)', () => {
    push(entry({ adultCheck: { state: 'pending', sweep: true, at: 1 } }));
    closeStudioDb();
    assert.equal(records.readAdultCheckQueue().length, 1);
  });
});
