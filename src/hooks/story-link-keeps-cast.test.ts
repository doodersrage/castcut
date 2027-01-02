/**
 * #643: opening /story?character=<Cast B> with Cast A active wrote A's name, bible and look onto B.
 * Story's own hooks run here (settings, session guard, autosave, link) on a small stand-in for
 * React: one component, a pass of effects after each render, state applied before the next one.
 * That order is the fault: the link's bind and the "active Cast changed" bind ran in one pass.
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import type { CharacterRecord } from '@/lib/character/os';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { buildRoleplayQueueStillOptions } from '@/lib/story/roleplay-play-core';

type Deps = readonly unknown[] | undefined;
type Slot = {
  value?: unknown;
  deps?: Deps;
  cleanup?: (() => void) | void;
  set?: (next: unknown) => void;
};
type Opened = {
  shared: { activeCharacterId?: string };
  draft: RoleplayToolCache;
  edit: (patch: Partial<RoleplayToolCache>) => void;
  setActive: (id: string) => void;
};
type StoryPage = 'desk' | 'phone';
type Setup = {
  page?: StoryPage;
  casts: CharacterRecord[];
  active: string;
  draft?: Partial<RoleplayToolCache>;
  search: string;
  /** The server hasn't said yet which stories it has. */
  unanswered?: boolean;
  /** What the person does once Story has opened and saved itself. */
  then?: (story: Opened, browser: Browser) => void | Promise<void>;
};
type Browser = {
  /** Story draws until nothing has changed for a while. */
  rest: () => Promise<Opened>;
  /** Story stays open for so long on its own clock, drawing as it needs. */
  stay: (ms: number) => Promise<Opened>;
  /** Another page is opened, or the tab is closed, at once: no time for the autosave. */
  leave: (how: 'another page' | 'the tab closed') => Promise<void>;
};
type Result = {
  before: CharacterRecord[];
  after: CharacterRecord[];
  story: Opened;
  /** The draft as stored: what a reload, or another page, starts from. */
  stored: RoleplayToolCache;
};

/** Story's waits are cut to a twentieth (its autosave is 900 ms). */
const FASTER = 20;
let openStory: (setup: Setup) => Promise<Result>;

