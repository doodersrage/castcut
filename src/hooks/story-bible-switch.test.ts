/**
 * A writer can finish after Story has moved to another Cast. Run the shared desk/phone
 * bible hook against the real Cast and Story stores with a deferred writer response.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { createBlankCharacter, getCharacter, saveCharacters } from '../lib/character/os';
import { saveCharacterBio } from '../lib/play/cast';
import { DEFAULT_ROLEPLAY_TOOL_CACHE } from '../lib/play/settings';
import { loadToolSettings, saveToolSettings } from '../lib/settings/cache';
import { resetBrowserStorageCache } from '../lib/storage/browser-storage';
import {
  getRoleplayLibrarySession,
  snapshotRoleplaySession,
  upsertRoleplayLibrarySession,
} from '../lib/story/roleplay-library';
import { getSystemTrayMessages, clearSystemTrayMessages } from '../lib/app/system-tray-messages';

const A = 'cast-a';
const B = 'cast-b';
const original = { name: 'Ada', look: 'red coat', personality: 'Patient.' };
const other = { name: 'Bea', look: 'blue coat', personality: 'Quick.' };
const finished = { name: 'Ada', look: 'green coat', personality: 'Curious.' };
const scene = (castId: string) => ({
  id: 'one',
  title: 'Arrival',
  blurb: 'A train arrives.',
  at: 1,
  castId,
});
const store = new Map<string, string>();
const realWindow = globalThis.window;
let useRoleplayBioFlow: typeof import('./useRoleplayBioFlow').useRoleplayBioFlow;

before(async () => {
  const { default: _default, ...react } = await import('react');
  void _default;
  mock.module('react', {
    defaultExport: {},
    namedExports: {
      ...react,
      useState: (initial: unknown) => [initial, () => undefined],
      useRef: (initial: unknown) => ({ current: initial }),
      useEffect: () => undefined,
      useCallback: (fn: unknown) => fn,
    },
  });
  ({ useRoleplayBioFlow } = await import('./useRoleplayBioFlow'));
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
      sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      setTimeout: () => 0,
      clearTimeout: () => undefined,
    }),
  });
});
after(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: realWindow });
  resetBrowserStorageCache();
  mock.restoreAll();
});

function draft(id: string, bio: typeof original) {
  return {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: `cast-${id}`,
    characterName: bio.name,
    bio,
    story: [scene(id)],
  };
}

beforeEach(() => {
  store.clear();
  resetBrowserStorageCache();
  clearSystemTrayMessages();
  saveCharacters([
    { ...createBlankCharacter(A), id: A, name: original.name, bio: original },
    { ...createBlankCharacter(B), id: B, name: other.name, bio: other },
  ]);
  for (const [id, bio] of [[A, original], [B, other]] as const) {
    upsertRoleplayLibrarySession(snapshotRoleplaySession(draft(id, bio))!);
  }
  saveToolSettings('roleplay', draft(A, original));
});

function startWriter() {
  let finish!: (response: Response) => void;
  mock.method(globalThis, 'fetch', () => new Promise<Response>(resolve => (finish = resolve)));
  const sessionRef = { current: `cast-${A}` as string | undefined };
  const errors: (string | null)[] = [];
  const fail = () => { throw new Error('The active story must not be opened'); };
  // Both Story pages use this hook with the same session guard.
  // eslint-disable-next-line react-hooks/rules-of-hooks -- exercising the hook with a single render
  const flow = useRoleplayBioFlow({
    storyRef: { current: [scene(A)] },
    activeCharacterId: A,
    bio: original,
    sessionRef,
    updateToolSettings: fail,
    requestBody: () => ({} as never),
    commitStill: fail,
    skipStillForClip: false,
    autoQueue: false,
    playAsResolved: 'text',
    hasReferenceImage: true,
    setError: error => errors.push(error),
    setScenes: fail,
    showHand: fail,
    setOwnBibleOpen: fail,
  });
  const pending = flow.writeBio();
  return {
    sessionRef, errors, pending,
    finish: () => finish(Response.json({ bio: finished })),
  };
}

describe('a bible finishes after a Cast switch (#980)', () => {
  it('saves on the original Cast and library while leaving both reels and the open draft alone', async () => {
    const writer = startWriter();
    writer.sessionRef.current = `cast-${B}`;
    saveToolSettings('roleplay', draft(B, other));
    const activeBefore = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
    const aBefore = getRoleplayLibrarySession(`cast-${A}`)!;
    const bBefore = getRoleplayLibrarySession(`cast-${B}`)!;
    writer.finish();
    await writer.pending;
    assert.deepEqual(getCharacter(A)?.bio, finished);
    assert.deepEqual(getCharacter(B)?.bio, other);
    assert.deepEqual(getRoleplayLibrarySession(`cast-${A}`)?.snapshot.story, aBefore.snapshot.story);
    assert.deepEqual(getRoleplayLibrarySession(`cast-${A}`)?.snapshot.bio, finished);
    assert.deepEqual(getRoleplayLibrarySession(`cast-${B}`), bBefore);
    assert.deepEqual(loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE), activeBefore);
    assert.match(getSystemTrayMessages()[0]?.text ?? '', /saved on the original Cast/);
  });

  it('keeps a newer bible on the original Cast and explains the skipped save', async () => {
    const writer = startWriter();
    writer.sessionRef.current = `cast-${B}`;
    const newer = { ...original, personality: 'Edited while writing.' };
    saveCharacterBio(A, newer);
    writer.finish();
    await writer.pending;
    assert.deepEqual(getCharacter(A)?.bio, newer);
    assert.deepEqual(getCharacter(B)?.bio, other);
    assert.match(getSystemTrayMessages()[0]?.text ?? '', /changed while writing/);
  });

  it('does not recreate a removed Cast', async () => {
    const writer = startWriter();
    writer.sessionRef.current = `cast-${B}`;
    saveCharacters([getCharacter(B)!]);
    writer.finish();
    await writer.pending;
    assert.equal(getCharacter(A), undefined);
    assert.deepEqual(getCharacter(B)?.bio, other);
    assert.match(getSystemTrayMessages()[0]?.text ?? '', /no longer available/);
  });
});
