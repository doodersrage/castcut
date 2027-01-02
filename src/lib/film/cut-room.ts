/**
 * Cut — the film's own step (/cut): the shots of this Day, of the current Story and the Cast's
 * kept Scene takes in one list, cut into one film. Each shot's key carries its source
 * ("day:morning", "story:<beat>@<at>", "scenes:<scene id>") so the shot list's edits (order,
 * leave-outs, captions, holds) stay put across sources and visits. Pure.
 */

import { normalizeJoinFrame } from './join-frame';
import {
  cutGeneratedTitle,
  type CutGeneratedStage,
  type CutGeneratedStatus,
} from '../video/cut-generate';
import type { FilmCutOptionsValue } from '@/components/FilmCutOptionsControls';
import { roleplayWatchPlaylist } from './character-film';
import {
  dayWatchPlaylist,
  normalizeDaySlots,
  orderDaySlots,
  type DaySlot,
  type DaySlotStill,
} from '../day/planner';
import type { KeyedShot } from './cut-plan';
import type { RoleplayStoryBeat } from '../story/roleplay';
import type { CutBridgeStatus } from '../video/cut-bridge';

export type CutSource = 'day' | 'story' | 'scenes' | 'script';

export const CUT_SOURCES: { id: CutSource; label: string; href: string }[] = [
  { id: 'day', label: 'Short', href: '/day' },
  { id: 'story', label: 'Story', href: '/story' },
  // Scripts (a short is one) and the shots made on Scene with no script (cut-scripts.ts): each
  // made shot's kept take, an unfinished shot's animatic card.
  { id: 'scenes', label: 'Scripts and shots', href: '/scene' },
  // A script's planned shots as an animatic (M9 T4, film/animatic.ts): each its Scene's kept take,
  // else a timed card. Only when picked, and on its own — the Scenes it plays are its shots.
  { id: 'script', label: 'Script animatic', href: '/scene' },
];

/** The animatic source (picked on its own; never a default). */
export const ANIMATIC_SOURCE: CutSource = 'script';

/** A source's own name for `?from=` (Day / Story / Scene pages link here with it). */
export function cutSourceFromParam(value: string | null | undefined): CutSource | null {
  const id = (value ?? '').trim();
  return id === 'day' || id === 'story' || id === 'scenes' || id === 'script' ? id : null;
}

/**
 * Shots added in Cut itself: a still or clip from the Gallery, a text card, or a copy of another
 * shot (Duplicate, Split — the copy follows its original, its own trim in the edits).
 */
export type CutExtra =
  | {
      key: string;
      kind: 'media';
      title: string;
      url: string;
      shotKind: 'still' | 'clip';
      thumbUrl?: string;
      entryId?: string;
    }
  | { key: string; kind: 'text'; text: string; sub?: string }
  | { key: string; kind: 'copy'; of: string }
  /**
   * A generated clip from one shot into the next (cut-bridge.ts): in the film once it has
   * rendered; until then (or when it failed) it sits out and the two shots join as before.
   */
  | {
      key: string;
      kind: 'bridge';
      from: string;
      to: string;
      status: CutBridgeStatus;
      promptId?: string;
      url?: string;
      engine?: string;
      /** How `to` came in before the bridge (put back if the bridge is removed). */
      toWas?: string;
      /**
       * The frame of `from`'s clip it starts on, by index, and that clip's frame rate (2026-12-05
       * on; film/join-frame.ts): Cut ends `from` on it. A bridge saved before has none and joins
       * as it did.
       */
      fromFrame?: number;
      fromFps?: number;
    }
  /**
   * A shot generated from words (cut-generate.ts): a picture in the cut's shape, animated when a
   * clip was asked for. In the film once it has rendered.
   */
  | {
      key: string;
      kind: 'generated';
      prompt: string;
      shotKind: 'still' | 'clip';
      status: CutGeneratedStatus;
      /** What the render in flight is: the picture, or (clips) its motion. */
      stage?: CutGeneratedStage;
      promptId?: string;
      /** The rendered picture (a clip's first frame). */
      stillUrl?: string;
      url?: string;
      engine?: string;
    }
  /**
   * A clip made longer (clip-extend-server.ts, "Make longer"): stands in for `of` once it has
   * rendered — the original is left out then; until then (or when it failed) the original plays.
   */
  | {
      key: string;
      kind: 'extended';
      of: string;
      /** Seconds added (0 for a new take). */
      bySec: number;
      status: CutGeneratedStatus;
      jobId?: string;
      url?: string;
      /** A new take: the shot's own render again with a new seed (its ComfyUI prompt id). */
      take?: boolean;
      promptId?: string;
    };

