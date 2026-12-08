import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ADULT_CHECK_IN_USE_MS,
  ADULT_CHECK_REVIEW_AFTER_MS,
  ADULT_CHECK_REVIEW_TRIES,
  adultCheckProgressLine,
  adultCheckReviewDue,
  adultPushAsServerSees,
  adultRecordDecision,
  nextAdultCheckItem,
  normalizeAdultAgeResult,
  normalizeAdultCheckSettings,
  tightenedAdultHeldRegister,
  typicalAdultCheckMs,
  type AdultCheckQueueItem,
  type AdultCheckRow,
} from './adult-check-record';
import { nextAdultHeldRegister, emptyAdultHeldRegister } from '../gallery/adult-check';

const by = { instance: 'boot', pid: 1, version: '4.23.0' };
const row = (patch: Partial<AdultCheckRow>): AdultCheckRow => ({
  sha256: 'a'.repeat(64),
  updatedAt: 1,
  ...patch,
});

describe('the server record decides, from its own results only', () => {
  it('passes only when every check that applies has passed for this content', () => {
    assert.equal(adultRecordDecision(null, 'age').state, 'pending');
    assert.equal(adultRecordDecision(null, 'classify').state, 'pending');
    // The picture check alone: a clean read passes a take held only for it.
    const clean = row({ classifier: { flag: 'clean', at: 1, by } });
    assert.equal(adultRecordDecision(clean, 'classify').state, 'passed');
    // …never one that needs the age check.
    assert.equal(adultRecordDecision(clean, 'age').state, 'pending');
    // A flag (or no read) asks for the age check whatever was asked.
    for (const flag of ['adult', 'unknown'] as const) {
      const flagged = row({ classifier: { flag, at: 1, by } });
      assert.equal(adultRecordDecision(flagged, 'classify').state, 'pending');
    }
    const passed = row({
      classifier: { flag: 'adult', at: 1, by },
      age: { verdict: 'pass', at: 2, by },
    });
    assert.equal(adultRecordDecision(passed, 'classify').state, 'passed');
    assert.equal(adultRecordDecision(passed, 'age').state, 'passed');
  });

  it('"could not check" is its own state — never a pass', () => {
    for (const verdict of ['unavailable', 'no-answer'] as const) {
      const decision = adultRecordDecision(
        row({ age: { verdict, reason: 'no vision model found', at: 1, by } }),
        'age'
      );
      assert.equal(decision.state, 'pending');
      assert.match(decision.reason, /waiting/);
    }
  });

  it('a withhold stands, even after a release (the release is for "could not check")', () => {
    const withheld = row({
      age: { verdict: 'withhold', reason: 'read as not clearly adult', at: 1, by },
      review: { at: 1, why: 'x', released: { by: 'admin', at: 2 } },
    });
    assert.equal(adultRecordDecision(withheld, 'age').state, 'withheld');
  });

  it('the administrator’s release passes this content', () => {
    const released = row({
      age: { verdict: 'unavailable', at: 1, by },
      review: { at: 1, why: 'no vision model found', released: { by: 'admin', at: 3 } },
    });
    assert.deepEqual(adultRecordDecision(released, 'age'), {
      state: 'passed',
      reason: 'released by the administrator',
    });
  });

  it('reads old and broken rows through', () => {
    assert.equal(normalizeAdultAgeResult({ verdict: 'maybe', at: 1, by }), undefined);
    assert.equal(normalizeAdultAgeResult({ verdict: 'pass', at: 1 }), undefined);
    assert.deepEqual(normalizeAdultAgeResult({ verdict: 'pass', at: 1, by, extra: 1 }), {
      verdict: 'pass',
      at: 1,
      by,
    });
  });
});

