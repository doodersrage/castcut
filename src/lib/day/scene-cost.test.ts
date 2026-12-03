import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { costClock, fitToBudget, scriptCost, scriptMasterMarks } from './scene-cost';
import { MASTER_CUT_SECONDS_GUESS } from './scene-run';
import type { PlannedShot } from './script-shots';

/** What a script will cost (Script brief item 5, 2026-12-03). */
const shot = (id: string, sceneId: string, extra: Partial<PlannedShot> = {}): PlannedShot => ({
  id,
  sceneId,
  purpose: 'action',
  framing: 'waist',
  who: [],
  seconds: 3,
  ...extra,
});
// A covered moment (a wide and two cover shots) and a scene written on Script (no master).
const shots: PlannedShot[] = [
  shot('a~1', 'a', { framing: 'full', priority: 'nice' }),
  shot('a~2', 'a', { cover: true, framing: 'head', priority: 'nice' }),
  shot('a~3', 'a', { cover: true, purpose: 'reaction', priority: 'must' }),
  shot('b~1', 'b', { framing: 'full' }),
  shot('b~2', 'b', { purpose: 'dialogue', line: 'Hi.', speaker: 'NORA', priority: 'nice' }),
  shot('b~3', 'b', { priority: 'nice', madeSceneId: 'made-b3' }),
  shot('b~4', 'b', { priority: 'nice' }),
];

describe('masters', () => {
  it('a covered scene’s first full shot is its master, the others cut from it; none elsewhere', () => {
    const marks = scriptMasterMarks(shots);
    assert.deepEqual([...marks.keys()], ['a']);
    assert.equal(marks.get('a')!.master, 'a~1');
    assert.deepEqual([...marks.get('a')!.cuts], ['a~2', 'a~3']);
    // A moment's own card is never cut.
    assert.deepEqual([...scriptMasterMarks(shots, s => s.id === 'a~3').get('a')!.cuts], ['a~2']);
  });
});

describe('the time', () => {
  const masters = scriptMasterMarks(shots);
  const cost = (animate: 'none' | 'lines' | 'all') =>
    scriptCost({
      sceneIds: ['a', 'b'],
      shots,
      masters,
      done: s => s.id === 'b~3',
      stillSec: 60,
      clipSec: () => 150,
      animate,
    });
  it('stills, cuts with their detail pass, clips as chosen; a shot done costs nothing', () => {
    const none = cost('none');
    assert.deepEqual(
      none.scenes.map(scene => [scene.stills, scene.cuts, scene.clips, scene.done, scene.seconds]),
      [
        [1, 2, 0, 0, 60 + 2 * MASTER_CUT_SECONDS_GUESS],
        [3, 0, 0, 1, 180],
      ]
    );
    assert.equal(none.seconds, 60 + 2 * MASTER_CUT_SECONDS_GUESS + 180);
    assert.equal(cost('lines').scenes[1]!.clips, 1);
    assert.equal(cost('all').seconds, none.seconds + 6 * 150);
  });

  it('Fit to a time budget: nice-to-have shots out, dearest scene first — never a must, a master, a made one', () => {
    const all = cost('all');
    const proposal = fitToBudget({ cost: all, shots, masters, budgetSec: all.seconds - 300 });
    const dropped = proposal.drop.flatMap(entry => entry.shotIds);
    assert.ok(proposal.fits);
    assert.ok(proposal.savedSec >= 300);
    for (const kept of ['a~1', 'a~3', 'b~1', 'b~3']) assert.ok(!dropped.includes(kept), kept);
    assert.equal(proposal.candidates, 3);
    // Scenes in script order in the proposal.
    assert.deepEqual(proposal.drop.map(entry => entry.sceneId), [...proposal.drop.map(entry => entry.sceneId)].sort());
    // A budget nothing reaches: everything it may leave out, and it says it is still over.
    const tight = fitToBudget({ cost: all, shots, masters, budgetSec: 60 });
    assert.equal(tight.drop.flatMap(entry => entry.shotIds).length, 3);
    assert.equal(tight.fits, false);
    // Within budget already: nothing.
    assert.deepEqual(fitToBudget({ cost: all, shots, masters, budgetSec: all.seconds }).drop, []);
    assert.equal(costClock(30), 'under a minute');
    assert.equal(costClock(12 * 60), 'about 12 min');
    assert.equal(costClock(80 * 60), 'about 1 h 20 min');
  });
});
