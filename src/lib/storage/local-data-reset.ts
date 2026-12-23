import {
  clearLocalPromptHistory,
  LOCATION_BLOCKLIST_KEY,
  PROMPT_HISTORY_KEY,
  saveLocationBlocklist,
} from '@/lib/prompt/history';
import { SCENE_PRESETS_KEY } from '../scene/presets';
import { DEFAULT_SHARED_SETTINGS, SETTINGS_CACHE_KEY, saveSettingsCache } from '../settings/cache';
import { COMFYUI_SETTINGS_KEY, resetComfyUiSettings } from '../comfyui/settings';
import { clearLocalComfyGallery, COMFYUI_GALLERY_KEY } from '../gallery/comfyui-gallery';
import { COMFY_WORKFLOW_FILES_KEY, saveComfyWorkflowFiles } from '../comfyui/workflow-files';
import { AVOIDED_TOKENS_KEY } from '../prompt/avoided-tokens';
import { WEBHOOK_LOG_KEY } from '../server/webhook-log';
import { COMFY_WORKFLOW_PRESETS_KEY } from '../comfyui/workflow-presets';
import { USER_TEMPLATES_KEY } from '../user/templates';
import { markSettingsNotSyncedWithServer } from '../settings/push-flush';
import { withDeliberateSaves, withSuppressedDurableSyncPush } from './browser-storage';
import { markLocalResetPullFirst } from './reset-pull-first';

/**
 * Settings → Data → "Reset local data": clears this browser only. Nothing reaches the server: no
 * Gallery deletion records (they deleted the server's entries and media), and no push of the
 * cleared copies (they replaced the server's settings, Film progress and ComfyUI settings). The
 * page stops pushing until it has pulled again, and the next start takes the server's copy first.
 */
export function clearAllLocalPromptData(): void {
  if (typeof window === 'undefined') {
    return;
  }

  // First, so that no push started from here on (a write below, the page-exit flush) sends the
  // cleared copies: every push waits for a pull from the server.
  markSettingsNotSyncedWithServer();
  // And the next start takes the server's copy before it pushes anything (reset-pull-first.ts).
  markLocalResetPullFirst({ reset: true });
  const clear = () => {
    saveLocationBlocklist([]);
    saveSettingsCache({ shared: DEFAULT_SHARED_SETTINGS, tools: {} });
    resetComfyUiSettings();
    clearLocalPromptHistory();
    void clearLocalComfyGallery();
    // Clearing this device is not deleting everywhere: no deletion records.
    saveComfyWorkflowFiles([], { fromSync: true });
    for (const reset of localDataResets.values()) reset.clear();
  };
  withSuppressedDurableSyncPush(() => withDeliberateSaves(clear));
  // A push already waiting would send what this browser now holds.
  // (Not waiting for it changes nothing: until the next pull, a push sends nothing.)
  void import('./auto-storage-sync')
    .then(({ cancelScheduledAutoPush }) => cancelScheduledAutoPush())
    .catch(() => {});
}

/**
 * A feature's own local data, cleared by "Clear all local data" and listed with the keys
 * (Play: campaign, metrics, Look pack — play-features.ts). docs/architecture-boundaries.md.
 */
export type LocalDataReset = { keys: readonly string[]; clear: () => void };

const localDataResets = new Map<string, LocalDataReset>();

export function registerLocalDataReset(id: string, reset: LocalDataReset): void {
  localDataResets.set(id, reset);
}

/** Every key the reset copy lists: the shared ones and the features' own. */
export function localDataKeys(): string[] {
  return [...LOCAL_DATA_KEYS, ...[...localDataResets.values()].flatMap(reset => [...reset.keys])];
}

/** Legacy localStorage keys still referenced for diagnostics and reset UI copy. */
export const LOCAL_DATA_KEYS = [
  PROMPT_HISTORY_KEY,
  SETTINGS_CACHE_KEY,
  SCENE_PRESETS_KEY,
  USER_TEMPLATES_KEY,
  LOCATION_BLOCKLIST_KEY,
  COMFYUI_SETTINGS_KEY,
  COMFYUI_GALLERY_KEY,
  COMFY_WORKFLOW_FILES_KEY,
  COMFY_WORKFLOW_PRESETS_KEY,
  AVOIDED_TOKENS_KEY,
  WEBHOOK_LOG_KEY,
] as const;
