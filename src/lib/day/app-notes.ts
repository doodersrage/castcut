/**
 * The notes the app writes on a Short's board itself (a starter's, a new short's, a new outfit's):
 * not the player's work. The one list for the starter's question (play/starter.ts) and for Short's
 * ask about its notes (short-scene-switches.ts). Pure; client and server.
 */

export const STARTER_DAY_NOTE =
  'Starter day — Look & Outfit skipped. Queue stills (or use demo stills), then Cut film.';
export const NEW_OUTFIT_DAY_NOTE =
  'Same short · new outfit — pick a new Outfit, then Continue to Short.';
export const NEW_DAY_NOTE = 'Same look · new short — queue fresh stills, then Cut film.';
export const themeDayNote = (label: string) => `${label} day — queue fresh stills, then Cut film.`;

/** The same notes as earlier versions worded them, still stored on boards made then. */
const OLD_APP_DAY_NOTES: readonly string[] = [
  'Same Day · new outfit — pick a new Outfit, then Continue to Day.',
  'Same look · new Day — queue fresh stills, then Cut film.',
  'Starter day — queue stills, then Cut film. Outfit step is optional.',
];

/**
 * The starter Look's text as notes: all of it (lookPackNotes), and what Outfit takes of it
 * (lookPackOutfitNotes); app-notes.test.ts checks both match. If the starter Look is reworded, add
 * its new text here and keep this one: boards made before still store it.
 */
const STARTER_LOOK_NOTES: readonly string[] = [
  [
    'a quiet day-in-the-life film for one Cast lead',
    'natural candid framing, subject clear, environment readable',
    'mood: warm natural light, soft everyday documentary feel',
    'lighting: soft morning window light · golden-hour rim at dusk',
    'palette: warm neutrals, denim, soft contrast',
    'style: candid stills, shallow depth, filmic color',
    'location: lived-in city day — café, commute, home, night street',
  ].join('\n'),
  'style: candid stills, shallow depth, filmic color',
];

/**
 * A board whose notes say its moments are the app's own (today's wordings only). The starter
 * replaces such a board without asking, so this stays narrow: see {@link isAppTextNote}.
 */
export function isAppWrittenDayNote(notes: string): boolean {
  return (
    notes === STARTER_DAY_NOTE ||
    notes === NEW_OUTFIT_DAY_NOTE ||
    notes === NEW_DAY_NOTE ||
    /^.+ day — queue fresh stills, then Cut film\.$/.test(notes)
  );
}

/** Whether `notes` is the starter Look's own text (never replaces Short's own starter note). */
export function isStarterLookNote(notes: unknown): boolean {
  return typeof notes === 'string' && STARTER_LOOK_NOTES.includes(notes.trim());
}

/** Any note the app wrote, in today's wording or an old one, or the starter Look's text. */
export function isAppTextNote(notes: unknown): boolean {
  if (typeof notes !== 'string') return false;
  const text = notes.trim();
  return (
    isAppWrittenDayNote(text) ||
    OLD_APP_DAY_NOTES.includes(text) ||
    STARTER_LOOK_NOTES.includes(text)
  );
}
