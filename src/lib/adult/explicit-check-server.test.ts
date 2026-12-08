/**
 * The explicit check on the server (adult content off): which pictures are asked, what is held and
 * where, the administrator's Release (tied to the content hash) and Delete, and adult-on installs
 * left as they were. Made-up bytes and a stand-in vision model — never a real picture or LLM.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { closeStudioDb } from '../sqlite/studio-db';
import {
  adultHeldIndexAllOwners,
  adultHeldIndexForUser,
  adultExplicitRecordId,
  readAdultHeldRegister,
  recordAdultHeldPush,
  resetAdultHeldRegisterCache,
} from '../sqlite/adult-held';
import {
  deleteExplicitHeld,
  explicitDecisionsForOwner,
  explicitHeldWaiting,
  explicitReleaseFor,
  normalizeExplicitHeldDoc,
  releaseExplicitHeld,
} from '../sqlite/adult-explicit';
import { adultServeVerdict } from '../gallery/adult-check';
import {
  explicitCheckForClip,
  explicitCheckForStill,
  explicitStoreSteps,
  sha256Of,
  type ExplicitCheckSteps,
  type ExplicitVisionResult,
} from './explicit-check-server';
import type { NudityRead } from './nudity-classifier';
import { withExplicitOutcome } from './explicit-check';

const bytes = (text: string) => new Uint8Array(Buffer.from(`made-up picture: ${text}`));
const flagged = async (): Promise<NudityRead> => ({ flag: 'adult', score: 0.8 });
const clean = async (): Promise<NudityRead> => ({ flag: 'clean', score: 0.01 });
const says = (answer: string, confidence = 90) => async (): Promise<ExplicitVisionResult> => ({
  available: true,
  reply: { answer: answer as 'yes', confidence },
});
const ref = '/api/comfyui/view?filename=take_00001_.png&subfolder=&type=output';

describe('the explicit check on the server', () => {
  const previous = {
    dir: process.env.PROMPT_DATA_DIR,
    adult: process.env.PROMPT_NSFW_GENERATOR_ENABLED,
  };
  let dir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-explicit-'));
    process.env.PROMPT_DATA_DIR = dir;
    delete process.env.PROMPT_NSFW_GENERATOR_ENABLED;
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    for (const [key, value] of [
      ['PROMPT_DATA_DIR', previous.dir],
      ['PROMPT_NSFW_GENERATOR_ENABLED', previous.adult],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const store = (owner: string | null = 'user-b', promptId = 'job-1') =>
    explicitStoreSteps({ owner, ref, promptId, age: 'passed' });

  it('adult content on: never asked, nothing held (unchanged)', async () => {
    process.env.PROMPT_NSFW_GENERATOR_ENABLED = 'true';
    let asked = 0;
    const outcome = await explicitCheckForStill(
      { bytes: bytes('one') },
      { classify: flagged, ask: async () => (asked++, says('yes')()), ...(await store()) }
    );
    assert.equal(outcome, null);
    assert.equal(asked, 0);
    assert.equal(explicitHeldWaiting().length, 0);
  });

  it('a picture read clean with no adult words is not asked', async () => {
    let asked = 0;
    const ask = async () => (asked++, says('yes')());
    assert.equal(await explicitCheckForStill({ bytes: bytes('a') }, { classify: clean, ask }), null);
    assert.equal(
      await explicitCheckForStill(
        { bytes: bytes('b'), prompt: 'a woman in a red dress reading by the window' },
        { classify: clean, ask }
      ),
      null
    );
    assert.equal(asked, 0);
  });

  it('read clean but made from an adult prompt: asked, and held when confirmed', async () => {
    const picture = bytes('clean read, adult prompt');
    let classified = 0;
    let asked = 0;
    const outcome = await explicitCheckForStill(
      { bytes: picture, prompt: 'a nude woman lying on a bed, topless, photorealistic' },
      {
        classify: async () => (classified++, clean()),
        ask: async () => (asked++, says('yes', 90)()),
        ...(await store()),
      }
    );
    assert.equal(asked, 1, 'the words asked the question whatever the picture check read');
    assert.equal(outcome?.verdict, 'explicit');
    const [item] = explicitHeldWaiting();
    assert.equal(item?.h, sha256Of(picture));
    assert.equal(item?.unchecked, undefined);
    assert.equal(adultHeldIndexForUser('user-b').state({ sha256: sha256Of(picture) }), 'withheld');
    assert.equal(classified, 0, 'no read needed once the words ask');
    // The graph's words count as the prompt's do (a page sends them joined).
    let graphAsked = 0;
    const fromGraph = await explicitCheckForStill(
      { bytes: bytes('graph words'), graphText: 'naked couple having sex' },
      { classify: clean, ask: async () => (graphAsked++, says('no', 90)()), ...(await store()) }
    );
    assert.equal(graphAsked, 1);
    assert.equal(fromGraph?.verdict, 'clear');
    // And a graph as sent (API JSON).
    let jsonAsked = 0;
    await explicitCheckForStill(
      {
        bytes: bytes('graph json'),
        graph: { '6': { inputs: { text: 'topless woman, nipples visible' } } },
      },
      { classify: clean, ask: async () => (jsonAsked++, says('no')()) }
    );
    assert.equal(jsonAsked, 1);
  });

  it('the picture check switched off: every picture is asked (fail closed), except under the e2e harness', async () => {
    let asked = 0;
    const ask = async () => (asked++, says('no', 90)());
    const outcome = await explicitCheckForStill(
      { bytes: bytes('no read') },
      { classify: null, ask, pictureCheckOffAsksAll: () => true }
    );
    assert.equal(outcome?.verdict, 'clear');
    assert.equal(asked, 1);
    // The default rule (explicit-check.ts pictureCheckOffAsksAll): no NEXT_PUBLIC_PLAYWRIGHT here.
    const previousHarness = process.env.NEXT_PUBLIC_PLAYWRIGHT;
    delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
    try {
      await explicitCheckForStill({ bytes: bytes('no read 2') }, { classify: null, ask });
      assert.equal(asked, 2, 'asked by default');
      process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
      assert.equal(
        await explicitCheckForStill({ bytes: bytes('harness') }, { classify: null, ask }),
        null,
        'the e2e harness keeps "off" as words only'
      );
      assert.equal(asked, 2);
    } finally {
      if (previousHarness === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
      else process.env.NEXT_PUBLIC_PLAYWRIGHT = previousHarness;
    }
  });

  it('the picture check off and the vision model unavailable: held as unchecked and listed for the administrator', async () => {
    const picture = bytes('nobody can look');
    const sha = sha256Of(picture);
    const outcome = await explicitCheckForStill(
      { bytes: picture },
      {
        classify: null,
        pictureCheckOffAsksAll: () => true,
        ask: async () => ({ available: false, why: 'the LLM is off', reply: null }),
        ...(await store()),
      }
    );
    assert.equal(outcome?.verdict, 'unchecked');
    // Held by the page / run (withExplicitOutcome): never passed unchecked.
    const decision = withExplicitOutcome({ verdict: 'pass', reason: 'adult' }, outcome);
    assert.equal(decision.verdict, 'withhold');
    assert.equal(decision.explicit, 'unchecked');
    const [item] = explicitHeldWaiting();
    assert.equal(item?.h, sha);
    assert.equal(item?.unchecked, true, 'listed, marked unchecked');
    assert.match(item?.reason ?? '', /could not run/);
    // Not withheld in the register: the Gallery's re-check can still read it.
    assert.equal(adultHeldIndexForUser('user-b').state({ sha256: sha }), null);
    // Looked at later and not explicit: off the list.
    await explicitCheckForStill(
      { bytes: picture },
      { classify: null, pictureCheckOffAsksAll: () => true, ask: says('no', 95), ...(await store()) }
    );
    assert.equal(explicitHeldWaiting().length, 0);
    // Unchecked again, then confirmed: an ordinary explicit hold (and an unchecked look never
    // downgrades it).
    const steps = { classify: null, pictureCheckOffAsksAll: () => true, ...(await store()) };
    await explicitCheckForStill(
      { bytes: picture },
      { ...steps, ask: async () => ({ available: true, reply: null }) }
    );
    assert.equal(explicitHeldWaiting()[0]?.unchecked, true);
    await explicitCheckForStill({ bytes: picture }, { ...steps, ask: says('yes', 90) });
    await explicitCheckForStill(
      { bytes: picture },
      { ...steps, ask: async () => ({ available: true, reply: null }) }
    );
    const [held] = explicitHeldWaiting();
    assert.equal(held?.unchecked, undefined);
    assert.equal(adultHeldIndexForUser('user-b').state({ sha256: sha }), 'withheld');
    // A clear look never takes a confirmed hold off.
    await explicitCheckForStill({ bytes: picture }, { ...steps, ask: says('no', 99) });
    assert.equal(explicitHeldWaiting().length, 1);
  });

  it('a picture the picture check could not read (unknown) is asked, and held when confirmed', async () => {
    let asked = 0;
    const outcome = await explicitCheckForStill(
      { bytes: bytes('unread') },
      {
        classify: async () => ({ flag: 'unknown', why: 'no model' }),
        ask: async () => (asked++, says('yes')()),
        ...(await store()),
      }
    );
    assert.equal(asked, 1);
    assert.equal(outcome?.verdict, 'explicit');
    assert.equal(explicitHeldWaiting().length, 1);
  });

  it('confirmed explicit: listed for the administrator and withheld from everyone by its content', async () => {
    const picture = bytes('explicit one');
    const outcome = await explicitCheckForStill(
      { bytes: picture },
      { classify: flagged, ask: says('yes', 92), ...(await store()) }
    );
    assert.equal(outcome?.verdict, 'explicit');
    assert.equal(outcome?.sha256, sha256Of(picture));
    const [item] = explicitHeldWaiting();
    assert.equal(item?.h, sha256Of(picture));
    assert.equal(item?.o, 'user:user-b');
    assert.equal(item?.p, 'job-1');
    assert.equal(item?.ref, ref);
    assert.equal(item?.age, 'passed');
    // Every file reader: refused to the owner and to anyone else, by name and by content.
    const marks = adultHeldIndexAllOwners().marks!({ url: ref, sha256: sha256Of(picture) });
    assert.ok(marks.length > 0);
    assert.equal(adultServeVerdict(marks, 'user:user-b'), 'refuse');
    assert.equal(adultServeVerdict(marks, 'user:someone-else'), 'refuse');
    assert.equal(adultHeldIndexForUser('user-b').state({ sha256: sha256Of(picture) }), 'withheld');
    // A page pushing "passed" for that job (a lying or older page) does not lift it.
    recordAdultHeldPush('user-b', [
      {
        id: 'entry-1',
        promptId: 'job-1',
        adultCheck: { state: 'passed', at: 1 },
        images: [{ filename: 'take_00001_.png', subfolder: '', type: 'output' }],
      } as never,
    ]);
    assert.ok(readAdultHeldRegister('user-b').entries[adultExplicitRecordId(sha256Of(picture))]);
    assert.equal(adultHeldIndexForUser('user-b').state({ url: ref }), 'withheld');
  });

  it('not confirmed: nothing held, the age check decides', async () => {
    const outcome = await explicitCheckForStill(
      { bytes: bytes('fine') },
      { classify: flagged, ask: says('no', 95), ...(await store()) }
    );
    assert.equal(outcome?.verdict, 'clear');
    assert.equal(explicitHeldWaiting().length, 0);
  });

  it('the vision model unavailable or unreadable: unchecked (held by the page until it can run)', async () => {
    const off = await explicitCheckForStill(
      { bytes: bytes('x') },
      {
        classify: flagged,
        ask: async () => ({ available: false, why: 'no vision model found', reply: null }),
        ...(await store()),
      }
    );
    assert.equal(off?.verdict, 'unchecked');
    const garbled = await explicitCheckForStill(
      { bytes: bytes('y') },
      { classify: flagged, ask: async () => ({ available: true, reply: null }), ...(await store()) }
    );
    assert.equal(garbled?.verdict, 'unchecked');
    assert.equal(explicitHeldWaiting().length, 0, 'only a confirmation is listed');
  });

  it('Release is recorded with who and when, tied to the content: the same bytes pass, changed bytes are asked again', async () => {
    const picture = bytes('released one');
    const sha = sha256Of(picture);
    await explicitCheckForStill({ bytes: picture }, { classify: flagged, ask: says('yes'), ...(await store()) });
    const released = releaseExplicitHeld(sha, 'admin-1', 5000);
    assert.deepEqual(released?.released, { by: 'admin-1', at: 5000 });
    assert.deepEqual(explicitReleaseFor(sha), { by: 'admin-1', at: 5000 });
    assert.equal(readAdultHeldRegister('user-b').entries[adultExplicitRecordId(sha)], undefined);
    assert.equal(explicitHeldWaiting().length, 0);
    // Looked at again (a re-check): not asked, passes as released.
    let asked = 0;
    const again = await explicitCheckForStill(
      { bytes: picture },
      { classify: flagged, ask: async () => (asked++, says('yes')()), ...(await store()) }
    );
    assert.equal(again?.verdict, 'released');
    assert.deepEqual(again?.released, { by: 'admin-1', at: 5000 });
    assert.equal(asked, 0);
    // Its content changed (a new file under the name): flagged and held again.
    const changed = await explicitCheckForStill(
      { bytes: bytes('released one, edited') },
      { classify: flagged, ask: says('yes'), ...(await store()) }
    );
    assert.equal(changed?.verdict, 'explicit');
    assert.equal(explicitHeldWaiting().length, 1);
    // The owner's Gallery learns of the release.
    assert.deepEqual(
      explicitDecisionsForOwner('user:user-b').map(item => [item.h, item.decision, item.by, item.age]),
      [[sha, 'released', 'admin-1', 'passed']]
    );
    assert.deepEqual(explicitDecisionsForOwner('user:someone-else'), []);
  });

  it('Delete keeps the content withheld everywhere (even after a release) and tells its owner', async () => {
    const picture = bytes('deleted one');
    const sha = sha256Of(picture);
    await explicitCheckForStill({ bytes: picture }, { classify: flagged, ask: says('yes'), ...(await store()) });
    releaseExplicitHeld(sha, 'admin-1', 10);
    deleteExplicitHeld(sha, 'admin-1', 20);
    assert.equal(explicitReleaseFor(sha), null);
    assert.equal(adultHeldIndexForUser('user-b').state({ sha256: sha }), 'withheld');
    assert.deepEqual(
      explicitDecisionsForOwner('user:user-b').map(item => item.decision),
      ['deleted']
    );
  });

  it('a clip: any frame confirmed explicit holds it; frames not flagged are not asked', async () => {
    const clip = bytes('a clip');
    const frameBytes = new Map([
      [1, Buffer.from('frame one')],
      [2, Buffer.from('frame two')],
    ]);
    const asked: number[] = [];
    const steps: ExplicitCheckSteps = {
      classify: async b => (Buffer.from(b).toString() === 'frame two' ? flagged() : clean()),
      frames: async () => [1, 2],
      frameAt: async (_b, at) => frameBytes.get(at) ?? null,
      ask: async () => (asked.push(1), says('yes', 88)()),
      ...(await explicitStoreSteps({ owner: null, ref, promptId: 'clip-job' })),
    };
    const outcome = await explicitCheckForClip({ bytes: clip }, steps);
    assert.equal(outcome?.verdict, 'explicit');
    assert.equal(asked.length, 1, 'only the flagged frame was asked');
    const [item] = explicitHeldWaiting();
    assert.equal(item?.kind, 'clip');
    assert.equal(item?.o, 'global', 'sign-in off: the shared owner');
    // No frame flagged: not asked at all.
    const none = await explicitCheckForClip(
      { bytes: bytes('calm clip') },
      { ...steps, classify: clean }
    );
    assert.equal(none, null);
    // A still (no motion): null, the caller asks about it as a still.
    assert.equal(await explicitCheckForClip({ bytes: clip }, { ...steps, frames: async () => null }), null);
  });

  it('a clip read clean but made from an adult prompt: its frames are asked, and it is held when confirmed', async () => {
    const asked: number[] = [];
    const steps: ExplicitCheckSteps = {
      classify: clean,
      frames: async () => [0, 1, 2, 3],
      frameAt: async (_b, at) => Buffer.from(`frame ${at}`),
      ask: async () => (asked.push(1), asked.length === 2 ? says('yes', 90)() : says('no', 90)()),
      ...(await explicitStoreSteps({ owner: 'user-b', ref, promptId: 'clip-words' })),
    };
    const outcome = await explicitCheckForClip(
      { bytes: bytes('clean clip, adult words'), prompt: 'she undresses, fully naked' },
      steps
    );
    assert.equal(outcome?.verdict, 'explicit');
    assert.equal(asked.length, 2, 'asked frame by frame until one is confirmed');
    assert.equal(explicitHeldWaiting()[0]?.kind, 'clip');
    // Without the words, the same clean clip is not asked.
    asked.length = 0;
    assert.equal(await explicitCheckForClip({ bytes: bytes('calm') }, steps), null);
    assert.equal(asked.length, 0);
  });

  it('a clip with the picture check off: up to three frames asked (fail closed); unasked under the e2e harness', async () => {
    const asked: number[] = [];
    const steps: ExplicitCheckSteps = {
      classify: null,
      pictureCheckOffAsksAll: () => true,
      frames: async () => [0, 1, 2, 3],
      frameAt: async (_b, at) => Buffer.from(`frame ${at}`),
      ask: async () => (asked.push(1), { available: false, why: 'the LLM is off', reply: null }),
      ...(await explicitStoreSteps({ owner: 'user-b', ref, promptId: 'clip-off' })),
    };
    const outcome = await explicitCheckForClip({ bytes: bytes('unread clip') }, steps);
    assert.equal(outcome?.verdict, 'unchecked');
    assert.equal(asked.length, 3);
    const [item] = explicitHeldWaiting();
    assert.equal(item?.kind, 'clip');
    assert.equal(item?.unchecked, true);
    assert.equal(
      await explicitCheckForClip(
        { bytes: bytes('harness clip') },
        { ...steps, pictureCheckOffAsksAll: () => false }
      ),
      null
    );
  });

  it('the stored list is read through its normaliser (junk dropped)', () => {
    const sha = 'b'.repeat(64);
    const doc = normalizeExplicitHeldDoc({
      items: {
        x: { h: sha, o: 'user:u', kind: 'film', at: 3, ref: 'https://elsewhere.example/x.png', released: { by: 5 } },
        y: { h: 'not-a-hash', o: 'user:u' },
        z: null,
      },
    });
    assert.deepEqual(Object.keys(doc.items), [sha]);
    assert.equal(doc.items[sha]!.kind, 'still');
    assert.equal(doc.items[sha]!.ref, undefined, 'only an app address is kept');
    assert.equal(doc.items[sha]!.released, undefined);
    assert.deepEqual(normalizeExplicitHeldDoc('garbage'), { v: 1, items: {} });
  });
});
