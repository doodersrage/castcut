/**
 * "Then the cut", option B (stage 1, 2026-12-07): a run that finishes with "cut the film when it's
 * done" is marked ready to cut, and the server reads ahead every line the cut will need whose key
 * it can build exactly as the page will (cut-lines.ts — one builder for both). The next time any
 * page opens, "Cut it now" opens Cut with ?autocut=1: the page's own cut, unchanged, which finds
 * those lines already read. Pure: the plan, the mark as stored, its words and the time estimate.
 * The server's side is cut-ready-server.ts.
 */
import type { CharacterRecord } from '../character/os';
import { castVoiceOf } from '../cast/voice';
import { sceneCutShots, type SavedScene } from '../day/scenes';
import type { RunLineCast } from '../day/run-bundle';
import type { KeyedShot } from './cut-plan';
import { MAX_CUE_SEC, MIN_CUE_SEC } from './temp-music';
import {
  cutSpeakerOf,
  spokenLinesOf,
  spokenReadOf,
  uniqueLinesByKey,
  lineSecsKeyOf,
  type LineToReadOnServer,
} from './cut-lines';
import type { StillLine } from './still-lines';

// ── The plan: which lines the server can read ahead ─────────────────────────────────────────

/** Why a line is left to the page. */
export type CutReadyLeftReason =
  /** Its speaker has no voice yet: the cut gives them one, and its key names that voice. */
  | 'noVoice'
  /** What its key needs isn't known here (the speaker's Cast record, the line's delivery). */
  | 'unbuilt'
  /** The server tried and couldn't read it. */
  | 'failed';

/**
 * The run's shots as Cut has them (scenes.ts sceneCutShots, keys `scenes:<id>`): the run's own
 * Scenes of its script with a kept take. Cut may play more (scenes added in Cut) or fewer (shots
 * left out): a line it plays that isn't here is read by the page; one here it doesn't play is a
 * read not used.
 */
export function cutReadyShots(
  run: { castId: string; scriptId?: string; items: ReadonlyArray<{ sceneId: string }> },
  scenes: readonly SavedScene[]
): KeyedShot[] {
  if (!run.scriptId) return [];
  const ids = new Set(run.items.map(item => item.sceneId));
  return sceneCutShots(
    scenes.filter(scene => ids.has(scene.id) && scene.fromScript?.scriptId === run.scriptId),
    run.castId,
    3,
    true
  ).map(shot => ({ ...shot, key: `scenes:${shot.key}` }));
}

/** Who says a line, as Cut will find them — or `known: false` when that can't be said here. */
export type CutReadySpeakers = {
  lead: CharacterRecord | undefined;
  speakerOf: (said: StillLine) => { known: boolean; who: CharacterRecord | undefined };
  byId: (id: string) => CharacterRecord | undefined;
};

/**
 * The run's Cast as it was at Start (its bundle): the lead, and the Cast members its lines name
 * (lineCast, in the Cast's order). A name the bundle didn't look up — a bundle from before, or a
 * line written since — isn't known.
 */
export function cutReadySpeakers(input: {
  castId: string;
  cast: readonly CharacterRecord[];
  lineCast?: RunLineCast;
}): CutReadySpeakers {
  const records = new Map<string, CharacterRecord>();
  for (const record of [...input.cast, ...(input.lineCast?.members ?? [])]) {
    if (!records.has(record.id)) records.set(record.id, record);
  }
  const lead = records.get(input.castId);
  const looked = new Set(input.lineCast?.names ?? []);
  const people = input.lineCast?.members ?? [];
  return {
    lead,
    byId: id => records.get(id),
    speakerOf: said => {
      if (said.speaker.lead) return { known: Boolean(lead), who: lead };
      if (!looked.has(said.speaker.name.toLowerCase())) return { known: false, who: undefined };
      return { known: true, who: cutSpeakerOf(said, { lead, people }) };
    },
  };
}

/** A still line of the run: who says it, or why it is left to the page before any delivery. */
export type CutReadyCandidate = {
  shot: KeyedShot;
  said: StillLine;
  who: CharacterRecord | undefined;
  left?: Exclude<CutReadyLeftReason, 'failed'>;
};

/** Each still line of the run's shots, and the ones left to the page already (no voice, unknown). */
export function cutReadyCandidates(
  shots: readonly KeyedShot[],
  speakers: CutReadySpeakers
): CutReadyCandidate[] {
  return spokenLinesOf(shots).map(({ shot, said }) => {
    const { known, who } = speakers.speakerOf(said);
    if (!known || !speakers.lead) return { shot, said, who, left: 'unbuilt' as const };
    if (who && !castVoiceOf(who.id, speakers.byId)) return { shot, said, who, left: 'noVoice' };
    return { shot, said, who };
  });
}

