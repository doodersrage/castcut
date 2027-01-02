/**
 * #1121: Shared HeldBestJobsControls used by both desk QueueOrchestrationPanel and phone
 * MobileQueueTool shows only the toggle when idle on phone, shows count/Flush/Clear when held
 * or hold is on, and asks with count before clearing.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { isValidElement, type ReactNode } from 'react';

const loseCalls: Array<{ text: string; ask: { lost: string[]; testId: string } }> = [];
mock.module('@/components/ui/confirm-loss', {
  namedExports: {
    loseWithUndo: async (input: {
      act: () => void;
      text: string;
      ask: { lost: string[]; testId: string };
    }) => {
      loseCalls.push({ text: input.text, ask: input.ask });
      input.act();
    },
  },
});

const clearedCalls: number[] = [];
mock.module('@/lib/queue/held-max-queue', {
  namedExports: {
    HELD_MAX_JOBS_LIMIT: 100,
    clearHeldMaxJobs: () => {
      clearedCalls.push(1);
    },
    restoreClearedHeldMaxJobs: () => 'ok',
  },
});

mock.module('@/lib/app/toast', {
  namedExports: { pushAppToast: () => undefined },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  disabledReason?: string | null;
  'data-testid'?: string;
};

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  if (isValidElement<AnyProps>(node)) return collectText(node.props.children);
  return '';
}

function findButton(node: ReactNode, label: string): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props.children === label) return node.props;
  return findButton(node.props.children, label);
}

beforeEach(() => {
  loseCalls.length = 0;
  clearedCalls.length = 0;
});

describe('HeldBestJobsControls (#1121)', () => {
  it('phone idle state shows only Hold Best until idle toggle', async () => {
    const { default: HeldBestJobsControls } = await import('./HeldBestJobsControls');
    const tree = HeldBestJobsControls({
      heldJobs: [],
      holdMaxUntilIdle: false,
      flushing: false,
      onToggleHold: () => undefined,
      onFlush: () => undefined,
      onStatus: () => undefined,
      showCount: true,
      onlyToggleWhenIdle: true,
    });
    const text = collectText(tree);
    assert.match(text, /Hold Best until idle/);
    assert.doesNotMatch(text, /Held Best jobs:/);
    assert.equal(findButton(tree, 'Flush held Best'), null);
    assert.equal(findButton(tree, 'Clear held'), null);
  });

  it('shows count, Flush, and Clear (asking with count) when jobs are held', async () => {
    const { default: HeldBestJobsControls } = await import('./HeldBestJobsControls');
    const heldJobs = [
      { id: '1', kind: 'upscale', label: 'A' },
      { id: '2', kind: 'refine', label: 'B' },
    ] as never[];
    let flushedCount = 0;
    const statuses: Array<string | null> = [];
    const tree = HeldBestJobsControls({
      heldJobs,
      holdMaxUntilIdle: false,
      flushing: false,
      onToggleHold: () => undefined,
      onFlush: jobs => {
        flushedCount = jobs.length;
      },
      onStatus: msg => statuses.push(msg),
      showCount: true,
      onlyToggleWhenIdle: true,
    });
    const text = collectText(tree);
    assert.match(text, /Held Best jobs:\s*2/);
    assert.equal(findButton(tree, 'Flush held Best')?.disabledReason, null);
    findButton(tree, 'Flush held Best')?.onClick?.();
    assert.equal(flushedCount, 2);

    findButton(tree, 'Clear held')?.onClick?.();
    assert.equal(clearedCalls.length, 1);
    assert.equal(loseCalls[0]?.ask.testId, 'queue-clear-held-question');
    assert.deepEqual(loseCalls[0]?.ask.lost, ['2 held Best jobs']);
    assert.deepEqual(statuses, ['Cleared held Best jobs.']);
  });
});
