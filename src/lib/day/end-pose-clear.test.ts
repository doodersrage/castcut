import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayEndPose } from './end-pose';
import { endPoseClearSteps } from './end-pose-clear';

const repose: DayEndPose = { imageUrl: '/api/view?filename=repose.png', source: 'edit' };
const picked: DayEndPose = { imageUrl: '/api/view?filename=b.png', source: 'still' };

function board(start?: DayEndPose) {
  const poses = new Map<string, DayEndPose | undefined>([['morning', start]]);
  return {
    poses,
    read: (slotId: string) => poses.get(slotId),
    save: (slotId: string, endPose: DayEndPose | undefined) => void poses.set(slotId, endPose),
  };
}

describe('end pose Clear with Undo', () => {
  it('clears, and Undo puts the same end pose back', () => {
    const b = board(repose);
    const steps = endPoseClearSteps({ slotId: 'morning', read: b.read, save: b.save });
    steps.act();
    assert.equal(b.poses.get('morning'), undefined);
    steps.undo();
    assert.deepEqual(b.poses.get('morning'), repose);
  });

  it('Undo leaves a newer end pose alone, and says so', () => {
    const b = board(repose);
    let skipped = 0;
    const steps = endPoseClearSteps({
      slotId: 'morning',
      read: b.read,
      save: b.save,
      onSkipped: () => (skipped += 1),
    });
    steps.act();
    b.save('morning', picked);
    steps.undo();
    assert.deepEqual(b.poses.get('morning'), picked);
    assert.equal(skipped, 1);
  });
});
