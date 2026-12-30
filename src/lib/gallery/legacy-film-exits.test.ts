/**
 * Films the server can't check from their clips (2026-12-09): a stitch, or an "Assembled film",
 * with no usable clip list (none, or a clip it names is gone from the Gallery) — or a stitch with
 * a clip no check ever marked — and no passed check of its own, is "could not check" at every
 * exit, worked out on the server from its own Gallery rows when the exit asks. No upgrade pass,
 * no data changed. Its owner still sees it in the app. Each exit route says why, with a count.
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
  ADULT_COMPUTED_HOLD_REASONS,
  adultComputedHoldNote,
  adultLegacyFilmKind,
  adultLegacyFilmRegister,
  withPictureHoldReleased,
  pictureCheckHold,
  type GalleryAdultCheckState,
} from './adult-check';
import { runPictureCheckOnce, setPictureCheckOff } from './picture-check';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries, writeGalleryDeletedIds } from '../sqlite/gallery';
import { adultHeldIndexForUser, resetAdultHeldRegisterCache } from '../sqlite/adult-held';
import { adultBackupGallery, adultHeldFilmRefusal } from './adult-held-server';
import { adultFileVerdict } from './adult-seal-server';
import { serverConfirmed } from '../adult/server-release-test-helper';

const media = (id: string) => `/api/gallery/media/${id}?variant=original`;

function clip(id: string, state?: GalleryAdultCheckState): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `clip ${id}`,
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    images: [{ filename: `${id}.mp4`, subfolder: '', type: 'output', format: 'video/mp4' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
  } as ComfyGalleryEntry;
}

function film(
  id: string,
  extra: Partial<ComfyGalleryEntry> & { shots?: string[] } = {}
): ComfyGalleryEntry {
  const { shots, ...rest } = extra;
  return {
    id,
    promptId: `film-${id}`,
    prompt: 'Stitched film · 2 clips',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 3,
    completedAt: 4,
    derivedKind: 'film',
    userTags: ['film', 'stitch'],
    images: [{ filename: `${id}.mp4`, subfolder: '', type: 'output', format: 'video/mp4' }],
    ...(shots
      ? {
          cutRecipe: {
            version: 1,
            shots: shots.map(shotId => ({ entryId: shotId, url: media(shotId), title: shotId, kind: 'clip' })),
          },
        }
      : {}),
    ...rest,
  } as ComfyGalleryEntry;
}

const A = clip('a', 'passed');
const B = clip('b', 'passed');
const UNMARKED = clip('u');
/** Stitched before recipes: no clip list. */
const OLD_STITCH = film('old-stitch', { parentGalleryEntryId: 'a' });
/** An assembled film from before recipes. */
const OLD_ASSEMBLED = film('old-assembled', {
  prompt: 'Assembled film · Story',
  userTags: ['film'],
  tool: 'roleplay',
});
/** Its recipe names a clip no longer in the Gallery. */
const GONE_CLIP = film('gone-clip', { prompt: 'Assembled film · Day', userTags: ['film'], shots: ['a', 'deleted'] });
/** A stitch with a clip no check marked. */
const UNMARKED_STITCH = film('unmarked-stitch', { shots: ['a', 'u'] });
/** Fine: every clip present and marked, a usable recipe. */
const GOOD = film('good', { shots: ['a', 'b'] });
/** An old stitch whose own check passed: it may leave. */
const OLD_PASSED = film('old-passed', { adultCheck: { state: 'passed', reason: 'gate', at: 5 } });

const GALLERY = [A, B, UNMARKED, OLD_STITCH, OLD_ASSEMBLED, GONE_CLIP, UNMARKED_STITCH, GOOD, OLD_PASSED];
const HELD_FILMS = ['old-stitch', 'old-assembled', 'gone-clip', 'unmarked-stitch'];

