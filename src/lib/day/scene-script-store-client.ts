/**
 * The browser side of the script store (scene-script-store.ts): kept under its own key, and
 * synced with `/api/scene-scripts` one script at a time — a change sends only the scripts it
 * touched; a page's first read pulls the server's, merges them in and sends back what the server
 * lacks (so a change made offline, or with the server down, goes once it is back).
 */
import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import type { SettingsCache } from '../settings/cache';
import { normalizeSavedScript, type SavedScript, type ScriptsCache } from './scene-scripts';
import {
  EMPTY_SCENE_SCRIPT_STORE,
  mergeSceneScriptStores,
  normalizeSceneScriptStore,
  sceneScriptChanges,
  SCENE_SCRIPTS_CHANGED_EVENT,
  SCENE_SCRIPTS_KEY,
  withScriptsPatch,
  withServerAnswer,
  type SceneScriptStore,
} from './scene-script-store';

/** The last store read or written, and the stored value it came from (read again only when new). */
let last: { raw: unknown; store: SceneScriptStore } | null = null;

export function loadSceneScriptStore(): SceneScriptStore {
  if (typeof window === 'undefined') return EMPTY_SCENE_SCRIPT_STORE;
  const raw = readBrowserValue(SCENE_SCRIPTS_KEY);
  if (last && last.raw === raw) return last.store;
  last = { raw, store: normalizeSceneScriptStore(raw) };
  return last.store;
}

function saveSceneScriptStore(store: SceneScriptStore): void {
  const raw = { version: 1, ...store };
  writeBrowserValue(SCENE_SCRIPTS_KEY, raw);
  last = { raw, store };
  window.dispatchEvent(new Event(SCENE_SCRIPTS_CHANGED_EVENT));
}

const changed = (before: SceneScriptStore, after: SceneScriptStore) => {
  const changes = sceneScriptChanges(before, after);
  return changes.put.length > 0 || changes.remove.length > 0;
};

async function send(changes: ReturnType<typeof sceneScriptChanges>): Promise<boolean> {
  let ok = true;
  for (const script of changes.put) {
    try {
      const response = await fetch('/api/scene-scripts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ script }),
      });
      if (!response.ok) {
        ok = false;
        continue;
      }
      // The server kept a newer copy, or deleted it since: that wins here too.
      const current = loadSceneScriptStore();
      const answered = withServerAnswer(current, script.id, await response.json());
      if (changed(current, answered)) saveSceneScriptStore(answered);
    } catch {
      ok = false;
    }
  }
  for (const { id, at } of changes.remove) {
    try {
      const params = new URLSearchParams({ id, at: String(at) });
      const response = await fetch(`/api/scene-scripts?${params.toString()}`, { method: 'DELETE' });
      if (!response.ok) ok = false;
    } catch {
      ok = false;
    }
  }
  return ok;
}

/** A Script-section patch saved here, and its scripts sent to the server. */
export function applySceneScriptsPatch(patch: ScriptsCache): void {
  const before = loadSceneScriptStore();
  const after = withScriptsPatch(before, patch);
  const changes = sceneScriptChanges(before, after);
  if (!changes.put.length && !changes.remove.length) return;
  saveSceneScriptStore(after);
  void send(changes);
}

/**
 * Scripts still in the Scene tool's settings (saved before they had their own store, or by an
 * older version on another device): merged in here and sent. True when there were any, so the
 * caller clears them from the settings.
 */
export function adoptLegacySceneScripts(legacy: ScriptsCache | undefined): boolean {
  const scripts = legacy?.scripts ?? [];
  const removed = legacy?.removedScriptAt ?? {};
  if (!scripts.length && !Object.keys(removed).length) return false;
  const before = loadSceneScriptStore();
  const after = mergeSceneScriptStores(
    before,
    normalizeSceneScriptStore({ scripts, removedAt: removed })
  );
  if (changed(before, after)) {
    saveSceneScriptStore(after);
    void send(sceneScriptChanges(before, after));
  }
  return true;
}

/** An archived script as the archive list shows it (sqlite/scene-scripts.ts). */
export type ArchivedScript = {
  id: string;
  castId: string;
  name: string;
  archivedAt: number;
  updatedAt: number;
  scenes: number;
  shots: number;
};

