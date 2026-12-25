/**
 * "Pick the best engine per pose" as jobs outside Short read it (a Gallery re-queue): what Short
 * shows, which since settings-parity B2 is Scene's setting, not Short's old copy.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { appFlag } from '../app/flags';
import { saveToolSettings } from '../settings/cache';
import { resetBrowserStorageCache } from '../storage/browser-storage';

function stored(day: Record<string, unknown>, scene: Record<string, unknown>): void {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    },
  });
  resetBrowserStorageCache();
  saveToolSettings('day', day as never, { notify: false });
  saveToolSettings('scene', scene as never, { notify: false });
}

const keepsPicked = () => appFlag('render.keepPickedEngine');
const CHOSEN = { shortSwitchesChosen: ['bestEnginePerPose'] };

describe('render.keepPickedEngine', () => {
  before(async () => {
    await import('./features');
  });

  it('follows the switch as changed on Short, over Short’s old copy', () => {
    stored({ bestEnginePerPose: true }, { bestEnginePerPose: false, ...CHOSEN });
    assert.equal(keepsPicked(), true, 'off');
    stored({ bestEnginePerPose: false }, { bestEnginePerPose: true, ...CHOSEN });
    assert.equal(keepsPicked(), false, 'on');
  });

  it('never set: on, as Short shows it', () => {
    stored({}, {});
    assert.equal(keepsPicked(), false);
  });

  it('while Short asks: Short’s value, as its own takes', () => {
    stored({ bestEnginePerPose: false }, { bestEnginePerPose: true });
    assert.equal(keepsPicked(), true);
    stored({ bestEnginePerPose: true }, { bestEnginePerPose: false });
    assert.equal(keepsPicked(), false);
  });
});
