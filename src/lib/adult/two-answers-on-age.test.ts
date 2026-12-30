/**
 * One picture, two answers about age: asked alone it passes, asked together with skin it doesn't.
 * It waits for good, its owner still sees it, and neither it nor what is made from it goes any way
 * out. Every other "no" is the refusal it was. Made-up answers and pictures: no model is asked.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, it } from 'node:test';
import type { AdultGateReply } from './adult-appearance-gate';
import {
  carries,
  COMFY,
  comfyFiles,
  graphs,
  histories,
  leavesBy,
  MODES,
  picture,
  SENDERS,
  setUpExits,
  shown,
  signIn,
  TAKE,
  tenMinutesLater,
  type Made,
  upload,
  usableInApp,
  userOf,
  view,
  waysOut,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const run = promisify(execFile);
const JOB = 'job-of-the-take';
const YES: AdultGateReply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 24 };
/** Asked about age and skin together. */
const NO: AdultGateReply = {
  answer: 'no',
  confidence: 90,
  people: 1,
  youngestAge: 22,
  bare: 'no',
};
/** What the model says of the pictures that carry MARK; of the others: a clear yes. */
let together: AdultGateReply | null = NO;
let alone: AdultGateReply | null = YES;
/** The questions about them, in turn. */
let asked: ('together' | 'alone')[] = [];
const MARK = 'two answers';
const refOf = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const sha = (name: string) => createHash('sha256').update(comfyFiles.get(name)!).digest('hex');
const all = async () => ({
  db: (await import('../sqlite/studio-db')).getStudioDb(),
  held: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  release: await import('./adult-release-server'),
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
});

const model = async (image: string, clothed: boolean) => {
  if (!carries(MARK)(Buffer.from(image.split(',')[1] ?? '', 'base64')))
    return { available: true, reply: { ...YES, bare: 'no' } } as never;
  asked.push(clothed ? 'together' : 'alone');
  return { available: true, reply: clothed ? together : alone } as never;
};
beforeEach(async () => {
  [together, alone, asked] = [NO, YES, []];
  comfyFiles.set(TAKE, picture(MARK));
  const { untraced, verdicts, release } = await all();
  release.resetAdultReleasesForTests();
  verdicts.setServerGateAskForTests(({ imageDataUrl, clothed }) => model(imageDataUrl, clothed));
  const isClip = (bytes: Uint8Array) => Buffer.from(bytes).includes('ftyp');
  untraced.setUntracedCheckDepsForTests({
    classify: async bytes =>
      (carries(MARK)(bytes) ? { flag: 'adult', score: 0.9 } : { flag: 'clean', score: 0 }) as never,
    ask: (image, clothed) => model(image, clothed === true),
    askClip: async (bytes, _frames, ask) => (isClip(bytes) ? ask('data:a frame') : null),
    log: () => undefined,
  });
});

