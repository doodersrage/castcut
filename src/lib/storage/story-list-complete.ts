/**
 * Whether this browser's story list has every story the server has: this page's startup load has
 * finished, the list was not full then or since (it keeps 24, the server all), and nothing has
 * replaced it since (a backup). Story then needn't ask the server before a first scene.
 * Per page: a new page starts with "not known".
 */
const FULL = 24;
let complete = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  complete = next;
  for (const listener of listeners) listener();
}

/** The startup load is done and left `count` stories here (0 when there is no server storage). */
export function noteStoryListLoaded(count: number): void {
  set(count < FULL);
}

/** The list was replaced, or is full and may drop one: it may lack a story the server has. */
export function noteStoryListPartial(): void {
  set(false);
}

export function isStoryListComplete(): boolean {
  return complete;
}

export function subscribeStoryList(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
