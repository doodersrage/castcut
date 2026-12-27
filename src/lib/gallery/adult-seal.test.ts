/**
 * Adult marks tied to the picture's content, not its file name (2026-12-06, the user), and the file
 * readers' rule: a withheld file goes to nobody, a held one to its owner only.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultHeldIndex,
  adultFileKey,
  adultReadLinkId,
  adultServeVerdict,
  emptyAdultHeldRegister,
  galleryEntriesForSync,
  nextAdultHeldRegister,
  withAdultDerivedLinks,
  type GalleryAdultCheckState,
} from './adult-check';
import {
  ADULT_SEAL_CLOCK_TOLERANCE_MS,
  adultCheckForContent,
  adultSealCase,
  adultSealFolderLooksCopied,
  applyAdultSeals,
  planAdultSeal,
} from './adult-seal';
import { closeStudioDb } from '../sqlite/studio-db';
import { upsertGalleryEntries } from '../sqlite/gallery';
import {
  linkAdultFileReads,
  recordAdultHeldPush,
  resetAdultHeldRegisterCache,
} from '../sqlite/adult-held';
import { readServerNotices } from '../sqlite/server-notices';
import {
  adultFileVerdict,
  readAdultSeals,
  recordAdultSeals,
  resetAdultSealCaches,
  resolveMissingSealOnRead,
  runAdultHashRollout,
} from './adult-seal-server';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const OLD = sha('the picture that was checked');
const NEW = sha('a new picture under the same name');

function entry(
  id: string,
  state?: GalleryAdultCheckState,
  extra: Partial<ComfyGalleryEntry> & { sha256?: string } = {}
): ComfyGalleryEntry {
  const { sha256, ...rest } = extra;
  return {
    id,
    promptId: `p-${id}`,
    prompt: 'photo',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1_000,
    completedAt: 10_000,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 20_000, ...(sha256 ? { sha256 } : {}) } } : {}),
    ...rest,
  } as ComfyGalleryEntry;
}

const viewOf = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;

describe('a mark is about its content', () => {
  it('a new picture reusing a passed take’s name is not passed: it goes to the gate', () => {
    const passed = entry('ComfyUI_00001_', 'passed', { sha256: OLD });
    assert.equal(adultCheckForContent(passed, OLD, null)?.state, 'passed');
    const reused = adultCheckForContent(passed, NEW, null, 50_000);
    assert.equal(reused?.state, 'pending');
    assert.equal(reused?.sweep, true, 'the Gallery re-check looks at it');
    assert.equal(reused?.sha256, NEW);
  });

  it('a content hash and another picture under the name', () => {
    const withheld = entry('ComfyUI_00002_', 'withheld', { sha256: OLD });
    const index = adultHeldIndex(nextAdultHeldRegister(emptyAdultHeldRegister(), [withheld]));
    const sameName = viewOf('ComfyUI_00002_.png');
    assert.equal(index.state({ url: sameName, sha256: NEW }), 'withheld');
    assert.equal(index.state({ url: viewOf('copy.png'), sha256: OLD }), 'withheld', 'by content');
  });

  it('a new picture reusing a withheld take’s name is not refused; the withheld bytes are, under any name', () => {
    const withheld = entry('ComfyUI_00002_', 'withheld', { sha256: OLD });
    const key = adultFileKey(withheld.images![0]!)!;
    const index = adultHeldIndex(
      withAdultDerivedLinks(nextAdultHeldRegister(emptyAdultHeldRegister(), [withheld]), {
        v: 1,
        links: {
          [adultReadLinkId(withheld.id, key, OLD)]: {
            k: [`h:${OLD}`],
            src: [`e:${withheld.id}`],
            t: 1,
          },
        },
      })
    );
    const sameName = viewOf('ComfyUI_00002_.png');
    assert.equal(index.state({ url: sameName, sha256: NEW }), null, 'new bytes: no mark');
    assert.equal(index.state({ url: sameName, sha256: OLD }), 'withheld');
    assert.equal(index.state({ url: viewOf('copy.png'), sha256: OLD }), 'withheld', 'renamed copy');
    // No bytes known (an egress route by address): the name's mark still holds it.
    assert.equal(index.state({ url: sameName }), 'withheld');
  });

  it('a mark with no hash (from before) is sealed by modified time', () => {
    const legacy = entry('legacy', 'passed');
    assert.equal(adultSealCase(legacy, 15_000), 'sealed', 'written before the mark');
    assert.equal(
      adultSealCase(legacy, 20_000 + ADULT_SEAL_CLOCK_TOLERANCE_MS),
      'sealed',
      'within the clock tolerance'
    );
    assert.equal(adultSealCase(legacy, 20_000 + ADULT_SEAL_CLOCK_TOLERANCE_MS + 1), 'changed');
    assert.equal(adultSealCase(legacy, null), 'missing');
    assert.equal(adultSealCase(legacy, Number.POSITIVE_INFINITY), 'changed', 'no time to read');
    assert.equal(adultSealCase(entry('plain'), 1), 'skipped');
    assert.equal(adultSealCase(entry('done', 'passed', { sha256: OLD }), 1), 'already');
    // A pending mark set when the job was queued is about the file written when it finished.
    const queued = entry('queued', 'pending', { completedAt: 500_000 });
    assert.equal(adultSealCase(queued, 499_000), 'sealed');
    assert.equal(adultCheckForContent(legacy, NEW, 15_000)?.sha256, NEW);
    assert.equal(adultCheckForContent(legacy, NEW, 15_000)?.state, 'passed');
    assert.equal(adultCheckForContent(legacy, NEW, 900_000)?.state, 'pending');
  });

  it('a copied or restored output folder (times not trustworthy) gates instead of sealing', () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ mtimeMs: 9_000_000, markTime: i * 1000 }));
    assert.equal(adultSealFolderLooksCopied(items), true, 'all one second');
    const newer = items.map((item, i) => ({ ...item, mtimeMs: 9_000_000 + i * 5_000 }));
    assert.equal(adultSealFolderLooksCopied(newer), true, 'every file newer than every mark');
    const normal = items.map((item, i) => ({ mtimeMs: i * 1000 - 500, markTime: i * 1000 }));
    assert.equal(adultSealFolderLooksCopied(normal), false);
    assert.equal(adultSealFolderLooksCopied(items.slice(0, 5)), false, 'too few to tell');

    const entries = Array.from({ length: 25 }, (_, i) => entry(`e${i}`, 'passed'));
    const copied = planAdultSeal(entries, () => 9_000_000);
    assert.equal(copied.copiedFolder, true);
    assert.equal(copied.counts.changed, 25);
    const trusted = planAdultSeal(entries, () => 9_000, { trustTimes: true });
    assert.equal(trusted.counts.sealed, 25);
    const mixed = planAdultSeal(
      [entry('a', 'passed'), entry('b', 'withheld'), entry('c', 'passed'), entry('d')],
      file => ({ 'a.png': 15_000, 'b.png': 900_000, 'c.png': null })[file.filename] ?? null
    );
    assert.deepEqual(mixed.counts, { already: 0, skipped: 1, sealed: 1, changed: 1, missing: 1 });
  });

  it('the page applies the server’s results: sealed keeps the mark, changed holds it for the gate', () => {
    const gallery = [entry('a', 'passed'), entry('b', 'passed'), entry('c', 'withheld')];
    const next = applyAdultSeals(
      gallery,
      { a: { c: 'sealed', h: OLD, t: 1 }, b: { c: 'changed', h: NEW, t: 1 }, c: { c: 'missing', t: 1 } },
      5
    );
    assert.equal(next[0]!.adultCheck?.state, 'passed');
    assert.equal(next[0]!.adultCheck?.sha256, OLD);
    assert.equal(next[1]!.adultCheck?.state, 'pending');
    assert.equal(next[2], gallery[2], 'missing: left as it is');
    assert.equal(applyAdultSeals(gallery, {}), gallery);
  });

  it('a changed result with no hash holds a mark once: a later answer stands', () => {
    const seals = { b: { c: 'changed' as const, t: 50_000 } };
    const marked = (at: number, state: GalleryAdultCheckState = 'withheld') => [
      { ...entry('b', state), adultCheck: { state, at } },
    ];
    // (The page's clock may be behind the server's.)
    for (const now of [60_000, 40_000]) {
      const once = applyAdultSeals(marked(10_000), seals, now);
      assert.equal(once[0]!.adultCheck?.state, 'pending');
      assert.equal(applyAdultSeals(once, seals, now + 5) === once, true, 'nothing to change');
    }
    const later = marked(70_000);
    assert.equal(applyAdultSeals(later, seals, 80_000) === later, true);
  });

  it('who may read it: withheld nobody, held its owner, passed anyone', () => {
    const marks = (state: GalleryAdultCheckState, owner: string) => [{ id: 'x', state, owner }];
    assert.equal(adultServeVerdict(marks('withheld', 'user:alice'), 'user:alice'), 'refuse');
    assert.equal(adultServeVerdict(marks('pending', 'user:alice'), 'user:alice'), 'serve');
    assert.equal(adultServeVerdict(marks('pending', 'user:alice'), 'user:bob'), 'refuse');
    assert.equal(adultServeVerdict(marks('unchecked', 'user:alice'), 'user:bob'), 'refuse');
    assert.equal(adultServeVerdict(marks('pending', 'global'), 'global'), 'serve');
    assert.equal(adultServeVerdict([], 'user:bob'), 'serve');
  });
});

describe('the file readers', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  const realFetch = globalThis.fetch;
  let tempDir = '';
  /** What ComfyUI's /view answers, by file name. */
  let files: Record<string, { body: string; modified?: number } | undefined> = {};
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    resetAdultSealCaches();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-adult-seal-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    files = {};
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const file = files[url.searchParams.get('filename') ?? ''];
      if (!file) return new Response('nope', { status: 404 });
      const headers = new Headers({ 'content-type': 'image/png' });
      if (file.modified) headers.set('last-modified', new Date(file.modified).toUTCString());
      return new Response(init?.method === 'HEAD' ? null : file.body, { status: 200, headers });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    closeStudioDb();
    resetAdultHeldRegisterCache();
    resetAdultSealCaches();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const view = async (name: string) => {
    const { GET } = await import('../../app/api/comfyui/view/route');
    return GET(new Request(`http://castcut.test${viewOf(name)}`));
  };

  it('GET /api/comfyui/view: withheld refused by name and by content; new bytes, pending (owner) and passed served', async () => {
    // A PNG-ish body is enough: the route passes bytes it can't resize through.
    const withheldBody = 'withheld picture bytes';
    upsertGalleryEntries(
      '',
      galleryEntriesForSync([
        entry('gone', 'withheld', { sha256: sha(withheldBody) }),
        entry('wait', 'pending'),
        entry('ok', 'passed', { sha256: sha('ok bytes') }),
      ])
    );
    files['gone.png'] = { body: withheldBody };
    files['copy.png'] = { body: withheldBody };
    files['wait.png'] = { body: 'pending bytes' };
    files['ok.png'] = { body: 'ok bytes' };
    files['plain.png'] = { body: 'plain bytes' };
    assert.equal((await view('gone.png')).status, 404, 'withheld, to its owner too');
    assert.equal((await view('copy.png')).status, 404, 'the withheld bytes under another name');
    files['gone.png'] = { body: 'a new picture after the folder was cleaned' };
    assert.equal((await view('gone.png')).status, 404, 'the server has not read the first one');
    linkAdultFileReads('', 'gone', [
      {
        fileKey: adultFileKey({ filename: 'gone.png', subfolder: '', type: 'output' })!,
        sha256: sha(withheldBody),
      },
    ]);
    assert.equal((await view('gone.png')).status, 200, 'a new picture reusing the name');
    const pending = await view('wait.png');
    assert.equal(pending.status, 200, 'pending: its owner (sign-in off: the local user)');
    assert.equal(pending.headers.get('cache-control'), 'private, no-store');
    assert.equal((await view('ok.png')).status, 200);
    assert.equal((await view('plain.png')).status, 200);
  });

  it('the readers’ rule per user: withheld refused to owner and others; pending to its owner only', () => {
    const file = (name: string) => ({ filename: name, subfolder: '', type: 'output' });
    recordAdultHeldPush('alice', [
      entry('a-gone', 'withheld', { sha256: OLD }),
      entry('a-wait', 'pending'),
    ]);
    const verdict = (user: string, name: string, bytes: string | null = null) =>
      adultFileVerdict(user, { file: file(name), sha256: bytes }).verdict;
    assert.equal(verdict('alice', 'a-gone.png', OLD), 'refuse');
    assert.equal(verdict('bob', 'a-gone.png', OLD), 'refuse');
    assert.equal(verdict('bob', 'elsewhere.png', OLD), 'refuse', 'by content, another name');
    assert.equal(verdict('alice', 'a-wait.png'), 'serve');
    assert.equal(verdict('bob', 'a-wait.png'), 'refuse');
    assert.equal(verdict('bob', 'free.png'), 'serve');
    // The kept-copy reader: the entry's own row marks are judged the same way.
    const rowMark = [{ id: 'k', state: 'pending' as const, owner: 'user:alice' }];
    assert.equal(adultFileVerdict('alice', { entryId: 'k' }, rowMark).verdict, 'serve');
    assert.equal(adultFileVerdict('bob', { entryId: 'k' }, rowMark).verdict, 'refuse');
  });

  it('GET /api/gallery/media/[id]: withheld refused; a pending one is not refused for its owner', async () => {
    upsertGalleryEntries('', galleryEntriesForSync([entry('gone', 'withheld'), entry('wait', 'pending')]));
    const { GET } = await import('../../app/api/gallery/media/[id]/route');
    const media = (id: string) =>
      GET(new Request(`http://castcut.test/api/gallery/media/${id}`), {
        params: Promise.resolve({ id }),
      });
    const gone = await media('gone');
    assert.equal(gone.status, 404);
    assert.match(await gone.text(), /Not found/);
    // No kept copy in this test: past the adult check, the store says it has none.
    assert.match(await (await media('wait')).text(), /Durable thumb not found/);
  });

  it('the rollout: once, counts each case, keeps results for the page, a notice and a log line', async () => {
    const before = 15_000;
    upsertGalleryEntries('', [
      entry('kept', 'passed'),
      entry('reused', 'passed'),
      entry('gone-file', 'passed'),
      entry('plain'),
    ]);
    files['kept.png'] = { body: 'kept', modified: before };
    files['reused.png'] = { body: 'reused later', modified: 900_000 };
    const lines: string[] = [];
    const result = await runAdultHashRollout({
      baseUrl: 'http://127.0.0.1:8188',
      log: line => lines.push(line),
      now: () => 1_000_000,
    });
    assert.deepEqual(result?.counts, { already: 0, skipped: 1, sealed: 1, changed: 1, missing: 1 });
    const seals = readAdultSeals('');
    assert.deepEqual(seals.entries.kept, { c: 'sealed', h: sha('kept'), t: 1_000_000 });
    assert.equal(seals.entries.reused?.c, 'changed');
    assert.equal(seals.entries['gone-file']?.c, 'missing');
    assert.match(lines.join('\n'), /1 unchanged since the mark .* 1 changed after the mark .* 1 file missing/);
    const notices = readServerNotices({ owner: null, sinceAt: 0 });
    assert.ok(notices.notices.some(n => n.key === 'adult-hash-rollout'));
    // The changed one is held on the server now: its owner only.
    assert.equal(
      adultFileVerdict('bob', {
        file: { filename: 'reused.png', subfolder: '', type: 'output' },
        sha256: sha('reused later'),
      }).verdict,
      'serve',
      'sign-in off: the shared register is everyone’s'
    );
    assert.equal(
      await runAdultHashRollout({ baseUrl: 'http://127.0.0.1:8188' }),
      null,
      'runs once'
    );
    // The missing file comes back later: read, hashed and judged by the same rule.
    resolveMissingSealOnRead(
      { filename: 'gone-file.png', subfolder: '', type: 'output' },
      sha('back'),
      before
    );
    assert.deepEqual(readAdultSeals('').entries['gone-file'], {
      c: 'sealed',
      h: sha('back'),
      t: readAdultSeals('').entries['gone-file']!.t,
    });
  });

  it('the rollout resumes: entries already done are not fetched again', async () => {
    upsertGalleryEntries('', [entry('kept', 'passed')]);
    recordAdultSeals('', { kept: { c: 'sealed', h: OLD, t: 1 } });
    files['kept.png'] = { body: 'kept', modified: 15_000 };
    let gets = 0;
    const counting = (async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== 'HEAD') gets += 1;
      return globalThis.fetch(input, init);
    }) as typeof fetch;
    await runAdultHashRollout({ baseUrl: 'http://127.0.0.1:8188', fetchImpl: counting });
    assert.equal(gets, 0);
    assert.equal(readAdultSeals('').entries.kept?.h, OLD);
  });

  it('the rollout waits for ComfyUI when it can’t be reached', async () => {
    upsertGalleryEntries('', [entry('kept', 'passed')]);
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    assert.equal(await runAdultHashRollout({ baseUrl: 'http://127.0.0.1:8188', fetchImpl: down }), null);
    files['kept.png'] = { body: 'kept', modified: 15_000 };
    assert.equal(
      (await runAdultHashRollout({ baseUrl: 'http://127.0.0.1:8188' }))?.counts.sealed,
      1,
      'not marked done: runs on the next start'
    );
  });
});
