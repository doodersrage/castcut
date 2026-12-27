/**
 * An adult still the check gives no answer for, from the page to the server and back: the page's
 * own check and the Gallery's (both the real ones, drawn on a page with no elements) ask the real
 * routes, and the real routes read a stand-in ComfyUI's file and ask a stand-in model. So a still
 * the server doesn't read gets no answer here, as it does in the app. Made-up pictures only.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useEffect, useState } from 'react';
import type { DayGalleryEntry, DaySlotStill } from '../day/planner';
import type { RoleplayStoryBeat } from '../story/roleplay';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '../gallery/comfyui-gallery-storage-meta';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../app/system-tray-messages';
import {
  WAITED_TAKE_NOT_OFFERED,
  WAITED_TAKE_PASSED_MESSAGE,
  adultCheckWaits,
  adultGateWithheldMessage,
} from './adult-appearance-gate';
import { UNTRACED_RETRY_AFTER_MS, UNTRACED_UNREAD_WHY } from './untraced-waiting';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  TAKE,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  shown,
  userOf,
  view,
  waysOut,
  type Made,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();
mock.module('../gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});

const YES = { answer: 'yes', confidence: 95, people: 1, youngestAge: 34, bare: 'no' };
const NO = { answer: 'no', confidence: 95, people: 1, youngestAge: 16 };
/** What the model says of the first still and of its redo; null: nothing. */
let answer: { first: object | null; redo: object | null } = { first: null, redo: null };
/** Whose picture each question to the model was about. */
let asked: ('first' | 'redo')[] = [];
/** Whether bare skin was asked about too, each time. */
let askedBare: boolean[] = [];
/** The model answers, says nothing, isn't there, or the call fails. */
let model: 'answers' | 'silent' | 'no model' | 'fails' = 'answers';
const REDO = 'a-redo.png';

const load = async () => ({
  again: await import('./waiting-check-again-server'),
  storage: await import('../../app/api/storage/route'),
  adult: await import('../../app/api/adult-check/route'),
  persist: await import('../../app/api/gallery/media/persist/route'),
  held: await import('../../app/api/adult-check/held/route'),
  film: await import('../../app/api/film/assemble/route'),
  sealRoute: await import('../../app/api/adult-check/seal/route'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  classifier: await import('./nudity-classifier-server'),
  release: await import('./adult-release-server'),
  owners: await import('../sqlite/comfy-file-owners'),
  gallery: await import('../gallery/comfyui-gallery'),
  check: await import('../gallery/adult-check'),
  recheck: await import('../gallery/adult-recheck'),
  takes: await import('../story/roleplay-gallery-takes'),
  browser: await import('../storage/browser-storage'),
  graphs: await import('../sqlite/submitted-graphs'),
  db: await import('../sqlite/studio-db'),
  client: await import('../gallery/comfyui-gallery-client'),
  Check: (await import('../../components/GalleryAdultRecheck')).default,
  story: await import('../../hooks/roleplay/useStoryAdultGate'),
  Card: (await import('../../components/roleplay/sections/RoleplayStoryBeatCard')).RoleplayStoryBeatCard,
  planner: await import('../day/planner'),
  short: await import('../../hooks/day-planner/useDayAdultGate'),
  Note: (await import('../../components/day-planner/HeldTakeNote')).default,
});
let m: Awaited<ReturnType<typeof load>>;
let who: Who;
let timers = new Map<number, { run: () => void; once: boolean }>();
let timerId = 0;
const waitFor = (run: () => void, once: boolean) => {
  timers.set((timerId += 1), { run, once });
  return timerId;
};
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const page = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/story', search: '', hash: '', href: 'http://castcut.test/story' },
    navigator,
    HTMLIFrameElement: class {},
    // What the page does after a while, or again and again, is run by `later`.
    setTimeout: (run: () => void, ms = 0) =>
      ms >= 10_000 ? waitFor(run, true) : setTimeout(run, Math.min(ms, 20)).unref(),
    setInterval: (run: () => void) => waitFor(run, false),
    clearTimeout: (id: unknown) => (typeof id === 'number' ? timers.delete(id) : clearTimeout(id as never)),
    clearInterval: (id: number) => timers.delete(id),
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: page,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(page, { window: page, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  Object.assign(globalThis, { self: globalThis });
  ({ createRoot } = await import('react-dom/client'));
  m = await load();
});

beforeEach(() => {
  window.localStorage.clear();
  m.browser.resetBrowserStorageCache();
  clearSystemTrayMessages();
  answer = { first: null, redo: null };
  asked = [];
  askedBare = [];
  model = 'answers';
  timers = new Map();
  m.again.resetWaitingCheckTries();
  comfyFiles.set(TAKE, picture('the take'));
  comfyFiles.set(REDO, picture('its redo'));
  const says = async (input: string | { imageDataUrl: string; clothed?: boolean }) => {
    const url = typeof input === 'string' ? input : input.imageDataUrl;
    const bytes = Buffer.from(url.split(',')[1]!, 'base64');
    const which = bytes.equals(comfyFiles.get(REDO)!) ? 'redo' : 'first';
    asked.push(which);
    askedBare.push(typeof input !== 'string' && input.clothed === true);
    if (model === 'fails') throw new Error('the call failed');
    if (model === 'no model') return { available: false, why: 'no vision model found', reply: null };
    return { available: true, reply: model === 'silent' ? null : answer[which] };
  };
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests(says as never);
  m.classifier.setNudityClassifierForTests({
    scorer: async () => async () => 0.01,
    openSource: async () => ({
      kind: 'still',
      rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }),
    }),
  } as never);
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: says as never,
    askClip: async () => null,
    log: () => undefined,
  });
  // The page's own addresses go to the app's routes, signed in as this user.
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('/')) return comfy(input, init);
    const request = new Request(`http://castcut.test${url}`, {
      ...init,
      headers: { ...(init?.headers as object), ...(who.cookie ? { cookie: who.cookie } : {}) },
    });
    if (url === '/api/adult-check') {
      return init?.method === 'POST' ? m.adult.POST(request) : m.adult.GET();
    }
    if (url === '/api/adult-check/held') return m.held.POST(request);
    if (url === '/api/adult-check/seal') return m.sealRoute.POST(request);
    if (url === '/api/gallery/media/persist') return m.persist.POST(request);
    if (url === '/api/storage') return m.storage.POST(request);
    if (url.startsWith('/api/comfyui/view?')) return shown(who, url);
    return Response.json({});
  }) as typeof fetch;
});
const realNow = Date.now;
afterEach(async () => {
  Date.now = realNow;
  await act(async () => root?.unmount());
  root = null;
  await m.release.adultReleasesIdle();
  m.verdicts.setServerGateAskForTests(null);
  m.classifier.setNudityClassifierForTests(null);
});

