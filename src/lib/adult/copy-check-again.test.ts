/**
 * A picture and a copy of it with the same content, whose own check was asked for and has no answer
 * yet: that check is asked again when the picture is used. ComfyUI and the checks are stand-ins;
 * made-up pictures only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  MODES,
  TAKE,
  comfyFiles,
  failsOnce,
  leavesBy,
  picture,
  setUpExits,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const MINUTE = 60_000;
const COPY = 'staged-0123456789abcdef.png';
const COPY_2 = 'staged-fedcba9876543210.png';
const load = async () => ({
  held: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  check: await import('../gallery/adult-check'),
  untraced: await import('./untraced-file-check-server'),
  again: await import('./copy-check-again-server'),
});
let m: Awaited<ReturnType<typeof load>>;

/** What the picture read and the full check say, call by call (then the last again). */
type Says = 'yes' | 'no' | 'none';
let reads: Says[] = [];
let full: Says[] = [];
let asked = 0;
let askedInFull = 0;
/** What the full check was sent. */
let sent: string[] = [];
/** How often ComfyUI was asked for the copy. */
let copyReads = 0;
/** The picture read answers once this has. */
let answers: Promise<void> | null = null;
const next = (list: Says[]) => (list.length > 1 ? list.shift()! : (list[0] ?? 'yes'));

const REPLY = { confidence: 95, people: 1, bare: 'no' };
beforeEach(async () => {
  m = await load();
  reads = ['yes'];
  full = ['yes'];
  answers = null;
  sent = [];
  m.again.resetCopyChecksForTests();
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes(COPY)) copyReads += 1;
    return comfy(input, init);
  }) as typeof fetch;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => {
      asked += 1;
      await answers;
      const said = next(reads);
      if (said === 'none') throw new Error('the picture check is off');
      return said === 'yes' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 };
    },
    ask: async (picture: string) => {
      askedInFull += 1;
      sent.push(picture.slice(0, picture.indexOf(';')));
      const said = next(full);
      return said === 'none'
        ? { available: false, reply: null }
        : {
            available: true,
            reply:
              said === 'yes'
                ? { ...REPLY, answer: 'yes', youngestAge: 35 }
                : { ...REPLY, answer: 'no', youngestAge: 15 },
          };
    },
    askClip: async () => null,
    passes: (said: unknown) => (said as { answer?: string } | null)?.answer === 'yes',
    log: () => undefined,
  } as never);
});

const input = (filename: string) => ({ filename, subfolder: '', type: 'input' });
const keyOf = (filename: string) => m.check.adultFileKey(input(filename))!;
const holdOf = (filename: string) =>
  m.held.readAdultHeldRegister('').entries[`untraced:${keyOf(filename)}`]?.s;
const sum = () => createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');

/** The queued checks have run. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    await m.untraced.untracedChecksIdle();
  }
}
/** The ways out that let the picture go now, and what it asked for has run. */
async function ways(who: Who): Promise<string[]> {
  const found = await leavesBy(who, view(TAKE));
  await settled();
  return found;
}
/** The copy's last ask was `minutes` ago (of the full check too, if there was one). */
function askedAgo(filename: string, minutes: number): void {
  const at = Date.now() - minutes * MINUTE;
  if (minutes > 10) m.again.resetCopyChecksForTests();
  for (const key of [keyOf(filename), `gate:${keyOf(filename)}`]) {
    const known = m.owners.readComfyFileCheck(key, sum());
    if (!known && key.startsWith('gate:')) continue;
    m.owners.writeComfyFileCheck(key, sum(), 'pending', known?.reason ?? 'not read yet', at);
  }
}

