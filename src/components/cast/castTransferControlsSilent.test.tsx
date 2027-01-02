/**
 * Round 111: CastTransferControls "Export bundle" calls onNote when castBundleCounts throws
 * instead of leaving an unhandled rejection.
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
    useEffect: () => undefined,
  },
});

mock.module('next/navigation', {
  namedExports: { useRouter: () => ({ push: () => undefined }) },
});
mock.module('@/lib/character/os', {
  namedExports: { characterHomeHref: () => '/cast' },
});
mock.module('@/lib/gallery/adult-check', {
  namedExports: { adultHeldLeftOutMessage: () => '' },
});

mock.module('@/lib/cast/bundle-client', {
  namedExports: {
    castBundleCounts: () => {
      throw new Error('bundle counts boom');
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

function renderSubtree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(renderSubtree);
  if (!isValidElement<AnyProps>(node)) return node;
  if (typeof node.type === 'function') {
    return renderSubtree((node.type as (p: unknown) => ReactNode)(node.props));
  }
  if (node.props.children) {
    return React.cloneElement(node, {}, renderSubtree(node.props.children));
  }
  return node;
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
});

describe('CastTransferControls Export bundle rejection', () => {
  it('shows error note when castBundleCounts throws', async () => {
    const { CastExportButton } = await import('./CastTransferControls');
    box.at = 0;
    const tree = renderSubtree(CastExportButton({ characterId: 'c1' }));
    const btn = findByTestId(tree, 'cast-bundle-open');
    assert.ok(btn?.onClick, 'cast-bundle-open should be rendered');

    btn.onClick();
    await flush();

    box.at = 0;
    const after = renderSubtree(CastExportButton({ characterId: 'c1' }));
    assert.match(collectText(after), /bundle counts boom/);
  });
});
