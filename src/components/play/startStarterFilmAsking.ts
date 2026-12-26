'use client';

/**
 * Every starter film button starts here (report 2026-12-10, the owner's choice A 2026-12-11):
 * when the starter would replace real work — a Short board with stills, notes or a short, or a
 * mood board with something on it — it asks first and names what would go. Cancel changes
 * nothing. With nothing to lose (a first run, an empty board) it starts as before, unasked.
 */
import { confirmAction } from '@/components/ui/ConfirmDialog';
import {
  openTheirShortQuestion,
  starterOpensTheirShort,
  startStarterPlayFilm,
  starterReplaceQuestion,
  starterWouldReplaceNow,
  type PlayStarterResult,
} from '@/lib/play/starter';

// The question is open: a second click (a double click) is ignored, so two never stack.
let asking = false;

/**
 * The starter film, asked first when it would replace work. Null: the player said Cancel, or
 * the question was already open.
 */
export async function startStarterFilmAsking(
  input?: Parameters<typeof startStarterPlayFilm>[0]
): Promise<PlayStarterResult | null> {
  if (asking) return null;
  const theirs = input?.existingCharacterId;
  const list = starterWouldReplaceNow();
  // (Their own Short opens instead: only what was made with no Cast open is replaced.)
  const question = starterOpensTheirShort(theirs)
    ? openTheirShortQuestion(theirs)
    : list && starterReplaceQuestion(list);
  if (question) {
    asking = true;
    try {
      const go = await confirmAction({
        ...question,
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
