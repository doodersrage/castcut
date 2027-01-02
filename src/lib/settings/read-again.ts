/**
 * The settings as another tab of this browser saved them, read again. Nobody here is told by the
 * reading itself: a Short's Shots are in them, and its script may still have to be taken in.
 */
import {
  readBrowserValue,
  reloadBrowserStorageKeys,
  type SettingsRead,
} from '../storage/browser-storage';
import {
  invalidateSettingsCache,
  notifySettingsCacheUpdated,
  SESSION_LORA_PREFS_KEY,
  SETTINGS_CACHE_KEY,
  SETTINGS_MAPS_SIDECAR_KEY,
  SETTINGS_PLUGINS_SIDECAR_KEY,
  SETTINGS_TOOLS_SIDECAR_KEY,
  SYSTEM_WORKFLOWS_PREF_KEY,
} from './cache';

const KEYS = [
  SETTINGS_CACHE_KEY,
  SETTINGS_TOOLS_SIDECAR_KEY,
  SETTINGS_PLUGINS_SIDECAR_KEY,
  SETTINGS_MAPS_SIDECAR_KEY,
  SYSTEM_WORKFLOWS_PREF_KEY,
  SESSION_LORA_PREFS_KEY,
];

/** Something new was read, and the page doesn't know. */
let untold = false;

const savedAt = () =>
  KEYS.map(key => (readBrowserValue(key) as { updatedAt?: number } | null)?.updatedAt).join();

export async function readSettingsAgain(): Promise<SettingsRead> {
  const before = savedAt();
  const read = await reloadBrowserStorageKeys(KEYS);
  invalidateSettingsCache();
  untold ||= savedAt() !== before;
  return read;
}

/** The page is told of what was read, once; `already`: a save made since has told it. */
export function tellSettingsRead(already = false): void {
  if (untold && !already) notifySettingsCacheUpdated();
  untold = false;
}