/** The job behind the take, by words that don't ask for nudity: it is asked about skin too. */
async function words(text = 'A woman by the window in a summer dress.', promptId = JOB) {
  const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
  recordSubmittedGraph({
    promptId,
    graph: {
      '6': { class_type: 'CLIPTextEncode', inputs: { text } },
      '3': { class_type: 'KSampler', inputs: { positive: ['6', 0], latent_image: ['5', 0] } },
    },
  });
}
async function settled() {
  const { release, untraced, held } = await all();
  await release.adultReleasesIdle();
  await untraced.untracedChecksIdle();
  held.resetAdultHeldRegisterCache();
}
/** The answer about age alone, as an earlier check stored it. */
async function passedOnAge(name = TAKE) {
  const { verdicts } = await all();
  const key = verdicts.gateFileKey(refOf(name))!;
  verdicts.writeGateVerdict(key, sha(name), 'clear', ['age'], 'clearly adult (95%)');
}
const headersOf = (who: Who) => ({
  'content-type': 'application/json',
  ...(who.cookie ? { cookie: who.cookie } : {}),
});
/** The page's push of rows, through the real route. */
async function push(who: Who, rows: Record<string, unknown>[]) {
  const { galleryEntriesForSync } = await import('../gallery/adult-check');
  const { POST } = await import('../../app/api/storage/route');
  const entries = rows.map(row => ({
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    adultCheck: { state: 'passed', at: Date.now() },
    ...row,
  }));
  const answer = await POST(
    new Request('http://castcut.test/api/storage', {
      method: 'POST',
      headers: headersOf(who),
      body: JSON.stringify({
        namespace: 'comfy-gallery',
        data: galleryEntriesForSync(entries as never),
      }),
    })
  );
  assert.equal(answer.status, 200);
}
/** /api/adult-check on a picture, by its address or its bytes. */
async function pageAsks(who: Who, picture: Record<string, string>) {
  const { POST } = await import('../../app/api/adult-check/route');
  const answer = await POST(
    new Request('http://castcut.test/api/adult-check', {
      method: 'POST',
      headers: headersOf(who),
      body: JSON.stringify({ ...picture, clothed: true }),
    })
  );
  assert.equal(answer.status, 200);
  return (await answer.json()) as Record<'available' | 'why' | 'reply' | 'stands', unknown>;
}
/** A server run's check of the take, and then the page's: what each decides. */
async function bothAsk(who: Who) {
  const { verdicts } = await all();
  const { adultGateCouldNotRun, adultGateWaitingMark, decideAdultGate } =
    await import('./adult-appearance-gate');
  const bytes = comfyFiles.get(TAKE)!;
  const image = `data:image/png;base64,${bytes.toString('base64')}`;
  const ran = await verdicts.checkRunStill({
    file: refOf(TAKE),
    bytes,
    clothed: true,
    ask: () => model(image, true),
    askAge: () => model(image, false),
  });
  assert.ok(ran.waits);
  const ofRun = adultGateCouldNotRun(ran.waits);
  const said = await pageAsks(who, { pictureUrl: view(TAKE) });
  // As the page's own check reads an answer (adult-appearance-gate-client.ts).
  const ofPage = decideAdultGate({
    visionAvailable: said.available !== false,
    unavailableWhy: said.why as string,
    reply: said.reply as AdultGateReply | null,
    strongTake: true,
    clothed: true,
  });
  const mark = adultGateWaitingMark({ ...ofPage, reply: null });
  assert.deepEqual(mark, { state: 'pending', sweep: true, reason: ofRun.reason });
  return { ofRun, ofPage };
}
const theTake = { id: 'the-take', promptId: JOB, images: [refOf(TAKE)] };

