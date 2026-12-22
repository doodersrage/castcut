/**
 * The server's list of what may not leave (sqlite/adult-held.ts) when it can't be read
 * (2026-12-08): a row that won't decode, or a query that throws. Row missing = nothing held. Any
 * other failure holds everything: every route that sends media out refuses, saying "the adult
 * check record could not be read"; the file readers serve a file to its owner only; a writer
 * writes nothing (a failed read followed by a write replaced the owner's whole list). One test
 * per route, each with the register read forced to fail.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { galleryEntriesForSync, type GalleryAdultCheckState } from './adult-check';
import { closeStudioDb, getStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import { serverConfirmed } from '../adult/server-release-test-helper';
import {
  AdultRegisterUnreadable,
  adultHeldIndexAllOwners,
  adultHeldIndexForUser,
  adultRegisterUnreadableCount,
  readAdultHeldRegister,
  recordAdultHeldClip,
  recordAdultHeldDerived,
  recordAdultHeldPush,
  resetAdultHeldRegisterCache,
} from '../sqlite/adult-held';
import { adultBackupGallery, adultHeldIndexFor } from './adult-held-server';
import {
  adultFileChecksActive,
  adultFileVerdict,
  recordAdultSeals,
  resetAdultSealCaches,
} from './adult-seal-server';
import { heldPictureAmong } from '../adult/held-picture-llm-server';

// Nothing here may reach a real service: ComfyUI and every cloud engine are an unused port, and
// fetch refuses (a route that wrongly let a picture through fails fast, never uploads it).
process.env.COMFYUI_API_URL = 'http://127.0.0.1:1';
const realFetch = globalThis.fetch;
const fetched: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  fetched.push(String(input instanceof Request ? input.url : input));
  throw new Error('no network in this test');
}) as typeof fetch;

let serverClipLanded: typeof import('../day/run-clip-adult-server').serverClipLanded;
let serverStillHeld: typeof import('../day/run-clip-adult-server').serverStillHeld;
let serverStillHold: typeof import('../day/run-clip-adult-server').serverStillHold;
let setNudityClassifierForTests: typeof import('../adult/nudity-classifier-server').setNudityClassifierForTests;
before(async () => {
  ({ serverClipLanded, serverStillHeld, serverStillHold } = await import('../day/run-clip-adult-server'));
  ({ setNudityClassifierForTests } = await import('../adult/nudity-classifier-server'));
});

function entry(
  id: string,
  state?: GalleryAdultCheckState,
  extra?: Partial<ComfyGalleryEntry>
): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    prompt: `A walk ${id}`,
    comfyUrl: 'http://127.0.0.1:1',
    status: 'completed',
    queuedAt: 1000,
    completedAt: 2000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

const view = (id: string, ext = 'png') =>
  `/api/comfyui/view?filename=${id}.${ext}&subfolder=&type=output`;
const okFile = { filename: 'ok.png', subfolder: '', type: 'output' as const };

const HELD_KEY = 'adult-held-register';
const LINKS_KEY = 'adult-derived-links';
const CORRUPT = '{"v":1,"entries":{"wait":{"s":"pend';

function putRow(scope: string, key: string, json: string) {
  getStudioDb()
    .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
    .run(scope, key, json, 1234);
  resetAdultHeldRegisterCache();
  resetAdultSealCaches();
}

function row(scope: string, key = HELD_KEY): { json: string; updated_at: number } | undefined {
  return getStudioDb()
    .prepare('SELECT json, updated_at FROM kv WHERE scope = ? AND key = ?')
    .get(scope, key) as { json: string; updated_at: number } | undefined;
}

/** The query itself throws (the kv table is gone) until `restore` is called. */
function breakQueries(): () => void {
  getStudioDb().exec('ALTER TABLE kv RENAME TO kv_hidden');
  resetAdultHeldRegisterCache();
  resetAdultSealCaches();
  return () => {
    getStudioDb().exec('ALTER TABLE kv_hidden RENAME TO kv');
    resetAdultHeldRegisterCache();
    resetAdultSealCaches();
  };
}

const UNREADABLE = /the adult check record could not be read/;

const previousDataDir = process.env.PROMPT_DATA_DIR;
let tempDir = '';
let errors: string[] = [];
const realConsoleError = console.error;

