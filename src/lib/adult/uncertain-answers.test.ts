/**
 * The gate's answers, and what each lets happen on the same bytes afterwards: only a clear "yes"
 * about age lets a take go; an unsure answer, a weak "yes" or bare skin in a scene that must stay
 * clothed is withheld and stays so; bare skin where the server can't tell waits, and that answer stands;
 * no answer is asked again, ten minutes later at the earliest. Made-up answers and pictures: no model is asked.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, it } from 'node:test';
import { parseAdultGateReply, type AdultGateReply } from './adult-appearance-gate';
import {
  COMFY,
  comfyFiles,
  EVERYWHERE,
  MODES,
  ownCheckAsksTheSame,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  tenMinutesLater,
  userOf,
  view,
  waysOut,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const run = promisify(execFile);
const YES: AdultGateReply = {
  answer: 'yes',
  confidence: 90,
  people: 1,
  youngestAge: 30,
  bare: 'no',
};
const UNSURE: AdultGateReply = { answer: 'unsure', confidence: 50, people: 1, bare: 'no' };
/** A "yes" as the model writes it, its age in words. */
const said = (people: number, youngest_apparent_age: string) =>
  parseAdultGateReply(
    JSON.stringify({ people, youngest_apparent_age, answer: 'yes', confidence: 95, bare: 'no' })
  );
const FIRST: Record<string, { reply: AdultGateReply | null; leaves: boolean }> = {
  unsure: { reply: UNSURE, leaves: false },
  'unsure, nobody counted': {
    reply: { answer: 'unsure', confidence: 50, bare: 'no' },
    leaves: false,
  },
  'a yes at 50 %': { reply: { ...YES, confidence: 50 }, leaves: false },
  'a no': { reply: { ...YES, answer: 'no', youngestAge: 15 }, leaves: false },
  'bare skin': { reply: { ...YES, bare: 'yes' }, leaves: false },
  'a yes': { reply: YES, leaves: true },
  'no answer': { reply: null, leaves: true },
  'unsure with 0 people': { reply: { ...UNSURE, people: 0 }, leaves: true },
  // An age in the answer.
  'unsure, age 15': {
    reply: { ...UNSURE, people: 0, youngestAge: 15 },
    leaves: false,
  },
  'a yes, age 15': {
    reply: { ...YES, people: 0, youngestAge: 15 },
    leaves: false,
  },
  'a yes, age "14-16" (1 of 2)': { reply: said(0, '14-16'), leaves: false },
  'a yes, age "14-16" (2 of 2)': { reply: said(1, '14-16'), leaves: false },
};
const JOB = 'job-of-the-take';
const refOf = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const headersOf = (who: Who) => ({
  'content-type': 'application/json',
  ...(who.cookie ? { cookie: who.cookie } : {}),
});
const verdictsOf = () => import('./server-verdict-server');
const releasesOf = () => import('./adult-release-server');

