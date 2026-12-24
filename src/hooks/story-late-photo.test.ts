/**
 * #741: a photo's cut-out takes a while, and the person can change Casts meanwhile. It went into
 * whichever story was open when it was done. Story's own hooks run here (settings, session guard,
 * autosave, link, photo) on a small stand-in for React, as in story-link-keeps-cast.test.ts, with
 * the cut-out itself held back until the test lets it finish.
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import type { CharacterRecord } from '@/lib/character/os';
import type { RoleplayToolCache } from '@/lib/play/settings';
import type { RoleplayLibrarySession } from '@/lib/story/roleplay-library';

type Deps = readonly unknown[] | undefined;
type Slot = {
  value?: unknown;
  deps?: Deps;
  cleanup?: (() => void) | void;
  set?: (next: unknown) => void;
};
type Page = 'desk' | 'phone';
type Cutout = { finish: () => void; fail: () => void };
type Story = {
  draft: () => RoleplayToolCache;
  stored: () => RoleplayToolCache;
  saved: (sessionId: string) => RoleplayLibrarySession | null;
  edit: (patch: Partial<RoleplayToolCache>) => void;
  switchTo: (id: string) => Promise<void>;
  /** Desk: a photo the person picks. */
  pick: (url: string) => void;
  /** Desk: Clear. */
  clear: () => void;
  forget: (sessionId: string) => void;
  /** Branch from the first scene, saved under its own id; the story open stays open. */
  branch: (sessionId: string) => void;
  close: () => void;
  settle: () => Promise<void>;
  cutouts: Cutout[];
  /** The addresses pictures were kept under, in order. */
  kept: { mediaId: string; name: string; madeFrom?: string }[];
  imported: { name: string; characterId?: string; madeFromUrl?: string }[];
  toasts: string[];
  error: () => string | null;
  preview: () => string | null;
};

/** Story's waits are cut to a twentieth (its autosave is 900 ms). */
const FASTER = 20;
let openStory: (
  setup: { page: Page; casts: CharacterRecord[]; draft: Partial<RoleplayToolCache> },
  run: (story: Story) => Promise<void>
) => Promise<void>;

