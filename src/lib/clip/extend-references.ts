import type { ToolOutputSource } from '../adult/tool-output-server';
import type { GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';
import {
  extendKeyframeChecks,
  renumberH3Pictures,
  type ClipExtendJob,
  type WordlessPartNote,
} from './extend';
import { getModelsPath } from '../app/ui-labels';

/**
 * Why one of the Cast's pictures wasn't sent to H3's reference model for a longer clip's parts:
 * it couldn't be fetched (a dressed plate since cleared, the server down), ComfyUI wouldn't take
 * it, or ComfyUI couldn't be asked whether it has the reference model.
 */
export type H3ReferenceDropWhy = 'fetch' | 'upload' | 'unasked';

/** One Cast picture a longer clip's parts were made without, named by what it shows. */
export type H3ReferenceDrop = { shows: string; why: H3ReferenceDropWhy; detail?: string };

export type H3ReferenceGathered = {
  pictures: Array<{ image: string; shows: string }>;
  /** The pictures the parts are made with, as read: the longer clip follows each one's check. */
  sources?: ToolOutputSource[];
  look?: string;
  /** Pictures given that weren't sent — never silent (2026-12-09: both drops were). */
  dropped: H3ReferenceDrop[];
  /** This ComfyUI has no H3 reference model: no picture was tried (an expected setup case). */
  modelMissing?: true;
};

type FetchedPicture = {
  buffer: Uint8Array | Buffer;
  contentType?: string;
  readFrom: ToolOutputSource['readFrom'];
};

/** At most this many of the Cast's pictures go with a part. */
export const H3_REFERENCE_MAX = 4;

/**
 * A failure's words kept short for the job, its notice and the Gallery entry (all stored): an HTTP
 * status when there is one, else a few words with any URL or file path taken out.
 */
export function referenceDropDetail(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const status = /\bHTTP \d{3}\b/.exec(message);
  if (status) return status[0];
  const words = message
    .replace(/\S*[/\\]\S*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.:;,]+$/, '')
    .trim();
  return words ? words.slice(0, 60) : undefined;
}

/**
 * The Cast's pictures uploaded for H3's reference model, with the look's <Picture N> tags renumbered
 * to the ones kept — and every picture that couldn't be sent, with why. One that fails leaves the
 * others in use. The ComfyUI calls are passed in (extend-server.ts gives the real ones).
 */
export async function gatherH3References(
  input: { references?: ReadonlyArray<{ url: string; shows: string }>; look?: string },
  deps: {
    /** 'missing': not installed; throws when ComfyUI couldn't be asked. */
    modelState: () => Promise<'ready' | 'missing'>;
    fetchBytes: (url: string) => Promise<FetchedPicture>;
    /** The picture as read, with its own address: what is sent is made from that. */
    upload: (source: ToolOutputSource, mimeType: string) => Promise<{ name: string }>;
  }
): Promise<H3ReferenceGathered> {
  const references = (input.references ?? []).slice(0, H3_REFERENCE_MAX);
  let state: 'ready' | 'missing';
  try {
    state = await deps.modelState();
  } catch (error) {
    // Couldn't ask is not "not installed": every picture is said to be dropped.
    const detail = referenceDropDetail(error);
    return {
      pictures: [],
      dropped: references.map(reference => ({
        shows: reference.shows,
        why: 'unasked' as const,
        ...(detail ? { detail } : {}),
      })),
    };
  }
  if (state !== 'ready') return { pictures: [], dropped: [], modelMissing: true };
  const pictures: Array<{ image: string; shows: string }> = [];
  const sources: ToolOutputSource[] = [];
  const dropped: H3ReferenceDrop[] = [];
  const kept: number[] = [];
  for (const [index, reference] of references.entries()) {
    let fetched: FetchedPicture;
    try {
      fetched = await deps.fetchBytes(reference.url);
    } catch (error) {
      const detail = referenceDropDetail(error);
      dropped.push({ shows: reference.shows, why: 'fetch', ...(detail ? { detail } : {}) });
      continue;
    }
    try {
      const { buffer, readFrom } = fetched;
      const source = { url: reference.url, bytes: new Uint8Array(buffer), readFrom };
      const uploaded = await deps.upload(source, fetched.contentType || 'image/png');
      sources.push(source);
      pictures.push({ image: uploaded.name, shows: reference.shows });
      kept.push(index);
    } catch (error) {
      const detail = referenceDropDetail(error);
      dropped.push({ shows: reference.shows, why: 'upload', ...(detail ? { detail } : {}) });
    }
  }
  return { pictures, sources, look: renumberH3Pictures(input.look, kept), dropped };
}