export type CutToolCache = {
  /** The sources this film is cut from; unset = every source that has shots. */
  sources?: CutSource[];
  /**
   * The scripts this film plays, in this order (Scene brief item 4, cut-scripts.ts): a short is a
   * script; each plays its made shots and, for an unfinished shot, its animatic card. Unset: read
   * from `sources` / `scenesScriptId` / `scriptId` as earlier releases stored them (still written
   * beside, so an earlier release opens the cut).
   */
  scripts?: string[];
  /** The Cast's shots made on Shot with no script follow the scripts (unset: as read). */
  loose?: boolean;
  /**
   * Which scripts the cut plays, per Cast (cut-scripts.ts cutCastChoice): Cut's settings are
   * shared by every Cast, so one Cast's pick must not empty another's cut. A Cast with no entry
   * plays as v4.4.0 did. `scripts` / `loose` above are only read, from an earlier build.
   */
  castScripts?: import('./cut-scripts').CutCastScripts;
  /** Set when this release wrote the cut first (cut-scripts.ts cutSavedBeforeThisRelease). */
  scriptsModel?: number;
  /** The script the animatic source plays (M9 T4); unset = the Cast's latest with planned shots. */
  scriptId?: string;
  /**
   * Scenes: only this script's (an episode, a short), in the script's order — unset: every kept
   * Scene of the Cast, oldest first (the episode autopilot and Make the short cut with it).
   */
  scenesScriptId?: string;
  /**
   * Scenes added from other scripts (Step 5e: a short's scene in an episode's cut), by the Scenes
   * they were added with (cut-added-scenes.ts). With `scenesScriptId` only.
   */
  scenesAdded?: import('./cut-added-scenes').CutAddedScenes[];
  /** Shots added here (Gallery, text cards, copies) — always in the film. */
  extras?: CutExtra[];
  /** Cut options, shot list edits included (keys carry the source). */
  options?: FilmCutOptionsValue;
  /** Saved versions of the edit — switch between, say, a long cut and a 30 s Reels cut. */
  versions?: CutVersion[];
  /**
   * Versions deleted (or replaced by one of the same name), by id: another device's copy does
   * not bring them back (M4 F1, storage/tool-record-merge.ts).
   */
  removedVersionAt?: Record<string, number>;
  /**
   * When the live edit (sources, added shots, options) was last changed, and the `editedAt` of
   * the edit it was made on: an edit another device made meanwhile is kept as a version rather
   * than lost (TOOL_EDIT_LINEAGES).
   */
  editedAt?: number;
  editBase?: number;
};

export type CutVersion = {
  id: string;
  name: string;
  savedAt: number;
  sources?: CutSource[];
  /** Its scripts and loose shots (cut-scripts.ts); unset in versions saved before. */
  scripts?: string[];
  loose?: boolean;
  extras?: CutExtra[];
  options?: FilmCutOptionsValue;
};

export const CUT_VERSIONS_LIMIT = 12;

/** The versions with `next` saved (a name already there is replaced); newest first, at most 12. */
export function saveCutVersion(versions: CutVersion[] | undefined, next: CutVersion): CutVersion[] {
  const name = next.name.trim().slice(0, 60) || 'Version';
  const rest = (versions ?? []).filter(entry => entry.name !== name);
  return [{ ...next, name }, ...rest].slice(0, CUT_VERSIONS_LIMIT);
}