before(async () => {
  let slots: Slot[] = [];
  let at = 0;
  let effects: (() => void)[] = [];
  let dirty = false;
  const same = (a: Deps, b: Deps) =>
    Boolean(a && b) && a!.length === b!.length && a!.every((value, i) => Object.is(value, b![i]));
  const slot = () => (slots[at] ??= {}) && slots[at++]!;
  const useRef = (value: unknown) => {
    const own = slot();
    return (own.value ??= { current: value });
  };
  const useState = (initial: unknown) => {
    const own = slot();
    if (!own.set) {
      own.value = typeof initial === 'function' ? initial() : initial;
      own.set = next => {
        const value = typeof next === 'function' ? next(own.value) : next;
        if (Object.is(value, own.value)) return;
        own.value = value;
        dirty = true;
      };
    }
    return [own.value, own.set];
  };
  const useMemo = (make: () => unknown, deps: Deps) => {
    const own = slot();
    if (!same(own.deps, deps)) Object.assign(own, { value: make(), deps });
    return own.value;
  };
  const useEffect = (run: () => (() => void) | void, deps?: Deps) => {
    const own = slot();
    if (same(own.deps, deps)) return;
    own.deps = deps;
    effects.push(() => {
      own.cleanup?.();
      own.cleanup = run();
    });
  };
  const useSyncExternalStore = (
    subscribe: (changed: () => void) => () => void,
    read: () => unknown
  ) => {
    useEffect(() => subscribe(() => (dirty = true)), [subscribe]);
    return read();
  };
  const { default: _default, ...react } = await import('react');
  void _default;
  mock.module('react', {
    defaultExport: {},
    namedExports: {
      ...react,
      useRef,
      useState,
      useMemo,
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the stand-in itself
      useCallback: (fn: unknown, deps: Deps) => useMemo(() => fn, deps),
      useEffect,
      useSyncExternalStore,
    },
  });

  // Registers what a Cast change clears from the stored drafts, as the app does.
  await import('@/lib/play/features');
  const { useCachedSettings } = await import('./useCachedSettings');
  const { useRoleplayLookPackDeepLink } = await import('./useRoleplayLookPackDeepLink');
  const { useRoleplayLibraryPersist } = await import('./useRoleplayLibraryPersist');
  const { useDeskStoryCastPhoto, usePhoneStoryCastPhoto } =
    await import('./roleplay/useStoryCastPhoto');
  const { useStorySessionGuard } = await import('./roleplay/useStorySessionGuard');
  const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('@/lib/play/settings');
  const { getCharacter, applyCharacterRecord, loadCharacters, saveCharacters } =
    await import('@/lib/character/os');
  const {
    invalidateSettingsCache,
    loadSettingsCache,
    loadToolSettings,
    saveSharedSettings,
    saveToolSettings,
  } = await import('@/lib/settings/cache');
  const { noteStoryOpened } = await import('@/lib/story/roleplay-library');
  const { resetBrowserStorageCache } = await import('@/lib/storage/browser-storage');
  const { noteStoryListLoaded, noteStoryListPartial } =
    await import('@/lib/storage/story-list-complete');

  /**
   * Story's wiring without the parts that draw: desk (useRoleplayToolOrchestration) and phone
   * (useMobilePlayToolOrchestrationCore), which saves after the link and fills the photo its own way.
   */
  const useStory = (page: StoryPage): Opened => {
    const settings = useCachedSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    const { mounted, shared, toolSettings, updateShared } = settings;
    const storyRef = useRef(toolSettings.story) as { current: RoleplayToolCache['story'] };
    const { updateToolSettings } = useStorySessionGuard({
      activeSessionId: toolSettings.activeSessionId,
      mounted,
      storyRef: storyRef as Parameters<typeof useStorySessionGuard>[0]['storyRef'],
      updateToolSettings: settings.updateToolSettings,
    });
    // eslint-disable-next-line react-hooks/rules-of-hooks -- one page per run: the order never changes
    const save = () => useRoleplayLibraryPersist({ mounted, toolSettings, updateToolSettings });
    if (page === 'desk') save();
    const replacedCastRef = useRoleplayLookPackDeepLink({
      mounted,
      activeCharacterId: shared.activeCharacterId,
      updateShared,
      updateToolSettings,
      onMessage: () => undefined,
    });
    if (page === 'phone') save();
    (page === 'desk' ? useDeskStoryCastPhoto : usePhoneStoryCastPhoto)({
      mounted,
      activeCharacterId: shared.activeCharacterId,
      replacedCastRef,
      toolSettings,
      updateToolSettings,
    });
    return {
      shared,
      draft: toolSettings,
      edit: updateToolSettings,
      setActive: id => updateShared(applyCharacterRecord(getCharacter(id)!)),
    };
  };

  openStory = async setup => {
    const stored = new Map<string, string>();
    const page = Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
      sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      setTimeout: (run: () => void, ms = 0) => setTimeout(run, ms / FASTER),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      location: { search: setup.search, pathname: '/story' },
    });
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
    resetBrowserStorageCache();
    if (setup.unanswered) noteStoryListPartial();
    else noteStoryListLoaded(0);
    try {
      saveCharacters(setup.casts);
      saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: setup.active });
      if (setup.draft) {
        saveToolSettings('roleplay', { ...DEFAULT_ROLEPLAY_TOOL_CACHE, ...setup.draft });
      }
      const atStart = structuredClone(loadCharacters());
      slots = [];
      dirty = true;
      let story!: Opened;
      const draw = () => {
        if (!dirty) return false;
        dirty = false;
        at = 0;
        effects = [];
        // eslint-disable-next-line react-hooks/rules-of-hooks -- the stand-in's render
        story = useStory(setup.page ?? 'desk');
        for (const effect of effects) effect();
        return true;
      };
      const settle = async () => {
        // Until nothing has changed for three times the autosave's wait, and for enough turns that
        // a busy machine cannot use that time up in one of them.
        let quietSince = Date.now();
        const giveUp = quietSince + 5_000;
        for (let turns = 0; turns < 40 || Date.now() - quietSince < 140; turns += 1) {
          assert.ok(Date.now() < giveUp, 'Story never comes to rest');
          if (draw()) {
            quietSince = Date.now();
            turns = 0;
          }
          await new Promise(resolve => setTimeout(resolve, 1));
        }
      };
      await settle();
      if (setup.then) {
        await setup.then(story, {
          rest: async () => {
            // The draft is stored right after the event, before the page draws again.
            await Promise.resolve();
            await settle();
            return story;
          },
          stay: async ms => {
            const until = Date.now() + ms / FASTER;
            while (Date.now() < until) {
              draw();
              await new Promise(resolve => setTimeout(resolve, 1));
            }
            return story;
          },
          leave: async how => {
            // As above.
            await Promise.resolve();
            draw();
            // A closed tab runs no clean-up, only its last event.
            if (how === 'the tab closed') window.dispatchEvent(new Event('pagehide'));
            const { getCharacter: castNow } = await import('@/lib/character/os');
            const atClose = castNow(setup.active);
            for (const own of slots) own.cleanup?.();
            if (how === 'the tab closed') assert.deepEqual(castNow(setup.active), atClose);
            slots = [];
            dirty = true;
            if (how === 'the tab closed') {
              noteStoryOpened(null);
              invalidateSettingsCache();
            }
          },
        });
        // The draft is stored right after the event, before the page draws again.
        await Promise.resolve();
        await settle();
      }
      for (const own of slots) own.cleanup?.();
      return {
        before: atStart,
        after: structuredClone(loadCharacters()),
        story,
        stored: structuredClone(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE)),
      };
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
      resetBrowserStorageCache();
    }
  };
});

