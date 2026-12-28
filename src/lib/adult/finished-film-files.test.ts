/**
 * A film that is made already, with a file in it that ComfyUI can't give now: that file counts as
 * checked only by what the server's own check stored under the file's name. Asked at the finished
 * film's download and at its live review link. ComfyUI and the checks are stand-ins; the take is
 * passed by the server's own release step.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  comfyFiles,
  picture,
  setUpExits,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  egress: await import('./untraced-egress-server'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  gallery: await import('../sqlite/gallery'),
  check: await import('../gallery/adult-check'),
  owners: await import('../sqlite/comfy-file-owners'),
  submitted: await import('../sqlite/submitted-graphs'),
  reviews: await import('../film/review-store'),
  page: await import('../../app/api/review/[token]/route'),
  sha: (await import('../gallery/adult-seal-server')).sha256Hex,
});
type Loaded = Awaited<ReturnType<typeof load>>;

const PLAIN = 'a portrait in a garden';
const ADULT = 'A nude woman, explicit.';
const output = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const CLEAN = 'the picture read as clean (nudity score 0.01)';
const SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);

/** What the checks say, and how often they were asked. */
let read: 'clean' | 'adult' = 'clean';
let asks = 0;
afterEach(async () => {
  const m = await load();
  m.verdicts.setServerGateAskForTests(null);
  m.release.resetAdultReleasesForTests();
});
async function begin(mode: Mode) {
  const m = await load();
  const who = userOf(mode);
  read = 'clean';
  asks = 0;
  const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => {
      asks += 1;
      return { flag: read, score: 0.5, top: [0.5] } as never;
    },
    ask: async () => ({ available: true, reply }) as never,
    askClip: async () => null,
    log: () => undefined,
  });
  m.verdicts.setServerGateAskForTests(async () => ({ available: true, reply }) as never);
  return { m, who };
}

type Extra = { files?: string[]; prompt?: string; adultCheck?: Record<string, unknown> };
/** The take of `name`, as the page saves it. */
function save(m: Loaded, who: Who, name: string, { files = [name], ...extra }: Extra = {}) {
  const row = {
    id: `take-of-${name}`,
    promptId: `job-of-${name}`,
    prompt: PLAIN,
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: files.map(output),
    ...extra,
  };
  m.gallery.upsertGalleryEntries(
    who.userId ?? '',
    m.check.galleryEntriesForSync([row as never]) as never
  );
}
/** Made by a job the app sent, for this account. */
function made(m: Loaded, owner: string, name: string, text: string) {
  comfyFiles.set(name, picture(`the bytes of ${name}`));
  m.owners.recordComfyFileOwner(output(name), owner, 'output', { promptId: `job-of-${name}` });
  m.submitted.recordSubmittedGraph({
    promptId: `job-of-${name}`,
    graph: {
      '6': { class_type: 'CLIPTextEncode', inputs: { text } },
      '3': { class_type: 'KSampler', inputs: { positive: ['6', 0], latent_image: ['5', 0] } },
    },
  });
}
const keyOf = (m: Loaded, name: string) => m.check.adultFileKey(output(name))!;
const gateKeyOf = (m: Loaded, name: string) => m.verdicts.gateKeyOf(keyOf(m, name));

/** Its take held, then passed by the server's own release step. */
async function released(m: Loaded, who: Who, name: string, how: 'read' | 'full' | 'frames') {
  made(m, who.userId ?? '', name, how === 'read' ? PLAIN : ADULT);
  if (how === 'frames') {
    const page = (red: number) =>
      sharp({ create: { width: 16, height: 16, channels: 3, background: { r: red, g: 0, b: 0 } } })
        .png()
        .toBuffer();
    const pages = await Promise.all([0, 250, 90].map(page));
    const moving = sharp(pages, { join: { animated: true } }).gif({ delay: [500, 500, 500] });
    comfyFiles.set(name, (await moving.toBuffer()) as never);
  }
  const prompt = how === 'read' ? PLAIN : ADULT;
  const classify = how === 'read' ? { classify: true } : {};
  save(m, who, name, { prompt, adultCheck: { state: 'pending', at: 2, ...classify } });
  // A clean read takes the page's mark off; the full check leaves "passed".
  save(m, who, name, how === 'read' ? { prompt } : { prompt, adultCheck: { state: 'passed', at: 3 } });
  await m.release.adultReleasesIdle();
  m.held.resetAdultHeldRegisterCache();
  assert.equal(m.verdicts.entryConfirmed(who.userId, `take-of-${name}`), true, 'released');
}

