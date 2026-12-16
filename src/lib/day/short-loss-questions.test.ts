import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '@/lib/app/loss-question';
import {
  backToBeatQuestion,
  CLEAR_SKETCH_QUESTION,
  forgetWriterEditsQuestion,
  letGoSetAsideQuestion,
  newOutlineQuestion,
  removePosePackQuestion,
  takeOutSceneQuestion,
} from './short-loss-questions';

const title = (input: Parameters<typeof lossQuestion>[0] | null) =>
  input ? lossQuestion(input).title : null;

describe('Short: the question before a step that loses work names what and how many', () => {
  it('Remove pack names the pack, and says the moments keep their poses', () => {
    const q = removePosePackQuestion('Beach day');
    assert.equal(title(q), 'Delete the pose pack “Beach day” from My packs?');
    assert.equal(lossQuestion(q).body, 'The moments keep their poses.');
  });

  it('Forget them counts the edits; nothing to forget asks nothing', () => {
    assert.equal(title(forgetWriterEditsQuestion(3)), 'Forget your last 3 edits the writer learns from?');
    assert.equal(title(forgetWriterEditsQuestion(1)), 'Forget your last 1 edit the writer learns from?');
    assert.equal(forgetWriterEditsQuestion(0), null);
  });

  it('A new outline counts the written scenes it replaces; none written asks nothing', () => {
    assert.equal(title(newOutlineQuestion(4)), 'Write a new outline and lose the 4 scenes written so far?');
    assert.equal(newOutlineQuestion(0), null);
  });

  it('Taking out a scene names it and counts the written scenes from it on', () => {
    assert.equal(
      title(takeOutSceneQuestion(1, 'The diner', 4)),
      'Take out scene 2 “The diner” and the 3 scenes written from it on?'
    );
    assert.equal(title(takeOutSceneQuestion(4, '', 2)), 'Take out scene 5?');
  });

  it('Back to the beat asks only when a direction was typed', () => {
    assert.equal(title(backToBeatQuestion('She runs')), 'Go back to the beat and lose the direction you typed?');
    assert.equal(backToBeatQuestion('  '), null);
  });

  it('Keep this one and sketch Clear name what goes (asked only when notices are off)', () => {
    assert.equal(title(letGoSetAsideQuestion(6)), 'Let go of the short you had (6 stills)?');
    assert.equal(title(CLEAR_SKETCH_QUESTION), 'Clear your drawing?');
  });
});
