import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Server = typeof import('./media-backup-server');
let appendMediaRestoreChunk: Server['appendMediaRestoreChunk'];
let mediaBackupTar: Server['mediaBackupTar'];
let runMediaRestore: Server['runMediaRestore'];
let startMediaRestoreUpload: Server['startMediaRestoreUpload'];
let recordComfyFileOwner: typeof import('../sqlite/comfy-file-owners')['recordComfyFileOwner'];

let writeComfyFileCheck: typeof import('../sqlite/comfy-file-owners')['writeComfyFileCheck'];

before(async () => {
  ({ appendMediaRestoreChunk, mediaBackupTar, runMediaRestore, startMediaRestoreUpload } =
    await import('./media-backup-server'));
  ({ recordComfyFileOwner, writeComfyFileCheck } = await import('../sqlite/comfy-file-owners'));
});

/**
 * An own upload, its picture check already passed: every own upload is checked before it leaves
 * (adult/tool-output-check.ts), and one not yet checked waits (tool-result-exits.test.ts).
 */
async function checkedUpload(
  file: { filename: string; subfolder: string; type: string },
  bytes: string
) {
  recordComfyFileOwner(file, '', 'upload');
  const { adultFileKey } = await import('../gallery/adult-check');
  const { sha256Hex } = await import('../gallery/adult-seal-server');
  writeComfyFileCheck(
    adultFileKey(file)!,
    sha256Hex(new TextEncoder().encode(bytes)),
    'clear',
    'passed'
  );
}

/** A kept picture with no Gallery entry, passed by the full check already (else it waits for it). */
async function checkedKept(owner: string, entryId: string, bytes: string) {
  const { adultFileKey } = await import('../gallery/adult-check');
  const { sha256Hex } = await import('../gallery/adult-seal-server');
  const { gateKeyOf, writeGateVerdict } = await import('../adult/server-verdict-server');
  const subfolder = `gallery-media/${owner}/${entryId}`;
  const key = adultFileKey({ filename: 'original-0', subfolder, type: 'kept' })!;
  const sha256 = sha256Hex(new TextEncoder().encode(bytes));
  writeComfyFileCheck(key, sha256, 'clear', 'passed');
  writeGateVerdict(gateKeyOf(key), sha256, 'clear', ['age', 'bare'], 'passed');
}

let dir = '';
const savedDataDir = process.env.PROMPT_DATA_DIR;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-backup-'));
  process.env.PROMPT_DATA_DIR = dir;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = savedDataDir;
});

function write(rel: string, text: string) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A ComfyUI with an input and an output folder, for view / HEAD / upload. */
function fakeComfy(files: Map<string, Uint8Array>) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    if (parsed.pathname === '/view') {
      const p = parsed.searchParams;
      const key = `${p.get('type')}/${p.get('subfolder')}/${p.get('filename')}`;
      const bytes = files.get(key);
      if (!bytes) return new Response('missing', { status: 404 });
      return new Response(init?.method === 'HEAD' ? null : (bytes as BodyInit), { status: 200 });
    }
    if (parsed.pathname === '/upload/image') {
      const form = init?.body as FormData;
      const image = form.get('image') as File;
      const key = `${form.get('type')}/${form.get('subfolder')}/${image.name}`;
      files.set(key, new Uint8Array(await image.arrayBuffer()));
      return Response.json({ name: image.name });
    }
    return new Response('no', { status: 404 });
  };
}

