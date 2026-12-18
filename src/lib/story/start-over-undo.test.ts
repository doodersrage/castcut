import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isSameStorySession,
  STORY_START_OVER_UNDO_OTHER_STORY,
  storyStartOverUndo,
} from './start-over-undo';

function run(clearedOn: string | undefined, openAtUndo: string | undefined) {
  const calls: string[] = [];
  let open = clearedOn;
  const undo = storyStartOverUndo({
    clearedOn,
    openSession: () => open,
    restore: () => calls.push('restore'),
    refuse: text => calls.push(`refuse:${text}`),
  });
  // The session is read when Undo runs, not when the notice is made.
  open = openAtUndo;
  undo();
  return calls;
}

describe('Story start-over Undo checks the open session (review 2026-12-18)', () => {
  it('puts the story back while the same session is open', () => {
    assert.deepEqual(run('roleplay-a', 'roleplay-a'), ['restore']);
    assert.deepEqual(run(undefined, undefined), ['restore']);
  });

  it('refuses with the message when another story is open, and writes nothing', () => {
    assert.deepEqual(run('roleplay-a', 'roleplay-b'), [`refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`]);
    assert.deepEqual(run('roleplay-a', undefined), [`refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`]);
    assert.deepEqual(run(undefined, 'roleplay-b'), [`refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`]);
    assert.equal(STORY_START_OVER_UNDO_OTHER_STORY, "Couldn't put the story back: another story is open.");
  });

  it('compares trimmed ids', () => {
    assert.equal(isSameStorySession(' roleplay-a ', 'roleplay-a'), true);
    assert.equal(isSameStorySession('', undefined), true);
    assert.equal(isSameStorySession('roleplay-a', 'roleplay-b'), false);
  });
});
