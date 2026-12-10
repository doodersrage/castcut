/**
 * The Storage page's scan (storage/usage-scan-server.ts) on a folder tree of its own: sizes by
 * kind, each account's files by film and Cast member under the owner rule, the files no film or
 * Cast member names yet ("not yet matched", never dropped), untraced files, and "couldn't read"
 * — never 0 B — for a ComfyUI folder that isn't on this server.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { scanStorageUsage, type StorageScanInput } from './usage-scan-server';
import { formatStorageSize, isReadableSize, storageUsageView } from './usage';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_A2 = '22222222-2222-4222-8222-222222222222';
const ID_B = '33333333-3333-4333-8333-333333333333';

let root: string;
let dataDir: string;
let comfyRoot: string;

function file(at: string, bytes: number) {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, Buffer.alloc(bytes));
}

const key = (filename: string, subfolder = '', type = 'output') =>
  adultFileKey({ filename, subfolder, type })!;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-scan-'));
  dataDir = path.join(root, 'data');
  comfyRoot = path.join(root, 'comfy');
  // ComfyUI: A's film still, A's still no film names, B's still, one no one is on record for,
  // one of shared (sign-in off) work, and an input A uploaded.
  file(path.join(comfyRoot, 'output', 'a-film.png'), 1000);
  file(path.join(comfyRoot, 'output', 'day', 'a-loose.png'), 300);
  file(path.join(comfyRoot, 'output', 'b-film.png'), 5000);
  file(path.join(comfyRoot, 'output', 'made-in-comfy.png'), 4242);
  file(path.join(comfyRoot, 'output', 'shared.png'), 50);
  file(path.join(comfyRoot, 'input', 'a-plate.png'), 70);
  file(path.join(comfyRoot, 'temp', 'preview.png'), 9);
  // The data folder: each account's Gallery copies, the database, a cache, something unknown.
  file(path.join(dataDir, 'gallery-media', 'user-a', ID_A, 'original'), 400);
  file(path.join(dataDir, 'gallery-media', 'user-a', ID_A2, 'original'), 40);
  file(path.join(dataDir, 'gallery-media', 'user-b', ID_B, 'original'), 600);
  file(path.join(dataDir, 'gallery-media', 'gone-account', ID_B, 'original'), 8);
  file(path.join(dataDir, 'studio.sqlite'), 2048);
  file(path.join(dataDir, 'film-cache', 'piece.mp4'), 512);
  file(path.join(dataDir, 'something-else.bin'), 33);
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function input(overrides: Partial<StorageScanInput> = {}): StorageScanInput {
  return {
    dataDir,
    comfy: { root: comfyRoot },
    tempDirs: [],
    authEnabled: true,
    ownerKeys: ['user-a', 'user-b', ''],
    adminId: 'user-a',
    fileOwners: new Map([
      [key('a-film.png'), ['user-a']],
      [key('a-loose.png', 'day'), ['user-a']],
      [key('b-film.png'), ['user-b']],
      [key('shared.png'), ['']],
      [key('a-plate.png', '', 'input'), ['user-a']],
    ]),
    attribute: owner =>
      owner === 'user-a'
        ? {
            films: [
              { id: 's1', name: 'A’s short', comfy: [{ filename: 'a-film.png' }], copies: [ID_A] },
            ],
            casts: [
              {
                id: 'c1',
                name: 'A’s lead',
                comfy: [{ filename: 'a-film.png' }, { filename: 'a-plate.png', type: 'input' }],
                copies: [ID_A],
              },
            ],
          }
        : owner === 'user-b'
          ? {
              // B's data names A's file and A's copy too: they never count for B.
              films: [
                {
                  id: 's2',
                  name: 'B’s short',
                  comfy: [{ filename: 'b-film.png' }, { filename: 'a-film.png' }],
                  copies: [ID_B, ID_A],
                },
              ],
              casts: [],
            }
          : { films: [], casts: [] },
    ...overrides,
  };
}

const bytes = (size: unknown) => (size as { bytes: number }).bytes;

describe('Storage scan', () => {
  it('sizes each kind of file, and puts what it doesn’t know under Other', async () => {
    const scan = await scanStorageUsage(input());
    const kind = (id: string) => scan.install.kinds.find(entry => entry.id === id)!.size;
    assert.equal(bytes(kind('comfy-output')), 1000 + 300 + 5000 + 4242 + 50);
    assert.equal(bytes(kind('comfy-input')), 70);
    assert.equal(bytes(kind('comfy-temp')), 9);
    assert.equal(bytes(kind('gallery-media')), 400 + 40 + 600 + 8);
    assert.equal(bytes(kind('database')), 2048);
    assert.equal(bytes(kind('film-cache')), 512);
    assert.equal(bytes(kind('other')), 33);
    assert.equal((kind('cut-renders') as { absent?: boolean }).absent, true);
    assert.ok(scan.install.disks.every(disk => disk.freeBytes !== null));
  });

  it('counts a file for an account only under the owner rule: B never gets A’s', async () => {
    const scan = await scanStorageUsage(input());
    const a = scan.owners['user-a']!;
    const b = scan.owners['user-b']!;
    assert.equal(bytes(a.films[0]!.comfy), 1000);
    assert.equal(bytes(a.films[0]!.copies), 400);
    assert.equal(bytes(a.casts[0]!.comfy), 1070);
    assert.equal(bytes(b.films[0]!.comfy), 5000, 'A’s file named in B’s data is not B’s');
    assert.equal(bytes(b.films[0]!.copies), 600, 'A’s copy named in B’s data is not B’s');
    assert.equal(bytes(b.total.comfy), 5000);
    assert.equal(bytes(b.total.copies), 600);
    // And what B is shown holds nothing of A's.
    const shown = JSON.stringify(storageUsageView(scan, { kind: 'user', id: 'user-b', admin: false }));
    assert.ok(!shown.includes('A’s'));
    assert.ok(!shown.includes('"bytes":1000'));
  });

  it('keeps the files no film or Cast member names as "not yet matched", with their size', async () => {
    const a = (await scanStorageUsage(input())).owners['user-a']!;
    assert.deepEqual(a.notMatched.comfy, { bytes: 300, files: 1 });
    assert.deepEqual(a.notMatched.copies, { bytes: 40, files: 1 });
    assert.deepEqual(a.total.comfy, { bytes: 1000 + 300 + 70, files: 3 });
    assert.deepEqual(a.total.copies, { bytes: 440, files: 2 });
  });

  it('untraced, shared and no-account files are whole-install figures', async () => {
    const scan = await scanStorageUsage(input());
    assert.deepEqual(scan.install.untraced, { bytes: 4242, files: 1 });
    assert.deepEqual(scan.install.shared, { bytes: 50, files: 1 });
    assert.deepEqual(scan.install.copiesNoAccount, { bytes: 8, files: 1 });
    for (const owner of ['user-a', 'user-b']) {
      const text = JSON.stringify(scan.owners[owner]);
      assert.ok(!text.includes('4242'), `untraced not in ${owner}’s figures`);
    }
  });

  it('sign-in off: the local user’s films count every file they name', async () => {
    const scan = await scanStorageUsage(
      input({ authEnabled: false, ownerKeys: [''], adminId: null, attribute: () => ({ films: [{ id: 'f', name: 'Mine', comfy: [{ filename: 'made-in-comfy.png' }], copies: [] }], casts: [] }) })
    );
    assert.equal(bytes(scan.owners['']!.films[0]!.comfy), 4242);
  });

  it('ComfyUI’s folder not on this server: "couldn’t read", never 0 B', async () => {
    const none = await scanStorageUsage(input({ comfy: { root: null } }));
    assert.equal(none.comfy.via, 'none');
    for (const id of ['comfy-output', 'comfy-input', 'comfy-temp']) {
      const size = none.install.kinds.find(kind => kind.id === id)!.size;
      assert.equal(isReadableSize(size), false, id);
      assert.equal(formatStorageSize(size), 'couldn’t read');
    }
    const a = none.owners['user-a']!;
    assert.equal(isReadableSize(a.films[0]!.comfy), false);
    assert.equal(bytes(a.films[0]!.copies), 400, 'the Gallery copies are still measured');
    assert.equal(isReadableSize(a.notMatched.comfy), false);
    assert.equal(isReadableSize(none.install.untraced), false);
    assert.ok(none.install.disks.find(disk => disk.id === 'comfy')!.freeBytes === null);
    // A folder named that this server can't find (a remote ComfyUI, a Docker volume).
    const gone = await scanStorageUsage(input({ comfy: { root: path.join(root, 'nowhere') } }));
    assert.equal(gone.comfy.via, 'none');
    assert.match(gone.comfy.how, /Couldn’t read/);
    assert.equal(isReadableSize(gone.install.kinds.find(kind => kind.id === 'comfy-output')!.size), false);
  });

  it('a folder it may not read says so', { skip: process.getuid?.() === 0 }, async () => {
    const locked = path.join(root, 'locked-comfy');
    file(path.join(locked, 'output', 'x.png'), 10);
    fs.chmodSync(path.join(locked, 'output'), 0o000);
    try {
      const scan = await scanStorageUsage(input({ comfy: { root: locked } }));
      const output = scan.install.kinds.find(kind => kind.id === 'comfy-output')!.size;
      assert.deepEqual(output, { unreadable: 'no permission' });
      assert.equal(isReadableSize(scan.owners['user-a']!.total.comfy), false);
    } finally {
      fs.chmodSync(path.join(locked, 'output'), 0o755);
    }
  });

  it('reads only: nothing in the tree changes', async () => {
    const list = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory()
          ? list(path.join(dir, entry.name))
          : [`${path.join(dir, entry.name)}:${fs.statSync(path.join(dir, entry.name)).size}`]
      );
    const before = list(root).sort();
    await scanStorageUsage(input());
    assert.deepEqual(list(root).sort(), before);
  });
});
