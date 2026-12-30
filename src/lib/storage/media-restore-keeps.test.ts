/**
 * What is here stays: a Pictures backup or a Cast bundle adds what this server lacks and never
 * writes other content over a file that is here. Asked through the restore route, with sign-in off
 * and on. Every picture is its own colour, so a copy that landed in the wrong place shows.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { tarEnd, tarFileHeader, tarPadding } from './tar-format';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Mods = {
  db: typeof import('../sqlite/studio-db');
  auth: typeof import('../auth/store');
  session: typeof import('../auth/session');
  owners: typeof import('../sqlite/comfy-file-owners');
  held: typeof import('../sqlite/adult-held');
  heldServer: typeof import('../gallery/adult-held-server');
  seal: typeof import('../gallery/adult-seal-server');
  backup: typeof import('./media-backup-server');
  store: typeof import('../comfyui/input-store-server');
  route: typeof import('../../app/api/storage/media-restore/route');
};
let m: Mods;
let noteComfyUpload: typeof import('../comfyui/file-owner-server').noteComfyUpload;
let marks: typeof import('../adult/kept-file-marks-server');

before(async () => {
  ({ noteComfyUpload } = await import('../comfyui/file-owner-server'));
  marks = await import('../adult/kept-file-marks-server');
  m = {
    db: await import('../sqlite/studio-db'),
    auth: await import('../auth/store'),
    session: await import('../auth/session'),
    owners: await import('../sqlite/comfy-file-owners'),
    held: await import('../sqlite/adult-held'),
    heldServer: await import('../gallery/adult-held-server'),
    seal: await import('../gallery/adult-seal-server'),
    backup: await import('./media-backup-server'),
    store: await import('../comfyui/input-store-server'),
    route: await import('../../app/api/storage/media-restore/route'),
  };
});

const ENV_KEYS = [
  'PROMPT_DATA_DIR',
  'CASTCUT_INPUT_STORE_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_API_TOKEN',
  'PROMPT_ADMIN_PASSWORD',
  'PROMPT_SERVER_STORAGE',
  'COMFYUI_API_URL',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const realFetch = globalThis.fetch;
let dir = '';
/** The stand-in ComfyUI's files by `type/subfolder/name`, and what it answers instead (a status). */
let comfy = new Map<string, Buffer>();
let comfyStatus = 0;
let uploads: string[] = [];

