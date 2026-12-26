import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { castBundleDoneNote } from '../cast/bundle-client';
import { downloadPicturesBackup, restoreNotWrittenMessage } from './media-backup-client';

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
    });
    assert.deepEqual(clicked, ['/api/storage/media-backup?ticket=t']);
  });

  it('a Cast file says it when pictures only wait, with none withheld', () => {
    const note = castBundleDoneNote({
      entries: 1,
      pictures: 3,
      adultHeldLeftOut: 0,
      serverLeftOut: 0,
      serverMessage: '2 pictures left out — still waiting.',
    });
    assert.match(note, /3 pictures and 1 Gallery entry\. .* 2 pictures left out — still waiting\.$/);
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
