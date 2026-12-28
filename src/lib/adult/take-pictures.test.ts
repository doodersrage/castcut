/**
 * A take's hold comes off once every picture it is about, and every picture of its Gallery row, was
 * read by the server and has passed. ComfyUI and the vision model are stand-ins; made-up pictures
 * only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  TAKE,
  comfyFiles,
  histories,
  leavesBy,
  ownCheckAsksTheSame,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const A = TAKE;
const B = 'another-file.png';
const ID = 'the-take';
const JOB = 'job-of-the-take';
const JOB_2 = 'job-of-the-repair';
const T0 = Date.now() - 3 * 3600e3;

const load = async () => ({
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  held: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  media: await import('../gallery/media-store'),
  check: await import('../gallery/adult-check'),
  storage: await import('../../app/api/storage/route'),
});

const ref = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const sum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const flat = (background: string) =>
  sharp({ create: { width: 256, height: 256, channels: 3, background } }).png().toBuffer();

const YES = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
const NO = { answer: 'no', confidence: 95, people: 1, youngestAge: 14, bare: 'no' };
/** How a picture reads: a plain yes, a plain no, or no answer at all. */
type Says = 'yes' | 'no' | 'none';

/** The page's save of the take, through the real route. */
async function save(
  who: Who,
  row: { files: string[]; mark: Record<string, unknown> | null; job?: string; at?: number }
): Promise<void> {
  const { check, storage } = await load();
  const at = row.at ?? T0;
  const entry = {
    id: ID,
    promptId: row.job ?? JOB,
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: at,
    completedAt: at + 1000,
    comfyUrl: COMFY,
    images: row.files.map(ref),
    ...(row.mark ? { adultCheck: { at: Date.now(), ...row.mark } } : {}),
  };
  const answer = await storage.POST(
    new Request('http://castcut.test/api/storage', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      },
      body: JSON.stringify({
        namespace: 'comfy-gallery',
        data: check.galleryEntriesForSync([entry] as never),
      }),
    })
  );
  assert.equal(answer.status, 200);
}

const waiting = (sha256?: string) => ({ state: 'pending', ...(sha256 ? { sha256 } : {}) });
const couldNotRun = (sha256?: string) => ({
  state: 'withheld',
  cause: 'age',
  reason: 'no readable answer from the vision model',
  ...(sha256 ? { sha256 } : {}),
});

/** The ComfyUIs a row has; anything else asked for fails its row, and is never sent. */
let comfyHosts = new Set<string>();
let strayed: string[] = [];

afterEach(async () => {
  const { release, verdicts } = await load();
  await release.adultReleasesIdle();
  const asked = strayed;
  strayed = [];
  comfyHosts = new Set();
  verdicts.setServerGateAskForTests(null);
  release.resetAdultReleasesForTests();
  assert.deepEqual(asked, [], 'only the stand-ins are asked');
});

/**
 * A take whose first picture (A, red) and another (B, blue) are in ComfyUI, and what the vision
 * model says of each. A small copy is green, and reads as a yes.
 */
async function begin(mode: Mode, says: { a: Says; b: Says }) {
  const m = await load();
  const who = userOf(mode);
  comfyHosts.add(new URL(COMFY).host);
  comfyFirst(url => {
    if (comfyHosts.has(url.host)) return null;
    strayed.push(url.host);
    throw new Error(`no stand-in for ${url.host}`);
  });
  await pictureCheckAnswers();
  // One model: a file's own check gets the same answers as the hold's.
  ownCheckAsksTheSame();
  m.release.resetAdultReleasesForTests();
  const a = await flat('#c02020');
  const b = await flat('#2020c0');
  comfyFiles.set(A, a);
  comfyFiles.set(B, b);
  m.owners.recordComfyJobOwner(JOB, who.userId ?? '', { comfyUrl: COMFY });
  const asked: string[] = [];
  m.verdicts.setServerGateAskForTests((async ({ imageDataUrl }: { imageDataUrl: string }) => {
    const bytes = Buffer.from(imageDataUrl.split(',')[1]!, 'base64');
    const [red, green, blue] = (await sharp(bytes).stats()).channels;
    const which = red!.mean > blue!.mean ? 'a' : 'b';
    asked.push(green!.mean > 100 ? 'small copy' : which);
    const said = green!.mean > 100 ? 'yes' : says[which];
    return said === 'none'
      ? { available: false, reply: null }
      : { available: true, reply: said === 'yes' ? YES : NO };
  }) as never);
  const settle = async () => {
    await m.release.adultReleasesIdle();
    m.held.resetAdultHeldRegisterCache();
  };
  return {
    ...m,
    who,
    a,
    b,
    asked,
    settle,
    hold: () => m.held.readAdultHeldRegister(who.userId).entries[ID],
    /** By how many of the ways out this file goes, on the second try. */
    leaves: async (name: string) => {
      await leavesBy(who, view(name));
      await settle();
      return (await leavesBy(who, view(name))).length;
    },
  };
}

