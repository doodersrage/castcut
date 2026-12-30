/**
 * A still framed closer in the page goes into a film as the crop's own bytes. It says what it was
 * cut from (`cutFrom`), and is held while that is; its bytes get a check of their own. Each way
 * out by its own route.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  MODES,
  TAKE,
  carries,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const request = (who: Who, path: string, body?: unknown) =>
  new Request(`http://castcut.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const crop = (text = 'a crop') => `data:image/png;base64,${picture(text).toString('base64')}`;
type Shot = { url: string; entryId?: string; cutFrom?: string };
const shotOf = (shot: Shot) => ({
  title: 'The shot',
  kind: 'still',
  holdSec: 1,
  fromSec: 0,
  durSec: 1,
  ...shot,
});

type Answer = { status: number; said: string; later?: () => Promise<Response>; entryId?: string };
const answerOf = async (response: Response): Promise<[number, unknown]> => [
  response.status,
  (await response.json().catch(() => ({}))) as unknown,
];
async function until<T>(ask: () => Promise<T | null>): Promise<T> {
  for (let i = 0; i < 600; i += 1) {
    const found = await ask();
    if (found) return found;
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error('timed out');
}

/** Each way out: asked for; `later`: what was made, fetched then. */
const EXITS: Record<string, (who: Who, shot: Shot) => Promise<Answer>> = {
  film: async (who, shot) => {
    const { POST, GET } = await import('../../app/api/film/assemble/route');
    const entryId = randomUUID();
    const [status, body] = await answerOf(
      await POST(
        request(who, '/api/film/assemble', {
          resolution: '480p',
          shots: [shotOf(shot)],
          keepAs: {
            entryId,
            filename: 'film.mp4',
            // As the page keeps it: the whole still, by its address.
            cutRecipe: {
              version: 1,
              shots: [{ url: view('another.png'), title: 'The shot', kind: 'still' }],
            },
          },
        })
      )
    );
    const { job, error } = body as { job?: { id: string }; error?: string };
    if (!job) return { status, said: error ?? '' };
    const path = `/api/film/assemble?jobId=${job.id}`;
    const done = await until(async () => {
      const [, now] = await answerOf(await GET(request(who, path)));
      const state = (now as { job: { status: string; error?: string; kept?: unknown } }).job;
      return state.status === 'completed' || state.status === 'error' ? state : null;
    });
    assert.ok(done.kept, done.error ?? 'not kept');
    return {
      status,
      said: '',
      entryId,
      later: () => GET(request(who, `${path}&download=1`)),
    };
  },
  'Cut render': async (who, shot) => {
    const { POST, GET } = await import('../../app/api/cut/renders/route');
    const [status, body] = await answerOf(
      await POST(
        request(who, '/api/cut/renders', {
          label: 'A film',
          filename: 'film',
          request: { resolution: '480p', shots: [shotOf(shot)] },
        })
      )
    );
    const { render, error } = body as { render?: { id: string }; error?: string };
    if (!render) return { status, said: error ?? '' };
    const { cutRenderQueue } = await import('../film/cut-render-queue-server');
    await cutRenderQueue().idle();
    return {
      status,
      said: '',
      later: () => GET(request(who, `/api/cut/renders?id=${render.id}&download=film`)),
    };
  },
  'editor project': async (who, shot) => {
    const { POST } = await import('../../app/api/cut/export-project/route');
    const ask = () =>
      POST(request(who, '/api/cut/export-project', { shots: [shotOf(shot)], name: 'A film' }));
    const response = await ask();
    if (response.status === 200) {
      await response.arrayBuffer();
      return { status: 200, said: '', later: ask };
    }
    const [status, body] = await answerOf(response);
    return { status, said: (body as { error?: string }).error ?? '' };
  },
  'editor package': async (who, shot) => {
    const { POST, GET } = await import('../../app/api/film/export/route');
    const [status, body] = await answerOf(
      await POST(
        request(who, '/api/film/export', {
          recipe: { version: 1, shots: [shotOf(shot)] },
          name: 'A film',
        })
      )
    );
    const { url, error } = body as { url?: string; error?: string };
    return { status, said: error ?? '', ...(url ? { later: () => GET(request(who, url)) } : {}) };
  },
};

const IDS = {
  'its job’s id': 'job-of-the-take',
  'a close-up’s id': 'morning-face',
  'its entry’s id': 'the-take',
  'no id': undefined,
} as const;

