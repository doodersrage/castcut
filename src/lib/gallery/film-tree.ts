/**
 * The Gallery's "By film" tree (Gallery item 2): Cast → script → scene → Shot → takes, worked out
 * from the Shots and scripts as saved. Nothing is stored: no field is added to a Gallery entry, a
 * Shot or a film (Film 6 design, question 5: derive). Pure.
 *
 * The Gallery never imports Play (docs/architecture-boundaries.md): Play registers a source that
 * reads the Shots and scripts (day/gallery-film-source.ts), as it does for take marks
 * (take-marks.ts). With none registered the tree is empty and the By film view says so.
 *
 * Three answers come from here:
 * - the tree (`buildFilmTree`): a Cast's scripts → their scenes → their Shots, then the Shots
 *   with no usable script — never hidden (owner's rule, 2026-12-11);
 * - which Shot a Gallery entry is a take of (`buildTakeIndex`), by every id a take answers to;
 * - which scripts a finished film is from (`scriptsOfFilm`): read from the film record when it
 *   has them (Film item 6), else traced through the film's shots → takes → Shots → scripts.
 */

export type FilmTreeTake = {
  id: string;
  promptId?: string;
  clipPromptId?: string;
  clipUrl?: string;
  stars?: number;
  review?: 'approved' | 'rejected';
  at: number;
};

/** A saved Shot, as the tree needs it. */
export type FilmTreeShot = {
  id: string;
  name: string;
  castId: string;
  /** The script, script scene and planned shot it was made from (`fromScript`). */
  scriptId?: string;
  scriptSceneId?: string;
  plannedShotId?: string;
  keptTakeId?: string;
  /** Oldest first, as saved. */
  takes: FilmTreeTake[];
  createdAt: number;
};

export type FilmTreeScript = {
  id: string;
  castId: string;
  name: string;
  /** Its scenes in script order. */
  scenes: { id: string; heading: string }[];
  /** Its planned shots' ids in script order (orders the Shots inside a scene). */
  plannedShotIds: string[];
  /** Planned shots with no Shot made from them yet, by script scene id. */
  notMade?: Record<string, number>;
};

export type GalleryFilmSource = () => {
  shots: readonly FilmTreeShot[];
  scripts: readonly FilmTreeScript[];
};

let source: GalleryFilmSource | null = null;

export function registerGalleryFilmSource(next: GalleryFilmSource | null): void {
  source = next;
}

/** The registered source's data now; empty with none registered or when it will not read. */
export function readGalleryFilmSource(): {
  shots: readonly FilmTreeShot[];
  scripts: readonly FilmTreeScript[];
  failed: boolean;
} {
  if (!source) return { shots: [], scripts: [], failed: false };
  try {
    return { ...source(), failed: false };
  } catch {
    return { shots: [], scripts: [], failed: true };
  }
}

/** A Shot's place in a Cast's tree. */
export type FilmTreeSceneNode = {
  /** The script scene's id; '' for the Shots whose scene is no longer in the script's text. */
  id: string;
  heading: string;
  shots: FilmTreeShot[];
  /** Planned shots not made into a Shot yet. */
  notMade: number;
};

export type FilmTreeScriptNode = { script: FilmTreeScript; scenes: FilmTreeSceneNode[] };

/** Why a Shot is outside every script: it never had one, or its script is gone. */
export type FilmTreeNoScriptReason = 'never' | 'deleted';

export const FILM_TREE_NO_SCRIPT_LABEL: Record<FilmTreeNoScriptReason, string> = {
  never: 'No script',
  deleted: 'Script deleted',
};

export type FilmTreeCast = {
  castId: string;
  scripts: FilmTreeScriptNode[];
  noScript: { shot: FilmTreeShot; reason: FilmTreeNoScriptReason }[];
};

/** The heading of the scene group for Shots whose scene is no longer in the script's text. */
export const FILM_TREE_OTHER_SCENE_HEADING = 'Not in the script text now';

function plannedIndex(script: FilmTreeScript): Map<string, number> {
  return new Map(script.plannedShotIds.map((id, index) => [id, index]));
}

/**
 * Every Cast's tree. A Shot with no `scriptId` is `never`; one whose script is not in `scripts`
 * (deleted, or archived out of the list) is `deleted` — both stay listed, in their Cast's
 * `noScript`, oldest first. Shots sit in their script scene in the script's planned order, the
 * rest by creation time.
 */