async function collect(stream: AsyncGenerator<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

describe('media-backup-server', () => {
  it('backs up one owner and restores into another, with ComfyUI pictures', async () => {
    write('gallery-media/user-admin-default/e1/original', 'ORIGINAL');
    write('gallery-media/user-admin-default/e1/thumb.webp', 'THUMB');
    await checkedKept('user-admin-default', 'e1', 'ORIGINAL');
    write('gallery-media/someone-else/e9/original', 'NOT MINE');
    write('identity/user-admin-default/lock', 'LOCK');
    // Saved with its source recorded, as the app saves it (kept-copy.test.ts: one without waits).
    const { linkIdentityLock } = await import('../adult/kept-copy-server');
    linkIdentityLock('user-admin-default', {}, Buffer.from('LOCK'));
    const oldComfy = new Map<string, Uint8Array>([
      ['input//lock.png', new TextEncoder().encode('LOCKPNG')],
      ['output/cast/ref.png', new TextEncoder().encode('REFPNG')],
    ]);

    // On record (as uploads and the app's own jobs are): a file no one could be traced to waits
    // for its picture check before a backup carries it (untraced-egress.test.ts).
    await checkedUpload({ filename: 'lock.png', subfolder: '', type: 'input' }, 'LOCKPNG');
    await checkedUpload({ filename: 'ref.png', subfolder: 'cast', type: 'output' }, 'REFPNG');
    const tar = await collect(
      mediaBackupTar({
        owner: 'user-admin-default',
        reader: { kind: 'local' },
        comfyUrl: 'http://old:8188',
        comfyFiles: [
          { filename: 'lock.png', subfolder: '', type: 'input' },
          { filename: 'ref.png', subfolder: 'cast', type: 'output' },
          { filename: 'gone.png', subfolder: '', type: 'input' },
        ],
        fetchImpl: fakeComfy(oldComfy),
      })
    );
    fs.rmSync(path.join(dir, 'gallery-media'), { recursive: true });
    fs.rmSync(path.join(dir, 'identity'), { recursive: true });

    // Upload in uneven chunks, one repeated, as a retrying browser would.
    const id = startMediaRestoreUpload();
    let held = 0;
    held = appendMediaRestoreChunk(id, 0, tar.subarray(0, 700));
    held = appendMediaRestoreChunk(id, 0, tar.subarray(0, 700));
    held = appendMediaRestoreChunk(id, held, tar.subarray(held));
    assert.equal(held, tar.length);

    const newComfy = new Map<string, Uint8Array>();
    // A content hash noted for the name: dropped before the restored bytes are sent.
    const { noteComfyInputSha } = await import('../sqlite/comfy-file-owners');
    const { kvKeyExists } = await import('../sqlite/kv');
    const { adultFileKey } = await import('../gallery/adult-check');
    const lockKey = adultFileKey({ filename: 'lock.png', subfolder: '', type: 'input' })!;
    noteComfyInputSha(lockKey, 'b'.repeat(64));
    const notedAtSend: boolean[] = [];
    const restoreTo = fakeComfy(newComfy);
    const job = await runMediaRestore({
      uploadId: id,
      owner: '_global',
      comfyUrl: 'http://new:8188',
      fetchImpl: async (url: string, init?: RequestInit) => {
        const form = init?.body instanceof FormData ? init.body : null;
        if ((form?.get('image') as File | null)?.name === 'lock.png') {
          notedAtSend.push(kvKeyExists('global', `comfy-input-sha:${lockKey}`));
        }
        return restoreTo(url, init);
      },
    });
    assert.deepEqual(notedAtSend, [false]);
    assert.equal(job.state, 'done', job.message);
    assert.deepEqual(job.errors, []);
    assert.equal(job.galleryFiles, 2);
    assert.equal(job.identityFiles, 1);
    assert.equal(job.comfyUploaded, 2);
    assert.equal(fs.readFileSync(path.join(dir, 'gallery-media/_global/e1/original'), 'utf8'), 'ORIGINAL');
    assert.equal(fs.readFileSync(path.join(dir, 'identity/_global/lock'), 'utf8'), 'LOCK');
    assert.equal(fs.existsSync(path.join(dir, 'gallery-media/_global/e9')), false);
    assert.equal(new TextDecoder().decode(newComfy.get('output/cast/ref.png')), 'REFPNG');
    assert.equal(new TextDecoder().decode(newComfy.get('input//lock.png')), 'LOCKPNG');

    // A second restore of the same file skips everything already there.
    const again = startMediaRestoreUpload();
    appendMediaRestoreChunk(again, 0, tar);
    const second = await runMediaRestore({
      uploadId: again,
      owner: '_global',
      comfyUrl: 'http://new:8188',
      fetchImpl: fakeComfy(newComfy),
    });
    assert.equal(second.state, 'done');
    assert.equal(second.skipped, 5);
    assert.equal(second.galleryFiles + second.comfyUploaded, 0);
  });

  it('fails a truncated upload instead of half-restoring silently', async () => {
    write('gallery-media/_global/e1/original', 'x'.repeat(5000));
    await checkedKept('_global', 'e1', 'x'.repeat(5000));
    const tar = await collect(
      mediaBackupTar({ owner: '_global', comfyUrl: 'http://c', comfyFiles: [], reader: { kind: 'local' } })
    );
    const id = startMediaRestoreUpload();
    appendMediaRestoreChunk(id, 0, tar.subarray(0, 2048));
    const job = await runMediaRestore({ uploadId: id, owner: 'other', comfyUrl: 'http://c' });
    assert.equal(job.state, 'failed');
  });

  it('a Cast bundle carries its data file and only its entries, and reports what was missing', async () => {
    write('gallery-media/u/film-1/original', 'FILM');
    await checkedKept('u', 'film-1', 'FILM');
    write('gallery-media/u/other/original', 'OTHER');
    write('identity/u/lock', 'LOCK');
    const comfy = new Map<string, Uint8Array>([['input//plate.png', new TextEncoder().encode('P')]]);
    await checkedUpload({ filename: 'plate.png', subfolder: '', type: 'input' }, 'P');
    const tar = await collect(
      mediaBackupTar({
        owner: 'u',
        reader: { kind: 'local' },
        comfyUrl: 'http://old:8188',
        comfyFiles: [
          { filename: 'plate.png', subfolder: '', type: 'input' },
          { filename: 'gone.png', subfolder: '', type: 'input' },
        ],
        galleryEntryIds: ['film-1'],
        castData: '{"kind":"castcut-cast-bundle"}',
        fetchImpl: fakeComfy(comfy),
      })
    );
    fs.rmSync(path.join(dir, 'gallery-media'), { recursive: true });
    const id = startMediaRestoreUpload();
    appendMediaRestoreChunk(id, 0, tar);
    const job = await runMediaRestore({
      uploadId: id,
      owner: 'v',
      comfyUrl: 'http://new:8188',
      fetchImpl: fakeComfy(new Map()),
    });
    assert.equal(job.state, 'done', job.message);
    assert.equal(job.castData, '{"kind":"castcut-cast-bundle"}');
    assert.deepEqual(job.missingAtExport, ['gone.png']);
    assert.equal(job.galleryFiles, 1);
    assert.equal(job.identityFiles, 0);
    assert.equal(job.comfyUploaded, 1);
    assert.ok(fs.existsSync(path.join(dir, 'gallery-media/v/film-1/original')));
    assert.equal(fs.existsSync(path.join(dir, 'gallery-media/v/other')), false);
  });

  it('a kept copy that is empty, unreadable, breaks off or changes meanwhile is not counted as saved', async t => {
    if (process.getuid?.() === 0) return t.skip('root reads everything');
    const big = 'B'.repeat(3 * 1024 * 1024);
    write('gallery-media/u/whole/original', 'WHOLE');
    write('gallery-media/u/empty/original', '');
    write('gallery-media/u/locked/original', 'LOCKED');
    write('gallery-media/u/locked/thumb.webp', 'SMALL');
    write('gallery-media/u/broken/original', big);
    write('gallery-media/u/changed/original', big);
    for (const [id, bytes] of [['whole', 'WHOLE'], ['empty', ''], ['locked', 'LOCKED'], ['broken', big], ['changed', big],]) {
      await checkedKept('u', id!, bytes!);
    }
    const { mediaBackupResultMessage } = await import('./media-backup-server');
    let said = '';
    let manifestCounts: unknown;
    const parts: Uint8Array[] = [];
    let cutOff = false;
    let changed = false;
    for await (const part of mediaBackupTar({
      owner: 'u',
      reader: { kind: 'local' },
      comfyUrl: 'http://old:8188',
      comfyFiles: [],
      fetchImpl: fakeComfy(new Map()),
      report: made => {
        said = mediaBackupResultMessage(made);
        manifestCounts = made.counts;
      },
    })) {
      parts.push(part);
      // Its header promised the whole of it; then the file is cut off. The other can't be opened.
      if (!cutOff && Buffer.from(part.subarray(0, 100)).includes('broken/original')) {
        cutOff = true;
        fs.truncateSync(path.join(dir, 'gallery-media/u/broken/original'), 1000);
      }
      // The same size, written over in place.
      if (!changed && Buffer.from(part.subarray(0, 100)).includes('changed/original')) {
        changed = true;
        fs.writeFileSync(path.join(dir, 'gallery-media/u/changed/original'), big.toLowerCase());
      }
      fs.chmodSync(path.join(dir, 'gallery-media/u/locked/thumb.webp'), 0);
    }
    assert.ok(cutOff && changed);
    const tar = Buffer.concat(parts).toString('latin1');
    assert.match(tar, /gallery-media\/whole\/original/);
    assert.doesNotMatch(tar, /gallery-media\/(?:empty\/|locked\/thumb)/);
    assert.deepEqual(manifestCounts, {
      galleryFiles: 2,
      identityFiles: 0,
      comfyFiles: 0,
      comfyMissing: 0,
      withoutGalleryEntry: 5,
    });
    assert.match(said, /with 0 ComfyUI pictures, 2 Gallery files in it\./);
    assert.match(said, / 2 files kept on this server are not in it: empty, or couldn’t be read\./);
    assert.match(said, / 2 files kept on this server broke off or changed while being read: their copies in the backup are damaged\./);
    assert.doesNotMatch(said, /gone/);
  });

  it('a kept picture here is never replaced by another one of its name', async () => {
    const kept = 'gallery-media/_global/session-plate-story/original';
    write(kept, 'NORA');
    await checkedKept('_global', 'session-plate-story', 'NORA');
    const tar = await collect(
      mediaBackupTar({
        owner: '_global',
        reader: { kind: 'local' },
        comfyUrl: 'http://old:8188',
        comfyFiles: [],
        galleryEntryIds: ['session-plate-story'],
        castData: '{}',
        fetchImpl: fakeComfy(new Map()),
      })
    );
    assert.equal(tar.includes('NORA'), true);
    write(kept, 'MARA');
    const id = startMediaRestoreUpload();
    appendMediaRestoreChunk(id, 0, tar);
    const job = await runMediaRestore({
      ...{ uploadId: id, owner: '_global', comfyUrl: 'http://new:8188' },
      fetchImpl: fakeComfy(new Map()),
    });
    assert.deepEqual([job.state, job.galleryFiles], ['done', 0]);
    assert.equal(fs.readFileSync(path.join(dir, kept), 'utf8'), 'MARA');
  });

  it('a restore says how many pictures the backup lacked, and nothing when it has no such number', async () => {
    const restored = async (counts: unknown) => {
      const { TAR_BLOCK, tarEnd, tarFileHeader, tarPadding } = await import('./tar-format');
      const list = new TextEncoder().encode(
        JSON.stringify({ app: 'castcut', kind: 'media-backup', version: 1, ...(counts ? { counts } : {}) })
      );
      assert.ok(TAR_BLOCK);
      const id = startMediaRestoreUpload();
      const tar = [
        tarFileHeader('castcut-media-backup.json', list.length, 1),
        list,
        tarPadding(list.length),
        tarEnd(),
      ];
      appendMediaRestoreChunk(id, 0, Buffer.concat(tar));
      const job = await runMediaRestore({ uploadId: id, owner: 'v', comfyUrl: 'http://new:8188' });
      assert.equal(job.state, 'done', job.message);
      return job.leftOutAtExport;
    };
    const many =
      '301 ComfyUI pictures are not in this backup: they were not found in ComfyUI for this account, empty, or couldn’t be read when the backup was made.';
    assert.equal(await restored({ comfyFiles: 3, comfyMissing: 301 }), many);
    assert.match((await restored({ comfyMissing: 1 }))!, /^1 ComfyUI picture is not in this backup: it was not found in ComfyUI for this account, empty, or couldn’t be read when the backup was made\.$/);
    const both = await restored({ comfyMissing: 301, adultHeldLeftOut: 2 });
    assert.ok(both!.startsWith(`${many} 2 withheld items were left out`));
    for (const none of [undefined, {}, { comfyMissing: 0 }, { comfyMissing: '3' }, { comfyFiles: 3 }]) {
      assert.equal(await restored(none), undefined);
    }
  });

  it('rejects a chunk that skips ahead', () => {
    const id = startMediaRestoreUpload();
    assert.throws(() => appendMediaRestoreChunk(id, 10, new Uint8Array(4)), /at 0 bytes/);
  });
});
