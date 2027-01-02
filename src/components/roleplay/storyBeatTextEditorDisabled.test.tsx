/**
 * Round 118: StoryBeatTextEditor Save scene gives a plain title when disabled.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';

let box: { slots: unknown[]; at: number } = { slots: [], at: 0 };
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

describe('StoryBeatTextEditor Save scene disabled reason', () => {
  it('explains why Save scene is disabled when empty or saving', async () => {
    const { default: StoryBeatTextEditor } = await import('./StoryBeatTextEditor');
    box = { slots: [], at: 0 };
    const empty = StoryBeatTextEditor({
      beat: { title: '   ', blurb: '   ' },
      disabled: false,
      onSave: () => true,
      onCancel: () => undefined,
    });
    assert.equal(
      findByTestId(empty, 'story-beat-edit-save')?.disabledReason,
      'Write the scene text first.'
    );

    box = { slots: [], at: 0 };
    const saving = StoryBeatTextEditor({
      beat: { title: 'Scene 1', blurb: 'A scene.' },
      disabled: true,
      onSave: () => true,
      onCancel: () => undefined,
    });
    assert.equal(
      findByTestId(saving, 'story-beat-edit-save')?.disabledReason,
      'Wait for saving to finish.'
    );
  });
});
