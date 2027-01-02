/**
 * Round 124: CutRenderQueue (+ ProRes master) exposes plain disabledReason text so keyboard and
 * touch users can read why it can't apply.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { isValidElement, type ReactNode } from 'react';

mock.module('@/lib/film/cut-render-queue', {
  namedExports: {
    cutRenderDownloadUrl: () => '/dl',
    cutRenderKeptUntil: () => '',
    cutRenderLeftOutNote: () => '',
    cutRenderSoundNote: () => '',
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

describe('Round 124 CutRenderQueue disabled reason', () => {
  it('explains why + ProRes master is disabled', async () => {
    const { default: CutRenderQueue } = await import('./CutRenderQueue');
    const tree = CutRenderQueue({
      queue: [],
      profiles: [],
      disabled: true,
      onQueue: () => undefined,
      onRemove: () => undefined,
      onClear: () => undefined,
    } as never);
    assert.equal(
      findByTestId(tree, 'cut-queue-prores')?.disabledReason,
      'Wait until this cut is ready.'
    );
  });
});
