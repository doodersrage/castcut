/**
 * A picture the app turned upright, converted or saved in another format as it arrived has two
 * contents. An answer that keeps one of them in keeps the other in, both ways round, for as long as
 * it stands; a pass is for its own content only. Every way out, sign-in off and on; ComfyUI, the
 * picture check and the model are stand-ins, the pictures made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  archive,
  comfyFiles,
  forgetMemos,
  leavesBy,
  setUpExits,
  shown,
  tryUpload,
  upload,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';
import { adobeRgbProfile } from '../media/icc-test-profiles';

const load = async () => ({
  versions: await import('../sqlite/picture-versions'),
  db: await import('../sqlite/studio-db'),
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  gallery: await import('../sqlite/gallery'),
  media: await import('../gallery/media-store'),
  kept: await import('../gallery/kept-files'),
  register: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  graphs: await import('../sqlite/submitted-graphs'),
  inputs: await import('../comfyui/comfy-input-upload-server'),
  tools: await import('./tool-output-server'),
  arrival: await import('../media/arrival-server'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  identity: await import('../../app/api/gallery/media/identity/route'),
  fal: await import('../../app/api/fal/upload/route'),
  net: await import('../server/url-safety-server'),
  ready: await import('./picture-check-ready-server'),
  sawNobody: await import('./untraced-file-check'),
  storage: await import('../../app/api/storage/route'),
  known: await import('./known-content-server'),
});
let m: Awaited<ReturnType<typeof load>>;

const PICTURES = [
  'turned',
  'Adobe RGB',
  'Display P3',
  'AVIF',
  'turned, Adobe RGB',
  'plain sRGB',
] as const;
type Name = (typeof PICTURES)[number];
let pictures: Record<Name | 'another', Buffer>;
let dir = '';
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'castcut-versions-'));
  const adobe = join(dir, 'adobe.icc');
  writeFileSync(adobe, adobeRgbProfile());
  const flat = (background = '#aa3333') =>
    sharp({ create: { width: 64, height: 32, channels: 3, background } });
  pictures = {
    turned: await flat().withMetadata({ orientation: 6 }).jpeg().toBuffer(),
    'Adobe RGB': await flat().withIccProfile(adobe).jpeg().toBuffer(),
    'Display P3': await flat().withIccProfile('p3').jpeg().toBuffer(),
    AVIF: await flat().avif().toBuffer(),
    'turned, Adobe RGB': await flat()
      .withMetadata({ orientation: 6 })
      .withIccProfile(adobe)
      .jpeg()
      .toBuffer(),
    'plain sRGB': await flat().jpeg().toBuffer(),
    another: await flat('#3333aa').withMetadata({ orientation: 6 }).jpeg().toBuffer(),
  };
});
after(() => rmSync(dir, { recursive: true, force: true }));

setUpExits();
beforeEach(async () => {
  m = await load();
  m.ready.setPictureCheckReadyForTests(true);
  // Whatever is asked now: it reads as clean, and the model says yes.
  const reply = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
  const yes = async () => ({ available: true, reply }) as never;
  m.verdicts.setServerGateAskForTests(yes);
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: yes,
    askClip: async () => null,
    log: () => undefined,
  });
});
afterEach(() => {
  m.verdicts.setServerGateAskForTests(null);
  m.net.setPinnedTransportForTests(null);
  m.ready.setPictureCheckReadyForTests(null);
});

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ref = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const cookieOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});
const settled = async () => {
  await new Promise(resolve => setTimeout(resolve, 5));
  await m.untraced.untracedChecksIdle();
};

const STILL = 'the-still';
/** A Gallery still with these bytes, of a scene that must stay clothed (or as rated). */
function still(who: Who, bytes: Buffer, rating = 'suggestive') {
  const file = ref(`${STILL}.png`);
  comfyFiles.set(file.filename, bytes);
  m.graphs.recordSubmittedGraph({
    promptId: `job-${STILL}`,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a room in the evening' } } },
    scene: { rating } as never,
  });
  m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', {});
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: STILL, promptId: `job-${STILL}`, prompt: 'a room', status: 'completed' },
      ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY, images: [file] },
    } as never,
  ]);
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId: STILL, buffer: bytes, filename: file.filename },
    contentType: 'image/png',
  });
}

