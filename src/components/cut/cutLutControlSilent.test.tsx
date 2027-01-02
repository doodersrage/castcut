/**
 * Round 112: CutLutControl shows an error message when reading a .cube file rejects.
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
  },
});

mock.module('@/lib/video/cut-lut', {
  namedExports: {
    parseCubeLut: () => ({ size: 2, data: [] }),
    storeLut: () => 'lut-1',
  },
});

type AnyProps = {
  children?: ReactNode;
  type?: string;
  onChange?: (event: { target: { files: Array<{ name: string; size: number; text: () => Promise<string> }>; value: string } }) => void;
};

function findFileInput(node: ReactNode): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findFileInput(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props.type === 'file') return node.props;
  return findFileInput(node.props.children);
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

describe('CutLutControl file.text() rejection', () => {
  it('shows error text when reading the LUT file fails', async () => {
    const { default: CutLutControl } = await import('./CutLutControl');
    box.at = 0;
    const props = { value: { crossfadeSec: 0, audioBedUrl: '' }, testIdPrefix: 'cut', onChange: () => undefined };
    const tree = CutLutControl(props);
    const input = findFileInput(tree);
    assert.ok(input?.onChange);

    input.onChange({
      target: {
        value: 'bad.cube',
        files: [
          {
            name: 'bad.cube',
            size: 100,
            text: async () => {
              throw new Error('lut read boom');
            },
          },
        ],
      },
    });
    await flush();

    box.at = 0;
    assert.match(collectText(CutLutControl(props)), /lut read boom/);
  });
});
