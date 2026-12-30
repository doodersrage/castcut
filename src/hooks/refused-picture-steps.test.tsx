/**
 * A picture step whose upload the server refuses stops and says why. The real steps, mounted:
 * Story's, Day's and Outfit's marks repair, Prepare
 * plate, and the Cast's reference sheet. Stand-ins: the server's answers, the queue, the wait for a
 * result, the marks check's reading. The upload is refused only when it names the picture, as the
 * server does; the words are the server's own, whatever they are. The first row of each pair is a
 * control: nothing refused. And a plate that is read from its second address names that one.
 * (Only strings and numbers are asserted on: a failing assert on a page node prints all of it.)
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect } from 'react';
import * as realQueue from '../lib/best-of-n/vision-queue';
import { createBlankCharacter, saveCharacters, type CharacterRecord } from '../lib/character/os';
import { loadComfyGallery, saveComfyGallery } from '../lib/gallery/comfyui-gallery';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';

type Props = Record<string, unknown>;
/** As much of a page as React needs. */
class FakeNode extends EventTarget {
  static all = new Set<FakeNode>();
  nodeType = 1;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  style = { setProperty() {} };
  options: FakeNode[] = [];
  nodeName: string;
  tagName: string;
  constructor(name = 'DIV') {
    super();
    this.nodeName = this.tagName = name.toUpperCase();
    FakeNode.all.add(this);
  }
  get ownerDocument() {
    return document;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  set textContent(_text: string) {
    this.childNodes = [];
  }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  contains() {
    return false;
  }
  appendChild(node: FakeNode) {
    return this.insertBefore(node, null);
  }
  insertBefore(node: FakeNode, next: FakeNode | null) {
    node.parentNode?.removeChild(node);
    const at = next ? this.childNodes.indexOf(next) : this.childNodes.length;
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: FakeNode) {
    this.childNodes = this.childNodes.filter(child => child !== node);
    node.parentNode = null;
    return node;
  }
}
const propsOf = (node: FakeNode) =>
  Object.entries(node).find(([key]) => key.startsWith('__reactProps$'))?.[1] as Props | undefined;
const onPage = () => [...FakeNode.all].filter(node => node.parentNode).map(node => propsOf(node));
const text = () =>
  onPage()
    .map(props => props?.children)
    .filter(children => typeof children === 'string')
    .join(' | ');

const address = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;
const PICTURE = address('the-picture.png');
const REFUSAL = 'Words the server chose for this refusal.';
let refuses = true;
let uploads: string[] = [];
let queued: string[] = [];
/** Addresses that no longer lead anywhere, and what each kept plate says it was made from. */
let gone: string[] = [];
let keptFrom: string[] = [];
const sendComfyUi = async (_prompt: string, _sport: unknown, _id: unknown, options: Props) => {
  queued.push(String(options.inputImageFilename));
  // A repair that never ends would run on for ever here.
  if (queued.length > 9) throw new Error('sent too often');
  return `job-${queued.length}`;
};
const actions = { sendComfyUi } as never;
mock.module('./usePromptResultActions', {
  namedExports: { usePromptResultActions: () => actions },
});
mock.module('../lib/best-of-n/vision-queue', {
  namedExports: {
    ...realQueue,
    waitForGalleryPromptIds: async (ids: string[]) =>
      ids.map(id => ({
        id,
        promptId: id,
        status: 'completed',
        images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
      })),
  },
});
/** Her glasses are missing on the picture, and there after a repair. */
mock.module('../lib/cast/marks-check-client', {
  namedExports: {
    checkStillMarks: async ({ imageUrl }: { imageUrl: string }) => ({
      reading: { glasses: !imageUrl.includes('the-picture'), tattoos: [] },
    }),
  },
});

const shared = { model: 'qwen-image-edit-2511', activeCharacterId: 'mia' } as never;
let cast: CharacterRecord;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 80))));
async function show(element: ReturnType<typeof createElement>) {
  root ??= createRoot(new FakeNode() as never);
  await act(async () => root!.render(element));
  await settle();
}
async function close() {
  await act(async () => root?.unmount());
  root = null;
}

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/', search: '', href: 'http://localhost/', origin: 'http://localhost' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: (name: string) => new FakeNode(name),
    createElementNS: (_ns: string, name: string) => new FakeNode(name),
    createTextNode: () => Object.assign(new FakeNode('#text'), { nodeType: 3 }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const raw = input instanceof Request ? input.url : String(input);
    const { pathname, search } = new URL(raw, 'http://localhost');
    if (gone.some(name => raw.includes(name))) return new Response('', { status: 404 });
    if (pathname === '/api/gallery/media/persist') {
      const form = init!.body as FormData;
      keptFrom.push(String(form.get('madeFromUrl')));
      return Response.json({ url: '/kept', originalUrl: '/kept' });
    }
    if (pathname === '/api/isolate-subject')
      return new Response('a cut-out', { headers: { 'content-type': 'image/png' } });
    if (pathname === '/api/comfyui/view')
      return new Response(`the bytes of ${search}`, { headers: { 'content-type': 'image/png' } });
    if (pathname === '/api/comfyui/upload') {
      const source = String((init!.body as FormData).get('sourceUrl') ?? 'no source named');
      uploads.push(source);
      if (refuses && source.includes('the-picture.png'))
        return Response.json({ error: REFUSAL, sourceRefused: 'held' }, { status: 409 });
      return Response.json({ name: `copy-${uploads.length}.png`, subfolder: '', type: 'input' });
    }
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
});
beforeEach(async () => {
  await close();
  FakeNode.all.clear();
  window.localStorage.clear();
  resetBrowserStorageCache();
  uploads = [];
  queued = [];
  gone = [];
  keptFrom = [];
  cast = {
    ...createBlankCharacter('Mia'),
    id: 'mia',
    marks: [{ id: 'm', what: 'round wire glasses', where: 'face' }],
    reference: { originalUrl: PICTURE, originalFilename: 'the-picture.png', isolateSubject: false },
  } as CharacterRecord;
  saveCharacters([cast]);
  saveComfyGallery([
    {
      id: 'take',
      promptId: 'take',
      prompt: 'a woman on a pier',
      status: 'completed',
      queuedAt: 1,
      completedAt: 2,
      images: [{ filename: 'the-picture.png', subfolder: '', type: 'output' }],
    },
  ] as never);
});
after(close);

