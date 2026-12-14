/**
 * The mood a new Shot starts with (settings-parity audit A5, 2026-12-14): its script's, or its
 * Short's Mix, Playful, Weather and Companions when the script is a Short, else the defaults
 * (Everyday, nobody else, any weather) — its Mood is the script's alone —
 * never the Shot that happens to be open. Before, "New shot", "Make it a Shot" and "Prepare a run"
 * copied the open Shot's working copy, so its Mix, Playful, Weather and Companions (and its Mood,
 * when the script had none) went into unrelated new Shots, which a run then rendered.
 *
 * The script's people win (reviewer, 2026-12-14): its second person and whether others are in
 * frame decide Partner and Companions; the Short's Companions only where the script doesn't say.
 * Pure — the Shot page's three paths read it.
 */
import type { DayToolCache } from '../play/settings';
import { scriptShotCompanions } from './script-shots';

/** The mood fields of a Short (its board, live or parked under its Cast). */
export type ShortMood = Pick<
  DayToolCache,
  'intimatePlayful' | 'intimateMix' | 'dayWeather' | 'allowCompanions'
>;

/**
 * The Short a script is, for its mood: the live board when it is linked to the script for that
 * Cast, else the board parked under the Cast when that one is. Null when the script is no Short.
 */
export function shortMoodOfScript(
  day: Pick<DayToolCache, 'shortLink' | 'parkedDays'> & ShortMood,
  castId: string,
  scriptId: string | undefined
): ShortMood | null {
  const id = scriptId?.trim();
  const cast = castId.trim();
  if (!id || !cast) return null;
  const linked = (link: DayToolCache['shortLink']) => link?.scriptId === id && link.castId === cast;
  if (linked(day.shortLink)) return day;
  const parked = day.parkedDays?.[cast];
  return parked && linked(parked.shortLink) ? parked : null;
}

/** What a script's planned shot says of its people (ShotSceneDraft's fields). */
export type NewShotPeople = {
  /** The script's second person; unset or '': nobody named (an invented stranger, if anyone). */
  partnerCharacterId?: string;
  partnerInFrame?: boolean;
  othersInFrame?: boolean;
};

/**
 * The mood fields for createScene: the Short's Mix, Playful, Weather and Companions (when the
 * script is one), the script's own Mood, and the script's people. With none of them: {} — the defaults.
 */
export function newShotMood(
  input: {
    /** The script's mood (a Short's, or a written episode's). */
    scriptMood?: string;
    /** The script's Short, when it is one ({@link shortMoodOfScript}). */
    short?: ShortMood | null;
    /** The planned shot's people; unset for a Shot made from no script. */
    people?: NewShotPeople;
  } = {}
): Record<string, unknown> {
  const { short, people } = input;
  const scriptMood = input.scriptMood?.trim();
  return {
    // Not the Short's Mood: only the script's (as before). Which moments an Intimate Short makes
    // intimate is its own rule (5B), not a copy onto every new Shot.
    ...(short
      ? {
          intimatePlayful: short.intimatePlayful,
          intimateMix: short.intimateMix,
          dayWeather: short.dayWeather,
          allowCompanions: short.allowCompanions,
        }
      : {}),
    ...(scriptMood ? { dayMood: scriptMood } : {}),
    ...(people
      ? {
          // The script's second person, else nobody named (an invented stranger).
          partnerCharacterId: people.partnerCharacterId ?? '',
          ...scriptShotCompanions(
            people.partnerCharacterId,
            people.partnerInFrame,
            people.othersInFrame
          ),
        }
      : {}),
  };
}