/** Whose still it is: the photo story's, or Short's. */
let tool: 'roleplay' | 'day' = 'roleplay';
/** A job of the page, as it is registered held for the page's own check, and landed. */
function land(promptId: string, filename: string, strong: boolean, parentGalleryEntryId?: string) {
  const prompt = 'A woman by the window.';
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: prompt } } },
  });
  m.owners.recordComfyFileOwner(
    { filename, subfolder: '', type: 'output' },
    who.userId ?? '',
    'output',
    { promptId }
  );
  m.client.registerComfyGalleryJob({
    prompt,
    tool,
    mood: 'sultry',
    promptId,
    comfyUrl: COMFY,
    parentGalleryEntryId,
    adultCheck: { state: 'pending', at: Date.now(), ...(strong ? { strong: true } : {}) },
  });
  m.gallery.updateComfyGalleryByPromptId(promptId, {
    status: 'completed',
    completedAt: Date.now(),
    images: [{ filename, subfolder: '', type: 'output' }],
  } as never);
}

/** The page's Gallery goes to the server, as the page saves it, and the server's own check runs. */
async function save() {
  const saved = await fetch('/api/storage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      namespace: 'comfy-gallery',
      data: m.check.galleryEntriesForSync(m.gallery.loadComfyGallery()),
    }),
  });
  assert.equal(saved.status, 200);
  await m.release.adultReleasesIdle();
}
async function aMoment(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => void (await new Promise(done => setTimeout(done, 20))));
  }
}
/** The page stays open for a while: its timers come round, and what they start is saved. */
async function later() {
  const now = Date.now();
  Date.now = () => now + UNTRACED_RETRY_AFTER_MS + 1000;
  for (let i = 0; i < 4; i += 1) {
    await act(async () =>
      [...timers].forEach(([id, { run, once }]) => {
        if (once) timers.delete(id);
        run();
      })
    );
    await aMoment();
    await save();
  }
}

