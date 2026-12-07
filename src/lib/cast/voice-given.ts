/**
 * Voices given before a run (stage 1, 2026-12-07): when the episode autopilot makes the Cast and
 * starts the run, each Cast member in the script who speaks and has no kept voice is given the
 * base voice Cut would give them (film/base-voices-client.ts), so their talking clips and their
 * read lines speak in the same voice. Anyone with a kept voice — auditioned, recorded or a base
 * voice already — is left as they are.
 *
 * A member whose talking clips were made before, without a voice (each picked its own), gets a
 * note on their Cast record: "Voice given on <date> for <script>. Clips made before this may sound
 * different." Pure.
 */
import type { CastVoiceGivenNote, CharacterRecord } from '../character/os';
import { stillLineOf } from '../film/still-lines';

type Member = Pick<CharacterRecord, 'id' | 'name' | 'voice'>;

/** A kept voice (castVoiceOf's rule: a sample named). */
const hasVoice = (member: Member) => Boolean(member.voice?.sample?.trim());

/**
 * Who the run gives a voice: the script's confirmed speakers (Cast ids, in order, once each) who
 * have a Cast record and no kept voice. Anyone with a kept voice is never in it.
 */
export function membersToVoice<M extends Member>(
  speakerIds: readonly (string | null | undefined)[],
  lookup: (id: string) => M | undefined
): M[] {
  const seen = new Set<string>();
  const out: M[] = [];
  for (const raw of speakerIds) {
    const id = raw?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const member = lookup(id);
    if (member && !hasVoice(member)) out.push(member);
  }
  return out;
}

/** The Scene fields that say who speaks in it, and its takes' clips. */
export type SceneWithClips = {
  castId: string;
  name?: string;
  slot: { line?: string; sceneHints?: string };
  takes: ReadonlyArray<{ clipUrl?: string; at: number }>;
};

/**
 * Whether `member` speaks in a talking clip made before `before`: a Scene take with a clip, made
 * before then, whose Scene's line is theirs — the lead's line in their own Scene, or a line given
 * to their name ("Rob says: “…”") in anyone's, as Cut reads them (cut-lines.ts). Called for a
 * member with no voice until now, so those clips were made without one.
 */
export function spokeInClipsBefore(
  member: Pick<CharacterRecord, 'id' | 'name'>,
  scenes: readonly SceneWithClips[],
  before: number
): boolean {
  const name = member.name.trim().toLowerCase();
  return scenes.some(scene => {
    if (!scene.takes.some(take => Boolean(take.clipUrl?.trim()) && take.at < before)) return false;
    const said = stillLineOf({
      kind: 'still',
      ...(scene.slot.line?.trim() ? { stillLine: scene.slot.line.trim() } : {}),
      caption: scene.slot.sceneHints?.trim() || scene.name || '',
    });
    if (!said) return false;
    return said.speaker.lead
      ? scene.castId === member.id
      : Boolean(name) && said.speaker.name.toLowerCase() === name;
  });
}

/** The note kept on a member given a voice who had clips made without one; null otherwise. */
export function voiceGivenNoteFor(input: {
  member: Pick<CharacterRecord, 'id' | 'name'>;
  scenes: readonly SceneWithClips[];
  at: number;
  script: { id?: string; name: string };
}): CastVoiceGivenNote | null {
  if (!spokeInClipsBefore(input.member, input.scenes, input.at)) return null;
  const scriptName = input.script.name.trim().slice(0, 120) || 'a script';
  return {
    at: input.at,
    scriptName,
    ...(input.script.id?.trim() ? { scriptId: input.script.id.trim() } : {}),
  };
}

/** What the Cast page says: "Voice given on 7 Dec 2026 for The Spare Key. Clips made …". */
export function voiceGivenNoteText(note: CastVoiceGivenNote, locale?: string): string {
  const date = new Date(note.at).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return `Voice given on ${date} for ${note.scriptName}. Clips made before this may sound different.`;
}

/**
 * Whether the run waits on the voices before it starts: only when someone was just given a voice
 * AND the run makes talking clips — its Animate is "the shots with a line" or "every shot"
 * (episode-autopilot.ts `animate` 'lines' | 'all'), both of which animate the shots that have a
 * line, and a clip speaks in the kept voice. A stills-only run ('none') starts straight away: its
 * lines are only read, and a voice changed before the cut is read again (its key names the voice).
 */
export function voicesWaitBeforeRun(input: {
  animate: 'none' | 'lines' | 'all';
  given: number;
}): boolean {
  return input.given > 0 && input.animate !== 'none';
}