describe('a page tightens a hold, never loosens it', () => {
  const pending = {
    id: 'e1',
    promptId: 'p1',
    adultCheck: { state: 'pending' as const, sweep: true, at: 1 },
    images: [{ filename: 'a.png', subfolder: '', type: 'output' }],
  };
  const passed = { ...pending, adultCheck: { state: 'passed' as const, at: 2 } };

  it('a push reporting "passed" keeps the hold (without the fix it was lifted)', () => {
    const held = nextAdultHeldRegister(emptyAdultHeldRegister(), [pending]);
    assert.ok(held.entries.e1);
    // What the register did before: the page's word lifted it.
    assert.equal(nextAdultHeldRegister(held, [passed]).entries.e1, undefined);
    // Now: tighten-only.
    const next = tightenedAdultHeldRegister(held, nextAdultHeldRegister(held, [passed]));
    assert.equal(next.entries.e1?.s, 'pending');
  });

  it('a push can tighten: pending → withheld', () => {
    const held = nextAdultHeldRegister(emptyAdultHeldRegister(), [pending]);
    const withheld = { ...pending, adultCheck: { state: 'withheld' as const, at: 3 } };
    const next = tightenedAdultHeldRegister(held, nextAdultHeldRegister(held, [withheld]));
    assert.equal(next.entries.e1?.s, 'withheld');
    // …and a later "pending" never loosens it back.
    const back = tightenedAdultHeldRegister(next, nextAdultHeldRegister(next, [pending]));
    assert.equal(back.entries.e1?.s, 'withheld');
  });

  it('a server run’s clip record survives a Gallery push of its job (releaseServerClips)', () => {
    const clipKey = 'f:0123456789abcdef';
    const held = {
      v: 1 as const,
      entries: { [`clip:${clipKey}`]: { p: 'job-1', k: [clipKey], s: 'pending' as const, t: 1 } },
    };
    const pushed = {
      id: 'gallery-1',
      promptId: 'job-1',
      adultCheck: { state: 'passed' as const, at: 2 },
      adultMediaKeys: [clipKey],
    };
    // Before: the Gallery's pass took the server's clip record off.
    assert.equal(nextAdultHeldRegister(held, [pushed]).entries[`clip:${clipKey}`], undefined);
    const next = tightenedAdultHeldRegister(held, nextAdultHeldRegister(held, [pushed]));
    assert.equal(next.entries[`clip:${clipKey}`]?.s, 'pending');
    // …and carrying no mark at all.
    const { adultCheck: _none, ...bare } = pushed;
    assert.equal(nextAdultHeldRegister(held, [bare]).entries[`clip:${clipKey}`], undefined);
    const after = tightenedAdultHeldRegister(held, nextAdultHeldRegister(held, [bare]));
    assert.equal(after.entries[`clip:${clipKey}`]?.s, 'pending');
  });

  it('a stale page re-pushing a still never lifts a withhold the server recorded', () => {
    // The server's check withheld it (adult-held.ts holdAdultByServer): its entry record
    // tightened, and a content-hash record of its own.
    const sha = 'c'.repeat(64);
    const serverHeld = {
      v: 1 as const,
      entries: {
        e1: { p: 'p1', k: ['f:0123456789abcdef'], s: 'withheld' as const, t: 1 },
        [`check:${sha}`]: { h: sha, k: ['f:0123456789abcdef'], s: 'withheld' as const, t: 1 },
      },
    };
    const { adultCheck: _none, ...noMark } = passed;
    for (const stale of [passed, noMark, pending]) {
      // Before: a push saying it may leave deleted the entry's record.
      if (stale !== pending) {
        assert.equal(nextAdultHeldRegister(serverHeld, [stale]).entries.e1, undefined);
      }
      const next = tightenedAdultHeldRegister(serverHeld, nextAdultHeldRegister(serverHeld, [stale]));
      assert.equal(next.entries.e1?.s, 'withheld');
      assert.equal(next.entries[`check:${sha}`]?.s, 'withheld');
    }
  });

  it('withheld only because the check could not run is held as pending (the "unchecked" bug)', () => {
    const unchecked = {
      ...pending,
      adultCheck: { state: 'withheld' as const, cause: 'unchecked' as const, at: 1 },
    };
    // Before: withheld for everyone, its owner included — nothing could read it to re-check.
    assert.equal(nextAdultHeldRegister(emptyAdultHeldRegister(), [unchecked]).entries.e1?.s, 'withheld');
    const seen = adultPushAsServerSees(unchecked);
    assert.equal(nextAdultHeldRegister(emptyAdultHeldRegister(), [seen]).entries.e1?.s, 'pending');
    // A real withhold stays withheld.
    const age = { ...pending, adultCheck: { state: 'withheld' as const, cause: 'age' as const, at: 1 } };
    assert.equal(adultPushAsServerSees(age), age);
  });
});

