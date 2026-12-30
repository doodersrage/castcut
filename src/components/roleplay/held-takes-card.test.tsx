/**
 * What a Story scene draws of a clip or still the adult check holds: nothing, and why, for each
 * mark and for one on the picture it was made from. The saved scene keeps its addresses, so the
 * take is back at its place once it passes. The real card and reel read the real Gallery store on
 * a page with no elements. Made-up takes; no picture is loaded.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ADULT_GATE_WAITING_MESSAGE,
  ADULT_GATE_WITHHELD_MESSAGE,
} from '@/lib/adult/adult-appearance-gate';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import type { RoleplayStoryBeat } from '@/lib/story/roleplay';
import { selectRoleplayClipTakePatch } from '@/lib/story/roleplay-gallery-takes';
import {
  TAKE_CHECK_NOT_DONE_MESSAGE,
  TAKE_NOT_READ_MESSAGE,
  shownBeat,
  takeHolds,
} from '@/lib/story/shown-takes';

const load = async () => ({
  gallery: await import('@/lib/gallery/comfyui-gallery'),
  store: await import('@/lib/gallery/db-store'),
  Card: (await import('./sections/RoleplayStoryBeatCard')).RoleplayStoryBeatCard,
  Frame: (await import('./sections/RoleplayStillFrame')).RoleplayStillFrame,
  Reel: (await import('../RoleplayStoryReel')).default,
  Edit: (await import('./StoryBeatEditContext')).StoryBeatEditProvider,
});
let m: Awaited<ReturnType<typeof load>>;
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
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => undefined,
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
  ({ createRoot } = await import('react-dom/client'));
  m = await load();
});

const STILL = '/api/comfyui/view?filename=still.png';
const CLIP = '/api/comfyui/view?filename=clip.mp4';
const FIRST_CLIP = '/api/comfyui/view?filename=first-clip.mp4';
const saved = () =>
  ({
    id: 'b1',
    at: 1,
    title: 'A scene',
    prompt: 'p',
    line: 'Hello.',
    promptId: 'still-job',
    imageUrl: STILL,
    stillStatus: 'completed',
    stillTakes: [{ promptId: 'still-job', imageUrl: STILL, stillStatus: 'completed' }],
    stillTakeIndex: 0,
    clipPromptId: 'clip-job',
    clipUrl: CLIP,
    clipStatus: 'completed',
    clipTakes: [
      { clipPromptId: 'first-clip-job', clipUrl: FIRST_CLIP, clipStatus: 'completed' },
      { clipPromptId: 'clip-job', clipUrl: CLIP, clipStatus: 'completed' },
    ],
    clipTakeIndex: 1,
  }) as RoleplayStoryBeat;

type Mark = ComfyGalleryEntry['adultCheck'];
const PASSED = { state: 'passed' } as Mark;
const AGE = { state: 'withheld', cause: 'age' } as Mark;
const row = (id: string, adultCheck: Mark, parentGalleryEntryId?: string) =>
  ({
    id,
    promptId: `${id}-job`,
    prompt: 'p',
    status: 'completed',
    queuedAt: 1,
    comfyUrl: 'http://127.0.0.1:1',
    images: [],
    adultCheck,
    parentGalleryEntryId,
  }) as unknown as ComfyGalleryEntry;
const rows = (marks: { still?: Mark; clip?: Mark }) => [
  row('still', marks.still ?? PASSED),
  row('first-clip', PASSED, 'still'),
  row('clip', marks.clip ?? PASSED, 'still'),
];
const gallery = (marks: { still?: Mark; clip?: Mark }) => m.gallery.saveComfyGallery(rows(marks));
const refresh = (marks: { still?: Mark; clip?: Mark }) =>
  act(async () => {
    gallery(marks);
    m.store.notifyGalleryUpdated();
  });

type Props = Record<string, unknown> & { children?: unknown };
type Element = { type?: unknown; props?: Props };
function all(tree: unknown, wanted: (node: Element) => boolean): Props[] {
  if (Array.isArray(tree)) return tree.flatMap(one => all(one, wanted));
  const node = tree as Element | null;
  if (!node?.props) return [];
  return [...(wanted(node) ? [node.props] : []), ...all(node.props.children, wanted)];
}
const byId = (tree: unknown, id: string): Props | undefined =>
  all(tree, node => node.props?.['data-testid'] === id)[0];

async function draw(Page: () => null) {
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  const edit = {
    media: { busy: null },
    atWork: () => false,
    extending: null,
    voicingKey: null,
    rewritingKey: null,
    extendResult: null,
    extendRequestFor: () => null,
  };
  root = createRoot(container as never);
  await act(async () =>
    root!.render(createElement(m.Edit, { value: edit as never }, createElement(Page)))
  );
}
const CLIP_BUTTONS = [
  'story-beat-finish',
  'story-beat-realism',
  'story-beat-restyle',
  'story-beat-extend',
  'story-beat-take-voice',
];

/** What the card draws now, and its buttons. */
async function mount(beat: RoleplayStoryBeat) {
  const calls: string[] = [];
  const patches: Partial<RoleplayStoryBeat>[] = [];
  let tree: unknown;
  await draw(() => {
    tree = m.Card({
      beat,
      index: 0,
      liveUrl: null,
      busy: false,
      onOpen: () => undefined,
      onRetry: () => void calls.push('retry'),
      onExtend: () => void calls.push('extend'),
      onRetryClip: () => void calls.push('retry clip'),
      onAnimate: () => void calls.push('animate'),
      onSelectClipTake: (of, index) => void patches.push(selectRoleplayClipTakePatch(of, index)),
    });
    return null;
  });
  const frame = () => all(tree, node => node.type === m.Frame)[0]!;
  return {
    calls,
    patches,
    frame,
    see: () => {
      const html = renderToStaticMarkup(createElement(m.Frame, frame() as never));
      const why = (id: string) => byId(tree, id)?.children as string | undefined;
      return {
        still: html.includes('src="/api/comfyui/view?filename=still.png'),
        clip: /<(?:video|img)[^>]*clip\.mp4/.test(html),
        rendering: /Animating|Rendering|progressbar/.test(html),
        page: /(\d) \/ (\d)/.exec(html.replaceAll('<!-- -->', ''))?.[0],
        clipWhy: why('story-beat-clip-held')?.replace('The clip. ', ''),
        stillWhy: why('story-beat-withheld'),
      };
    },
    buttons: () =>
      CLIP_BUTTONS.map(id => [byId(tree, id)?.disabled, byId(tree, id)?.title] as const),
    button: (id: string) => byId(tree, id),
    directing: () =>
      all(tree, node => (node.type as { name?: string })?.name === 'StoryDirector').length === 1,
  };
}

