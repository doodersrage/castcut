/**
 * A scheduled batch left set to the Adult generator, which Castcut no longer has: the page says it
 * doesn't run and turns it off. Nothing else of the batch changes.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import { act, createElement } from 'react';
import type { ScheduledBatchConfig } from '@/lib/batch/scheduled-batch';

type Props = Record<string, unknown> & { onClick?: (event: unknown) => void };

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


let page: FakeNode;
let root: import('react-dom/client').Root | null = null;
let posts: [string, unknown][] = [];
let answer: () => Response = () => Response.json({ enabled: false });

before(() => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: (name: string) => new FakeNode(name),
    createTextNode: (text: string) =>
      Object.assign(new FakeNode('#text'), { nodeType: 3, nodeValue: text }),
  });
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: storage,
    location: { pathname: '/settings', search: '', href: 'http://localhost/settings' },
    document: doc,
    navigator,
    HTMLIFrameElement: class {},
    setTimeout,
    clearTimeout,
  });
  Object.assign(view, { window: view });
  Object.assign(doc, { defaultView: view });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    posts.push([url, JSON.parse(String(init.body))]);
    return answer();
  }) as typeof fetch;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  posts = [];
  answer = () => Response.json({ enabled: false });
});

const browserBatch = (patch: Partial<ScheduledBatchConfig>): ScheduledBatchConfig => ({
  enabled: true,
  intervalMinutes: 30,
  count: 5,
  target: 'nsfw-generator',
  autoQueueComfyUi: true,
  genre: 'noir',
  ...patch,
});
const serverBatch = (target: string, enabled = true) =>
  ({ enabled, persisted: true, profile: { target } }) as never;

async function show(browser: ScheduledBatchConfig, server: never | null) {
  const batch = await import('@/lib/batch/scheduled-batch');
  const { default: Notice } = await import('./RemovedBatchTargetNotice');
  const { createRoot } = await import('react-dom/client');
  batch.saveScheduledBatchConfig(browser);
  page = new FakeNode();
  root = createRoot(page as never);
  const draw = (scheduledBatch: ScheduledBatchConfig) =>
    root!.render(
      createElement(Notice, { scheduledBatch, setScheduledBatch: draw, serverStatus: server })
    );
  await act(async () => draw(browser));
  return batch;
}
async function turnOff() {
  const button = all(page).find(node => node.nodeName === 'BUTTON')!;
  await act(async () => propsOf(button)!.onClick!({ preventDefault() {}, stopPropagation() {} }));
}

describe('the notice of a batch set to the removed Adult generator', () => {
  it('a batch that is off, or set to another tool: nothing', async () => {
    await show(browserBatch({ enabled: false }), serverBatch('topics'));
    assert.equal(page.textContent, '');
  });

  it('the browser’s: said, and turned off with the rest as it was', async () => {
    const batch = await show(browserBatch({}), serverBatch('nsfw-generator', false));
    assert.match(page.textContent, /was removed from Castcut, so it no longer runs/);
    await turnOff();
    assert.equal(page.textContent, '');
    assert.deepEqual(posts, []);
    const { enabled, target, count, genre } = batch.loadScheduledBatchConfig();
    assert.deepEqual([enabled, target, count, genre], [false, 'nsfw-generator', 5, 'noir']);
  });

  it('the server’s: said, and only its switch is sent', async () => {
    await show(browserBatch({ enabled: false }), serverBatch('nsfw-generator'));
    await turnOff();
    assert.deepEqual(posts, [['/api/scheduled-batch/profile', { enabled: false }]]);
    assert.equal(page.textContent, '');
  });

  it('kept on by the server’s own setting, or refused: said, and the notice stays', async () => {
    await show(browserBatch({ enabled: false }), serverBatch('nsfw-generator'));
    answer = () => Response.json({ enabled: true });
    await turnOff();
    assert.match(page.textContent, /SERVER_SCHEDULED_BATCH=true is set/);
    answer = () => Response.json({ error: 'Only an administrator can do this.' }, { status: 403 });
    await turnOff();
    assert.match(page.textContent, /no longer runs.*Only an administrator can do this\./);
  });
});
