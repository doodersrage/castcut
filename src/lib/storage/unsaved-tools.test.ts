import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asToolsRow, readToolsEdit, toolsEditOf, toolsMissingEdit, withToolsEdit, type ToolsRow } from './unsaved-tools';

const row = (updatedAt: number, tools: Record<string, unknown>): ToolsRow => ({ updatedAt, tools });
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/** The edit as the next page reads it, from JSON. */
const edit = (stored: ToolsRow, now: ToolsRow) => readToolsEdit(plain(toolsEditOf(stored, now)))!;
const scenes = (...ids: string[]) => ids.map(id => ({ id, name: id }));
const sceneIds = (from: ToolsRow) =>
  ((from.tools.scene as { scenes: Array<{ id: string }> }).scenes ?? []).map(entry => entry.id);

describe('the tool settings row in the unsaved-edits copy (#693)', () => {
  it('holds only what changed: the tool, its fields, the records of a list', () => {
    const stored = row(1, {
      cut: { options: { fps: 24 } },
      scene: { scenes: scenes('a', 'b'), notes: 'same', engine: 'x' },
    });
    const now = row(2, {
      cut: { options: { fps: 24 } },
      scene: { scenes: [{ id: 'a', name: 'a' }, { id: 'b', name: 'new' }], notes: 'same' },
    });
    assert.deepEqual(toolsEditOf(stored, now), {
      updatedAt: 2,
      base: 1,
      tools: {
        scene: {
          set: {},
          unset: ['engine'],
          lists: { scenes: { records: [{ id: 'b', name: 'new' }], order: ['a', 'b'], removed: [] } },
        },
      },
    });
    assert.deepEqual(withToolsEdit(stored, edit(stored, now)), now);
  });

  it('a list with a missing or double id goes whole', () => {
    for (const list of [[{ id: 'a' }, { name: 'none' }], [{ id: 'a' }, { id: 'a' }], [1, 2], []]) {
      for (const [before, after] of [
        [scenes('a'), list],
        [list, scenes('a')],
      ]) {
        const stored = row(1, { scene: { scenes: before } });
        const now = row(2, { scene: { scenes: after } });
        const change = edit(stored, now);
        const lists = (change.tools.scene as { lists?: unknown }).lists;
        if (list.length || before === list) assert.equal(lists, undefined);
        assert.deepEqual(withToolsEdit(stored, change), now);
      }
    }
  });

  it('keeps a scene another tab added, in its place, and takes out only those removed here', () => {
    const base = row(1, { scene: { scenes: scenes('a', 'b', 'c') } });
    const change = edit(base, row(5, { scene: { scenes: scenes('c', 'a', 'new') } }));
    const stored = row(3, { scene: { scenes: scenes('first', 'a', 'other', 'b', 'c', 'last') } });
    assert.deepEqual(sceneIds(withToolsEdit(stored, change)), ['first', 'c', 'last', 'a', 'other', 'new']);
  });

  it('does not bring back a scene the other tab deleted', () => {
    const base = row(1, { scene: { scenes: scenes('a', 'b') } });
    const change = edit(base, row(5, { scene: { scenes: scenes('b', 'a') } }));
    assert.deepEqual(sceneIds(withToolsEdit(row(3, { scene: { scenes: scenes('a') } }), change)), ['a']);
  });

  it('says which tools the stored row lacks the edit of', () => {
    const base = row(1, { day: { notes: 'a' }, cut: { fps: 1 } });
    const now = row(2, { day: { notes: 'b' }, cut: { fps: 2 } });
    const change = edit(base, now);
    assert.deepEqual(toolsMissingEdit(base, change), ['day', 'cut']);
    assert.deepEqual(toolsMissingEdit(row(9, { ...now.tools, extra: {} }), change), []);
    assert.deepEqual(toolsMissingEdit(row(9, { ...now.tools, cut: { fps: 3 } }), change), ['cut']);
  });

  it('reads only what it wrote', () => {
    assert.equal(asToolsRow({ tools: {}, updatedAt: 1, other: 1 }), null);
    assert.equal(asToolsRow({ tools: [], updatedAt: 1 }), null);
    for (const bad of [
      null,
      {},
      { updatedAt: 1, base: 1 },
      { updatedAt: 1, base: 1, tools: { day: 'x' } },
      { updatedAt: 1, base: 1, tools: { day: { set: {}, lists: { a: { records: [{}], order: [], removed: [] } } } } },
      { updatedAt: 1, base: 1, tools: { day: { set: {}, lists: { a: { records: [], order: [1], removed: [] } } } } },
    ])
      assert.equal(readToolsEdit(bad), null);
  });

  it('a field changed and changed back is in it when a save sent between may have landed', () => {
    const base = row(1, { day: { board: 'a', who: 'a' }, scene: { scenes: scenes('a', 'b') } });
    const sent = row(2, { day: { board: 'b', who: 'b', away: 'a' }, cut: { fps: 1 }, scene: { scenes: scenes('a', 'c') } });
    const now = row(3, { day: { board: 'a', who: 'a' }, scene: { scenes: scenes('a', 'b') } });
    const change = readToolsEdit(plain(toolsEditOf(base, now, [sent])))!;
    assert.deepEqual(change.own, [2]);
    for (const stored of [base, sent, now]) assert.deepEqual(withToolsEdit(stored, change), now);
  });

  it('random edits: the stored row with the copy is the row that would have been saved', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const value = (depth = 0): unknown =>
      [
        () => random(5),
        () => `text ${random(9)}`,
        () => null,
        () => undefined,
        () => random(2) === 1,
        () => Array.from({ length: random(3) }, () => value(2)),
        () => (depth > 1 ? 1 : { x: value(depth + 1), y: value(depth + 1) }),
      ][random(7)]!();
    const records = () => {
      const ids = ['a', 'b', 'c', 'd', 'e'].filter(() => random(3) > 0);
      ids.sort(() => random(3) - 1);
      if (random(12) === 0) ids.push(ids[0] ?? 'a');
      return ids.map(id => (random(25) === 0 ? { n: 1 } : { id, n: random(3), more: value() }));
    };
    const tool = (): unknown =>
      random(15) === 0
        ? value()
        : Object.fromEntries(
            ['list', 'other', 'p', 'q'].map(key => [key, key === 'list' || random(4) === 0 ? records() : value()])
          );
    const tools = () =>
      Object.fromEntries(['scene', 'day', 'cut'].filter(() => random(6) > 0).map(name => [name, tool()]));
    for (let round = 0; round < 5000; round += 1) {
      const stored = row(1, tools());
      const next = tools();
      // Mostly small edits: some tools, and some of their fields, as they were.
      for (const [name, was] of Object.entries(stored.tools)) {
        if (random(2)) next[name] = was;
        else if (was && typeof was === 'object' && next[name] && typeof next[name] === 'object')
          next[name] = { ...was, list: (next[name] as Record<string, unknown>).list };
      }
      const now = row(2, next);
      const change = edit(stored, now);
      const once = withToolsEdit(plain(stored), change);
      assert.deepEqual(plain(once), plain(now), `round ${round}`);
      assert.deepEqual(plain(withToolsEdit(once, change)), plain(now), `round ${round}, twice`);
      assert.deepEqual(toolsMissingEdit(once, change), []);
      // Whichever of this page's saves landed, the edit makes the same row of it.
      const sent = row(1.5, tools());
      const either = readToolsEdit(plain(toolsEditOf(stored, now, [sent])))!;
      for (const landed of [stored, sent, now])
        assert.deepEqual(plain(withToolsEdit(landed, either)), plain(now), `round ${round}, sent`);
      // Read back twice onto another tab's row: the same as once.
      const other = row(1, tools());
      const merged = withToolsEdit(other, change);
      assert.deepEqual(plain(withToolsEdit(merged, change)), plain(merged), `round ${round}, other`);
    }
  });
});
