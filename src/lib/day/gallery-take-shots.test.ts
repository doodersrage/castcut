import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sceneTakeShots } from './gallery-take-shots';
import { createScene, type SavedScene, type SceneTake } from './scenes';

/** Gallery item 4 (2026-12-10): which Shot each take is on, for the Gallery's stacks. */
const take = (id: string, extra: Partial<SceneTake> = {}): SceneTake => ({
  id,
  promptId: `p-${id}`,
  imageUrl: `/${id}.png`,
  at: 1,
  ...extra,
});

function shot(id: string, name: string, createdAt: number, takes: SceneTake[], kept?: string) {
  const scene: SavedScene = {
    ...createScene({
      castId: 'cast-a',
      id,
      name,
      slot: { id: 'morning', label: 'Morning', location: 'kitchen', line: 'Hi.' } as never,
      now: createdAt,
    }),
    takes,
    ...(kept ? { keptTakeId: kept } : {}),
  };
  return scene;
}

describe('sceneTakeShots', () => {
  it("maps each id a take answers to onto its Shot, with the kept take marked", () => {
    const map = sceneTakeShots([
      shot('s1', 'Kitchen', 10, [take('t1'), take('t2', { clipPromptId: 'clip-t2' })], 't2'),
    ]);
    assert.deepEqual(map.get('t1'), { shotId: 's1', shotName: 'Kitchen', kept: false });
    assert.deepEqual(map.get('p-t1'), { shotId: 's1', shotName: 'Kitchen', kept: false });
    assert.deepEqual(map.get('clip-t2'), { shotId: 's1', shotName: 'Kitchen', kept: true });
    assert.equal(map.get('nothing'), undefined);
  });

  it('a take on two Shots: the Shot that keeps it wins, else the Shot made first', () => {
    const copied = take('t1');
    const keptLater = sceneTakeShots([
      shot('s1', 'First', 10, [copied]),
      shot('s2', 'Second', 20, [copied], 't1'),
    ]);
    assert.equal(keptLater.get('t1')?.shotId, 's2');

    const neitherKeeps = sceneTakeShots([
      shot('s2', 'Second', 20, [copied]),
      shot('s1', 'First', 10, [copied]),
    ]);
    assert.equal(neitherKeeps.get('t1')?.shotId, 's1');
  });
});
