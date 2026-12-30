/**
 * A film of a clip made from an older still, when the model gave no answer about the still once: the
 * film goes soon after the model is back, and a hold the still's own check no longer needs comes
 * off. What was refused, or still waits, stays. ComfyUI, the checks and the clock are stand-ins; the
 * files are made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  MODES,
  comfyFiles,
  leavesByItself,
  picture,
  setUpExits,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

const load = async () => ({
  own: await import('./film-own-check-server'),
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  again: await import('./copy-check-again-server'),
  waits: await import('./waiting-check-again-server'),
  egress: await import('./untraced-egress-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  heldServer: await import('../gallery/adult-held-server'),
  media: await import('../gallery/media-store'),
  gallery: await import('../sqlite/gallery'),
  film: await import('../video/film-keep'),
  assemble: await import('../video/assemble'),
  owners: await import('../sqlite/comfy-file-owners'),
  register: await import('../sqlite/adult-held'),
  notices: await import('../sqlite/server-notices'),
  graphs: await import('../sqlite/submitted-graphs'),
});
let m: Awaited<ReturnType<typeof load>>;

const MINUTE = 60_000;
const STILL = 'the-still';
const CLIP = 'the-clip';
const FILM = 'the-film';
const fileOf = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const still = fileOf(`${STILL}.png`);
const clip = fileOf(`${CLIP}.mp4`);
const CLEAN_READ = 'the picture read as clean (nudity score 0.00)';
const CLEAN_CLIP_READ = `${CLEAN_READ}, by its frames`;
const moves = (bytes: Uint8Array) => Buffer.from(bytes).includes('a whole ');

const YES = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
/** What the model says; null: it doesn't answer. */
let says: Partial<typeof YES> | null = YES;
/** What it was asked, by the pictures' content. */
let asked: string[] = [];
const shaOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function answer(image: string) {
  asked.push(shaOf(Buffer.from(image.split(',')[1] ?? image, 'base64')));
  return (
    says ? { available: true, reply: { ...YES, ...says } } : { available: false, reply: null }
  ) as never;
}

const realNow = Date.now;
let ahead = 0;
const at = (minutes: number) => (ahead = minutes * MINUTE);

async function settled() {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    await m.own.filmOwnChecksIdle();
    await m.untraced.untracedChecksIdle();
    await m.release.adultReleasesIdle();
  }
}
function restart() {
  m.release.resetAdultReleasesForTests();
  m.again.resetCopyChecksForTests();
  m.waits.resetWaitingCheckTries();
}

setUpExits();
beforeEach(async () => {
  m = await load();
  says = YES;
  asked = [];
  at(0);
  Date.now = () => realNow() + ahead;
  m.own.resetFilmOwnChecksForTests();
  restart();
  m.verdicts.setServerGateAskForTests(async ({ imageDataUrl }) => answer(imageDataUrl));
  m.untraced.setUntracedCheckDepsForTests({
    classify: async bytes =>
      ({ flag: 'clean', score: 0.01, ...(moves(bytes) ? { frames: 3 } : {}) }) as never,
    ask: async image => answer(image),
    askClip: async (bytes, _at, ask) => (moves(bytes) ? ask('a frame') : null),
    log: () => undefined,
  });
});
afterEach(async () => {
  await settled();
  Date.now = realNow;
  m.verdicts.setServerGateAskForTests(null);
});

const BYTES = () => picture('the still');
const sha = () => shaOf(BYTES());
const key = () => m.check.adultFileKey(still)!;
const holdId = () => `untraced:${key()}`;
const hold = () => m.register.readAdultHeldRegister('').entries[holdId()]?.s;