beforeEach(() => {
  closeStudioDb();
  resetAdultHeldRegisterCache();
  resetAdultSealCaches();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-unreadable-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  // A clean take, pushed while the list reads: nothing is held. Then the list breaks.
  upsertGalleryEntries('', galleryEntriesForSync([entry('ok', 'passed')]));
  // P3: its pass was confirmed by the server's own check.
  serverConfirmed('', 'ok');
  putRow('global', HELD_KEY, CORRUPT);
  errors = [];
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(' '));
});

afterEach(() => {
  console.error = realConsoleError;
  closeStudioDb();
  resetAdultHeldRegisterCache();
  resetAdultSealCaches();
  if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previousDataDir;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

process.on('exit', () => {
  globalThis.fetch = realFetch;
});

const post = (url: string, body: unknown) =>
  new Request(`http://castcut.test${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const film = (url: string, title = 'Walk') => ({ url, title, kind: 'still' as const });

async function refusedUnreadable(response: Response, status = 503) {
  assert.equal(response.status, status);
  const body = (await response.json()) as { error: string; adultRegisterUnreadable?: boolean };
  assert.match(body.error, UNREADABLE);
  return body;
}

describe('reading the list', () => {
  it('row missing: nothing held (no error)', () => {
    getStudioDb().prepare('DELETE FROM kv WHERE key = ?').run(HELD_KEY);
    resetAdultHeldRegisterCache();
    assert.deepEqual(readAdultHeldRegister(null), { v: 1, entries: {} });
    assert.equal(adultHeldIndexFor(null).unreadable, undefined);
    assert.equal(adultHeldIndexFor(null).held({ entryId: 'ok' }), false);
    assert.equal(adultRegisterUnreadableCount(), 0);
  });

  it('a row that will not decode throws AdultRegisterUnreadable — not read as empty, never cached', () => {
    assert.throws(
      () => readAdultHeldRegister(null),
      (error: unknown) =>
        error instanceof AdultRegisterUnreadable && error.reason === 'undecodable'
    );
    // Not a register (decodes, but no entries object): unreadable too.
    for (const json of ['null', '[1,2]', '"text"', '{"v":1}', '{"v":1,"entries":[]}']) {
      putRow('global', HELD_KEY, json);
      assert.throws(() => readAdultHeldRegister(null), AdultRegisterUnreadable, json);
    }
    // Mended: read at once (the failure was not kept).
    getStudioDb()
      .prepare('UPDATE kv SET json = ? WHERE scope = ? AND key = ?')
      .run('{"v":1,"entries":{}}', 'global', HELD_KEY);
    assert.deepEqual(readAdultHeldRegister(null), { v: 1, entries: {} });
  });

  it('a query that throws is AdultRegisterUnreadable (query-failed)', () => {
    const restore = breakQueries();
    try {
      assert.throws(
        () => readAdultHeldRegister(null),
        (error: unknown) =>
          error instanceof AdultRegisterUnreadable && error.reason === 'query-failed'
      );
      assert.throws(() => adultHeldIndexAllOwners(), AdultRegisterUnreadable);
    } finally {
      restore();
    }
  });

  it('adultHeldIndexFor holds everything (pending), says why, logs a count and the reason', () => {
    const index = adultHeldIndexFor(null);
    assert.equal(index.unreadable, true);
    assert.ok(index.size > 0);
    assert.equal(index.held({ entryId: 'ok' }), true);
    assert.equal(index.held({ url: view('anything') }), true);
    assert.equal(index.state({ entryId: 'ok' }), 'pending');
    assert.equal(index.heldBy({ entryId: 'ok' })?.state, 'pending');
    adultHeldIndexFor('user-1');
    assert.equal(adultRegisterUnreadableCount(), 2);
    assert.ok(errors.some(line => UNREADABLE.test(line) && /1 failed reads so far/.test(line)), errors.join('\n'));
    assert.ok(errors.some(line => /could not be decoded/.test(line)));
    // Shown to the pages (and the admin): one server notice.
    const notices = getStudioDb()
      .prepare("SELECT key, json FROM server_notices WHERE key LIKE 'adult-register-unreadable:%'")
      .all() as Array<{ key: string; json: string }>;
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.json, /could not be read/);
  });

  it("a signed-in user: the shared list unreadable holds theirs too; another owner's does not", () => {
    putRow('global', HELD_KEY, '{"v":1,"entries":{}}');
    putRow('user:u2', HELD_KEY, CORRUPT);
    assert.equal(adultHeldIndexFor('u1').unreadable, undefined);
    assert.equal(adultHeldIndexFor('u2').unreadable, true);
    putRow('global', HELD_KEY, CORRUPT);
    assert.equal(adultHeldIndexFor('u1').unreadable, true);
  });

  it("every owner's list (the file readers): an undecodable row holds all for that owner", () => {
    putRow('global', HELD_KEY, '{"v":1,"entries":{}}');
    putRow('user:u2', HELD_KEY, CORRUPT);
    const index = adultHeldIndexAllOwners();
    assert.ok(index.size > 0);
    assert.deepEqual(
      index.marks!({ url: view('ok') }).map(mark => [mark.state, mark.owner]),
      [['pending', 'user:u2']]
    );
    // Not kept: mended, it reads again.
    putRow('user:u2', HELD_KEY, '{"v":1,"entries":{}}');
    assert.equal(adultHeldIndexAllOwners().size, 0);
  });
});

describe('writers never write after a failed read', () => {
  it('a gallery push: the corrupt row stays byte-identical, and the push says why', () => {
    const before = row('global');
    assert.throws(
      () => upsertGalleryEntries('', galleryEntriesForSync([entry('wait', 'pending')])),
      UNREADABLE
    );
    assert.deepEqual(row('global'), before);
    assert.throws(() => recordAdultHeldPush(null, [entry('gone', 'withheld')]), AdultRegisterUnreadable);
    assert.deepEqual(row('global'), before);
  });

  it('a master cut or a run clip: nothing written either', () => {
    const before = row('global');
    const cut = { filename: 'cut.png', subfolder: '', type: 'output' };
    assert.throws(() => recordAdultHeldDerived(null, { url: view('ok') }, [cut]), AdultRegisterUnreadable);
    assert.throws(
      () => recordAdultHeldClip(null, { file: cut, promptId: 'p', sha256: null }, 'pending'),
      AdultRegisterUnreadable
    );
    assert.deepEqual(row('global'), before);
    assert.equal(row('global', LINKS_KEY), undefined);
  });

  it('links that will not decode: a film push writes neither the links nor the list', () => {
    putRow('global', HELD_KEY, '{"v":1,"entries":{}}');
    putRow('global', LINKS_KEY, '{"v":1,"links":{"film:x"');
    const held = row('global');
    const links = row('global', LINKS_KEY);
    const kept = entry('film-1', undefined, {
      derivedKind: 'film',
      cutRecipe: { version: 1, shots: [film(view('ok'))] },
    });
    assert.throws(() => recordAdultHeldPush(null, [kept]), AdultRegisterUnreadable);
    assert.deepEqual(row('global'), held);
    assert.deepEqual(row('global', LINKS_KEY), links);
  });
});

describe('every route that sends media out refuses, saying why', () => {
  it('POST /api/film/assemble', async () => {
    const { POST } = await import('../../app/api/film/assemble/route');
    await refusedUnreadable(await POST(post('/api/film/assemble', { shots: [film(view('ok'))] })));
  });

  it('POST /api/cut/renders', async () => {
    const { POST } = await import('../../app/api/cut/renders/route');
    await refusedUnreadable(
      await POST(post('/api/cut/renders', { request: { shots: [film(view('ok'))] } }))
    );
  });

  it('a queued render as it starts (assemble-jobs)', async () => {
    const { startFilmAssembleJob } = await import('../video/assemble-jobs');
    await assert.rejects(startFilmAssembleJob({ shots: [film(view('ok'))] } as never), UNREADABLE);
  });

  it('POST /api/film/export (editor package)', async () => {
    const { POST } = await import('../../app/api/film/export/route');
    await refusedUnreadable(
      await POST(
        post('/api/film/export', { recipe: { version: 1, shots: [film(view('ok'))] }, name: 'F' })
      )
    );
  });

  it('POST /api/cut/export-project (FCPXML / EDL)', async () => {
    const { POST } = await import('../../app/api/cut/export-project/route');
    await refusedUnreadable(
      await POST(post('/api/cut/export-project', { shots: [film(view('ok'))] }))
    );
  });

  it('review links: not made; an existing link stops playing (503, not "withheld")', async () => {
    const { POST } = await import('../../app/api/film/review/route');
    await refusedUnreadable(await POST(post('/api/film/review', { entryId: 'ok' })));
    const { createFilmReview } = await import('../film/review-store');
    const review = createFilmReview({ entryId: 'ok', ownerId: null, title: 'F' });
    const context = { params: Promise.resolve({ token: review.token }) };
    const page = await import('../../app/api/review/[token]/route');
    await refusedUnreadable(await page.GET(new Request('http://castcut.test/x'), context));
    const video = await import('../../app/api/review/[token]/video/route');
    await refusedUnreadable(await video.GET(new Request('http://castcut.test/x'), context));
  });

  it('POST /api/gallery/archive (ZIP): refused, no job, nothing purged', async () => {
    const { POST } = await import('../../app/api/gallery/archive/route');
    const response = await POST(
      post('/api/gallery/archive', {
        entries: [{ id: 'ok', promptId: 'p-ok', status: 'completed', comfyUrl: '', images: [okFile] }],
      })
    );
    await refusedUnreadable(response);
    const { findResumableGalleryArchiveJob } = await import('./archive-job');
    assert.equal(findResumableGalleryArchiveJob('_global'), null);
  });

  it('POST and GET /api/storage/media-backup (Pictures backup, Cast bundle)', async () => {
    const route = await import('../../app/api/storage/media-backup/route');
    await refusedUnreadable(
      await route.POST(post('/api/storage/media-backup', { comfyFiles: [okFile], galleryEntryIds: ['ok'] }))
    );
    const { createMediaBackupTicket } = await import('../storage/media-backup-server');
    const ticket = createMediaBackupTicket({ owner: '_global', comfyFiles: [okFile] });
    await refusedUnreadable(
      await route.GET(new Request(`http://castcut.test/api/storage/media-backup?ticket=${ticket}`))
    );
  });

  it('the Pictures backup archive itself: no kept copy or file, and its manifest says why', async () => {
    const { mediaBackupTar } = await import('../storage/media-backup-server');
    const dir = path.join(tempDir, 'gallery-media', '_global', 'ok');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'original.png'), 'ok');
    const chunks: Uint8Array[] = [];
    for await (const chunk of mediaBackupTar({
      owner: '_global',
      reader: { kind: 'local' },
      comfyUrl: 'http://127.0.0.1:1',
      comfyFiles: [okFile],
      fetchImpl: async () => new Response('never', { status: 200 }),
    })) {
      chunks.push(chunk);
    }
    const tar = Buffer.concat(chunks).toString('latin1');
    assert.doesNotMatch(tar, /gallery-media\/ok|comfy\/output\/ok/);
    assert.match(tar, /"adultRegisterUnreadable": true/);
  });

  it('backup JSON (/api/storage/export, the scheduled export): no Gallery entry leaves', () => {
    assert.deepEqual(adultBackupGallery([entry('ok', 'passed')], adultHeldIndexFor(null)), []);
  });

  it('the four cloud uploads (Fal, Replicate, Luma, Runway): refused, with or without a source', async () => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    for (const route of [
      () => import('../../app/api/fal/upload/route'),
      () => import('../../app/api/replicate/upload/route'),
      () => import('../../app/api/luma/upload/route'),
      () => import('../../app/api/runway/upload/route'),
    ]) {
      const { POST } = await route();
      await refusedUnreadable(await POST(post('/x', { image: png, sourceUrl: view('ok') })));
      await refusedUnreadable(await POST(post('/x', { image: png })));
    }
  });

  it('the image engines’ uploads (Grok, Gemini, OpenAI — llm/image-routes.ts): refused', async () => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const { llmImageUploadHandlers } = await import('../llm/image-routes');
    for (const engine of ['grok', 'gemini', 'openai'] as const) {
      const { POST } = llmImageUploadHandlers(engine);
      await refusedUnreadable(await POST(post('/x', { image: png, sourceUrl: view('ok') })));
    }
  });

  it('cloud extend (Grok, Runway): the parent clip is never read for the engine', async () => {
    const { readParentClip } = await import('../cloud/parent-clip-server');
    await assert.rejects(readParentClip(view('ok', 'mp4'), 'http://castcut.test', null), UNREADABLE);
  });

  it('a picture for an LLM: held (asked on the server’s own LLM, never a page-picked provider)', () => {
    assert.equal(heldPictureAmong([view('ok')], null), true);
    const restore = breakQueries();
    try {
      assert.equal(heldPictureAmong([view('ok')], null), true);
    } finally {
      restore();
    }
  });

  it('nothing was fetched from any service', () => {
    assert.deepEqual(
      fetched.filter(url => !url.startsWith('http://127.0.0.1:1')),
      []
    );
  });
});