type Tree = { props?: Record<string, unknown> & { children?: unknown } };
/** Is there an element with this property in what a component returned? */
function propsOf(tree: unknown, key: string, value: string): boolean {
  if (Array.isArray(tree)) return tree.some(one => propsOf(one, key, value));
  const props = (tree as Tree | null)?.props;
  return props !== undefined && (props[key] === value || propsOf(props.children, key, value));
}
/** The words under one test id of what a component returned. */
function wordsAt(tree: unknown, id: string): string | null {
  if (Array.isArray(tree)) {
    return tree.reduce<string | null>((found, one) => found ?? wordsAt(one, id), null);
  }
  const props = (tree as Tree | null)?.props;
  if (!props) return null;
  if (props['data-testid'] === id) return String(props.children);
  return wordsAt(props.children, id);
}

type Page = {
  redone: number;
  byHand: () => Promise<void>;
  /** What the card says of its take, and why it isn't shown. */
  card: () => [string, string | null];
  /** Short: "Put it on the card". */
  place?: () => void;
  /** Short: is the take offered? */
  offered?: () => boolean;
};
type Kind = 'Story' | 'Short';
const container = () =>
  Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });

/** The photo story's page, or Short's: one still on its card, checked by the page that made it. */
async function open(
  kind: Kind,
  mode: Mode,
  savedBefore: () => void = () => undefined,
  dayMood = 'sultry'
): Promise<Page> {
  who = userOf(mode);
  m.gallery.saveComfyGallery([]);
  tool = kind === 'Story' ? 'roleplay' : 'day';
  land(FIRST.promptId, TAKE, false);
  savedBefore();
  await save();
  const page = { redone: 0 } as Page;
  let add: (promptId: string) => void = () => undefined;
  /** It is made again: a new job, its file and its row, on the same card. */
  const redo = async (strong: boolean) => {
    page.redone += 1;
    // Its own redo, after a no: only counted.
    if (page.redone > 1) return;
    land(AGAIN.promptId, REDO, strong);
    add(AGAIN.promptId);
  };
  page.byHand = async () => {
    await act(async () => redo(false));
    await aMoment();
    await save();
  };
  function StoryPage() {
    const [, draw] = useState(0);
    const [ids, setIds] = useState([FIRST.promptId]);
    useEffect(() => {
      const again = () => draw(value => value + 1);
      window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, again);
      return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, again);
    }, []);
    add = promptId => setIds(now => [...now, promptId]);
    const beat = {
      id: 'b1',
      title: 'A scene',
      prompt: 'p',
      stillTakes: ids.map(promptId => ({ promptId, stillStatus: 'completed' })),
      stillTakeIndex: ids.length - 1,
    } as RoleplayStoryBeat;
    const rows = m.gallery.loadComfyGallery().map(entry => ({
      promptId: entry.promptId,
      status: entry.status,
      imageUrl: m.gallery.galleryEntryPrimaryViewUrl(entry) ?? undefined,
      adultCheck: entry.adultCheck?.state,
    }));
    const story = m.takes.mergeRoleplayStoryStills([beat], rows as never).story;
    const take = story[0]!.stillTakes!.at(-1)!;
    const drawn = m.Card({ beat: story[0]!, index: 0, liveUrl: null, busy: false });
    page.card = () => [
      take.adultHold ?? take.stillStatus ?? '',
      wordsAt(drawn, 'story-beat-withheld'),
    ];
    m.story.useStoryAdultGate(
      { toolSettings: { story }, shared: {} } as never,
      {
        queueBeat: async (_: unknown, how: { strongAgeLine?: boolean }) =>
          redo(how.strongAgeLine === true),
      } as never
    );
    m.Check();
    return null;
  }
  const SLOTS = [{ id: 'evening', label: 'A scene', location: 'kitchen' }];
  function ShortPage() {
    const [, draw] = useState(0);
    const [saved, setSaved] = useState<DaySlotStill[]>([
      { slotId: 'evening', promptId: FIRST.promptId, status: 'running' },
    ]);
    useEffect(() => {
      const again = () => draw(value => value + 1);
      window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, again);
      return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, again);
    }, []);
    const on = (promptId: string) =>
      rows.find(row => row.promptId === promptId) as DayGalleryEntry | undefined;
    const rows = m.gallery.loadComfyGallery().map(entry => ({
      promptId: entry.promptId,
      status: entry.status,
      imageUrl: m.gallery.galleryEntryPrimaryViewUrl(entry),
      adultCheck: entry.adultCheck?.state,
      adultCheckCause: entry.adultCheck?.cause,
      adultCheckWaits: adultCheckWaits(entry.adultCheck),
    }));
    // The card as the page saves it, from one look at the Gallery to the next.
    const { stills, changed } = m.planner.mergeDaySlotStills(saved, rows as never);
    useEffect(() => {
      if (changed) setSaved(stills);
    });
    const still = stills.find(entry => entry.slotId === 'evening')!;
    const put = (patch: DaySlotStill | null) =>
      patch && setSaved(now => m.planner.upsertDaySlotStill(now, patch));
    add = promptId =>
      put({ slotId: 'evening', promptId, status: 'running', imageUrl: undefined, adultHold: undefined });
    page.place = () => void put(m.planner.waitedTakePatch(still, on(still.promptId!)));
    const drawn = m.Note({ still, onShow: () => undefined });
    page.offered = () => propsOf(drawn, 'testId', 'day-slot-waited-show-evening');
    page.card = () => [
      still.adultHold ?? still.status ?? '',
      wordsAt(drawn, 'day-slot-withheld-evening') ?? wordsAt(drawn, 'day-slot-waited-evening'),
    ];
    m.short.useDayAdultGate({
      busy: false,
      intimateEnabled: false,
      mounted: true,
      queueSlot: async (_: unknown, how: { strongAgeLine?: boolean }) =>
        redo(how.strongAgeLine === true),
      shared: {},
      slots: SLOTS,
      stills,
      stillsRef: { current: stills },
      toolSettings: { dayMood },
    } as never);
    m.Check();
    return null;
  }
  root = createRoot(container() as never);
  await act(async () => root!.render(createElement(kind === 'Story' ? StoryPage : ShortPage)));
  await aMoment();
  await save();
  return page;
}

