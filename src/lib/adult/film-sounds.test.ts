/**
 * What a film's sounds are made from is asked about as the film goes: a line over a shot, the
 * music, the ambience and an effect, by each way a film leaves. A sound with no record leaves as it
 * always has: it waits for nothing, starts no check and counts as no shot.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  adultFilmRefsOf,
  normalizeAdultFilmRefs,
  type AdultFilmRefs,
} from '../gallery/adult-check';
import type { CutSoundOptions } from '../video/cut-sound';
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
import { filmPartsOf, filmSoundRefs } from './film-sounds';

setUpExits();
// No encode is started: a film that may go is answered with why it can't be made here.
process.env.FFMPEG_PATH = '/nowhere/ffmpeg';

type Shot = { url: string; title: string; kind: 'clip'; narrationUrl?: string };
type Film = { shots: Shot[]; audioBedUrl?: string; sound?: CutSoundOptions };

const effect = (url: string) => ({ id: 'fx', url, name: 'a door', atSec: 1, gain: 1 });
/** Each place a film carries a sound, and what the refusal calls it. */
const PLACES: Record<string, { film: (shots: Shot[], sound: string) => Film; named: string }> = {
  'a line over a shot': {
    film: ([first, ...rest], sound) => ({ shots: [first!, ...rest.map(s => ({ ...s, narrationUrl: sound }))] }),
    named: 'the line of Talk',
  },
  'the music': {
    film: (shots, sound) => ({ shots, audioBedUrl: sound }),
    named: 'its sound or overlay',
  },
  'the ambience': {
    film: (shots, sound) => ({ shots, sound: { ambienceUrl: sound } as CutSoundOptions }),
    named: 'its sound or overlay',
  },
  'an effect': {
    film: (shots, sound) => ({ shots, sound: { effects: [effect(sound)] } as CutSoundOptions }),
    named: 'its sound or overlay',
  },
};

async function own(who: Who, filename: string, type: string): Promise<void> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner(
    { filename, subfolder: '', type },
    who.userId ?? '',
    type === 'input' ? 'upload' : 'output',
    type === 'output' ? { promptId: `job-of-${filename}` } : undefined
  );
}

/** One of the app's sounds, named by its content; made from `from` when that is given. */
async function sound(who: Who, kind: string, from?: { url: string; bytes: Buffer }) {
  const bytes = Buffer.from(`RIFF a made-up ${kind}, ${Boolean(from)}`);
  const name = `castcut-${kind}-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.wav`;
  comfyFiles.set(name, bytes);
  await own(who, name, 'input');
  if (from) {
    const { linkToolOutput } = await import('./tool-output-server');
    linkToolOutput(who.userId, { ...from, readFrom: null }, [{ filename: name, subfolder: '', type: 'input' }]);
  }
  return { url: view(name, 'input'), bytes };
}

/** A read line as the app keeps one; `tied`: in a voice sample cut from the take. */
async function line(who: Who, tied: boolean): Promise<string> {
  const sample = tied
    ? await sound(who, 'voice', { url: view(TAKE), bytes: comfyFiles.get(TAKE)! })
    : undefined;
  return (await sound(who, 'line', sample)).url;
}

/** Music picked from a file: a kept Gallery file with no record, its address without an ending. */
async function pickedMusic(who: Who): Promise<string> {
  const { persistGalleryOriginalFile } = await import('../gallery/media-store');
  persistGalleryOriginalFile({
    userId: who.userId,
    entryId: 'picked-music',
    buffer: Buffer.from('ID3 made-up music'),
    contentType: 'audio/mpeg',
    filename: 'music.mp3',
  });
  return '/api/gallery/media/picked-music?variant=original';
}

/** Two clips of this account whose own picture checks have passed. */
async function clips(who: Who): Promise<Shot[]> {
  const out: Shot[] = [];
  for (const [file, title] of [['first.png', 'First'], ['talk.png', 'Talk']] as const) {
    comfyFiles.set(file, picture(file));
    await own(who, file, 'output');
    await leavesBy(who, view(file));
    out.push({ url: view(file), title, kind: 'clip' });
  }
  await pictureCheckAnswers();
  return out;
}

