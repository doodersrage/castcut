'use client';

/**
 * Every starter film button starts here (report 2026-12-10, the owner's choice A 2026-12-11):
 * when the starter would replace real work — a Short board with stills, notes or a short, or a
 * mood board with something on it — it asks first and names what would go. Cancel changes
 * nothing. With nothing to lose (a first run, an empty board) it starts as before, unasked.
 */
import { confirmAction } from '@/components/ui/ConfirmDialog';
import {
  startStarterPlayFilm,
  starterReplaceQuestion,
  starterWouldReplaceNow,
  type PlayStarterResult,
} from '@/lib/play/starter';

/** The starter film, asked first when it would replace work. Null: the player said Cancel. */
export async function startStarterFilmAsking(
  input?: Parameters<typeof startStarterPlayFilm>[0]
): Promise<PlayStarterResult | null> {
  const list = starterWouldReplaceNow();
  if (list) {
    const question = starterReplaceQuestion(list);
    const go = await confirmAction({
      ...question,
      tone: 'danger',
      testId: 'starter-replace-confirm',
    });
    if (!go) return null;
  }
  return startStarterPlayFilm(input);
}
