/**
 * The kits that are yours (Outfit brief item 1): any kit id anywhere in what this browser keeps —
 * starred and recent kits, the kit on now, Cast members' worn outfits and looks, every Day slot
 * and Shot, Story's wardrobe, try-ons, saved garments made from a kit. A kit the fabric table
 * hides stays offered when it is one of these. Read by scanning the stored values for ids, so a
 * field added later counts without being listed here.
 */
import { loadCharacters } from '../character/os';
import { loadSettingsCache } from '../settings/cache';
import { readBrowserValue } from '../storage/browser-storage';

/** Stored values whose kit ids count (besides the settings and the Cast). */
const KEYS = ['fitting-saved-garments', 'wardrobe-kit-recent-ids'];

/** Kit ids look like "intimate-navy-gore-tex-bias-cut-silk-slip": quoted, lowercase, dashed. */
const ID_RE = /"([a-z]+(?:-[a-z0-9]+){2,})"/g;

/** Every kit-like id in a stored value. */
export function kitIdsIn(value: unknown, into: Set<string> = new Set()): Set<string> {
  let text = '';
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  } catch {
    return into;
  }
  for (const match of text.matchAll(ID_RE)) into.add(match[1]!);
  return into;
}

/** The kit ids this browser keeps anywhere (browser only; empty on the server). */
export function yourKitIds(): Set<string> {
  const ids = new Set<string>();
  if (typeof window === 'undefined') return ids;
  try {
    kitIdsIn(loadSettingsCache(), ids);
    kitIdsIn(loadCharacters(), ids);
    for (const key of KEYS) kitIdsIn(readBrowserValue<unknown>(key), ids);
    kitIdsIn(window.localStorage.getItem('wardrobe-kit-recent-ids'), ids);
  } catch {
    // what could be read counts
  }
  return ids;
}