/**
 * Archive a script in the app (Script brief item 7): its archived copy saved on the server, then
 * taken off this browser's list — no deletion, so nothing is lost and Restore brings it back.
 * False when the server could not keep it (server storage off, or out of reach): then nothing
 * changes here.
 */
export async function archiveSceneScript(script: SavedScript, now = Date.now()): Promise<boolean> {
  const archived = { ...script, archivedAt: now, updatedAt: Math.max(now, script.updatedAt + 1) };
  try {
    const response = await fetch('/api/scene-scripts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script: archived }),
    });
    if (!response.ok) return false;
    const answer = (await response.json()) as { script?: { archivedAt?: unknown } };
    if (!answer.script?.archivedAt) return false;
  } catch {
    return false;
  }
  const store = loadSceneScriptStore();
  saveSceneScriptStore({
    ...store,
    scripts: store.scripts.filter(entry => entry.id !== script.id),
  });
  return true;
}

/** The archived scripts the server keeps (all Casts), newest archived first; null: out of reach. */
export async function listArchivedSceneScripts(): Promise<ArchivedScript[] | null> {
  try {
    const response = await fetch('/api/scene-scripts?archived=1');
    if (!response.ok) return null;
    const body = (await response.json()) as { archived?: ArchivedScript[] };
    return Array.isArray(body.archived) ? body.archived : [];
  } catch {
    return null;
  }
}

/** An archived script, whole, back on the list as it was (a fresh change, so it syncs back). */
export async function restoreArchivedSceneScript(
  id: string,
  now = Date.now()
): Promise<SavedScript | null> {
  try {
    const response = await fetch(`/api/scene-scripts?id=${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    const body = (await response.json()) as { script?: unknown };
    const script = normalizeSavedScript(body.script);
    if (!script) return null;
    const { archivedAt: _was, ...rest } = script;
    return { ...rest, updatedAt: Math.max(now, script.updatedAt + 1) };
  } catch {
    return null;
  }
}

let synced: Promise<boolean> | null = null;

/**
 * Once per page load: the server's scripts merged in, and what it lacks (or holds older) sent.
 * True once they are read, or with server storage off (nothing to read). False when the server is
 * out of reach: the browser's copy stands, and the next call asks again.
 */
export function syncSceneScriptsWithServer(): Promise<boolean> {
  synced ??= (async () => {
    let server: SceneScriptStore;
    try {
      const response = await fetch('/api/scene-scripts');
      if (response.status === 503) return await serverStorageOff();
      if (!response.ok) return false;
      server = normalizeSceneScriptStore(await response.json());
    } catch {
      return false;
    }
    const local = loadSceneScriptStore();
    const merged = mergeSceneScriptStores(local, server);
    if (changed(local, merged)) saveSceneScriptStore(merged);
    // Read now; what the server lacks follows by itself.
    void send(sceneScriptChanges(server, merged));
    return true;
  })()
    .catch(() => false)
    .then(ok => {
      if (!ok) synced = null;
      return ok;
    });
  return synced;
}

/** Test hook: as a page just opened. */
export function resetSceneScriptSyncForTests(): void {
  synced = null;
}

/** The server says it keeps nothing (a 503 may also be a server that is starting). */
async function serverStorageOff(): Promise<boolean> {
  const health = (await fetch('/api/health').then(response => response.json())) as {
    storage?: { enabled?: boolean };
  };
  return health.storage?.enabled === false;
}

/**
 * The settings with the screenplays back in the Scene tool, where they were before they had their
 * own store: a backup made here restores on any version, and on this one the Scene page moves
 * them back into the store (useSceneScripts).
 */
export function settingsWithSceneScripts(settings: SettingsCache): SettingsCache {
  const { scripts, removedAt } = loadSceneScriptStore();
  if (!scripts.length && !Object.keys(removedAt).length) return settings;
  const tools = settings.tools ?? {};
  const scene = (tools.scene ?? {}) as Record<string, unknown>;
  return {
    ...settings,
    tools: { ...tools, scene: { ...scene, scripts, removedScriptAt: removedAt } },
  };
}

/** "Clear all local data": the scripts go with the rest of this browser's copy. */
export function clearLocalSceneScripts(): void {
  saveSceneScriptStore(EMPTY_SCENE_SCRIPT_STORE);
}
