/**
 * Round 111: ShortMomentScene "Plan with the LLM" clears busy and shows the error message when
 * planShortMomentWithLlm rejects instead of failing silently.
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
    useMemo: <T,>(fn: () => T) => fn(),
    useEffect: () => undefined,
  },
});

mock.module('@/hooks/useNsfwGeneratorEnabled', {
  namedExports: {
    useNsfwGeneratorEnabled: () => false,
  },
});

let planError: Error | null = null;
mock.module('@/lib/day/scene-links', {
  namedExports: {
    coverShortMoment: async () => null,
    planShortMomentWithLlm: async () => {
      if (planError) throw planError;
      return null;
    },
    scenePagePath: () => '/scenes',
  },
});

mock.module('@/lib/day/short-moments', {
  namedExports: {
    shortMomentHasMore: () => false,
    shortMomentsOf: () => [],
  },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  loading?: boolean;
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
  if (node.props.testId === testId || node.props['data-testid'] === testId) {
    return node.props;
  }
  return findByTestId(node.props.children, testId);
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
  planError = null;
});

describe('ShortMomentScene Plan with the LLM rejection', () => {
  it('clears busy and shows error when planShortMomentWithLlm rejects', async () => {
    const { default: ShortMomentScene } = await import('./ShortMomentScene');
    const moment = {
      sceneId: 'sc1',
      daySlot: 'morning',
      shots: [{ shot: { byRules: true }, scene: { id: 's1', fromScript: { scriptId: 'scr1' } } }],
    };
    const root = ShortMomentScene({
      moment: moment as never,
      castId: 'c1',
      leadSpeakers: [],
    });
    assert.ok(isValidElement<AnyProps>(root));
    const replanEl = root.props.children as React.ReactElement<unknown>;
    assert.ok(isValidElement(replanEl) && typeof replanEl.type === 'function');
    const RulesReplan = replanEl.type as (p: unknown) => ReactNode;

    box.at = 0;
    const tree = RulesReplan(replanEl.props);
    const btn = findByTestId(tree, 'short-plan-llm-morning');
    assert.ok(btn?.onClick, 'short-plan-llm-morning should be rendered');

    planError = new Error('llm plan boom');
    btn.onClick();
    await flush();

    box.at = 0;
    const after = RulesReplan(replanEl.props);
    const afterBtn = findByTestId(after, 'short-plan-llm-morning');
    assert.equal(afterBtn?.loading, false);
    assert.match(collectText(after), /llm plan boom/);
  });
});