/** Versions that went (deleted, replaced or over the limit) marked removed, so a merge keeps them gone. */
function withRemovedVersions(
  cache: Pick<CutToolCache, 'versions' | 'removedVersionAt'>,
  versions: CutVersion[],
  now: number
): Pick<CutToolCache, 'versions' | 'removedVersionAt'> {
  const kept = new Set(versions.map(entry => entry.id));
  const gone = (cache.versions ?? []).filter(entry => !kept.has(entry.id));
  if (!gone.length) return { versions };
  return {
    versions,
    removedVersionAt: {
      ...(cache.removedVersionAt ?? {}),
      ...Object.fromEntries(gone.map(entry => [entry.id, Math.max(now, entry.savedAt + 1)])),
    },
  };
}

/** Save versions (in order) as a patch: those replaced or pushed over the limit are marked removed. */
export function saveCutVersionsPatch(
  cache: Pick<CutToolCache, 'versions' | 'removedVersionAt'>,
  next: readonly CutVersion[],
  now = Date.now()
): Pick<CutToolCache, 'versions' | 'removedVersionAt'> {
  const versions = next.reduce<CutVersion[]>(
    (list, version) => saveCutVersion(list, version),
    cache.versions ?? []
  );
  return withRemovedVersions(cache, versions, now);
}

export function deleteCutVersionPatch(
  cache: Pick<CutToolCache, 'versions' | 'removedVersionAt'>,
  id: string,
  now = Date.now()
): Pick<CutToolCache, 'versions' | 'removedVersionAt'> {
  return withRemovedVersions(
    cache,
    (cache.versions ?? []).filter(entry => entry.id !== id),
    now
  );
}

/**
 * The live edit's stamp for a write that changes it: made now (always after the edit it was made
 * on), on `base` — the `editedAt` this device last had.
 */
export function cutEditStamp(
  base: number | undefined,
  now = Date.now()
): Pick<CutToolCache, 'editedAt' | 'editBase'> {
  return {
    editedAt: base !== undefined && now <= base ? base + 1 : now,
    ...(base !== undefined ? { editBase: base } : {}),
  };
}

export const DEFAULT_CUT_TOOL_CACHE: CutToolCache = {};

export function cutRoomKey(source: CutSource, key: string): string {
  return `${source}:${key}`;
}

/**
 * The source and the source's own key; an added shot ("x:…") is `added`; a key without a known
 * prefix is Day's (older edits). A copy keeps its original's source ("day:morning~2").
 */
export function splitCutRoomKey(key: string): { source: CutSource | 'added'; key: string } {
  const at = key.indexOf(':');
  const prefix = at > 0 ? key.slice(0, at) : '';
  if (prefix === 'x') return { source: 'added', key };
  return prefix === 'day' || prefix === 'story' || prefix === 'scenes' || prefix === 'script'
    ? { source: prefix, key: key.slice(at + 1) }
    : { source: 'day', key };
}

/** A new key for a copy of `key` that is not in `taken`. */
export function cutCopyKey(key: string, taken: ReadonlySet<string>): string {
  const base = key.replace(/~\d+$/, '');
  for (let n = 2; n < 100; n += 1) {
    const next = `${base}~${n}`;
    if (!taken.has(next)) return next;
  }
  return `${base}~${Date.now()}`;
}

/**
 * Another piece of shot `key` (Duplicate, Split, a speed ramp), stored as `copy`. Of a shot added
 * or made on Cut (`shown`) it is an added shot of its own: a `copy` of one never plays, and cuts
 * saved with such a copy must stay the films they were (#1136).
 */
