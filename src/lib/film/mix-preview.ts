/**
 * Preview the mix: the music bed and the talking clips' lines, played together in the browser
 * at the Cut options' levels, each line where the server encode will put it, the music ducked
 * under every line — before spending an encode (roadmap review 2026-10-11: "preview dialogue and
 * music together before exporting"). Sound only; the reel shows picture.
 *
 * The lines are laid out from the Cut preview's own timeline (cut-preview.ts previewTimeline,
 * #491), which runs the export's join plan: at a straight cut between two clips with sound each
 * clip's picture loses 2 frames and its sound plays on through them, the two crossfaded
 * (join-crossfade.ts) — so the mix, the monitor and the film agree. Level points, a clip's speed
 * (its pitch kept), a reversed clip and a J / L cut set by hand play as the film plays them (#509).
 */

import { plannedClipPiece, previewTimeline } from './cut-preview';
import { probeMediaDurationSec } from './cut-media';
import type { FilmPlaylistShot } from '../media/kind';
import { normalizeMusicLevel, normalizeVoiceLevel } from '../audio/mix-levels';
import { keepPitch } from '../audio/keep-pitch';
import { normalizeCutLevelKeys, soundOverlap, type CutLevelKey } from '../video/cut-sound';
import { JOIN_CROSSFADE_SEC } from '../video/join-crossfade';
import {
  uncheckedSoundShots,
  mixUncheckedSoundNote,
  mixUnplayedSoundNote,
} from './clip-sound-notice';

/** The music sits at this share of its level under a line (the encode's sidechain, roughly). */
export const PREVIEW_DUCK = 0.35;

export type MixLine = {
  /** Index in the cut's shots. */
  shot: number;
  /** Where its sound starts in the cut (seconds): before its picture at a cut join or a J cut. */
  startSec: number;
  /** Where in the clip's file it starts (file seconds). */
  fromSec: number;
  /** How long it plays in the cut (seconds). */
  durSec: number;
  /** How much of the file that is (file seconds: `durSec × rate`). */
  sourceSec: number;
  /** File seconds per cut second (the clip's speed). */
  rate: number;
  /** The clip is reversed: that part of the file plays backwards. */
  reverse?: true;
  /** Its level: the Lines level × the clip's own level (server-encode.ts). */
  gain: number;
  /** The clip's level points, in seconds from the line's start (none: flat). */
  levelKeys?: CutLevelKey[];
  /** A crossfaded join's fades, in seconds from the line's start (joinFadeTimes). */
  fadeIn?: { startSec: number; durSec: number };
  fadeOut?: { startSec: number; durSec: number };
};

export type MixPlan = { lines: MixLine[]; totalSec: number };

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * A crossfaded join's fades on a line's sound piece, centred on the cut (the export's
 * joinCrossfadeFilters: in from `lead − half`, out from `pieceSec − tail − half`, each
 * JOIN_CROSSFADE_SEC long). Pure.
 */
export function joinFadeTimes(input: {
  pieceSec: number;
  lead: number;
  tail: number;
  fadeIn: boolean;
  fadeOut: boolean;
}): { in?: { startSec: number; durSec: number }; out?: { startSec: number; durSec: number } } {
  const half = JOIN_CROSSFADE_SEC / 2;
  return {
    ...(input.fadeIn
      ? { in: { startSec: round3(Math.max(0, input.lead - half)), durSec: JOIN_CROSSFADE_SEC } }
      : {}),
    ...(input.fadeOut
      ? {
          out: {
            startSec: round3(Math.max(0, input.pieceSec - input.tail - half)),
            durSec: JOIN_CROSSFADE_SEC,
          },
        }
      : {}),
  };
}

/**
 * Where each clip's sound plays in the cut: the Cut preview's timeline (the export's plan), each
 * clip's sound piece reaching over the frames a join cut from its picture, or over the shots
 * around it at a J / L cut set by hand. A muted clip (level 0) and one known to have no sound
 * track play no line. Pure.
 */
