/**
 * A picture or clip sent inside the film is part of its check each time the finished film or its
 * editor package is downloaded, and when the film is kept: after a restart too. The routes and
 * records are the real ones; the encoder and the package's build are stand-ins.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it, mock } from 'node:test';
import sharp from 'sharp';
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
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

/** What the next encode says it left out. */
let leftOut: { overlays: number[]; logo: boolean } | undefined;
before(async () => {
  const encoder = await import('../video/server-encode');
  const made = async () => ({
    ...{ buffer: Buffer.from('a made-up film'), mimeType: 'video/mp4', extension: 'mp4' },
    ...{ width: 16, height: 9, ...(leftOut ? { leftOut } : {}) },
  });
  mock.module('../video/server-encode', {
    namedExports: {
      ...encoder,
      isServerFilmEncodeAvailable: async () => true,
      resolveFfmpegBinary: async () => null,
      encodeFilmPlaylistServer: made,
      encodeFilmLongFormServer: made,
    },
  });
  mock.module('../film/nle-export-server', {
    namedExports: {
      buildFilmNleExport: async () => {
        const dir = fs.mkdtempSync(path.join(process.env.PROMPT_DATA_DIR!, 'package-'));
        const zipPath = path.join(dir, 'f.zip');
        fs.writeFileSync(zipPath, 'a made-up package');
        return { zipPath, dir, shots: 1, skipped: [], packed: { shots: [0], music: false } };
      },
    },
  });
});

type Shot = { url: string; title: string; kind: string; pipUrl?: string };
type Film = { shots: Shot[]; logo?: { url: string } };
const SPOTS: Record<string, (free: Shot, url: string) => Film> = {
  'a shot': (free, url) => ({ shots: [free, { url, title: 'B', kind: 'still' }] }),
  'an overlay': (free, url) => ({ shots: [{ ...free, pipUrl: url }] }),
  'the logo': (free, url) => ({ shots: [free], logo: { url } }),
};
const inside = () => `data:image/png;base64,${comfyFiles.get(TAKE)!.toString('base64')}`;
const headers = (who: Who) => ({
  'content-type': 'application/json',
  ...(who.cookie ? { cookie: who.cookie } : {}),
});

/** A free shot, and the take: both passed. */
async function start(mode: (typeof MODES)[number], small = false): Promise<{ who: Who; free: Shot }> {
  leftOut = undefined;
  const who = userOf(mode);
  if (!small) {
    const raw = { width: 64, height: 64, channels: 3 as const };
    comfyFiles.set(TAKE, await sharp(randomBytes(64 * 64 * 3), { raw }).png().toBuffer());
  }
  assert.equal(inside().length > 4000, !small);
  comfyFiles.set('free.png', picture('free'));
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  const file = { filename: 'free.png', subfolder: '', type: 'output' };
  recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'job-of-free' });
  await leavesBy(who, view('free.png'));
  await leavesBy(who, view(TAKE));
  await pictureCheckAnswers();
  return { who, free: { url: view('free.png'), title: 'A', kind: 'still' } };
}
async function passes(who: Who, film: Film): Promise<void> {
  const { refuseUntracedWaitingShots } = await import('./untraced-egress-server');
  await refuseUntracedWaitingShots(
    [...film.shots, ...film.shots.map(({ pipUrl }) => ({ url: pipUrl })), { url: film.logo?.url }],
    { userId: who.userId }
  );
  await pictureCheckAnswers();
}

