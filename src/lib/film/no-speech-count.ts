/**
 * How many clips Tight lines keeps as "no speech", and which cuts use them — read only, counts
 * only (speech-recheck review, 2026-12-17: the count comes first, before any recheck). A clip
 * kept as "no speech" (`line-span-v4:<url>` = "none") is never measured again, so if #505 saved
 * it wrongly, Tight lines leaves that talking clip whole.
 *
 * A cut is the current cut or a saved version, for each Cast. Its shots are found as the Cut room
 * finds them — the Scene selection (cut-scene-selection.ts), the sources, the added shots, the
 * pins and the shot edits (cut-room.ts, cut-pins.ts, cut-plan.ts) — and its talking clips are
 * what the film's Tight lines step reads: a clip with a line and an address. Pure.
 */
import type { RoleplayStoryBeat } from '../story/roleplay';
import type { DaySlot, DaySlotStill } from '../day/planner';
import { keptTakeOf, type SavedScene } from '../day/scenes';
import type { SavedScript } from '../day/scene-scripts';
import type { DayShortLink } from '../day/scene-links';
import { applyCutShotEdits, type CutShotEdits, type KeyedShot } from './cut-plan';
import { pinnedCutShots } from './cut-pins';
import {
  activeCutSources,
  cutExtraShots,
  cutRoomShots,
  cutRoomSourceShots,
  splitCutRoomKey,
  type CutExtra,
  type CutSource,
  type CutToolCache,
  type CutVersion,
} from './cut-room';
import { aliasedCutEdits, cutKeyAliases } from './cut-scripts';
import { cutSceneSelection } from './cut-scene-selection';
import { pickReadLines, READ_LINES_MAX } from './read-lines';

/** A talking clip's speech span, as Cut keeps it (sqlite/read-lines.ts LINE_SPAN_KEY_PREFIX). */
const LINE_SPAN_KEY_PREFIX = 'line-span-v4:';

export type NoSpeechCount = {
  /** Server storage is on (else nothing on the server to count). */
  serverAvailable: boolean;
  /** Clips kept as "no speech" on the server (for this owner, as Cut reads them). */
  server: number;
  /** More kept as "no speech" only in this browser (no value for them on the server). */
  browserOnly: number;
  /** Cuts (the current cut and saved versions, for each Cast) with at least one such clip. */
  cuts: number;
  /** Of those, with Tighten talking shots on. */
  cutsTightLines: number;
  /** Different clips those cuts use (a board's clip plays in every Cast's cut: counted once). */
  clips: number;
  /** Their shots that use one, counted in each cut. */
  shots: number;
  pinned: number;
  notPinned: number;
  serverRows: number;
  serverCap: number;
  browserRows: number;
  browserCap: number;
};

/** One cut as the count reads it: its talking clips and which shot keys are pinned. */
export type NoSpeechCut = {
  tightLines: boolean;
  /** Talking clips: shot key → clip address. */
  talking: Array<{ key: string; url: string }>;
  pinnedKeys: ReadonlySet<string>;
};

const spanKey = (url: string) => `${LINE_SPAN_KEY_PREFIX}${url}`;

/** The "no speech" clip addresses kept in this browser's read lines (film-read-lines). */
export function browserNoSpeechUrls(lines: Readonly<Record<string, string>>): string[] {
  return Object.entries(lines)
    .filter(([key, value]) => key.startsWith(LINE_SPAN_KEY_PREFIX) && value === 'none')
    .map(([key]) => key.slice(LINE_SPAN_KEY_PREFIX.length))
    .filter(Boolean);
}

/**
 * The span keys to ask the server about (POST /api/film/read-lines: addresses the page already
 * has): every talking clip the cuts play, and each clip this browser keeps as "no speech".
 */
export function noSpeechKeysToAsk(
  cuts: readonly NoSpeechCut[],
  browserLines: Readonly<Record<string, string>>
): string[] {
  return [
    ...new Set([
      ...cuts.flatMap(cut => cut.talking.map(shot => spanKey(shot.url))),
      ...browserNoSpeechUrls(browserLines).map(spanKey),
    ]),
  ];
}

/**
 * A saved version as Open version applies it over the cut's settings for the open Cast
 * (useCutRoom openVersion and updateCut): its options (over the defaults) and extras, its
 * sources, and its scripts — kept as the Cast's own choice (`castScripts`), the Cast whose
 * scripts they are; a version with none puts the open Cast back to playing as before.
 */
