/**
 * An answer that takes a while (a suggested line, reply or narration, a photo's pose, a photo of
 * the place) and what you did meanwhile. The real Short hooks and the real card, run by React with
 * its effects on a page that has no elements: each component is called where it would be drawn,
 * and its controls are used through their props. Only the answers themselves are stand-ins.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useState, type ComponentProps, type ReactNode } from 'react';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSettingsCache,
  saveSharedSettings,
  saveToolSettings,
} from '../../lib/settings/cache';
import { removeBrowserKey, resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import { clearSystemTrayMessages, getSystemTrayMessages, rememberToastPreference } from '../../lib/app/system-tray-messages';
import { createBlankCharacter, upsertCharacter } from '../../lib/character/os';
import type { DaySlot, DaySlotId } from '../../lib/day/planner';
import type { RoleplayStoryBeat } from '../../lib/story/roleplay';

/** The answer the test holds back. */
let answer: PromiseWithResolvers<unknown>;
const wait = () => answer.promise;

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});
mock.module('../../lib/audio/spoken-line-context', {
  namedExports: { suggestLineForActiveCast: wait, activeCastHasVoice: () => false },
});
mock.module('../../lib/pose/library-import', {
  namedExports: { readPoseFromPhoto: wait, savePhotoPoseToLibrary: () => ({ key: '' }) },
});
mock.module('../../lib/location/empty-photo-client', {
  namedExports: {
    emptyPlacePhoto: async () => ({ photo: String(await wait()), emptied: false }),
  },
});
mock.module('../../lib/comfyui/image-upload', {
  namedExports: { uploadComfyInputImage: async () => ({ name: 'place.png' }) },
});

/* eslint-disable @typescript-eslint/no-explicit-any -- walks element trees of any component */
type Element = { type: any; key: string | null; props: any };

function elements(node: ReactNode, found: Element[] = []): Element[] {
  if (Array.isArray(node)) node.forEach(child => elements(child, found));
  else if (node && typeof node === 'object' && 'props' in node) {
    const element = node as unknown as Element;
    found.push(element);
    elements(element.props.children, found);
  }
  return found;
}

type Page = ReturnType<
  typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration
>;
let usePage: typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
let createRoot: typeof import('react-dom/client').createRoot;
let Editor: any;
let StorySheet: any;
let drawn: any[];

/** The page as last drawn: its hooks, and what each of the card's fields drew. */
let page: Page;
const show = (vm: Page) => void (page = vm);
const trees = new Map<any, Element[]>();
let root: ReturnType<typeof createRoot> | null = null;

/** Calls a component where it would be drawn, and its own components that matter here in turn. */
function Drawn({ of, props }: { of: any; props: any }): ReactNode {
  const found = elements(of(props));
  trees.set(of, found);
  return found
    .filter(element => drawn.includes(element.type))
    .map((element, index) =>
      createElement(Drawn, {
        key: `${index}:${element.key ?? ''}`,
        of: element.type,
        props: element.props,
      } as ComponentProps<typeof Drawn>)
    );
}

function Probe({ variant, slotId }: { variant: 'day' | 'scene'; slotId: DaySlotId | null }) {
  const vm = usePage(variant);
  show(vm);
  const slot = vm.slots.find(entry => entry.id === slotId) ?? vm.slots[0]!;
  if (!slotId || !vm.mounted) return null;
  return createElement(Drawn, {
    of: Editor,
    props: {
      slot,
      slots: vm.slots,
      stills: vm.stills,
      character: vm.character,
      dayMood: 'everyday',
      updateSlot: vm.updateSlot,
      clothingSummary: '',
      renderClothingPicker: () => null,
    },
  });
}

/** Story's scene sheet, its saves kept as the page keeps them. */
let beat: RoleplayStoryBeat;
function StoryProbe({ shown }: { shown: boolean }) {
  const [narration, setNarration] = useState<string | undefined>('Old story.');
  const now = { id: 'b1', at: 1, title: 'Tea', blurb: 'Makes tea.', narration };
  keepBeat(now as RoleplayStoryBeat);
  if (!shown) return null;
  const edit = {
    saveBeatNarration: (_: unknown, next: string) => setNarration(next || undefined),
  };
  return createElement(Drawn, {
    of: StorySheet,
    props: { open: true, onClose() {}, beat, index: 0, busy: false, textLocked: false, edit },
  });
}
const keepBeat = (now: RoleplayStoryBeat) => void (beat = now);

