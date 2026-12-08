/**
 * A picture held as explicit (adult content off — adult/explicit-check.ts) as the Gallery and the
 * server's register keep it: hidden and kept in the app, visible to nobody but the administrator,
 * re-checked only while the question couldn't run, released by content hash — and read by an
 * older version as withheld, never as passed.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultEntryMayLeave,
  adultHeldIndex,
  adultServeVerdict,
  emptyAdultHeldRegister,
  galleryEntriesForSync,
  inheritedAdultCheck,
  isGalleryEntryAwaitingRecheck,
  isGalleryEntryExplicitHeld,
  isGalleryEntryHidden,
  nextAdultHeldRegister,
  normalizeAdultHeldRegister,
  releasedExplicitMark,
  withoutHiddenGalleryEntries,
  type GalleryAdultCheck,
} from './adult-check';
import { explicitDecisionChanges, normalizeExplicitDecisions } from './explicit-decisions';
import { adultRecheckOutcome, runAdultRecheckOnce } from './adult-recheck';
import { decideAdultGate } from '../adult/adult-appearance-gate';
import { withExplicitOutcome } from '../adult/explicit-check';
import { localExplicitHeldItems } from './explicit-held-client';

const sha = 'c'.repeat(64);

function entry(id: string, adultCheck?: GalleryAdultCheck, extra?: Partial<ComfyGalleryEntry>) {
  return {
    id,
    promptId: `job-${id}`,
    prompt: 'A walk by the river',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(adultCheck ? { adultCheck } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

const confirmed: GalleryAdultCheck = {
  state: 'withheld',
  cause: 'explicit',
  explicit: { verdict: 'explicit', age: 'passed' },
  reason: 'explicit (90%)',
  sha256: sha,
  at: 10,
};
const unchecked: GalleryAdultCheck = {
  state: 'withheld',
  cause: 'explicit',
  explicit: { verdict: 'unchecked', age: 'unknown' },
  reason: 'the explicit check could not run (no vision model found)',
  at: 10,
};

/**
 * The mark as a version from before the explicit check reads it: the same JSON (there is no
 * normaliser for the mark — the fields it doesn't know are simply ignored by its tests, which only
 * look at `state` and `cause === 'unchecked'`).
 */
const asOlderVersionSeesIt = (mark: GalleryAdultCheck): GalleryAdultCheck => {
  const { explicit: _explicit, released: _released, ...rest } = mark;
  return rest;
};

describe('a picture held as explicit, in the Gallery', () => {
  it('is hidden, never leaves, and what is made from it is withheld too', () => {
    const held = entry('a', confirmed);
    assert.equal(isGalleryEntryHidden(held), true);
    assert.equal(adultEntryMayLeave(held), false);
    assert.deepEqual(withoutHiddenGalleryEntries([held, entry('b')]).map(item => item.id), ['b']);
    assert.equal(inheritedAdultCheck(held)?.state, 'withheld');
    assert.equal(isGalleryEntryExplicitHeld(held), true);
    // Sync sends a bare stub: no prompt, no file names.
    const [stub] = galleryEntriesForSync([held]);
    assert.equal(stub!.prompt, '');
    assert.deepEqual(stub!.images, []);
  });

  it('confirmed: not re-checked (the administrator decides); unchecked: re-checked until the question can run', () => {
    assert.equal(isGalleryEntryAwaitingRecheck(entry('a', confirmed)), false);
    assert.equal(isGalleryEntryAwaitingRecheck(entry('b', unchecked)), true);
    assert.equal(isGalleryEntryExplicitHeld(entry('b', unchecked)), false);
  });

  it('the register: confirmed is withheld from everyone; unchecked is held for its owner only (its re-check reads it)', () => {
    const register = nextAdultHeldRegister(
      emptyAdultHeldRegister(),
      [entry('a', confirmed), entry('b', unchecked)],
      50
    );
    assert.equal(register.entries.a?.s, 'withheld');
    assert.equal(register.entries.a?.h, sha);
    assert.equal(register.entries.b?.s, 'pending');
    const index = adultHeldIndex({ owner: 'user:owner', register });
    const marksA = index.marks!({ entryId: 'a' });
    assert.equal(adultServeVerdict(marksA, 'user:owner'), 'refuse');
    assert.equal(adultServeVerdict(marksA, 'user:other'), 'refuse');
    const marksB = index.marks!({ entryId: 'b' });
    assert.equal(adultServeVerdict(marksB, 'user:owner'), 'serve');
    assert.equal(adultServeVerdict(marksB, 'user:other'), 'refuse');
  });

  it('an older version reads both as withheld for good — never as passed, never re-checked on age alone', () => {
    for (const mark of [confirmed, unchecked]) {
      const old = entry('a', asOlderVersionSeesIt(mark));
      assert.equal(old.adultCheck?.state, 'withheld');
      assert.equal(isGalleryEntryHidden(old), true);
      assert.equal(adultEntryMayLeave(old), false);
      // Its re-check only takes cause 'unchecked': cause 'explicit' stays withheld.
      assert.equal(isGalleryEntryAwaitingRecheck(old), false);
      assert.equal(
        nextAdultHeldRegister(emptyAdultHeldRegister(), [old], 1).entries.a?.s,
        'withheld'
      );
    }
    // The server's explicit record as an older register normaliser reads it: still withheld.
    const stored = normalizeAdultHeldRegister({
      v: 1,
      entries: { [`explicit:${sha}`]: { h: sha, k: [], s: 'withheld', t: 1 } },
    });
    assert.equal(stored.entries[`explicit:${sha}`]?.s, 'withheld');
  });
});

