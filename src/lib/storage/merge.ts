import type { SharedToolSettings, ToolSettingsCache } from '../settings/cache';
import { CAST_SETTINGS_FIELDS } from '../settings/cast-fields';
import { keptForLinkedCast } from './linked-cast';
import { withMergedToolRecords } from './tool-record-merge';

export type LoaderMapDiffSample = {
  mapKey: string;
  entryKey: string;
  localValue: string;
  serverValue: string;
};

export type StorageNamespaceConflict = {
  namespace: string;
  localUpdatedAt?: number;
  serverUpdatedAt?: number;
  localCount?: number;
  serverCount?: number;
  /** Loader-map keys that differ between local and server (settings-cache). */
  mapDiffKeys?: string[];
  /** Short before/after samples for diverging map entries. */
  mapDiffSamples?: LoaderMapDiffSample[];
  detail?: string;
};

export const SETTINGS_LOADER_MAP_KEYS = [
  'modelCheckpointMap',
  'modelVaeMap',
  'modelRefinerMap',
  'modelUpscaleMap',
  'modelLoraMap',
  'modelControlNetMap',
  'modelWorkflowMap',
  'modelSamplerMemory',
  'sessionActiveLoraIdsByModel',
] as const;

export type SettingsLoaderMapKey = (typeof SETTINGS_LOADER_MAP_KEYS)[number];

/** Compare shared loader / LoRA maps and return keys where membership or values diverge. */
export function detectLoaderMapDivergence(
  localShared: Record<string, unknown> | undefined,
  serverShared: Record<string, unknown> | undefined
): string[] {
  const diffs: string[] = [];
  for (const key of SETTINGS_LOADER_MAP_KEYS) {
    const localMap = (localShared?.[key] ?? {}) as Record<string, unknown>;
    const serverMap = (serverShared?.[key] ?? {}) as Record<string, unknown>;
    const localKeys = Object.keys(localMap).sort();
    const serverKeys = Object.keys(serverMap).sort();
    if (localKeys.length === 0 && serverKeys.length === 0) {
      continue;
    }
    if (localKeys.join('\0') !== serverKeys.join('\0')) {
      diffs.push(key);
      continue;
    }
    const diverges = localKeys.some(mapKey => {
      try {
        return JSON.stringify(localMap[mapKey]) !== JSON.stringify(serverMap[mapKey]);
      } catch {
        return localMap[mapKey] !== serverMap[mapKey];
      }
    });
    if (diverges) {
      diffs.push(key);
    }
  }
  return diffs;
}

function formatMapSampleValue(value: unknown): string {
  if (value == null) {
    return '—';
  }
  if (typeof value === 'string') {
    return value.length > 48 ? `${value.slice(0, 45)}…` : value;
  }
  try {
    const json = JSON.stringify(value);
    return json.length > 48 ? `${json.slice(0, 45)}…` : json;
  } catch {
    return String(value);
  }
}

/** Collect up to `limit` concrete entry diffs across diverging loader maps. */
export function buildLoaderMapDiffSamples(
  localShared: Record<string, unknown> | undefined,
  serverShared: Record<string, unknown> | undefined,
  mapKeys: string[],
  limit = 4
): LoaderMapDiffSample[] {
  const samples: LoaderMapDiffSample[] = [];
  for (const mapKey of mapKeys) {
    if (samples.length >= limit) {
      break;
    }
    const localMap = (localShared?.[mapKey] ?? {}) as Record<string, unknown>;
    const serverMap = (serverShared?.[mapKey] ?? {}) as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(localMap), ...Object.keys(serverMap)])].sort();
    for (const entryKey of keys) {
      if (samples.length >= limit) {
        break;
      }
      const localValue = formatMapSampleValue(localMap[entryKey]);
      const serverValue = formatMapSampleValue(serverMap[entryKey]);
      if (localValue === serverValue) {
        continue;
      }
      samples.push({ mapKey, entryKey, localValue, serverValue });
    }
  }
  return samples;
}

export type MergeChoice = 'local' | 'server' | 'merge';

/** Ignore routine skew from in-flight auto-push / clock jitter. */
const CONFLICT_SKEW_MS = 60_000;

