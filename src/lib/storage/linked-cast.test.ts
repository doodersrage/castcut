import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('linked-cast navigation guard (#899)', () => {
  it('treats reload and back_forward as old addresses only for the initial loaded URL', async () => {
    const mod = await import('./linked-cast');
    const prevPerf = globalThis.performance;
    const prevWindow = globalThis.window;
    const setNav = (type: string, navName: string, currentHref: string) => {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: {
          getEntriesByType: (kind: string) =>
            kind === 'navigation' ? [{ type, name: navName }] : [],
        },
      });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { href: currentHref } },
      });
    };
    try {
      const reset = (mod as { resetOldAddressCheckForTests?: () => void }).resetOldAddressCheckForTests;
      setNav('reload', 'http://localhost/story?character=b', 'http://localhost/story?character=b');
      reset?.();
      assert.equal(mod.isOldAddressNavigation(), true, 'first ask on reloaded URL is old');
      assert.equal(mod.isOldAddressNavigation(), true, 'second ask on same reloaded URL is still old');
      // Later click on another link inside Castcut must be treated as a fresh link.
      setNav('reload', 'http://localhost/story?character=b', 'http://localhost/story?character=c');
      assert.equal(
        mod.isOldAddressNavigation(),
        false,
        'later clicked link after a reload is NOT an old address'
      );

      setNav('reload', 'http://localhost/day?character=b', 'http://localhost/day?character=b');
      reset?.();
      assert.equal(mod.isOldAddressNavigation(), true, 'reloaded /day?character=b is old');
      // Navigate away to /characters (which doesn't call isOldAddressNavigation itself).
      setNav('reload', 'http://localhost/day?character=b', 'http://localhost/characters');
      mod.noteAddressForOldCheck?.('http://localhost/characters');
      // Click a link back to the EXACT same /day?character=b address.
      setNav('reload', 'http://localhost/day?character=b', 'http://localhost/day?character=b');
      assert.equal(
        mod.isOldAddressNavigation(),
        false,
        'returning to the same URL after navigating away must be a fresh link'
      );

      setNav(
        'back_forward',
        'http://localhost/day?character=b',
        'http://localhost/day?character=b'
      );
      reset?.();
      assert.equal(mod.isOldAddressNavigation(), true, 'back_forward initial URL is an old address');

      // The page tidies its own address (a replaceState keeps ?character=): still the reloaded one.
      const full = 'http://localhost/day?from=look&character=b';
      setNav('reload', full, full);
      reset?.();
      setNav('reload', full, 'http://localhost/day?character=b#clips');
      mod.noteAddressForOldCheck?.('http://localhost/day?character=b#clips');
      assert.equal(mod.isOldAddressNavigation(), true, 'a tidied address is still the old one');

      setNav('navigate', 'http://localhost/day?character=b', 'http://localhost/day?character=b');
      reset?.();
      assert.equal(mod.isOldAddressNavigation(), false, 'navigate is a fresh link');
    } finally {
      Object.defineProperty(globalThis, 'performance', { configurable: true, value: prevPerf });
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    }
  });

  it('keeps B with B fields over server A when fresh link is noted, and leaves A untouched when removed', async () => {
    const {
      noteCastFromLink,
      castFromLink,
      forgetCastFromLink,
      keptForLinkedCast,
    } = await import('./linked-cast');
    forgetCastFromLink();
    const serverShared = {
      activeCharacterId: 'a',
      activeLookId: 'look-a',
      activeCharacterDescriptor: 'blue coat on A',
      model: 'model-a',
      sessionActiveLoraIds: ['lora-a'],
      sessionActiveLoraIdsByModel: { 'model-a': ['lora-a'] },
    };
    const bPatch = {
      activeCharacterId: 'b',
      activeLookId: 'look-b',
      activeCharacterDescriptor: 'red scarf on B',
      model: 'model-b',
      sessionActiveLoraIds: ['lora-b'],
    };
    noteCastFromLink(bPatch);
    const kept = keptForLinkedCast(castFromLink(), { ...bPatch }, serverShared);
    assert.equal(kept.activeCharacterId, 'b');
    assert.equal(kept.activeLookId, 'look-b');
    assert.equal(kept.activeCharacterDescriptor, 'red scarf on B');
    assert.equal(kept.model, 'model-b');
    assert.deepEqual(kept.sessionActiveLoraIds, ['lora-b']);
    assert.deepEqual(kept.sessionActiveLoraIdsByModel, {
      'model-a': ['lora-a'],
      'model-b': ['lora-b'],
    });
    // When removed on another device, auto-storage-sync passes null link and server A wins.
    assert.deepEqual(keptForLinkedCast(null, { ...bPatch }, serverShared), {});
    forgetCastFromLink();
  });

  it('waitForLinkedCast: person picks C stops wait; leaving stops wait; nobody picks opens B', async () => {
    const { waitForLinkedCast, notePersonPickedCast, resetOldAddressCheckForTests } =
      await import('./linked-cast');
    const makeBus = () => {
      const listeners = new Set<() => void>();
      return {
        subscribe: (fn: () => void) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        emit: () => {
          for (const fn of [...listeners]) fn();
        },
        size: () => listeners.size,
      };
    };

    // Case 1: nobody picks → B opens.
    resetOldAddressCheckForTests();
    const bus1 = makeBus();
    let applied = 0;
    const stop1 = waitForLinkedCast({
      subscribe: bus1.subscribe,
      tryApply: () => {
        applied += 1;
        return true;
      },
    });
    bus1.emit();
    assert.equal(applied, 1, 'nobody picks: B opens');
    assert.equal(bus1.size(), 0, 'unsubscribed after opening B');
    stop1();

    // Case 2: person picks C while waiting for B → C stays, B never opens.
    resetOldAddressCheckForTests();
    const bus2 = makeBus();
    let appliedAfterPick = 0;
    const stop2 = waitForLinkedCast({
      subscribe: bus2.subscribe,
      tryApply: () => {
        appliedAfterPick += 1;
        return true;
      },
    });
    notePersonPickedCast();
    bus2.emit();
    assert.equal(appliedAfterPick, 0, 'person picked C: late B never switches');
    assert.equal(bus2.size(), 0, 'unsubscribed when person picked C');
    stop2();

    // Case 3: leave the page (cleanup runs) → nothing switches.
    resetOldAddressCheckForTests();
    const bus3 = makeBus();
    let appliedAfterLeave = 0;
    const stop3 = waitForLinkedCast({
      subscribe: bus3.subscribe,
      tryApply: () => {
        appliedAfterLeave += 1;
        return true;
      },
    });
    stop3();
    bus3.emit();
    assert.equal(appliedAfterLeave, 0, 'left the page: nothing switches');
    assert.equal(bus3.size(), 0, 'unsubscribed on cleanup');
  });
});