/** A still, the clip made from it, and a film of the clip. */
function begin(who: Who, { text = 'a room in the evening', read = false, kept = true } = {}) {
  const owner = who.userId ?? '';
  comfyFiles.set(still.filename, BYTES());
  comfyFiles.set(clip.filename, Buffer.from('a whole clip'));
  for (const [id, file] of [
    [STILL, still],
    [CLIP, clip],
  ] as const) {
    m.graphs.recordSubmittedGraph({
      promptId: `job-${id}`,
      graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text } } },
      scene: { rating: text.includes('nude') ? 'explicit' : 'clean' } as never,
    });
    m.owners.recordComfyFileOwner(file, owner, 'output', { promptId: `job-${id}` });
  }
  const rowOf = (id: string, file: object, more: object) => ({
    ...{ id, promptId: `job-${id}`, prompt: 'a room', status: 'completed', queuedAt: 1 },
    ...{ completedAt: 2, comfyUrl: COMFY, images: [file], ...more },
  });
  const rows = [
    rowOf(CLIP, clip, {
      parentGalleryEntryId: STILL,
      adultCheck: { state: 'passed', at: 1, inherited: true },
    }),
    rowOf(STILL, still, { adultCheck: { state: 'passed', at: 1 } }),
  ];
  m.gallery.upsertGalleryEntries(owner, [...rows, filmRow(who)] as never);
  for (const [entryId, buffer, contentType, filename] of [
    [STILL, BYTES(), 'image/png', still.filename],
    [CLIP, comfyFiles.get(clip.filename)!, 'video/mp4', clip.filename],
    [FILM, Buffer.from('a whole film of it'), 'video/mp4', `${FILM}.mp4`],
  ] as const) {
    if (entryId === STILL && !kept) continue;
    m.media.persistGalleryOriginalFile({
      ...{ userId: who.userId, entryId, buffer, contentType, filename },
    });
  }
  if (read) m.owners.writeComfyFileCheck(key(), sha(), 'clear', CLEAN_READ, Date.now() - 60 * MINUTE);
}
const filmRow = (who: Who) =>
  m.film.filmKeptGalleryEntry(
    m.assemble.filmKeepRequestFor({
      ...{ entryId: FILM, filename: `${FILM}.mp4`, characterName: 'Made Up' },
      cutRecipe: {
        version: 1,
        shots: [{ title: '', kind: 'clip', url: view(clip.filename), entryId: CLIP }],
      } as never,
    }),
    { originalPath: 'original', mimeType: 'video/mp4', completedAt: 3, userId: who.userId }
  );

/** The film's review link is asked for, as the route does; then what that started has run. */
async function filmGoes(who: Who): Promise<boolean> {
  const refused =
    (await m.egress.untracedFilmShareRefusal(who.userId, FILM, 'review link')) ??
    (await m.heldServer.adultHeldFilmRefusal(who.userId, FILM, 'review link'));
  await m.waits.startSharedFilmChecksAgain(refused, who.userId, FILM);
  await settled();
  return refused === null;
}
const ways = async (who: Who) => {
  const found = await leavesByItself(who, view(still.filename));
  await settled();
  return found;
};
/** Asked for every half minute from the first to the last of these minutes: when does it go? */
async function goesBy(who: Who, from: number, to: number): Promise<number | null> {
  for (let minute = from; minute <= to; minute += 0.5) {
    at(minute);
    if (await filmGoes(who)) return minute;
  }
  return null;
}
/** Nothing of it goes in the next half hour, whoever asks. */
async function staysPut(who: Who, from: number) {
  for (const minutes of [0, 1, 2, 11, 12, 23, 34]) {
    at(from + minutes);
    assert.equal(await filmGoes(who), false, `the film, ${minutes} minutes on`);
    assert.deepEqual(await ways(who), [], `the still, ${minutes} minutes on`);
  }
}
/** The model answers nothing while the film (and the still) is asked for. */
async function outage(who: Who, stillToo: boolean) {
  says = null;
  assert.equal(await filmGoes(who), false);
  if (stillToo) {
    assert.deepEqual(await ways(who), []);
    assert.equal(hold(), 'pending', 'the still has a hold of its own');
  }
  says = YES;
}
const passStill = (questions = ['age', 'bare']) =>
  m.verdicts.writeGateVerdict(
    m.verdicts.gateKeyOf(key()),
    sha(),
    'clear',
    questions as never,
    'clearly adult (95%)'
  );
const holdStill = (state: 'pending' | 'withheld' = 'pending', sha256 = sha()) =>
  m.register.recordAdultHeldFile('', holdId(), { file: still, fileKey: key(), sha256 }, state);