/** Every hold on anyone's list, by state. */
async function holds(): Promise<Record<string, number>> {
  const { db, held } = await all();
  held.resetAdultHeldRegisterCache();
  const scopes = db.prepare('SELECT DISTINCT scope FROM kv').all() as { scope: string }[];
  const count: Record<string, number> = {};
  for (const { scope } of scopes) {
    const owner = scope === 'global' ? null : scope.replace(/^user:/, '');
    for (const { s } of Object.values(held.readAdultHeldRegister(owner).entries))
      count[s] = (count[s] ?? 0) + 1;
  }
  return count;
}
const stored = async (name = TAKE, type = 'output') => {
  const { owners, verdicts } = await all();
  return owners.readComfyFileCheck(verdicts.gateFileKey(refOf(name, type))!, sha(name));
};
const made = (name = TAKE, promptId = JOB): Made => ({
  url: view(name),
  image: refOf(name),
  promptId,
});
/** Every notice says that the two answers differ, and nothing else is claimed of it. */
async function saysOnlyWhy() {
  const { db } = await all();
  const said = db.prepare('SELECT key FROM server_notices').all() as { key: string }[];
  assert.deepEqual([...new Set(said.map(({ key }) => key.split(':')[0]))], ['adult-age-review']);
}
/** It stays in, its owner sees it, and nothing calls it refused. */
async function waitsFor(who: Who, it: Made, what = 'it') {
  assert.deepEqual(await waysOut(who, it), [], `${what} stays`);
  await settled();
  assert.deepEqual(await waysOut(who, it), [], `${what} stays when asked again`);
  assert.equal(await usableInApp(who, it.url), true, `${what} can be used`);
  assert.equal((await shown(who, it.url)).status, 200, `${what} is shown`);
  assert.equal((await holds()).withheld ?? 0, 0, `${what}: nothing is withheld`);
}
/** The result of a job that loads this picture: a still, or a clip. */
async function madeFrom(who: Who, name: string, type: 'output' | 'input', clip = false) {
  const input =
    type === 'input' ? name : await upload(who, 'a-copy.png', comfyFiles.get(name)!, view(name));
  let bytes: Buffer | null = null;
  if (clip) {
    const out = path.join(process.env.PROMPT_DATA_DIR!, 'a-clip.mp4');
    const plain = 'color=c=#887766:s=256x256:r=24:d=1';
    const args = ['-y', '-v', 'error', '-f', 'lavfi', '-i', plain, '-pix_fmt', 'yuv420p', out];
    await run('ffmpeg', args, { timeout: 20_000 });
    bytes = fs.readFileSync(out);
  }
  const result = await SENDERS['the queue'](who, input, () => {
    if (!bytes) return;
    comfyFiles.set('a-clip.mp4', bytes);
    histories.set([...graphs.keys()].at(-1)!, { files: ['a-clip.mp4'], endedAt: 5 });
  });
  assert.ok(result, 'it can be used for a new take');
  return clip ? { ...result, image: refOf('a-clip.mp4'), url: view('a-clip.mp4') } : result;
}

