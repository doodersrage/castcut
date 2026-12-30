/**
 * An episode on its way out of the app: the short it was cut from, opened again, its films, their
 * downloads, the ZIPs, the page's package and its review link. Each with a picture that is
 * withheld, one that waits for its check, one made from a withheld picture, and a crop that names
 * its still. The same episode goes before the mark and stays after it, asked for again or made
 * already. The server's own routes and the page's own steps; made-up pictures only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import type { FilmPlaylistShot } from '../media/kind';
import {
  COMFY,
  MODES,
  SENDERS,
  TAKE,
  comfyFiles,
  picture,
  pictureCheckAnswers,
  setUpExits,
  upload,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

/* ---- the episode ---- */

type Pages = {
  snapshot: typeof import('../day/episode-snapshot');
  series: typeof import('../play/series');
  planner: typeof import('../day/planner');
  media: typeof import('../film/cut-media');
  recipe: typeof import('../video/cut-recipe');
};
let page: Pages;
let reviewAnswers: typeof import('./untraced-egress-server').resetUntracedReviewAnswersForTests;
before(async () => {
  page = {
    snapshot: await import('../day/episode-snapshot'),
    series: await import('../play/series'),
    planner: await import('../day/planner'),
    media: await import('../film/cut-media'),
    recipe: await import('../video/cut-recipe'),
  };
  reviewAnswers = (await import('./untraced-egress-server')).resetUntracedReviewAnswersForTests;
});

