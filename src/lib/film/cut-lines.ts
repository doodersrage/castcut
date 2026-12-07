/**
 * The lines a cut reads, in whose voice (stage 1, "then the cut", option B): for each shot of a
 * cut, the line it is given — Story narration, a still's line in its speaker's voice, an audio
 * description — the key its read is kept under (film/read-lines.ts, sqlite/read-lines.ts) and the
 * fields POST /api/film/narration takes. Cut's page (useCutRoom cutNow) builds its lists here, and
 * the server builds the lines it reads ahead of a cut here too (cut-ready-server.ts), so a line
 * read ahead is found by the page under the same key. Pure: its inputs are data.
 *
 * A key holds everything the read depends on (the words, the voice, the seed, the delivery): a
 * line edited after it was read ahead has a new key, and the page reads it again.
 */
import type { CastVoice, CharacterRecord } from '../character/os';
import { castVoiceIsBase } from '../cast/voice';
import { lineSoundsCut } from './narration';
import { speakerSeed, stillLineOf, type StillLine } from './still-lines';
import { audioDescriptionLine } from './audio-description';
import type { LineDeliveryAsk } from './line-delivery';

/** One line to read: its key and what the narration route takes (line-read-job-server.ts). */
export type LineToReadOnServer = {
  key: string;
  secsKey?: string;
  input: Record<string, unknown> & { line: string };
};

/** What the lines read from a cut's shot. */
export type CutLineShot = {
  key: string;
  kind?: string;
  title?: string;
  caption?: string;
  spoken?: string;
  stillLine?: string;
  narrationUrl?: string;
};

/** Each key once (the first line given it). */
function uniqueByKey(lines: readonly LineToReadOnServer[]): LineToReadOnServer[] {
  return [...new Map(lines.map(line => [line.key, line])).values()];
}

// ── Narration (Story scenes' written narration) ──────────────────────────────────────────────

/** Where a narration line's read is kept: the narrator's voice and the words. */
export const narrationKeyOf = (line: string, man: boolean): string =>
  `narration:${man ? 'man' : 'woman'}:${line}`;

/** The narration lines to read: `lineOf` gives each shot's line ('' for none). */
export function narrationLinesToRead<S extends CutLineShot>(
  shots: readonly S[],
  lineOf: (shot: S) => string,
  man: boolean
): LineToReadOnServer[] {
  return shots.flatMap(shot => {
    const line = lineOf(shot);
    return line
      ? [{ key: narrationKeyOf(line, man), input: { line, speaker: man ? 'man' : 'woman' } }]
      : [];
  });
}

// ── A still's line in its speaker's voice (Part 19) ──────────────────────────────────────────

/** Who says a line: the lead's record, or the first Cast member of that name. */
export type CutSpeakers = {
  lead: CharacterRecord | undefined;
  /** The Cast in its stored order (the first of a name is the one). */
  people: readonly Pick<CharacterRecord, 'id' | 'name'>[];
  /** A Cast member's record by id (the page's store; the server's run Cast). */
  byId?: (id: string) => CharacterRecord | undefined;
};

/** The Cast member who says `said` (undefined: no Cast member of that name). */
export function cutSpeakerOf(said: StillLine, speakers: CutSpeakers): CharacterRecord | undefined {
  if (said.speaker.lead) return speakers.lead;
  const name = said.speaker.name.toLowerCase();
  const found = speakers.people.find(member => member.name.trim().toLowerCase() === name);
  if (!found) return undefined;
  return speakers.byId ? speakers.byId(found.id) : (found as CharacterRecord);
}

/** The shots with a line to say on a still (none once a shot has narration). */
export function spokenLinesOf<S extends CutLineShot>(
  shots: readonly S[]
): Array<{ shot: S; said: StillLine }> {
  return shots.flatMap(shot => {
    const said = shot.narrationUrl ? null : stillLineOf(shot);
    return said ? [{ shot, said }] : [];
  });
}

/** Where a line's delivery is kept (line-delivery.ts): the shot and the words. */
export const deliveryKeyOf = (shotKey: string, text: string): string =>
  `delivery:${shotKey}:${text}`;

/** What the LLM is asked for a line's delivery. */
export function lineDeliveryAskOf(input: {
  shot: CutLineShot;
  said: StillLine;
  who: Pick<CharacterRecord, 'name'> | undefined;
  /** The cut's Cast's name (the lead, when she has no record). */
  castName: string | undefined;
  note: string | undefined;
}): LineDeliveryAsk {
  const { shot, said, who, castName, note } = input;
  return {
    id: shot.key,
    speaker:
      who?.name ??
      (said.speaker.lead ? castName || 'She' : (said.speaker as { name: string }).name),
    text: said.text,
    ...(note ? { note } : {}),
    context: (shot.caption ?? '').replace(/\S+ says: “[^”]*”/g, '').trim(),
  };
}

/** What a still's line reads with: who, their kept voice, the cut's Cast, each line's delivery. */
export type SpokenReadContext = {
  speakerOf: (said: StillLine) => CharacterRecord | undefined;
  voiceOf: (id: string) => CastVoice | null;
  /** Shot key → its delivery. */
  deliveries: Readonly<Record<string, string>>;
  /** The cut's Cast's sex, when it has one. */
  castSex: string | undefined;
};

/** What a still's line is read with (the narration route's fields). */
export type SpokenLineInput = {
  line: string;
  speaker: 'woman' | 'man';
  seed: number;
  inScene: true;
  voiceSample?: string;
  voiceBase?: true;
  delivery?: string;
};

export type SpokenRead = {
  said: StillLine;
  who: CharacterRecord | undefined;
  cacheKey: string;
  input: SpokenLineInput;
};

