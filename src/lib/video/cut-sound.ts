/**
 * Cut's sound mix beyond the levels: the music's start point and fades, an ambience track under
 * everything, sound effects placed at a time (M10 T4), and J / L cuts (a clip's sound starting
 * before its picture, or carrying on after it). Pure — the encode (video-server-encode.ts) and the monitor (useCutPreview.ts) read the
 * same numbers.
 */

/** Music and ambience settings for a cut. */
export type CutSoundOptions = {
  /** Start the music this many seconds in (skip its intro). */
  musicStartSec?: number;
  /** Fade the music in over this many seconds (0 = straight in). */
  musicFadeInSec?: number;
  /** Fade the music out over this many seconds at the end (default 1). */
  musicFadeOutSec?: number;
  /** A room tone / ambience track, looped under the whole film. */
  ambienceUrl?: string;
  /** Display name after a local upload. */
  ambienceName?: string;
  /** Ambience gain, 0–1 (default 0.35). */
  ambienceLevel?: number;
  /** Tracks muted (M4 F4): silent in the monitor and left out of the encode. */
  mutedTracks?: CutTrack[];
  /** The effects track (M10 T4): sounds placed at a time in the film. */
  effects?: CutEffect[];
  /**
   * The music's level over time (film seconds): points it moves between, in a line — up under
   * a moment, back down after. On top of the Music level, fades and ducking. None: flat.
   */
  musicKeys?: CutLevelKey[];
  /** Clean up the voices — low cut, noise reduction, de-ess — on clips' sound and narration. */
  voiceCleanup?: boolean;
  /** Even out the voices: a gentle compressor on the dialogue, so quiet and loud lines sit closer. */
  evenVoices?: boolean;
};

/** A level point: at this film second the track is at `level` (0–2, 1 = as set). */
export type CutLevelKey = { atSec: number; level: number };

export const CUT_LEVEL_KEYS_MAX = 40;

/** Level points from untrusted input: in range, sorted, one per moment. */
export function normalizeCutLevelKeys(value: unknown): CutLevelKey[] {
  if (!Array.isArray(value)) return [];
  const out: CutLevelKey[] = [];
  for (const raw of value) {
    const item = raw as Partial<CutLevelKey> | null;
    if (!item || typeof item.atSec !== 'number' || !Number.isFinite(item.atSec)) continue;
    out.push({
      atSec: Math.round(clamp(item.atSec, 0, 3600, 0) * 100) / 100,
      level: Math.round(clamp(item.level, 0, 2, 1) * 100) / 100,
    });
  }
  out.sort((a, b) => a.atSec - b.atSec);
  return out
    .filter((key, index) => index === 0 || key.atSec - out[index - 1]!.atSec >= 0.1)
    .slice(0, CUT_LEVEL_KEYS_MAX);
}

/** The level at film time `t` from the points: in a line between them, held before and after. */
export function levelKeyGainAt(keys: readonly CutLevelKey[], t: number): number {
  if (!keys.length) return 1;
  if (t <= keys[0]!.atSec) return keys[0]!.level;
  for (let i = 1; i < keys.length; i += 1) {
    const b = keys[i]!;
    if (t <= b.atSec) {
      const a = keys[i - 1]!;
      const span = b.atSec - a.atSec;
      return span > 0 ? a.level + ((b.level - a.level) * (t - a.atSec)) / span : b.level;
    }
  }
  return keys[keys.length - 1]!.level;
}

/** A point at `atSec` (replacing one within a tenth of a second). */
export function withCutLevelKey(keys: unknown, atSec: number, level: number): CutLevelKey[] {
  const list = normalizeCutLevelKeys(keys).filter(key => Math.abs(key.atSec - atSec) >= 0.1);
  return normalizeCutLevelKeys([...list, { atSec, level }]);
}

/**
 * The same line as an ffmpeg `volume` expression of `t` (evaluated per frame), or '' for none:
 * nested ifs, one span per pair of points.
 */
export function levelKeysExpr(keys: readonly CutLevelKey[]): string {
  if (!keys.length) return '';
  const n = (value: number) => Number(value.toFixed(4)).toString();
  let expr = n(keys[keys.length - 1]!.level);
  for (let i = keys.length - 1; i >= 1; i -= 1) {
    const a = keys[i - 1]!;
    const b = keys[i]!;
    const span = b.atSec - a.atSec;
    const line =
      span > 0
        ? `${n(a.level)}+(${n(b.level - a.level)})*(t-${n(a.atSec)})/${n(span)}`
        : n(b.level);
    expr = `if(lt(t,${n(b.atSec)}),${line},${expr})`;
  }
  return `if(lt(t,${n(keys[0]!.atSec)}),${n(keys[0]!.level)},${expr})`;
}