export function buildFilmTree(
  shots: readonly FilmTreeShot[],
  scripts: readonly FilmTreeScript[]
): Map<string, FilmTreeCast> {
  const out = new Map<string, FilmTreeCast>();
  const cast = (castId: string): FilmTreeCast => {
    let node = out.get(castId);
    if (!node) {
      node = { castId, scripts: [], noScript: [] };
      out.set(castId, node);
    }
    return node;
  };
  const byId = new Map(scripts.map(script => [script.id, script]));
  const nodes = new Map<string, FilmTreeScriptNode>();
  for (const script of scripts) {
    const node: FilmTreeScriptNode = {
      script,
      scenes: script.scenes.map(scene => ({
        id: scene.id,
        heading: scene.heading,
        shots: [],
        notMade: script.notMade?.[scene.id] ?? 0,
      })),
    };
    nodes.set(script.id, node);
    cast(script.castId).scripts.push(node);
  }
  for (const shot of shots) {
    const script = shot.scriptId ? byId.get(shot.scriptId) : undefined;
    if (!script) {
      cast(shot.castId).noScript.push({ shot, reason: shot.scriptId ? 'deleted' : 'never' });
      continue;
    }
    const node = nodes.get(script.id)!;
    let scene = node.scenes.find(entry => entry.id === shot.scriptSceneId);
    if (!scene) {
      scene = node.scenes.find(entry => entry.id === '');
      if (!scene) {
        scene = { id: '', heading: FILM_TREE_OTHER_SCENE_HEADING, shots: [], notMade: 0 };
        node.scenes.push(scene);
      }
    }
    scene.shots.push(shot);
  }
  for (const node of nodes.values()) {
    const order = plannedIndex(node.script);
    for (const scene of node.scenes) {
      scene.shots.sort((a, b) => {
        const ai = a.plannedShotId ? (order.get(a.plannedShotId) ?? Infinity) : Infinity;
        const bi = b.plannedShotId ? (order.get(b.plannedShotId) ?? Infinity) : Infinity;
        return ai - bi || a.createdAt - b.createdAt;
      });
    }
  }
  for (const node of out.values())
    node.noScript.sort((a, b) => a.shot.createdAt - b.shot.createdAt);
  return out;
}

/** What an entry is on a Shot: the take's still (or an upscale of it never counts) or its clip. */
export type FilmTakeRole = 'still' | 'clip';

export type FilmTakeRef = {
  shotId: string;
  takeId: string;
  scriptId?: string;
  role: FilmTakeRole;
};

export type FilmTakeIndex = {
  /** By every id a take answers to: its id and prompt id (still), its clip's prompt id (clip). */
  byKey: Map<string, FilmTakeRef>;
  /** By the take's clip URL, for a clip with no Gallery entry (a server run's clip). */
  byClipUrl: Map<string, FilmTakeRef>;
};

/**
 * Which Shot each take is on. One take on two Shots (a take copied to another Shot): the Shot that
 * keeps it wins, else the Shot made first — the rule the stacks use (day/gallery-take-shots.ts).
 */
export function buildTakeIndex(shots: readonly FilmTreeShot[]): FilmTakeIndex {
  const ordered = shots
    .map((shot, index) => ({ shot, index }))
    .sort((a, b) => a.shot.createdAt - b.shot.createdAt || a.index - b.index);
  const byKey = new Map<string, FilmTakeRef & { kept: boolean }>();
  const byClipUrl = new Map<string, FilmTakeRef & { kept: boolean }>();
  const put = (
    map: Map<string, FilmTakeRef & { kept: boolean }>,
    key: string | undefined,
    ref: FilmTakeRef,
    kept: boolean
  ) => {
    const clean = key?.trim();
    if (!clean) return;
    const have = map.get(clean);
    if (!have || (kept && !have.kept)) map.set(clean, { ...ref, kept });
  };
  for (const { shot } of ordered) {
    for (const take of shot.takes) {
      const kept = shot.keptTakeId === take.id;
      const base = {
        shotId: shot.id,
        takeId: take.id,
        ...(shot.scriptId ? { scriptId: shot.scriptId } : {}),
      };
      put(byKey, take.id, { ...base, role: 'still' }, kept);
      put(byKey, take.promptId, { ...base, role: 'still' }, kept);
      put(byKey, take.clipPromptId, { ...base, role: 'clip' }, kept);
      put(byClipUrl, take.clipUrl, { ...base, role: 'clip' }, kept);
    }
  }
  const strip = (map: Map<string, FilmTakeRef & { kept: boolean }>) =>
    new Map([...map].map(([key, { kept: _kept, ...ref }]) => [key, ref as FilmTakeRef]));
  return { byKey: strip(byKey), byClipUrl: strip(byClipUrl) };
}

