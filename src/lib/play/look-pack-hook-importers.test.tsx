/**
 * #641 (Round 88): tests for the two remaining look-pack import handlers:
 * 1) useCharacterHomeOrchestration.importLookPack — taken name & 17th pack
 * 2) usePlayCampaignWizardOrchestration share-link effect — taken name & 17th pack (also checks
 *    that clearLookPackShareHash is NOT called when refused so the shared link isn't lost).
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { createBlankCharacter, getCharacter, saveCharacters } from '../character/os';
import { loadSettingsCache, saveSharedSettings } from '../settings/cache';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { addCharacterLookPack, lookPacksOf } from './cast';

const address = { pathname: '/play', search: '?character=cast-a', href: 'http://localhost/play?character=cast-a' };
const replaced: string[] = [];
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({
      push: (u: string) => void replaced.push(u),
      replace: (u: string) => void replaced.push(u),
      prefetch: () => undefined,
    }),
    usePathname: () => address.pathname,
    useSearchParams: () => new URLSearchParams(address.search),
  },
});

const portableSummer = {
  name: 'Summer',
  pack: { version: 1 as const, source: 'saved' as const, notes: 'sundress', savedAt: 1 },
};
let hashCleared = 0;
let hashPortable: typeof portableSummer | null = null;
const savedPacks: unknown[] = [];

mock.module('@/lib/look/pack', {
  namedExports: {
    parseLookPackFile: async () => portableSummer,
    downloadLookPackFile: () => undefined,
    copyPortableLookPackShareLink: async () => ({ ok: true }),
    saveLookPack: (pack: unknown) => void savedPacks.push(pack),
    loadLookPack: () => null,
    readPortableLookPackFromHash: () => hashPortable,
    clearLookPackShareHash: () => {
      hashCleared += 1;
    },
  },
});

type CharHomeHook = typeof import('../../hooks/useCharacterHomeOrchestration').useCharacterHomeOrchestration;
type WizardHook = typeof import('../../hooks/usePlayCampaignWizardOrchestration').usePlayCampaignWizardOrchestration;

let useCharHome: CharHomeHook;
let useWizard: WizardHook;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let charHome!: ReturnType<CharHomeHook>;
let wizard!: ReturnType<WizardHook>;

const showChar = (v: ReturnType<CharHomeHook>) => void (charHome = v);
const showWizard = (v: ReturnType<WizardHook>) => void (wizard = v);

function CharHomeHost() {
  showChar(useCharHome('cast-a'));
  return null;
}
function WizardHost() {
  showWizard(useWizard());
  return null;
}

const pause = (ms = 25) =>
  act(async () => {
    await new Promise(done => setTimeout(done, ms));
  });

const makePack = (notes: string) =>
  ({ version: 1 as const, source: 'saved' as const, notes, savedAt: 1 }) as never;

function fillSixteenPacks(charId: string) {
  for (let i = 1; i <= 16; i += 1) {
    addCharacterLookPack(charId, `Pack ${i}`, makePack(`note ${i}`));
  }
}

before(async () => {
  Object.assign(globalThis, { BroadcastChannel: undefined });
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  const kept = new Map<string, string>();
  const keptSession = new Map<string, string>();
  const storage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  };
  const sessionStore = {
    getItem: (k: string) => keptSession.get(k) ?? null,
    setItem: (k: string, v: string) => void keptSession.set(k, v),
    removeItem: (k: string) => void keptSession.delete(k),
    clear: () => keptSession.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: sessionStore,
    location: { ...address },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    defaultView: view,
    documentElement: { style: {} },
    body: { appendChild() {}, removeChild() {} },
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      setAttribute() {},
      removeAttribute() {},
      style: {},
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
  ({ useCharacterHomeOrchestration: useCharHome } = await import(
    '../../hooks/useCharacterHomeOrchestration'
  ));
  ({ usePlayCampaignWizardOrchestration: useWizard } = await import(
    '../../hooks/usePlayCampaignWizardOrchestration'
  ));
  ({ createRoot } = await import('react-dom/client'));
});

function makeContainer() {
  return Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://localhost',
    ownerDocument: document,
    appendChild() {},
    removeChild() {},
    insertBefore() {},
  });
}

beforeEach(() => {
  localStorage.clear();
  resetBrowserStorageCache();
  const alice = { ...createBlankCharacter('Alice'), id: 'cast-a' };
  saveCharacters([alice]);
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: alice.id });
  replaced.length = 0;
  savedPacks.length = 0;
  hashCleared = 0;
  hashPortable = null;
});

afterEach(async () => {
  if (root) {
    const prev = root;
    root = null;
    await act(async () => prev.unmount());
  }
});

describe('useCharacterHomeOrchestration.importLookPack (#641)', () => {
  it('taken name: reports numbered name "Summer 2"', async () => {
    addCharacterLookPack('cast-a', 'Summer', makePack('first'));
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(CharHomeHost)));
    await pause(20);
    await act(async () => {
      charHome.importLookPack(new File(['{}'], 'summer.json'));
    });
    await pause(30);
    assert.equal(charHome.lookPackStatus, 'Imported "Summer 2".');
    assert.equal(lookPacksOf(getCharacter('cast-a')!).length, 2);
  });

  it('17th pack: shows error in lookPackStatus and keeps all 16 packs', async () => {
    fillSixteenPacks('cast-a');
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(CharHomeHost)));
    await pause(20);
    await act(async () => {
      charHome.importLookPack(new File(['{}'], 'summer.json'));
    });
    await pause(30);
    assert.match(charHome.lookPackStatus ?? '', /16 look packs/i);
    assert.equal(lookPacksOf(getCharacter('cast-a')!).length, 16);
  });
});

describe('usePlayCampaignWizardOrchestration share-link import (#641)', () => {
  it('taken name: reports numbered name "Summer 2" and clears share hash', async () => {
    addCharacterLookPack('cast-a', 'Summer', makePack('first'));
    hashPortable = portableSummer;
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(WizardHost)));
    await pause(40);
    assert.equal(wizard.status, 'Imported shared look pack "Summer 2" onto Alice.');
    assert.equal(hashCleared, 1);
    assert.equal(savedPacks.length, 1);
  });

  it('17th pack: shows error, keeps share hash, does not save or navigate', async () => {
    fillSixteenPacks('cast-a');
    hashPortable = portableSummer;
    root = createRoot(makeContainer() as never);
    await act(async () => root!.render(createElement(WizardHost)));
    await pause(40);
    assert.match(wizard.status ?? '', /16 look packs/i);
    assert.equal(hashCleared, 0, 'share hash must stay when import is refused');
    assert.equal(savedPacks.length, 0, 'must not call saveLookPack when refused');
    assert.equal(replaced.length, 0, 'must not navigate when refused');
    assert.equal(lookPacksOf(getCharacter('cast-a')!).length, 16);
  });
});
