/**
 * The page's adult check on a still (adult-appearance-gate-client.ts): asked by reference, so the
 * server reads the take's own file and its verdict counts when the hold is lifted (P3). When the
 * by-reference ask is refused (400: too large to read that way), the page sends the bytes instead:
 * a verdict on bytes the page sent never takes a hold off. Only the server's own read does.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

/** The bytes the page would send: its own copy of the picture, whatever it holds. */
let pageBytes = Buffer.from('');
mock.module('../vision/scan-still', {
  namedExports: {
    resolveStillFileForVisionScan: async () => null,
    prepareVisionScanImagePayload: async () => ({
      image: pageBytes.toString('base64'),
      mimeType: 'image/png',
    }),
    parseVisionScanApiResponse: async (response: Response) => JSON.parse(await response.text()),
  },
});

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { galleryEntriesForSync } from '../gallery/adult-check';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { adultHeldIndexForUser, resetAdultHeldRegisterCache } from '../sqlite/adult-held';

const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;

function take(id: string, state: 'pending' | 'passed'): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: 'a picture',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    adultCheck: { state, at: 1 },
  } as ComfyGalleryEntry;
}

const push = (entry: ComfyGalleryEntry) => upsertGalleryEntries('', galleryEntriesForSync([entry]));
const held = (id: string) => {
  resetAdultHeldRegisterCache();
  return adultHeldIndexForUser(null).state({ entryId: id });
};

describe('the page’s adult check falls back to sending bytes: those never release a hold (P3)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  const previousComfy = process.env.COMFYUI_API_URL;
  const shimmed = globalThis.fetch;
  let tempDir = '';
  let files: Map<string, Buffer>;
  /** The by-reference ask is refused (too large to read that way). */
  let refuseByReference = false;
  let asked: Array<'reference' | 'bytes'> = [];
  let gateAsks = 0;
  /** The vision answers, in turn; after them, the check can't run. */
  let answers: boolean[] = [];
  let release: typeof import('./adult-release-server');
  let verdicts: typeof import('./server-verdict-server');
  let classifier: typeof import('./nudity-classifier-server');
  let checkStill: typeof import('./adult-appearance-gate-client').checkStillAdultAppearance;

  beforeEach(async () => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-gate-fallback-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
    release = await import('./adult-release-server');
    verdicts = await import('./server-verdict-server');
    classifier = await import('./nudity-classifier-server');
    ({ checkStillAdultAppearance: checkStill } = await import('./adult-appearance-gate-client'));
    const { POST } = await import('../../app/api/adult-check/route');
    release.resetAdultReleasesForTests();
    files = new Map();
    asked = [];
    refuseByReference = false;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const raw = input instanceof Request ? input.url : String(input);
      // The page's own ask, to this app.
      if (raw === '/api/adult-check') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        // (Bytes it sends name their picture too; the server then answers for the bytes only.)
        const byReference = typeof body.pictureUrl === 'string' && !body.image;
        asked.push(byReference ? 'reference' : 'bytes');
        if (byReference && refuseByReference) {
          return new Response(JSON.stringify({ error: 'too large to read by reference' }), {
            status: 400,
          });
        }
        return POST(
          new Request('http://castcut.test/api/adult-check', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        );
      }
      const url = new URL(raw);
      if (url.host === '127.0.0.1:8188' && url.pathname === '/view') {
        const bytes = files.get(url.searchParams.get('filename') ?? '');
        return bytes
          ? new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } })
          : new Response('nope', { status: 404 });
      }
      return shimmed(input as never, init);
    }) as typeof fetch;
    gateAsks = 0;
    answers = [];
    verdicts.setServerGateAskForTests(async () => {
      gateAsks += 1;
      const pass = answers.shift();
      return pass === undefined
        ? { available: false, why: 'no vision model found', reply: null }
        : {
            available: true,
            reply: {
              answer: pass ? ('yes' as const) : ('no' as const),
              confidence: 95,
              people: 1,
              youngestAge: pass ? 30 : 15,
              bare: 'no' as const,
            },
          };
    });
    classifier.setNudityClassifierForTests({
      scorer: async () => async () => 0.01,
      openSource: async () => ({
        kind: 'still',
        rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }),
      }),
    });
  });
  afterEach(async () => {
    await release.adultReleasesIdle();
    verdicts.setServerGateAskForTests(null);
    classifier.setNudityClassifierForTests(null);
    globalThis.fetch = shimmed;
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    if (previousComfy === undefined) delete process.env.COMFYUI_API_URL;
    else process.env.COMFYUI_API_URL = previousComfy;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // Asked with the bare-skin question too (the take's mood unknown to the server: both needed).
  const ask = (name: string) =>
    checkStill({ imageUrl: view(name), strongTake: false, skipBackdrop: true, clothed: true });

  it('refused by reference, it sends bytes: their pass is the page’s answer only, the hold stays', async () => {
    files.set('fb.png', Buffer.from('fb-real-bytes'));
    pageBytes = Buffer.from('fb-real-bytes');
    push(take('fb', 'pending'));
    refuseByReference = true;
    answers = [true]; // the bytes the page sent pass
    const answered = await ask('fb.png');
    assert.deepEqual(asked, ['reference', 'bytes'], 'by reference first, then the bytes');
    assert.equal(answered.verdict, 'pass', 'the page’s own answer');
    // The page pushes its pass. The server's own read can't run now: nothing else lifts it.
    push(take('fb', 'passed'));
    await release.adultReleasesIdle();
    assert.equal(held('fb'), 'pending', 'the bytes’ pass released nothing');
    assert.equal(gateAsks, 2, 'the release step asked its own check, on bytes it read');
  });

  it('asked again after a "no": the page is told that the first answer stands, not a pass', async () => {
    files.set('again.png', Buffer.from('again-real-bytes'));
    answers = [false, true];
    const first = await ask('again.png');
    assert.notEqual(first.verdict, 'pass');
    assert.equal(first.stands, undefined);
    const again = await ask('again.png');
    assert.deepEqual([again.verdict, again.stands], ['withhold', true]);
    assert.equal(gateAsks, 1, 'nobody is asked again');
    // Another picture under that name is asked about.
    files.set('again.png', Buffer.from('another picture'));
    assert.equal((await ask('again.png')).verdict, 'pass');
  });

  it('by reference: the server’s own read of the file passes, and that releases the hold', async () => {
    files.set('br.png', Buffer.from('br-real-bytes'));
    push(take('br', 'pending'));
    answers = [true]; // the server's read, by reference, passes
    const answered = await ask('br.png');
    assert.deepEqual(asked, ['reference'], 'no bytes sent');
    assert.equal(answered.verdict, 'pass');
    push(take('br', 'passed'));
    await release.adultReleasesIdle();
    assert.equal(held('br'), null, 'released on the server’s own verdict');
    assert.equal(gateAsks, 1, 'no second vision call: the verdict by reference was kept');
  });
});
