/**
 * The owner's test before the back-fill ships (2026-12-08): "test that a clip held only via its
 * still (pending/unchecked) is auto-released when the still passes and auto-held when it is later
 * withheld, with nothing stuck."
 *
 * The whole path, on a real store in a temp folder: a server run's clips as stored (one on its
 * take, one replaced by a newer clip), listed and recorded through /api/scene-runs/clip-backfill,
 * filed by the page's pass (runClipBackfill → applyServerClipTake, the Gallery's own pure steps
 * standing in for its storage), and the page's pushes writing the server's adult register. The
 * clip's own picture is never read here, so its only reason to be held is its still.
 *
 * Both places are checked each time: the page (the clip's entry hidden or not, and nothing left
 * waiting for a check that would never come) and the server (the register by the clip's entry id,
 * its job id and its file — every key a route asks by). The still's later marks come two ways: the
 * page that holds it (its mark set, the clips following it, pushed), and another page's push only
 * (this page's copy unchanged: only the server's link to the still can move the clip).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-clip-backfill-adult-'));
process.env.PROMPT_DATA_DIR = scratch;
process.env.CASTCUT_INPUT_STORE_DIR = path.join(scratch, 'comfy-inputs');
process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';

import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import {
  adultParentLookup,
  galleryEntriesForSync,
  isGalleryEntryAwaitingPictureCheck,
  isGalleryEntryHiddenIn,
  adultCheckAfterPictureRead,
  propagateAdultCheck,
  withPictureHoldReleased,
  type GalleryAdultCheck,
  type GalleryAdultCheckState,
} from '../gallery/adult-check';
import { addedEntryAdultMark } from '../gallery/picture-check';
import { mergeGalleryPlayChecks } from '../gallery/play-checks';
import { runClipBackfill } from './clip-backfill-client';

const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;

/** Each test its own data folder (sign-in off: the owner is the shared one, ''). */
async function setUp() {
  const { closeStudioDb } = await import('../sqlite/studio-db');
  const { resetAdultHeldRegisterCache } = await import('../sqlite/adult-held');
  closeStudioDb();
  resetAdultHeldRegisterCache();
  process.env.PROMPT_DATA_DIR = fs.mkdtempSync(path.join(scratch, 'data-'));
  const user = '';
  const { kvScopeForUser, writeKv } = await import('../sqlite/kv');
  const scope = kvScopeForUser(null);
  const { writeRunState, appendRunPatch } = await import('../sqlite/scene-run-patches');
  const { writeRunBundle } = await import('../sqlite/scene-run-bundles');
  const runRecord = {
    id: 'run-1',
    castId: 'cast-1',
    label: 'Run',
    items: [],
    maxTakes: 4,
    maxMinutes: 30,
    skipKept: true,
    onServer: true,
    state: 'done',
    position: 0,
    log: [],
    createdAt: 1,
    updatedAt: 1,
  };
  const take = (clip: string) => ({
    id: 'take-a',
    promptId: 'still-a',
    imageUrl: view('still-a.png'),
    clipPromptId: clip,
    clipUrl: view(`${clip}.mp4`),
    at: 1,
  });
  const scene = (clip: string) => ({
    id: 'a',
    name: 'Shot a',
    slot: { id: 'slot-a', label: 'a' },
    takes: [take(clip)],
    createdAt: 1,
    updatedAt: 1,
  });
  writeRunBundle(scope, 'run-1', { page: { sceneTool: { scenes: [] } } });
  // The run made clip-old first (its patch), then made the shot again: clip-new on the take.
  appendRunPatch(scope, 'run-1', { run: runRecord, scene: scene('clip-old') } as never, 100);
  writeRunState(scope, 'run-1', { sceneTool: { run: runRecord, scenes: [scene('clip-new')] }, checks: {} });
  // The owner's saved Scenes: clip-new is the take's clip, so clip-old is the replaced one.
  writeKv(scope, 'settings-cache', { tools: { scene: { scenes: [scene('clip-new')] } } });
  return { user, scope };
}

