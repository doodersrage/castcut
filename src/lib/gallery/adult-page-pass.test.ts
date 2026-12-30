/**
 * A page's word can only tighten a hold (P3): a Gallery push that says `passed`, or carries no
 * mark, never takes a hold off, never lowers one and never lets a server run's clip go. Only the
 * server lifts a hold, on its own verdict about bytes it read itself. Old page passes wait once
 * at their first way out.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultFileKey,
  adultServerClipRecordId,
  galleryEntriesForSync,
  type GalleryAdultCheck,
} from './adult-check';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { writeKv } from '../sqlite/kv';
import {
  ADULT_HELD_KEY,
  adultHeldIndexForUser,
  readAdultHeldRegister,
  recordAdultHeldClip,
  resetAdultHeldRegisterCache,
} from '../sqlite/adult-held';
import { refuseAdultHeldShots, refuseHeldZipDownload } from './adult-held-server';

const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;

function take(
  id: string,
  adultCheck?: Partial<GalleryAdultCheck> & { state: GalleryAdultCheck['state'] },
  extra: Partial<ComfyGalleryEntry> = {}
): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: 'a picture',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(adultCheck ? { adultCheck: { at: 1, ...adultCheck } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

/** The page's push, as sync sends it (held entries as stubs). */
const push = (...entries: ComfyGalleryEntry[]) =>
  upsertGalleryEntries('', galleryEntriesForSync(entries));

const held = (id: string) => {
  resetAdultHeldRegisterCache();
  return adultHeldIndexForUser(null).state({ entryId: id });
};