beforeEach(async () => {
  window.localStorage.clear();
  await m.store.hydrateGalleryStore();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

const NO_ANSWER = 'the adult check could not run (no vision model found)';
const MARKS: [string, Mark, string][] = [
  ['waiting for its check', { state: 'pending' } as Mark, TAKE_CHECK_NOT_DONE_MESSAGE],
  [
    'waiting after no answer',
    { state: 'pending', sweep: true, reason: NO_ANSWER } as Mark,
    ADULT_GATE_WAITING_MESSAGE,
  ],
  ['unchecked', { state: 'unchecked' } as Mark, ADULT_GATE_WAITING_MESSAGE],
  ['withheld', AGE, ADULT_GATE_WITHHELD_MESSAGE],
];
const PLAYS = {
  still: false,
  clip: true,
  rendering: false,
  page: '2 / 2',
  clipWhy: undefined,
  stillWhy: undefined,
};

describe('a Story scene and what the adult check holds', () => {
  it('passed: the clip plays, and its buttons are on', async () => {
    gallery({});
    const card = await mount(saved());
    assert.equal(card.see().clip, true);
    assert.deepEqual({ ...card.see(), still: false }, PLAYS);
    const off = card.buttons().map(([disabled]) => disabled);
    assert.deepEqual(off, CLIP_BUTTONS.map(() => false));
  });

  for (const [name, mark, why] of MARKS) {
    it(`a clip ${name}: the still is drawn, it says why, and the clip is back once it passes`, async () => {
      gallery({ clip: mark });
      const beat = saved();
      const card = await mount(beat);
      assert.deepEqual(card.see(), { ...PLAYS, still: true, clip: false, clipWhy: why });
      assert.deepEqual(card.buttons(), CLIP_BUTTONS.map(() => [true, why]));
      // Made again by hand still works; nothing starts by itself.
      assert.equal(card.button('story-beat-retry-clip')?.disabled, false);
      assert.deepEqual(card.calls, []);
      // Another take is chosen: what is saved still has every address.
      (card.frame().onSelectClipTake as (index: number) => void)(0);
      const addresses = card.patches[0]!.clipTakes?.map(take => take.clipUrl);
      assert.deepEqual([card.patches[0]!.clipUrl, addresses], [FIRST_CLIP, [FIRST_CLIP, CLIP]]);
      assert.deepEqual(beat, saved());
      await refresh({});
      assert.deepEqual({ ...card.see(), still: false }, PLAYS);
    });

    it(`a still ${name}, with its clip: neither is drawn, and both are back after`, async () => {
      gallery({ still: mark });
      const beat = saved();
      const card = await mount(beat);
      const seen = card.see();
      assert.deepEqual(
        [seen.still, seen.clip, seen.rendering, seen.stillWhy, seen.clipWhy],
        [false, false, false, why, why]
      );
      assert.deepEqual(card.buttons(), CLIP_BUTTONS.map(() => [true, why]));
      assert.deepEqual([beat, card.calls], [saved(), []]);
      await refresh({});
      assert.deepEqual({ ...card.see(), still: false }, PLAYS);
    });
  }

  it('a still held by the picture it was made from, with no clip: not drawn, and no clip offered', async () => {
    m.gallery.saveComfyGallery([row('source', AGE), row('still', PASSED, 'source')]);
    const { clipTakes: _t, clipTakeIndex: _i, clipUrl: _u, clipStatus: _s, clipPromptId: _p, ...beat } = saved();
    const card = await mount(beat as RoleplayStoryBeat);
    assert.deepEqual([card.see().still, card.see().stillWhy], [false, ADULT_GATE_WITHHELD_MESSAGE]);
    assert.equal(card.button('story-beat-retry')?.disabled, false);
    const made = JSON.stringify(card.frame());
    assert.equal(made.includes('still.png'), false);
  });

  it('a still that becomes held while the Director is open on it: the sheet closes', async () => {
    gallery({});
    const card = await mount(saved());
    await act(async () => (card.button('story-beat-director')!.onClick as () => void)());
    assert.equal(card.directing(), true);
    await refresh({ still: AGE });
    assert.equal(card.directing(), false);
    await refresh({});
    assert.equal(card.directing(), false, 'it does not open again by itself');
  });

  it('a clip whose Gallery row is gone plays as before; a kept copy is known by its address', async () => {
    m.gallery.saveComfyGallery([row('still', PASSED)]);
    const gone = await mount(saved());
    assert.equal(gone.see().clip, true);
    await act(async () => root!.unmount());
    gallery({ clip: AGE });
    const kept = await mount({
      ...saved(),
      clipPromptId: undefined,
      clipUrl: '/api/gallery/media/clip?variant=original',
      clipTakes: undefined,
      clipTakeIndex: undefined,
    });
    assert.equal(kept.see().clipWhy, ADULT_GATE_WITHHELD_MESSAGE);
  });

  it('the reel: neither its player, its strip nor full size has the held clip', async () => {
    gallery({ clip: AGE });
    let tree: unknown;
    const story = [saved(), { ...saved(), id: 'b2', title: 'Another' }];
    await draw(() => {
      tree = m.Reel({ story, layout: 'stage' } as never);
      return null;
    });
    const media = () =>
      JSON.stringify(
        all(tree, node => node.type !== m.Card).map(({ children: _, ...props }) => props)
      );
    const badge = () => byId(tree, 'story-stage-thumb-clip') !== undefined;
    assert.deepEqual([media().includes('still.png'), badge()], [true, false]);
    const card = all(tree, node => node.type === m.Card)[0]!;
    await act(async () => (card.onOpen as () => void)());
    assert.deepEqual([media().includes('"images"'), media().includes('clip.mp4')], [true, false]);
    await refresh({});
    assert.deepEqual([media().includes('clip.mp4'), badge()], [true, true]);
  });

  it('before the whole Gallery is read, a clip with no row yet is not played', () => {
    const at = (entries: ComfyGalleryEntry[], read: 'part' | 'all' | 'failed') => {
      const { beat, clip } = shownBeat(saved(), takeHolds(entries, read));
      return [beat.clipUrl, clip?.why];
    };
    assert.deepEqual(at([row('still', PASSED)], 'part'), [undefined, TAKE_NOT_READ_MESSAGE]);
    assert.deepEqual(at([], 'failed'), [
      undefined,
      "Not shown: the Gallery couldn't be read. Reload the page.",
    ]);
    // Its row is in, but not that of the picture it was made from.
    assert.deepEqual(at([row('clip', PASSED, 'still')], 'part'), [undefined, TAKE_NOT_READ_MESSAGE]);
    assert.deepEqual(at(rows({}), 'part'), [CLIP, undefined]);
    assert.deepEqual(at([], 'all'), [CLIP, undefined]);
  });
});
