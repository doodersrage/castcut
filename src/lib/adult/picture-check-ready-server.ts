/**
 * Can the picture check run here (are its model's files in place)? Said with what waits for it.
 * The last answer is kept, for the callers that can't wait for one.
 */

import { ADULT_NO_MODEL_NOTE, adultModelMissing } from './adult-check-model-server';
import { olderPicturesStatus } from './older-pictures-check-server';
import { PICTURE_CHECK_NOT_READY_NOTE } from './untraced-waiting';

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

/** `message`, with why nothing is being checked when the check can't run. */
export function withPictureCheckState(message: string): string {
  const note = checkStateNote();
  return message && note ? `${message} ${note}` : message;
}

/** Why what waits isn't checked now, or only later; '' for nothing to say. */
export function checkStateNote(): string {
  if (notReady) return PICTURE_CHECK_NOT_READY_NOTE;
  if (adultModelMissing()) return ADULT_NO_MODEL_NOTE;
  const { state, checked, total } = olderPicturesStatus();
  if (state === 'off' || state === 'done' || checked >= total) return '';
  const [done, all] = [checked, total].map(count => count.toLocaleString('en-US'));
  return `Older pictures are being checked while ComfyUI is idle: ${done} of ${all} so far.`;
}
