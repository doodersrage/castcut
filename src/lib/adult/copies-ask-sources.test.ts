/**
 * An adult picture made from an ordinary one that didn't read as clearly adult stays in the app,
 * though it passes by itself. So does every other file with the same picture in it: the copy the
 * app converts as it arrives, and an exact copy under another name, whichever is asked about first.
 * By the ways out that ask about one picture (a backup asks about every one), sign-in off and on; ComfyUI, the picture check and the model are stand-ins that
 * take their time, the pictures made up.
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
  versions: await import('../sqlite/picture-versions'),
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  gallery: await import('../sqlite/gallery'),
  media: await import('../gallery/media-store'),
  register: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  graphs: await import('../sqlite/submitted-graphs'),
  ready: await import('./picture-check-ready-server'),
  zip: await import('./zip-leaving-server'),
  releases: await import('./adult-release-server'),
  studio: await import('../sqlite/studio-db'),
});
let m: Awaited<ReturnType<typeof load>>;
/** How often a model was asked. */
let asks = 0;

/** `turned` arrives as another content; `plain` as it is. */
let pictures: Record<'turned' | 'plain' | 'ordinary' | 'middle' | 'new', Buffer>;
before(async () => {
  const flat = (background: string) =>
    sharp({ create: { width: 64, height: 32, channels: 3, background } });
  pictures = {
    turned: await flat('#aa3333').withMetadata({ orientation: 6 }).jpeg().toBuffer(),
    plain: await flat('#aa3333').jpeg().toBuffer(),
    ordinary: await flat('#3333aa').withMetadata({ orientation: 6 }).jpeg().toBuffer(),
    middle: await flat('#33aa33').withMetadata({ orientation: 6 }).jpeg().toBuffer(),
    new: await flat('#aaaa33').jpeg().toBuffer(),
  };
});

setUpExits();
const SLOW = 60;
beforeEach(async () => {
  m = await load();
  m.ready.setPictureCheckReadyForTests(true);
  // Whatever is asked now: it reads as clean, and the model says yes. Neither at once.
  const later = <T>(said: T) => new Promise<T>(resolve => setTimeout(() => resolve(said), SLOW));
  const reply = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
  asks = 0;
  const yes = () => {
    asks += 1;
    return later({ available: true, reply } as never);
  };
  m.verdicts.setServerGateAskForTests(yes);
  m.untraced.setUntracedCheckDepsForTests({
    classify: () => later({ flag: 'clean', score: 0.01 } as never),
    ask: yes,
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(() => {
  m.verdicts.setServerGateAskForTests(null);
  m.ready.setPictureCheckReadyForTests(null);
});

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ref = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const keyOf = (name: string, type = 'output') => m.check.adultFileKey(ref(name, type))!;
const settled = async () => {
  await new Promise(resolve => setTimeout(resolve, 5));
  await m.untraced.untracedChecksIdle();
};
/** Its picture was read as adult, and the full check passed it. */
function readAsAdult(name: string) {
  answered(name, 'clearly adult');
  const why = 'the adult check passed it, ages read';
  m.owners.writeComfyFileCheck(keyOf(name), sha(comfyFiles.get(name)!), 'clear', why);
}
/** The ways it leaves, asked until every check it needs has answered. */
const twice = async (who: Who, url: string) => {
  await leavesByItself(who, url);
  await settled();
  const ways = await leavesByItself(who, url);
  await settled();
  return ways;
};
const WAYS = ['page', 'film', 'zip', 'cloud', 'review'];

const HOW = [
  ['ordinary', false],
  ['clearly adult', true],
] as const;
const CLEAN = 'the picture read as clean (nudity score 0.01)';
const NEED_READS = /comfy_owned_files/;

const STILL = 'the-still';
const NAME = `${STILL}.png`;
/** A file of this account on ComfyUI. */
function file(who: Who, name: string, bytes: Buffer): string {
  comfyFiles.set(name, bytes);
  m.owners.recordComfyFileOwner(ref(name), who.userId ?? '', 'output', {});
  return name;
}
/** A Gallery still with these bytes, of a scene that must stay clothed (or as rated). */
function still(who: Who, bytes: Buffer, rating = 'suggestive') {
  m.graphs.recordSubmittedGraph({
    promptId: `job-${STILL}`,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
    scene: { rating } as never,
  });
  file(who, NAME, bytes);
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: STILL, promptId: `job-${STILL}`, prompt: 'a room', status: 'completed' },
      ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY, images: [ref(NAME)] },
    } as never,
  ]);
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId: STILL, buffer: bytes, filename: NAME },
    contentType: 'image/png',
  });
}
/** The check's answer about this file, on record: an ordinary picture, or clearly adult. */
function answered(name: string, how: 'ordinary' | 'clearly adult', type = 'output') {
  const key = keyOf(name, type);
  const sha256 = sha(comfyFiles.get(name)!);
  m.owners.writeComfyFileCheck(key, sha256, 'clear', CLEAN);
  const [asked, why] =
    how === 'ordinary'
      ? ([['bare'], m.verdicts.ORDINARY_WHY] as const)
      : ([['age', 'bare'], 'clearly adult'] as const);
  m.verdicts.writeGateVerdict(m.verdicts.gateKeyOf(key), sha256, 'clear', [...asked], why);
}
/**
 * The still is on record by its picture, as the app writes it when a way out asks about the still.
 */
