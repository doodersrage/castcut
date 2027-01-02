/**
 * Round 122: Cut disabled buttons (CutContinuity, CutLutControl, CutMarkers) expose plain
 * disabledReason text so keyboard and touch users can read why they can't apply.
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
  },
});
mock.module('@/lib/video/cut-lut', {
  namedExports: { parseCubeLut: () => ({ size: 2, data: [] }), storeLut: () => 'lut-1' },
});
mock.module('@/lib/film/review-notes', {
  namedExports: { reviewTimeLabel: () => '0:01' },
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

describe('Round 122 Cut disabled reasons', () => {
  it('CutLutControl exposes disabledReason on Add/Change and Remove', async () => {
    const { default: CutLutControl } = await import('./CutLutControl');
    const tree = CutLutControl({
      value: { crossfadeSec: 0, audioBedUrl: '', lut: { name: 'Warm.cube' } } as never,
      onChange: () => undefined,
      disabled: true,
      testIdPrefix: 'cut',
    });
    assert.equal(findByTestId(tree, 'cut-lut-pick')?.disabledReason, 'Wait until this cut is ready.');
    assert.equal(findByTestId(tree, 'cut-lut-clear')?.disabledReason, 'Wait until this cut is ready.');
  });

  it('CutMarkers exposes disabledReason on Add marker and Remove', async () => {
    const { default: CutMarkers } = await import('./CutMarkers');
    const tree = CutMarkers({
      markers: [{ id: 'm1', timeSec: 1, note: 'hi' }],
      time: 1,
      disabled: true,
      onAdd: () => undefined,
      onSeek: () => undefined,
      onNote: () => undefined,
      onChapter: () => undefined,
      onRemove: () => undefined,
    } as never);
    assert.equal(findByTestId(tree, 'cut-marker-add')?.disabledReason, 'Wait until this cut is ready.');
    assert.equal(findByTestId(tree, 'cut-marker-remove')?.disabledReason, 'Wait until this cut is ready.');
  });
});
