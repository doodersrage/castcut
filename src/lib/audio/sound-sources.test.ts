/**
 * What is made from one of the app's own sounds follows what that sound was made from: a line read
 * in a kept voice, that line fitted to a clip, narration, and a clip or a new voice made from a
 * sound sent as a file. Your own recording, music and the built-in voices follow nothing.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, it, mock } from 'node:test';

import {
  COMFY,
  comfyFiles,
  graphs,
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
} from '../adult/copies-of-held-harness';
import { forgetVoiceEngineHealth } from './voice-engine-server';

setUpExits();

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}
const NEEDS_FFMPEG = { skip: hasFfmpeg ? false : 'ffmpeg is not on the PATH' };

/** A made-up sound: a tone as a mono WAV. */
function tone(hz: number, seconds: number): Buffer {
  const rate = 24000;
  const count = rate * seconds;
  const wav = Buffer.alloc(44 + count * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + count * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i += 1) {
    wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2);
  }
  return wav;
}
const RECORDING = tone(440, 4);

/** The voice engine is up (else a line goes to LTX), and how often it read. */
let engineUp = true;
let reads = 0;
beforeEach(() => {
  engineUp = true;
  reads = 0;
  forgetVoiceEngineHealth();
  process.env.VOICE_ENGINE_URL = 'http://127.0.0.1:8191';
  const standIn = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString());
    if (pathname === '/health') return Response.json({ ok: engineUp });
    if (pathname === '/speak') {
      reads += 1;
      return new Response(new Uint8Array(tone(330, 4)), { headers: { 'x-voice-seconds': '4' } });
    }
    // Which models it has can't be told: the tools go on.
    if (pathname.startsWith('/models/')) return new Response('nope', { status: 404 });
    if (pathname.startsWith('/history/')) {
      const id = pathname.split('/').pop()!;
      if (!graphs.has(id)) return Response.json({});
      const file = (filename: string) => [{ filename, subfolder: '', type: 'output' }];
      const nodes = graphs.get(id)!;
      const sound = `made_${id}.wav`;
      if (nodes['70']) comfyFiles.set(sound, tone(350, 4));
      return Response.json({
        [id]: {
          status: { completed: true, status_str: 'success', messages: [] },
          outputs: nodes['70']
            ? { '70': { audio: file(sound) } }
            : { '900': { images: file(`made_${id}.png`) } },
        },
      });
    }
    const answer = await standIn(input, init);
    // Served as what it is: the stand-in calls every file a picture.
    if (pathname !== '/view' || !new URL(String(input)).searchParams.get('filename')?.endsWith('.wav'))
      return answer;
    const headers = new Headers(answer.headers);
    headers.set('content-type', 'audio/wav');
    return new Response(answer.body, { status: answer.status, headers });
  }) as typeof fetch;
});

async function asWho<T>(who: Who, work: () => Promise<T>): Promise<T> {
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  return runAsComfyOwner(who.userId ?? '', work);
}
async function own(who: Who, filename: string, type: 'input' | 'output'): Promise<void> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner(
    { filename, subfolder: '', type },
    who.userId ?? '',
    type === 'input' ? 'upload' : 'output',
    type === 'output' ? { promptId: `job-of-${filename}` } : undefined
  );
}
const nameOf = (url: string) => new URL(url, COMFY).searchParams.get('filename')!;

/** A kept voice sample: cut from the take, or your own recording. */
async function voiceSample(who: Who, tied: boolean): Promise<string> {
  const bytes = tone(tied ? 220 : 240, 5);
  const name = `castcut-voice-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.wav`;
  comfyFiles.set(name, bytes);
  await own(who, name, 'input');
  if (tied) {
    const { linkToolOutput } = await import('../adult/tool-output-server');
    linkToolOutput(who.userId, { url: view(TAKE), bytes: comfyFiles.get(TAKE)!, readFrom: null }, [
      { filename: name, subfolder: '', type: 'input' },
    ]);
  }
  return name;
}

