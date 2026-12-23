/** #715: saved work that couldn't be read, or takes long, is said at once, and says to reload. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { installSyncTestBrowser } from '../storage/sync-test-browser';

let reads: 'work' | 'wait' | 'fail' | 'no database' = 'work';
const waiting: Array<() => void> = [];
let rows: Array<{ key: string; value: unknown }> = [];
const read = async <T>(value: T): Promise<T> => {
  if (reads === 'wait') await new Promise<void>(resolve => waiting.push(resolve));
  if (reads === 'fail') throw new Error('UnknownError');
  if (reads === 'no database') {
    // As Dexie says it.
    throw Object.assign(new Error('IndexedDB API missing'), {
      name: 'DatabaseClosedError',
      inner: { name: 'MissingAPIError' },
    });
  }
  return value;
};
mock.module('./db', {
  namedExports: {
    appDb: {
      kv: {
        get: async () => read(undefined),
        toArray: async () => read(rows),
        put: async () => {
          if (reads === 'no database') await read(undefined);
        },
        delete: async () => {},
      },
    },
  },
});

let browser: ReturnType<typeof installSyncTestBrowser>;
let stop = () => {};
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  browser = installSyncTestBrowser();
});
afterEach(() => {
  stop();
  browser.restore();
  mock.timers.reset();
});
const settle = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
  await new Promise(resolve => setImmediate(resolve));
};
async function open(how: typeof reads) {
  reads = how;
  const storage = await import('../storage/browser-storage');
  const tray = await import('./system-tray-messages');
  const notice = await import('./unread-work-notice');
  tray.clearSystemTrayMessages();
  storage.resetBrowserStorageCache();
  stop = notice.startUnreadWorkNotice();
  void storage.initBrowserStorage();
  await settle();
  // A failed read is tried once more.
  mock.timers.tick(storage.READ_AGAIN_MS);
  await settle();
  const texts = () => tray.getSystemTrayMessagesSnapshot().map(message => message.text);
  return { storage, tray, notice, texts };
}

it('couldn’t be read: one notice, with Reload only; closed, a later change brings it back', async () => {
  const { storage, tray, notice, texts } = await open('fail');
  assert.deepEqual(texts(), [notice.UNREAD_WORK_TEXT]);
  const [message] = tray.getSystemTrayMessagesSnapshot();
  assert.deepEqual(
    message!.buttons?.map(button => button.label),
    ['Reload']
  );
  // Nothing here sends anyone to clear data or restore a backup.
  for (const text of [notice.UNREAD_WORK_TEXT, notice.UNREAD_CHANGE_TEXT, notice.SLOW_WORK_TEXT]) {
    assert.doesNotMatch(text, /clear|reset|backup|restore/i);
    assert.match(text, /Castcut hasn’t deleted anything/);
    assert.match(text, /reload the page/i);
  }
  storage.writeBrowserValue('some-key', 1);
  assert.deepEqual(texts(), [notice.UNREAD_WORK_TEXT], 'still the one');

  tray.dismissSystemTrayMessage(message!.id);
  storage.writeBrowserValue('some-key', 2);
  assert.deepEqual(texts(), [], 'not at once');
  mock.timers.tick(notice.UNREAD_AGAIN_MS);
  storage.writeBrowserValue('some-key', 3);
  assert.deepEqual(texts(), [notice.UNREAD_CHANGE_TEXT]);
});

it('reloaded and still not read: what else to do, with a link; read again, it starts over', async () => {
  const first = await open('fail');
  assert.deepEqual(first.texts(), [first.notice.UNREAD_WORK_TEXT]);
  stop();
  const { notice, texts, tray } = await open('fail');
  assert.deepEqual(texts(), [notice.UNREAD_AGAIN_TEXT]);
  assert.match(notice.UNREAD_AGAIN_TEXT, /other Castcut tab.*restart the browser.*private window.*setting/);
  assert.match(notice.UNREAD_AGAIN_TEXT, /Castcut hasn’t deleted anything/);
  assert.doesNotMatch(notice.UNREAD_AGAIN_TEXT, /clear|reset|backup|restore/i);
  const buttons = tray.getSystemTrayMessagesSnapshot()[0]!.buttons!;
  assert.deepEqual(
    buttons.map(button => button.label),
    ['Reload', 'More help']
  );
  let opened = '';
  Object.assign(window, { open: (url: string) => void (opened = url) });
  buttons[1]!.onClick();
  assert.equal(opened, notice.TROUBLESHOOTING_URL);
  stop();
  assert.deepEqual((await open('work')).texts(), []);
  stop();
  assert.deepEqual((await open('fail')).texts(), [notice.UNREAD_WORK_TEXT]);
});

it('an unsaved copy that doesn’t fit what is stored is said', async () => {
  const { storage, texts, notice } = await open('work');
  assert.deepEqual(texts(), []);
  stop();
  rows = [{ key: 'some-list', value: 'broken' }];
  window.localStorage.setItem(
    `${storage.UNSAVED_JOURNAL_PREFIX}x`,
    JSON.stringify({ at: 1, writes: [{ key: 'some-list', value: [1] }] })
  );
  const again = await open('work');
  assert.deepEqual(again.texts(), [notice.LEFT_OUT_TEXT]);
  stop();
  // Once per edit, not on every load.
  assert.deepEqual((await open('work')).texts(), []);
  rows = [];
  assert.doesNotMatch(notice.LEFT_OUT_TEXT, /clear|reset|backup|restore/i);
});

it('an early edit of something changed again later is said, once', async () => {
  const { storage, notice } = await open('work');
  stop();
  rows = [{ key: 'some-record', value: { note: 'later', updatedAt: 9 } }];
  window.localStorage.setItem(
    `${storage.EARLY_EDITS_PREFIX}x`,
    JSON.stringify({ at: 5, writes: [{ key: 'some-record', value: { note: 'early' }, early: {} }] })
  );
  assert.deepEqual((await open('work')).texts(), [notice.OLDER_EDIT_TEXT]);
  stop();
  assert.deepEqual((await open('work')).texts(), []);
  rows = [];
  assert.match(notice.OLDER_EDIT_TEXT, /Castcut hasn’t deleted anything/);
  assert.doesNotMatch(notice.OLDER_EDIT_TEXT, /clear|reset|backup|restore/i);
});

it('takes long: said, and gone once it has loaded', async () => {
  const { notice, texts } = await open('wait');
  assert.deepEqual(texts(), []);
  mock.timers.tick(notice.SLOW_WORK_MS);
  assert.deepEqual(texts(), [notice.SLOW_WORK_TEXT]);
  reads = 'work';
  waiting.forEach(answer => answer());
  await settle();
  assert.deepEqual(texts(), []);
});

it('read, or no database in this browser at all: no notice, and saves are kept', async () => {
  for (const how of ['work', 'no database'] as const) {
    const { storage, notice, texts } = await open(how);
    storage.writeBrowserValue('some-key', how);
    assert.deepEqual(texts(), []);
    assert.equal(window.localStorage.getItem('some-key'), how);
    mock.timers.tick(notice.SLOW_WORK_MS);
    assert.deepEqual(texts(), []);
    stop();
  }
});
