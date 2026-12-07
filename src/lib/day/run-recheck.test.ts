/**
 * Unchecked takes, part 3: the re-check's queue and words (run-recheck.ts), the run's stored
 * recheck record (scene-run.ts normalizeSceneRun), the page asking after a run while its checks
 * run again (serverRunNeedsPolling), and a check said to have run clearing its "not checked".
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeGalleryPlayChecks, uncheckedCheckPhrase } from '../gallery/play-checks';
import {
  normalizeRunRecheckQueue,
  queueRunRecheck,
  recheckDoneNote,
  recheckedFlag,
  recheckReportOf,
  reportFromRecheck,
  withoutCheckPhrases,
} from './run-recheck';
import {
  normalizeSceneRun,
  runRecheckDoneLine,
  runRecheckLine,
  runRecheckPending,
  serverRunNeedsPolling,
} from './scene-run';

const busy = (check: 'room' | 'marks' | 'drift') =>
  uncheckedCheckPhrase({ check, reason: 'busy' });

describe('the re-check after a run (run-recheck.ts)', () => {
  it('takes exactly the phrases out of To check, with the comma or semicolon that joined them', () => {
    const line = `the outfit (jeans, not a dress), ${busy('room')}, maybe not the scene's room (a bar); ${busy('drift')}`;
    assert.equal(
      withoutCheckPhrases(line, [busy('room'), busy('drift')]),
      "the outfit (jeans, not a dress), maybe not the scene's room (a bar)"
    );
    assert.equal(withoutCheckPhrases(busy('room'), [busy('room')]), '');
    assert.equal(withoutCheckPhrases('the pose may have missed', [busy('room')]), 'the pose may have missed');
    assert.equal(recheckedFlag(busy('room'), [busy('room')], []), undefined);
    assert.equal(
      recheckedFlag(`a, ${busy('marks')}`, [busy('marks')], ['marks missing (glasses)', 'a']),
      'a, marks missing (glasses)',
      'what it found added once'
    );
  });

  it('queues only takes still unchecked, kept first, and a kept clip’s drift', () => {
    const queue = queueRunRecheck({
      collected: {
        old: { sceneId: 's1', imageUrl: '/a.png', kinds: ['room'] },
        cleared: { sceneId: 's1', imageUrl: '/b.png', kinds: ['marks'] },
        kept: { sceneId: 's1', imageUrl: '/c.png', kinds: ['room', 'marks'] },
      },
      checks: {
        old: { unchecked: [{ check: 'room', reason: 'busy', at: 1 }], at: 1 },
        cleared: { marksMissing: '', at: 1 },
        kept: {
          unchecked: [
            { check: 'marks', reason: 'timeout', at: 1 },
            { check: 'keyframe', reason: 'busy', at: 1 },
          ],
          at: 1,
        },
        clip: { unchecked: [{ check: 'drift', reason: 'busy', at: 1 }], at: 1 },
      },
      sceneTool: {
        scenes: [
          {
            id: 's1',
            keptTakeId: 't3',
            takes: [
              { id: 't1', promptId: 'old', imageUrl: '/a.png' },
              {
                id: 't3',
                promptId: 'kept',
                imageUrl: '/c.png',
                clipUrl: '/c.mp4',
                clipPromptId: 'clip',
              },
            ],
          },
        ],
      },
    });
    assert.deepEqual(Object.keys(queue), ['kept', 'clip', 'old']);
    assert.deepEqual(queue.kept!.kinds, ['marks'], 'the kinds left now; a keyframe isn’t run again');
    assert.equal(queue.kept!.kept, true);
    assert.deepEqual(queue.clip, {
      sceneId: 's1',
      imageUrl: '/c.png',
      clipUrl: '/c.mp4',
      kinds: ['drift'],
      kept: true,
    });
    assert.equal(queue.old!.kept, undefined);
  });

  it('a stored queue is read back; what can’t be read is dropped', () => {
    assert.deepEqual(normalizeRunRecheckQueue(null), {});
    assert.deepEqual(normalizeRunRecheckQueue('x'), {});
    assert.deepEqual(
      normalizeRunRecheckQueue({
        a: { sceneId: 's1', imageUrl: '/a.png', kinds: ['room', 'nope', 'room'], tries: 9 },
        b: { sceneId: 's1', imageUrl: '/b.png', kinds: [] },
        c: { imageUrl: '/c.png', kinds: ['room'] },
        d: null,
      }),
      { a: { sceneId: 's1', imageUrl: '/a.png', kinds: ['room'], tries: 3 } }
    );
  });

  it('snapshots what the checks read from a take’s report, and gives it back', () => {
    const snapshot = recheckReportOf(
      {
        prompt: 'she cooks',
        slot: { id: 'evening', label: 'Evening', wardrobeId: 'jeans' },
        toolSettings: {
          dayMood: 'everyday',
          autoReviewStills: true,
          scenes: [{ id: 'huge' }],
        } as never,
        character: { id: 'c1', name: 'Ann', marks: [{ id: 'm', label: 'glasses' }] } as never,
        leadNoun: 'woman',
        plate: { filename: 'p.png' },
        poseExpectation: { keypoints: [], aspect: 1, style: 'auto', poseKey: 'stand' } as never,
        edit: { send: () => undefined } as never,
        wardrobeLabel: id => (id === 'jeans' ? 'Blue jeans' : ''),
      },
      ['marks']
    );
    assert.deepEqual(snapshot.toolSettings, { dayMood: 'everyday', autoReviewStills: true });
    assert.equal(snapshot.wardrobeLabel, 'Blue jeans');
    assert.equal(snapshot.poseExpectation, undefined, 'only for the pose');
    assert.deepEqual(snapshot.character, { id: 'c1', marks: [{ id: 'm', label: 'glasses' }] });
    assert.equal('edit' in snapshot, false);
    const back = JSON.parse(JSON.stringify(snapshot));
    assert.equal(reportFromRecheck(back).wardrobeLabel('jeans'), 'Blue jeans');
  });

  it('says what it did once', () => {
    assert.equal(
      recheckDoneNote({ state: 'done', total: 14, cleared: 11, flagged: 3, at: 1 }),
      'After the run: 14 checks run again — 11 cleared, 3 to check.'
    );
    assert.equal(
      recheckDoneNote({ state: 'done', total: 2, cleared: 0, flagged: 0, left: 1, at: 1 }, 1),
      'After the run: 1 check run again — 0 cleared, 0 to check, 1 still couldn’t run. 1 check wait for the LLM to be switched on or a vision model.'
    );
  });
});

describe('the run’s recheck record (scene-run.ts)', () => {
  const base = {
    id: 'r',
    castId: 'c',
    items: [],
    state: 'done',
    onServer: true,
    log: [],
  };

  it('reads it back, and runs saved before it have none', () => {
    assert.equal(normalizeSceneRun(base)?.recheck, undefined);
    assert.equal(normalizeSceneRun({ ...base, recheck: { state: 'later' } })?.recheck, undefined);
    assert.equal(normalizeSceneRun({ ...base, recheck: 'x' })?.recheck, undefined);
    assert.deepEqual(
      normalizeSceneRun({
        ...base,
        recheck: { state: 'waiting', total: 4.2, cleared: -1, flagged: 'x', at: 5 },
      })?.recheck,
      { state: 'waiting', total: 4, cleared: 0, flagged: 0, at: 5 }
    );
  });

  it('says what the re-check did from its record, however many plan notes the run has', () => {
    const notes = Array.from({ length: 12 }, (_, i) => `note ${i}`);
    const run = normalizeSceneRun({
      ...base,
      planNotes: notes,
      recheck: { state: 'done', total: 14, cleared: 11, flagged: 3, waitingSetup: 2, at: 1 },
    })!;
    assert.equal(run.planNotes?.length, 12);
    assert.equal(run.recheck?.waitingSetup, 2);
    assert.equal(
      runRecheckDoneLine(run),
      'After the run: 14 checks run again — 11 cleared, 3 to check. 2 checks wait for the LLM to be switched on or a vision model.'
    );
    assert.equal(runRecheckDoneLine({ ...run, recheck: { ...run.recheck!, state: 'checking' } }), '');
    assert.equal(
      runRecheckDoneLine({ recheck: { state: 'done', total: 1, cleared: 0, flagged: 0, at: 1 } }),
      '',
      'nothing ran or waits'
    );
    assert.equal(runRecheckDoneLine(normalizeSceneRun(base)), '', 'runs before it');
  });

  it('the page keeps asking while its checks wait or run again, and stops once done', () => {
    const run = normalizeSceneRun(base)!;
    assert.equal(serverRunNeedsPolling(run), false, 'over');
    const waiting = { ...run, recheck: { state: 'waiting' as const, total: 3, cleared: 0, flagged: 0, at: 1 } };
    assert.equal(serverRunNeedsPolling(waiting), true);
    assert.equal(runRecheckPending(waiting), true);
    assert.equal(runRecheckLine(waiting), '3 checks waiting for the LLM — run again once it is free.');
    const checking = { ...waiting, recheck: { ...waiting.recheck, state: 'checking' as const, cleared: 1 } };
    assert.equal(serverRunNeedsPolling(checking), true);
    assert.equal(runRecheckLine(checking), 'Checking again: 1 of 3 checks done.');
    const done = { ...waiting, recheck: { ...waiting.recheck, state: 'done' as const } };
    assert.equal(serverRunNeedsPolling(done), false);
    assert.equal(runRecheckLine(done), '');
    assert.equal(serverRunNeedsPolling({ ...run, state: 'running' }), true);
    assert.equal(serverRunNeedsPolling({ ...run, state: 'paused' }), true);
    assert.equal(serverRunNeedsPolling({ ...waiting, onServer: undefined }), false, 'the page’s own');
  });
});

describe('a check said to have run clears its "not checked" (play-checks.ts)', () => {
  it('on the Gallery: a review that ran with nothing to record clears it; `ran` isn’t kept', () => {
    const before = {
      unchecked: [
        { check: 'review' as const, reason: 'busy' as const, at: 1 },
        { check: 'room' as const, reason: 'busy' as const, at: 1 },
      ],
      at: 1,
    };
    const merged = mergeGalleryPlayChecks(before, {
      ran: ['review'],
      unchecked: [{ check: 'room', reason: 'busy', at: 1 }],
    });
    assert.deepEqual(
      merged.unchecked?.map(entry => entry.check),
      ['room']
    );
    assert.equal('ran' in merged, false);
  });
});