describe('the rule (pure)', () => {
  it('which films it is about', () => {
    assert.equal(adultLegacyFilmKind(OLD_STITCH), 'stitch');
    assert.equal(adultLegacyFilmKind({ prompt: 'Stitched film · Walk · 3 clips' }), 'stitch');
    assert.equal(adultLegacyFilmKind(OLD_ASSEMBLED), 'assembled');
    assert.equal(adultLegacyFilmKind(A), null);
  });

  it('held: no recipe, a clip gone, a stitch’s unmarked clip; not: a usable recipe, its own pass', () => {
    const register = adultLegacyFilmRegister(GALLERY, GALLERY);
    assert.deepEqual(Object.keys(register.entries).sort(), [...HELD_FILMS].sort());
    for (const record of Object.values(register.entries)) {
      assert.equal(record.s, 'unchecked', 'could not check — never passed');
      assert.ok(Object.values(ADULT_COMPUTED_HOLD_REASONS).includes(record.r as never), record.r);
    }
    // An assembled (Cut) film with an unmarked clip follows its clips as before.
    const cut = film('cut', { prompt: 'Assembled film · Day', userTags: ['film'], shots: ['a', 'u'] });
    assert.deepEqual(Object.keys(adultLegacyFilmRegister([cut], GALLERY).entries), []);
  });

  it('each says only what is so, for one film and for several, and promises nothing', () => {
    const why = (item: ComfyGalleryEntry) =>
      Object.values(adultLegacyFilmRegister([item], GALLERY).entries)[0]?.r;
    assert.deepEqual([OLD_STITCH, OLD_ASSEMBLED, GONE_CLIP, UNMARKED_STITCH].map(why), [
      ADULT_COMPUTED_HOLD_REASONS.noClipList,
      ADULT_COMPUTED_HOLD_REASONS.noClipList,
      ADULT_COMPUTED_HOLD_REASONS.clipsGone,
      ADULT_COMPUTED_HOLD_REASONS.stitchClipUnchecked,
    ]);
    const said = Object.values(ADULT_COMPUTED_HOLD_REASONS).flatMap(reason =>
      [1, 2].map(count => adultComputedHoldNote(new Map([[reason, count]])))
    );
    assert.deepEqual(said, [
      '1 film: some of its clips are no longer in the Gallery, so the film can’t be checked from them.',
      '2 films: some of their clips are no longer in the Gallery, so the films can’t be checked from them.',
      '1 film: it was kept without a list of its clips, so the film can’t be checked from them.',
      '2 films: they were kept without a list of their clips, so the films can’t be checked from them.',
      '1 film: a clip in it has no check of its own, so the film can’t be checked from its clips.',
      '2 films: a clip in each has no check of its own, so the films can’t be checked from their clips.',
      '1 film: some of its clips are no longer in the Gallery, so the film itself is being checked: try again in a few minutes.',
      '2 films: some of their clips are no longer in the Gallery, so the films themselves are being checked: try again in a few minutes.',
      '1 film: some of its clips are no longer in the Gallery, and the adult check has no answer about the film itself yet: try again later.',
      '2 films: some of their clips are no longer in the Gallery, and the adult check has no answer about the films themselves yet: try again later.',
      '1 film: some of its clips are no longer in the Gallery, and the film is too large to be checked itself.',
      '2 films: some of their clips are no longer in the Gallery, and the films are too large to be checked themselves.',
    ]);
  });

  it('a film read clean keeps that as its own pass (a stitch then may leave)', () => {
    const held = { ...UNMARKED_STITCH, adultCheck: pictureCheckHold(5) };
    const next = withPictureHoldReleased([A, UNMARKED, held], held.id, 6, { readClean: true })!;
    assert.equal(next[2]!.adultCheck?.state, 'passed');
    assert.deepEqual(Object.keys(adultLegacyFilmRegister([next[2]!], GALLERY).entries), []);
  });
});

