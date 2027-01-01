/**
 * The browser side of the script store (scene-script-store.ts): kept under its own key, and
 * synced with `/api/scene-scripts` one script at a time — a change sends only the scripts it
 * touched; a page's first read pulls the server's, merges them in and sends back what the server
 * lacks (so a change made offline, or with the server down, goes once it is back).
 */
import {
  flushBrowserStorageNow,
  readBrowserValue,
  whenBrowserStorageReady,
  writeBrowserValue,
} from '../storage/browser-storage';
import { broadcastScripts, registerScriptsTaker, TAB_WAIT_MS } from '../storage/tab-sync';
import type { DayToolCache } from '../play/settings';
import { loadSettingsCache, type SettingsCache } from '../settings/cache';
import { readSettingsAgain } from '../settings/read-again';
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

function saveSceneScriptStore(store: SceneScriptStore, archived?: SavedScript): void {
  const { put, remove } = sceneScriptChanges(loadSceneScriptStore(), store);
  keepSceneScriptStore(store);
  if (archived) put.push(archived);
  if (!put.length && !remove.length) return;
  // Once saved, as the settings do (settings/cache.ts): a Short's Shots are in those.
  broadcastScripts(flushBrowserStorageNow(), {
    scripts: put,
    removedAt: Object.fromEntries(remove.map(e => [e.id, e.at])),
  });
}

/**
 * What another tab of this browser changed in its scripts, taken in here: the newer copy of each,
 * never its whole list, so a change made here that the other tab doesn't have stays. Without
 * this, a tab saved its next change onto the script as it was when the tab was opened. The other
 * tab has sent it to the server.
 */
export async function takeScriptsFromOtherTab(changes: unknown): Promise<void> {
  // Before the stored scripts are read there is only an empty list to merge into.
  await whenBrowserStorageReady();
  const current = loadSceneScriptStore();
  const merged = mergeSceneScriptStores(current, normalizeSceneScriptStore(changes));
  // One archived there leaves the list here too, which sceneScriptChanges doesn't count.
  if (changed(current, merged) || merged.scripts.length < current.scripts.length)
    keepSceneScriptStore(merged);
}
registerScriptsTaker(takeScriptsFromOtherTab);

function keepSceneScriptStore(store: SceneScriptStore): void {
  const raw = { version: 1, ...store };
  writeBrowserValue(SCENE_SCRIPTS_KEY, raw);
  last = { raw, store };
  window.dispatchEvent(new Event(SCENE_SCRIPTS_CHANGED_EVENT));
}

const changed = (before: SceneScriptStore, after: SceneScriptStore) => {
  const changes = sceneScriptChanges(before, after);
  return changes.put.length > 0 || changes.remove.length > 0;
};

/**
 * Scripts whose save or deletion did not reach the server, until one does: what was sent last (a
 * later send that worked takes it off the list, an earlier one does not), and whether the server
 * refused it. In memory only: the next page load compares every script with the server's anyway.
 */
const unsent = new Map<string, { sent: number; refused: boolean }>();
/** The last send of each script that worked, and how many are on their way or next in line. */
const delivered = new Map<string, number>();
const onTheWay = new Map<string, number>();
let sends = 0;

/** The pauses before a failed script is sent again by itself. After the last: see retryUnsent. */
const RETRY_PAUSES_MS = [5_000, 15_000, 45_000, 120_000, 300_000];
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
let listening = false;

/**
 * A 4xx is the server's answer, and asking again brings the same one. Not so when it was busy
 * (408, 429) or the sign-in had run out (401): then it goes once signed in again.
 */
const isRefusal = (status: number) =>
  status >= 400 && status < 500 && ![401, 408, 429].includes(status);

/** A send of this script lined up: its number, in the order the copies were made. */
function lineUp(id: string): number {
  onTheWay.set(id, (onTheWay.get(id) ?? 0) + 1);
  return ++sends;
}

export type SceneScriptServerStatus = {
  count: number;
  refused: number;
  unreachable: number;
  removed: number;
  names: string[];
  ids: string[];
  refusedIds: string[];
};