type Case = {
  a: Says;
  b: Says;
  free: boolean;
  /** The pictures the model has to be asked about. */
  asks: string[];
  /** The hold's files, and the row's. */
  held?: string[];
  row?: string[];
  /** The job the row names, when it is another. */
  job?: string;
  /** B is an output of the take's own job. */
  sameJob?: true;
  gone?: 'with a small copy' | 'altogether';
  /** The row is an older one. */
  older?: true;
};

const CASES: Record<string, Case> = {
  'another file in the row': { a: 'no', b: 'yes', free: false, asks: ['a'] },
  'another file in the row, no answer for the first': {
    a: 'none',
    b: 'yes',
    free: false,
    asks: ['a'],
  },
  'the file is gone, a small copy is kept': {
    a: 'no',
    b: 'yes',
    free: false,
    asks: [],
    row: [A],
    gone: 'with a small copy',
  },
  'an older row, saved by a second browser': { a: 'no', b: 'yes', free: false, asks: ['a'], older: true },
  'no picture can be read': {
    a: 'no',
    b: 'yes',
    free: false,
    asks: [],
    row: [A],
    gone: 'altogether',
  },
  'a new file in the row, both pass': {
    a: 'yes',
    b: 'yes',
    free: true,
    asks: ['a', 'b'],
    job: JOB_2,
  },
  'a new file and a new job in the row, both pass': {
    a: 'yes',
    b: 'yes',
    free: true,
    asks: ['a', 'b'],
    job: JOB_2,
    older: true,
  },
  'a new file in the row, the first not passed': {
    a: 'no',
    b: 'yes',
    free: false,
    asks: ['a'],
    job: JOB_2,
  },
  'two pictures, both pass': {
    a: 'yes',
    b: 'yes',
    free: true,
    asks: ['a', 'b'],
    held: [A, B],
    row: [A, B],
    sameJob: true,
  },
  'two pictures, one in the row': {
    a: 'yes',
    b: 'no',
    free: false,
    asks: ['b'],
    held: [A, B],
    row: [A],
    sameJob: true,
  },
  'its file comes later, from its own job': {
    a: 'yes',
    b: 'yes',
    free: true,
    asks: ['a'],
    held: [],
    row: [A],
  },
  'its file comes later, from another job': {
    a: 'no',
    b: 'yes',
    free: false,
    asks: ['a'],
    held: [],
    job: JOB_2,
  },
  'the same file in the row, it passes': { a: 'yes', b: 'yes', free: true, asks: ['a'], row: [A] },
};

