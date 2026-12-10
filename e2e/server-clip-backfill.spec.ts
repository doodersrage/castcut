import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { e2eDataDir } from './helpers/data-dir';
import { replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * The server-clip back-fill (day/clip-backfill.ts, 2026-12-08): clips older server runs made have
 * no Gallery entry. Seeded in the test server's own data folder: a finished run that started
 * with one clip on its snapshot and made two — one still on its take, one whose take holds a
 * newer clip now (replaced) — and its still's Gallery entry. On the app's next open both are
 * filed once as clips of their still, the replaced one marked, their checks marked not checked
 * and queued on the run; one notice says how many.
 */

const RUN = `e2e-backfill-run-${Date.now()}`;
const CAST = 'e2e-backfill-cast';
const STILL = `${RUN}-still`;
const ON_TAKE = `${RUN}-clip-on-take`;
const REPLACED = `${RUN}-clip-replaced`;
const NEWER = `${RUN}-clip-newer`;
const OLD = `${RUN}-clip-snapshot`;

const view = (name: string) => `/api/comfyui/view?filename=${name}.mp4&subfolder=&type=output`;
const take = (id: string, clip: string) => ({
  id,
  promptId: STILL,
  imageUrl: '/icon.svg',
  clipPromptId: clip,
  clipUrl: view(clip),
  at: 1,
});
const scene = (id: string, takes: unknown[]) => ({
  id,
  castId: CAST,
  name: id,
  slot: { id: `slot-${id}`, label: id, location: 'a kitchen' },
  takes,
  createdAt: 1,
  updatedAt: 1,
});

const stillEntry = {
  id: `${STILL}-entry`,
  promptId: STILL,
  prompt: 'a still',
  tool: 'day',
  characterId: CAST,
  comfyUrl: 'http://127.0.0.1:27942',
  status: 'completed',
  images: [{ filename: 'still.png', subfolder: '', type: 'output' }],
  queuedAt: 1,
  completedAt: 1,
  adultCheck: { state: 'passed', at: 1 },
};

type RunStateRow = { scope: string; run_id: string; json: string; updated_at: number };
/** Other runs' saved states, set aside while this test runs (see seedServer). */
let setAside: RunStateRow[] = [];

/**
 * The run, its snapshot and its still's entry, in the test server's database, for each owner.
 * In a full run the data folder also holds earlier specs' server runs, some with clips that have
 * no Gallery entry (scene.spec.ts's): the back-fill would file those too, and the counts below
 * would be theirs as well. Their saved states are set aside here and put back after the test.
 */
function seedServer() {
  const db = new DatabaseSync(join(e2eDataDir(), 'studio.sqlite'), { timeout: 10_000 });
  try {
    setAside = db
      .prepare('SELECT scope, run_id, json, updated_at FROM scene_run_state WHERE run_id != ?')
      .all(RUN) as RunStateRow[];
    db.prepare('DELETE FROM scene_run_state WHERE run_id != ?').run(RUN);
    const users = (db.prepare('SELECT id FROM users').all() as Array<{ id: string }>).map(
      row => row.id
    );
    const owners = ['', ...users];
    const now = Date.now();
    for (const owner of owners) {
      const scope = owner ? `user:${owner}` : 'global';
      // A record left by an earlier spec's page (nothing to file then) would stop this one.
      db.prepare('DELETE FROM kv WHERE scope = ? AND key = ?').run(scope, 'server-clip-backfill');
      db.prepare(
        'INSERT OR REPLACE INTO scene_run_bundles (scope, run_id, json, captured_at) VALUES (?, ?, ?, ?)'
      ).run(
        scope,
        RUN,
        JSON.stringify({ page: { sceneTool: { scenes: [scene('s-old', [take('t-old', OLD)])] } } }),
        now
      );
      db.prepare(
        'INSERT OR REPLACE INTO scene_run_state (scope, run_id, json, updated_at) VALUES (?, ?, ?, ?)'
      ).run(
        scope,
        RUN,
        JSON.stringify({
          sceneTool: {
            run: {
              id: RUN,
              castId: CAST,
              label: 'Back-fill run',
              items: [],
              maxTakes: 4,
              maxMinutes: 30,
              skipKept: true,
              onServer: true,
              state: 'done',
              position: 2,
              log: [],
              createdAt: 1,
              updatedAt: 1,
            },
            scenes: [
              scene('s-old', [take('t-old', OLD)]),
              scene('s-a', [take('t-a', ON_TAKE)]),
              scene('s-b', [take('t-b', REPLACED)]),
            ],
          },
          checks: { [REPLACED]: { clipTalks: true, clipTalksAt: 1.5, at: 1 } },
        }),
        now
      );
      db.prepare(
        `INSERT OR REPLACE INTO gallery_entries
          (owner, id, prompt_id, queued_at, completed_at, json, updated_at)
         VALUES (?, ?, ?, 1, 1, ?, ?)`
      ).run(owner, stillEntry.id, STILL, JSON.stringify(stillEntry), now);
    }
  } finally {
    db.close();
  }
}

/** Put back the runs seedServer set aside (never over a row written since). */
function restoreSetAside() {
  if (!setAside.length) return;
  const db = new DatabaseSync(join(e2eDataDir(), 'studio.sqlite'), { timeout: 10_000 });
  try {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO scene_run_state (scope, run_id, json, updated_at) VALUES (?, ?, ?, ?)'
    );
    for (const row of setAside) insert.run(row.scope, row.run_id, row.json, row.updated_at);
    setAside = [];
  } finally {
    db.close();
  }
}

