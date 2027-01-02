/**
 * Round 112: UnsavedSceneTexts Copy failure shows the browser-blocked message and preserves
 * every character of the unsaved text.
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

type AnyProps = {
  children?: ReactNode;
  value?: string;
  onClick?: () => void;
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

function findTextarea(node: ReactNode): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findTextarea(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.type === 'textarea') return node.props;
  return findTextarea(node.props.children);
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
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async () => {
          throw new Error('denied');
        },
      },
    },
  });
});

describe('UnsavedSceneTexts Copy rejection', () => {
  it('shows fallback message and keeps unsaved text intact when clipboard write rejects', async () => {
    const { default: UnsavedSceneTexts } = await import('./UnsavedSceneTexts');
    const texts = [
      { id: 1, heading: 'INT. HALL', script: 'Pilot', text: 'Do not lose my line.' },
    ];
    box.at = 0;
    const tree = UnsavedSceneTexts({ texts, onDiscard: () => undefined });
    const btn = findByTestId(tree, 'script-unsaved-copy');
    assert.ok(btn?.onClick);

    btn.onClick();
    await flush();

    box.at = 0;
    const after = UnsavedSceneTexts({ texts, onDiscard: () => undefined });
    assert.equal(findTextarea(after)?.value, 'Do not lose my line.');
    assert.match(collectText(after), /didn’t allow copying/);
  });
});