for (const mode of MODES) {
  describe(`a take’s hold and its pictures (${mode})`, () => {
    for (const [what, want] of Object.entries(CASES)) {
      for (const [start, mark] of [
        ['waiting', waiting],
        ["the check couldn't run", couldNotRun],
      ] as const) {
        for (const hashed of [false, true]) {
          const title = `${what}; ${start}, ${hashed ? 'with' : 'without'} a hash`;
          it(title, { timeout: 60_000 }, async () => {
            const t = await begin(mode, want);
            const owner = t.who.userId ?? '';
            if (want.job) t.owners.recordComfyJobOwner(want.job, owner, { comfyUrl: COMFY });
            if ([...(want.held ?? []), ...(want.row ?? [B])].includes(B)) {
              t.owners.recordComfyFileOwner(ref(B), owner, 'output', { promptId: want.job ?? JOB });
            }
            histories.set(JOB, { files: want.sameJob ? [A, B] : [A], endedAt: T0 + 1000 });
            if (want.job) histories.set(want.job, { files: [B], endedAt: T0 + 2000 });

            await save(t.who, { files: want.held ?? [A], mark: mark(hashed ? sum(t.a) : undefined) });
            await t.settle();
            assert.equal(t.hold()?.k.length, (want.held ?? [A]).length, 'by its files');

            if (want.gone) comfyFiles.delete(A);
            if (want.gone === 'with a small copy') {
              const small = await sharp({
                create: { width: 64, height: 64, channels: 3, background: '#90b0ff' },
              })
                .jpeg()
                .toBuffer();
              t.media.persistGalleryThumbFile({
                userId: t.who.userId,
                entryId: ID,
                index: 0,
                buffer: small,
              });
            }
            const row = want.row ?? [B];
            await save(t.who, {
              files: row,
              mark: { state: 'passed', sha256: sum(row[0] === A ? t.a : t.b) },
              job: want.job,
              at: want.older ? T0 - 5000 : T0 + 5000,
            });
            await t.settle();
            if (!want.gone) await t.leaves(row[0]!);

            assert.equal(!t.hold(), want.free, 'is it let go?');
            assert.deepEqual(
              want.asks.filter(each => !t.asked.includes(each)),
              [],
              'pictures nobody was asked about'
            );
            // Its file is back.
            comfyFiles.set(A, t.a);
            assert.equal(await t.leaves(A), want.free ? 7 : 0, 'ways out of the first picture');
          });
        }
      }
    }
  });
}

/** The server's notices that a held picture can't be read any more. */
async function unreadNotices(): Promise<{ key: string; owner: string; json: string }[]> {
  const { getStudioDb } = await import('../sqlite/studio-db');
  return getStudioDb()
    .prepare("SELECT key, owner, json FROM server_notices WHERE key LIKE 'adult-held-unread:%'")
    .all() as { key: string; owner: string; json: string }[];
}

/** Puts something before the stand-in ComfyUI: null leaves the answer to it. */
function comfyFirst(answer: (url: URL) => Response | null): void {
  const inner = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    const url = new URL(args[0] instanceof Request ? args[0].url : String(args[0]));
    return answer(url) ?? inner(...args);
  }) as typeof fetch;
}
const nameIn = (url: URL) => url.searchParams.get('filename');

const graphOf = (text: string) => ({
  '1': { class_type: 'CLIPTextEncode', inputs: { text } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry' } },
  '3': {
    class_type: 'KSampler',
    inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed: 1 },
  },
});