const seen = () => m.owners.writeComfyFileCheck(keyOf(NAME), sha(comfyFiles.get(NAME)!), 'clear', CLEAN);
/** The server's record that `made` was made from this file. */
const madeFrom = (who: Who, made: ReturnType<typeof ref>, source: string, type = 'output') =>
  m.register.recordAdultHeldDerived(
    who.userId,
    { url: view(source, type), sha256: sha(comfyFiles.get(source)!) },
    [made]
  );
/** An ordinary picture on ComfyUI, or one that passed as clearly adult. */
function source(who: Who, how: 'ordinary' | 'clearly adult' = 'ordinary') {
  file(who, 'source.png', pictures.ordinary);
  answered('source.png', how);
}

const COPIES = { 'its converted copy': 'turned', 'an exact copy under another name': 'plain' } as const;

for (const mode of MODES)
  describe(`a copy asks what the picture was made from (${mode})`, () => {
    for (const [copy, bytes] of Object.entries(COPIES))
      for (const first of ['the copy', 'the still'] as const)
        for (const [how, goes] of HOW)
          it(`${copy}, the still made from a picture that is ${how}, ${first} asked first, the still on record: ${goes ? 'both go' : 'both stay'}`, async () => {
            const who = userOf(mode);
            source(who, how);
            still(who, pictures[bytes]);
            seen();
            madeFrom(who, ref(NAME), 'source.png');
            const name = await upload(who, 'me.png', pictures[bytes]);
            const same = sha(comfyFiles.get(name)!) === sha(pictures[bytes]);
            assert.equal(same, bytes === 'plain', 'the content it arrived with');
            const its = async () =>
              assert.deepEqual(
                await twice(who, view(NAME)),
                goes ? WAYS : [],
                'the still'
              );
            if (first === 'the still') await its();
            assert.deepEqual(
              await twice(who, view(name, 'input')),
              goes ? WAYS : [],
              'the copy'
            );
            await its();
            assert.deepEqual(
              await leavesByItself(who, view(name, 'input')),
              goes ? WAYS : [],
              'the copy, afterwards'
            );
          });

    for (const [copy, bytes] of Object.entries(COPIES))
      it(`${copy} was made from an ordinary picture: the still stays`, async () => {
        const who = userOf(mode);
        source(who);
        still(who, pictures[bytes]);
        const name = await upload(who, 'me.png', pictures[bytes]);
        madeFrom(who, ref(name, 'input'), 'source.png');
        await twice(who, view(name, 'input'));
        assert.deepEqual(await twice(who, view(NAME)), []);
      });

    it('two steps back: made from a picture whose other version was made from an ordinary one', async () => {
      const who = userOf(mode);
      source(who);
      file(who, 'middle.png', pictures.middle);
      answered('middle.png', 'clearly adult');
      madeFrom(who, ref('middle.png'), 'source.png');
      const middle = await upload(who, 'middle.png', pictures.middle);
      answered(middle, 'clearly adult', 'input');
      still(who, pictures.turned);
      madeFrom(who, ref(NAME), middle, 'input');
      const name = await upload(who, 'me.png', pictures.turned);
      assert.deepEqual(await twice(who, view(NAME)), [], 'the still');
      assert.deepEqual(await twice(who, view(name, 'input')), [], 'its copy');
    });

    for (const [how, goes] of HOW)
      it(`a finished ZIP with the copy in it, the still made from a picture that is ${how}: it ${goes ? 'goes' : 'stays'}`, async () => {
        const who = userOf(mode);
        source(who, how);
        still(who, pictures.turned);
        madeFrom(who, ref(NAME), 'source.png');
        const name = await upload(who, 'me.png', pictures.turned);
        // Both were asked about, and passed by themselves.
        answered(NAME, 'clearly adult');
        answered(name, 'clearly adult', 'input');
        const url = view(name, 'input');
        const packed = [{ url, sha256: sha(comfyFiles.get(name)!) }];
        forgetMemos();
        const index = m.register.adultHeldIndexForUser(who.userId);
        const take = { entryId: 'gone', urls: [url], packed } as never;
        const said = await m.zip.zipTakeLeaving(who.userId, take, index);
        assert.equal(said === 'go', goes, said);
      });

    for (const bytes of ['turned', 'plain'] as const)
      it(`an ordinary photo and ${bytes === 'turned' ? 'its converted copy' : 'an exact copy'} both go`, async () => {
        const who = userOf(mode);
        still(who, pictures[bytes], 'clean');
        const name = await upload(who, 'me.png', pictures[bytes]);
        answered(NAME, 'ordinary');
        for (const again of [1, 2]) {
          assert.deepEqual(await twice(who, view(name, 'input')), WAYS, `the copy, ${again}`);
          assert.deepEqual(await twice(who, view(NAME)), WAYS, `the photo, ${again}`);
        }
      });

    it('an ordinary photo made from an ordinary photo, and its copy, both go', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned, 'clean');
      madeFrom(who, ref(NAME), 'source.png');
      const name = await upload(who, 'me.png', pictures.turned);
      answered(NAME, 'ordinary');
      assert.deepEqual(await twice(who, view(name, 'input')), WAYS, 'the copy');
      assert.deepEqual(await twice(who, view(NAME)), WAYS, 'the photo');
    });

    it('a copy isn’t held for what a reused file name had in it before', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned);
      madeFrom(who, ref(NAME), 'source.png');
      assert.deepEqual(await twice(who, view(NAME)), [], 'the still, before');
      // Another picture is under a name whose older content is a version of the still.
      const name = await upload(who, 'me.png', pictures.turned);
      await twice(who, view(name, 'input'));
      comfyFiles.set(name, pictures.new);
      m.owners.noteComfyInputSha(keyOf(name, 'input'), sha(pictures.new));
      assert.deepEqual(await twice(who, view(name, 'input')), WAYS, 'the new picture');
    });

    it('the still’s Gallery entry was made from an ordinary picture, the still on record: its copy stays', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned);
      seen();
      m.register.recordAdultMadeCopy(who.userId ?? '', STILL, {
        url: view('source.png'),
      });
      const name = await upload(who, 'me.png', pictures.turned);
      assert.deepEqual(await twice(who, view(name, 'input')), []);
    });

    for (const [how, goes] of HOW)
      it(`a still that read as adult and passed the full check, with nothing else asking for it, made from a picture that is ${how}: its copy ${goes ? 'goes' : 'stays'}`, async () => {
        const who = userOf(mode);
        source(who, how);
        still(who, pictures.turned, 'clean');
        madeFrom(who, ref(NAME), 'source.png');
        const name = await upload(who, 'me.png', pictures.turned);
        readAsAdult(NAME);
        assert.equal(m.untraced.contentFullCheck(sha(pictures.turned)).full, false, 'not by need');
        assert.deepEqual(await twice(who, view(name, 'input')), goes ? WAYS : []);
      });

    for (const [how, goes] of HOW)
      it(`a plain take with the still’s picture in it, the still made from a picture that is ${how}: its check ${goes ? 'passes' : 'keeps'} it`, async () => {
        const who = userOf(mode);
        source(who, how);
        still(who, pictures.turned);
        madeFrom(who, ref(NAME), 'source.png');
        const name = await upload(who, 'me.png', pictures.turned);
answered(NAME, 'clearly adult');
        const bytes = comfyFiles.get(name)!;
        file(who, 'plain.png', bytes);
        const found = await m.releases.judgeFile(ref('plain.png'), new Uint8Array(bytes), {
          ...{ picture: true, bare: false, mustStayClothed: false },
          ...{ bareWithholds: false, ordinary: false },
        });
        assert.equal(found.state, goes ? 'clear' : 'pending');
      });

    it('an ordinary photo in a Gallery row with adult words: its linked copy and an exact one', async () => {
      const who = userOf(mode);
      still(who, pictures.turned, 'clean');
      answered(NAME, 'ordinary');
      const linked = await upload(who, 'me.png', pictures.turned, view(NAME));
      file(who, 'exact.png', pictures.turned);
      m.gallery.upsertGalleryEntries(who.userId ?? '', [
        {
          ...{ id: 'by-words', promptId: '', prompt: 'A nude woman, explicit.' },
          ...{ status: 'completed', queuedAt: 1, completedAt: 2, comfyUrl: COMFY },
          images: [ref(NAME)],
        } as never,
      ]);
      const ways = [await twice(who, view(linked, 'input')), await twice(who, view('exact.png'))];
      assert.deepEqual(ways, [WAYS, WAYS]);
      assert.equal(m.untraced.contentFullCheck(sha(pictures.turned)).full, true);
    });

    it('an ordinary photo sent to a job, and a file with the same picture that needs the full check: passed, it goes, for a copy names no source', async () => {
      const who = userOf(mode);
      still(who, pictures.turned, 'clean');
      answered(NAME, 'ordinary');
      const sent = await upload(who, 'me.png', pictures.turned, view(NAME));
      assert.deepEqual(await twice(who, view(sent, 'input')), WAYS, 'the copy that was sent');
      file(who, 'exact.png', pictures.turned);
      m.register.markAdultFileFullCheck(ref('exact.png'));
      assert.deepEqual(await twice(who, view('exact.png')), WAYS);
      const own = m.verdicts.readGateVerdict(m.verdicts.gateKeyOf(keyOf(NAME)), sha(pictures.turned));
      assert.equal(own?.why, m.verdicts.ORDINARY_WHY, 'the photo still reads as ordinary');
    });

    it('a copy names the still and an ordinary picture beside it: another file with the still’s picture stays', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned);
      answered(NAME, 'clearly adult');
      file(who, 'sent.png', pictures.turned);
      answered('sent.png', 'clearly adult');
      const from = [NAME, 'source.png'].map(name => ({ url: view(name), sha256: sha(comfyFiles.get(name)!) }));
      m.register.recordAdultHeldDerived(who.userId, from, [ref('sent.png')]);
      file(who, 'exact.png', pictures.turned);
      answered('exact.png', 'clearly adult');
      assert.deepEqual(await twice(who, view('exact.png')), []);
    });

    it('the ordinary photo a still was made from, and its copy, both go', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned);
      madeFrom(who, ref(NAME), 'source.png');
      const name = await upload(who, 'photo.png', pictures.ordinary, view('source.png'));
      assert.deepEqual(await twice(who, view(name, 'input')), WAYS, 'the copy');
      assert.deepEqual(await twice(who, view('source.png')), WAYS, 'the photo');
    });

    it('a pass from before on the copy: it stays, the pass too, and nothing is asked again; once the source reads as clearly adult the new rule no longer applies', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned);
      madeFrom(who, ref(NAME), 'source.png');
      const name = await upload(who, 'me.png', pictures.turned);
