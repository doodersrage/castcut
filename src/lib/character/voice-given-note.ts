/**
 * A Cast record's `voiceGivenNote` (Play: cast/voice-given.ts sets it): a voice was given to them
 * before a run when talking clips of theirs had been made without one. Kept here, beside the
 * record's other normalisers, so the record can be read back without Play code.
 */

/** "Voice given on <date> for <script>. Clips made before this may sound different." */
export type CastVoiceGivenNote = {
  /** When the voice was given (ms). */
  at: number;
  /** The script whose run it was given for, as named then. */
  scriptName: string;
  scriptId?: string;
};

/** The stored note, read back: malformed or missing → undefined. */
export function normalizeCastVoiceGivenNote(raw: unknown): CastVoiceGivenNote | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const note = raw as Record<string, unknown>;
  const at = typeof note.at === 'number' && Number.isFinite(note.at) && note.at > 0 ? note.at : 0;
  const scriptName =
    typeof note.scriptName === 'string' ? note.scriptName.trim().slice(0, 120) : '';
  if (!at || !scriptName) return undefined;
  const scriptId = typeof note.scriptId === 'string' ? note.scriptId.trim().slice(0, 80) : '';
  return { at, scriptName, ...(scriptId ? { scriptId } : {}) };
}
