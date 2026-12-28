/**
 * What a file is made from is on record before ComfyUI is sent the file: when it can't be recorded
 * nothing is sent, and the next try works. ComfyUI is a stand-in, and the pictures are made up.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  TAKE,
  comfyFiles,
  leavesBy,
  picture,
  pictureCheckAnswers,
  setUpExits,
  tryUpload,
  userOf,
  view,
  withText,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}

/** ComfyUI saves the next file under this name instead. */
let savesAs: string | null = null;
let sent = 0;

beforeEach(() => {
  savesAs = null;
  sent = 0;
  mock.method(console, 'error', () => undefined);
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString());
    if (!pathname.startsWith('/upload/')) return base(input, init);
    sent += 1;
    const form = init?.body as FormData;
    const file = form.get('image') as File;
    const name = savesAs ?? file.name;
    // A mask copy is the original's pixels with the mask as alpha.
    const original = form.get('original_ref');
    comfyFiles.set(
      name,
      original
        ? withText(comfyFiles.get(JSON.parse(String(original)).filename)!, 'masked', name)
        : Buffer.from(await file.arrayBuffer())
    );
    return Response.json({ name, subfolder: '', type: 'input' });
  }) as typeof fetch;
});

/** The next write of what a file is made from finds the database busy, once. */
async function busyOnce(): Promise<() => boolean> {
  const { getStudioDb } = await import('@/lib/sqlite/studio-db');
  const db = getStudioDb() as unknown as { exec: (sql: string) => unknown };
  const real = db.exec.bind(db);
  let failed = false;
  db.exec = sql => {
    if (
      !failed &&
      sql.startsWith('BEGIN') &&
      /linkToolOutput|linkNamedSources|tieToSources|clipEndFrameUrl/.test(new Error().stack ?? '')
    ) {
      failed = true;
      throw Object.assign(new Error('database is locked'), {
        code: 'ERR_SQLITE_ERROR',
        errcode: 5,
      });
    }
    return real(sql);
  };
  return () => failed;
}

const asOwner = async <T>(who: Who, work: () => Promise<T>): Promise<T> =>
  (await import('@/lib/comfyui/file-owner-server')).runAsComfyOwner(who.userId ?? '', work);
const upload = async () =>
  (await import('@/lib/comfyui/comfy-input-upload-server')).uploadComfyInputContent;
const takeSource = (who: Who) => ({
  owner: who.userId,
  sources: { url: view(TAKE), bytes: new Uint8Array(comfyFiles.get(TAKE)!), readFrom: null },
});

/** Each way the server puts a file made from the take in ComfyUI. It throws when it can't. */
const WAYS: Record<string, (who: Who) => Promise<unknown>> = {
  "a shot's frame for a bridge": async who =>
    (await import('@/lib/video/cut-bridge-server')).uploadCutBridgeFrame({
      url: view(TAKE),
      edge: 'first',
      baseUrl: COMFY,
      userId: who.userId,
    }),
  "a clip's last frame": async who =>
    (await import('@/lib/clip/continue-server')).clipEndFrameUrl({
      clipUrl: view(TAKE),
      comfyUrl: COMFY,
      userId: who.userId,
    }),
  'a face-plate crop': async who => {
    const { serverFacePlateOps } = await import('@/lib/day/face-plate-ops-server');
    const ops = serverFacePlateOps({ comfyUrl: COMFY, userId: who.userId });
    await ops.loadBlob([view(TAKE)]);
    const crop = new File([new Uint8Array(picture('a crop'))], 'face.png', { type: 'image/png' });
    return ops.upload(crop, undefined, COMFY);
  },
  "a run's own picture": async who => {
    const { serverPictureIo } = await import('@/lib/media/picture-io-server');
    const { copyToInputs } = await import('@/lib/media/picture-io');
    const io = serverPictureIo({ comfyUrl: COMFY, userId: who.userId });
    const copy = await copyToInputs(io, view(TAKE), 'first-frame.png');
    if (!copy) throw new Error('no copy');
  },
  'an upload that names its source': async who => {
    const answer = await tryUpload(who, 'crop.png', picture('a crop'), view(TAKE));
    if (answer.status !== 200) throw new Error(`${answer.status}`);
  },
  'a mask over it': async who =>
    (await upload())({ madeFrom: "the user's own upload", 
      baseUrl: COMFY,
      bytes: new Uint8Array(picture('a mask')),
      filename: 'mask.png',
      mimeType: 'image/png',
      kind: 'mask',
      originalRef: { filename: TAKE, subfolder: '', type: 'output' },
      maskOriginalReader: who.userId ? { kind: 'user', id: who.userId } : { kind: 'local' },
    }),
  'a picture changed as it arrives': async who => {
    const { sha256Hex } = await import('@/lib/comfyui/comfy-input-upload-server');
    const sideways = await sharp(picture('sideways'))
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const made = await (await upload())({
      baseUrl: COMFY,
      bytes: new Uint8Array(sideways),
      filename: 'photo.jpg',
      mimeType: 'image/jpeg',
      madeFrom: takeSource(who),
    });
    // Named by the turned picture's content.
    assert.equal(made.name.includes(sha256Hex(new Uint8Array(sideways)).slice(0, 16)), false);
  },
};
const NEEDS_FFMPEG = "a clip's last frame";

const made = () => [...comfyFiles.keys()].filter(name => name !== TAKE);

/** Asked twice: the first ask starts the file's own check. */
async function goes(who: Who, name: string): Promise<string[]> {
  await leavesBy(who, view(name, 'input'));
  await pictureCheckAnswers();
  return leavesBy(who, view(name, 'input'));
}

