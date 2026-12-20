/**
 * The film's script (Film item 3, owner 2026-12-10): which of a Cast's scripts the Film page's
 * steps row follows, and what it has made so far. With one, the row is Cast · Outfit · Script ·
 * Run · Cut (step-machine.ts `derivePlayJourney`); with none, the Short's row as before.
 *
 * Until a film names its own script (Film item 6) the rule is: the run's script when the run is
 * this Cast's and not the Short's, else the Cast's newest script that is not archived and not the
 * board's current Short. Only the board's current Short is left out (owner's answer, question 2):
 * an older short's script can't be told from a written one, so it can switch a Cast to this row.
 * Pure.
 */
import { parseScript } from '../script/parse';
import type { SavedScript } from '../day/scene-scripts';
import type { SceneRun } from '../day/scene-run';
import { scriptRunProgress } from '../day/scene-run';
import { resolveSpeakers, type ScriptCastMember } from '../day/script-cast';
import { keptTakeOf, type SavedScene } from '../day/scenes';
import type { PlayFilmScript } from './step-machine';

/** A run that can still render: another script's run in one of these is "going". */
const LIVE_RUN_STATES = new Set(['prepared', 'running', 'paused', 'handed']);

const usable = (script: SavedScript, castId: string, shortScriptId: string) =>
  script.castId === castId && !script.archivedAt && script.id !== shortScriptId;

/** The §3 rule: the script this Cast's film follows, or null (the Short's row). */
export function pickFilmScript(input: {
  castId: string;
  scripts: readonly SavedScript[];
  run: Pick<SceneRun, 'castId' | 'scriptId'> | null | undefined;
  /** The board's current Short script (Day's `shortLink.scriptId`), any Cast's. */
  shortScriptId?: string | null;
}): SavedScript | null {
  const castId = input.castId.trim();
  if (!castId) return null;
  const shortScriptId = input.shortScriptId?.trim() ?? '';
  const runScriptId = input.run?.castId === castId ? input.run.scriptId?.trim() : '';
  if (runScriptId) {
    const fromRun = input.scripts.find(script => script.id === runScriptId);
    if (fromRun && usable(fromRun, castId, shortScriptId)) return fromRun;
  }
  let newest: SavedScript | null = null;
  for (const script of input.scripts) {
    if (!usable(script, castId, shortScriptId)) continue;
    if (!newest || script.updatedAt > newest.updatedAt) newest = script;
  }
  return newest;
}

/** The parsed scene count and speaking parts, by script id and `updatedAt` (a script can be 200 KB). */
const parsedCache = new Map<string, { at: number; scenes: number; speakers: string[] }>();
const PARSED_CACHE_MAX = 48;

function readScript(script: SavedScript): { scenes: number; speakers: string[] } {
  const hit = parsedCache.get(script.id);
  if (hit && hit.at === script.updatedAt) return hit;
  const parsed = parseScript(script.source);
  const entry = {
    at: script.updatedAt,
    scenes: parsed.scenes.length,
    speakers: parsed.scenes.flatMap(scene => scene.speakers),
  };
  parsedCache.delete(script.id);
  parsedCache.set(script.id, entry);
  if (parsedCache.size > PARSED_CACHE_MAX) {
    const oldest = parsedCache.keys().next().value;
    if (oldest !== undefined) parsedCache.delete(oldest);
  }
  return entry;
}

/** A Cast member as the Outfit card reads them: dressed when their active look keeps an outfit. */
export type FilmScriptPerson = ScriptCastMember & { dressed: boolean };

/**
 * What the film's script has made (the steps row's states and its cards' lines): scenes written,
 * shots planned, made and kept, this script's run or the one going on another, and who is in it.
 */
export function filmScriptSummary(input: {
  script: SavedScript;
  run: SceneRun | null | undefined;
  /** The Cast's Scenes (Shot): a planned shot is made once its Scene exists, kept with a kept take. */
  scenes: readonly SavedScene[];
  /** Every Cast member, for Who's who and the Outfit count. */
  cast: readonly FilmScriptPerson[];
}): PlayFilmScript {
  const { script, run } = input;
  const { scenes, speakers } = readScript(script);
  const byId = new Map(input.scenes.map(scene => [scene.id, scene]));
  const shots = script.shots ?? [];
  let shotsMade = 0;
  let shotsKept = 0;
  for (const shot of shots) {
    const scene = shot.madeSceneId ? byId.get(shot.madeSceneId) : undefined;
    if (!scene) continue;
    shotsMade += 1;
    if (keptTakeOf(scene)) shotsKept += 1;
  }
  const progress = run ? scriptRunProgress(run, script.id) : null;
  const otherRun =
    run && !progress && LIVE_RUN_STATES.has(run.state)
      ? { label: run.label.trim() || 'a run', state: run.state }
      : null;

  // Who's who as Script shows it: each speaking part's Cast member (decided or suggested), and the
  // lead, who is in their own film whether or not they speak.
  const resolved = resolveSpeakers(speakers, input.cast, script.castMap);
  const ids = new Set<string>([script.castId]);
  let notInCast = 0;
  for (const part of resolved) {
    if (typeof part.castId === 'string' && part.castId) ids.add(part.castId);
    else notInCast += 1;
  }
  const people = [...ids].map(id => input.cast.find(member => member.id === id));
  return {
    scriptId: script.id,
    castId: script.castId,
    name: script.name,
    scenes,
    shotsPlanned: shots.length,
    shotsMade,
    shotsKept,
    run: progress,
    otherRun,
    people: {
      ids: [...ids],
      total: ids.size,
      dressed: people.filter(member => member?.dressed).length,
      notInCast,
    },
  };
}
