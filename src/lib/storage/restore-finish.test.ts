import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';
import { SAVE_FAILED_TEXT } from '../app/save-failed-notice';
import { getSystemTrayMessages } from '../app/system-tray-messages';
import { markSettingsNotSyncedWithServer, markSettingsSyncedWithServer } from '../settings/push-flush';
import {
  reloadAfterRestore,
  RESTORE_NO_SERVER_TEXT,
  RESTORE_NOT_SENT_TEXT,
  RESTORE_RELOAD_FIRST_TEXT,
  restoreThenReload,
  showRestoreNotice,
} from './restore-finish';
import { installSyncTestBrowser } from './sync-test-browser';

const server = installSyncTestBrowser();
after(() => server.restore());
beforeEach(() => window.sessionStorage.clear());

const done = { save: async () => true, send: async () => true };
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

describe('after a backup was restored', () => {
  it('stored: the page reloads, and its notice is shown once after it', async () => {
    const reload = mock.fn();
    await reloadAfterRestore('Backup restored.', { ...done, delayMs: 0, reload });
    await wait(5);
    assert.equal(reload.mock.callCount(), 1);
    showRestoreNotice();
    showRestoreNotice();
    const shown = getSystemTrayMessages().filter(entry => entry.text === 'Backup restored.');
    assert.equal(shown.length, 1);
  });

  for (const [what, save] of [
    ['the browser refuses the save', async () => false],
    ['the save breaks off', () => Promise.reject(new Error('gone'))],
    ['the save takes too long', () => new Promise<boolean>(() => {})],
  ] as const) {
    it(`${what}: no reload, and the page says so`, async () => {
      const reload = mock.fn();
      await assert.rejects(
        reloadAfterRestore('Backup restored.', { ...done, save, limitMs: 500, delayMs: 0, reload }),
        { message: SAVE_FAILED_TEXT }
      );
      await wait(5);
      assert.equal(reload.mock.callCount(), 0);
      showRestoreNotice();
      assert.equal(window.sessionStorage.length, 0);
    });
  }

  describe('sending it to the server', () => {
    const realFetch = globalThis.fetch;
    after(() => {
      globalThis.fetch = realFetch;
    });
    const answer = (enabled: boolean, takesIt: boolean) => {
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        String(input) === '/api/health'
          ? Response.json({ storage: { enabled } })
          : new Response('{}', { status: takesIt ? 200 : 500 })) as typeof fetch;
    };
    const finish = async () => {
      const reload = mock.fn();
      const said = await reloadAfterRestore('Backup restored.', {
        save: done.save,
        limitMs: 500,
        delayMs: 0,
        reload,
      }).then(
        () => 'reloading',
        (error: Error) => error.message
      );
      await wait(5);
      assert.equal(reload.mock.callCount(), said === 'reloading' ? 1 : 0);
      return said;
    };

    /** What a restore on this page says, and whether it changed anything here. */
    const restoring = async () => {
      const restore = mock.fn();
      const reload = mock.fn();
      const said = await restoreThenReload(restore, 'Backup restored.', { ...done, delayMs: 0, reload })
        .then(() => 'restored', (error: Error) => error.message);
      await wait(5);
      assert.equal(reload.mock.callCount(), restore.mock.callCount());
      return [said, restore.mock.callCount()];
    };
    it('a page that has not read the server restores nothing, and says to reload first', async () => {
      answer(true, true);
      markSettingsNotSyncedWithServer();
      assert.deepEqual(await restoring(), [RESTORE_RELOAD_FIRST_TEXT, 0]);
      markSettingsSyncedWithServer();
      assert.deepEqual(await restoring(), ['restored', 1]);
    });
    it('what the restore adds is said here and after the reload', async () => {
      answer(true, true);
      markSettingsSyncedWithServer();
      const options = { ...done, delayMs: 0, reload: () => {} };
      const said = await restoreThenReload(() => ' 2 pictures stay here.', 'Backup restored.', options);
      assert.equal(said, 'Backup restored. 2 pictures stay here.');
      showRestoreNotice();
      assert.ok(getSystemTrayMessages().some(entry => entry.text === said));
    });
    it('while the server does not answer nothing is restored, and it says so', async () => {
      markSettingsSyncedWithServer();
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
      assert.deepEqual(await restoring(), [RESTORE_NO_SERVER_TEXT, 0]);
      globalThis.fetch = (async () => new Response('Bad gateway', { status: 502 })) as typeof fetch;
      assert.deepEqual(await restoring(), [RESTORE_NO_SERVER_TEXT, 0]);
    });
    it('an answer that doesn’t say whether data is kept (signed out): nothing is restored', async () => {
      markSettingsSyncedWithServer();
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        String(input) === '/api/health'
          ? Response.json({ comfyui: { ok: true } })
          : new Response('{}', { status: 401 })) as typeof fetch;
      assert.deepEqual(await restoring(), [RESTORE_NO_SERVER_TEXT, 0]);
      assert.equal(await finish(), RESTORE_NOT_SENT_TEXT);
    });
    it('a server that keeps no data: restored on any page, as before', async () => {
      answer(false, false);
      markSettingsNotSyncedWithServer();
      assert.deepEqual(await restoring(), ['restored', 1]);
    });

    it('the server refuses it: no reload', async () => {
      answer(true, false);
      markSettingsSyncedWithServer();
      assert.equal(await finish(), RESTORE_NOT_SENT_TEXT);
    });
    it('this page has not read the server yet: no reload', async () => {
      answer(true, true);
      markSettingsNotSyncedWithServer();
      assert.equal(await finish(), RESTORE_NOT_SENT_TEXT);
    });
    it('the server can’t be reached: no reload', async () => {
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
      assert.equal(await finish(), RESTORE_NOT_SENT_TEXT);
    });
    it('the server takes it: reloads', async () => {
      answer(true, true);
      markSettingsSyncedWithServer();
      assert.equal(await finish(), 'reloading');
    });
    it('a server that keeps no data: nothing to send, reloads', async () => {
      answer(false, false);
      assert.equal(await finish(), 'reloading');
    });
  });
});
