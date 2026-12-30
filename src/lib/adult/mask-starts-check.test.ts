/**
 * A mask painted over a take whose row still waits for the server's confirmation: refused, and the
 * refusal starts that confirmation, as at every other way out. Asked once, not on every try; what
 * passes, and what is said meanwhile, stay as they were. Made-up answers and pictures: no model is
 * asked.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import type { AdultGateReply } from './adult-appearance-gate';
import {
  COMFY,
  comfyFiles,
  MODES,
  picture,
  setUpExits,
  signIn,
  TAKE,
  tenMinutesLater,
  userOf,
  withholdTake,
  withText,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const YES: AdultGateReply = {
  answer: 'yes',
  confidence: 95,
  people: 1,
  youngestAge: 30,
  bare: 'no',
};
const NO: AdultGateReply = { ...YES, answer: 'no', youngestAge: 15 };
const WAITS =
  "This picture can't be used for a mask yet: it is waiting for the picture check. Nothing was copied.";
const HELD =
  "This picture can't be used for a mask: the adult check hasn't passed it. Nothing was copied.";
/** What the model says; null: no usable answer. */
let reply: AdultGateReply | null = YES;
let asked = 0;
/** Mask copies ComfyUI was asked to make. */
let copied = 0;

const all = async () => ({
  held: await import('../sqlite/adult-held'),
  release: await import('./adult-release-server'),
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
});
const model = async () => {
  asked += 1;
  return { available: true, reply } as never;
};

beforeEach(async () => {
  [reply, asked, copied] = [YES, 0, 0];
  const { release, untraced, verdicts } = await all();
  release.resetAdultReleasesForTests();
  verdicts.setServerGateAskForTests(model);
  untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0 }) as never,
    ask: model,
    askClip: async () => null,
    log: () => undefined,
  });
  const comfy = globalThis.fetch;
  // ComfyUI saves the original's pixels with the mask as alpha, under the name sent.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith('/upload/mask')) return comfy(input, init);
    copied += 1;
    const form = init?.body as FormData;
    const { name } = form.get('image') as File;
    const { filename } = JSON.parse(String(form.get('original_ref'))) as { filename: string };
    comfyFiles.set(name, withText(comfyFiles.get(filename)!, 'masked', name));
    return Response.json({ name, subfolder: '', type: 'input' });
  }) as typeof fetch;
});

/** The page's mask editor sends a mask over the take. */
async function paint(who: Who, original = TAKE) {
  const { POST } = await import('../../app/api/comfyui/upload/route');
  const form = new FormData();
  form.append('image', new File([new Uint8Array(picture('a mask'))], 'a-mask.png'));
  form.append('comfyUrl', COMFY);
  form.append('kind', 'mask');
  form.append(
    'originalRef',
    JSON.stringify({ filename: original, subfolder: '', type: 'output' })
  );
  const answer = await POST(
    new Request('http://castcut.test/api/comfyui/upload', {
      method: 'POST',
      body: form,
      headers: who.cookie ? { cookie: who.cookie } : {},
    })
  );
  const said = (await answer.json()) as { error?: string; maskOriginal?: string };
  return { status: answer.status, error: said.error, maskOriginal: said.maskOriginal };
}
const waits = { status: 409, error: WAITS, maskOriginal: 'waiting' };
const refused = { status: 409, error: HELD, maskOriginal: 'held' };

async function settled() {
  const { release, untraced, held } = await all();
  // (The first ask may still be loading the release step.)
  await new Promise(resolve => setTimeout(resolve, 20));
  await release.adultReleasesIdle();
  await untraced.untracedChecksIdle();
  held.resetAdultHeldRegisterCache();
}

/** The file has an answer, as an earlier check stored it: about age alone, or skin too. */
async function passedBefore(filename = TAKE, about: ('age' | 'bare')[] = ['age']) {
  const { verdicts } = await all();
  const key = verdicts.gateFileKey({ filename, subfolder: '', type: 'output' })!;
  const sha256 = createHash('sha256').update(comfyFiles.get(filename)!).digest('hex');
  verdicts.writeGateVerdict(key, sha256, 'clear', about, 'clearly adult (95%)');
}
/** An older take: its row passed on the page only, and its file has that answer. */
async function olderTake(who: Who) {
  await passedBefore();
  withholdTake(who, true, [TAKE], 'passed');
}