let statusSnapshot: SceneScriptServerStatus = {
  count: 0,
  refused: 0,
  unreachable: 0,
  removed: 0,
  names: [],
  ids: [],
  refusedIds: [],
};
const statusListeners = new Set<() => void>();

function emitScriptServerStatus(): void {
  const store = loadSceneScriptStore();
  const byId = new Map(store.scripts.map(script => [script.id, script]));
  let refused = 0;
  let unreachable = 0;
  let removed = 0;
  const names: string[] = [];
  const ids: string[] = [];
  const refusedIds: string[] = [];
  for (const [id, entry] of unsent.entries()) {
    const script = byId.get(id);
    if (!script || store.removedAt[id]) {
      removed += 1;
      continue;
    }
    if (entry.refused) {
      refused += 1;
      refusedIds.push(id);
    } else unreachable += 1;
    ids.push(id);
    names.push(script.name?.trim() || 'Untitled script');
  }
  const count = refused + unreachable;
  if (
    count === statusSnapshot.count &&
    refused === statusSnapshot.refused &&
    unreachable === statusSnapshot.unreachable &&
    removed === statusSnapshot.removed &&
    ids.join(',') === statusSnapshot.ids.join(',') &&
    refusedIds.join(',') === statusSnapshot.refusedIds.join(',')
  ) {
    return;
  }
  statusSnapshot = { count, refused, unreachable, removed, names, ids, refusedIds };
  for (const listener of statusListeners) listener();
}

export function getSceneScriptServerStatus(): SceneScriptServerStatus {
  return statusSnapshot;
}

export function subscribeSceneScriptServerStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** Plain-language message when one or more scripts are only in this browser (#926). */
export function sceneScriptNotOnServerMessage(
  status: Pick<SceneScriptServerStatus, 'count' | 'refused' | 'unreachable'> & {
    removed?: number;
    names?: string[];
    ids?: string[];
    refusedIds?: string[];
  },
  options?: { showNames?: boolean; scriptId?: string }
): string | null {
  if (options?.scriptId !== undefined) {
    if (!options.scriptId || !status.ids?.includes(options.scriptId)) return null;
    const isRefused = status.refusedIds?.includes(options.scriptId) ?? status.refused > 0;
    return isRefused
      ? 'The server refused to save this script, so it is only in this browser. Trying again won’t fix it by itself.'
      : 'This script is saved in this browser, but not on the server yet.';
  }
  const parts: string[] = [];
  const named =
    options?.showNames && status.names?.length
      ? `: ${status.names.slice(0, 5).join(', ')}${status.names.length > 5 ? ` and ${status.names.length - 5} more` : ''}`
      : '';
  if (status.refused > 0) {
    parts.push(
      status.refused === 1
        ? `The server refused to save this script${named}, so it is only in this browser. Trying again won’t fix it by itself.`
        : `The server refused to save ${status.refused} scripts${named}, so they are only in this browser. Trying again won’t fix it by itself.`
    );
  } else if (status.unreachable > 0) {
    parts.push(
      status.unreachable === 1
        ? `This script${named} is saved in this browser, but not on the server yet.`
        : `${status.unreachable} scripts${named} are saved in this browser, but not on the server yet.`
    );
  }
  if ((status.removed ?? 0) > 0) {
    const r = status.removed!;
    parts.push(
      r === 1
        ? '1 script removal hasn’t reached the server yet.'
        : `${r} script removals haven’t reached the server yet.`
    );
  }
  return parts.length ? parts.join(' ') : null;
}

/** One request for one script; what came of it noted. */
async function sendOne(id: string, sent: number, request: () => Promise<Response>): Promise<void> {
  let refused = false;
  let ok = false;
  try {
    const response = await request();
    ok = response.ok;
    refused = isRefusal(response.status);
  } catch {
    // Out of reach: noted below.
  }
  const left = (onTheWay.get(id) ?? 1) - 1;
  if (left > 0) onTheWay.set(id, left);
  else onTheWay.delete(id);
  if (ok) {
    delivered.set(id, Math.max(delivered.get(id) ?? 0, sent));
    if ((unsent.get(id)?.sent ?? Infinity) < sent) unsent.delete(id);
  } else if (sent > (delivered.get(id) ?? 0) && sent > (unsent.get(id)?.sent ?? 0)) {
    unsent.set(id, { sent, refused });
  }
  emitScriptServerStatus();
}

const sendScript = (script: SavedScript, sent = lineUp(script.id)) =>
  sendOne(script.id, sent, async () => {
    const response = await fetch('/api/scene-scripts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script }),
    });
    if (response.ok) {
      // The server kept a newer copy, or deleted it since: that wins here too.
      const current = loadSceneScriptStore();
      const answered = withServerAnswer(current, script.id, await response.json());
      if (changed(current, answered)) saveSceneScriptStore(answered);
    }
    return response;
  });