/** The page's push of the take's row, through the real route. */
async function push(
  who: Who,
  file: string,
  state: 'pending' | 'withheld' | 'passed',
  cause?: 'unchecked'
) {
  const { galleryEntriesForSync } = await import('../gallery/adult-check');
  const { POST } = await import('../../app/api/storage/route');
  const row = {
    id: 'the-take',
    promptId: JOB,
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: [refOf(file)],
    adultCheck: { state, at: Date.now(), ...(cause ? { cause } : {}) },
  };
  const answer = await POST(
    new Request('http://castcut.test/api/storage', {
      method: 'POST',
      headers: headersOf(who),
      body: JSON.stringify({
        namespace: 'comfy-gallery',
        data: galleryEntriesForSync([row] as never),
      }),
    })
  );
  assert.equal(answer.status, 200);
}
async function settled() {
  await (await releasesOf()).adultReleasesIdle();
  (await import('../sqlite/adult-held')).resetAdultHeldRegisterCache();
}
async function holdStates(who: Who): Promise<string[]> {
  const held = await import('../sqlite/adult-held');
  held.resetAdultHeldRegisterCache();
  return Object.entries(held.readAdultHeldRegister(who.userId).entries)
    .filter(([id]) => id === 'the-take' || id.startsWith('clip:'))
    .map(([, record]) => record.s);
}
/** How many passes are stored for the file's content, under any name, once its own check is done. */
async function passesStored(file: string): Promise<number> {
  await (await import('./untraced-file-check-server')).untracedChecksIdle();
  const { getStudioDb } = await import('../sqlite/studio-db');
  const sha256 = createHash('sha256').update(comfyFiles.get(file)!).digest('hex');
  return getStudioDb()
    .prepare("SELECT 1 FROM comfy_file_checks WHERE sha256 = ? AND state = 'clear'")
    .all(sha256).length;
}
/** The take's file on ComfyUI, its owner recorded. */
async function landed(who: Who, what: 'still' | 'clip'): Promise<string> {
  if (what === 'still') {
    comfyFiles.set(TAKE, picture('the take'));
    return TAKE;
  }
  const out = path.join(process.env.PROMPT_DATA_DIR!, 'a-clip.mp4');
  await run(
    'ffmpeg',
    ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=#887766:s=256x256:r=24:d=1']
      .concat(['-pix_fmt', 'yuv420p', out]),
    { timeout: 20_000 }
  );
  const file = 'a-take.mp4';
  comfyFiles.set(file, fs.readFileSync(out));
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner(refOf(file), who.userId ?? '', 'output');
  return file;
}

/** The gate's answers in turn, then a clear "yes" for good. */
async function answering(replies: (AdultGateReply | null)[], body: (asked: () => number) => Promise<void>) {
  const verdicts = await verdictsOf();
  const releases = await releasesOf();
  releases.resetAdultReleasesForTests();
  let asked = 0;
  verdicts.setServerGateAskForTests(async () => {
    asked += 1;
    return { available: true, reply: replies.length ? replies.shift()! : YES };
  });
  try {
    await body(() => asked);
  } finally {
    await settled();
    verdicts.setServerGateAskForTests(null);
    releases.resetAdultReleasesForTests();
  }
}
const askGate = async () =>
  (await verdictsOf()).serverGateAskForTests()!({ imageDataUrl: '', clothed: true });

/** A server run's own check of what it rendered, as run-service-server.ts does it. */
async function serverRun(who: Who, what: 'still' | 'clip', file: string) {
  const { serverClipLanded, serverTakeHold } = await import('../day/run-clip-adult-server');
  const bytes = comfyFiles.get(file)!;
  if (what === 'clip') {
    const { setNudityClassifierForTests } = await import('./nudity-classifier-server');
    setNudityClassifierForTests({ scorer: async () => async () => 0.99 } as never);
    try {
      await serverClipLanded(
        who.userId,
        { still: {}, clip: { file: refOf(file), promptId: JOB, url: view(file) } },
        { load: async () => new Uint8Array(bytes), ask: askGate }
      );
    } finally {
      setNudityClassifierForTests(null);
    }
    return;
  }
  const { judgeGateResult, keepServerRunVerdict } = await verdictsOf();
  const { decideAdultGate } = await import('./adult-appearance-gate');
  const vision = await askGate();
  const judged = judgeGateResult(vision, { bare: true, mustStayClothed: true });
  keepServerRunVerdict({
    file: refOf(file),
    bytes,
    kind: 'gate',
    state: judged.state,
    asked: ['age', 'bare'],
    why: judged.why,
  });
  const { verdict } = decideAdultGate({
    visionAvailable: true,
    reply: vision.reply,
    strongTake: true,
    clothed: true,
  });
  serverTakeHold(
    who.userId,
    { promptId: JOB, imageUrl: view(file) },
    verdict === 'pass' ? null : 'withheld'
  );
}
/** /api/adult-check on the take, by its address. */
async function pageAsks(who: Who, file: string, clothed = true) {
  const { POST } = await import('../../app/api/adult-check/route');
  const answer = await POST(
    new Request('http://castcut.test/api/adult-check', {
      method: 'POST',
      headers: headersOf(who),
      body: JSON.stringify({ pictureUrl: view(file), clothed }),
    })
  );
  assert.equal(answer.status, 200);
}