describe('the file readers: its owner goes on using it, nobody else gets it', () => {
  it('another owner’s list unreadable: their pending hold refuses the file to everyone else', async () => {
    putRow('global', HELD_KEY, '{"v":1,"entries":{}}');
    putRow('user:u2', HELD_KEY, CORRUPT);
    assert.equal(adultFileChecksActive(), true);
    assert.equal(adultFileVerdict('u1', { file: okFile, sha256: null }).verdict, 'refuse');
    assert.equal(adultFileVerdict(null, { entryId: 'ok', sha256: null }).verdict, 'refuse');
    assert.equal(adultFileVerdict('u2', { file: okFile, sha256: null }).verdict, 'serve');
    // GET /api/gallery/media/[id] (sign-in off, the shared owner asking): refused.
    const dir = path.join(tempDir, 'gallery-media', '_global', 'ok');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'thumb.webp'), 'thumb');
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    const response = await GET(new Request('http://castcut.test/api/gallery/media/ok'), {
      params: Promise.resolve({ id: 'ok' }),
    });
    assert.equal(response.status, 404);
  });

  it('its own (shared) list unreadable: the owner still sees their kept copy in the app', async () => {
    const dir = path.join(tempDir, 'gallery-media', '_global', 'ok');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'thumb.webp'), 'thumb');
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    const response = await GET(new Request('http://castcut.test/api/gallery/media/ok'), {
      params: Promise.resolve({ id: 'ok' }),
    });
    assert.equal(response.status, 200);
  });

  it('the query throws: the readers judge every file (checks active), served to its owner only', () => {
    const restore = breakQueries();
    try {
      assert.equal(adultFileChecksActive(), true);
      // Whose the bytes are isn't known (a ComfyUI file with sign-in on): nobody's.
      assert.equal(adultFileVerdict('u1', { file: okFile, sha256: 'a'.repeat(64) }).verdict, 'refuse');
      // A kept copy read from the requester's own folder: theirs.
      assert.equal(adultFileVerdict('u1', { entryId: 'ok', sha256: null, ownedBy: 'u1' }).verdict, 'serve');
      // Sign-in off: the one local user owns every file.
      assert.equal(adultFileVerdict(null, { file: okFile, sha256: null, ownedBy: null }).verdict, 'serve');
      assert.equal(adultFileVerdict(null, { file: okFile, sha256: null, ownedBy: null }).marked, true);
    } finally {
      restore();
    }
  });
});

