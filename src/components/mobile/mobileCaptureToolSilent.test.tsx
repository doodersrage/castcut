/**
 * Round 111: MobileCaptureTool "Make a starter film" (both with and without an active plate)
 * catches startStarterFilmAsking rejections and shows the error message.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';

type StateBox = { slots: unknown[]; at: number };
let box: StateBox = { slots: [], at: 0 };

mock.module('react', {
  namedExports: {
    ...React,
    useState(initial: unknown) {
      const own = box.slots;
      const index = box.at++;
      if (!(index in own)) {
        own[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      }
      return [
        own[index],
        (next: unknown) => {
          own[index] =
            typeof next === 'function' ? (next as (prev: unknown) => unknown)(own[index]) : next;
        },
      ];
    },
    useRef: (initial: unknown) => (box.slots[box.at++] ??= { current: initial }),
    useCallback: <T,>(fn: T) => fn,
    useMemo: <T,>(fn: () => T) => fn(),
    useSyncExternalStore: () => [],
  },
});

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push: () => undefined }),
  },
});
mock.module('next/link', {
  namedExports: {
    default: ({ children }: { children?: ReactNode }) => children ?? null,
  },
});

let plates: Array<{ id: string; name: string; originalUrl: string }> = [];
mock.module('@/hooks/useCachedSettings', {
  namedExports: {
    useCachedSettings: () => ({
      mounted: true,
      shared: {},
      toolSettings: { plates, activePlateId: plates[0]?.id ?? null },
      updateToolSettings: () => undefined,
    }),
  },
});
mock.module('@/hooks/usePlaySoftAdvance', {
  namedExports: {
    usePlaySoftAdvance: () => ({
      softAdvance: null,
      cancelSoftAdvance: () => undefined,
      softAdvanceHref: null,
    }),
  },
});
mock.module('@/components/PlaySoftAdvanceBanner', {
  namedExports: { default: () => null },
});
mock.module('@/components/ui/ViewState', {
  namedExports: { ToolPageSkeleton: () => null },
});

let startError: Error | null = null;
mock.module('@/components/play/startStarterFilmAsking', {
  namedExports: {
    startStarterFilmAsking: async () => {
      if (startError) throw startError;
      return null;
    },
  },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  'data-testid'?: string;
};

function findByTestId(node: ReactNode, testId: string): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props['data-testid'] === testId) return node.props;
  return findByTestId(node.props.children, testId);
}

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  if (isValidElement<AnyProps>(node)) return collectText(node.props.children);
  return '';
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  box = { slots: [], at: 0 };
  plates = [];
  startError = null;
});

describe('MobileCaptureTool starter film rejections', () => {
  it('shows error when starter film rejects with no active plate', async () => {
    const { default: MobileCaptureTool } = await import('./MobileCaptureTool');
    box.at = 0;
    const tree = MobileCaptureTool();
    const btn = findByTestId(tree, 'mobile-capture-starter-film');
    assert.ok(btn?.onClick);

    startError = new Error('starter no-plate boom');
    btn.onClick();
    await flush();

    box.at = 0;
    const after = MobileCaptureTool();
    assert.match(collectText(after), /starter no-plate boom/);
  });

  it('shows error when starter film rejects with an active plate', async () => {
    const { default: MobileCaptureTool } = await import('./MobileCaptureTool');
    plates = [{ id: 'p1', name: 'Bea', originalUrl: '/api/p1.png' }];
    box.at = 0;
    const tree = MobileCaptureTool();
    const btn = findByTestId(tree, 'mobile-capture-starter-film');
    assert.ok(btn?.onClick);

    startError = new Error('starter active-plate boom');
    btn.onClick();
    await flush();

    box.at = 0;
    const after = MobileCaptureTool();
    assert.match(collectText(after), /starter active-plate boom/);
  });
});
