/**
 * #618: a run keeps its first 12 notes; the rest went without a word. The list now ends with how
 * many more there were, read back from that line, so a run saved cut keeps saying it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeSceneRun, RUN_PLAN_NOTES_MAX } from './scene-run';

const notes = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => `Note ${from + i}.`);
const more = (words: string) => `No room for ${words} here: a run keeps its first 12.`;
/** A run as saved, read back: twice, as the page reads one it saved. */
const read = (planNotes: unknown) => {
  const once = normalizeSceneRun({ id: 'r', castId: 'c', items: [], planNotes })!;
  const again = normalizeSceneRun(JSON.parse(JSON.stringify(once)))!;
  assert.deepEqual(again.planNotes, once.planNotes, 'read again: the same');
  return once.planNotes;
};

describe('a run with more notes than it keeps (#618)', () => {
  it('12 notes, or fewer, or none: as before', () => {
    assert.equal(RUN_PLAN_NOTES_MAX, 12);
    assert.deepEqual(read(notes(12)), notes(12));
    assert.deepEqual(read(notes(1)), notes(1));
    assert.equal(read([]), undefined);
    assert.equal(read(undefined), undefined);
  });

  it('13: the first 12, and one line saying one more', () => {
    assert.deepEqual(read(notes(13)), [...notes(12), more('1 more note')]);
  });

  it('15: three more', () => {
    assert.deepEqual(read(notes(15)), [...notes(12), more('3 more notes')]);
  });

  it('a cut run that gets notes, first or last: they are counted, and the line stays last', () => {
    const cut = read(notes(13))!;
    assert.deepEqual(read([...cut, 'A late note.']), [...notes(12), more('2 more notes')]);
    assert.deepEqual(read(['Held: 1 take.', ...cut]), [
      'Held: 1 take.',
      ...notes(11),
      more('2 more notes'),
    ]);
  });

  it('a cut run that loses a note still says what went', () => {
    const cut = read(notes(13))!;
    assert.deepEqual(read(cut.slice(1)), [...notes(11, 2), more('1 more note')]);
  });

  it('what isn’t a note is neither kept nor counted', () => {
    assert.deepEqual(read([3, '', ...notes(12), null, '  ']), notes(12));
  });
});
