'use client';

/**
 * Every starter film button starts here (report 2026-12-10, the owner's choice A 2026-12-11):
 * when the starter would replace real work — a Short board with stills, notes or a short, or a
 * mood board with something on it — it asks first and names what would go. Cancel changes
 * nothing. With nothing to lose (a first run, an empty board) it starts as before, unasked.
 */
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { pushAppToast } from '@/lib/app/toast';
import { castFullMessage, castHasRoom, getCharacter } from '@/lib/character/os';
import {
  STARTER_CAST_NAME,
  startStarterPlayFilm,
  starterReplaceQuestion,
  starterWouldReplaceNow,
  type PlayStarterResult,
} from '@/lib/play/starter';

// The question is open: a second click (a double click) is ignored, so two never stack.
let asking = false;

/**
 * The starter film, asked first when it would replace work. Null: the player said Cancel, or
 * the question was already open, or the Cast is full.
 */
export async function startStarterFilmAsking(
  input?: Parameters<typeof startStarterPlayFilm>[0]
): Promise<PlayStarterResult | null> {
  if (asking) return null;
  // It makes a Cast when none is given: refused before anything on the board is replaced.
  if (!getCharacter(input?.existingCharacterId) && !castHasRoom()) {
    pushAppToast({
      text: castFullMessage(input?.name?.trim() || STARTER_CAST_NAME),
      tone: 'warning',
      ttlMs: 0,
    });
    return null;
  }
  const list = starterWouldReplaceNow();
  if (list) {
    asking = true;
    try {
      const go = await confirmAction({
        ...starterReplaceQuestion(list),
        tone: 'danger',
        testId: 'starter-replace-confirm',
      });
      if (!go) return null;
    } finally {
      asking = false;
    }
  }
  return startStarterPlayFilm(input);
}
