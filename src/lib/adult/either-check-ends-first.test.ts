/**
 * The check of a take and its file's own check can run side by side. When one of them says "no", or
 * reads an age under the limit, and the other says yes, the picture stays, whichever ends first.
 * Every way out, sign-in off and on; ComfyUI and the model are stand-ins, the picture made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  TAKE,
  comfyFiles,
  picture,
  pictureCheckAnswers,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  waysOut,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const YES = { answer: 'yes', confidence: 90, people: 1, youngestAge: 30, bare: 'no' };
const SAID = {
  no: { ...YES, answer: 'no' },
  'no, age 15': { ...YES, answer: 'no', youngestAge: 15 },
  'yes, age 15': { ...YES, youngestAge: 15 },
  'yes, clearly adult': YES,
};
const CHECKS = ['the take’s check', 'the file’s own check'] as const;
type Check = (typeof CHECKS)[number];

/** The page's save of the take: it passed there. */
async function push(who: Who) {
  const { galleryEntriesForSync } = await import('../gallery/adult-check');
  const { POST } = await import('../../app/api/storage/route');
  const row = {
    ...{ id: 'the-take', promptId: 'job-of-the-take', prompt: 'a portrait', status: 'completed' },
    ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY },
    images: [{ filename: TAKE, subfolder: '', type: 'output' }],
    adultCheck: { state: 'passed', at: Date.now() },
  };
  const answer = await POST(
    new Request('http://castcut.test/api/storage', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      },
      body: JSON.stringify({
        namespace: 'comfy-gallery',
        data: galleryEntriesForSync([row] as never),
      }),
    })
  );
  assert.equal(answer.status, 200);
}

for (const mode of MODES)
  describe(`two checks side by side (${mode})`, () => {
    for (const [said, reply] of Object.entries(SAID))
      for (const by of CHECKS)
        for (const last of CHECKS)
          it(`"${said}" by ${by}, ${last} ends last: ${reply === YES ? 'it goes' : 'it stays'}`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            comfyFiles.set(TAKE, picture('the take'));
            const releases = await import('./adult-release-server');
            const verdicts = await import('./server-verdict-server');
            const untraced = await import('./untraced-file-check-server');
            const { frameReplyPasses } = await import('./clip-frame-gate-server');
            const asked = new Set<Check>();
            const ended: Check[] = [];
            let bothAsked = () => {};
            const both = new Promise<void>(resolve => (bothAsked = resolve));
            // Each answers once both were asked, `last` after the other; no answer before that round.
            let round = false;
            const answers = (me: Check) => async () => {
              if (!round) return { available: false, reply: null };
              asked.add(me);
              if (asked.size === 2) bothAsked();
              await both;
              if (me === last) while (!ended.length) await new Promise(r => setTimeout(r, 5));
              // (What the first one said is on record then.)
              if (me === last) await new Promise(r => setTimeout(r, 30));
              ended.push(me);
              return { available: true, reply: me === by ? reply : YES };
            };
            untraced.setUntracedCheckDepsForTests({
              classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
              ask: answers(CHECKS[1]) as never,
              askClip: async () => null,
              passes: frameReplyPasses,
              log: () => undefined,
            });
            verdicts.setServerGateAskForTests(answers(CHECKS[0]) as never);
            releases.resetAdultReleasesForTests();
            const settled = async () => {
              await releases.adultReleasesIdle();
              await untraced.untracedChecksIdle();
              (await import('../sqlite/adult-held')).resetAdultHeldRegisterCache();
            };
            try {
              await push(who);
              await settled();
              round = true;
              // Both start now, side by side.
              const bytes = comfyFiles.get(TAKE)!;
              const ref = { filename: TAKE, subfolder: '', type: 'output' };
              untraced.ensureUntracedFileCheck({
                file: ref,
                sha256: createHash('sha256').update(bytes).digest('hex'),
                load: async () => new Uint8Array(bytes),
                needsGate: true,
                bare: true,
                requeue: true,
              });
              await releases.judgeFile(ref, new Uint8Array(bytes), {
                ...{ picture: false, bare: true, mustStayClothed: false },
                ...{ bareWithholds: false, ordinary: false },
              });
              await settled();
              // (A file's own check may ask a second question after a "no".)
              assert.equal(asked.size, 2, 'both were asked');
              assert.equal(ended[0] !== last && ended.includes(last), true, 'in this order');
              await tenMinutesLater();
              const made = { url: view(TAKE), promptId: 'job-of-the-take', image: ref } as never;
              await waysOut(who, made);
              await settled();
              const ways = await waysOut(who, made);
              assert.deepEqual(ways, reply === YES ? EVERYWHERE : []);
            } finally {
              bothAsked();
              await settled();
              verdicts.setServerGateAskForTests(null);
              releases.resetAdultReleasesForTests();
            }
          });
  });