/** The picture has passed by itself; each copy was sent to a job, and its check has no answer. */
async function begin(
  mode: (typeof MODES)[number],
  copies: string[] = [COPY],
  state: 'pending' | 'withheld' = 'pending'
) {
  const who = userOf(mode);
  await ways(who);
  const every = await ways(who);
  assert.equal(every.length >= 5, true, 'before that');
  // (On record: nobody is in it. That answers for the picture, and not for a copy sent to a job.)
  const { gateFileKey, NOBODY_WHY } = await import('./server-verdict-server');
  m.owners.writeComfyFileCheck(
    gateFileKey({ filename: TAKE, subfolder: '', type: 'output' })!,
    sum(),
    'clear',
    `asked=bare|${NOBODY_WHY}`
  );
  const url = view(TAKE);
  for (const [at, name] of copies.entries()) {
    comfyFiles.set(name, comfyFiles.get(TAKE)!);
    m.owners.recordComfyFileOwner(input(name), who.userId ?? '', 'upload');
    m.held.recordAdultHeldDerived(who.userId, [{ url, sha256: sum() }], [input(name)], [url]);
    m.held.recordAdultJobSources(`job-with-copy-${at}`, who.userId, [
      { url: view(name, 'input'), sha256: sum() },
    ]);
    m.owners.noteComfyInputSha(keyOf(name), sum());
    m.held.recordAdultHeldFile(
      '',
      `untraced:${keyOf(name)}`,
      { file: input(name), sha256: sum() },
      state
    );
    askedAgo(name, 11);
  }
  asked = 0;
  askedInFull = 0;
  sent = [];
  copyReads = 0;
  return { who, every };
}

