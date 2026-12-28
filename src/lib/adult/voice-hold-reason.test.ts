/**
 * What a refusal says when a shot is held only because the clip its voice came from is
 * (voice-hold-reason-server.ts): its owner is told so, and what to do; anyone else, and any other
 * or further reason, gets the general words.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  COMFY,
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

const WAITING =
  "1 shot (Talk) is waiting: its voice comes from a clip the adult check hasn't passed yet. " +
  'It can leave by itself once that clip passes. Or choose another clip under Cast → Voice and make this shot again. ' +
  'Or take it out of the cut.';
const WITHHELD =
  "1 shot (Talk) can't leave: its voice comes from a clip the adult check withheld. " +
  'Choose another clip under Cast → Voice and make this shot again. Or take it out of the cut.';

async function own(who: Who, filename: string, type: string, promptId?: string): Promise<void> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner(
    { filename, subfolder: '', type },
    who.userId ?? '',
    type === 'input' ? 'upload' : 'output',
    promptId ? { promptId } : undefined
  );
}

/** A voice clip cut from the take, kept as Cast → Voice keeps one. */
async function voiceOfTake(who: Who): Promise<string> {
  const bytes = picture('a voice clip');
  const name = `castcut-voice-anchor-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.mp4`;
  comfyFiles.set(name, bytes);
  await own(who, name, 'input');
  const { linkToolOutput } = await import('./tool-output-server');
  linkToolOutput(who.userId, { url: view(TAKE), bytes: comfyFiles.get(TAKE)!, readFrom: null }, [
    { filename: name, subfolder: '', type: 'input' },
  ]);
  return name;
}

/** A talking clip, from a job that loads the voice clip and a still. */
async function talkingClip(who: Who, voice: string, still = 'still.png'): Promise<string> {
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  const { runComfyUtilityGraph } = await import('../comfyui/comfy-utility-graph-server');
  if (!comfyFiles.has(still)) comfyFiles.set(still, picture(still));
  await own(who, still, 'output', `job-of-${still}`);
  const { result } = await runAsComfyOwner(who.userId ?? '', () =>
    runComfyUtilityGraph<{ filename: string }>({
      baseUrl: COMFY,
      label: 'a talking clip',
      timeoutMs: 9000,
      prompt: {
        '1': { class_type: 'LoadVideo', inputs: { file: voice } },
        '2': { class_type: 'LoadImage', inputs: { image: `${still} [output]` } },
        '9': { class_type: 'SaveVideo', inputs: { video: ['1', 0], image: ['2', 0] } },
      },
      read: entry =>
        (Object.values(entry.outputs ?? {})[0] as { images: { filename: string }[] }).images[0],
    })
  );
  // Its own picture check, started by the first ask, has answered.
  const url = view(result!.filename);
  await leavesBy(who, url);
  await pictureCheckAnswers();
  return url;
}

const shotOf = (url: string, title = 'Talk') => ({ url, title, kind: 'clip' as const });

async function said(answer: Response | null): Promise<string> {
  assert.ok(answer, 'refused');
  assert.equal(answer.status, 409);
  return ((await answer.json()) as { error: string }).error;
}