async function readLine(who: Who, sample: string, more: Record<string, unknown> = {}) {
  const { renderNarration } = await import('../film/narration-server');
  const { url } = await asWho(who, () =>
    renderNarration({ line: 'You came back.', voiceSample: sample, comfyUrl: COMFY, ...more })
  );
  return url;
}
const ltx = (who: Who, sample: string, more: Record<string, unknown> = {}) => {
  engineUp = false;
  forgetVoiceEngineHealth();
  return readLine(who, sample, more);
};

async function fitted(who: Who, sample: string): Promise<string> {
  const line = nameOf(await readLine(who, sample));
  comfyFiles.set('talking.wav', tone(200, 3));
  await own(who, 'talking.wav', 'output');
  const { fitLineToClip } = await import('./line-fit-server');
  const made = await asWho(who, () =>
    fitLineToClip({
      clipUrl: view('talking.wav'),
      readFile: line,
      comfyUrl: COMFY,
      userId: who.userId,
    })
  );
  if (!made) throw new Error('not fitted');
  return made.url;
}

async function still(who: Who): Promise<string> {
  comfyFiles.set('still.png', picture('still.png'));
  await own(who, 'still.png', 'output');
  return view('still.png');
}
async function lipSync(who: Who, audio: Buffer, secondAudio?: Buffer): Promise<string> {
  const stillUrl = await still(who);
  const { lipSyncStill } = await import('./lip-sync-server');
  return asWho(who, () =>
    lipSyncStill({
      audio: new Uint8Array(audio),
      ...(secondAudio ? { secondAudio: new Uint8Array(secondAudio) } : {}),
      stillUrl,
      prompt: 'a woman talking',
      userId: who.userId,
    })
  );
}
async function dance(who: Who, music: Buffer): Promise<string> {
  const stillUrl = await still(who);
  const { danceToMusic } = await import('./music-dance-server');
  return asWho(who, () =>
    danceToMusic({
      music: new Uint8Array(music),
      stillUrl,
      style: 'pop',
      userId: who.userId,
    } as Parameters<typeof danceToMusic>[0])
  );
}
/** Cast → Voice → Use my own recording. */
async function newVoice(who: Who, bytes: Buffer): Promise<string> {
  const { POST } = await import('../../app/api/cast-voice/route');
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(bytes)]), 'me.wav');
  form.set('comfyUrl', COMFY);
  const answer = await asWho(who, () =>
    POST(
      new Request('http://castcut.test/api/cast-voice', {
        method: 'POST',
        body: form,
        headers: who.cookie ? { cookie: who.cookie } : {},
      })
    )
  );
  const said = (await answer.json()) as { sample?: string; error?: string };
  assert.equal(answer.status, 200, said.error);
  return view(said.sample!, 'input');
}
const bytesOf = async (url: Promise<string>) => comfyFiles.get(nameOf(await url))!;

type Make = (who: Who, sample: string) => Promise<string>;
/** Made from a kept voice, and how many ways out there are for each (an input file has five). */
const MADE: Record<string, [ways: number, make: Make]> = {
  'a read line': [5, (who, sample) => readLine(who, sample)],
  'a line read in a scene': [5, (who, sample) => readLine(who, sample, { inScene: true })],
  'a line fitted to a clip': [5, fitted],
  'narration on LTX': [7, (who, sample) => ltx(who, sample)],
  'a scene line on LTX': [5, (who, sample) => ltx(who, sample, { inScene: true })],
  'Lip-sync to a read line': [
    7,
    async (who, sample) => lipSync(who, await bytesOf(readLine(who, sample))),
  ],
  'Lip-sync to a fitted line': [
    7,
    async (who, sample) => lipSync(who, await bytesOf(fitted(who, sample))),
  ],
  'Lip-sync to the voice sample': [
    7,
    async (who, sample) => lipSync(who, comfyFiles.get(sample)!),
  ],
  'Lip-sync for two, the second a read line': [
    7,
    async (who, sample) => lipSync(who, RECORDING, await bytesOf(readLine(who, sample))),
  ],
  'Dance to a read line': [
    7,
    async (who, sample) => dance(who, await bytesOf(readLine(who, sample))),
  ],
  'a new voice from a read line': [
    5,
    async (who, sample) => newVoice(who, await bytesOf(readLine(who, sample))),
  ],
};
/** The same from a sound of your own. */
const FREE: Record<string, [ways: number, make: (who: Who) => Promise<string>]> = {
  ...Object.fromEntries(
    Object.entries(MADE).map(([name, [ways, make]]) => [
      `${name}, in your own voice`,
      [ways, async (who: Who) => make(who, await voiceSample(who, false))] as const,
    ])
  ),
  'Lip-sync to your own recording': [7, who => lipSync(who, RECORDING)],
  'Lip-sync for two, both your own': [7, who => lipSync(who, RECORDING, tone(500, 3))],
  'Dance to your own music': [7, who => dance(who, RECORDING)],
  'a new voice from your own recording': [5, who => newVoice(who, RECORDING)],
  'narration in a built-in voice': [
    7,
    async who => ltx(who, await voiceSample(who, true), { voiceBase: true }),
  ],
};

