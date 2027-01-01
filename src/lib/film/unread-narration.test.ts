/**
 * Unread narration notices (#858, ported from 1ea6d0ac).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { clearSystemTrayMessages, getSystemTrayMessages } from '../app/system-tray-messages';

function installWindow() {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent() {},
      setTimeout: () => 1,
    },
  });
}

describe('unread narration notices (#858)', async () => {
  afterEach(() => {
    clearSystemTrayMessages();
    delete (globalThis as { window?: unknown }).window;
  });

  it('says which moments have no narration when a line fails, and stays silent when all read', async () => {
    installWindow();
    const mod = (await import('./narration-client')) as {
      isNarrationStopped?: (err: unknown) => boolean;
      queueLabelWithUnread?: (label: string, unread: string[]) => string;
      sayUnreadNarration?: (unread: string[], inFilm: boolean) => void;
    };
    assert.equal(typeof mod.isNarrationStopped, 'function');
    assert.equal(typeof mod.queueLabelWithUnread, 'function');
    assert.equal(typeof mod.sayUnreadNarration, 'function');

    // All lines read: no message
    mod.sayUnreadNarration!([], true);
    assert.equal(getSystemTrayMessages().length, 0);

    // One line failed in film: sticky warning naming it
    mod.sayUnreadNarration!(['midday'], true);
    const [one] = getSystemTrayMessages();
    assert.equal(one?.tone, 'warning');
    assert.equal(one?.sticky, true);
    assert.match(one?.text ?? '', /no narration for midday: its line couldn't be read\./);
    assert.match(one?.text ?? '', /Cut the film again to read it; lines already read are kept\./);

    clearSystemTrayMessages();

    // Record narration wording (inFilm = false)
    mod.sayUnreadNarration!(['morning', 'evening'], false);
    const [rec] = getSystemTrayMessages();
    assert.match(rec?.text ?? '', /morning and evening couldn't be read\./);
    assert.match(rec?.text ?? '', /Record them again; lines already read are kept\./);

    // Stopped in ComfyUI is not reported as unreadable
    assert.equal(mod.isNarrationStopped!(new Error('Job was stopped in ComfyUI.')), true);
    assert.equal(mod.isNarrationStopped!(new Error('Narration failed.')), false);

    // Queue label caps at 80 chars
    assert.equal(mod.queueLabelWithUnread!('My Film', ['midday']), 'My Film (no narration for midday)');
    const long = mod.queueLabelWithUnread!('A'.repeat(60), ['morning', 'afternoon', 'evening']);
    assert.ok(long.length <= 80);
    assert.match(long, /no narration for 3 moments/);
  });
});