/** A still's line as it is read: its key and the fields, or null when it has none. */
export function spokenReadOf(shot: CutLineShot, ctx: SpokenReadContext): SpokenRead | null {
  if (shot.narrationUrl) return null;
  const said = stillLineOf(shot);
  if (!said) return null;
  const who = ctx.speakerOf(said);
  const delivery = ctx.deliveries[shot.key] ?? '';
  const sex: 'woman' | 'man' =
    who?.traits?.sex === 'man'
      ? 'man'
      : who?.traits?.sex === 'woman'
        ? 'woman'
        : said.speaker.lead
          ? 'woman'
          : ctx.castSex === 'woman'
            ? 'man'
            : 'woman';
  // Their kept voice: the voice engine reads in it; without the engine an auditioned voice
  // steers LTX and a base voice reads on the seed alone (narration-server.ts).
  const voice = who ? ctx.voiceOf(who.id) : null;
  const sample = voice?.sample;
  // One seed a speaker: their lines keep one voice (a Cast id, else the beat's name).
  const seed = speakerSeed(
    who?.id ?? `${sex}:${said.speaker.lead ? 'lead' : (said.speaker as { name: string }).name}`
  );
  // Said in the scene (acted, the scene's sound at one loudness): a line read before that, or
  // with the first (too quiet) scene sound, isn't kept.
  const cacheKey = `sline2:${who?.id ?? sex}:${seed}:${sample ?? ''}:${delivery}:${said.text}`;
  const input: SpokenLineInput = {
    line: said.text,
    speaker: sex,
    seed,
    inScene: true,
    ...(sample ? { voiceSample: sample } : {}),
    ...(castVoiceIsBase(voice) ? { voiceBase: true as const } : {}),
    ...(delivery ? { delivery } : {}),
  };
  return { said, who, cacheKey, input };
}

/** Where a read line's length is kept. */
export const lineSecsKeyOf = (key: string): string => `secs:${key}`;

/** The still lines to read (each with where its length is kept). */
export function spokenLinesToRead(
  shots: readonly CutLineShot[],
  ctx: SpokenReadContext
): LineToReadOnServer[] {
  return shots.flatMap(shot => {
    const spoken = spokenReadOf(shot, ctx);
    return spoken
      ? [{ key: spoken.cacheKey, secsKey: lineSecsKeyOf(spoken.cacheKey), input: spoken.input }]
      : [];
  });
}

/**
 * A kept read too short for its words (a voice cut off) is read again — unless it was read for
 * this cut (`justRead`), which is taken as it came.
 */
export function keptReadCut(
  text: string,
  key: string,
  known: Readonly<Record<string, string>>,
  justRead: ReadonlySet<string> = new Set()
): boolean {
  return !justRead.has(key) && lineSoundsCut(text, Number(known[lineSecsKeyOf(key)]) || undefined);
}

/** A still line still to read: not kept, or kept too short for its words. */
export function spokenLineNeeded(
  line: LineToReadOnServer,
  known: Readonly<Record<string, string>>,
  justRead?: ReadonlySet<string>
): boolean {
  return !known[line.key] || keptReadCut(line.input.line, line.key, known, justRead);
}

// ── Audio description (Part 18 R7) ───────────────────────────────────────────────────────────

/** Where a description's read is kept: in the voice that isn't the lead's. */
export const describeKeyOf = (line: string, leadMan: boolean): string =>
  `ad:${leadMan ? 'woman' : 'man'}:${line}`;

/** A shot's description: only a shot with nothing said. */
export function describedLineOf(shot: CutLineShot & { spoken?: string }, beatText?: string) {
  return shot.narrationUrl || shot.spoken?.trim()
    ? ''
    : audioDescriptionLine(beatText ?? shot.caption ?? '');
}

/** The descriptions to read: `beatTextOf` gives each shot's words (Cut's shotBeatText). */
export function describedLinesToRead(
  shots: readonly CutLineShot[],
  beatTextOf: (key: string) => string | undefined,
  leadMan: boolean
): LineToReadOnServer[] {
  return shots.flatMap(shot => {
    const line = describedLineOf(shot, beatTextOf(shot.key));
    return line
      ? [{ key: describeKeyOf(line, leadMan), input: { line, speaker: leadMan ? 'woman' : 'man' } }]
      : [];
  });
}

export { uniqueByKey as uniqueLinesByKey };

// ── Who says a run's lines, as Cut will find them (the run's bundle, run-bundle.ts) ──────────

/**
 * The other speakers' names (lower-cased) a run's Scenes' still lines give, read as Cut reads a
 * still (scenes.ts sceneCutShots: the line is the lead's; else the caption's "Rob says: …").
 */
export function lineSpeakerNames(
  scenes: ReadonlyArray<{ name?: string; slot: { line?: string; sceneHints?: string } }>
): string[] {
  const names = new Set<string>();
  for (const scene of scenes) {
    const said = stillLineOf({
      kind: 'still',
      ...(scene.slot.line?.trim() ? { stillLine: scene.slot.line.trim() } : {}),
      caption: scene.slot.sceneHints?.trim() || scene.name || '',
    });
    if (said && !said.speaker.lead) names.add(said.speaker.name.toLowerCase());
  }
  return [...names];
}

/** Every Cast member named one of `names`, in the Cast's order (the first of a name is Cut's). */
export function lineCastOf<C extends Pick<CharacterRecord, 'id' | 'name'>>(
  names: readonly string[],
  people: readonly C[]
): { names: string[]; members: C[] } {
  const wanted = new Set(names);
  return {
    names: [...wanted],
    members: people.filter(member => wanted.has(member.name.trim().toLowerCase())),
  };
}
