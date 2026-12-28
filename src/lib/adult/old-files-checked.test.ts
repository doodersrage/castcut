/**
 * A picture or clip from saved data gets its own check before it leaves, unless a Gallery row the
 * server itself confirmed speaks for it; and the background picture check reads those files too.
 * ComfyUI and the checks are stand-ins; every way out is asked.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  usableInApp,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';
import { checkedSinceUpdateText } from './nudity-model-status';

setUpExits();

const load = async () => ({
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  held: await import('../sqlite/adult-held'),
  gallery: await import('../sqlite/gallery'),
  media: await import('../gallery/media-store'),
  owners: await import('../sqlite/comfy-file-owners'),
  check: await import('../gallery/adult-check'),
  egress: await import('./untraced-egress-server'),
  pass: await import('./background-picture-check-server'),
  sha: (await import('../gallery/adult-seal-server')).sha256Hex,
});
type Loaded = Awaited<ReturnType<typeof load>>;

const PLAIN = 'a lighthouse at dawn';
const ADULT = 'A nude woman, explicit.';
const ALL = 7;
const output = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const jobOf = (name: string) => `job-of-${name}`;
const idOf = (name: string) => `take-of-${name.replace('.', '-')}`;

type Extra = Record<string, unknown> & { files?: readonly string[]; at?: number };
function save(m: Loaded, who: Who, name: string, { files = [name], at = 2, ...extra }: Extra = {}) {
  const row = {
    id: idOf(name),
    promptId: jobOf(name),
    prompt: PLAIN,
    status: 'completed',
    queuedAt: at,
    completedAt: at,
    comfyUrl: COMFY,
    images: files.map(output),
    ...extra,
  };
  m.gallery.upsertGalleryEntries(who.userId ?? '', [row] as never);
}
/** In ComfyUI and in a Gallery row, both there when the owner tables began. */
function old(m: Loaded, who: Who, name: string, extra: Extra = {}) {
  save(m, who, name, extra);
  m.owners.recordComfyJobOwner(jobOf(name), who.userId ?? '', { origin: 'before' });
  for (const file of extra.files ?? [name]) {
    comfyFiles.set(file, picture(`the bytes of ${file}`));
    m.owners.recordComfyFileOwner(output(file), who.userId ?? '', 'before');
  }
}

/** What was put to the checks: the picture read, and the full one. */
const asked = { read: 0, full: 0 };
/** Until this is there, a read asked for has no answer yet. */
let answers: Promise<void> = Promise.resolve();
type Read = 'clean' | 'adult' | 'unknown';
function checksSay(m: Loaded, read: Read | ((bytes: Uint8Array) => Read), full: 'yes' | 'no' | null) {
  asked.read = 0;
  asked.full = 0;
  const reply = {
    answer: full,
    confidence: 95,
    people: 1,
    youngestAge: full === 'yes' ? 30 : 15,
    bare: 'no',
  };
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes => {
      asked.read += 1;
      await answers;
      const flag = typeof read === 'function' ? read(bytes) : read;
      return (flag === 'unknown' ? { flag, why: 'no model' } : { flag, score: 0.5 }) as never;
    },
    ask: async () => {
      asked.full += 1;
      return (full ? { available: true, reply } : { available: false, reply: null }) as never;
    },
    askClip: async (bytes, _at, ask) =>
      Buffer.from(bytes).includes('.mp4') ? ask('a frame') : null,
    passes: said => (said as { answer?: string } | null)?.answer === 'yes',
    log: () => undefined,
  });
}
async function begin(mode: Mode) {
  const m = await load();
  m.pass.resetPictureCheckPassForTests();
  const who = userOf(mode);
  checksSay(m, 'clean', 'yes');
  return { m, who };
}
const ways = async (who: Who, name: string) => (await leavesBy(who, view(name))).length;
/** By how many ways it leaves while the check it asks for has no answer yet. */
async function beforeAnswer(who: Who, name: string): Promise<number> {
  let answer = () => {};
  answers = new Promise<void>(resolve => (answer = resolve));
  try {
    return await ways(who, name);
  } finally {
    answer();
  }
}
/** By how many ways it leaves: asked first, and once the check it asked for has run. */
async function firstAndThen(m: Loaded, who: Who, name: string) {
  const first = await beforeAnswer(who, name);
  await m.untraced.untracedChecksIdle();
  return [first, await ways(who, name)];
}
const cleared = (m: Loaded, name: string) =>
  m.owners.comfyFileCheckCleared(m.check.adultFileKey(output(name))!);