const DROP_WHY: Record<H3ReferenceDropWhy, string> = {
  fetch: 'couldn’t be fetched',
  upload: 'couldn’t be sent to ComfyUI',
  unasked: 'wasn’t sent: ComfyUI couldn’t be asked for the reference model',
};

/** One dropped picture in words, as the job keeps it: "the picture of her face couldn't be fetched (HTTP 404)". */
export function h3ReferenceDropLine(drop: H3ReferenceDrop): string {
  const detail = drop.detail?.trim();
  return `the picture of ${drop.shows.trim() || 'the Cast'} ${DROP_WHY[drop.why] ?? 'wasn’t sent'}${detail ? ` (${detail})` : ''}`;
}

/** A job's referenceDrops as read (old jobs have none; anything unreadable is dropped). */
export function normalizeReferenceDrops(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((line): line is string => typeof line === 'string' && Boolean(line.trim()))
    : [];
}

/** What a longer clip's job says of the Cast's pictures (extend-server.ts extendClip). */
export type ExtendReferenceReport = {
  /** Each picture given that wasn't sent, in words (h3ReferenceDropLine). */
  referenceDrops?: string[];
  /** None of them was sent: the parts were made from the clip's own frames alone. */
  referenceDropsAll?: boolean;
};

/** The job's fields for what was gathered: none when every picture given was sent. */
export function extendReferenceReport(gathered: H3ReferenceGathered): ExtendReferenceReport {
  if (!gathered.dropped.length) return {};
  return {
    referenceDrops: gathered.dropped.map(h3ReferenceDropLine),
    ...(gathered.pictures.length ? {} : { referenceDropsAll: true }),
  };
}

function dropsSaid(lines: readonly string[]): string {
  return lines.length > 2
    ? `${lines.slice(0, 2).join('; ')}; and ${lines.length - 2} more`
    : lines.join('; ');
}

/**
 * The longer clip's dropped pictures for its Gallery entry (`referenceMiss`), or '' when none was.
 * "made without the Cast's pictures — the picture of her face couldn't be fetched (HTTP 404)".
 */
export function extendReferenceMiss(job: ExtendReferenceReport): string {
  const lines = normalizeReferenceDrops(job.referenceDrops).map(line => line.trim());
  if (!lines.length) return '';
  return `${job.referenceDropsAll === true ? 'made without the Cast’s pictures' : 'made without some of the Cast’s pictures'} — ${dropsSaid(lines)}`;
}

/**
 * The toast for a longer clip whose parts were made without some or all of the Cast's pictures:
 * '' when every picture given was sent (or none was given).
 */
export function extendReferenceDropNote(job: ExtendReferenceReport): string {
  const lines = normalizeReferenceDrops(job.referenceDrops).map(line => line.trim());
  if (!lines.length) return '';
  return job.referenceDropsAll === true
    ? `The longer clip’s parts were made from its own frames alone, without the Cast’s pictures — ${dropsSaid(lines)}. They may not look like the Cast: make it again.`
    : `The longer clip’s parts were made without some of the Cast’s pictures — ${dropsSaid(lines)}. They may not look like the Cast: make it again.`;
}

/** What a ComfyUI lacks of MiniMax-H3's reference model: its nodes, and its model files. */
export type H3ReferenceGaps = { nodes: string[]; files: string[] };

/**
 * The longer clip's talking parts spoke on H3's plain model, not in the kept voice, for want of its
 * reference model (#418): what's missing and what to do. The nodes come with ComfyUI (update it);
 * the files download under Settings → ComfyUI → Models → Get models (ui-labels.ts). '' with
 * nothing missing.
 */
export function extendVoiceFallbackNote(
  gaps: H3ReferenceGaps,
  { partner = false }: { partner?: boolean } = {}
): string {
  const nodes = gaps.nodes.map(node => node.trim()).filter(Boolean);
  const files = gaps.files.map(file => file.trim()).filter(Boolean);
  if (!nodes.length && !files.length) return '';
  // Both people speak: both voices made up (#426 review).
  const said = partner
    ? 'The added parts speak in voices MiniMax-H3 made up, not their kept voices'
    : 'The added parts speak in a voice MiniMax-H3 made up, not the kept voice';
  const nodesSaid = `MiniMax-H3’s voice-reference node${nodes.length === 1 ? '' : 's'} (${nodes.join(', ')})`;
  const filesSaid = `reference model files (${files.join(', ')})`;
  if (nodes.length && files.length) {
    return `${said}: this ComfyUI doesn’t have ${nodesSaid} or its ${filesSaid}. Update ComfyUI and get the files under ${getModelsPath()}, then make it longer again.`;
  }
  if (nodes.length) {
    return `${said}: this ComfyUI doesn’t have ${nodesSaid}. Update ComfyUI, then make it longer again.`;
  }
  return `${said}: this ComfyUI doesn’t have MiniMax-H3’s ${filesSaid}. Get them under ${getModelsPath()}, then make it longer again.`;
}

