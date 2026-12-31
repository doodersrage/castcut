import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '@/lib/app/loss-question';
import {
  backToBeatQuestion,
  CLEAR_END_POSE_QUESTION,
  CLEAR_SKETCH_QUESTION,
  CLEARED_END_POSE_NOTICE,
  letGoWaitingEpisodeQuestion,
  setAsideUndoTarget,
  forgetWriterEditsQuestion,
  letGoSetAsideQuestion,
  newOutlineQuestion,
  removePosePackQuestion,
  takeOutSceneQuestion,
  updatePosePackQuestion,
} from './short-loss-questions';

const title = (input: Parameters<typeof lossQuestion>[0] | null) =>
  input ? lossQuestion(input).title : null;

describe('Short: the question before a step that loses work names what and how many', () => {
  it('Remove pack names the pack, and says the moments keep their poses', () => {
    const q = removePosePackQuestion('Beach day');
    assert.equal(title(q), 'Delete the pose pack “Beach day” from My packs?');
    assert.equal(lossQuestion(q).body, 'The moments keep their poses.');
  });

  it('Update pack names the pack whose poses go', () => {
    assert.equal(
      title(updatePosePackQuestion('Beach day')),
      'Replace the poses in “Beach day” with this short’s poses?'
    );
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

  it('Taking out a scene names it and the written scenes it loses, by number', () => {
    assert.equal(
      title(takeOutSceneQuestion(1, 'The diner', 4)),
      'Take out scene 2 “The diner” and lose the writing of scenes 2 to 4 (3 scenes)?'
    );
    assert.equal(
      title(takeOutSceneQuestion(3, '', 4)),
      'Take out scene 4 and lose the writing of scene 4?'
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

  it('Don’t make it on a waiting autopilot names the episode it drops', () => {
    const q = letGoWaitingEpisodeQuestion('The diner');
    assert.equal(title(q), 'Let go of the episode “The diner” (it isn’t kept as a script)?');
    assert.equal(q.kept, 'Nothing was rendered.');
    assert.equal(q.confirmLabel, 'Let it go');
  });

  it('Clearing the end pose asks only when notices are off, and says what it did', () => {
    assert.equal(title(CLEAR_END_POSE_QUESTION), 'Clear the end pose?');
    assert.equal(CLEARED_END_POSE_NOTICE, 'Cleared the end pose');
  });

  it('Keep this one’s Undo puts the short back only when nothing newer was set aside', () => {
    const letGo = { id: 'old' };
    assert.equal(setAsideUndoTarget(undefined, letGo), 'restore');
    assert.equal(setAsideUndoTarget(letGo, letGo), 'restore');
    assert.equal(setAsideUndoTarget({ id: 'newer' }, letGo), 'newer');
  });
});
