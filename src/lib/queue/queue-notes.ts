/**
 * What the server's queue changed in a job's graph that its take should say (ComfyQueueResult
 * `queueNotes`: a picture past the edit encoder's inputs, sent as a reference latent only or left
 * out), held by prompt id from the queue answer until the job's Gallery entry is registered
 * (registerComfyGalleryJob) — so every page that queues through /api/comfyui records them.
 */
const pending = new Map<string, string[]>();
const LIMIT = 200;

export function rememberQueueNotes(promptId: string, notes: readonly string[]): void {
  const id = promptId.trim();
  if (!id || notes.length === 0) return;
  pending.set(id, [...notes]);
  while (pending.size > LIMIT) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

/** The notes queued with this prompt id, once (taken off the list). */
export function takeQueueNotes(promptId: string | undefined): string[] | undefined {
  const id = promptId?.trim();
  if (!id) return undefined;
  const notes = pending.get(id);
  pending.delete(id);
  return notes;
}