/**
 * The voice cleanup chain (comma-terminated, for a filter_complex): a low cut under the voice,
 * FFT noise reduction that tracks the noise floor, and a gentle de-esser.
 */
export const VOICE_CLEANUP_FILTERS = 'highpass=f=80,afftdn=nf=-25:tn=1,deesser=i=0.4,';

/**
 * Even out the voices (comma-terminated): a gentle compressor on the whole dialogue — 3:1 above
 * about −22 dB, slow enough not to pump — with make-up gain, so a whispered line and a shouted one
 * sit closer. The loudness pass sets the film's level afterwards.
 */
export const EVEN_VOICES_FILTERS =
  'acompressor=threshold=0.08:ratio=3:attack=15:release=300:knee=4:makeup=2,';

/** A sound placed on the effects track: a door slam at 12.4 s, at its own level. */
export type CutEffect = {
  id: string;
  url: string;
  name?: string;
  /** Film seconds where it starts. */
  atSec: number;
  /** Gain, 0–2 (1 = as recorded). */
  level?: number;
  /** Silent in the monitor and left out of the encode. */
  muted?: boolean;
  /** Stop it this many seconds in, with a 1 s fade (a temp-music cue); unset: to its end. */
  lengthSec?: number;
  /**
   * Music, not a sound (Part 19 G4): it fades in, joins the music bed and ducks under the lines
   * as the music track does (a temp-music cue). Unset: a sound effect on top of everything.
   */
  duck?: boolean;
  /**
   * Played over and over up to `lengthSec` (a scene's room tone from a few seconds of it); only
   * with a length.
   */
  loop?: boolean;
};

export const CUT_EFFECTS_MAX = 60;
/** Warn in the Effects panel once a cut reaches this many sounds (#838). */
export const CUT_EFFECTS_WARN_AT = 55;
export const normalizeEffectLevel = (value: unknown) => clamp(value, 0, 2, 1);
export const normalizeEffectAt = (value: unknown) =>
  Math.round(clamp(value, 0, 3600, 0) * 1000) / 1000;

/**
 * The cut's sound tracks as the encode mixes them (video-server-encode.ts): the music bed, the
 * ambience, the clips' own sound (talking clips' lines with it) and the narration voice-over.
 */
export type CutTrack = 'music' | 'ambience' | 'clips' | 'narration' | 'effects';
export const CUT_TRACKS: readonly CutTrack[] = [
  'clips',
  'narration',
  'music',
  'ambience',
  'effects',
];
export const CUT_TRACK_LABELS: Record<CutTrack, string> = {
  clips: 'Clip sound',
  narration: 'Narration',
  music: 'Music',
  ambience: 'Ambience',
  effects: 'Effects',
};

/**
 * A track's gain from mute and solo: 0 or 1. Solo (one track, the monitor only — never saved,
 * never encoded) silences every other track; a muted track is silent unless it is the solo.
 */
export function cutTrackGain(
  sound: Pick<CutSoundOptions, 'mutedTracks'> | null | undefined,
  track: CutTrack,
  solo?: CutTrack | null
): 0 | 1 {
  if (solo) return solo === track ? 1 : 0;
  return sound?.mutedTracks?.includes(track) ? 0 : 1;
}

/** The muted tracks with `track` muted or not. */
export function withTrackMuted(
  sound: CutSoundOptions | null | undefined,
  track: CutTrack,
  muted: boolean
): CutSoundOptions {
  const rest = (sound?.mutedTracks ?? []).filter(entry => entry !== track);
  const mutedTracks = muted ? [...rest, track] : rest;
  const { mutedTracks: _old, ...base } = sound ?? {};
  return mutedTracks.length ? { ...base, mutedTracks } : base;
}

/**
 * What the encode gets with the muted tracks left out: the music at level 0, every clip's own
 * sound at 0 (`clipKeys`; the lines level can't go below half), no ambience file, no narration.
 * `left` names them, for the status line.
 */
export function withMutedTracksLeftOut<
  O extends {
    musicLevel?: number;
    narrate?: boolean;
    sound?: CutSoundOptions;
    shotEdits?: { shots?: Record<string, { volume?: number } & Record<string, unknown>> } & Record<
      string,
      unknown
    >;
  },