answered(NAME, 'clearly adult');
      const [key, sha256] = [keyOf(name, 'input'), sha(comfyFiles.get(name)!)];
      m.owners.writeComfyFileCheck(key, sha256, 'clear', CLEAN);
      const was = JSON.stringify(m.owners.readComfyFileCheck(key, sha256));
      assert.deepEqual(await leavesByItself(who, view(name, 'input')), [], 'at once');
      await settled();
      const before = asks;
      assert.deepEqual(await twice(who, view(name, 'input')), [], 'and again');
      assert.equal(asks, before, 'no question again');
      assert.equal(JSON.stringify(m.owners.readComfyFileCheck(key, sha256)), was, 'the pass');
      const rule = () => m.untraced.staysWithOrdinary(false, [sha256], key);
      await twice(who, view(NAME));
      assert.equal(rule(), true);
      answered('source.png', 'clearly adult');
      assert.equal(rule(), false, 'worked out each time');
      // Each has a hold of its own by now, which nothing takes off: as before.
      assert.deepEqual(await twice(who, view(name, 'input')), [], 'the copy, later');
      assert.deepEqual(await twice(who, view(NAME)), [], 'the still, later');
    });

    for (const [how, goes] of HOW)
      it(`the copy can’t be read now, only its pass is there, the still made from a picture that is ${how}: it ${goes ? 'goes' : 'stays'}`, async () => {
        const who = userOf(mode);
        source(who, how);
        still(who, pictures.turned);
        madeFrom(who, ref(NAME), 'source.png');
        const name = await upload(who, 'me.png', pictures.turned);
answered(NAME, 'clearly adult');
        const key = keyOf(name, 'input');
        m.owners.writeComfyFileCheck(key, sha(comfyFiles.get(name)!), 'clear', CLEAN);
        assert.equal(m.untraced.storedFilePassStands(key), goes);
      });

    for (const [copy, bytes] of Object.entries(COPIES))
      for (const pass of ['no pass', 'a pass from before'] as const)
        it(`an input copy whose upload named the still, with ${pass}, no check of the still on record (${copy}): it stays`, async () => {
          const who = userOf(mode);
          source(who);
          still(who, pictures[bytes]);
          madeFrom(who, ref(NAME), 'source.png');
          const name = await upload(who, 'me.png', pictures[bytes], view(NAME));
          assert.equal(m.owners.comfyFileContentsSeen(keyOf(NAME)).length, 0, 'never asked');
          const [key, sha256] = [keyOf(name, 'input'), sha(comfyFiles.get(name)!)];
          if (pass !== 'no pass') m.owners.writeComfyFileCheck(key, sha256, 'clear', CLEAN);
          assert.equal(m.untraced.restsOnOrdinary(key), true, 'by its link');
          assert.deepEqual(await leavesByItself(who, view(name, 'input')), [], 'at once');
          await settled();
          assert.deepEqual(await twice(who, view(name, 'input')), [], 'and again');
        });

    it('one link of the still can’t be read in full: its copy stays', async () => {
      const who = userOf(mode);
      source(who, 'clearly adult');
      still(who, pictures.turned);
      madeFrom(who, ref(NAME), 'source.png');
      const name = await upload(who, 'me.png', pictures.turned);
      answered(NAME, 'clearly adult');
      const content = sha(comfyFiles.get(name)!);
      const stays = () => m.untraced.staysWithOrdinary(true, [content], keyOf(name, 'input'));
      answered('source.png', 'ordinary');
      assert.equal(stays(), true, 'one is ordinary');
      answered('source.png', 'clearly adult');
      file(who, 'another.png', pictures.new);
      answered('another.png', 'ordinary');
      assert.equal(stays(), false, 'read');
      const db = m.studio.getStudioDb();
      const where = "key = 'adult-derived-links'";
      const row = db.prepare(`SELECT json FROM kv WHERE ${where}`).get() as { json: string };
      const all = JSON.parse(row.json) as { links: Record<string, { src: unknown[] }> };
      all.links[`file:${keyOf(NAME)}`]!.src.push(7);
      db.prepare(`UPDATE kv SET json = ? WHERE ${where}`).run(JSON.stringify(all));
      m.register.resetAdultHeldRegisterCache();
      file(who, 'a-write.png', pictures.middle);
      assert.equal(stays(), true, 'not read in full');
    });

    it('only the app’s kept picture has the still’s content, and its entry was made from an ordinary picture: it stays', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned);
      answered(NAME, 'clearly adult');
      m.register.recordAdultMadeCopy(who.userId ?? '', 'kept-only', { url: view('source.png') });
      const content = sha(pictures.turned);
      assert.equal(m.untraced.staysWithOrdinary(false, [content], null), false, 'the still');
      assert.equal(m.untraced.staysWithOrdinary(false, [content], null, 'e:kept-only'), true);
    });

    it('another picture is under the source’s name now, the still on record: the content it was made from still counts', async () => {
      const who = userOf(mode);
      file(who, 'source.png', pictures.ordinary);
      file(who, 'elsewhere.png', pictures.ordinary);
      answered('elsewhere.png', 'ordinary');
      still(who, pictures.turned);
      seen();
      madeFrom(who, ref(NAME), 'source.png');
      const name = await upload(who, 'me.png', pictures.turned);
      comfyFiles.set('source.png', pictures.new);
      answered('source.png', 'clearly adult');
      assert.deepEqual(await twice(who, view(name, 'input')), []);
    });

    it('what can’t be read: a need waits with an ordinary source only, a source always', async () => {
      const who = userOf(mode);
      source(who);
      still(who, pictures.turned);
      madeFrom(who, ref(NAME), 'source.png');
      const name = await upload(who, 'me.png', pictures.turned);
answered(NAME, 'clearly adult');
      const mine = sha(comfyFiles.get(name)!);
      m.owners.writeComfyFileCheck(keyOf(name, 'input'), mine, 'clear', CLEAN);
      file(who, 'other.png', pictures.new);
      answered('other.png', 'clearly adult');
      const stays = () => [
        m.untraced.staysWithOrdinary(false, [mine], keyOf(name, 'input')),
        m.untraced.staysWithOrdinary(false, [sha(pictures.new)], keyOf('other.png')),
      ];
      const db = m.studio.getStudioDb();
      let bumps = 0;
      const unread = <T,>(what: RegExp, work: () => T): T => {
        // (A write: nothing is kept in memory.)
        file(who, `another-${(bumps += 1)}.png`, pictures.middle);
        const prepare = db.prepare.bind(db);
        db.prepare = (sql: string) => {
          if (what.test(sql)) throw new Error('can’t be read');
          return prepare(sql);
        };
        try {
          return work();
        } finally {
          db.prepare = prepare;
        }
      };
      const need = () => m.untraced.contentFullCheck(mine).files.length;
      assert.deepEqual(stays(), [true, false], 'read');
      assert.equal(unread(NEED_READS, need), 0, 'the need is what can’t be read');
      assert.deepEqual(unread(NEED_READS, stays), [true, false], 'the need unread');
      db.prepare("UPDATE kv SET json = '{' WHERE key = 'adult-derived-links'").run();
      m.register.resetAdultHeldRegisterCache();
      assert.deepEqual(stays(), [true, true], 'the links unread');
    });
  });