function serverRecheckQueue(): string[] {
  const db = new DatabaseSync(join(e2eDataDir(), 'studio.sqlite'), { readOnly: true });
  try {
    const rows = db
      .prepare('SELECT json FROM scene_run_state WHERE run_id = ?')
      .all(RUN) as Array<{ json: string }>;
    return [
      ...new Set(
        rows.flatMap(row => {
          const state = JSON.parse(row.json) as {
            recheck?: Record<string, unknown>;
            checks?: Record<string, { unchecked?: unknown[] }>;
          };
          // Queued (a test server has no model: it waits there), or checked again since.
          return [...Object.keys(state.recheck ?? {}), ...Object.keys(state.checks ?? {})];
        })
      ),
    ].sort();
  } finally {
    db.close();
  }
}

type ClipRow = {
  promptId: string;
  derivedKind?: string;
  status?: string;
  parentGalleryEntryId?: string;
  filedFromRun?: { replaced?: boolean };
  playChecks?: { clipTalks?: boolean; unchecked?: Array<{ check: string }> };
};

async function backfilledClips(page: Page): Promise<ClipRow[]> {
  return page
    .evaluate(
      run =>
        new Promise<ClipRow[]>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve([]);
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('galleryEntries')) {
              db.close();
              resolve([]);
              return;
            }
            const all = db
              .transaction('galleryEntries', 'readonly')
              .objectStore('galleryEntries')
              .getAll();
            all.onsuccess = () => {
              db.close();
              resolve(
                ((all.result ?? []) as ClipRow[])
                  .filter(row => row.promptId.startsWith(`${run}-clip`))
                  .sort((a, b) => a.promptId.localeCompare(b.promptId))
              );
            };
            all.onerror = () => {
              db.close();
              resolve([]);
            };
          };
        }),
      RUN
    )
    .catch(() => []);
}

const BACKFILL_ROUTE = /\/api\/scene-runs\/clip-backfill(?:\?.*)?$/;

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  // Signing in opens the app (and its back-fill) before this test seeded anything: not yet.
  await page.route(BACKFILL_ROUTE, route => route.fulfill({ status: 503, json: {} }));
  await ensureAuthenticated(page);
  seedServer();
});

test.afterEach(() => {
  restoreSetAside();
});

test('older server clips are filed once in the Gallery, with one notice', async ({ page }) => {
  test.setTimeout(180_000);
  // This browser's Scenes: the first clip still on its take, the second's take made again.
  await seedSettingsCacheOnNextLoad(
    page,
    {
      tools: {
        scene: {
          scenes: [scene('s-a', [take('t-a', ON_TAKE)]), scene('s-b', [take('t-b', NEWER)])],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, '/queue');
  await replaceGalleryIdb(page, [stillEntry]);
  await page.unroute(BACKFILL_ROUTE);
  await gotoStable(page, '/queue');
  await dismissBlockingOverlays(page);

  await expect(
    page.getByText(
      'Filed 2 clips from server runs in the Gallery (1 on a take, 1 replaced by a newer clip); their checks will run when the model is free.'
    )
  ).toBeVisible({ timeout: 60_000 });

  const clips = await backfilledClips(page);
  expect(clips.map(clip => clip.promptId)).toEqual([ON_TAKE, REPLACED]);
  for (const clip of clips) {
    expect(clip.derivedKind).toBe('i2v');
    expect(clip.status).toBe('completed');
    expect(clip.parentGalleryEntryId).toBe(stillEntry.id);
  }
  const [onTake, replaced] = clips;
  expect(onTake!.filedFromRun?.replaced).toBeUndefined();
  expect(onTake!.playChecks?.unchecked?.map(item => item.check)).toEqual(['drift', 'hearing']);
  expect(replaced!.filedFromRun?.replaced).toBe(true);
  // What the run kept (it heard it talking) is copied; only its drift is not checked.
  expect(replaced!.playChecks?.clipTalks).toBe(true);
  expect(replaced!.playChecks?.unchecked?.map(item => item.check)).toEqual(['drift']);

  // The record: both filed, done, said; their checks queued on the run.
  const answer = await page.request.get('/api/scene-runs/clip-backfill');
  expect(answer.ok()).toBe(true);
  const { record } = (await answer.json()) as {
    record: { ids: string[]; entryIds: string[]; done?: number; notified?: number };
  };
  expect([...record.ids].sort()).toEqual([ON_TAKE, REPLACED]);
  expect(record.entryIds).toHaveLength(2);
  expect(record.done).toBeTruthy();
  expect(record.notified).toBeTruthy();
  expect(serverRecheckQueue()).toEqual(expect.arrayContaining([ON_TAKE, REPLACED]));

  // Opened again: nothing filed twice, no second notice.
  await gotoStable(page, '/queue');
  await page.waitForTimeout(12_000);
  expect((await backfilledClips(page)).map(clip => clip.promptId)).toEqual([ON_TAKE, REPLACED]);
  await expect(page.getByText(/Filed 2 clips from server runs/)).toHaveCount(0);
});