>(options: O, clipKeys: readonly string[] = []): { options: O; left: CutTrack[] } {
  const muted = options.sound?.mutedTracks ?? [];
  if (!muted.length) return { options, left: [] };
  const next: O = { ...options };
  const left: CutTrack[] = [];
  if (muted.includes('music')) {
    next.musicLevel = 0;
    left.push('music');
  }
  if (muted.includes('clips') && clipKeys.length) {
    const shots = { ...(options.shotEdits?.shots ?? {}) };
    for (const key of clipKeys) shots[key] = { ...shots[key], volume: 0 };
    next.shotEdits = { ...(options.shotEdits ?? {}), shots };
    left.push('clips');
  }
  if (muted.includes('narration') && options.narrate) {
    next.narrate = false;
    left.push('narration');
  }
  if (muted.includes('ambience') && options.sound?.ambienceUrl) {
    const { ambienceUrl: _url, ambienceName: _name, ...sound } = next.sound ?? options.sound;
    next.sound = sound;
    left.push('ambience');
  }
  if (muted.includes('effects') && options.sound?.effects?.length) {
    const { effects: _effects, ...sound } = next.sound ?? options.sound;
    next.sound = sound;
    left.push('effects');
  }
  return { options: next, left };
}

/** The effects the encode mixes: unmuted, in time order. */
export function heardEffects(sound: CutSoundOptions | null | undefined): CutEffect[] {
  return (sound?.effects ?? [])
    .filter(effect => !effect.muted && effect.url)
    .sort((a, b) => a.atSec - b.atSec);
}

/** Stored effects, tidied: a url, a time and a level each. Never drops a stored sound (#838). */
export function normalizeCutEffects(raw: unknown): CutEffect[] {
  if (!Array.isArray(raw)) return [];
  const out: CutEffect[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const id = typeof e.id === 'string' ? e.id.trim().slice(0, 80) : '';
    const url = typeof e.url === 'string' ? e.url.trim() : '';
    if (!id || !url || seen.has(id)) continue;
    seen.add(id);
    const name = typeof e.name === 'string' ? e.name.trim().slice(0, 120) : '';
    out.push({
      id,
      url,
      ...(name ? { name } : {}),
      atSec: normalizeEffectAt(e.atSec),
      ...(e.level !== undefined && normalizeEffectLevel(e.level) !== 1
        ? { level: normalizeEffectLevel(e.level) }
        : {}),
      ...(e.muted === true ? { muted: true } : {}),
      ...(typeof e.lengthSec === 'number' && Number.isFinite(e.lengthSec) && e.lengthSec >= 1
        ? { lengthSec: Math.round(Math.min(600, e.lengthSec) * 10) / 10 }
        : {}),
      ...(e.duck === true ? { duck: true } : {}),
      ...(e.loop === true && typeof e.lengthSec === 'number' && e.lengthSec >= 1
        ? { loop: true }
        : {}),
    });
  }
  return out.sort((a, b) => a.atSec - b.atSec);
}

/** Whether adding/updating `id` stays within CUT_EFFECTS_MAX (existing ids may always be edited). */
export function canAddCutEffect(sound: CutSoundOptions | null | undefined, id: string): boolean {
  const effects = sound?.effects ?? [];
  return effects.some(effect => effect.id === id) || effects.length < CUT_EFFECTS_MAX;
}

/** How many sounds from a batch fit before CUT_EFFECTS_MAX, and how many must be skipped (#838). */
export function cutEffectsBatchFits(
  existingCount: number,
  incomingCount: number
): { fit: number; skipped: number } {
  const remaining = Math.max(0, CUT_EFFECTS_MAX - Math.max(0, existingCount));
  const incoming = Math.max(0, incomingCount);
  const fit = Math.min(incoming, remaining);
  return { fit, skipped: incoming - fit };
}

/** Error message when a cut has more heard (non-muted) sounds than CUT_EFFECTS_MAX, or null (#838). */
export function tooManyHeardEffectsMessage(
  sound: CutSoundOptions | null | undefined
): string | null {
  const heard = heardEffects(sound).length;
  if (heard <= CUT_EFFECTS_MAX) return null;
  const over = heard - CUT_EFFECTS_MAX;
  return `This cut has ${heard} heard sounds, more than the ${CUT_EFFECTS_MAX}-sound limit. Remove or mute ${over} before cutting the film.`;
}

