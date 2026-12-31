/**
 * Saves a late plan (late-take.ts) on the Short as stored now, and shows it on the Short page
 * open by then: the page the job started on may be gone, and another one open.
 */
import { pushSystemTrayMessage } from '../app/system-tray-messages';
import { getCharacter } from '../character/os';
import { DEFAULT_DAY_TOOL_CACHE, type DayToolCache } from '../play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveToolSettings,
  SETTINGS_CACHE_KEY,
} from '../settings/cache';
import { isBrowserStorageReady, readBrowserValue } from '../storage/browser-storage';
// The stored board is read whole through it.
import './day-board-store';
import {
  landPlanOn,
  planNoticeText,
  planTarget,
  shortRefusal,
  type LateAnswer,
  type LateRefusal,
  type PlanChange,
  type PlanReplaces,
  type PlanTarget,
} from './late-take';
import { loadSceneScriptStore } from './scene-script-store-client';
import { dayShortFingerprint } from './day-as-short';
import { saveDayAsShort } from './scene-links';
import { openShortSave } from './short-page-syncing';

/**
 * An open page that holds the Short's settings and saves them: `flush` saves the change it has
 * waiting, `show` shows what is stored.
 */
export type ShortPage = { flush: () => void; show: () => void };

// Every page, not the last: a new one can register before the old one is gone.
const pages = new Set<ShortPage>();

/** One page's fault doesn't stop the others, or the job. False: one failed. */
function eachPage(call: (page: ShortPage) => void): boolean {
  let fine = true;
  for (const page of pages) {
    try {
      call(page);
    } catch (error) {
      fine = false;
      console.warn('[short] A page could not take part in a late result:', error);
    }
  }
  return fine;
}

export function registerShortPage(page: ShortPage): () => void {
  pages.add(page);
  return () => void pages.delete(page);
}

/** A plan's target, and whether a Short was stored at all when it was asked for. */
export type StoredPlanTarget = PlanTarget & { wasStored: boolean };

export function startPlan(castId: string | undefined): StoredPlanTarget {
  eachPage(page => page.flush());
  return {
    ...planTarget(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE), castId),
    wasStored: Boolean(loadSettingsCache().tools.day),
  };
}

/**
 * The settings read empty while another tab's save is taken in (#719): no Cast and no Short then,
 * and a save would replace everything stored.
 */
function unreadable(target: StoredPlanTarget): boolean {
  if (!isBrowserStorageReady()) return true;
  if ((target.castId || target.wasStored) && !readBrowserValue(SETTINGS_CACHE_KEY)) return true;
  return target.wasStored && !loadSettingsCache().tools.day;
}

const activeCast = () => loadSettingsCache().shared.activeCharacterId;

/**
 * The whole plan on its Short, or nothing of it. `first` runs once nothing else stops the plan:
 * false stops it too.
 */
export function landPlan(
  target: StoredPlanTarget,
  change: PlanChange,
  replaces?: PlanReplaces,
  first?: () => boolean
): LateAnswer {
  // Before the pages save: theirs would go over the empty settings too.
  if (unreadable(target)) return 'unreadable';
  // An edit that couldn't be saved: what is stored isn't the Short as it is.
  if (!eachPage(page => page.flush())) return 'unreadable';
  const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const { answer, patch } = landPlanOn(day, activeCast(), target, change, replaces);
  if (answer !== 'written' || !patch) return answer;
  if (first && !first()) return 'unsaved';
  saveToolSettings('day', patch as DayToolCache);
  eachPage(page => page.show());
  return answer;
}

/** Why the Short isn't the one on the board (its words aside), null when it is. */
export function planRefusal(target: StoredPlanTarget): LateRefusal | null {
  if (unreadable(target) || !eachPage(page => page.flush())) return 'unreadable';
  return shortRefusal(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE), activeCast(), target);
}

/**
 * Another Short of this Cast takes the board next: what was changed on this one a moment ago goes
 * into its script first (its own sync waits for typing to pause, and would find the new one).
 * False: it couldn't be saved, so the board isn't to be replaced. True also when nothing waits, or
 * when there is nothing to save it in or from: no script yet, or no moments.
 */
export function keepShortInItsScript(castId: string, leadName: string): boolean {
  if (!eachPage(page => page.flush())) return false;
  const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const link = day.shortLink;
  if (!link?.scriptId || dayShortFingerprint(day) === link.fingerprint) return true;
  if (link.castId !== castId || (day.stillsCharacterId || castId) !== castId) return false;
  // (With its script not in this browser it would get a second one.)
  const { scripts } = loadSceneScriptStore();
  if (!scripts.some(script => script.id === link.scriptId && script.castId === castId))
    return false;
  try {
    // By the open page's own save: it knows the board as it last matched the short, so a Scene
    // changed elsewhere meanwhile isn't written over. Without a page, as the app-wide writer does.
    const save = openShortSave();
    const saved = save ? save(day) : saveDayAsShort({ day, castId, leadName, link });
    return !('error' in saved) || /^Nothing to make/.test(saved.error);
  } catch (error) {
    console.warn('[short] A Short could not be saved in its script:', error);
    return false;
  }
}

async function copyWords(words: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(words);
    pushSystemTrayMessage({ text: 'Copied.', tone: 'success' });
  } catch {
    // (A browser gives a page on plain http no clipboard.) Shown, to select.
    pushSystemTrayMessage({ text: words, tone: 'info', always: true, ttlMs: 0 });
  }
}

/** Says that a plan isn't on its Short: `what` became of it, and its `words` to copy. */
export function sayPlanNotLanded(
  target: PlanTarget,
  refusal: LateRefusal,
  what: string,
  words?: string
): void {
  pushSystemTrayMessage({
    text: planNoticeText(getCharacter(target.castId)?.name, refusal, what),
    tone: 'info',
    always: true,
    // The words are nowhere else: it stays until it is closed.
    ttlMs: 0,
    ...(words
      ? { keep: true, buttons: [{ label: 'Copy it', onClick: () => void copyWords(words) }] }
      : {}),
  });
}
