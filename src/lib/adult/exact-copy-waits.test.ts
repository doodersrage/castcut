/**
 * An answer that waits for a person counts for the picture, whatever the file is called: an exact
 * copy under another name waits with it. A file's own answer comes first, and nothing is written
 * for the other. Asked by the ways out that ask about this one picture, sign-in off and on; ComfyUI,
 * the picture check and the model are stand-ins, the pictures made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  comfyFiles,
  forgetMemos,
  leavesByItself,
  setUpExits,
  upload,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  sawNobody: await import('./untraced-file-check'),
  check: await import('../gallery/adult-check'),
  classifier: await import('./nudity-classifier-server'),
  gallery: await import('../sqlite/gallery'),
  register: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  graphs: await import('../sqlite/submitted-graphs'),
  kept: await import('./kept-copy-server'),
  heldServer: await import('../gallery/adult-held-server'),
  ready: await import('./picture-check-ready-server'),
  ask: await import('../../app/api/adult-check/route'),
});
let m: Awaited<ReturnType<typeof load>>;
let bytes: Buffer;
let other: Buffer;
before(async () => {
  const flat = (background: string) =>
    sharp({ create: { width: 64, height: 32, channels: 3, background } }).jpeg().toBuffer();
  [bytes, other] = [await flat('#aa3333'), await flat('#33aa33')];
});

setUpExits();
const YES = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
/** What the model says of anything, and how often it was asked. */
let says: object = YES;
let asks = 0;
/** What the picture check scores every picture. */
function readsAs(score: number) {
  const dot = async () => ({ data: new Uint8Array([200, 30, 30]), width: 1, height: 1 });
  m.classifier.setNudityClassifierForTests({
    scorer: async () => async () => score,
    openSource: async () => ({ kind: 'still', rgb: dot }),
  });
}
beforeEach(async () => {
  m = await load();
  m.ready.setPictureCheckReadyForTests(true);
  [says, asks] = [YES, 0];
  const answer = async (ordinary?: boolean) => {
    asks += 1;
    return { available: true, reply: ordinary ? YES : says } as never;
  };
  m.verdicts.setServerGateAskForTests(async ({ ordinary }) => answer(ordinary));
  readsAs(0.01);
  m.untraced.setUntracedCheckDepsForTests({
    ask: async (_image, _clothed, ordinary) => answer(ordinary),
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(() => {
  m.classifier.setNudityClassifierForTests(null);
  m.verdicts.setServerGateAskForTests(null);
  m.ready.setPictureCheckReadyForTests(null);
});

const sha = (of: Uint8Array) => createHash('sha256').update(of).digest('hex');
const ref = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const keyOf = (file: ReturnType<typeof ref>) => m.check.adultFileKey(file)!;
const WAYS = ['page', 'film', 'zip', 'cloud', 'review'];
/** The ways it leaves, asked until every check it needs has answered. */
const leaves = async (who: Who, url: string) => {
  await leavesByItself(who, url);
  await new Promise(resolve => setTimeout(resolve, 5));
  await m.untraced.untracedChecksIdle();
  return leavesByItself(who, url);
};

const STILL = 'the-still.png';
/** A Gallery still of a scene of this rating. `recorded`: the server knows its job by the file. */
function still(who: Who, rating = 'suggestive', recorded = false) {
  comfyFiles.set(STILL, bytes);
  const promptId = 'job-of-the-still';
  const text = rating === 'explicit' ? 'A nude woman, explicit.' : 'a room in the evening';
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text } } },
    scene: { rating } as never,
  });
  m.owners.recordComfyFileOwner(ref(STILL), who.userId ?? '', 'output', recorded ? { promptId } : {});
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: 'the-still', promptId, prompt: 'a room', status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY, images: [ref(STILL)] },
    } as never,
  ]);
}
/** The answers that wait, written as the check writes them. */
const WAITS = {
  'bare skin': () => m.verdicts.GATE_BARE_PENDING_WHY,
  'not clearly adult': () => m.verdicts.NOT_ORDINARY_WHY,
  'nobody seen in it': () => `it read as adult; ${m.sawNobody.SAW_NOBODY}`,
};
type Wait = keyof typeof WAITS;
/** What makes the app's own check give each. */
const SEEN: Record<Wait, { rating: string; says: object; score: number }> = {
  'bare skin': { rating: 'suggestive', says: { ...YES, bare: 'yes' }, score: 0.01 },
  'not clearly adult': { rating: 'clean', says: { ...YES, answer: 'no', confidence: 40 }, score: 0.01 },
  'nobody seen in it': { rating: 'clean', says: { ...YES, people: 0, youngestAge: null }, score: 0.99 },
};
function answered(
  file: ReturnType<typeof ref>,
  state: 'clear' | 'pending',
  why: string,
  of: Buffer = bytes
) {
  m.verdicts.writeGateVerdict(m.verdicts.gateKeyOf(keyOf(file)), sha(of), state, ['age', 'bare'], why);
  forgetMemos();
}
const waits = (file: ReturnType<typeof ref>, wait: Wait) => answered(file, 'pending', WAITS[wait]());
/** Every answer that is no pass, and every hold, in any list. */
const rows = () =>
  m.db
    .getStudioDb()
    .prepare("SELECT file_key AS key, state FROM comfy_file_checks WHERE state <> 'clear'")
    .all() as { key: string; state: string }[];