/** The sound with one effect added, changed (by id) or removed (patch null). */
export function withCutEffect(
  sound: CutSoundOptions | null | undefined,
  id: string,
  patch: Partial<CutEffect> | null
): CutSoundOptions {
  const { effects = [], ...rest } = sound ?? {};
  const at = effects.findIndex(effect => effect.id === id);
  // Refuse a new sound past the limit instead of dropping an existing one (#838).
  if (patch !== null && at < 0 && effects.length >= CUT_EFFECTS_MAX) {
    return sound ?? {};
  }
  const next =
    patch === null
      ? effects.filter(effect => effect.id !== id)
      : at >= 0
        ? effects.map(effect => (effect.id === id ? { ...effect, ...patch, id } : effect))
        : [...effects, { atSec: 0, url: '', ...patch, id }];
  const clean = normalizeCutEffects(next);
  return clean.length ? { ...rest, effects: clean } : rest;
}

/** A music cue's fade in (Part 19 G4): stretches blend instead of starting on a hit. */
export const MUSIC_CUE_FADE_IN_SEC = 1.5;

/**
 * A music cue's loudness before its level (2026-11-07): ACE-Step's cues came out at -12 LUFS
 * (one at -26), so at their 0.6 level they played as loud as the lines (-16 LUFS) and drowned
 * them. At -24, a cue at 0.6 sits about 11 dB under the dialogue before it ducks.
 */
export const MUSIC_CUE_LUFS = -24;

/**
 * The music ducked under the lines (an ffmpeg graph fragment): `[bed]` compressed by `[side]`,
 * out as `[out]`. Both are padded to the film's end before this.
 *
 * The two go through amerge first, then are split back (#497). sidechaincompress ends its output
 * the moment either input ends and drops what it holds of the other — and the music (a WAV, read
 * in a blink) often reached its end while the lines (decoded clips through a long chain) were
 * still on their way. On a busy machine the film's sound then stopped up to 0.23 s early (once
 * 5.8 s early). amerge waits for both and ends at the shorter, so after it the two arrive in step
 * and none of either is dropped. The samples are the same as before (the split is a copy).
 */
export function duckUnderLinesFilter(bed: string, side: string, out: string): string {
  return (
    `[${bed}][${side}]amerge=inputs=2,asplit=2[${out}_m0][${out}_m1];` +
    `[${out}_m0]pan=stereo|c0=c0|c1=c1[${out}_bed];[${out}_m1]pan=stereo|c0=c2|c1=c3[${out}_side];` +
    `[${out}_bed][${out}_side]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=400[${out}]`
  );
}

/**
 * The effects in an ffmpeg graph (the encode): each from its input, at its level, delayed to its
 * time; mixed into `[fx]` (or `[label]`: music cues are `cue`), padded or cut to the film's end.
 * A music cue fades in. Null when there are none.
 */
export function effectsFilterParts(input: {
  effects: ReadonlyArray<{
    input: number;
    atSec: number;
    level?: number;
    lengthSec?: number;
    duck?: boolean;
  }>;
  endSec: number;
  stereo: string;
  fadeOut: string;
  label?: string;
}): { parts: string[]; label: string } | null {
  const out = input.label ?? 'fx';
  const placed = input.effects.filter(effect => effect.atSec < input.endSec);
  if (!placed.length) return null;
  const parts = placed.map((effect, k) => {
    const level = normalizeEffectLevel(effect.level);
    // A set length: cut there with a second's fade (a cue that would run into the next).
    const length =
      effect.lengthSec && effect.lengthSec >= 1
        ? `,atrim=0:${effect.lengthSec},afade=t=out:st=${Math.max(0, effect.lengthSec - 1)}:d=1`
        : '';
    const fadeIn = effect.duck ? `,afade=t=in:st=0:d=${MUSIC_CUE_FADE_IN_SEC}` : '';
    // A music cue at one loudness, whatever the model made (loudnorm runs at 192 kHz: back after).
    const evened = effect.duck ? `,loudnorm=I=${MUSIC_CUE_LUFS}:TP=-2:LRA=11,${input.stereo}` : '';
    return `[${effect.input}:a]${input.stereo},asetpts=PTS-STARTPTS${evened}${length}${fadeIn}${level !== 1 ? `,volume=${level}` : ''},adelay=${Math.round(effect.atSec * 1000)}:all=1[${out}${k}]`;
  });
  const labels = placed.map((_, k) => `[${out}${k}]`).join('');
  parts.push(
    `${labels}${placed.length > 1 ? `amix=inputs=${placed.length}:duration=longest:normalize=0,` : ''}apad=whole_dur=${input.endSec},atrim=0:${input.endSec},${input.fadeOut}[${out}]`
  );
  return { parts, label: out };
}

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;