const post = (who: Who, path: string, body: object) =>
  new Request(`http://castcut.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
    body: JSON.stringify(body),
  });

/** The film's kept list, read back from its record. */
const keptOf = (film: Film): AdultFilmRefs =>
  normalizeAdultFilmRefs(
    JSON.parse(JSON.stringify(adultFilmRefsOf(film.shots, null, filmSoundRefs(film))))
  )!;

/** Each way a film goes. Null: it may. */
const WAYS: Record<string, (who: Who, film: Film) => Promise<Response | null>> = {
  'the film': async (who, film) =>
    (await import('../../app/api/film/assemble/route')).POST(post(who, '/api/film/assemble', film)),
  'the film, downloaded': async (who, film) =>
    (await import('../gallery/adult-held-server')).refuseHeldFilmDownload(who.userId, keptOf(film)),
  'a Cut render': async (who, film) =>
    (await import('../../app/api/cut/renders/route')).POST(
      post(who, '/api/cut/renders', { request: film })
    ),
  'the editor package': async (who, film) =>
    (await import('../../app/api/film/export/route')).POST(
      post(who, '/api/film/export', { recipe: { version: 1, ...film }, name: 'F' })
    ),
  'a review link': async (who, film) =>
    (await import('../gallery/adult-held-server')).adultHeldFilmRefusal(
      who.userId,
      'the-film',
      'review link',
      { readEntries: () => [{ id: 'the-film', cutRecipe: { version: 1, ...film } } as never] }
    ),
};
/** The editor project carries the music and no other sound. */
const PROJECT = async (who: Who, film: Film) =>
  (await import('../../app/api/cut/export-project/route')).POST(
    post(who, '/api/cut/export-project', {
      shots: film.shots,
      ...(film.audioBedUrl ? { music: { url: film.audioBedUrl } } : {}),
    })
  );
const waysOf = (place: string) =>
  Object.entries(place === 'the music' ? { ...WAYS, 'the editor project': PROJECT } : WAYS);

type Answer = { error?: string; untracedWaiting?: number };
/** Held (a 409), and what it says; anything else: it may go. */
async function heldBy(answer: Response | null): Promise<Answer | null> {
  if (!answer) return null;
  assert.equal([400, 401, 403, 404].includes(answer.status), false, `asked: ${answer.status}`);
  return answer.status === 409 ? ((await answer.json()) as Answer) : null;
}

/** The finished film kept in the Gallery: which ways out let it leave. */
async function keptFilm(who: Who, film: Film, encoded = true): Promise<string[]> {
  const { recordAdultKeptFilm } = await import('../sqlite/adult-held');
  const { persistGalleryOriginalFile } = await import('../gallery/media-store');
  if (encoded) recordAdultKeptFilm([who.userId ?? '', ''], 'kept-film', keptOf(film));
  persistGalleryOriginalFile({
    userId: who.userId,
    entryId: 'kept-film',
    buffer: Buffer.from('a made-up film'),
    contentType: 'video/mp4',
    filename: 'kept-film.mp4',
  });
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  upsertGalleryEntries(who.userId ?? '', [
    {
      id: 'kept-film',
      promptId: 'job-of-the-film',
      prompt: 'a film',
      status: 'completed',
      queuedAt: 1,
      completedAt: 2,
      images: [],
      cutRecipe: { version: 1, ...film },
    } as never,
  ]);
  return leavesBy(who, '/api/gallery/media/kept-film?variant=original', 'kept-film');
}

for (const mode of MODES) {
  describe(`a film’s sounds (${mode})`, () => {
    for (const [place, { film: filmWith, named }] of Object.entries(PLACES)) {
      for (const state of ['withheld', 'pending'] as const) {
        it(`${place}, made from a ${state} clip: the film stays in by each way, and leaves once that passes`, async () => {
          const who = userOf(mode);
          const film = filmWith(await clips(who), await line(who, true));
          withholdTake(who, true, [TAKE], state);
          for (const [way, ask] of waysOf(place)) {
            const held = await heldBy(await ask(who, film));
            assert.equal(held !== null, true, `${way}: held`);
            // Said as the line or the sound, never as a shot that waits.
            assert.equal(held!.untracedWaiting, undefined, way);
            const says = held!.error!;
            assert.equal(
              says.includes(named) || (place === 'a line over a shot' && says.includes('line of 1 shot (Talk)')),
              true,
              `${way}: ${says}`
            );
            assert.equal(says.includes('First'), false, `${way}: ${says}`);
          }
          assert.deepEqual(await keptFilm(who, film), [], 'the kept film');
          letGo(who);
          for (const [way, ask] of waysOf(place)) {
            assert.equal(await heldBy(await ask(who, film)), null, `${way}: let go`);
          }
        });
      }

      for (const [what, soundOf] of Object.entries({
        'a line with no record': (who: Who) => line(who, false),
        'a file you picked': pickedMusic,
        'a sound nobody knows': async (who: Who) => {
          comfyFiles.set('unknown.flac', Buffer.from('fLaC made-up'));
          await own(who, 'unknown.flac', 'output');
          return view('unknown.flac');
        },
      })) {
        it(`guard: ${place}, ${what}: it leaves, waits for nothing and starts no check`, async () => {
          const who = userOf(mode);
          const shots = await clips(who);
          const checked: string[] = [];
          const record = (bytes: Uint8Array) => {
            checked.push(Buffer.from(bytes.subarray(0, 4)).toString('latin1'));
            return false;
          };
          await pictureCheckAnswers(record);
          withholdTake(who, true);
          const film = filmWith(shots, await soundOf(who));
          for (const [way, ask] of waysOf(place)) {
            assert.equal(await heldBy(await ask(who, film)), null, way);
          }
          // Asked once first: the film's own copy is new to the list.
          await keptFilm(who, { shots });
          await pictureCheckAnswers(record);
          const plain = await keptFilm(who, { shots });
          assert.deepEqual(await keptFilm(who, film), plain, 'the kept film, as with no sound');
          await pictureCheckAnswers(record);
          assert.equal(checked.length > 0, true, 'the film’s own copy was checked');
          assert.equal(checked.some(head => ['RIFF', 'fLaC', 'ID3 '].includes(head)), false);
        });
      }
    }

    it('a line held beside a held shot: each is named for what it is', async () => {
      const who = userOf(mode);
      const [first, talk] = await clips(who);
      withholdTake(who, true);
      const film = {
        shots: [
          { ...first!, url: view(TAKE), narrationUrl: await line(who, true) },
          { ...talk!, narrationUrl: await line(who, true) },
        ],
      };
      const held = await heldBy(await WAYS['the film, downloaded']!(who, film));
      assert.equal(held!.error!.includes('2 shots (First, the line of Talk)'), true, held!.error);
    });

    describe('a shot without a title', () => {
      /** The second shot has none, and is held; music that is free plays under it. */
      async function untitled(who: Who, second: string) {
        const [first] = await clips(who);
        withholdTake(who, true);
        const shots = [first!, { ...first!, url: second, title: '' }];
        return { shots, audioBedUrl: await line(who, false) };
      }
      const named = async (who: Who, refs: AdultFilmRefs | null | undefined) => {
        const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
        const said = (await heldBy(await refuseHeldFilmDownload(who.userId, refs)))?.error ?? '';
        assert.equal(said.includes('1 shot (Shot 2)'), true, said);
      };
      it('a Cut render lined up: named as Shot 2', async () => {
        const who = userOf(mode);
        const film = await untitled(who, view(TAKE));
        const { cutRenderQueue } = await import('../film/cut-render-queue-server');
        const entry = await cutRenderQueue().add({
          label: 'F',
          filename: 'f',
          request: film as never,
          userId: who.userId,
        });
        assert.equal(entry.adultRefs!.shots[1]!.title, 'Shot 2');
        await named(who, entry.adultRefs);
      });
      it('a list kept before, without it: named as Shot 2', async () => {
        const who = userOf(mode);
        const film = await untitled(who, view(TAKE));
        await named(who, adultFilmRefsOf(film.shots, null, filmSoundRefs(film)));
      });
      it('a list kept before, a kept Gallery picture or clip: named as Shot 2', async () => {
        const who = userOf(mode);
        const { persistGalleryOriginalFile } = await import('../gallery/media-store');
        const { recordAdultKeptCopy } = await import('../sqlite/adult-held');
        for (const contentType of ['image/png', 'video/mp4']) {
          const entryId = `kept-${contentType.slice(0, 5)}`;
          recordAdultKeptCopy(who.userId, entryId, {
            file: { filename: TAKE, subfolder: '', type: 'output' },
          });
          persistGalleryOriginalFile({
            userId: who.userId,
            entryId,
            buffer: comfyFiles.get(TAKE)!,
            contentType,
            filename: 'kept',
          });
          const film = await untitled(who, `/api/gallery/media/${entryId}?variant=original`);
          await named(who, adultFilmRefsOf(film.shots, null, filmSoundRefs(film)));
        }
      });
    });

    it('a film kept before, saved again by the page: its line is asked about from then on', async () => {
      const who = userOf(mode);
      const [first, talk] = await clips(who);
      const film = { shots: [first!, { ...talk!, narrationUrl: await line(who, true) }] };
      withholdTake(who, true);
      const { recordAdultKeptFilm } = await import('../sqlite/adult-held');
      const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
      const held = () => adultHeldIndexFor(who.userId).held({ entryId: 'kept-film' });
      // As an earlier version kept it: its shots, without the line.
      recordAdultKeptFilm([who.userId ?? '', ''], 'kept-film', adultFilmRefsOf([first!, talk!]));
      assert.equal(held(), false, 'as it was kept');
      await keptFilm(who, film, false);
      assert.equal(held(), true, 'saved again');
      letGo(who);
      assert.equal(held(), false, 'let go');
    });

    it('its owner is told of the line in the words of a voice', async () => {
      const who = userOf(mode);
      const film = PLACES['a line over a shot']!.film(await clips(who), await line(who, true));
      for (const [state, says] of [
        [
          'pending',
          "The line of 1 shot (Talk) is waiting: its voice comes from a clip the adult check hasn't passed yet. " +
            'It can leave by itself once that clip passes. Or choose another clip under Cast → Voice and read the line again. ' +
            'Or take the shot out of the cut.',
        ],
        [
          'withheld',
          "The line of 1 shot (Talk) can't leave: its voice comes from a clip the adult check withheld. " +
            'Choose another clip under Cast → Voice and read the line again. Or take the shot out of the cut.',
        ],
      ] as const) {
        withholdTake(who, true, [TAKE], state);
        const held = await heldBy(await WAYS['the film']!(who, film));
        assert.equal(held!.error!.endsWith(says), true, held!.error);
      }
    });
  });
}

describe('a film’s kept list, read back', () => {
  const shots = [
    { url: view('a.png'), title: 'Same', narrationUrl: view('one.wav', 'input') },
    { url: view('b.png'), title: 'Same', entryId: 'b' },
    { url: view('c.png'), title: 'Same', narrationUrl: view('two.flac') },
  ];
  it('each line is its own shot’s again, and the film’s sounds are apart', () => {
    const music = '/api/gallery/media/music?variant=original';
    const refs = adultFilmRefsOf(shots, null, [{ url: music }, { url: 'data:audio/wav;base64,AA' }]);
    assert.equal(refs.shots.length, 6);
    assert.deepEqual(filmPartsOf(refs), { shots, sounds: [{ url: music, sound: true }] });
  });
  it('one kept before, without sounds, reads as it was', () => {
    const before = { shots: [{ url: view('a.png'), title: 'A' }, { url: view('b.png'), title: 'A' }] };
    assert.deepEqual(filmPartsOf(before), { shots: before.shots, sounds: [] });
  });
  it('without a sound, the list is written as it always was', () => {
    assert.deepEqual(adultFilmRefsOf([{ url: view('a.png'), title: 'A' }]), {
      shots: [{ url: view('a.png'), title: 'A' }],
    });
  });
});