describe('a server run', () => {
  it('the pre-queue check on a still: held (pending), and said as unreadable', () => {
    assert.equal(serverStillHeld(null, { url: view('ok') }), 'pending');
    assert.deepEqual(serverStillHold(null, { promptId: 'p-ok' }), { state: 'pending', unreadable: true });
  });

  it('a clip that lands: never clear when its hold could not be recorded; nothing written', async () => {
    const before = row('global');
    setNudityClassifierForTests({
      scorer: async () => async () => 0.01,
      openSource: async () => ({
        kind: 'clip',
        durationSec: 1,
        samples: [{ at: 0, rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }) }],
      }),
    });
    try {
      const verdict = await serverClipLanded(
        null,
        {
          still: { promptId: 'p-ok', url: view('ok') },
          clip: { file: { filename: 'c.mp4', subfolder: '', type: 'output' }, promptId: 'c', url: view('c', 'mp4') },
        },
        { load: async () => new TextEncoder().encode('clip') }
      );
      assert.equal(verdict.state, 'pending');
      assert.match(verdict.reason, UNREADABLE);
    } finally {
      setNudityClassifierForTests(null);
    }
    assert.deepEqual(row('global'), before);
  });
});

describe('a list that reads is unchanged (guard)', () => {
  it('a readable list still names held shots (409), as before', async () => {
    putRow('global', HELD_KEY, '{"v":1,"entries":{}}');
    upsertGalleryEntries('', galleryEntriesForSync([entry('gone', 'withheld')]));
    const { POST } = await import('../../app/api/film/assemble/route');
    const response = await POST(post('/api/film/assemble', { shots: [film(view('gone'), 'Kiss')] }));
    assert.equal(response.status, 409);
    assert.doesNotMatch(((await response.json()) as { error: string }).error, UNREADABLE);
    assert.equal(adultHeldIndexForUser(null).held({ entryId: 'gone' }), true);
  });
});