for (const mode of MODES) {
  describe(`a take’s hold and its pictures, further (${mode})`, () => {
    /** Two pictures, each of another job. */
    const start = async (says: { a: Says; b: Says } = { a: 'yes', b: 'yes' }) => {
      const t = await begin(mode, says);
      const owner = t.who.userId ?? '';
      t.owners.recordComfyJobOwner(JOB_2, owner, { comfyUrl: COMFY });
      t.owners.recordComfyFileOwner(ref(B), owner, 'output', { promptId: JOB_2 });
      histories.set(JOB, { files: [A], endedAt: T0 + 1000 });
      histories.set(JOB_2, { files: [B], endedAt: T0 + 2000 });
      const passed = async (files: string[], job = JOB_2) => {
        await save(t.who, { files, mark: { state: 'passed' }, job });
      };
      return { ...t, owner, passed };
    };

    it('two pictures and one hash', async () => {
      for (const there of [false, true]) {
        const t = await start();
        await save(t.who, { files: [A], mark: waiting() });
        await save(t.who, { files: [B], mark: waiting(sum(t.b)), job: JOB_2 });
        assert.equal(t.hold()?.h, sum(t.b));
        if (!there) comfyFiles.delete(A);
        await t.passed([B]);
        await t.settle();
        assert.equal(!t.hold(), there, there ? 'both passed' : 'one unread');
        assert.equal(t.asked.includes('a'), there);
        if (there) continue;
        const { getStudioDb } = await import('../sqlite/studio-db');
        for (const table of ['kv', 'gallery_entries', 'comfy_file_checks']) {
          getStudioDb().exec(`DELETE FROM ${table}`);
        }
      }
    });

    it('a save that names another job', async () => {
      const t = await start({ a: 'no', b: 'yes' });
      await save(t.who, { files: [], mark: waiting() });
      await save(t.who, { files: [], mark: waiting(), job: JOB_2 });
      assert.equal(t.hold()?.p, JOB);
      assert.equal(
        t.held.adultHeldIndexForUser(t.who.userId).held({ promptId: JOB_2 }),
        true,
        'the new job is held too'
      );
      await t.passed([B]);
      await t.settle();
      assert.equal(!t.hold(), false);
      assert.equal(t.asked.includes('a'), true);
      assert.equal(t.hold()?.p, JOB, 'as it was');
      assert.equal(await t.leaves(A), 0);
    });

    it('a job with a second output', async () => {
      for (const b of ['none', 'yes'] as const) {
        const t = await start({ a: 'yes', b });
        t.owners.recordComfyFileOwner(ref('its-second.png'), t.owner, 'output', { promptId: JOB });
        comfyFiles.set('its-second.png', t.b);
        histories.set(JOB, { files: [A, 'its-second.png'], endedAt: T0 + 1000 });
        await save(t.who, { files: [], mark: waiting() });
        await t.passed([A], JOB);
        await t.settle();
        assert.equal(t.asked.includes('b'), true);
        assert.equal(!t.hold(), b === 'yes');
        const { getStudioDb } = await import('../sqlite/studio-db');
        getStudioDb().exec('DELETE FROM comfy_file_checks');
      }
    });

    it('a job with no output on record', async () => {
      const t = await start();
      await save(t.who, { files: [], mark: waiting(), job: 'a-job-with-none' });
      await t.passed([B]);
      await t.settle();
      assert.equal(!t.hold(), false);
    });

    it('an older name, in ComfyUI’s history', async () => {
      const t = await start();
      await save(t.who, { files: [A], mark: waiting() });
      await t.passed([B]);
      await t.settle();
      assert.equal(!t.hold(), true);
      assert.deepEqual([...new Set(t.asked)].sort(), ['a', 'b']);
      assert.equal((await unreadNotices()).length, 0);
    });

    it('…and the history no longer has the job: said once', async () => {
      const t = await start();
      await save(t.who, { files: [A], mark: waiting() });
      histories.delete(JOB);
      for (const files of [[B], [B, B]]) {
        await t.passed(files);
        await t.settle();
        assert.equal(!t.hold(), false);
      }
      const said = await unreadNotices();
      assert.equal(said.length, 1);
      assert.equal(said[0]!.owner, '', 'owned by no one');
      assert.match(said[0]!.json, /take id: the-take/);
      assert.match(said[0]!.json, /can still be used inside it/);
      assert.doesNotMatch(said[0]!.json, /release|another-file|a-take|a portrait/i);
    });

    it('the row before this save', async () => {
      const t = await start({ a: 'none', b: 'yes' });
      histories.delete(JOB);
      await save(t.who, { files: [A], mark: waiting() });
      await t.passed([A], JOB);
      await t.settle();
      assert.deepEqual(t.asked, ['a']);
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().exec('DELETE FROM comfy_file_checks');
      await t.passed([B]);
      await t.settle();
      assert.deepEqual([...new Set(t.asked.slice(1))].sort(), ['a', 'b']);
      assert.equal(!t.hold(), false);
      assert.equal((await unreadNotices()).length, 0, 'it was found and read');
    });

    for (const [order, saves] of [
      ['its own first', [A, B, 'a-third.png']],
      ['its own second', [B, A, 'a-third.png']],
    ] as const)
    it(`several saves before the queue runs, ${order}`, async () => {
      const t = await start();
      histories.delete(JOB);
      await save(t.who, { files: [A], mark: waiting() });
      // Another take is being read first.
      let go = () => {};
      const blocked = new Promise<void>(resolve => (go = resolve));
      const inner = globalThis.fetch;
      globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
        if (String(args[0]).includes('first-in-line.png')) await blocked;
        return inner(...args);
      }) as typeof fetch;
      const gallery = await import('../sqlite/gallery');
      const first = (state: string) =>
        gallery.upsertGalleryEntries(t.owner, [
          {
            id: 'first-in-line',
            promptId: 'job-first',
            prompt: 'a portrait',
            status: 'completed',
            queuedAt: 1,
            comfyUrl: COMFY,
            images: [ref('first-in-line.png')],
            adultCheck: { state, at: 1 },
          },
        ] as never);
      first('pending');
      first('passed');
      comfyFiles.set('a-third.png', t.b);
      for (const file of saves) await t.passed([file], file === A ? JOB : JOB_2);
      assert.equal(t.asked.length, 0);
      go();
      await t.settle();
      assert.equal(t.asked.includes('a'), true);
      assert.equal(!t.hold(), true, 'all have passed');
    });

    it('one name on two ComfyUIs', async () => {
      const t = await start();
      const SECOND = 'http://127.0.0.2:8188';
      const { configuredEngineAddresses } = await import('../server/engine-addresses');
      process.env.COMFYUI_POOL = `${COMFY},${SECOND}`;
      comfyHosts.add(new URL(SECOND).host);
      try {
        assert.equal(new Set(configuredEngineAddresses('comfyui')).size, 2);
        const { getStudioDb } = await import('../sqlite/studio-db');
        getStudioDb()
          .prepare('UPDATE comfy_owned_jobs SET comfy_url = ? WHERE prompt_id = ?')
          .run(SECOND, JOB);
        // Two ComfyUIs, one file name.
        comfyFirst(url =>
          url.host === '127.0.0.2:8188' ? new Response('no', { status: 404 }) : null
        );
        await save(t.who, { files: [A], mark: waiting() });
        await t.passed([A], JOB);
        await t.settle();
        assert.equal(!t.hold(), false);
        // Its address is no longer set up here.
        process.env.COMFYUI_POOL = '';
        t.release.resetAdultReleasesForTests();
        await t.passed([A, A], JOB);
        await t.settle();
        assert.equal(!t.hold(), false);
        assert.equal((await unreadNotices()).length, 1, 'said when its own ComfyUI had none');
      } finally {
        delete process.env.COMFYUI_POOL;
      }
    });

    describe('two ComfyUIs are set up, and the job is on record without its address', () => {
      const SECOND = 'http://127.0.0.2:8188';
      const appNotices = async () => {
        const { getStudioDb } = await import('../sqlite/studio-db');
        return getStudioDb()
          .prepare(
            "SELECT owner, json FROM server_notices WHERE key LIKE 'adult-held-no-comfy:%'"
          )
          .all() as { owner: string; json: string }[];
      };
      const says = async () =>
        (await appNotices()).map(({ owner, json }) => {
          const { title, body } = JSON.parse(json) as { title: string; body: string };
          return `${owner}${title}: ${body}`;
        });
      const ONE =
        '1 take stays held: The ComfyUI it was made on isn’t known or isn’t set up any more, so ' +
        'the adult check can’t read its pictures.';
      const TWO =
        '2 takes stay held: The ComfyUI they were made on isn’t known or isn’t set up any more, ' +
        'so the adult check can’t read their pictures.';
      const two = async () => {
        const t = await start();
        process.env.COMFYUI_POOL = SECOND;
        comfyHosts.add(new URL(SECOND).host);
        const { getStudioDb } = await import('../sqlite/studio-db');
        getStudioDb().prepare('UPDATE comfy_owned_jobs SET comfy_url = NULL').run();
        return t;
      };
      afterEach(() => {
        delete process.env.COMFYUI_POOL;
      });

      it('what is read has the hold’s own hash', async () => {
        const t = await two();
        await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
        await t.passed([A], JOB);
        await t.settle();
        assert.equal(!t.hold(), true);
        assert.deepEqual(await says(), []);
      });

      it('…read from the second one', async () => {
        const t = await two();
        comfyFirst(url =>
          nameIn(url) !== A
            ? null
            : new Response(new Uint8Array(url.host === new URL(SECOND).host ? t.a : t.b), {
                headers: { 'content-type': 'image/png' },
              })
        );
        await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
        await t.passed([A], JOB);
        await t.settle();
        assert.equal(!t.hold(), true);
        assert.deepEqual(await says(), []);
      });

      it('…another hash: said', async () => {
        const t = await two();
        await save(t.who, { files: [A], mark: waiting(sum(t.b)) });
        for (const files of [[A], [A, A]]) {
          await t.passed(files, JOB);
          await t.settle();
          assert.equal(!t.hold(), false);
        }
        assert.deepEqual(await says(), [ONE]);
      });

      it('…and the one asked doesn’t answer', async () => {
        const t = await two();
        comfyFirst(url => {
          if (nameIn(url) === A) throw new TypeError('fetch failed');
          return null;
        });
        await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
        await t.passed([A], JOB);
        await t.settle();
        assert.equal(!t.hold(), false);
        assert.deepEqual(await says(), []);
      });

      it('a ComfyUI that isn’t set up any more: said once for the app, with how many', async () => {
        const t = await two();
        await save(t.who, { files: [A], mark: waiting() });
        for (const files of [[A], [A, A]]) {
          await t.passed(files, JOB);
          await t.settle();
          assert.equal(!t.hold(), false);
        }
        assert.deepEqual(await says(), [ONE]);
        assert.equal((await unreadNotices()).length, 0, 'not said a second time for the take');
        // Another take of such a job: the same notice, with its number.
        const gallery = await import('../sqlite/gallery');
        t.owners.recordComfyJobOwner('job-other', t.owner);
        const other = (state: string) =>
          gallery.upsertGalleryEntries(t.owner, [
            {
              id: 'other-take',
              promptId: 'job-other',
              prompt: 'a portrait',
              status: 'completed',
              queuedAt: 1,
              comfyUrl: COMFY,
              images: [ref('other.png')],
              adultCheck: { state, at: Date.now() },
            },
          ] as never);
        other('pending');
        other('passed');
        await t.settle();
        assert.deepEqual(await says(), [TWO]);
        // Only one is set up again: that is where both jobs ran.
        delete process.env.COMFYUI_POOL;
        await t.passed([A], JOB);
        await t.settle();
        assert.equal(!t.hold(), true);
        assert.deepEqual(await says(), []);
      });
    });

    it('two scenes with other settings: the questions asked', async () => {
      const t = await start();
      const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
      recordSubmittedGraph({
        promptId: JOB,
        graph: graphOf('a woman in a red dress gives a seductive look'),
        scene: { rating: 'suggestive' },
      });
      recordSubmittedGraph({
        promptId: JOB_2,
        graph: graphOf('a nude figure study'),
        scene: { rating: 'explicit' },
      });
      const questions: string[] = [];
      t.verdicts.setServerGateAskForTests((async (input: {
        imageDataUrl: string;
        clothed: boolean;
      }) => {
        const bytes = Buffer.from(input.imageDataUrl.split(',')[1]!, 'base64');
        const isA = bytes.equals(t.a);
        questions.push(`${isA ? 'a' : 'b'}${input.clothed ? ' bare skin' : ''}`);
        return { available: true, reply: { ...YES, bare: isA ? 'yes' : 'no' } };
      }) as never);
      await save(t.who, { files: [A], mark: waiting() });
      await t.passed([B]);
      await t.settle();
      assert.equal(questions.includes('a bare skin'), true);
      assert.equal(t.hold()?.s, 'withheld');
    });

    it('two jobs: which check is asked', async () => {
      const t = await start({ a: 'yes', b: 'none' });
      const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
      recordSubmittedGraph({ promptId: JOB, graph: graphOf('a lighthouse at dawn') });
      recordSubmittedGraph({ promptId: JOB_2, graph: graphOf('a nude figure study') });
      await save(t.who, { files: [A], mark: { state: 'pending', classify: true } });
      assert.equal(t.hold()?.n, 'p');
      await t.passed([B]);
      await t.settle();
      assert.equal(t.asked.includes('b'), true);
      assert.equal(!t.hold(), false);
    });

    it('a new hash while the check runs', async () => {
      const t = await start();
      const further = sum(Buffer.from('another picture of the take'));
      await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
      let linked = 0;
      t.verdicts.setServerGateAskForTests((async () => {
        linked += 1;
        if (linked === 1) {
          t.held.sealAdultHold(t.owner, ID, [{ file: ref(A), sha256: further, first: false }]);
        }
        return { available: true, reply: YES };
      }) as never);
      await t.passed([A], JOB);
      await t.settle();
      assert.equal(linked > 0, true);
      assert.equal(!t.hold(), false);
    });

    it('ComfyUI doesn’t answer for it, then it does', async () => {
      const t = await start();
      let off = true;
      comfyFirst(url => {
        if (off && (url.pathname.endsWith(`/${JOB}`) || nameIn(url) === A)) {
          throw new TypeError('fetch failed');
        }
        return null;
      });
      await save(t.who, { files: [A], mark: waiting() });
      await t.passed([B]);
      await t.settle();
      assert.equal(!t.hold(), false);
      assert.deepEqual(await unreadNotices(), []);
      off = false;
      await t.passed([B]);
      await t.settle();
      assert.equal(!t.hold(), true);
    });

    it('its file is gone, and the kept original has another hash', async () => {
      const t = await start();
      const keep = (buffer: Buffer) =>
        t.media.persistGalleryOriginalFile({
          userId: t.who.userId,
          entryId: ID,
          index: 0,
          buffer,
          contentType: 'image/png',
          filename: A,
        });
      await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
      comfyFiles.delete(A);
      keep(t.b);
      for (const files of [[A], [A, A]]) {
        await t.passed(files, JOB);
        await t.settle();
        assert.equal(!t.hold(), false, 'other bytes, the second time too');
      }
    });

    it('…and the kept original has its hash', async () => {
      const t = await start();
      await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
      comfyFiles.delete(A);
      t.media.persistGalleryOriginalFile({
        userId: t.who.userId,
        entryId: ID,
        index: 0,
        buffer: t.a,
        contentType: 'image/png',
        filename: A,
      });
      await t.passed([A], JOB);
      await t.settle();
      assert.equal(!t.hold(), true);
    });

    it('a stored pass and the content it is for', async () => {
      for (const known of [false, true]) {
        const t = await start();
        await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
        comfyFiles.delete(A);
        t.verdicts.writeGateVerdict(
          t.verdicts.gateFileKey(ref(A))!,
          known ? sum(t.a) : sum(t.b),
          'clear',
          ['age', 'bare'],
          'passed'
        );
        await t.passed([B]);
        await t.settle();
        assert.equal(!t.hold(), known);
        const { getStudioDb } = await import('../sqlite/studio-db');
        getStudioDb().exec('DELETE FROM comfy_file_checks');
      }
    });

    it('two names of one content', async () => {
      const t = await start();
      const linked = sum(Buffer.from('its other picture'));
      await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
      t.held.sealAdultHold(t.owner, ID, [{ file: ref(A), sha256: linked, first: false }]);
      t.verdicts.writeGateVerdict('gate:f:0', linked, 'clear', ['age', 'bare'], 'passed');
      t.verdicts.writeGateVerdict('gate:f:1', linked, 'withheld', ['age'], 'no');
      await t.passed([A], JOB);
      await t.settle();
      assert.equal(!t.hold(), false);
    });

    it('an upload, which has no job and no file', async () => {
      const { holdGalleryEntryOnServer } = await import('../sqlite/gallery');
      for (const same of [false, true]) {
        const t = await start();
        const id = same ? 'upload-1' : 'upload-2';
        holdGalleryEntryOnServer(t.owner, id, Date.now(), sum(t.a));
        t.media.persistGalleryOriginalFile({
          userId: t.who.userId,
          entryId: id,
          index: 0,
          buffer: same ? t.a : t.b,
          contentType: 'image/png',
          filename: 'mine.png',
        });
        const gallery = await import('../sqlite/gallery');
        gallery.upsertGalleryEntries(t.owner, [
          {
            id,
            promptId: `upload-${id}`,
            prompt: '',
            status: 'completed',
            queuedAt: 1,
            comfyUrl: '',
            images: [ref('mine.png')],
            adultCheck: { state: 'passed', at: Date.now() },
          },
        ] as never);
        await t.settle();
        assert.equal(!t.held.readAdultHeldRegister(t.who.userId).entries[id], same);
      }
    });

    describe('no file and no hash', () => {
      const HELD = 'kept-upload';
      const push = async (owner: string, row: Record<string, unknown>) => {
        const gallery = await import('../sqlite/gallery');
        gallery.upsertGalleryEntries(owner, [
          { id: HELD, prompt: '', queuedAt: 1, comfyUrl: '', images: [], ...row },
        ] as never);
      };
      const passed = () => ({ state: 'passed', at: Date.now() });

      for (const [named, images] of [
        ['with its file', [{ filename: 'mine.png', subfolder: '', type: 'input' }]],
        ['with no file', []],
      ] as const) {
        it(`an upload saved for the first time, ${named}: said once`, async () => {
          const { holdGalleryEntryOnServer } = await import('../sqlite/gallery');
          const t = await start();
          holdGalleryEntryOnServer(t.owner, HELD);
          t.media.persistGalleryOriginalFile({
            userId: t.who.userId,
            entryId: HELD,
            index: 0,
            buffer: t.a,
            contentType: 'image/png',
            filename: 'mine.png',
          });
          for (const prompt of ['', 'saved again']) {
            await push(t.owner, {
              promptId: 'upload-1',
              status: 'completed',
              prompt,
              images,
              adultCheck: passed(),
            });
            await t.settle();
            assert.equal(!t.held.readAdultHeldRegister(t.who.userId).entries[HELD], false);
          }
          assert.deepEqual(
            (await unreadNotices()).map(({ owner, json }) => {
              const { title, body } = JSON.parse(json) as { title: string; body: string };
              return `${owner}${title}. ${body}`;
            }),
            [
              'A take stays held: the app can’t tell which picture it was held for. The take can’t ' +
                'leave the app; it can still be used inside it. (take id: kept-upload)',
            ]
          );
        });
      }

      for (const promptId of ['', 'job-failed']) {
        const of = promptId ? 'with' : 'without';
        it(`a job that failed, ${of} its id`, async () => {
          const t = await start();
          await push(t.owner, {
            promptId,
            status: 'error',
            adultCheck: { state: 'pending', at: Date.now() },
          });
          await push(t.owner, { promptId, status: 'error', adultCheck: passed() });
          await t.settle();
          assert.equal(!t.held.readAdultHeldRegister(t.who.userId).entries[HELD], false);
          assert.deepEqual(await unreadNotices(), []);
        });
      }
    });

    it('a picture check’s record beside a take’s', async () => {
      const t = await start();
      const take = (id: string, promptId: string, file: string) => ({
        id,
        promptId,
        images: [ref(file)],
      });
      t.held.recordAdultPictureCheckHold(
        t.owner,
        take('checked', JOB, A),
        { file: ref(A), sha256: sum(t.a) },
        [take('made-from-it', JOB_2, B)]
      );
      const { adultPictureCheckRecordId, adultFileKey } = await import('../gallery/adult-check');
      const { proveHoldReads } = await import('./hold-reads-server');
      const kept = await proveHoldReads(t.owner, adultPictureCheckRecordId('checked'), [
        { file: ref(A), sha256: sum(t.a), modifiedMs: T0, comfyUrl: COMFY },
      ]);
      assert.deepEqual(kept, [adultFileKey(ref(A))]);
    });

    it('a small copy’s hash beside a kept original', async () => {
      const t = await start();
      const small = await sharp(t.a).resize(64).webp().toBuffer();
      const where = { userId: t.who.userId, entryId: ID, index: 0 };
      t.media.persistGalleryOriginalFile({
        ...where,
        buffer: t.a,
        contentType: 'image/png',
        filename: A,
      });
      t.media.persistGalleryThumbFile({ ...where, buffer: small });
      await save(t.who, { files: [A], mark: waiting(sum(t.a)) });
      t.held.sealAdultHold(t.owner, ID, [{ file: ref(A), sha256: sum(small), first: false }]);
      await t.passed([A], JOB);
      await t.settle();
      assert.equal(!t.hold(), true);
    });
  });
}