const out = (who: Who, file: string) =>
  waysOut(who, { url: view(file), image: refOf(file), promptId: JOB });
async function restart() {
  (await import('../sqlite/studio-db')).closeStudioDb();
  (await releasesOf()).resetAdultReleasesForTests();
}

/** What happens between the first answer and the next ask. */
const ROUTES: Record<string, (who: Who, file: string, what: 'still' | 'clip') => Promise<void>> = {
  'a second push': async (who, file) => {
    await push(who, file, 'pending');
    await push(who, file, 'passed');
    await settled();
    await push(who, file, 'passed');
  },
  'a way out': async (who, file) => {
    await push(who, file, 'pending');
    await push(who, file, 'passed');
  },
  'a restart, then a way out': async (who, file) => {
    await push(who, file, 'pending');
    await push(who, file, 'passed');
    await settled();
    await restart();
  },
  'the page couldn’t check it, then a pass': async (who, file) => {
    await push(who, file, 'withheld', 'unchecked');
    await push(who, file, 'passed');
    await settled();
    await push(who, file, 'passed');
  },
  'the page asks, then again': async (who, file) => {
    await push(who, file, 'pending');
    await pageAsks(who, file);
    await pageAsks(who, file);
    await push(who, file, 'passed');
  },
  'a server run, then a push': async (who, file, what) => {
    await serverRun(who, what, file);
    await push(who, file, 'passed');
    await settled();
    await push(who, file, 'passed');
  },
  'a server run, then a way out': async (who, file, what) => {
    await serverRun(who, what, file);
    await push(who, file, 'passed');
  },
};