const slots = [
  { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
] as DayToolCache['slots'];

/** The season with this episode in it, as the page stores it and reads it back. */
function seasonOf(imageUrl: string, promptId?: string) {
  const day = page.snapshot.dayEpisodeSnapshot({
    slots,
    dayLength: 1,
    stills: [{ slotId: 'morning', status: 'completed', imageUrl, promptId }] as never,
  });
  const { store } = page.series.addSeriesEpisode(
    { version: 1, series: [] },
    { characterId: 'made-up', filename: 'film.mp4', day, now: 1 }
  );
  return page.series.normalizePlaySeriesStore(JSON.parse(JSON.stringify(store)));
}
/** The board of its short, opened again from the episode. */
function openedAgain(imageUrl: string, promptId?: string): Partial<DayToolCache> {
  return page.snapshot.reopenEpisodeDayPatch({
    day: { slots: [], stills: [] } as never,
    castId: 'made-up',
    activeCastId: 'made-up',
    snapshot: seasonOf(imageUrl, promptId).series[0]!.episodes[0]!.day!,
    label: 'Season 1, episode 1',
  });
}
function shotsOf(imageUrl: string, promptId?: string): FilmPlaylistShot[] {
  const board = openedAgain(imageUrl, promptId);
  const shots = page.planner.dayWatchPlaylist(board.stills, board.slots, 1);
  assert.equal(shots.length, 1, 'the episode has its shot');
  return shots;
}

/**
 * What an episode is made of: its shots, and the address its picture has in the app (a crop's own
 * upload, for the ways out that go by address).
 */
type Episode = { shots: FilmPlaylistShot[]; url: string; promptId?: string };
const named = (url: string, promptId?: string): Episode => ({
  shots: shotsOf(url, promptId),
  url,
  promptId,
});
const PICTURES: Record<
  string,
  { of: (who: Who) => Promise<Episode>; mark: 'withheld' | 'pending' }
> = {
  'a withheld picture': {
    of: async () => named(view(TAKE), 'job-of-the-take'),
    mark: 'withheld',
  },
  'a picture waiting for its check': {
    of: async () => named(view(TAKE), 'job-of-the-take'),
    mark: 'pending',
  },
  'a picture made from a withheld one': {
    of: async who => {
      const input = await upload(who, 'made-from.png', picture('a cut-out'), view(TAKE));
      const made = await SENDERS['the queue'](who, input);
      assert.ok(made);
      return named(made.url, made.promptId);
    },
    mark: 'withheld',
  },
  'a crop that names its still': {
    // A still with no job of its own on the board: the crop is known by its still's address alone.
    of: async who => {
      const bytes = picture('a crop');
      const crop = `data:image/png;base64,${bytes.toString('base64')}`;
      const [shot] = shotsOf(view(TAKE));
      const input = await upload(who, 'crop.png', bytes, view(TAKE));
      return { shots: [page.media.framedStill(shot!, crop)], url: view(input, 'input') };
    },
    mark: 'withheld',
  },
};

/* ---- the ways out ---- */

const ASKED_AT = 'http://castcut.test';
const headersOf = (who: Who): Record<string, string> => ({
  'content-type': 'application/json',
  ...(who.cookie ? { cookie: who.cookie } : {}),
});
const request = (who: Who, path: string, body?: unknown) =>
  new Request(`${ASKED_AT}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: headersOf(who),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
async function until<T>(ask: () => Promise<T | null>): Promise<T> {
  for (let i = 0; i < 1200; i += 1) {
    const found = await ask();
    if (found) return found;
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('timed out');
}
/** What the page's own `fetch` reaches: the app's routes, as this user. */
const pageFetch = (who: Who): typeof fetch =>
  (async (input: string, init?: RequestInit) => {
    const asked = new Request(new URL(input, ASKED_AT), { ...init, headers: headersOf(who) });
    const path = new URL(asked.url).pathname;
    if (path === '/api/adult-check/held') {
      return (await import('../../app/api/adult-check/held/route')).POST(asked);
    }
    if (path === '/api/comfyui/view') {
      return (await import('../../app/api/comfyui/view/route')).GET(asked);
    }
    throw new Error(`the page asked for ${path}`);
  }) as typeof fetch;

/** Asked for: `later` gives what was made, whenever it is fetched. */
type Out = { refused?: string; later?: () => Promise<boolean> };
type Exit = (who: Who, episode: Episode) => Promise<Out>;
const went = async (response: Response | Promise<Response>): Promise<boolean> => {
  const answer = await response;
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (answer.status === 200) {
    assert.ok(bytes.length > 0);
    return true;
  }
  assert.ok([409, 410].includes(answer.status), `${answer.status} ${bytes.toString('utf8', 0, 300)}`);
  return false;
};
const said = (answer: Response, body: unknown): Out => {
  assert.equal(answer.status, 409, JSON.stringify(body));
  return { refused: (body as { error: string }).error };
};

type Film = { entryId: string; job: string };
/** The episode's film, made by the server and kept in the Gallery; or why not. */
async function film(who: Who, shots: FilmPlaylistShot[]): Promise<Film | Out> {
  const { POST, GET } = await import('../../app/api/film/assemble/route');
  const entryId = randomUUID();
  // The shots the kept record can name. A crop's own bytes are never kept; the film still says
  // what else it plays, so that it is known by that and by what the server keeps of the crop.
  const recipe = page.recipe.cutRecipeFrom({ shots });
  const cutRecipe = recipe.shots.length
    ? recipe
    : { ...recipe, shots: [{ url: view('another.png'), title: 'Another', kind: 'still' }] };
  const answer = await POST(
    request(who, '/api/film/assemble', {
      resolution: '480p',
      shots,
      keepAs: { entryId, filename: 'film.mp4', cutRecipe },
    })
  );
  const body = (await answer.json()) as { job?: { id: string } };
  if (!body.job) return said(answer, body);
  const job = body.job.id;
  const done = await until(async () => {
    const now = await GET(request(who, `/api/film/assemble?jobId=${job}`));
    const state = (
      (await now.json()) as { job: { status: string; error?: string; kept?: unknown } }
    ).job;
    return ['completed', 'error'].includes(state.status) ? state : null;
  });
  assert.ok(done.kept, done.error ?? 'not kept');
  return { entryId, job };
}
const isFilm = (made: Film | Out): made is Film => 'entryId' in made;
const keptUrl = (entryId: string) => `/api/gallery/media/${entryId}?variant=original`;
/** A way out of the finished film: refused with the film when that isn't made. */
const ofTheFilm =
  (exit: (who: Who, made: Film) => Promise<Out>): Exit =>
  async (who, episode) => {
    const made = await film(who, episode.shots);
    return isFilm(made) ? exit(who, made) : made;
  };
const cutPackage =
  (full: boolean): Exit =>
  async (who, episode) => {
    const { buildCutPackage } = await import('../film/cut-package-client');
    const { adultHeldIndexFromEntries } = await import('../gallery/adult-check');
    const board = openedAgain(episode.url, episode.promptId);
    // The server's answer counts here.
    const make = () =>
      buildCutPackage({
        cut: {
          options: {
            shotEdits: { shots: { 'day:morning': { pin: { url: episode.url, kind: 'still', at: 1 } } } },
          },
        } as never,
        short: { script: { id: 's', name: 'Made up' }, scenes: [], cast: [], board } as never,
        name: 'Made up',
        full,
        fetcher: pageFetch(who),
        heldIndex: adultHeldIndexFromEntries([]),
      });
    try {
      const built = await make();
      assert.equal(built.packed, full ? 1 : 0);
    } catch (error) {
      return { refused: (error as Error).message };
    }
    return {
      later: () =>
        make().then(
          () => true,
          () => false
        ),
    };
  };

const EXITS: Record<string, Exit> = {
  'the film’s download': ofTheFilm(async (who, { job }) => {
    const { GET } = await import('../../app/api/film/assemble/route');
    return {
      later: () => went(GET(request(who, `/api/film/assemble?jobId=${job}&download=1`))),
    };
  }),
  'a Cut render': async (who, { shots }) => {
    const { POST, GET } = await import('../../app/api/cut/renders/route');
    const answer = await POST(
      request(who, '/api/cut/renders', {
        label: 'A film',
        filename: 'film',
        request: { resolution: '480p', shots },
      })
    );
    const body = (await answer.json()) as { render?: { id: string } };
    if (!body.render) return said(answer, body);
    await (await import('../film/cut-render-queue-server')).cutRenderQueue().idle();
    const path = `/api/cut/renders?id=${body.render.id}&download=film`;
    return { later: () => went(GET(request(who, path))) };
  },
  'the editor project': async (who, { shots }) => {
    const { POST } = await import('../../app/api/cut/export-project/route');
    const ask = () =>
      POST(request(who, '/api/cut/export-project', { name: 'A film', shots: shots.map(timed) }));
    const answer = await ask();
    if (answer.status !== 200) return said(answer, await answer.json());
    await answer.arrayBuffer();
    return { later: () => went(ask()) };
  },
  'the editor package': async (who, { shots }) => {
    const { POST, GET } = await import('../../app/api/film/export/route');
    const answer = await POST(
      request(who, '/api/film/export', { name: 'A film', recipe: { version: 1, shots } })
    );
    const body = (await answer.json()) as { url?: string };
    if (!body.url) return said(answer, body);
    return { later: () => went(GET(request(who, body.url!))) };
  },
  'a Gallery ZIP with the film': ofTheFilm(async (who, { entryId }) => {
    const { POST } = await import('../../app/api/gallery/archive/route');
    const { readGalleryArchiveJob } = await import('../gallery/archive-job');
    const { readGalleryEntryById } = await import('../sqlite/gallery');
    const { GET } = await import('../../app/api/gallery/archive/[jobId]/download/route');
    const kept = readGalleryEntryById(who.userId ?? '', entryId);
    assert.ok(kept);
    const answer = await POST(request(who, '/api/gallery/archive', { entries: [kept] }));
    const body = (await answer.json()) as { jobId?: string };
    if (!body.jobId) return said(answer, body);
    const jobId = body.jobId;
    const done = await until(async () => {
      const job = readGalleryArchiveJob(jobId);
      return job && ['ready', 'error'].includes(job.status) ? job : null;
    });
    if (!done.imageCount) return { refused: done.message ?? done.status };
    const context = { params: Promise.resolve({ jobId }) };
    return {
      later: () => went(GET(request(who, `/api/gallery/archive/${jobId}/download`), context)),
    };
  }),
  'the page’s package, addresses only': cutPackage(false),
  'the page’s package with its media': cutPackage(true),
  'the film’s review link': ofTheFilm(async (who, { entryId }) => {
    const { POST } = await import('../../app/api/film/review/route');
    const answer = await POST(
      request(who, '/api/film/review', { entryId, title: 'A film', days: 1 })
    );
    const body = (await answer.json()) as { review?: { token: string } };
    if (!body.review) return said(answer, body);
    const { token } = body.review;
    const { GET } = await import('../../app/api/review/[token]/video/route');
    const context = { params: Promise.resolve({ token }) };
    return {
      later: async () => {
        reviewAnswers();
        return went(GET(new Request(`${ASKED_AT}/api/review/${token}/video`), context));
      },
    };
  }),
  'the film cut into the season’s reel': ofTheFilm(async (who, { entryId }) => {
    const { POST } = await import('../../app/api/cut/renders/route');
    const reel = async () => {
      const shot = { url: keptUrl(entryId), entryId, title: 'Episode 1', kind: 'clip' };
      return POST(
        request(who, '/api/cut/renders', {
          label: 'Season',
          filename: 'season',
          request: { resolution: '480p', shots: [shot] },
        })
      );
    };
    const answer = await reel();
    const body = (await answer.json()) as { render?: { id: string } };
    if (!body.render) return said(answer, body);
    await (await import('../film/cut-render-queue-server')).cutRenderQueue().idle();
    const { GET } = await import('../../app/api/cut/renders/route');
    const path = `/api/cut/renders?id=${body.render.id}&download=film`;
    return { later: () => went(GET(request(who, path))) };
  }),
};
const timed = (shot: FilmPlaylistShot) => ({ ...shot, fromSec: 0, durSec: 1 });

/** Asked until the pictures' own checks have run: the first ask starts them. */
async function goes(exit: Exit, who: Who, episode: Episode): Promise<() => Promise<boolean>> {
  let out = await exit(who, episode);
  for (let tries = 0; tries < 3 && !out.later; tries += 1) {
    await pictureCheckAnswers();
    out = await exit(who, episode);
  }
  assert.ok(out.later, `it goes while nothing is held: ${out.refused}`);
  assert.equal(await out.later(), true, 'and is handed over');
  return out.later;
}
/** A picture in this user's Gallery, as every shot of a short is; no mark on it. */
async function inGallery(who: Who, id: string, filename: string): Promise<void> {
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  upsertGalleryEntries(who.userId ?? '', [
    {
      id,
      promptId: `job-of-${id}`,
      prompt: 'a table',
      status: 'completed',
      queuedAt: 1,
      completedAt: 2,
      comfyUrl: COMFY,
      images: [{ filename, subfolder: '', type: 'output' }],
    } as never,
  ]);
}
/** This user's Gallery: the take, and another picture (which a kept film's record names). */
async function start(mode: (typeof MODES)[number]): Promise<Who> {
  const who = userOf(mode);
  await pictureCheckAnswers();
  comfyFiles.set('another.png', picture('another'));
  await inGallery(who, 'another', 'another.png');
  await inGallery(who, 'the-take', TAKE);
  return who;
}

after(async () => {
  const { cutRenderQueue } = await import('../film/cut-render-queue-server');
  await cutRenderQueue().idle();
});

for (const mode of MODES) {
  describe(`an episode on its way out (${mode})`, () => {
    for (const [way, exit] of Object.entries(EXITS)) {
      for (const [which, { of, mark }] of Object.entries(PICTURES)) {
        it(`${way}: ${which}`, async () => {
          const who = await start(mode);
          const episode = await of(who);
          const later = await goes(exit, who, episode);
          withholdTake(who, true, [TAKE], mark);
          // The editor package is handed over once: made again first where it was taken.
          if (way !== 'the editor package') assert.equal(await later(), false, 'made before');
          const again = await exit(who, episode);
          assert.ok(!again.later, 'asked for again');
          assert.match(again.refused!, /can.t leave|adult check|waiting for/);
        });
      }

      it(`${way}: a clean one goes while another is withheld`, async () => {
        const who = await start(mode);
        withholdTake(who, true);
        const input = await upload(who, 'clean.png', picture('clean'));
        const made = await SENDERS['the queue'](who, input);
        assert.ok(made);
        await goes(exit, who, named(made.url, made.promptId));
      });
    }

    for (const [which, { of, mark }] of Object.entries(PICTURES)) {
      it(`the editor package, made and not yet downloaded: ${which}`, async () => {
        const who = await start(mode);
        const { shots } = await of(who);
        const exit = EXITS['the editor package']!;
        await goes(exit, who, { shots, url: '' });
        const made = await exit(who, { shots, url: '' });
        assert.ok(made.later);
        withholdTake(who, true, [TAKE], mark);
        assert.equal(await made.later(), false);
      });

      it(`a film recorded in the page, and “Previously on”: ${which}`, async () => {
        const who = await start(mode);
        const episode = await of(who);
        const { refuseServerHeldFilmShots } = await import('../video/assemble');
        const recap = page.series.previouslyOnShots(
          seasonOf(episode.url, episode.promptId),
          'made-up',
          'Made Up'
        );
        assert.equal(recap.length, 1);
        const record = async () => {
          const real = globalThis.fetch;
          const asPage = pageFetch(who);
          globalThis.fetch = ((input: string, init?: RequestInit) =>
            typeof input === 'string' && input.startsWith('/')
              ? asPage(input, init)
              : real(input, init)) as typeof fetch;
          try {
            await refuseServerHeldFilmShots(recap);
            return null;
          } catch (error) {
            return (error as Error).message;
          } finally {
            globalThis.fetch = real;
          }
        };
        await record();
        await pictureCheckAnswers();
        assert.equal(await record(), null, 'it goes while nothing is held');
        withholdTake(who, true, [TAKE], mark);
        assert.match((await record())!, /can.t leave|adult check|waiting for/);
      });
    }

    it('opened again, its board shows no withheld picture', async () => {
      const who = await start(mode);
      const [shot] = shotsOf(view(TAKE), 'job-of-the-take');
      const shown = async () => (await pageFetch(who)(shot!.url)).status;
      assert.equal(await shown(), 200);
      withholdTake(who, true);
      assert.equal(await shown(), 404);
    });
  });
}