const sendRemoval = (id: string, at: number, sent = lineUp(id)) =>
  sendOne(id, sent, () => {
    const params = new URLSearchParams({ id, at: String(at) });
    return fetch(`/api/scene-scripts?${params.toString()}`, { method: 'DELETE' });
  });

async function send(changes: ReturnType<typeof sceneScriptChanges>): Promise<void> {
  // All lined up first, so that a retry meanwhile leaves them alone.
  const put = changes.put.map(script => ({ script, sent: lineUp(script.id) }));
  const remove = changes.remove.map(entry => ({ ...entry, sent: lineUp(entry.id) }));
  for (const { script, sent } of put) await sendScript(script, sent);
  for (const { id, at, sent } of remove) await sendRemoval(id, at, sent);
  scheduleRetry();
}

/**
 * The scripts that did not reach the server, sent as they are now: one changed since goes with
 * its change, one deleted since as deleted, one no longer here (archived, or this browser's copy
 * cleared) not at all. One on its way already is left alone. `refusedToo`: also those the server
 * refused, which are only tried again with a save.
 */
async function retryUnsent(refusedToo = false): Promise<void> {
  for (const [id, { refused }] of [...unsent]) {
    if (!unsent.has(id) || onTheWay.has(id) || (refused && !refusedToo)) continue;
    const { scripts, removedAt } = loadSceneScriptStore();
    const script = scripts.find(entry => entry.id === id);
    if (script) await sendScript(script);
    else if (removedAt[id] !== undefined) await sendRemoval(id, removedAt[id]);
    else {
      unsent.delete(id);
      emitScriptServerStatus();
    }
  }
  scheduleRetry();
}

/** The next try by itself, while something waits for one and there are pauses left. */
function scheduleRetry(): void {
  if (!unsent.size) {
    retries = 0;
    return;
  }
  if (!listening) {
    listening = true;
    // Back at the window, or back online: whatever is still waiting, also after the last pause.
    window.addEventListener('focus', () => void retryUnsent());
    window.addEventListener('online', () => void retryUnsent());
  }
  if (retryTimer || ![...unsent.values()].some(entry => !entry.refused)) return;
  const pause = RETRY_PAUSES_MS[retries];
  if (pause === undefined) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retries += 1;
    void retryUnsent();
  }, pause);
}

/**
 * A Script-section patch saved here, and its scripts sent to the server — with those that did not
 * reach it before, also when the patch itself changes nothing.
 */