const holds = (who: Who) =>
  [...new Set([who.userId ?? '', ''])].flatMap(owner =>
    Object.values(m.register.readAdultHeldRegister(owner).entries)
  );
const gateRow = (file: ReturnType<typeof ref>) =>
  m.verdicts.readGateVerdict(m.verdicts.gateKeyOf(keyOf(file)), sha(bytes));
/** What a film asks of the still. */
const judged = (extra: object = {}) =>
  m.release.judgeFile(ref(STILL), new Uint8Array(bytes), {
    ...{ picture: true, bare: true, mustStayClothed: false, bareWithholds: false },
    ...extra,
  });

for (const mode of MODES)
  describe(`a picture that waits, under another name (${mode})`, () => {
    for (const wait of Object.keys(WAITS) as Wait[])
      for (const first of [true, false])
        it(`the still ${wait}, answered ${first ? 'first' : 'afterwards'}: an exact copy stays`, async () => {
          const who = userOf(mode);
          still(who);
          if (first) waits(ref(STILL), wait);
          const copy = await upload(who, 'me.jpg', bytes);
          assert.equal(comfyFiles.get(copy)!.equals(bytes), true, 'the same bytes');
          if (!first) waits(ref(STILL), wait);
          const before = JSON.stringify([rows(), holds(who)]);
          assert.deepEqual(await leaves(who, view(copy, 'input')), []);
          assert.equal(JSON.stringify([rows(), holds(who)]), before, 'nothing written for it');
          assert.equal(asks, 0, 'nothing asked');
        });

    // As the app itself asks and answers it: no answer written by hand.
    for (const [wait, seen] of Object.entries(SEEN) as [Wait, (typeof SEEN)[Wait]][])
      // (The page's question puts one question: only bare skin waits by it.)
      for (const by of wait === 'bare skin' ? ['the page’s question', 'a film’s check'] : ['a film’s check'])
        it(`${wait}, found by ${by}, no hold written: an exact copy stays`, async () => {
          const who = userOf(mode);
          still(who, seen.rating);
          says = seen.says;
          readsAs(seen.score);
          if (by === 'a film’s check') await judged();
          else {
            const headers = {
              'content-type': 'application/json',
              ...(who.cookie ? { cookie: who.cookie } : {}),
            };
            const body = JSON.stringify({ pictureUrl: view(STILL), clothed: true });
            const url = 'http://castcut.test/api/adult-check';
            await m.ask.POST(new Request(url, { method: 'POST', headers, body }));
          }
          const why = gateRow(ref(STILL))?.why ?? 'none';
          assert.equal(why.endsWith(wait === 'nobody seen in it' ? m.sawNobody.SAW_NOBODY : WAITS[wait]()), true, why);
          assert.equal(holds(who).length, 0, 'no hold');
          // The copy by itself would pass.
          says = YES;
          readsAs(0.01);
          const copy = await upload(who, 'me.jpg', bytes);
          assert.deepEqual(await leaves(who, view(copy, 'input')), []);
        });

    for (const wait of Object.keys(WAITS) as Wait[])
      it(`the copy ${wait}, the still passed: ${wait === 'bare skin' ? 'a still of a scene that may show it goes' : 'both stay'}`, async () => {
        const who = userOf(mode);
        still(who, wait === 'bare skin' ? 'explicit' : 'suggestive');
        answered(ref(STILL), 'clear', 'clearly adult');
        const copy = await upload(who, 'me.jpg', bytes);
        waits(ref(copy, 'input'), wait);
        assert.deepEqual(await leaves(who, view(STILL)), wait === 'bare skin' ? WAYS : []);
        if (wait !== 'bare skin') assert.deepEqual(await leaves(who, view(copy, 'input')), []);
      });

    it('the still’s own bare skin, of a scene that must stay clothed: withheld, by its own answer first', async () => {
      const who = userOf(mode);
      still(who, 'suggestive', true);
      waits(ref(STILL), 'bare skin');
      // (The copy waits as well: that changes nothing for the still's own answer.)
      waits(ref(await upload(who, 'me.jpg', bytes), 'input'), 'not clearly adult');
      assert.deepEqual(await leaves(who, view(STILL)), []);
      assert.equal(gateRow(ref(STILL))?.state, 'withheld', 'its answer');
      assert.equal(holds(who).some(hold => hold.s === 'withheld'), true, 'its hold');
    });
    it('the same, as a film asks: withheld', async () => {
      const who = userOf(mode);
      still(who, 'suggestive', true);
      waits(ref(STILL), 'bare skin');
      waits(ref(await upload(who, 'me.jpg', bytes), 'input'), 'not clearly adult');
      const found = await judged({ mustStayClothed: true, bareWithholds: true });
      assert.equal(found.state, 'withheld');
      assert.equal(found.why, m.verdicts.GATE_BARE_PENDING_WHY);
      assert.equal(gateRow(ref(STILL))?.state, 'withheld', 'its answer');
    });
    for (const wait of Object.keys(WAITS) as Wait[])
      it(`the still’s own answer, ${wait}: its hold is written when it is asked about`, async () => {
        const who = userOf(mode);
        still(who);
        waits(ref(STILL), wait);
        const another = wait === 'bare skin' ? 'not clearly adult' : 'bare skin';
        waits(ref(await upload(who, 'me.jpg', bytes), 'input'), another);
        assert.equal(holds(who).length, 0);
        assert.deepEqual(await leavesByItself(who, view(STILL)), []);
        assert.equal(holds(who).some(hold => hold.s === 'pending'), true);
        assert.equal((await judged()).why, WAITS[wait](), 'its own reason');
      });

    for (const [by, picture] of [['full check', false], ['picture check', true]] as const)
      it(`a film asks about the still, which passed its ${by}, and a copy waits: it waits, and goes without the copy`, async () => {
        const who = userOf(mode);
        still(who, 'clean');
        const key = keyOf(ref(STILL));
        const read = 'the picture read as clean (nudity score 0.01)';
        if (picture) m.owners.writeComfyFileCheck(key, sha(bytes), 'clear', read);
        else answered(ref(STILL), 'clear', 'clearly adult');
        const film = { picture, bare: false, ordinary: false, cleanGoes: true };
        assert.equal((await judged(film)).state, 'clear', 'before');
        waits(ref(await upload(who, 'me.jpg', bytes), 'input'), 'not clearly adult');
        assert.equal((await judged(film)).state, 'pending', 'since');
        assert.equal(asks, 0, 'nothing asked');
      });

    for (const copyWaits of [true, false])
      it(`a held take only the app’s kept picture is left of, ${copyWaits ? 'a copy waits: it stays held and nothing is asked' : 'no copy waits: asked, and let go'}`, async () => {
        const who = userOf(mode);
        const file = ref('taken.png');
        const { persistGalleryOriginalFile } = await import('../gallery/media-store');
        persistGalleryOriginalFile({
          ...{ userId: who.userId, entryId: 'taken', buffer: bytes },
          ...{ contentType: 'image/jpeg', filename: 'taken.jpg' },
        });
        if (copyWaits) waits(ref(await upload(who, 'me.jpg', bytes), 'input'), 'not clearly adult');
        asks = 0;
        m.gallery.upsertGalleryEntries(who.userId ?? '', [
          {
            ...{ id: 'taken', promptId: 'job-of-taken', prompt: 'a room', status: 'completed' },
            ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY, images: [file] },
            adultCheck: { state: 'passed', at: 1, sha256: sha(bytes) },
          } as never,
        ]);
        const pass = `${m.register.ADULT_UNCONFIRMED_RECORD}${who.userId ?? ''}\u0000taken`;
        m.release.resetAdultReleasesForTests();
        m.release.queueUnconfirmedRelease(pass);
        const held = () => {
          forgetMemos();
          return m.heldServer.adultHeldIndexFor(who.userId).held({ entryId: 'taken' });
        };
        for (let i = 0; i < (copyWaits ? 40 : 400) && held(); i += 1) {
          await new Promise(resolve => setTimeout(resolve, 10));
          await m.release.adultReleasesIdle();
        }
        assert.deepEqual([held(), asks > 0], copyWaits ? [true, false] : [false, true]);
      });

    it('the still’s own bare skin, where a film doesn’t ask about that: it goes by its own answers, as before', async () => {
      const who = userOf(mode);
      still(who);
      const read = 'the picture read as clean (nudity score 0.01)';
      m.owners.writeComfyFileCheck(keyOf(ref(STILL)), sha(bytes), 'clear', read);
      waits(ref(STILL), 'bare skin');
      const film = { picture: true, bare: false, ordinary: false, cleanGoes: true };
      assert.equal((await judged(film)).state, 'clear');
    });

    it('the still was refused by its own check, and a copy waits: refused, as before', async () => {
      const who = userOf(mode);
      still(who);
      m.owners.writeComfyFileCheck(keyOf(ref(STILL)), sha(other), 'withheld', 'no');
      waits(ref('elsewhere.png'), 'not clearly adult');
      const load = async () => new Uint8Array(bytes);
      const ask = (sha256: string) =>
        m.untraced.ensureUntracedFileCheck({ file: ref(STILL), sha256, mime: 'image/jpeg', load });
      assert.equal(ask(sha(other)), 'withheld');
      m.owners.writeComfyFileCheck(keyOf(ref(STILL)), sha(bytes), 'withheld', 'no');
      assert.equal(ask(sha(bytes)), 'withheld');
    });

    it('a still of a nude scene with bare skin, and the same picture passed in a clothed scene: the still goes by its own answers', async () => {
      const who = userOf(mode);
      still(who, 'explicit', true);
      const clothed = ref('clothed.png');
      comfyFiles.set('clothed.png', bytes);
      m.graphs.recordSubmittedGraph({
        promptId: 'job-clothed',
        graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
        scene: { rating: 'suggestive' } as never,
      });
      m.owners.recordComfyFileOwner(clothed, who.userId ?? '', 'output', { promptId: 'job-clothed' });
      answered(clothed, 'clear', 'clearly adult');
      waits(ref(STILL), 'bare skin');
assert.equal(m.untraced.contentFullCheck(sha(bytes)).bare, true, 'asked about that picture');
      assert.deepEqual(await leaves(who, view(STILL)), WAYS);
      const read = 'the picture read as clean (nudity score 0.01)';
      m.owners.writeComfyFileCheck(keyOf(ref(STILL)), sha(bytes), 'clear', read);
      waits(ref(STILL), 'bare skin');
      assert.equal(m.untraced.storedFilePassStands(keyOf(ref(STILL))), true, 'its stored pass');
    });

    it('an ordinary photo under two names, no answer waits: both go', async () => {
      const who = userOf(mode);
      still(who, 'clean');
      const copy = await upload(who, 'me.jpg', bytes);
      assert.deepEqual(await leaves(who, view(STILL)), WAYS);
      assert.deepEqual(await leaves(who, view(copy, 'input')), WAYS);
    });
    it('one name has no usable answer, or no model answered: the other goes', async () => {
      const who = userOf(mode);
      still(who, 'clean');
      const copy = await upload(who, 'me.jpg', bytes);
      const none = 'the adult check gave no usable answer';
      for (const why of [`it read as adult; ${none}`, 'it read as adult; the adult check could not run']) {
        m.owners.writeComfyFileCheck(keyOf(ref(STILL)), sha(bytes), 'pending', why);
        answered(ref(STILL), 'pending', none);
        assert.deepEqual(await leaves(who, view(copy, 'input')), WAYS);
      }
    });
    for (const wait of Object.keys(WAITS) as Wait[])
      it(`the answer that waited (${wait}) is a pass now: the other goes again, nothing is left`, async () => {
        const who = userOf(mode);
        still(who);
        waits(ref(STILL), wait);
        const copy = await upload(who, 'me.jpg', bytes);
        assert.deepEqual(await leaves(who, view(copy, 'input')), []);
        // (Bare skin and not clearly adult stand: no later pass is written over them by the app.)
        if (wait !== 'nobody seen in it')
          m.db
            .getStudioDb()
            .prepare('DELETE FROM comfy_file_checks WHERE file_key = ?')
            .run(m.verdicts.gateKeyOf(keyOf(ref(STILL))));
        answered(ref(STILL), 'clear', 'clearly adult');
        assert.equal(gateRow(ref(STILL))?.state, 'clear');
        assert.deepEqual(await leaves(who, view(copy, 'input')), WAYS);
        assert.deepEqual([rows().length, holds(who).length], [0, 0]);
      });
    it('a file name used again, whose old picture waits: the new one goes', async () => {
      const who = userOf(mode);
      still(who, 'clean');
      answered(ref(STILL), 'pending', WAITS['not clearly adult'](), other);
      assert.deepEqual(await leaves(who, view(STILL)), WAYS);
      const copy = await upload(who, 'me.jpg', bytes);
      assert.deepEqual(await leaves(who, view(copy, 'input')), WAYS);
    });
    it('asked for again and again: the model is asked nothing', async () => {
      const who = userOf(mode);
      still(who);
      waits(ref(STILL), 'not clearly adult');
      const copy = await upload(who, 'me.jpg', bytes);
      for (let i = 0; i < 3; i += 1) {
        assert.deepEqual(await leaves(who, view(copy, 'input')), []);
        assert.equal((await judged()).state, 'pending');
      }
      assert.equal(asks, 0);
    });

    for (const wait of Object.keys(WAITS) as Wait[])
      it(`${wait}: by content alone, a stored pass and a packed picture wait`, async () => {
        const who = userOf(mode);
        still(who);
        comfyFiles.set('passed.png', bytes);
        const passed = keyOf(ref('passed.png'));
        m.owners.recordComfyFileOwner(ref('passed.png'), who.userId ?? '', 'output', {});
        const read = 'the picture read as clean (nudity score 0.01)';
        m.owners.writeComfyFileCheck(passed, sha(bytes), 'clear', read);
        answered(ref('passed.png'), 'clear', 'clearly adult');
        const index = m.heldServer.adultHeldIndexFor(who.userId);
        const packed = () => m.kept.packedContentLeaving(who.userId ?? '', sha(bytes), index);
        assert.deepEqual([m.untraced.storedFilePassStands(passed), packed()], [true, 'go']);
        waits(ref(STILL), wait);
        assert.deepEqual([m.untraced.storedFilePassStands(passed), packed()], [false, 'waiting']);
      });

    for (const wait of Object.keys(WAITS) as Wait[])
      it(`${wait}: the same bytes sent to a cloud engine wait`, async () => {
        const who = userOf(mode);
        still(who);
        const headers = who.cookie ? { cookie: who.cookie } : undefined;
        const refused = async () => {
          const request = new Request('http://castcut.test/api/fal/upload', { method: 'POST', headers });
          const send = () => m.heldServer.refuseUncheckedCloudUploadBytes(request, bytes, 'image/jpeg');
          await send();
          await m.untraced.untracedChecksIdle();
          return (await send()) !== null;
        };
        assert.equal(await refused(), false, 'before');
        waits(ref(STILL), wait);
        assert.equal(await refused(), true, 'since');
      });
  });