const marksOnTake = () =>
  loadComfyGallery().find(entry => entry.id === 'take')?.playChecks?.marksMissing;

type Seen = { picture: string | undefined; said: string };
const REPAIRS: Record<string, () => Promise<Seen>> = {
  async "Story's marks repair"() {
    const { useStoryMarksCheck } = await import('./roleplay/useStoryMarksCheck');
    const beat = {
      id: 'a',
      at: 1,
      title: 'A pier',
      blurb: 'she waits',
      prompt: 'she waits',
      promptId: 'take',
      stillStatus: 'completed',
      imageUrl: PICTURE,
      poseMatch: { imageUrl: PICTURE, score: 0.9, expectedPeople: 1, detectedPeople: 1 },
    };
    const story = { current: [beat] as Props[] };
    const said: string[] = [];
    const options = {
      actions,
      shared,
      content: 'everyday',
      storyRef: story,
      updateToolSettings: (patch: { story: Props[] }) => void (story.current = patch.story),
    };
    function Host() {
      const toolSettings = { story: story.current };
      const { marksCheckStatus } = useStoryMarksCheck({ ...options, toolSettings } as never);
      useEffect(() => void (marksCheckStatus && said.push(marksCheckStatus)));
      return null;
    }
    await show(createElement(Host));
    const { imageUrl, marksCheck } = story.current[0]!;
    const note = (marksCheck as { note?: string } | undefined)?.note;
    assert.notEqual(note, '', 'not kept as looking right');
    return { picture: imageUrl as string, said: `${said.at(-1)} | ${note ?? ''}` };
  },
  async "Day's marks repair"() {
    const { useDayStillAfterChecks } = await import('./day-planner/useDayStillAfterChecks');
    const still = { slotId: 'morning', status: 'completed', imageUrl: PICTURE, promptId: 'take' };
    const stillsRef = { current: [] as (typeof still)[] };
    const said: string[] = [];
    const ctx = {
      actions,
      shared,
      busy: false,
      character: cast,
      mounted: true,
      plate: null,
      stillsRef,
      slots: [{ id: 'morning', label: 'Morning', sceneHints: 'she waits' }],
      poseGuideExpectRef: { current: {} },
      toolSettings: { dayMood: 'everyday' },
      updateToolSettings: () => undefined,
      autoReviewStills: true,
      wardrobeLabelFor: () => '',
      leadNoun: 'woman',
    };
    function Host({ stills }: { stills: (typeof still)[] }) {
      const answer = useDayStillAfterChecks({ ...ctx, stills } as never) as unknown as Props;
      const status = Object.values(answer).find(value => typeof value === 'string');
      useEffect(() => void (status && said.push(String(status))));
      return null;
    }
    await show(createElement(Host, { stills: [] }));
    stillsRef.current = [still];
    await show(createElement(Host, { stills: stillsRef.current }));
    return { picture: stillsRef.current[0]?.imageUrl, said: said.at(-1) ?? '' };
  },
  async "Outfit's marks repair"() {
    const { useFittingMarksCheck } = await import('./fitting-room/useFittingMarksCheck');
    let cards = [{ promptId: 'take', imageUrl: PICTURE, outfit: 'a shirt' }];
    const said: string[] = [];
    const input = {
      actions,
      shared,
      character: cast,
      setSaveStatus: (status: string) => said.push(status),
    };
    const checks: ReturnType<typeof useFittingMarksCheck>[] = [];
    function Host() {
      const now = useFittingMarksCheck(
        input as never,
        update => void (cards = update(cards as never) as never)
      );
      useEffect(() => void checks.push(now));
      return null;
    }
    await show(createElement(Host));
    await act(async () => checks.at(-1)!(cards[0]!));
    await settle();
    return { picture: cards[0]!.imageUrl, said: said.at(-1) ?? '' };
  },
};
for (const [what, run] of Object.entries(REPAIRS)) {
  describe(what, () => {
    it('control, nothing refused: repaired', async () => {
      refuses = false;
      const { picture } = await run();
      assert.equal(queued.length, 1);
      assert.match(String(picture), /job-1\.png/);
    });
    it('refused: the earlier picture stays, it says why, and no second pass', async () => {
      refuses = true;
      const { picture, said } = await run();
      assert.deepEqual(
        { picture, uploads: uploads.length, queued },
        { picture: PICTURE, uploads: 1, queued: [] }
      );
      assert.equal(said.includes(REFUSAL), true, `says why: ${said}`);
      assert.doesNotMatch(said, /look right|repaired/);
      assert.notEqual(marksOnTake(), '', 'not kept as looking right');
    });
  });
}

