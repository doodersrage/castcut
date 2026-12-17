/**
 * Preview the mix: the music bed and the talking clips' lines, played together in the browser
 * at the Cut options' levels, each line where the server encode will put it, the music ducked
 * under every line — before spending an encode (roadmap review 2026-10-11: "preview dialogue and
 * music together before exporting"). Sound only; the reel shows picture.
 *
 * The lines are laid out from the Cut preview's own timeline (cut-preview.ts previewTimeline,
 * #491), which runs the export's join plan: at a straight cut between two clips with sound each
 * clip's picture loses 2 frames and its sound plays on through them, the two crossfaded
 * (join-crossfade.ts) — so the mix, the monitor and the film agree.
 */

import { previewTimeline } from './cut-preview';
import { probeMediaDurationSec } from './cut-media';
import type { FilmPlaylistShot } from '../media/kind';
import { normalizeMusicLevel, normalizeVoiceLevel } from '../audio/mix-levels';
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
  /** Where its sound starts in the cut (seconds): before its picture when a join was cut. */
  startSec: number;
  /** Where in the clip's file it starts (file seconds). */
  fromSec: number;
  /** How long it plays in the cut (seconds). */
  durSec: number;
  /** How much of the file that is (file seconds: `durSec × rate`). */
  sourceSec: number;
  /** File seconds per cut second (the clip's speed). */
  rate: number;
  /** Its level: the Lines level × the clip's own level (server-encode.ts). */
  gain: number;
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
 * clip's sound piece reaching over the frames a join cut from its picture. A muted clip (level
 * 0) and one known to have no sound track play no line. Pure.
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
    const lead = item.shaveInSec ?? 0;
    const tail = item.shaveOutSec ?? 0;
    const durSec = round3(item.durSec + lead + tail);
    const fades = joinFadeTimes({
      pieceSec: durSec,
      lead,
      tail,
      fadeIn: lead > 0,
      fadeOut: tail > 0,
    });
    lines.push({
      shot: item.shot,
      startSec: round3(item.startSec - lead),
      fromSec: round3(Math.max(0, item.fromSec - lead * rate)),
      durSec,
      sourceSec: round3(durSec * rate),
      rate,
      gain: round3(voice * own),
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
  const at = context.currentTime + 0.1;
  const sources: AudioScheduledSourceNode[] = [];
  const music = normalizeMusicLevel(input.musicLevel);
  if (bed) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(music, at);
    // Ducked under each line's whole sound piece.
    for (const { line } of heard) {
      gain.gain.setTargetAtTime(music * PREVIEW_DUCK, at + line.startSec, 0.03);
      gain.gain.setTargetAtTime(music, at + line.startSec + line.durSec, 0.15);
    }
    const source = context.createBufferSource();
    source.buffer = bed;
    source.connect(gain).connect(context.destination);
    source.start(at, 0, Math.min(bed.duration, plan.totalSec));
    sources.push(source);
  }
  for (const { line, buffer } of heard) {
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
    source.buffer = buffer;
    // Its speed: the slot holds `durSec` of cut, `sourceSec` of file.
    source.playbackRate.value = line.rate;
    source.connect(gain).connect(context.destination);
    source.start(begin, line.fromSec, line.sourceSec);
    sources.push(source);
  }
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