export function suggestMergeChoice(
  conflict: Pick<StorageNamespaceConflict, 'localCount' | 'serverCount'>
): MergeChoice {
  const localCount = conflict.localCount ?? 0;
  const serverCount = conflict.serverCount ?? 0;
  if (localCount <= 0 && serverCount > 0) {
    return 'server';
  }
  if (serverCount <= 0 && localCount > 0) {
    return 'local';
  }
  return 'merge';
}

export function detectStorageConflicts(input: {
  namespaces: Array<{
    namespace: string;
    local?: { updatedAt?: number; count?: number } | null;
    server?: { updatedAt?: number; count?: number } | null;
  }>;
}): StorageNamespaceConflict[] {
  const conflicts: StorageNamespaceConflict[] = [];
  for (const entry of input.namespaces) {
    const local = entry.local;
    const server = entry.server;
    const localCount = local?.count ?? 0;
    const serverCount = server?.count ?? 0;
    const localTime = local?.updatedAt ?? 0;
    const serverTime = server?.updatedAt ?? 0;

    // Nothing on either side.
    if (localCount <= 0 && serverCount <= 0 && localTime <= 0 && serverTime <= 0) {
      continue;
    }

    // One side empty / missing — real sync needed, but auto-reconcile can handle it.
    if (localCount <= 0 || serverCount <= 0) {
      if (localCount !== serverCount || Math.abs(localTime - serverTime) > CONFLICT_SKEW_MS) {
        conflicts.push({
          namespace: entry.namespace,
          localUpdatedAt: local?.updatedAt,
          serverUpdatedAt: server?.updatedAt,
          localCount: local?.count,
          serverCount: server?.count,
        });
      }
      continue;
    }

    // Both sides have data (counts > 0); still guard nulls for the typechecker.
    if (local && server && Math.abs(localTime - serverTime) > CONFLICT_SKEW_MS) {
      conflicts.push({
        namespace: entry.namespace,
        localUpdatedAt: localTime,
        serverUpdatedAt: serverTime,
        localCount: local.count,
        serverCount: server.count,
      });
    }
  }
  return conflicts;
}

export function mergeArraysById<T extends { id: string }>(
  local: T[],
  server: T[],
  pick: (localItem: T, serverItem: T) => T
): T[] {
  const map = new Map<string, T>();
  for (const item of server) {
    map.set(item.id, item);
  }
  for (const item of local) {
    const existing = map.get(item.id);
    map.set(item.id, existing ? pick(item, existing) : item);
  }
  // Prompt history stamps `timestamp`; other records `updatedAt`.
  const timeOf = (item: T) =>
    (item as { updatedAt?: number }).updatedAt ?? (item as { timestamp?: number }).timestamp ?? 0;
  return [...map.values()].sort((a, b) => timeOf(b) - timeOf(a));
}

export const SERVER_SESSION_STACK_KEYS = [
  'model',
  'sessionActiveLoraIds',
  'sessionActiveLoraIdsByModel',
  'sessionLoraStrengthOverrides',
  'sessionLoraStrengthOverridesByModel',
  'sessionEmbeddingTokens',
  'queueQualityProfile',
  'ipAdapterImageFilename',
  'ipAdapterImageFilenames',
  'ipAdapterImageUrl',
  'ipAdapterStrength',
  'ipAdapterModelFilename',
  'identityKind',
  'ipAdapterComfyUrl',
] as const;

export function localSessionStackLooksEmpty(shared?: Record<string, unknown>): boolean {
  const byModel = shared?.sessionActiveLoraIdsByModel as Record<string, unknown> | undefined;
  const hasLoras = Boolean(
    byModel && Object.values(byModel).some(value => Array.isArray(value) && value.length > 0)
  );
  const current = shared?.sessionActiveLoraIds;
  const hasCurrentLoras = Array.isArray(current) && current.length > 0;
  const hasEmbeds =
    Array.isArray(shared?.sessionEmbeddingTokens) && shared.sessionEmbeddingTokens.length > 0;
  const hasIdentity =
    typeof shared?.ipAdapterImageFilename === 'string' &&
    Boolean(shared.ipAdapterImageFilename.trim());
  return !hasLoras && !hasCurrentLoras && !hasEmbeds && !hasIdentity;
}

const openCast = (shared: Record<string, unknown>): string =>
  typeof shared.activeCharacterId === 'string' ? shared.activeCharacterId.trim() : '';

const isCastField = (key: string): boolean =>
  (CAST_SETTINGS_FIELDS as readonly string[]).includes(key);

