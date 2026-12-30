import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import {
  castBibleClearLoss,
  castRemoveQuestion,
  castRemoveUndoText,
  insertAtClamped,
  restoreListItem,
} from './cast-loss';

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

describe('restoreListItem (remove-one Undo puts it back into the list as it is now)', () => {
  type Item = { id: string };
  const same = (a: Item, b: Item) => a.id === b.id;
  const remove = (list: Item[], id: string) => list.filter(item => item.id !== id);

  it('remove two, undo the first: the second stays removed', () => {
    const start: Item[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const afterA = remove(start, 'a');
    const afterB = remove(afterA, 'b');
    const { list, outcome } = restoreListItem(afterB, start[0]!, 0, same);
    assert.equal(outcome, 'restored');
    assert.deepEqual(
      list.map(item => item.id),
      ['a', 'c']
    );
  });

  it('keeps an item added since, and does not add the same one twice', () => {
    const now: Item[] = [{ id: 'b' }, { id: 'new' }];
    assert.deepEqual(
      restoreListItem(now, { id: 'a' }, 0, same).list.map(item => item.id),
      ['a', 'b', 'new']
    );
    assert.equal(restoreListItem(now, { id: 'b' }, 0, same).outcome, 'present');
  });

  it('refuses at the limit instead of pushing another out', () => {
    const full: Item[] = [{ id: 'x' }, { id: 'y' }];
    const { list, outcome } = restoreListItem(full, { id: 'a' }, 0, same, 2);
    assert.equal(outcome, 'full');
    assert.deepEqual(list, full);
  });
});

describe('castBibleClearLoss', () => {
  it('says that the scenes in Story stay', () => {
    const loss = (storyScenes: number) =>
      castBibleClearLoss({ name: 'Wren', bibleLabel: 'Character bible', storyScenes });
    assert.equal(loss(3).text, 'Character bible cleared. The 3 scenes in Story stay');
    assert.equal(loss(1).text, 'Character bible cleared. The 1 scene in Story stays');
    assert.deepEqual([loss(3).ask.lost].flat(), ['Wren’s bible']);
    assert.match(
      lossQuestion(loss(3).ask).body ?? '',
      /Story scenes stay\. To clear the scenes, use Start over in Story\./
    );
  });

  it('says nothing of Story when it is not open on them, or has no scenes', () => {
    const loss = castBibleClearLoss({
      name: 'Wren',
      bibleLabel: 'Character bible',
      storyScenes: 0,
    });
    assert.equal(loss.text, 'Character bible cleared');
    assert.match(lossQuestion(loss.ask).body ?? '', /Their looks and Gallery stills stay\./);
    assert.doesNotMatch(JSON.stringify(loss.ask), /Story/);
  });
});