/** The page: its Gallery, filing, marks and pushes, as the Gallery's own pure steps do them. */
class Page {
  entries: ComfyGalleryEntry[];
  constructor(
    private user: string,
    stillMark: GalleryAdultCheckState
  ) {
    this.entries = [
      {
        id: 'entry-still-a',
        promptId: 'still-a',
        prompt: 'a still',
        tool: 'day',
        comfyUrl: 'http://comfy.test',
        status: 'completed',
        images: [{ filename: 'still-a.png', subfolder: '', type: 'output' }],
        queuedAt: 1,
        adultCheck: { state: stillMark, at: 1 },
      } as ComfyGalleryEntry,
    ];
  }
  async push() {
    const { upsertGalleryEntries } = await import('../sqlite/gallery');
    upsertGalleryEntries(this.user, galleryEntriesForSync(this.entries));
  }
  byJob(promptId: string) {
    return this.entries.find(entry => entry.promptId === promptId);
  }
  /** The still's mark set here (setGalleryAdultCheck): what was made from it follows. */
  markStill(state: GalleryAdultCheckState) {
    this.entries = propagateAdultCheck(
      this.entries.map(entry =>
        entry.id === 'entry-still-a' ? { ...entry, adultCheck: { state, at: 50 } } : entry
      ),
      ['entry-still-a'],
      51
    );
  }
  /** The page's picture check reads a clip clean (withPictureHoldReleased). */
  readClean(promptId: string) {
    const entry = this.byJob(promptId)!;
    this.entries = withPictureHoldReleased(this.entries, entry.id, 40) ?? this.entries;
  }
  hidden(promptId: string) {
    return isGalleryEntryHiddenIn(this.byJob(promptId), adultParentLookup(this.entries));
  }
  /** The back-fill pass, against the real route. */
  async backfill() {
    const route = await import('../../app/api/scene-runs/clip-backfill/route');
    const headers = { 'Content-Type': 'application/json' };
    const request = (init?: RequestInit) =>
      new Request('http://castcut.test/api/scene-runs/clip-backfill', { headers, ...init });
    const notices: string[] = [];
    const outcome = await runClipBackfill({
      // As ServerClipBackfillWatcher reads it: a refusal is no list.
      fetchCandidates: async () => {
        const response = await route.GET(request());
        return response.ok ? response.json() : null;
      },
      saveRecord: async patch =>
        (
          (await (
            await route.POST(request({ method: 'POST', body: JSON.stringify({ action: 'record', patch }) }))
          ).json()) as { record: never }
        ).record,
      queueRechecks: async () => null,
      gallery: () => this.entries,
      io: {
        find: promptId => this.byJob(promptId),
        register: job => {
          const adultCheck = addedEntryAdultMark(job as never, this.entries, {}, 5);
          this.entries.push({
            ...(job as unknown as ComfyGalleryEntry),
            id: `entry-${job.promptId}`,
            status: 'pending',
            images: [],
            queuedAt: 5,
            ...(adultCheck ? { adultCheck } : {}),
          });
        },
        update: (promptId, patch) => {
          const entry = this.byJob(promptId);
          if (entry) Object.assign(entry, patch);
        },
        record: (promptId, checks) => {
          const entry = this.byJob(promptId);
          if (entry) entry.playChecks = mergeGalleryPlayChecks(entry.playChecks, checks, 6);
        },
        poll: () => undefined,
        adult: (promptId, check: Omit<GalleryAdultCheck, 'at'>) => {
          const entry = this.byJob(promptId);
          if (entry) entry.adultCheck = { ...check, at: 6 };
        },
      },
      savedScenes: () => null,
      notify: text => void notices.push(text),
      now: () => 9,
    });
    return { outcome, notices };
  }
}

/** The register's mark on a clip by each key a route asks by: its entry, its job, its file. */
async function serverMarks(user: string, job: string) {
  const { adultHeldIndexForUser } = await import('../sqlite/adult-held');
  const index = adultHeldIndexForUser(user || null);
  return [
    index.state({ entryId: `entry-${job}` }),
    index.state({ promptId: job }),
    index.state({ url: view(`${job}.mp4`) }),
  ];
}

/** A still's mark pushed by another page only (this page's copy is not changed). */
async function otherPagePushesStill(user: string, state: GalleryAdultCheckState) {
  const { upsertGalleryEntries } = await import('../sqlite/gallery');
  const still = {
    id: 'entry-still-a',
    promptId: 'still-a',
    prompt: 'a still',
    comfyUrl: 'http://comfy.test',
    status: 'completed',
    images: [{ filename: 'still-a.png', subfolder: '', type: 'output' }],
    queuedAt: 1,
    adultCheck: { state, at: 70 },
  } as ComfyGalleryEntry;
  upsertGalleryEntries(user, galleryEntriesForSync([still]));
}

