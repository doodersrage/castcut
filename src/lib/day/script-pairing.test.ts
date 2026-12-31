import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '../script/parse';
import { createScene } from './scenes';
import { keptMoved, pairScenes, shotsMoved } from './script-pairing';

const KITCHEN = 'INT. KITCHEN - DAY';
type Scene = readonly [heading: string, words: string];
const read = (scenes: readonly Scene[]) =>
  parseScript(`Title: Made up\n\n${scenes.map(([heading, words]) => `${heading}\n\n${words}\n`).join('\n')}`);
/** Which new scene each old one is taken for, by their words; or the scenes it can't tell apart. */
function paired(was: readonly Scene[], now: readonly Scene[], known?: number, inUse?: string[]) {
  const [before, after] = [read(was), read(now)];
  const ids = new Set(inUse ?? before.scenes.map(scene => scene.id));
  const pairing = pairScenes(before, after, { known, inUse: ids });
  if ('unsure' in pairing) return [...pairing.unsure, ...(pairing.shared ? ['shared'] : [])].join(', ');
  const words = (at: number, scenes: readonly Scene[]) => scenes[at]?.[1] ?? '';
  return before.scenes
    .map((scene, at) => {
      const to = after.scenes.findIndex(one => one.id === pairing.map.get(scene.id));
      return `${words(at, was)} > ${words(to, now) || 'gone'}`;
    })
    .join('; ');
}

const ONE = [KITCHEN, 'One.'] as const;
const TWO = [KITCHEN, 'Two.'] as const;
const THREE = [KITCHEN, 'Three.'] as const;
const YARD = ['EXT. YARD - NIGHT', 'Yard.'] as const;
const both = `1 (${KITCHEN}), 2 (${KITCHEN})`;

describe('which scene is which in a new version', () => {
  it('the scene edited in place is the one at its place, whatever its heading says now', () => {
    for (const heading of ['INT. KITCHEN PANTRY - DAY', 'EXT. ROOF - DAWN', KITCHEN])
      for (const at of [0, 1, 2]) {
        const was = [ONE, TWO, THREE];
        const now = was.map((scene, n) => (n === at ? ([heading, 'New.'] as const) : scene));
        const expected = was.map((scene, n) => `${scene[1]} > ${n === at ? 'New.' : scene[1]}`);
        assert.equal(paired(was, now, at), expected.join('; '));
      }
  });

  it('text with more or fewer headings than the scene had: as in an import', () => {
    assert.equal(paired([ONE, TWO, YARD], [TWO, YARD], 0), both);
    assert.equal(paired([ONE, YARD], [ONE, ['EXT. ROOF - DAWN', 'Roof.'], YARD], 0), 'One. > One.; Yard. > Yard.');
  });

  it('an import with as many as before: right when at most one of them says something else', () => {
    const same = 'One. > One.; Two. > Two.; Yard. > Yard.';
    assert.equal(paired([ONE, TWO, YARD], [ONE, TWO, YARD]), same);
    assert.equal(paired([ONE, TWO, YARD], [ONE, ['EXT. ROOF - DAWN', 'Roof.'], TWO, YARD]), same);
    assert.equal(paired([ONE, TWO, YARD], [ONE, TWO, ['EXT. YARD - NIGHT', 'Rain.']]), 'One. > One.; Two. > Two.; Yard. > Rain.');
    assert.equal(paired([ONE, TWO, THREE], [ONE, [KITCHEN, 'New.'], THREE]), 'One. > One.; Two. > New.; Three. > Three.');
  });

  it('an import that adds, removes or swaps one of them: not told apart', () => {
    for (const now of [[TWO, YARD], [ONE, YARD], [TWO, ONE, YARD], [ONE, TWO, YARD, THREE], [ONE, THREE, TWO, YARD]])
      assert.equal(paired([ONE, TWO, YARD], now), both);
    assert.equal(paired([ONE, YARD], [ONE, YARD, TWO]), `1 (${KITCHEN})`);
    assert.equal(paired([ONE, TWO, THREE], [ONE, THREE]), `${both}, 3 (${KITCHEN})`);
  });

  it('nothing hangs on them: nothing can be mixed up', () => {
    assert.match(paired([ONE, TWO, YARD], [TWO, YARD], undefined, ['ext-yard-night']), /Yard\. > Yard\.$/);
    assert.match(paired([ONE, YARD], [ONE, YARD, TWO], undefined, []), /^One\. > One\./);
  });

  it('a heading that ends as the second one’s id does ("KITCHEN 2")', () => {
    const [a, b] = [['INT. KITCHEN', 'One.'], ['INT. KITCHEN', 'Two.']] as const;
    const second = ['INT. KITCHEN 2', 'Second kitchen.'] as const;
    // Known by the same id: none can be moved, all can stay.
    assert.notEqual(read([a, b, second]).scenes[1]!.id, read([a, b]).scenes[0]!.id);
    assert.equal(paired([a, b, second], [b, second]), '1 (INT. KITCHEN), 2 (INT. KITCHEN), 3 (INT. KITCHEN 2), shared');
    assert.match(paired([a, b, YARD], [a, b, ['INT. KITCHEN 2', 'Yard.']], 2), /\(INT\. KITCHEN\).*\(EXT\. YARD - NIGHT\)/);
    // Once each: two different headings.
    assert.equal(paired([a, second], [second]), 'One. > gone; Second kitchen. > Second kitchen.');
  });
});