before(async () => {
  let slots: Slot[] = [];
  let at = 0;
  let effects: (() => void)[] = [];
  let dirty = false;
  const same = (a: Deps, b: Deps) =>
    Boolean(a && b) && a!.length === b!.length && a!.every((value, i) => Object.is(value, b![i]));
  const slot = () => (slots[at] ??= {}) && slots[at++]!;
  const useRef = (value: unknown) => (slot().value ??= { current: value });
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

  let cutouts: Cutout[] = [];
  let kept: Story['kept'] = [];
  let imported: Story['imported'] = [];
  let toasts: string[] = [];
  const replace = async (path: string, exports: Record<string, unknown>) => {
    const real = (await import(path)) as Record<string, unknown>;
    mock.module(path, { namedExports: { ...real, ...exports } });
  };
  await replace('../lib/edit/isolate-subject', {
    loadImageBlobFromUrls: async (urls: string[], used?: (url: string) => void) => {
      used?.(urls[0]!);
      return new Blob(['photo'], { type: 'image/png' });
    },
    isolateSubjectOnWhite: (_file: File, name: string) =>
      new Promise<File>((resolve, reject) =>
        cutouts.push({
          finish: () => resolve(new File(['cut'], `cut-${name}`, { type: 'image/png' })),
          fail: () => reject(new Error('No matte.')),
        })
      ),
  });
  await replace('../lib/queue/input-image', {
    resolveQueueInputImage: async (input: { filename: string }) => ({
      filename: `up-${input.filename}`,
    }),
  });
  await replace('../lib/gallery/media-client', {
    persistOwnedPlateImage: async (input: {
      mediaId: string;
      filename: string;
      madeFrom?: string;
    }) => {
      kept.push({ mediaId: input.mediaId, name: input.filename, madeFrom: input.madeFrom });
      return `/api/gallery/media/${input.mediaId}?variant=original&v=${kept.length}`;
    },
  });
  await replace('../lib/gallery/local-import', {
    importLocalImagesToGallery: async (
      files: File[],
      options: { characterId?: string; madeFromUrl?: string } = {}
    ) => {
      imported.push(...files.map(file => ({ name: file.name, ...options })));
      return { imported: files.length, failed: 0, errors: [], entries: [] };
    },
  });
  await replace('../lib/app/toast', {
    pushAppToast: (input: { text: string }) => toasts.push(input.text),
  });

  // Registers what a Cast change clears from the stored drafts, as the app does.
  await import('@/lib/play/features');
  const { useCachedSettings } = await import('./useCachedSettings');
  const { useRoleplayLookPackDeepLink } = await import('./useRoleplayLookPackDeepLink');
  const { useRoleplayLibraryPersist } = await import('./useRoleplayLibraryPersist');
  const { useRoleplayReferenceImage } = await import('./useRoleplayReferenceImage');
  const { usePhonePhotoCutout } = await import('./roleplay/usePhonePhotoCutout');
  const { useDeskStoryCastPhoto, usePhoneStoryCastPhoto } =
    await import('./roleplay/useStoryCastPhoto');
  const { useStorySessionGuard } = await import('./roleplay/useStorySessionGuard');
  const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('@/lib/play/settings');
  const { getCharacter, applyCharacterRecord, saveCharacters } =
    await import('@/lib/character/os');
  const {
    branchRoleplayStory,
    deleteRoleplayLibrarySession,
    getRoleplayLibrarySession,
    persistRoleplayLibraryFromCache,
  } = await import('@/lib/story/roleplay-library');
  const { loadSettingsCache, loadToolSettings, saveSharedSettings, saveToolSettings } =
    await import('@/lib/settings/cache');
  const { resetBrowserStorageCache } = await import('@/lib/storage/browser-storage');

  /** Desk (useRoleplayToolOrchestration) and phone (useMobilePlayToolOrchestrationCore) wiring. */
  const useStory = (page: Page) => {
    const settings = useCachedSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    const { mounted, shared, toolSettings, updateShared } = settings;
    const [error, setError] = useState(null) as [string | null, (next: string | null) => void];
    const storyRef = useRef(toolSettings.story);
    const { updateToolSettings, ...guard } = useStorySessionGuard({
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
    });
    const photo = { ...guard, mounted, shared, toolSettings, updateToolSettings, setError };
    const casts = {
      mounted,
      activeCharacterId: shared.activeCharacterId,
      replacedCastRef,
      toolSettings,
      updateToolSettings,
    };
    /* eslint-disable react-hooks/rules-of-hooks -- one page per run: the order never changes */
    if (page === 'phone') {
      save();
      usePhoneStoryCastPhoto(casts);
      usePhonePhotoCutout({ ...photo, model: shared.model });
      return { settings, updateToolSettings, error, reference: null };
    }
    const reference = useRoleplayReferenceImage({ ...photo, story: [] });
    useDeskStoryCastPhoto(casts);
    /* eslint-enable react-hooks/rules-of-hooks */
    return { settings, updateToolSettings, error, reference };
  };

  openStory = async (setup, run) => {
    const browser = new Map<string, string>();
    const page = Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => browser.get(key) ?? null,
        setItem: (key: string, value: string) => browser.set(key, value),
        removeItem: (key: string) => browser.delete(key),
      },
      sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      setTimeout: (go: () => void, ms = 0) => setTimeout(go, ms / FASTER),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      location: { search: '', pathname: '/story', origin: 'http://app' },
    });
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
    resetBrowserStorageCache();
    [cutouts, kept, imported, toasts, slots] = [[], [], [], [], []];
    let open = true;
    try {
      saveCharacters(setup.casts);
      saveSharedSettings({
        ...loadSettingsCache().shared,
        activeCharacterId: setup.casts[0]!.id,
      });
      saveToolSettings('roleplay', { ...DEFAULT_ROLEPLAY_TOOL_CACHE, ...setup.draft });
      dirty = true;
      let now!: ReturnType<typeof useStory>;
      const settle = async () => {
        let quietSince = Date.now();
        const giveUp = quietSince + 5_000;
        for (let turns = 0; turns < 40 || Date.now() - quietSince < 140; turns += 1) {
          assert.ok(Date.now() < giveUp, 'Story never comes to rest');
          if (dirty && open) {
            dirty = false;
            at = 0;
            effects = [];
            // eslint-disable-next-line react-hooks/rules-of-hooks -- the stand-in's render
            now = useStory(setup.page);
            for (const effect of effects) effect();
            quietSince = Date.now();
            turns = 0;
          }
          await new Promise(resolve => setTimeout(resolve, 1));
        }
      };
      const close = () => {
        if (open) for (const own of slots) own.cleanup?.();
        open = false;
      };
      await settle();
      await run({
        draft: () => now.settings.toolSettings,
        stored: () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE),
        saved: getRoleplayLibrarySession,
        edit: patch => now.updateToolSettings(patch),
        switchTo: async id => {
          const record = applyCharacterRecord(getCharacter(id)!);
          if (open) now.settings.updateShared(record);
          else saveSharedSettings({ ...loadSettingsCache().shared, ...record });
          await settle();
        },
        pick: url => void now.reference!.applyReference({ imageUrl: url, filename: 'picked.png' }),
        clear: () => now.reference!.clearReference(),
        forget: deleteRoleplayLibrarySession,
        branch: sessionId => {
          const story = [{ id: 'one', at: 1, kind: 'plot' as const, title: 'One', blurb: 'One.' }];
          const cache = { ...now.settings.toolSettings, story };
          const branched = branchRoleplayStory(cache, 0)!;
          persistRoleplayLibraryFromCache({
            ...cache,
            ...branched.next,
            activeSessionId: sessionId,
          });
        },
        close,
        settle,
        cutouts,
        kept,
        imported,
        toasts,
        error: () => now.error,
        preview: () => now.reference?.displayReferenceUrl ?? null,
      });
      close();
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
      resetBrowserStorageCache();
    }
  };
});

