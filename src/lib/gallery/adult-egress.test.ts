/**
 * The user, 2026-12-06: a withheld take can't leave the app — not in a Cast file, a Story export,
 * a Cut or film, a package, a review share, an editor export, a ZIP, a backup or an upload to a
 * cloud engine — and the mark and the withheld state are inherited by everything made from a take.
 * One test per route or path; the server's list (sqlite/adult-held.ts) is filled the way a gallery
 * push fills it.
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
  adultCheckForCompilation,
  adultCheckForNewEntry,
  adultEntryMayLeave,
  adultHeldBlockedMessage,
  adultHeldIndex,
  adultHeldIndexFromEntries,
  adultHeldLeftOutMessage,
  adultHeldShots,
  adultMediaKeys,
  adultParentLookup,
  adultSourceEntryForUrl,
  emptyAdultHeldRegister,
  galleryEntriesForSync,
  nextAdultHeldRegister,
  propagateAdultCheck,
  type GalleryAdultCheckState,
} from './adult-check';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { serverConfirmed, withServerPass } from '../adult/server-release-test-helper';
import {
  adultHeldIndexForUser,
  adultPendingCountForUser,
  recordAdultHeldDerived,
  resetAdultHeldRegisterCache,
} from '../sqlite/adult-held';
import { adultBackupGallery } from './adult-held-server';
import { selectLoraDatasetEntries } from './lora-dataset-export';
import { castBundleEntries } from '../cast/bundle-client';
import { moodBoardCandidates } from '../character/mood-board';

function entry(
  id: string,
  state?: GalleryAdultCheckState,
  extra?: Partial<ComfyGalleryEntry>
): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `Explicit photo ${id}`,
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    characterId: 'cast-1',
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    favorite: true,
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

const view = (id: string, ext = 'png') =>
  `/api/comfyui/view?filename=${id}.${ext}&subfolder=&type=output`;

const passed = entry('ok', 'passed');
const plain = entry('plain');
const unchecked = entry('free', 'unchecked');
const pending = entry('wait', 'pending');
const withheld = entry('gone', 'withheld');
/** A clip made before inheritance, from the withheld still: no mark of its own. */
const legacyClip = entry('clip-of-gone', undefined, {
  parentGalleryEntryId: 'gone',
  derivedKind: 'i2v',
  images: [{ filename: 'clip-of-gone.mp4', subfolder: '', type: 'output' }],
});
const GALLERY = [passed, plain, unchecked, pending, withheld, legacyClip];

describe('may it leave? (adultEntryMayLeave)', () => {
  const parentOf = adultParentLookup(GALLERY);
  it('its own mark: pending, withheld and a stored unchecked stay in; passed and none leave', () => {
    assert.deepEqual(
      GALLERY.slice(0, 5).map(e => adultEntryMayLeave(e)),
      [true, true, false, false, false]
    );
  });
  it('a mark up the chain holds it too (a legacy clip of a withheld still)', () => {
    assert.equal(adultEntryMayLeave(legacyClip), true, 'without a lookup only its own mark counts');
    assert.equal(adultEntryMayLeave(legacyClip, parentOf), false);
    const grandchild = entry('gc', undefined, { parentGalleryEntryId: 'clip-of-gone' });
    assert.equal(adultEntryMayLeave(grandchild, adultParentLookup([...GALLERY, grandchild])), false);
  });
  it("a film whose cut holds a withheld shot is held; a loop of parents doesn't hang", () => {
    const film = entry('film', undefined, {
      derivedKind: 'film',
      cutRecipe: { version: 1, shots: [{ url: view('ok'), title: 'A', kind: 'still', entryId: 'ok' }, { url: view('gone'), title: 'B', kind: 'still', entryId: 'gone' }] },
    });
    assert.equal(adultEntryMayLeave(film, parentOf), false);
    const a = entry('a', undefined, { parentGalleryEntryId: 'b' });
    const b = entry('b', undefined, { parentGalleryEntryId: 'a' });
    assert.equal(adultEntryMayLeave(a, adultParentLookup([a, b])), true);
  });
});

