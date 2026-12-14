/**
 * Whether this tab is doing work that leaving the page would stop: a run rendering in this tab
 * (useSceneRun's loop; a run from before every run went to the server). Leaving the page stops
 * it, and it shows as paused when the page opens again (useSceneRun's reload check). A note's
 * link to another page (NoteText) opens in a new tab while the page is held.
 */
let holds = 0;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** Hold the page; call the returned function to let go (once). */
export function holdPage(): () => void {
  holds += 1;
  changed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    changed();
  };
}

export function pageIsHeld(): boolean {
  return holds > 0;
}

export function subscribePageHold(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
