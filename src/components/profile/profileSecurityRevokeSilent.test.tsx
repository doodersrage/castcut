/**
 * Round 111: ProfileSecurityPanel "Revoke" API key catches rejections and non-OK responses and
 * shows a static safe message without leaking any key or raw error text.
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
    useCallback: <T,>(fn: T) => fn,
    useEffect: () => undefined,
  },
});

mock.module('next/dynamic', {
  namedExports: { default: () => () => null },
});
mock.module('@/components/ui/confirm-loss', {
  namedExports: { confirmLoss: async () => true },
});
mock.module('@/lib/app/keyboard-shortcuts-store', {
  namedExports: {
    DEFAULT_KEYBOARD_SHORTCUTS: [],
    loadKeyboardShortcuts: () => [],
    saveKeyboardShortcuts: () => undefined,
  },
});
mock.module('@/lib/batch/schedule-after-commit', {
  namedExports: { scheduleAfterCommit: (fn: () => void) => fn() },
});
mock.module('@/lib/user/agent-label', {
  namedExports: { userAgentLabel: () => 'Browser' },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => Promise<void> | void;
};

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

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  if (isValidElement<AnyProps>(node)) return collectText(node.props.children);
  return '';
}

beforeEach(() => {
  box = {
    slots: [[{ id: 'k1', label: 'CLI', prefix: 'pt_abc', createdAt: 1 }]],
    at: 0,
  };
  globalThis.fetch = (async () => {
    throw new Error('leak pt_SECRET_999');
  }) as unknown as typeof fetch;
});

describe('ProfileSecurityPanel Revoke API key rejection', () => {
  it('shows static safe message without leaking key text', async () => {
    const { default: ProfileSecurityPanel } = await import('./ProfileSecurityPanel');
    box.at = 0;
    const tree = ProfileSecurityPanel();
    const btn = findButton(tree, 'Revoke');
    assert.ok(btn?.onClick, 'Revoke button should be rendered');

    await btn.onClick();

    box.at = 0;
    const text = collectText(ProfileSecurityPanel());
    assert.match(text, /Could not revoke that API key\. Try again\./);
    assert.doesNotMatch(text, /pt_SECRET_999/);
  });
});