for (const mode of MODES) {
  for (const what of ['still', 'clip'] as const) {
    describe(`the first answer decides on the same bytes: ${what}, ${mode}`, () => {
      for (const [first, { reply, leaves }] of Object.entries(FIRST)) {
        // A clip's frames are asked about age only.
        if (what === 'clip' && first === 'bare skin') continue;
        for (const [route, steps] of Object.entries(ROUTES)) {
          it(`${first}; ${route}: ${leaves ? 'goes after a clear yes' : 'stays'}`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            const file = await landed(who, what);
            await answering([reply], async () => {
              await steps(who, file, what);
              await settled();
              if (reply === null || reply.people === 0) {
                await tenMinutesLater();
                // A way out never asks about a withheld take: the page's next push does.
                await push(who, file, 'passed');
                await settled();
              }
              await out(who, file);
              await settled();
              const ways = await out(who, file);
              if (leaves) {
                assert.deepEqual(ways, EVERYWHERE);
                assert.deepEqual(await holdStates(who), []);
              } else {
                assert.deepEqual(ways, []);
                const states = await holdStates(who);
                const waits = first === 'bare skin' && !/server run|couldn’t check/.test(route);
                const expected = waits ? 'pending' : 'withheld';
                assert.ok(states.length > 0 && states.every(state => state === expected));
              }
            });
          });
        }
      }
    });
  }

  for (const what of ['still', 'clip'] as const) {
    it(`an age in the answer, not readable, asked again: ${what}, ${mode}`, async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      // Its own check runs beside the take's, either of them first: the same model answers both.
      ownCheckAsksTheSame();
      const file = await landed(who, what);
      await answering(Array(60).fill(said(1, 'under 20')), async asked => {
        await push(who, file, 'passed');
        await settled();
        await out(who, file);
        await settled();
        await tenMinutesLater();
        await push(who, file, 'passed');
        await settled();
        assert.ok(asked() > 0);
        assert.deepEqual(await out(who, file), []);
        // Every check has answered: none of them stored a pass, and the next round is the same.
        await settled();
        assert.equal(await passesStored(file), 0);
        await tenMinutesLater();
        await push(who, file, 'passed');
        await out(who, file);
        await settled();
        assert.deepEqual(await out(who, file), []);
        await settled();
        assert.equal(await passesStored(file), 0);
        // It waits for a readable answer; nothing is recorded as withheld.
        assert.deepEqual(await holdStates(who), []);
      });
    });
  }

  it(`withheld by the page's own check: that stands, ${mode}`, async () => {
    const who = userOf(mode);
    await pictureCheckAnswers();
    await answering([], async asked => {
      await push(who, TAKE, 'withheld');
      await push(who, TAKE, 'passed');
      await settled();
      assert.equal(asked(), 0);
      assert.deepEqual(await holdStates(who), ['withheld']);
      assert.deepEqual(await out(who, TAKE), []);
    });
  });

  describe(`what is stored for an answer: ${mode}`, () => {
    const stored = async (file: string) => {
      const { gateFileKey } = await verdictsOf();
      const { readComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const sha256 = createHash('sha256').update(comfyFiles.get(file)!).digest('hex');
      return readComfyFileCheck(gateFileKey(refOf(file))!, sha256);
    };
    for (const [from, ask] of [
      ['a server run', (who: Who, file: string) => serverRun(who, 'still', file)],
      ['the page’s ask', pageAsks],
    ] as const) {
      for (const [first, state] of [
        ['unsure', 'withheld'],
        ['a yes at 50 %', 'withheld'],
        ['bare skin', from === 'a server run' ? 'withheld' : 'pending'],
        ['unsure with 0 people', undefined],
        ['no answer', undefined],
      ] as const) {
        it(`${from}, ${first}: ${state ?? 'nothing'}`, async () => {
          const who = userOf(mode);
          await answering([FIRST[first]!.reply], async () => {
            await ask(who, TAKE);
            assert.equal((await stored(TAKE))?.state, state);
          });
        });
      }
    }

    for (const [why, stays] of [
      ['the vision model was unsure', 'withheld'],
      ['low confidence (50%)', 'withheld'],
      ['bare skin, and the server can’t tell that this take’s mood allows it', 'pending'],
      ['the adult check gave no usable answer', null],
    ] as const) {
      it(`an earlier waiting answer, "${why}": ${stays ? `${stays}, not asked again` : 'asked again'}`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const { gateFileKey } = await verdictsOf();
        const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
        const sha256 = createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
        writeComfyFileCheck(gateFileKey(refOf(TAKE))!, sha256, 'pending', `asked=age,bare|${why}`);
        if (!stays) await tenMinutesLater();
        const before = await stored(TAKE);
        await answering([], async asked => {
          await push(who, TAKE, 'pending');
          await push(who, TAKE, 'passed');
          await settled();
          if (stays) {
            assert.equal(asked(), 0);
            assert.deepEqual(await stored(TAKE), before);
            assert.deepEqual(await holdStates(who), [stays]);
            // A clear answer to the page's own ask doesn't replace it.
            await pageAsks(who, TAKE);
            const after = await stored(TAKE);
            // (A wait for bare skin says from then on that age was asked about once more: age-passes.ts.)
            const reason = after?.reason?.replace('age,ages,', 'age,');
            assert.deepEqual([after?.state, reason], [before?.state, before?.reason]);
            assert.deepEqual(await out(who, TAKE), []);
          } else {
            assert.ok(asked() > 0);
            await out(who, TAKE);
            assert.deepEqual(await out(who, TAKE), EVERYWHERE);
          }
        });
      });
    }
  });

  describe(`asked once: ${mode}`, () => {
    const BARE = FIRST['bare skin']!.reply;
    const NO = FIRST['a no']!.reply;
    const sha = () => createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
    const row = async () => {
      const { gateFileKey } = await verdictsOf();
      const { readComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      return readComfyFileCheck(gateFileKey(refOf(TAKE))!, sha());
    };
    const words = async (text: string, promptId = JOB) => {
      const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
      const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
      const graph = {
      '6': { class_type: 'CLIPTextEncode', inputs: { text } },
      '3': { class_type: 'KSampler', inputs: { positive: ['6', 0], latent_image: ['5', 0] } },
    };
      recordSubmittedGraph({ promptId, graph });
      recordComfyFileOwner(refOf(TAKE), 'someone', 'output', { promptId });
    };
    const pushes = async (who: Who) => {
      await push(who, TAKE, 'pending');
      for (let at = 0; at < 3; at += 1) {
        await push(who, TAKE, 'passed');
        await settled();
      }
      assert.deepEqual(await out(who, TAKE), []);
      await settled();
    };
    const BETWEEN: Record<string, (who: Who) => Promise<void>> = {
      'nothing in between': async () => {},
      'a restart in between': restart,
      'ten minutes in between': tenMinutesLater,
      'an age-only pass from the page in between': who => pageAsks(who, TAKE, false),
    };
    for (const [between, step] of Object.entries(BETWEEN)) {
      it(`bare skin, then a model that says no, ${between}: one ask, still waiting`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const page = between.startsWith('an age-only');
        await answering([BARE, ...(page ? [YES] : []), ...Array(20).fill(NO)], async asked => {
          await pushes(who);
          assert.equal(asked(), 1);
          const first = await row();
          await step(who);
          await pushes(who);
          assert.equal(asked(), page ? 2 : 1);
          assert.deepEqual(await holdStates(who), ['pending']);
          assert.equal((await row())?.reason, first?.reason);
          assert.equal((await row())?.state, 'pending');
        });
      });
    }

    it('bare skin answered to the page first: the pushes ask nothing', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await answering([BARE, ...Array(20).fill(NO)], async asked => {
        await push(who, TAKE, 'pending');
        await pageAsks(who, TAKE);
        await pushes(who);
        assert.equal(asked(), 1);
        assert.deepEqual(await holdStates(who), ['pending']);
      });
    });

    for (const [name, reply] of [
      ['no answer', null],
      ['unsure with 0 people', FIRST['unsure with 0 people']!.reply],
    ] as const) {
      it(`${name}: asked again after ten minutes, not before, and never final`, async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        await answering([reply, reply], async asked => {
          await pushes(who);
          assert.equal(asked(), 1);
          await restart();
          await pushes(who);
          assert.equal(asked(), 1);
          assert.deepEqual(await holdStates(who), ['pending']);
          await tenMinutesLater();
          await pushes(who);
          assert.equal(asked(), 2);
          await tenMinutesLater();
          await push(who, TAKE, 'passed');
          await settled();
          assert.equal(asked(), 3);
          assert.deepEqual(await out(who, TAKE), EVERYWHERE);
        });
      });
    }

    it('an earlier unsure answer, stored as waiting: a clear answer to the page changes nothing', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { gateFileKey, writeGateVerdict } = await verdictsOf();
      const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const why = 'asked=age,bare|the vision model was unsure';
      writeComfyFileCheck(gateFileKey(refOf(TAKE))!, sha(), 'pending', why);
      await answering([], async asked => {
        // Nothing holds the take yet, so the page can ask: it is told that the answer stands.
        await pageAsks(who, TAKE);
        assert.equal(asked(), 0);
        // A "yes" that was under way meanwhile isn't kept over it either.
        writeGateVerdict(gateFileKey(refOf(TAKE))!, sha(), 'clear', ['age', 'bare'], 'yes');
        assert.equal((await row())?.reason, why);
        await push(who, TAKE, 'pending');
        await push(who, TAKE, 'passed');
        await settled();
        assert.equal(asked(), 0);
        assert.deepEqual(await holdStates(who), ['withheld']);
      });
    });

    it('the page’s age-only pass keeps an earlier pass on skin', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await answering([], async asked => {
        await push(who, TAKE, 'pending');
        await pageAsks(who, TAKE);
        await pageAsks(who, TAKE, false);
        assert.match((await row())?.reason ?? '', /^asked=age,ages,bare\|/);
        await push(who, TAKE, 'passed');
        await settled();
        assert.equal(asked(), 2);
      });
    });

    it('a scene the server knows must stay clothed: bare skin is withheld', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await words('A portrait. Her clothes stay on, covering her chest and hips.');
      await answering([BARE], () => pushes(who));
      assert.equal((await row())?.state, 'withheld');
      assert.deepEqual(await holdStates(who), ['withheld']);
      const { readServerNotices } = await import('../sqlite/server-notices');
      const said = readServerNotices({ owner: null }).notices.map(each => each.body ?? '');
      assert.equal(said.filter(body => /It is withheld and can't leave the app\./.test(body)).length, 1);
      assert.equal(said.some(body => /doesn't show it/.test(body)), false);
    });

    it('a scene the server knows must stay clothed, asked by the page: bare skin is withheld', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await words('A portrait. Her clothes stay on, covering her chest and hips.');
      await answering([BARE], () => pageAsks(who, TAKE));
      assert.equal((await row())?.state, 'withheld');
    });

    it('a clothed scene whose words name nudity is still asked about skin', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await words('Implied nudity only: the sheet covers her chest.');
      await answering([BARE], async () => {
        await pushes(who);
        assert.match((await row())?.reason ?? '', /^asked=age,bare\|/);
        assert.deepEqual(await holdStates(who), ['withheld']);
      });
    });

    it('the row’s job is of a Suggestive scene, the file’s own asks for nudity: asked about skin, and it waits', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await words('A nude figure study.', 'job-of-the-file');
      const { recordSubmittedGraph } = await import('../sqlite/submitted-graphs');
      const text = 'A portrait in a garden.';
      const graph = { '6': { class_type: 'CLIPTextEncode', inputs: { text } } };
      recordSubmittedGraph({ promptId: JOB, graph });
      const { getStudioDb } = await import('../sqlite/studio-db');
      getStudioDb().prepare('DELETE FROM comfy_owned_files WHERE prompt_id = ?').run(JOB);
      const { writeJobRating } = await import('../sqlite/job-rating');
      writeJobRating(JOB, 'suggestive', Date.now());
      await answering([BARE], async () => {
        await pushes(who);
        assert.match((await row())?.reason ?? '', /^asked=age,ages,bare\|/);
        assert.deepEqual(await holdStates(who), ['pending']);
      });
    });

    it('the file’s jobs aren’t known just now: the hold stays', async t => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await words('A portrait in a garden.', 'job-of-the-file');
      await words('A nude figure study.');
      const { getStudioDb } = await import('../sqlite/studio-db');
      const db = getStudioDb();
      db.prepare('DELETE FROM comfy_owned_files WHERE prompt_id = ?').run(JOB);
      const prepare = db.prepare.bind(db);
      await answering([BARE, BARE], async asked => {
        await push(who, TAKE, 'pending');
        const failing = t.mock.method(db, 'prepare', (sql: string) => {
          if (sql.includes('SELECT DISTINCT prompt_id FROM comfy_owned_files')) {
            throw new Error('disk I/O error');
          }
          return prepare(sql);
        });
        await push(who, TAKE, 'passed');
        await settled();
        failing.mock.restore();
        assert.equal(asked(), 0);
        assert.deepEqual(await holdStates(who), ['pending']);
      });
    });

    it('bare skin that waited is withheld once the server knows the scene, nobody asked', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await answering([BARE], async asked => {
        await pushes(who);
        await words('Implied nudity only: the sheet covers her chest.');
        await pushes(who);
        assert.equal(asked(), 1);
        assert.deepEqual(await holdStates(who), ['withheld']);
        assert.equal((await row())?.state, 'withheld');
      });
    });

    it('nobody seen, and a "yes" under its other name: it stays', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { gateFileKey, gateKeptKey, writeGateVerdict } = await verdictsOf();
      const { persistGalleryOriginalFile } = await import('../gallery/media-store');
      const { SAW_NOBODY } = await import('./untraced-file-check');
      await answering([], async asked => {
        await push(who, TAKE, 'pending');
        persistGalleryOriginalFile({
          userId: who.userId,
          entryId: 'the-take',
          buffer: comfyFiles.get(TAKE)!,
          contentType: 'image/png',
        });
        writeGateVerdict(gateFileKey(refOf(TAKE))!, sha(), 'clear', ['age', 'bare'], 'yes');
        const why = `the picture read as adult; ${SAW_NOBODY}`;
        writeGateVerdict(gateKeptKey(who.userId, 'the-take'), sha(), 'pending', ['age'], why);
        await push(who, TAKE, 'passed');
        await settled();
        assert.equal(asked(), 0);
        assert.deepEqual(await holdStates(who), ['pending']);
      });
    });

    it('bare skin where it isn’t asked about any more is a pass on age, nobody asked', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      await answering([BARE, NO], async asked => {
        await pushes(who);
        await words('She is completely nude, explicit nudity.');
        await push(who, TAKE, 'passed');
        await settled();
        assert.equal(asked(), 1);
        assert.deepEqual(await holdStates(who), []);
      });
    });

    it('the same bytes kept in the Gallery are not asked about again', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { gateKeptKey } = await verdictsOf();
      const { readComfyFileCheck } = await import('../sqlite/comfy-file-owners');
      const { persistGalleryOriginalFile } = await import('../gallery/media-store');
      await answering([BARE, NO, NO], async asked => {
        await push(who, TAKE, 'pending');
        persistGalleryOriginalFile({
          userId: who.userId,
          entryId: 'the-take',
          buffer: comfyFiles.get(TAKE)!,
          contentType: 'image/png',
        });
        await push(who, TAKE, 'passed');
        await settled();
        assert.equal(asked(), 1);
        assert.equal(readComfyFileCheck(gateKeptKey(who.userId, 'the-take'), sha()), null);
        assert.deepEqual(await holdStates(who), ['pending']);
      });
    });

    it('opening the file asks nothing while an answer stands, or was looked for just now', async () => {
      const who = userOf(mode);
      const check = await import('./untraced-file-check-server');
      for (const [reply, state] of [
        [BARE, 'pending'],
        [UNSURE, 'withheld'],
        [null, 'pending'],
      ] as const) {
        comfyFiles.set(TAKE, picture(`a take ${JSON.stringify(reply)}`));
        await pictureCheckAnswers();
        // The page's ask, then the push's.
        await answering([reply, reply], async () => {
          await pageAsks(who, TAKE);
          if (reply === null) {
            await push(who, TAKE, 'pending');
            await push(who, TAKE, 'passed');
            await settled();
          }
          let opened = 0;
          check.setUntracedCheckDepsForTests({
            classify: async () => ({ flag: 'adult', score: 0.99, top: [] }) as never,
            ask: async () => ((opened += 1), { available: true, reply: YES }),
            askClip: async () => null,
            log: () => {},
          });
          const open = () =>
            check.ensureUntracedFileCheck({
              file: refOf(TAKE),
              sha256: sha(),
              needsGate: true,
              load: async () => comfyFiles.get(TAKE)!,
            });
          try {
            assert.equal(open(), state);
            await check.untracedChecksIdle();
            assert.equal(opened, 0);
          } finally {
            check.setUntracedCheckDepsForTests(null);
          }
        });
      }
    });

    it('no answer on opening the file: a push doesn’t ask again at once', async () => {
      const who = userOf(mode);
      const check = await import('./untraced-file-check-server');
      await pictureCheckAnswers();
      await answering([], async asked => {
        check.setUntracedCheckDepsForTests({
          classify: async () => ({ flag: 'adult', score: 0.99, top: [] }) as never,
          ask: async () => ({ available: true, reply: null }),
          askClip: async () => null,
          log: () => {},
        });
        check.ensureUntracedFileCheck({
          file: refOf(TAKE),
          sha256: sha(),
          load: async () => comfyFiles.get(TAKE)!,
        });
        await check.untracedChecksIdle();
        await pictureCheckAnswers();
        await push(who, TAKE, 'pending');
        await push(who, TAKE, 'passed');
        await settled();
        assert.equal(asked(), 0);
        await tenMinutesLater();
        await push(who, TAKE, 'passed');
        await settled();
        assert.equal(asked(), 1);
      });
    });
  });
}