async function start(mode: (typeof MODES)[number]): Promise<Who> {
  const who = userOf(mode);
  await pictureCheckAnswers();
  // The take has been checked, so it may be painted over.
  await leavesBy(who, view(TAKE));
  await pictureCheckAnswers();
  return who;
}

for (const mode of MODES) {
  describe(`recorded before it is sent (${mode})`, () => {
    for (const [way, run] of Object.entries(WAYS)) {
      const skip = way === NEEDS_FFMPEG && !hasFfmpeg ? 'ffmpeg is not on the PATH' : false;
      it(
        `${way}: not recorded, and then recorded`,
        { skip },
        async () => {
          const who = await start(mode);
          const failed = await busyOnce();
          await assert.rejects(() => asOwner(who, () => run(who)));
          assert.equal(failed(), true, 'the write was reached');
          assert.equal(sent, 0);
          assert.deepEqual(made(), []);

          await asOwner(who, () => run(who));
          assert.equal(sent, 1);
          const [name] = made();
          assert.ok((await goes(who, name!)).length >= 5, 'after that');
          withholdTake(who, true);
          assert.deepEqual(await goes(who, name!), []);
        }
      );
    }

    it('a file ComfyUI already has', async () => {
      const who = await start(mode);
      const send = async (
        madeFrom: ReturnType<typeof takeSource> | "the user's own upload"
      ) =>
        asOwner(who, async () =>
          (await upload())({
            baseUrl: COMFY,
            bytes: new Uint8Array(picture('a copy')),
            filename: 'copy.png',
            madeFrom,
          })
        );
      const first = await send("the user's own upload");
      await busyOnce();
      await assert.rejects(() => send(takeSource(who)));
      const again = await send(takeSource(who));
      assert.equal(again.reused, true);
      assert.equal(again.name, first.name);
      assert.ok((await goes(who, first.name)).length >= 5, 'after that');
      withholdTake(who, true);
      assert.deepEqual(await goes(who, first.name), []);
    });

    it('ComfyUI saves it under another name', async () => {
      const who = await start(mode);
      savesAs = 'renamed (1).png';
      const file = await asOwner(who, async () =>
        (await upload())({
          baseUrl: COMFY,
          bytes: new Uint8Array(picture('a copy')),
          filename: 'copy.png',
          madeFrom: takeSource(who),
        })
      );
      assert.equal(file.name, savesAs);
      assert.ok((await goes(who, file.name)).length >= 5, 'after that');
      withholdTake(who, true);
      assert.deepEqual(await goes(who, file.name), []);
    });

    it('another name that can’t be recorded', async () => {
      const who = await start(mode);
      savesAs = 'renamed (1).png';
      let records = 0;
      await assert.rejects(() =>
        asOwner(who, async () =>
          (await upload())({
            baseUrl: COMFY,
            bytes: new Uint8Array(picture('a copy')),
            filename: 'copy.png',
            madeFrom: {
              link: () => {
                records += 1;
                if (records === 2) throw new Error('busy');
              },
            },
          })
        )
      );
      assert.equal(records, 2);
      const said = (console.error as unknown as { mock: { calls: { arguments: unknown[] }[] } })
        .mock.calls;
      assert.ok(said.some(call => String(call.arguments[0]).includes('under another name')));
      const { comfyFileOwners } = await import('@/lib/sqlite/comfy-file-owners');
      assert.deepEqual(comfyFileOwners({ filename: savesAs, subfolder: '', type: 'input' }), []);
    });
  });
}

/** Another process takes the database just as what a file is made from is written, for `ms`. */
async function takenAtTheWrite(ms: number): Promise<{ released: () => Promise<void> }> {
  const { getStudioDb, studioDbPath } = await import('@/lib/sqlite/studio-db');
  const db = getStudioDb() as unknown as { exec: (sql: string) => unknown };
  const real = db.exec.bind(db);
  const flag = `${studioDbPath()}.taken`;
  let done: Promise<void> | null = null;
  db.exec = sql => {
    if (!done && sql.startsWith('BEGIN') && /linkToolOutput/.test(new Error().stack ?? '')) {
      const child = spawn(
        process.execPath,
        [
          '-e',
          `const { DatabaseSync } = require('node:sqlite');
           const db = new DatabaseSync(process.argv[1]);
           db.exec('PRAGMA busy_timeout=5000');
           db.exec('BEGIN IMMEDIATE');
           require('node:fs').writeFileSync(process.argv[2], '');
           setTimeout(() => { db.exec('COMMIT'); db.close(); }, Number(process.argv[3]));`,
          studioDbPath(),
          flag,
          String(ms),
        ],
        { stdio: 'ignore' }
      );
      done = new Promise<void>(resolve => child.once('exit', () => resolve()));
      const nap = new Int32Array(new SharedArrayBuffer(4));
      for (let waited = 0; !existsSync(flag) && waited < 10_000; waited += 20) {
        Atomics.wait(nap, 0, 0, 20);
      }
    }
    return real(sql);
  };
  return {
    released: async () => {
      assert.ok(done, 'the write was reached');
      await done;
    },
  };
}

for (const mode of MODES) {
  it(`another process has the database for longer than a write waits (${mode})`, async () => {
    const who = await start(mode);
    const run = WAYS["a shot's frame for a bridge"]!;
    const { released } = await takenAtTheWrite(6500);
    await assert.rejects(() => asOwner(who, () => run(who)));
    await released();
    assert.equal(sent, 0);
    await asOwner(who, () => run(who));
    withholdTake(who, true);
    assert.deepEqual(await goes(who, made()[0]!), []);
  });
}