/**
 * The body of the "Your longer clip is ready" notice: the dropped pictures (it reaches someone whose
 * page was closed), or one quiet line when this ComfyUI has no H3 reference model; '' otherwise.
 */
export function extendDoneNoticeBody(
  job: ExtendReferenceReport & { referenceModelMissing?: boolean; voiceFallback?: string }
): string {
  // The kept voice not used (#418) first: it's what the user hears.
  const voice = job.voiceFallback?.trim() ?? '';
  const dropped = extendReferenceDropNote(job);
  const pictures =
    dropped ||
    (job.referenceModelMissing === true
      ? 'Made without the Cast’s pictures: this ComfyUI has no MiniMax-H3 reference model.'
      : '');
  return [voice, pictures].filter(Boolean).join(' ');
}

function partsSaid(parts: readonly number[]): string {
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
    : String(parts[0] ?? '');
}

/**
 * The parts kept from a redo made without the face picture (#443), in words: "Part 2 was made
 * again without the face picture, so it says only its line." A part that still says other words is
 * said without the "so" (its words are in linesHeardWrong). '' when none.
 */
export function extendWithoutFaceNote(
  parts: ReadonlyArray<{ part: number; lineRight: boolean }>
): string {
  if (!parts.length) return '';
  const right = parts.filter(part => part.lineRight).map(part => part.part);
  const wrong = parts.filter(part => !part.lineRight).map(part => part.part);
  const said: string[] = [];
  if (right.length === 1) {
    said.push(
      `Part ${right[0]} was made again without the face picture, so it says only its line.`
    );
  } else if (right.length) {
    said.push(
      `${right.length} parts (${partsSaid(right)}) were made again without the face picture, so they say only their lines.`
    );
  }
  if (wrong.length === 1) {
    said.push(`Part ${wrong[0]} was made again without the face picture.`);
  } else if (wrong.length) {
    said.push(
      `${wrong.length} parts (${partsSaid(wrong)}) were made again without the face picture.`
    );
  }
  return `${said.join(' ')} Check that the face still looks right.`;
}

/** A linesHeardWrong entry for a part said in the other person's voice: "part N: …" (#531 review). */
export const EXTEND_OTHER_VOICE = 'in the other person’s voice';

const OTHER_VOICE_LINE = new RegExp(`^part (\\d+): ${EXTEND_OTHER_VOICE}$`);

/** The part number of a linesHeardWrong entry said in the other person's voice; '' otherwise. */
function otherVoicePart(line: string): string {
  return OTHER_VOICE_LINE.exec(line)?.[1] ?? '';
}

/**
 * The longer clip's notes for its Gallery entry: its keyframe checks (extendKeyframeChecks) and the
 * Cast's pictures its parts were made without (`referenceMiss`). Undefined when there is nothing.
 */
/**
 * Parts still heard saying something other than their line after every try (#240), said:
 * "Part 2 still says something else: “…”. Check it before you use the clip." Parts that couldn't
 * be heard at all (`unheard`, "part 3: couldn’t be heard — why") are said the same way: "Part 3
 * couldn’t be heard — why." Then the parts with no line that spoke or weren't checked (#391).
 * Empty when none.
 */
export function extendLinesHeardWrongNote(
  lines: readonly string[] | undefined,
  unheard?: readonly string[],
  wordless?: readonly WordlessPartNote[]
): string {
  const said = (lines ?? []).map(line => line.trim()).filter(Boolean);
  const notHeard = (unheard ?? []).map(line => line.trim()).filter(Boolean);
  const noLine = wordlessPartsNote(wordless);
  if (!said.length && !notHeard.length) return noLine;
  const what = [
    ...said.map(line =>
      otherVoicePart(line)
        ? `Part ${otherVoicePart(line)} may be in the other person’s voice.`
        : line.replace(/^part (\d+):/, 'Part $1 still says something else:')
    ),
    ...notHeard.map(line => `${line.replace(/^part (\d+):/, 'Part $1')}.`),
  ];
  return [`${what.join(' ')} Check it before you use the clip.`, noLine].filter(Boolean).join(' ');
}

/** What a part with no line said, in quotes; '' when only its pitch gave the voice away. */
const wordlessHeard = (note: WordlessPartNote) => {
  const heard = note.heard?.trim();
  return heard ? ` (“${heard}”)` : '';
};