export function applySceneScriptsPatch(patch: ScriptsCache): void {
  const before = loadSceneScriptStore();
  const after = withScriptsPatch(before, patch);
  const changes = sceneScriptChanges(before, after);
  if (changes.put.length || changes.remove.length) {
    saveSceneScriptStore(after);
    void send(changes);
  }
  void sendWhatServerLacks();
  if (!unsent.size) return;
  // A save starts the pauses over.
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retries = 0;
  void retryUnsent(true);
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
  saveSceneScriptStore(
    { ...store, scripts: store.scripts.filter(entry => entry.id !== script.id) },
    archived
  );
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

/**
 * One script the server keeps, brought here when this browser lacks it. False: the server has it
 * no more, or archived (storage off: this browser's copy is the only one). Null: no answer in 10 s.
 * Deleted in this browser: gone, without asking.
 */
export async function bringSceneScript(id: string): Promise<boolean | null> {
  if (loadSceneScriptStore().removedAt[id] !== undefined) return false;
  try {
    const signal = AbortSignal.timeout(10_000);
    const response = await fetch(`/api/scene-scripts?id=${encodeURIComponent(id)}`, { signal });
    const body = (await response.json()) as { script?: unknown; error?: string };
    if (!response.ok) {
      const off = body.error?.startsWith('Server storage disabled');
      return response.status === 404 || off ? false : null;
    }
    const script = normalizeSavedScript(body.script);
    if (!script) return null;
    if (script.archivedAt) return false;
    const mine = loadSceneScriptStore();
    saveSceneScriptStore(mergeSceneScriptStores(mine, { scripts: [script], removedAt: {} }));
    return loadSceneScriptStore().scripts.some(entry => entry.id === id);
  } catch {
    return null;
  }
}

/** How long the server has to answer before a Short is written. */
const SCRIPT_ANSWER_MS = 10_000;

/**
 * `ready`: this browser has the newest copy now, or none: gone or archived there (or the server
 * keeps none). `not read`: no answer to go by. `tab not read`: what another tab of this browser
 * saved isn't. `changed in both`: a newer one there, and a change here that never got there.
 * `older than its cards`: all was read, and the cards went into a newer one than there is.
 */
export type ServerScriptAnswer =
  'ready' | 'not read' | 'tab not read' | 'changed in both' | 'older than its cards';

/** The time of the script that a Short's cards, as stored, last went into. */
export function shortWrittenAt(id: string): number {
  const day = loadSettingsCache().tools?.day as unknown as DayToolCache | undefined;
  const boards = [day, ...Object.values(day?.parkedDays ?? {})];
  const links = boards.flatMap(board => (board?.shortLink?.scriptId === id ? board.shortLink : []));
  return Math.max(0, ...links.map(link => link.syncedAt ?? 0));
}

/**
 * The server's copy of one script asked for, and merged in when it is newer than this one's.
 * `waitedFor`: cards that went into a script of this time have waited long enough for it.
 */
export async function askServerForScript(id: string, waitedFor = 0): Promise<ServerScriptAnswer> {
  const find = (store: SceneScriptStore) => store.scripts.find(script => script.id === id);
  // Deleted in this browser: nothing to ask.
  if (loadSceneScriptStore().removedAt[id] !== undefined) return 'ready';
  const before = find(loadSceneScriptStore());
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), SCRIPT_ANSWER_MS);
  const get = (url: string) => fetch(url, { cache: 'no-store', signal: stop.signal });
  try {
    const response = await get(`/api/scene-scripts?id=${encodeURIComponent(id)}`);
    let answer: { script?: unknown; removedAt?: unknown } = {};
    let off = false;
    if (response.status === 503) {
      // Server storage is off, or the server is only starting: its words say which. (Its health
      // asks other programs first, and can take longer than there is.)
      const { error } = (await response.json()) as { error?: string };
      off = Boolean(error?.startsWith('Server storage disabled'));
      if (!off) return 'not read';
    } else if (response.status === 404) {
      // Deleted there, or never sent: the whole list knows.
      const all = await get('/api/scene-scripts');
      const list = (all.ok ? await all.json() : null) as SceneScriptStore | null;
      if (!Array.isArray(list?.scripts) || find(list)) return 'not read';
      answer = { removedAt: list.removedAt?.[id] };
    } else {
      if (response.ok) answer = (await response.json()) as typeof answer;
      if (normalizeSavedScript(answer.script)?.id !== id) return 'not read';
    }
    // Another tab may have written that copy: its Shots are stored, its message isn't here yet.
    // With the script alone, a scene made there for a card was made once more.
    const tooLong = new Promise<'unread'>(done =>
      window.setTimeout(() => done('unread'), TAB_WAIT_MS)
    );
    const read = await Promise.race([readSettingsAgain(), tooLong]);
    // (`not saved`: with its settings refused here, the script and the server are the only places
    // left for these words. They aren't held back.)
    if (read === 'unread') return 'tab not read';
    const store = loadSceneScriptStore();
    // Changed here while it was asked: asked again.
    if (find(store)?.updatedAt !== before?.updatedAt) return 'not read';
    const merged = withServerAnswer(store, id, answer);
    const newest = find(merged);
    const failed = unsent.get(id);
    const notSent = !off && Boolean(failed || onTheWay.has(id));
    const writtenAt = shortWrittenAt(id);
    if (newest && writtenAt > newest.updatedAt) {
      // A change here not stored, or not sent yet: that comes first. (One the server refused is
      // never sent by itself, so it isn't waited for.)
      const sends = !off && (onTheWay.has(id) || (failed && !failed.refused));
      if (read === 'kept here' || sends) return 'tab not read';
      // Another tab's script may still be on its way here. It isn't waited for without end.
      if (writtenAt > waitedFor) return 'older than its cards';
    }
    // (Archived there, it is gone from the list; `changed` doesn't tell that.)
    if (newest?.updatedAt === before?.updatedAt) return 'ready';
    // Newer, and a change here not stored yet kept the Shots from being read.
    if (read === 'kept here') return 'tab not read';
    if (notSent) return 'changed in both';
    saveSceneScriptStore(merged);
    return 'ready';
  } catch {
    return 'not read';
  } finally {
    window.clearTimeout(timer);
  }
}

