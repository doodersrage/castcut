import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import { castRemoveQuestion, castRemoveUndoText, insertAtClamped } from './cast-loss';

const store = new Map<string, string>();
const localStorageShim = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, String(value));
  },
  removeItem: (key: string) => {
    store.delete(key);
  },
  clear: () => store.clear(),
  get length() {
    return store.size;
  },
  key: (index: number) => [...store.keys()][index] ?? null,
};

Object.defineProperty(globalThis, 'window', {
  value: {
    localStorage: localStorageShim,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  configurable: true,
});
Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageShim,
  configurable: true,
});
Object.defineProperty(globalThis, 'CustomEvent', {
  value: class CustomEvent<T = unknown> {
    type: string;
    detail?: T;
    constructor(type: string, init?: { detail?: T }) {
      this.type = type;
      this.detail = init?.detail;
    }
  },
  configurable: true,
});

describe('Cast remove question & list helpers (UI2 K1/K2/K3)', () => {
  it('names looks, bible, voice, Story session, and mentions Export', () => {
    const q = lossQuestion(
      castRemoveQuestion({
        name: 'Morgan',
        lookCount: 3,
        hasBible: true,
        hasVoice: true,
        hasStorySession: true,
      })
    );
    assert.equal(
      q.title,
      'Remove Morgan from the cast, 3 looks, their bible, their voice and their Story session?'
    );
    assert.match(q.body ?? '', /Gallery stills stay/);
    assert.match(q.body ?? '', /Export/);
    assert.equal(q.confirmLabel, 'Remove from cast');
    assert.equal(q.tone, 'danger');
    assert.equal(castRemoveUndoText('Morgan'), 'Removed Morgan from the cast');
  });

  it('omits zero counts and missing optional fields', () => {
    const q = lossQuestion(
      castRemoveQuestion({
        name: 'Taylor',
        lookCount: 0,
        hasBible: false,
        hasVoice: false,
        hasStorySession: false,
      })
    );
    assert.equal(q.title, 'Remove Taylor from the cast?');
  });

  it('re-inserts at clamped index without duplicating', () => {
    const list = ['a', 'c'];
    assert.deepEqual(insertAtClamped(list, 'b', 1, (x, y) => x === y), ['a', 'b', 'c']);
    assert.deepEqual(insertAtClamped(['a', 'b', 'c'], 'b', 1, (x, y) => x === y), ['a', 'b', 'c']);
    assert.deepEqual(insertAtClamped([], 'b', 10, (x, y) => x === y), ['b']);
  });
});

describe('Cast remove + Undo restores Cast record and Story session (UI2 K3)', () => {
  beforeEach(() => {
    store.clear();
  });

  it('forgets both the Cast record and linked Story session, then restores both', async () => {
    const os = await import('./os');
    const rp = await import('../story/roleplay-library');
    const {
      forgetCastWithStorySession,
      registerCastStorySessionHook,
      restoreCastWithStorySession,
    } = await import('./cast-remove');
    registerCastStorySessionHook({
      get: id => rp.getRoleplayLibrarySession(id),
      remove: id => rp.deleteRoleplayLibrarySession(id),
      restore: (session, now) => {
        const entry = session as Parameters<typeof rp.upsertRoleplayLibrarySession>[0];
        rp.upsertRoleplayLibrarySession({
          ...entry,
          updatedAt: Math.max(now, entry.updatedAt + 1),
        });
      },
    });

    const sessionId = 'rp-e2e-k3';
    const castId = `char-rp-${sessionId}`;
    os.upsertCharacter({
      id: castId,
      version: 1,
      name: 'Casey',
      descriptor: 'short dark hair',
      looks: [],
      updatedAt: 100,
    });
    rp.upsertRoleplayLibrarySession({
      id: sessionId,
      title: 'Casey story',
      createdAt: 100,
      updatedAt: 100,
      snapshot: {
        activeSessionId: sessionId,
        bio: { name: 'Casey', look: 'short dark hair', personality: 'calm', goal: 'walk home' },
        story: [{ id: 'b1', text: 'Rain on the pavement.', at: 100, speaker: 'narrator' }],
        rejectedScenes: [],
      },
    } as never);

    assert.ok(os.getCharacter(castId));
    assert.ok(rp.getRoleplayLibrarySession(sessionId));

    const snap = forgetCastWithStorySession(castId);
    assert.ok(snap);
    assert.equal(os.getCharacter(castId), undefined);
    assert.equal(rp.getRoleplayLibrarySession(sessionId), null);

    // Restore even with the same timestamp (beats removal tombstone).
    const restored = restoreCastWithStorySession(snap, 100);
    assert.ok(restored);
    assert.equal(restored.name, 'Casey');
    assert.ok(os.getCharacter(castId));
    assert.ok(rp.getRoleplayLibrarySession(sessionId));
    assert.equal(rp.getRoleplayLibrarySession(sessionId)?.title, 'Casey story');
  });
});