describe('the seal results (part of the record) fail closed too', () => {
  const SEALS_KEY = 'adult-seals';
  beforeEach(() => {
    putRow('global', HELD_KEY, '{"v":1,"entries":{}}');
    putRow('global', SEALS_KEY, '{"v":1,"entries":{"x":{"c":"seal');
  });

  it('the file readers: checks active, a file held for its owner only, said', () => {
    assert.equal(adultFileChecksActive(), true);
    assert.equal(adultFileVerdict('u1', { file: okFile, sha256: null }).verdict, 'refuse');
    assert.equal(
      adultFileVerdict(null, { file: okFile, sha256: null, ownedBy: null }).verdict,
      'serve'
    );
    assert.ok(errors.some(line => UNREADABLE.test(line)), errors.join('\n'));
  });

  it('a seal round writes nothing over seals it could not read', () => {
    const before = row('global', SEALS_KEY);
    assert.throws(
      () => recordAdultSeals(null, { ok: { c: 'sealed', h: 'a'.repeat(64), t: 5 } }),
      AdultRegisterUnreadable
    );
    assert.deepEqual(row('global', SEALS_KEY), before);
  });
});

describe('a master cut while the record cannot be read', () => {
  it('is refused before anything is cut; repaired, then the master withheld: no cut exists to leave', async () => {
    fetched.length = 0;
    const { POST } = await import('../../app/api/scene-master/route');
    const body = { masterUrl: view('master'), masterEntryId: 'master', who: 'both', shot: 'waist' };
    const response = await POST(post('/api/scene-master', body));
    const said = await refusedUnreadable(response);
    assert.equal(said.adultRegisterUnreadable, true);
    assert.deepEqual(fetched, [], 'the master was never read, nothing was cut');
    // Repaired; the master is withheld later.
    putRow('global', HELD_KEY, '{"v":1,"entries":{}}');
    upsertGalleryEntries('', galleryEntriesForSync([entry('master', 'withheld')]));
    const held = readAdultHeldRegister(null);
    assert.deepEqual(Object.keys(held.entries), ['master']);
    assert.equal(
      Object.keys(held.entries).some(id => id.startsWith('derived:')),
      false,
      'no cut was made, so none is recorded'
    );
  });
});