describe('the queue', () => {
  const item = (patch: Partial<AdultCheckQueueItem>): AdultCheckQueueItem => ({
    owner: 'global',
    ref: '/api/comfyui/view?filename=a.png&subfolder=&type=output',
    need: 'age',
    enqueuedAt: 0,
    attempts: 0,
    nextAt: 0,
    ...patch,
  });

  it('a picture its owner is using goes first', () => {
    const now = 10 * ADULT_CHECK_IN_USE_MS;
    const old = item({ ref: 'old', enqueuedAt: 1 });
    const used = item({ ref: 'used', enqueuedAt: 5, usedAt: now - 1000 });
    const stale = item({ ref: 'stale', enqueuedAt: 2, usedAt: now - 2 * ADULT_CHECK_IN_USE_MS });
    assert.equal(nextAdultCheckItem([old, stale, used], now)?.ref, 'used');
    assert.equal(nextAdultCheckItem([old, stale], now)?.ref, 'old');
  });

  it('owners take turns; nothing not yet due is taken', () => {
    const a1 = item({ owner: 'user:a', ref: 'a1', enqueuedAt: 1 });
    const a2 = item({ owner: 'user:a', ref: 'a2', enqueuedAt: 2 });
    const b1 = item({ owner: 'user:b', ref: 'b1', enqueuedAt: 3 });
    assert.equal(nextAdultCheckItem([a1, a2, b1], 100, 'user:a')?.ref, 'b1');
    assert.equal(nextAdultCheckItem([a1, a2, b1], 100, 'user:b')?.ref, 'a1');
    assert.equal(nextAdultCheckItem([item({ nextAt: 200 })], 100), null);
  });

  it('nothing waits forever: past the tries or the time, the administrator’s list', () => {
    assert.equal(adultCheckReviewDue({ attempts: 1, enqueuedAt: 0 }, 1000), false);
    assert.equal(adultCheckReviewDue({ attempts: ADULT_CHECK_REVIEW_TRIES, enqueuedAt: 0 }, 1), true);
    assert.equal(
      adultCheckReviewDue({ attempts: 1, enqueuedAt: 0 }, ADULT_CHECK_REVIEW_AFTER_MS),
      true
    );
    assert.equal(adultCheckReviewDue({ attempts: 99, enqueuedAt: 0, review: true }, 1), false);
  });

  it('"checking 3 of 12" and a typical check time', () => {
    assert.equal(adultCheckProgressLine(2, 10), 'checking 3 of 12');
    assert.equal(adultCheckProgressLine(5, 0), null);
    assert.equal(typicalAdultCheckMs([]), 20_000);
    assert.equal(typicalAdultCheckMs([30_000, 10_000, 12_000]), 12_000);
  });
});

describe('the setting', () => {
  it('"Re-check page-reported passes too" is off unless set', () => {
    assert.deepEqual(normalizeAdultCheckSettings(null), { recheckPagePasses: false });
    assert.deepEqual(normalizeAdultCheckSettings({ recheckPagePasses: 'yes' }), {
      recheckPagePasses: false,
    });
    assert.deepEqual(normalizeAdultCheckSettings({ recheckPagePasses: true }), {
      recheckPagePasses: true,
    });
  });
});
