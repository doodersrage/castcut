/**
 * Story's own check of a held still: one it got no answer for is asked again by the Gallery's
 * re-check; one it did get an answer for is not. The real hook runs here, on a page with no
 * elements; only the check's answer is stood in for.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import { act, createElement } from 'react';
import type { ComfyGalleryEntry } from '../../lib/gallery/comfyui-gallery';

let answer: () => Response = () => Response.json({});
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let gallery: typeof import('../../lib/gallery/comfyui-gallery');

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
    sessionStorage: storage,
    location: { pathname: '/roleplay', search: '', hash: '', href: 'http://localhost/roleplay' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const page = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: page });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  globalThis.fetch = (async (input: string | URL | Request) =>
    String(input instanceof Request ? input.url : input).includes('/api/adult-check')
      ? answer()
      : Response.json({})) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  gallery = await import('../../lib/gallery/comfyui-gallery');
});
beforeEach(() => window.localStorage.clear());
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

/** The still's mark, whether the Gallery looks at it again, and how often it was made again. */
async function looked() {
  const entry = {
    id: 'still',
    promptId: 'job-1',
    prompt: 'A woman by the window.',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: 'still.png', subfolder: '', type: 'output' }],
    adultCheck: { state: 'pending', at: 1 },
  } as ComfyGalleryEntry;
  gallery.saveComfyGallery([entry]);
  const { useStoryAdultGate } = await import('./useStoryAdultGate');
  const beat = {
    id: 'beat-1',
    title: 'A scene',
    stillTakes: [{ promptId: 'job-1', imageUrl: '/x.png', adultHold: 'checking' }],
    imagePromptId: 'job-1',
    adultHold: 'checking',
  };
  const options = { toolSettings: { story: [beat] }, shared: {} } as never;
  let redone = 0;
  const core = { queueBeat: async () => void (redone += 1) } as never;
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  function Page() {
    useStoryAdultGate(options, core);
    return null;
  }
  await act(async () => root!.render(createElement(Page)));
  const mark = () => gallery.loadComfyGallery()[0]!.adultCheck;
  for (let i = 0; i < 100 && mark()?.state === 'pending'; i += 1) {
    await act(async () => void (await new Promise(done => setTimeout(done, 10))));
  }
  const { isAdultRecheckable } = await import('../../lib/gallery/adult-recheck');
  await act(async () => void (await new Promise(done => setTimeout(done, 10))));
  const again = isAdultRecheckable(gallery.loadComfyGallery()[0]!);
  return [mark()?.state, mark()?.cause, again, redone];
}

const again = (redone: number) => ['withheld', 'unchecked', true, redone];
const FINAL = ['withheld', undefined, false, 1];
const reply = (said: object) => () => Response.json({ available: true, reply: said });
describe("Story's check of a held still", () => {
  const ROWS: [string, () => Response, unknown[]][] = [
    ['no model to ask', () => Response.json({ available: false, reply: null }), again(0)],
    ['no readable answer', () => Response.json({ available: true, reply: null }), again(1)],
    ['the server failed', () => Response.json({ error: 'no' }, { status: 500 }), again(1)],
    ['an empty answer', reply({ answer: 'unsure', confidence: 0, people: 0 }), again(1)],
    ['a no', reply({ answer: 'no', confidence: 90, people: 1, youngestAge: 16 }), FINAL],
    ['an unsure answer', reply({ answer: 'unsure', confidence: 40, people: 1 }), FINAL],
  ];
  for (const [name, said, so] of ROWS) {
    it(name, async () => {
      answer = said;
      assert.deepEqual(await looked(), so);
    });
  }
});