function resetStores() {
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-restore-keeps-'));
  process.env.PROMPT_DATA_DIR = dir;
  delete process.env.CASTCUT_INPUT_STORE_DIR;
  delete process.env.PROMPT_AUTH_ENABLED;
  delete process.env.PROMPT_API_TOKEN;
  delete process.env.PROMPT_ADMIN_PASSWORD;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  process.env.PROMPT_SERVER_STORAGE = 'true';
  process.env.COMFYUI_API_URL = 'http://127.0.0.1:8188';
  resetStores();
  comfy = new Map();
  comfyStatus = 0;
  uploads = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (comfyStatus) return new Response('busy', { status: comfyStatus });
    if (url.pathname === '/view') {
      const p = url.searchParams;
      const bytes = comfy.get(`${p.get('type')}/${p.get('subfolder')}/${p.get('filename')}`);
      if (!bytes) return new Response('missing', { status: 404 });
      return new Response(init?.method === 'HEAD' ? null : new Uint8Array(bytes), { status: 200 });
    }
    if (url.pathname === '/upload/image') {
      const form = init?.body as FormData;
      const image = form.get('image') as File;
      const key = `${form.get('type')}/${form.get('subfolder')}/${image.name}`;
      uploads.push(key);
      comfy.set(key, Buffer.from(await image.arrayBuffer()));
      return Response.json({ name: image.name });
    }
    return new Response('no', { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetStores();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

after(() => m.db.closeStudioDb());

type Who = { owner: string; userId: string | null; headers: Record<string, string> };
const MODES = ['sign-in off', 'sign-in on'] as const;

function as(mode: (typeof MODES)[number]): Who {
  if (mode === 'sign-in off') return { owner: '_global', userId: null, headers: {} };
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const user = m.auth.upsertUser({
    id: 'alice',
    username: 'alice',
    password: 'alice-password-long-enough',
    role: 'admin',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
  });
  const token = m.session.createSessionToken({
    userId: user.id,
    username: user.username,
    role: user.role,
  });
  return {
    owner: 'alice',
    userId: 'alice',
    headers: { cookie: `prompt-studio-session=${token}` },
  };
}

/** A square of its own colour as PNG, padded to exactly `size` bytes. */
async function picture(colour: string, size = 900): Promise<Buffer> {
  const png = await sharp({
    create: { width: 64, height: 64, channels: 3, background: colour },
  })
    .png()
    .toBuffer();
  assert.ok(png.length < size);
  return Buffer.concat([png, Buffer.alloc(size - png.length, 32)]);
}

const meta = (filename = 'take.png') =>
  Buffer.from(JSON.stringify({ contentType: 'image/png', filename }));

type Files = Array<[name: string, bytes: Buffer]>;
type Kind = 'backup' | 'bundle' | 'bundle, Cast data last';
const KINDS: Kind[] = ['backup', 'bundle', 'bundle, Cast data last'];

/** An archive as someone could hand it over: these files, in this order. */
function archive(kind: Kind, files: Files, options: { manifestKind?: string } = {}): Buffer {
  const parts: Uint8Array[] = [];
  const add = (name: string, bytes: Uint8Array) =>
    parts.push(tarFileHeader(name, bytes.length), bytes, tarPadding(bytes.length));
  const castData: Files[number] = ['castcut-cast.json', Buffer.from('{"kind":"castcut-cast-bundle"}')];
  if (kind === 'bundle') add(...castData);
  for (const file of files) add(...file);
  // A hand-made bundle needn't say it is one in its manifest: its Cast data does.
  add(
    'castcut-media-backup.json',
    Buffer.from(JSON.stringify({ app: 'castcut', kind: options.manifestKind ?? 'media-backup' }))
  );
  if (kind === 'bundle, Cast data last') add(...castData);
  parts.push(tarEnd());
  return Buffer.concat(parts);
}

type Job = import('./media-backup-server').MediaRestoreJob;

async function restore(who: Who, tar: Buffer): Promise<Job> {
  const url = 'http://castcut.test/api/storage/media-restore';
  const post = (body: unknown) =>
    m.route.POST(
      new Request(url, {
        method: 'POST',
        headers: { ...who.headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    );
  const { id } = (await (await post({ action: 'start' })).json()) as { id: string };
  const put = await m.route.PUT(
    new Request(`${url}?id=${id}&offset=0`, {
      method: 'PUT',
      headers: who.headers,
      body: new Uint8Array(tar),
    })
  );
  assert.equal(put.status, 200, await put.clone().text());
  await post({ action: 'finish', id });
  for (;;) {
    const answer = await m.route.GET(new Request(`${url}?id=${id}`, { headers: who.headers }));
    const job = (await answer.json()) as Job;
    if (job.state !== 'running') return job;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function restored(who: Who, tar: Buffer): Promise<Job> {
  const job = await restore(who, tar);
  assert.equal(job.state, 'done', job.message);
  assert.deepEqual(job.errors, []);
  return job;
}

const at = (who: Who, rel: string) => {
  const [section, ...rest] = rel.split('/');
  return path.join(dir, section!, who.owner, ...rest);
};
function put(who: Who, files: Files) {
  for (const [rel, bytes] of files) {
    fs.mkdirSync(path.dirname(at(who, rel)), { recursive: true });
    fs.writeFileSync(at(who, rel), bytes);
  }
}
const read = (who: Who, rel: string): Buffer | null =>
  fs.existsSync(at(who, rel)) ? fs.readFileSync(at(who, rel)) : null;
const has = (who: Who, rel: string) => fs.existsSync(at(who, rel));
function holds(who: Who, rel: string, bytes: Buffer, why = rel) {
  assert.ok(read(who, rel)?.equals(bytes), `${why}: not the content expected`);
}
/** No half-written file is left behind. */
function noLeftovers() {
  const names = fs.readdirSync(dir, { recursive: true }).map(String);
  assert.deepEqual(names.filter(name => /\.restore-|\.part$/.test(name)), []);
}

const E = 'gallery-media/take-1';
function marked(who: Who, index: number, part: 'original' | 'small', id = 'take-1'): boolean {
  return marks
    .keptFileMarkKeys(who.userId, id, index, part)
    .some(key => m.held.adultFileKeyNeedsOwnCheck(key));
}
const kept = (original: Buffer, thumb: Buffer, id = E, info = meta()): Files => [
  [`${id}/original`, original],
  [`${id}/original.meta.json`, info],
  [`${id}/thumb.webp`, thumb],
];

/** The small copy the app makes of these bytes. */
async function smallOf(original: Buffer): Promise<Buffer> {
  return (await import('../gallery/thumb-encode-server')).encodeThumbWebp(original);
}
/** What the Gallery is given at this address. */
async function served(who: Who, id: string, variant: 'thumb' | 'original'): Promise<number> {
  const { GET } = await import('../../app/api/gallery/media/[id]/route');
  const answer = await GET(
    new Request(`http://castcut.test/api/gallery/media/${id}?variant=${variant}`, {
      headers: who.headers,
    }),
    { params: Promise.resolve({ id }) }
  );
  return answer.status;
}

for (const mode of MODES) {
  describe(`a restore keeps what is here (${mode})`, () => {
    for (const kind of KINDS) {
      const says = (count: number) =>
        kind === 'backup'
          ? count === 1
            ? '1 picture here differs from the backup. Yours was kept.'
            : `${count} pictures here differ from the backup. Yours were kept.`
          : count === 1
            ? '1 picture here differs from the bundle. Yours was kept, so this Cast shows it instead of its own.'
            : `${count} pictures here differ from the bundle. Yours were kept, so this Cast shows them instead of its own.`;

      it(`${kind}: the same size with other content: the one here stays, all its parts, counted`, async () => {
        const who = as(mode);
        const here = kept(await picture('#aa0000', 900), await picture('#aa3333', 700));
        put(who, here);
        const job = await restored(
          who,
          archive(kind, kept(await picture('#0000aa', 900), await picture('#3333aa', 800)))
        );
        for (const [rel, bytes] of here) holds(who, rel, bytes);
        assert.match(job.leftNote ?? '', /^1 pictures? here differs? from the /);
        assert.equal(job.leftNote, says(1));
        assert.equal(job.galleryFiles, 0);
        noLeftovers();
      });

      it(`${kind}: it can't bring in the row of a tool's job (sqlite/tool-jobs.ts)`, async () => {
        const who = as(mode);
        const row = Buffer.from(JSON.stringify({ v: 1, 'adult-job-tool:a': { v: 1 } }));
        const files = kept(await picture('#0000aa'), await picture('#3333aa', 800), E, row);
        await restore(
          who,
          archive(kind, [
            ...files,
            ['adult-job-tool:a', row],
            ['kv/adult-job-tool:a.json', row],
            ['gallery-media/adult-job-tool:a/original', await picture('#00aa00')],
          ])
        );
        const found = m.db
          .getStudioDb()
          .prepare("SELECT key FROM kv WHERE key LIKE 'adult-job-tool%'")
          .all();
        assert.equal(found.length, 0);
      });

      it(`${kind}: another size: the ones here stay, several counted by picture`, async () => {
        const who = as(mode);
        const first = kept(await picture('#aa0000', 900), await picture('#aa3333', 700));
        const plate = kept(
          await picture('#00aa00', 910),
          await picture('#33aa33', 710),
          'gallery-media/cast-plate-c1'
        );
        put(who, [...first, ...plate]);
        const job = await restored(
          who,
          archive(kind, [
            ...kept(await picture('#0000aa', 1000), await picture('#3333aa', 800)),
            ...kept(
              await picture('#aaaa00', 1010),
              await picture('#aaaa33', 810),
              'gallery-media/cast-plate-c1'
            ),
          ])
        );
        for (const [rel, bytes] of [...first, ...plate]) holds(who, rel, bytes);
        assert.match(job.leftNote ?? '', /^2 pictures? here differs? from the /);
        assert.equal(job.leftNote, says(2));
      });

      it(`${kind}: the same original with another small copy is the same picture: nothing counted`, async () => {
        const who = as(mode);
        const original = await picture('#aa0000', 900);
        const small = await picture('#aa3333', 700);
        put(who, kept(original, small, E, meta('here.png')));
        const job = await restored(
          who,
          archive(kind, kept(original, await picture('#3333aa', 800)))
        );
        holds(who, `${E}/original`, original);
        holds(who, `${E}/thumb.webp`, small);
        holds(who, `${E}/original.meta.json`, meta('here.png'));
        assert.doesNotMatch(job.leftNote ?? '', /differ/);
        assert.equal(job.leftNote, undefined);
      });

      it(`${kind}: no small copy here: made from the same original here, never the archive’s`, async () => {
        const who = as(mode);
        const same = await picture('#aa0000', 900);
        const other = await picture('#00aa00', 900);
        put(who, [
          ['gallery-media/same/original', same],
          ['gallery-media/other/original', other],
        ]);
        assert.equal(await served(who, 'same', 'thumb'), 404);
        const job = await restored(
          who,
          archive(kind, [
            // The small copy first: the order in the archive changes nothing.
            ['gallery-media/other/thumb.webp', await picture('#3333aa', 800)],
            ['gallery-media/other/original', await picture('#0000aa', 900)],
            ['gallery-media/same/thumb.webp', await picture('#aa33aa', 810)],
            ['gallery-media/same/original', same],
          ])
        );
        holds(who, 'gallery-media/same/original', same);
        holds(who, 'gallery-media/same/thumb.webp', await smallOf(same));
        assert.equal(await served(who, 'same', 'thumb'), 200);
        assert.equal(has(who, 'gallery-media/other/thumb.webp'), false);
        holds(who, 'gallery-media/other/original', other);
        assert.match(job.leftNote ?? '', /^1 pictures? here differs? from the /);
      });

      it(`${kind}: details missing beside the same original are added; beside another, not`, async () => {
        const who = as(mode);
        const film = Buffer.from('a film, byte for byte the same');
        const other = await picture('#00aa00', 900);
        put(who, [
          ['gallery-media/same/original', film],
          ['gallery-media/other/original', other],
        ]);
        await restored(
          who,
          archive(kind, [
            ['gallery-media/same/original', film],
            ['gallery-media/same/original.meta.json', meta('same.png')],
            ['gallery-media/other/original', await picture('#0000aa', 900)],
            ['gallery-media/other/original.meta.json', meta('other.png')],
          ])
        );
        holds(who, 'gallery-media/same/original.meta.json', meta('same.png'));
        assert.equal(has(who, 'gallery-media/other/original.meta.json'), false);
      });

      it(`${kind}: details with no picture in it are left out, named as details`, async () => {
        const who = as(mode);
        const job = await restored(who, archive(kind, [[`${E}/original.meta.json`, meta()]]));
        assert.equal(has(who, `${E}/original.meta.json`), false);
        assert.match(job.leftNote ?? '', /^The details of 1 picture in it were left out: /);
        assert.doesNotMatch(job.leftNote ?? '', /small cop/);
      });

      it(`${kind}: a restore that failed halfway is finished by the next`, async () => {
        const who = as(mode);
        const original = await picture('#0000aa', 900);
        const tar = archive(kind, kept(original, await picture('#3333aa', 800)));
        const rename = fs.renameSync;
        const failing = mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
          if (String(to).endsWith('original.meta.json')) throw new Error('ENOSPC');
          rename(from, to);
        });
        let first: Job;
        try {
          first = await restore(who, tar);
        } finally {
          failing.mock.restore();
        }
        assert.match(first.errors.join(), /ENOSPC/);
        noLeftovers();
        const second = await restored(who, tar);
        holds(who, `${E}/original`, original);
        holds(who, `${E}/original.meta.json`, meta());
        holds(who, `${E}/thumb.webp`, await smallOf(original));
        assert.doesNotMatch(second.leftNote ?? '', /differ/);
        assert.equal(second.leftNote, undefined);
        assert.equal(await served(who, 'take-1', 'thumb'), 200);
      });

      it(`${kind}: a second picture of an entry is decided on its own`, async () => {
        const who = as(mode);
        const second = await picture('#aa0000', 900);
        put(who, [[`${E}/original-1`, second]]);
        const first = await picture('#00aa00', 900);
        const job = await restored(
          who,
          archive(kind, [
            [`${E}/original`, first],
            [`${E}/original-1`, await picture('#0000aa', 900)],
            [`${E}/thumb-1.webp`, await picture('#3333aa', 800)],
          ])
        );
        holds(who, `${E}/original`, first);
        holds(who, `${E}/original-1`, second);
        assert.equal(has(who, `${E}/thumb-1.webp`), false);
        assert.match(job.leftNote ?? '', /^1 pictures? here differs? from the /);
      });

      for (const state of ['pending', 'withheld'] as const) {
        it(`${kind}: a picture here marked ${state} stays, with its mark`, async () => {
          const who = as(mode);
          const here = kept(await picture('#aa0000', 900), await picture('#aa3333', 700));
          put(who, here);
          m.held.recordAdultHeldFile(
            who.userId,
            'take-1',
            {
              file: { filename: 'take.png', subfolder: '', type: 'output' },
              sha256: m.seal.sha256Hex(here[0]![1]),
            },
            state
          );
          const job = await restored(
            who,
            archive(kind, kept(await picture('#0000aa', 1000), await picture('#3333aa', 800)))
          );
          for (const [rel, bytes] of here) holds(who, rel, bytes);
          m.held.resetAdultHeldRegisterCache();
          m.seal.resetAdultSealCaches();
          const index = m.heldServer.adultHeldIndexFor(who.userId);
          assert.equal(index.held({ sha256: m.seal.sha256Hex(read(who, `${E}/original`)!) }), true);
          assert.match(job.leftNote ?? '', /^1 pictures? here differs? from the /);
        });
      }

      it(`${kind}: nothing here yet: it comes in, its small copy made from its picture`, async () => {
        const who = as(mode);
        const original = await picture('#0000aa', 900);
        const carried = await picture('#aa3333', 800);
        const job = await restored(who, archive(kind, kept(original, carried)));
        holds(who, `${E}/original`, original);
        holds(who, `${E}/original.meta.json`, meta());
        const small = read(who, `${E}/thumb.webp`);
        assert.ok(small && !small.equals(carried), 'the archive’s small copy was written');
        const { data } = await sharp(small).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.ok(data[2]! > 140 && data[0]! < 40, `made from another picture: ${data.subarray(0, 3).join()}`);
        assert.equal(job.galleryFiles, 3);
        assert.doesNotMatch(job.leftNote ?? '', /differ/);
        assert.equal(job.leftNote, undefined);
        // The same archive again: all here, nothing differs.
        const again = await restored(who, archive(kind, kept(original, carried)));
        assert.equal(again.skipped, 3);
        assert.equal(again.galleryFiles, 0);
        assert.doesNotMatch(again.leftNote ?? '', /differ/);
        noLeftovers();
      });

      it(`${kind}: a small copy that can’t be made from its original comes in marked`, async () => {
        const who = as(mode);
        const film = Buffer.from('not a picture sharp can read');
        const small = await picture('#3333aa', 800);
        const job = await restored(who, archive(kind, kept(film, small)));
        holds(who, `${E}/original`, film);
        holds(who, `${E}/thumb.webp`, small);
        assert.equal(job.leftNote, undefined);
        // Its own check then, beside its original.
        for (const part of ['original', 'small'] as const) assert.equal(marked(who, 0, part), true);
        const again = await restored(who, archive(kind, kept(film, small)));
        assert.equal(again.skipped, 3);
      });

      it(`${kind}: names the app doesn’t use stay out, counted`, async () => {
        const who = as(mode);
        const bytes = await picture('#0000aa', 900);
        const names = ['extra.png', 'original-0', 'thumb-0.webp', 'original-64', 'Original', 'sub/original'];
        const job = await restored(
          who,
          archive(kind, names.map((name): Files[number] => [`${E}/${name}`, bytes]))
        );
        assert.equal(fs.existsSync(at(who, E)), false);
        assert.equal(
          job.leftNote,
          '6 files were left out: their names aren’t one Castcut gives a kept file.'
        );
      });

      it(`${kind}: details come in with type and file name only`, async () => {
        const who = as(mode);
        const more = Buffer.from(
          JSON.stringify({ contentType: 'image/png', filename: 'take.png', more: 'x'.repeat(99) })
        );
        await restored(who, archive(kind, kept(await picture('#0000aa'), await picture('#3333aa'), E, more)));
        holds(who, `${E}/original.meta.json`, meta());
        const bad = Buffer.from('not details');
        const job = await restored(who, archive(kind, kept(await picture('#0000aa'), await picture('#3333aa'), 'gallery-media/take-2', bad)));
        assert.equal(has(who, 'gallery-media/take-2/original'), true);
        assert.equal(has(who, 'gallery-media/take-2/original.meta.json'), false);
        assert.match(job.leftNote ?? '', /^The details of 1 picture in it were left out: /);
      });

      it(`${kind}: marked before it is written; no mark, no file, and that is said`, async () => {
        const who = as(mode);
        const original = await picture('#0000aa', 900);
        const tar = archive(kind, kept(original, await picture('#3333aa', 800)));
        const { getStudioDb } = m.db;
        getStudioDb().exec(
          "CREATE TRIGGER no_marks BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-own-check:%' BEGIN SELECT RAISE(ABORT, 'full'); END"
        );
        const job = await restore(who, tar);
        assert.equal(has(who, `${E}/original`), false);
        assert.equal(job.errors.length, 1);
        assert.match(job.leftNote ?? '', /^1 picture could not be written, so it was not restored\./);
        noLeftovers();
        getStudioDb().exec('DROP TRIGGER no_marks');
        const rename = fs.renameSync;
        const seen: boolean[] = [];
        const watching = mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
          if (String(to).endsWith('/original')) seen.push(marked(who, 0, 'original'));
          rename(from, to);
        });
        try {
          await restored(who, tar);
        } finally {
          watching.mock.restore();
        }
        holds(who, `${E}/original`, original);
        assert.deepEqual(seen, [true]);
        // What was here already isn't marked by a restore that leaves it as it is.
        put(who, [[`gallery-media/mine/original`, original]]);
        await restored(who, archive(kind, [['gallery-media/mine/original', original]]));
        assert.equal(marked(who, 0, 'original', 'mine'), false);
      });

      it(`${kind}: a small copy with no original comes in as it is`, async () => {
        const who = as(mode);
        const small = await picture('#3333aa', 800);
        const job = await restored(who, archive(kind, [[`${E}/thumb.webp`, small]]));
        holds(who, `${E}/thumb.webp`, small);
        assert.equal(job.galleryFiles, 1);
      });

      for (const way of ['in one archive', 'in two archives'] as const) {
        it(`${kind}: a small copy first, its original later (${way}): the small copy is made from it`, async () => {
          const who = as(mode);
          const small = await picture('#aa3333', 800);
          const original = await picture('#0000aa', 900);
          const first: Files = [[`${E}/thumb.webp`, small]];
          const later: Files = [
            [`${E}/thumb.webp`, small],
            [`${E}/original`, original],
          ];
          if (way === 'in two archives') await restored(who, archive(kind, first));
          const job = await restored(
            who,
            archive(kind, way === 'in one archive' ? [...first, ...later] : later)
          );
          holds(who, `${E}/original`, original);
          holds(who, `${E}/thumb.webp`, await smallOf(original));
          assert.doesNotMatch(job.leftNote ?? '', /differ/);
          noLeftovers();
        });
      }

      it(`${kind}: only a small copy here: a film that has the same comes back, another picture’s original stays out, said as that`, async () => {
        const who = as(mode);
        const small = await picture('#aa3333', 700);
        const film = await picture('#33aa33', 710);
        const clip = Buffer.from('not a picture sharp can read');
        put(who, [
          [`${E}/thumb.webp`, small],
          ['gallery-media/film/thumb.webp', film],
          ['gallery-media/other/thumb.webp', small],
        ]);
        const job = await restored(
          who,
          archive(kind, [
            ...kept(await picture('#0000aa', 900), await picture('#3333aa', 800)),
            // None can be made from a film: the one here is the archive's, so it is the same film.
            ...kept(clip, film, 'gallery-media/film'),
            ...kept(clip, film, 'gallery-media/other'),
          ])
        );
        holds(who, `${E}/thumb.webp`, small);
        assert.equal(has(who, `${E}/original`), false);
        holds(who, 'gallery-media/film/original', clip);
        holds(who, 'gallery-media/film/thumb.webp', film);
        for (const part of ['original', 'small'] as const) {
          assert.equal(marked(who, 0, part, 'film'), true, part);
          assert.equal(marked(who, 0, part, 'other'), false, part);
        }
        assert.equal(has(who, 'gallery-media/other/original'), false);
        holds(who, 'gallery-media/other/thumb.webp', small);
        assert.doesNotMatch(job.leftNote ?? '', /differ/);
        assert.match(
          job.leftNote ?? '',
          /^Of 2 pictures only a small copy is here, .*Their originals were not restored\.$/
        );
      });

      it(`${kind}: identical content is skipped, not counted as different`, async () => {
        const who = as(mode);
        const here = kept(await picture('#aa0000', 900), await picture('#aa3333', 700));
        put(who, here);
        const job = await restored(who, archive(kind, here));
        assert.equal(job.skipped, 3);
        assert.equal(job.galleryFiles, 0);
        assert.doesNotMatch(job.leftNote ?? '', /differ/);
        assert.equal(job.leftNote, undefined);
      });

      it(`${kind}: an empty file here counts as missing; a lost original comes back`, async () => {
        const who = as(mode);
        const original = await picture('#0000aa', 900);
        const lost = await picture('#00aa00', 920);
        // As the app made it from the original that is gone.
        const small = await smallOf(lost);
        put(who, [
          ['gallery-media/empty/original', Buffer.alloc(0)],
          ['gallery-media/lost/thumb.webp', small],
        ]);
        const job = await restored(
          who,
          archive(kind, [
            ['gallery-media/empty/original', original],
            ['gallery-media/lost/original', lost],
            ['gallery-media/lost/thumb.webp', small],
          ])
        );
        holds(who, 'gallery-media/empty/original', original);
        holds(who, 'gallery-media/lost/original', lost);
        holds(who, 'gallery-media/lost/thumb.webp', small);
        assert.doesNotMatch(job.leftNote ?? '', /differ/);
      });

      it(`${kind}: the same path twice: the second never replaces the first`, async () => {
        const who = as(mode);
        const first = await picture('#aa0000', 900);
        const job = await restored(
          who,
          archive(kind, [
            [`${E}/original`, first],
            [`${E}/original`, await picture('#0000aa', 1000)],
          ])
        );
        holds(who, `${E}/original`, first);
        assert.match(job.leftNote ?? '', /^1 pictures? here differs? from the /);
      });

      it(`${kind}: a ComfyUI picture of that name with other content stays, counted`, async () => {
        const who = as(mode);
        const here = await picture('#aa0000', 900);
        const same = await picture('#00aa00', 900);
        const own = await picture('#aa00aa', 900);
        // Known as this account's: with sign-in on, one nobody is on record for is left alone.
        for (const filename of ['plate.png', 'same.png', 'gone.png'])
          await noteComfyUpload({ filename, subfolder: '', type: 'input' }, who.userId ?? '');
        comfy.set('input//plate.png', here);
        comfy.set('input//same.png', same);
        const appOnly = { filename: 'gone.png', subfolder: '', type: 'input' };
        m.store.keepComfyInputCopy(appOnly, own);
        const fresh = await picture('#0000aa', 930);
        const job = await restored(
          who,
          archive(kind, [
            ['comfy/input/plate.png', await picture('#0000aa', 900)],
            ['comfy/input/same.png', same],
            ['comfy/input/gone.png', await picture('#00aaaa', 1000)],
            ['comfy/input/fresh.png', fresh],
          ])
        );
        assert.ok(comfy.get('input//plate.png')!.equals(here));
        assert.ok(comfy.get('input//fresh.png')!.equals(fresh));
        assert.deepEqual(uploads, ['input//fresh.png']);
        const copy = (filename: string) =>
          m.store.readComfyInputCopy({ filename, subfolder: '', type: 'input' });
        // The app's own copy: never other content than what is here.
        assert.equal(copy('plate.png'), null);
        assert.ok(Buffer.from(copy('gone.png')!).equals(own));
        assert.ok(Buffer.from(copy('same.png')!).equals(same));
        assert.match(job.leftNote ?? '', /^2 pictures? here differs? from the /);
        assert.equal(job.skipped, 1);
        assert.equal(job.comfyUploaded, 1);
      });

      it(`${kind}: an empty file in ComfyUI counts as missing`, async () => {
        const who = as(mode);
        const fresh = await picture('#0000aa', 900);
        const own = { filename: 'plate.png', subfolder: '', type: 'input' };
        await noteComfyUpload(own, who.userId ?? '');
        comfy.set('input//plate.png', Buffer.alloc(0));
        const job = await restored(who, archive(kind, [['comfy/input/plate.png', fresh]]));
        assert.ok(comfy.get('input//plate.png')!.equals(fresh));
        const ref = { filename: 'plate.png', subfolder: '', type: 'input' };
        assert.ok(Buffer.from(m.store.readComfyInputCopy(ref)!).equals(fresh));
        assert.equal(job.comfyUploaded, 1);
        assert.doesNotMatch(job.leftNote ?? '', /differ/);
      });

      it(`${kind}: ComfyUI can’t say whether it has the file: nothing is sent over it`, async () => {
        const who = as(mode);
        comfyStatus = 503;
        const job = await restore(
          who,
          archive(kind, [['comfy/input/plate.png', await picture('#0000aa', 900)]])
        );
        assert.equal(job.state, 'done', job.message);
        assert.equal(job.notChecked, 1);
        assert.deepEqual(uploads, []);
      });
    }

    for (const kind of KINDS.slice(1)) {
      it(`${kind}: a face lock in it is never taken, here or not, and that is said`, async () => {
        const who = as(mode);
        const files: Files = [
          ['identity/lock', await picture('#0000aa', 900)],
          ['identity/lock.meta.json', meta('bundle.png')],
        ];
        const job = await restored(who, archive(kind, files));
        assert.equal(has(who, 'identity/lock'), false);
        assert.equal(has(who, 'identity/lock.meta.json'), false);
        assert.equal(job.identityFiles, 0);
        assert.equal(
          job.leftNote,
          'The face lock in it was left out: importing a Cast never changes yours.'
        );
        const here = await picture('#aa0000', 900);
        put(who, [['identity/lock', here]]);
        await restored(who, archive(kind, files));
        holds(who, 'identity/lock', here);
        assert.equal(has(who, 'identity/lock.meta.json'), false);
      });
    }

    it('an archive whose manifest says bundle is one, with no Cast data', async () => {
      const who = as(mode);
      const tar = archive('backup', [['identity/lock', await picture('#0000aa', 900)]], {
        manifestKind: 'cast-bundle',
      });
      await restored(who, tar);
      assert.equal(has(who, 'identity/lock'), false);
    });

    it('backup: a face lock comes in where there is none, and never over one', async () => {
      const who = as(mode);
      const lock = await picture('#0000aa', 900);
      const files: Files = [
        ['identity/lock', lock],
        ['identity/lock.meta.json', meta('backup.png')],
      ];
      const first = await restored(who, archive('backup', files));
      holds(who, 'identity/lock', lock);
      holds(who, 'identity/lock.meta.json', meta('backup.png'));
      assert.equal(first.identityFiles, 2);
      const here: Files = [
        ['identity/lock', await picture('#aa0000', 1000)],
        ['identity/lock.meta.json', meta('here.png')],
      ];
      put(who, here);
      const second = await restored(who, archive('backup', files));
      for (const [rel, bytes] of here) holds(who, rel, bytes);
      assert.equal(second.identityFiles, 0);
      assert.match(second.leftNote ?? '', /^1 pictures? here differs? from the /);
      assert.equal(second.leftNote, '1 picture here differs from the backup. Yours was kept.');
    });

    it('backup: the same face lock without its details gets them', async () => {
      const who = as(mode);
      const lock = await picture('#aa0000', 900);
      put(who, [['identity/lock', lock]]);
      const job = await restored(
        who,
        archive('backup', [
          ['identity/lock', lock],
          ['identity/lock.meta.json', meta('lock.png')],
        ])
      );
      holds(who, 'identity/lock.meta.json', meta('lock.png'));
      assert.equal(job.identityFiles, 1);
      assert.equal(job.leftNote, undefined);
    });

    it('an archive cut short changes nothing here', async () => {
      const who = as(mode);
      const tar = archive('backup', [
        [`${E}/original`, await picture('#0000aa', 900)],
        ['gallery-media/take-2/original', await picture('#00aa00', 5000)],
      ]);
      const job = await restore(who, tar.subarray(0, 4096));
      assert.equal(job.state, 'failed');
      assert.equal(has(who, `${E}/original`), false);
    });

    it('an archive cut short after its manifest changes nothing here either', async () => {
      const who = as(mode);
      const tar = archive('backup', [
        ['castcut-media-backup.json', Buffer.from('{"kind":"media-backup"}')],
        [`${E}/original`, await picture('#0000aa', 900)],
        ['gallery-media/take-2/original', await picture('#00aa00', 5000)],
      ]);
      const job = await restore(who, tar.subarray(0, 4096));
      assert.equal(job.state, 'failed');
      assert.equal(has(who, `${E}/original`), false);
    });

    it('a backup carries the names the app writes, and details with type and name only', async () => {
      const who = as(mode);
      const plate = 'gallery-media/cast-plate-c1';
      const good = await picture('#00aa00', 910);
      put(who, [
        [`${plate}/original`, good],
        [
          `${plate}/original.meta.json`,
          Buffer.from(JSON.stringify({ contentType: 'image/png', filename: 'p.png', more: 'SECRET' })),
        ],
        [`${plate}/extra.png`, await picture('#0000aa', 900)],
        [`${plate}/original-0`, await picture('#0000aa', 900)],
        [`${plate}/sub/original`, await picture('#0000aa', 900)],
        ['identity/stray.png', await picture('#0000aa', 900)],
      ]);
      const { keptFileRef } = await import('../adult/kept-media-address');
      const { adultFileKey } = await import('../gallery/adult-check');
      const { gateKeyOf, writeGateVerdict } = await import('../adult/server-verdict-server');
      const key = adultFileKey(keptFileRef(who.userId ?? '', 'cast-plate-c1', 0, 'p.png'))!;
      const sha = m.seal.sha256Hex(good);
      m.owners.writeComfyFileCheck(key, sha, 'clear', 'passed');
      writeGateVerdict(gateKeyOf(key), sha, 'clear', ['age', 'bare'], 'passed');
      for (const [only, left] of [
        [undefined, 4],
        [['cast-plate-c1'], 3],
      ] as const) {
        const parts: Uint8Array[] = [];
        let counts: unknown = null;
        for await (const part of m.backup.mediaBackupTar({
          owner: who.owner,
          comfyUrl: 'http://127.0.0.1:8188',
          comfyFiles: [],
          reader: { kind: 'local' } as const,
          report: made => (counts = made.counts),
          ...(only ? { galleryEntryIds: [...only] } : {}),
        }))
          parts.push(part);
        const tar = Buffer.concat(parts).toString('latin1');
        assert.equal(tar.includes(`${plate}/original.meta.json`), true);
        assert.equal(tar.includes('SECRET'), false);
        for (const name of ['extra.png', 'original-0', 'sub/original', 'stray.png'])
          assert.equal(tar.includes(name), false, name);
        assert.equal((counts as { unknownFilesLeftOut?: number }).unknownFilesLeftOut, left);
        assert.match(
          m.backup.mediaBackupResultMessage(
            { counts: counts as never, comfyUnread: 0, keptUnread: 0, keptDamaged: 0 },
            null
          ),
          new RegExp(`${left} files were left out: their names aren’t one Castcut gives a kept file\\.`)
        );
      }
    });
  });
}