describe('Prepare plate, run for a look', () => {
  const run = async () => {
    const { default: Repair } = await import('../components/play/LookPlateMarksRepair');
    const { activeLook, getCharacter } = await import('../lib/character/os');
    const done: string[] = [];
    const onDone = (...answer: unknown[]) => void done.push(answer.map(String).join(': '));
    const lookId = activeLook(getCharacter('mia')!).id;
    await show(createElement(Repair, { characterId: 'mia', lookId, onDone }));
    return done;
  };
  it('control, nothing refused: sent to be edited', async () => {
    refuses = false;
    await run();
    assert.equal(queued.length, 1);
  });
  it('refused: the refusal is shown, not that ComfyUI may be off', async () => {
    refuses = true;
    const done = await run();
    assert.deepEqual(queued, []);
    assert.equal(done.length, 1);
    assert.match(done[0]!, /^failed: /);
    assert.equal(done[0]!.includes(REFUSAL), true, `says why: ${done[0]}`);
    assert.doesNotMatch(done[0]!, /is it running/);
  });
});

describe("the Cast's reference sheet", () => {
  const run = async () => {
    const { default: Sheet } = await import('../components/character/CastReferenceSheetSection');
    await show(createElement(Sheet, { character: cast, noun: 'woman' as never }));
    const make = onPage().find(props => props?.['data-testid'] === 'cast-reference-sheet-make');
    assert.equal(typeof make?.onClick, 'function', 'its button is on the page');
    await act(async () => (make!.onClick as () => void)());
    await settle();
  };
  it('control, nothing refused: its views are sent', async () => {
    refuses = false;
    await run();
    assert.equal(queued.length > 0, true);
  });
  it('refused: nothing is sent, and it says why', async () => {
    refuses = true;
    await run();
    assert.deepEqual({ uploads: uploads.length, queued }, { uploads: 1, queued: [] });
    assert.equal(text().includes(REFUSAL), true, `says why: ${text()}`);
    assert.doesNotMatch(text(), /is it running/);
  });
});

