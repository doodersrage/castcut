/**
 * Can the picture check run here (are its model's files in place)? Said with what waits for it.
 * The last answer is kept, for the callers that can't wait for one.
 */

let notReady = false;
let testAnswer: boolean | null = null;

/** Tests: what the check answers (null: the real one). */
export function setPictureCheckReadyForTests(ready: boolean | null): void {
  testAnswer = ready;
  notReady = ready === false;
}

/** Ask again, and keep the answer. Never throws: one that can't be had keeps the last. */
export async function refreshPictureCheckReady(): Promise<void> {
  if (testAnswer !== null) return;
  try {
    const { nudityModelStatus } = await import('./nudity-classifier-server');
    const { state } = await nudityModelStatus();
    notReady = state === 'missing' || state === 'mismatch' || state === 'fetching';
  } catch {
    // only the words follow it
  }
}

/** The last answer: its model isn't ready. */
export function pictureCheckNotReady(): boolean {
  return notReady;
}

/** Said after what waits for the picture check when the check can't run here. */
export const PICTURE_CHECK_NOT_READY_NOTE =
  'The picture check can’t run yet: Heal & ready shows what it needs.';

/** `message`, with why nothing is being checked when the check can't run. */
export function withPictureCheckState(message: string): string {
  return message && notReady ? `${message} ${PICTURE_CHECK_NOT_READY_NOTE}` : message;
}