export function planMix(input: {
  shots: FilmPlaylistShot[];
  clipSecs: Array<number | null>;
  crossfadeSec: number;
  titleCard: boolean;
  /** Each clip's sound track, as the monitor has it (clip-sound-client.ts; null: unknown). */
  voiced?: ReadonlyArray<boolean | null | undefined>;
  voiceLevel?: number;
}): MixPlan {
  const timeline = previewTimeline({
    shots: input.shots,
    clipSecs: input.clipSecs,
    crossfadeSec: input.crossfadeSec,
    titleCard: input.titleCard,
    captions: false,
    voiced: input.voiced,
  });
  const voice = normalizeVoiceLevel(input.voiceLevel);
  const lines: MixLine[] = [];
  for (const item of timeline.items) {
    if (item.kind !== 'clip' || item.shot < 0) continue;
    const shot = input.shots[item.shot];
    if (!shot) continue;
    const own = typeof shot.volume === 'number' ? shot.volume : 1;
    if (own === 0 || input.voiced?.[item.shot] === false) continue;
    const rate = item.speed ?? 1;
    // A J / L cut set by hand, as the export reads it: from the planned piece, before any join.
    const planned = plannedClipPiece(item);
    const hand = soundOverlap({
      fromSec: planned.fromSec,
      holdSec: planned.durSec,
      fullSec: input.clipSecs[item.shot] ?? null,
      speed: rate,
      reverse: shot.reverse === true,
      leadSec: shot.soundLeadSec,
      tailSec: shot.soundTailSec,
    });
    const lead = item.shaveInSec ?? hand.leadSec;
    const tail = item.shaveOutSec ?? hand.tailSec;
    // The export starts no sound before the film does, and ends it with the film.
    const startSec = round3(Math.max(0, item.startSec - lead));
    const pieceSec = round3(item.durSec + lead + tail);
    const durSec = round3(Math.min(pieceSec, Math.max(0, timeline.totalSec - startSec)));
    // Only a join the plan cut is crossfaded; a J / L cut's sound just plays on.
    const fades = joinFadeTimes({
      pieceSec,
      lead,
      tail,
      fadeIn: item.shaveInSec !== undefined,
      fadeOut: item.shaveOutSec !== undefined,
    });
    // Level points count from the picture: moved past the sound that comes before it.
    const levelKeys = normalizeCutLevelKeys(shot.volumeKeys).map(key => ({
      ...key,
      atSec: round3(key.atSec + lead),
    }));
    lines.push({
      shot: item.shot,
      startSec,
      fromSec: round3(Math.max(0, item.fromSec - lead * rate)),
      durSec,
      sourceSec: round3(durSec * rate),
      rate,
      ...(shot.reverse === true ? { reverse: true as const } : {}),
      gain: round3(voice * own),
      ...(levelKeys.length ? { levelKeys } : {}),
      ...(fades.in ? { fadeIn: fades.in } : {}),
      ...(fades.out ? { fadeOut: fades.out } : {}),
    });
  }
  return { lines, totalSec: Math.round(timeline.totalSec * 100) / 100 };
}

/**
 * Notice B's shots (1-based, as the shot list counts them): a line whose clip is known to have
 * sound (`voiced === true`) that couldn't be fetched or decoded here (`played[i]` false). A clip
 * of unknown sound that won't decode most likely has none; a muted one has no line. Pure.
 */
export function unplayedSoundShots(input: {
  lines: readonly MixLine[];
  played: readonly boolean[];
  voiced?: ReadonlyArray<boolean | null | undefined>;
}): number[] {
  return input.lines
    .filter((line, index) => !input.played[index] && input.voiced?.[line.shot] === true)
    .map(line => line.shot + 1);
}

async function decode(context: BaseAudioContext, url: string): Promise<AudioBuffer | null> {
  try {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) return null;
    return await context.decodeAudioData(await response.arrayBuffer());
  } catch {
    // No sound track (a silent WAN clip), a format the browser can't decode, or not fetched.
    return null;
  }
}

/** An equal-power fade's gain curve (the export's qsin): `sin` rising, `cos` falling. */
function powerCurve(gain: number, rising: boolean, points = 32): Float32Array {
  return Float32Array.from({ length: points }, (_, i) => {
    const t = (i / (points - 1)) * (Math.PI / 2);
    return gain * (rising ? Math.sin(t) : Math.cos(t));
  });
}

/**
 * A reversed, sped-up or slowed line's own samples, made as the export makes them (server-encode.ts):
 * its part of the file, backwards when reversed, then at its speed with the pitch kept. Pure.
 */