describe('saves the server refuses say why', () => {
  it('a Gallery push (POST /api/storage): 503, adultRegisterUnreadable, the reason', async () => {
    const { POST } = await import('../../app/api/storage/route');
    const response = await POST(
      post('/api/storage', {
        namespace: 'comfy-gallery',
        data: galleryEntriesForSync([entry('wait', 'pending')]),
      })
    );
    const said = await refusedUnreadable(response);
    assert.equal(said.adultRegisterUnreadable, true);
    assert.match(said.error, /about once a minute/);
  });

  it('an upload held for the adult check (POST /api/gallery/media/persist): 503, no copy written', async () => {
    const { POST } = await import('../../app/api/gallery/media/persist/route');
    const before = row('global');
    const form = new FormData();
    form.set('kind', 'original');
    form.set('galleryEntryId', 'up-1');
    form.set('adultHold', 'pending');
    form.set('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'up.png');
    const response = await POST(
      new Request('http://castcut.test/api/gallery/media/persist', { method: 'POST', body: form })
    );
    const said = await refusedUnreadable(response);
    assert.equal(said.adultRegisterUnreadable, true);
    assert.equal(fs.existsSync(path.join(tempDir, 'gallery-media', '_global', 'up-1')), false);
    assert.deepEqual(row('global'), before, 'the record is not written over');
  });
});
