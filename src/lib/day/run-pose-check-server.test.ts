/**
 * Check poses on a server run (settings-parity B3, run-pose-check-server.ts): the page's gate
 * and decision (pose-check.ts, pose-redo.ts) on every combination of the switches, what a take
 * records, the one redo per take, a One event short, and a check that couldn't run.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const load = () => import('./run-pose-check-server');

/** A standing body, 0–1 of the still (OpenPose's 18 points; enough for the limb read). */
const body = [
  { x: 0.5, y: 0.1 },
  { x: 0.5, y: 0.2 },
  { x: 0.42, y: 0.2 },
  { x: 0.4, y: 0.35 },
  { x: 0.4, y: 0.48 },
  { x: 0.58, y: 0.2 },
  { x: 0.6, y: 0.35 },
  { x: 0.6, y: 0.48 },
  { x: 0.45, y: 0.5 },
  { x: 0.45, y: 0.7 },
  { x: 0.45, y: 0.9 },
  { x: 0.55, y: 0.5 },
  { x: 0.55, y: 0.7 },
  { x: 0.55, y: 0.9 },
  { x: 0.48, y: 0.08 },
  { x: 0.52, y: 0.08 },
  { x: 0.46, y: 0.09 },
  { x: 0.54, y: 0.09 },
];

const expectation = (poseKey = 'stand:1') => ({
  keypoints: [body],
  aspect: 512 / 768,
  style: 'openpose' as never,
  poseKey,
});