const CLIPS = ['clip-new', 'clip-old'];
const none = [null, null, null];

after(async () => {
  const { closeStudioDb } = await import('../sqlite/studio-db');
  closeStudioDb();
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('a back-filled clip held only via its still (the owner’s test)', () => {

  for (const stillMark of ['pending', 'unchecked'] as const) {
    it(`its still ${stillMark}: held; the still passes → released; withheld later → held; passes again → released; nothing stuck`, async () => {
      const { user } = await setUp();
      const page = new Page(user, stillMark);
      await page.push();

      // Filed: both clips, the replaced one too, held for their own picture read.
      const { outcome, notices } = await page.backfill();
      assert.equal(outcome.filed, 2);
      assert.equal(outcome.waiting, 0);
      assert.deepEqual(outcome.record?.replaced, ['clip-old']);
      assert.equal(notices.length, 1);
      for (const job of CLIPS) assert.ok(isGalleryEntryAwaitingPictureCheck(page.byJob(job)), job);
      await page.push();
      // Read clean: from here each is held only via its still.
      for (const job of CLIPS) page.readClean(job);
      await page.push();
      for (const job of CLIPS) {
        const entry = page.byJob(job)!;
        assert.equal(entry.parentGalleryEntryId, 'entry-still-a');
        assert.equal(entry.adultCheck, undefined, `${job}: no mark of its own`);
        assert.ok(page.hidden(job), `${job}: hidden on the page (its still)`);
        const marks = await serverMarks(user, job);
        assert.ok(marks.every(Boolean), `${job}: held on the server by every key (${marks})`);
      }

      // The still passes (its page's check): released on the page and the server.
      page.markStill('passed');
      await page.push();
      for (const job of CLIPS) {
        assert.equal(page.hidden(job), false, `${job}: shown`);
        assert.equal(page.byJob(job)!.adultCheck?.state, 'passed');
        assert.equal(isGalleryEntryAwaitingPictureCheck(page.byJob(job)), false);
        assert.deepEqual(await serverMarks(user, job), none, `${job}: nothing holds it`);
      }

      // Withheld later: held again, withheld, everywhere.
      page.markStill('withheld');
      await page.push();
      for (const job of CLIPS) {
        assert.ok(page.hidden(job));
        assert.equal(page.byJob(job)!.adultCheck?.state, 'withheld');
        assert.deepEqual(await serverMarks(user, job), ['withheld', 'withheld', 'withheld']);
      }

      // Passed again (a withheld still re-checked and passed): released, nothing stuck.
      page.markStill('passed');
      await page.push();
      for (const job of CLIPS) {
        assert.equal(page.hidden(job), false);
        assert.deepEqual(await serverMarks(user, job), none);
      }
    });

    it(`its still ${stillMark}: marked later by another page only, the server follows it by its link`, async () => {
      const { user } = await setUp();
      const page = new Page(user, stillMark);
      await page.push();
      await page.backfill();
      for (const job of CLIPS) page.readClean(job);
      await page.push();
      page.markStill('passed');
      await page.push();
      for (const job of CLIPS) assert.deepEqual(await serverMarks(user, job), none);
      // Another page withholds the still; this page never hears of it (its copy says passed).
      await otherPagePushesStill(user, 'withheld');
      for (const job of CLIPS) {
        assert.deepEqual(await serverMarks(user, job), ['withheld', 'withheld', 'withheld'], job);
      }
      // Another page holds it pending, then passes it: held, then released — nothing stuck.
      await otherPagePushesStill(user, stillMark);
      for (const job of CLIPS) assert.ok((await serverMarks(user, job)).every(Boolean), job);
      await otherPagePushesStill(user, 'passed');
      for (const job of CLIPS) assert.deepEqual(await serverMarks(user, job), none, job);
    });
  }
});

/**
 * A film cut in Cut from a clip before the back-fill filed that clip (2026-12-09: 7 such films on
 * the dev copy). The film's link to its shots names the clip by its file and job id; once the
 * clip is filed and held for its own picture read, the film is held through that link.
 */
const FILM = {
  id: 'entry-film',
  promptId: 'film-1',
  prompt: '',
  tool: 'cut',
  derivedKind: 'film',
  comfyUrl: 'http://comfy.test',
  status: 'completed',
  images: [{ filename: 'film-1.mp4', subfolder: '', type: 'output' }],
  queuedAt: 2,
  cutRecipe: {
    shots: [{ url: view('clip-new.mp4'), entryId: 'clip-new', stillEntryId: 'still-a' }],
  },
} as unknown as ComfyGalleryEntry;

async function filmMarks(user: string) {
  const { adultHeldIndexForUser } = await import('../sqlite/adult-held');
  const index = adultHeldIndexForUser(user || null);
  return [
    index.state({ entryId: FILM.id }),
    index.state({ promptId: FILM.promptId }),
    index.state({ url: view('film-1.mp4') }),
  ];
}

describe('a film cut from a back-filled clip', () => {
  async function filmed() {
    const { user } = await setUp();
    const page = new Page(user, 'passed');
    page.entries.push({ ...FILM });
    await page.push();
    // Before the back-fill: its clip has no entry and its still passed — the film may go out.
    assert.deepEqual(await filmMarks(user), none, 'not held before the back-fill');
    const { outcome } = await page.backfill();
    assert.equal(outcome.filed, 2);
    await page.push();
    return { user, page };
  }

  it('is held while its clip is unread or flagged, and released when the re-check passes it', async () => {
    const { user, page } = await filmed();
    // Unread: the clip is held for its picture read, so the film is, by every key.
    assert.ok(isGalleryEntryAwaitingPictureCheck(page.byJob('clip-new')));
    let marks = await filmMarks(user);
    assert.ok(marks.every(Boolean), `held after the back-fill (${marks})`);

    // The read flags it: the clip goes to the adult re-check (pending), the film stays held.
    const clip = page.byJob('clip-new')!;
    clip.adultCheck = adultCheckAfterPictureRead({ flag: 'adult', score: 0.9 }, 30);
    await page.push();
    marks = await filmMarks(user);
    assert.ok(marks.every(Boolean), `held while its clip is flagged (${marks})`);

    // The re-check passes the clip: the film is released.
    clip.adultCheck = { state: 'passed', at: 60 };
    await page.push();
    assert.deepEqual(await filmMarks(user), none, 'released when its clip passes');
  });

  it('is released when its clip’s picture read is clean', async () => {
    const { user, page } = await filmed();
    assert.ok((await filmMarks(user)).every(Boolean));
    page.readClean('clip-new');
    await page.push();
    assert.deepEqual(await filmMarks(user), none);
  });
});

describe('clips waiting for their still, through the route', () => {
  it('the count is said and kept in the record, and nothing is filed without its still', async () => {
    const { user } = await setUp();
    const page = new Page(user, 'passed');
    await page.push();
    // The server has the still's entry; this browser not yet.
    page.entries = [];
    const { outcome, notices } = await page.backfill();
    assert.equal(outcome.filed, 0);
    assert.equal(outcome.waitingForStill, 2);
    assert.deepEqual(notices, [
      '2 clips from server runs wait for their still to reach this browser; they are filed in the Gallery on a later open.',
    ]);
    assert.equal(outcome.record?.waitingSaid, 2);
    assert.equal(outcome.record?.done, undefined);
    assert.deepEqual(outcome.record?.ids, []);
    // Opened again: not said twice.
    assert.deepEqual((await page.backfill()).notices, []);
  });
});

describe('a back-fill pass with an unreadable adult record', () => {
  it('files nothing, writes nothing: the register row stays byte-identical, and the failure is said', async () => {
    const { user } = await setUp();
    const page = new Page(user, 'pending');
    await page.push();
    const { getStudioDb } = await import('../sqlite/studio-db');
    const { adultOwnerScope, adultRegisterUnreadableCount, resetAdultHeldRegisterCache } =
      await import('../sqlite/adult-held');
    const scope = adultOwnerScope(user || null);
    const corrupt = '{"v":1,"entries":{"x":';
    getStudioDb()
      .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
      .run(scope, 'adult-held-register', corrupt, 1);
    resetAdultHeldRegisterCache();
    const rows = () =>
      getStudioDb()
        .prepare(
          "SELECT key, json, updated_at FROM kv WHERE key IN ('adult-held-register', 'adult-derived-links', 'server-clip-backfill') ORDER BY key, scope"
        )
        .all();
    const before = JSON.stringify(rows());
    const galleryBefore = page.entries.length;

    // The pass, as the page runs it: the route refuses to list, so nothing is filed.
    const route = await import('../../app/api/scene-runs/clip-backfill/route');
    const listed = await route.GET(new Request('http://castcut.test/api/scene-runs/clip-backfill'));
    assert.equal(listed.status, 503);
    const body = (await listed.json()) as { error: string; adultRegisterUnreadable?: boolean };
    assert.equal(body.adultRegisterUnreadable, true);
    assert.match(body.error, /adult check record could not be read.*no clips were filed/);
    const { outcome } = await page.backfill();
    assert.deepEqual([outcome.filed, outcome.record], [0, null]);
    assert.equal(page.entries.length, galleryBefore, 'nothing filed on the page');

    // A record write naming filed clips is refused too, before anything is written.
    const recorded = await route.POST(
      new Request('http://castcut.test/api/scene-runs/clip-backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'record', patch: { filed: [{ jobId: 'clip-new' }] } }),
      })
    );
    assert.equal(recorded.status, 503);

    assert.equal(JSON.stringify(rows()), before, 'register, links and record byte-identical');
    const raw = getStudioDb()
      .prepare("SELECT json FROM kv WHERE scope = ? AND key = 'adult-held-register'")
      .get(scope) as { json: string };
    assert.equal(raw.json, corrupt);
    assert.ok(adultRegisterUnreadableCount() > 0, 'logged and noticed');
  });
});

/**
 * The way back on the server's adult list (2026-12-10, the reviewer: "an undo that leaves 7 films
 * held isn't one"): it takes off exactly what filing the clips added, and nothing a later read
 * wrote.
 */
describe('the way back (scripts/clip-backfill-undo.mts)', () => {
  const adultRows = async () => {
    const { getStudioDb } = await import('../sqlite/studio-db');
    return JSON.stringify(
      getStudioDb()
        .prepare(
          "SELECT scope, key, json FROM kv WHERE key IN ('adult-held-register', 'adult-derived-links') ORDER BY key, scope"
        )
        .all()
    );
  };
  const galleryIds = async () => {
    const { getStudioDb } = await import('../sqlite/studio-db');
    return (
      getStudioDb().prepare('SELECT id FROM gallery_entries ORDER BY id').all() as { id: string }[]
    ).map(row => row.id);
  };
  async function undo(apply: boolean) {
    const { getStudioDb } = await import('../sqlite/studio-db');
    const { resetAdultHeldRegisterCache, noteGalleryRowsChanged } = await import(
      '../sqlite/adult-held'
    );
    const { undoClipBackfill } = await import('./clip-backfill-undo');
    const reports = undoClipBackfill(getStudioDb(), { apply, now: 99 });
    resetAdultHeldRegisterCache();
    noteGalleryRowsChanged();
    return reports;
  }
  async function filmedAndFiled() {
    const { user } = await setUp();
    const page = new Page(user, 'passed');
    page.entries.push({ ...FILM });
    await page.push();
    const before = { adult: await adultRows(), gallery: await galleryIds() };
    const { outcome } = await page.backfill();
    assert.equal(outcome.filed, 2);
    await page.push();
    assert.ok((await filmMarks(user)).every(Boolean), 'the film held after the back-fill');
    return { user, page, before };
  }

  it('back-fill then undo: the adult list is byte for byte as before, and the film may go out again', async () => {
    const { user, before } = await filmedAndFiled();
    assert.notEqual(await adultRows(), before.adult);

    // The dry run says what it would do, per kind, and writes nothing.
    const afterFiling = await adultRows();
    const [dry] = await undo(false);
    assert.deepEqual(dry!.remove.sort(), ['entry-clip-new', 'entry-clip-old']);
    assert.equal(dry!.kept, 0);
    assert.equal(dry!.adult.clipRecords, 2);
    assert.equal(dry!.adult.filmRecords, 1);
    assert.equal(dry!.adult.linksRemoved, 2);
    assert.equal(dry!.adult.linksChangedSince, 0);
    assert.equal(await adultRows(), afterFiling, 'a dry run writes nothing');

    await undo(true);
    assert.equal(await adultRows(), before.adult, 'register and links byte-identical');
    assert.deepEqual(await galleryIds(), before.gallery);
    assert.deepEqual(await filmMarks(user), none, 'the film is released');
    for (const job of CLIPS) assert.deepEqual(await serverMarks(user, job), none, job);
  });

  it('a clip whose read could not run is still undecided: the undo takes it off, and the film may go out', async () => {
    const { user, page, before } = await filmedAndFiled();
    const clip = page.byJob('clip-new')!;
    clip.adultCheck = adultCheckAfterPictureRead({ flag: 'unknown', why: 'off' }, 30);
    await page.push();
    assert.ok((await filmMarks(user)).every(Boolean));
    const [report] = await undo(true);
    assert.equal(report!.kept, 0);
    assert.equal(await adultRows(), before.adult);
    assert.deepEqual(await filmMarks(user), none);
  });

  it('a clip read clean after the back-fill is left in the Gallery; the film was released already', async () => {
    const { user, page } = await filmedAndFiled();
    page.readClean('clip-new');
    await page.push();
    assert.deepEqual(await filmMarks(user), none);
    const [report] = await undo(true);
    assert.equal(report!.kept, 1);
    assert.ok((await galleryIds()).includes('entry-clip-new'));
    assert.ok(!(await galleryIds()).includes('entry-clip-old'));
    assert.deepEqual(await filmMarks(user), none);
    assert.deepEqual(await serverMarks(user, 'clip-new'), none);
  });

  for (const read of ['flagged', 'withheld'] as const) {
    it(`a clip ${read} after the back-fill keeps its result: its entry, record and links survive the undo`, async () => {
      const { user, page } = await filmedAndFiled();
      const clip = page.byJob('clip-new')!;
      clip.adultCheck =
        read === 'flagged'
          ? adultCheckAfterPictureRead({ flag: 'adult', score: 0.9 }, 30)
          : { state: 'withheld', at: 30 };
      await page.push();
      const marks = await serverMarks(user, 'clip-new');
      const film = await filmMarks(user);

      const [report] = await undo(true);
      assert.equal(report!.kept, 1);
      assert.deepEqual(report!.remove, ['entry-clip-old']);
      // The one read since: left as it is, and the film held by it with it.
      assert.ok((await galleryIds()).includes('entry-clip-new'));
      assert.deepEqual(await serverMarks(user, 'clip-new'), marks);
      assert.deepEqual(await filmMarks(user), film);
      assert.ok(film.every(Boolean));
      // The one never read: gone, and nothing holds it.
      assert.ok(!(await galleryIds()).includes('entry-clip-old'));
      assert.deepEqual(await serverMarks(user, 'clip-old'), none);
    });
  }

  it('a link written again after the back-fill is left by the undo', async () => {
    const { user } = await filmedAndFiled();
    // Another write of clip-old's link (a later run's, its own time): not the back-fill's any more.
    const { getStudioDb } = await import('../sqlite/studio-db');
    const { adultOwnerScope, resetAdultHeldRegisterCache } = await import('../sqlite/adult-held');
    const scope = adultOwnerScope(user || null);
    const row = getStudioDb()
      .prepare("SELECT json FROM kv WHERE scope = ? AND key = 'adult-derived-links'")
      .get(scope) as { json: string };
    const links = JSON.parse(row.json) as { links: Record<string, { t: number }> };
    const { adultFileKey } = await import('../gallery/adult-check');
    const id = `file:${adultFileKey({ filename: 'clip-old.mp4', subfolder: '', type: 'output' })}`;
    assert.ok(links.links[id], 'the back-fill linked clip-old');
    links.links[id]!.t += 1000;
    getStudioDb()
      .prepare("UPDATE kv SET json = ? WHERE scope = ? AND key = 'adult-derived-links'")
      .run(JSON.stringify(links), scope);
    resetAdultHeldRegisterCache();

    const [report] = await undo(true);
    assert.equal(report!.adult.linksChangedSince, 1);
    assert.equal(report!.adult.linksRemoved, 1);
    const after = getStudioDb()
      .prepare("SELECT json FROM kv WHERE scope = ? AND key = 'adult-derived-links'")
      .get(scope) as { json: string };
    assert.deepEqual(
      (JSON.parse(after.json) as typeof links).links[id],
      links.links[id],
      'left as written'
    );
  });
});
