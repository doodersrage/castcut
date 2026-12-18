/**
 * The Undo for "Start the story over → Keep the bible" (UI2 item 2, review 2026-12-18).
 *
 * The Undo writes the cleared reel back into whichever story is open, and Alt+Shift+Z runs it
 * from anywhere, so a switch to another story (another Cast's session) in the Undo window would
 * have put this reel into that story. The session open at clear time is recorded, and the Undo
 * puts the story back only while that same session is still open; otherwise it says so.
 *
 * Pure — no React, no browser.
 */

export const STORY_START_OVER_UNDO_OTHER_STORY =
  "Couldn't put the story back: another story is open.";

/** True when the story open now is the one that was cleared (no id on both counts as the same). */
export function isSameStorySession(
  clearedOn: string | null | undefined,
  openNow: string | null | undefined
): boolean {
  return (clearedOn?.trim() || '') === (openNow?.trim() || '');
}

/**
 * The Undo for a start-over: `restore` runs only when the session open at Undo time (read then,
 * through `openSession`) is the one recorded at clear time; otherwise `refuse` gets the message.
 */
export function storyStartOverUndo(input: {
  clearedOn: string | null | undefined;
  openSession: () => string | null | undefined;
  restore: () => void;
  refuse: (text: string) => void;
}): () => void {
  const clearedOn = input.clearedOn;
  return () => {
    if (isSameStorySession(clearedOn, input.openSession())) {
      input.restore();
      return;
    }
    input.refuse(STORY_START_OVER_UNDO_OTHER_STORY);
  };
}
