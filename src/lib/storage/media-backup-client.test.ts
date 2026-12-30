import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { castBundleDoneNote, castBundleResult } from '../cast/bundle-client';
import { downloadPicturesBackup, restoreNotWrittenMessage, waitForBackupResult } from './media-backup-client';

const realFetch = globalThis.fetch;
const realDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
let clicked: string[] = [];

beforeEach(() => {
  clicked = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({
        href: '',
        click() {
          clicked.push(this.href);
        },
        remove() {},
      }),
      body: { appendChild: () => undefined },
    },
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realDocument) Object.defineProperty(globalThis, 'document', realDocument);
  else delete (globalThis as { document?: unknown }).document;
});

describe('what a backup left out reaches the page', () => {
  it('the download answers with how many pictures go and what stays, and why', async () => {
    globalThis.fetch = (async () =>
      Response.json({
        url: '/api/storage/media-backup?ticket=t',
        comfyFiles: 7,
        message: '2 pictures left out — still waiting.',
      })) as typeof fetch;
    assert.deepEqual(await downloadPicturesBackup(), {
      comfyFiles: 7,
      message: '2 pictures left out — still waiting.',
      url: '/api/storage/media-backup?ticket=t',
    });
    assert.deepEqual(clicked, ['/api/storage/media-backup?ticket=t']);
  });

  it('the server is told which kept copies this browser uses', async () => {
    let sent: { browserIds?: string[] } = {};
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return Response.json({ url: '/x' });
    }) as typeof fetch;
    await downloadPicturesBackup(['made-up-id']);
    assert.deepEqual(sent.browserIds, ['made-up-id']);
  });

  it('a Cast file says it when pictures only wait, with none withheld', () => {
    const note = castBundleDoneNote({
      entries: 1,
      pictures: 3,
      adultHeldLeftOut: 0,
      serverLeftOut: 0,
      serverMessage: '2 pictures left out — still waiting.',
    });
    assert.match(note, /up to 3 pictures and 1 Gallery entry\. .* 2 pictures left out — still waiting\.$/);
  });
});

describe('what is really in the file reaches the page once it is written', () => {
  const URL_ = '/api/storage/media-backup?ticket=t';
  /** The server's answers, one per ask; the last one stays. */
  const answers = (...list: Array<() => Response>) => {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(url);
      return (list.length > 1 ? list.shift()! : list[0]!)();
    }) as typeof fetch;
    return asked;
  };
  const state = (value: string) => () => Response.json({ state: value });
  const done = () => Response.json({ state: 'done', message: 'With 80 in it.' });
  const lost = () => {
    throw new TypeError('fetch failed');
  };

  it('asked until it is, past a busy or silent server', async () => {
    const asked = answers(state('waiting'), () => new Response('', { status: 429 }), lost, state('writing'), done);
    assert.equal(await waitForBackupResult(URL_, { askMs: 0 }), 'With 80 in it.');
    assert.deepEqual(asked, Array(5).fill(`${URL_}&result=1`));
  });

  it('stopped, or not known any more: said, with no number', async () => {
    answers(state('writing'), state('stopped'));
    assert.match((await waitForBackupResult(URL_, { askMs: 0 }))!, /^The download stopped before the end, so that file is not complete\./);
    answers(() => Response.json({ error: 'not known' }, { status: 404 }));
    assert.match((await waitForBackupResult(URL_, { askMs: 0 }))!, /^It can’t be told how that download ended/);
    const asked = answers(lost);
    assert.match((await waitForBackupResult(URL_, { askMs: 0 }))!, /^It can’t be told how that download ended/);
    assert.equal(asked.length, 20);
  });

  it('left meanwhile: nothing is said', async () => {
    const gone = new AbortController();
    answers(() => {
      gone.abort();
      return done();
    });
    assert.equal(await waitForBackupResult(URL_, { askMs: 0, signal: gone.signal }), null);
  });

  it('a Cast bundle says the same, with what the page itself left out', async () => {
    answers(done);
    const bundle = { entries: 1, pictures: 100, adultHeldLeftOut: 0, url: URL_ };
    assert.equal(await castBundleResult(bundle, { askMs: 0 }), 'Cast bundle: With 80 in it.');
    assert.match(
      (await castBundleResult({ ...bundle, adultHeldLeftOut: 1 }, { askMs: 0 }))!,
      /^Cast bundle: With 80 in it\. 1 /
    );
  });
});

describe('what a restore did not write', () => {
  it('nothing left out: nothing said', () => {
    assert.equal(restoreNotWrittenMessage({}), '');
    assert.equal(restoreNotWrittenMessage({ notOwned: 0, notChecked: 0 }), '');
  });
  it('left alone, and could not be checked: each with its count and why', () => {
    assert.equal(
      restoreNotWrittenMessage({ notOwned: 1 }),
      '1 ComfyUI picture was left alone: a picture of that name isn’t only yours.'
    );
    assert.equal(
      restoreNotWrittenMessage({ notOwned: 2, notChecked: 3 }),
      '2 ComfyUI pictures were left alone: a picture of that name isn’t only yours. 3 ComfyUI pictures could not be checked, so they were not restored: ComfyUI didn’t say whether it already has them. Restore this file again once ComfyUI answers.'
    );
    assert.match(restoreNotWrittenMessage({ notChecked: 1 }), /^1 ComfyUI picture could not be checked, so it was not restored: /);
  });
});