export function cutWithVersion(
  stored: CutToolCache,
  version: CutVersion,
  castId: string,
  scripts: readonly SavedScript[]
): CutToolCache {
  const own = {
    ...(stored.castScripts && typeof stored.castScripts === 'object' ? stored.castScripts : {}),
  };
  const picked = Array.isArray(version.scripts) ? version.scripts : undefined;
  if (picked === undefined) delete own[castId];
  else {
    const owner = picked.length
      ? (scripts.find(script => picked.includes(script.id))?.castId ?? castId)
      : castId;
    own[owner] = { scripts: picked, loose: version.loose !== false };
  }
  return {
    ...stored,
    // Open version replaces the options with the version's (over the defaults).
    options: (version.options && typeof version.options === 'object'
      ? { ...version.options }
      : {}) as CutToolCache['options'],
    extras: Array.isArray(version.extras) ? version.extras : [],
    sources: version.sources,
    castScripts: own,
  };
}

/** A stored cut with what can't be read left out (a malformed record is counted, never thrown on). */
function readableCut(stored: CutToolCache): CutToolCache {
  const options =
    stored.options && typeof stored.options === 'object' ? { ...stored.options } : undefined;
  const shotEdits = options?.shotEdits;
  if (
    options &&
    shotEdits !== undefined &&
    !(
      shotEdits &&
      typeof shotEdits === 'object' &&
      (shotEdits.shots === undefined ||
        (shotEdits.shots && typeof shotEdits.shots === 'object' && !Array.isArray(shotEdits.shots)))
    )
  ) {
    delete options.shotEdits;
  }
  return {
    ...stored,
    options: options as CutToolCache['options'],
    extras: Array.isArray(stored.extras) ? stored.extras : undefined,
    sources: Array.isArray(stored.sources) ? stored.sources : undefined,
  };
}

/** The sources a cut plays, as the Cut room picks them (useCutRoom `sources`). */
export function cutPlayedSources(input: {
  stored: Pick<CutToolCache, 'sources'>;
  legacy: boolean;
  shortScriptId: string | undefined;
  bySource: Record<CutSource, KeyedShot[]>;
}): CutSource[] {
  if (input.legacy) return activeCutSources(input.stored.sources, input.bySource);
  const picked = input.stored.sources?.map(source =>
    source === 'script' || (source === 'day' && input.shortScriptId)
      ? ('scenes' as CutSource)
      : source
  );
  return activeCutSources(picked ? [...new Set(picked)] : undefined, input.bySource);
}

/**
 * One cut's talking clips for one Cast: the shots the film plays (sources, added shots, pins,
 * shot edits), as the Cut room puts them together. The animatic (Script source) isn't expanded:
 * its shots are the Scenes' kept takes, read with the Scenes.
 */
export function cutNoSpeechView(input: {
  stored: CutToolCache;
  castId: string;
  scripts: readonly SavedScript[];
  scenes: readonly SavedScene[];
  dayShort: DayShortLink | null | undefined;
  day: { slots: DaySlot[]; stills: DaySlotStill[] } | null;
  story: RoleplayStoryBeat[] | null;
}): NoSpeechCut {
  const { scripts, scenes } = input;
  const stored = readableCut(input.stored);
  const castId = input.castId.trim();
  const selection = cutSceneSelection({
    stored,
    castId,
    scripts,
    scenes,
    dayShort: input.dayShort,
  });
  const shortScriptId = input.dayShort?.castId === castId ? input.dayShort.scriptId : undefined;
  const bySource = cutRoomSourceShots({
    day: selection.legacy || !shortScriptId ? input.day : null,
    story: input.story,
    scenes: selection.listed,
  });
  const sources = cutPlayedSources({
    stored,
    legacy: selection.legacy,
    shortScriptId,
    bySource,
  });
  const aliases = selection.legacy
    ? new Map<string, string>()
    : cutKeyAliases({
        scripts: scripts.filter(script => script.castId === castId),
        scenes: [...scenes],
        ...(shortScriptId && input.day
          ? { board: { scriptId: shortScriptId, stills: input.day.stills } }
          : {}),
      });
  const aliased = aliasedCutEdits(
    {
      ...(stored.options?.shotEdits ? { shotEdits: stored.options.shotEdits } : {}),
      ...(stored.extras ? { extras: stored.extras as CutExtra[] } : {}),
    },
    aliases
  );
  const edits: CutShotEdits | undefined = aliased.shotEdits;
  const added = cutExtraShots(
    aliased.extras ?? [],
    [...bySource.day, ...bySource.story, ...bySource.scenes, ...bySource.script],
    () => ''
  );
  const picked = stored.sources;
  const pinned = pinnedCutShots({
    shots: cutRoomShots(bySource, sources, added),
    edits,
    isSourceGone: sourceKey => {
      const { source, key } = splitCutRoomKey(sourceKey);
      if (source === 'script') return !selection.legacy;
      if (source !== 'scenes' || (picked && !picked.includes('scenes'))) return false;
      const scene = scenes.find(entry => entry.id === key);
      return !scene || (scene.castId === castId && !keptTakeOf(scene));
    },
  });
  const played = applyCutShotEdits(pinned.shots, edits);
  const editsOf = edits?.shots ?? {};
  return {
    tightLines: stored.options?.tightLines === true,
    talking: played.flatMap(shot =>
      shot.kind === 'clip' && shot.spoken?.trim() && shot.url
        ? [{ key: shot.key, url: shot.url }]
        : []
    ),
    pinnedKeys: new Set(played.flatMap(shot => (editsOf[shot.key]?.pin?.url ? [shot.key] : []))),
  };
}