function cast(id: string, name: string, bible: boolean): CharacterRecord {
  return {
    id,
    name,
    characterName: name,
    version: 1,
    updatedAt: 1000,
    descriptor: `${name}, seen in daylight`,
    lookPacks: [
      {
        id: `pack-${id}`,
        name: 'Harbour',
        savedAt: 1000,
        pack: { version: 1, source: 'saved', locationNotes: 'a harbour wall', savedAt: 1000 },
      },
    ],
    ...(bible
      ? {
          bio: {
            name,
            look: `${name}’s coat`,
            personality: `${name} counts twice`,
            catchphrase: `${name} says so.`,
          },
          personaId: 'custom',
          customPersona: `${name}, who mends clocks`,
          setting: `${name}’s workshop`,
          tone: 'cozy',
          content: 'pg13',
          playAs: 'text',
        }
      : {}),
  };
}

const sessionOf = (id: string) =>
  id.startsWith('char-rp-') ? id.slice('char-rp-'.length) : `cast-${id}`;

const draftOf = (of: CharacterRecord): Partial<RoleplayToolCache> => ({
  activeSessionId: sessionOf(of.id),
  characterName: of.name,
  // As Story fills it in for a Cast with no bible.
  bio: of.bio ?? { name: of.name, look: of.descriptor!, personality: 'to be discovered' },
  personaId: of.personaId,
  customPersona: of.customPersona,
  setting: of.setting,
  tone: of.tone,
  content: of.content,
});

const record = (list: CharacterRecord[], id: string) => list.find(entry => entry.id === id)!;

function assertStoryOn(result: Result, of: CharacterRecord): void {
  assert.equal(result.story.shared.activeCharacterId, of.id);
  assert.equal(result.story.draft.activeSessionId, sessionOf(of.id));
  assert.equal(result.story.draft.characterName, of.name);
  assert.equal(result.story.draft.bio?.name, of.name);
  assert.equal(result.story.draft.bio?.look, of.bio?.look ?? of.descriptor);
}