export function cutPieceExtra(
  key: string,
  copy: string,
  extras: ReadonlyArray<CutExtra>,
  shown: KeyedShot | undefined
): CutExtra {
  const original = extras.find(extra => extra.key === key);
  // A copy of a copy copies the original.
  if (!original || !shown) return { key: copy, kind: 'copy', of: key };
  if (original.kind === 'copy') return { ...original, key: copy };
  if (original.kind === 'media') {
    return { ...original, key: copy, title: `${original.title} (copy)` };
  }
  if (original.kind !== 'bridge') return { ...original, key: copy };
  // A bridge's piece joins no two shots.
  return {
    key: copy,
    kind: 'media',
    title: `${shown.title} (copy)`,
    url: shown.url,
    shotKind: 'clip',
  };
}

/**
 * The added shots as shots: media as they are, text cards drawn by `textUrl` (a picture of the
 * card in the cut's shape), copies cloned from their original (dropped when it is gone).
 */
export function cutExtraShots(
  extras: ReadonlyArray<CutExtra> | undefined,
  originals: ReadonlyArray<KeyedShot>,
  textUrl: (extra: Extract<CutExtra, { kind: 'text' }>) => string
): KeyedShot[] {
  const byKey = new Map(originals.map(shot => [shot.key, shot]));
  const out: KeyedShot[] = [];
  for (const extra of extras ?? []) {
    if (extra.kind === 'media') {
      out.push({
        key: extra.key,
        title: extra.title,
        url: extra.url,
        kind: extra.shotKind,
        ...(extra.thumbUrl ? { thumbUrl: extra.thumbUrl } : {}),
        ...(extra.entryId ? { entryId: extra.entryId } : {}),
      });
    } else if (extra.kind === 'bridge') {
      if (extra.status === 'ready' && extra.url) {
        const join = normalizeJoinFrame(extra.fromFrame, extra.fromFps);
        out.push({
          key: extra.key,
          title: 'Bridge',
          url: extra.url,
          kind: 'clip',
          ...(join ? { bridgeJoin: { from: extra.from, to: extra.to, ...join } } : {}),
        });
      }
    } else if (extra.kind === 'generated') {
      if (extra.status === 'ready' && extra.url) {
        out.push({
          key: extra.key,
          title: cutGeneratedTitle(extra.prompt),
          url: extra.url,
          kind: extra.shotKind,
          ...(extra.stillUrl && extra.shotKind === 'clip' ? { thumbUrl: extra.stillUrl } : {}),
          // A Phantom shot's prompt id is ComfyUI's, not a Gallery entry's.
          ...(extra.promptId && extra.engine !== 'phantom' ? { entryId: extra.promptId } : {}),
        });
      }
    } else if (extra.kind === 'extended') {
      const original = byKey.get(extra.of);
      if (original && extra.status === 'ready' && extra.url) {
        out.push({
          ...original,
          key: extra.key,
          title: `${original.title} ${extra.take ? '(new take)' : '(longer)'}`,
          url: extra.url,
        });
      }
    } else if (extra.kind === 'text') {
      out.push({
        key: extra.key,
        title: extra.text.trim().slice(0, 40) || 'Text card',
        url: textUrl(extra),
        kind: 'still',
        holdFixed: true,
      });
    } else {
      const original = byKey.get(extra.of);
      if (original) out.push({ ...original, key: extra.key, title: `${original.title} (copy)` });
    }
  }
  return out;
}

export type CutRoomInput = {
  day?: { slots?: DaySlot[]; stills?: DaySlotStill[] | null; slotOrder?: unknown[] } | null;
  story?: RoleplayStoryBeat[] | null;
  /** The Cast's kept scene takes (sceneCutShots), keyed by scene id. */
  scenes?: KeyedShot[] | null;
  /** A script's animatic (film/animatic.ts), keyed by planned shot id. */
  script?: KeyedShot[] | null;
};

/**
 * Each source's shots, keys prefixed — Day's in slot order, then Story's in scene order, then
 * the Cast's scenes in the order they were made.
 */
