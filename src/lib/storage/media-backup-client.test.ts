import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { castBundleDoneNote } from '../cast/bundle-client';
import { downloadPicturesBackup } from './media-backup-client';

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
