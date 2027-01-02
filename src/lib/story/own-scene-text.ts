/** Typed in Story's write-in box and not sent, by story: kept while the box is away. Per page. */
let unsent: Readonly<Record<string, string>> = {};
const listeners = new Set<() => void>();

export const unsentSceneText = (storyId: string): string => unsent[storyId] ?? '';

export function subscribeUnsentSceneText(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function keepUnsentSceneText(storyId: string, text: string): void {
  unsent = { ...unsent, [storyId]: text };
  listeners.forEach(listener => listener());
}

/** The open story was saved for the first time and has its id now: what was typed goes with it. */
export function giveUnsentSceneTextItsStory(storyId: string): void {
  const text = unsentSceneText('');
  if (!text) return;
  keepUnsentSceneText('', '');
  keepUnsentSceneText(storyId, text);
}