/** The Casts a cut can be read for: those with kept Scenes or their own script choice in Cut. */
export function noSpeechCasts(input: {
  stored: CutToolCache;
  scenes: readonly SavedScene[];
  activeCastId: string;
}): string[] {
  const ids = new Set<string>();
  if (input.activeCastId.trim()) ids.add(input.activeCastId.trim());
  for (const scene of input.scenes) if (scene.castId?.trim()) ids.add(scene.castId.trim());
  const own = input.stored.castScripts;
  if (own && typeof own === 'object') {
    for (const id of Object.keys(own)) if (id.trim()) ids.add(id.trim());
  }
  return [...ids].sort();
}

/**
 * The count. Each clip's value is the one Cut uses (read-lines.ts pickReadLines: the server's,
 * else this browser's): a clip with a span on the server isn't "no speech", whatever this browser
 * kept. `serverValues`: the server's answer for the keys asked (noSpeechKeysToAsk).
 */
export function countNoSpeech(input: {
  server: { available: boolean; noSpeech: number; rows: number; cap: number };
  serverValues: Readonly<Record<string, string>>;
  browserLines: Readonly<Record<string, string>>;
  cuts: readonly NoSpeechCut[];
}): NoSpeechCount {
  const browserOnly = browserNoSpeechUrls(input.browserLines).filter(
    url => !input.serverValues[spanKey(url)]
  ).length;
  const keys = noSpeechKeysToAsk(input.cuts, input.browserLines);
  const seen = pickReadLines(keys, { ...input.serverValues }, { ...input.browserLines });
  const isNone = (url: string) => seen[spanKey(url)] === 'none';
  let cuts = 0;
  let cutsTightLines = 0;
  let pinned = 0;
  let notPinned = 0;
  const clips = new Set<string>();
  for (const cut of input.cuts) {
    const hits = new Map<string, string>();
    for (const shot of cut.talking) if (isNone(shot.url)) hits.set(shot.key, shot.url);
    if (!hits.size) continue;
    cuts += 1;
    if (cut.tightLines) cutsTightLines += 1;
    for (const [key, url] of hits) {
      clips.add(url);
      if (cut.pinnedKeys.has(key)) pinned += 1;
      else notPinned += 1;
    }
  }
  return {
    serverAvailable: input.server.available,
    server: input.server.noSpeech,
    browserOnly,
    cuts,
    cutsTightLines,
    clips: clips.size,
    shots: pinned + notPinned,
    pinned,
    notPinned,
    serverRows: input.server.rows,
    serverCap: input.server.cap,
    browserRows: Object.keys(input.browserLines).length,
    browserCap: READ_LINES_MAX,
  };
}

/** Every cut to read: the current cut and each saved version, for each Cast. */
export function noSpeechCuts(input: {
  stored: CutToolCache;
  activeCastId: string;
  scripts: readonly SavedScript[];
  scenes: readonly SavedScene[];
  dayShort: DayShortLink | null | undefined;
  day: { slots: DaySlot[]; stills: DaySlotStill[] } | null;
  story: RoleplayStoryBeat[] | null;
}): NoSpeechCut[] {
  const versions = (Array.isArray(input.stored.versions) ? input.stored.versions : []).filter(
    (version): version is CutVersion => Boolean(version && typeof version === 'object')
  );
  const casts = noSpeechCasts({
    stored: input.stored,
    scenes: input.scenes,
    activeCastId: input.activeCastId,
  });
  const view = (stored: CutToolCache, castId: string) =>
    cutNoSpeechView({
      stored,
      castId,
      scripts: input.scripts,
      scenes: input.scenes,
      dayShort: input.dayShort,
      day: input.day,
      story: input.story,
    });
  return [
    ...casts.map(castId => view(input.stored, castId)),
    ...versions.flatMap(version =>
      casts.map(castId =>
        view(cutWithVersion(input.stored, version, castId, input.scripts), castId)
      )
    ),
  ];
}