type Film = { shots: { url: string; entryId?: string; pipUrl?: string }[]; logo?: string };
const shotOf = (name: string): Film => ({
  shots: [{ url: view(name), entryId: `take-of-${name}` }],
});
/** The finished film's download, and its live link: how each answers. */
async function answers(m: Loaded, who: Who, film: Film) {
  m.held.resetAdultHeldRegisterCache();
  m.egress.resetUntracedReviewAnswersForTests();
  const download = await m.heldServer.refuseHeldFilmDownload(who.userId, film as never);
  const shots = film.shots.map(shot => ({ ...shot, title: '', kind: 'still' }));
  const cutRecipe = { version: 1, shots, ...(film.logo ? { logo: { url: film.logo } } : {}) };
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    { id: 'a-film', promptId: 'a-film', status: 'completed', derivedKind: 'film', cutRecipe } as never,
  ]);
  const { token } = m.reviews.createFilmReview({ entryId: 'a-film', ownerId: who.userId, title: 'F' });
  const link = await m.page.GET(new Request('http://castcut.test/x'), {
    params: Promise.resolve({ token }),
  });
  return [
    { status: download?.status ?? 200, said: download ? await download.text() : '' },
    { status: link.status, said: link.status === 200 ? '' : await link.text() },
  ];
}
const statuses = async (m: Loaded, who: Who, film: Film) =>
  (await answers(m, who, film)).map(({ status }) => status);
const GOES = [200, 200];
const UNCHECKED = [503, 503];