const until = async (done: () => boolean, what: string) => {
  const deadline = Date.now() + 5000;
  while (!done()) {
    assert.ok(Date.now() < deadline, what);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
};

for (const mode of MODES) {
  describe(`a file from saved data, on its way out (${mode})`, () => {
    for (const name of ['old.png', 'old.mp4'])
      for (const [what, prompt] of [
        ['plain words', PLAIN],
        ['adult words', ADULT],
      ] as const) {
        it(`${name}, ${what}, no mark on its row: it goes once its check passed`, async () => {
          const { m, who } = await begin(mode);
          old(m, who, name, { prompt });
          assert.deepEqual(await firstAndThen(m, who, name), [0, ALL]);
          // (A still is asked about age and bare skin whatever its words are.)
          assert.equal(asked.full > 0, prompt === ADULT || name === 'old.png');
        });
        it(`${name}, ${what}, no mark on its row: it stays when its check says no`, async () => {
          const { m, who } = await begin(mode);
          old(m, who, name, { prompt });
          checksSay(m, 'adult', 'no');
          assert.deepEqual(await firstAndThen(m, who, name), [0, 0]);
        });
      }

    for (const [what, adultCheck] of [
      ['a page’s own pass', { state: 'passed', at: 2 }],
      ['a pass taken from its parent', { state: 'passed', inherited: true, at: 2 }],
    ] as const)
      it(`${what} on its row, not confirmed by the server: it waits`, async () => {
        const { m, who } = await begin(mode);
        old(m, who, 'old.png', { adultCheck });
        assert.equal(await beforeAnswer(who, 'old.png'), 0);
      });

    it('a pass the server confirmed: it goes at once, no check asked', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'old.png', { adultCheck: { state: 'passed', at: 2 } });
      const sha = m.sha(comfyFiles.get('old.png')!);
      m.verdicts.markEntryConfirmed(who.userId, idOf('old.png'), sha);
      const key = `gate:${m.check.adultFileKey(output('old.png'))!}`;
      m.verdicts.writeGateVerdict(key, sha, 'clear', ['age', 'bare'], 'it passed');
      assert.deepEqual(await firstAndThen(m, who, 'old.png'), [ALL, ALL]);
      assert.deepEqual(asked, { read: 0, full: 0 });
    });

    it('a confirmed row that lists one more file: that one gets its own check', async () => {
      const { m, who } = await begin(mode);
      const adultCheck = { state: 'passed', at: 2 };
      old(m, who, 'old.png', { adultCheck });
      old(m, who, 'other.png');
      const sha = m.sha(comfyFiles.get('old.png')!);
      m.verdicts.markEntryConfirmed(who.userId, idOf('old.png'), sha);
      save(m, who, 'old.png', { files: ['old.png', 'other.png'], adultCheck });
      assert.equal(await beforeAnswer(who, 'other.png'), 0);
    });

    it('its kept copy, and a clip and a film made from it, wait with it', async () => {
      const { m, who } = await begin(mode);
      checksSay(m, 'unknown', null);
      old(m, who, 'old.png');
      old(m, who, 'clip.mp4', { parentGalleryEntryId: idOf('old.png'), derivedKind: 'video' });
      const id = idOf('old.png');
      const buffer = comfyFiles.get('old.png')!;
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: id,
        buffer,
        contentType: 'image/png',
        filename: 'old.png',
      });
      const copy = await leavesBy(who, `/api/gallery/media/${id}?variant=original`, id);
      assert.deepEqual(copy, []);
      assert.equal(await ways(who, 'clip.mp4'), 0);
      const film = [{ url: view('old.png'), entryId: id }];
      const no = await m.egress.refuseUntracedWaitingShots(film, { userId: who.userId }, 'film');
      assert.equal(no?.status, 409);
    });

    it('an old cut opens as before, and its export says how many wait and for what', async () => {
      const { m, who } = await begin(mode);
      checksSay(m, 'unknown', null);
      const names = ['one.png', 'two.png'];
      for (const name of names) old(m, who, name);
      const shots = names.map(name => ({ url: view(name), entryId: idOf(name), title: name }));
      const before = JSON.stringify(m.gallery.readGalleryEntries(who.userId ?? ''));
      const no = await m.egress.refuseUntracedWaitingShots(shots, { userId: who.userId }, 'film');
      const { error } = (await no!.json()) as { error: string };
      assert.match(error, /2 pictures are waiting for the server’s picture check/);
      for (const name of names) assert.equal(await usableInApp(who, view(name)), true);
      assert.equal(JSON.stringify(m.gallery.readGalleryEntries(who.userId ?? '')), before);
    });

    for (const [what, there, status, words] of [
      ['there, not checked', true, 409, '2 pictures are waiting for the server’s picture check'],
      ['gone and never checked', false, 503, "2 shots in it couldn't be checked."],
    ] as const)
      it(`a finished film’s download, its shots ${what}: it stays, and says how many`, async () => {
        const { m, who } = await begin(mode);
        checksSay(m, 'unknown', null);
        const names = ['one.png', 'two.png'];
        for (const name of names) old(m, who, name);
        if (!there) for (const name of names) comfyFiles.delete(name);
        const shots = names.map(name => ({ url: view(name), entryId: idOf(name), title: name }));
        const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
        const no = await refuseHeldFilmDownload(who.userId, { shots });
        assert.equal(no?.status ?? 200, status);
        const { error } = (await no!.json()) as { error: string };
        assert.ok(error.includes(words), error);
      });

    for (const origin of ['before', 'upload'] as const)
      for (const [what, words, refs] of [
        [
          'two overlays',
          '2 files in it',
          (at: string[]) => ({ shots: at.map(pipUrl => ({ url: view('shown.png'), pipUrl })) }),
        ],
        [
          'the logo',
          'a file in it',
          (at: string[]) => ({ shots: [{ url: view('shown.png') }], logo: at[0] }),
        ],
      ] as const)
        it(`a finished film’s download, ${what} gone and never checked (${origin}): it stays, and says how many`, async () => {
          const { m, who } = await begin(mode);
          old(m, who, 'shown.png');
          await ways(who, 'shown.png');
          await m.untraced.untracedChecksIdle();
          const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
          const ask = () =>
            refuseHeldFilmDownload(who.userId, refs(['one.png', 'two.png'].map(name => view(name))) as never);
          for (const name of ['one.png', 'two.png']) {
            m.owners.recordComfyFileOwner(output(name), who.userId ?? '', origin);
            comfyFiles.delete(name);
          }
          const no = await ask();
          assert.equal(no?.status ?? 200, 503);
          const { error } = (await no!.json()) as { error: string };
          assert.ok(error.includes(`${words} couldn't be checked.`), error);
          // Checked before they were gone: it goes.
          for (const name of ['one.png', 'two.png']) {
            const key = m.check.adultFileKey(output(name))!;
            m.owners.writeComfyFileCheck(key, m.sha(picture(name)), 'clear', 'the picture read as clean');
          }
          assert.equal((await ask())?.status ?? 200, 200);
        });

    it('a finished film’s download: its line and its music are gone and nothing holds them, it goes', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'shown.png');
      await ways(who, 'shown.png');
      await m.untraced.untracedChecksIdle();
      for (const name of ['line.wav', 'music.mp3'])
        m.owners.recordComfyFileOwner(output(name), who.userId ?? '', 'before');
      const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
      const refs = m.check.adultFilmRefsOf(
        [{ url: view('shown.png'), title: 'One', narrationUrl: view('line.wav') }],
        null,
        [{ url: view('music.mp3') }]
      );
      assert.equal(refs.shots.length, 3);
      assert.equal((await refuseHeldFilmDownload(who.userId, refs))?.status ?? 200, 200);
    });

    for (const [where, refsOf] of [
      ['a shot', (url: string) => ({ shots: [{ url, title: 'One' }] })],
      ['an overlay', (url: string) => ({ shots: [{ url: view('shown.png'), pipUrl: url }] })],
      ['the logo', (url: string) => ({ shots: [{ url: view('shown.png') }], logo: url })],
    ] as const)
      it(`a film made already, ${where} gone and never checked: it stays, with the same words whoever’s it is`, async () => {
        const { m, who } = await begin(mode);
        old(m, who, 'shown.png');
        await ways(who, 'shown.png');
        await m.untraced.untracedChecksIdle();
        const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
        const saidOf = async (no: Response | null) =>
          no ? { status: no.status, body: await no.text() } : { status: 200, body: '' };
        const ask = async () => {
          const refs = refsOf(view('gone.png')) as { shots: []; logo?: string };
          const cutRecipe = { shots: refs.shots, ...(refs.logo ? { logo: { url: refs.logo } } : {}) };
          const film = (() => ({ id: 'a-film', cutRecipe })) as never;
          return [
            await saidOf(await refuseHeldFilmDownload(who.userId, refs)),
            await saidOf(
              await m.egress.untracedFilmShareRefusal(who.userId, 'a-film', 'review link', film)
            ),
            // As it is made: the read that makes it says so itself.
            await saidOf(
              await m.egress.refuseUntracedWaitingShots(
                [...refs.shots, { pipUrl: refs.logo }],
                { userId: who.userId },
                'film',
                { everyShot: true }
              )
            ),
          ];
        };
        const none = await ask();
        assert.deepEqual(
          none.map(({ status }) => status),
          [503, 503, 200]
        );
        const what = where === 'a shot' ? 'a shot' : 'a file';
        for (const { body } of none.slice(0, 2))
          assert.ok(body.includes(`${what} in it couldn't be checked.`), body);
        m.owners.recordComfyFileOwner(output('gone.png'), 'someone-else', 'output');
        assert.deepEqual(await ask(), none);
        // What was stored about another account's file isn't told.
        const key = m.check.adultFileKey(output('gone.png'))!;
        m.owners.writeComfyFileCheck(key, m.sha(picture('gone')), 'clear', 'the picture read as clean');
        if (mode === 'sign-in on') assert.deepEqual(await ask(), none);
      });

    it('a film made already, its shot on no record but checked before it was gone: it goes', async () => {
      const { m, who } = await begin(mode);
      const key = m.check.adultFileKey(output('gone.png'))!;
      m.owners.writeComfyFileCheck(key, m.sha(picture('gone')), 'clear', 'the picture read as clean');
      const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
      const no = await refuseHeldFilmDownload(who.userId, { shots: [{ url: view('gone.png') }] });
      assert.equal(no?.status ?? 200, 200);
    });

    it('a film made already, its shot gone and on no record: the kept original stands for it', async () => {
      const { m, who } = await begin(mode);
      save(m, who, 'gone.png');
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: idOf('gone.png'),
        buffer: picture('the bytes of gone.png'),
        contentType: 'image/png',
        filename: 'gone.png',
      });
      const shots = [{ url: view('gone.png'), entryId: idOf('gone.png'), title: 'One' }];
      const film = (() => ({ id: 'a-film', cutRecipe: { shots } })) as never;
      const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
      const ask = async () => [
        (await refuseHeldFilmDownload(who.userId, { shots }))?.status ?? 200,
        (await m.egress.untracedFilmShareRefusal(who.userId, 'a-film', 'review link', film))
          ?.status ?? 200,
      ];
      // The kept copy has a check of its own first.
      assert.equal((await ask()).includes(503), false);
      await m.untraced.untracedChecksIdle();
      assert.deepEqual(await ask(), [200, 200]);
    });

    it('a finished film’s download: shots checked before they were gone, it goes', async () => {
      const { m, who } = await begin(mode);
      const names = ['one.png', 'two.png'];
      for (const name of names) old(m, who, name);
      const shots = names.map(name => ({ url: view(name), entryId: idOf(name), title: name }));
      for (const name of names) await ways(who, name);
      await m.untraced.untracedChecksIdle();
      for (const name of names) assert.equal(cleared(m, name), true);
      const { refuseHeldFilmDownload } = await import('../gallery/adult-held-server');
      const status = async () =>
        (await refuseHeldFilmDownload(who.userId, { shots }))?.status ?? 200;
      assert.equal(await status(), 200);
      for (const name of names) comfyFiles.delete(name);
      assert.equal(await status(), 200);
    });

    it('a ZIP and a Pictures backup say how many wait, and don’t carry one that is gone', async () => {
      const { m, who } = await begin(mode);
      checksSay(m, 'unknown', null);
      const names = ['one.png', 'two.png', 'gone.png'];
      for (const name of names) old(m, who, name);
      comfyFiles.delete('gone.png');
      const headers = {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      };
      const post = (path: string, body: unknown) =>
        new Request(`http://castcut.test${path}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
      const backup = await import('../../app/api/storage/media-backup/route');
      const asked = await backup.POST(
        post('/api/storage/media-backup', { comfyFiles: names.map(output) })
      );
      const said = (await asked.json()) as { message?: string; untracedWaitingLeftOut?: number };
      const why = '2 pictures are waiting for the server’s picture check, so they were left out.';
      assert.equal(said.untracedWaitingLeftOut, 2);
      assert.ok(said.message?.startsWith(why), said.message);
      const archive = await import('../../app/api/gallery/archive/route');
      const { readGalleryArchiveJob } = await import('../gallery/archive-job');
      const entries = names.map(name => ({
        id: idOf(name),
        promptId: jobOf(name),
        status: 'completed',
        comfyUrl: COMFY,
        images: [output(name)],
      }));
      const started = await archive.POST(post('/api/gallery/archive', { entries }));
      const { jobId } = (await started.json()) as { jobId: string };
      const job = () => readGalleryArchiveJob(jobId);
      await until(() => ['ready', 'error'].includes(job()?.status ?? ''), 'the ZIP never finished');
      const leftOut = job()?.leftOut?.message ?? '';
      assert.ok(leftOut.startsWith(why), leftOut);
      assert.ok(leftOut.endsWith('not all of its pictures are in the ZIP.'), leftOut);
    });

    it('an export says how many can’t be read for their check, and why', async () => {
      const { m, who } = await begin(mode);
      checksSay(m, 'unknown', null);
      const names = ['one.png', 'two.png', 'three.png'];
      for (const name of names) old(m, who, name);
      const shots = names.map(name => ({ url: view(name), entryId: idOf(name), title: name }));
      const says = async () => {
        const asker = { userId: who.userId };
        const no = await m.egress.refuseUntracedWaitingShots(shots, asker, 'film', { everyShot: true });
        return { status: no!.status, error: ((await no!.json()) as { error: string }).error };
      };
      const gone = (many: string) =>
        `${many} in it couldn't be checked. Try again in a minute. If this keeps happening, the shot`;
      comfyFiles.delete('one.png');
      comfyFiles.delete('two.png');
      const some = await says();
      assert.equal(some.status, 409);
      assert.ok(some.error.includes('1 picture is waiting for the server’s picture check'));
      assert.ok(some.error.includes(gone('2 shots')), some.error);
      comfyFiles.delete('three.png');
      const all = await says();
      assert.equal(all.status, 503);
      assert.ok(all.error.includes(gone('3 shots')), all.error);
      // An editor package is made without them, and a film without what is laid over a shot.
      const { refuseUntracedWaitingShots: refuse } = m.egress;
      assert.equal(await refuse(shots, { userId: who.userId }, 'editor package'), null);
      const over = shots.map(shot => ({ pipUrl: shot.url }));
      assert.equal(await refuse(over, { userId: who.userId }, 'film', { everyShot: true }), null);
      // One the app keeps the original of can be read: it waits for that one's check.
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: idOf('one.png'),
        buffer: picture('the bytes of one.png'),
        contentType: 'image/png',
        filename: 'one.png',
      });
      const kept = await says();
      assert.equal(kept.status, 409);
      assert.ok(kept.error.includes(gone('2 shots')), kept.error);
    });
  });

  describe(`the background picture check on files from saved data (${mode})`, () => {
    it('reads them, newest first; a still read as clean is then asked about', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'older.png', { at: 10 });
      old(m, who, 'newer.mp4', { at: 20 });
      const listed = await m.pass.listPictureCheckWaiting();
      assert.deepEqual(
        listed.map(item => item.entryId),
        [idOf('newer.mp4'), idOf('older.png')]
      );
      await m.pass.startBackgroundPictureCheckPass();
      await m.pass.pictureCheckPassGoing();
      assert.deepEqual(m.pass.backgroundPictureCheckStatus(), {
        state: 'done',
        checked: 2,
        total: 2,
      });
      asked.read = 0;
      assert.equal(await ways(who, 'newer.mp4'), ALL);
      assert.deepEqual(asked, { read: 0, full: 0 });
      assert.deepEqual(await firstAndThen(m, who, 'older.png'), [0, ALL]);
      assert.equal(asked.full, 1);
    });

    it('leaves one that needs the full check, or reads as adult, to its way out', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'words.png', { prompt: ADULT });
      old(m, who, 'flagged.png');
      checksSay(m, 'adult', 'yes');
      const listed = await m.pass.listPictureCheckWaiting();
      assert.deepEqual(
        listed.map(item => item.entryId),
        [idOf('flagged.png')]
      );
      await m.pass.startBackgroundPictureCheckPass();
      await m.pass.pictureCheckPassGoing();
      assert.equal(asked.full, 0);
      assert.equal(cleared(m, 'flagged.png'), false);
      for (const name of ['words.png', 'flagged.png'])
        assert.deepEqual(await firstAndThen(m, who, name), [0, ALL]);
    });

    it('a row the server confirmed: its file isn’t listed', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'old.png', { adultCheck: { state: 'passed', at: 2 } });
      m.verdicts.markEntryConfirmed(who.userId, idOf('old.png'), 'a'.repeat(64));
      assert.deepEqual(await m.pass.listPictureCheckWaiting(), []);
    });

    it('ComfyUI off at the start, then on: nothing counts as checked, and the same pass checks all', async () => {
      const { m, who } = await begin(mode);
      const names = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'];
      names.forEach((name, at) => old(m, who, name, { at: 10 + at }));
      const on = globalThis.fetch;
      let reads = 0;
      globalThis.fetch = (async () => {
        reads += 1;
        throw new TypeError('fetch failed');
      }) as typeof fetch;
      const waits: number[] = [];
      const seen: unknown[] = [];
      const perRound: number[] = [];
      const deps = await m.pass.serverPictureCheckPassDeps(await m.pass.listPictureCheckWaiting());
      m.pass.schedulePictureCheckPass(() => deps, {
        retryMs: 60_000,
        sleep: async ms => {
          waits.push(ms);
          seen.push(m.pass.backgroundPictureCheckStatus());
          perRound.push(reads);
          reads = 0;
          if (waits.length === 7) globalThis.fetch = on;
        },
      });
      await m.pass.pictureCheckPassGoing();
      // One, two, four … minutes, and never more than half an hour.
      assert.deepEqual(
        waits.map(ms => ms / 60_000),
        [1, 2, 4, 8, 16, 30, 30]
      );
      assert.deepEqual(seen[0], { state: 'waiting', checked: 0, total: 5, unread: 5 });
      assert.equal(Math.max(...perRound) <= 3, true, 'it doesn’t go through all of them');
      assert.deepEqual(m.pass.backgroundPictureCheckStatus(), {
        state: 'done',
        checked: 5,
        total: 5,
      });
      for (const name of names) assert.equal(cleared(m, name), true);
    });

    it('one ComfyUI no longer has: the kept original is read, for its own bytes only', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'gone.png');
      const kept = comfyFiles.get('gone.png')!;
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: idOf('gone.png'),
        buffer: kept,
        contentType: 'image/png',
        filename: 'gone.png',
      });
      comfyFiles.delete('gone.png');
      const deps = await m.pass.serverPictureCheckPassDeps(await m.pass.listPictureCheckWaiting());
      assert.equal(await m.pass.runPictureCheckPass(deps), 'done');
      const key = m.check.adultFileKey(output('gone.png'))!;
      assert.equal(m.owners.readComfyFileCheck(key, m.sha(kept))?.state, 'clear');
      // Other bytes under that name are other bytes.
      comfyFiles.set('gone.png', picture('something else'));
      checksSay(m, 'unknown', null);
      assert.equal(await ways(who, 'gone.png'), 0);
    });

    it('one ComfyUI no longer has, with a small copy only: not checked, counted apart', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'gone.png', { at: 20 });
      old(m, who, 'there.png', { at: 10 });
      m.media.persistGalleryThumbFile({
        userId: who.userId,
        entryId: idOf('gone.png'),
        index: 0,
        buffer: comfyFiles.get('gone.png')!,
      });
      comfyFiles.delete('gone.png');
      const deps = await m.pass.serverPictureCheckPassDeps(await m.pass.listPictureCheckWaiting());
      assert.equal(await m.pass.runPictureCheckPass(deps), 'unread');
      assert.deepEqual(m.pass.backgroundPictureCheckStatus(), {
        state: 'waiting',
        checked: 1,
        total: 2,
        unread: 1,
      });
      assert.equal(asked.read, 1);
      assert.equal(cleared(m, 'gone.png'), false);
    });

    it('a take with one picture that can’t be read isn’t counted as checked', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'take.png', { files: ['first.png', 'second.png'] });
      const second = comfyFiles.get('second.png')!;
      comfyFiles.delete('second.png');
      const deps = await m.pass.serverPictureCheckPassDeps(await m.pass.listPictureCheckWaiting());
      const done = new Set<string>();
      const memory = m.pass.newPictureCheckPassMemory();
      assert.equal(await m.pass.runPictureCheckPass(deps, done, memory), 'unread');
      assert.equal(m.pass.backgroundPictureCheckStatus().checked, 0);
      comfyFiles.set('second.png', second);
      assert.equal(await m.pass.runPictureCheckPass(deps, done, memory), 'done');
      assert.equal(m.pass.backgroundPictureCheckStatus().checked, 1);
      assert.equal(asked.read, 2, 'the first is read once');
    });

    it('files that are gone never keep the rest from being read, nor count as checked', async () => {
      const { m, who } = await begin(mode);
      const names = ['1.png', '2.png', '3.png', '4.png'];
      for (const [at, name] of names.entries()) old(m, who, name, { at: 40 - at });
      old(m, who, 'there.png', { at: 1 });
      for (const name of names) comfyFiles.delete(name);
      const deps = await m.pass.serverPictureCheckPassDeps(await m.pass.listPictureCheckWaiting());
      assert.equal(await m.pass.runPictureCheckPass(deps), 'unread');
      assert.equal(cleared(m, 'there.png'), true);
      const { checked, unread, total } = m.pass.backgroundPictureCheckStatus();
      assert.deepEqual([checked, unread, total], [1, 4, 5]);
    });

    it('one that can’t be opened is tried a few times, then left to its way out', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'broken.mp4');
      const why = 'the file could not be decoded';
      let tries = 0;
      const deps = {
        ...(await m.pass.serverPictureCheckPassDeps(await m.pass.listPictureCheckWaiting())),
        classify: async () => ((tries += 1), { flag: 'unknown' as const, why }),
      };
      const memory = m.pass.newPictureCheckPassMemory();
      const said: string[] = [];
      while (said.at(-1) !== 'done' && said.length < 9)
        said.push(await m.pass.runPictureCheckPass(deps, new Set(), memory));
      assert.deepEqual(said, ['unread', 'unread', 'unread', 'unread', 'done']);
      assert.equal(tries, 5);
      const { checked, unread } = m.pass.backgroundPictureCheckStatus();
      assert.deepEqual([checked, unread], [0, 1]);
    });

    it('gives way to a check someone asked for', async () => {
      const { m, who } = await begin(mode);
      old(m, who, 'asked.png', { at: 10 });
      old(m, who, 'other.png', { at: 20 });
      let answer = () => {};
      const answered = new Promise<void>(resolve => (answer = resolve));
      let reads = 0;
      m.untraced.setUntracedCheckDepsForTests({
        classify: async () => {
          reads += 1;
          await answered;
          return { flag: 'clean', score: 0.01 } as never;
        },
        log: () => undefined,
      });
      await ways(who, 'asked.png');
      await until(() => reads === 1, 'the check asked for never started');
      const deps = await m.pass.serverPictureCheckPassDeps(await m.pass.listPictureCheckWaiting());
      try {
        const running = m.pass.runPictureCheckPass(deps);
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(reads, 1, 'nothing else is read meanwhile');
        assert.equal(await running, 'waiting');
      } finally {
        answer();
      }
      await m.untraced.untracedChecksIdle();
      assert.equal(await m.pass.runPictureCheckPass(deps), 'done');
    });
  });
}

describe('what Heal & ready says of the background picture check', () => {
  const said = (checkedSinceUpdate: { checked: number; total: number; unread?: number }) =>
    checkedSinceUpdateText({ state: 'bundled', checkedSinceUpdate } as never);
  it('says apart how many couldn’t be read', () => {
    assert.equal(said({ checked: 5, total: 5 }), 'Pictures checked since the update: 5 of 5.');
    assert.equal(
      said({ checked: 5, total: 8, unread: 3 }),
      'Pictures checked since the update: 5 of 8. 3 couldn’t be read: they are tried again later, and checked before leaving the app.'
    );
  });
});
