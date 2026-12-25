/**
 * Episode autopilot (2026-11-06): from a written episode to its film with nobody at the page —
 * what an overnight run needed a driver script for. After Write an episode, one option does each
 * step the guide (docs/guide-episode.md) lists: keep the script; confirm Who's who (the names
 * that match a Cast member); make the recurring parts Cast (script-new-cast.ts); draft every
 * scene's shots (your LLM, else the rules); prepare the run as an episode (keep the best take by
 * its checks, redo, animate) and start it; and, when it is done, cut it (useCutAutopilot). Pure:
 * the choices; the steps run in SceneScripts and the Scene page.
 */

import { RUN_MAX_TAKES, type SceneRun } from './scene-run';
import { EPISODE_REDO_MAX, type EpisodeRunAuto } from './episode-run';
import type { SpeakerResolution } from './script-cast';
import type { PlannedShot } from './script-shots';
import type { ParsedScript, ScriptScene } from '@/lib/script/parse';

export type EpisodeAutopilot = {
  /** Make the recurring parts Cast members (plates and all). */
  makeCast: boolean;
  /** Redos of a take that fails its checks (0–3). */
  redo: number;
  /** Animate the kept takes: none, only the shots with a line, or every shot. */
  animate: 'none' | 'lines' | 'all';
  /** Cut the film when the run is done. */
  cutWhenDone: boolean;
  /** Shoot the stills 16:9 (the Scene's wideStills): an episode is cut wide. Unset = on. */
  wideStills?: boolean;
  /** One room a scene: each script scene's empty room rendered once, every shot set in it. */
  oneRoom?: boolean;
  /**
   * Rendered by the server (run-loop-server.ts): stills, their checks and their clips go on with
   * the page closed. A server that can't take it (no server storage) leaves it to the page.
   */
  onServer?: boolean;
};

export const DEFAULT_EPISODE_AUTOPILOT: EpisodeAutopilot = {
  makeCast: true,
  redo: 1,
  animate: 'none',
  cutWhenDone: true,
  wideStills: true,
};

export function normalizeEpisodeAutopilot(raw: unknown): EpisodeAutopilot {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<EpisodeAutopilot>;
  return {
    makeCast: value.makeCast !== false,
    redo:
      typeof value.redo === 'number' && Number.isFinite(value.redo)
        ? Math.min(EPISODE_REDO_MAX, Math.max(0, Math.round(value.redo)))
        : DEFAULT_EPISODE_AUTOPILOT.redo,
    animate: value.animate === 'lines' || value.animate === 'all' ? value.animate : 'none',
    cutWhenDone: value.cutWhenDone !== false,
    wideStills: value.wideStills !== false,
    ...(value.oneRoom === true ? { oneRoom: true } : {}),
  };
}

/** Who's who the autopilot confirms: the parts whose name matches one Cast member. */
export function partsToConfirm(
  parts: readonly SpeakerResolution[]
): Array<{ speaker: string; castId: string }> {
  return parts.flatMap(part =>
    part.status === 'suggested' && part.castId
      ? [{ speaker: part.speaker, castId: part.castId }]
      : []
  );
}

/**
 * The prepared run as the autopilot starts it: an episode run (keep the best take, the redos,
 * the animation), its limits fitted to the script — a take per Scene and its redos, a day.
 */
export function autopilotRun(
  run: SceneRun,
  pilot: EpisodeAutopilot,
  /** Where the LLM gave up planning it (fallbackLines): kept with the run and in its log. */
  planNotes: readonly string[] = []
): SceneRun {
  const included = run.items.filter(item => item.include).length;
  const auto: EpisodeRunAuto = {
    keep: true,
    redo: pilot.redo,
    animate: pilot.animate !== 'none',
    ...(pilot.animate === 'lines' ? { animateOnly: 'lines' as const } : {}),
    ...(pilot.cutWhenDone ? { cutWhenDone: true } : {}),
    ...(pilot.oneRoom ? { oneRoom: true } : {}),
  };
  return {
    ...run,
    auto,
    maxTakes: Math.min(RUN_MAX_TAKES, Math.max(1, included * (1 + pilot.redo))),
    maxMinutes: 24 * 60,
    // Unattended: a reload (a restart, a crash) goes on by itself.
    resumeOnReload: true,
    ...(pilot.onServer ? { onServer: true } : {}),
    // Pinned at the top of What it did (SceneRunControls), past the log's own limit.
    ...(planNotes.length ? { planNotes: [...planNotes] } : {}),
  };
}

/**
 * A scene's words as written (its heading, then each element: who, what kind, the text), to see
 * later whether it was changed — the same wherever in the script it moved. Pure.
 */
export function sceneTextOf(scene: Pick<ScriptScene, 'heading' | 'elements'>): string {
  return [
    scene.heading.trim(),
    ...scene.elements.map(
      element => `${element.kind}|${element.speaker ?? ''}|${element.text.trim()}`
    ),
  ].join('\n');
}

/**
 * The scenes to draft again before the run: new ones, and those whose words changed since the
 * autopilot drafted them (the review point's edits). Pure.
 */
export function scenesToRedraft(
  parsed: Pick<ParsedScript, 'scenes'>,
  draftedText: Record<string, string>
): ScriptScene[] {
  return parsed.scenes.filter(scene => draftedText[scene.id] !== sceneTextOf(scene));
}

/** The scenes a run of the script renders (those with planned shots), and a note naming the rest. */
export function scenesInRun(
  scenes: readonly ScriptScene[],
  shots: readonly PlannedShot[] | undefined
): { planned: ScriptScene[]; note: string[] } {
  const planned = scenes.filter(scene => shots?.some(shot => shot.sceneId === scene.id));
  const left = scenes.flatMap((scene, at) =>
    planned.includes(scene) ? [] : [scene.heading || `scene ${at + 1}`]
  );
  if (!left.length) return { planned, note: [] };
  const names = [...left.slice(0, 3), ...(left.length > 3 ? [`and ${left.length - 3} more`] : [])];
  return {
    planned,
    note: [
      `Not in this run: ${left.length} of ${scenes.length} scenes, with no planned shots. Plan the shots on Script, then prepare a run: ${names.join('; ')}.`,
    ],
  };
}

/** About how long the LLM takes to draft one scene's shots (local model, 2026-11 runs: 23–39 s). */
export const AUTOPILOT_DRAFT_SECONDS_PER_SCENE = 30;
/** About how long making one Cast member takes on the page (the LLM's cast, then the plate). */
export const AUTOPILOT_CAST_SECONDS_PER_PART = 90;

/**
 * About how long the steps before the run take, in whole minutes (at least 1): drafting each
 * scene's shots (with the LLM; the rules are instant), the notes pass, making the Cast.
 */
export function autopilotMinutesBeforeRun(input: {
  scenes: number;
  parts: number;
  llm: boolean;
}): number {
  const seconds =
    (input.llm ? input.scenes * AUTOPILOT_DRAFT_SECONDS_PER_SCENE + 30 : 0) +
    input.parts * AUTOPILOT_CAST_SECONDS_PER_PART;
  return Math.max(1, Math.round(seconds / 60));
}
