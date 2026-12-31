'use client';

import { useEffect } from 'react';
import { subscribeTabSync, takeScripts, TAB_WAIT_MS } from '@/lib/storage/tab-sync';
import { pageIsHeld } from '@/lib/app/page-hold';
import { dismissSystemTrayMessage, pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import {
  SETTINGS_CACHE_KEY,
  SETTINGS_TOOLS_SIDECAR_KEY,
  SETTINGS_PLUGINS_SIDECAR_KEY,
  SETTINGS_MAPS_SIDECAR_KEY,
  SYSTEM_WORKFLOWS_PREF_KEY,
  SESSION_LORA_PREFS_KEY,
  invalidateSettingsCache,
  notifySettingsCacheUpdated,
} from '@/lib/settings/cache';
import {
  AVOIDED_TOKENS_KEY,
  AVOIDED_TOKENS_SNAPSHOT_KEY,
  AVOIDED_TOKENS_UPDATED_EVENT,
  invalidateAvoidedTokensCache,
} from '@/lib/prompt/avoided-tokens';

const UNREAD_TEXT =
  'A change from another tab couldn’t be read here. Copy any text you haven’t saved, then reload this tab before you edit.';
/** While a run renders here: a reload would stop it (page-hold.ts). */
const UNREAD_HELD_TEXT =
  'A change from another tab couldn’t be read here. Don’t edit here until the run is done. Then copy any text you haven’t saved and reload this tab.';

/** Scripts the other tabs told, until they are taken in; `scriptsTold` counts all that came. */
const scriptsToTake = new Set<{ changes: unknown }>();
let scriptsTold = 0;

/** The settings as the other tab saved them, read again; nobody here is told yet. */
async function readSettingsAgain(): Promise<void> {
  const { reloadBrowserStorageKeys } = await import('@/lib/storage/browser-storage');
  const read = await reloadBrowserStorageKeys([
    SETTINGS_CACHE_KEY,
    SETTINGS_TOOLS_SIDECAR_KEY,
    SETTINGS_PLUGINS_SIDECAR_KEY,
    SETTINGS_MAPS_SIDECAR_KEY,
    SYSTEM_WORKFLOWS_PREF_KEY,
    SESSION_LORA_PREFS_KEY,
  ]);
  invalidateSettingsCache();
  if (!read) throw new Error('The settings could not be read.');
}

/**
 * A Short's script and its Shots (in the settings) together, whichever was told: with one of them
 * alone, Short made a card and a Shot of its own for a new scene, or emptied its card. Scripts
 * whose settings couldn't be read stay for the next time.
 */
async function takeIn(): Promise<void> {
  let told: number;
  do {
    told = scriptsTold;
    await readSettingsAgain();
    // One that came meanwhile may have Shots this read missed.
  } while (told !== scriptsTold);
  for (const script of [...scriptsToTake]) {
    await takeScripts(script.changes);
    scriptsToTake.delete(script);
  }
  notifySettingsCacheUpdated();
}

/**
 * Settings and scripts are taken in one message after another, in the order they were told. One
 * that takes too long (storage blocked) goes on by itself, and the next has its turn. Until one
 * that failed or takes too long is made up for, a notice says so.
 */
let turn: Promise<unknown> = Promise.resolve();
let turns = 0;
let lastTakenIn = 0;
let unread = { turn: 0, notice: null as string | null };
function takeInTurn(): void {
  const mine = (turns += 1);
  const notRead = () => {
    // A later one has taken everything in since.
    if (mine < lastTakenIn) return;
    const text = pageIsHeld() ? UNREAD_HELD_TEXT : UNREAD_TEXT;
    if (unread.notice) dismissSystemTrayMessage(unread.notice);
    unread = {
      turn: mine,
      notice: pushSystemTrayMessage({ text, tone: 'warning', ttlMs: 0, always: true }),
    };
  };
  turn = turn.then(async () => {
    let limit: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<void>(done => {
      limit = setTimeout(() => done(notRead()), TAB_WAIT_MS);
    });
    const taken = takeIn().then(
      () => {
        lastTakenIn = Math.max(lastTakenIn, mine);
        if (unread.notice && unread.turn <= mine) dismissSystemTrayMessage(unread.notice);
      },
      error => {
        console.error('Another tab’s change:', error);
        notRead();
      }
    );
    await Promise.race([taken, tooLong]);
    clearTimeout(limit);
  });
}

export default function TabSyncInit() {
  useEffect(() => {
    return subscribeTabSync(message => {
      if (message.type === 'gallery-updated') {
        // Other tabs mutate IndexedDB; reload before refreshing UI so deletes stick.
        void import('@/lib/gallery/db-store').then(({ reloadGalleryFromDb }) =>
          reloadGalleryFromDb().finally(() => {
            window.dispatchEvent(new Event(COMFYUI_GALLERY_UPDATED_EVENT));
          })
        );
      }
      if (message.type === 'history-updated') {
        window.dispatchEvent(new Event('prompt-history-updated'));
      }
      if (message.type === 'scripts-updated') {
        scriptsToTake.add(message);
        scriptsTold += 1;
      }
      if (message.type === 'settings-updated' || message.type === 'scripts-updated') takeInTurn();
      if (message.type === 'avoided-tokens-updated') {
        void import('@/lib/storage/browser-storage').then(async ({ reloadBrowserStorageKeys }) => {
          await reloadBrowserStorageKeys([AVOIDED_TOKENS_KEY, AVOIDED_TOKENS_SNAPSHOT_KEY]);
          invalidateAvoidedTokensCache();
          window.dispatchEvent(new CustomEvent(AVOIDED_TOKENS_UPDATED_EVENT));
        });
      }
    });
  }, []);

  return null;
}