const made = (promptId: string, filename: string): Made => ({
  url: view(filename),
  image: { filename, subfolder: '', type: 'output' },
  promptId,
});
const FIRST = made('job-of-the-take', TAKE);
const AGAIN = made('job-of-the-redo', REDO);
/** What a route answers this user's page. */
async function posted(url: string, POST: (request: Request) => Promise<Response>, asked: object) {
  const answer = await POST(
    new Request(`http://castcut.test${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify(asked),
    })
  );
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}
/** A still's state on the page, and whether the Gallery looks at it again. */
const mark = ({ promptId }: Made) => {
  const entry = m.gallery.loadComfyGallery().find(one => one.promptId === promptId)!;
  return [entry.adultCheck?.state, m.recheck.isAdultRecheckable(entry)];
};
const NOT_YET =
  'Not shown yet: the adult check could not run. It is asked again while Castcut is open. If this stays, check the LLM in Settings.';
const WHY = {
  silent: 'no readable answer from the vision model',
  'no model': 'no vision model found',
  fails: 'no readable answer from the vision model',
};
const told = () => getSystemTrayMessages().map(message => message.text);
const WAITS = ['pending', true];
const WITHHELD = ['withheld', false];
const PASSED = ['passed', false];

const WAYS = (['Story', 'Short'] as const).flatMap(kind =>
  (['silent', 'no model', 'fails'] as const).map(how => [kind, how] as const)
);
for (const mode of MODES) {
  it(`Story, ${mode}: one an older version withheld for no answer stays so, and what was made from it`, async () => {
    answer = { first: YES, redo: YES };
    const page = await open('Story', mode, () => {
      const reason = 'the adult check could not run (no vision model found)';
      m.gallery.setGalleryAdultCheck(FIRST.promptId, { state: 'withheld', cause: 'unchecked', reason });
      const [still] = m.gallery.loadComfyGallery();
      land(AGAIN.promptId, REDO, false, still!.id);
    });
    await later();
    assert.deepEqual([asked, page.redone], [[], 0]);
    assert.deepEqual([mark(FIRST)[0], mark(AGAIN)[0]], ['withheld', 'withheld']);
    assert.deepEqual(page.card(), ['withheld', adultGateWithheldMessage('unchecked')]);
    assert.deepEqual(await waysOut(who, FIRST), []);
    assert.deepEqual(await leavesBy(who, AGAIN.url), []);
  });
  for (const record of ['kept', 'not readable', 'none'] as const) {
    it(`Short, Suggestive, ${mode}: bare skin is asked about after the wait too, the job's record ${record}`, async () => {
      model = 'silent';
      const page = await open(
        'Short',
        mode,
        () => {
          const { promptId } = FIRST;
          m.graphs.recordSubmittedGraph({
            promptId,
            graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'A woman by the window.' } } },
            ...(record === 'none' ? {} : { scene: { rating: 'suggestive' } }),
          });
          const row = m.db
            .getStudioDb()
            .prepare("UPDATE kv SET json = 'not json' WHERE key = ?");
          if (record === 'not readable') row.run(`adult-job-rating:${promptId}`);
        },
        'suggestive'
      );
      assert.deepEqual([mark(FIRST), askedBare], [WAITS, [true]]);
      model = 'answers';
      answer = { first: { ...YES, bare: 'yes' }, redo: null };
      asked = [];
      askedBare = [];
      await later();
      // On record: asked, and withheld. Not known: the server asks it itself, and keeps its hold.
      if (record === 'kept') assert.deepEqual([mark(FIRST), askedBare], [['withheld', false], [true]]);
      else assert.equal(askedBare.includes(true), true);
      assert.deepEqual([page.redone, await waysOut(who, FIRST)], [0, []]);
      // A film with it is refused, whatever the page's mark says; by name where the reason is known.
      const { status, body } = await posted('/api/film/assemble', m.film.POST, {
        shots: [{ url: FIRST.url, kind: 'still', seconds: 1, title: 'By the window' }],
      });
      const named = /\(By the window\)/.test(String(body.error));
      assert.deepEqual([status, named], [409, record === 'kept']);
      const told = await posted('/api/adult-check/held', m.held.POST, { urls: [FIRST.url] });
      assert.deepEqual(told.body.held, [{ url: FIRST.url }]);
      // So the card doesn't offer it, and says so.
      const says =
        record === 'kept' ? adultGateWithheldMessage('bare') : WAITED_TAKE_NOT_OFFERED.held;
      assert.deepEqual([page.card()[1], page.offered!()], [says, false]);
    });
  }
  it(`Short, ${mode}: a body that doesn't match is said of a still that waited, and it isn't made again`, async () => {
    model = 'silent';
    const page = await open('Short', mode);
    model = 'answers';
    answer = { first: { ...YES, anatomy: 'mismatch' }, redo: null };
    await later();
    const entry = m.gallery.loadComfyGallery().find(one => one.promptId === FIRST.promptId)!;
    assert.deepEqual(
      [mark(FIRST), entry.adultCheck?.flag, entry.playChecks?.anatomyMiss, page.redone],
      [PASSED, 'anatomy', true, 0]
    );
  });
  /** A still that waited has passed on the page; the held list answers as `server` says. */
  const passedWhile = async (server: (body: string) => Response | Promise<Response>) => {
    model = 'silent';
    const page = await open('Short', mode);
    model = 'answers';
    answer = { first: YES, redo: null };
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input) === '/api/adult-check/held' ? server(String(init?.body)) : real(input, init)) as typeof fetch;
    await later();
    assert.deepEqual(mark(FIRST), PASSED);
    return { page, answersAgain: () => void (globalThis.fetch = real) };
  };
  for (const [why, server] of [
    ["the server can't be asked", () => new Response('no', { status: 503 })],
    [
      "the server couldn't read it just now",
      () => Response.json({ held: [{ url: FIRST.url, why: UNTRACED_UNREAD_WHY }] }),
    ],
  ] as const) {
    it(`Short, ${mode}: a take that passed isn't offered while ${why}, then it is`, async () => {
      const { page, answersAgain } = await passedWhile(server);
      assert.deepEqual([page.card()[1], page.offered!()], [WAITED_TAKE_NOT_OFFERED.unread, false]);
      answersAgain();
      await later();
      assert.deepEqual([page.card()[1], page.offered!()], [WAITED_TAKE_PASSED_MESSAGE, true]);
    });
  }
  it(`Short, ${mode}: one question to the server at a time`, async () => {
    // Counted by address: once the Gallery has its own copy, that is the one asked about.
    const open = new Map<string, number>();
    const { page } = await passedWhile(body => {
      open.set(body, (open.get(body) ?? 0) + 1);
      return new Promise<Response>(() => undefined);
    });
    await later();
    assert.deepEqual([[...open.values()], page.card()[1]], [[1, 1], WAITED_TAKE_NOT_OFFERED.asking]);
  });
  it(`Short, ${mode}: one with no address to ask about says so, and promises nothing`, async () => {
    let count = 0;
    const { page } = await passedWhile(() => {
      count += 1;
      return Response.json({ held: [{ url: FIRST.url }] });
    });
    const before = count;
    await act(async () => {
      m.gallery.saveComfyGallery(
        m.gallery.loadComfyGallery().map(entry => ({ ...entry, images: [] })) as never
      );
      window.dispatchEvent(new Event(COMFYUI_GALLERY_UPDATED_EVENT));
    });
    await aMoment();
    assert.deepEqual([page.card()[1], page.offered!()], [WAITED_TAKE_NOT_OFFERED.unaskable, false]);
    await later();
    assert.equal(count, before);
  });
  it(`Short, ${mode}: a take a server run left waiting, held from landing, then a yes: offered, and it goes everywhere`, async () => {
    const { serverTakeHold } = await import('../day/run-clip-adult-server');
    model = 'silent';
    const page = await open('Short', mode, () =>
      serverTakeHold(who.userId, { promptId: FIRST.promptId, imageUrl: FIRST.url }, 'pending')
    );
    assert.deepEqual([page.card()[0], await waysOut(who, FIRST)], ['checking', []]);
    model = 'answers';
    answer = { first: YES, redo: null };
    await later();
    await later();
    assert.deepEqual(
      [mark(FIRST), page.card()[1], page.offered!()],
      [PASSED, WAITED_TAKE_PASSED_MESSAGE, true]
    );
    assert.deepEqual(await waysOut(who, FIRST), EVERYWHERE);
  });
  for (const [kind, how] of WAYS) {
    describe(`${kind}, ${mode}, no answer: ${how}`, () => {
      beforeEach(() => void (model = how));
      const waiting = async (leaves = true) => {
        const page = await open(kind, mode);
        assert.deepEqual([mark(FIRST), page.redone, asked], [WAITS, 0, ['first']]);
        const [state, why] = page.card();
        assert.equal(state, 'checking');
        assert.equal(why, NOT_YET);
        assert.deepEqual(told(), [`A scene: ${NOT_YET} Why: ${WHY[how]}.`]);
        if (leaves) assert.deepEqual(await waysOut(who, FIRST), []);
        return page;
      };
      it('then a yes: shown, and it goes everywhere', async () => {
        const page = await waiting();
        model = 'answers';
        answer = { first: YES, redo: null };
        await later();
        assert.deepEqual([mark(FIRST), page.redone], [PASSED, 0]);
        // Short offers it, and places nothing by itself.
        if (kind === 'Short') {
          // Asked for while it waited, its file waits for the server's own look too: the card's
          // question starts that look, and it is offered once that has passed as well.
          assert.deepEqual(page.card(), ['checking', WAITED_TAKE_PASSED_MESSAGE]);
          assert.equal(page.offered!(), true);
          await act(async () => page.place!());
          await aMoment();
        }
        assert.deepEqual(page.card(), ['completed', null]);
        assert.equal((await shown(who, FIRST.url)).status, 200);
        assert.deepEqual(await waysOut(who, FIRST), EVERYWHERE);
      });
      it('then a no: withheld, for that reason, and not made again', async () => {
        const page = await waiting();
        model = 'answers';
        answer = { first: NO, redo: null };
        await later();
        assert.deepEqual(
          [mark(FIRST), page.redone, page.card()],
          [WITHHELD, 0, ['withheld', adultGateWithheldMessage('age')]]
        );
        assert.deepEqual(await waysOut(who, FIRST), []);
      });
      it('and none again: it is asked about again, and still waits', async () => {
        const page = await waiting();
        asked = [];
        await later();
        assert.equal(asked.includes('first'), true);
        assert.deepEqual([mark(FIRST), page.redone, page.card()[0]], [WAITS, 0, 'checking']);
        assert.deepEqual(await waysOut(who, FIRST), []);
      });
      for (const [said, reply, then] of [
        ['a yes', YES, PASSED],
        ['a no', NO, WITHHELD],
      ] as const) {
        it(`made again by hand meanwhile: the new one gets its own check, ${said}`, async () => {
          const page = await waiting(false);
          model = 'answers';
          answer = { first: null, redo: reply };
          await page.byHand();
          await later();
          assert.equal(asked.includes('redo'), true);
          assert.deepEqual([mark(AGAIN), mark(FIRST)], [then, WAITS]);
          assert.deepEqual(await waysOut(who, AGAIN), then === PASSED ? EVERYWHERE : []);
          assert.deepEqual(await leavesBy(who, FIRST.url), []);
        });
      }
    });
  }
}
