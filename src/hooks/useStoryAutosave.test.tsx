/**
 * #906: useStoryAutosave (shared by desktop useRoleplayLibraryPersist and phone
 * useMobilePlayToolOrchestrationCore) flushes a changed bible immediately when Story is left
 * (unmount) or when the tab closes (`pagehide`), even within 0.1 s of the edit.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import { act, createElement } from 'react';
import type { RoleplayToolCache } from '../lib/play/settings';
import { useStoryAutosave } from './useRoleplayLibraryPersist';

let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;

before(async () => {
  const view = Object.assign(new EventTarget(), {
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref() as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id),
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    defaultView: view,
    documentElement: { style: {} },
    body: { appendChild() {}, removeChild() {} },
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      setAttribute() {},
      removeAttribute() {},
      style: {},
    }),
  });
  Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
  ({ createRoot } = await import('react-dom/client'));
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

function makeContainer() {
  return Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://localhost',
    ownerDocument: document,
    appendChild() {},
    removeChild() {},
    insertBefore() {},
  });
}

function makeDraft(look: string): RoleplayToolCache {
  return {
    bio: { name: 'Mina', look, personality: 'Calm' },
  } as RoleplayToolCache;
}

describe('useStoryAutosave flushes bible edits on leave and pagehide (#906)', () => {
  it('saves immediately when leaving Story within 0.1 s (unmount)', async () => {
    const saved: string[] = [];
    function Host({ draft }: { draft: RoleplayToolCache }) {
      useStoryAutosave(true, draft, d => void saved.push(d.bio?.look ?? ''));
      return null;
    }
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(Host, { draft: makeDraft('Old coat') })));
    await act(async () => root!.render(createElement(Host, { draft: makeDraft('New red coat') })));
    assert.deepEqual(saved, [], 'debounce timer has not fired yet');

    // Leave Story immediately (well before 900 ms).
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
    assert.equal(saved[saved.length - 1], 'New red coat', 'unmount must flush pending bible edit');
  });

  it('saves immediately when tab closes within 0.1 s (pagehide)', async () => {
    const saved: string[] = [];
    function Host({ draft }: { draft: RoleplayToolCache }) {
      useStoryAutosave(true, draft, d => void saved.push(d.bio?.look ?? ''));
      return null;
    }
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(Host, { draft: makeDraft('Old coat') })));
    await act(async () => root!.render(createElement(Host, { draft: makeDraft('New green coat') })));
    assert.deepEqual(saved, [], 'debounce timer has not fired yet');

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    assert.equal(saved[saved.length - 1], 'New green coat', 'pagehide must flush pending bible edit');
  });
});