export function pacedLineSamples(
  channels: readonly Float32Array[],
  sampleRate: number,
  line: Pick<MixLine, 'fromSec' | 'sourceSec' | 'rate' | 'reverse'>
): Float32Array[] {
  const from = Math.round(line.fromSec * sampleRate);
  const to = Math.round((line.fromSec + line.sourceSec) * sampleRate);
  const part = channels.map(channel => channel.slice(from, to));
  if (line.reverse) for (const channel of part) channel.reverse();
  return line.rate === 1 ? part : keepPitch(part, sampleRate, line.rate);
}

function pacedLineBuffer(
  context: BaseAudioContext,
  buffer: AudioBuffer,
  line: MixLine
): AudioBuffer | null {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c)
  );
  const samples = pacedLineSamples(channels, buffer.sampleRate, line);
  const length = samples[0]?.length ?? 0;
  if (!length) return null;
  const paced = context.createBuffer(samples.length, length, buffer.sampleRate);
  samples.forEach((channel, c) => paced.getChannelData(c).set(channel));
  return paced;
}

/** Level points on a gain (cut-sound.ts levelKeyGainAt): held, then in a line between them. */
function scheduleLevelKeys(gain: AudioParam, keys: readonly CutLevelKey[], at: number): void {
  gain.setValueAtTime(keys[0]!.level, at);
  gain.setValueAtTime(keys[0]!.level, at + keys[0]!.atSec);
  for (const key of keys.slice(1)) gain.linearRampToValueAtTime(key.level, at + key.atSec);
}

/** `from` to the output, through its level points when it has any. */
function connectWithKeys(
  context: BaseAudioContext,
  from: AudioNode,
  keys: readonly CutLevelKey[] | undefined,
  at: number
): void {
  if (!keys?.length) {
    from.connect(context.destination);
    return;
  }
  // A gain of its own: the fades and the ducking schedule theirs.
  const keyed = context.createGain();
  scheduleLevelKeys(keyed.gain, keys, at);
  from.connect(keyed).connect(context.destination);
}

/**
 * Every sound of the mix, scheduled to begin `startInSec` from now on `context`. A reversed, sped-up
 * or slowed line's sound is made first (a third of a second for a long clip at 0.25×) and the clock
 * read after it, so every sound still starts on time, together with the music.
 */
export function scheduleMix(
  context: BaseAudioContext,
  input: {
    startInSec: number;
    totalSec: number;
    bed: AudioBuffer | null;
    lines: ReadonlyArray<{ line: MixLine; buffer: AudioBuffer }>;
    musicLevel?: number;
    /** The music's level points (film seconds). */
    musicKeys?: readonly CutLevelKey[];
  }
): AudioScheduledSourceNode[] {
  const { bed } = input;
  const lines = input.lines.flatMap(({ line, buffer }) => {
    if (!line.reverse && line.rate === 1) return [{ line, buffer, paced: false }];
    const paced = pacedLineBuffer(context, buffer, line);
    return paced ? [{ line, buffer: paced, paced: true }] : [];
  });
  const at = context.currentTime + input.startInSec;
  const sources: AudioScheduledSourceNode[] = [];
  const music = normalizeMusicLevel(input.musicLevel);
  if (bed) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(music, at);
    // Ducked under each line's whole sound piece.
    for (const { line } of input.lines) {
      gain.gain.setTargetAtTime(music * PREVIEW_DUCK, at + line.startSec, 0.03);
      gain.gain.setTargetAtTime(music, at + line.startSec + line.durSec, 0.15);
    }
    const source = context.createBufferSource();
    source.buffer = bed;
    source.connect(gain);
    connectWithKeys(context, gain, normalizeCutLevelKeys(input.musicKeys), at);
    source.start(at, 0, Math.min(bed.duration, input.totalSec));
    sources.push(source);
  }
  for (const { line, buffer, paced } of lines) {
    const gain = context.createGain();
    const begin = at + line.startSec;
    gain.gain.setValueAtTime(line.fadeIn ? 0 : line.gain, begin);
    if (line.fadeIn) {
      gain.gain.setValueAtTime(0, begin + line.fadeIn.startSec);
      gain.gain.setValueCurveAtTime(
        powerCurve(line.gain, true),
        begin + line.fadeIn.startSec,
        line.fadeIn.durSec
      );
    }
    if (line.fadeOut) {
      gain.gain.setValueAtTime(line.gain, begin + line.fadeOut.startSec);
      gain.gain.setValueCurveAtTime(
        powerCurve(line.gain, false),
        begin + line.fadeOut.startSec,
        line.fadeOut.durSec
      );
    }
    const source = context.createBufferSource();
    source.connect(gain);
    connectWithKeys(context, gain, line.levelKeys, begin);
    source.buffer = buffer;
    if (paced) source.start(begin, 0, line.durSec);
    else source.start(begin, line.fromSec, line.sourceSec);
    sources.push(source);
  }
  return sources;
}

