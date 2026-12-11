/**
 * The test film (App-wide item 5): a small fixed film rendered end to end on a real ComfyUI before
 * a release, once with sign-in off and once with it on (docs/releasing.md). Its fixtures live in
 * scripts/testfilm: the script, the shot list the rules draft from it, and two made-up Cast
 * members. scripts/scene-real-render.mts `testfilm` drives it; this file holds the parts a unit
 * test can check without a browser or a GPU.
 */
import type { PlannedShot } from '../day/script-shots';

/** What a shot of the test film renders: its still only, or a clip of it too. */
export type TestFilmRender = 'still' | 'clip' | 'talking' | 'continuous';

export const TEST_FILM_RENDERS: readonly TestFilmRender[] = [
  'still',
  'clip',
  'talking',
  'continuous',
];

export type TestFilmShot = PlannedShot & { render: TestFilmRender };

export type TestFilmShotList = {
  version: 1;
  /** The lead's cue in the script (the script belongs to their Cast). */
  lead: string;
  /** Each speaking part's cue → the Cast id of its fixture file. */
  cast: Record<string, string>;
  shots: TestFilmShot[];
};

/** The shot list fixture, checked: a broken fixture stops the run before anything renders. */
export function parseTestFilmShotList(value: unknown): TestFilmShotList {
  const list = value as Partial<TestFilmShotList> | null;
  if (!list || typeof list !== 'object') throw new Error('the shot list is not an object');
  if (list.version !== 1) throw new Error(`unknown shot list version ${String(list.version)}`);
  if (typeof list.lead !== 'string' || !list.lead) throw new Error('the shot list has no lead');
  const cast = list.cast;
  if (!cast || typeof cast !== 'object' || !Object.keys(cast).length) {
    throw new Error('the shot list names no Cast');
  }
  if (!cast[list.lead]) throw new Error(`the lead ${list.lead} has no Cast id`);
  if (!Array.isArray(list.shots) || !list.shots.length) throw new Error('the shot list is empty');
  const ids = new Set<string>();
  for (const shot of list.shots) {
    if (!shot || typeof shot.id !== 'string' || typeof shot.sceneId !== 'string') {
      throw new Error('a shot has no id or scene');
    }
    if (ids.has(shot.id)) throw new Error(`shot ${shot.id} is listed twice`);
    ids.add(shot.id);
    if (!TEST_FILM_RENDERS.includes(shot.render)) {
      throw new Error(`shot ${shot.id} renders "${String(shot.render)}"`);
    }
    for (const who of shot.who ?? []) {
      if (!cast[who]) throw new Error(`shot ${shot.id} shows ${who}, who has no Cast id`);
    }
  }
  return list as TestFilmShotList;
}

/** The fields a shot's still and clip are made from: a change in any is a different film. */
const COMPARED = ['sceneId', 'purpose', 'framing', 'who', 'action', 'line', 'speaker'] as const;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Where the shots drafted on this install differ from the fixture, one line each (empty: the
 * same). A difference means the rules (or the script parser) changed: the run is then not the
 * same film as the accepted one, and the report says so.
 */
export function shotListDifferences(
  expected: readonly TestFilmShot[],
  drafted: readonly Partial<PlannedShot>[]
): string[] {
  const out: string[] = [];
  const byId = new Map(drafted.map(shot => [shot.id, shot]));
  for (const want of expected) {
    const got = byId.get(want.id);
    if (!got) {
      out.push(`${want.id}: not drafted`);
      continue;
    }
    for (const field of COMPARED) {
      if (!same(want[field], got[field])) {
        out.push(
          `${want.id}: ${field} is ${JSON.stringify(got[field] ?? null)}, the fixture has ${JSON.stringify(want[field] ?? null)}`
        );
      }
    }
  }
  const known = new Set(expected.map(shot => shot.id));
  for (const shot of drafted) {
    if (shot.id && !known.has(shot.id)) out.push(`${shot.id}: drafted, not in the fixture`);
  }
  return out;
}