const report = (tool: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  ({
    prompt: 'a woman standing at the stove',
    slot: { id: 'evening', label: 'Evening', location: 'kitchen', sceneHints: 'standing' },
    toolSettings: { dayMood: 'everyday', ...tool },
    leadNoun: 'woman',
    plate: null,
    wardrobeLabel: () => '',
    poseExpectation: expectation(),
    ...over,
  }) as never;

type Tools = import('./pose-check').PoseCheckTools;

/** Stand-ins: a still with nobody DWPose can read (a pose miss), or the guide's own body. */
function tools(input: {
  read?: 'miss' | 'match' | 'off' | 'throws';
  realism?: { rating: number; computerMade: boolean } | null;
  busy?: boolean;
}): Tools & { asked: { detect: number; vision: number; realism: number } } {
  const asked = { detect: 0, vision: 0, realism: 0 };
  return {
    asked,
    detectPose: async () => {
      asked.detect += 1;
      if (input.read === 'throws') throw new Error('ComfyUI is not reachable');
      if (input.read === 'off') return { available: false, reason: 'DWPose is not installed' };
      return {
        available: true,
        pose: {
          canvas: { width: 512, height: 768 },
          people: input.read === 'match' ? [body] : [],
        },
      };
    },
    poseVision: async options => {
      asked.vision += 1;
      return {
        match: options.match,
        gesture: null,
        realism: input.busy ? null : (input.realism ?? null),
        ...(input.busy ? { unchecked: { realism: 'busy' as const } } : {}),
      };
    },
    realism: async () => {
      asked.realism += 1;
      return input.busy
        ? { realism: null, place: null, unchecked: { realism: 'busy' as const } }
        : { realism: input.realism ?? null, place: null };
    },
  };
}

describe('Check poses on a server run: the page’s gate (settings-parity B3)', () => {
  it('Auto-review × Check poses × Redo a pose miss × Best of two × Preview: the page’s decision', async () => {
    const { serverPoseCheckApplies, checkPoseOnServer } = await load();
    const { poseCheckSkip } = await import('./pose-check');
    const { poseMissRedoInEffect, poseRedoDecision } = await import('./pose-redo');
    const { POSE_MISS_MAY_ACT } = await import('@/lib/pose/score');
    let ran = 0;
    for (const autoReviewStills of [false, true]) {
      for (const redoPoseMisses of [false, true]) {
        for (const poseMissRedo of [false, true]) {
          for (const bestOfTwoHardPoses of [false, true]) {
            for (const preview of [false, true]) {
              const tool = { autoReviewStills, redoPoseMisses, poseMissRedo, bestOfTwoHardPoses };
              // A hard pose (Best of two pairs it instead), its still a pose miss.
              const taken = report(tool, { poseExpectation: expectation('kneel:1') });
              const applies = serverPoseCheckApplies(taken, { preview, paired: false });
              // The page's hook: active only with Auto-review off, then its skips.
              const page =
                poseCheckSkip({
                  redoPoseMisses,
                  autoReviewStills,
                  preview,
                  stillPrompt: 'a woman standing at the stove',
                  bestOfTwoHardPoses,
                  expectation: expectation('kneel:1'),
                }) === null;
              const label = JSON.stringify({ ...tool, preview });
              assert.equal(applies, page, label);
              assert.equal(
                applies,
                redoPoseMisses && !autoReviewStills && !preview && !bestOfTwoHardPoses,
                label
              );
              if (!applies) continue;
              ran += 1;
              const stand = tools({ read: 'miss' });
              const checked = await checkPoseOnServer({
                imageUrl: '/view?filename=t.png',
                sceneId: 's1',
                take: 'job-1',
                report: taken,
                shared: {},
                ledger: {},
                tools: stand,
              });
              const decision = poseRedoDecision({
                enabled: true,
                redoPose: poseMissRedoInEffect(poseMissRedo),
                autoReview: false,
                slotId: 's1',
                take: 'job-1',
                poseScore: 0,
                ledger: {},
              });
              assert.equal(checked.checks.poseMiss, true, label);
              assert.equal(Boolean(checked.redo), decision.redo, label);
              // "Redo a pose miss" acts only while pose misses may act (off since 49da56d9).
              assert.equal(Boolean(checked.redo), POSE_MISS_MAY_ACT && poseMissRedo, label);
            }
          }
        }
      }
    }
    assert.equal(ran, 2, 'checked only with Check poses on, Auto-review off, not a Preview');
  });

  it('never a Two takes pair, the empty place or a two-person intimate still', async () => {
    const { serverPoseCheckApplies } = await load();
    const on = { redoPoseMisses: true, autoReviewStills: false };
    assert.equal(serverPoseCheckApplies(report(on), { preview: false, paired: false }), true);
    assert.equal(serverPoseCheckApplies(report(on), { preview: false, paired: true }), false);
    const placeOnly = report(on, {
      slot: { id: 'evening', label: 'Evening', location: 'kitchen', placeOnly: true },
    });
    assert.equal(serverPoseCheckApplies(placeOnly, { preview: false, paired: false }), false);
    // Settings come only from the run's own: a missing switch checks nothing.
    assert.equal(
      serverPoseCheckApplies(report({ autoReviewStills: false }), { preview: false, paired: false }),
      false
    );
  });

  it('a missing Check poses switch is said once; set either way, or with Auto-review on, nothing', async () => {
    const { runCheckPosesMissingNote } = await load();
    assert.equal(
      runCheckPosesMissingNote({ autoReviewStills: false }),
      'Check poses wasn’t in this run’s settings, so its poses weren’t checked. Start the run again from the page to use it.'
    );
    assert.equal(runCheckPosesMissingNote({}), runCheckPosesMissingNote({ autoReviewStills: false }));
    assert.equal(runCheckPosesMissingNote({ redoPoseMisses: false }), '');
    assert.equal(runCheckPosesMissingNote({ redoPoseMisses: true }), '');
    assert.equal(runCheckPosesMissingNote({ autoReviewStills: true }), '');
  });
});

describe('Check poses on a server run: what a take records and redoes', () => {
  const on = { redoPoseMisses: true, autoReviewStills: false };

  it('a pose miss is recorded and only advised (no redo without Redo a pose miss in effect)', async () => {
    const { checkPoseOnServer } = await load();
    const stand = tools({ read: 'miss' });
    const checked = await checkPoseOnServer({
      imageUrl: '/view?filename=t.png',
      sceneId: 's1',
      take: 'job-1',
      report: report(on),
      shared: {},
      ledger: {},
      tools: stand,
    });
    assert.equal(checked.checks.poseMiss, true);
    assert.equal(checked.checks.pose, 0);
    assert.equal(checked.redo, null);
    assert.equal(stand.asked.vision, 0, 'a still that missed is asked nothing more');
  });

  it('a computer-made look is redone once on a new seed; the redo’s own take never again', async () => {
    const { checkPoseOnServer, withPoseRedoQueued } = await load();
    const stand = tools({ read: 'match', realism: { rating: 2, computerMade: true } });
    const first = await checkPoseOnServer({
      imageUrl: '/view?filename=a.png',
      sceneId: 's1',
      take: 'job-1',
      report: report(on),
      shared: {},
      ledger: {},
      tools: stand,
    });
    assert.equal(first.checks.realismMiss, 'looked computer-made (2/10)');
    assert.equal(first.checks.poseMiss, false);
    assert.deepEqual(first.redo, { reason: 'realism', nudge: '' }, 'a new seed, nothing added');
    assert.equal(first.line, 'it looked computer-made — rendering it again');
    const ledger = withPoseRedoQueued(first.ledger, 's1', 'job-1', first.redo!);
    // The redo lands, computer-made again: recorded, not redone.
    const second = await checkPoseOnServer({
      imageUrl: '/view?filename=b.png',
      sceneId: 's1',
      take: 'job-2',
      report: report(on),
      shared: {},
      ledger,
      tools: stand,
    });
    assert.equal(second.checks.realismMiss, 'looked computer-made (2/10)');
    assert.equal(second.redo, null);
    assert.equal(second.ledger.s1?.redoTake, 'job-2');
    // The same take checked again (a re-check): never redone.
    const again = await checkPoseOnServer({
      imageUrl: '/view?filename=a.png',
      sceneId: 's1',
      take: 'job-1',
      report: report(on),
      shared: {},
      ledger,
      tools: stand,
    });
    assert.equal(again.redo, null);
  });

  it('a still with no guide is rated for its look alone', async () => {
    const { checkPoseOnServer } = await load();
    const stand = tools({ realism: { rating: 3, computerMade: true } });
    const checked = await checkPoseOnServer({
      imageUrl: '/view?filename=t.png',
      sceneId: 's1',
      take: 'job-1',
      report: report(on, { poseExpectation: undefined }),
      shared: {},
      ledger: {},
      tools: stand,
    });
    assert.deepEqual([stand.asked.detect, stand.asked.realism], [0, 1]);
    assert.equal(checked.checks.realismMiss, 'looked computer-made (3/10)');
    assert.equal(checked.redo?.reason, 'realism');
  });

  it('in a One event short: said, never redone', async () => {
    const { checkPoseOnServer } = await load();
    const slots = [
      { id: 'a', label: 'A', eventMove: 'she opens the door' },
      { id: 'b', label: 'B', eventMove: 'she steps in' },
    ];
    const checked = await checkPoseOnServer({
      imageUrl: '/view?filename=t.png',
      sceneId: 's1',
      take: 'job-1',
      report: report({ ...on, dayEvent: { text: 'arriving home', place: 'her flat' }, slots }),
      shared: {},
      ledger: {},
      tools: tools({ read: 'match', realism: { rating: 2, computerMade: true } }),
    });
    assert.equal(checked.redo, null);
    assert.equal(
      checked.line,
      'it looked computer-made — in a One event short, redo it by hand (and the moments after it)'
    );
  });

  it('unchecked with why, never a pass: the LLM busy, DWPose missing, the read failing', async () => {
    const { checkPoseOnServer } = await load();
    const run = (stand: Tools, over: Record<string, unknown> = {}) =>
      checkPoseOnServer({
        imageUrl: '/view?filename=t.png',
        sceneId: 's1',
        take: 'job-1',
        report: report(on, over),
        shared: {},
        ledger: {},
        tools: stand,
        now: () => 5,
      });
    const busy = await run(tools({ read: 'match', busy: true }));
    assert.deepEqual(busy.checks.unchecked, [{ check: 'realism', reason: 'busy', at: 5 }]);
    assert.equal(busy.checks.realismMiss, undefined, 'no rating: not read as passing');
    assert.equal(busy.redo, null);
    const off = await run(tools({ read: 'off' }));
    assert.deepEqual(off.checks.unchecked, [
      { check: 'pose', reason: 'other', detail: 'DWPose is not installed', at: 5 },
    ]);
    assert.equal(off.checks.pose, undefined);
    const thrown = await run(tools({ read: 'throws' }));
    assert.equal(thrown.checks.unchecked?.[0]?.check, 'pose');
    assert.equal(thrown.checks.pose, undefined);
    const lookBusy = await run(tools({ busy: true }), { poseExpectation: undefined });
    assert.deepEqual(lookBusy.checks.unchecked, [{ check: 'realism', reason: 'busy', at: 5 }]);
  });
});