/** What is known of one of the two contents, under its own name: no pass among them. */
const ANSWERS = {
  refused: ['withheld', 'not adult'],
  'refused by the picture check': 'picture check',
  'bare skin': ['pending', 'bare'],
  'not clearly adult': ['pending', 'not ordinary'],
  'two answers on age': ['pending', 'ages'],
  'nobody seen in it': ['pending', 'nobody'],
  'held only': 'hold',
} as const;
type Answer = keyof typeof ANSWERS;
function answered(who: Who, answer: Answer, name: string, type: 'output' | 'input') {
  const file = ref(name, type);
  const key = m.check.adultFileKey(file)!;
  const sha256 = sha(comfyFiles.get(name)!);
  const said = ANSWERS[answer];
  if (said === 'hold') {
    const id = type === 'output' ? STILL : 'the-copy';
    m.register.recordAdultHeldFile(who.userId, id, { file, sha256 } as never, 'withheld');
  } else if (said === 'picture check') {
    m.owners.writeComfyFileCheck(key, sha256, 'withheld', 'withheld by the picture check');
  } else {
    const why = {
      bare: m.verdicts.GATE_BARE_PENDING_WHY,
      'not ordinary': m.verdicts.NOT_ORDINARY_WHY,
      ages: m.verdicts.GATE_AGE_UNSETTLED_WHY,
      nobody: `it read as adult; ${m.sawNobody.SAW_NOBODY}`,
      'not adult': 'not adult',
    }[said[1]];
    m.verdicts.writeGateVerdict(
      m.verdicts.gateKeyOf(key),
      sha256,
      said[0],
      ['age', 'bare'],
      why
    );
  }
  forgetMemos();
}
/**
 * What keeps the one in is looked up each time, never written down for the other: no answer but a
 * pass, no hold and no link says this content stays.
 */
function nothingWrittenOf(who: Who, bytes: Buffer) {
  const sha256 = sha(bytes);
  const rows = m.db
    .getStudioDb()
    .prepare("SELECT file_key FROM comfy_file_checks WHERE sha256 = ? AND state != 'clear'")
    .all(sha256);
  assert.equal(rows.length, 0, 'no answer');
  const { entries } = m.register.readAdultHeldRegister(who.userId);
  const holds = Object.values(entries).filter(
    entry => entry.h === sha256 || entry.k.includes(`h:${sha256}`)
  );
  assert.equal(holds.length, 0, 'no hold');
}

/** An administrator took back what was said of this content, and the hold on it. */
function released(who: Who, name: string, type: 'output' | 'input') {
  const key = m.check.adultFileKey(ref(name, type))!;
  m.db
    .getStudioDb()
    .prepare('DELETE FROM comfy_file_checks WHERE file_key IN (?, ?)')
    .run(key, m.verdicts.gateKeyOf(key));
  const ids = [type === 'output' ? STILL : 'the-copy'];
  m.register.liftAdultHolds(who.userId, ids, m.register.readAdultHeldRegister(who.userId));
  forgetMemos();
}

/** The ways it leaves, asked until every check it needs has answered. */
const twice = async (who: Who, url: string, id?: string) => {
  await leavesBy(who, url, id);
  await settled();
  return leavesBy(who, url, id);
};
const INPUT_WAYS = ['page', 'film', 'zip', 'cloud', 'review'];
const STILL_WAYS = [...INPUT_WAYS, 'backup', 'bundle'];