const cast = (id: string, name: string, plate?: 'plate'): CharacterRecord => ({
  id,
  name,
  characterName: name,
  version: 1,
  updatedAt: 1000,
  descriptor: `${name}, seen in daylight`,
  bio: { name, look: `${name}’s coat`, personality: `${name} counts twice`, catchphrase: 'So.' },
  playAs: 'photo',
  ...(plate
    ? {
        reference: {
          originalUrl: `/plates/${id}.png`,
          originalFilename: `plate-${id}.png`,
          isolatedUrl: `/plates/${id}.png`,
          isolatedFilename: `plate-${id}.png`,
          isolated: true,
        },
      }
    : {}),
});

/** A's story, with a photo whose background is still there: Story cuts it out by itself. */
const uncut = (of: CharacterRecord): Partial<RoleplayToolCache> => ({
  activeSessionId: `cast-${of.id}`,
  characterName: of.name,
  bio: of.bio,
  playAs: 'photo',
  isolateSubject: true,
  referenceIsolated: false,
  referenceImageUrl: '/photos/holiday.png',
  referenceImageFilename: 'holiday.png',
  referenceOriginalUrl: '/photos/holiday.png',
  referenceOriginalFilename: 'holiday.png',
  referenceCharacterId: of.id,
});

const photoOf = (draft: RoleplayToolCache) => ({
  url: draft.referenceImageUrl || undefined,
  filename: draft.referenceImageFilename || undefined,
  isolated: draft.referenceIsolated === true,
});
const CUT = 'up-cut-holiday.png';
const [aldous, briony] = [cast('a', 'Aldous'), cast('b', 'Briony')];

