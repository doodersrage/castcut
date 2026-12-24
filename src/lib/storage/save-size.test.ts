/**
 * #771: a record near the size limit is said once, one over it is not sent, one a proxy refuses
 * waits, and nothing says a save failed when nobody knows. The limits are lowered here; the real
 * ones are compared with Next's config.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import type { StorageNamespace } from './namespaces';
import { saveLimits, saveMegabytes } from './save-size';

const download = mock.fn();
mock.module('./studio-backup', { namedExports: { downloadStudioBackup: download } });

const real = { ...saveLimits };
const MB = 1024 * 1024;
const KEY = 'comfy-prompt-sync-status-v1';
const realWindow = globalThis.window;
const realFetch = globalThis.fetch;

let local: Map<string, string>;
let answer: () => Response;
let sent: number[];
let clock: number;
let browserError: string | null = null;
let sync: typeof import('./sync');
let status: typeof import('./sync-status');
let tray: typeof import('../app/system-tray-messages');
let notice: typeof import('../app/save-size-notice');
let stop = () => {};

/** A save whose whole request is this many bytes. */
function dataOf(namespace: StorageNamespace, bytes: number, letter = 'a'): { text: string } {
  const empty = Buffer.byteLength(JSON.stringify({ namespace, data: { text: '' } }));
  const each = Buffer.byteLength(letter);
  const count = Math.floor((bytes - empty) / each);
  return { text: letter.repeat(count) + 'a'.repeat(bytes - empty - count * each) };
}
const save = (bytes: number, namespace: StorageNamespace = 'settings-cache', letter = 'a') =>
  sync.syncNamespaceToServer(namespace, dataOf(namespace, bytes, letter), () => clock);
const line = () => status.describeSyncStatus(status.getSyncStatus(), clock);
const notices = () => tray.getSystemTrayMessages();

/** As a reload does: this page's memory goes, the browser's own note stays. */
function reload() {
  stop();
  tray.clearSystemTrayMessages();
  sync.resetServerStorageFingerprints();
  status.resetSyncStatus(local.get(KEY));
  stop = notice.startSaveSizeNotice();
}

before(async () => {
  const storage = await import('./browser-storage');
  mock.module('./browser-storage', {
    namedExports: {
      ...storage,
      getBrowserStorageHealth: () => ({
        ...storage.getBrowserStorageHealth(),
        lastError: browserError,
      }),
    },
  });
});
beforeEach(async () => {
  Object.assign(saveLimits, { max: 10_000, near: 8_000, big: 1_000 });
  local = new Map();
  sent = [];
  clock = 1_000_000;
  browserError = null;
  answer = () => new Response('{}');
  download.mock.resetCalls();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => local.get(key) ?? null,
        setItem: (key: string, value: string) => void local.set(key, value),
        removeItem: (key: string) => void local.delete(key),
        key: (index: number) => [...local.keys()][index] ?? null,
        get length() {
          return local.size;
        },
      },
      setTimeout,
      clearTimeout,
    }),
  });
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(Buffer.byteLength(String(init.body)));
    return answer();
  }) as typeof fetch;
  sync = await import('./sync');
  status = await import('./sync-status');
  tray = await import('../app/system-tray-messages');
  notice = await import('../app/save-size-notice');
  sync.resetServerStorageFingerprints();
  sync.resetStoragePushBackoff();
  status.resetSyncStatus();
  stop = notice.startSaveSizeNotice();
});
afterEach(() => {
  stop();
  tray.clearSystemTrayMessages();
  Object.assign(saveLimits, real);
  globalThis.fetch = realFetch;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: realWindow });
});

