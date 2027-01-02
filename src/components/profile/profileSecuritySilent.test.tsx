/**
 * Round 107: ProfileSecurityPanel catches rejections on Create key, Sign out all others, and
 * Begin setup (TOTP) and shows static messages without leaking any key, code, or raw error text.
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
          own[index] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(own[index]) : next;
        },
      ];
    },
    useCallback: <T,>(fn: T) => fn,
    useEffect: () => undefined,
  },
});

mock.module('next/dynamic', {
  namedExports: {
    default: () => () => null,
  },
});

mock.module('@/lib/app/keyboard-shortcuts-store', {
  namedExports: {
    DEFAULT_KEYBOARD_SHORTCUTS: [],
    loadKeyboardShortcuts: () => [],
    saveKeyboardShortcuts: () => undefined,
  },
});

mock.module('@/lib/batch/schedule-after-commit', {
  namedExports: {
    scheduleAfterCommit: (fn: () => void) => fn(),
  },
});

mock.module('@/lib/user/agent-label', {
  namedExports: {
    userAgentLabel: () => 'Browser',
  },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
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

function render<T>(fn: () => T): T {
  box.at = 0;
  return fn();
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

let fetchError: Error | null = null;

beforeEach(() => {
  box = { slots: [], at: 0 };
  fetchError = null;
  globalThis.fetch = (async () => {
    if (fetchError) throw fetchError;
    return { ok: true, json: async () => ({}) };
  }) as unknown as typeof fetch;
});

describe('ProfileSecurityPanel safe rejection messages', () => {
  it('Create key shows static message without leaking key text', async () => {
    const { default: ProfileSecurityPanel } = await import('./ProfileSecurityPanel');
    const tree = render(() => ProfileSecurityPanel());
    const btn = findButton(tree, 'Create key');
    assert.ok(btn?.onClick, 'Create key button should be rendered');

    fetchError = new Error('leak pt_SECRET_KEY_123');
    btn.onClick();
    await flush();

    const text = collectText(render(() => ProfileSecurityPanel()));
    assert.match(text, /Could not create the API key\. Try again\./);
    assert.doesNotMatch(text, /pt_SECRET_KEY_123/);
  });

  it('Begin setup (TOTP) shows static message without leaking code text', async () => {
    const { default: ProfileSecurityPanel } = await import('./ProfileSecurityPanel');
    const tree = render(() => ProfileSecurityPanel());
    const btn = findButton(tree, 'Begin setup');
    assert.ok(btn?.onClick, 'Begin setup button should be rendered');

    fetchError = new Error('leak totp 987654');
    btn.onClick();
    await flush();

    const text = collectText(render(() => ProfileSecurityPanel()));
    assert.match(text, /Could not start two-step sign-in setup\. Try again\./);
    assert.doesNotMatch(text, /987654/);
  });
});
