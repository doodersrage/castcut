/**
 * An editor package and a Gallery ZIP are checked against the adult list again as they are
 * downloaded, not only when they are made: a take withheld in between holds them (409), an
 * unreadable list gives 503, and one kept without its list (an earlier version) doesn't leave.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

servicesAbsent();

type Modules = {
  db: typeof import('../sqlite/studio-db');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('./adult-seal-server');
  server: typeof import('./adult-held-server');
  exportRoute: typeof import('../../app/api/film/export/route');
  archiveRoute: typeof import('../../app/api/gallery/archive/route');
  downloadRoute: typeof import('../../app/api/gallery/archive/[jobId]/download/route');
  archiveJob: typeof import('./archive-job');
};
let m: Modules;
let tempDir = '';
const previous = {
  data: process.env.PROMPT_DATA_DIR,
  auth: process.env.PROMPT_AUTH_ENABLED,
};

before(async () => {
  mock.module('server-only', { defaultExport: {}, namedExports: {} });
  // The package's media and the ZIP's pictures: stand-ins (nothing is fetched).
  mock.module('../film/nle-export-server', {
    namedExports: {
      buildFilmNleExport: async () => {
        const dir = fs.mkdtempSync(path.join(tempDir, 'nle-'));
        const zipPath = path.join(dir, 'castcut-film.zip');
        fs.writeFileSync(zipPath, 'package');
        return { zipPath, dir, shots: 1, skipped: 0 };
      },
    },
  });
  mock.module('../engine/output-fetch', {
    namedExports: {
      fetchEngineOutputBuffer: async () => ({ buffer: Buffer.from('picture') }),
    },
  });
  m = {
    db: await import('../sqlite/studio-db'),
    held: await import('../sqlite/adult-held'),
    seal: await import('./adult-seal-server'),
    server: await import('./adult-held-server'),
    exportRoute: await import('../../app/api/film/export/route'),
    archiveRoute: await import('../../app/api/gallery/archive/route'),
    downloadRoute: await import('../../app/api/gallery/archive/[jobId]/download/route'),
    archiveJob: await import('./archive-job'),
  };
});

after(() => {
  if (previous.data === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = previous.data;
  if (previous.auth === undefined) delete process.env.PROMPT_AUTH_ENABLED;
  else process.env.PROMPT_AUTH_ENABLED = previous.auth;
});

beforeEach(() => {
  m.db.closeStudioDb();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-download-recheck-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  process.env.PROMPT_AUTH_ENABLED = 'false';
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
});

afterEach(() => {
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const req = (url: string, body?: unknown) =>
  new Request(`http://castcut.test${url}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

function withhold(id: string, filename: string, promptId?: string) {
  m.held.recordAdultHeldFile(
    null,
    id,
    { file: { filename, subfolder: '', type: 'output' }, ...(promptId ? { promptId } : {}) },
    'withheld'
  );
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

function breakRegister() {
  m.db
    .getStudioDb()
    .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
    .run('global', 'adult-held-register', '{"v":1,"entries":{"x":{"s":"pend', 1);
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
}

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const errors = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = errors;
  }
}

describe('editor package (GET /api/film/export)', () => {
  const VIEW = '/api/comfyui/view?filename=pkg_00001_.mp4&subfolder=&type=output';

  async function made(): Promise<string> {
    const response = await m.exportRoute.POST(
      req('/api/film/export', {
        recipe: { version: 1, shots: [{ url: VIEW, title: 'Walk', kind: 'clip' }] },
        name: 'F',
      })
    );
    assert.equal(response.status, 200);
    return ((await response.json()) as { url: string }).url;
  }

  it('a shot withheld after the package was made holds its download (409, make it again)', async () => {
    const url = await made();
    withhold('held-pkg-shot', 'pkg_00001_.mp4');
    const refused = await m.exportRoute.GET(req(url));
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as { error: string }).error, /make the package again/);
    // Its link is spent: nothing is sent on a second try either.
    assert.equal((await m.exportRoute.GET(req(url))).status, 410);
  });

  it('downloads when nothing in it is held', async () => {
    const response = await m.exportRoute.GET(req(await made()));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'package');
  });

  it('an unreadable adult record: 503, and the link is kept for another try', async () => {
    const url = await made();
    breakRegister();
    assert.equal((await quietly(() => m.exportRoute.GET(req(url)))).status, 503);
    assert.equal((await quietly(() => m.exportRoute.GET(req(url)))).status, 503, 'not spent');
  });

  it('a package kept without its shot list (an earlier version): 409', async () => {
    const refused = await m.server.refuseHeldFilmDownload(null, undefined, 'editor package');
    assert.equal(refused?.status, 409);
  });
});

describe('Gallery ZIP (GET /api/gallery/archive/[jobId]/download)', () => {
  const descriptor = (id: string) => ({
    id,
    promptId: `p-${id}`,
    status: 'completed',
    comfyUrl: 'http://127.0.0.1:1',
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  });

  async function zipped(): Promise<string> {
    const response = await m.archiveRoute.POST(
      req('/api/gallery/archive', { entries: [descriptor('a'), descriptor('b')] })
    );
    assert.equal(response.status, 200);
    const { jobId } = (await response.json()) as { jobId: string };
    for (let i = 0; i < 400; i += 1) {
      if (m.archiveJob.getGalleryArchiveZipPath(jobId)) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(m.archiveJob.getGalleryArchiveZipPath(jobId), 'the ZIP was made');
    return jobId;
  }

  const download = (jobId: string) =>
    m.downloadRoute.GET(req(`/api/gallery/archive/${jobId}/download`), {
      params: Promise.resolve({ jobId }),
    });

  it('a take withheld after the ZIP was made holds its download (409, make it again)', async () => {
    const jobId = await zipped();
    withhold('b', 'b.png', 'p-b');
    const refused = await download(jobId);
    assert.equal(refused.status, 409);
    const body = (await refused.json()) as { error: string; adultHeldLeftOut: number };
    assert.match(body.error, /Make the ZIP again/);
    assert.equal(body.adultHeldLeftOut, 1);
    // It ends there: nothing to purge, and Archive & purge doesn't offer it again.
    const job = m.archiveJob.readGalleryArchiveJob(jobId);
    assert.equal(job?.status, 'error');
    assert.deepEqual(job?.purgeEntryIds, []);
    assert.equal(m.archiveJob.findResumableGalleryArchiveJob('_global'), null);
  });

  it('a held picture file (by its address) holds it too', async () => {
    const jobId = await zipped();
    withhold('some-record', 'a.png');
    assert.equal((await download(jobId)).status, 409);
  });

  it('downloads when nothing in it is held', async () => {
    const response = await download(await zipped());
    assert.equal(response.status, 200);
  });

  it('an unreadable adult record: 503, and the ZIP is kept for another try', async () => {
    const jobId = await zipped();
    breakRegister();
    assert.equal((await quietly(() => download(jobId))).status, 503);
    assert.equal(m.archiveJob.readGalleryArchiveJob(jobId)?.status, 'ready');
  });

  it('a ZIP kept without its list (an earlier version): 409', async () => {
    const jobId = await zipped();
    const file = path.join(tempDir, 'gallery-archive-jobs', jobId, 'job.json');
    const job = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete job.adultRefs;
    fs.writeFileSync(file, JSON.stringify(job));
    const refused = await download(jobId);
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as { error: string }).error, /earlier version/);
  });
});