describe('a film let go unread gets no pass (no false passes)', () => {
  afterEach(() => setPictureCheckOff(false));
  /** The page's reader over one held stitch, its classifier answering clean. */
  async function release(heldFilm: ComfyGalleryEntry) {
    let list: ComfyGalleryEntry[] = [A, UNMARKED, heldFilm];
    const result = await runPictureCheckOnce(
      {
        entries: () => list,
        refs: item => [`/api/gallery/media/${item.id}?variant=original`],
        classify: async () => ({ flag: 'clean', score: 0.01 }),
        release: (item, how) => {
          list = withPictureHoldReleased(list, item.id, 7, how) ?? list;
        },
        mark: () => assert.fail('not marked'),
      },
      new Set()
    );
    const film = list.find(entry => entry.id === heldFilm.id)!;
    return { result, film, held: Object.keys(adultLegacyFilmRegister([film], GALLERY).entries) };
  }
  const heldStitch = { ...UNMARKED_STITCH, adultCheck: pictureCheckHold(5) } as ComfyGalleryEntry;

  it('read clean: its own pass, and the server may pass it', async () => {
    const { result, film, held } = await release(heldStitch);
    assert.equal(result.status, 'clean');
    assert.equal(film.adultCheck?.state, 'passed');
    assert.deepEqual(held, []);
  });

  it('the classifier switched off (words only, the e2e build): the hold comes off, no pass — still "could not check"', async () => {
    const before = process.env.NEXT_PUBLIC_PLAYWRIGHT;
    process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
    try {
      setPictureCheckOff(true);
      const { result, film, held } = await release(heldStitch);
      assert.equal(result.status, 'released');
      assert.equal(film.adultCheck, undefined);
      assert.deepEqual(held, ['unmarked-stitch']);
    } finally {
      setPictureCheckOff(false);
      if (before === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
      else process.env.NEXT_PUBLIC_PLAYWRIGHT = before;
    }
  });

  it('no images (nothing to read): no pass', async () => {
    const { result, film, held } = await release({ ...heldStitch, images: [] });
    assert.equal(result.status, 'released');
    assert.equal(film.adultCheck, undefined);
    assert.deepEqual(held, ['unmarked-stitch']);
  });

  it('a failed (errored) entry: no pass', async () => {
    const { result, film, held } = await release({ ...heldStitch, status: 'error' });
    assert.equal(result.status, 'released');
    assert.equal(film.adultCheck, undefined);
    assert.deepEqual(held, ['unmarked-stitch']);
  });
});

describe('every exit, on the server, from its own rows', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-legacy-film-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    upsertGalleryEntries('', GALLERY);
    // P3: the passes in this Gallery were confirmed by the server's own check.
    serverConfirmed('', 'a', 'b', 'old-passed');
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
  const shot = (id: string) => ({ url: media(id), entryId: id, title: id, kind: 'clip' as const });
  const R = ADULT_COMPUTED_HOLD_REASONS;
  const said = (why: string) => new RegExp(`1 film: ${why.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`);

  it('the index: the held films by id and by file; the good one, its clips and an own pass are not', () => {
    const index = adultHeldIndexForUser(null);
    for (const id of HELD_FILMS) {
      assert.equal(index.state({ entryId: id }), 'unchecked', id);
      assert.equal(index.held({ url: media(id) }), true, id);
    }
    for (const id of ['good', 'old-passed', 'a', 'b', 'u']) assert.equal(index.held({ entryId: id }), false, id);
  });

  it('a clip deleted later: the film that names it is held from then on', () => {
    assert.equal(adultHeldIndexForUser(null).held({ entryId: 'good' }), false);
    writeGalleryDeletedIds('', ['b']);
    assert.equal(adultHeldIndexForUser(null).held({ entryId: 'good' }), true);
  });

  it('films: /api/film/assemble and /api/cut/renders refuse it, saying why', async () => {
    const assemble = await import('../../app/api/film/assemble/route');
    const response = await assemble.POST(post('/api/film/assemble', { shots: [shot('a'), shot('old-stitch')] }));
    assert.equal(response.status, 409);
    const body = (await response.json()) as { error: string; adultLegacyFilms?: number };
    assert.match(body.error, said(R.noClipList));
    assert.equal(body.adultLegacyFilms, 1);
    const renders = await import('../../app/api/cut/renders/route');
    const queued = await renders.POST(post('/api/cut/renders', { request: { shots: [shot('old-assembled')] } }));
    assert.equal(queued.status, 409);
    assert.match(((await queued.json()) as { error: string }).error, said(R.noClipList));
  });

  it('packages: /api/film/export (editor package) refuses it', async () => {
    const { POST } = await import('../../app/api/film/export/route');
    const response = await POST(
      post('/api/film/export', { recipe: { version: 1, shots: [shot('gone-clip')] }, name: 'F' })
    );
    assert.equal(response.status, 409);
    assert.match(((await response.json()) as { error: string }).error, said(R.clipsGone));
  });

  it('exports: /api/cut/export-project (FCPXML / EDL) refuses it', async () => {
    const { POST } = await import('../../app/api/cut/export-project/route');
    const response = await POST(post('/api/cut/export-project', { shots: [shot('unmarked-stitch')] }));
    assert.equal(response.status, 409);
    assert.match(((await response.json()) as { error: string }).error, said(R.stitchClipUnchecked));
  });

  it('ZIPs: /api/gallery/archive leaves them out, with how many and why', async () => {
    const { POST } = await import('../../app/api/gallery/archive/route');
    const descriptors = [GOOD, OLD_STITCH, OLD_ASSEMBLED].map(e => ({
      id: e.id,
      promptId: e.promptId,
      status: e.status,
      comfyUrl: e.comfyUrl,
      images: e.images,
    }));
    const body = (await (await POST(post('/api/gallery/archive', { entries: descriptors }))).json()) as {
      total: number;
      adultHeldLeftOut: number;
      adultLegacyFilms?: number;
      message: string;
    };
    assert.deepEqual([body.total, body.adultHeldLeftOut, body.adultLegacyFilms], [1, 2, 2]);
    assert.match(
      body.message,
      /2 films: they were kept without a list of their clips, so the films can’t be checked from them\./
    );
  });

  it('backups: the Pictures backup and the backup JSON leave them out', async () => {
    const { POST } = await import('../../app/api/storage/media-backup/route');
    const body = (await (
      await POST(post('/api/storage/media-backup', { galleryEntryIds: ['good', 'old-stitch'] }))
    ).json()) as { adultHeldLeftOut: number; adultLegacyFilms?: number; message: string };
    assert.deepEqual([body.adultHeldLeftOut, body.adultLegacyFilms], [1, 1]);
    assert.match(body.message, said(R.noClipList));
    const kept = adultBackupGallery(GALLERY, adultHeldIndexForUser(null)) as ComfyGalleryEntry[];
    for (const id of HELD_FILMS) assert.ok(!kept.some(e => e.id === id), id);
    assert.ok(kept.some(e => e.id === 'good'));
  });

  it('review links: not made, saying why; an existing link stops playing it', async () => {
    const { POST } = await import('../../app/api/film/review/route');
    const made = await POST(post('/api/film/review', { entryId: 'old-stitch' }));
    assert.equal(made.status, 409);
    assert.match(((await made.json()) as { error: string }).error, said(R.noClipList));
    assert.equal(await adultHeldFilmRefusal(null, 'good', 'review link'), null);
    const { createFilmReview } = await import('../film/review-store');
    const review = createFilmReview({ entryId: 'old-assembled', ownerId: null, title: 'F' });
    const context = { params: Promise.resolve({ token: review.token }) };
    const page = await import('../../app/api/review/[token]/route');
    assert.equal((await page.GET(new Request('http://castcut.test/x'), context)).status, 410);
    const video = await import('../../app/api/review/[token]/video/route');
    assert.equal((await video.GET(new Request('http://castcut.test/x'), context)).status, 410);
  });

  it('cloud uploads: refused, saying why (Fal, Replicate, Luma, Runway, Grok)', async () => {
    const { refuseAdultHeldCloudUpload } = await import('./adult-held-server');
    const request = new Request('http://castcut.test/api/fal/upload', { method: 'POST' });
    const refused = await refuseAdultHeldCloudUpload(request, { sourceUrl: media('old-stitch') });
    assert.equal(refused?.status, 409);
    assert.match(((await refused!.json()) as { error: string }).error, said(R.noClipList));
    assert.equal(await refuseAdultHeldCloudUpload(request, { sourceUrl: media('good') }), null);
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
      assert.equal((await POST(post('/x', { image: png, sourceUrl: media('gone-clip') }))).status, 409);
    }
  });

  it('file readers: /api/gallery/media/[id] never serves it to anyone but its owner', async () => {
    // Another owner's films (signed in as owner-1); this request is nobody's.
    closeStudioDb();
    resetAdultHeldRegisterCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.mkdirSync(tempDir, { recursive: true });
    upsertGalleryEntries('owner-1', GALLERY);
    serverConfirmed('owner-1', 'a', 'b', 'old-passed');
    for (const id of ['old-stitch', 'good']) {
      const dir = path.join(tempDir, 'gallery-media', '_global', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'original'), Buffer.from([0, 0, 0, 24, 1, 2, 3, 4]));
      fs.writeFileSync(
        path.join(dir, 'original.meta.json'),
        JSON.stringify({ contentType: 'video/mp4', filename: `${id}.mp4` })
      );
    }
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    const get = (id: string) =>
      GET(new Request(`http://castcut.test/api/gallery/media/${id}?variant=original`), {
        params: Promise.resolve({ id }),
      });
    assert.equal((await get('old-stitch')).status, 404);
    assert.equal((await get('good')).status, 200, 'the control is served');
    assert.equal(adultFileVerdict('owner-1', { entryId: 'old-stitch' }).verdict, 'serve', 'its owner still sees it');
    assert.equal(adultFileVerdict('someone-else', { entryId: 'old-stitch' }).verdict, 'refuse');
  });
});