export function cutRoomSourceShots(input: CutRoomInput): Record<CutSource, KeyedShot[]> {
  const day = input.day
    ? (dayWatchPlaylist(
        input.day.stills ?? [],
        orderDaySlots(normalizeDaySlots(input.day.slots), input.day.slotOrder)
      ) as KeyedShot[])
    : [];
  const story = input.story ? (roleplayWatchPlaylist(input.story) as KeyedShot[]) : [];
  return {
    day: day.map(shot => ({ ...shot, key: cutRoomKey('day', shot.key) })),
    story: story.map(shot => ({ ...shot, key: cutRoomKey('story', shot.key) })),
    scenes: (input.scenes ?? []).map(shot => ({ ...shot, key: cutRoomKey('scenes', shot.key) })),
    script: (input.script ?? []).map(shot => ({ ...shot, key: cutRoomKey('script', shot.key) })),
  };
}

/**
 * The sources a cut uses: the picked ones that have shots, else every source with shots — the
 * animatic only when picked (its shots are the Scenes' kept takes: with Scenes, each twice).
 */
export function activeCutSources(
  picked: CutSource[] | undefined,
  bySource: Record<CutSource, KeyedShot[]>
): CutSource[] {
  const withShots = CUT_SOURCES.map(entry => entry.id).filter(id => bySource[id].length > 0);
  const chosen = (picked ?? []).filter(id => withShots.includes(id));
  if (chosen.length > 0) return chosen;
  const defaults = withShots.filter(id => id !== ANIMATIC_SOURCE);
  return defaults.length > 0 ? defaults : withShots;
}

/**
 * The sources after one is switched (M9 T4): the animatic switches the others off and is switched
 * off by them; never none.
 */
export function toggledCutSources(current: CutSource[], source: CutSource): CutSource[] {
  if (current.includes(source)) {
    const next = current.filter(entry => entry !== source);
    return next.length > 0 ? next : current;
  }
  if (source === ANIMATIC_SOURCE) return [source];
  return [...current.filter(entry => entry !== ANIMATIC_SOURCE), source];
}

/** The film's shots before edits: the active sources' shots, in source order, then the added. */
export function cutRoomShots(
  bySource: Record<CutSource, KeyedShot[]>,
  sources: CutSource[],
  added: KeyedShot[] = []
): KeyedShot[] {
  return [
    ...CUT_SOURCES.filter(entry => sources.includes(entry.id)).flatMap(entry => bySource[entry.id]),
    ...added,
  ];
}

/** Where a film cut from these sources is recorded (cut-recipe source); Scenes are the Cast's. */
export function cutRoomRecipeSource(sources: CutSource[]): 'day' | 'story' | 'cast' {
  if (sources.length === 1 && (sources[0] === 'day' || sources[0] === 'story')) return sources[0];
  return 'cast';
}

/**
 * The Gallery entries a Cut shot's checks are read from: its own, and — for a clip — the still it
 * was made from, which carries the face and pose checks (a Day slot's still; a Story beat's, M6
 * D3: Story clips had no findings). A pinned shot plays its pin, so only that.
 */
export function cutShotCheckSubjects(input: {
  key: string;
  entryId?: string;
  pinned?: boolean;
  dayStills: ReadonlyArray<{ slotId: string; promptId?: string }>;
  beats: ReadonlyArray<{ id: string; at: number; promptId?: string }>;
}): string[] {
  const subjects = new Set<string>();
  const entryId = input.entryId?.trim();
  if (entryId) subjects.add(entryId);
  if (!input.pinned) {
    const { source, key } = splitCutRoomKey(input.key);
    const still =
      source === 'day'
        ? input.dayStills.find(entry => entry.slotId === key)?.promptId
        : source === 'story'
          ? input.beats.find(beat => `${beat.id}@${beat.at}` === key)?.promptId
          : undefined;
    if (still?.trim()) subjects.add(still.trim());
  }
  return [...subjects];
}