for (const page of ['desk', 'phone'] as const) {
  describe(`${page} Story: a cut-out done after the Cast changed (#741)`, () => {
    for (const other of [briony, cast('b', 'Briony', 'plate')]) {
      const which = other.reference ? 'a Cast with a plate' : 'a Cast with no picture';
      it(`goes to its own story, not to ${which}`, async () => {
        await openStory({ page, casts: [aldous, other], draft: uncut(aldous) }, async story => {
          assert.equal(story.cutouts.length, 1);
          await story.switchTo('b');
          const opened = photoOf(story.stored());
          assert.equal(opened.filename, other.reference ? 'plate-b.png' : undefined);
          story.cutouts[0]!.finish();
          await story.settle();
          assert.equal(story.draft().activeSessionId, 'cast-b');
          assert.deepEqual(photoOf(story.draft()), opened);
          assert.deepEqual(photoOf(story.stored()), opened);
          assert.notEqual(story.saved('cast-b')?.snapshot.referenceImageFilename, CUT);
          // Its own file: the shared one is what the open story shows.
          const [file] = story.kept;
          assert.match(file!.mediaId, /^session-plate-story-late-./);
          assert.deepEqual(story.kept, [
            { mediaId: file!.mediaId, name: CUT, madeFrom: '/photos/holiday.png' },
          ]);
          const own = story.saved('cast-a')!.snapshot;
          assert.ok(own.referenceImageUrl?.includes(`/${file!.mediaId}?`));
          assert.equal(own.referenceImageFilename, CUT);
          assert.equal(own.referenceOriginalUrl, '/photos/holiday.png');
          assert.equal(own.referenceIsolated, true);
          assert.deepEqual([story.error(), story.toasts, story.imported], [null, [], []]);
        });
      });
    }

    it('a cut-out that fails leaves the open story alone, and is said', async () => {
      await openStory({ page, casts: [aldous, briony], draft: uncut(aldous) }, async story => {
        await story.switchTo('b');
        story.cutouts[0]!.fail();
        await story.settle();
        assert.equal(photoOf(story.stored()).filename, undefined);
        assert.equal(photoOf(story.draft()).filename, undefined);
        assert.equal(story.error(), null);
        assert.equal(story.toasts.length, 1);
        assert.match(story.toasts[0]!, /No matte\./);
        assert.ok(!story.kept.some(file => file.mediaId === 'session-plate-story'));
      });
    });

    for (const lead of [aldous, cast('a', 'Aldous', 'plate')]) {
      const which = lead.reference ? 'has a plate' : 'has no picture';
      it(`is there when its story is opened again (the Cast ${which})`, async () => {
        await openStory({ page, casts: [lead, briony], draft: uncut(lead) }, async story => {
          await story.switchTo('b');
          story.cutouts[0]!.finish();
          await story.settle();
          await story.switchTo('a');
          for (const draft of [story.draft(), story.stored()]) {
            assert.equal(draft.activeSessionId, 'cast-a');
            assert.equal(photoOf(draft).filename, CUT);
            assert.equal(photoOf(draft).isolated, true);
          }
          assert.equal(story.cutouts.length, 1, 'not made a second time');
        });
      });
    }

    it('a second late one for the same story: a branch of it keeps the first one’s picture', async () => {
      await openStory({ page, casts: [aldous, briony], draft: uncut(aldous) }, async story => {
        const late = async (photo: string) => {
          await story.switchTo('b');
          story.cutouts.at(-1)!.finish();
          await story.settle();
          const own = story.saved('cast-a')!.snapshot;
          assert.equal(own.referenceImageFilename, `up-cut-${photo}`);
          assert.ok(own.referenceImageUrl?.includes(`/${story.kept.at(-1)!.mediaId}?`));
          await story.switchTo('a');
          assert.equal(photoOf(story.stored()).filename, `up-cut-${photo}`);
        };
        await late('holiday.png');
        const first = photoOf(story.stored());
        story.branch('branch-of-a');
        story.edit({
          referenceImageUrl: '/photos/second.png',
          referenceImageFilename: 'second.png',
          referenceOriginalUrl: '/photos/second.png',
          referenceOriginalFilename: 'second.png',
          referenceIsolated: false,
        });
        await story.settle();
        assert.equal(story.cutouts.length, 2);
        await late('second.png');
        // The branch has the first one's address, and nothing was written there again.
        assert.deepEqual(photoOf(story.saved('branch-of-a')!.snapshot), first);
        assert.equal(new Set(story.kept.map(file => file.mediaId)).size, 2);
        assert.notEqual(photoOf(story.stored()).url, first.url);
      });
    });

    it('does not replace a photo picked for that story meanwhile', async () => {
      await openStory({ page, casts: [aldous, briony], draft: uncut(aldous) }, async story => {
        await story.switchTo('b');
        await story.switchTo('a');
        story.edit({
          referenceImageUrl: '/photos/newer.png',
          referenceImageFilename: 'newer.png',
          referenceOriginalUrl: '/photos/newer.png',
          referenceOriginalFilename: 'newer.png',
          referenceIsolated: true,
        });
        await story.settle();
        story.cutouts[0]!.finish();
        await story.settle();
        assert.equal(photoOf(story.stored()).filename, 'newer.png');
        assert.equal(photoOf(story.draft()).filename, 'newer.png');
      });
    });

    it('its story is gone: kept in the Gallery, and said', async () => {
      await openStory({ page, casts: [aldous, briony], draft: uncut(aldous) }, async story => {
        await story.switchTo('b');
        story.forget('cast-a');
        story.cutouts[0]!.finish();
        await story.settle();
        assert.equal(photoOf(story.stored()).filename, undefined);
        assert.equal(story.saved('cast-a'), null);
        assert.deepEqual(story.imported, [
          { name: 'cut-holiday.png', characterId: 'a', madeFromUrl: '/photos/holiday.png' },
        ]);
        assert.equal(story.toasts.length, 1);
        assert.match(story.toasts[0]!, /Gallery/);
      });
    });

    it('Story was closed, and the Cast changed on another page', async () => {
      await openStory({ page, casts: [aldous, briony], draft: uncut(aldous) }, async story => {
        story.close();
        await story.switchTo('b');
        story.cutouts[0]!.finish();
        await story.settle();
        // Still Aldous's story, until Story opens for Briony and saves it as his.
        const stored = story.stored();
        assert.equal(stored.activeSessionId, 'cast-a');
        assert.equal(photoOf(stored).filename, CUT);
        assert.equal(stored.referenceCharacterId, 'a');
      });
    });
  });

  describe(`${page} Story: nothing changed meanwhile`, () => {
    it('the cut-out goes into the open story, at the address it always had', async () => {
      await openStory({ page, casts: [aldous], draft: uncut(aldous) }, async story => {
        story.cutouts[0]!.finish();
        await story.settle();
        assert.deepEqual(
          story.kept.map(file => file.mediaId),
          ['session-plate-story']
        );
        for (const draft of [story.draft(), story.stored(), story.saved('cast-a')!.snapshot]) {
          assert.equal(photoOf(draft).filename, CUT);
          assert.equal(photoOf(draft).isolated, true);
        }
      });
    });

    it('a photo cleared meanwhile stays cleared', async () => {
      await openStory({ page, casts: [aldous], draft: uncut(aldous) }, async story => {
        story.edit({ playAs: 'text', referenceImageUrl: '', referenceImageFilename: '' });
        story.edit({ referenceOriginalUrl: '', referenceOriginalFilename: '' });
        await story.settle();
        story.cutouts[0]!.finish();
        await story.settle();
        assert.equal(photoOf(story.stored()).filename, undefined);
        assert.equal(story.stored().playAs, 'text');
      });
    });

    it('a new story gets its first id meanwhile: the same story', async () => {
      const draft = { ...uncut(aldous), referenceIsolated: true };
      await openStory({ page, casts: [aldous], draft }, async story => {
        story.edit({ activeSessionId: undefined, story: [], referenceIsolated: false });
        await story.settle();
        const sessionId = story.stored().activeSessionId;
        assert.ok(sessionId && sessionId !== 'cast-a', 'the autosave gave it an id');
        story.cutouts[0]!.finish();
        await story.settle();
        assert.equal(photoOf(story.stored()).filename, CUT);
        assert.equal(story.stored().activeSessionId, sessionId);
        assert.deepEqual(story.toasts, []);
      });
    });
  });
}

