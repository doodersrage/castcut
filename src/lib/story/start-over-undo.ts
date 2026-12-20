/**
 * The Undo for "Start the story over → Keep the bible" (UI2 item 2, review 2026-12-18).
 *
 * The Undo writes the cleared reel back into whichever story is open, and Alt+Shift+Z runs it
 * from anywhere, so a switch to another story (another Cast's session) in the Undo window would
 * have put this reel into that story. The session open at clear time is recorded, and the Undo
 * puts the story back only while that same session is still open; otherwise it says so. "Open"
 * is read when Undo runs, from every place that holds it (the page's session ref, which is ahead
 * of the store but stops updating once Story unmounts, and the stored Story settings), and all
 * must still be the cleared session.
 *
 * Pure — no React, no browser.
 */

export const STORY_START_OVER_UNDO_OTHER_STORY =
  "Couldn't put the story back: another story is open.";

/**
 * True when the story open now is the one that was cleared. A story with no id at clear time is
 * never matched: two stories without ids can't be told apart, so Undo refuses rather than write
 * one over the other (review 2026-12-18).
 */
export function isSameStorySession(
  clearedOn: string | null | undefined,
  openNow: string | null | undefined
): boolean {
  const cleared = clearedOn?.trim() || '';
  return Boolean(cleared) && cleared === (openNow?.trim() || '');
}

/**
 * The Undo for a start-over: `restore` runs only when every session reported open at Undo time
 * (read then, through `openSessions`) is the one recorded at clear time; otherwise `refuse` gets
 * the message.
 */
export function storyStartOverUndo(input: {
  clearedOn: string | null | undefined;
  openSessions: () => ReadonlyArray<string | null | undefined>;
  restore: () => void;
  refuse: (text: string) => void;
}): () => void {
  const clearedOn = input.clearedOn;
  return () => {
    if (input.openSessions().every(open => isSameStorySession(clearedOn, open))) {
      input.restore();
      return;
    }
    input.refuse(STORY_START_OVER_UNDO_OTHER_STORY);
  };
}