const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));

const open = (slotId: DaySlotId | null, variant: 'day' | 'scene' = 'day') =>
  draw(createElement(Probe, { variant, slotId }));

async function draw(what: ReactNode) {
  if (!root) {
    const container = Object.assign(new EventTarget(), {
      nodeType: 1,
      nodeName: 'DIV',
      tagName: 'DIV',
      namespaceURI: 'http://www.w3.org/1999/xhtml',
      ownerDocument: document,
    });
    root = createRoot(container as never);
  }
  await act(async () => root!.render(what));
  await settle();
}

async function leave() {
  await act(async () => root?.unmount());
  root = null;
}

const control = (testId: string) =>
  [...trees.values()].flat().find(({ props }) => (props.testId ?? props['data-testid']) === testId)!
    .props;
const press = (testId: string) => act(async () => control(testId).onClick());
const pick = (testId: string) =>
  act(async () => control(testId).onChange({ target: { files: [new File(['x'], 'photo.png')] } }));
const cardLines = () =>
  [...(trees.get(Editor) ?? [])]
    .filter(({ props }) => props.role === 'status')
    .map(({ props }) => String(props.children));
const notices = () => getSystemTrayMessages().map(message => message.text);
const answered = async (value: unknown) => {
  await act(async () => answer.resolve(value));
  await settle();
};

const day = () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
const stored = (id: DaySlotId) => day().slots?.find(slot => slot.id === id);

const POSE = {
  aspect: 0.75,
  people: [Array.from({ length: 18 }, (_, i) => ({ x: 0.4 + i / 100, y: i / 20 }))],
};

type Field = {
  name: string;
  word: string;
  ask: () => Promise<void>;
  value: unknown;
  /** What the moment then holds, and the same field changed by you meanwhile. */
  read: (slot: DaySlot | undefined) => unknown;
  landed: unknown;
  mine: Partial<DaySlot>;
};

const FIELDS: Field[] = [
  {
    name: 'suggest line',
    word: 'line',
    ask: () => press('day-slot-line-suggest'),
    value: 'New words.',
    read: slot => slot?.line,
    landed: 'New words.',
    mine: { line: 'My words.' },
  },
  {
    name: 'suggest reply',
    word: 'reply',
    ask: () => press('day-slot-line-suggest-reply'),
    value: 'New answer.',
    read: slot => slot?.replyLine,
    landed: 'New answer.',
    mine: { replyLine: 'My answer.' },
  },
  {
    name: 'suggest narration',
    word: 'narration',
    ask: () => press('day-slot-narration-suggest'),
    value: 'New story.',
    read: slot => slot?.narration,
    landed: 'New story.',
    mine: { narration: 'My story.' },
  },
  {
    name: 'pose from a photo',
    word: 'pose',
    ask: () => pick('day-slot-pose-preview-photo-input'),
    value: POSE,
    read: slot => slot?.posePhoto?.people.length ?? slot?.poseLayout,
    landed: 1,
    mine: { poseLayout: 'sit' },
  },
  {
    name: 'photo of the place',
    word: 'place',
    ask: () => pick('day-slot-setting-photo-input'),
    value: 'place.png',
    read: slot => (slot?.locationId === 'my-place' ? 'mine' : Boolean(slot?.locationId)),
    landed: true,
    mine: { locationId: 'my-place' },
  },
];