/**
 * Copy server Generate-session stack fields onto local shared settings. The face picture is its
 * Cast's: the server's is left out when another Cast is open there than here. `looseFace` takes it
 * as well when no Cast is open on one side.
 */
export function applyServerSessionStack<T extends { shared?: Record<string, unknown> }>(
  local: T,
  server: { shared?: Record<string, unknown> },
  options: { looseFace?: boolean } = {}
): T {
  const serverShared = server.shared ?? {};
  const localShared = local.shared ?? {};
  const nextShared = { ...localShared };
  const [there, here] = [openCast(serverShared), openCast(localShared)];
  const takeFace = there === here || (options.looseFace === true && (!there || !here));
  for (const key of SERVER_SESSION_STACK_KEYS) {
    if (!takeFace && isCastField(key)) continue;
    if (serverShared[key] !== undefined) {
      nextShared[key] = serverShared[key];
    }
  }
  return { ...local, shared: nextShared };
}

const STRENGTHS_KEY = 'sessionLoraStrengthOverridesByModel';

const FLAT_STRENGTHS_KEY = 'sessionLoraStrengthOverrides';

const openModel = (shared: Record<string, unknown>): string =>
  typeof shared.model === 'string' ? shared.model.trim() : '';

/**
 * A side's LoRA strengths per model. Settings from before there was a map have only the flat field:
 * it is the open model's, as loading reads it (settings/cache.ts).
 */
function strengthsOf(shared: Record<string, unknown>): Record<string, object> {
  const byModel = (shared[STRENGTHS_KEY] ?? {}) as Record<string, object>;
  const flat = (shared[FLAT_STRENGTHS_KEY] ?? {}) as object;
  const model = openModel(shared);
  return Object.keys(byModel).length === 0 && model && Object.keys(flat).length > 0
    ? { [model]: flat }
    : byModel;
}

/**
 * The flat field holds the open model's strengths, whichever side the map came from. With none in
 * the map: what the side with this model open has there (the first of them counts).
 */
function withOpenModelStrengths(
  shared: Record<string, unknown>,
  sides: Record<string, unknown>[]
): Record<string, unknown> {
  const model = openModel(shared);
  if (!model || shared[FLAT_STRENGTHS_KEY] === undefined) return shared;
  const own = sides.find(side => openModel(side) === model)?.[FLAT_STRENGTHS_KEY];
  const byModel = (shared[STRENGTHS_KEY] ?? {}) as Record<string, object>;
  return { ...shared, [FLAT_STRENGTHS_KEY]: byModel[model] ?? own ?? {} };
}

/**
 * LoRA strengths changed here during a start's wait (`before` is from before it), put onto the
 * joined map. A model that had none here: joined with the server's per LoRA, for nothing was cleared
 * here and the server's others are only missing. A model whose last one was cleared: gone.
 */
function withStrengthsOfWait(
  joined: object,
  before: Record<string, unknown>,
  latest: Record<string, unknown>,
  server: Record<string, unknown>
): Record<string, object> {
  const [had, has, there] = [strengthsOf(before), strengthsOf(latest), strengthsOf(server)];
  const next = { ...joined } as Record<string, object>;
  for (const model of Object.keys(has)) {
    if (!had[model]) next[model] = { ...there[model], ...has[model] };
  }
  for (const model of Object.keys(had)) {
    if (!has[model]) delete next[model];
  }
  return next;
}

/** Without the LoRA strengths this browser had in `stored` and has no more in `latest`. */
function withoutCleared(
  strengths: Record<string, object>,
  stored: Record<string, unknown>,
  latest: Record<string, unknown>
): Record<string, object> {
  const [had, has] = [strengthsOf(stored), strengthsOf(latest)];
  const next = { ...strengths };
  for (const [model, before] of Object.entries(had)) {
    const cleared = Object.keys(before).filter(id => !(id in (has[model] ?? {})));
    if (!cleared.length || !next[model]) continue;
    const left = Object.entries(next[model]).filter(([id]) => !cleared.includes(id));
    if (left.length) next[model] = Object.fromEntries(left);
    else delete next[model];
  }
  return next;
}

/** Settings as one side of a start has them. */
export type SettingsSide = { shared?: Partial<SharedToolSettings>; tools?: ToolSettingsCache };

