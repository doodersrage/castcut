/**
 * Unchecked takes, part 3 (2026-12-06): what a server run keeps so the checks that couldn't run
 * on its takes (the LLM busy, timed out, no vision model — play-checks.ts) can be run again once
 * the run is over and the LLM is free, as Gallery tags are (run-recheck-server.ts runs them).
 *
 * A take's report (run-take-server.ts ServerTakeReport) lives in memory while the run renders and
 * can't be stored as it is (its edit queue, its wardrobe lookup, the whole tool cache): the fields
 * the checks read are snapshotted here as the take is checked. When the run ends the queue is
 * settled (queueRunRecheck): only takes still unchecked, kept takes first, a kept clip's drift
 * added. Pure; the server's.
 */
import type { CharacterRecord } from '@/lib/character/os';
import type { GalleryPlayChecks } from '@/lib/gallery/comfyui-gallery-entry';
import {
  TAKE_CHECK_KINDS,
  normalizeTakeUnchecked,
  type TakeCheckKind,
  type TakeUncheckedCheck,
} from '@/lib/gallery/play-checks';
import type { DayToolCache } from '@/lib/play/settings';
import { takeCheckAdvisories, takeCheckMisses } from './episode-run';
import type { DaySlot } from './planner';
import type { ServerTakeReport } from './run-take-server';
import { runRecheckDoneLine, type SceneRunRecheck } from './scene-run';
import type { StillPoseExpectation } from './still-review';

/** The tool settings the checks read (serverChecksPlan, serverReviewInput, expectedMarks). */
const REPORT_SETTINGS = [
  'dayMood',
  'allowCompanions',
  'intimateMix',
  'customGarmentDescription',
  'autoReviewStills',
  'checkMarks',
  'poseMissRedo',
] as const;

/** A take's report as stored for its re-check: what the checks read, nothing else. */
export type RecheckReport = {
  prompt?: string;
  drawnPeople?: number;
  /** Only when the pose (Auto-review) is to be checked again. */
  poseExpectation?: StillPoseExpectation;
  slot: DaySlot;
  toolSettings: Partial<Pick<DayToolCache, (typeof REPORT_SETTINGS)[number]>>;
  /** The Cast's id and marks (the marks check). */
  character?: { id?: string; marks?: CharacterRecord['marks'] };
  leadNoun: ServerTakeReport['leadNoun'];
  plate: { filename?: string; imageUrl?: string } | null;
  /** The slot's wardrobe label, as text (the report's lookup can't be stored). */
  wardrobeLabel: string;
};

/** One take whose checks are to run again (by its job id: the still's, or a kept clip's). */
export type RecheckEntry = {
  sceneId: string;
  /** The still the checks look at. */
  imageUrl: string;
  /** A clip's drift or hearing: the clip. */
  clipUrl?: string;
  /**
   * A clip's hearing: the line it should say ('' or absent: it should say nothing). Set on a
   * clip filed later from a server run (clip-backfill.ts) — the line its shot had then.
   */
  line?: string;
  /** The kinds it was left unchecked for. */
  kinds: TakeCheckKind[];
  /** The Scene's kept take (checked first; its "not checked" is on To check). */
  kept?: boolean;
  /** No report for a clip's drift. */
  report?: RecheckReport;
  /** Tries that found the LLM busy again (it waits, then tries again; three at most). */
  tries?: number;
};

export type RunRecheckQueue = Record<string, RecheckEntry>;

/** Times a take is tried again while the LLM keeps answering busy. */
export const RECHECK_BUSY_TRIES = 3;

/** The checks a re-check can run again. A Make longer keyframe and the shoes can't be (said why). */
export const RECHECKABLE_KINDS: readonly TakeCheckKind[] = [
  'room',
  'marks',
  'pose',
  'realism',
  'review',
  'drift',
  'hearing',
];

/** The checks of a clip (its own entry): the rest are its still's. */
export const CLIP_CHECK_KINDS: readonly TakeCheckKind[] = ['drift', 'hearing'];