/**
 * The parts with no line that need a listen (#391), in words: one that spoke, turned down or not,
 * and one that couldn't be checked, which is never said to be fine. '' when none.
 */
export function wordlessPartsNote(parts: readonly WordlessPartNote[] | undefined): string {
  if (!parts?.length) return '';
  const said = parts.map(note => {
    if (note.state === 'unchecked') {
      return `Part ${note.part} has no line and wasn’t checked for speech: ${note.why?.trim() || 'the hearing failed'}. It may speak.`;
    }
    const spoke = `Part ${note.part} has no line, but speech was heard in it${wordlessHeard(note)}`;
    return note.state === 'lowered'
      ? `${spoke}, so its sound was turned down.`
      : `${spoke}. Turning it down failed, so you can hear it.`;
  });
  return `${said.join(' ')} Listen before you use the clip. If you hear speech there, make the clip again.`;
}

/** The same for the clip's Gallery check, which starts "The clip …". */
function wordlessPartMiss(note: WordlessPartNote): string {
  return note.state === 'unchecked'
    ? `may speak in part ${note.part}, which has no line and wasn’t checked (${note.why?.trim() || 'the hearing failed'})`
    : `speaks in part ${note.part}, which has no line${wordlessHeard(note)}; ${
        note.state === 'lowered' ? 'that part was turned down' : 'turning that part down failed'
      }`;
}

export function extendClipGalleryChecks(
  job: Pick<
    ClipExtendJob,
    | 'linesHeardWrong'
    | 'linesUnheard'
    | 'wordlessParts'
    | 'keyframeMisses'
    | 'keyframeUnchecked'
    | 'keyframeUncheckedReason'
    | 'referenceDrops'
    | 'referenceDropsAll'
  >,
  at = Date.now()
): Omit<GalleryPlayChecks, 'at'> | undefined {
  const keyframe = extendKeyframeChecks(job, at);
  const referenceMiss = extendReferenceMiss(job);
  // A part that never said its line: the clip needs a look (Gallery's clipSpeechMiss, as a talking
  // clip heard wrong as it landed), never passed (#240).
  const listed = (job.linesHeardWrong ?? []).map(line => line.trim()).filter(Boolean);
  const heard = listed.filter(line => !otherVoicePart(line));
  // Said in the other person's voice (#531 review): that, not its words.
  const voice = listed.flatMap(line =>
    otherVoicePart(line) ? [`part ${otherVoicePart(line)} may be in the other person’s voice`] : []
  );
  // A part that couldn't be heard: the same (#240) — "couldn’t be heard in part 3 — why".
  const notHeard = (job.linesUnheard ?? [])
    .map(line =>
      line.trim().replace(/^part (\d+): couldn’t be heard/, 'couldn’t be heard in part $1')
    )
    .filter(Boolean);
  const clipSpeechMiss =
    [
      heard.length ? `may say something else (${heard.join('; ')})` : '',
      ...voice,
      ...notHeard,
      ...(job.wordlessParts ?? []).map(wordlessPartMiss),
    ]
      .filter(Boolean)
      .join('; ') || undefined;
  if (!referenceMiss && !clipSpeechMiss) return keyframe;
  return {
    ...keyframe,
    ...(referenceMiss ? { referenceMiss } : {}),
    ...(clipSpeechMiss ? { clipSpeechMiss } : {}),
  };
}

/** Notice/note line for parts that still had a hard cut on every try (#532); empty when none. */
export function extendPartsHardCutNote(parts: readonly number[] | undefined): string {
  const unique = [...new Set((parts ?? []).filter(n => Number.isInteger(n) && n > 0))].sort(
    (a, b) => a - b
  );
  if (!unique.length) return '';
  return unique.length === 1
    ? `Part ${unique[0]} still has a hard cut.`
    : `Parts ${unique.join(', ')} still have a hard cut.`;
}

/**
 * The longer clip's Gallery notes (its entry's queueNotes, What it did): the engine its parts fell
 * back to when the first clip's graph was missing (#389), the kept voice its talking parts
 * don't speak in, for want of H3's reference model (#418), and any part that cut on every try (#532).
 * Undefined when there is none.
 */
export function extendGalleryQueueNotes(job: {
  engineFallback?: string;
  voiceFallback?: string;
  faceDropped?: string;
  partsHardCut?: readonly number[];
}): string[] | undefined {
  const lines = [
    job.engineFallback,
    job.voiceFallback,
    job.faceDropped,
    extendPartsHardCutNote(job.partsHardCut),
  ]
    .map(line => line?.trim() ?? '')
    .filter(Boolean);
  return lines.length ? lines : undefined;
}
