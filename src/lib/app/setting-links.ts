/**
 * Links for the places a note names (ui-labels.ts): "Quality → Advanced → Checks" opens the
 * Advanced drawer on the Short or Shot page at its Checks row; "Settings → ComfyUI → Models →
 * Get models" opens Settings on the Models section's download view; "Settings → ComfyUI → Castcut
 * nodes" and "Settings → Advanced → Server storage" open Settings there. NoteText renders the paths in a note as these links; the
 * pages read the params below.
 */
import { settingsComfyUiSectionHref } from '@/lib/settings/comfyui-nav';
import { settingsTabHref } from '@/lib/settings/nav';
import {
  bestEngineSwitchPath,
  castcutNodesPath,
  getModelsPath,
  serverStoragePath,
} from './ui-labels';

/** `?advanced=checks` on /day, /scene and their phone pages: the Advanced drawer opens at Checks. */
export const ADVANCED_PARAM = 'advanced';
export const ADVANCED_CHECKS = 'checks';
/** `?models=get` with Settings' Models section: the Models section opens on Get models. */
export const MODELS_VIEW_PARAM = 'models';
export const MODELS_VIEW_GET = 'get';
/** The Advanced drawer's Checks row (DayAdvancedDrawer), scrolled to and highlighted. */
export const ADVANCED_CHECKS_TARGET = 'day-options';
/** Sent on the window when a note's Checks link is clicked on the page that has the drawer. */
export const ADVANCED_CHECKS_EVENT = 'castcut:advanced-checks';

/** The pages with the Advanced drawer (Short, Shot, and their phone pages). */
const DRAWER_PAGES = ['/day', '/scene', '/m/day', '/m/scene'] as const;

/** Whether this page has the Advanced drawer. */
export function hasAdvancedDrawer(pathname: string | null | undefined): boolean {
  return (DRAWER_PAGES as readonly string[]).includes(pathname ?? '');
}

/**
 * Where the Checks link goes: this page when it has the drawer (its other params kept), else
 * the Short page.
 */
export function advancedChecksHref(pathname?: string | null, search = ''): string {
  const here = hasAdvancedDrawer(pathname);
  const params = new URLSearchParams(here ? search : '');
  params.set(ADVANCED_PARAM, ADVANCED_CHECKS);
  return `${here ? pathname : '/day'}?${params.toString()}`;
}

/** Settings → ComfyUI → Models, opened on Get models. */
export function getModelsHref(): string {
  return `${settingsComfyUiSectionHref('model-assets')}&${MODELS_VIEW_PARAM}=${MODELS_VIEW_GET}`;
}

/** Settings → ComfyUI → Castcut nodes. */
export function castcutNodesHref(): string {
  return settingsComfyUiSectionHref('castcut-nodes');
}

/** The id of Settings → Advanced → Server storage (SettingsAdvancedPanel). */
export const SERVER_STORAGE_SECTION_ID = 'settings-server-storage';

/** Settings → Advanced → Server storage. With `focus=`, so it also works from another Settings tab. */
export function serverStorageHref(): string {
  return `${settingsTabHref('advanced')}&focus=${SERVER_STORAGE_SECTION_ID}`;
}

export function wantsAdvancedChecks(search: string): boolean {
  return new URLSearchParams(search).get(ADVANCED_PARAM)?.trim() === ADVANCED_CHECKS;
}

export function wantsGetModels(search: string): boolean {
  return new URLSearchParams(search).get(MODELS_VIEW_PARAM)?.trim() === MODELS_VIEW_GET;
}

/** The URL without `advanced=` (read once; a reload doesn't reopen the drawer). */
export function withoutAdvancedParam(pathname: string, search: string, hash = ''): string {
  const params = new URLSearchParams(search);
  params.delete(ADVANCED_PARAM);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ''}${hash}`;
}

export type NoteLinkKind = 'advanced-checks' | 'get-models' | 'castcut-nodes' | 'server-storage';
export type NotePart = { text: string; link?: NoteLinkKind };

/**
 * A note cut into text and the setting paths it names, found by the menus' own labels: a note
 * naming "Quality → Advanced → Checks", "Settings → ComfyUI → Models → Get models", "Settings →
 * ComfyUI → Castcut nodes" or "Settings → Advanced → Server storage" gets those words as links; any other note is one plain part.
 */
export function noteParts(text: string): NotePart[] {
  const paths: Array<[string, NoteLinkKind]> = [
    [getModelsPath(), 'get-models'],
    [bestEngineSwitchPath(), 'advanced-checks'],
    [castcutNodesPath(), 'castcut-nodes'],
    [serverStoragePath(), 'server-storage'],
  ];
  const parts: NotePart[] = [];
  let rest = text;
  while (rest) {
    let best: { at: number; path: string; link: NoteLinkKind } | null = null;
    for (const [path, link] of paths) {
      const at = rest.indexOf(path);
      if (at >= 0 && (!best || at < best.at)) best = { at, path, link };
    }
    if (!best) {
      parts.push({ text: rest });
      break;
    }
    if (best.at > 0) parts.push({ text: rest.slice(0, best.at) });
    parts.push({ text: best.path, link: best.link });
    rest = rest.slice(best.at + best.path.length);
  }
  return parts;
}
