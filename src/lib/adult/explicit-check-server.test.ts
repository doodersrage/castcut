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

  it('a picture read clean, or with the picture check off, is not asked', async () => {
    let asked = 0;
    const ask = async () => (asked++, says('yes')());
    assert.equal(await explicitCheckForStill({ bytes: bytes('a') }, { classify: clean, ask }), null);
    assert.equal(await explicitCheckForStill({ bytes: bytes('c') }, { classify: null, ask }), null);
    assert.equal(asked, 0);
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
