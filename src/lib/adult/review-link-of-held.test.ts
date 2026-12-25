/**
 * A film with a copy of a held picture in it, and its review link: refused when it is asked for,
 * and a link that is already out stops, each time with the right reason. The films are made by the
 * server; the links are made and opened by their own routes, opened with no session.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it, mock } from 'node:test';
import {
  COMFY,
  MODES,
  SENDERS,
  TAKE,
  comfyFiles,
  picture,
  pictureCheckAnswers,
  sealRound,
  setUpExits,
  upload,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const post = (who: Who, path: string, body: unknown) =>
  new Request(`http://castcut.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
    body: JSON.stringify(body),
  });

/** Asks for the film; made: the entry it is kept as. */
async function film(who: Who, url: string): Promise<{ entryId?: string; status: number; error?: string }> {
  const { POST, GET } = await import('../../app/api/film/assemble/route');
  const entryId = randomUUID();
  const shots = [{ url, title: 'The shot', kind: 'still', holdSec: 1 }];
  const answer = await POST(
    post(who, '/api/film/assemble', {
      resolution: '480p',
      shots,
      keepAs: { entryId, filename: 'film.mp4', cutRecipe: { version: 1, shots } },
    })
  );
  const { job, error } = (await answer.json()) as { job?: { id: string }; error?: string };
  if (!job) return { status: answer.status, error };
  for (let i = 0; i < 600; i += 1) {
    const asked = await GET(
      new Request(`http://castcut.test/api/film/assemble?jobId=${job.id}`, {
        headers: who.cookie ? { cookie: who.cookie } : {},
      })
    );
    const now = ((await asked.json()) as { job: { status: string; error?: string; kept?: unknown } })
      .job;
    if (now.status === 'completed') {
      assert.ok(now.kept);
      return { status: answer.status, entryId };
    }
    if (now.status === 'error') return { status: answer.status, error: `the render: ${now.error}` };
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error('timed out');
}
/** A picture in this user's Gallery, as every shot of a cut is. */
async function inGallery(who: Who, url: string) {
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  const file = new URL(url, COMFY).searchParams;
  const image = { filename: file.get('filename')!, subfolder: '', type: file.get('type')! };
  upsertGalleryEntries(who.userId ?? '', [
    {
      id: 'the-shot',
      promptId: 'job-of-the-shot',
      prompt: 'a shot',
      status: 'completed',
      queuedAt: 1,
      completedAt: 2,
      comfyUrl: COMFY,
      images: [image],
    } as never,
  ]);
}
/** The film of a picture whose own check has read clean. */
async function filmOf(who: Who, url: string): Promise<string> {
  await inGallery(who, url);
  await film(who, url);
  await pictureCheckAnswers();
  const made = await film(who, url);
  assert.ok(made.entryId, made.error);
  return made.entryId;
}
async function link(who: Who, entryId: string) {
  const { POST } = await import('../../app/api/film/review/route');
  const answer = await POST(post(who, '/api/film/review', { entryId, title: 'A film', days: 1 }));
  const body = (await answer.json()) as { review?: { token: string }; error?: string };
  return { status: answer.status, token: body.review?.token, error: body.error };
}
async function open(token: string): Promise<[number, number, string | undefined]> {
  const context = { params: Promise.resolve({ token }) };
  const page = await import('../../app/api/review/[token]/route');
  const video = await import('../../app/api/review/[token]/video/route');
  const url = `http://castcut.test/api/review/${token}`;
  const info = await page.GET(new Request(url), context);
  const played = await video.GET(new Request(`${url}/video`), context);
  return [info.status, played.status, ((await info.json()) as { error?: string }).error];
}
async function forgetAnswers() {
  (await import('./untraced-egress-server')).resetUntracedReviewAnswersForTests();
}
const WITHHELD = 'This film is withheld and can no longer be shared.';

for (const mode of MODES) {
  describe(`a film with a copy of a held picture, and its review link (${mode})`, () => {
    const copyOfTake = async (who: Who) =>
      view(await upload(who, 'copy.png', comfyFiles.get(TAKE)!), 'input');

    it('a copy of the take: the film is refused when it is asked for, as withheld', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const url = await copyOfTake(who);
      await film(who, url);
      await pictureCheckAnswers();
      withholdTake(who, true);
      const refused = await film(who, url);
      assert.equal(refused.status, 409);
      assert.match(refused.error!, /The shot/, 'names it');
      assert.match(refused.error!, /adult check/);
      assert.doesNotMatch(refused.error!, /waiting for/);
    });

    for (const sealed of [true, false]) {
      it(`a copy of the take, ${sealed ? 'one way' : 'the other way'} its hold gets its hash: no new link, and the one that is out stops`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const entryId = await filmOf(who, await copyOfTake(who));
        const { token, error } = await link(who, entryId);
        assert.ok(token, error);
        assert.deepEqual((await open(token)).slice(0, 2), [200, 200]);
        withholdTake(who, sealed);
        if (!sealed) await sealRound(who);
        const again = await link(who, entryId);
        assert.equal(again.status, 409);
        assert.doesNotMatch(again.error!, /waiting for/);
        const { REVIEW_SHARE_ANSWER_MS } = await import('./untraced-egress-server');
        const later = Date.now() + REVIEW_SHARE_ANSWER_MS;
        const clock = mock.method(Date, 'now', () => later);
        try {
          assert.deepEqual(await open(token), [410, 410, WITHHELD]);
        } finally {
          clock.mock.restore();
        }
      });
    }

    it('a cut-out of the take, the link made, then the take withheld: the link stops', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const cutOut = await upload(who, 'cut-out.png', picture('a cut-out'), view(TAKE));
      const made = await SENDERS['the queue'](who, cutOut);
      const token = (await link(who, await filmOf(who, made!.url))).token!;
      assert.deepEqual((await open(token)).slice(0, 2), [200, 200]);
      withholdTake(who, false);
      assert.deepEqual(await open(token), [410, 410, WITHHELD]);
      const refused = await film(who, made!.url);
      assert.equal(refused.status, 409);
    });

    it('a shot waiting for its check is still said as waiting; a clean film plays', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const entryId = await filmOf(who, await copyOfTake(who));
      const token = (await link(who, entryId)).token!;
      assert.deepEqual((await open(token)).slice(0, 2), [200, 200]);
      withholdTake(who, true, [TAKE], 'pending');
      await forgetAnswers();
      const [page, video, error] = await open(token);
      assert.deepEqual([page, video], [409, 409]);
      assert.match(error!, /waiting for the picture check/);
    });

    it('a missing shot is answered as before: by the render, not as withheld', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, true);
      const { refuseUntracedWaitingShots } = await import('./untraced-egress-server');
      const gone = [{ url: view('gone.png'), title: 'Gone' }];
      assert.equal(await refuseUntracedWaitingShots(gone, { userId: who.userId }), null);
    });
  });
}