/** The lines to read ahead (each key as the page builds it), and the ones left to the page. */
export function planCutReadyLines(input: {
  candidates: readonly CutReadyCandidate[];
  speakers: CutReadySpeakers;
  /** Shot key → its delivery, as kept for the page (a line with none here is left). */
  deliveries: Readonly<Record<string, string>>;
}): {
  lines: LineToReadOnServer[];
  /** The key each line with one is read under, one a still line (a key twice: one read). */
  builtKeys: string[];
  total: number;
  left: { noVoice: number; unbuilt: number };
} {
  const { candidates, speakers, deliveries } = input;
  const left = { noVoice: 0, unbuilt: 0 };
  const lines: LineToReadOnServer[] = [];
  const builtKeys: string[] = [];
  const ctx = {
    speakerOf: (said: StillLine) => speakers.speakerOf(said).who,
    voiceOf: (id: string) => castVoiceOf(id, speakers.byId),
    deliveries,
    castSex: speakers.lead?.traits?.sex,
  };
  for (const candidate of candidates) {
    if (candidate.left) {
      left[candidate.left] += 1;
      continue;
    }
    if (!(candidate.shot.key in deliveries)) {
      left.unbuilt += 1;
      continue;
    }
    const spoken = spokenReadOf(candidate.shot, ctx);
    if (!spoken) continue;
    builtKeys.push(spoken.cacheKey);
    lines.push({
      key: spoken.cacheKey,
      secsKey: lineSecsKeyOf(spoken.cacheKey),
      input: spoken.input,
    });
  }
  return { lines: uniqueLinesByKey(lines), builtKeys, total: candidates.length, left };
}

// ── The time the page still takes ──────────────────────────────────────────────────────────

/**
 * About how long one music cue takes to make: ACE-Step renders one in about ten seconds
 * (docs/guide-film.md, Music by scene), plus its turn in ComfyUI's queue and placing it.
 */
export const CUT_READY_CUE_SECONDS = 20;
/**
 * How much faster than real time the server encodes a film (measured 2026-12-02 on a 24-core
 * machine: a 5.2-minute, 60-shot film at 1080p in 68 s, 4.6× — the encode and its loudness pass).
 */
export const CUT_READY_ENCODE_SPEED = 4.6;
/** The encode's fixed part (start, the loudness pass's first read, keeping the film). */
export const CUT_READY_ENCODE_FIXED_SECONDS = 20;
/** About how long the page takes to read one line itself (the voice engine: about a minute). */
export const CUT_READY_PAGE_LINE_SECONDS = 60;
/** About how long laying the cut out takes before its music (the monitor, the checks). */
export const CUT_READY_LAYOUT_SECONDS = 30;
/** Words a second a line is read at, for how long a still is held for it. */
const WORDS_PER_SECOND = 2.6;

export type CutReadyEstimate = {
  /** The whole estimate. */
  seconds: number;
  /** The film's length, about. */
  filmSec: number;
  /** Music cues, at most (one a script scene, a long one split; fewer when scenes share a feeling). */
  cues: number;
  /** Lines the page still reads itself. */
  pageLines: number;
};

/**
 * About how long the page's cut still takes once the lines are read ahead: laying it out, music
 * by scene (at most a cue a script scene), the lines left to the page, and the encode (from the
 * film's length). An estimate: the music's cues depend on the shots' feelings, which the page
 * reads; the encode on the machine.
 */
export function estimateCutReady(input: {
  shots: ReadonlyArray<{ kind?: string; holdSec?: number; sceneGroup?: string }>;
  /** Each still line's words (a still is held for its line). */
  lineWords?: readonly number[];
  pageLines: number;
}): CutReadyEstimate {
  const clips = input.shots.filter(shot => shot.kind === 'clip').length;
  const stills = input.shots.length - clips;
  const lineSec = (input.lineWords ?? []).reduce(
    (sum, words) => sum + Math.max(0, words / WORDS_PER_SECOND + 1 - 3),
    0
  );
  const filmSec = Math.round(clips * 4 + stills * 3 + lineSec);
  const scenes = new Set(input.shots.map(shot => shot.sceneGroup ?? '')).size;
  // A cue a stretch of one feeling: at most one a scene, a long one split every MAX_CUE_SEC.
  const cues = Math.max(
    1,
    Math.min(Math.max(scenes, Math.ceil(filmSec / MAX_CUE_SEC)), Math.ceil(filmSec / MIN_CUE_SEC))
  );
  const pageLines = Math.max(0, Math.round(input.pageLines));
  const seconds = Math.round(
    CUT_READY_LAYOUT_SECONDS +
      cues * CUT_READY_CUE_SECONDS +
      pageLines * CUT_READY_PAGE_LINE_SECONDS +
      CUT_READY_ENCODE_FIXED_SECONDS +
      filmSec / CUT_READY_ENCODE_SPEED
  );
  return { seconds, filmSec, cues, pageLines };
}

