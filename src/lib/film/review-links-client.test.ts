import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { loadFilmReviews, stopFilmReview } from './review-links-client';

const realFetch = globalThis.fetch;
const answer = (status: number | 'no network', body: unknown = { error: 'no' }) => {
  globalThis.fetch = (async () => {
    if (status === 'no network') throw new TypeError('Failed to fetch');
    return Response.json(body, { status });
  }) as typeof fetch;
};
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('review links under a film', () => {
  for (const status of [500, 503, 404, 'no network'] as const) {
    it(`stopping one, ${status}: it is said to be on still`, async () => {
      answer(status);
      assert.equal(await stopFilmReview('t'), 'The link is still on. Try again.');
    });
    it(`the list, ${status}: said, never an empty list`, async () => {
      answer(status);
      assert.deepEqual(await loadFilmReviews('f'), { failed: 'Couldn’t check this film’s links.' });
    });
  }
  it('signed out: both say to sign in', async () => {
    answer(401);
    assert.match((await stopFilmReview('t'))!, /still on\. Sign in/);
    assert.match(((await loadFilmReviews('f')) as { failed: string }).failed, /Sign in/);
  });
  it('an answer that is no confirmation is not taken for one', async () => {
    answer(200, {});
    assert.ok(await stopFilmReview('t'));
    assert.ok('failed' in (await loadFilmReviews('f')));
  });
  it('confirmed: stopped; a film with no links has none', async () => {
    answer(200, { ok: true });
    assert.equal(await stopFilmReview('t'), null);
    answer(200, { reviews: [] });
    assert.deepEqual(await loadFilmReviews('f'), { reviews: [] });
  });
});
