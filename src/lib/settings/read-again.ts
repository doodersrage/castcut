/**
 * The settings as another tab of this browser saved them, read again. Nobody here is told by the
 * reading itself: a Short's Shots are in them, and its script may still have to be taken in.
 */
import { reloadBrowserStorageKeys, type SettingsRead } from '../storage/browser-storage';
import {
  invalidateSettingsCache,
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

export async function readSettingsAgain(): Promise<SettingsRead> {
  const read = await reloadBrowserStorageKeys(KEYS);
  invalidateSettingsCache();
  return read;
}
