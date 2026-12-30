/**
 * A sound sent inside the film itself (a `data:` address) is asked about as the same sound by its
 * file is: at each way a film leaves, as a queued render starts, and at the finished film's
 * download. Ordinary music inside the film leaves as it always has.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it, mock } from 'node:test';

import type { AdultFilmRefs } from '../gallery/adult-check';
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

setUpExits();
// No encode is started: a film that may go is answered with why it can't be made here.
process.env.FFMPEG_PATH = '/nowhere/ffmpeg';

type Film = {
  shots: { url: string; title: string; kind: string; narrationUrl?: string }[];
  audioBedUrl?: string;
  sound?: CutSoundOptions;
};
const PLACES: Record<string, (shots: Film['shots'], sound: string) => Film> = {
  'a line over a shot': (shots, sound) => ({
    shots: shots.map((shot, at) => (at === 1 ? { ...shot, narrationUrl: sound } : shot)),
  }),
  'the music': (shots, sound) => ({ shots, audioBedUrl: sound }),
  'the ambience': (shots, sound) => ({ shots, sound: { ambienceUrl: sound } as CutSoundOptions }),
  'an effect': (shots, sound) => ({
    shots,
    sound: {
      effects: [{ id: 'fx', url: sound, name: 'a door', atSec: 1 }],
    } as CutSoundOptions,
  }),
};

const inline = (bytes: Buffer, type = 'audio/wav') =>
  `data:${type};base64,${bytes.toString('base64')}`;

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
  const bytes = Buffer.from(`RIFF....WAVE a made-up ${kind}, ${Boolean(from)}`);
  const name = `castcut-${kind}-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.wav`;
  comfyFiles.set(name, bytes);
  await own(who, name, 'input');
  if (from) {
    const { linkToolOutput } = await import('./tool-output-server');
    linkToolOutput(who.userId, { ...from, readFrom: null }, [{ filename: name, subfolder: '', type: 'input' }]);
  }
  return { url: view(name, 'input'), bytes };
}
/** A read line in a voice sample cut from the take. */
const tiedLine = async (who: Who) =>
  sound(who, 'line', await sound(who, 'voice', { url: view(TAKE), bytes: comfyFiles.get(TAKE)! }));

/** A file picked for a film's sound, kept in the Gallery by the page's upload: its address. */
async function pick(who: Who, bytes: Buffer): Promise<string> {
  const { POST } = await import('../../app/api/gallery/media/persist/route');
  const form = new FormData();
  form.set('kind', 'original');
  form.set('galleryEntryId', 'picked');
  form.set('file', new File([new Uint8Array(bytes)], 'door.wav', { type: 'audio/wav' }));
  const headers = who.cookie ? { cookie: who.cookie } : undefined;
  const url = 'http://castcut.test/api/gallery/media/persist';
  const answer = await POST(new Request(url, { method: 'POST', body: form, headers }));
  assert.equal(answer.status, 200);
  return '/api/gallery/media/picked?variant=original';
}

/** Two shots of this account whose own picture checks have passed. */
async function shotsOf(who: Who): Promise<Film['shots']> {
  const shots: Film['shots'] = [];
  for (const [file, title] of [['first.png', 'First'], ['talk.png', 'Talk']] as const) {
    comfyFiles.set(file, picture(file));
    await own(who, file, 'output');
    await leavesBy(who, view(file));
    shots.push({ url: view(file), title, kind: 'still' });
  }
  await pictureCheckAnswers();
  return shots;
}