/** The film encoded by a film job. */
async function made(who: Who, film: Film): Promise<string> {
  const { getFilmAssembleJob, startFilmAssembleJob } = await import('../video/assemble-jobs');
  const { id } = await startFilmAssembleJob({ ...film, userId: who.userId } as never);
  for (let tries = 0; tries < 2000; tries += 1) {
    const job = getFilmAssembleJob(id);
    if (job?.status === 'completed') return id;
    assert.equal(job?.error, undefined);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('the encode did not end');
}
/** Only what was recorded is left. */
async function restart(id: string): Promise<void> {
  const { restartServerJobsForTest } = await import('../sqlite/server-jobs');
  (globalThis as unknown as { __castcutFilmJobs: Map<string, unknown> }).__castcutFilmJobs.delete(id);
  restartServerJobsForTest();
}
async function download(who: Who, id: string): Promise<{ status: number; said: string }> {
  const { GET } = await import('../../app/api/film/assemble/route');
  const at = `http://castcut.test/api/film/assemble?jobId=${id}&download=1`;
  const answer = await GET(new Request(at, { headers: headers(who) }));
  const said = await answer.text();
  return { status: answer.status, said };
}
const RENDER = 'rmadeup000001';
/** The same film as a Cut render keeps it: read back from its queue's own file. */
async function renderLeaves(who: Who, id: string): Promise<number> {
  const { filmAssembleJobAdultRefs } = await import('../video/assemble-jobs');
  const { normalizeCutRenders } = await import('../film/cut-render-queue');
  const saved = JSON.stringify([
    { id: RENDER, label: 'F', filename: 'f', status: 'done', createdAt: 1, adultRefs: filmAssembleJobAdultRefs(id) },
  ]);
  const [entry] = normalizeCutRenders(JSON.parse(saved));
  assert.equal(entry?.id, RENDER);
  const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
  return (await refuseHeldFilmDownload(who.userId, entry!.adultRefs, 'film', true))?.status ?? 200;
}
type Queue = ReturnType<typeof import('../film/cut-render-queue-server').createCutRenderQueue>;
async function createCutRenderQueueEntry(queue: Queue, who: Who, film: Film) {
  const { id } = await queue.add({
    ...{ label: 'F', filename: 'f', userId: who.userId, origin: 'http://castcut.test' },
    request: structuredClone(film) as never,
  });
  for (let tries = 0; tries < 2000; tries += 1) {
    const entry = await queue.get(id);
    assert.equal(entry?.error, undefined);
    if (entry?.status === 'done') return entry;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('the render did not end');
}
const sha256 = () => createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');

for (const mode of MODES)
  describe(`a finished film and what was sent inside it (${mode})`, () => {
    for (const [spot, filmWith] of Object.entries(SPOTS))
      for (const state of ['withheld', 'pending'] as const)
        for (const after of ['', ', after a restart'])
          it(`${spot}, ${state} later${after}: its download stays in, and goes once it passes`, async () => {
            const { who, free } = await start(mode);
            const film = filmWith(free, inside());
            await passes(who, film);
            const id = await made(who, film);
            if (after) await restart(id);
            assert.deepEqual([(await download(who, id)).status, await renderLeaves(who, id)], [200, 200]);
            withholdTake(who, true, [TAKE], state);
            const { status, said } = await download(who, id);
            assert.deepEqual([status, /can.t leave the app/.test(said)], [409, true]);
            assert.equal(await renderLeaves(who, id), 409);
            letGo(who);
            assert.deepEqual([(await download(who, id)).status, await renderLeaves(who, id)], [200, 200]);
          });

    it('kept in the Gallery after a restart: its copy follows it too', async () => {
      const { who, free } = await start(mode);
      const film = SPOTS['the logo']!(free, inside());
      await passes(who, film);
      const id = await made(who, film);
      await restart(id);
      const { keepFinishedFilm } = await import('../video/assemble-jobs');
      const kept = await keepFinishedFilm({
        ...{ jobId: id, entryId: 'kept-film', userId: who.userId },
        viewer: { userId: who.userId, all: true },
      });
      assert.equal(kept.ok, true);
      const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
      const held = () => adultHeldIndexFor(who.userId).held({ entryId: 'kept-film' });
      assert.equal(held(), false);
      withholdTake(who, true);
      assert.equal(held(), true);
    });

    for (const state of ['withheld', 'pending'] as const)
      it(`its stored check says ${state} later: the download stays in`, async () => {
        const { who, free } = await start(mode);
        const film = SPOTS['a shot']!(free, inside());
        await passes(who, film);
        const id = await made(who, film);
        const { getStudioDb } = await import('../sqlite/studio-db');
        const set = getStudioDb()
          .prepare("UPDATE comfy_file_checks SET state = ?, reason = 'said later' WHERE sha256 = ? AND file_key NOT LIKE 'gate:%'")
          .run(state, sha256());
        assert.equal(set.changes > 0, true);
        const { status, said } = await download(who, id);
        assert.equal(status, 409);
        assert.deepEqual(
          [/waiting for/.test(said), /withheld/.test(said)],
          [state === 'pending', state === 'withheld']
        );
      });

    it('the lists can’t be read: the download stays in', async () => {
      const { who, free } = await start(mode);
      const film = SPOTS['a shot']!(free, inside());
      await passes(who, film);
      const id = await made(who, film);
      withholdTake(who, true);
      const { getStudioDb } = await import('../sqlite/studio-db');
      const { ADULT_HELD_KEY } = await import('../sqlite/adult-held');
      const broken = getStudioDb()
        .prepare("UPDATE kv SET json = 'not a list' WHERE key = ?")
        .run(ADULT_HELD_KEY);
      assert.equal(broken.changes > 0, true);
      assert.equal((await download(who, id)).status >= 409, true);
    });

    it('a Cut render, by its own queue: held later, read back from its record', async () => {
      const { who, free } = await start(mode);
      const film = SPOTS['the logo']!(free, inside());
      await passes(who, film);
      const { createCutRenderQueue } = await import('../film/cut-render-queue-server');
      const { id } = await createCutRenderQueueEntry(createCutRenderQueue(), who, film);
      // Another process's queue: only what was saved.
      let entry = await createCutRenderQueue().get(id);
      for (let tries = 0; tries < 200 && entry?.status !== 'done'; tries += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
        entry = await createCutRenderQueue().get(id);
      }
      assert.equal(entry?.status, 'done');
      const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
      const leaves = async () =>
        (await refuseHeldFilmDownload(who.userId, entry!.adultRefs, 'film', true))?.status ?? 200;
      assert.equal(await leaves(), 200);
      withholdTake(who, true);
      assert.equal(await leaves(), 409);
    });

    it('what the encode left out doesn’t hold the film', async () => {
      const { who, free } = await start(mode);
      const film = { ...SPOTS['an overlay']!(free, inside()), logo: { url: inside() } };
      await passes(who, film);
      const whole = await made(who, film);
      leftOut = { overlays: [0], logo: true };
      const without = await made(who, film);
      withholdTake(who, true);
      assert.deepEqual(
        [(await download(who, whole)).status, (await download(who, without)).status],
        [409, 200]
      );
    });

    it('its record lists what is inside by content; an answer doesn’t', async () => {
      const { who, free } = await start(mode);
      const film = SPOTS['a shot']!(free, inside());
      await passes(who, film);
      const id = await made(who, film);
      const { GET } = await import('../../app/api/film/assemble/route');
      const at = `http://castcut.test/api/film/assemble?jobId=${id}`;
      const answer = await (await GET(new Request(at, { headers: headers(who) }))).text();
      assert.equal(answer.includes(sha256()), false);
      const { getStudioDb } = await import('../sqlite/studio-db');
      const rows = JSON.stringify(getStudioDb().prepare('SELECT json FROM server_jobs').all());
      assert.equal(rows.includes(sha256()), true);
      // A film with nothing inside it has no such list.
      const { filmAssembleJobAdultRefs } = await import('../video/assemble-jobs');
      const plain = filmAssembleJobAdultRefs(await made(who, { shots: [free] }));
      assert.deepEqual(Object.keys(plain!), ['shots']);
    });

    for (const state of ['withheld', 'pending'] as const)
      it(`an editor package with it, ${state} later: its download stays in`, async () => {
        const { who, free } = await start(mode);
        const film = SPOTS['a shot']!(free, inside());
        await passes(who, film);
        const { GET, POST } = await import('../../app/api/film/export/route');
        const packed = async () => {
          const body = JSON.stringify({ recipe: { version: 1, ...film }, name: 'F' });
          const asked = new Request('http://castcut.test/api/film/export', {
            ...{ method: 'POST', headers: headers(who), body },
          });
          const { url } = (await (await POST(asked)).json()) as { url: string };
          return async () =>
            (await GET(new Request(`http://castcut.test${url}`, { headers: headers(who) }))).status;
        };
        const [first, second] = [await packed(), await packed()];
        assert.equal(await first(), 200);
        withholdTake(who, true, [TAKE], state);
        assert.equal(await second(), 409);
      });

    /** What the take was made from is recorded. */
    const takeNeedsMore = async (who: Who) => {
      const [owners, graphs, held] = await Promise.all([
        import('../sqlite/comfy-file-owners'),
        import('../sqlite/submitted-graphs'),
        import('../sqlite/adult-held'),
      ]);
      const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
      comfyFiles.set('the-source.png', picture('the source'));
      const job = { promptId: 'job-of-the-source' };
      owners.recordComfyFileOwner(file('the-source.png'), who.userId ?? '', 'output', job);
      const text = 'A nude woman, explicit.';
      graphs.recordSubmittedGraph({
        ...job,
        graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text } } },
      });
      held.recordAdultHeldDerived(who.userId, [{ url: view('the-source.png') }], [file(TAKE)]);
      // On record: nobody is in it. Enough before, and not for what it needs now.
      const { getStudioDb } = await import('../sqlite/studio-db');
      const { NOBODY_WHY } = await import('./server-verdict-server');
      getStudioDb()
        .prepare("UPDATE comfy_file_checks SET reason = ? WHERE sha256 = ? AND file_key LIKE 'gate:%'")
        .run(`asked=bare|${NOBODY_WHY}`, sha256());
    };
    const AGAIN = /something sent with it still needs the adult check\. Cut the film again to have it checked/;

    it('it still needs its check: the film stays, and says to cut it again', async () => {
      const { who, free } = await start(mode);
      const film = SPOTS['a shot']!(free, inside());
      await passes(who, film);
      const id = await made(who, film);
      assert.equal((await download(who, id)).status, 200, 'the control');
      await takeNeedsMore(who);
      for (let tries = 0; tries < 2; tries += 1) {
        const { status, said } = await download(who, id);
        assert.deepEqual([status, AGAIN.test(said), /waiting/.test(said)], [409, true, false]);
      }
    });

    it('cut again: its check runs, and the film goes once it passed', async () => {
      const { who, free } = await start(mode);
      const film = SPOTS['a shot']!(free, inside());
      await passes(who, film);
      const id = await made(who, film);
      await takeNeedsMore(who);
      const { setUntracedCheckDepsForTests, untracedChecksIdle } = await import(
        './untraced-file-check-server'
      );
      const asked: string[] = [];
      let answer = () => {};
      const answered = new Promise<void>(resolve => (answer = resolve));
      setUntracedCheckDepsForTests({
        classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
        ask: async image => {
          await answered;
          asked.push(image.split(',')[1]!);
          const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
          return { available: true, reply } as never;
        },
        askClip: async () => null,
        log: () => undefined,
      });
      const { refuseUntracedWaitingShots } = await import('./untraced-egress-server');
      const cut = async () =>
        (await refuseUntracedWaitingShots(film.shots, { userId: who.userId }))?.status ?? 200;
      assert.equal(await cut(), 409);
      // While that check runs, the first film waits for it.
      const { status, said } = await download(who, id);
      assert.deepEqual([status, /waiting/.test(said), AGAIN.test(said)], [409, true, false]);
      answer();
      await untracedChecksIdle();
      assert.equal(asked.includes(comfyFiles.get(TAKE)!.toString('base64')), true);
      assert.equal(await cut(), 200);
      assert.deepEqual(
        [(await download(who, id)).status, (await download(who, await made(who, film))).status],
        [200, 200]
      );
    });

    for (const seen of ['bare skin', 'nobody'] as const)
      for (const before of [false, true])
        it(`an answer that waits for a review (${seen}${before ? ', after a pass' : ''}) counts for that content by each way`, async () => {
          const { who, free } = await start(mode);
          const bytes = Buffer.from(comfyFiles.get(TAKE)!.map((byte, at) => (at < 5000 ? byte : byte ^ 1)));
          const { setUntracedCheckDepsForTests, untracedChecksIdle } = await import(
            './untraced-file-check-server'
          );
          let reads: 'clean' | 'adult' = before ? 'clean' : 'adult';
          setUntracedCheckDepsForTests({
            classify: async () => ({ flag: reads, score: reads === 'adult' ? 0.97 : 0.01 }) as never,
            ask: async (_image, skin) => {
              const someone = { people: 1, youngestAge: 30, ...(skin ? { bare: 'yes' } : {}) };
              const answer = seen === 'nobody' ? { people: 0, youngestAge: null } : someone;
              return { available: true, reply: { answer: 'yes', confidence: 95, ...answer } } as never;
            },
            askClip: async () => null,
            log: () => undefined,
          });
          const { setPictureCheckReadyForTests } = await import('./picture-check-ready-server');
          setPictureCheckReadyForTests(true);
          const { refuseUncheckedCloudUploadBytes } = await import('../gallery/adult-held-server');
          const assemble = await import('../../app/api/film/assemble/route');
          const pack = await import('../../app/api/film/export/route');
          const url = `data:image/png;base64,${bytes.toString('base64')}`;
          const film = SPOTS['a shot']!(free, url);
          const post = (at: string, body: object) =>
            new Request(`http://castcut.test${at}`, {
              ...{ method: 'POST', headers: headers(who), body: JSON.stringify(body) },
            });
          const packed = () => pack.POST(post('/api/film/export', { recipe: { version: 1, ...film }, name: 'F' }));
          const sent = async () => {
            const cloud = await refuseUncheckedCloudUploadBytes(
              post('/api/fal/upload', {}),
              new Uint8Array(bytes),
              'image/png',
              { userId: who.userId }
            );
            const encoded = await assemble.POST(post('/api/film/assemble', film));
            const all = [cloud?.status ?? 200, encoded.status, (await packed()).status];
            await untracedChecksIdle();
            return all;
          };
          let packageAt = '';
          if (before) {
            assert.deepEqual(await sent(), [200, 202, 200], 'the control');
            packageAt = ((await (await packed()).json()) as { url: string }).url;
          }
          const id = await made(who, film);
          if (before) assert.equal((await download(who, id)).status, 200, 'the control');

          reads = 'adult';
          comfyFiles.set('its-file.png', bytes);
          const job = { promptId: 'job-of-its-file' };
          const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
          const file = { filename: 'its-file.png', subfolder: '', type: 'output' };
          recordComfyFileOwner(file, who.userId ?? '', 'output', job);
          const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
          const text = 'a portrait in a garden';
          recordSubmittedGraph({
            ...job,
            graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text } } },
          });
          await leavesBy(who, view('its-file.png'));
          await untracedChecksIdle();
          assert.deepEqual(await leavesBy(who, view('its-file.png')), [], 'the file itself');

          try {
            await sent();
            assert.deepEqual(await sent(), [409, 409, 409]);
            assert.equal((await download(who, id)).status, 409);
            if (packageAt) {
              const asked = new Request(`http://castcut.test${packageAt}`, { headers: headers(who) });
              assert.equal((await pack.GET(asked)).status, 409);
            }
          } finally {
            setPictureCheckReadyForTests(null);
          }
        });

    for (const [spot, filmWith] of Object.entries(SPOTS))
      it(`${spot}, in a list written by an earlier version: the film isn't downloaded or kept, and says why`, async () => {
        const { who, free } = await start(mode);
        const film = filmWith(free, inside());
        await passes(who, film);
        const id = await made(who, film);
        await restart(id);
        // As an earlier version writes it.
        const { getStudioDb } = await import('../sqlite/studio-db');
        const { decodeJson, encodeJson } = await import('../sqlite/studio-db');
        const at = getStudioDb().prepare("SELECT json FROM server_jobs WHERE id = ?");
        const job = decodeJson<{ adultRefs: { contents?: string[] } }>(
          (at.get(id) as { json: string }).json
        )!;
        assert.equal(job.adultRefs.contents?.length, 1);
        delete job.adultRefs.contents;
        getStudioDb().prepare('UPDATE server_jobs SET json = ? WHERE id = ?').run(encodeJson(job), id);
        const { status, said } = await download(who, id);
        const why = (how: string, again: string) =>
          `This film can’t be checked before it is ${how}: it was made by an earlier version. Cut it again to ${again} it.`;
        assert.deepEqual([status, said.includes(why('downloaded', 'download'))], [409, true]);
        assert.equal(await renderLeaves(who, id), 409);
        const { keepFinishedFilm } = await import('../video/assemble-jobs');
        const kept = await keepFinishedFilm({
          ...{ jobId: id, entryId: 'kept-film', userId: who.userId },
          viewer: { userId: who.userId, all: true },
        });
        assert.deepEqual(kept, { ok: false, status: 409, error: why('kept', 'keep') });
      });

    it('guard: a film kept in the Gallery with its cut: it goes, and can be shared', async () => {
      const { who, free } = await start(mode);
      const film = SPOTS['the logo']!(free, inside());
      await passes(who, film);
      const { upsertGalleryEntries } = await import('../sqlite/gallery');
      upsertGalleryEntries(who.userId ?? '', [
        {
          ...{ id: 'old-film', promptId: 'film-old', prompt: 'a film', status: 'completed' },
          ...{ queuedAt: 1, completedAt: 2, images: [], cutRecipe: { version: 1, ...film } },
        } as never,
      ]);
      const { persistGalleryOriginalFile } = await import('../gallery/media-store');
      persistGalleryOriginalFile({
        ...{ userId: who.userId, entryId: 'old-film', buffer: picture('another film') },
        ...{ contentType: 'image/png', filename: 'old-film.png' },
      });
      const at = '/api/gallery/media/old-film?variant=original';
      await leavesBy(who, at, 'old-film');
      await pictureCheckAnswers();
      assert.deepEqual(
        (await leavesBy(who, at, 'old-film')).sort(),
        ['backup', 'bundle', 'cloud', 'film', 'page', 'review', 'zip']
      );
      const { POST } = await import('../../app/api/film/review/route');
      const shared = await POST(
        new Request('http://castcut.test/api/film/review', {
          ...{ method: 'POST', headers: headers(who), body: JSON.stringify({ entryId: 'old-film' }) },
        })
      );
      assert.equal(shared.status, 200);
    });

    it('a short address, held later: the download stays in', async () => {
      const { who, free } = await start(mode, true);
      const film = SPOTS['a shot']!(free, inside());
      await passes(who, film);
      const id = await made(who, film);
      assert.equal((await download(who, id)).status, 200);
      withholdTake(who, true);
      assert.equal((await download(who, id)).status, 409);
    });
  });

for (const state of ['withheld', 'pending'] as const)
  it(`${state} later on any list: the download stays in`, async () => {
    const { who, free } = await start('sign-in on');
    const film = SPOTS['a shot']!(free, inside());
    await passes(who, film);
    const id = await made(who, film);
    assert.equal((await download(who, id)).status, 200);
    withholdTake({ userId: 'someone-else' }, true, [TAKE], state);
    assert.equal((await download(who, id)).status, 409);
  });
