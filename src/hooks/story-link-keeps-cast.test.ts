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
type Clip = {
  characterId?: string;
  otherCastActive?: boolean;
  sessionActiveLoraIds?: string[];
  queueParamsBase?: { ipAdapterImageFilename?: string };
};
type StoryPage = 'desk' | 'phone';
type Setup = {
  page?: StoryPage;
  casts: CharacterRecord[];
  /** The Cast list loads a moment after the page. */
  castsLate?: boolean;
  active: string;
  draft?: Partial<RoleplayToolCache>;
  search: string;
  /** How long the clip writer takes to answer, when a scene of the draft waits for its clip. */
  writerMs?: number;
  /** What the person does once Story has opened and saved itself. */
  then?: (story: Opened) => void | Promise<void>;
};
type Result = {
  before: CharacterRecord[];
  after: CharacterRecord[];
  story: Opened;
  /** The draft as stored: what a reload, or another page, starts from. */
  stored: RoleplayToolCache;
  /** The active Cast as stored: the one the page goes over to when it reads the settings again. */
  storedActive: string | undefined;
  /** The clips Story queued. */
  clips: Clip[];
  /** Each saved story's scenes. */
  scenes: Record<string, RoleplayToolCache['story']>;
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
      useLayoutEffect: useEffect,
      useSyncExternalStore,
    },
  });

  const backend = { ...(await import('@/lib/engine/render-backend-status')) };
  mock.module('@/lib/engine/render-backend-status', {
    namedExports: { ...backend, useRenderBackend: () => ({ state: 'online' }) },
  });

  // Registers what a Cast change clears from the stored drafts, as the app does.
  await import('@/lib/play/features');
  const { useCachedSettings } = await import('./useCachedSettings');
  const { useRoleplayLookPackDeepLink } = await import('./useRoleplayLookPackDeepLink');
  const { useRoleplayLibraryPersist } = await import('./useRoleplayLibraryPersist');
  const { useDeskStoryCastPhoto, usePhoneStoryCastPhoto } =
    await import('./roleplay/useStoryCastPhoto');
  const { useRoleplayBeatQueueCore } = await import('./roleplay/useRoleplayBeatQueueCore');
  const { useRoleplayBeatQueuePart2 } = await import('./roleplay/useRoleplayBeatQueuePart2');
  const { useStorySessionGuard } = await import('./roleplay/useStorySessionGuard');
  const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('@/lib/play/settings');
  const { getCharacter, applyCharacterRecord, loadCharacters, saveCharacters } =
    await import('@/lib/character/os');
  const { loadSettingsCache, loadToolSettings, saveSharedSettings, saveToolSettings } =
    await import('@/lib/settings/cache');
  const { loadRoleplayLibrary } = await import('@/lib/story/roleplay-library');
  const { resetBrowserStorageCache } = await import('@/lib/storage/browser-storage');

  /**
   * Story's wiring without the parts that draw: desk (useRoleplayToolOrchestration) and phone
   * (useMobilePlayToolOrchestrationCore), which saves after the link and fills the photo its own way.
   */
  let clips: Clip[] = [];
  const actions = {
    sendComfyUi: async (_p: string, _n: unknown, _s: unknown, sent: Clip) => {
      clips.push(sent);
      return `job-${clips.length}`;
    },
  };
  const setError = () => undefined;
  const useStory = (page: StoryPage): Opened => {
    const settings = useCachedSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    const { mounted, shared, toolSettings, updateShared } = settings;
    const storyRef = useRef(toolSettings.story ?? []) as { current: RoleplayToolCache['story'] };
    useEffect(() => {
      storyRef.current = toolSettings.story ?? [];
    }, [toolSettings.story]);
    const { updateToolSettings, sessionRef } = useStorySessionGuard({
      activeSessionId: toolSettings.activeSessionId,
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
    const queue = {
      storyRef,
      sessionRef,
      toolSettings,
      updateToolSettings,
      shared,
      actions,
      playAs: toolSettings.playAs ?? 'text',
      referenceImageUrl: '',
      isolateSubject: true,
      referenceImageFilename: '',
      autoQueue: toolSettings.autoQueue === true,
      beatOutput: toolSettings.beatOutput ?? 'still',
      content: 'pg13',
      setError,
    } as unknown as Parameters<typeof useRoleplayBeatQueueCore>[0];
    useRoleplayBeatQueuePart2(queue, useRoleplayBeatQueueCore(queue));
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
    const originalFetch = globalThis.fetch;
    clips = [];
    globalThis.fetch = (async (input: unknown) => {
      if (!String(input).endsWith('/api/video-prompt')) return Response.json({});
      await new Promise(resolve => setTimeout(resolve, setup.writerMs ?? 0));
      return Response.json({ prompt: 'She turns to the window.' });
    }) as typeof fetch;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
    resetBrowserStorageCache();
    try {
      if (!setup.castsLate) saveCharacters(setup.casts);
      saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: setup.active });
      if (setup.draft) {
        saveToolSettings('roleplay', { ...DEFAULT_ROLEPLAY_TOOL_CACHE, ...setup.draft });
      }
      const atStart = structuredClone(loadCharacters());
      slots = [];
      dirty = true;
      let story!: Opened;
      const settle = async () => {
        // Until nothing has changed for three times the autosave's wait, and for enough turns that
        // a busy machine cannot use that time up in one of them.
        let quietSince = Date.now();
        const giveUp = quietSince + 5_000;
        for (let turns = 0; turns < 40 || Date.now() - quietSince < 140; turns += 1) {
          assert.ok(Date.now() < giveUp, 'Story never comes to rest');
          if (dirty) {
            dirty = false;
            at = 0;
            effects = [];
            // eslint-disable-next-line react-hooks/rules-of-hooks -- the stand-in's render
            story = useStory(setup.page ?? 'desk');
            for (const effect of effects) effect();
            quietSince = Date.now();
            turns = 0;
          }
          await new Promise(resolve => setTimeout(resolve, 1));
        }
      };
      if (setup.castsLate) setTimeout(() => saveCharacters(setup.casts), 10);
      await settle();
      if (setup.then) {
        await setup.then(story);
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
        storedActive: loadSettingsCache().shared.activeCharacterId,
        scenes: Object.fromEntries(
          loadRoleplayLibrary().map(entry => [entry.id, entry.snapshot.story])
        ),
        clips,
      };
    } finally {
      globalThis.fetch = originalFetch;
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
  assert.equal(result.storedActive, of.id);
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

describe('a clip Story makes by itself changes no Cast, and stays with its own story (#742)', () => {
  /** Clips are made by themselves, and this scene has none yet. */
  const waiting = (of: CharacterRecord): Partial<RoleplayToolCache> => ({
    ...draftOf(of),
    autoQueue: true,
    beatOutput: 'clip',
    story: [
      {
        id: `beat-${of.id}`,
        at: 1,
        title: 'At the window',
        blurb: 'A walk to the window.',
        prompt: 'A person walks to a window.',
      },
    ],
  });
  const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const casts = (clips: Clip[]) => clips.map(clip => clip.characterId);

  for (const page of ['desk', 'phone'] as const) {
    for (const prefix of ['', 'char-rp-']) {
      // The page reads other changes again 2 s after its own: a slower writer switched it over.
      for (const writerMs of [0, 2_300]) {
        it(`${page}, ${prefix || 'plain'} id, the writer takes ${writerMs} ms: a link starts no clip of the story before it`, async () => {
          const active = cast(`${prefix}a`, 'Aldous', true);
          const linked = cast(`${prefix}b`, 'Briony', true);
          const result = await openStory({
            page,
            casts: [active, linked],
            active: active.id,
            draft: waiting(active),
            search: `?character=${linked.id}`,
            writerMs,
            then: () => pause(writerMs + 200),
          });
          assertStoryOn(result, linked);
          assert.deepEqual(result.after, result.before);
          assert.deepEqual(result.clips, []);
          const [scene] = result.scenes[sessionOf(active.id)]!;
          assert.equal(scene!.clipStatus, undefined, 'its scene still waits');
        });
      }
    }

    it(`${page}: nor before the linked Cast has loaded`, async () => {
      const [a, b] = [cast('a', 'Aldous', true), cast('b', 'Briony', true)];
      const result = await openStory({
        page,
        casts: [a, b],
        castsLate: true,
        active: 'a',
        draft: waiting(a),
        search: '?character=b',
      });
      assertStoryOn(result, b);
      assert.deepEqual(result.clips, []);
    });

    it(`${page}: the waiting clip is made when its own story is open again`, async () => {
      const [a, b] = [cast('a', 'Aldous', true), cast('b', 'Briony', true)];
      const result = await openStory({
        page,
        casts: [a, b],
        active: 'a',
        draft: waiting(a),
        search: '?character=b',
        then: async story => {
          story.setActive('a');
          await pause(200);
        },
      });
      assertStoryOn(result, a);
      assert.deepEqual(casts(result.clips), ['a']);
      assert.equal(result.stored.story![0]!.clipPromptId, 'job-1');
    });

    it(`${page}: a bible changed on the Cast page is kept, not Story’s older copy`, async () => {
      const active = cast('a', 'Aldous', true);
      const older = {
        bio: { ...active.bio!, name: 'Al', look: 'an older coat', personality: 'an older text' },
        customPersona: 'an older persona',
        setting: 'an older place',
      };
      for (const search of ['', '?character=a']) {
        const result = await openStory({
          page,
          casts: [active],
          active: 'a',
          draft: { ...waiting(active), ...older },
          search,
        });
        assert.deepEqual(casts(result.clips), ['a']);
        assert.deepEqual(result.after, result.before);
      }
    });

    it(`${page}: another Cast picked while the clip is written`, async () => {
      const plate = withPlate(cast('b', 'Briony', true));
      const other = {
        ...plate,
        ipAdapter: { imageFilename: plateOf('b') },
        loraLibraryIds: ['lora-b'],
      };
      const active = cast('a', 'Aldous', true);
      const result = await openStory({
        page,
        casts: [active, other],
        active: 'a',
        draft: waiting(active),
        search: '',
        writerMs: 2_500,
        then: async story => {
          story.setActive('b');
          await pause(2_700);
        },
      });
      assertStoryOn(result, other);
      assert.deepEqual(result.after, result.before);
      // Sent as its own Cast's, with nothing of the one now active.
      assert.equal(result.clips.length, 1);
      const [clip] = result.clips;
      assert.equal(clip!.characterId, 'a');
      assert.equal(clip!.otherCastActive, true);
      assert.deepEqual(clip!.sessionActiveLoraIds, []);
      assert.equal(clip!.queueParamsBase?.ipAdapterImageFilename, undefined);
      // On its own scene, not in the story on screen.
      const [scene] = result.scenes[sessionOf('a')]!;
      assert.equal(scene!.clipPromptId, 'job-1');
      assert.equal(scene!.clipStatus, 'queued');
      assert.ok(!JSON.stringify(result.stored.story ?? []).includes('job-1'));
    });
  }

  it('a story with no Cast yet still gets one, and leaves the active Cast alone', async () => {
    const active = cast('a', 'Aldous', true);
    const { castForStoryQueue } = await import('@/lib/story/roleplay-library');
    let made: CharacterRecord | undefined;
    const result = await openStory({
      casts: [active],
      active: 'a',
      search: '',
      then: () => {
        made = castForStoryQueue({
          ...waiting(cast('char-rp-new', 'Corin', true)),
        } as RoleplayToolCache);
      },
    });
    assert.equal(made?.id, 'char-rp-new');
    assert.equal(record(result.after, 'char-rp-new').bio?.personality, 'Corin counts twice');
    assert.deepEqual(record(result.after, 'a'), record(result.before, 'a'));
    assert.equal(result.storedActive, 'a');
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
