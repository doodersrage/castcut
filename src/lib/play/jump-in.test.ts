import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { hasCompletedFirstFilm } from './metrics';
import { playCampaignProgressLabel, type PlayCampaignState } from './campaign';
import {
  applyRemixDayFilmState,
  buildStarterLookPack,
  startStarterPlayFilm,
  starterWouldReplaceNow,
} from './starter';
import { lookPackNotes } from '../look/pack';
import {
  lookNotesPatch,
  shortSwitchAsks,
  splitShortSwitchPatch,
} from '../day/short-scene-switches';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from './settings';
import { writeBoardIntoShort } from '../day/short-write-through';

function installFakeWindow() {
  const storage = new Map<string, string>();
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
    },
  });
  resetBrowserStorageCache();
  return storage;
}

describe('play jump-in helpers', () => {
  it('hasCompletedFirstFilm requires a cut timestamp', () => {
    assert.equal(hasCompletedFirstFilm({ version: 1 }), false);
    assert.equal(hasCompletedFirstFilm({ version: 1, firstFilmCutAt: 0 }), false);
    assert.equal(hasCompletedFirstFilm({ version: 1, firstFilmCutAt: Date.now() }), true);
  });

  it('playCampaignProgressLabel summarizes resume', () => {
    assert.equal(playCampaignProgressLabel(null), 'Film · start');
    const mid: PlayCampaignState = {
      version: 1,
      characterId: 'c1',
      stepIndex: 2,
      updatedAt: Date.now(),
    };
    assert.match(playCampaignProgressLabel(mid), /Outfit/);
    const done: PlayCampaignState = { ...mid, completedAt: Date.now() };
    assert.equal(playCampaignProgressLabel(done), 'Film · complete');
  });

  it('buildStarterLookPack stages vibe notes', () => {
    const pack = buildStarterLookPack('c1');
    assert.equal(pack.characterId, 'c1');
    assert.equal(pack.version, 1);
    assert.ok(pack.moodNotes);
    assert.ok(pack.vibePrompt);
  });

  it('startStarterPlayFilm clears prior Day stills and clips', () => {
    installFakeWindow();
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      stills: [
        {
          slotId: 'morning',
          promptId: 'old',
          status: 'completed',
          imageUrl: 'https://example.com/m.jpg',
          clipStatus: 'completed',
          clipUrl: 'https://example.com/m.mp4',
        },
      ],
    });
    const result = startStarterPlayFilm({ name: 'Nova', autoQueue: true });
    assert.match(result.href, /starter=1/);
    assert.match(result.href, /autoqueue=1/);
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    assert.deepEqual(day.stills, []);
    const locations = (day.slots ?? []).map(slot => slot.location?.trim() || '');
    assert.equal(locations.filter(Boolean).length, 4);
    assert.equal(new Set(locations).size, 4);
  });

  it('startStarterPlayFilm leaves no old short linked to the starter board', () => {
    installFakeWindow();
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      notes: 'OWNER SHORT',
      stillsCharacterId: 'c1',
      shortLink: { castId: 'c1', scriptId: 's1', fingerprint: 'owner-board', syncedAt: 1 },
    });
    assert.equal(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink?.scriptId, 's1');
    startStarterPlayFilm({ name: 'Nova' });
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    // Left on, the board's write-through put the starter's moments into the old short's script.
    assert.equal(day.shortLink, undefined);
    assert.deepEqual(writeBoardIntoShort(), { wrote: false, why: 'no link' });
  });

  it('startStarterPlayFilm keeps the board switches the player set', () => {
    installFakeWindow();
    // Each switch set the other way from its default (report 2026-12-10 §7: keep them).
    const switches = {
      faceFinish: false,
      redoPoseMisses: false,
      bestEnginePerPose: false,
      isolateSubject: false,
      hideStickyCutCoach: true,
      allowCompanions: true,
      intimateMix: 'duo',
    } as const;
    for (const [key, value] of Object.entries(switches)) {
      assert.notEqual(DEFAULT_DAY_TOOL_CACHE[key as keyof typeof switches], value, key);
    }
    saveToolSettings('day', {
      ...DEFAULT_DAY_TOOL_CACHE,
      ...switches,
      dayMood: 'intimate',
      notes: 'OWNER SHORT',
    });
    startStarterPlayFilm({ name: 'Nova' });
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    // The mood is not kept: the starter's moments are Everyday (owner decision 5B).
    assert.equal(day.dayMood, 'everyday');
    for (const [key, value] of Object.entries(switches)) {
      assert.equal(day[key as keyof typeof switches], value, key);
    }
    // The board itself is still the starter's.
    assert.notEqual(day.notes, 'OWNER SHORT');
    assert.ok((day.slots ?? []).length > 0);
  });

  it('a first run: the starter film, its link to Short, then a new short — Short asks nothing', () => {
    installFakeWindow();
    const day = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    const scene = () => loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    startStarterPlayFilm({ name: 'Nova' });
    assert.deepEqual(shortSwitchAsks(day(), scene()), []);
    // /day?from=look&starter=1 leaves the starter note instead of overwriting it with the Look's text (#1007).
    const starterNote = day().notes;
    const look = lookPackNotes(buildStarterLookPack('c1'));
    saveToolSettings('day', lookNotesPatch(look, day(), scene()));
    assert.equal(day().notes, starterNote);
    assert.deepEqual(shortSwitchAsks(day(), scene()), []);
    for (const kind of ['new-day', 'theme', 'new-outfit'] as const) {
      applyRemixDayFilmState({ kind, themeId: kind === 'theme' ? 'workday' : null });
      assert.deepEqual(shortSwitchAsks(day(), scene()), [], kind);
    }
  });

  it('a new short, or a starter, ends a wait for a pick of a Look’s notes', () => {
    for (const write of [
      () => applyRemixDayFilmState(),
      () => applyRemixDayFilmState({ kind: 'new-outfit' }),
      () => applyRemixDayFilmState({ themeId: 'workday' }),
      () => void startStarterPlayFilm({ name: 'Nova' }),
    ]) {
      installFakeWindow();
      saveToolSettings('day', { notes: 'mood: overcast', lookNotesWaiting: true });
      write();
      assert.equal(
        loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).lookNotesWaiting,
        undefined
      );
    }
  });

  it('a note typed after a new short: the starter asks before it replaces edited moments', () => {
    installFakeWindow();
    applyRemixDayFilmState();
    assert.equal(starterWouldReplaceNow(), null, 'the app’s fresh board');
    const typed = splitShortSwitchPatch({ notes: 'my own plan' }, {});
    saveToolSettings('scene', typed.scene as never);
    const list = starterWouldReplaceNow();
    assert.equal(list?.momentsEdited, true);
    assert.equal(list?.notes, false);
  });

  it('startStarterPlayFilm on a first run stores the default switches', () => {
    installFakeWindow();
    startStarterPlayFilm({ name: 'Nova' });
    const day = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
    assert.equal(day.faceFinish, true);
    assert.equal(day.isolateSubject, true);
    assert.equal(day.dayMood, 'everyday');
    assert.equal(day.intimateMix, 'mixed');
  });
});