describe('inheritance: everything made from a take carries its mark', () => {
  const kinds = [
    'i2v', 'extend', 'upscale', 'refine', 'soft-pass', 'fix-area', 'variation', 't2v', 'voice',
    'restyle', 'finish', 'realism', 'remove', 'background', 'motion', 'moves', 'dance', 'lip-sync',
    'relight', 'sketch', 'face-detail', 'moire-clean', 'controlnet',
  ] as const;
  for (const kind of kinds) {
    it(`${kind}: withheld → withheld, pending → pending, unchecked → unchecked, passed → passed`, () => {
      const made = (parent: ComfyGalleryEntry) =>
        adultCheckForNewEntry({ parentGalleryEntryId: parent.id, derivedKind: kind }, GALLERY, 5);
      assert.equal(made(withheld)?.state, 'withheld');
      assert.equal(made(pending)?.state, 'pending');
      assert.equal(made(unchecked)?.state, 'unchecked');
      assert.equal(made(passed)?.state, 'passed');
      assert.equal(made(plain), undefined, 'no mark on the source, none on what is made');
      assert.equal(made(withheld)?.inherited, true);
    });
  }
  it("a copy of a copy follows the original's mark (from a legacy clip of a withheld still)", () => {
    const made = adultCheckForNewEntry({ parentGalleryEntryId: 'clip-of-gone', derivedKind: 'finish' }, GALLERY);
    assert.equal(made?.state, 'withheld');
  });
  it('its own check is combined: the strictest of the two', () => {
    const own = { state: 'pending' as const, at: 1 };
    assert.equal(adultCheckForNewEntry({ adultCheck: own, parentGalleryEntryId: 'ok' }, GALLERY)?.state, 'pending');
    const fix = { state: 'passed' as const, at: 1, reason: 'fix candidate' };
    assert.equal(adultCheckForNewEntry({ adultCheck: fix, parentGalleryEntryId: 'gone' }, GALLERY)?.state, 'withheld');
    assert.equal(adultCheckForNewEntry({ adultCheck: fix, parentGalleryEntryId: 'ok' }, GALLERY), fix);
  });
  it('a film or master cut takes the strictest of its shots', () => {
    assert.equal(adultCheckForCompilation([passed, pending, withheld])?.state, 'withheld');
    assert.equal(adultCheckForCompilation([passed, plain])?.state, 'passed');
    assert.equal(adultCheckForCompilation([plain]), undefined);
    const filmMark = adultCheckForNewEntry(
      { cutRecipe: { shots: [{ entryId: 'ok' }, { entryId: 'wait' }] } },
      GALLERY
    );
    assert.equal(filmMark?.state, 'pending');
  });
  it("a take's later mark reaches what was made from it (propagateAdultCheck)", () => {
    const still = entry('s', 'pending');
    const clip = entry('c', undefined, {
      parentGalleryEntryId: 's',
      adultCheck: { state: 'pending', inherited: true, at: 1 },
    });
    const ownCheck = entry('v', 'pending', { parentGalleryEntryId: 's' });
    const extend = entry('x', undefined, {
      parentGalleryEntryId: 'c',
      adultCheck: { state: 'pending', inherited: true, at: 1 },
    });
    const withheldNow = propagateAdultCheck(
      [{ ...still, adultCheck: { state: 'withheld' as const, at: 2 } }, clip, ownCheck, extend],
      ['s']
    );
    assert.deepEqual(withheldNow.map(e => e.adultCheck?.state), ['withheld', 'withheld', 'withheld', 'withheld']);
    const passedNow = propagateAdultCheck(
      [{ ...still, adultCheck: { state: 'passed' as const, at: 2 } }, clip, ownCheck, extend],
      ['s']
    );
    assert.deepEqual(passedNow.map(e => e.adultCheck?.state), ['passed', 'passed', 'pending', 'passed']);
    const same = [passed, plain];
    assert.equal(propagateAdultCheck(same, ['ok']), same);
  });
  it('a kept clip finds its source by address when it has no id (gallery-keep.ts)', () => {
    assert.equal(adultSourceEntryForUrl(GALLERY, view('gone'))?.id, 'gone');
    assert.equal(adultSourceEntryForUrl(GALLERY, '/api/gallery/media/wait?variant=original')?.id, 'wait');
    assert.equal(adultSourceEntryForUrl(GALLERY, view('nobody')), undefined);
  });
});

