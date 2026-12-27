/**
 * A picture or clip sent inside the film itself (a `data:` address), as a shot, an overlay or the
 * logo, is asked about again as a queued render starts, on a review link and for the film's Gallery
 * copy; so is a logo given by its address.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import {
  comfyFiles,
  leavesBy,
  letGo,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  type Who,
  withholdTake,
} from './copies-of-held-harness';

setUpExits();
// Found, but no encoder: a render that may start ends at its encode.
process.env.FFMPEG_PATH = process.execPath;

type Shot = { url: string; title: string; kind: string; pipUrl?: string };
type Film = { shots: Shot[]; logo?: { url: string }; audioBedUrl?: string };
const SPOTS: Record<string, (free: Shot, url: string) => Film> = {
  'a shot': (free, url) => ({ shots: [free, { url, title: 'B', kind: 'still' }] }),
  'an overlay': (free, url) => ({ shots: [{ ...free, pipUrl: url }] }),
  'the logo': (free, url) => ({ shots: [free], logo: { url } }),
};
const GIVEN: Record<string, () => string> = {
  inside: () => `data:image/png;base64,${comfyFiles.get(TAKE)!.toString('base64')}`,
  'by address': () => view(TAKE),
};

/** A free shot, and the take: both passed. */
async function freeShot(who: Who): Promise<Shot> {
  comfyFiles.set('free.png', picture('free'));
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  const file = { filename: 'free.png', subfolder: '', type: 'output' };
  recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'job-of-free' });
  await leavesBy(who, view('free.png'));
  await leavesBy(who, view(TAKE));
  await pictureCheckAnswers();
  return { url: view('free.png'), title: 'A', kind: 'still' };
}
/** Asked about once before it is held: its own check has passed. */
async function passes(who: Who, film: Film): Promise<void> {
  const { refuseUntracedWaitingShots } = await import('./untraced-egress-server');
  await refuseUntracedWaitingShots([...film.shots, { url: film.logo?.url }], { userId: who.userId });
  await pictureCheckAnswers();
}

const REFUSED = /can.t leave the app|can’t leave the app/;
/** A render lined up, then started by the queue: why it was refused; '' when its encode began. */
async function starts(who: Who, film: Film): Promise<string> {
  const { createCutRenderQueue } = await import('../film/cut-render-queue-server');
  const queue = createCutRenderQueue();
  const { id } = await queue.add({
    ...{ label: 'F', filename: 'f', userId: who.userId, origin: 'http://castcut.test' },
    request: structuredClone(film) as never,
  });
  for (let tries = 0; tries < 2000; tries += 1) {
    const entry = await queue.get(id);
    if (entry?.status === 'error') return REFUSED.test(entry.error ?? '') ? entry.error! : '';
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('the render did not end');
}

/** A review link of a film saved with it: why not; '' when it may be shared. */
async function shares(who: Who, film: Film): Promise<string> {
  const saved = { id: 'the-film', cutRecipe: { version: 1, ...film } } as never;
  const { untracedFilmShareRefusal } = await import('./untraced-egress-server');
  const { adultHeldFilmRefusal } = await import('../gallery/adult-held-server');
  const refused =
    (await untracedFilmShareRefusal(who.userId, 'the-film', 'review link', () => saved)) ??
    (await adultHeldFilmRefusal(who.userId, 'the-film', 'review link', {
      readEntries: () => [saved],
    }));
  return refused ? ((await refused.json()) as { error: string }).error : '';
}

const jobs = (): Map<string, Record<string, unknown>> =>
  (globalThis as unknown as { __castcutFilmJobs: Map<string, Record<string, unknown>> })
    .__castcutFilmJobs;

/** The film encoded, and kept in the Gallery from the server's copy. */
async function keep(who: Who, film: Film): Promise<void> {
  const { getFilmAssembleJob, keepFinishedFilm, startFilmAssembleJob } =
    await import('../video/assemble-jobs');
  const { id } = await startFilmAssembleJob({ ...film, userId: who.userId } as never);
  for (let tries = 0; tries < 2000 && getFilmAssembleJob(id)?.status !== 'error'; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal('contents' in getFilmAssembleJob(id)!, false, 'not in the answer');
  const { getStudioDb } = await import('../sqlite/studio-db');
  const rows = getStudioDb().prepare('SELECT * FROM server_jobs').all();
  assert.equal(JSON.stringify(rows).includes('contents'), false, 'not in its record');
  // As its encode would have ended.
  Object.assign(jobs().get(id)!, {
    ...{ status: 'completed', mimeType: 'video/mp4', extension: 'mp4' },
    buffer: Buffer.from('a made-up film'),
  });
  const kept = await keepFinishedFilm({
    ...{ jobId: id, entryId: 'kept-film', userId: who.userId },
    viewer: { userId: who.userId, all: true },
  });
  assert.equal(kept.ok, true);
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: 'kept-film', promptId: 'job-of-the-film', prompt: 'a film', status: 'completed' },
      ...{ queuedAt: 1, completedAt: 2, images: [] },
    } as never,
  ]);
}
const COPY = '/api/gallery/media/kept-film?variant=original';
/** The ways out that let the Gallery copy go, once its own check has had its turn. */
async function copyLeaves(who: Who): Promise<string[]> {
  await leavesBy(who, COPY, 'kept-film');
  await pictureCheckAnswers();
  return leavesBy(who, COPY, 'kept-film');
}

for (const mode of MODES) {
  describe(`a picture sent inside the film (${mode})`, () => {
    for (const [spot, filmWith] of Object.entries(SPOTS)) {
      for (const [how, address] of Object.entries(GIVEN)) {
        for (const state of ['withheld', 'pending'] as const) {
          it(`${spot} given ${how}, ${state} later: a queued render and a review link stay in, and go once it passes`, async () => {
            const who = userOf(mode);
            const film = filmWith(await freeShot(who), address());
            await passes(who, film);
            assert.equal(await starts(who, film), '', 'nothing held');
            assert.equal(await shares(who, film), '', 'nothing held');
            withholdTake(who, true, [TAKE], state);
            assert.match(await starts(who, film), REFUSED);
            assert.equal((await shares(who, film)) === '', false);
            letGo(who);
            // Named by its address, it takes its own check again first, once its retry is due.
            const now = Date.now;
            const later = mock.method(Date, 'now', () => now() + 11 * 60_000);
            try {
              await passes(who, film);
              assert.equal(await starts(who, film), '', 'let go');
              assert.equal(await shares(who, film), '', 'let go');
            } finally {
              later.mock.restore();
            }
          });
        }
      }

      for (const state of ['withheld', 'pending'] as const) {
        it(`${spot} inside, ${state} later: the film’s Gallery copy stays in by each way, and leaves once it passes`, async () => {
          const who = userOf(mode);
          const free = await freeShot(who);
          await keep(who, { shots: [free] });
          const plain = await copyLeaves(who);
          assert.equal(plain.length > 0, true);
          const film = filmWith(free, GIVEN.inside!());
          await passes(who, film);
          await keep(who, film);
          assert.deepEqual(await copyLeaves(who), plain, 'nothing held: as a film with nothing inside');
          withholdTake(who, true, [TAKE], state);
          assert.deepEqual(await copyLeaves(who), []);
          letGo(who);
          assert.deepEqual(await copyLeaves(who), plain, 'let go');
        });
      }
    }
  });
}