/** Asked twice: the first time the page asks about a file, its check is only started. */
async function waysOf(who: Who, url: string): Promise<number> {
  await leavesBy(who, url);
  await pictureCheckAnswers();
  return (await leavesBy(who, url)).length;
}

for (const mode of MODES) {
  describe(`made from a kept voice (${mode})`, NEEDS_FFMPEG, () => {
    for (const [name, [ways, make]] of Object.entries(MADE)) {
      for (const state of ['pending', 'withheld'] as const) {
        for (const when of ['before', 'after'] as const) {
          // Fitting reads the line again, and a withheld one isn't read: nothing is made.
          const refused = name.includes('fitted') && state === 'withheld' && when === 'before';
          it(`${name}, the voice’s clip ${state} ${when} it is made: ${refused ? 'it isn’t made' : 'it stays in, and leaves once that passes'}`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            const sample = await voiceSample(who, true);
            if (when === 'before') withholdTake(who, true, [TAKE], state);
            if (refused) {
              await assert.rejects(make(who, sample), /not fitted/);
              return;
            }
            const url = await make(who, sample);
            if (when === 'after') {
              assert.equal(await waysOf(who, url), ways, 'nothing held: it leaves');
              withholdTake(who, true, [TAKE], state);
            }
            assert.equal(await waysOf(who, url), 0);
            letGo(who);
            assert.equal(await waysOf(who, url), ways);
          });
        }
      }
    }
    for (const [name, [ways, make]] of Object.entries(FREE)) {
      it(`guard: ${name}: it leaves as before, and the sound gets no check`, async () => {
        const who = userOf(mode);
        const checked: string[] = [];
        await pictureCheckAnswers(bytes => {
          checked.push(Buffer.from(bytes.subarray(0, 4)).toString('latin1'));
          return false;
        });
        const url = await make(who);
        withholdTake(who, true, [TAKE], 'withheld');
        assert.equal(await waysOf(who, url), ways);
        assert.equal(checked.includes('RIFF'), false);
      });
    }

    describe('its source can’t be recorded', () => {
      /** The stand-in store refuses new links while `what` runs. */
      async function unrecorded(what: () => Promise<unknown>): Promise<string> {
        const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
        const { getStudioDb } = await import('../sqlite/studio-db');
        const db = getStudioDb();
        for (const change of ['INSERT', 'UPDATE'])
          db.exec(`CREATE TEMP TRIGGER no_links_${change} BEFORE ${change} ON kv
            WHEN new.key = '${ADULT_LINKS_KEY}'
            BEGIN SELECT RAISE(ABORT, 'made up: not written'); END`);
        const errors = mock.method(console, 'error', () => undefined);
        try {
          return await what().then(
            () => 'kept',
            (error: Error) => error.message
          );
        } finally {
          errors.mock.restore();
          for (const change of ['INSERT', 'UPDATE']) db.exec(`DROP TRIGGER no_links_${change}`);
        }
      }
      const lines = () => [...comfyFiles.keys()].filter(name => name.startsWith('castcut-line'));
      for (const [name, read] of Object.entries({
        'the voice engine': (who: Who, sample: string) => readLine(who, sample),
        LTX: (who: Who, sample: string) => ltx(who, sample),
        'LTX, in a scene': (who: Who, sample: string) => ltx(who, sample, { inScene: true }),
      })) {
        it(`${name}: the line isn’t kept, and that is said`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const sample = await voiceSample(who, true);
          const said = await unrecorded(() => read(who, sample));
          assert.match(said, /^The line wasn’t kept: .* could not be recorded\. Try again\.$/);
          assert.deepEqual(lines(), []);
          if (name === 'the voice engine') assert.equal(reads, 1, 'not read again');
        });
        it(`guard: ${name}: in your own voice it is kept`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const sample = await voiceSample(who, false);
          assert.equal(await unrecorded(() => read(who, sample)), 'kept');
        });
      }
    });

    it('the records can’t be read: a sound is followed, and a line in it isn’t kept', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const sample = await voiceSample(who, false);
      const line = comfyFiles.get(nameOf(await readLine(who, sample)))!;
      const { appSoundsIn } = await import('./sound-source-server');
      const follows = async () => (await asWho(who, () => appSoundsIn(new Uint8Array(line)))) !== null;
      assert.equal(await follows(), false, 'your own voice: nothing to follow');
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb()
        .prepare(
          `INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES ('global', ?, '{broken', 9)`
        )
        .run(ADULT_LINKS_KEY);
      const errors = mock.method(console, 'error', () => undefined);
      try {
        assert.equal(await follows(), true, 'followed');
        await assert.rejects(readLine(who, sample), /^LineNotRecordedError: The line wasn’t kept/);
      } finally {
        errors.mock.restore();
      }
    });

    /** Every link kept, in anyone's list. */
    async function links(): Promise<string> {
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      const { getStudioDb } = await import('../sqlite/studio-db');
      return JSON.stringify(
        getStudioDb().prepare('SELECT scope, json FROM kv WHERE key = ?').all(ADULT_LINKS_KEY)
      );
    }
    /** A file picked as a film's music, ambience or effect: kept by its own route. */
    async function pick(who: Who, bytes: Buffer, name = 'door.wav', type = 'audio/wav') {
      const { POST } = await import('../../app/api/gallery/media/persist/route');
      const form = new FormData();
      form.set('kind', 'original');
      form.set('galleryEntryId', 'picked');
      form.set('file', new File([new Uint8Array(bytes)], name, { type }));
      return asWho(who, () =>
        POST(
          new Request('http://castcut.test/api/gallery/media/persist', {
            method: 'POST',
            body: form,
            headers: who.cookie ? { cookie: who.cookie } : {},
          })
        )
      );
    }
    const PICKED = '/api/gallery/media/picked?variant=original';
    /** Does a film with it under its shots go? As music, ambience and an effect. */
    async function filmsGo(who: Who): Promise<boolean[]> {
      const { filmSoundRefs } = await import('../adult/film-sounds');
      const { refuseHeldShotsFor } = await import('../gallery/adult-held-server');
      const shots = [{ url: await still(who), title: 'A' }];
      const effects = [{ id: 'fx', url: PICKED, name: 'a door', atSec: 1, gain: 1 }];
      const films = [
        { audioBedUrl: PICKED },
        { sound: { ambienceUrl: PICKED } },
        { sound: { effects } },
      ] as Parameters<typeof filmSoundRefs>[0][];
      return Promise.all(
        films.map(
          async film =>
            (await refuseHeldShotsFor(who.userId, shots, 'film', filmSoundRefs(film))) === null
        )
      );
    }
    const TIED: Record<string, (who: Who, sample: string) => Promise<Buffer>> = {
      'a read line': (who, sample) => bytesOf(readLine(who, sample)),
      'the voice sample': async (_who, sample) => comfyFiles.get(sample)!,
    };
    for (const [name, bytesFrom] of Object.entries(TIED)) {
      for (const state of ['pending', 'withheld'] as const) {
        for (const when of ['before', 'after'] as const) {
          it(`${name} picked as a film’s sound, the voice’s clip ${state} ${when}: it stays in, and leaves once that passes`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            const bytes = await bytesFrom(who, await voiceSample(who, true));
            if (when === 'before') withholdTake(who, true, [TAKE], state);
            assert.equal((await pick(who, bytes)).status, 200);
            if (when === 'after') {
              assert.deepEqual(await filmsGo(who), [true, true, true], 'nothing held');
              withholdTake(who, true, [TAKE], state);
            }
            assert.deepEqual(await filmsGo(who), [false, false, false]);
            letGo(who);
            assert.deepEqual(await filmsGo(who), [true, true, true]);
          });
        }
      }
    }
    it('picked as a film’s sound, its record can’t be written: it isn’t kept, and that is said', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const bytes = await bytesOf(readLine(who, await voiceSample(who, true)));
      const db = (await import('../sqlite/studio-db')).getStudioDb();
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      for (const change of ['INSERT', 'UPDATE'])
        db.exec(`CREATE TEMP TRIGGER no_picks_${change} BEFORE ${change} ON kv
          WHEN new.key = '${ADULT_LINKS_KEY}' BEGIN SELECT RAISE(ABORT, 'made up'); END`);
      const errors = mock.method(console, 'error', () => undefined);
      try {
        const answer = await pick(who, bytes);
        assert.equal(answer.status, 503);
        const said = (await answer.json()) as { error: string; soundNotRecorded?: boolean };
        assert.match(said.error, /^The sound wasn’t kept: .* could not be recorded\. Try again\.$/);
        assert.equal(said.soundNotRecorded, true);
        const { readGalleryOriginalFile } = await import('../gallery/media-store');
        assert.equal(readGalleryOriginalFile({ userId: who.userId, entryId: 'picked' }), null);
        // Any other sound needs no record.
        assert.equal((await pick(who, RECORDING)).status, 200);
      } finally {
        errors.mock.restore();
        for (const change of ['INSERT', 'UPDATE']) db.exec(`DROP TRIGGER no_picks_${change}`);
      }
    });
    it('guard: ordinary music, and a line in your own voice, picked: they leave, with no record', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const line = await bytesOf(readLine(who, await voiceSample(who, false)));
      withholdTake(who, true);
      const before = await links();
      for (const bytes of [RECORDING, line]) {
        assert.equal((await pick(who, bytes)).status, 200);
        assert.deepEqual(await filmsGo(who), [true, true, true]);
      }
      assert.equal((await links()) === before, true, 'no record');
    });

    /** A made-up sound file; `pictures`: a clip, else a recording in the same kind of file. */
    function container(ending: 'mp4' | 'webm', pictures: boolean, seconds = 4): Buffer {
      const dir = mkdtempSync(path.join(tmpdir(), 'castcut-clip-'));
      const out = path.join(dir, `made.${ending}`);
      try {
        execFileSync(
          'ffmpeg',
          [
            ...['-v', 'error', '-f', 'lavfi', '-i', `anoisesrc=seed=7:duration=${seconds}`],
            ...(pictures ? ['-f', 'lavfi', '-i', `color=size=64x64:rate=8:duration=${seconds}`] : []),
            ...['-c:a', ending === 'mp4' ? 'aac' : 'libopus'],
            ...(pictures ? ['-c:v', ending === 'mp4' ? 'mpeg4' : 'libvpx'] : []),
            out,
          ],
          { stdio: 'ignore' }
        );
        return readFileSync(out);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    /** How the server knows a clip's content: each alone. */
    const KNOWN: Record<string, (who: Who, sha256: string) => Promise<void>> = {
      'a hold': async () => undefined,
      'a stored check': async (_who, sha256) => {
        const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
        const { adultFileKey } = await import('../gallery/adult-check');
        writeComfyFileCheck(adultFileKey({ filename: 'x.mp4' })!, sha256, 'clear', 'made up');
      },
      'a link': async (who, sha256) => {
        const { linkToolOutputByHash } = await import('../adult/tool-output-server');
        linkToolOutputByHash(who.userId, [{ sha256, readFrom: null }], [
          { filename: 'of-it.png', subfolder: '', type: 'output' },
        ]);
      },
    };
    for (const [known, know] of Object.entries(KNOWN)) {
      for (const state of ['pending', 'withheld'] as const) {
        it(`a clip known by ${known} used as your own recording, ${state}: the voice stays in, and leaves once that passes`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          for (const ending of ['mp4', 'webm'] as const) {
            const clip = container(ending, true);
            comfyFiles.set(TAKE, clip);
            await know(who, createHash('sha256').update(clip).digest('hex'));
            if (known === 'a hold') withholdTake(who, true, [TAKE], state);
            const voice = await newVoice(who, clip);
            if (known !== 'a hold') {
              assert.equal(await waysOf(who, voice), 5, 'nothing held yet');
              withholdTake(who, true, [TAKE], state);
            }
            assert.equal(await waysOf(who, voice), 0, ending);
            letGo(who);
            assert.equal(await waysOf(who, voice), 5, ending);
          }
        });
      }
    }
    for (const state of ['pending', 'withheld'] as const) {
      for (const ending of ['mp4', 'webm'] as const) {
        for (const when of ['before', 'after'] as const) {
          it(`a known ${ending} clip picked for a film’s sound, ${state} ${when}: it stays in, and leaves once that passes`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            const clip = container(ending, true);
            comfyFiles.set(TAKE, clip);
            if (when === 'before') withholdTake(who, true, [TAKE], state);
            else await KNOWN['a stored check']!(who, createHash('sha256').update(clip).digest('hex'));
            assert.equal((await pick(who, clip)).status, 200);
            if (when === 'after') {
              assert.deepEqual(await filmsGo(who), [true, true, true], 'nothing held');
              withholdTake(who, true, [TAKE], state);
            }
            assert.deepEqual(await filmsGo(who), [false, false, false]);
            letGo(who);
            assert.deepEqual(await filmsGo(who), [true, true, true]);
          });
        }
      }
    }
    it('a known clip in its own file used as a film’s sound: it stays in, and leaves once that passes', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const clip = container('mp4', true);
      comfyFiles.set(TAKE, clip);
      withholdTake(who, true);
      assert.equal((await pick(who, clip, 'clip.mp4', 'video/mp4')).status, 200);
      assert.deepEqual(await filmsGo(who), [false, false, false]);
      letGo(who);
      assert.deepEqual(await filmsGo(who), [true, true, true]);
    });
    it('a clip its check refused, used as your own recording: the voice stays in', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const clip = container('mp4', true);
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      writeComfyFileCheck('f:made-up', createHash('sha256').update(clip).digest('hex'), 'withheld', 'made up');
      assert.equal(await waysOf(who, await newVoice(who, clip)), 0);
    });
    it('guard: ordinary sounds picked for a film: they leave as before', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, true);
      const sounds = [RECORDING, container('mp4', false), container('webm', false, 60)];
      for (const bytes of sounds) await lipSync(who, bytes);
      const before = await links();
      for (const bytes of [...sounds, container('mp4', true), container('webm', true)]) {
        assert.equal((await pick(who, bytes)).status, 200);
        assert.deepEqual(await filmsGo(who), [true, true, true]);
      }
      assert.equal((await links()) === before, true, 'no record');
    });
    it('guard: ordinary recordings: they leave as before', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, true);
      const long = container('webm', false, 60);
      assert.equal(long.includes('V_'), true, 'its sound data has the letters by chance');
      const own = [RECORDING, container('mp4', false), container('webm', false), long];
      for (const bytes of own) await lipSync(who, bytes);
      const before = await links();
      for (const bytes of [...own, container('mp4', true)]) {
        assert.equal(await waysOf(who, await newVoice(who, bytes)), 5);
      }
      assert.equal((await links()) === before, true, 'no record');
    });
  });
}
