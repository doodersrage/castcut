/**
 * What a Story hand says when built-in cards stand in for the writer's (no silent fallbacks).
 * The /api/roleplay `scenes` reply carries `fallback: { cards, of, reason }`; every path that
 * deals a hand (a re-roll, the hand after a played card, the first hand after the bible) says it
 * the same way. Before 2026-12-10 only a re-roll did: the other two dealt built-in cards unsaid.
 */
import type { RoleplayScene } from './roleplay';

export type RoleplayHandFallback = { cards: number; of: number; reason: string };

/** The note, tied to the hand it was dealt with (a later hand drops it). */
export type RoleplayHandNote = { ids: string; text: string };

/** The hand's identity: its card ids in order. */
export function roleplayHandIds(hand: readonly RoleplayScene[]): string {
  return hand.map(scene => scene.id).join('|');
}

/** The note for a dealt hand, or null when every card is the writer's. */
export function roleplayHandNote(
  hand: readonly RoleplayScene[],
  fallback: RoleplayHandFallback | null | undefined,
  /** The story's facts couldn't be written at the pick before this hand (Story item 5). */
  options?: { factsMissing?: boolean }
): RoleplayHandNote | null {
  if (hand.length === 0) return null;
  const builtIn = fallback && fallback.cards > 0 ? fallback : null;
  const count = builtIn
    ? builtIn.cards === builtIn.of
      ? `all ${builtIn.of}`
      : `${builtIn.cards} of ${builtIn.of}`
    : '';
  const text = [
    builtIn ? `Built-in cards: ${count}, not the LLM’s — ${builtIn.reason}.` : '',
    options?.factsMissing
      ? 'The story facts couldn’t be updated, so these cards were written from the scenes alone.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return text ? { ids: roleplayHandIds(hand), text } : null;
}

/** The note to show with the hand on screen: only the one dealt with this very hand. */
export function roleplayHandNoteFor(
  hand: readonly RoleplayScene[],
  note: RoleplayHandNote | null
): string | null {
  return note && note.ids === roleplayHandIds(hand) ? note.text : null;
}