const seed = (extra: Record<string, unknown> = {}) => {
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-a' });
  saveToolSettings('day', {
    ...DEFAULT_DAY_TOOL_CACHE,
    dayLength: 3,
    slots: [
      { id: 'morning', label: 'Morning', sceneHints: 'makes tea' },
      { id: 'afternoon', label: 'Afternoon', sceneHints: 'reads' },
      { id: 'night', label: 'Night', sceneHints: 'looks out', location: 'attic', line: 'Hello.' },
    ],
    ...extra,
  } as never);
};
/** The settings can't be read just now: all of them, or only the tools'. */
const vanish = (which: 'all' | 'tools') => {
  if (which === 'tools') saveSettingsCache({ ...loadSettingsCache(), tools: {} });
  else
    for (const part of ['', '-tools', '-plugins', '-maps'])
      removeBrowserKey(`comfy-prompt-tool-settings${part}-v1`);
};
/** A still makes the Short its Cast's: it is put away when another Cast is picked. */
const STILL = {
  stills: [{ slotId: 'morning', status: 'completed', promptId: 'p1', imageUrl: '/one.png' }],
  stillsCharacterId: 'cast-a',
};

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view: any = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/day', search: '', href: 'http://localhost/day' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  view.window = view;
  view.document = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: view.document });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // An open channel to other tabs would keep the test process running.
  Object.assign(globalThis, { BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  // What a Cast change does to the stored Short, as the app has it.
  await import('../../lib/play/features');
  ({ createRoot } = await import('react-dom/client'));
  usePage = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  Editor = (await import('../../components/day-planner/DaySlotEditor')).default;
  StorySheet = (await import('../../components/roleplay/sections/StoryBeatSheet')).default;
  drawn = [
    (await import('../../components/SpokenLineField')).default,
    (await import('../../components/NarrationField')).default,
    (await import('../../components/day-planner/SettingPhotoField')).default,
    (await import('../../components/day-planner/DaySlotPosePreview')).default,
    (await import('../../components/pose/PosePreview')).default,
  ];
});

