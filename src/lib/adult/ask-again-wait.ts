/**
 * How long until something that waits for the adult check is asked about again. After a try no model
 * answered: soon, then less and less often while none does. After any other try (an answer that
 * waits, a reply that says nothing, a file that couldn't be read): the whole wait. Each goes by its
 * own last try, never by another's. In memory only.
 */

import { NO_MODEL_RETRY_MS } from './adult-check-model-server';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

/** `silences`: how many tries in a row, up to the last one, no model answered. */
export const askAgainAfterMs = (silences: number): number =>
  silences > 0
    ? Math.min(NO_MODEL_RETRY_MS * 2 ** (silences - 1), UNTRACED_RETRY_AFTER_MS)
    : UNTRACED_RETRY_AFTER_MS;

export type AskAgainWaits = {
  /** May it be asked about now? */
  due: (id: string) => boolean;
  /** It is asked about from now on: not again before the whole wait, unless `ended` says so. */
  started: (id: string) => void;
  /** That try has ended: did no model answer it? */
  ended: (id: string, noModel: boolean) => void;
  /** Was it `started`, and hasn't `ended`? */
  running: (id: string) => boolean;
  silences: (id: string) => number;
  clear: () => void;
};

/** `max`: more than these are not remembered (all are then forgotten, and may be asked about). */
export function askAgainWaits(max = Infinity): AskAgainWaits {
  const tries = new Map<string, { at: number; silences: number; running: boolean }>();
  const silences = (id: string) => tries.get(id)?.silences ?? 0;
  return {
    silences,
    running: id => tries.get(id)?.running === true,
    due: id => {
      const last = tries.get(id);
      if (!last) return true;
      return Date.now() - last.at >= askAgainAfterMs(last.running ? 0 : last.silences);
    },
    started: id => {
      const before = silences(id);
      if (tries.size >= max) tries.clear();
      tries.set(id, { at: Date.now(), silences: before, running: true });
    },
    ended: (id, noModel) =>
      void tries.set(id, {
        at: Date.now(),
        silences: noModel ? silences(id) + 1 : 0,
        running: false,
      }),
    clear: () => tries.clear(),
  };
}