/** The shots that get a clip, in film order (a continuous take after the shot it continues). */
export function testFilmClipShots(list: Pick<TestFilmShotList, 'shots'>): TestFilmShot[] {
  return list.shots.filter(shot => shot.render !== 'still');
}

/**
 * Each continuous take must follow a shot of its own script scene that gets a clip: its clip
 * starts on that clip's last frame (day/continuous-take.ts). Problems, one line each.
 */
export function continuousTakeProblems(list: Pick<TestFilmShotList, 'shots'>): string[] {
  const out: string[] = [];
  list.shots.forEach((shot, index) => {
    if (shot.render !== 'continuous') return;
    const before = list.shots[index - 1];
    if (!before || before.sceneId !== shot.sceneId) {
      out.push(`${shot.id}: a continuous take with no shot before it in its scene`);
    } else if (before.render === 'still') {
      out.push(`${shot.id}: continues ${before.id}, which gets no clip`);
    }
  });
  return out;
}

export type TestFilmPass = 'signin-off' | 'signin-on';

/** Which pass this is, from TESTFILM_SIGNIN (on / off). Unset or anything else: an error. */
export function testFilmPass(value: string | undefined): TestFilmPass {
  const said = value?.trim().toLowerCase();
  if (said === 'on' || said === '1' || said === 'true') return 'signin-on';
  if (said === 'off' || said === '0' || said === 'false') return 'signin-off';
  throw new Error(
    'TESTFILM_SIGNIN must say on or off — the same as the test server’s PROMPT_AUTH_ENABLED'
  );
}

/**
 * The pass against what the server does: a sign-in-on pass whose server never asks for a sign-in
 * (or the other way round) is not the pass it says it is. Null: as it should be.
 */
export function signInMismatch(pass: TestFilmPass, serverAsks: boolean): string | null {
  if (pass === 'signin-on' && !serverAsks) {
    return 'the sign-in-on pass, but the server does not ask for a sign-in (PROMPT_AUTH_ENABLED?)';
  }
  if (pass === 'signin-off' && serverAsks) {
    return 'the sign-in-off pass, but the server asks for a sign-in (PROMPT_AUTH_ENABLED?)';
  }
  return null;
}

/** The sign-in for the sign-in-on pass: SCENE_USERNAME / SCENE_PASSWORD, else the admin's. */
export function testFilmCredentials(
  env: Record<string, string | undefined>
): { username: string; password: string } | null {
  const pick = (...names: string[]) =>
    names.map(name => env[name]?.trim()).find(value => Boolean(value)) ?? '';
  const username = pick('SCENE_USERNAME', 'PROMPT_ADMIN_USERNAME') || 'admin';
  const password = pick('SCENE_PASSWORD', 'PROMPT_ADMIN_PASSWORD');
  return password ? { username, password } : null;
}

type ClipScene = {
  id: string;
  keptTakeId?: string;
  takes?: ReadonlyArray<{ id: string; clipUrl?: string; clipPromptId?: string }>;
};

/**
 * The run's Shots whose kept take got a clip from an animate run (#222): it has a clip after the
 * run, and its url or its ComfyUI job (a new render) differs from before. The run's log is no
 * count: it also writes notes as `animated` lines ("says its line again after"). A clip that
 * failed or was set aside leaves none on the kept take; a flagged clip that landed counts.
 */
export function shotsWithNewClip(
  before: readonly ClipScene[],
  after: readonly ClipScene[],
  sceneIds: readonly string[]
): string[] {
  const keptClip = (scenes: readonly ClipScene[], id: string) => {
    const scene = scenes.find(entry => entry.id === id);
    const take = scene?.takes?.find(item => item.id === scene.keptTakeId);
    return { url: take?.clipUrl, job: take?.clipPromptId };
  };
  return sceneIds.filter(id => {
    const now = keptClip(after, id);
    const was = keptClip(before, id);
    return Boolean(now.url) && (now.url !== was.url || now.job !== was.job);
  });
}

export function clipsMade(
  before: readonly ClipScene[],
  after: readonly ClipScene[],
  sceneIds: readonly string[]
): number {
  return shotsWithNewClip(before, after, sceneIds).length;
}