describe('a Story link changes no Cast, and opens Story for the linked one (#643)', () => {
  for (const prefix of ['', 'char-rp-']) {
    for (const bible of [true, false]) {
      for (const holds of ['the active Cast’s story', 'no story', 'the linked Cast’s story']) {
        it(`${prefix || 'plain'} id, ${bible ? 'a' : 'no'} bible, Story holds ${holds}`, async () => {
          const active = cast(`${prefix}a`, 'Aldous', true);
          const linked = cast(`${prefix}b`, 'Briony', bible);
          const held = holds.startsWith('the active') ? active : linked;
          const result = await openStory({
            casts: [active, linked],
            active: active.id,
            draft: holds === 'no story' ? undefined : draftOf(held),
            search: `?character=${linked.id}`,
          });
          assert.deepEqual(result.after, result.before);
          assertStoryOn(result, linked);
        });
      }
    }
  }

  it('a look pack in the link changes the story, not the Cast', async () => {
    const [active, linked] = [cast('a', 'Aldous', true), cast('b', 'Briony', true)];
    const result = await openStory({
      casts: [active, linked],
      active: 'a',
      draft: draftOf(active),
      search: '?character=b&lookPack=pack-b',
    });
    assert.deepEqual(result.after, result.before);
    assert.equal(result.story.draft.setting, 'a harbour wall');
  });

  it('a link to a Cast that is not here stays on the active one', async () => {
    const active = cast('a', 'Aldous', true);
    const result = await openStory({
      casts: [active],
      active: 'a',
      draft: draftOf(active),
      search: '?character=nobody',
    });
    assert.deepEqual(result.after, result.before);
    assertStoryOn(result, active);
  });

  it('Story’s older copy of the active Cast’s bible is not saved over the Cast', async () => {
    const [active, linked] = [cast('a', 'Aldous', true), cast('b', 'Briony', true)];
    for (const search of ['?character=b', '?character=a', '']) {
      const result = await openStory({
        casts: [active, linked],
        active: 'a',
        draft: {
          ...draftOf(active),
          bio: { ...active.bio!, personality: 'an older text' },
          setting: 'an older place',
        },
        search,
      });
      assert.deepEqual(result.after, result.before, search);
    }
  });
});

const plateOf = (id: string) => `plate-${id}.png`;

/** A Cast with a finished picture (cut out already, as a plate usually is). */
const withPlate = (of: CharacterRecord): CharacterRecord => {
  const reference = {
    originalFilename: plateOf(of.id),
    originalUrl: `/plates/${plateOf(of.id)}`,
    isolatedFilename: plateOf(of.id),
    isolatedUrl: `/plates/${plateOf(of.id)}`,
    isolated: true,
    isolateSubject: true,
  };
  const { descriptor } = of;
  return {
    ...of,
    reference,
    activeLookId: `look-${of.id}`,
    looks: [{ id: `look-${of.id}`, name: 'Everyday', createdAt: 1000, descriptor, reference }],
  };
};

/** The picture a still queued now would start from, as Story's queue asks for it. */
const stillPicture = ({ draft }: Opened) =>
  buildRoleplayQueueStillOptions({
    photoMode: draft.playAs === 'photo',
    isolateSubject: draft.isolateSubject !== false,
    referenceIsolated: draft.referenceIsolated === true,
    filename: draft.referenceImageFilename,
    imageUrl: draft.referenceImageUrl,
  });

describe('a Story link never brings the active Cast’s picture along (#643)', () => {
  for (const page of ['desk', 'phone'] as const) {
    for (const plate of [true, false]) {
      for (const holds of ['nothing', 'a story without a photo', 'a story with a photo']) {
        it(`${page}, linked Cast ${plate ? 'with' : 'without'} a plate, Story holds ${holds}`, async () => {
          const active = withPlate(cast('a', 'Aldous', true));
          const plain = cast('b', 'Briony', true);
          const linked = plate ? withPlate(plain) : plain;
          const photo = {
            playAs: 'photo',
            referenceImageFilename: plateOf('a'),
            referenceImageUrl: `/plates/${plateOf('a')}`,
            referenceIsolated: true,
            referenceCharacterId: 'a',
          } as const;
          const result = await openStory({
            page,
            casts: [active, linked],
            active: 'a',
            draft:
              holds === 'nothing'
                ? undefined
                : { ...draftOf(active), ...(holds.endsWith('without a photo') ? {} : photo) },
            search: '?character=b',
          });
          assert.deepEqual(result.after, result.before);
          assertStoryOn(result, linked);
          for (const draft of [result.story.draft, result.stored]) {
            assert.equal(draft.referenceImageFilename || '', plate ? plateOf('b') : '');
            assert.equal(draft.referenceIsolated === true, plate);
            assert.ok(!JSON.stringify(draft).includes(plateOf('a')), 'no trace of the other one');
          }
          const still = stillPicture(result.story);
          assert.equal(JSON.stringify(still ?? '').includes(plateOf('a')), false);
          assert.equal(JSON.stringify(still ?? '').includes(plateOf('b')), plate);
        });
      }
    }

    it(`${page}: going back to the first Cast brings its own picture back`, async () => {
      const [a, b] = [withPlate(cast('a', 'Aldous', true)), withPlate(cast('b', 'Briony', true))];
      const result = await openStory({
        page,
        casts: [a, b],
        active: 'a',
        search: '?character=b',
        then: story => story.setActive('a'),
      });
      assertStoryOn(result, a);
      assert.equal(result.story.draft.referenceImageFilename, plateOf('a'));
    });
  }
});

