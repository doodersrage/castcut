/**
 * Round 127: ClothingEditorSheet (Save, Replace photo, Change it) exposes plain disabledReason
 * text matching the condition that holds now.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';

mock.module('react', {
  namedExports: {
    ...React,
    useState: (initial: unknown) => [
      typeof initial === 'function' ? (initial as () => unknown)() : initial,
      () => undefined,
    ],
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: () => undefined,
  },
});

mock.module('@/components/ui/SideSheet', {
  namedExports: {
    default: ({ children, footer }: { children?: ReactNode; footer?: ReactNode }) =>
      React.createElement('div', null, children, footer),
  },
});

mock.module('@/lib/fitting/saved-garments', {
  namedExports: {
    SAVED_GARMENT_CONTEXTS: [],
    editSavedFittingGarment: () => undefined,
    saveFittingGarment: () => undefined,
  },
});

type AnyProps = {
  children?: ReactNode;
  disabledReason?: string | null;
  testId?: string;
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
  if (node.props.testId === testId || node.props['data-testid'] === testId) return node.props;
  return findByTestId(node.props.children, testId);
}

describe('Round 127 ClothingEditorSheet disabled reasons', () => {
  it('explains why Change it is disabled without a picture or instruction', async () => {
    const { default: ClothingEditorSheet } = await import('./ClothingEditorSheet');
    const mount = (thumbUrl: string) => {
      const outer = ClothingEditorSheet({
        target: { kind: 'catalog', id: 'k1', label: 'Dress', description: 'red dress', thumbUrl },
        testId: 'cl-ed',
        onClose: () => undefined,
        onSaved: () => undefined,
      } as never);
      assert.ok(isValidElement(outer) && typeof outer.type === 'function');
      return (outer.type as (p: unknown) => ReactNode)(outer.props);
    };
    assert.equal(findByTestId(mount(''), 'cl-ed-change')?.disabledReason, 'Add a picture first.');
    assert.equal(
      findByTestId(mount('/api/dress.png'), 'cl-ed-change')?.disabledReason,
      'Write what to change first.'
    );
  });
});