/** The report's fields the checks read, snapshotted for the re-check. */
export function recheckReportOf(
  report: ServerTakeReport,
  kinds: readonly TakeCheckKind[]
): RecheckReport {
  const settings = report.toolSettings as Partial<DayToolCache> | undefined;
  const toolSettings: RecheckReport['toolSettings'] = {};
  for (const key of REPORT_SETTINGS) {
    const value = settings?.[key];
    if (value !== undefined) (toolSettings as Record<string, unknown>)[key] = value;
  }
  const marks = report.character?.marks;
  let label = '';
  try {
    label = report.wardrobeLabel(report.slot.wardrobeId) ?? '';
  } catch {
    label = '';
  }
  return {
    ...(report.prompt ? { prompt: report.prompt } : {}),
    ...(typeof report.drawnPeople === 'number' ? { drawnPeople: report.drawnPeople } : {}),
    ...(report.poseExpectation && (kinds.includes('pose') || kinds.includes('review'))
      ? { poseExpectation: report.poseExpectation }
      : {}),
    slot: report.slot,
    toolSettings,
    ...(report.character
      ? { character: { id: report.character.id, ...(marks ? { marks } : {}) } }
      : {}),
    leadNoun: report.leadNoun,
    plate: report.plate
      ? {
          ...(report.plate.filename ? { filename: report.plate.filename } : {}),
          ...(report.plate.imageUrl ? { imageUrl: report.plate.imageUrl } : {}),
        }
      : null,
    wardrobeLabel: label,
  };
}

/** The report again, as the checks take it (its wardrobe lookup answers the stored label). */
export function reportFromRecheck(snapshot: RecheckReport): ServerTakeReport {
  return {
    ...(snapshot.prompt ? { prompt: snapshot.prompt } : {}),
    ...(typeof snapshot.drawnPeople === 'number' ? { drawnPeople: snapshot.drawnPeople } : {}),
    ...(snapshot.poseExpectation ? { poseExpectation: snapshot.poseExpectation } : {}),
    slot: snapshot.slot,
    toolSettings: snapshot.toolSettings as DayToolCache,
    ...(snapshot.character ? { character: snapshot.character as CharacterRecord } : {}),
    leadNoun: snapshot.leadNoun,
    plate: snapshot.plate,
    wardrobeLabel: () => snapshot.wardrobeLabel,
  };
}

/** The kinds a take's checks left unchecked, now. */
export function uncheckedKindsOf(checks: Partial<GalleryPlayChecks> | undefined): TakeCheckKind[] {
  return (normalizeTakeUnchecked(checks?.unchecked) ?? []).map(entry => entry.check);
}

/**
 * A landed take's entry for the re-check, while the run renders (run-loop-server.ts): null when
 * none of its checks was left unchecked, or there is no report to check it from.
 */
export function recheckEntryOf(input: {
  sceneId: string;
  imageUrl: string;
  checks: GalleryPlayChecks | undefined;
  report: ServerTakeReport | undefined;
}): RecheckEntry | null {
  const kinds = uncheckedKindsOf(input.checks);
  if (!kinds.length || !input.report) return null;
  return {
    sceneId: input.sceneId,
    imageUrl: input.imageUrl,
    kinds,
    report: recheckReportOf(input.report, kinds),
  };
}