describe('sync: a held entry is a stub with file fingerprints, never names', () => {
  it('carries adultMediaKeys, not its prompt, file name or URL', () => {
    const [stub] = galleryEntriesForSync([withheld]);
    assert.deepEqual(stub!.adultMediaKeys, adultMediaKeys(withheld));
    assert.match(stub!.adultMediaKeys![0]!, /^f:[0-9a-f]{16}$/);
    assert.doesNotMatch(JSON.stringify(stub), /gone\.png|Explicit/);
  });
});

describe('page-side exports', () => {
  it('Cast bundle: no held entry, nor a clip made from one', () => {
    assert.deepEqual(castBundleEntries(GALLERY, 'cast-1', true).map(e => e.id), ['ok', 'plain']);
  });
  it('Cast mood board picker: never offers a held still', () => {
    assert.deepEqual(moodBoardCandidates(GALLERY, 'cast-1').map(e => e.id), ['ok', 'plain']);
  });
  it('LoRA dataset ZIP: a clip of a withheld still is left out even when picked', () => {
    assert.deepEqual(
      selectLoraDatasetEntries(GALLERY, { selectedIds: ['ok', 'clip-of-gone', 'free'] }).map(e => e.id),
      ['ok']
    );
  });
  it('Cut package: refused, saying how many, before anything is fetched', async () => {
    const { buildCutPackage } = await import('../film/cut-package-client');
    let fetched = 0;
    await assert.rejects(
      buildCutPackage({
        cut: {
          sources: undefined,
          extras: { shots: [{ url: view('gone'), title: 'Kiss', kind: 'still' }] },
        } as never,
        name: 'Short',
        full: true,
        fetcher: (async () => {
          fetched += 1;
          return new Response('x');
        }) as typeof fetch,
        heldIndex: adultHeldIndexFromEntries(GALLERY),
      }),
      /package can't leave the app: 1 shot/
    );
    assert.equal(fetched, 0);
  });
  it('films (page and browser recorder): the held shots are named', () => {
    const held = adultHeldShots(
      [
        { url: view('ok'), title: 'Hello' },
        { url: view('clip-of-gone', 'mp4'), title: 'Kiss' },
        { url: view('ok'), pipUrl: '/api/gallery/media/wait' },
      ],
      adultHeldIndexFromEntries(GALLERY)
    );
    assert.deepEqual(held.map(h => h.position), [1, 2]);
    assert.match(adultHeldBlockedMessage(['Kiss', 'Shot 3']), /2 shots \(Kiss, Shot 3\)/);
    assert.equal(adultHeldLeftOutMessage(2), "2 withheld pictures left out — the adult check hasn't passed them.");
  });
});