for (const mode of MODES) {
  describe(`${mode}: the check of a copy with the same content`, () => {
    it('is asked again when the picture is used, then passed', async () => {
      const { who, every } = await begin(mode);
      let answer = () => {};
      answers = new Promise(resolve => (answer = resolve));
      // While it is open: asked once, whatever asks.
      for (let turn = 0; turn < 2; turn += 1) {
        assert.deepEqual(await leavesBy(who, view(TAKE)), []);
      }
      assert.deepEqual([asked, holdOf(COPY)], [1, 'pending']);
      answer();
      await settled();
      assert.deepEqual([asked, holdOf(COPY)], [1, undefined]);
      assert.deepEqual(await ways(who), every);
    });

    it('is asked again, then a no', async () => {
      const { who } = await begin(mode);
      reads = ['no'];
      full = ['no'];
      await ways(who);
      assert.equal(asked, 1);
      assert.deepEqual(await ways(who), []);
      assert.equal(holdOf(COPY), 'withheld');
      reads = ['yes'];
      full = ['yes'];
      assert.deepEqual(await ways(who), []);
      assert.deepEqual([asked, await ways(who)], [1, []]);
    });

    it('is not asked again after a no', async () => {
      const { who } = await begin(mode, [COPY], 'withheld');
      await ways(who);
      assert.deepEqual([asked, await ways(who), holdOf(COPY)], [0, [], 'withheld']);
    });

    it('has no answer: asked again after ten minutes, not before', async () => {
      const { who, every } = await begin(mode);
      reads = ['none'];
      full = ['none'];
      await ways(who);
      assert.deepEqual([asked, holdOf(COPY)], [1, 'pending']);
      reads = ['yes'];
      full = ['yes'];
      assert.deepEqual(await ways(who), []);
      assert.deepEqual([asked, await ways(who)], [1, []]);
      askedAgo(COPY, 11);
      await ways(who);
      assert.equal(asked, 2);
      assert.deepEqual(await ways(who), every);
    });

    it('was asked a minute ago: not asked again yet', async () => {
      const { who } = await begin(mode);
      askedAgo(COPY, 1);
      await ways(who);
      assert.deepEqual([asked, await ways(who)], [0, []]);
      assert.equal(copyReads, 0);
    });

    it('nobody was seen in it: that stands for the picture too, neither is read for it again, and a pass in its place lets both go', async () => {
      const { who, every } = await begin(mode);
      const { SAW_NOBODY } = await import('./untraced-file-check');
      const reason = `held for the adult check: it read as adult; ${SAW_NOBODY}`;
      const at = Date.now() - 11 * MINUTE;
      m.owners.writeComfyFileCheck(keyOf(COPY), sum(), 'pending', reason, at);
      for (let i = 0; i < 2; i += 1) {
        assert.deepEqual([await ways(who), copyReads], [[], 0]);
        m.again.resetCopyChecksForTests();
      }
      assert.deepEqual([asked, holdOf(COPY)], [0, 'pending']);
      // The copy is read when it is used, passes, and nothing is left of the wait.
      m.owners.writeComfyFileCheck(keyOf(COPY), sum(), 'pending', 'not read yet', at);
      await ways(who);
      assert.deepEqual(await ways(who), every);
      assert.equal(holdOf(COPY), undefined);
    });

    for (const type of ['jpeg', 'webp'] as const) {
      it(`needs the full check: a ${type} is sent as one`, async () => {
        comfyFiles.set(TAKE, await sharp(comfyFiles.get(TAKE)!).toFormat(type).toBuffer());
        const { who, every } = await begin(mode);
        m.held.markAdultFileFullCheck(input(COPY));
        await ways(who);
        assert.deepEqual(sent, [`data:image/${type}`]);
        assert.deepEqual(await ways(who), every);
      });
    }

    it('the copy is gone: the same bytes, then passed', async () => {
      const { who, every } = await begin(mode);
      comfyFiles.delete(COPY);
      await ways(who);
      assert.equal(asked, 1);
      assert.deepEqual(await ways(who), every);
    });

    it('the copy can’t be read just now: asked again later', async () => {
      const { who, every } = await begin(mode);
      failsOnce.add(COPY);
      await ways(who);
      assert.deepEqual([failsOnce.has(COPY), asked, holdOf(COPY)], [false, 0, 'pending']);
      assert.deepEqual(await ways(who), []);
      askedAgo(COPY, 11);
      await ways(who);
      assert.deepEqual(await ways(who), every);
    });

    it('the copy’s name has another picture', async () => {
      const { who } = await begin(mode);
      comfyFiles.set(COPY, picture('another one'));
      await ways(who);
      assert.deepEqual([asked, await ways(who), holdOf(COPY)], [0, [], 'pending']);
      const known = m.owners.readComfyFileCheck(keyOf(COPY), sum());
      assert.equal(Date.now() - known!.at < 5 * MINUTE, true, 'it was looked at');
    });

    it('two copies: each is asked, and both have to pass', async () => {
      const { who, every } = await begin(mode, [COPY, COPY_2]);
      reads = ['yes', 'none'];
      full = ['yes', 'none'];
      await ways(who);
      assert.equal(asked, 2);
      assert.deepEqual([holdOf(COPY), holdOf(COPY_2)].sort(), ['pending', undefined]);
      assert.deepEqual(await ways(who), []);
      for (const name of [COPY, COPY_2]) if (holdOf(name)) askedAgo(name, 11);
      reads = ['yes'];
      full = ['yes'];
      await ways(who);
      assert.deepEqual(await ways(who), every);
    });

    it('needs the full check: a clean read is not enough', async () => {
      const { who, every } = await begin(mode);
      m.held.markAdultFileFullCheck(input(COPY));
      full = ['none'];
      await ways(who);
      assert.deepEqual([askedInFull, holdOf(COPY)], [1, 'pending']);
      assert.deepEqual(await ways(who), []);
      full = ['yes'];
      askedAgo(COPY, 11);
      await ways(who);
      assert.equal(askedInFull, 2);
      assert.deepEqual(await ways(who), every);
    });

    it('its name is on no record: only what the app wrote there says what it has', async () => {
      const { who, every } = await begin(mode);
      const forget = () =>
        import('../sqlite/studio-db').then(db =>
          db.getStudioDb().exec("DELETE FROM kv WHERE key LIKE 'adult-job-sources%'")
        );
      await forget();
      m.owners.noteComfyInputSha(keyOf(COPY), 'e'.repeat(64));
      await ways(who);
      assert.deepEqual([asked, holdOf(COPY)], [0, 'pending']);
      m.owners.noteComfyInputSha(keyOf(COPY), sum());
      askedAgo(COPY, 11);
      await ways(who);
      assert.deepEqual([asked, await ways(who)], [1, every]);
    });

    for (const kept of [false, true]) {
      const where = kept ? 'the Gallery has them' : 'ComfyUI has them';
      it(`asked for by its content alone, the copy gone: ${where}`, async () => {
        const { who, every } = await begin(mode);
        if (kept) {
          const { persistGalleryOriginalFile } = await import('../gallery/media-store');
          persistGalleryOriginalFile({
            userId: who.userId,
            entryId: 'a-take',
            buffer: comfyFiles.get(TAKE)!,
            contentType: 'image/png',
          });
          const source = { url: view('gone.png'), sha256: sum(), entryId: 'a-take' };
          const { getStudioDb } = await import('../sqlite/studio-db');
          getStudioDb().exec("DELETE FROM kv WHERE key = 'adult-derived-links'");
          m.held.resetAdultHeldRegisterCache();
          m.held.recordAdultHeldDerived(who.userId, [source], [input(COPY)], [source.url]);
        }
        comfyFiles.delete(COPY);
        const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
        assert.equal(adultHeldIndexFor(who.userId).held({ sha256: sum() }), true);
        await settled();
        assert.deepEqual([asked, holdOf(COPY)], [1, undefined]);
        assert.deepEqual(await ways(who), every);
      });
    }

    it('its name is known from what was made from it', async () => {
      const { who } = await begin(mode);
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().exec("DELETE FROM kv WHERE key LIKE 'adult-job-sources%'");
      m.owners.noteComfyInputSha(keyOf(COPY), null);
      const url = view(COPY, 'input');
      const made = { filename: 'made.png', subfolder: '', type: 'output' };
      m.held.recordAdultHeldDerived(who.userId, [{ url, sha256: sum() }], [made], [url]);
      await ways(who);
      assert.deepEqual([asked, holdOf(COPY)], [1, undefined]);
    });

    it('the same bytes were sent for a cloud engine', async () => {
      const { who, every } = await begin(mode, []);
      const { cloudUploadCheckFile, CLOUD_UPLOAD_CHECK_SCOPE } =
        await import('./cloud-upload-check-server');
      const file = cloudUploadCheckFile(sum());
      const key = m.check.adultFileKey(file)!;
      const id = m.untraced.untracedHoldId(key, CLOUD_UPLOAD_CHECK_SCOPE);
      m.held.recordAdultHeldFile('', id, { file, sha256: sum() }, 'pending');
      const check = m.untraced.untracedCheckKey(key, CLOUD_UPLOAD_CHECK_SCOPE);
      m.owners.writeComfyFileCheck(check, sum(), 'pending', 'not read yet', 1);
      await ways(who);
      assert.deepEqual([asked, await ways(who)], [1, every]);
    });

    it('its bytes can’t be found: whoever reads the copy still gets its check at once', async () => {
      const { who, every } = await begin(mode);
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().exec("DELETE FROM kv WHERE key LIKE 'adult-job-sources%'");
      m.owners.noteComfyInputSha(keyOf(COPY), null);
      const { adultHeldIndexFor } = await import('../gallery/adult-held-server');
      assert.equal(adultHeldIndexFor(who.userId).held({ sha256: sum() }), true);
      await settled();
      assert.deepEqual([asked, holdOf(COPY)], [0, 'pending']);
      await leavesBy(who, view(COPY, 'input'));
      await settled();
      assert.deepEqual([asked, holdOf(COPY)], [1, undefined]);
      assert.deepEqual(await ways(who), every);
    });

    it('guard: the copy itself is asked for', async () => {
      const { who, every } = await begin(mode);
      await leavesBy(who, view(COPY, 'input'));
      await settled();
      assert.deepEqual([asked, await ways(who)], [1, every]);
    });
  });
}
