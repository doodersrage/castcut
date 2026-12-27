/**
 * What the page says of a Pictures backup and of a Cast bundle: no number as a fact when the
 * download starts, then what is really in the file, once the server has written it.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';

type Props = Record<string, unknown> & { onClick?: () => void };

/** As much of a page as React needs to draw these; their handlers are called directly. */
class FakeNode extends EventTarget {
  nodeType = 1;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  style = { setProperty() {} };
  nodeValue = '';
  nodeName: string;
  tagName: string;
  constructor(name = 'DIV') {
    super();
    this.nodeName = this.tagName = name.toUpperCase();
  }
  get ownerDocument() {
    return document;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get textContent(): string {
    return this.nodeValue + this.childNodes.map(node => node.textContent).join('');
  }
  set textContent(text: string) {
    this.childNodes = [];
    this.nodeValue = text;
  }
  setAttribute() {}
  removeAttribute() {}
  click() {}
  remove() {}
  appendChild(node: FakeNode) {
    return this.insertBefore(node, null);
  }
  insertBefore(node: FakeNode, next: FakeNode | null) {
    node.parentNode?.removeChild(node);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: FakeNode) {
    this.childNodes = this.childNodes.filter(each => each !== node);
    node.parentNode = null;
    return node;
  }
}
const propsOf = (node: FakeNode) =>
  Object.entries(node).find(([key]) => key.startsWith('__reactProps$'))?.[1] as Props | undefined;
const all = (node: FakeNode): FakeNode[] => [node, ...node.childNodes.flatMap(all)];

const realTimeout = globalThis.setTimeout;
let page: FakeNode;
let root: import('react-dom/client').Root | null = null;
/** What the server says of the download when it is asked. */
let result: { state: string; message?: string } = { state: 'writing' };

const settle = () => act(async () => void (await new Promise(done => realTimeout(done, 30))));
async function press(label: string) {
  const button = all(page).find(
    node => node.nodeName === 'BUTTON' && node.textContent.startsWith(label)
  );
  assert.ok(button, `${label} is on the page`);
  await act(async () => propsOf(button)!.onClick!());
  await settle();
}
async function show(element: React.ReactElement) {
  const { createRoot } = await import('react-dom/client');
  page = new FakeNode();
  root = createRoot(page as never);
  await act(async () => root!.render(element));
}

before(() => {
  const storage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/settings', search: '', href: 'http://localhost/settings' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout,
    clearTimeout,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    documentElement: { style: {}, dataset: {} },
    body: new FakeNode('BODY'),
    createElement: (name: string) => new FakeNode(name),
    createTextNode: (text: string) =>
      Object.assign(new FakeNode('#text'), { nodeType: 3, nodeValue: text }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    // The page asks every few seconds: at once here.
    setTimeout: (run: () => void, ms = 0) => realTimeout(run, ms >= 1000 ? 1 : ms),
    fetch: async (url: string) =>
      Response.json(
        url.endsWith('&result=1')
          ? result
          : { url: '/api/storage/media-backup?ticket=t', comfyFiles: 100 }
      ),
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  result = { state: 'writing' };
});

const WRITTEN = 'With 80 ComfyUI pictures in it. 20 are not in it.';

describe('what the page says is in a backup', () => {
  it('a Pictures backup', async () => {
    const { default: Panel } = await import('./PicturesBackupPanel');
    await show(createElement(Panel));
    await press('Download pictures backup');
    assert.match(page.textContent, /plus up to 100 ComfyUI pictures.* Keep this page open: /);
    assert.doesNotMatch(page.textContent, /plus 100|Pictures backup: /);
    result = { state: 'done', message: WRITTEN };
    await settle();
    assert.ok(page.textContent.includes(`Pictures backup: ${WRITTEN}`));
    assert.doesNotMatch(page.textContent, /100/);
  });

  it('a Cast bundle', async () => {
    const real = await import('../../lib/cast/bundle-client');
    mock.module('../../lib/cast/bundle-client', {
      namedExports: {
        ...real,
        castBundleCounts: () => ({ films: 1, stills: 0 }),
        downloadCastBundle: async () => ({
          entries: 1,
          pictures: 100,
          adultHeldLeftOut: 0,
          url: '/api/storage/media-backup?ticket=t',
        }),
      },
    });
    mock.module('next/navigation', { namedExports: { useRouter: () => ({ push() {} }) } });
    const { CastExportButton } = await import('../cast/CastTransferControls');
    await show(createElement(CastExportButton, { characterId: 'someone' }));
    await press('Export bundle');
    await press('Download bundle');
    assert.match(page.textContent, /Download started: the Cast, up to 100 pictures .* Keep this page open: /);
    result = { state: 'done', message: WRITTEN };
    await settle();
    assert.ok(page.textContent.includes(`Cast bundle: ${WRITTEN}`));
  });
});
