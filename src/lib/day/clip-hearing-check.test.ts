/**
 * A clip's hearing as a check that can be left "not checked" (2026-12-08, the server-clip
 * back-fill): the 'hearing' kind read through the normaliser (older and malformed lists too), a
 * hearing that ran clears it, what a hearing found in a clip's checks, Cut's reminder for a clip
 * not heard yet (left out of how good each check is), and the re-check queue keeping a clip's
 * own checks when a run's end settles it.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  TAKE_CHECK_KINDS,
  galleryClipReplaced,
  mergeGalleryPlayChecks,
  normalizeGalleryFiledFromRun,
  normalizeTakeUnchecked,
  takeCheckKindsRan,
  takeUncheckedPhrases,
} from '../gallery/play-checks';
import { findingsForGalleryEntry } from '../checks/findings';
import { checkQuality } from '../checks/check-quality';
import { CLIP_BACKFILL_UNCHECKED_DETAIL } from './clip-backfill';
import { queueRunRecheck } from './run-recheck';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';

const unheard = {
  check: 'hearing',
  reason: 'other',
  detail: CLIP_BACKFILL_UNCHECKED_DETAIL,
  at: 3,
} as const;

describe('the hearing kind', () => {
  it('is read, said, and kept one per kind; unknown and malformed entries are dropped', () => {
    assert.ok(TAKE_CHECK_KINDS.includes('hearing'));
    assert.deepEqual(
      normalizeTakeUnchecked([
        unheard,
        { check: 'hearing', reason: 'nonsense', at: 'x' },
        { check: 'smell', reason: 'busy', at: 1 },
        null,
        'drift',
        { reason: 'busy' },
      ]),
      [{ check: 'hearing', reason: 'other', at: 0 }]
    );
    assert.equal(normalizeTakeUnchecked('hearing'), undefined);
    // A list as an older version wrote it (no hearing) reads as before.
    assert.deepEqual(normalizeTakeUnchecked([{ check: 'drift', reason: 'busy', at: 1 }]), [
      { check: 'drift', reason: 'busy', at: 1 },
    ]);
    assert.deepEqual(takeUncheckedPhrases({ unchecked: [unheard], at: 1 }), [
      `what its clip says not checked (${CLIP_BACKFILL_UNCHECKED_DETAIL})`,
    ]);
  });

  it('is cleared by a hearing that ran (what it left, or said outright), not by another check', () => {
    assert.deepEqual(takeCheckKindsRan({ clipTalks: false }), ['hearing']);
    assert.deepEqual(takeCheckKindsRan({ clipLineEnd: 2 }), ['hearing']);
    assert.deepEqual(takeCheckKindsRan({ clipSpeechMiss: '' }), ['hearing']);
    assert.deepEqual(takeCheckKindsRan({ ran: ['hearing'] }), ['hearing']);
    const before = mergeGalleryPlayChecks(undefined, { unchecked: [unheard] }, 4);
    assert.equal(before.unchecked?.length, 1);
    const drift = mergeGalleryPlayChecks(before, { clipDrift: '' }, 5);
    assert.deepEqual(drift.unchecked, before.unchecked, 'a drift check leaves the hearing');
    const heard = mergeGalleryPlayChecks(drift, { clipSpeechMiss: '' }, 6);
    assert.equal(heard.unchecked, undefined);
  });

  it('a filed-later marker reads back; a malformed one is ignored', () => {
    assert.deepEqual(normalizeGalleryFiledFromRun({ runId: ' r1 ', at: 5, replaced: true }), {
      runId: 'r1',
      at: 5,
      replaced: true,
    });
    assert.deepEqual(normalizeGalleryFiledFromRun({ runId: 'r1', at: 'x', replaced: 'yes' }), {
      runId: 'r1',
      at: 0,
    });
    assert.equal(normalizeGalleryFiledFromRun({ at: 5 }), undefined);
    assert.equal(normalizeGalleryFiledFromRun('r1'), undefined);
    assert.equal(galleryClipReplaced({ filedFromRun: { runId: 'r1', at: 1, replaced: true } }), true);
    assert.equal(galleryClipReplaced({ filedFromRun: { runId: 'r1', at: 1 } }), false);
    assert.equal(galleryClipReplaced({}), false);
  });
});

describe('what a hearing found, as a clip’s checks', () => {
  it('a line said, said wrong, said twice; no line and quiet, or talking', async () => {
    const { hearingChecks } = await import('./run-recheck-server');
    assert.deepEqual(hearingChecks('We should go.', { wrong: false, transcript: 'We should go.' }), {
      clipSpeechMiss: '',
    });
    assert.deepEqual(hearingChecks('We should go.', { wrong: true, transcript: '  We  could\nrun ' }), {
      clipSpeechMiss: 'may say “We could run”',
    });
    assert.deepEqual(hearingChecks('We should go.', { wrong: true, lineEndSec: 2.1 }), {
      clipLineEnd: 2.1,
      clipSpeechMiss: '',
    });
    assert.deepEqual(hearingChecks('', { wrong: false }), { clipTalks: false });
    assert.deepEqual(hearingChecks('', { wrong: true, talksAtSec: 0.8 }), {
      clipTalks: true,
      clipTalksAt: 0.8,
    });
  });

  it('a clip that couldn’t be heard stays not checked, with why', async () => {
    const { recheckTake } = await import('./run-recheck-server');
    const result = await recheckTake({
      entry: { sceneId: 's', imageUrl: '/s.png', clipUrl: '/c.mp4', kinds: ['hearing'] },
      pending: [unheard],
      state: { sceneTool: {} } as never,
      checks: {
        room: async () => null,
        marks: async () => null,
        review: async () => null,
        realism: async () => ({ realism: null }),
        drift: async () => null,
        hear: async () => null,
      },
      now: 7,
    });
    assert.equal(result.answered.size, 0);
    assert.equal(result.failed[0]?.check, 'hearing');
    assert.match(result.failed[0]?.detail ?? '', /could not be heard/);
  });
});

describe('Cut and a clip not heard yet', () => {
  const clip = {
    promptId: 'clip-1',
    derivedKind: 'i2v' as const,
    playChecks: { unchecked: [unheard], at: 1 },
  };

  it('plays as it is, with a reminder in its checks (a warning, never a block)', () => {
    const findings = findingsForGalleryEntry(clip);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.rule, 'clip-unheard');
    assert.equal(findings[0]!.severity, 'warns');
    assert.match(findings[0]!.evidence, /what its clip says not checked .* it plays as it is/);
    // Heard since: no reminder.
    assert.deepEqual(
      findingsForGalleryEntry({ ...clip, playChecks: { clipTalks: false, at: 2 } }),
      []
    );
  });

  it('the reminder is no check’s verdict: left out of how good each check is', () => {
    const quality = checkQuality([clip as never], []);
    assert.equal(
      quality.rows.some(row => row.rule === 'clip-unheard'),
      false
    );
  });
});

describe('a run’s end settles the re-check queue', () => {
  it('keeps a filed clip’s own checks (hearing, drift) and a still’s own', () => {
    const queue = queueRunRecheck({
      collected: {
        'clip-1': { sceneId: 's', imageUrl: '/s.png', clipUrl: '/c.mp4', line: 'Hi.', kinds: ['hearing'] },
        'still-1': { sceneId: 's', imageUrl: '/s.png', kinds: ['room'], report: { slot: {} } as never },
      },
      checks: {
        'clip-1': {
          unchecked: [unheard, { check: 'drift', reason: 'other', at: 1 }],
          at: 1,
        },
        'still-1': {
          unchecked: [
            { check: 'room', reason: 'busy', at: 1 },
            { check: 'drift', reason: 'busy', at: 1 },
          ],
          at: 1,
        },
      },
      sceneTool: { scenes: [] },
    });
    assert.deepEqual(queue['clip-1']?.kinds, ['hearing', 'drift']);
    assert.equal(queue['clip-1']?.line, 'Hi.');
    assert.deepEqual(queue['still-1']?.kinds, ['room']);
  });
});
