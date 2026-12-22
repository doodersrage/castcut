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
import { keptTakeOf, scriptScenesInOrder, type SavedScene } from '../day/scenes';
import type { PlannedShot } from '../day/script-shots';
import type { StoryboardRow } from '../day/storyboard';
import { storyBeatSceneId } from '../day/story-as-script';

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
  // Cut's settings are shared by every Cast: a Scenes script kept for another Cast is not this
  // one's choice, and earlier releases played every kept Scene of the Cast then (Docker data,
  // 2026-12-03: a Cast's 59-shot cut opened with one shot).
  const scenesScriptId =
    input.stored.scenesScriptId && known.has(input.stored.scenesScriptId)
      ? input.stored.scenesScriptId
      : undefined;
  if (all || picked.includes('scenes')) {
    if (scenesScriptId) add(scenesScriptId);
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
  const loose = all || Boolean(picked?.includes('scenes') && !scenesScriptId);
  return { scripts: out, loose };
}

/** Which scripts a cut plays, per Cast (Cut's settings are shared by every Cast). */
export type CutCastScripts = Record<string, { scripts: string[]; loose: boolean }>;

/** The Cast's choice, with the ids as stored (a picked script since deleted included). */
export type CutCastChoice = CutScriptsChoice & { picked: string[] };

/**
 * The scripts a cut plays for this Cast: its own record (`castScripts`); else a shared choice an
 * earlier build of this release stored (`scripts`), when it is this Cast's — moved to it; else
 * null: a cut saved before this release, which plays what v4.4.0 played until the scripts it
 * plays are changed (Docker data, 2026-12-03).
 */
export function cutCastChoice(input: {
  stored: { castScripts?: unknown; scripts?: unknown; loose?: unknown };
  castId: string;
  scripts: readonly ScriptLike[];
}): CutCastChoice | null {
  const castId = input.castId.trim();
  if (!castId) return null;
  const mine = new Set(
    input.scripts.filter(script => script.castId === castId).map(script => script.id)
  );
  const otherCast = new Set(
    input.scripts.filter(script => script.castId !== castId).map(script => script.id)
  );
  const ids = (value: unknown) =>
    Array.isArray(value)
      ? [...new Set(value.filter((id): id is string => typeof id === 'string' && Boolean(id)))]
      : null;
  const own =
    input.stored.castScripts && typeof input.stored.castScripts === 'object'
      ? (input.stored.castScripts as Record<string, unknown>)[castId]
      : undefined;
  if (own && typeof own === 'object') {
    const picked = ids((own as { scripts?: unknown }).scripts) ?? [];
    return {
      scripts: picked.filter(id => mine.has(id)),
      loose: (own as { loose?: unknown }).loose !== false,
      picked: picked.filter(id => !otherCast.has(id)),
    };
  }
  const shared = ids(input.stored.scripts);
  if (shared && shared.some(id => mine.has(id))) {
    return {
      scripts: shared.filter(id => mine.has(id)),
      loose: input.stored.loose !== false,
      picked: shared.filter(id => !otherCast.has(id)),
    };
  }
  return null;
}

/** Stamped on Cut's settings when this release writes them first (`scriptsModel`). */
export const CUT_SCRIPTS_MODEL = 2;

/**
 * Cut's settings an earlier release wrote — a cut that plays as v4.4.0 did for a Cast with no
 * pick of its own. A cut this release made (stamped), or none yet, plays as scripts.
 */
export function cutSavedBeforeThisRelease(stored: {
  scriptsModel?: unknown;
  sources?: unknown;
  scenesScriptId?: unknown;
  scriptId?: unknown;
  editedAt?: unknown;
  extras?: unknown;
  versions?: unknown;
  options?: { shotEdits?: unknown } | unknown;
}): boolean {
  if (stored.scriptsModel === CUT_SCRIPTS_MODEL) return false;
  const listed = (value: unknown) => Array.isArray(value) && value.length > 0;
  const edits = (stored.options as { shotEdits?: unknown } | undefined)?.shotEdits;
  return Boolean(
    listed(stored.sources) ||
    stored.scenesScriptId ||
    stored.scriptId ||
    stored.editedAt ||
    listed(stored.extras) ||
    listed(stored.versions) ||
    (edits && typeof edits === 'object' && Object.keys(edits).length > 0)
  );
}

/**
 * A cut with nothing in it yet: no scripts picked (for any Cast), no scenes added, no extras and
 * no shot edits. A restored short's lead picked on a new machine makes only such a cut play the
 * short; a cut with any of these is left as it was (V5 walkthrough, 2026-12-16). Saved versions
 * don't count: they are kept apart.
 */
