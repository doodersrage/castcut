/**
 * Cut's sources as scripts (Scene brief item 4, 2026-12-03): a cut takes scripts — each in its
 * own order, a short is a script — plus loose shots (made on Shot, no script) and Story. A shot
 * belongs to one script or to none, so it can only be in an edit once. A script plays its made
 * shots as their kept takes and its unfinished ones as the animatic's cards, so the Script
 * animatic is how an unfinished script plays, not a source of its own.
 *
 * Stored edits are never rewritten: the keys they were made under are read as today's —
 * `script:<shot>` (an animatic card) as `scenes:<its Scene>` once that shot is made and kept,
 * `day:<moment>` (Short's) as `scenes:<the Scene its still came from>` — when a cut opens. Pure.
 */
import { animaticShotKey } from './animatic';
import type { CutShotEdits, KeyedShot } from './cut-plan';
import type { CutExtra, CutSource } from './cut-room';
import { keptTakeOf, type SavedScene } from '../day/scenes';
import type { PlannedShot } from '../day/script-shots';
import type { StoryboardRow } from '../day/storyboard';

/** Which scripts a cut plays (in this order), and whether loose shots follow them. */
export type CutScriptsChoice = { scripts: string[]; loose: boolean };

type ScriptLike = { id: string; castId: string; updatedAt: number; shots?: readonly PlannedShot[] };

/**
 * A cut's scripts and loose shots: as stored (`scripts`, `loose`), else read from what earlier
 * releases stored — Short's source (its short's script), Scenes for one script (that script),
 * the Script animatic (its script), Scenes for the Cast (every script with a kept shot, newest
 * first, and the loose shots), nothing picked (Short's script and the loose shots).
 */
export function cutScriptsChoice(input: {
  stored: {
    scripts?: unknown;
    loose?: unknown;
    sources?: CutSource[];
    scenesScriptId?: string;
    scriptId?: string;
  };
  castId: string;
  /** The board's short (Short's link), when it is this Cast's. */
  shortScriptId?: string;
  scripts: readonly ScriptLike[];
  scenes: readonly SavedScene[];
}): CutScriptsChoice {
  const mine = input.scripts.filter(script => script.castId === input.castId);
  const known = new Set(mine.map(script => script.id));
  if (Array.isArray(input.stored.scripts)) {
    const scripts = [
      ...new Set(
        input.stored.scripts.filter((id): id is string => typeof id === 'string' && known.has(id))
      ),
    ];
    return { scripts, loose: input.stored.loose !== false };
  }
  const picked = input.stored.sources;
  const out: string[] = [];
  const add = (id: string | undefined) => {
    if (id && known.has(id) && !out.includes(id)) out.push(id);
  };
  const all = !picked || picked.length === 0;
  if (all || picked.includes('day')) add(input.shortScriptId);
  if (picked?.includes('script')) {
    add(
      input.stored.scriptId ??
        [...mine]
          .filter(script => script.shots?.length)
          .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id
    );
  }
  if (all || picked.includes('scenes')) {
    if (input.stored.scenesScriptId) add(input.stored.scenesScriptId);
    else {
      // The Cast's Scenes, as the Scenes source played them: every script with a kept shot.
      const withKept = new Set(
        input.scenes
          .filter(scene => scene.castId === input.castId && keptTakeOf(scene))
          .map(scene => scene.fromScript?.scriptId)
          .filter((id): id is string => Boolean(id))
      );
      [...mine]
        .filter(script => withKept.has(script.id))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .forEach(script => add(script.id));
    }
  }
  const loose = all || Boolean(picked?.includes('scenes') && !input.stored.scenesScriptId);
  return { scripts: out, loose };
}

/** The Cast's Scenes made on Shot, with no script: a cut's loose shots. */
export function looseScenes(scenes: readonly SavedScene[], castId: string): SavedScene[] {
  return scenes.filter(scene => scene.castId === castId && !scene.fromScript?.scriptId);
}

/**
 * One script in a cut: its made shots as their kept takes (`scenes:<id>`, in the order Cut plays
 * the script — scriptScenesInOrder, already applied to `made`) and, in its place, a card for each
 * planned shot with no kept take yet (`script:<shot>` — the animatic's, its preview take if a
 * Preview run drew one). `made`'s keys are bare Scene ids, as sceneCutShots gives them.
 */
export function cutScriptShots(input: {
  rows: readonly StoryboardRow[];
  /** The script's kept shots in its order (sceneCutShots of scriptScenesInOrder). */
  made: readonly KeyedShot[];
  /** A shot's animatic card, keyed by planned shot id (animaticShots). */
  cards: ReadonlyMap<string, KeyedShot>;
}): KeyedShot[] {
  const madeById = new Map(input.made.map(shot => [shot.key, shot]));
  const placed = new Set<string>();
  const out: KeyedShot[] = [];
  const sceneOfMade = (shot: KeyedShot) => shot.sceneGroup?.split('|')[1];
  for (const row of input.rows) {
    for (const card of row.cards) {
      const made = card.sceneId ? madeById.get(card.sceneId) : undefined;
      if (made && !placed.has(made.key)) {
        placed.add(made.key);
        out.push({ ...made, key: `scenes:${made.key}` });
        continue;
      }
      if (made) continue;
      const drawn = input.cards.get(animaticShotKey(card.shot.id));
      if (drawn) out.push({ ...drawn, key: `script:${drawn.key}` });
    }
    // The script scene's other kept shots (a card's own Scene, one no planned shot points at):
    // after that scene's shots, in their order.
    for (const shot of input.made) {
      if (placed.has(shot.key) || sceneOfMade(shot) !== row.scene.id) continue;
      placed.add(shot.key);
      out.push({ ...shot, key: `scenes:${shot.key}` });
    }
  }
  // Kept shots of scenes with no planned shots: where the script order put them, at the end.
  for (const shot of input.made) {
    if (placed.has(shot.key)) continue;
    placed.add(shot.key);
    out.push({ ...shot, key: `scenes:${shot.key}` });
  }
  return out;
}