/** "about 6 minutes" (whole minutes, at least one). */
export function cutReadyMinutesText(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `about ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

// ── The mark, as stored (the server's job record, kind 'cut-ready') ─────────────────────────

export type CutReadyStatus = 'running' | 'ready' | 'cut' | 'error';

export type CutReadyCoverage = {
  /** The still lines of the run's shots. */
  total: number;
  /** Read ahead (now, or kept before). */
  ahead: number;
  left: { noVoice: number; unbuilt: number; failed: number };
};

export type CutReadyMark = {
  /** The run's id. */
  id: string;
  status: CutReadyStatus;
  castId: string;
  scriptId?: string;
  /** What it is ("The Spare Key"). */
  label: string;
  /** Where it got to: the lines planned (and their deliveries), then read. */
  step?: 'planning' | 'reading';
  linesJobId?: string;
  coverage?: CutReadyCoverage;
  estimate?: CutReadyEstimate;
  error?: string;
  startedAt: number;
  updatedAt: number;
  readyAt?: number;
  cutAt?: number;
};

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
const text = (value: unknown, max = 200): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/** A mark from untrusted JSON (a stored job row), or null when it isn't one. */
export function normalizeCutReadyMark(raw: unknown): CutReadyMark | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const id = text(value.id);
  const castId = text(value.castId);
  if (!id || !castId) return null;
  const status: CutReadyStatus =
    value.status === 'ready' || value.status === 'cut' || value.status === 'error'
      ? value.status
      : 'running';
  const coverage =
    value.coverage && typeof value.coverage === 'object'
      ? (value.coverage as Record<string, unknown>)
      : null;
  const left =
    coverage?.left && typeof coverage.left === 'object'
      ? (coverage.left as Record<string, unknown>)
      : {};
  const estimate =
    value.estimate && typeof value.estimate === 'object'
      ? (value.estimate as Record<string, unknown>)
      : null;
  const at = (key: string) => count(value[key]);
  return {
    id,
    status,
    castId,
    ...(text(value.scriptId) ? { scriptId: text(value.scriptId) } : {}),
    label: text(value.label, 120) || 'your episode',
    ...(value.step === 'planning' || value.step === 'reading' ? { step: value.step } : {}),
    ...(text(value.linesJobId) ? { linesJobId: text(value.linesJobId) } : {}),
    ...(coverage
      ? {
          coverage: {
            total: count(coverage.total),
            ahead: count(coverage.ahead),
            left: {
              noVoice: count(left.noVoice),
              unbuilt: count(left.unbuilt),
              failed: count(left.failed),
            },
          },
        }
      : {}),
    ...(estimate
      ? {
          estimate: {
            seconds: count(estimate.seconds),
            filmSec: count(estimate.filmSec),
            cues: count(estimate.cues),
            pageLines: count(estimate.pageLines),
          },
        }
      : {}),
    ...(text(value.error, 400) ? { error: text(value.error, 400) } : {}),
    startedAt: at('startedAt'),
    updatedAt: at('updatedAt'),
    ...(at('readyAt') ? { readyAt: at('readyAt') } : {}),
    ...(at('cutAt') ? { cutAt: at('cutAt') } : {}),
  };
}

/** Where "Cut it now" goes: Cut on the run's Scenes (its script's alone), cutting by itself. */
export function cutReadyHref(mark: Pick<CutReadyMark, 'castId' | 'scriptId'>): string {
  const only = mark.scriptId ? `&script=${encodeURIComponent(mark.scriptId)}` : '';
  return `/cut?from=scenes&character=${encodeURIComponent(mark.castId)}${only}&autocut=1`;
}

/** "read ahead: 40 of 46 lines; 6 left to the page (2 no voice yet, 4 key couldn't be built)". */
export function cutReadyCoverageLine(coverage: CutReadyCoverage): string {
  const { noVoice, unbuilt, failed } = coverage.left;
  const leftCount = noVoice + unbuilt + failed;
  const why = [
    noVoice ? `${noVoice} no voice yet` : '',
    unbuilt ? `${unbuilt} key couldn’t be built` : '',
    failed ? `${failed} not read (the server couldn’t)` : '',
  ].filter(Boolean);
  const of = `read ahead: ${coverage.ahead} of ${coverage.total} line${coverage.total === 1 ? '' : 's'}`;
  return leftCount ? `${of}; ${leftCount} left to the page (${why.join(', ')})` : of;
}

/** The notice when the lines are read: what's ready, how much was read ahead, how long it takes. */
export function cutReadyNotice(mark: CutReadyMark): { title: string; body: string } {
  const parts = [
    mark.label,
    mark.coverage ? cutReadyCoverageLine(mark.coverage) : '',
    mark.estimate
      ? `the cut takes ${cutReadyMinutesText(mark.estimate.seconds)} (an estimate: music by scene, the encode${
          mark.estimate.pageLines ? ', and the lines left to the page' : ''
        })`
      : '',
  ].filter(Boolean);
  return {
    title: 'Your episode is ready to cut',
    body: `${parts.join(' — ')}. Choose Cut it now when Castcut is open.`,
  };
}