/**
 * Puts what this page saved during a start's wait beside the server's (day/short-start.ts):
 * registered, as storage never imports a feature. `onlyFirst`: only where this browser had none.
 * `last`: the server's copy that an earlier start on this page joined; what is here was made from it.
 */
export type StartJoin = (
  merged: SettingsSide,
  sides: Record<'before' | 'page' | 'server', SettingsSide> & { last?: SettingsSide },
  onlyFirst?: boolean
) => ToolSettingsCache | undefined;

let startJoin: StartJoin = merged => merged.tools;
export const registerStartJoin = (join: StartJoin): void => void (startJoin = join);

let joined = 0;
let last: SettingsSide | undefined;
let cleared = false;
/** This browser's data was cleared (`reset`): what it holds next isn't made from what was here. */
export const forgetLastStart = (reset = false): void => {
  last = undefined;
  cleared = reset;
};
const joinAtStart: StartJoin = (merged, sides, onlyFirst) => {
  joined += 1;
  const withLast = { ...sides, ...(cleared ? { before: {} } : {}), last };
  last = sides.server;
  cleared = false;
  return startJoin(merged, withLast, onlyFirst);
};
/** Counts the answers joined: a page drawn before the last one is behind what is stored. */
export const startsJoined = (): number => joined;
/** What only the server had was added without an answer to join: drawn before that, a page is behind. */
export const noteAdded = (): void => void (joined += 1);
/** A save from such a page: `before` is what it had drawn, so only its own change counts. */
export const joinLateSave: StartJoin = (...sides) => startJoin(...sides);

/**
 * A fresh profile's startup pull of the server's settings: the server's fields win and local
 * tools win — except shared fields changed on this page while the pull was in flight (a toggle
 * flipped in the first seconds, which the pull put back to the server's value; with a big gallery
 * to pull first the window is seconds long). `before` is local as the pull started, `latest` as
 * it lands. `before` can be the defaults, read before browser storage was ready: then all that was
 * stored here counts as changed and stays. A LoRA strength cleared meanwhile shows only against
 * `stored`, the settings this browser had. `link`: the Cast a link opened on this page counts as
 * changed here too, also when it was open before the pull (linked-cast.ts).
 */
export function mergeStartupServerSettings<
  T extends { shared?: Record<string, unknown>; tools?: object },
>(
  before: T,
  latest: T,
  server: T,
  stored: T = before,
  link: Record<string, unknown> | null = null
): T {
  const beforeShared = before.shared ?? {};
  const latestShared = latest.shared ?? {};
  const edited: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(beforeShared), ...Object.keys(latestShared)])) {
    if (JSON.stringify(beforeShared[key]) !== JSON.stringify(latestShared[key])) {
      edited[key] = latestShared[key];
    }
  }
  Object.assign(edited, keptForLinkedCast(link, latestShared, server.shared ?? {}, edited));
  if (edited[STRENGTHS_KEY]) {
    const serverShared = server.shared ?? {};
    edited[STRENGTHS_KEY] = withStrengthsOfWait(
      {
        ...strengthsOf(serverShared),
        ...(edited[STRENGTHS_KEY] as object),
      },
      beforeShared,
      latestShared,
      serverShared
    );
  }
  const merged = applyServerSessionStack(
    {
      ...latest,
      ...server,
      shared: { ...latestShared, ...(server.shared ?? {}) },
      // This page's tools, with the record lists in them (Scene's scenes) merged per record —
      // the server's scenes from another device used to be dropped here, then pushed over.
      tools: withMergedToolRecords(
        { ...(server.tools ?? {}), ...(latest.tools ?? {}) },
        server.tools,
        openCast(latestShared)
      ),
    },
    server
  );
  // Also when the server has them only in the flat field: this browser's empty one doesn't count.
  const serverStrengths = strengthsOf(server.shared ?? {});
  if (!edited[STRENGTHS_KEY] && Object.keys(serverStrengths).length > 0) {
    edited[STRENGTHS_KEY] = serverStrengths;
  }
  if (edited[STRENGTHS_KEY]) {
    const strengths = edited[STRENGTHS_KEY] as Record<string, object>;
    edited[STRENGTHS_KEY] = withoutCleared(strengths, stored.shared ?? {}, latestShared);
  }
  const settings = {
    ...merged,
    shared: withOpenModelStrengths({ ...merged.shared, ...edited }, [
      latestShared,
      server.shared ?? {},
    ]),
  };
  return { ...settings, tools: joinAtStart(settings, { before: stored, page: latest, server }) };
}