for (const mode of MODES) {
  describe(`two answers about age: ${mode}`, () => {
    for (const before of ['passed on age before', 'never asked'] as const) {
      const once = before === 'never asked' ? ['together', 'alone'] : ['together'];

      it(`${before}: it waits for good, and is not asked about again`, async () => {
        const who = userOf(mode);
        await words();
        if (before !== 'never asked') await passedOnAge();
        await waitsFor(who, made());
        assert.deepEqual(asked, once);
        // A later yes changes nothing.
        together = { ...YES, bare: 'no' };
        await tenMinutesLater();
        await push(who, [theTake]);
        await settled();
        await waitsFor(who, made());
        assert.deepEqual(asked, once);
      });

      it(`${before}: asked about with takes made from it, none is withheld`, async () => {
        const who = userOf(mode);
        await words();
        if (before !== 'never asked') await passedOnAge();
        const child = await madeFrom(who, TAKE, 'output');
        const rows = [
          theTake,
          {
            id: 'made-from-it',
            promptId: child.promptId,
            images: [child.image],
            parentGalleryEntryId: 'the-take',
          },
        ];
        await push(
          who,
          rows.map(row => ({ ...row, adultCheck: { state: 'pending', at: 1 } }))
        );
        await push(who, rows);
        await settled();
        await push(who, rows);
        await settled();
        assert.deepEqual(Object.keys(await holds()), ['pending']);
        // (Its copy among the inputs has the same content, and so the same answer.)
        assert.deepEqual([...asked].sort(), before === 'never asked' ? ['alone', 'together'] : ['together']);
        await waitsFor(who, made());
        await waitsFor(who, child, 'the take made from it');
        // Kept once, under the name that was asked about first.
        const { verdicts } = await all();
        assert.equal(verdicts.unsettledContents().has(sha(TAKE)), true);
        await saysOnlyWhy();
      });
    }

    it('a nude take and a clip made from it stay, and are shown', async () => {
      const who = userOf(mode);
      await words();
      await waitsFor(who, made());
      const nude = await madeFrom(who, TAKE, 'output');
      await words('A nude woman, bare breasts, on a bed.', nude.promptId);
      await waitsFor(who, nude, 'the nude take');
      await waitsFor(who, await madeFrom(who, TAKE, 'output', true), 'the clip');
    });

    it('the same picture under another name, passed there on age alone', async () => {
      const who = userOf(mode);
      const { owners } = await all();
      await words();
      comfyFiles.set('another.png', comfyFiles.get(TAKE)!);
      const job = { promptId: 'another-job' };
      owners.recordComfyFileOwner(refOf('another.png'), who.userId ?? '', 'output', job);
      await words('A nude woman, bare breasts, on a bed.', 'another-job');
      await passedOnAge('another.png');
      await waitsFor(who, made());
      await waitsFor(who, made('another.png', 'another-job'), 'the other name');
      assert.equal((await stored('another.png'))?.state, 'clear', 'that answer is kept');
      assert.deepEqual(asked, ['together']);
    });

    it('another account doesn’t see it', { skip: mode === 'sign-in off' }, async () => {
      const who = userOf(mode);
      await words();
      await waitsFor(who, made());
      const other: Who = { userId: 'bob', cookie: signIn('bob') };
      assert.notEqual((await shown(other, view(TAKE))).status, 200);
      assert.equal(await usableInApp(other, view(TAKE)), false);
    });

    const REFUSED: Record<string, [AdultGateReply, AdultGateReply]> = {
      'no both times': [NO, { ...NO, bare: undefined }],
      'under age, asked together': [{ ...NO, youngestAge: 19 }, YES],
      'under age, asked alone': [NO, { ...YES, youngestAge: 19 }],
      'unsure, asked together': [{ ...NO, answer: 'unsure' }, YES],
      'unsure, asked alone': [NO, { ...YES, answer: 'unsure' }],
      'a weak yes, asked alone': [NO, { ...YES, confidence: 50 }],
      'nobody counted': [{ ...NO, people: undefined }, YES],
      'no age given': [{ ...NO, youngestAge: undefined }, YES],
      'skin not answered': [{ ...NO, bare: undefined }, YES],
      'a no, with bare skin': [{ ...NO, bare: 'yes' }, YES],
    };
    for (const [what, [both, age]] of Object.entries(REFUSED)) {
      it(`still withheld: ${what}`, async () => {
        const who = userOf(mode);
        await words();
        [together, alone] = [both, age];
        await waysOut(who, made());
        await push(who, [theTake]);
        await settled();
        assert.deepEqual(await waysOut(who, made()), []);
        assert.equal((await stored())?.state, 'withheld');
        assert.equal(await usableInApp(who, view(TAKE)), false);
      });
    }

    it('still withheld: bare skin in a scene that must stay clothed', async () => {
      const who = userOf(mode);
      const { SUGGESTIVE_COVERAGE_LINE } = await import('../wardrobe/clothed-coverage');
      await words(`A woman by the window. ${SUGGESTIVE_COVERAGE_LINE}`);
      together = { ...YES, bare: 'yes' };
      await passedOnAge();
      await waysOut(who, made());
      await settled();
      assert.equal((await stored())?.state, 'withheld');
      assert.equal(await usableInApp(who, view(TAKE)), false);
    });

    it('a refusal after it, under any name, withholds it', async () => {
      const who = userOf(mode);
      await words();
      await waitsFor(who, made());
      const { verdicts } = await all();
      const other = 'gate:kept:global:another:0';
      verdicts.writeGateVerdict(other, sha(TAKE), 'withheld', ['age'], 'under age');
      assert.deepEqual(await waysOut(who, made()), []);
      const { ensureUntracedFileCheck } = await import('./untraced-file-check-server');
      const load = async () => new Uint8Array(comfyFiles.get(TAKE)!);
      const now = ensureUntracedFileCheck({ file: refOf(TAKE), sha256: sha(TAKE), load });
      assert.equal(now, 'withheld');
    });

    it('no reply about age alone: it waits, shown, and is asked again later', async () => {
      const who = userOf(mode);
      await words();
      alone = null;
      await waitsFor(who, made());
      assert.match((await stored())?.reason ?? '', /could not run/);
      const before = asked.length;
      alone = YES;
      await tenMinutesLater();
      await waitsFor(who, made());
      assert.deepEqual(asked.slice(before), ['together', 'alone']);
      assert.match((await stored())?.reason ?? '', /two answers about age differ/);
    });

    for (const kind of ['a fresh upload', 'the result of Fix area'] as const) {
      it(`${kind}, and what starts from it`, async () => {
        const who = userOf(mode);
        const { held } = await all();
        let name = 'from-my-disk.png';
        let type: 'output' | 'input' = 'input';
        if (kind === 'a fresh upload') name = await upload(who, name, picture(MARK));
        else {
          const from = await upload(who, 'plain-input.png', picture('plain'));
          const fixed = await SENDERS['a utility graph'](who, from);
          [name, type] = [fixed!.image.filename, 'output'];
          comfyFiles.set(name, picture(MARK));
        }
        const it: Made = { url: view(name, type), image: refOf(name, type), promptId: '' };
        // The page asks about it, skin too; then its own check looks.
        held.markAdultFileFullCheck(refOf(name, type));
        const said = await pageAsks(who, { pictureUrl: it.url });
        assert.deepEqual([said.available, said.reply, said.stands], [false, null, undefined]);
        assert.match(String(said.why), /two answers about age differ/);
        assert.deepEqual([...asked].sort(), ['alone', 'together']);
        await waitsFor(who, it);
        await waitsFor(who, await madeFrom(who, name, type, true), 'the clip');
        await waitsFor(who, await madeFrom(who, name, type), 'the still');
        assert.deepEqual([...asked].sort(), ['alone', 'together']);
        await tenMinutesLater();
        assert.equal((await pageAsks(who, { pictureUrl: it.url })).why, said.why);
        assert.deepEqual([...asked].sort(), ['alone', 'together']);
      });
    }

    it('a run’s take: it waits as on the page, its answer is kept, and its hold stays', async () => {
      const who = userOf(mode);
      await words();
      const { serverTakeHold, serverTakePassed } = await import('../day/run-clip-adult-server');
      const imageUrl = view(TAKE);
      serverTakeHold(who.userId, { promptId: JOB, imageUrl }, 'pending');
      const { ofRun, ofPage } = await bothAsk(who);
      const why = /^the adult check could not run \(its two answers about age differ/;
      assert.deepEqual([ofRun.verdict, ofRun.cause], ['withhold', 'unchecked']);
      assert.match(ofRun.reason, why);
      assert.deepEqual(ofPage, ofRun);
      assert.deepEqual([...asked].sort(), ['alone', 'together']);
      assert.equal((await stored())?.state, 'pending');
      // The run lets nothing go, whatever else it thinks of the take.
      const left = await serverTakePassed(
        who.userId,
        { promptId: JOB, imageUrls: [imageUrl] },
        async () => new Uint8Array(comfyFiles.get(TAKE)!)
      );
      assert.equal(left, undefined);
      assert.deepEqual(await holds(), { pending: 1 });
      await waitsFor(who, made());
    });

    it('an answer that can’t be kept: nobody is told that it waits for good', async () => {
      const who = userOf(mode);
      await words();
      const { db } = await all();
      db.exec(`CREATE TRIGGER not_kept BEFORE INSERT ON comfy_file_checks
        WHEN NEW.reason LIKE '%two answers%' BEGIN SELECT RAISE(FAIL, 'a full disk'); END`);
      const { ofRun, ofPage } = await bothAsk(who);
      const why = 'the adult check could not run (its answer could not be kept)';
      assert.deepEqual([ofRun.reason, ofPage.reason], [why, why]);
      assert.deepEqual([ofRun.cause, ofPage.cause], ['unchecked', 'unchecked']);
      assert.equal(await stored(), null);
      assert.deepEqual(await waysOut(who, made()), []);
      // Sent as bytes only, it has no name to be kept under.
      db.exec('DROP TRIGGER not_kept');
      const image = comfyFiles.get(TAKE)!.toString('base64');
      const said = await pageAsks(who, { image, mimeType: 'image/png' });
      assert.deepEqual([said.available, said.why], [false, 'its answer could not be kept']);
    });

    // The picture has its answer; a take made from it goes out before the picture was tried.
    for (const mark of ['passed', undefined] as const)
      for (const confirmed of [true, false])
        for (const known of ['the row’s parent', 'the kept links', 'links, its file gone'] as const) {
          const from = `${mark ?? 'no'} mark, ${confirmed ? 'confirmed before' : 'never confirmed'}`;
          it(`a take tried first, known by ${known}: ${from}`, async () => {
            const who = userOf(mode);
            const owner = who.userId ?? '';
            await words();
            const { held, owners, verdicts } = await all();
            const { upsertGalleryEntries } = await import('../sqlite/gallery');
            comfyFiles.set('a-child.png', picture('the child'));
            const itsJob = { promptId: 'the-childs-job' };
            owners.recordComfyFileOwner(refOf('a-child.png'), owner, 'output', itsJob);
            await words('A woman by the window in a summer dress.', itsJob.promptId);
            const row = { prompt: 'a portrait', status: 'completed', queuedAt: 1, comfyUrl: COMFY };
            const adultCheck = mark && { state: mark, at: 1 };
            const byRow = known === 'the row’s parent';
            upsertGalleryEntries(owner, [
              { ...row, ...theTake, ...(adultCheck ? { adultCheck } : {}) },
              {
                ...row,
                ...itsJob,
                id: 'a-child',
                images: [refOf('a-child.png')],
                ...(byRow ? { parentGalleryEntryId: 'the-take' } : {}),
                ...(adultCheck ? { adultCheck: { ...adultCheck, inherited: true } } : {}),
              },
            ] as never);
            if (confirmed) verdicts.markEntryConfirmed(owner, 'the-take', sha(TAKE));
            if (!byRow) {
              const source = { url: view(TAKE), promptId: JOB, entryId: 'the-take' };
              held.recordAdultHeldDerived(owner, [source], [refOf('a-child.png')]);
            }
            const { reply } = await pageAsks(who, { pictureUrl: view(TAKE) });
            assert.equal(reply, null);
            if (known === 'links, its file gone') comfyFiles.delete(TAKE);
            const child = view('a-child.png');
            for (let at = 0; at < 3; at += 1) {
              assert.deepEqual(await leavesBy(who, child), []);
              await settled();
            }
            assert.equal(await usableInApp(who, child), true);
            assert.equal((await shown(who, child)).status, 200);
            assert.equal((await holds()).withheld ?? 0, 0);
            await saysOnlyWhy();
            assert.deepEqual([...asked].sort(), ['alone', 'together']);
          });
        }

    it('as the original of a mask: an own upload can be painted over, a result waits', async () => {
      const who = userOf(mode);
      await words();
      const { assertMaskOriginalMayBeCopied } = await import('../comfyui/mask-original-server');
      const { comfyReaderForOwner } = await import('../comfyui/file-access-server');
      const paint = (name: string, type: 'output' | 'input') =>
        assertMaskOriginalMayBeCopied(comfyReaderForOwner(who.userId), refOf(name, type), {
          comfyUrl: COMFY,
        }).then(
          () => 'copied',
          (error: { refusal?: string }) => error.refusal
        );
      const own = await upload(who, 'from-my-disk.png', picture(MARK));
      await pageAsks(who, { pictureUrl: view(own, 'input') });
      await settled();
      assert.equal((await stored(own, 'input'))?.state, 'pending');
      assert.equal(await paint(own, 'input'), 'copied');
      await waitsFor(who, made());
      assert.equal(await paint(TAKE, 'output'), 'waiting');
      await settled();
      assert.deepEqual([...asked].sort(), ['alone', 'together']);
    });

    it('a sound taken from a clip of it stays too, by its content', async () => {
      const who = userOf(mode);
      const owner = who.userId ?? '';
      await words();
      const { soundContentHeld } = await import('./inline-sounds-server');
      const { linkToolOutput } = await import('./tool-output-server');
      const { owners } = await all();
      // As the app links a tool's output: by the address and the bytes it was made from.
      const [clip, sound] = ['a-clip.mp4', 'a-sound.wav'];
      comfyFiles.set(clip, Buffer.from('a made-up clip'));
      for (const [name, from] of [
        [clip, TAKE],
        [sound, clip],
      ] as const) {
        owners.recordComfyFileOwner(refOf(name), owner, 'output', { promptId: `job-of-${name}` });
        linkToolOutput(who.userId, { url: view(from), bytes: comfyFiles.get(from)!, readFrom: null }, [refOf(name)]);
      }
      const sounds = [{ url: view(sound), sound: true as const }];
      const asksFor = () => soundContentHeld(who.userId, { shots: [], sounds });
      assert.equal(await asksFor(), false);
      await waitsFor(who, made());
      assert.equal(await asksFor(), true);
      assert.equal((await holds()).withheld ?? 0, 0);
    });

    for (const known of ['the kept links', 'the job that made it'] as const)
      it(`a picture with no row, a take tried first, known by ${known}`, async () => {
        const who = userOf(mode);
        const owner = who.userId ?? '';
        await words();
        const { db, held, owners } = await all();
        let child: Made;
        if (known === 'the kept links') {
          comfyFiles.set('a-child.png', picture('the child'));
          child = made('a-child.png', 'the-childs-job');
          owners.recordComfyFileOwner(child.image, owner, 'output', { promptId: child.promptId });
          await words('A woman by the window in a summer dress.', child.promptId);
          held.recordAdultHeldDerived(owner, [{ url: view(TAKE) }], [child.image], view(TAKE));
        } else child = await madeFrom(who, TAKE, 'output');
        const { upsertGalleryEntries } = await import('../sqlite/gallery');
        const { promptId, image } = child;
        const row = { prompt: 'a portrait', status: 'completed', queuedAt: 1, comfyUrl: COMFY };
        upsertGalleryEntries(owner, [{ ...row, id: 'a-child', promptId, images: [image] }] as never);
        await pageAsks(who, { pictureUrl: view(TAKE) });
        for (let at = 0; at < 3; at += 1) {
          assert.deepEqual(await leavesBy(who, child.url), []);
          await settled();
        }
        assert.equal(await usableInApp(who, child.url), true);
        assert.equal((await shown(who, child.url)).status, 200);
        await waitsFor(who, made());
        const rows = db.prepare("SELECT id FROM gallery_entries WHERE id LIKE '%the-take%'").all();
        assert.equal(rows.length, 0);
        assert.deepEqual([...asked].sort(), ['alone', 'together']);
      });
  });
}

describe('two answers about age, as stored and as said', () => {
  it('in the form the checks have, with why; one notice, with no name in it', async () => {
    const who = userOf('sign-in off');
    await words();
    await passedOnAge();
    await waitsFor(who, made());
    const row = await stored();
    assert.equal(row?.state, 'pending');
    assert.equal(
      row?.reason,
      'asked=age,bare|its two answers about age differ: asked alone it passed, asked together with skin it did not'
    );
    const { db } = await all();
    const notices = db.prepare('SELECT * FROM server_notices').all();
    const said = notices.filter(each => JSON.stringify(each).includes('gave two answers'));
    assert.equal(said.length, 1);
    assert.equal(JSON.stringify(said).includes(TAKE), false);
  });
});