/** The scripts here were compared with the server's in this page load, or are being so now. */
let compared = false;
let comparing = false;

/** The server's scripts, or null when it is off or out of reach. */
async function serverStore(): Promise<SceneScriptStore | null> {
  comparing = true;
  try {
    const response = await fetch('/api/scene-scripts');
    if (!response.ok) return null;
    const store = normalizeSceneScriptStore(await response.json());
    compared = true;
    return store;
  } catch {
    return null;
  } finally {
    comparing = false;
  }
}

/** Whether sign-in is off, as the server says; null when it gives no clear answer. */
async function signInIsOff(): Promise<boolean | null> {
  try {
    const response = await fetch('/api/auth/session', { cache: 'no-store' });
    if (!response.ok) return null;
    const { authEnabled } = (await response.json()) as { authEnabled?: unknown };
    return typeof authEnabled === 'boolean' ? !authEnabled : null;
  } catch {
    return null;
  }
}

/** Without the scripts on their way, or delivered since `since`. */
function notSentSince(
  changes: ReturnType<typeof sceneScriptChanges>,
  since: number
): ReturnType<typeof sceneScriptChanges> {
  const left = ({ id }: { id: string }) => !onTheWay.has(id) && (delivered.get(id) ?? 0) <= since;
  return { put: changes.put.filter(left), remove: changes.remove.filter(left) };
}

/**
 * With the first save of a page load: what did not reach the server before the page was closed is
 * sent, also from a page that does not sync when it opens (Short). Scripts the server has a newer
 * copy of wait for syncSceneScriptsWithServer, and those in `unsent` for their retry. Only with
 * sign-in off; otherwise Script, Shot and Cut send it when they open. Without an answer now, the
 * next save asks again.
 */
async function sendWhatServerLacks(): Promise<void> {
  if (compared || comparing) return;
  comparing = true;
  const off = await signInIsOff();
  if (!off) {
    // Sign-in on: nothing more to ask in this page load.
    compared = off === false;
    comparing = false;
    return;
  }
  const since = sends;
  const server = await serverStore();
  if (!server) return;
  const merged = mergeSceneScriptStores(loadSceneScriptStore(), server);
  const held = new Map(server.scripts.map(script => [script.id, script.updatedAt]));
  const changes = notSentSince(sceneScriptChanges(server, merged), since);
  await send({
    put: changes.put.filter(
      script => !unsent.has(script.id) && (held.get(script.id) ?? 0) < script.updatedAt
    ),
    remove: changes.remove.filter(({ id }) => !unsent.has(id)),
  });
}

let synced: Promise<void> | null = null;

/**
 * Once per page load: the server's scripts merged in, and what it lacks (or holds older) sent.
 * Server storage off or out of reach: the browser's copy stands, and is sent next time.
 */
export function syncSceneScriptsWithServer(): Promise<void> {
  synced ??= (async () => {
    const since = sends;
    const server = await serverStore();
    if (!server) return;
    const local = loadSceneScriptStore();
    const merged = mergeSceneScriptStores(local, server);
    if (changed(local, merged)) saveSceneScriptStore(merged);
    await send(notSentSince(sceneScriptChanges(server, merged), since));
  })();
  return synced;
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
