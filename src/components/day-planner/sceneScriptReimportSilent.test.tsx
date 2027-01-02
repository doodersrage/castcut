/**
 * Round 112: SceneScriptReimport shows an error and keeps what was typed when file.text() rejects.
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
  },
});

mock.module('@/lib/script/parse', {
  namedExports: {
    parseScript: () => null,
  },
});
mock.module('@/lib/day/scene-scripts', {
  namedExports: {
    SCRIPT_SOURCE_MAX: 50000,
  },
});
mock.module('@/lib/day/script-reimport', {
  namedExports: {
    applyReimport: () => ({}),
    reconcileScript: () => ({}),
  },
});
mock.module('@/lib/day/script-pairing', {
  namedExports: {
    pairScenes: () => [],
    scenesNotToldApart: () => false,
  },
});
mock.module('@/lib/day/script-loss', {
  namedExports: {
    scriptReimportQuestion: () => ({}),
  },
});
mock.module('@/components/ui/confirm-loss', {
  namedExports: { confirmLoss: async () => false },
});

type AnyProps = {
  children?: ReactNode;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onFile?: (file: { text: () => Promise<string> }) => void;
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
});

describe('SceneScriptReimport file.text() rejection', () => {
  it('shows error and keeps typed text when file read rejects', async () => {
    const { default: SceneScriptReimport } = await import('./SceneScriptReimport');
    const props = {
      script: { id: 'scr1', title: 'Pilot', scenes: [] },
      onApply: () => undefined,
      onClose: () => undefined,
    } as never;

    box.at = 0;
    const first = SceneScriptReimport(props);
    const textarea = findByTestId(first, 'script-reimport-text');
    assert.ok(textarea?.onChange);
    textarea.onChange({ target: { value: 'INT. KITCHEN - DAY\nKeep my draft.' } });

    box.at = 0;
    const second = SceneScriptReimport(props);
    const upload = findByTestId(second, 'script-reimport-file');
    assert.ok(upload?.onFile);

    upload.onFile({
      text: async () => {
        throw new Error('file read boom');
      },
    });
    await flush();

    box.at = 0;
    const after = SceneScriptReimport(props);
    assert.equal(findByTestId(after, 'script-reimport-text')?.value, 'INT. KITCHEN - DAY\nKeep my draft.');
    assert.match(collectText(after), /file read boom/);
  });
});