export function cutIsEmpty(stored: {
  scripts?: unknown;
  castScripts?: unknown;
  scenesScriptId?: unknown;
  scriptId?: unknown;
  scenesAdded?: unknown;
  extras?: unknown;
  options?: { shotEdits?: unknown } | unknown;
}): boolean {
  const listed = (value: unknown) => Array.isArray(value) && value.length > 0;
  const keyed = (value: unknown) =>
    Boolean(value && typeof value === 'object' && Object.keys(value).length > 0);
  const edits = (stored.options as { shotEdits?: unknown } | undefined)?.shotEdits;
  return !(
    listed(stored.scripts) ||
    keyed(stored.castScripts) ||
    stored.scenesScriptId ||
    stored.scriptId ||
    listed(stored.scenesAdded) ||
    listed(stored.extras) ||
    keyed(edits)
  );
}

/**
 * A cut's loose shots (after its scripts, oldest first): a kept shot never leaves a film unless
 * it is taken out. With loose shots on: every kept Scene of the Cast no picked script plays —
 * made with no script, its script deleted or another Cast's, or no longer on its script's shot
 * list. With them off: still a picked script's shots that are no longer on its list, and those of
 * a picked script since deleted (they were in the film).
 */
export function cutLooseScenes(input: {
  scenes: readonly SavedScene[];
  castId: string;
  scripts: readonly ScriptLike[];
  choice: CutCastChoice;
}): SavedScene[] {
  const scriptById = new Map(
    input.scripts
      .filter(script => script.castId === input.castId)
      .map(script => [script.id, script])
  );
  const playing = new Set(input.choice.scripts);
  const picked = new Set(input.choice.picked);
  const played = new Set(
    input.choice.scripts.flatMap(id => {
      const script = scriptById.get(id);
      return script ? scriptScenesInOrder(input.scenes, script).map(scene => scene.id) : [];
    })
  );
  return input.scenes
    .filter(scene => {
      if (scene.castId !== input.castId || !keptTakeOf(scene) || played.has(scene.id)) return false;
      const scriptId = scene.fromScript?.scriptId;
      if (!scriptId) return input.choice.loose;
      if (!scriptById.has(scriptId)) return input.choice.loose || picked.has(scriptId);
      if (playing.has(scriptId)) return true;
      return false;
    })
    .sort((a, b) => a.createdAt - b.createdAt);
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

/**
 * A Story taken to Script, in a cut (Story brief item 1; the owner's answer B, 2026-12-11): each
 * Story shot whose Scene the cut plays (its script picked, or loose) is that Scene from then on —
 * its Story shot left out, its edits read under the Scene's key — so it plays once. Every other
 * Story shot plays on as Story, after the scripts: scenes played since, and a scene whose still
 * wasn't taken (no kept take, nothing for the script to play). A kept shot never leaves the film.
 * Returns `story:<beat>@<at>[#face|#detail]` → `scenes:<Scene id>`, for the Scenes that play.
 */
export function storyShotsPlayedAsScenes(input: {
  link: { scriptId: string; beats: readonly string[] } | undefined;
  /** The Scenes the cut plays: its scripts' kept ones and the loose ones. */
  played: ReadonlySet<string>;
}): Map<string, string> {
  const out = new Map<string, string>();
  if (!input.link) return out;
  const { scriptId, beats } = input.link;
  beats.forEach((key, index) => {
    for (const kind of [undefined, 'face', 'detail'] as const) {
      const id = storyBeatSceneId(scriptId, index, kind);
      if (input.played.has(id)) out.set(`story:${key}${kind ? `#${kind}` : ''}`, `scenes:${id}`);
    }
  });
  return out;
}

/**
 * The Scenes a cut plays from its scripts (cutScriptShots' made shots): this Cast's kept Scenes of
 * a picked script (not loose), those added to a one-script cut, and the loose ones — none while
 * Scripts and shots is off. Kept in step with useCutRoom's scriptShots.
 */
export function cutPlayedSceneIds(input: {
  scenes: readonly SavedScene[];
  castId: string;
  scripts: readonly string[];
  loose: ReadonlySet<string>;
  added: ReadonlySet<string>;
  scenesOn: boolean;
}): Set<string> {
  if (!input.scenesOn) return new Set();
  const picked = new Set(input.scripts);
  return new Set(
    input.scenes
      .filter(scene => {
        if (scene.castId !== input.castId || !keptTakeOf(scene)) return false;
        if (input.loose.has(scene.id)) return true;
        const scriptId = scene.fromScript?.scriptId;
        return (
          (Boolean(scriptId) && picked.has(scriptId!)) ||
          (input.scripts.length === 1 && input.added.has(scene.id))
        );
      })
      .map(scene => scene.id)
  );
}