/** What the app says about the still. */
const saidOfStill = () =>
  m.notices.readServerNotices({ owner: null }).notices.filter(({ key: of }) => of.includes(STILL));
/** The still's own check, as whoever opens the file asks for it. */
const ownCheck = (more: object = {}) =>
  m.untraced.ensureUntracedFileCheck({
    ...{ file: still, sha256: sha(), load: async () => BYTES() },
    ...more,
  });

for (const mode of MODES) {
  describe(`${mode}: the model gave no answer once`, () => {
    it('the film goes within two minutes', async () => {
      const who = userOf(mode);
      begin(who);
      await outage(who, false);
      assert.notEqual(await goesBy(who, 0.2, 2.2), null);
    });

    for (const read of [false, true])
      for (const then of ['', ', and the app starts again', ', and ComfyUI loses the still', ', and its name has another picture'])
        it(`the still was asked for too (${read ? 'a clean read' : 'no read'} on record)${then}: both go`, async () => {
          const who = userOf(mode);
          begin(who, { read });
          await outage(who, true);
          if (then.includes('starts again')) restart();
          if (then.includes('loses')) comfyFiles.delete(still.filename);
          if (then.includes('another')) comfyFiles.set(still.filename, picture('another picture'));
          assert.notEqual(await goesBy(who, 0.6, 3.6), null, 'the film');
          assert.equal(hold(), undefined);
          if (!then || then.includes('again')) assert.notDeepEqual(await ways(who), []);
        });

    it('it says no then: the still, its clip and the film stay', async () => {
      const who = userOf(mode);
      begin(who);
      await outage(who, true);
      says = { answer: 'no', youngestAge: 9 };
      assert.equal(await goesBy(who, 1, 12), null);
      says = YES;
      await staysPut(who, 13);
    });

    it('it stays off: asked further and further apart', async () => {
      const who = userOf(mode);
      begin(who);
      says = null;
      const when: number[] = [];
      for (let minute = 0; minute <= 40; minute += 0.25) {
        at(minute);
        const before = asked.filter(each => each === sha()).length;
        await filmGoes(who);
        if (asked.filter(each => each === sha()).length > before) when.push(minute);
      }
      const gaps = when.slice(1).map((minute, index) => minute - when[index]!);
      assert.deepEqual(gaps, [0.5, 1, 2, 4, 8, 10, 10]);
    });

    it('it gives an answer that waits: ten minutes, as before', async () => {
      const who = userOf(mode);
      begin(who);
      const { gateKeyOf, writeGateVerdict } = m.verdicts;
      await outage(who, false);
      // An answer the check can't use: it is asked again, but not soon.
      const why = 'the adult check gave no clear answer';
      writeGateVerdict(gateKeyOf(key()), sha(), 'pending', ['age', 'bare'], why);
      m.owners.writeComfyFileCheck(
        gateKeyOf(key())!,
        sha(),
        'pending',
        `asked=age,bare,ages|${why}`,
        Date.now() + MINUTE
      );
      at(1);
      await filmGoes(who);
      const before = asked.length;
      assert.equal(await goesBy(who, 1.5, 9.5), null);
      assert.equal(asked.length, before);
    });
  });

  describe(`${mode}: a hold the still’s own check no longer needs`, () => {
    for (const read of [false, true])
      it(`stuck since before (${read ? 'a clean read' : 'no read'} on record): it comes off, and nothing is asked`, async () => {
        const who = userOf(mode);
        begin(who, { read });
        passStill();
        holdStill();
        await filmGoes(who);
        assert.notEqual(await goesBy(who, 1, 3), null);
        assert.equal(hold(), undefined);
        assert.equal(asked.includes(sha()), false);
      });

    it('it passed as a picture with nobody in it: it comes off', async () => {
      const who = userOf(mode);
      begin(who, { read: true });
      const { gateKeyOf, NOBODY_WHY, writeGateVerdict } = m.verdicts;
      writeGateVerdict(gateKeyOf(key()), sha(), 'clear', ['bare'], NOBODY_WHY);
      holdStill();
      await goesBy(who, 0, 3);
      assert.equal(hold(), undefined);
      assert.equal(ownCheck(), 'clear');
    });

    it('ComfyUI can’t be reached, and the app has its own copy: it comes off, and nothing is asked', async () => {
      const who = userOf(mode);
      begin(who, { read: true });
      passStill();
      holdStill();
      globalThis.fetch = (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch;
      m.again.askCopyCheckAgain(holdId());
      await new Promise(resolve => setTimeout(resolve, 50));
      await settled();
      assert.equal(hold(), undefined);
      assert.deepEqual(asked, []);
    });

    it('the app has no copy of its own, ComfyUI has it by the name in its row: it comes off, and nothing is asked', async () => {
      const who = userOf(mode);
      begin(who, { read: true, kept: false });
      passStill();
      holdStill();
      m.again.askCopyCheckAgain(holdId());
      await new Promise(resolve => setTimeout(resolve, 50));
      await settled();
      assert.equal(hold(), undefined);
      assert.deepEqual(asked, []);
    });

    it('a clip’s: not by an answer without its frames, and then by one on them', async () => {
      const who = userOf(mode);
      begin(who);
      const bytes = comfyFiles.get(clip.filename)!;
      const clipKey = m.check.adultFileKey(clip)!;
      const id = `untraced:${clipKey}`;
      const { gateKeyOf, writeGateVerdict } = m.verdicts;
      const sha256 = shaOf(bytes);
      m.owners.writeComfyFileCheck(clipKey, sha256, 'clear', CLEAN_CLIP_READ);
      m.register.recordAdultHeldFile('', id, { file: clip, fileKey: clipKey, sha256 }, 'pending');
      const clipCheck = () =>
        m.untraced.ensureUntracedFileCheck({
          ...{ file: clip, sha256, load: async () => bytes, needsGate: true },
        });
      const clipHold = () => m.register.readAdultHeldRegister('').entries[id]?.s;
      const pass = (questions: ('age' | 'bare' | 'frames')[]) =>
        writeGateVerdict(gateKeyOf(clipKey), sha256, 'clear', questions, 'clearly adult (95%)');
      pass(['age', 'bare']);
      assert.deepEqual([clipCheck(), clipHold()], ['clear', 'pending']);
      pass(['frames']);
      assert.deepEqual([clipCheck(), clipHold()], ['clear', undefined]);
      assert.deepEqual(asked, []);
    });

    /** Each: how it differs from one that comes off. */
    const STAYS: Record<string, (who: Who) => void> = {
      'it is about other bytes': () => {
        passStill();
        holdStill('pending', shaOf(picture('other bytes')));
      },
      'it is withheld': () => {
        passStill();
        holdStill('withheld');
      },
      'the pass is from an earlier version': () => {
        m.owners.writeComfyFileCheck(
          m.verdicts.gateKeyOf(key())!,
          sha(),
          'clear',
          'asked=age,bare|clearly adult (95%)'
        );
        holdStill();
      },
      'it was made from an ordinary picture': who => {
        const source = fileOf('ordinary.png');
        const bytes = picture('an ordinary picture');
        const url = view(source.filename);
        comfyFiles.set(source.filename, bytes);
        m.owners.recordComfyFileOwner(source, who.userId ?? '', 'output');
        m.register.recordAdultHeldDerived(
          who.userId,
          [{ url, sha256: shaOf(bytes) }],
          [still],
          [url]
        );
        const { gateFileKey, ORDINARY_WHY, writeGateVerdict } = m.verdicts;
        writeGateVerdict(gateFileKey(source)!, shaOf(bytes), 'clear', ['bare'], ORDINARY_WHY);
        passStill();
        holdStill();
      },
      'the same picture waits for bare skin under another name': who => {
        const other = fileOf('another-name.png');
        m.owners.recordComfyFileOwner(other, who.userId ?? '', 'output');
        const { gateFileKey, GATE_BARE_PENDING_WHY, writeGateVerdict } = m.verdicts;
        const asks = ['age', 'bare'] as const;
        writeGateVerdict(gateFileKey(other)!, sha(), 'pending', asks, GATE_BARE_PENDING_WHY);
        passStill();
        holdStill();
      },
    };
    for (const [name, make] of Object.entries(STAYS))
      it(`${name}: it stays`, async () => {
        const who = userOf(mode);
        begin(who, { read: true });
        // Whatever is asked from now on has no answer.
        says = null;
        make(who);
        const state = hold();
        ownCheck();
        await settled();
        assert.equal(hold(), state);
        assert.equal(await goesBy(who, 1, 3), null);
        assert.equal(hold(), state);
      });

    it('only the age question was answered: it stays, though nothing asks for more now', async () => {
      const who = userOf(mode);
      begin(who, { read: true, text: 'a nude adult woman in a room' });
      passStill(['age']);
      holdStill();
      assert.equal(m.untraced.stillNeedOf(key()).skin, false);
      assert.equal(ownCheck(), 'clear');
      assert.equal(hold(), 'pending');
      passStillAgain();
      assert.equal(ownCheck(), 'clear');
      assert.equal(hold(), undefined);
    });
    const passStillAgain = () => passStill(['age', 'bare']);

    it('only asked what is known: nothing is written', async () => {
      const who = userOf(mode);
      begin(who, { read: true });
      passStill();
      holdStill();
      assert.equal(ownCheck({ knownOnly: true }), 'clear');
      assert.equal(hold(), 'pending');
      assert.equal(ownCheck(), 'clear');
      assert.equal(hold(), undefined);
    });

    it('what the still was made from waits: the clip and the film stay', async () => {
      const who = userOf(mode);
      begin(who, { read: true });
      const source = fileOf('source.png');
      const bytes = picture('what it was made from');
      const url = view(source.filename);
      comfyFiles.set(source.filename, bytes);
      m.owners.recordComfyFileOwner(source, who.userId ?? '', 'output');
      m.register.recordAdultHeldDerived(who.userId, [{ url, sha256: shaOf(bytes) }], [still], [url]);
      const sourceId = `untraced:${m.check.adultFileKey(source)}`;
      m.register.recordAdultHeldFile('', sourceId, { file: source, sha256: shaOf(bytes) }, 'pending');
      passStill();
      holdStill();
      says = null;
      assert.equal(await goesBy(who, 0, 3), null);
      assert.equal(hold(), undefined, 'its own came off');
      assert.equal(m.register.readAdultHeldRegister('').entries[sourceId]?.s, 'pending');
    });

    it('its bytes are nowhere: it stays, it is said, and other bytes are not judged', async () => {
      const who = userOf(mode);
      begin(who);
      passStill();
      holdStill();
      const other = picture('another picture');
      comfyFiles.set(still.filename, other);
      m.media.persistGalleryOriginalFile({
        ...{ userId: who.userId, entryId: STILL, buffer: other, contentType: 'image/png' },
        filename: still.filename,
      });
      m.again.askCopyCheckAgain(holdId());
      await new Promise(resolve => setTimeout(resolve, 50));
      await settled();
      assert.equal(hold(), 'pending');
      assert.deepEqual(asked, []);
      assert.equal(saidOfStill().length, 1);
      assert.match(saidOfStill()[0]!.title, /can’t be read/);
    });

    it('what it was made from can’t be read just now: it isn’t said to be gone', async () => {
      const who = userOf(mode);
      begin(who);
      const url = view('source.png');
      m.register.recordAdultHeldDerived(who.userId, [{ url, sha256: sha() }], [still], [url]);
      passStill();
      holdStill();
      comfyFiles.delete(still.filename);
      m.media.persistGalleryOriginalFile({
        ...{ userId: who.userId, entryId: STILL, buffer: picture('another picture') },
        ...{ contentType: 'image/png', filename: still.filename },
      });
      const comfy = globalThis.fetch;
      let tried = 0;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (!String(input instanceof Request ? input.url : input).includes('source.png'))
          return comfy(input, init);
        tried += 1;
        throw new TypeError('fetch failed');
      }) as typeof fetch;
      m.again.askCopyCheckAgain(holdId());
      await new Promise(resolve => setTimeout(resolve, 50));
      await settled();
      assert.deepEqual([hold(), tried > 0], ['pending', true]);
      assert.deepEqual(saidOfStill(), []);
    });
  });
}