const post = (who: Who, path: string, body: object) =>
  new Request(`http://castcut.test${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(who.cookie ? { cookie: who.cookie } : {}),
    },
    body: JSON.stringify(body),
  });

/** Each way a film goes, asked by the signed-in owner through its own route. */
const ROUTES: Record<string, (who: Who, shots: object[]) => Promise<Response>> = {
  'the film': async (who, shots) =>
    (await import('../../app/api/film/assemble/route')).POST(
      post(who, '/api/film/assemble', { shots })
    ),
  'a Cut render': async (who, shots) =>
    (await import('../../app/api/cut/renders/route')).POST(
      post(who, '/api/cut/renders', { request: { shots } })
    ),
  'the editor package': async (who, shots) =>
    (await import('../../app/api/film/export/route')).POST(
      post(who, '/api/film/export', { recipe: { version: 1, shots }, name: 'F' })
    ),
  'the editor project': async (who, shots) =>
    (await import('../../app/api/cut/export-project/route')).POST(
      post(who, '/api/cut/export-project', { shots })
    ),
};

async function filmOf(who: Who, shots: object[]): Promise<void> {
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  upsertGalleryEntries(who.userId ?? '', [
    {
      id: 'the-film',
      promptId: 'job-of-the-film',
      prompt: 'a film',
      status: 'completed',
      queuedAt: 1,
      completedAt: 2,
      images: [{ filename: 'the-film.mp4', subfolder: '', type: 'output' }],
      cutRecipe: { version: 1, shots },
    } as never,
  ]);
}

for (const mode of MODES) {
  describe(`a shot held only through its voice clip (${mode})`, () => {
    async function talk(state: 'pending' | 'withheld'): Promise<{ who: Who; url: string }> {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const url = await talkingClip(who, await voiceOfTake(who));
      withholdTake(who, true, [TAKE], state);
      return { who, url };
    }

    for (const [state, words] of [
      ['pending', WAITING],
      ['withheld', WITHHELD],
    ] as const) {
      for (const [name, ask] of Object.entries(ROUTES)) {
        it(`${name}, its source ${state}: says where its voice comes from, and what to do`, async () => {
          const { who, url } = await talk(state);
          const text = await said(await ask(who, [shotOf(url)]));
          assert.ok(text.endsWith(words), text);
        });
      }

      it(`a review link, its source ${state}: its owner is told, its guest is not`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const url = await talkingClip(who, await voiceOfTake(who));
        await filmOf(who, [shotOf(url)]);
        withholdTake(who, true, [TAKE], state);
        const { createFilmReview } = await import('../film/review-store');
        const { token } = createFilmReview({
          entryId: 'the-film',
          ownerId: who.userId,
          title: 'F',
        });
        const { POST } = await import('../../app/api/film/review/route');
        const text = await said(await POST(post(who, '/api/film/review', { entryId: 'the-film' })));
        assert.ok(text.endsWith(words), text);
        const { GET } = await import('../../app/api/review/[token]/route');
        const guest = await GET(new Request('http://castcut.test/x'), {
          params: Promise.resolve({ token }),
        });
        assert.ok(guest.status === 410 || guest.status === 409);
        assert.doesNotMatch(await guest.text(), /voice/i);
      });

      it(`the ZIP, its source ${state}: the same, for the ZIP`, async () => {
        const { who, url } = await talk(state);
        const { refuseHeldZipDownload } = await import('../gallery/adult-held-server');
        const text = await said(
          await refuseHeldZipDownload(who.userId, { entries: [{ entryId: 'zip', urls: [url] }] })
        );
        assert.match(text, state === 'pending' ? /1 take in it is waiting/ : /1 take in it can't/);
        assert.match(text, /its voice comes from a clip/);
        assert.match(text, /Or leave it out of the ZIP\.$/);
      });
    }

    it('a film filed earlier: the general words', async () => {
      const { who, url } = await talk('withheld');
      await filmOf(who, [shotOf(url)]);
      const { POST } = await import('../../app/api/film/review/route');
      const text = await said(await POST(post(who, '/api/film/review', { entryId: 'the-film' })));
      assert.doesNotMatch(text, /voice/i);
    });

    it('two such shots: the plural', async () => {
      const { who, url } = await talk('withheld');
      const text = await said(await ROUTES['the film']!(who, [shotOf(url), shotOf(url, 'Reply')]));
      assert.match(text, /2 shots \(Talk, Reply\) can't leave: their voices come from clips/);
      assert.match(text, /make these shots again\. Or take them out of the cut\.$/);
    });

    it('asked by someone other than its owner: the general words', async () => {
      const { who, url } = await talk('withheld');
      const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
      const refs = { shots: [shotOf(url)] };
      assert.doesNotMatch(await said(await refuseHeldFilmDownload(who.userId, refs)), /voice/i);
      assert.match(await said(await refuseHeldFilmDownload(who.userId, refs, 'film', true)), /voice/);
    });

    const general = async (who: Who, shots: object[]) => {
      const text = await said(await ROUTES['the film']!(who, shots));
      assert.doesNotMatch(text, /voice/i);
    };

    it('its still too: the general words', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const url = await talkingClip(who, await voiceOfTake(who), TAKE);
      withholdTake(who, true, [TAKE], 'withheld');
      await general(who, [shotOf(url)]);
    });

    it('the clip’s own check: the general words', async () => {
      const { who, url } = await talk('pending');
      const { recordAdultHeldClip } = await import('../sqlite/adult-held');
      const filename = new URL(url, COMFY).searchParams.get('filename')!;
      recordAdultHeldClip(
        who.userId,
        { file: { filename, subfolder: '', type: 'output' }, promptId: 'its-job' },
        'pending'
      );
      await general(who, [shotOf(url)]);
    });

    it('the voice clip’s own check: the general words', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const voice = await voiceOfTake(who);
      const url = await talkingClip(who, voice);
      withholdTake(who, true, [TAKE], 'withheld');
      const { recordAdultHeldFile } = await import('../sqlite/adult-held');
      recordAdultHeldFile(
        who.userId,
        'its-own-check',
        { file: { filename: voice, subfolder: '', type: 'input' } },
        'withheld'
      );
      await general(who, [shotOf(url)]);
    });

    it('another shot of the cut is held for itself: the general words for both', async () => {
      const { who, url } = await talk('withheld');
      await general(who, [shotOf(url), shotOf(view(TAKE), 'Look')]);
    });

    it('guard: once its source passes, nothing is refused', async () => {
      const { who, url } = await talk('withheld');
      letGo(who);
      const { refuseHeldShotsFor } = await import('../gallery/adult-held-server');
      const answer = await refuseHeldShotsFor(who.userId, [shotOf(url)], 'film', [], undefined, true);
      assert.equal(answer, null);
    });
  });
}