for (const mode of MODES) {
  describe(`a film made already, a file in it out of reach (${mode})`, () => {
    for (const [what, how, name] of [
      ['a picture passed by its read', 'read', 'one.png'],
      ['a picture passed by the full check', 'full', 'one.png'],
      ['a clip passed by its frames', 'frames', 'moving.gif'],
    ] as const)
      it(`${what}: it goes`, async () => {
        const { m, who } = await begin(mode);
        await released(m, who, name, how);
        const stored = [
          m.owners.comfyFileCheckCleared(keyOf(m, name)),
          m.owners.comfyFileCheckCleared(gateKeyOf(m, name)),
        ];
        assert.deepEqual(stored, how === 'read' ? [true, false] : [false, true]);
        comfyFiles.delete(name);
        assert.deepEqual(await statuses(m, who, shotOf(name)), GOES);
      });

    it('no stored pass on the file itself: it stays', async () => {
      const { m, who } = await begin(mode);
      made(m, who.userId ?? '', 'one.png', PLAIN);
      save(m, who, 'one.png');
      comfyFiles.delete('one.png');
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), UNCHECKED);
      m.verdicts.markEntryConfirmed(who.userId, 'take-of-one.png', SHA);
      save(m, who, 'one.png', { adultCheck: { state: 'passed', at: 3 } });
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), UNCHECKED);
    });

    it('passed on its row only: it stays', async () => {
      const { m, who } = await begin(mode);
      made(m, who.userId ?? '', 'one.png', PLAIN);
      save(m, who, 'one.png', { adultCheck: { state: 'passed', at: 3 } });
      comfyFiles.delete('one.png');
      const [download, link] = await statuses(m, who, shotOf('one.png'));
      assert.equal(download === 200 || link === 200, false);
    });

    it('a file added to a take later: it needs a pass of its own', async () => {
      const { m, who } = await begin(mode);
      await released(m, who, 'one.png', 'full');
      made(m, who.userId ?? '', 'two.png', ADULT);
      save(m, who, 'one.png', {
        files: ['one.png', 'two.png'],
        prompt: ADULT,
        adultCheck: { state: 'passed', at: 3 },
      });
      comfyFiles.delete('one.png');
      comfyFiles.delete('two.png');
      const film = { shots: [{ url: view('two.png'), entryId: 'take-of-one.png' }] };
      assert.deepEqual(await statuses(m, who, film), UNCHECKED);
    });

    it('a full check that asked less than this file needs: it stays, until the rest is passed', async () => {
      const { m, who } = await begin(mode);
      made(m, who.userId ?? '', 'one.png', PLAIN);
      save(m, who, 'one.png');
      comfyFiles.delete('one.png');
      const gate = gateKeyOf(m, 'one.png');
      m.verdicts.writeGateVerdict(gate, SHA, 'clear', ['age'], 'passed');
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), UNCHECKED);
      m.verdicts.writeGateVerdict(gate, SHA, 'clear', ['bare'], 'passed');
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), GOES);
    });

    it('read as clean, but it needs the full check: it stays, until that passed it', async () => {
      const { m, who } = await begin(mode);
      made(m, who.userId ?? '', 'one.png', ADULT);
      save(m, who, 'one.png');
      comfyFiles.delete('one.png');
      m.verdicts.writePictureClear(keyOf(m, 'one.png'), SHA, CLEAN);
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), UNCHECKED);
      m.verdicts.writeGateVerdict(gateKeyOf(m, 'one.png'), SHA, 'clear', ['age', 'bare'], 'passed');
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), GOES);
    });

    it('read as clean, and its Gallery row reads as adult since: it goes before, and stays then', async () => {
      const { m, who } = await begin(mode);
      made(m, who.userId ?? '', 'one.png', PLAIN);
      save(m, who, 'one.png');
      comfyFiles.delete('one.png');
      m.verdicts.writePictureClear(keyOf(m, 'one.png'), SHA, CLEAN);
      // (And nobody is in it: enough for a still that needs no full check.)
      const why = m.verdicts.NOBODY_WHY;
      m.verdicts.writeGateVerdict(gateKeyOf(m, 'one.png'), SHA, 'clear', ['bare'], why);
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), GOES);
      save(m, who, 'one.png', { prompt: ADULT });
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), UNCHECKED);
    });

    it('a full check’s pass repeated on the file, that asked less than it needs: it stays', async () => {
      const { m, who } = await begin(mode);
      const { GATE_PASSED_REASON } = await import('./untraced-file-check');
      made(m, who.userId ?? '', 'one.png', PLAIN);
      save(m, who, 'one.png');
      comfyFiles.delete('one.png');
      m.owners.writeComfyFileCheck(keyOf(m, 'one.png'), SHA, 'clear', GATE_PASSED_REASON);
      const gate = gateKeyOf(m, 'one.png');
      m.verdicts.writeGateVerdict(gate, SHA, 'clear', ['age'], 'passed');
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), UNCHECKED);
      m.verdicts.writeGateVerdict(gate, SHA, 'clear', ['age', 'bare'], 'passed');
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), GOES);
    });

    for (const [pass, how] of [
      ['its read', 'read'],
      ['the full check', 'full'],
    ] as const)
      for (const state of ['pending', 'withheld'] as const)
        for (const under of ['the file', 'the full check'] as const)
          it(`passed by ${pass}, then ${state} under ${under}’s name: it stays`, async () => {
            const { m, who } = await begin(mode);
            await released(m, who, 'one.png', how);
            comfyFiles.delete('one.png');
            if (under === 'the file')
              m.owners.writeComfyFileCheck(keyOf(m, 'one.png'), OTHER_SHA, state, 'later');
            else
              m.verdicts.writeGateVerdict(
                gateKeyOf(m, 'one.png'),
                OTHER_SHA,
                state,
                ['age', 'bare'],
                'later'
              );
            assert.deepEqual(await statuses(m, who, shotOf('one.png')), UNCHECKED);
          });

    it('its content refused since: it stays', async () => {
      const { m, who } = await begin(mode);
      await released(m, who, 'one.png', 'full');
      const sha = m.sha(comfyFiles.get('one.png')!);
      comfyFiles.delete('one.png');
      m.owners.writeComfyFileCheck(keyOf(m, 'two.png'), sha, 'withheld', 'later');
      const [download, link] = await statuses(m, who, shotOf('one.png'));
      assert.equal(download === 200 || link === 200, false);
    });

    it('the stored answers can’t be read: it stays', async () => {
      const { m, who } = await begin(mode);
      await released(m, who, 'one.png', 'full');
      comfyFiles.delete('one.png');
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().exec('ALTER TABLE comfy_file_checks RENAME TO away');
      try {
        const [download, link] = await statuses(m, who, shotOf('one.png'));
        assert.equal(download === 200 || link === 200, false);
      } finally {
        getStudioDb().exec('ALTER TABLE away RENAME TO comfy_file_checks');
      }
    });

    it('its take held later: it stays as held', async () => {
      const { m, who } = await begin(mode);
      await released(m, who, 'one.png', 'full');
      comfyFiles.delete('one.png');
      save(m, who, 'one.png', { prompt: ADULT, adultCheck: { state: 'withheld', at: 9 } });
      assert.deepEqual(await statuses(m, who, shotOf('one.png')), [409, 410]);
    });

    it('it is back with other bytes: they get a check of their own', async () => {
      const { m, who } = await begin(mode);
      await released(m, who, 'one.png', 'full');
      comfyFiles.set('one.png', picture('other bytes'));
      read = 'adult';
      asks = 0;
      const [download] = await statuses(m, who, shotOf('one.png'));
      await m.untraced.untracedChecksIdle();
      assert.deepEqual([download, asks > 0], [409, true]);
    });

    for (const where of ['an overlay', 'the logo'] as const)
      it(`${where} with a pass of its own: it goes; with none, it stays`, async () => {
        const { m, who } = await begin(mode);
        await released(m, who, 'one.png', 'full');
        await released(m, who, 'over.png', 'full');
        made(m, who.userId ?? '', 'new.png', ADULT);
        for (const name of ['one.png', 'over.png', 'new.png']) comfyFiles.delete(name);
        const film = (name: string): Film =>
          where === 'an overlay'
            ? { shots: [{ ...shotOf('one.png').shots[0]!, pipUrl: view(name) }] }
            : { ...shotOf('one.png'), logo: view(name) };
        assert.deepEqual(await statuses(m, who, film('over.png')), GOES);
        assert.deepEqual(await statuses(m, who, film('new.png')), UNCHECKED);
      });

    it('while a film is being made: a full check’s stored pass doesn’t stand for the file', async () => {
      const { m, who } = await begin(mode);
      await released(m, who, 'one.png', 'full');
      comfyFiles.delete('one.png');
      const no = await m.egress.refuseUntracedWaitingShots(
        shotOf('one.png').shots,
        { userId: who.userId },
        'film',
        { everyShot: true }
      );
      assert.equal(no?.status, 503);
    });
  });
}

describe('a film made already, with a file of someone else’s', () => {
  it('it stays, with the words of a file on no record', async () => {
    const { m, who } = await begin('sign-in on');
    const film = { shots: [{ url: view('theirs.png') }] };
    const none = await answers(m, who, film);
    assert.deepEqual(
      none.map(({ status }) => status),
      UNCHECKED
    );
    made(m, 'someone-else', 'theirs.png', ADULT);
    comfyFiles.delete('theirs.png');
    m.verdicts.writeGateVerdict(gateKeyOf(m, 'theirs.png'), SHA, 'clear', ['age', 'bare'], 'passed');
    m.owners.writeComfyFileCheck(keyOf(m, 'theirs.png'), SHA, 'clear', CLEAN);
    assert.deepEqual(await answers(m, who, film), none);
  });
});