describe('the server', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-egress-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    // The page's push: held entries as stubs, the rest whole.
    upsertGalleryEntries('', galleryEntriesForSync(GALLERY));
    // P3: the passes in this Gallery were confirmed by the server's own check.
    serverConfirmed('', 'ok');
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const post = (url: string, body: unknown) =>
    new Request(`http://castcut.test${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const film = (url: string, title = 'Kiss') => ({ url, title, kind: 'still' as const });

  describe('its list of what may not leave', () => {
    it('holds pending, withheld, unchecked and made-from-held; a pass takes it off', () => {
      const index = adultHeldIndexForUser(null);
      for (const id of ['wait', 'gone', 'free', 'clip-of-gone']) {
        assert.equal(index.held({ entryId: id }), true, id);
      }
      assert.equal(index.held({ url: view('gone') }), true, 'by its file, from the stub fingerprint');
      assert.equal(index.held({ url: view('clip-of-gone', 'mp4') }), true);
      assert.equal(index.held({ entryId: 'ok' }), false);
      assert.equal(index.held({ url: view('ok') }), false);
      // P3: the pass asks the server, whose own check passes it (stood in).
      withServerPass(() => upsertGalleryEntries('', [{ ...pending, adultCheck: { state: 'passed', at: 3 } }]));
      assert.equal(adultHeldIndexForUser(null).held({ entryId: 'wait' }), false);
      assert.equal(adultHeldIndexForUser('user-1').held({ entryId: 'gone' }), true, 'shared list');
    });
    it('Heal & ready counts the takes waiting for the adult check: pending, not withheld', () => {
      const register = nextAdultHeldRegister(emptyAdultHeldRegister(), GALLERY, 9);
      const waiting = Object.values(register.entries).filter(record => record.s === 'pending').length;
      assert.ok(waiting > 0);
      assert.equal(adultPendingCountForUser(null), waiting);
      assert.equal(adultPendingCountForUser('user-1'), waiting, 'the shared list counts too');
      // P3: the pass asks the server, whose own check passes it (stood in).
      withServerPass(() => upsertGalleryEntries('', [{ ...pending, adultCheck: { state: 'passed', at: 3 } }]));
      assert.equal(adultPendingCountForUser(null), waiting - 1);
    });
    it('a master cut of a held master is held as it is, until the master passes', () => {
      const cut = { filename: 'master-cut_00001_.png', subfolder: '', type: 'output' };
      assert.equal(recordAdultHeldDerived(null, { url: view('wait') }, [cut]), 'pending');
      assert.equal(adultHeldIndexForUser(null).held({ url: `/api/comfyui/view?filename=${cut.filename}&type=output` }), true);
      assert.equal(recordAdultHeldDerived(null, { url: view('ok') }, [{ ...cut, filename: 'b.png' }]), null);
      // P3: the pass asks the server, whose own check passes it (stood in).
      withServerPass(() => upsertGalleryEntries('', [{ ...pending, adultCheck: { state: 'passed', at: 3 } }]));
      assert.equal(adultHeldIndexForUser(null).held({ url: `/api/comfyui/view?filename=${cut.filename}&type=output` }), false);
    });
    it('the register logic is the same on the page (pure)', () => {
      const register = nextAdultHeldRegister(emptyAdultHeldRegister(), GALLERY, 9);
      assert.deepEqual(Object.keys(register.entries).sort(), ['clip-of-gone', 'free', 'gone', 'wait']);
      assert.equal(adultHeldIndex(register).state({ entryId: 'clip-of-gone' }), 'withheld');
    });
  });

  it('POST /api/film/assemble: refused, naming the shot', async () => {
    const { POST } = await import('../../app/api/film/assemble/route');
    const response = await POST(post('/api/film/assemble', { shots: [film(view('ok'), 'Hello'), film(view('gone'))] }));
    assert.equal(response.status, 409);
    const body = (await response.json()) as { error: string; adultHeld: number[] };
    assert.match(body.error, /1 shot \(Kiss\)/);
    assert.deepEqual(body.adultHeld, [1]);
  });

  it('POST /api/cut/renders: refused before it is lined up', async () => {
    const { POST } = await import('../../app/api/cut/renders/route');
    const response = await POST(post('/api/cut/renders', { request: { shots: [film('/api/gallery/media/clip-of-gone?variant=original')] } }));
    assert.equal(response.status, 409);
  });

  it('a queued render whose shot was withheld since: the encode refuses as it starts', async () => {
    const { startFilmAssembleJob } = await import('../video/assemble-jobs');
    await assert.rejects(startFilmAssembleJob({ shots: [film(view('wait'), 'Bed')] } as never), /1 shot \(Bed\)/);
  });

  it('POST /api/film/export (editor package from a kept recipe): refused', async () => {
    const { POST } = await import('../../app/api/film/export/route');
    const response = await POST(
      post('/api/film/export', { recipe: { version: 1, shots: [film(view('free'))] }, name: 'F' })
    );
    assert.equal(response.status, 409);
    assert.match(((await response.json()) as { error: string }).error, /editor package/);
  });

  it('POST /api/cut/export-project (FCPXML / EDL project): refused', async () => {
    const { POST } = await import('../../app/api/cut/export-project/route');
    const response = await POST(post('/api/cut/export-project', { shots: [film(view('gone'))] }));
    assert.equal(response.status, 409);
  });

  it('review links: not made for a held film; an existing link stops playing it', async () => {
    const { POST } = await import('../../app/api/film/review/route');
    const made = await POST(post('/api/film/review', { entryId: 'gone' }));
    assert.equal(made.status, 409);
    // A film kept on the server whose cut holds a withheld shot.
    upsertGalleryEntries('', [
      entry('film-1', undefined, {
        derivedKind: 'film',
        cutRecipe: { version: 1, shots: [film(view('ok'), 'Hi'), film(view('gone'))] },
      }),
    ]);
    assert.equal((await POST(post('/api/film/review', { entryId: 'film-1' }))).status, 409);
    const { createFilmReview } = await import('../film/review-store');
    const review = createFilmReview({ entryId: 'film-1', ownerId: null, title: 'F' });
    const context = { params: Promise.resolve({ token: review.token }) };
    const page = await import('../../app/api/review/[token]/route');
    assert.equal((await page.GET(new Request('http://castcut.test/x'), context)).status, 410);
    const video = await import('../../app/api/review/[token]/video/route');
    assert.equal((await video.GET(new Request('http://castcut.test/x'), context)).status, 410);
  });

  it('GET /api/gallery/media/[id]: the kept copy of a withheld take (or one made from it) is not served; a held one only to its owner', async () => {
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    for (const id of ['gone', 'wait', 'free', 'clip-of-gone']) {
      const response = await GET(new Request(`http://castcut.test/api/gallery/media/${id}`), {
        params: Promise.resolve({ id }),
      });
      assert.equal(response.status, 404, id);
    }
  });

  it('POST /api/gallery/archive (ZIP, Archive & purge): held entries left out, not purged, said', async () => {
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
    const response = await POST(post('/api/gallery/archive', { entries: descriptors }));
    const body = (await response.json()) as { total: number; adultHeldLeftOut: number; message: string };
    assert.equal(body.total, 2);
    assert.equal(body.adultHeldLeftOut, 4);
    assert.match(body.message, /4 withheld pictures left out/);
    const { findResumableGalleryArchiveJob } = await import('./archive-job');
    const job = findResumableGalleryArchiveJob('_global');
    if (job) assert.deepEqual([...(job.purgeEntryIds ?? [])].sort(), ['ok', 'plain']);
    const allHeld = await POST(post('/api/gallery/archive', { entries: descriptors.slice(2, 5) }));
    assert.equal(allHeld.status, 409);
  });

  it('POST /api/storage/media-backup (Pictures backup, Cast bundle): held files left out, said', async () => {
    const { POST } = await import('../../app/api/storage/media-backup/route');
    const response = await POST(
      post('/api/storage/media-backup', {
        comfyFiles: [
          { filename: 'ok.png', subfolder: '', type: 'output' },
          { filename: 'gone.png', subfolder: '', type: 'output' },
        ],
        galleryEntryIds: ['ok', 'clip-of-gone'],
      })
    );
    const body = (await response.json()) as { comfyFiles: number; adultHeldLeftOut: number };
    assert.deepEqual([body.comfyFiles, body.adultHeldLeftOut], [1, 2]);
  });

  it('the Pictures backup archive itself skips held kept copies and files', async () => {
    const { mediaBackupTar } = await import('../storage/media-backup-server');
    for (const id of ['kept-ok', 'gone']) {
      const dir = path.join(tempDir, 'gallery-media', '_global', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'original'), id);
    }
    // The one that may go has passed its own checks.
    const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
    const { gateKeyOf, writeGateVerdict } = await import('../adult/server-verdict-server');
    const { keptFileRef } = await import('../adult/kept-media-address');
    const { adultFileKey } = await import('./adult-check');
    const { sha256Hex } = await import('./adult-seal-server');
    const file = adultFileKey(keptFileRef('', 'kept-ok', 0, ''))!;
    const sha256 = sha256Hex(Buffer.from('kept-ok'));
    writeComfyFileCheck(file, sha256, 'clear', 'passed');
    writeGateVerdict(gateKeyOf(file), sha256, 'clear', ['age', 'bare'], 'passed');
    const chunks: Uint8Array[] = [];
    for await (const chunk of mediaBackupTar({
      owner: '_global',
      reader: { kind: 'local' },
      comfyUrl: 'http://127.0.0.1:1',
      comfyFiles: [{ filename: 'gone.png', subfolder: '', type: 'output' }],
      fetchImpl: async () => new Response('never', { status: 200 }),
    })) {
      chunks.push(chunk);
    }
    const tar = Buffer.concat(chunks).toString('latin1');
    assert.match(tar, /gallery-media\/kept-ok\/original/);
    assert.doesNotMatch(tar, /gallery-media\/gone|comfy\/output\/gone/);
    assert.match(tar, /"adultHeldLeftOut": 2/);
  });

  it('backup JSON (/api/storage/export, the scheduled export): held entries left out', () => {
    const kept = adultBackupGallery(GALLERY, adultHeldIndexForUser(null)) as ComfyGalleryEntry[];
    assert.deepEqual(kept.map(e => e.id), ['ok', 'plain']);
    assert.equal(adultBackupGallery(null, adultHeldIndexForUser(null)), null);
  });

  it('cloud engine uploads (Fal, Replicate, Luma, Runway, Grok / Gemini / OpenAI): refused', async () => {
    const { refuseAdultHeldCloudUpload } = await import('./adult-held-server');
    const request = new Request('http://castcut.test/api/fal/upload', { method: 'POST' });
    assert.equal((await refuseAdultHeldCloudUpload(request, { sourceUrl: view('gone') }))?.status, 409);
    assert.equal((await refuseAdultHeldCloudUpload(request, { originalRef: { filename: 'wait.png', type: 'output' } }))?.status, 409);
    assert.equal(await refuseAdultHeldCloudUpload(request, { sourceUrl: view('ok') }), null);
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    for (const route of [
      () => import('../../app/api/fal/upload/route'),
      () => import('../../app/api/replicate/upload/route'),
      () => import('../../app/api/luma/upload/route'),
      () => import('../../app/api/runway/upload/route'),
      () => import('../../app/api/grok/upload/route'),
    ]) {
      const { POST } = await route();
      const response = await POST(post('/x', { image: png, sourceUrl: view('clip-of-gone', 'mp4') }));
      assert.equal(response.status, 409);
    }
  });

  it('cloud extend (Grok, Runway): a held parent clip is never read for the engine', async () => {
    const { readParentClip } = await import('../cloud/parent-clip-server');
    await assert.rejects(readParentClip(view('clip-of-gone', 'mp4'), 'http://castcut.test', null), /cloud engine/);
  });

  it('Runway extend: a held clip sent as an absolute address of this app is refused, never sent', async () => {
    const { queueRunwayImage } = await import('../cloud/runway-client');
    const original = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      fetched.push(String(input instanceof Request ? input.url : input));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      // An https page sends its own clips as absolute URLs.
      for (const videoUrl of [
        `https://castcut.test${view('clip-of-gone', 'mp4')}`,
        `https://castcut.example.com${view('clip-of-gone', 'mp4')}`,
        `https://castcut.test/api/gallery/media/clip-of-gone?variant=original`,
      ]) {
        const result = await queueRunwayImage({
          prompt: 'continue the clip',
          apiKey: 'k',
          tool: 'video',
          clipMode: 'extend',
          videoUrl,
          requestOrigin: 'https://castcut.test',
          userId: null,
        });
        assert.equal(result.ok, false, videoUrl);
        assert.match(result.error ?? '', /cloud engine/, videoUrl);
      }
      assert.deepEqual(fetched, [], 'nothing sent to Runway, nothing fetched');
    } finally {
      globalThis.fetch = original;
    }
  });

  const withFetchLog = async (body: (fetched: string[]) => Promise<void>) => {
    const original = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      fetched.push(String(input instanceof Request ? input.url : input));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      await body(fetched);
    } finally {
      globalThis.fetch = original;
    }
  };

  it('Runway extend: an app route on a Runway host is read with the held check, never sent by address', async () => {
    const { queueRunwayImage } = await import('../cloud/runway-client');
    await withFetchLog(async fetched => {
      const result = await queueRunwayImage({
        prompt: 'continue the clip',
        apiKey: 'k',
        tool: 'video',
        clipMode: 'extend',
        videoUrl: `https://cdn.runwayml.com${view('clip-of-gone', 'mp4')}`,
        requestOrigin: 'https://castcut.test',
        userId: null,
      });
      assert.equal(result.ok, false);
      assert.match(result.error ?? '', /cloud engine/);
      assert.deepEqual(fetched, []);
    });
  });

  it('Runway extend: an app route on a Runway host is never sent to Runway by address', async t => {
    const { queueRunwayImage } = await import('../cloud/runway-client');
    const { setHostLookupForTests } = await import('../server/url-safety-server');
    setHostLookupForTests(async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    });
    t.after(() => setHostLookupForTests(null));
    await withFetchLog(async fetched => {
      await queueRunwayImage({
        prompt: 'continue the clip',
        apiKey: 'k',
        tool: 'video',
        clipMode: 'extend',
        videoUrl: 'https://cdn.runwayml.com/api/gallery/media/ok?variant=original',
        requestOrigin: 'https://castcut.test',
        userId: null,
      });
      assert.ok(
        !fetched.some(url => url.includes('runwayml.com/v1/')),
        `nothing queued on Runway with the address: ${fetched.join(', ')}`
      );
    });
  });

  it('Runway extend: a parent clip sent as data is refused, never sent', async () => {
    const { queueRunwayImage } = await import('../cloud/runway-client');
    await withFetchLog(async fetched => {
      const result = await queueRunwayImage({
        prompt: 'continue the clip',
        apiKey: 'k',
        tool: 'video',
        clipMode: 'extend',
        videoUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29t',
        userId: null,
      });
      assert.equal(result.ok, false);
      assert.match(result.error ?? '', /sent as data can't go to a cloud engine/);
      assert.deepEqual(fetched, []);
    });
  });

  it('Grok extend: a parent clip sent as data is refused, never sent', async () => {
    const { queueCloudVideo } = await import('../cloud/cloud-video-client');
    await withFetchLog(async fetched => {
      const result = await queueCloudVideo('grok', {
        prompt: 'continue the clip',
        apiToken: 'fake-token',
        clipMode: 'extend',
        videoUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29t',
        userId: null,
      });
      assert.equal(result.ok, false);
      assert.match(result.error ?? '', /sent as data can't go to a cloud engine/);
      assert.deepEqual(fetched, []);
    });
  });
});