describe('what hangs on the scenes, and its Undo when another tab put its older copy back since', () => {
  // The first of two gets another heading: the second has the first one's old id now.
  const [first, second, renamed] = ['kitchen', 'kitchen-2', 'bakery'];
  const map = new Map([[first!, renamed!], [second!, first!]]);
  const back = new Map([[renamed!, first!], [first!, second!]]);

  it('Shots: one put back stays, one still where the edit put it goes back, and so does one made since', () => {
    const shot = (id: string, sceneId: string) =>
      createScene({ castId: 'mara', name: id, id, fromScript: { scriptId: 'one', sceneId, shotId: id }, now: 10 });
    const was = [shot('a', first!), shot('b', first!), shot('c', second!), shot('d', second!)];
    const edit = shotsMoved(was, 'one', map);
    const now = edit.moved!;
    const links = (shots: typeof was) => shots.map(one => `${one.id}:${one.fromScript!.sceneId}`);
    assert.deepEqual(links(now), ['a:bakery', 'b:bakery', 'c:kitchen', 'd:kitchen']);
    const undone = (stored: typeof was) => {
      const { moved } = shotsMoved(stored, 'one', back, edit.there, edit.put);
      return links(stored.map(one => moved?.find(other => other.id === one.id) ?? one));
    };
    const made = [shot('new-1', renamed!), shot('new-2', first!)];
    const madeBack = ['new-1:kitchen', 'new-2:kitchen-2'];
    assert.deepEqual(undone([...now, ...made]), [...links(was), ...madeBack]);
    assert.deepEqual(undone([...was, ...made]), [...links(was), ...madeBack]);
    assert.deepEqual(undone([was[0]!, now[1]!, was[2]!, now[3]!, ...made]), [...links(was), ...madeBack]);
  });

  for (const [what, rooms] of [
    ['only the first has one', { 'one|kitchen': 'a.png' }],
    ['only the second has one', { 'one|kitchen-2': 'b.png' }],
    ['each has another', { 'one|kitchen': 'a.png', 'one|kitchen-2': 'b.png' }],
    ['both have the same', { 'one|kitchen': 'a.png', 'one|kitchen-2': 'a.png' }],
  ] as const)
    it(`room pictures and sides, ${what}: Undo gives each scene its own, put back or not`, () => {
      const was: Record<string, string> = { ...rooms, 'two|kitchen': 'other.png' };
      const edit = keptMoved(was, 'one', map);
      const undone = (stored: Record<string, string>) => keptMoved(stored, 'one', back, edit.was).moved ?? stored;
      assert.notDeepEqual(edit.moved, was);
      assert.deepEqual(undone(edit.moved!), was);
      assert.deepEqual(undone(was), was);
      // Another script's changed since: not this edit's.
      assert.deepEqual(undone({ ...was, 'two|kitchen': 'new.png' }), { ...was, 'two|kitchen': 'new.png' });
    });
});