describe('desk Story: a photo the person picked', () => {
  it('its cut-out goes to the story it was picked for, and the other one never shows it', async () => {
    const draft = { ...uncut(aldous), referenceIsolated: true };
    await openStory({ page: 'desk', casts: [aldous, briony], draft }, async story => {
      story.pick('/photos/picked.png');
      await story.settle();
      assert.equal(story.preview(), '/photos/picked.png');
      await story.switchTo('b');
      assert.equal(story.preview(), '');
      story.cutouts[0]!.finish();
      await story.settle();
      assert.equal(story.preview(), '');
      assert.equal(photoOf(story.stored()).filename, undefined);
      assert.equal(
        story.saved('cast-a')!.snapshot.referenceImageFilename,
        'up-cut-picked.png'
      );
    });
  });

  it('Clear while it is cut out: it stays cleared, also in a story that played from text', async () => {
    const draft = { activeSessionId: 'cast-a', characterName: 'Aldous', playAs: 'text' as const };
    const cast = { ...aldous, playAs: 'text' as const };
    await openStory({ page: 'desk', casts: [cast, briony], draft }, async story => {
      const cleared = async () => {
        await story.settle();
        assert.equal(photoOf(story.stored()).filename, undefined);
        assert.equal(story.stored().playAs, 'text');
        assert.equal(story.preview(), '');
      };
      story.pick('/photos/picked.png');
      await story.settle();
      story.clear();
      story.cutouts[0]!.finish();
      await cleared();
      // One picked after that is used.
      story.pick('/photos/picked.png');
      await story.settle();
      story.cutouts[1]!.finish();
      await story.settle();
      assert.equal(photoOf(story.stored()).filename, 'up-cut-picked.png');
    });
  });

  it('a photo picked for the other story does not cancel it', async () => {
    await openStory({ page: 'desk', casts: [aldous, briony], draft: uncut(aldous) }, async story => {
      await story.switchTo('b');
      story.pick('/photos/picked.png');
      await story.settle();
      assert.equal(story.cutouts.length, 2);
      story.cutouts[1]!.finish();
      await story.settle();
      story.cutouts[0]!.finish();
      await story.settle();
      assert.equal(photoOf(story.stored()).filename, 'up-cut-picked.png');
      assert.equal(story.saved('cast-a')!.snapshot.referenceImageFilename, CUT);
    });
  });
});
