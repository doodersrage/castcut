import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isSameStorySession,
  STORY_START_OVER_UNDO_OTHER_STORY,
  storyStartOverUndo,
} from './start-over-undo';

function run(
  clearedOn: string | undefined,
  openAtUndo: string | undefined,
  storedAtUndo: string | undefined = openAtUndo
) {
  const calls: string[] = [];
  let open = clearedOn;
  let stored = clearedOn;
  const undo = storyStartOverUndo({
    clearedOn,
    openSessions: () => [open, stored],
    restore: () => calls.push('restore'),
    refuse: text => calls.push(`refuse:${text}`),
  });
  // The session is read when Undo runs, not when the notice is made.
  open = openAtUndo;
  stored = storedAtUndo;
  undo();
  return calls;
}

describe('Story start-over Undo checks the open session (review 2026-12-18)', () => {
  it('puts the story back while the same session is open', () => {
    assert.deepEqual(run('roleplay-a', 'roleplay-a'), ['restore']);
  });

  it('refuses when the cleared story had no id, even if the open one has none either', () => {
    assert.deepEqual(run(undefined, undefined), [`refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`]);
  });

  it('refuses with the message when another story is open, and writes nothing', () => {
    assert.deepEqual(run('roleplay-a', 'roleplay-b'), [`refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`]);
    assert.deepEqual(run('roleplay-a', undefined), [`refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`]);
    assert.deepEqual(run(undefined, 'roleplay-b'), [`refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`]);
    assert.equal(STORY_START_OVER_UNDO_OTHER_STORY, "Couldn't put the story back: another story is open.");
  });

  it('refuses when the page ref is stale but the stored session moved (Story left, Undo by key)', () => {
    // After Story unmounts its ref stops updating; the stored session is what is open.
    assert.deepEqual(run('roleplay-a', 'roleplay-a', 'roleplay-b'), [
      `refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`,
    ]);
    // And the ref, ahead of the store, catches a switch the store has not got yet.
    assert.deepEqual(run('roleplay-a', 'roleplay-b', 'roleplay-a'), [
      `refuse:${STORY_START_OVER_UNDO_OTHER_STORY}`,
    ]);
  });

  it('compares trimmed ids', () => {
    assert.equal(isSameStorySession(' roleplay-a ', 'roleplay-a'), true);
    assert.equal(isSameStorySession('', undefined), false);
    assert.equal(isSameStorySession('roleplay-a', 'roleplay-b'), false);
  });
});