/** As stored: the entries that can be read. */
export function normalizeRunRecheckQueue(raw: unknown): RunRecheckQueue {
  if (!raw || typeof raw !== 'object') return {};
  const out: RunRecheckQueue = {};
  for (const [promptId, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = value as Partial<RecheckEntry> | null;
    if (!promptId || !entry || typeof entry !== 'object') continue;
    if (typeof entry.sceneId !== 'string' || typeof entry.imageUrl !== 'string') continue;
    const kinds = (Array.isArray(entry.kinds) ? entry.kinds : []).filter(
      (kind, index, all): kind is TakeCheckKind =>
        TAKE_CHECK_KINDS.includes(kind as TakeCheckKind) && all.indexOf(kind) === index
    );
    if (!kinds.length) continue;
    const report =
      entry.report && typeof entry.report === 'object' && entry.report.slot ? entry.report : null;
    out[promptId] = {
      sceneId: entry.sceneId,
      imageUrl: entry.imageUrl,
      ...(typeof entry.clipUrl === 'string' && entry.clipUrl ? { clipUrl: entry.clipUrl } : {}),
      ...(typeof entry.line === 'string' && entry.line.trim() ? { line: entry.line.trim() } : {}),
      kinds,
      ...(entry.kept === true ? { kept: true } : {}),
      ...(report ? { report: report as RecheckReport } : {}),
      ...(typeof entry.tries === 'number' && entry.tries > 0
        ? { tries: Math.min(RECHECK_BUSY_TRIES, Math.round(entry.tries)) }
        : {}),
    };
  }
  return out;
}

type RecheckScenes = {
  scenes?: readonly {
    id: string;
    keptTakeId?: string;
    takes: readonly {
      id: string;
      promptId?: string;
      imageUrl: string;
      clipUrl?: string;
      clipPromptId?: string;
    }[];
  }[];
};

/** The kept take's job id per Scene (its still's), and its clip's. */
export function keptJobsOf(tool: RecheckScenes): Map<string, { still: string; clip?: string }> {
  const out = new Map<string, { still: string; clip?: string }>();
  for (const scene of tool.scenes ?? []) {
    const kept = scene.takes.find(take => take.id === scene.keptTakeId);
    if (!kept) continue;
    out.set(scene.id, {
      still: kept.promptId ?? kept.id,
      ...(kept.clipPromptId ? { clip: kept.clipPromptId } : {}),
    });
  }
  return out;
}

/**
 * The queue once the run is over: the takes collected while it rendered whose checks are still
 * unchecked (each with the kinds left now), and a kept clip's drift (from the Scene's kept take).
 * Kept takes are marked and come first. Empty when nothing is left to check again.
 */
export function queueRunRecheck(input: {
  collected: RunRecheckQueue;
  checks: Record<string, GalleryPlayChecks>;
  sceneTool: RecheckScenes;
}): RunRecheckQueue {
  const kept = keptJobsOf(input.sceneTool);
  const keptIds = new Set([...kept.values()].map(job => job.still));
  const entries: [string, RecheckEntry][] = [];
  for (const [promptId, entry] of Object.entries(input.collected)) {
    // A still's own checks (its clip's drift and hearing are the clip's); a keyframe or the shoes
    // can't be. A clip queued as one (filed later from the run: clip-backfill.ts) keeps its own.
    const kinds = uncheckedKindsOf(input.checks[promptId]).filter(
      kind =>
        RECHECKABLE_KINDS.includes(kind) &&
        (entry.clipUrl ? CLIP_CHECK_KINDS.includes(kind) : !CLIP_CHECK_KINDS.includes(kind))
    );
    if (!kinds.length) continue;
    entries.push([promptId, { ...entry, kinds, ...(keptIds.has(promptId) ? { kept: true } : {}) }]);
  }
  // A kept clip's drift: on the clip's own checks (animate-kept.ts records it there).
  for (const scene of input.sceneTool.scenes ?? []) {
    const job = kept.get(scene.id);
    if (!job?.clip) continue;
    if (!uncheckedKindsOf(input.checks[job.clip]).includes('drift')) continue;
    const take = scene.takes.find(item => item.id === scene.keptTakeId);
    if (!take?.clipUrl) continue;
    entries.push([
      job.clip,
      {
        sceneId: scene.id,
        imageUrl: take.imageUrl,
        clipUrl: take.clipUrl,
        kinds: ['drift'],
        kept: true,
      },
    ]);
  }
  entries.sort(([, a], [, b]) => Number(b.kept === true) - Number(a.kept === true));
  return Object.fromEntries(entries);
}

/** How many checks a queue holds (one per take and kind). */
export function recheckQueueSize(queue: RunRecheckQueue): number {
  return Object.values(queue).reduce((sum, entry) => sum + entry.kinds.length, 0);
}

/**
 * A run's To check line with the given phrases taken out (each one the formatter wrote —
 * uncheckedCheckPhrase — and the ", " or "; " that joined it). '' when nothing is left.
 */
export function withoutCheckPhrases(text: string, phrases: readonly string[]): string {
  let out = text;
  for (const phrase of phrases) {
    if (!phrase) continue;
    for (let at = out.indexOf(phrase); at >= 0; at = out.indexOf(phrase)) {
      let start = at;
      let end = at + phrase.length;
      const after = out.slice(end, end + 2);
      const before = out.slice(Math.max(0, start - 2), start);
      if (after === ', ' || after === '; ') end += 2;
      else if (before === ', ' || before === '; ') start -= 2;
      out = out.slice(0, start) + out.slice(end);
    }
  }
  return out.trim();
}

/** What a re-check found wrong, in the words a run's To check uses (episode-run.ts). */
export function recheckFoundWords(found: Partial<GalleryPlayChecks>): string[] {
  const checks = { ...found, at: 0 } as GalleryPlayChecks;
  const words = [...takeCheckMisses(checks), ...takeCheckAdvisories(checks)];
  if (found.clipDrift?.trim()) words.push(`its clip drifts (${found.clipDrift.trim()})`);
  return words;
}

/**
 * The Scene's To check after a re-check of its kept take: the phrases of the checks that ran
 * taken out, what they found added (each once). Undefined when nothing is left on it.
 */
export function recheckedFlag(
  flag: string | undefined,
  ranPhrases: readonly string[],
  found: readonly string[]
): string | undefined {
  const left = withoutCheckPhrases(flag ?? '', ranPhrases);
  const added = found.filter(word => word && !left.includes(word));
  const next = [left, ...added].filter(Boolean).join(', ');
  return next || undefined;
}

/** The line said once the re-check is over (scene-run.ts runRecheckDoneLine says it). */
export function recheckDoneNote(recheck: SceneRunRecheck, waitingSetup = 0): string {
  return runRecheckDoneLine({
    recheck: { ...recheck, state: 'done', ...(waitingSetup ? { waitingSetup } : {}) },
  });
}

/**
 * Whether a Scene's kept take (its still, or its clip) still has a check left undone because the
 * LLM is switched off — what the run's checksOff counted it for (episode-run.ts countKeptTake).
 */
export function keptTakeCheckedOff(
  checks: Record<string, Partial<GalleryPlayChecks> | undefined>,
  job: { still: string; clip?: string } | undefined
): boolean {
  if (!job) return false;
  return [job.still, job.clip].some(id =>
    id ? (normalizeTakeUnchecked(checks[id]?.unchecked) ?? []).some(e => e.reason === 'off') : false
  );
}

/** A run's recheck record (SceneRun.recheck), from its counts. */
export function recheckRecord(
  state: SceneRunRecheck['state'],
  counts: { total: number; cleared: number; flagged: number; left: number; waitingSetup?: number },
  at: number
): SceneRunRecheck {
  return {
    state,
    total: counts.total,
    cleared: counts.cleared,
    flagged: counts.flagged,
    ...(counts.left ? { left: counts.left } : {}),
    ...(counts.waitingSetup ? { waitingSetup: counts.waitingSetup } : {}),
    at,
  };
}

/** The unchecked entries of these kinds on a take's checks. */
export function uncheckedOfKinds(
  checks: Partial<GalleryPlayChecks> | undefined,
  kinds: readonly TakeCheckKind[]
): TakeUncheckedCheck[] {
  return (normalizeTakeUnchecked(checks?.unchecked) ?? []).filter(entry =>
    kinds.includes(entry.check)
  );
}
