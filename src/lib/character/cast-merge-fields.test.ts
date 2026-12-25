/** The Cast's merge rules held against the code they describe (#644), and the parts' names. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CAST_MARKS_MAX } from '../cast/marks';
import { CAST_PROPS_MAX } from '../cast/props';
import { CAST_WARDROBE_MAX } from '../cast/wardrobe';
import {
  ACTIVE_LOOK_FIELDS,
  CAST_MERGE_RULES,
  castPartName,
  castPartText,
  DEFAULT_LOOK_AT,
  defaultLookId,
} from './cast-merge-fields';
import { MOOD_BOARD_MAX } from './mood-board';
import { applyLookFields, looksOf, MAX_LOOK_PACKS, MAX_LOOKS, type CharacterRecord } from './os';

const cast: CharacterRecord = { id: 'c', name: 'Wren', version: 1, updatedAt: 5 };

describe('the Cast merge rules', () => {
  it('name every field copied up from the active look', () => {
    const copied = Object.keys(
      applyLookFields({} as CharacterRecord, { id: 'l', name: 'Day', createdAt: 1 })
    );
    assert.deepEqual(copied.sort(), [...ACTIVE_LOOK_FIELDS, 'activeLookId'].sort());
  });

  it('have the lists’ own limits', () => {
    const max = (field: string) => CAST_MERGE_RULES.lists[field]!.max;
    assert.deepEqual(
      ['looks', 'lookPacks', 'marks', 'props', 'moodBoard', 'wardrobe'].map(max),
      [MAX_LOOKS, MAX_LOOK_PACKS, CAST_MARKS_MAX, CAST_PROPS_MAX, MOOD_BOARD_MAX, CAST_WARDROBE_MAX]
    );
  });

  it('a Cast without looks has the same one on every read, in every browser', () => {
    const [look] = looksOf({ ...cast, descriptor: 'short hair' });
    assert.deepEqual(looksOf({ ...cast, descriptor: 'short hair' }), [look]);
    assert.deepEqual([look!.id, look!.createdAt], [defaultLookId('c'), DEFAULT_LOOK_AT]);
    assert.equal(look!.descriptor, 'short hair');
  });
});

describe('what the question calls a part', () => {
  const record = {
    looks: [{ id: 'l1', name: 'Summer' }],
    marks: [{ id: 'm1', what: 'thin scar' }],
    activeLookId: 'l1',
  };
  it('names fields, and list entries by their own name', () => {
    const name = (...path: string[]) =>
      castPartName(path, [undefined, record], id => (id === 'c2' ? 'Rook' : undefined));
    assert.equal(name('bio', 'personality'), 'personality');
    assert.equal(name('looks', 'l1'), 'look "Summer"');
    assert.equal(name('looks', 'l1', 'plate'), 'look "Summer"');
    assert.equal(name('looks', 'l1', 'descriptor'), 'look "Summer" description');
    assert.equal(name('marks', 'm1'), 'mark "thin scar"');
    assert.equal(name('relationships', 'c2'), 'relationship with "Rook"');
    assert.equal(name('someNewField'), 'some new field');
  });
  it('quotes text, and has none for what isn’t text', () => {
    assert.equal(castPartText(['bio', 'personality'], 'dry'), 'dry');
    assert.equal(castPartText(['bio', 'personality'], undefined), '');
    assert.equal(castPartText(['name'], { name: 'Wren', characterName: 'Wren' }), 'Wren');
    assert.equal(castPartText(['activeLookId'], 'l1', record), 'Summer');
    assert.equal(castPartText(['marks'], record.marks), 'thin scar');
    assert.equal(castPartText(['marks', 'm1'], record.marks[0]), null);
    assert.equal(castPartText(['voice'], { url: '/a.wav' }), null);
  });
});
