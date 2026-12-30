/**
 * Does the adult check have a vision model to ask? What waits only because it has none is said in
 * one notice with the number of pictures, and with every message about a picture that waits. The
 * notice is the record of it: it goes away when a model answers again, and what waits is asked again
 * (the next time it is used, or by the check of the older pictures).
 */

import { getStudioDb } from '@/lib/sqlite/studio-db';
import { hasServerNotice, setNumberedNotice } from '@/lib/sqlite/server-notices';

export const ADULT_NO_MODEL_KEY = 'adult-check-no-model:';

/** Said after what waits. */
export const ADULT_NO_MODEL_NOTE =
  'The adult check needs a vision model, and none answered. Load or choose one in Settings, ' +
  'then try again. You can still use it in Castcut.';
/** The same, of one picture. */
export const ADULT_NO_MODEL_PICTURE =
  'This picture is waiting for the adult check. That check needs a vision model, and none ' +
  'answered. Load or choose one in Settings, then try again. You can still use it in Castcut.';

const COULD_NOT_RUN = 'the adult check could not run';

/** Does this stored reason say that no model answered? */
export const noModelAnswered = (reason: string | null | undefined): boolean =>
  reason?.includes(COULD_NOT_RUN) === true;

/** How soon a picture no model answered about is asked about again, when it is used. */
export const NO_MODEL_RETRY_MS = 30_000;

/** How many pictures wait for that reason, by content. */
function waitingForModel(): number {
  const row = getStudioDb()
    .prepare(
      `SELECT COUNT(DISTINCT sha256) AS n FROM comfy_file_checks
       WHERE state = 'pending' AND instr(reason, ?) > 0`
    )
    .get(COULD_NOT_RUN) as { n: number };
  return row.n;
}

let silent = 0;
/** How many checks ended without a word from a model. */
export const adultModelSilences = (): number => silent;

/** On globalThis: the pass that started with the server and the routes each have their own copy. */
const heard = ((
  globalThis as { __castcutAdultReplies?: { count: number } }
).__castcutAdultReplies ??= { count: 0 });
/** A model replied to one question, whatever it said. */
export const noteAdultReply = (): void => void (heard.count += 1);
/** How many replies came since the start, to any check. */
export const adultModelReplies = (): number => heard.count;

/** A check has asked, and its answer is kept. No model replied: say what waits; else take it back. */
export function noteAdultModel(answered: boolean): void {
  if (!answered) silent += 1;
  try {
    if (answered) {
      if (hasServerNotice(ADULT_NO_MODEL_KEY)) setNumberedNotice(ADULT_NO_MODEL_KEY, null);
      return;
    }
    const count = waitingForModel();
    const one = count === 1;
    setNumberedNotice(
      ADULT_NO_MODEL_KEY,
      count === 0
        ? null
        : {
            key: `${ADULT_NO_MODEL_KEY}${count}`,
            title: `${count} ${one ? 'picture waits' : 'pictures wait'} for the adult check`,
            body:
              'That check needs a vision model, and none answered. Load or choose one in ' +
              `Settings, then try again. You can still use ${one ? 'it' : 'them'} in Castcut.`,
            tone: 'danger',
          }
    );
  } catch (error) {
    console.error('[adult-check] what waits for a vision model was not counted:', error);
  }
}

/** Did the last question find no model? Never throws. */
export function adultModelMissing(): boolean {
  try {
    return hasServerNotice(ADULT_NO_MODEL_KEY);
  } catch {
    return false;
  }
}
