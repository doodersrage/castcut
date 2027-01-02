/**
 * Round 105: CastLikenessSection "Compare the looks' plates" clears comparing and shows the
 * error note instead of failing silently when compareLookPlates rejects.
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
    useMemo: <T,>(fn: () => T) => fn(),
  },
});

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

let compareError: Error | null = null;
mock.module('@/lib/character/likeness-measure-client', {
  namedExports: {
    PLATE_DRIFT_BELOW: 0.7,
    compareLookPlates: async () => {
      if (compareError) throw compareError;
      return [];
    },
    measureLookLikeness: async () => ({ measured: 0, noFace: 0 }),
    unmeasuredLookStills: () => [],
  },
});

mock.module('@/lib/character/likeness-trend', {
  namedExports: {
    likenessModelLabel: () => 'model',
    likenessTrend: () => ({ points: [], plateChanges: [], drift: null, warn: false }),
  },
});

mock.module('@/lib/character/os', {
  namedExports: {
    activeLook: () => ({ id: 'l1', name: 'Default' }),
    looksOf: () => [
      { id: 'l1', name: 'Default' },
      { id: 'l2', name: 'Evening' },
    ],
  },
});

type AnyProps = {
  children?: ReactNode;
  label?: string;
  loading?: boolean;
  onClick?: () => void;
};

function findAction(node: ReactNode, label: string): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findAction(child, label);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props.label === label) return node.props;
  return findAction(node.props.children, label);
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

beforeEach(() => {
  box = { slots: [], at: 0 };
  compareError = null;
});

describe('CastLikenessSection compareLookPlates', () => {
  it('clears comparing and shows the error note when compareLookPlates rejects', async () => {
    const { default: CastLikenessSection } = await import('./CastLikenessSection');
    const character = { id: 'c1', name: 'Bea' } as Parameters<typeof CastLikenessSection>[0]['character'];
    const tree = render(() => CastLikenessSection({ character, entries: [] }));
    const action = findAction(tree, "Compare the looks' plates");
    assert.ok(action?.onClick, 'Compare action should be rendered');

    compareError = new Error('plates boom');
    action.onClick();
    await flush();

    const after = render(() => CastLikenessSection({ character, entries: [] }));
    const afterAction = findAction(after, "Compare the looks' plates");
    assert.equal(afterAction?.loading, false);
    assert.match(collectText(after), /plates boom/);
  });
});