describe('matching, fail closed, the admin notice, page-built files, unmarked clips', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-legacy-film2-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    // P3: the passes these tests file were confirmed by the server's own check.
    serverConfirmed('', 'a', 'b', 'old-passed');
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const R = ADULT_COMPUTED_HOLD_REASONS;
  const post = (url: string, body: unknown) =>
    new Request(`http://castcut.test${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('a run’s own clip (a job this server sent, never filed in the Gallery) is found, not "gone"', async () => {
    const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
    recordSubmittedGraph({ promptId: 'run-clip-1', graph: { '1': { class_type: 'SaveVideo' } } });
    const dayFilm = film('day-film', { prompt: 'Assembled film · Day', userTags: ['film'], shots: ['a', 'run-clip-1'] });
    const runStitch = film('run-stitch', { shots: ['a', 'run-clip-1'] });
    const lostFilm = film('lost-film', { prompt: 'Assembled film · Day', userTags: ['film'], shots: ['a', 'never-made'] });
    upsertGalleryEntries('', [A, dayFilm, runStitch, lostFilm]);
    const index = adultHeldIndexForUser(null);
    assert.equal(index.held({ entryId: 'day-film' }), false, 'its clips are this app’s own');
    assert.deepEqual(index.marks?.({ entryId: 'run-stitch' }).map(mark => mark.why), [R.stitchClipUnchecked]);
    assert.deepEqual(index.marks?.({ entryId: 'lost-film' }).map(mark => mark.why), [R.clipsGone]);
  });

  it('the server’s rows can’t be read: every exit refuses, saying so — and nothing empty is cached', async () => {
    upsertGalleryEntries('', [A, B, GOOD]);
    const { failNextAdultLegacyReadForTests } = await import('../sqlite/adult-held');
    const { adultHeldIndexFor, refuseAdultHeldShots } = await import('./adult-held-server');
    failNextAdultLegacyReadForTests();
    // The same path as an unreadable register (the register-read fix): everything held, said.
    const index = adultHeldIndexFor(null);
    assert.equal(index.unreadable, true);
    assert.equal(index.held({ entryId: 'good' }), true);
    assert.equal(index.held({ url: '/api/comfyui/view?filename=any.png&type=output' }), true);
    const refused = refuseAdultHeldShots(index, [{ url: media('good'), entryId: 'good', title: 'Good' }]);
    assert.equal(refused?.status, 503);
    assert.match(((await refused!.json()) as { error: string }).error, /the adult check record could not be read/);
    // Read again: the rows are fine now, and the good film may leave (no empty answer was kept).
    assert.equal(adultHeldIndexForUser(null).held({ entryId: 'good' }), false);
  });

  it('the admin sees it: a server notice with the count, the reasons and the ids only', async () => {
    upsertGalleryEntries('', GALLERY);
    adultHeldIndexForUser(null);
    const { readServerNotices } = await import('../sqlite/server-notices');
    const notice = readServerNotices({ owner: null, sinceAt: 0 }).notices.find(item =>
      item.key.startsWith('adult-computed-holds:')
    );
    assert.ok(notice, 'a notice was written');
    assert.equal(notice!.title, "4 films can't be sent out: could not check");
    for (const id of HELD_FILMS) assert.match(notice!.body ?? '', new RegExp(id));
    assert.match(notice!.body ?? '', new RegExp(`2 — ${R.noClipList.replace(/[.;]/g, '.')}`));
    assert.doesNotMatch(notice!.body ?? '', /Stitched film|Assembled film/, 'no prompts');
  });

  it('a page-built Cut package with such a film: refused with how many and why, nothing packed', async () => {
    upsertGalleryEntries('', GALLERY);
    const { buildCutPackage } = await import('../film/cut-package-client');
    const { POST } = await import('../../app/api/adult-check/held/route');
    const fetched: string[] = [];
    const cut = {
      sources: ['scenes' as const],
      extras: [
        { key: 'x:1', kind: 'media' as const, title: 'Old', url: media('old-stitch'), shotKind: 'clip' as const },
        { key: 'x:2', kind: 'media' as const, title: 'Good', url: media('good'), shotKind: 'clip' as const },
      ],
      options: { crossfadeSec: 0 },
    };
    await assert.rejects(
      buildCutPackage({
        cut: cut as never,
        name: 'Pack',
        full: true,
        heldIndex: { size: 0, held: () => false, heldBy: () => null, state: () => null },
        fetcher: (async (url: string) => {
          fetched.push(url);
          return new Response('x');
        }) as typeof fetch,
        serverHeld: async urls =>
          ((await (await POST(post('/api/adult-check/held', { urls }))).json()) as { held: never[] })
            .held,
      }),
      (error: Error) =>
        /can't leave the app: 1 shot/.test(error.message) &&
        /1 film: it was kept without a list of its clips, so the film can’t be checked from them\./.test(error.message)
    );
    assert.deepEqual(fetched, [], 'nothing fetched, no .zip');
    // The server can't answer: refused, saying so (never a package built without asking).
    await assert.rejects(
      buildCutPackage({
        cut: cut as never,
        name: 'Pack',
        full: true,
        heldIndex: { size: 0, held: () => false, heldBy: () => null, state: () => null },
        serverHeld: async () => {
          throw new Error('offline');
        },
      }),
      /the adult check record could not be read/
    );
  });

  it('a Cast bundle with such a film: the note says how many were left out and why', async () => {
    upsertGalleryEntries('', GALLERY);
    const { POST } = await import('../../app/api/storage/media-backup/route');
    const body = (await (
      await POST(post('/api/storage/media-backup', { galleryEntryIds: ['good', 'gone-clip'] }))
    ).json()) as { adultHeldLeftOut: number; message: string };
    const { castBundleDoneNote } = await import('../cast/bundle-client');
    const note = castBundleDoneNote({
      entries: 2,
      pictures: 0,
      adultHeldLeftOut: body.adultHeldLeftOut,
      serverLeftOut: body.adultHeldLeftOut,
      serverMessage: body.message,
    });
    assert.match(note, /1 withheld item left out/);
    assert.match(note, /1 film: some of its clips are no longer in the Gallery, so the film can’t be checked from them\./);
  });

  it('an unmarked clip on its own may leave under today’s rules (only a stitch of it is held)', async () => {
    upsertGalleryEntries('', GALLERY);
    const index = adultHeldIndexForUser(null);
    assert.equal(index.held({ entryId: 'u' }), false);
    assert.equal(index.held({ url: '/api/comfyui/view?filename=u.mp4&subfolder=&type=output' }), false);
    const { refuseAdultHeldShots } = await import('./adult-held-server');
    assert.equal(refuseAdultHeldShots(index, [{ url: media('u'), entryId: 'u', title: 'U' }]), null);
    assert.equal(index.held({ entryId: 'unmarked-stitch' }), true);
  });
});

describe('round 2: every address asked about; a run clip held later holds its film', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-legacy-film3-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    // P3: the passes these tests file were confirmed by the server's own check.
    serverConfirmed('', 'a', 'b', 'old-passed');
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('a Cut package of 2001 addresses whose last is held: refused (asked in batches, none dropped)', async () => {
    upsertGalleryEntries('', GALLERY);
    const { buildCutPackage } = await import('../film/cut-package-client');
    const { POST } = await import('../../app/api/adult-check/held/route');
    const extras = Array.from({ length: 2001 }, (_unused, index) => ({
      key: `x:${index}`,
      kind: 'media' as const,
      title: `M${index}`,
      url: index === 2000 ? media('old-stitch') : `/api/comfyui/view?filename=m${index}.png&subfolder=&type=output`,
      shotKind: 'still' as const,
    }));
    let packed = 0;
    const fetcher = (async (url: string, init?: RequestInit) => {
      if (url === '/api/adult-check/held') {
        return POST(new Request(`http://castcut.test${url}`, init));
      }
      packed += 1;
      return new Response('x');
    }) as typeof fetch;
    await assert.rejects(
      buildCutPackage({
        cut: { sources: ['scenes'], extras, options: { crossfadeSec: 0 } } as never,
        name: 'Big',
        full: true,
        heldIndex: { size: 0, held: () => false, heldBy: () => null, state: () => null },
        fetcher,
      }),
      /1 film: it was kept without a list of its clips, so the film can’t be checked from them\./
    );
    assert.equal(packed, 0, 'nothing fetched, no .zip');
    // The route itself never answers for part of an ask: more than it takes is refused whole.
    const tooMany = await POST(
      new Request('http://castcut.test/api/adult-check/held', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: extras.map(extra => extra.url) }),
      })
    );
    assert.equal(tooMany.status, 413);
  });

  it('a Cut film whose shot is a run’s own clip, held by file later (recordAdultHeldClip): refused', async () => {
    const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
    recordSubmittedGraph({ promptId: 'run-clip-9', graph: { '1': { class_type: 'SaveVideo' } } });
    const runClipFile = { filename: 'run-clip-9.mp4', subfolder: '', type: 'output' };
    const runClipUrl = '/api/comfyui/view?filename=run-clip-9.mp4&subfolder=&type=output';
    const cutFilm = {
      ...film('cut-film', { prompt: 'Assembled film · Day', userTags: ['film'] }),
      cutRecipe: {
        version: 1,
        shots: [
          { entryId: 'a', url: media('a'), title: 'a', kind: 'clip' },
          { entryId: 'run-clip-9', url: runClipUrl, title: 'Run clip', kind: 'clip' },
        ],
      },
    } as ComfyGalleryEntry;
    upsertGalleryEntries('', [A, cutFilm]);
    assert.equal(adultHeldIndexForUser(null).held({ entryId: 'cut-film' }), false, 'may leave now');
    const { recordAdultHeldClip } = await import('../sqlite/adult-held');
    recordAdultHeldClip(null, { file: runClipFile, promptId: 'run-clip-9' }, 'pending');
    resetAdultHeldRegisterCache();
    assert.equal(adultHeldIndexForUser(null).held({ entryId: 'cut-film' }), true);
    const refusal = await adultHeldFilmRefusal(null, 'cut-film', 'review link');
    assert.equal(refusal?.status, 409);
    const { POST } = await import('../../app/api/film/review/route');
    const made = await POST(
      new Request('http://castcut.test/api/film/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId: 'cut-film' }),
      })
    );
    assert.equal(made.status, 409);
  });
});