describe('a page push only tightens (P3)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-page-pass-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. a push with `passed` does not lift a held take', () => {
    push(take('t1', { state: 'pending', reason: 'an adult mood' }));
    assert.equal(held('t1'), 'pending');
    push(take('t1', { state: 'passed', reason: 'the page says so' }));
    assert.equal(held('t1'), 'pending', 'still held after the page said passed');
  });

  it('2. a push with no mark does not lift a held take', () => {
    push(take('t2', { state: 'pending' }));
    push(take('t2'));
    assert.equal(held('t2'), 'pending');
  });

  it("3. a server run's clip hold stays when the Gallery pushes its job (passed, or no mark)", () => {
    const file = { filename: 'run-clip_00001_.mp4', subfolder: '', type: 'output' };
    recordAdultHeldClip(null, { file, promptId: 'p-clip' }, 'pending');
    const clip = (adultCheck?: GalleryAdultCheck) =>
      take('clip', adultCheck as never, { promptId: 'p-clip', images: [file] });
    push(clip({ state: 'passed', at: 2 }));
    resetAdultHeldRegisterCache();
    assert.ok(
      readAdultHeldRegister(null).entries[adultServerClipRecordId(adultFileKey(file)!)],
      'kept after a passed push'
    );
    push(clip());
    resetAdultHeldRegisterCache();
    assert.ok(
      readAdultHeldRegister(null).entries[adultServerClipRecordId(adultFileKey(file)!)],
      'kept after a push with no mark'
    );
  });

  it('4. a `from` follower (a master cut) stays while its source stays', () => {
    push(take('master', { state: 'pending' }));
    resetAdultHeldRegisterCache();
    const register = readAdultHeldRegister(null);
    const cutKey = adultFileKey({ filename: 'cut_00001_.png', type: 'output' })!;
    writeKv('global', ADULT_HELD_KEY, {
      v: 1,
      entries: {
        ...register.entries,
        [`derived:${cutKey}`]: { k: [cutKey], s: 'pending', t: 5, from: 'master' },
      },
    });
    push(take('master', { state: 'passed' }));
    resetAdultHeldRegisterCache();
    assert.ok(readAdultHeldRegister(null).entries[`derived:${cutKey}`], 'the cut is still held');
  });

  it('5. a push cannot lower withheld to pending', () => {
    push(take('t5', { state: 'withheld', cause: 'age' }));
    push(take('t5', { state: 'pending' }));
    assert.equal(held('t5'), 'withheld');
  });

  it('6. an old page pass waits at its first way out (film, ZIP)', async () => {
    // Stored before this build: a passed row the server never confirmed.
    upsertGalleryEntries('', [take('old', { state: 'passed', reason: 'page gate' })]);
    resetAdultHeldRegisterCache();
    const index = adultHeldIndexForUser(null);
    const film = refuseAdultHeldShots(index, [{ url: view('old.png'), entryId: 'old' }], 'film');
    assert.equal(film?.status, 409, 'the film waits');
    const zip = await refuseHeldZipDownload(null, { entries: [{ entryId: 'old', urls: [view('old.png')] }] });
    assert.equal(zip?.status, 409, 'the ZIP waits');
  });

  it('7. bytes the page sent do not release: an `image` pass, then a passed push', async () => {
    const { POST } = await import('../../app/api/adult-check/route');
    push(take('t7', { state: 'pending' }));
    await POST(
      new Request('http://castcut.test/api/adult-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image: Buffer.from('another picture').toString('base64') }),
      })
    );
    push(take('t7', { state: 'passed' }));
    assert.equal(held('t7'), 'pending');
  });

  it("8. a `pictureUrl` with the page's own ComfyUI address never stands for the take's file", async () => {
    const { POST } = await import('../../app/api/adult-check/route');
    push(take('t8', { state: 'pending' }));
    await POST(
      new Request('http://castcut.test/api/adult-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pictureUrl: `${view('t8.png')}&comfyUrl=${encodeURIComponent('http://127.0.0.2:8188')}`,
        }),
      })
    );
    push(take('t8', { state: 'passed' }));
    assert.equal(held('t8'), 'pending');
  });

  it("a push claiming the take wasn't adult-rated (a picture-check mark) doesn't lower a gate hold", () => {
    push(take('rated', { state: 'pending', reason: 'an adult mood' }));
    // The page now calls it a picture-check-only hold, then drops the mark after "a clean read".
    push(take('rated', { state: 'pending', classify: true }));
    push(take('rated'));
    assert.equal(held('rated'), 'pending');
  });

  it("page-chosen clean frames don't release a clip", async () => {
    const file = { filename: 'frames_00001_.mp4', subfolder: '', type: 'output' };
    recordAdultHeldClip(null, { file, promptId: 'p-frames' }, 'pending');
    const { POST } = await import('../../app/api/adult-check/route');
    await POST(
      new Request('http://castcut.test/api/adult-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pictureUrl: view(file.filename), frames: [0.1] }),
      })
    );
    push(take('frames', { state: 'passed' }, { promptId: 'p-frames', images: [file] }));
    resetAdultHeldRegisterCache();
    assert.ok(readAdultHeldRegister(null).entries[adultServerClipRecordId(adultFileKey(file)!)]);
  });

  it("page anatomy and bare-skin answers don't release a hold", () => {
    push(take('nude', { state: 'pending', reason: 'an adult mood' }));
    push(take('nude', { state: 'passed', anatomy: true, covered: true, reason: 'anatomy matched' }));
    assert.equal(held('nude'), 'pending');
  });
});