export type MixPreview = {
  stop: () => void;
  totalSec: number;
  lines: number;
  /** Said with the mix's status: sounds left out, sounds not checked. */
  notes: string[];
};

/** Start playing the mix; resolves once it is playing (or throws when there is nothing to hear). */
export async function playMixPreview(input: {
  shots: FilmPlaylistShot[];
  audioBedUrl?: string;
  crossfadeSec: number;
  titleCard: boolean;
  musicLevel?: number;
  /** The music's level points (cut-sound.ts musicKeys). */
  musicKeys?: readonly CutLevelKey[];
  voiceLevel?: number;
  /** Each clip's sound track (clip-sound-client.ts clipSoundTracks; null: unknown). */
  voiced?: ReadonlyArray<boolean | null | undefined>;
  /** Muted tracks (M4 F4): the music, the clips' lines. */
  muteMusic?: boolean;
  muteLines?: boolean;
  onEnded?: () => void;
}): Promise<MixPreview> {
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error('This browser cannot play a mix preview.');
  const clipSecs = await Promise.all(
    input.shots.map(shot =>
      shot.kind === 'clip' ? probeMediaDurationSec(shot.url, 'video') : null
    )
  );
  const planInput = {
    shots: input.shots,
    clipSecs,
    crossfadeSec: input.crossfadeSec,
    titleCard: input.titleCard,
    voiced: input.voiced,
  };
  const plan = planMix({ ...planInput, voiceLevel: input.voiceLevel });
  const lines = input.muteLines ? [] : plan.lines;
  const context = new Ctx();
  const [bed, ...voices] = await Promise.all([
    input.audioBedUrl?.trim() && !input.muteMusic
      ? decode(context, input.audioBedUrl)
      : Promise.resolve(null),
    ...lines.map(line => decode(context, input.shots[line.shot]!.url)),
  ]);
  const heard = lines
    .map((line, index) => ({ line, buffer: voices[index] ?? null }))
    .filter((entry): entry is { line: MixLine; buffer: AudioBuffer } => Boolean(entry.buffer));
  // A clip known to have sound that couldn't be fetched or decoded here (Notice B), and clips
  // whose sound couldn't be checked where that moves the timing (Notice A) — shot numbers as the
  // shot list counts them.
  const unplayed = unplayedSoundShots({
    lines,
    played: voices.map(Boolean),
    voiced: input.voiced,
  });
  const notes = [
    mixUnplayedSoundNote(unplayed),
    mixUncheckedSoundNote(uncheckedSoundShots(planInput).map(index => index + 1)),
  ].filter((note): note is string => Boolean(note));
  if (!bed && heard.length === 0) {
    void context.close();
    const nothing =
      input.muteMusic || input.muteLines
        ? 'Nothing to hear — the music or the lines are muted (Tracks, under the timeline).'
        : 'Nothing to hear yet — add music or a talking clip.';
    throw new Error([nothing, mixUnplayedSoundNote(unplayed)].filter(Boolean).join(' '));
  }
  const sources = scheduleMix(context, {
    startInSec: 0.1,
    totalSec: plan.totalSec,
    bed,
    lines: heard,
    musicLevel: input.musicLevel,
    musicKeys: input.musicKeys,
  });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const source of sources) {
      try {
        source.stop();
      } catch {
        // already ended
      }
    }
    void context.close();
  };
  const timer = window.setTimeout(
    () => {
      stop();
      input.onEnded?.();
    },
    (plan.totalSec + 0.4) * 1000
  );
  return {
    stop: () => {
      window.clearTimeout(timer);
      stop();
    },
    totalSec: plan.totalSec,
    lines: heard.length,
    notes,
  };
}