/**
 * Keys earlier cuts were made under, read as today's: an animatic card's (`script:<shot>`) as
 * its made Scene's once that is kept, Short's moment (`day:<slot>`, or a bare slot id from before
 * Cut had sources) as the Scene its still came from on a board with a short — that Scene's take
 * the still is, else the moment's own Scene.
 */
export function cutKeyAliases(input: {
  scripts: ReadonlyArray<{ shots?: readonly PlannedShot[] }>;
  scenes: readonly SavedScene[];
  /** The board's short and its stills, when it has one for this Cast. */
  board?: {
    scriptId: string;
    stills: ReadonlyArray<{ slotId: string; promptId?: string; imageUrl?: string }>;
  };
}): Map<string, string> {
  const aliases = new Map<string, string>();
  const byId = new Map(input.scenes.map(scene => [scene.id, scene]));
  for (const script of input.scripts) {
    for (const shot of script.shots ?? []) {
      const scene = shot.madeSceneId ? byId.get(shot.madeSceneId) : undefined;
      if (scene && keptTakeOf(scene))
        aliases.set(`script:${animaticShotKey(shot.id)}`, `scenes:${scene.id}`);
    }
  }
  if (input.board) {
    const ofShort = input.scenes.filter(
      scene => scene.fromScript?.scriptId === input.board!.scriptId
    );
    for (const still of input.board.stills) {
      const taken = ofShort.find(scene =>
        scene.takes.some(
          take =>
            (Boolean(still.promptId) &&
              (take.promptId === still.promptId || take.id === still.promptId)) ||
            (Boolean(still.imageUrl) && take.imageUrl === still.imageUrl)
        )
      );
      const own = ofShort.find(scene => scene.fromDaySlot === still.slotId);
      const scene = taken ?? own;
      if (!scene) continue;
      aliases.set(`day:${still.slotId}`, `scenes:${scene.id}`);
      aliases.set(still.slotId, `scenes:${scene.id}`);
    }
  }
  return aliases;
}

const COPY_RE = /^(.*?)(~\d+)$/;

/** A key as today's: its alias (a copy `~n` keeps its suffix), else itself. */
export function aliasedCutKey(key: string, aliases: ReadonlyMap<string, string>): string {
  const direct = aliases.get(key);
  if (direct) return direct;
  const copy = COPY_RE.exec(key);
  const base = copy ? aliases.get(copy[1]!) : undefined;
  return base ? `${base}${copy![2]}` : key;
}

/**
 * A cut's edits and added shots read under today's keys. A shot that had edits under two keys
 * (an earlier cut that played it twice — Scenes and the animatic both on) keeps the edit under
 * the key it has now, and the other is dropped: `dropped` lists those, to be said.
 */
export function aliasedCutEdits(
  input: { shotEdits?: CutShotEdits; matchToKey?: string; extras?: readonly CutExtra[] },
  aliases: ReadonlyMap<string, string>
): {
  shotEdits?: CutShotEdits;
  matchToKey?: string;
  extras?: CutExtra[];
  dropped: string[];
} {
  const key = (value: string) => aliasedCutKey(value, aliases);
  const dropped: string[] = [];
  const edits = input.shotEdits;
  let shotEdits = edits;
  if (edits && aliases.size) {
    const shots: NonNullable<CutShotEdits['shots']> = {};
    // Edits already under today's key first: they win over an old key's.
    const entries = Object.entries(edits.shots ?? {}).sort(
      ([a], [b]) => Number(key(a) !== a) - Number(key(b) !== b)
    );
    for (const [was, edit] of entries) {
      const now = key(was);
      if (now in shots) {
        dropped.push(was);
        continue;
      }
      shots[now] = edit;
    }
    const order = edits.order ? [...new Set(edits.order.map(key))] : undefined;
    shotEdits = {
      ...edits,
      ...(order ? { order } : {}),
      ...(edits.shots ? { shots } : {}),
      ...(edits.poster ? { poster: { ...edits.poster, key: key(edits.poster.key) } } : {}),
    };
  }
  const extras = input.extras?.map((extra): CutExtra => {
    if (extra.kind === 'copy' || extra.kind === 'extended') return { ...extra, of: key(extra.of) };
    if (extra.kind === 'bridge')
      return {
        ...extra,
        from: key(extra.from),
        to: key(extra.to),
        ...(extra.toWas ? { toWas: key(extra.toWas) } : {}),
      };
    return extra;
  });
  return {
    ...(shotEdits ? { shotEdits } : {}),
    ...(input.matchToKey ? { matchToKey: key(input.matchToKey) } : {}),
    ...(extras ? { extras } : {}),
    dropped,
  };
}