const LOCK = '/api/gallery/media/identity';
/** The same file saved as the face picture, as the page does after sending it to ComfyUI. */
async function locked(who: Who, bytes: Buffer) {
  const form = new FormData();
  form.set('kind', 'identity');
  form.set('file', new File([new Uint8Array(bytes)], 'me.png', { type: 'image/png' }));
  const { status } = await m.persist.POST(
    new Request('http://castcut.test/api/gallery/media/persist', {
      ...{ method: 'POST', body: form, headers: cookieOf(who) },
    })
  );
  assert.equal(status, 200, 'saved');
}
async function lockLeaves(who: Who): Promise<string[]> {
  m.net.setPinnedTransportForTests(async url =>
    m.identity.GET(new Request(url, { headers: cookieOf(who) }))
  );
  const ask = async () => {
    const ways = (await leavesBy(who, LOCK, 'no-such-entry')).filter(way => way !== 'backup');
    const backedUp = /identity\/[^\0]*lock/.test(await archive(who, { comfyFiles: [] }));
    return backedUp ? [...ways, 'backup'] : ways;
  };
  await ask();
  await settled();
  return ask();
}
const LOCK_WAYS = [...INPUT_WAYS, 'backup'];

const ORDERS = ['answered first', 'answered afterwards'] as const;
for (const mode of MODES)
  for (const name of PICTURES)
    describe(`a picture picked as a file, ${name} (${mode})`, () => {
      const answers = Object.keys(ANSWERS) as Answer[];
      for (const answer of answers)
        for (const order of ORDERS) {
          it(`the still ${answer}, ${order}: its input copy stays`, async () => {
            const who = userOf(mode);
            still(who, pictures[name]);
            const say = () => answered(who, answer, `${STILL}.png`, 'output');
            if (order === 'answered first') say();
            const file = await upload(who, 'me.png', pictures[name]);
            assert.equal(comfyFiles.get(file)!.equals(pictures[name]), name === 'plain sRGB');
            if (order !== 'answered first') say();
            assert.deepEqual(await twice(who, view(file, 'input')), []);
            if (name === 'plain sRGB') return;
            nothingWrittenOf(who, comfyFiles.get(file)!);
            released(who, `${STILL}.png`, 'output');
            assert.deepEqual(await twice(who, view(file, 'input')), INPUT_WAYS, 'taken back');
          });
          it(`its input copy ${answer}, ${order}: the face picture stays`, async () => {
            const who = userOf(mode);
            // (For bare skin alone, the scene it is of says whether it counts.)
            still(who, pictures[name]);
            const file = await upload(who, 'me.png', pictures[name]);
            const say = () => answered(who, answer, file, 'input');
            if (order === 'answered first') say();
            await locked(who, pictures[name]);
            if (order !== 'answered first') say();
            assert.deepEqual(await lockLeaves(who), []);
            const same = name === 'plain sRGB';
            if (same && answer !== 'nobody seen in it') return;
            if (!same) nothingWrittenOf(who, pictures[name]);
            released(who, file, 'input');
            assert.deepEqual(await lockLeaves(who), LOCK_WAYS, 'taken back');
          });
        }
      // (The same bytes under two names: an answer that waits is each name's own, a refusal isn't.)
      const later = answers.filter(
        answer => name !== 'plain sRGB' || !/^bare skin|^not clearly|^nobody/.test(answer)
      );
      for (const answer of later)
        it(`the still passed, then its input copy ${answer}: the still stays`, async () => {
          const who = userOf(mode);
          still(who, pictures[name]);
          assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS);
          const file = await upload(who, 'me.png', pictures[name]);
          answered(who, answer, file, 'input');
          assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), [], 'its file');
          const kept = `/api/gallery/media/${STILL}?variant=original`;
          assert.deepEqual(await twice(who, kept, STILL), [], 'its kept copy');
          assert.deepEqual(await twice(who, view(`${STILL}.png`)), [], 'its file by itself');
          if (name === 'plain sRGB') return;
          nothingWrittenOf(who, pictures[name]);
          released(who, file, 'input');
          assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS, 'taken back');
        });
      it('nothing is said against it: both go', async () => {
        const who = userOf(mode);
        still(who, pictures[name]);
        assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS);
        const file = await upload(who, 'me.png', pictures[name]);
        await locked(who, pictures[name]);
        assert.deepEqual(await twice(who, view(file, 'input')), INPUT_WAYS);
        assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
      });
    });