describe('the size of a save to the server', () => {
  it('is measured against the limit Next is given', () => {
    const config = createRequire(import.meta.url)('../../../next.config.base.cjs') as {
      experimental: { proxyClientMaxBodySize: string };
    };
    assert.equal(config.experimental.proxyClientMaxBodySize, `${real.max / MB}mb`);
    assert.equal(real.near, real.max * 0.8);
    assert.deepEqual(
      [saveMegabytes(68.4 * MB), saveMegabytes(real.max + 1, Math.ceil), saveMegabytes(1.24 * MB)],
      ['68', '81', '1.2']
    );
  });

  it('below the mark: saved, nothing said', async () => {
    assert.equal(await save(7_999), true);
    assert.deepEqual(notices(), []);
    assert.deepEqual([line().tone, line().backup], ['ok', undefined]);
  });

  for (const [what, letter] of [
    ['plain letters', 'a'],
    ['Japanese, 3 bytes a letter', '雨'],
  ] as const) {
    it(`close (${what}): saved, and said once with Export backup first`, async () => {
      assert.equal(await save(8_000, 'settings-cache', letter), true);
      assert.deepEqual(sent, [8_000]);
      assert.equal(notices().length, 1);
      const { text, tone, sticky, buttons } = notices()[0]!;
      assert.deepEqual([tone, sticky], ['warning', true]);
      assert.match(
        text,
        /^Your settings are close to the most one save can hold: .* MB\. Export a backup\. How to make room: Settings → Advanced → Server storage\.$/
      );
      const full = line().text;
      assert.match(full, /^Your settings are getting close.*not of your disk/);
      assert.ok(full.indexOf('Export a backup first') < full.indexOf('deleting Shots'));
      assert.match(full, /only about 7 KB, so it takes many/);
      assert.deepEqual(buttons?.map(button => button.label), ['Export backup']);
      assert.deepEqual([line().tone, line().backup], ['waiting', true]);
    });
  }

  it('close: not said again for the next saves, an unchanged one or a reload; again after going below', async () => {
    await save(8_100);
    tray.clearSystemTrayMessages();
    await save(8_200);
    await save(8_200);
    assert.deepEqual(sent, [8_100, 8_200], 'the unchanged one is not sent');
    assert.equal(notices().length, 0);
    assert.match(line().text, /getting close/, 'the line stays');
    reload();
    await save(8_300);
    assert.equal(notices().length, 0);
    assert.match(line().text, /getting close/);
    await save(7_000);
    assert.doesNotMatch(line().text, /getting close/);
    await save(8_400);
    assert.equal(notices().length, 1);
  });

  it('exactly the limit is sent; one byte more is not, however often it is tried', async () => {
    assert.equal(await save(10_000), true);
    assert.equal(await save(10_001), false);
    assert.equal(await save(10_001), false);
    clock += 60 * 60_000;
    assert.equal(await save(10_001), false);
    reload();
    assert.equal(await save(10_001), false);
    assert.deepEqual(sent, [10_000]);
    assert.equal(notices().length, 1);
    const { text, tone } = notices()[0]!;
    assert.equal(tone, 'danger');
    assert.match(
      text,
      /^Your settings are too big to save to the server \(.* MB\)\. Your latest changes aren’t there yet\. Export a backup\. More: Settings → Advanced → Server storage\.$/
    );
    const full = line().text;
    assert.match(full, /The server keeps its older copy; your latest changes aren’t on the server yet/);
    assert.doesNotMatch(full, /this browser/);
    assert.ok(full.indexOf('Export a backup first') < full.indexOf('deleting Shots'));
    assert.match(full, /more than 500 Shots/);
    assert.doesNotMatch(line().text, /Couldn't reach/);
    assert.deepEqual([line().tone, line().backup], ['error', true]);
  });

  it('too big over a server that is down is still "too big"', async () => {
    answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await save(10_001, 'settings-cache', '雨');
    assert.match(line().text, /too big to save/);
    assert.deepEqual(sent, []);
  });

  it('a smaller save goes at once, after a reload too, and takes the notice away', async () => {
    await save(10_001);
    reload();
    assert.equal(notices().length, 1, 'still true after the reload');
    assert.equal(await save(7_000), true);
    assert.deepEqual(sent, [7_000]);
    assert.equal(notices().length, 0);
    assert.equal(line().tone, 'ok');
  });

  it('taking the change back to what the server holds ends "too big"', async () => {
    await save(7_000);
    await save(10_001);
    assert.equal(await save(7_000), true);
    assert.deepEqual(sent, [7_000]);
    assert.deepEqual([notices().length, line().tone], [0, 'ok']);
  });

  it('413: says the proxy refused it; that size waits 10 minutes, a smaller one goes at once', async () => {
    answer = () => new Response('', { status: 413 });
    assert.equal(await save(5_000), false);
    const { text, buttons } = notices()[0]!;
    assert.match(
      text,
      /^A proxy in front of the server refused your settings as too big \(.* MB\)\. Your latest changes aren’t there yet\. Export a backup\. More: Settings/
    );
    assert.match(line().text, /refused to pass on your settings.*raise its limit to 200 MB/);
    assert.deepEqual(buttons?.map(button => button.label), ['Export backup']);
    clock += 60_000;
    await save(5_000);
    await save(5_100);
    reload();
    await save(5_000);
    assert.deepEqual(sent, [5_000]);
    await save(4_900);
    assert.deepEqual(sent, [5_000, 4_900]);
    clock += 10 * 60_000;
    answer = () => new Response('{}');
    assert.equal(await save(5_000), true);
    assert.deepEqual([notices().length, line().tone], [0, 'ok']);
  });

  it('413: a save asked for by hand goes at once; one over our own limit never does', async () => {
    const byHand = (bytes: number) =>
      sync.syncNamespaceToServer(
        'settings-cache',
        dataOf('settings-cache', bytes),
        () => clock,
        true
      );
    answer = () => new Response('', { status: 413 });
    await save(5_000);
    answer = () => new Response('{}');
    assert.equal(await save(5_000), false);
    assert.equal(await byHand(5_000), true);
    assert.deepEqual(sent, [5_000, 5_000]);
    assert.deepEqual([notices().length, line().tone], [0, 'ok']);
    assert.equal(await byHand(10_001), false);
    assert.equal(sent.length, 2);
  });

  it('close, then a smaller copy pulled: the unchanged save after it ends "getting close"', async () => {
    await save(8_100);
    answer = () => new Response(JSON.stringify({ data: dataOf('settings-cache', 5_000) }));
    await sync.pullNamespaceFromServer('settings-cache');
    const before = sent.length;
    assert.equal(await save(5_000), true);
    assert.equal(sent.length, before, 'not sent: the server holds it');
    assert.doesNotMatch(line().text, /getting close/);
    assert.equal(notices().length, 0);
  });

  /** What another tab writes to the note both share. */
  const otherTab = (change: (note: import('./sync-status').SyncStatus) => void) => {
    const note = JSON.parse(local.get(KEY)!);
    change(note);
    local.set(KEY, JSON.stringify(note));
  };
  const storageEvent = () =>
    window.dispatchEvent(Object.assign(new Event('storage'), { key: KEY }));

  it('another tab’s save went through: this tab’s next note doesn’t bring the refusal back', async () => {
    await save(10_001);
    otherTab(note => {
      delete note.failed;
      delete note.size;
    });
    await save(500, 'prompt-history');
    const stored = JSON.parse(local.get(KEY)!);
    assert.deepEqual([stored.failed, stored.size?.['settings-cache']], [undefined, undefined]);
    assert.deepEqual([notices().length, line().tone], [0, 'ok']);
  });

  it('another tab said "getting close": this tab keeps that, and doesn’t say it again', async () => {
    await save(7_000);
    otherTab(note => {
      note.size = { 'settings-cache': { bytes: 8_100, at: clock, nearSaid: true } };
    });
    await save(500, 'prompt-history');
    assert.equal(JSON.parse(local.get(KEY)!).size['settings-cache'].nearSaid, true);
    await save(8_200);
    assert.equal(notices().length, 0);
  });

  it('a storage event brings another tab’s refusal and its end here', async () => {
    await save(7_000);
    otherTab(note => {
      note.failed = { at: clock, namespaces: ['settings-cache'] };
      note.size = { 'settings-cache': { bytes: 10_001, at: clock, refused: 'too-big' } };
    });
    storageEvent();
    assert.equal(notices().length, 1);
    otherTab(note => {
      delete note.failed;
      delete note.size;
    });
    storageEvent();
    assert.deepEqual([notices().length, line().tone], [0, 'ok']);
  });

  it('no answer to a big save: not known, never "failed" or "this browser only"', async () => {
    answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await save(5_000);
    assert.match(line().text, /isn’t known whether it arrived/);
    assert.match(line().text, /A proxy may be refusing/);
    assert.doesNotMatch(line().text, /this browser|failed|refused|Couldn't/);
    assert.equal(notices().length, 0);
    await save(5_000);
    assert.equal(sent.length, 2, 'tried again as before');
  });

  it('no answer to a small save, and a 500: the line as it was', async () => {
    answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await save(900);
    assert.match(line().text, /^Couldn't reach the server just now \(settings\)/);
    answer = () => new Response('{}', { status: 500 });
    await save(5_000);
    assert.match(line().text, /^Couldn't reach the server just now \(settings\)/);
    assert.equal(notices().length, 0);
  });

  it('each record has its own name, and only advice that frees its space', async () => {
    await save(10_001, 'comfy-gallery');
    await save(10_001, 'studio-extras');
    await save(10_001, 'prompt-history');
    const { saveSizeCornerText } = notice;
    for (const namespace of ['studio-extras', 'prompt-history'] as const)
      assert.match(saveSizeCornerText(namespace, 8_000, 'near'), /Export a backup\. More: Settings/);
    assert.match(saveSizeCornerText('comfy-gallery', 8_000, 'near'), /^Your gallery is close.*How to/);
    assert.deepEqual(
      notices().map(one => one.text.split(' to save')[0]).sort(),
      [
        'Your Cast, stories and libraries are too big',
        'Your gallery is too big',
        'Your history is too big',
      ]
    );
    const text = (start: string) => {
      const all = line().text;
      const from = all.indexOf(start);
      assert.ok(from >= 0, start);
      const next = all.indexOf(' Your ', all.indexOf('Export a', from));
      return all.slice(from, next < 0 ? undefined : next);
    };
    assert.match(text('Your gallery is too big'), /pictures backup too.*deleting Gallery entries.*deletes their kept pictures/);
    const extras = text('Your Cast, stories and libraries are too big');
    assert.match(extras, /Export a backup\./);
    assert.doesNotMatch(extras, /settings|delet/);
    const history = text('Your history is too big');
    assert.match(history, /Export a backup\./);
    assert.doesNotMatch(history, /settings|delet/);
    assert.doesNotMatch(line().text, /Shots|Cut versions/);
  });

  it('one record too big and another unreachable: both are said', async () => {
    await save(10_001);
    answer = () => new Response('{}', { status: 500 });
    await save(500, 'comfy-gallery');
    assert.match(line().text, /settings are too big.*Couldn't reach the server .*\(gallery\)/);
  });

  it('waits while the browser itself can’t save: that notice is the more urgent', async () => {
    browserError = 'quota exceeded';
    await save(10_001);
    assert.equal(notices().length, 0);
    browserError = null;
    window.dispatchEvent(new Event('browser-storage-health'));
    assert.equal(notices().length, 1);
  });

  it('Export backup downloads one and leaves the notice', async () => {
    await save(10_001);
    notices()[0]!.buttons![0]!.onClick();
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([download.mock.callCount(), notices().length], [1, 1]);
  });

  it('reads a note from before, a malformed one, and one an older Castcut saved over', () => {
    status.resetSyncStatus(JSON.stringify({ lastPushAt: clock }));
    assert.equal(line().text, 'Synced just now.');
    status.resetSyncStatus(
      JSON.stringify({ lastPushAt: clock, size: { 'settings-cache': null, 'comfy-gallery': 3 } })
    );
    assert.equal(line().text, 'Synced just now.');
    // The older version keeps the fields it doesn't know, and clears only `failed`.
    for (const [bytes, refused] of [
      [5_000, 'proxy'],
      [10_001, 'too-big'],
    ]) {
      const size = { 'settings-cache': { bytes, at: clock, refused } };
      status.resetSyncStatus(JSON.stringify({ lastPushAt: clock, size }));
      assert.equal(line().text, 'Synced just now.');
      assert.equal(status.saveSizeStage(status.getSyncStatus(), 'settings-cache'), null);
    }
  });
});