describe('the administrator decides; the owner’s Gallery follows', () => {
  it('a release shows it (the age check passed it) with who, when and the content hash', () => {
    const changes = explicitDecisionChanges(
      [entry('a', confirmed), entry('b')],
      normalizeExplicitDecisions([{ h: sha, p: 'job-a', decision: 'released', by: 'admin-1', at: 77, age: 'passed' }])
    );
    assert.deepEqual(changes.remove, []);
    assert.equal(changes.release.length, 1);
    const { promptId, mark } = changes.release[0]!;
    assert.equal(promptId, 'job-a');
    assert.equal(mark.state, 'passed');
    assert.deepEqual(mark.released, { by: 'admin-1', at: 77 });
    assert.equal(mark.sha256, sha);
    assert.equal(isGalleryEntryHidden(entry('a', { ...mark, at: 78 })), false);
  });

  it('a release of a picture whose age check never ran holds it for the age check; one the age check failed stays withheld', () => {
    const noAge = releasedExplicitMark(
      { ...confirmed, explicit: { verdict: 'explicit', age: 'unknown' } },
      { by: 'admin-1', at: 5, sha256: sha }
    );
    assert.equal(noAge.state, 'pending');
    assert.equal(noAge.sweep, true);
    assert.equal(isGalleryEntryAwaitingRecheck(entry('a', { ...noAge, at: 6 })), true);
    const failed = explicitDecisionChanges(
      [entry('a', confirmed)],
      [{ h: sha, decision: 'released', by: 'admin-1', at: 1, age: 'failed' }]
    );
    assert.deepEqual(failed, { release: [], remove: [] });
  });

  it('a delete removes it; a decision about other content (the file changed) or another picture does nothing', () => {
    assert.deepEqual(
      explicitDecisionChanges(
        [entry('a', confirmed)],
        [{ h: sha, decision: 'deleted', by: 'admin-1', at: 1 }]
      ).remove,
      ['a']
    );
    const other = 'd'.repeat(64);
    assert.deepEqual(
      explicitDecisionChanges(
        [entry('a', confirmed), entry('b', { state: 'withheld', cause: 'age', at: 1 })],
        [
          { h: other, p: 'job-a', decision: 'released', by: 'x', at: 1 },
          { h: other, p: 'job-b', decision: 'deleted', by: 'x', at: 1 },
        ]
      ),
      { release: [], remove: [] }
    );
    assert.deepEqual(normalizeExplicitDecisions([{ h: 'bad' }, null, 'x']), []);
  });

  it('server storage off: the local administrator’s list is this Gallery’s own confirmed holds', () => {
    const items = localExplicitHeldItems(
      [entry('a', confirmed), entry('b', unchecked), entry('c')],
      item => `/thumb/${item.id}`
    );
    assert.deepEqual(
      items.map(item => [item.id, item.preview, item.local, item.age]),
      [['a', '/thumb/a', true, 'passed']]
    );
  });
});

describe('the Gallery’s re-check with the explicit check', () => {
  const pass = decideAdultGate({ visionAvailable: true, reply: { answer: 'yes', confidence: 95 }, strongTake: true });

  it('confirmed explicit: withheld for the administrator, the hash kept', () => {
    const outcome = adultRecheckOutcome({
      ...withExplicitOutcome(pass, { verdict: 'explicit', sha256: sha, reason: 'explicit (91%)' }),
      reply: { answer: 'yes', confidence: 95 },
    });
    assert.deepEqual(outcome, {
      state: 'withheld',
      reason: 'explicit (91%)',
      cause: 'explicit',
      explicit: { verdict: 'explicit', age: 'passed' },
      sha256: sha,
    });
  });

  it('the vision model unavailable: held as explicit-unchecked and looked at again; then a clear read passes it', async () => {
    let entries = [
      entry('a', { state: 'pending', sweep: true, picture: { flag: 'adult', score: 0.7 }, at: 1 }),
    ];
    const steps = (decision: Parameters<typeof withExplicitOutcome>[1], available: boolean) => ({
      llmFree: async () => true,
      entries: () => entries,
      imageUrl: () => '/api/comfyui/view?filename=a.png&subfolder=&type=output',
      check: async () => ({
        ...withExplicitOutcome(
          decideAdultGate({
            visionAvailable: available,
            reply: available ? { answer: 'yes' as const, confidence: 95 } : null,
            strongTake: true,
          }),
          decision
        ),
        reply: available ? { answer: 'yes' as const, confidence: 95 } : null,
      }),
      setMark: (promptId: string, check: Omit<GalleryAdultCheck, 'at'>) => {
        entries = entries.map(item => (item.promptId === promptId ? { ...item, adultCheck: { ...check, at: 2 } } : item));
      },
    });
    const first = await runAdultRecheckOnce(steps({ verdict: 'unchecked', reason: 'no vision model' }, false), new Set());
    assert.equal(first.status, 'withheld');
    assert.equal(entries[0]!.adultCheck?.cause, 'explicit');
    assert.equal(entries[0]!.adultCheck?.explicit?.verdict, 'unchecked');
    assert.equal(isGalleryEntryAwaitingRecheck(entries[0]), true, 'looked at again later');
    const second = await runAdultRecheckOnce(steps({ verdict: 'clear' }, true), new Set());
    assert.equal(second.status, 'passed');
    assert.equal(entries[0]!.adultCheck?.state, 'passed');
    assert.equal(entries[0]!.adultCheck?.explicit, undefined);
  });

  it('adult content on (no explicit outcome): the re-check is as before', () => {
    assert.deepEqual(adultRecheckOutcome({ ...pass, reply: { answer: 'yes', confidence: 95 } }), {
      state: 'passed',
      reason: pass.reason,
    });
  });
});
