import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import {
  SETTINGS_CACHE_KEY,
  SETTINGS_TOOLS_SIDECAR_KEY,
  invalidateSettingsCache,
  loadSettingsCache,
  saveSettingsCache,
  saveToolSettings,
} from '../settings/cache';
import { createBlankCharacter, upsertCharacter } from '../character/os';
import { savePlayCampaignState } from './campaign';
import {
  GUIDE_ME_SUGGEST_AFTER_FILMS,
  acceptGuideMeOffSuggestion,
  dismissGuideMeOffSuggestion,
  filmCutCount,
  isGuideMeOn,
  loadFilmGuideSettings,
  normalizeFilmGuideSettings,
  setGuideMe,
  shouldSuggestGuideMeOff,
} from './guide-me';
import { resolvePlayHabitNudge } from './habit-nudge';
import './settings';

let storage = new Map<string, string>();

function installFakeWindow() {
  storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      sessionStorage: {
        getItem: (key: string) => storage.get(`s:${key}`) ?? null,
        setItem: (key: string, value: string) => storage.set(`s:${key}`, value),
        removeItem: (key: string) => storage.delete(`s:${key}`),
      },
      dispatchEvent: () => true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
  resetBrowserStorageCache();
  invalidateSettingsCache();
}

describe('Guide me through the steps', () => {
  beforeEach(() => installFakeWindow());
  after(() => Reflect.deleteProperty(globalThis, 'window'));

  it('is on for a new install (nothing stored)', () => {
    assert.equal(loadSettingsCache().tools.filmGuide, undefined);
    assert.equal(isGuideMeOn(), true);
    assert.deepEqual(loadFilmGuideSettings(), { guideMe: true });
  });

  it('is on for an install from before the setting (settings stored without it)', () => {
    // As an earlier version stored the settings: other tools, no filmGuide.
    storage.set(
      SETTINGS_CACHE_KEY,
      JSON.stringify({ shared: { activeCharacterId: 'c1' }, tools: {}, installedPlugins: [] })
    );
    storage.set(
      SETTINGS_TOOLS_SIDECAR_KEY,
      JSON.stringify({ tools: { day: { notes: 'old day' } }, updatedAt: 1 })
    );
    resetBrowserStorageCache();
    invalidateSettingsCache();
    assert.equal(loadSettingsCache().tools.day?.notes, 'old day');
    assert.equal(isGuideMeOn(), true);
  });

  it('reads malformed values as on, and drops an unreadable dismissal', () => {
    for (const value of [null, 'off', 0, false, [], { guideMe: 'false' }, { guideMe: 0 }, { guideMe: null }]) {
      assert.equal(normalizeFilmGuideSettings(value).guideMe, true, JSON.stringify(value));
    }
    assert.deepEqual(normalizeFilmGuideSettings({ guideMe: false }), { guideMe: false });
    for (const at of [Number.NaN, -1, 0, '123', Infinity]) {
      assert.equal(
        normalizeFilmGuideSettings({ offSuggestionDismissedAt: at }).offSuggestionDismissedAt,
        undefined
      );
    }
    assert.equal(
      normalizeFilmGuideSettings({ offSuggestionDismissedAt: 1_700_000_000_000 })
        .offSuggestionDismissedAt,
      1_700_000_000_000
    );
    // A malformed stored copy: still on.
    saveToolSettings('filmGuide', { guideMe: 'no' as unknown as boolean });
    assert.equal(isGuideMeOn(), true);
  });

  it('round-trips off and on through the stored settings', () => {
    setGuideMe(false);
    assert.equal(isGuideMeOn(), false);
    assert.equal(loadSettingsCache().tools.filmGuide?.guideMe, false);
    // Written where the settings sync from (the tools sidecar of the settings cache).
    const sidecar = JSON.parse(storage.get(SETTINGS_TOOLS_SIDECAR_KEY) ?? '{}');
    assert.equal(sidecar.tools.filmGuide.guideMe, false);
    // Other tools are left alone.
    saveToolSettings('day', { notes: 'kept' });
    setGuideMe(true);
    assert.equal(isGuideMeOn(), true);
    assert.equal(loadSettingsCache().tools.day?.notes, 'kept');
  });

  it('follows the settings to another device (the synced copy, saved on a fresh install)', () => {
    setGuideMe(false);
    dismissGuideMeOffSuggestion(1_700_000_000_000);
    // What the push sends: the whole settings cache, as JSON.
    const synced = JSON.parse(JSON.stringify(loadSettingsCache()));
    installFakeWindow();
    assert.equal(isGuideMeOn(), true);
    saveSettingsCache(synced);
    assert.deepEqual(loadFilmGuideSettings(), {
      guideMe: false,
      offSuggestionDismissedAt: 1_700_000_000_000,
    });
  });

  it(`suggests turning it off after ${GUIDE_ME_SUGGEST_AFTER_FILMS} films, once`, () => {
    assert.equal(GUIDE_ME_SUGGEST_AFTER_FILMS, 3);
    const on = { guideMe: true };
    assert.equal(shouldSuggestGuideMeOff(on, 2), false);
    assert.equal(shouldSuggestGuideMeOff(on, 3), true);
    assert.equal(shouldSuggestGuideMeOff({ guideMe: false }, 5), false);
    assert.equal(shouldSuggestGuideMeOff({ guideMe: true, offSuggestionDismissedAt: 1 }, 5), false);

    // "Keep it on": the note is answered, the guide stays on.
    dismissGuideMeOffSuggestion(1_000);
    assert.equal(isGuideMeOn(), true);
    assert.equal(shouldSuggestGuideMeOff(loadFilmGuideSettings(), 9), false);

    // "Turn it off": off and answered in one save. Never off without that click.
    installFakeWindow();
    acceptGuideMeOffSuggestion(2_000);
    assert.deepEqual(loadFilmGuideSettings(), { guideMe: false, offSuggestionDismissedAt: 2_000 });
  });

  it('counts films from the cut history, or the first cut on an older install', () => {
    assert.equal(filmCutCount({ version: 1 }), 0);
    assert.equal(filmCutCount({ version: 1, firstFilmCutAt: 5 }), 1);
    assert.equal(filmCutCount({ version: 1, firstFilmCutAt: 5, filmCutHistory: [5, 6, 7] }), 3);
  });

  it('has no habit nudge when off', () => {
    const lead = createBlankCharacter('Guide Lead');
    upsertCharacter(lead);
    savePlayCampaignState({ version: 1, characterId: lead.id, stepIndex: 3, updatedAt: Date.now() });
    const metrics = { version: 1 as const, firstFilmCutAt: Date.now() - 1000 * 60 * 60 * 30 };
    assert.ok(resolvePlayHabitNudge(metrics));
    setGuideMe(false);
    assert.equal(resolvePlayHabitNudge(metrics), null);
    setGuideMe(true);
    assert.ok(resolvePlayHabitNudge(metrics));
  });
});