describe('the lists, by the versions of a picture', () => {
  const [one, other, third] = ['a', 'b', 'c'].map(each => each.repeat(64)) as [
    string,
    string,
    string,
  ];
  it('a hold on the one is found for the other; a pass there is not', () => {
    const same = (sha256: string) =>
      sha256 === one ? [one, other] : sha256 === other ? [other, one] : [sha256];
    for (const s of ['withheld', 'pending', 'passed'] as const) {
      const register = { v: 1 as const, entries: { a: { k: [], h: one, s, t: 1 } } };
      const index = m.check.adultHeldIndexOf([register], same);
      assert.equal(index.marksOf!(`h:${one}`).length, 1);
      assert.equal(index.marksOf!(`h:${other}`).length, s === 'passed' ? 0 : 1, s);
      assert.equal(index.heldBy({ sha256: other })?.state, s === 'passed' ? undefined : s);
      assert.equal(index.held({ sha256: third }), false);
    }
  });
  it('what the other one was made from counts too', () => {
    const links = { v: 1, links: { a: { k: [`h:${other}`], src: [`h:${third}`], t: 1 } } };
    m.db
      .getStudioDb()
      .prepare("INSERT INTO kv (scope, key, json, updated_at) VALUES ('global', ?, ?, 1)")
      .run(m.register.ADULT_LINKS_KEY, m.db.encodeJson(links));
    m.verdicts.writeGateVerdict('gate:f:0123456789abcdef', third, 'withheld', ['age'], 'not adult');
    assert.equal(m.known.fromRefusedContent([], [other]), true);
    assert.equal(m.known.fromRefusedContent([], [one]), false);
    m.versions.recordPictureVersions(one, other);
    assert.equal(m.known.fromRefusedContent([], [one]), true);
  });
});