for (const mode of MODES) {
  describe(`a framed still on its way out (${mode})`, () => {
    for (const [name, exit] of Object.entries(EXITS)) {
      it(`${name}: held with what it was cut from`, async () => {
        for (const state of ['pending', 'withheld'] as const) {
          const who = userOf(mode);
          await pictureCheckAnswers();
          withholdTake(who, true, [TAKE], state);
          for (const [which, entryId] of Object.entries(IDS)) {
            const { status, said } = await exit(who, { url: crop(), entryId, cutFrom: view(TAKE) });
            assert.equal(status, 409, `${state}, ${which}`);
            assert.match(said, /can't leave|adult check/);
          }
        }
      });

      it(`${name}: held by the id that names the take`, async () => {
        for (const state of ['pending', 'withheld'] as const) {
          const who = userOf(mode);
          await pictureCheckAnswers();
          withholdTake(who, true, [TAKE], state);
          for (const entryId of ['job-of-the-take', 'the-take']) {
            assert.equal((await exit(who, { url: crop(), entryId })).status, 409, `${state} ${entryId}`);
          }
        }
      });

      it(`${name}: its own bytes are checked`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers(carries('flagged'));
        const { untracedChecksIdle } = await import('./untraced-file-check-server');
        for (const [which, entryId] of Object.entries({ ...IDS, other: 'another-job' })) {
          for (const cutFrom of [undefined, view(TAKE), '/api/gallery/media/not-here']) {
            const url = crop(`flagged ${which} ${cutFrom}`);
            const first = await exit(who, { url, entryId, cutFrom });
            assert.equal(first.status, 409, `${which} ${cutFrom}`);
            assert.match(first.said, /1 framed still, text card or logo is waiting for the picture/);
            await untracedChecksIdle();
            const then = await exit(who, { url, entryId, cutFrom });
            assert.equal(then.status, 409);
            assert.doesNotMatch(then.said, /waiting for/, 'its check withheld it');
          }
        }
      });

      for (const state of ['pending', 'withheld'] as const) {
        for (const which of ['its job’s id', 'a close-up’s id', 'no id'] as const) {
          it(`${name}: a clean one goes, and stays once its take is ${state} (${which})`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            // The take's own check runs at the first ask.
            const shot = { url: crop(), entryId: IDS[which], cutFrom: view(TAKE) };
            await exit(who, shot);
            await pictureCheckAnswers();
            const made = await exit(who, shot);
            assert.ok(made.later, made.said);
            withholdTake(who, true, [TAKE], state);
            assert.equal((await made.later()).status, 409);
          });
        }
      }
    }

    for (const [state, which] of [
      ['pending', 'a close-up’s id'],
      ['withheld', 'a close-up’s id'],
      ['pending', 'no id'],
      ['withheld', 'no id'],
    ] as const) {
      it(`a review link: none for a film kept with one ${state} since (${which}), and the one out stops`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const { upsertGalleryEntries } = await import('../sqlite/gallery');
        upsertGalleryEntries(who.userId ?? '', [
          {
            id: 'another',
            promptId: 'another-job',
            status: 'completed',
            images: [{ filename: 'another.png', subfolder: '', type: 'output' }],
          } as never,
        ]);
        // The whole still the film names isn't in ComfyUI any more: its check passed before it went.
        const owners = await import('../sqlite/comfy-file-owners');
        const { stillPassed } = await import('./clean-stills-harness');
        const { adultFileKey } = await import('../gallery/adult-check');
        const whole = { filename: 'another.png', subfolder: '', type: 'output' };
        stillPassed(owners, adultFileKey(whole)!, 'a-hash');
        const shot = { url: crop(), entryId: IDS[which], cutFrom: view(TAKE) };
        const first = await EXITS.film!(who, shot);
        await pictureCheckAnswers();
        const entryId = first.entryId ?? (await EXITS.film!(who, shot)).entryId;
        assert.ok(entryId);
        const { POST } = await import('../../app/api/film/review/route');
        const link = async () =>
          answerOf(
            await POST(request(who, '/api/film/review', { entryId, title: 'A film', days: 1 }))
          );
        const [status, body] = await link();
        const token = (body as { review?: { token: string } }).review?.token;
        assert.ok(token, `${status} ${JSON.stringify(body)}`);
        const video = await import('../../app/api/review/[token]/video/route');
        const play = async () =>
          (
            await video.GET(new Request(`http://castcut.test/api/review/${token}/video`), {
              params: Promise.resolve({ token }),
            })
          ).status;
        const { resetUntracedReviewAnswersForTests } = await import('./untraced-egress-server');
        assert.equal(await play(), 200);
        withholdTake(who, true, [TAKE], state);
        resetUntracedReviewAnswersForTests();
        assert.equal((await link())[0], 409, state);
        assert.ok([409, 410].includes(await play()), state);
        // What it was cut from is told by the link list, not written in the film's own record.
        const { readGalleryEntryById } = await import('../sqlite/gallery');
        const kept = readGalleryEntryById(who.userId ?? '', entryId);
        assert.ok(kept?.cutRecipe);
        assert.doesNotMatch(JSON.stringify(kept), /cutFrom|a-take/);
      });
    }
  });
}

describe('what the page sends of a framed still', () => {
  it('names what it was cut from, and the server reads it of an inline picture only', async () => {
    const { framedStill } = await import('../film/cut-media');
    const { parseFilmPlaylistShots } = await import('../video/film-shot-parse');
    const shot = { url: view(TAKE), kind: 'still' as const, title: 'a' };
    const framed = framedStill(shot, 'data:image/jpeg;base64,AA');
    assert.equal(framed.cutFrom, view(TAKE));
    assert.equal(parseFilmPlaylistShots([framed])[0]?.cutFrom, view(TAKE));
    assert.equal(parseFilmPlaylistShots([{ ...shot, cutFrom: 'x' }])[0]?.cutFrom, undefined);
    assert.equal(framedStill({ ...shot, url: 'data:a' }, 'data:b').cutFrom, undefined);
  });

  it('the kept recipe never has it', async () => {
    const { cutRecipeFrom } = await import('../video/cut-recipe');
    const shot = { url: view(TAKE), kind: 'still' as const, title: 'a', cutFrom: view(TAKE) };
    assert.doesNotMatch(JSON.stringify(cutRecipeFrom({ shots: [shot] } as never)), /cutFrom/);
  });
});