describe('what a person changes in Story still reaches the Cast', () => {
  const linkTo = (linked: CharacterRecord, then: Setup['then']) => {
    const active = cast('a', 'Aldous', true);
    return openStory({
      casts: [active, linked],
      active: 'a',
      draft: draftOf(active),
      search: `?character=${linked.id}`,
      then,
    });
  };

  it('one setting: only that field, only on this Cast', async () => {
    const result = await linkTo(cast('b', 'Briony', true), story =>
      story.edit({ setting: 'a night train' })
    );
    // As stored: a key with no value is not kept.
    const stored = (value: CharacterRecord) =>
      JSON.parse(JSON.stringify({ ...value, updatedAt: 0 })) as CharacterRecord;
    assert.deepEqual(stored(record(result.after, 'b')), {
      ...stored(record(result.before, 'b')),
      setting: 'a night train',
    });
    assert.deepEqual(record(result.after, 'a'), record(result.before, 'a'));
  });

  it('a setting on a Cast with no bible does not give it a stand-in bible', async () => {
    const result = await linkTo(cast('b', 'Briony', false), story =>
      story.edit({ setting: 'a night train' })
    );
    assert.equal(record(result.after, 'b').setting, 'a night train');
    assert.equal(record(result.after, 'b').bio, undefined);
    assert.equal(record(result.after, 'b').tone, undefined);
  });

  it('a bible written in Story', async () => {
    const bio = { name: 'Briony', look: 'a grey shawl', personality: 'quick to laugh' };
    const result = await linkTo(cast('b', 'Briony', false), story => story.edit({ bio }));
    assert.deepEqual(record(result.after, 'b').bio, bio);
  });

  it('a bible this Cast’s own story already holds fills an empty one, and nothing else', async () => {
    const plain = cast('a', 'Aldous', false);
    const bio = { name: 'Aldous', look: 'a grey shawl', personality: 'quick to laugh' };
    for (const page of ['desk', 'phone'] as const) {
      const result = await openStory({
        page,
        casts: [plain],
        active: 'a',
        draft: { ...draftOf(plain), bio, setting: 'a night train' },
        search: '?character=a',
      });
      assert.deepEqual(record(result.after, 'a').bio, bio);
      assert.equal(record(result.after, 'a').setting, undefined);
      assert.equal(record(result.after, 'a').name, 'Aldous');
    }
  });

  it('a bible written for another name does not', async () => {
    const plain = cast('a', 'Aldous', false);
    const result = await openStory({
      casts: [plain],
      active: 'a',
      draft: {
        ...draftOf(plain),
        bio: { name: 'Briony', look: 'a grey shawl', personality: 'quick to laugh' },
      },
      search: '?character=a',
    });
    assert.deepEqual(result.after, result.before);
  });

  it('an edit just before the active Cast changes stays with the Cast it was made on', async () => {
    const result = await linkTo(cast('b', 'Briony', true), story => {
      story.edit({ setting: 'a night train' });
      story.setActive('a');
    });
    assert.equal(record(result.after, 'b').setting, 'a night train');
    assert.deepEqual(record(result.after, 'a'), record(result.before, 'a'));
    assertStoryOn(result, record(result.before, 'a'));
  });
});

