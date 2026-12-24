/**
 * One tab: typed words belong to the Shot they were typed on. Two Shots at the same time of day,
 * neither with a still, once shared the line, the reply and the narration fields' own text. The
 * real editor and fields run on stand-ins for React's hooks, their state kept by key as React does.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';

type Props = Record<string, unknown>;
type Element = { type: unknown; key: string | null; props: Props };
let state: unknown[] = [];
let at = 0;
mock.module('react', {
  namedExports: {
    ...React,
    useState(initial: unknown) {
      const own = state;
      const index = at++;
      if (!(index in own)) own[index] = typeof initial === 'function' ? initial() : initial;
      return [
        own[index],
        (next: unknown) => {
          own[index] = typeof next === 'function' ? next(own[index]) : next;
        },
      ];
    },
    useRef: (initial: unknown) => (state[at++] ??= { current: initial }),
    useEffect: () => undefined,
    useMemo: (make: () => unknown) => make(),
    useCallback: (fn: unknown) => fn,
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    useId: () => 'id',
  },
});

function find(node: unknown, test: (element: Element) => boolean): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, test);
      if (found) return found;
    }
    return undefined;
  }
  const element = node as Element | null;
  if (!element?.props) return undefined;
  return test(element) ? element : find(element.props.children, test);
}

let Editor: (props: Props) => unknown;
let fields: Record<string, (props: Props) => unknown>;
before(async () => {
  Editor = (await import('./DaySlotEditor')).default as never;
  fields = {
    SpokenLineField: (await import('../SpokenLineField')).default as never,
    NarrationField: (await import('../NarrationField')).default as never,
  };
});

type Shot = { line?: string; replyLine?: string; narration?: string };
let shots: Record<string, Shot>;
let kept: Map<string, unknown[]>;
beforeEach(() => {
  shots = { close: { line: 'Hello.', replyLine: 'Hi.', narration: 'Dawn.' }, other: { line: 'Bye.' } };
  kept = new Map();
});

/** One element of a field in the editor, as drawn for this Shot. */
function control(shotId: string, field: string, testId: string): Props {
  state = [];
  at = 0;
  const editor = Editor({
    shotId,
    slot: { id: 'evening', label: 'Evening', ...shots[shotId] },
    slots: [],
    stills: [],
    dayMood: 'everyday',
    updateSlot: (_id: string, patch: Shot) => Object.assign(shots[shotId]!, patch),
    clothingSummary: '',
    renderClothingPicker: () => null,
  });
  const drawn = find(editor, element => element.type === fields[field]);
  assert.ok(drawn, field);
  const id = `${field}:${drawn.key}`;
  if (!kept.has(id)) kept.set(id, []);
  state = kept.get(id)!;
  // Twice: a value set while drawing shows on the next.
  at = 0;
  fields[field]!(drawn.props);
  at = 0;
  const found = find(fields[field]!(drawn.props), ({ props }) => props['data-testid'] === testId);
  assert.ok(found, testId);
  return found.props;
}

const FIELDS: Array<[string, string, string, keyof Shot]> = [
  ['the spoken line', 'SpokenLineField', 'day-slot-line-input', 'line'],
  ['the reply', 'SpokenLineField', 'day-slot-line-reply-input', 'replyLine'],
  ['the narration', 'NarrationField', 'day-slot-narration', 'narration'],
];

describe('another Shot opened at the same time of day, neither with a still', () => {
  for (const [what, field, testId, key] of FIELDS) {
    it(`${what}: the other Shot shows its own, and leaving the field changes nothing`, () => {
      control('close', field, testId);
      const own = shots.other![key];
      const input = control('other', field, testId);
      assert.equal(input.value, own ?? '');
      (input.onBlur as () => void)();
      assert.equal(shots.other![key] || undefined, own);
    });

    it(`${what}: words typed and not saved don’t go along`, () => {
      const input = control('close', field, testId);
      (input.onChange as (event: unknown) => void)({ target: { value: 'Half a sen' } });
      assert.equal(control('close', field, testId).value, 'Half a sen');
      assert.equal(control('other', field, testId).value, shots.other![key] ?? '');
    });
  }
});
