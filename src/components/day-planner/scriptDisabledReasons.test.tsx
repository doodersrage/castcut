/**
 * Round 117: ScriptSceneEditor (Rewrite, Save) and SceneScriptShots (Move shot up) give plain
 * disabledReason text matching the condition that holds now.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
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
    useId: () => 'ed',
    useRef: (initial: unknown) => (box.slots[box.at++] ??= { current: initial }),
    useEffect: () => undefined,
  },
});

mock.module('@/components/ui/ConfirmDialog', {
  namedExports: { chooseAction: async () => null },
});
mock.module('@/components/ui/confirm-loss', {
  namedExports: {
    confirmLoss: async () => false,
    loseWithUndo: async () => false,
  },
});

type AnyProps = {
  children?: ReactNode;
  disabledReason?: string | null;
  testId?: string;
  'data-testid'?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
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

describe('Round 117 Script disabled reasons', () => {
  it('ScriptSceneEditor Rewrite and Save explain why they are disabled', async () => {
    const { default: ScriptSceneEditor } = await import('./ScriptSceneEditor');
    box = { slots: [], at: 0 };
    const props = {
      sceneId: 'sc1',
      text: 'INT. ROOM\n\nHi.',
      opened: { text: 'INT. ROOM\n\nHi.', version: 1 },
      onSave: () => null,
      onUnsaved: () => undefined,
      onRewrite: async () => 'INT. ROOM\n\nRewritten.',
    } as never;

    box.at = 0;
    const closed = ScriptSceneEditor(props);
    const editBtn = findByTestId(closed, 'script-scene-edit-sc1');
    assert.ok(editBtn?.onClick);
    editBtn.onClick();

    box.at = 0;
    const open = ScriptSceneEditor(props);
    assert.equal(
      findByTestId(open, 'script-scene-rewrite')?.disabledReason,
      'Write what to change first.'
    );
    assert.equal(
      findByTestId(open, 'script-scene-save')?.disabledReason,
      'Edit the scene first.'
    );

    const textarea = findByTestId(open, 'script-scene-text');
    assert.ok(textarea?.onChange);
    textarea.onChange({ target: { value: '   ' } });

    box.at = 0;
    const empty = ScriptSceneEditor(props);
    assert.equal(
      findByTestId(empty, 'script-scene-save')?.disabledReason,
      'Write the scene first.'
    );
  });

  it('SceneScriptShots Move shot up explains why index 0 is disabled', async () => {
    const { default: SceneScriptShots } = await import('./SceneScriptShots');
    box = { slots: [], at: 0 };
    const shot = { id: 'sh1', action: 'Walks in.', line: '' };
    const tree = SceneScriptShots({
      shots: [shot],
      scene: { id: 'sc1', heading: 'INT. ROOM', text: 'Walks in.' },
      number: 1,
      castId: 'c1',
      onShots: () => undefined,
    } as never);
    assert.equal(
      findByTestId(tree, 'script-shot-up-sh1')?.disabledReason,
      'Already the first shot.'
    );
  });
});
