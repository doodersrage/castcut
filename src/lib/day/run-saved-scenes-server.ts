/**
 * The Scenes as last saved, for a server run to re-read before it renders or animates a shot (3b,
 * run-loop-server.ts `savedScenes`): the run's scope's settings cache (`kv` row `settings-cache`,
 * `tools.scene` — the same scope the run's own rows use: `user:<id>`, or `global` with sign-in
 * off), as the page last wrote it back (5–20 s after each change). Only a copy written after the
 * run's bundle (Start, or Resume sending it again) is read: one written before is older than the
 * run's own copy. Parsed once per write (the row's `updated_at`).
 */
import { readKv, readKvUpdatedAt } from '@/lib/sqlite/kv';
import { readRunBundleCapturedAt } from '@/lib/sqlite/scene-run-bundles';
import { normalizeSavedScenes, type SavedScenesNow } from './scenes';

/** The rows it reads: tests give their own. */
export type SavedScenesSource = {
  /** The settings cache row's `updated_at`, or null when there is none. */
  stamp: () => number | null;
  /** When the run's bundle was written, or null. */
  since: () => number | null;
  /** The settings cache, parsed. */
  read: () => unknown;
};

function sqliteSource(scope: string, runId: string): SavedScenesSource {
  return {
    stamp: () => readKvUpdatedAt(scope, 'settings-cache'),
    since: () => readRunBundleCapturedAt(scope, runId),
    read: () => readKv(scope, 'settings-cache'),
  };
}

/** `tools.scene` of a stored settings cache: its Scenes, tombstones and screen sides. */
export function savedScenesOf(settings: unknown, stamp: number): SavedScenesNow | null {
  const tools = (settings as { tools?: { scene?: unknown } } | null)?.tools;
  const scene = tools?.scene as
    { scenes?: unknown; removedSceneAt?: unknown; scriptSides?: unknown } | undefined;
  if (!scene || typeof scene !== 'object' || !Array.isArray(scene.scenes)) return null;
  const removed =
    scene.removedSceneAt && typeof scene.removedSceneAt === 'object'
      ? Object.fromEntries(
          Object.entries(scene.removedSceneAt as Record<string, unknown>).filter(
            (entry): entry is [string, number] =>
              typeof entry[1] === 'number' && Number.isFinite(entry[1])
          )
        )
      : {};
  return {
    stamp,
    scenes: normalizeSavedScenes(scene.scenes),
    removedSceneAt: removed,
    ...(scene.scriptSides && typeof scene.scriptSides === 'object'
      ? { scriptSides: scene.scriptSides as SavedScenesNow['scriptSides'] }
      : {}),
  };
}

/**
 * A reader of the saved Scenes for one run: null when there is no settings cache, it holds no
 * Scenes, or it was written before the run's bundle (the run keeps its own copy then). The same
 * object while the row is unchanged.
 */
export function savedScenesReader(
  scope: string,
  runId: string,
  source: SavedScenesSource = sqliteSource(scope, runId)
): () => SavedScenesNow | null {
  let cached: { stamp: number; value: SavedScenesNow | null } | null = null;
  return () => {
    const stamp = source.stamp();
    if (stamp === null) return null;
    const since = source.since();
    if (since !== null && stamp < since) return null;
    if (cached?.stamp !== stamp) cached = { stamp, value: savedScenesOf(source.read(), stamp) };
    return cached.value;
  };
}