/** A shot of a finished film, as far as tracing needs it. */
export type FilmShotRef = { entryId?: string; stillEntryId?: string; url?: string };

export type FilmScripts = {
  /** The scripts the film is from, in the order first met. */
  scriptIds: string[];
  /** Shots that traced to no script (no Shot, or a Shot with no script). */
  untraced: number;
  /** Shots in the film. */
  total: number;
  /** Where the answer came from. */
  from: 'record' | 'tracing';
};

/**
 * Which scripts a finished film is from — one answer for the Gallery and the film record (Film
 * item 6). When the film's record knows its scripts (`recordScriptIds` an array, even an empty
 * one for a film it placed with none), that is the answer. When it does not (`null` / undefined:
 * no record, or one that cannot place this film), the scripts are traced: each shot's entry
 * (a take's still or clip, or the still it was made from) → its Shot → the Shot's script; a shot
 * with no entry is matched by its clip URL, else it is untraced.
 */
export function scriptsOfFilm(
  shots: readonly FilmShotRef[],
  index: FilmTakeIndex,
  recordScriptIds?: readonly string[] | null
): FilmScripts {
  if (recordScriptIds) {
    return { scriptIds: [...recordScriptIds], untraced: 0, total: shots.length, from: 'record' };
  }
  return traceFilmScripts(shots, index);
}

/** The tracing half of {@link scriptsOfFilm}, on its own (the agreement test compares it). */
export function traceFilmScripts(shots: readonly FilmShotRef[], index: FilmTakeIndex): FilmScripts {
  const ids: string[] = [];
  let untraced = 0;
  for (const shot of shots) {
    const ref =
      (shot.entryId ? index.byKey.get(shot.entryId.trim()) : undefined) ??
      (shot.stillEntryId ? index.byKey.get(shot.stillEntryId.trim()) : undefined) ??
      (shot.url ? index.byClipUrl.get(shot.url.trim()) : undefined);
    if (ref?.scriptId) {
      if (!ids.includes(ref.scriptId)) ids.push(ref.scriptId);
    } else {
      untraced += 1;
    }
  }
  return { scriptIds: ids, untraced, total: shots.length, from: 'tracing' };
}

export type FilmPlacement = 'script' | 'across' | 'none';

/** One script → it sits in that script; several → "Films across scripts"; none → "no script". */
export function filmPlacement(scripts: Pick<FilmScripts, 'scriptIds'>): FilmPlacement {
  return scripts.scriptIds.length === 0
    ? 'none'
    : scripts.scriptIds.length === 1
      ? 'script'
      : 'across';
}

export type FilmForTree = {
  id: string;
  castId?: string;
  shots: readonly FilmShotRef[];
  recordScriptIds?: readonly string[] | null;
};

export type PlacedFilm = { id: string; scripts: FilmScripts; placement: FilmPlacement };

/**
 * A Cast's finished films by where they sit: in a script, across scripts, or with no script.
 * `pointers`: script id → the across-scripts films that also use it (a line, never a copy).
 * A script the film names that is not in `knownScriptIds` (deleted) is dropped from its chips and
 * counted as untraced, so a film never points at a script that cannot be shown.
 */
export function placeFilms(
  films: readonly FilmForTree[],
  index: FilmTakeIndex,
  knownScriptIds: ReadonlySet<string>
): {
  inScript: Map<string, PlacedFilm[]>;
  across: PlacedFilm[];
  none: PlacedFilm[];
  pointers: Map<string, PlacedFilm[]>;
} {
  const inScript = new Map<string, PlacedFilm[]>();
  const across: PlacedFilm[] = [];
  const none: PlacedFilm[] = [];
  const pointers = new Map<string, PlacedFilm[]>();
  for (const film of films) {
    const raw = scriptsOfFilm(film.shots, index, film.recordScriptIds);
    const known = raw.scriptIds.filter(id => knownScriptIds.has(id));
    const scripts: FilmScripts = {
      ...raw,
      scriptIds: known,
      untraced: raw.untraced + (raw.scriptIds.length - known.length),
    };
    const placed: PlacedFilm = { id: film.id, scripts, placement: filmPlacement(scripts) };
    if (placed.placement === 'none') none.push(placed);
    else if (placed.placement === 'script') {
      const list = inScript.get(known[0]) ?? [];
      list.push(placed);
      inScript.set(known[0], list);
    } else {
      across.push(placed);
      for (const id of known) pointers.set(id, [...(pointers.get(id) ?? []), placed]);
    }
  }
  return { inScript, across, none, pointers };
}