for (const mode of MODES) {
  describe(`a mask over a take that waits: ${mode}`, () => {
    it('its check starts, and once it passed the mask is made', async () => {
      const who = userOf(mode);
      await olderTake(who);
      assert.deepEqual(await paint(who), waits);
      await settled();
      const once = asked;
      assert.ok(once > 0);
      assert.equal(copied, 0);
      assert.equal((await paint(who)).status, 200);
      assert.equal(copied, 1);
      await settled();
      assert.equal(asked, once);
    });

    it('every question about it is answered: only its confirmation is left, and it comes', async () => {
      const who = userOf(mode);
      await olderTake(who);
      await passedBefore(TAKE, ['age', 'bare']);
      assert.deepEqual(await paint(who), waits);
      await settled();
      assert.equal((await paint(who)).status, 200);
      assert.equal(asked, 0);
    });

    it('no answer: it waits, and is asked about once, not on every try', async () => {
      const who = userOf(mode);
      await olderTake(who);
      reply = null;
      assert.deepEqual(await Promise.all([paint(who), paint(who)]), [waits, waits]);
      await settled();
      const once = asked;
      assert.ok(once > 0);
      for (let at = 0; at < 3; at += 1) {
        await settled();
        assert.deepEqual(await paint(who), waits);
      }
      await settled();
      assert.equal(asked, once);
      // Ten minutes on it may start again, as at any way out: once more.
      await tenMinutesLater();
      assert.deepEqual(await paint(who), waits);
      await settled();
      const again = asked;
      assert.ok(again > once);
      assert.deepEqual(await paint(who), waits);
      await settled();
      assert.equal(asked, again);
      assert.equal(copied, 0);
    });

    it('refused for good: it stays, and isn’t asked about again', async () => {
      const who = userOf(mode);
      await olderTake(who);
      reply = NO;
      assert.deepEqual(await paint(who), waits);
      await settled();
      const once = asked;
      assert.ok(once > 0);
      reply = YES;
      for (let at = 0; at < 2; at += 1) {
        assert.deepEqual(await paint(who), refused);
        await settled();
        await tenMinutesLater();
      }
      assert.equal(asked, once);
      assert.equal(copied, 0);
    });

    it('the same picture under another name: the take’s check starts', async () => {
      const who = userOf(mode);
      await olderTake(who);
      comfyFiles.set('its-twin.png', comfyFiles.get(TAKE)!);
      const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
      const twin = { filename: 'its-twin.png', subfolder: '', type: 'output' };
      recordComfyFileOwner(twin, who.userId ?? '', 'output', { promptId: 'job-of-its-twin' });
      await passedBefore('its-twin.png');
      assert.deepEqual(await paint(who, 'its-twin.png'), waits);
      await settled();
      assert.ok(asked > 0);
      assert.equal((await paint(who, 'its-twin.png')).status, 200);
    });

    it('the copy converted from it: the take’s check starts, and then the mask is made', async () => {
      const who = userOf(mode);
      await olderTake(who);
      const copy = { filename: 'its-converted-copy.png', subfolder: '', type: 'output' };
      comfyFiles.set(copy.filename, withText(comfyFiles.get(TAKE)!, 'converted', 'yes'));
      const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
      recordComfyFileOwner(copy, who.userId ?? '', 'output', { promptId: 'job-of-its-copy' });
      await passedBefore(copy.filename);
      const { recordPictureVersions } = await import('../sqlite/picture-versions');
      const hashOf = (name: string) =>
        createHash('sha256').update(comfyFiles.get(name)!).digest('hex');
      recordPictureVersions(hashOf(TAKE), hashOf(copy.filename));
      assert.deepEqual(await paint(who, copy.filename), waits);
      await settled();
      assert.ok(asked > 0);
      assert.equal(copied, 0);
      assert.equal((await paint(who, copy.filename)).status, 200);
      assert.equal(copied, 1);
    });

    it('one withheld already starts nothing', async () => {
      const who = userOf(mode);
      await passedBefore(TAKE, ['age', 'bare']);
      withholdTake(who, true);
      assert.deepEqual(await paint(who), refused);
      await settled();
      assert.equal(asked, 0);
    });

    it('another account’s take is not found, and starts nothing', {
      skip: mode === 'sign-in off',
    }, async () => {
      const who = userOf(mode);
      await olderTake(who);
      assert.equal((await paint({ userId: 'bob', cookie: signIn('bob') })).status, 404);
      await settled();
      assert.equal(asked, 0);
    });
  });
}