const post = (who: Who, path: string, body: object) =>
  new Request(`http://castcut.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
    body: JSON.stringify(body),
  });

type Said = { goes: boolean; error: string; status: number };
const NO_ENCODER = /ffmpeg/i;
async function said(answer: Response | null): Promise<Said> {
  if (!answer) return { goes: true, error: '', status: 200 };
  const { error = '' } = (await answer.json()) as { error?: string };
  return { goes: NO_ENCODER.test(error), error, status: answer.status };
}

/** A render lined up, then started by the queue: how it ends, and the list kept with it. */
async function queued(who: Who, film: Film) {
  const { createCutRenderQueue } = await import('../film/cut-render-queue-server');
  const queue = createCutRenderQueue();
  const request = structuredClone(film) as never;
  const { id, adultRefs } = await queue.add({
    ...{ label: 'F', filename: 'f', request, userId: who.userId },
    origin: 'http://castcut.test',
  });
  for (let tries = 0; tries < 400; tries += 1) {
    const entry = await queue.get(id);
    if (entry?.status === 'error') return { adultRefs: adultRefs!, error: entry.error ?? '' };
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('the render did not end');
}

/** Each way a film leaves. */
const WAYS: Record<string, (who: Who, film: Film) => Promise<Said>> = {
  film: async (who, film) =>
    said(
      await (await import('../../app/api/film/assemble/route')).POST(
        post(who, '/api/film/assemble', film)
      )
    ),
  render: async (who, film) =>
    said(
      await (await import('../../app/api/cut/renders/route')).POST(
        post(who, '/api/cut/renders', { request: film })
      )
    ),
  'a queued render, as it starts': async (who, film) => {
    // One whose sound can't be checked isn't lined up either.
    const { error } = await queued(who, film).catch((reason: Error) => ({ error: reason.message }));
    return { goes: NO_ENCODER.test(error), error, status: 0 };
  },
  package: async (who, film) =>
    said(
      await (await import('../../app/api/film/export/route')).POST(
        post(who, '/api/film/export', { recipe: { version: 1, ...film }, name: 'F' })
      )
    ),
  'a review link of a film saved with it': async (who, film) =>
    said(
      await (await import('../gallery/adult-held-server')).adultHeldFilmRefusal(
        who.userId,
        'the-film',
        'review link',
        { readEntries: () => [{ id: 'the-film', cutRecipe: { version: 1, ...film } } as never] }
      )
    ),
};
/** The editor project carries the music and no other sound. */
const project = async (who: Who, film: Film) =>
  said(
    await (await import('../../app/api/cut/export-project/route')).POST(
      post(who, '/api/cut/export-project', { shots: film.shots, music: { url: film.audioBedUrl } })
    )
  );
/** A line that isn't one of ComfyUI's files is left out of the film as the request is read. */
const LEAVES_LINE_OUT = ['film', 'render'];
const waysFor = (film: Film) =>
  Object.keys(WAYS).filter(
    way => !(LEAVES_LINE_OUT.includes(way) && film.shots.some(shot => shot.narrationUrl))
  );
async function answers(who: Who, film: Film): Promise<Record<string, Said>> {
  const out: Record<string, Said> = {};
  for (const way of waysFor(film)) out[way] = await WAYS[way]!(who, film);
  if (film.audioBedUrl) out.project = await project(who, film);
  return out;
}
const going = (all: Record<string, Said>) =>
  Object.entries(all).flatMap(([way, { goes }]) => (goes ? [way] : []));
const everyWay = (film: Film) => [...waysFor(film), ...(film.audioBedUrl ? ['project'] : [])];

const downloads = async (who: Who, refs: AdultFilmRefs): Promise<boolean> =>
  (await (await import('../gallery/adult-held-server')).refuseHeldFilmDownload(
    who.userId,
    JSON.parse(JSON.stringify(refs)) as AdultFilmRefs
  )) === null;

const links = async (): Promise<string> => {
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
  return JSON.stringify(
    getStudioDb().prepare('SELECT scope, json FROM kv WHERE key = ?').all(ADULT_LINKS_KEY)
  );
};

/** The list as v4.76 writes it back: only the fields it names. */
const withoutMark = (refs: AdultFilmRefs): AdultFilmRefs => ({
  ...refs,
  shots: refs.shots.map(({ sound: _sound, ...item }) => item),
});

/** A made-up clip: an MP4 as far as its bytes say. */
const CLIP = Buffer.from('\0\0\0\x18ftypisom made up hdlr\0\0\0\0\0\0\0\0vide a clip', 'latin1');

for (const mode of MODES) {
  describe(`what a finished film’s list says is a sound (${mode})`, () => {
    /** A picture kept for `id`, never checked; `row`: its Gallery row is there. */
    async function keptPicture(who: Who, id: string, row: boolean): Promise<string> {
      const { persistGalleryOriginalFile } = await import('../gallery/media-store');
      persistGalleryOriginalFile({
        userId: who.userId,
        entryId: id,
        buffer: picture(`kept ${id}`),
        contentType: 'image/png',
        filename: 'kept.png',
      });
      if (row) {
        const { upsertGalleryEntries } = await import('../sqlite/gallery');
        const entry = { id, promptId: `job-${id}`, prompt: 'a street', status: 'completed' };
        upsertGalleryEntries(who.userId ?? '', [{ ...entry, queuedAt: 1, images: [] }] as never);
      }
      return `/api/gallery/media/${id}?variant=original`;
    }
    /** One whose check has passed; any other picture's check says no from then on. */
    async function free(who: Who) {
      const [first] = await shotsOf(who);
      await pictureCheckAnswers(() => true);
      return { url: first!.url, title: 'First' };
    }

    for (const row of [true, false]) {
      it(`an older list, its last shot with no title${row ? '' : ' and its Gallery row gone'}: asked about as a shot`, async () => {
        const who = userOf(mode);
        const first = await free(who);
        const url = await keptPicture(who, 'old-shot', row);
        assert.equal(await downloads(who, { shots: [first] }), true);
        assert.equal(await downloads(who, { shots: [first, { url }] }), false);
      });
    }

    for (const [what, more] of [
      ['an entry', { entryId: 'old-shot' }],
      ['a job', { promptId: 'job-old-shot' }],
      ['a still', { stillEntryId: 'old-shot' }],
      ['an overlay', { pipUrl: view('first.png') }],
    ] as const) {
      it(`a marked item that names ${what} too is a shot, read back or not`, async () => {
        const who = userOf(mode);
        const first = await free(who);
        const url = await keptPicture(who, 'old-shot', true);
        const refs = { shots: [first, { url, ...more, sound: true as const }] };
        assert.equal(await downloads(who, refs), false);
        const { normalizeAdultFilmRefs } = await import('../gallery/adult-check');
        const read = normalizeAdultFilmRefs(refs)!;
        assert.equal(read.shots.some(item => item.sound), false);
        assert.equal(await downloads(who, read), false);
      });
    }
    it('a mark that isn’t exactly true counts for nothing', async () => {
      const who = userOf(mode);
      const first = await free(who);
      const url = await keptPicture(who, 'old-shot', true);
      for (const sound of [1, 'true', {}]) {
        assert.equal(await downloads(who, { shots: [first, { url, sound }] } as never), false);
      }
    });

    it('a render: the server marks its sounds, and the mark is kept as the queue is saved and read', async () => {
      const who = userOf(mode);
      const first = await free(who);
      const url = await keptPicture(who, 'a-shot', true);
      const music = await pick(who, CLIP);
      const shots = [first, { url, title: 'Mine', kind: 'still', sound: true }];
      const { createCutRenderQueue } = await import('../film/cut-render-queue-server');
      const queue = createCutRenderQueue();
      const { id, adultRefs } = await queue.add({
        ...{ label: 'F', filename: 'f', userId: who.userId },
        request: { shots, audioBedUrl: music } as never,
      });
      queue.close();
      const again = (await createCutRenderQueue().get(id))!.adultRefs!;
      for (const refs of [adultRefs!, again]) {
        assert.deepEqual(
          refs.shots.map(item => [item.url, item.sound ?? null]),
          [[first.url, null], [url, null], [music, true]]
        );
        assert.equal(await downloads(who, refs), false);
      }
    });
  });

  describe(`a sound sent inside the film (${mode})`, () => {
    for (const [place, filmWith] of Object.entries(PLACES)) {
      for (const state of ['withheld', 'pending'] as const) {
        it(`${place}, one of the app’s own made from a ${state} clip: it stays in by each way, and leaves once that passes`, async () => {
          const who = userOf(mode);
          const { url, bytes } = await tiedLine(who);
          const film = filmWith(await shotsOf(who), inline(bytes));
          const { adultRefs } = await queued(who, film);
          assert.deepEqual(going(await answers(who, film)), everyWay(film), 'nothing held');
          assert.equal(await downloads(who, adultRefs), true, 'nothing held: the download');
          withholdTake(who, true, [TAKE], state);
          const all = await answers(who, film);
          assert.deepEqual(going(all), []);
          for (const [way, { error }] of Object.entries(all)) {
            assert.match(error, /Talk|its sound or overlay/, way);
          }
          // The finished film's list names the sound's own file.
          assert.equal(JSON.stringify(adultRefs).includes(url), true);
          assert.equal(await downloads(who, adultRefs), false, 'the download');
          letGo(who);
          assert.deepEqual(going(await answers(who, film)), everyWay(film), 'let go');
          assert.equal(await downloads(who, adultRefs), true, 'let go: the download');
        });

        it(`${place}, a known clip used as a sound, ${state}: it stays in by each way, and leaves once that passes`, async () => {
          const who = userOf(mode);
          comfyFiles.set(TAKE, CLIP);
          const film = filmWith(await shotsOf(who), inline(CLIP));
          withholdTake(who, true, [TAKE], state);
          assert.deepEqual(going(await answers(who, film)), []);
          letGo(who);
          assert.deepEqual(going(await answers(who, film)), everyWay(film), 'let go');
        });
      }

      it(`${place}, a clip its check refused, inside or picked, and a sound made from it: they stay in by each way`, async () => {
        const who = userOf(mode);
        const shots = await shotsOf(who);
        comfyFiles.set(TAKE, CLIP);
        const line = await tiedLine(who);
        const picked = await pick(who, CLIP);
        const all = [inline(CLIP), inline(line.bytes), line.url, picked];
        for (const url of all) {
          const film = filmWith(shots, url);
          assert.deepEqual(going(await answers(who, film)), everyWay(film), 'no answer yet');
        }
        const kept = [];
        for (const url of all.slice(1)) kept.push((await queued(who, filmWith(shots, url))).adultRefs);
        const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
        writeComfyFileCheck('f:made-up', createHash('sha256').update(CLIP).digest('hex'), 'withheld', 'made up');
        for (const url of all) {
          assert.deepEqual(going(await answers(who, filmWith(shots, url))), [], url.slice(0, 60));
        }
        for (const refs of kept) {
          assert.equal(await downloads(who, refs), false, 'the download');
        }
        const music = filmWith(shots, inline(Buffer.from('ID3 made-up music')));
        assert.deepEqual(going(await answers(who, music)), everyWay(music), 'other music');
      });

      it(`${place}, a picked clip nobody knows: the finished film downloads, and no check starts`, async () => {
        const who = userOf(mode);
        const shots = await shotsOf(who);
        const film = filmWith(shots, await pick(who, CLIP));
        const checked: number[] = [];
        await pictureCheckAnswers(bytes => {
          checked.push(bytes.length);
          return true;
        });
        const { adultRefs } = await queued(who, film);
        assert.equal(adultRefs.shots.length, shots.length + 1);
        assert.equal(await downloads(who, adultRefs), true);
        assert.deepEqual(checked, []);
        // A version that doesn't know the mark drops it as it saves its list: a shot from then on.
        assert.equal(await downloads(who, withoutMark(adultRefs)), false);
      });

      for (const state of ['withheld', 'pending'] as const) {
        for (const when of ['before', 'after'] as const) {
          it(`${place}, a clip picked ${when} its content is known, ${state}: the finished film stays, and leaves once that passes`, async () => {
            const who = userOf(mode);
            const shots = await shotsOf(who);
            if (when === 'after') comfyFiles.set(TAKE, CLIP);
            const film = filmWith(shots, await pick(who, CLIP));
            const { adultRefs } = await queued(who, film);
            comfyFiles.set(TAKE, CLIP);
            withholdTake(who, true, [TAKE], state);
            assert.equal(await downloads(who, adultRefs), false);
            assert.equal(await downloads(who, withoutMark(adultRefs)), false);
            letGo(who);
            assert.equal(await downloads(who, adultRefs), true, 'let go');
          });
        }
      }

      it(`guard: ${place}, ordinary sounds: they leave as before`, async () => {
        const who = userOf(mode);
        const shots = await shotsOf(who);
        const line = await sound(who, 'line');
        const checked: number[] = [];
        await pictureCheckAnswers(bytes => {
          checked.push(bytes.length);
          return false;
        });
        withholdTake(who, true);
        const before = await links();
        for (const bytes of [Buffer.from('ID3 made-up music'), line.bytes, CLIP]) {
          const film = filmWith(shots, inline(bytes));
          assert.deepEqual(going(await answers(who, film)), everyWay(film));
          const { adultRefs } = await queued(who, film);
          assert.equal(adultRefs.shots.length, shots.length, 'nothing more in its list');
        }
        assert.deepEqual(checked, []);
        assert.equal((await links()) === before, true, 'no record');
      });

      it(`${place}, its address written another way: read the same, or refused`, async () => {
        const who = userOf(mode);
        const { bytes } = await tiedLine(who);
        const shots = await shotsOf(who);
        withholdTake(who, true);
        const errors = mock.method(console, 'error', () => undefined);
        try {
          for (const [spelling, says] of [
            [`  ${inline(bytes)}`, /Talk|its sound or overlay/],
            [inline(bytes).replace('data:', 'DATA:'), /could not be checked/],
            [` ${inline(bytes).replace('data:', 'Data:')}`, /could not be checked/],
            [inline(bytes).replace('data:', 'da\tta:'), /could not be checked/],
            [inline(bytes).replace(';base64', ';BASE64'), /could not be checked/],
            ['data:audio/wav;base64', /could not be checked/],
            ['data:audio/wav;base64,', /could not be checked/],
          ] as const) {
            const all = await answers(who, filmWith(shots, spelling));
            assert.deepEqual(going(all), [], spelling.slice(0, 24));
            for (const [way, { error }] of Object.entries(all)) {
              assert.match(error, says, `${way}: ${spelling.slice(0, 24)}`);
            }
          }
        } finally {
          errors.mock.restore();
        }
      });
    }

    it('a line inside the film: the film and the render lined up leave it out', async () => {
      const { parseFilmPlaylistShots } = await import('../video/film-shot-parse');
      const shot = { url: view(TAKE), title: 'A', kind: 'still' };
      for (const narrationUrl of [inline(CLIP), ` ${inline(CLIP)}`, inline(CLIP).toUpperCase()]) {
        assert.equal(parseFilmPlaylistShots([{ ...shot, narrationUrl }])[0]!.narrationUrl, undefined);
      }
    });

    it('the records can’t be read: a film with a sound inside is refused, and says why', async () => {
      const who = userOf(mode);
      const film = PLACES['the music']!(await shotsOf(who), inline(Buffer.from('ID3 made-up music')));
      const { getStudioDb } = await import('../sqlite/studio-db');
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      await tiedLine(who);
      getStudioDb().prepare('UPDATE kv SET json = ? WHERE key = ?').run('{not json', ADULT_LINKS_KEY);
      const errors = mock.method(console, 'error', () => undefined);
      try {
        assert.deepEqual(going(await answers(who, film)), []);
        const { refuseHeldFilmFor } = await import('../gallery/adult-held-server');
        const { adultRegisterUnreadableMessage } = await import('../gallery/adult-check');
        const sent = await said(await refuseHeldFilmFor(who.userId, film));
        assert.equal(sent.error, adultRegisterUnreadableMessage());
        const { startFilmAssembleJob } = await import('../video/assemble-jobs');
        const started = await startFilmAssembleJob({ ...film, userId: who.userId } as never).catch(
          (error: Error) => error.message
        );
        assert.equal(started, adultRegisterUnreadableMessage());
      } finally {
        errors.mock.restore();
      }
    });

    it('a render started while someone else is served: asked about as its own account’s', async () => {
      const who = userOf(mode);
      const { bytes } = await tiedLine(who);
      const film = PLACES['the music']!(await shotsOf(who), inline(bytes));
      withholdTake(who, true);
      const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
      const { startFilmAssembleJob } = await import('../video/assemble-jobs');
      const error = await runAsComfyOwner('someone-else', () =>
        startFilmAssembleJob({ ...film, userId: who.userId } as never)
      ).then(
        () => '',
        (reason: Error) => reason.message
      );
      assert.match(error, /its sound or overlay/);
    });
  });
}