describe('an answer that takes a while goes onto its own moment', () => {
  beforeEach(async () => {
    await leave();
    window.localStorage.clear();
    resetBrowserStorageCache();
    clearSystemTrayMessages();
    trees.clear();
    answer = Promise.withResolvers();
  });
  after(leave);

  for (const field of FIELDS) {
    describe(field.name, () => {
      it('nothing changed: it lands', async () => {
        seed();
        await open('night');
        await field.ask();
        await answered(field.value);
        assert.equal(field.read(stored('night')), field.landed);
        assert.equal(field.read(page.slots[2]), field.landed);
        assert.deepEqual([...cardLines(), ...notices()], []);
      });

      it('another moment and another field edited: both kept, and it lands', async () => {
        seed();
        await open('night');
        await field.ask();
        await act(async () => void page.updateSlot('morning', { sceneHints: 'makes coffee' }));
        await act(async () => void page.updateSlot('night', { lighting: 'candle' as never }));
        await settle();
        await answered(field.value);
        assert.equal(stored('morning')?.sceneHints, 'makes coffee');
        assert.equal(page.slots[0]?.sceneHints, 'makes coffee');
        assert.equal(field.read(stored('night')), field.landed);
      });

      it('an edit not saved yet: kept', async () => {
        seed();
        await open('night');
        await field.ask();
        await act(async () => {
          page.updateSlot('morning', { sceneHints: 'makes coffee' });
          assert.equal(stored('morning')?.sceneHints, 'makes tea');
          answer.resolve(field.value);
        });
        await settle();
        assert.equal(stored('morning')?.sceneHints, 'makes coffee');
        assert.equal(field.read(stored('night')), field.landed);
      });

      it('the same field changed: yours stays, and the card says so', async () => {
        seed();
        await open('night');
        await field.ask();
        await act(async () => void page.updateSlot('night', field.mine));
        await settle();
        const mine = field.read(stored('night'));
        await answered(field.value);
        assert.equal(field.read(stored('night')), mine);
        assert.notEqual(mine, field.landed);
        assert.deepEqual(cardLines(), [
          `The ${field.word} for Night was changed meanwhile, so the new one wasn’t used.`,
        ]);
      });

      it('the moment removed: it stays removed, and a line says so', async () => {
        seed();
        await open('night');
        await field.ask();
        await act(async () =>
          page.updateToolSettings({ slots: page.slots.slice(0, 2), dayLength: 2 as never })
        );
        await settle();
        await answered(field.value);
        assert.deepEqual(
          day().slots?.map(slot => slot.id),
          ['morning', 'afternoon']
        );
        assert.deepEqual(
          [...cardLines(), ...notices()],
          [`Night was removed or has changed, so its new ${field.word} wasn’t used.`]
        );
      });

      for (const [name, extra] of [
        ['with its stills', STILL],
        ['a plan only', {}],
      ] as const) {
        it(`the Cast changed (${name}): nothing written, and a line says so`, async () => {
          seed(extra);
          await open('night');
          await field.ask();
          await act(async () => page.updateShared({ activeCharacterId: 'cast-b' }));
          await settle();
          const theirs = JSON.stringify(day());
          await answered(field.value);
          assert.equal(JSON.stringify(day()), theirs);
          assert.deepEqual(
            [...cardLines(), ...notices()],
            [`Another Short is open now, so the new ${field.word} for Night wasn’t used.`]
          );
        });
      }

      for (const [name, stored] of [
        ['', true],
        [', a Short never stored', false],
      ] as const)
        it(`the Cast put down${name}: that isn’t settings that can’t be read`, async () => {
          upsertCharacter({ ...createBlankCharacter('Mara'), id: 'cast-a' });
          seed(STILL);
          await open('night');
          await field.ask();
          if (!stored) vanish('tools');
          await act(async () => page.updateShared({ activeCharacterId: undefined }));
          await settle();
          await answered(field.value);
          assert.deepEqual(
            [...cardLines(), ...notices()],
            [`Another Short is open now, so the new ${field.word} for Night wasn’t used.`]
          );
        });

      for (const which of ['all', 'tools'] as const)
        for (const edit of [false, true])
          it(`${which} settings unread just then${edit ? ', an edit waiting' : ''}: the line says that, not that another Short is open`, async () => {
            upsertCharacter({ ...createBlankCharacter('Mara'), id: 'cast-a' });
            seed(STILL);
            await open('night');
            await field.ask();
            await act(async () => {
              vanish(which);
              if (edit) page.updateSlot('morning', { sceneHints: 'makes coffee' });
              answer.resolve(field.value);
            });
            await settle();
            assert.equal(stored('morning')?.sceneHints, edit ? 'makes coffee' : undefined);
            // (An edit saves the whole board: with the Cast still known, the answer lands on it.)
            const lands = edit && which === 'tools';
            assert.equal(field.read(stored('night')) === field.landed, lands);
            assert.deepEqual(
              [...cardLines(), ...notices()],
              lands ? [] : [
                `This Short couldn’t be read just now, so the new ${field.word} for Night wasn’t used.`,
              ]
            );
          });

      it('the page left: it lands on the stored Short, edits kept', async () => {
        seed(STILL);
        await open('night');
        await field.ask();
        await act(async () => void page.updateSlot('morning', { sceneHints: 'makes coffee' }));
        await leave();
        await answered(field.value);
        assert.equal(field.read(stored('night')), field.landed);
        assert.equal(stored('morning')?.sceneHints, 'makes coffee');
        assert.equal(day().stillsCharacterId, 'cast-a');
        assert.deepEqual(notices(), []);
      });

      it('the page left and another Cast picked: nothing written, whatever the mark says', async () => {
        for (const extra of [STILL, {}]) {
          answer = Promise.withResolvers();
          clearSystemTrayMessages();
          seed(extra);
          await open('night');
          await field.ask();
          await leave();
          // Their board now, with the first Cast's mark written on it late (or none).
          seed(extra);
          saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-b' });
          const theirs = JSON.stringify(day());
          await answered(field.value);
          assert.equal(JSON.stringify(day()), theirs);
          assert.deepEqual(notices(), [
            `Another Short is open now, so the new ${field.word} for Night wasn’t used.`,
          ]);
        }
      });

      it('the page left and another Short stored: nothing written, a notice says so', async () => {
        seed({ shortLink: { scriptId: 'one', castId: 'cast-a', fingerprint: '', syncedAt: 1 } });
        await open('night');
        await field.ask();
        await leave();
        seed({ shortLink: { scriptId: 'two', castId: 'cast-a', fingerprint: '', syncedAt: 1 } });
        const theirs = JSON.stringify(day());
        await answered(field.value);
        assert.equal(JSON.stringify(day()), theirs);
        assert.deepEqual(notices(), [
          `Another Short is open now, so the new ${field.word} for Night wasn’t used.`,
        ]);
      });
    });
  }

  it('the page left and opened again: the open page shows the answer', async () => {
    seed();
    await open('night');
    await press('day-slot-line-suggest');
    await leave();
    await open('night');
    // Past the half second in which a page keeps its own settings after an edit (its opening is one).
    await act(async () => void (await new Promise(done => setTimeout(done, 550))));
    await answered('New words.');
    assert.equal(page.slots[2]?.line, 'New words.');
  });

  describe('another Cast’s mark on the board', () => {
    const wrongMark = { ...STILL, stillsCharacterId: 'cast-b' } as never;
    const parked = { parkedDays: { 'cast-b': { at: 1, slots: [], stills: [] } } } as never;
    const mark = async (patch: never) => {
      await act(async () => page.updateToolSettings(patch));
      await settle();
    };

    for (const [name, extra] of [
      ['their Short put away', parked],
      ['none of theirs put away', {} as never],
    ] as const)
      it(`there at the press and untouched (${name}): it still lands`, async () => {
        seed(extra);
        await open('night');
        await mark(wrongMark);
        await press('day-slot-line-suggest');
        await answered('New words.');
        assert.equal(stored('night')?.line, 'New words.');
      });

    it('written meanwhile, their own Short not put away: it may be theirs, so not used', async () => {
      seed();
      await open('night');
      await press('day-slot-line-suggest');
      await mark(wrongMark);
      await answered('New words.');
      assert.equal(stored('night')?.line, 'Hello.');
      assert.equal(cardLines().length, 1);
    });

    it('written meanwhile by a late job, their Short put away: it lands', async () => {
      seed(parked);
      await open('night');
      await press('day-slot-line-suggest');
      await mark(wrongMark);
      await answered('New words.');
      assert.equal(stored('night')?.line, 'New words.');
    });
  });

  it('an edit and a Cast change not saved yet: the edit stays on the board it was made on', async () => {
    const theirs = { id: 'morning', label: 'Morning', sceneHints: 'waters plants' };
    seed({
      ...STILL,
      parkedDays: { 'cast-b': { at: 1, dayLength: 3, stills: STILL.stills, slots: [theirs] } },
    });
    await open('night');
    await act(async () => {
      page.updateSlot('morning', { sceneHints: 'makes coffee' });
      page.updateShared({ activeCharacterId: 'cast-b' });
      // The answer before either is saved, and the page left.
      assert.match(page.updateSlot('night', { line: 'New words.' }, true) ?? '', /^Another Short/);
      root!.unmount();
      root = null;
    });
    await settle();
    assert.equal(stored('morning')?.sceneHints, 'waters plants');
    assert.equal(stored('night')?.line, undefined);
    const away = day().parkedDays?.['cast-a']?.slots;
    assert.equal(away?.find(slot => slot.id === 'morning')?.sceneHints, 'makes coffee');
  });

  it('notices turned off: an unused answer is still said once the card is closed', async () => {
    seed();
    await open('night');
    rememberToastPreference(false);
    await press('day-slot-line-suggest');
    await act(async () => void page.updateSlot('night', { line: 'My words.' }));
    await open(null);
    await answered('New words.');
    assert.deepEqual(notices(), [
      'The line for Night was changed meanwhile, so the new one wasn’t used.',
    ]);
  });

  it('a plan replaced under the same moment: the answer is not used', async () => {
    seed();
    await open('night');
    await press('day-slot-line-suggest');
    const other = { id: 'night', label: 'Night', sceneHints: 'dances', location: 'pier' };
    await act(async () => page.updateToolSettings({ slots: [other as DaySlot] }));
    await settle();
    await answered('New words.');
    assert.equal(stored('night')?.line, undefined);
  });

  it('a short linked meanwhile: used for the same moment, not for another short’s', async () => {
    const shortLink = { scriptId: 'one', castId: 'cast-a', fingerprint: '', syncedAt: 1 };
    for (const [beat, line] of [
      ['reads', 'New words.'],
      ['dances', undefined],
    ] as const) {
      await leave();
      answer = Promise.withResolvers();
      seed({ shortLink: undefined });
      await open('afternoon');
      await press('day-slot-line-suggest');
      await leave();
      seed({ shortLink, slots: [{ id: 'afternoon', label: 'Afternoon', sceneHints: beat }] });
      await answered('New words.');
      assert.equal(stored('afternoon')?.line, line);
    }
  });

  it('photo of the place: the Setting typed meanwhile stays, an empty one gets the name', async () => {
    for (const typed of ['harbour steps', undefined]) {
      answer = Promise.withResolvers();
      seed();
      await open('morning');
      await pick('day-slot-setting-photo-input');
      if (typed) await act(async () => void page.updateSlot('morning', { location: typed }));
      await answered('place.png');
      assert.ok(stored('morning')?.locationId);
      assert.match(stored('morning')?.location ?? '', typed ? /^harbour steps$/ : /^Place from/);
      await leave();
    }
  });

  it('two edits before the page is drawn again are both kept', async () => {
    seed();
    await open(null);
    await act(async () => {
      page.updateSlot('morning', { sceneHints: 'makes coffee' });
      page.updateSlot('night', { sceneHints: 'sleeps' });
    });
    await settle();
    assert.equal(stored('morning')?.sceneHints, 'makes coffee');
    assert.equal(stored('night')?.sceneHints, 'sleeps');
  });

  describe('the narration box shows what is stored, so leaving it saves nothing old', () => {
    const box = (id = 'day-slot-narration') =>
      [...trees.values()].flat().find(({ props }) => props['data-testid'] === id && props.onBlur)!
        .props;
    const leaveBox = (id?: string) => act(async () => box(id).onBlur());
    const change = async (patch: Partial<DaySlot>) => {
      await act(async () => void page.updateSlot('night', patch));
      await settle();
    };

    it('Short: another Cast’s Short opened', async () => {
      seed({
        ...STILL,
        slots: [{ id: 'night', label: 'Night', sceneHints: 'x', narration: 'First story.' }],
        parkedDays: { 'cast-b': { at: 1, dayLength: 3, stills: [], slots: [{ id: 'night' }] } },
      });
      await open('night');
      assert.equal(box().value, 'First story.');
      await act(async () => page.updateShared({ activeCharacterId: 'cast-b' }));
      await settle();
      assert.equal(box().value, '');
      await leaveBox();
      await settle();
      assert.equal(stored('night')?.narration, undefined);
    });

    it('Short: an answer that landed after the card was opened again', async () => {
      seed();
      await open('night');
      await press('day-slot-narration-suggest');
      await open(null);
      await open('night');
      await answered('“New” story.');
      assert.equal(box().value, 'New story.');
      await leaveBox();
      await settle();
      assert.equal(page.slots[2]?.narration, 'New story.');
    });

    it('Short: your own newer one, after the answer was not used', async () => {
      seed();
      await open('night');
      await press('day-slot-narration-suggest');
      await change({ narration: 'My story.' });
      await answered('New story.');
      await leaveBox();
      await settle();
      assert.equal(stored('night')?.narration, 'My story.');
    });

    it('Short: words being typed stay, and are saved trimmed on leaving', async () => {
      seed();
      await open('night');
      await act(async () => box().onChange({ target: { value: ' Being  typed. ' } }));
      await change({ narration: 'From elsewhere.' });
      assert.equal(box().value, ' Being  typed. ');
      await leaveBox();
      await settle();
      assert.equal(box().value, 'Being typed.');
      assert.equal(stored('night')?.narration, 'Being typed.');
    });

    it('Shot: another Shot opened at the same time of day', async () => {
      const slot = (narration?: string) => ({ id: 'night', label: 'Night', narration }) as DaySlot;
      saveToolSettings('scene', {
        ...DEFAULT_SCENE_TOOL_CACHE,
        activeSceneId: 'one',
        slots: [slot('First story.')],
      } as never);
      await open('night', 'scene');
      assert.equal(box().value, 'First story.');
      await act(async () =>
        page.updateToolSettings({ activeSceneId: 'two', slots: [slot()] } as never)
      );
      await settle();
      await leaveBox();
      await settle();
      const now = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).slots?.[0];
      assert.equal(now?.narration, undefined);
    });

    it('Story: an answer that landed after the sheet was opened again', async () => {
      const show = (shown: boolean) => draw(createElement(StoryProbe, { shown }));
      await show(true);
      await press('story-beat-narration-suggest');
      await show(false);
      await show(true);
      assert.equal(box('story-beat-narration').value, 'Old story.');
      await answered('New story.');
      await leaveBox('story-beat-narration');
      assert.equal(beat.narration, 'New story.');
      assert.equal(box('story-beat-narration').value, 'New story.');
    });
  });

  describe('on Shot', () => {
    const shot = (id: string, hints: string) => ({
      id,
      castId: 'cast-a',
      name: id,
      slot: { id: 'night', label: 'Night', sceneHints: hints },
      takes: [],
      createdAt: 1,
      updatedAt: 1,
    });
    const openShot = async (ask = () => press('day-slot-line-suggest')) => {
      saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-a' });
      const scenes = [shot('one', 'looks out'), shot('two', 'sleeps')];
      saveToolSettings('scene', {
        ...DEFAULT_SCENE_TOOL_CACHE,
        scenes,
        activeSceneId: 'one',
        slots: [scenes[0]!.slot],
      } as never);
      await open('night', 'scene');
      // (A reply is asked for a line.)
      if (ask === FIELDS[1]!.ask) {
        await act(async () => void page.updateSlot('night', { line: 'Hello.' }));
        await settle();
      }
      await ask();
    };
    const working = () => loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).slots;

    it('its time of day and beat changed: both kept, and the line lands', async () => {
      await openShot();
      const slot = { ...page.slots[0]!, id: 'morning', label: 'Morning', sceneHints: 'wakes' };
      await act(async () => page.updateToolSettings({ slots: [slot as DaySlot] }));
      await settle();
      await answered('New words.');
      assert.equal(working()?.length, 1);
      assert.equal(working()?.[0]?.id, 'morning');
      assert.equal(working()?.[0]?.sceneHints, 'wakes');
      assert.equal(working()?.[0]?.line, 'New words.');
    });

    it('the settings unread just then, an edit waiting or not: the line says that', async () => {
      for (const edit of [false, true]) {
      await leave();
      answer = Promise.withResolvers();
      await openShot();
      vanish('all');
      if (edit) await act(async () => void page.updateSlot('night', { sceneHints: 'typed' }));
      await answered('New words.');
      assert.equal(working()?.[0]?.line, undefined);
      assert.deepEqual(cardLines(), [
        'This Shot couldn’t be read just now, so the new line for Night wasn’t used.',
      ]);
      }
    });

    for (const field of FIELDS)
      it(`the Cast put down, or no Shot open (${field.name}): that isn’t settings that can’t be read`, async () => {
        for (const change of [
          () => page.updateShared({ activeCharacterId: undefined }),
          () => page.updateToolSettings({ activeSceneId: undefined, scenes: [] } as never),
        ]) {
          await leave();
          clearSystemTrayMessages();
          answer = Promise.withResolvers();
          await openShot(field.ask);
          await act(async () => change());
          await settle();
          await answered(field.value);
          assert.deepEqual(
            [...cardLines(), ...notices()],
            [`Another Shot is open now, so the new ${field.word} for Night wasn’t used.`]
          );
        }
      });

    it('another Shot opened: nothing written, and the card says so', async () => {
      await openShot();
      await act(async () =>
        page.updateToolSettings({
          activeSceneId: 'two',
          slots: [shot('two', 'sleeps').slot],
        } as never)
      );
      await settle();
      await answered('New words.');
      assert.equal(working()?.[0]?.sceneHints, 'sleeps');
      assert.equal(working()?.[0]?.line, undefined);
      assert.deepEqual(cardLines(), [
        'Another Shot is open now, so the new line for Night wasn’t used.',
      ]);
    });
  });
});
