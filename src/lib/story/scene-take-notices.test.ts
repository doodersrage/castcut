/**
 * Notices when a finished clip or still couldn't be saved to the Gallery (#956, #966).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../app/system-tray-messages';

function installWindow() {
  Object.assign(globalThis, { BroadcastChannel: undefined });
  const localStorage = {
    getItem: () => null,
    setItem() {},
    removeItem() {},
    clear() {},
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage,
      dispatchEvent() {},
      setTimeout: () => 1,
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: localStorage,
  });
}

describe('sceneTakeNotSaved (#956, #966)', () => {
  afterEach(() => {
    clearSystemTrayMessages();
    delete (globalThis as { window?: unknown }).window;
  });

  it('pushes a sticky warning with Save to the Gallery for an unsaved clip or still', async () => {
    installWindow();
    const mod = (await import('./scene-take-notices')) as {
      sceneTakeNotSaved?: (input: {
        title: string;
        kind: 'clip' | 'still';
        what: string;
        saveAgain: () => Promise<string | undefined>;
      }) => string;
    };
    assert.equal(typeof mod.sceneTakeNotSaved, 'function');

    const msg = mod.sceneTakeNotSaved!({
      title: 'Hallway',
      kind: 'clip',
      what: 'the longer clip',
      saveAgain: async () => undefined,
    });
    assert.match(msg, /Hallway.*the longer clip couldn't be saved to the Gallery/);
    assert.doesNotMatch(msg, /It's in the Gallery/);
    const [clipNotice] = getSystemTrayMessages();
    assert.equal(clipNotice?.tone, 'warning');
    assert.equal(clipNotice?.sticky, true);
    assert.equal(clipNotice?.buttons?.[0]?.label, 'Save to the Gallery');

    clearSystemTrayMessages();
    const stillMsg = mod.sceneTakeNotSaved!({
      title: 'Rooftop',
      kind: 'still',
      what: 'the upscaled still',
      saveAgain: async () => undefined,
    });
    assert.match(stillMsg, /Rooftop.*the upscaled still couldn't be saved to the Gallery/);
    assert.doesNotMatch(stillMsg, /clip/);
  });
});
