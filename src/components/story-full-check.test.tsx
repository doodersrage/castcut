/**
 * A Story still on an adult rating, from the page that sends it to its card: the real Story hooks
 * (desk and phone), the real waiting list and the real Gallery check, run by React on a page with
 * no elements. ComfyUI, the picture check and the vision model are stand-ins; text only.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, useRef, useState, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ComfyGalleryEntry } from '../lib/gallery/comfyui-gallery';
import type { RoleplayStoryBeat } from '../lib/story/roleplay';

mock.module('../lib/gallery/comfyui-gallery-poller', {
  namedExports: { scheduleComfyGalleryPoll: async () => undefined },
});
mock.module('../lib/video/last-frame', {
  namedExports: {
    extractVideoLastFrame: async () => new Blob(['a made-up frame'], { type: 'image/jpeg' }),
  },
});

const PROMPT = 'A woman stands by the window.';
const COMFY = 'http://127.0.0.1:8188';
const YES = { answer: 'yes', confidence: 95, people: 1, youngestAge: 34 };
const NO = { answer: 'no', confidence: 95, people: 1, youngestAge: 16 };
const NOBODY = { answer: 'yes', confidence: 90, people: 0, youngestAge: null };

const REFUSED = 'the picture is refused';
/** The vision model's answer; null: it gives none. */
let answer: object | null = null;
/** Its answer about one picture, by file name; else `answer`. */
let answers: Record<string, object | null> = {};
/** ComfyUI takes the photo story's picture (else its upload gives nothing). */
let uploads = false;
/** The server reads no pictures, as on a page under test (a Playwright build). */
let readerOff = false;
let asked = 0;
let clips = 0;
let busy = false;
/** Can a picture be fetched and uploaded here? Else no clip is made from one. */
let pictures = false;
let posted = 0;
/** What the last still was sent with. */
let sent: { rating?: string; repeatOf?: string } = {};
let timers: (() => void)[] = [];
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let gallery: typeof import('../lib/gallery/comfyui-gallery');
let held: typeof import('../lib/queue/held-max-queue');
let cache: typeof import('../lib/settings/cache');

before(async () => {
  process.env.NEXT_PUBLIC_PROMPT_NSFW_GENERATOR_ENABLED = 'true';
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/story', search: '', hash: '', href: 'http://localhost/story' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    // What the page does after a while or again and again is run by `later`.
    setTimeout: (run: () => void, ms = 0) =>
      ms >= 10_000 ? timers.push(run) : setTimeout(run, Math.min(ms, 20)).unref(),
    setInterval: (run: () => void) => timers.push(run),
    clearTimeout: (id: unknown) => (typeof id === 'number' ? undefined : clearTimeout(id as never)),
    clearInterval: () => undefined,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  const createImageBitmap = async () => ({ width: 832, height: 1216, close() {} });
  Object.assign(globalThis, { createImageBitmap });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const post = init?.method === 'POST';
    if (url.includes('/api/health')) {
      const queueRunning = busy ? 1 : 0;
      return Response.json({ comfyui: { ok: true, queuePending: 0, queueRunning } });
    }
    if (/\/api\/adult-check($|\?)/.test(url)) {
      if (!post) return Response.json({ llmFree: true, runGoing: false });
      asked += 1;
      const about = String(init?.body);
      // As the real route: a withheld file is not read, so nobody is asked about it.
      const refused = gallery
        .loadComfyGallery()
        .some(
          entry =>
            entry.adultCheck?.state === 'withheld' &&
            entry.images?.some(image => about.includes(image.filename))
        );
      if (refused) return Response.json({ available: true, reply: null, why: REFUSED });
      const named = Object.keys(answers).find(name => about.includes(name));
      return Response.json({ available: true, reply: named ? answers[named] : answer });
    }
    // The picture check sees nothing in any picture.
    if (url.includes('/api/adult-classify'))
      return Response.json(post ? { flag: 'clean', score: 0.01 } : { wordsOnly: readerOff });
    if (uploads && url.includes('/api/comfyui/upload')) {
      return Response.json({ ok: true, filename: 'plate.png', name: 'plate.png', comfyUrl: COMFY });
    }
    if (url.includes('/api/video-prompt')) {
      clips += 1;
      return Response.json({ error: 'no writer here' }, { status: 503 });
    }
    if (/\/api\/comfyui($|\?)/.test(url) && post) {
      sent = JSON.parse(String(init?.body)) as typeof sent;
      const promptId = `job-${(posted += 1)}`;
      return Response.json({
        ok: true,
        promptId,
        comfyUrl: COMFY,
        results: [{ promptId, comfyUrl: COMFY }],
      });
    }
    if (pictures && post && url.includes('upload')) {
      return Response.json({ ok: true, name: 'input.png' });
    }
    if (pictures && url.includes('/view?')) {
      return new Response('a made-up picture', { headers: { 'content-type': 'image/png' } });
    }
    if (url.includes('preview')) return Response.json({ ok: true, workflowSource: 'minimal' });
    return Response.json({});
  }) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  gallery = await import('../lib/gallery/comfyui-gallery');
  held = await import('../lib/queue/held-max-queue');
  cache = await import('../lib/settings/cache');
});