describe('a plate whose first address is gone, read from its second', () => {
  const GONE = '/api/gallery/media/an-older-plate?variant=original';
  /** Every upload and kept plate names the address that was read, and none the one that was gone. */
  const namesWhatWasRead = () => {
    assert.equal(keptFrom.length > 0 && uploads.length > 0, true, 'it was kept and uploaded');
    for (const from of [...keptFrom, ...uploads]) assert.match(from, /the-picture\.png/);
  };

  for (const isolate of [true, false]) {
    it(`Short's plate, ${isolate ? 'cut out' : 'as it is'}`, async () => {
      refuses = false;
      gone = ['an-older-plate'];
      const { useDayPlateIsolate } = await import('./day-planner/useDayPlateIsolate');
      const errors: string[] = [];
      const input = {
        mounted: true,
        basePlate: { imageUrl: GONE, filename: 'the-picture.png', source: 'cast' },
        toolSettings: { isolateSubject: false },
        updateToolSettings: () => undefined,
        updateSwitchesByHand: () => undefined,
        setError: (error: string | null) => void (error && errors.push(error)),
      };
      const plates: ReturnType<typeof useDayPlateIsolate>[] = [];
      function Host() {
        const now = useDayPlateIsolate(input as never);
        useEffect(() => void plates.push(now));
        return null;
      }
      await show(createElement(Host));
      await act(async () => plates.at(-1)!.applyIsolate({ isolate }));
      assert.deepEqual(errors, []);
      namesWhatWasRead();
    });
  }

  it("Story's plate on the phone", async () => {
    refuses = false;
    gone = ['an-older-plate'];
    const { saveToolSettings } = await import('../lib/settings/cache');
    const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('../lib/play/settings');
    saveToolSettings('roleplay', {
      ...DEFAULT_ROLEPLAY_TOOL_CACHE,
      playAs: 'photo',
      isolateSubject: true,
      referenceIsolated: false,
      referenceImageUrl: GONE,
      referenceImageFilename: 'the-picture.png',
      referenceOriginalUrl: GONE,
      referenceOriginalFilename: 'the-picture.png',
    });
    const { useMobilePlayToolOrchestrationCore } = await import(
      './mobile-play/useMobilePlayToolOrchestrationCore'
    );
    function Host() {
      useMobilePlayToolOrchestrationCore();
      return null;
    }
    await show(createElement(Host));
    await settle();
    namesWhatWasRead();
  });
});

describe('Keep in Outfit: the kept picture as the plate Short and Story start from', () => {
  const run = async () => {
    const { useFittingRoomQueuePart2 } = await import('./fitting-room/useFittingRoomQueuePart2');
    const { activeLook, getCharacter } = await import('../lib/character/os');
    const { getSystemTrayMessages } = await import('../lib/app/system-tray-messages');
    const lookId = activeLook(getCharacter('mia')!).id;
    const errors: string[] = [];
    const input = {
      actions,
      character: cast,
      shared: { ...(shared as object), activeLookId: lookId },
      toolSettings: {},
      setError: (error: string | null) => void (error && errors.push(error)),
      setSaveStatus: () => undefined,
      updateShared: () => undefined,
      updateToolSettings: () => undefined,
      setContinueDayHref: () => undefined,
      swipeKit: () => undefined,
      previewQueue: [],
      swipeDeck: [],
    };
    const core = { previewQueueBusyRef: { current: false }, kitPreviewsRef: { current: {} } };
    const hooks: ReturnType<typeof useFittingRoomQueuePart2>[] = [];
    function Host() {
      const now = useFittingRoomQueuePart2(
        input as never,
        core as never,
        { queueStandIn: async () => true } as never
      );
      useEffect(() => void hooks.push(now));
      return null;
    }
    await show(createElement(Host));
    const tryOn = {
      promptId: 'take',
      galleryEntryId: 'take',
      imageUrl: PICTURE,
      dressPlateKey: `a-key-${uploads.length}`,
      at: 1,
    };
    await act(async () => void hooks.at(-1)!.keepTryOn(tryOn as never));
    await settle();
    assert.deepEqual(errors, []);
    assert.equal(uploads.length, 1);
    return getSystemTrayMessages()
      .map(message => message.text)
      .join(' | ');
  };
  it('control, nothing refused: stored, and nothing said', async () => {
    refuses = false;
    const said = await run();
    assert.equal(said.includes('start from the kept picture'), false);
    const { loadDressPlates } = await import('../lib/day/dress-plate-store');
    assert.equal(loadDressPlates().length, 1);
  });
  it('refused: it says so, and why', async () => {
    refuses = true;
    const said = await run();
    assert.equal(said.includes(REFUSAL), true, `says why: ${said}`);
    const { loadDressPlates } = await import('../lib/day/dress-plate-store');
    assert.equal(loadDressPlates().length, 0);
  });
  it('a standing picture that landed, refused: it says so too', async () => {
    refuses = true;
    const { activeLook, getCharacter, setLookKeeperStandIn } = await import('../lib/character/os');
    const { useKeeperStandIn } = await import('./fitting-room/useKeeperStandIn');
    const { getSystemTrayMessages, dismissSystemTrayMessage } = await import(
      '../lib/app/system-tray-messages'
    );
    for (const { id } of getSystemTrayMessages()) dismissSystemTrayMessage(id);
    const lookId = activeLook(getCharacter('mia')!).id;
    setLookKeeperStandIn('mia', lookId, 'kept', { promptId: 'take', dressPlateKey: 'another-key' });
    function Host() {
      useKeeperStandIn({ actions, shared } as never);
      return null;
    }
    await show(createElement(Host));
    await settle();
    const said = getSystemTrayMessages()
      .map(message => message.text)
      .join(' | ');
    assert.equal(uploads.length, 1);
    assert.equal(said.includes(REFUSAL), true, `says why: ${said}`);
  });
});
