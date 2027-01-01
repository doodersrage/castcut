/**
 * #641 (Round 86 A): tests for PlayCampaignShareLookPackSection look-pack import handler:
 * 1) a duplicate name is numbered ("Summer 2") and the status line says the numbered name;
 * 2) a 17th pack shows the error in the status line, saves no look pack, and does not change URL.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { createBlankCharacter, getCharacter, saveCharacters } from '../character/os';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { addCharacterLookPack, lookPacksOf } from './cast';

type Props = Record<string, unknown>;
type El = { type: unknown; props: Props };

let state: unknown[] = [];
let refs: Array<{ current: unknown }> = [];
let si = 0;
let ri = 0;

mock.module('react', {
  namedExports: {
    ...React,
    useState(initial: unknown) {
      const idx = si++;
      if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
      return [
        state[idx],
        (next: unknown) => {
          state[idx] = typeof next === 'function' ? next(state[idx]) : next;
        },
      ];
    },
    useRef(initial: unknown) {
      const idx = ri++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useEffect: () => undefined,
    useMemo: (make: () => unknown) => make(),
    useCallback: (fn: unknown) => fn,
    useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
    useId: () => 'id',
  },
});

const portableSummer = {
  name: 'Summer',
  pack: { version: 1 as const, source: 'saved' as const, notes: 'sundress', savedAt: 1 },
};

const savedPacks: unknown[] = [];
mock.module('@/lib/look/pack', {
  namedExports: {
    parseLookPackFile: async () => portableSummer,
    downloadLookPackFile: () => undefined,
    copyPortableLookPackShareLink: async () => ({ ok: true }),
    saveLookPack: (pack: unknown) => void savedPacks.push(pack),
  },
});

function find(node: unknown, pred: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) {
    for (const c of node) {
      const hit = find(c, pred);
      if (hit) return hit;
    }
    return undefined;
  }
  const el = node as El | null;
  if (!el?.props) return undefined;
  return pred(el) ? el : find(el.props.children, pred);
}

const makePack = (notes: string) =>
  ({ version: 1 as const, source: 'saved' as const, notes, savedAt: 1 }) as never;

function fillSixteenPacks(charId: string) {
  for (let i = 1; i <= 16; i += 1) {
    addCharacterLookPack(charId, `Pack ${i}`, makePack(`note ${i}`));
  }
}

let ShareSection: (props: Props) => unknown;
before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage: storage,
      location: {
        pathname: '/play',
        search: '?character=cast-a',
        href: 'http://localhost/play?character=cast-a',
      },
      dispatchEvent: () => true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    configurable: true,
  });
  ShareSection = (await import('../../components/play/PlayCampaignShareLookPackSection'))
    .default as never;
});

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  saveCharacters([{ ...createBlankCharacter('Alice'), id: 'cast-a' }]);
  savedPacks.length = 0;
  state = [];
  refs = [];
  si = 0;
  ri = 0;
});

describe('PlayCampaignShareLookPackSection importer (#641)', () => {
  it('taken name: reports numbered name "Summer 2"', async () => {
    addCharacterLookPack('cast-a', 'Summer', makePack('first'));
    const statuses: string[] = [];
    const replaced: string[] = [];
    const tree = ShareSection({
      characterId: 'cast-a',
      character: getCharacter('cast-a'),
      activeLookPack: null,
      effectiveLookPackId: undefined,
      persistCharacter: () => undefined,
      replacePlay: (url: string) => replaced.push(url),
      setStatus: (s: string) => statuses.push(s),
    });
    const input = find(tree, el => el.props['data-testid'] === 'play-look-pack-import');
    assert.ok(input, 'import input rendered');
    (input.props.onChange as (e: { target: { files: File[]; value: string } }) => void)({
      target: { files: [new File(['{}'], 'summer.json')], value: 'summer.json' },
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(statuses[0], 'Imported "Summer 2" onto Alice.');
    assert.equal(replaced.length, 1);
    assert.equal(savedPacks.length, 1);
  });

  it('17th pack: shows error in status line, does not call saveLookPack or replacePlay', async () => {
    fillSixteenPacks('cast-a');
    const statuses: string[] = [];
    const replaced: string[] = [];
    const tree = ShareSection({
      characterId: 'cast-a',
      character: getCharacter('cast-a'),
      activeLookPack: null,
      effectiveLookPackId: undefined,
      persistCharacter: () => undefined,
      replacePlay: (url: string) => replaced.push(url),
      setStatus: (s: string) => statuses.push(s),
    });
    const input = find(tree, el => el.props['data-testid'] === 'play-look-pack-import');
    assert.ok(input, 'import input rendered');
    (input.props.onChange as (e: { target: { files: File[]; value: string } }) => void)({
      target: { files: [new File(['{}'], 'summer.json')], value: 'summer.json' },
    });
    await new Promise(r => setTimeout(r, 20));
    assert.match(statuses[0] ?? '', /16 look packs/i);
    assert.equal(replaced.length, 0, 'must not change address when refused');
    assert.equal(savedPacks.length, 0, 'must not stage look pack when refused');
    assert.equal(lookPacksOf(getCharacter('cast-a')!).length, 16);
  });
});
