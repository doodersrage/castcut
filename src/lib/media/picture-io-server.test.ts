/**
 * A run's kept pictures (/api/gallery/media/…) are read from the media store as the run's user:
 * the server's own HTTP fetch of them has no session, so with sign-in on every plate failed
 * ("Could not load the picture", 2026-12-04).
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

// The ComfyUI reader's access check (file-read-server.ts) is marked server-only.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

let storage = true;
const reads: Array<Record<string, unknown>> = [];
const kept: Record<string, Buffer> = { 'u1:plate-a:original': Buffer.from('plate') };

mock.module('@/lib/storage/server-storage', {
  namedExports: { isServerStorageEnabled: () => storage },
});
mock.module('@/lib/gallery/media-store', {
  namedExports: {
    readGalleryMediaVariant: (input: {
      userId: string | null;
      entryId: string;
      variant: string;
      index?: number;
    }) => {
      reads.push(input);
      const buffer = kept[`${input.userId}:${input.entryId}:${input.variant}`];
      return buffer ? { buffer, contentType: 'image/png' } : null;
    },
  },
});

const fetched: string[] = [];
const fetchImpl = (async (url: string) => {
  fetched.push(String(url));
  return new Response('denied', { status: 401 });
}) as unknown as typeof fetch;

describe('kept pictures on the server', () => {
  beforeEach(() => {
    storage = true;
    reads.length = 0;
    fetched.length = 0;
  });

  it('reads a kept plate from the store as the run’s user, with no HTTP fetch', async () => {
    const { loadPictureOnServer } = await import('./picture-io-server');
    const blob = await loadPictureOnServer('/api/gallery/media/plate-a?variant=original&v=17', {
      appOrigin: 'http://127.0.0.1:47832',
      userId: 'u1',
      fetchImpl,
    });
    assert.equal(await blob?.text(), 'plate');
    assert.deepEqual(reads, [
      // No index: 0, as the route reads it.
      { userId: 'u1', entryId: 'plate-a', index: 0, variant: 'original' },
    ]);
    assert.deepEqual(fetched, []);
  });

  it('a thumb unless the original is asked for; sign-in off reads the shared area', async () => {
    const { loadPictureOnServer } = await import('./picture-io-server');
    await loadPictureOnServer('/api/gallery/media/plate-b?index=2', { fetchImpl });
    assert.deepEqual(reads, [{ userId: null, entryId: 'plate-b', index: 2, variant: 'thumb' }]);
  });

  it('the run’s loader says it could not load a picture that isn’t kept or served', async () => {
    const { serverPictureIo } = await import('./picture-io-server');
    const io = serverPictureIo({ appOrigin: 'http://127.0.0.1:47832', userId: 'u2', fetchImpl });
    await assert.rejects(
      io.loadBlob(['/api/gallery/media/plate-a?variant=original']),
      /Could not load the picture/
    );
    // Not in u2's store: the app's own route was tried as before.
    assert.equal(fetched.length, 1);
  });

  it('only what the adult check refused is said to be; one that waits, or isn’t yours, isn’t', async () => {
    const { serverPictureIo } = await import('./picture-io-server');
    const { ComfyFileRefused } = await import('../comfyui/file-read-server');
    const { PLATE_FILE_GONE, PLATE_NOT_LET_THROUGH } = await import('../gallery/shared-plate');
    const said = async (reason: 'adult' | 'waiting' | 'owner') => {
      const refused = Object.assign(new Response('x'), {
        arrayBuffer: () => Promise.reject(new ComfyFileRefused(reason)),
      });
      const io = serverPictureIo({ fetchImpl: (async () => refused) as typeof fetch });
      return io
        .loadBlob(['/api/comfyui/view?filename=a.png&type=input'])
        .then(() => 'read', (error: Error) => error.message);
    };
    assert.equal(await said('adult'), PLATE_NOT_LET_THROUGH);
    assert.equal(await said('waiting'), PLATE_FILE_GONE);
    assert.equal(await said('owner'), PLATE_FILE_GONE);
  });

  it('server storage off: fetched from the app as before', async () => {
    storage = false;
    const { loadPictureOnServer } = await import('./picture-io-server');
    assert.equal(
      await loadPictureOnServer('/api/gallery/media/plate-a?variant=original', {
        appOrigin: 'http://127.0.0.1:47832',
        userId: 'u1',
        fetchImpl,
      }),
      null
    );
    assert.deepEqual(reads, []);
    assert.deepEqual(fetched, ['http://127.0.0.1:47832/api/gallery/media/plate-a?variant=original']);
  });
});