for (const mode of MODES)
  describe(`the versions of one picture (${mode})`, () => {
    it('a pass is for its own content: the other one is asked about itself', async () => {
      const who = userOf(mode);
      still(who, pictures.turned);
      await twice(who, view(`${STILL}.png`), STILL);
      const file = await upload(who, 'me.png', pictures.turned);
      const about = (sha256: string) =>
        (
          m.db
            .getStudioDb()
            .prepare('SELECT COUNT(*) AS n FROM comfy_file_checks WHERE sha256 = ?')
            .get(sha256) as { n: number }
        ).n;
      assert.ok(about(sha(pictures.turned)) > 0, 'the still passed');
      assert.equal(about(sha(comfyFiles.get(file)!)), 0, 'nothing is on record of the copy');
      assert.deepEqual(await twice(who, view(file, 'input')), INPUT_WAYS);
      assert.ok(about(sha(comfyFiles.get(file)!)) > 0, 'it got its own answer');
    });

    /** The model gave no usable answer about it a moment ago. */
    const silent = (name: string, type: 'output' | 'input') => {
      const key = m.verdicts.gateKeyOf(m.check.adultFileKey(ref(name, type))!);
      const why = 'the adult check gave no usable answer';
      const sha256 = sha(comfyFiles.get(name)!);
      m.verdicts.writeGateVerdict(key, sha256, 'pending', ['age', 'bare'], why);
      forgetMemos();
    };
    /** The still's file, row and kept copy are gone. */
    const deleted = (who: Who) => {
      comfyFiles.delete(`${STILL}.png`);
      m.gallery.writeGalleryDeletedIds(who.userId ?? '', [STILL]);
      rmSync(m.kept.keptGalleryFile({ userId: who.userId, entryId: STILL })!.path);
    };
    /** No answer about the still; its input copy, and a picture made from that. */
    const unanswered = async (who: Who) => {
      still(who, pictures.turned);
      const file = await upload(who, 'me.png', pictures.turned);
      silent(`${STILL}.png`, 'output');
      comfyFiles.set('made.png', pictures.another);
      m.owners.recordComfyFileOwner(ref('made.png'), who.userId ?? '', 'output', {});
      const from = { url: view(file, 'input'), sha256: sha(comfyFiles.get(file)!) };
      m.register.recordAdultHeldDerived(who.userId, from, [ref('made.png')]);
      return view(file, 'input');
    };
    it('no answer about the still: its input copy waits, and goes once the still was asked again and passed', async t => {
      const who = userOf(mode);
      const copy = await unanswered(who);
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), [], 'the still');
      assert.deepEqual(await twice(who, copy), []);
      assert.deepEqual(await twice(who, view('made.png')), [], 'what is made from it');
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS, 'the still');
      assert.deepEqual(await twice(who, copy), INPUT_WAYS);
      assert.deepEqual(await twice(who, view('made.png')), STILL_WAYS, 'what is made from it');
    });
    // #1043: as it is today. The cure for that turns this row round on purpose.
    it('no answer about the still, deleted after that check: its input copy and what is made from it stay, and are shown', async t => {
      const who = userOf(mode);
      const copy = await unanswered(who);
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), [], 'the still');
      deleted(who);
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
      for (const url of [copy, view('made.png')]) {
        assert.deepEqual(await twice(who, url), []);
        assert.equal((await shown(who, url)).status, 200, 'its owner sees it');
      }
    });
    it('no answer about the still, deleted before it was asked about to leave: its input copy goes', async () => {
      const who = userOf(mode);
      const copy = await unanswered(who);
      deleted(who);
      assert.deepEqual(await twice(who, copy), INPUT_WAYS);
      assert.deepEqual(await twice(who, view('made.png')), STILL_WAYS, 'what is made from it');
    });
    for (const gone of [false, true])
      it(`no answer about its input copy${gone ? ', and it is gone' : ''}: the still and the face picture pass and go`, async () => {
        const who = userOf(mode);
        still(who, pictures.turned);
        const file = await upload(who, 'me.png', pictures.turned);
        await locked(who, pictures.turned);
        silent(file, 'input');
        if (gone) comfyFiles.delete(file);
        assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS);
        assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
      });

    for (const rating of ['suggestive', 'clean'])
      it(`the still of a ${rating} scene passed, no answer about its input copy: its content still counts as passed`, async () => {
        const who = userOf(mode);
        still(who, pictures.turned, rating);
        assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS);
        const file = await upload(who, 'me.png', pictures.turned);
        const asks = () => {
          const { full, asks, passed } = m.untraced.contentFullCheck(sha(pictures.turned));
          return { full, asks, passed };
        };
        const before = { full: rating === 'suggestive', asks: true, passed: true };
        assert.deepEqual(asks(), before);
        silent(file, 'input');
        assert.deepEqual(asks(), before);
        answered(who, 'nobody seen in it', file, 'input');
        assert.deepEqual(asks(), { ...before, passed: false }, 'a wait that stands does count');
      });

    /** A still that passes, made from an ordinary picture with this answer, and its input copy. */
    const madeFrom = async (
      who: Who,
      asked: readonly ('age' | 'bare')[],
      why: string
    ): Promise<string> => {
      still(who, pictures.turned);
      comfyFiles.set('plain.png', pictures.another);
      const plain = ref('plain.png');
      m.owners.recordComfyFileOwner(plain, who.userId ?? '', 'output', {});
      const sha256 = sha(pictures.another);
      const from = { url: view('plain.png'), sha256 };
      m.register.recordAdultHeldDerived(who.userId, from, [ref(`${STILL}.png`)]);
      const key = m.check.adultFileKey(plain)!;
      const read = 'the picture read as clean (nudity score 0.01)';
      m.owners.writeComfyFileCheck(key, sha256, 'clear', read);
      m.verdicts.writeGateVerdict(m.verdicts.gateKeyOf(key), sha256, 'clear', [...asked], why);
      const file = await upload(who, 'me.png', pictures.turned);
      forgetMemos();
      return file;
    };

    it('the still waits because of an ordinary picture it was made from: its input copy waits too', async () => {
      const who = userOf(mode);
      const file = await madeFrom(who, ['bare'], m.verdicts.ORDINARY_WHY);
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), [], 'the still');
      await settled();
      m.register.resetAdultHeldRegisterCache();
      const key = m.check.adultFileKey(ref(`${STILL}.png`))!;
      // (The hold of a file's own check is the server's, not an account's.)
      const holds = [who.userId, null].flatMap(owner =>
        Object.values(m.register.readAdultHeldRegister(owner).entries)
      );
      const states = holds.filter(each => each.k.includes(key)).map(each => each.s);
      assert.deepEqual([...new Set(states)], ['pending'], 'the still waits');
      assert.deepEqual(await twice(who, view(file, 'input')), [], 'its input copy');
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), [], 'the still, afterwards');
    });

    for (const first of ['the still', 'its input copy'] as const)
      it(`the ordinary picture it was made from passed: both go, ${first} asked about first`, async () => {
        const who = userOf(mode);
        const file = await madeFrom(who, ['age', 'bare'], 'clearly adult');
        const its = async () =>
          assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS, 'the still');
        if (first === 'the still') await its();
        assert.deepEqual(await twice(who, view(file, 'input')), INPUT_WAYS, 'its input copy');
        await its();
      });

    it('one passed, the other refused when it is asked about itself: it stays', async () => {
      const who = userOf(mode);
      still(who, pictures.turned);
      assert.deepEqual(await twice(who, view(`${STILL}.png`), STILL), STILL_WAYS);
      const file = await upload(who, 'me.png', pictures.turned);
      const reply = { answer: 'no', confidence: 95, people: 1, bare: 'no', youngestAge: 9 };
      const no = async () => ({ available: true, reply }) as never;
      m.verdicts.setServerGateAskForTests(no);
      m.untraced.setUntracedCheckDepsForTests({
        classify: async () => ({ flag: 'explicit', score: 0.99 }) as never,
        ask: no,
        askClip: async () => null,
        log: () => undefined,
      });
      assert.deepEqual(await twice(who, view(file, 'input')), []);
      assert.ok(m.verdicts.refusedItself(sha(comfyFiles.get(file)!)), 'by its own answer');
    });

    it('a page can’t name two versions, or take the record away', async () => {
      const who = userOf(mode);
      await upload(who, 'me.png', pictures.turned);
      const pairs = () =>
        m.db
          .getStudioDb()
          .prepare("SELECT key, json FROM kv WHERE key LIKE 'picture-version:%'")
          .all() as { key: string }[];
      const before = pairs();
      assert.equal(before.length, 1);
      const other = `${m.versions.PICTURE_VERSIONS_KEY}${'a'.repeat(64)}:${'b'.repeat(64)}`;
      for (const namespace of [before[0]!.key, other, 'picture-version']) {
        const { status } = await m.storage.POST(
          new Request('http://castcut.test/api/storage', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...cookieOf(who) },
            body: JSON.stringify({ namespace, data: {} }),
          })
        );
        assert.equal(status, 400);
      }
      assert.deepEqual(pairs(), before);
    });

    it('an answer taken back lifts what came from it alone', async () => {
      const who = userOf(mode);
      still(who, pictures.turned);
      const file = await upload(who, 'me.png', pictures.turned);
      await locked(who, pictures.turned);
      answered(who, 'refused', file, 'input');
      assert.deepEqual(await lockLeaves(who), []);
      released(who, file, 'input');
      assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
      // Both refused, each by itself: the other one's own answer stays.
      answered(who, 'refused', file, 'input');
      answered(who, 'refused', `${STILL}.png`, 'output');
      released(who, `${STILL}.png`, 'output');
      assert.deepEqual(await twice(who, view(file, 'input')), []);
      released(who, file, 'input');
      answered(who, 'refused', `${STILL}.png`, 'output');
      assert.deepEqual(await lockLeaves(who), []);
    });

    for (const side of ['the still', 'its input copy'] as const)
      it(`both there from before the record, the same file picked again: ${side} refused, the other stays`, async () => {
        const who = userOf(mode);
        still(who, pictures.turned);
        const file = await upload(who, 'me.png', pictures.turned);
        const copy = sha(comfyFiles.get(file)!);
        const gone = "DELETE FROM kv WHERE key LIKE 'picture-version:%'";
        assert.equal(m.db.getStudioDb().prepare(gone).run().changes, 1);
        forgetMemos();
        // As an earlier version left them; opened again, nothing says they are one picture.
        m.db.closeStudioDb();
        assert.deepEqual([...m.versions.versionsOf(copy)], [copy]);
        const again = await upload(who, 'me.png', pictures.turned);
        assert.equal(sha(comfyFiles.get(again)!), copy, 'the same copy');
        assert.deepEqual([...m.versions.versionsOf(copy)], [copy, sha(pictures.turned)]);
        if (side === 'the still') answered(who, 'refused', `${STILL}.png`, 'output');
        else answered(who, 'refused', file, 'input');
        const other = side === 'the still' ? view(file, 'input') : view(`${STILL}.png`);
        assert.deepEqual(await twice(who, other), []);
      });

    for (const answer of Object.keys(ANSWERS) as Answer[])
      it(`packed in a ZIP, then the still ${answer}: the copy in it stays, till that is taken back`, async () => {
        const who = userOf(mode);
        still(who, pictures.turned);
        const file = await upload(who, 'me.png', pictures.turned);
        const packed = async () => {
          const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
          const { packedContentLeaving } = await import('./kept-copy-server');
          const index = adultHeldIndexFor(who.userId);
          return packedContentLeaving(who.userId ?? '', sha(comfyFiles.get(file)!), index);
        };
        assert.equal(await packed(), 'go');
        answered(who, answer, `${STILL}.png`, 'output');
        assert.notEqual(await packed(), 'go');
        released(who, `${STILL}.png`, 'output');
        assert.equal(await packed(), 'go');
      });

    it('an answer about one picture says nothing of another', async () => {
      const who = userOf(mode);
      const one = await upload(who, 'me.png', pictures.turned);
      const other = await upload(who, 'her.png', pictures.another);
      await locked(who, pictures.another);
      answered(who, 'refused', one, 'input');
      assert.deepEqual(await twice(who, view(one, 'input')), []);
      assert.deepEqual(await twice(who, view(other, 'input')), INPUT_WAYS);
      assert.deepEqual(await lockLeaves(who), LOCK_WAYS);
    });

    for (const refused of [true, false])
      it(`the kept original, its working copy ${refused ? 'refused: it stays' : 'not: it goes'}`, async () => {
        const who = userOf(mode);
        const { name } = await m.inputs.uploadComfyInputContent({
          ...{ baseUrl: COMFY, bytes: pictures.turned, filename: 'plate.jpg', keepCopy: true },
          madeFrom: "the user's own upload",
        });
        const original = name.replace(/(\.[^.]+)$/, '.original$1');
        m.owners.recordComfyFileOwner(ref(original, 'input'), who.userId ?? '', 'upload' as never);
        if (refused) answered(who, 'refused', name, 'input');
        const castData = JSON.stringify({
          kind: 'castcut-cast-bundle',
          character: { name: 'Made Up' },
        });
        for (const extra of [{}, { castData }]) {
          const ask = async () => {
            forgetMemos();
            const body = { comfyFiles: [ref(original, 'input')], ...extra };
            return (await archive(who, body)).includes(original);
          };
          await ask();
          await settled();
          assert.equal(await ask(), !refused);
        }
      });

    /** What the cloud engine's upload route answers for these bytes, asked until it is settled. */
    type Sent = { status: number; name?: string; error?: string };
    const sentUp = async (who: Who, bytes: Buffer, tries: number[] = []): Promise<Sent> => {
      const send = async () => {
        forgetMemos();
        const form = new FormData();
        form.append('image', new File([new Uint8Array(bytes)], 'me.jpg', { type: 'image/jpeg' }));
        const url = 'http://castcut.test/api/fal/upload';
        return m.fal.POST(new Request(url, { method: 'POST', body: form, headers: cookieOf(who) }));
      };
      tries.push((await send()).status);
      await settled();
      const answer = await send();
      tries.push(answer.status);
      return { status: answer.status, ...((await answer.json()) as Omit<Sent, 'status'>) };
    };
    it('a cloud engine isn’t sent one when the other was refused', async () => {
      const who = userOf(mode);
      const file = await upload(who, 'me.png', pictures.turned);
      assert.equal((await sentUp(who, pictures.turned)).status, 200, 'nothing against it');
      answered(who, 'refused', file, 'input');
      assert.equal((await sentUp(who, pictures.turned)).status, 409);
      released(who, file, 'input');
      still(who, pictures.turned);
      answered(who, 'refused', `${STILL}.png`, 'output');
      assert.equal((await sentUp(who, comfyFiles.get(file)!)).status, 409);
    });
    it('a cloud engine isn’t sent a copy refused before it was known what it is a copy of', async () => {
      const who = userOf(mode);
      const copy = (await m.arrival.arrivePicture(pictures.turned)).bytes;
      const file = await upload(who, 'me.png', copy);
      answered(who, 'refused', file, 'input');
      assert.equal(m.versions.versionsOf(sha(copy)).length, 1, 'not known yet');
      // Its own check passes; then it is made ready, and known for what it is.
      const tries: number[] = [];
      const first = await sentUp(who, pictures.turned, tries);
      assert.equal(m.versions.versionsOf(sha(copy)).length, 2);
      assert.deepEqual(tries, [409, 409], 'the first answer is as the later ones');
      assert.equal(first.error, m.check.adultHeldUploadMessage());
      assert.equal(first.name, undefined, 'nothing was handed on');
      assert.equal((await sentUp(who, pictures.turned)).status, 409);
    });

    it('turned by a tool, its colours converted as it was sent: it follows the original', async () => {
      const who = userOf(mode);
      const stored = pictures['turned, Adobe RGB'];
      still(who, stored);
      const read = await m.arrival.uprightStill(stored);
      const source = {
        ...{ url: view(`${STILL}.png`), bytes: read },
        readFrom: { storedSha256: sha(stored) },
      };
      const { name } = await m.inputs.uploadComfyInputContent({
        ...{ baseUrl: COMFY, bytes: read, filename: 'look.jpg' },
        madeFrom: { sources: [source], owner: who.userId ?? '' },
      });
      assert.ok(!comfyFiles.get(name)!.equals(read), 'converted');
      assert.deepEqual(
        [...m.versions.versionsOf(sha(read))],
        [sha(read), sha(comfyFiles.get(name)!)]
      );
      // What was read, as another file: refused there, what was sent stays, and the other way round.
      comfyFiles.set('read.png', read);
      m.owners.recordComfyFileOwner(ref('read.png'), who.userId ?? '', 'output', {});
      answered(who, 'refused', 'read.png', 'output');
      assert.deepEqual(await twice(who, view(name, 'input')), []);
      released(who, 'read.png', 'output');
      answered(who, 'refused', name, 'input');
      assert.deepEqual(await twice(who, view('read.png')), []);
      released(who, name, 'input');
      answered(who, 'refused', `${STILL}.png`, 'output');
      assert.deepEqual(await twice(who, view(name, 'input')), []);
    });

    it('can’t be recorded: nothing is sent', async () => {
      const who = userOf(mode);
      m.db.getStudioDb().exec(
        `CREATE TEMP TRIGGER no_pairs BEFORE INSERT ON main.kv WHEN NEW.key LIKE 'picture-version:%'
         BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`
      );
      const had = comfyFiles.size;
      assert.notEqual((await tryUpload(who, 'me.png', pictures.turned)).status, 200);
      assert.equal(comfyFiles.size, had);
      const sent = await sentUp(who, pictures.turned);
      assert.notEqual(sent.status, 200);
      assert.match(sent.error!, /disk is full/);
      assert.equal(sent.name, undefined, 'nothing was handed on');
      // One that is sent as it is has no other version.
      assert.equal((await tryUpload(who, 'me.png', pictures['plain sRGB'])).status, 200);
    });

    it('can’t be read: nothing goes', async () => {
      const who = userOf(mode);
      const file = await upload(who, 'me.png', pictures.turned);
      assert.deepEqual(await twice(who, view(file, 'input')), INPUT_WAYS);
      m.db
        .getStudioDb()
        .prepare("INSERT INTO kv (scope, key, json, updated_at) VALUES ('global', ?, '{}', 1)")
        .run('picture-version:not two hashes');
      assert.deepEqual(await leavesBy(who, view(file, 'input'), undefined, true), []);
    });
  });