describe('Story left open comes to rest', () => {
  it('does not go on saving after the settings were read again', async () => {
    const active = cast('a', 'Aldous', true);
    const { loadSettingsCache, SETTINGS_CACHE_UPDATED_EVENT } =
      await import('@/lib/settings/cache');
    let time: number | undefined;
    await openStory({
      casts: [active],
      active: 'a',
      draft: draftOf(active),
      search: '',
      then: async () => {
        // Past the 2 s in which Story does not read the settings again after its own change; then
        // as when the server's copy arrives.
        await new Promise(resolve => setTimeout(resolve, 2_200));
        time = loadSettingsCache().updatedAt;
        window.dispatchEvent(new Event(SETTINGS_CACHE_UPDATED_EVENT));
        await new Promise(resolve => setTimeout(resolve, 400));
        assert.equal(loadSettingsCache().updatedAt, time);
      },
    });
    assert.ok(time);
  });
});

describe('nothing typed in Story is lost, though it only saves a change (#734)', () => {
  const a = () => cast('a', 'Aldous', true);
  const open = (then: Setup['then'], page: StoryPage = 'desk', casts = [a()]) =>
    openStory({ page, casts, active: 'a', draft: draftOf(casts[0]!), search: '', then });
  const bio = { ...a().bio!, personality: 'typed just now' };
  const changeOnCastPage = async () => {
    const { getCharacter, upsertCharacter } = await import('@/lib/character/os');
    const now = getCharacter('a')!;
    const tone = 'noir' as never;
    upsertCharacter({ ...now, bio: { ...now.bio!, personality: 'changed on Cast' }, tone });
  };

  for (const page of ['desk', 'phone'] as const) {
    for (const how of ['another page', 'the tab closed'] as const)
      it(`${page}: ${how} right after typing`, async () => {
        const result = await open(async (story, browser) => {
          story.edit({ bio, setting: 'a night train', extraHints: 'more rain' });
          await browser.leave(how);
        }, page);
        assert.deepEqual(result.stored.bio, bio);
        assert.equal(result.stored.setting, 'a night train');
        assert.equal(result.stored.extraHints, 'more rain');
        assert.deepEqual(record(result.after, 'a').bio, bio);
        assert.equal(record(result.after, 'a').setting, 'a night train');
      });

    it(`${page}: another Cast right after typing`, async () => {
      const result = await open(
        story => {
          story.edit({ bio, setting: 'a night train' });
          story.setActive('b');
        },
        page,
        [a(), cast('b', 'Briony', true)]
      );
      assert.deepEqual(record(result.after, 'a').bio, bio);
      assert.equal(record(result.after, 'a').setting, 'a night train');
      assert.deepEqual(record(result.after, 'b'), record(result.before, 'b'));
      assertStoryOn(result, record(result.before, 'b'));
    });

    it(`${page}: a field set back to what it was`, async () => {
      const result = await open(async (story, browser) => {
        story.edit({ setting: 'a night train' });
        const { loadCharacters } = await import('@/lib/character/os');
        const saved = await browser.rest();
        assert.equal(record(loadCharacters(), 'a').setting, 'a night train');
        saved.edit({ setting: a().setting });
      }, page);
      assert.equal(record(result.after, 'a').setting, a().setting);
      assert.equal(result.stored.setting, a().setting);
    });

    it(`${page}: what the Cast page changed meanwhile stays, with an edit here`, async () => {
      const result = await open(async (story, browser) => {
        await changeOnCastPage();
        await browser.rest();
        story.edit({ setting: 'a night train' });
      }, page);
      const after = record(result.after, 'a');
      assert.equal(after.bio?.personality, 'changed on Cast');
      assert.equal(after.tone, 'noir');
      assert.equal(after.setting, 'a night train');
    });

    it(`${page}: open for a minute, then a minute after another tab's message: no save`, async () => {
      const cache = await import('@/lib/settings/cache');
      await open(async (_story, browser) => {
        // Past the 2 s in which Story does not read the settings again after its own change.
        await browser.stay(2_200 * FASTER);
        const { updatedAt } = cache.loadSettingsCache();
        let told = 0;
        window.addEventListener(cache.SETTINGS_CACHE_UPDATED_EVENT, () => (told += 1));
        await browser.stay(60_000);
        assert.equal(told, 0, 'by itself');
        cache.invalidateSettingsCache();
        cache.notifySettingsCacheUpdated();
        await browser.stay(60_000);
        assert.equal(told, 1, 'only the other tab’s message');
        assert.equal(cache.loadSettingsCache().updatedAt, updatedAt);
      }, page);
    });

    for (const how of ['another page', 'the tab closed'] as const) {
      it(`${page}: ${how}: only what was typed here goes over a newer Cast`, async () => {
        const result = await open(async (story, browser) => {
          await changeOnCastPage();
          story.edit({ setting: 'a night train' });
          await browser.leave(how);
        }, page);
        const after = record(result.after, 'a');
        assert.equal(after.bio?.personality, 'changed on Cast');
        assert.equal(after.tone, 'noir');
        assert.equal(after.setting, 'a night train');
      });

      it(`${page}: ${how} with nothing typed writes nothing`, async () => {
        const { ROLEPLAY_LIBRARY_KEY } = await import('@/lib/story/roleplay-library');
        const { readBrowserValue } = await import('@/lib/storage/browser-storage');
        const { loadSettingsCache } = await import('@/lib/settings/cache');
        const { loadCharacters } = await import('@/lib/character/os');
        const all = () =>
          JSON.stringify([
            loadCharacters(),
            readBrowserValue(ROLEPLAY_LIBRARY_KEY),
            loadSettingsCache(),
          ]);
        await open(async (_story, browser) => {
          await changeOnCastPage();
          await browser.stay(100);
          const before = all();
          await browser.leave(how);
          assert.equal(all(), before);
        }, page);
      });

      it(`${page}: typed, then ${how} and a link to another Cast`, async () => {
        const result = await open(
          async (story, browser) => {
            story.edit({ bio, setting: 'a night train' });
            await browser.leave(how);
            Object.assign(window.location, { search: '?character=b' });
          },
          page,
          [a(), cast('b', 'Briony', true)]
        );
        assert.deepEqual(record(result.after, 'a').bio, bio);
        assert.equal(record(result.after, 'a').setting, 'a night train');
        assert.deepEqual(record(result.after, 'b'), record(result.before, 'b'));
        assertStoryOn(result, record(result.before, 'b'));
      });

      it(`${page}: typed, another Cast picked, and ${how} at once`, async () => {
        const result = await open(
          async (story, browser) => {
            story.edit({ bio, setting: 'a night train' });
            story.setActive('b');
            await browser.leave(how);
          },
          page,
          [a(), cast('b', 'Briony', true)]
        );
        assert.deepEqual(record(result.after, 'a').bio, bio);
        assert.equal(record(result.after, 'a').setting, 'a night train');
        assert.deepEqual(record(result.after, 'b'), record(result.before, 'b'));
      });
    }

    for (const id of ['a', 'char-rp-a'])
      for (const [how, unanswered] of (
        ['another page', 'the tab closed', 'another Cast', 'stays open'] as const
      ).flatMap(end => [[end, false] as const, [end, true] as const]))
        it(`${page}: ${id} removed meanwhile is not made again: ${how}${unanswered ? ', the server not heard yet' : ''}`, async () => {
          const { forgetCastWithStorySession } = await import('@/lib/character/cast-remove');
          const { getRoleplayLibrarySession } = await import('@/lib/story/roleplay-library');
          const others = cast('b', 'Briony', true);
          const lead = cast(id, 'Aldous', true);
          await openStory({
            page,
            casts: [lead, others],
            active: id,
            // With a scene: a story that was only opened is not in the list.
            draft: {
              ...draftOf(lead),
              story: [{ id: 'one', title: 'A pier', blurb: 'a pier', prompt: 'a pier', at: 1 }],
            },
            search: '',
            unanswered,
            then: async (story, browser) => {
              const { loadCharacters } = await import('@/lib/character/os');
              forgetCastWithStorySession(id);
              story.edit({ bio, setting: 'a night train' });
              if (how === 'another Cast') story.setActive('b');
              if (how === 'another page' || how === 'the tab closed') await browser.leave(how);
              else await browser.rest();
              assert.deepEqual(
                loadCharacters().map(entry => entry.id),
                ['b']
              );
              // The story of a Cast made in Story goes with it; another's is kept, with the words.
              const kept = getRoleplayLibrarySession(sessionOf(id));
              // Not in the list while the server isn't heard, unless another Cast is opened: the
              // stored draft has it then.
              const inDraft = unanswered && how !== 'another Cast';
              assert.equal(
                kept?.snapshot.setting,
                id === 'a' && !inDraft ? 'a night train' : undefined
              );
              if (!inDraft) return;
              const { loadToolSettings } = await import('@/lib/settings/cache');
              const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('@/lib/play/settings');
              const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
              assert.equal(draft.setting, 'a night train');
              assert.equal(draft.story?.[0]?.blurb, 'a pier');
            },
          });
        });

    for (const id of ['a', 'char-rp-a'])
      for (const how of ['another page', 'the tab closed'] as const)
        it(`${page}: ${id} removed, words typed, ${how}: Story opened again still shows them`, async () => {
          const { forgetCastWithStorySession } = await import('@/lib/character/cast-remove');
          const lead = cast(id, 'Aldous', true);
          const result = await openStory({
            page,
            casts: [lead, cast('b', 'Briony', true)],
            active: id,
            draft: draftOf(lead),
            search: '',
            then: async (story, browser) => {
              forgetCastWithStorySession(id);
              story.edit({ bio, setting: 'a night train' });
              await browser.leave(how);
            },
          });
          for (const draft of [result.story.draft, result.stored]) {
            assert.deepEqual(draft.bio, bio);
            assert.equal(draft.setting, 'a night train');
          }
          assert.deepEqual(
            result.after.map(entry => entry.id),
            ['b']
          );
        });

    for (const id of ['a', 'char-rp-a']) {
      /** Removed, words typed and saved, then Undo; `next` goes on from there. */
      const undone = async (next: NonNullable<Setup['then']>) => {
        const { forgetCastWithStorySession, restoreCastWithStorySession } =
          await import('@/lib/character/cast-remove');
        const lead = cast(id, 'Aldous', true);
        const result = await openStory({
          page,
          casts: [lead],
          active: id,
          draft: draftOf(lead),
          search: '',
          then: async (story, browser) => {
            const removed = forgetCastWithStorySession(id)!;
            story.edit({ setting: 'a night train' });
            await browser.rest();
            restoreCastWithStorySession(removed);
            await next(story, browser);
          },
        });
        return { result, after: record(result.after, id), before: record(result.before, id) };
      };

      it(`${page}: ${id} removed, words typed, Undo, one more edit: both reach the Cast`, async () => {
        const { after, before } = await undone(async (story, browser) => {
          story.edit({ tone: 'noir' });
          await browser.rest();
        });
        assert.deepEqual([after.setting, after.tone], ['a night train', 'noir']);
        assert.deepEqual(after.bio, before.bio);
      });

      it(`${page}: ${id} removed, words typed, Undo, changed on Cast: only what was typed goes over it`, async () => {
        const { after } = await undone(async (story, browser) => {
          const { getCharacter, upsertCharacter } = await import('@/lib/character/os');
          const now = getCharacter(id)!;
          const newer = { ...now.bio!, personality: 'changed on Cast' };
          upsertCharacter({ ...now, bio: newer, customPersona: 'changed too' });
          story.edit({ tone: 'noir' });
          await browser.rest();
        });
        assert.deepEqual([after.setting, after.tone], ['a night train', 'noir']);
        assert.deepEqual([after.bio?.personality, after.customPersona], ['changed on Cast', 'changed too']);
      });

      it(`${page}: ${id} removed, words typed, Undo, a pause, one more edit: both reach the Cast`, async () => {
        const { after } = await undone(async (story, browser) => {
          await browser.rest();
          story.edit({ tone: 'noir' });
          await browser.leave('another page');
        });
        assert.deepEqual([after.setting, after.tone], ['a night train', 'noir']);
      });

      // Nothing is saved without a change, so words typed before Undo wait for the next one.
      for (const how of ['another page', 'the tab closed'] as const)
        it(`${page}: ${id} removed, words typed, Undo, ${how}: Story opened again has the Cast as Undo left it`, async () => {
          const { getCharacter } = await import('@/lib/character/os');
          let left: CharacterRecord | undefined;
          const { result, after } = await undone(async (_story, browser) => {
            left = structuredClone(getCharacter(id));
            await browser.leave(how);
          });
          assert.deepEqual(after, left);
          assertStoryOn(result, after);
        });
    }
  }
});