describe('only the server lifts a hold (P3 release step)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  const previousComfy = process.env.COMFYUI_API_URL;
  const shimmed = globalThis.fetch;
  let tempDir = '';
  let files: Map<string, Buffer>;
  let gateAsks = 0;
  let gateReply: () => import('../adult/adult-appearance-gate-server').AdultGateVisionResult;
  let release: typeof import('../adult/adult-release-server');
  let verdicts: typeof import('../adult/server-verdict-server');
  let classifier: typeof import('../adult/nudity-classifier-server');
  const PASS = {
    available: true,
    reply: { answer: 'yes' as const, confidence: 95, people: 1, youngestAge: 30, bare: 'no' as const },
  };

  beforeEach(async () => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-page-pass-release-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
    release = await import('../adult/adult-release-server');
    verdicts = await import('../adult/server-verdict-server');
    classifier = await import('../adult/nudity-classifier-server');
    release.resetAdultReleasesForTests();
    files = new Map();
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === '127.0.0.1:8188' && url.pathname === '/view') {
        const bytes = files.get(url.searchParams.get('filename') ?? '');
        return bytes
          ? new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } })
          : new Response('nope', { status: 404 });
      }
      return shimmed(input as never);
    }) as typeof fetch;
    gateAsks = 0;
    gateReply = () => PASS;
    verdicts.setServerGateAskForTests(async () => {
      gateAsks += 1;
      return gateReply();
    });
    // The picture check reads every picture clean (a still).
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

  const gateCheck = async (body: Record<string, unknown>) => {
    const { POST } = await import('../../app/api/adult-check/route');
    const response = await POST(
      new Request('http://castcut.test/api/adult-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    );
    return (await response.json()) as { reply?: unknown };
  };
  const settle = async () => {
    await release.adultReleasesIdle();
    resetAdultHeldRegisterCache();
  };

  it('1–2. the push only asks: the release step names the record', async () => {
    files.set('ask.png', Buffer.from('ask-bytes'));
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    push(take('ask', { state: 'pending' }));
    const { nextAdultHeldRegisterWithAsks } = await import('./adult-check');
    const { asks } = nextAdultHeldRegisterWithAsks(readAdultHeldRegister(null), [take('ask')]);
    assert.deepEqual(asks.map(each => each.id), ['ask']);
  });

  it('9. a server pass releases: the gate on the entry’s own file, then a passed push', async () => {
    files.set('t9.png', Buffer.from('t9-bytes'));
    push(take('t9', { state: 'pending' }));
    await gateCheck({ pictureUrl: view('t9.png'), clothed: true });
    assert.equal(gateAsks, 1);
    push(take('t9', { state: 'passed' }));
    await settle();
    assert.equal(held('t9'), null, 'lifted by the server');
    assert.equal(gateAsks, 1, 'no second vision call: the page’s gate call was by reference');
    // Its own check (no owner on record) had no model to ask: the way out takes the server's pass.
    await (await import('../adult/untraced-file-check-server')).untracedChecksIdle();
    const { refuseUntracedWaitingShots } = await import('../adult/untraced-egress-server');
    assert.equal(await refuseUntracedWaitingShots([{ url: view('t9.png') }], { userId: null }, 'film'), null);
    assert.equal(gateAsks, 1);
    const film = refuseAdultHeldShots(adultHeldIndexForUser(null), [{ url: view('t9.png'), entryId: 't9' }]);
    assert.equal(film, null, 'the film goes');
  });

  it('7. spoofed bytes: the server reads the entry’s own file and its verdict decides', async () => {
    files.set('t7.png', Buffer.from('t7-real'));
    push(take('t7', { state: 'pending' }));
    // A pass on bytes the page sent: nothing kept.
    await gateCheck({ image: Buffer.from('another picture').toString('base64') });
    // A pass on another file: kept for that file only.
    files.set('other.png', Buffer.from('other-bytes'));
    await gateCheck({ pictureUrl: view('other.png') });
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    push(take('t7', { state: 'passed' }));
    await settle();
    assert.equal(held('t7'), 'pending');
  });

  it('8. a page-named ComfyUI address: no verdict is kept for the file', async () => {
    files.set('t8.png', Buffer.from('t8-bytes'));
    await gateCheck({
      pictureUrl: `${view('t8.png')}&comfyUrl=${encodeURIComponent('http://127.0.0.2:8188')}`,
    });
    const key = verdicts.gateFileKey({ filename: 't8.png', subfolder: '', type: 'output' });
    const { createHash } = await import('node:crypto');
    const sha = createHash('sha256').update('t8-bytes').digest('hex');
    assert.equal(verdicts.readGateVerdict(key, sha), null);
  });

  it('10. a clean read and nobody in it release a picture-strength hold, not a gate one', async () => {
    const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
    const plainGraph = { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a lighthouse at dawn' } } };
    recordSubmittedGraph({ promptId: 'p-pic', graph: plainGraph });
    files.set('pic.png', Buffer.from('pic-bytes'));
    files.set('gate.png', Buffer.from('gate-bytes'));
    // The server knows this job wasn't adult-rated (its own graph): picture strength.
    push(take('pic', { state: 'pending', classify: true }, { promptId: 'p-pic' }));
    push(take('gate', { state: 'pending', reason: 'an adult mood' }));
    resetAdultHeldRegisterCache();
    assert.equal(readAdultHeldRegister(null).entries.pic?.n, 'p');
    assert.equal(readAdultHeldRegister(null).entries.gate?.n, undefined);
    const { POST } = await import('../../app/api/adult-classify/route');
    for (const name of ['pic.png', 'gate.png']) {
      await POST(
        new Request('http://castcut.test/api/adult-classify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ urls: [view(name)] }),
        })
      );
    }
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    push(take('pic'), take('gate'));
    await settle();
    assert.equal(held('pic'), 'pending', 'a clean read alone is not enough for a still');
    assert.equal(held('gate'), 'pending', 'gate strength: nor for this one');
    // Nobody in it: enough for the one that needs no full check.
    const { createHash } = await import('node:crypto');
    const { NOBODY_WHY, writeGateVerdict } = await import('../adult/server-verdict-server');
    for (const name of ['pic', 'gate'])
      writeGateVerdict(
        verdicts.gateFileKey({ filename: `${name}.png`, subfolder: '', type: 'output' })!,
        createHash('sha256').update(`${name}-bytes`).digest('hex'),
        'clear',
        ['bare'],
        NOBODY_WHY
      );
    push(take('pic'), take('gate'));
    await settle();
    assert.equal(held('pic'), null, 'picture strength: lifted');
    assert.equal(held('gate'), 'pending', 'gate strength: not on that');
  });

  it('11. a withheld server verdict raises the record to withheld', async () => {
    files.set('t11.png', Buffer.from('t11-bytes'));
    push(take('t11', { state: 'pending' }));
    gateReply = () => ({
      available: true,
      reply: { answer: 'no', confidence: 90, people: 1, youngestAge: 15 },
    });
    push(take('t11', { state: 'passed' }));
    await settle();
    assert.equal(held('t11'), 'withheld');
  });

  it('12. the check unavailable (no vision model): stays held, with its reason, never released', async () => {
    files.set('t12.png', Buffer.from('t12-bytes'));
    push(take('t12', { state: 'pending' }));
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    push(take('t12', { state: 'passed' }));
    await settle();
    assert.equal(held('t12'), 'pending');
    const { createHash } = await import('node:crypto');
    const sha = createHash('sha256').update('t12-bytes').digest('hex');
    const verdict = verdicts.readGateVerdict(
      verdicts.gateFileKey({ filename: 't12.png', subfolder: '', type: 'output' }),
      sha
    );
    assert.equal(verdict?.state, 'pending');
    assert.match(verdict?.why ?? '', /no vision model found/);
  });

  // No further push in these three: the page pushes only when its Gallery changes, so a hold
  // must not wait for one. Each goes by its second way out at the latest (the first may wait).
  const exitTwice = async (url: string, entryId: string) => {
    const { adultHeldIndexFor } = await import('./adult-held-server');
    resetAdultHeldRegisterCache();
    const first = refuseAdultHeldShots(adultHeldIndexFor(null), [{ url, entryId }]);
    if (!first) return null;
    assert.equal(first.status, 409, 'the first try waits');
    await settle();
    return refuseAdultHeldShots(adultHeldIndexFor(null), [{ url, entryId }]);
  };

  it('12b. the check comes back: a way out ten minutes later asks again, then it goes', async () => {
    files.set('t12b.png', Buffer.from('t12b-bytes'));
    push(take('t12b', { state: 'pending' }));
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    push(take('t12b', { state: 'passed' }));
    await settle();
    assert.equal(held('t12b'), 'pending');
    gateReply = () => PASS;
    release.resetAdultReleasesForTests(); // as after a restart: nothing queued
    assert.notEqual(await exitTwice(view('t12b.png'), 't12b'), null, 'asked a moment ago');
    const { getStudioDb } = await import('../sqlite/studio-db');
    getStudioDb().prepare('UPDATE comfy_file_checks SET at = at - 601000').run();
    release.resetAdultReleasesForTests();
    assert.equal(await exitTwice(view('t12b.png'), 't12b'), null, 'the next try goes');
    assert.equal(held('t12b'), null);
  });

  it('a take made from a held still goes once the server lets the still go, with no further push', async () => {
    files.set('src.png', Buffer.from('src-bytes'));
    files.set('kid.png', Buffer.from('kid-bytes'));
    push(
      take('src', { state: 'pending' }),
      take('kid', { state: 'pending', inherited: true }, { parentGalleryEntryId: 'src' })
    );
    assert.equal(held('kid'), 'pending');
    // The page's check passes the still; it pushes both once (the take now inherits the pass).
    push(
      take('src', { state: 'passed' }),
      take('kid', { state: 'passed', inherited: true }, { parentGalleryEntryId: 'src' })
    );
    await settle();
    assert.equal(held('src'), null, 'the server let the still go');
    assert.equal(await exitTwice(view('kid.png'), 'kid'), null, 'the take goes, after its own check');
    assert.equal(held('kid'), null);
  });

  it('a film goes once the server lets its held shot go, with no further push', async () => {
    files.set('shot.png', Buffer.from('shot-bytes'));
    files.set('cut.png', Buffer.from('cut-bytes'));
    const cut = (state?: 'passed') =>
      take('cut', state ? { state } : undefined, {
        derivedKind: 'film',
        tool: 'cut',
        cutRecipe: { shots: [{ url: view('shot.png'), entryId: 'shot' }] },
      } as Partial<ComfyGalleryEntry>);
    push(take('shot', { state: 'pending' }), cut());
    assert.equal(held('cut'), 'pending');
    push(take('shot', { state: 'passed' }), cut('passed'));
    await settle();
    assert.equal(held('shot'), null, 'the server let the shot go');
    assert.equal(await exitTwice(view('cut.png'), 'cut'), null, 'the film goes, after its own check');
    assert.equal(held('cut'), null);
  });

  it('a bare-skin "yes" keeps it held and puts it on the administrator’s review list', async () => {
    files.set('bare.png', Buffer.from('bare-bytes'));
    push(take('bare', { state: 'pending' }));
    gateReply = () => ({ ...PASS, reply: { ...PASS.reply, bare: 'yes' as const } });
    push(take('bare', { state: 'passed' }));
    await settle();
    assert.equal(held('bare'), 'pending', 'still held');
    const { readServerNotices } = await import('../sqlite/server-notices');
    const { ADULT_BARE_REVIEW_KEY } = release;
    const listed = readServerNotices({ owner: null }).notices.filter(notice =>
      notice.key.startsWith(ADULT_BARE_REVIEW_KEY)
    );
    assert.deepEqual(
      listed.map(notice => notice.key),
      [`${ADULT_BARE_REVIEW_KEY}:bare`],
      'one entry on the review list, by id'
    );
    assert.match(listed[0]!.body ?? '', /take id: bare/);
    // It promises nothing the app can't do: no review in the Gallery, no release yet.
    assert.match(listed[0]!.body ?? '', /It stays held and can't leave the app; it can still be used inside it\./);
    assert.doesNotMatch(listed[0]!.body ?? '', /Review it in the Gallery/);
  });

  it('13. way back: a record without `n` reads as gate strength; `gate:` rows never match bare keys', async () => {
    const { normalizeAdultHeldRegister } = await import('./adult-check');
    const register = normalizeAdultHeldRegister({ v: 1, entries: { a: { k: [], s: 'pending', t: 1 } } });
    assert.equal(register.entries.a?.n, undefined);
    files.set('t13.png', Buffer.from('t13-bytes'));
    await gateCheck({ pictureUrl: view('t13.png') });
    const { readComfyFileCheck } = await import('../sqlite/comfy-file-owners');
    const { createHash } = await import('node:crypto');
    const sha = createHash('sha256').update('t13-bytes').digest('hex');
    const file = { filename: 't13.png', subfolder: '', type: 'output' };
    // The bare key (what older versions and the picture check read) never carries the gate's row.
    const bare = readComfyFileCheck(adultFileKey(file)!, sha);
    assert.ok(!bare || !/^asked=/.test(bare.reason ?? ''), 'the bare key sees no gate verdict');
    assert.equal(verdicts.readGateVerdict(verdicts.gateFileKey(file), sha)?.state, 'clear');
  });

  it('6. an old page pass: the exit queues the server check, and the next try goes', async () => {
    files.set('old.png', Buffer.from('old-bytes'));
    upsertGalleryEntries('', [take('old', { state: 'passed', reason: 'page gate' })]);
    resetAdultHeldRegisterCache();
    const { adultHeldIndexFor } = await import('./adult-held-server');
    const first = refuseAdultHeldShots(adultHeldIndexFor(null), [{ url: view('old.png'), entryId: 'old' }]);
    assert.equal(first?.status, 409);
    assert.ok(((await first!.json()) as { untracedWaiting?: number }).untracedWaiting);
    await settle();
    assert.equal(gateAsks, 1, 'one vision call, on use');
    const again = refuseAdultHeldShots(adultHeldIndexFor(null), [{ url: view('old.png'), entryId: 'old' }]);
    assert.equal(again, null);
    assert.ok(verdicts.entryConfirmed('', 'old'), 'marker row written');
  });

  it('an old page pass waiting once is said as the server’s picture check, at a film and a ZIP', async () => {
    files.set('olds.png', Buffer.from('olds-bytes'));
    upsertGalleryEntries('', [take('olds', { state: 'passed', reason: 'page gate' })]);
    resetAdultHeldRegisterCache();
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    const { adultHeldIndexFor } = await import('./adult-held-server');
    const film = refuseAdultHeldShots(adultHeldIndexFor(null), [{ url: view('olds.png'), entryId: 'olds' }]);
    const zip = await refuseHeldZipDownload(null, { entries: [{ entryId: 'olds', urls: [view('olds.png')] }] });
    for (const refused of [film, zip]) {
      assert.equal(refused?.status, 409);
      const message = String(((await refused!.json()) as { error?: string }).error);
      assert.match(message, /1 picture is waiting for the server’s picture check/);
      assert.doesNotMatch(message, /couldn’t tell where/);
    }
  });

  it('the background picture check never lifts a gate-strength hold (an old page pass)', async () => {
    files.set('bgold.png', Buffer.from('bgold-bytes'));
    upsertGalleryEntries('', [take('bgold', { state: 'passed', reason: 'page gate' })]);
    resetAdultHeldRegisterCache();
    const pass = await import('../adult/background-picture-check-server');
    pass.resetPictureCheckPassForTests();
    const deps = await pass.serverPictureCheckPassDeps(await pass.listPictureCheckWaiting());
    assert.equal(await pass.runPictureCheckPass(deps), 'done');
    assert.equal(pass.backgroundPictureCheckStatus().checked, 1, 'its picture was read');
    assert.equal(gateAsks, 0, 'no vision call in the background');
    const { createHash } = await import('node:crypto');
    const sha = createHash('sha256').update('bgold-bytes').digest('hex');
    const { readComfyFileCheck } = await import('../sqlite/comfy-file-owners');
    const file = { filename: 'bgold.png', subfolder: '', type: 'output' };
    assert.equal(readComfyFileCheck(adultFileKey(file)!, sha)?.state, 'clear', 'a picture verdict row');
    assert.equal(verdicts.entryConfirmed('', 'bgold'), false, 'not confirmed: only its way out asks the gate');
    assert.equal(held('bgold'), 'pending', 'the gate-strength hold stays');
  });

  it('6b. an old page pass at the ZIP: waits once, then goes; the owner still sees it meanwhile', async () => {
    files.set('oldz.png', Buffer.from('oldz-bytes'));
    upsertGalleryEntries('', [take('oldz', { state: 'passed', reason: 'page gate' })]);
    resetAdultHeldRegisterCache();
    // Shown in the app to its owner while it waits (pending: served to its owner only).
    const { adultFileVerdict } = await import('./adult-seal-server');
    assert.equal(adultFileVerdict(null, { entryId: 'oldz', ownedBy: null }).verdict, 'serve');
    const refs = { entries: [{ entryId: 'oldz', urls: [view('oldz.png')] }] };
    assert.equal((await refuseHeldZipDownload(null, refs))?.status, 409, 'the first ZIP waits');
    await settle();
    assert.equal(await refuseHeldZipDownload(null, refs), null, 'the next ZIP goes');
  });

  it('a by-reference pass that only asked the age question does not release an unknown-rated hold', async () => {
    files.set('age.png', Buffer.from('age-bytes'));
    push(take('age', { state: 'pending' }));
    // The page asks the gate by reference, without `clothed`: an age-only clear is kept.
    await gateCheck({ pictureUrl: view('age.png') });
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    push(take('age', { state: 'passed' }));
    await settle();
    assert.equal(held('age'), 'pending', 'the bare-skin question was never answered');
  });

  it('an old page pass with an age-only by-reference gate pass still waits at the film', async () => {
    files.set('age2.png', Buffer.from('age2-bytes'));
    upsertGalleryEntries('', [take('age2', { state: 'passed', reason: 'page gate' })]);
    await gateCheck({ pictureUrl: view('age2.png') });
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    resetAdultHeldRegisterCache();
    const { adultHeldIndexFor } = await import('./adult-held-server');
    const shots = [{ url: view('age2.png'), entryId: 'age2' }];
    assert.equal(refuseAdultHeldShots(adultHeldIndexFor(null), shots)?.status, 409);
    await settle();
    assert.equal(refuseAdultHeldShots(adultHeldIndexFor(null), shots)?.status, 409, 'still waits');
  });

  it('a withheld server verdict sticks: asking again with a pass does not lift it', async () => {
    files.set('stick.png', Buffer.from('stick-bytes'));
    push(take('stick', { state: 'pending' }));
    gateReply = () => ({
      available: true,
      reply: { answer: 'no', confidence: 90, people: 1, youngestAge: 15 },
    });
    await gateCheck({ pictureUrl: view('stick.png'), clothed: true });
    gateReply = () => PASS;
    await gateCheck({ pictureUrl: view('stick.png'), clothed: true });
    push(take('stick', { state: 'passed' }));
    await settle();
    assert.equal(held('stick'), 'withheld');
  });

  it('a clip pushed passed is lifted only on frames the server picked itself', async () => {
    const file = { filename: 'srv-clip_00001_.mp4', subfolder: '', type: 'output' };
    files.set(file.filename, Buffer.from('clip-bytes'));
    recordAdultHeldClip(null, { file, promptId: 'p-srv' }, 'pending');
    // Frames the page chose read clean; the server reads the clip as a still here (no decoder),
    // and its own gate is unavailable: the hold stays.
    gateReply = () => ({ available: false, why: 'no vision model found', reply: null });
    await gateCheck({ pictureUrl: view(file.filename), frames: [0.5] });
    push(take('srv', { state: 'passed' }, { promptId: 'p-srv', images: [file] }));
    await settle();
    assert.ok(readAdultHeldRegister(null).entries[adultServerClipRecordId(adultFileKey(file)!)]);
  });
});