export function mergeSettingsCache<
  T extends {
    updatedAt?: number;
    shared?: Record<string, unknown>;
    tools?: object;
    installedPlugins?: Array<{ id: string; updatedAt?: number } & Record<string, unknown>>;
  },
>(local: T, server: T, options: { beforeWait?: T } = {}): T {
  const localTime = local.updatedAt ?? 0;
  const serverTime = server.updatedAt ?? 0;
  const preferLocal = localTime >= serverTime;
  const winner = preferLocal ? local : server;
  const loser = preferLocal ? server : local;
  const localPlugins = Array.isArray(local.installedPlugins) ? local.installedPlugins : [];
  const serverPlugins = Array.isArray(server.installedPlugins) ? server.installedPlugins : [];
  const installedPlugins =
    localPlugins.length > 0 || serverPlugins.length > 0
      ? mergeArraysById(localPlugins, serverPlugins, (a, b) =>
          (a.updatedAt ?? 0) >= (b.updatedAt ?? 0) ? a : b
        )
      : winner.installedPlugins;

  // Union both sides' loader-map keys (a slimmed-down side isn't a real deletion — it may just
  // be a locally-trimmed IDB copy), but for a key present on BOTH sides, defer to whichever side
  // `winner`/`loser` (the timestamp comparison above) already picked as newer — previously this
  // unconditionally took the local value for any overlapping key regardless of which side was
  // actually more recent, so a stale local edit could silently clobber a newer server change and
  // then get written back as if it were correct.
  const mergeMapField = (key: string): Record<string, unknown> | undefined => {
    const localMap = (local.shared?.[key] ?? {}) as Record<string, unknown>;
    const serverMap = (server.shared?.[key] ?? {}) as Record<string, unknown>;
    if (Object.keys(localMap).length === 0 && Object.keys(serverMap).length === 0) {
      return undefined;
    }
    const winnerMap = (preferLocal ? localMap : serverMap) ?? {};
    const loserMap = (preferLocal ? serverMap : localMap) ?? {};
    return { ...loserMap, ...winnerMap };
  };

  const sharedMaps: Record<string, unknown> = {};
  for (const key of SETTINGS_LOADER_MAP_KEYS) {
    const merged = mergeMapField(key);
    if (merged) {
      sharedMaps[key] = merged;
    }
  }

  const [loserShared, winnerShared] = [loser.shared ?? {}, winner.shared ?? {}];
  // The LoRA strengths as the active LoRAs: per model. Beside the list, not in it: the list is also
  // what the conflict window compares and names.
  const joined = { ...strengthsOf(loserShared), ...strengthsOf(winnerShared) };
  const [localShared, serverShared] = [local.shared ?? {}, server.shared ?? {}];
  const strengths = options.beforeWait
    ? withStrengthsOfWait(joined, options.beforeWait.shared ?? {}, localShared, serverShared)
    : joined;
  if (options.beforeWait || Object.keys(strengths).length > 0) {
    sharedMaps[STRENGTHS_KEY] = strengths;
  }

  const shared: Record<string, unknown> = { ...loserShared, ...winnerShared, ...sharedMaps };
  // Two different Casts: the newer side's stays open with her own face picture, look, place and
  // the like. What she has none of isn't filled in from the other Cast.
  const [lost, won] = [openCast(loserShared), openCast(winnerShared)];
  if (lost && won && lost !== won) {
    for (const key of CAST_SETTINGS_FIELDS) {
      if (winnerShared[key] === undefined) delete shared[key];
    }
  }

  const merged = {
    ...loser,
    ...winner,
    updatedAt: Math.max(localTime, serverTime) || undefined,
    shared: withOpenModelStrengths(
      shared,
      options.beforeWait ? [localShared, serverShared] : [winnerShared, loserShared]
    ),
    tools: withMergedToolRecords(
      { ...(loser.tools ?? {}), ...(winner.tools ?? {}) },
      loser.tools,
      won
    ),
    ...(installedPlugins ? { installedPlugins } : {}),
  } as T;
  if (!options.beforeWait) return merged;
  const sides = { before: options.beforeWait, page: local, server };
  return { ...merged, tools: joinAtStart(merged, sides, true) };
}