export const normalizeMusicStartSec = (value: unknown) => clamp(value, 0, 600, 0);
export const normalizeMusicFadeInSec = (value: unknown) => clamp(value, 0, 8, 0);
export const normalizeMusicFadeOutSec = (value: unknown) => clamp(value, 0, 8, 1);
export const normalizeAmbienceLevel = (value: unknown) => clamp(value, 0, 1, 0.35);

/** A clean copy (unknown fields dropped, numbers clamped); null when nothing is set. */
export function normalizeCutSound(value: unknown): CutSoundOptions | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const out: CutSoundOptions = {};
  if (v.musicStartSec !== undefined) out.musicStartSec = normalizeMusicStartSec(v.musicStartSec);
  if (v.musicFadeInSec !== undefined)
    out.musicFadeInSec = normalizeMusicFadeInSec(v.musicFadeInSec);
  if (v.musicFadeOutSec !== undefined)
    out.musicFadeOutSec = normalizeMusicFadeOutSec(v.musicFadeOutSec);
  const ambience = typeof v.ambienceUrl === 'string' ? v.ambienceUrl.trim() : '';
  if (ambience) out.ambienceUrl = ambience;
  if (typeof v.ambienceName === 'string' && v.ambienceName.trim())
    out.ambienceName = v.ambienceName.trim().slice(0, 120);
  if (v.ambienceLevel !== undefined) out.ambienceLevel = normalizeAmbienceLevel(v.ambienceLevel);
  const effects = normalizeCutEffects(v.effects);
  if (effects.length) out.effects = effects;
  const musicKeys = normalizeCutLevelKeys(v.musicKeys);
  if (musicKeys.length) out.musicKeys = musicKeys;
  if (v.voiceCleanup === true) out.voiceCleanup = true;
  if (v.evenVoices === true) out.evenVoices = true;
  const muted = Array.isArray(v.mutedTracks)
    ? CUT_TRACKS.filter(track => (v.mutedTracks as unknown[]).includes(track))
    : [];
  if (muted.length) out.mutedTracks = muted;
  return Object.keys(out).length ? out : null;
}

/** The music's gain at film time `t` from its fades (1 = full; the level applies on top). */
export function musicFadeGainAt(
  t: number,
  totalSec: number,
  sound?: CutSoundOptions | null
): number {
  const fadeIn = normalizeMusicFadeInSec(sound?.musicFadeInSec);
  const fadeOut = Math.min(normalizeMusicFadeOutSec(sound?.musicFadeOutSec), totalSec);
  let gain = 1;
  if (fadeIn > 0 && t < fadeIn) gain = Math.max(0, t / fadeIn);
  if (fadeOut > 0 && t > totalSec - fadeOut)
    gain = Math.min(gain, Math.max(0, (totalSec - t) / fadeOut));
  return gain;
}

/** The longest J / L overlap Cut offers. */
export const MAX_SOUND_OVERLAP_SEC = 3;

/**
 * A clip's J / L cut, clamped to the sound the file has around what plays: a J cut can only
 * start the sound before the picture as far as the clip's in point leaves (a clip played from its
 * start has nothing before it), an L cut only as far as the file runs past the out point. Not on
 * a sped-up / slowed or reversed clip.
 */
export function soundOverlap(input: {
  /** Where the picture starts in the file. */
  fromSec: number;
  /** How long the picture plays (cut seconds). */
  holdSec: number;
  /** The file's length (null when unknown — no L cut then). */
  fullSec: number | null;
  speed?: number;
  reverse?: boolean;
  leadSec?: number;
  tailSec?: number;
}): { leadSec: number; tailSec: number } {
  if ((input.speed ?? 1) !== 1 || input.reverse) return { leadSec: 0, tailSec: 0 };
  const lead = Math.min(
    clamp(input.leadSec, 0, MAX_SOUND_OVERLAP_SEC, 0),
    Math.max(0, input.fromSec)
  );
  const after =
    input.fullSec != null ? Math.max(0, input.fullSec - (input.fromSec + input.holdSec)) : 0;
  const tail = Math.min(clamp(input.tailSec, 0, MAX_SOUND_OVERLAP_SEC, 0), after);
  return {
    leadSec: Math.round(lead * 1000) / 1000,
    tailSec: Math.round(tail * 1000) / 1000,
  };
}