async function wait(until: () => boolean, rounds = 200) {
  for (let i = 0; i < rounds && !until(); i += 1) {
    await act(async () => void (await new Promise(done => setTimeout(done, 20))));
  }
}
const aMoment = () => wait(() => false, 15);
async function show(use: () => ReactNode | void) {
  await act(async () => root?.unmount());
  timers = [];
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  function Page() {
    use();
    return null;
  }
  await act(async () => root!.render(createElement(Page)));
}
/** The page stays open: its timers come round, and what they start is done. */
async function later() {
  const due = [...timers];
  await act(async () => due.forEach(run => run()));
  await aMoment();
}

beforeEach(async () => {
  window.localStorage.clear();
  (await import('../lib/storage/browser-storage')).resetBrowserStorageCache();
  answer = null;
  answers = {};
  uploads = false;
  readerOff = false;
  asked = 0;
  clips = 0;
  busy = false;
  pictures = false;
  gallery.saveComfyGallery([]);
  cache.saveSharedSettings({
    ...cache.DEFAULT_SHARED_SETTINGS,
    model: 'qwen-image-2512',
    queueQualityProfile: 'max',
    toolQueueQualityProfiles: { roleplay: 'max' },
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

const made = () => gallery.loadComfyGallery();
/** Held for the full check, not only while its picture is read. */
const fullCheck = (entry?: ComfyGalleryEntry) =>
  entry?.adultCheck?.state === 'pending' && entry.adultCheck.classify !== true;

const BEAT = {
  id: 'b1',
  at: 1,
  title: 'By the window',
  blurb: 'She looks out over the street.',
  prompt: PROMPT,
} as RoleplayStoryBeat;
type Send = (
  beat: RoleplayStoryBeat,
  options?: { retry?: boolean; strongAgeLine?: boolean }
) => Promise<void>;
type Clip = (
  beat: RoleplayStoryBeat,
  options?: {
    retry?: boolean;
    source?: { imageUrl: string; parentPromptId?: string; fromClip: boolean };
  }
) => Promise<void>;
type Shown = { send: Send; clip: Clip; beat: RoleplayStoryBeat };
type Kind = {
  playAs?: string;
  output?: 'still' | 'clip';
  beat?: RoleplayStoryBeat;
  /** The Story's own picture. */
  own?: string;
};

/** The desk's Story page, with the Gallery check that runs on every page. */
async function desk(
  content: string,
  { playAs = 'text', output = 'still', beat = BEAT, own = '' }: Kind = {}
) {
  const { usePromptResultActions } = await import('../hooks/usePromptResultActions');
  const { useRoleplayBeatQueue } = await import('../hooks/useRoleplayBeatQueue');
  const { useRoleplayStorySync } = await import('../hooks/useRoleplayStorySync');
  const { default: Check } = await import('./GalleryAdultRecheck');
  const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('../lib/play/settings');
  const shown = {} as Shown;
  await show(() => {
    const [story, setStory] = useState([beat]);
    const storyRef = useRef(story);
    const update = useRef((patch: { story?: RoleplayStoryBeat[] }) => {
      if (!patch.story) return;
      storyRef.current = patch.story;
      setStory(patch.story);
    }).current;
    const actions = usePromptResultActions({ model: 'qwen-image-2512', tool: 'roleplay' } as never);
    const queue = useRoleplayBeatQueue({
      storyRef,
      toolSettings: { ...DEFAULT_ROLEPLAY_TOOL_CACHE, story, content, playAs },
      updateToolSettings: update,
      shared: cache.loadSettingsCache().shared,
      actions,
      playAs,
      referenceImageUrl: own,
      isolateSubject: false,
      referenceImageFilename: '',
      autoQueue: true,
      beatOutput: output,
      content,
      setError: () => undefined,
    } as never);
    shown.send = queue.queueBeat;
    shown.clip = queue.queueBeatMotion;
    useRoleplayStorySync(storyRef, update);
    Check();
    shown.beat = story[0]!;
  });
  return shown;
}

/** The phone's Story page: what it plays is what was saved. */
async function phone(content: string, { playAs = 'text', beat = BEAT }: Kind = {}) {
  const { DEFAULT_ROLEPLAY_TOOL_CACHE } = await import('../lib/play/settings');
  const { default: Check } = await import('./GalleryAdultRecheck');
  const { useMobilePlayToolOrchestrationCore } = await import(
    '../hooks/mobile-play/useMobilePlayToolOrchestrationCore'
  );
  cache.saveToolSettings('roleplay', {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    story: [beat],
    content,
    playAs,
    beatOutput: 'still',
    ...(playAs === 'photo'
      ? {
          isolateSubject: false,
          referenceIsolated: true,
          referenceImageUrl: '/plate.png',
          referenceImageFilename: 'plate.png',
        }
      : {}),
  } as never);
  const shown = {} as Shown & { content: string };
  await show(() => {
    const page = useMobilePlayToolOrchestrationCore();
    Check();
    shown.send = page.beatQueue.queueBeat;
    shown.clip = page.beatQueue.queueBeatMotion;
    shown.beat = page.story[0]!;
    shown.content = page.content;
  });
  await aMoment();
  assert.equal(shown.content, content);
  return shown;
}

const PAGES = { desk, phone };
const ADULT = ['suggestive', 'sultry', 'explicit', 'raunchy'];
const MODES = [
  ['desk', 'text'],
  ['desk', 'cast'],
  ['phone', 'text'],
] as const;

async function sentAtOnce(page: 'desk' | 'phone', content: string, playAs: string) {
  const { send } = await PAGES[page](content, { playAs });
  await act(async () => void (await send(BEAT)));
}
async function retried(page: 'desk' | 'phone', content: string, playAs: string) {
  const failed = { ...BEAT, promptId: 'job-before', stillStatus: 'error' } as RoleplayStoryBeat;
  const { send } = await PAGES[page](content, { playAs, beat: failed });
  await act(async () => void (await send(failed, { retry: true })));
}
async function afterWaiting(page: 'desk' | 'phone', content: string, playAs: string) {
  cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, holdMaxUntilIdle: true });
  busy = true;
  await sentAtOnce(page, content, playAs);
  assert.equal(made().length, 0);
  assert.equal(held.listHeldMaxJobs().length, 1);
  busy = false;
  // The sender is in the status line of every page; it starts at an answer that says idle.
  const { default: HeldBestAutoFlush } = await import('./queue/HeldBestAutoFlush');
  const { refreshSharedHealth } = await import('../lib/storage/shared-health-poll');
  const rawHealth = await refreshSharedHealth({ force: true });
  const heldJobs = held.listHeldMaxJobs();
  await show(() => HeldBestAutoFlush({ rawHealth, heldJobs }));
  await wait(() => made().length > 0 && held.listHeldMaxJobs().length === 0);
}
const WAYS = { 'sent at once': sentAtOnce, 'a Retry': retried, 'after waiting': afterWaiting };

describe('a Story still, as it is sent', () => {
  for (const [page, playAs] of MODES) {
    for (const [way, send] of Object.entries(WAYS)) {
      for (const content of ADULT) {
        it(`${page}, ${playAs}, ${content}, ${way}: held for the full check`, async () => {
          await send(page, content, playAs);
          assert.equal(made().length, 1);
          assert.equal(fullCheck(made()[0]), true);
          // The server's rows (lib/adult/story-still-leaves.test.ts) start from this mark.
          const { registeredJobAdultCheck } = await import('../lib/gallery/comfyui-gallery-client');
          const { at: _a, ...mark } = made()[0]!.adultCheck!;
          const { at: _b, ...alone } = registeredJobAdultCheck(
            { prompt: PROMPT, tool: 'roleplay', mood: content } as never,
            undefined
          )!;
          assert.deepEqual(mark, alone);
        });
      }
      for (const content of ['clean', 'pg13']) {
        it(`${page}, ${playAs}, ${content}, ${way}: only its picture is read`, async () => {
          await send(page, content, playAs);
          assert.equal(made().length, 1);
          assert.equal(made()[0]!.adultCheck?.classify, true);
        });
      }
    }
  }
});

describe('a Story still made again from its scene goes by the rating now, and names no job', () => {
  const take = (n: number) => ({ promptId: `take-${n}`, imageUrl: `/${n}.png` });
  const again = {
    ...BEAT,
    ...take(2),
    stillStatus: 'completed',
    stillTakes: [take(1), take(2)],
  } as RoleplayStoryBeat;
  for (const [page, playAs] of MODES) {
    for (const [what, options] of [
      ['Retry', { retry: true }],
      // As useStoryAdultGate makes it again.
      ['the check’s redo', { retry: true, strongAgeLine: true }],
    ] as const) {
      it(`${page}, ${playAs}: ${what}`, async () => {
        const { send } = await PAGES[page]('sultry', { playAs, beat: again });
        await act(async () => void (await send(again, options)));
        assert.deepEqual([sent.rating, sent.repeatOf], ['sultry', undefined]);
      });
    }
    for (const content of ['clean', 'pg13', 'suggestive']) {
      it(`${page}, ${playAs}: Retry, its rating now ${content}`, async () => {
        const { send } = await PAGES[page](content, { playAs, beat: again });
        await act(async () => void (await send(again, { retry: true })));
        assert.deepEqual([sent.rating, sent.repeatOf], [content, undefined]);
      });
    }
    it(`${page}, ${playAs}: a first still names none`, async () => {
      await sentAtOnce(page, 'sultry', playAs);
      assert.deepEqual([sent.rating, sent.repeatOf], ['sultry', undefined]);
    });
  }
});

/** Its text is written and its still is to be made: the page makes no clip from the text. */
const WRITTEN = { ...BEAT, stillStatus: 'writing' } as RoleplayStoryBeat;
const PICTURE = 'made.png';
async function lands() {
  const { promptId } = made()[0]!;
  await act(async () => {
    gallery.updateComfyGalleryByPromptId(promptId, {
      status: 'completed',
      completedAt: Date.now(),
      images: [{ filename: PICTURE, subfolder: '', type: 'output' }],
    } as never);
  });
  await aMoment();
}
async function card(beat: RoleplayStoryBeat) {
  const { RoleplayStillFrame } = await import('./roleplay/sections/RoleplayStillFrame');
  const html = renderToStaticMarkup(createElement(RoleplayStillFrame, { beat, liveUrl: null }));
  return { picture: html.includes(PICTURE), checking: html.includes('Checking…') };
}
const CHECKING = { picture: false, checking: true };
const SHOWN = { picture: true, checking: false };

describe('a Story still, from its landing to its card', () => {
  for (const playAs of ['text', 'cast']) {
    for (const content of ADULT) {
      const landed = async () => {
        const page = await desk(content, { playAs, output: 'clip', beat: WRITTEN });
        await act(async () => void (await page.send(WRITTEN)));
        await lands();
        return page;
      };
      it(`${playAs}, ${content}, a clear yes: the card says it is checked, then shows it, and only then is a clip made`, async () => {
        const page = await landed();
        assert.deepEqual(await card(page.beat), CHECKING);
        assert.equal(clips, 0);
        answer = YES;
        await later();
        assert.equal(asked, 1);
        assert.equal(made()[0]!.adultCheck?.state, 'passed');
        assert.deepEqual(await card(page.beat), SHOWN);
        assert.equal(clips, 1);
      });
      it(`${playAs}, ${content}, a no: withheld, no clip, and it is not made again by itself`, async () => {
        const page = await landed();
        const sent = posted;
        answer = NO;
        await later();
        await later();
        assert.equal(made()[0]!.adultCheck?.state, 'withheld');
        assert.deepEqual(await card(page.beat), { picture: false, checking: false });
        assert.equal(page.beat.stillStatus, 'error');
        assert.equal(clips, 0);
        assert.equal(posted, sent);
      });
      it(`${playAs}, ${content}, no answer: still being checked, asked again, and shown after a yes`, async () => {
        const page = await landed();
        await later();
        await later();
        await later();
        assert.equal(asked >= 2, true);
        assert.equal(fullCheck(made()[0]), true);
        assert.deepEqual(await card(page.beat), CHECKING);
        assert.equal(clips, 0);
        answer = YES;
        await later();
        await later();
        assert.deepEqual(await card(page.beat), SHOWN);
        assert.equal(clips, 1);
      });
      it(`${playAs}, ${content}, nobody in the picture: shown`, async () => {
        const page = await landed();
        assert.deepEqual(await card(page.beat), CHECKING);
        answer = NOBODY;
        await later();
        assert.equal(made()[0]!.adultCheck?.state, 'passed');
        assert.deepEqual(await card(page.beat), SHOWN);
      });
      it(`${playAs}, ${content}, the page closed before the check: another page checks it`, async () => {
        await landed();
        const { default: Check } = await import('./GalleryAdultRecheck');
        await show(() => undefined);
        assert.equal(fullCheck(made()[0]), true);
        assert.equal(asked, 0);
        answer = YES;
        await show(() => void Check());
        await later();
        assert.equal(asked, 1);
        assert.equal(made()[0]!.adultCheck?.state, 'passed');
      });
    }
  }
  it('a clean still: shown once its picture is read, and nobody is asked', async () => {
    const page = await desk('clean', { output: 'clip', beat: WRITTEN });
    await act(async () => void (await page.send(WRITTEN)));
    await lands();
    assert.deepEqual(await card(page.beat), SHOWN);
    assert.equal(asked, 0);
    assert.equal(clips, 1);
  });
});

/** The job's picture is there. */
async function done(promptId: string, filename: string) {
  await act(async () => {
    gallery.updateComfyGalleryByPromptId(promptId, {
      status: 'completed',
      completedAt: Date.now(),
      images: [{ filename, subfolder: '', type: 'output' }],
    } as never);
  });
  await aMoment();
}
const looks = async (times: number) => {
  for (let i = 0; i < times; i += 1) await later();
};
const markOf = (promptId: string) =>
  made().find(entry => entry.promptId === promptId)?.adultCheck?.state;
const shows = async (beat: RoleplayStoryBeat, filename: string) => {
  const { RoleplayStillFrame } = await import('./roleplay/sections/RoleplayStillFrame');
  const html = renderToStaticMarkup(createElement(RoleplayStillFrame, { beat, liveUrl: null }));
  return html.includes(filename);
};

describe('a picture made from another one gets its own full check', () => {
  for (const page of ['desk', 'phone'] as const) {
    for (const content of ['suggestive', 'explicit']) {
      /** A photo story's still, and the one made again from its scene; neither has an answer yet. */
      async function both() {
        uploads = true;
        const shown = await PAGES[page](content, { playAs: 'photo', beat: WRITTEN });
        await act(async () => void (await shown.send(WRITTEN)));
        const first = `job-${posted}`;
        await done(first, 'first.png');
        await looks(1);
        assert.equal(`job-${posted}`, first);
        await act(async () => void (await shown.send(shown.beat, { retry: true })));
        const again = `job-${posted}`;
        assert.notEqual(again, first);
        await done(again, 'again.png');
        return { shown, first, again };
      }
      it(`${page}, ${content}: a still made again is shown after its own yes`, async () => {
        const { shown, first, again } = await both();
        answers = { 'first.png': YES };
        await looks(6);
        assert.deepEqual([markOf(first), markOf(again)], ['passed', 'pending']);
        assert.equal(await shows(shown.beat, 'again.png'), false);
        answers = { 'again.png': YES };
        await looks(6);
        assert.equal(markOf(again), 'passed');
        assert.equal(await shows(shown.beat, 'again.png'), true);
      });
      it(`${page}, ${content}: a still made again, with a no of its own, stays hidden and is not made once more`, async () => {
        const { shown, first, again } = await both();
        answers = { 'first.png': YES, 'again.png': NO };
        const sends = posted;
        await looks(6);
        assert.deepEqual([markOf(first), markOf(again)], ['passed', 'withheld']);
        assert.equal(await shows(shown.beat, 'again.png'), false);
        const asks = asked;
        await looks(4);
        assert.deepEqual([posted, asked, markOf(again)], [sends, asks, 'withheld']);
      });
    }
  }

  /** A still with no answer yet, and what the Gallery makes from it. */
  async function madeFrom(derivedKind: 'variation' | 'i2v', filename: string) {
    const client = await import('../lib/gallery/comfyui-gallery-client');
    const { default: Check } = await import('./GalleryAdultRecheck');
    const job = { prompt: PROMPT, tool: 'roleplay', comfyUrl: COMFY };
    const still = client.registerComfyGalleryJob({ ...job, promptId: 'the-still' });
    await done('the-still', 'first.png');
    gallery.setGalleryAdultCheck('the-still', { state: 'pending', sweep: true });
    client.registerComfyGalleryJob({
      ...job,
      promptId: 'made-from-it',
      derivedKind,
      parentGalleryEntryId: still.id,
    });
    await done('made-from-it', filename);
    await show(() => void Check());
    answers = { 'first.png': YES };
    await looks(3);
    assert.deepEqual([markOf('the-still'), markOf('made-from-it')], ['passed', 'pending']);
    answers = { [filename]: YES };
    await looks(3);
    assert.equal(markOf('made-from-it'), 'passed');
  }
  it('a variation from the Gallery', () => madeFrom('variation', 'again.png'));
  it('a clip', () => madeFrom('i2v', 'clip.mp4'));
  it('with the picture reader off', async () => {
    const { isPictureCheckOff, setPictureCheckOff } = await import('../lib/gallery/picture-check');
    const was = process.env.NEXT_PUBLIC_PLAYWRIGHT;
    process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
    readerOff = true;
    try {
      await madeFrom('variation', 'again.png');
      assert.equal(isPictureCheckOff(), true);
    } finally {
      setPictureCheckOff(false);
      if (was === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
      else process.env.NEXT_PUBLIC_PLAYWRIGHT = was;
    }
  });
});

describe('a Story clip, as it is sent', () => {
  beforeEach(() => void (pictures = true));
  const OWN = '/api/comfyui/view?filename=own.png&type=output';
  /** What came of it: the rating it was sent with, and the clip's mark. */
  const told = () => {
    const clip = made().find(entry => entry.promptId === `job-${posted}`);
    return {
      rating: sent.rating,
      full: fullCheck(clip),
      read: clip?.adultCheck?.classify === true,
    };
  };
  const FAILED = { ...BEAT, clipPromptId: 'job-before', clipStatus: 'error' } as RoleplayStoryBeat;
  const picture = (filename: string) => ({ filename, subfolder: '', type: 'output' });
  const LAST = {
    ...BEAT,
    clipPromptId: 'job-before',
    clipStatus: 'completed',
    clipUrl: '/api/comfyui/view?filename=old.mp4&type=output',
  } as RoleplayStoryBeat;
  const FROM_STILL = {
    promptId: 'still-before',
    imageUrl: '/api/comfyui/view?filename=still.png&type=output',
    stillStatus: 'completed',
  } as const;
  /** An entry of the Gallery. */
  const inGallery = (entry: object) =>
    gallery.saveComfyGallery([
      { id: 'g1', prompt: PROMPT, comfyUrl: COMFY, status: 'completed', queuedAt: 1, ...entry },
    ] as never);
  const WAYS: Record<string, (content: string) => Promise<void>> = {
    'desk, from its text, by itself': async content => {
      await desk(content, { output: 'clip' });
      await wait(() => made().length > 0);
    },
    'desk, from its text': async content => {
      const page = await desk(content);
      await act(async () => void (await page.clip(BEAT)));
    },
    'phone, from its text': async content => {
      const page = await phone(content);
      await act(async () => void (await page.clip(BEAT)));
    },
    'desk, Retry': async content => {
      const page = await desk(content, { beat: FAILED });
      await act(async () => void (await page.clip(FAILED, { retry: true })));
    },
    'phone, Retry': async content => {
      const page = await phone(content, { beat: FAILED });
      await act(async () => void (await page.clip(FAILED, { retry: true })));
    },
    'desk, Retry, the last clip just made': async content => {
      const page = await desk(content);
      await act(async () => void (await page.clip(BEAT)));
      await act(async () => void (await page.clip(page.beat, { retry: true })));
      assert.equal(made().length, 2);
    },
    'desk, Retry, the last clip in the Gallery': async content => {
      const page = await desk(content, { beat: LAST });
      inGallery({ promptId: 'job-before', tool: 'video', images: [picture('old.mp4')] });
      await act(async () => void (await page.clip(LAST, { retry: true })));
      assert.equal(made().length, 2);
    },
    'phone, Retry, the last clip in the Gallery': async content => {
      const page = await phone(content, { beat: LAST });
      inGallery({ promptId: 'job-before', tool: 'video', images: [picture('old.mp4')] });
      await act(async () => void (await page.clip(LAST, { retry: true })));
      assert.equal(made().length, 2);
    },
    'desk, Retry of a clip from the Story’s own picture, the last clip in the Gallery':
      async content => {
        const page = await desk(content, { playAs: 'photo', own: OWN, beat: LAST });
        inGallery({ promptId: 'job-before', tool: 'video', images: [picture('old.mp4')] });
        await act(async () => void (await page.clip(LAST, { retry: true })));
        assert.equal(made().length, 2);
      },
    'desk, from the Story’s own picture, its still failed and in the Gallery': async content => {
      const beat = { ...BEAT, promptId: 'still-before', stillStatus: 'error' } as RoleplayStoryBeat;
      const page = await desk(content, { playAs: 'photo', own: OWN, beat });
      inGallery({ promptId: 'still-before', tool: 'roleplay', status: 'error', images: [] });
      await act(async () => void (await page.clip(beat)));
      assert.equal(made().length, 2);
    },
    'desk, Retry of a clip from a still, the last clip in the Gallery': async content => {
      const beat = { ...LAST, ...FROM_STILL };
      const page = await desk(content, { beat });
      inGallery({ promptId: 'job-before', tool: 'video', images: [picture('old.mp4')] });
      await act(async () => void (await page.clip(beat, { retry: true })));
      assert.equal(made().length, 2);
    },
    'desk, Continue from a clip': async content => {
      const page = await desk(content, { beat: LAST });
      inGallery({ promptId: 'job-before', tool: 'video', images: [picture('old.mp4')] });
      const source = { imageUrl: LAST.clipUrl!, parentPromptId: 'job-before', fromClip: true };
      await act(async () => void (await page.clip(BEAT, { source })));
      const [clip] = made().filter(entry => entry.promptId === `job-${posted}`);
      assert.deepEqual([made().length, clip?.derivedKind], [2, 'extend']);
    },
    'desk, from its text, its still failed and in the Gallery': async content => {
      const beat = { ...BEAT, promptId: 'still-before', stillStatus: 'error' } as RoleplayStoryBeat;
      const page = await desk(content, { beat });
      inGallery({ promptId: 'still-before', tool: 'roleplay', status: 'error', images: [] });
      await act(async () => void (await page.clip(beat)));
      assert.equal(made().length, 2);
    },
    'desk, from the Story’s own picture': async content => {
      const page = await desk(content, { playAs: 'photo', own: OWN });
      await act(async () => void (await page.clip(BEAT)));
    },
  };
  for (const [way, make] of Object.entries(WAYS)) {
    for (const content of ADULT) {
      it(`${way}, ${content}: with the Story’s rating, and held for the full check`, async () => {
        await make(content);
        assert.deepEqual(told(), { rating: content, full: true, read: false });
      });
    }
    // The last clip's own mark is taken along (inheritedAdultCheck).
    if (way.endsWith('just made')) continue;
    for (const content of ['clean', 'pg13']) {
      it(`${way}, ${content}: only its frames are read`, async () => {
        await make(content);
        assert.deepEqual(told(), { rating: content, full: false, read: true });
      });
    }
  }
  for (const content of [...ADULT, 'pg13']) {
    it(`from a still, ${content}: it goes by its still`, async () => {
      const page = await desk(content, { beat: WRITTEN });
      await act(async () => void (await page.send(WRITTEN)));
      await lands();
      answer = YES;
      await later();
      const [still] = made();
      assert.equal(still!.adultCheck?.state === 'pending', false);
      await act(async () => void (await page.clip(page.beat)));
      const clip = made().find(entry => entry.promptId === `job-${posted}`)!;
      assert.deepEqual([made().length, clip.parentGalleryEntryId === still!.id], [2, true]);
      assert.deepEqual(told(), { rating: undefined, full: false, read: true });
    });
  }
  // The Story has another rating than when the last clip was made.
  for (const state of ['pending', 'withheld'] as const) {
    for (const content of ['clean', 'pg13']) {
      it(`Retry, the last clip ${state}, the rating now ${content}: it follows the last clip`, async () => {
        const page = await desk(content, { beat: LAST });
        const adultCheck = { state, at: 1, ...(state === 'pending' ? { sweep: true } : {}) };
        const images = [picture('old.mp4')];
        inGallery({ promptId: 'job-before', tool: 'video', images, adultCheck });
        await act(async () => void (await page.clip(LAST, { retry: true })));
        const clip = made().find(entry => entry.promptId === `job-${posted}`);
        assert.deepEqual(
          [clip?.adultCheck?.state, clip?.adultCheck?.classify === true],
          [state, false]
        );
      });
    }
  }
});
