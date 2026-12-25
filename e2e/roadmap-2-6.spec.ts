import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable, pageMain } from './helpers/navigation';
import { putAppKv, replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { closeDaySheets, openDaySlotSheet } from './helpers/day';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('restore shows what a backup holds beside what is here, before it overwrites', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(page, { shared: {} });
  await page.addInitScript(() => {
    const now = Date.now();
    window.localStorage.setItem(
      'comfy-prompt-characters-v1',
      JSON.stringify({
        version: 1,
        characters: [
          { id: 'e2e-here-a', name: 'Here Ada', version: 1, updatedAt: now },
          { id: 'e2e-here-b', name: 'Here Bo', version: 1, updatedAt: now },
        ],
        removedIds: [],
      })
    );
  });
  await gotoStable(page, '/settings?tab=data');
  await dismissBlockingOverlays(page);
  const restore = page.getByTestId('settings-backup-restore');
  await expect(restore).toBeVisible({ timeout: 30_000 });
  const backup = {
    version: 5,
    exportedAt: '2026-10-01T09:00:00.000Z',
    history: [],
    locationBlocklist: [],
    settings: { version: 1, shared: {}, tools: {} },
    comfyGallery: [
      {
        id: 'e2e-bk-1',
        promptId: 'e2e-bk-1',
        prompt: 'a still',
        comfyUrl: FAKE_COMFY_URL,
        status: 'completed',
        queuedAt: 1,
        images: [{ filename: 'a.png', subfolder: '', type: 'output' }],
      },
    ],
    extras: { characters: [{ id: 'e2e-old', name: 'Old Nell', version: 1, updatedAt: 1 }] },
  };
  const preview = page.getByTestId('settings-backup-restore-preview');
  // Settings is still hydrating right after load; a pick made then is dropped — pick again.
  await expect(async () => {
    await page.getByTestId('settings-backup-restore-file').setInputFiles({
      name: 'castcut-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    await expect(preview).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await expect(preview).toContainText('castcut-backup.json');
  await expect(preview).toContainText('Saved');
  const castRow = preview.getByTestId('settings-backup-restore-row-cast');
  await expect(castRow).toContainText('1 · Old Nell');
  await expect(castRow).toContainText('Here Ada');
  await expect(castRow).toHaveAttribute('data-fewer', 'true');
  await expect(preview.getByTestId('settings-backup-restore-losing')).toContainText('cast');
  await expect(preview.getByTestId('settings-backup-restore-not-kept')).toContainText(
    '1 render in this file live only'
  );
  // Cancel leaves everything as it was.
  await preview.getByTestId('settings-backup-restore-cancel').click();
  await expect(preview).toHaveCount(0);
  const names = await page.evaluate(() => {
    const raw = window.localStorage.getItem('comfy-prompt-characters-v1');
    return raw
      ? (JSON.parse(raw) as { characters: Array<{ name: string }> }).characters.map(c => c.name)
      : [];
  });
  expect(names).toContain('Here Ada');
});

const SEASON_CAST = 'e2e-backup-cast';

const backupSeason = (id: string, title: string, createdAt: number) => ({
  id,
  characterId: SEASON_CAST,
  title,
  createdAt,
  updatedAt: createdAt,
  episodes: [{ id: `${id}-1`, cutAt: createdAt, filename: `${id}.mp4`, places: ['park'] }],
});

/** A browser with this Cast and these seasons, from its first load on (a reload seeds nothing). */
async function seedSeasons(page: Page, series: Array<ReturnType<typeof backupSeason>>) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: SEASON_CAST },
      characters: {
        version: 1,
        characters: [{ id: SEASON_CAST, name: 'Backup Lead', version: 1, updatedAt: 1 }],
        removedIds: [],
      },
      kv: { 'play-series-v1': { version: 1, series } },
    },
    { once: true }
  );
}

/** Picks the file and restores it. A pick made while the page hydrates is dropped: pick again. */
async function restoreFile(page: Page, testId: string, text: string) {
  const confirm = page.getByTestId(`${testId}-confirm-no-copy`);
  await expect(async () => {
    await page.getByTestId(`${testId}-file`).setInputFiles({
      name: 'castcut-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(text),
    });
    await expect(confirm).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await confirm.click();
}

// #675: the export left Short's seasons out, and nothing said so.
test('a season in the export, restored into a browser with another season: both stay', async ({
  page,
  browser,
}) => {
  await seedSeasons(page, [backupSeason('e2e-season-file', 'Season from the file', 1000)]);
  await gotoStable(page, '/settings?tab=data');
  await dismissBlockingOverlays(page);
  let exported = '';
  await expect(async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 5_000 }),
      pageMain(page).getByRole('button', { name: 'Export backup' }).click({ timeout: 5_000 }),
    ]);
    exported = readFileSync((await download.path())!, 'utf8');
    expect(exported).toContain('Season from the file');
  }).toPass({ timeout: 30_000 });

  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const other = await context.newPage();
    await isolateServerStorage(other);
    await ensureAuthenticated(other);
    await seedSeasons(other, [backupSeason('e2e-season-here', 'Season made here', 2000)]);
    await gotoStable(other, '/settings?tab=data');
    await dismissBlockingOverlays(other);
    await restoreFile(other, 'settings-backup-restore', exported);
    await expect(other.getByText('Backup restored. Reload to finish.').first()).toBeVisible();
    await other.reload();
    await gotoStable(other, `/characters/${SEASON_CAST}?media=films`);
    const seasons = other.getByTestId('cast-season');
    await expect(seasons).toHaveCount(2, { timeout: 30_000 });
    await expect(seasons.nth(0)).toContainText('Season from the file');
    await expect(seasons.nth(1)).toContainText('Season made here');
  } finally {
    await context.close();
  }
});

test('Profile: a restore with a note waits for you to reload, one without reloads itself', async ({
  page,
}) => {
  // Profile has its backup buttons only for a signed-in user.
  await page.route('**/api/auth/session', route =>
    route.fulfill({
      json: {
        authEnabled: true,
        user: {
          id: 'e2e-user',
          username: 'e2e-user',
          role: 'admin',
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
        allowedFeatures: 'all',
      },
    })
  );
  const file = (series: Array<ReturnType<typeof backupSeason>>) =>
    JSON.stringify({
      version: 5,
      exportedAt: '2026-10-01T09:00:00.000Z',
      history: [],
      locationBlocklist: [],
      settings: { version: 1, shared: {}, tools: {} },
      parts: { playSeries: { version: 1, series } },
    });
  const mark = () =>
    page.evaluate(() => void ((window as unknown as { e2eSamePage?: boolean }).e2eSamePage = true));
  const samePage = () =>
    page.evaluate(() => (window as unknown as { e2eSamePage?: boolean }).e2eSamePage === true);

  await gotoStable(page, '/profile');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('profile-backup-restore')).toBeVisible({ timeout: 30_000 });

  // As many seasons as Short keeps: all fit, nothing to say, and the page reloads by itself.
  await mark();
  await restoreFile(
    page,
    'profile-backup-restore',
    file(Array.from({ length: 24 }, (_, i) => backupSeason(`s${i}`, `Season ${i}`, 1000 + i)))
  );
  await expect.poll(() => samePage().catch(() => true), { timeout: 20_000 }).toBe(false);
  await expect(page.getByTestId('profile-backup-restore')).toBeVisible({ timeout: 30_000 });

  // One more doesn't fit: the note stays up, and so does the page.
  await mark();
  await restoreFile(page, 'profile-backup-restore', file([backupSeason('more', 'More', 5000)]));
  const said = page.getByText(/1 season from the file wasn’t added/);
  await expect(said).toContainText('Backup restored. Reload to finish.');
  // Longer than the 0.6 s it reloads after.
  await page.waitForTimeout(2_000);
  await expect(said).toBeVisible();
  expect(await samePage()).toBe(true);
});

test('an episode shows what went into it, and its Day opens again without losing the one there', async ({
  page,
}) => {
  const now = Date.now();
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  const castId = 'e2e-reopen';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Reo', version: 1, updatedAt: now }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'gym', sceneHints: 'lifts weights' },
          { id: 'afternoon', label: 'Afternoon', location: 'office', sceneHints: 'types' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads' },
        ],
        stills: [{ slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'now-m' }],
      },
    },
  });
  await putAppKv(page, {
    'play-series-v1': {
      version: 1,
      series: [
        {
          id: 's1',
          characterId: castId,
          title: 'Reo · Season 1',
          createdAt: now - 5000,
          updatedAt: now,
          episodes: [
            {
              id: 'e1',
              cutAt: now - 5000,
              filename: 'd1.mp4',
              places: ['harbor terrace'],
              day: {
                slots: [
                  {
                    id: 'morning',
                    label: 'Morning',
                    location: 'harbor terrace',
                    sceneHints: 'brunch with a mimosa',
                  },
                  { id: 'afternoon', label: 'Afternoon', location: 'bay', sceneHints: 'swims' },
                  { id: 'evening', label: 'Evening', location: 'old town', sceneHints: 'waves' },
                  {
                    id: 'night',
                    label: 'Night',
                    location: 'beach bonfire',
                    sceneHints: 'sits by the fire',
                    line: 'Best day.',
                  },
                ],
                stills: [
                  { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'ep-m' },
                  { slotId: 'night', status: 'completed', imageUrl: thumb, promptId: 'ep-n' },
                ],
              },
            },
          ],
        },
      ],
    },
  });
  await gotoStable(page, `/characters/${castId}?media=films`);
  await dismissBlockingOverlays(page);
  const episode = page.getByTestId('cast-season-episode').first();
  await expect(episode).toBeVisible({ timeout: 30_000 });
  await episode.getByTestId('cast-season-episode-day').locator('summary').click();
  await expect(episode.getByTestId('cast-episode-slot-morning')).toContainText(
    'harbor terrace · brunch with a mimosa'
  );
  await expect(episode.getByTestId('cast-episode-slot-night')).toContainText('“Best day.”');
  await expect(episode.getByTestId('cast-episode-slot-afternoon')).toContainText('not rendered');
  await episode.getByTestId('cast-episode-reopen').click();
  await expect(page).toHaveURL(/\/day\?character=e2e-reopen/, { timeout: 30_000 });
  await dismissBlockingOverlays(page);
  // The episode's Day is on the board; the Day that was there is kept aside.
  await expect(page.getByTestId('day-progress-scene-morning')).toContainText('harbor terrace', {
    timeout: 30_000,
  });
  const aside = page.getByTestId('day-set-aside');
  await expect(aside).toContainText('Reo · Season 1, episode 1');
  await expect(aside).toContainText('1 still');
  await aside.getByTestId('day-set-aside-back').click();
  await expect(page.getByTestId('day-progress-scene-morning')).toContainText('gym');
  // And the episode's Day can come back again.
  await expect(page.getByTestId('day-set-aside')).toContainText('the episode you opened');
  // Keep this one lets the kept-aside short go at once, with Undo (the delete rule).
  await page.getByTestId('day-set-aside-dismiss').click();
  await expect(page.getByTestId('day-set-aside')).toHaveCount(0);
  const notice = page.getByTestId('system-tray').getByText('Let go of the short you had');
  await expect(notice).toBeVisible();
  await page.getByTestId('system-tray').getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('day-set-aside')).toContainText('the episode you opened');
});

test('the Day plan undoes and redoes an edit', async ({ page }) => {
  const castId = 'e2e-undo';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Una', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reads on a bench' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
        ],
      },
    },
  });
  await gotoStable(page, `/day?character=${castId}`);
  await dismissBlockingOverlays(page);
  await openDaySlotSheet(page, 'afternoon');
  await page.getByTestId('day-slot-beat').fill('feeds the ducks');
  await closeDaySheets(page);
  const scene = page.getByTestId('day-progress-scene-afternoon');
  await expect(scene).toContainText('feeds the ducks');
  const undo = page.getByTestId('day-plan-undo-button');
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(scene).toContainText('reads on a bench');
  await expect(page.getByTestId('day-plan-redo-button')).toBeVisible();
  await page.getByTestId('day-plan-redo-button').click();
  await expect(scene).toContainText('feeds the ducks');
  await expect(undo).toContainText("Afternoon's beat");
});

test('a film shows what is in it and re-cuts in another shape', async ({ page }) => {
  const now = Date.now();
  const castId = 'e2e-recut';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Remy', version: 1, updatedAt: now }],
      removedIds: [],
    },
  });
  await gotoStable(page, `/characters/${castId}?media=films`);
  await replaceGalleryIdb(page, [
    {
      id: 'e2e-film-1',
      promptId: 'film-e2e-film-1',
      prompt: 'Assembled film · Remy',
      tool: 'day',
      derivedKind: 'film',
      characterId: castId,
      comfyUrl: FAKE_COMFY_URL,
      status: 'completed',
      queuedAt: now,
      completedAt: now,
      images: [{ filename: 'remy-day.mp4', subfolder: '', type: 'output', format: 'video/mp4' }],
      userTags: ['film'],
      cutRecipe: {
        version: 1,
        source: 'day',
        resolution: '720p',
        shots: [
          { key: 'morning', title: 'Morning', url: '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp', kind: 'still', framing: 'close' },
          { key: 'night', title: 'Night', url: '/e2e/night.mp4', kind: 'clip', trimStartSec: 1 },
        ],
      },
    },
  ]);
  // The film's own render request — answered with an error so nothing encodes.
  let body: { resolution?: string; shots?: unknown[] } | null = null;
  await page.route('**/api/film/assemble', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { ok: true, available: true, encoder: 'ffmpeg' } });
      return;
    }
    body = route.request().postDataJSON() as typeof body;
    await route.fulfill({ status: 503, json: { error: 'e2e: no encode' } });
  });
  await gotoStable(page, `/characters/${castId}?media=films`);
  await dismissBlockingOverlays(page);
  const recut = page.getByTestId('film-recut');
  await expect(recut).toBeVisible({ timeout: 30_000 });
  await recut.locator('summary').click();
  await expect(recut.getByTestId('film-recut-summary')).toContainText('2 shots · 1 clip · 720p');
  await expect(recut.getByTestId('film-recut-shots')).toContainText('chest up');
  // Widescreen films start on vertical — the common re-cut.
  await expect(recut.getByTestId('film-recut-shape')).toHaveValue('vertical');
  await recut.getByTestId('film-recut-quality').selectOption('1080p');
  // What it leaves out is said first (#780); nothing is sent until "Re-cut anyway". By keyboard.
  await recut.getByTestId('film-recut-run').focus();
  await page.keyboard.press('Enter');
  const ask = page.getByTestId('film-recut-ask');
  await expect(ask).toContainText('This film may have had subtitles, narration, clip speed');
  await expect(ask).not.toContainText('kept voices');
  await expect(ask.getByTestId('confirm-dialog-confirm')).toHaveText('Open Cut');
  await expect(ask.getByTestId('confirm-dialog-confirm')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(recut.getByTestId('film-recut-run')).toBeFocused();
  expect(body).toBeNull();
  await page.keyboard.press('Enter');
  await ask.getByTestId('confirm-dialog-alternate').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => body?.resolution ?? null, { timeout: 30_000 }).toBe('1080p-vertical');
  expect(body!.shots).toHaveLength(2);
  // Open Cut goes to this Cast's Cut and sends nothing.
  await expect(recut.getByTestId('film-recut-run')).toBeEnabled({ timeout: 30_000 });
  body = null;
  await recut.getByTestId('film-recut-run').click();
  await ask.getByTestId('confirm-dialog-confirm').click();
  await expect(page).toHaveURL(new RegExp(`/cut\\?character=${castId}`));
  expect(body).toBeNull();
});

test('Preview the mix plays the talking clip with the music settings', async ({ page }) => {
  const castId = 'e2e-mix';
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Mika', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves', line: 'Hi!' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'mix-m' },
          {
            slotId: 'afternoon',
            status: 'completed',
            imageUrl: thumb,
            promptId: 'mix-a',
            clipStatus: 'completed',
            clipUrl: '/e2e-media/talk-2s.mp4',
            clipPromptId: 'mix-a-clip',
          },
        ],
      },
    },
  });
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  await gotoStable(page, '/cut?from=day');
  await dismissBlockingOverlays(page);
  const coach = page.locator('body');
  await expect(page.getByTestId('cut-shots')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('cut-tab-options').click();
  const preview = coach.getByTestId('cut-mix-preview');
  await expect(preview).toBeVisible();
  await preview.click();
  await expect(coach.getByTestId('cut-mix-preview-note')).toContainText('1 line', {
    timeout: 20_000,
  });
  await expect(preview).toContainText('Stop');
  await preview.click();
  await expect(preview).toContainText('Preview the mix');
});

test('Preview the cut plays the edit in its shape before encoding', async ({ page }) => {
  const castId = 'e2e-preview';
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Pia', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves', line: 'Hi!' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
          {
            id: 'night',
            label: 'Night',
            location: 'bedroom',
            sceneHints: 'reads',
            narration: 'She reads until late.',
          },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'pv-m' },
          {
            slotId: 'afternoon',
            status: 'completed',
            imageUrl: thumb,
            promptId: 'pv-a',
            clipStatus: 'completed',
            clipUrl: '/e2e-media/talk-2s.mp4',
            clipPromptId: 'pv-a-clip',
          },
          { slotId: 'night', status: 'completed', imageUrl: thumb, promptId: 'pv-n' },
        ],
      },
    },
  });
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  await gotoStable(page, '/cut?from=day');
  await dismissBlockingOverlays(page);
  const coach = page.locator('body');
  await expect(page.getByTestId('cut-shots')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('cut-tab-options').click();
  await coach.getByTestId('cut-shape-square').click();
  await coach.getByTestId('cut-options-text').evaluate(el => {
    (el as HTMLDetailsElement).open = true;
  });
  await coach.getByTestId('cut-titles').check();
  // Night's narration is not recorded yet: the preview offers to record it to hear it.
  await expect(coach.getByTestId('cut-preview-record-narration')).toContainText('1 line');
  // The monitor is always there and rebuilds after each change.
  const preview = coach.getByTestId('cut-preview');
  // Title card + 2.5 s + 2 s clip + 2.5 s: 3 shots, 0:09.
  await expect(preview.getByTestId('cut-preview-notes')).toContainText('3 shots · 0:09', {
    timeout: 20_000,
  });
  const canvas = preview.getByTestId('cut-preview-canvas');
  await expect(canvas).toHaveAttribute('data-shape', 'square');
  await expect(canvas).toHaveAttribute('width', '480');
  // Seek past the title card onto the first still: the canvas shows the picture.
  await preview.getByTestId('cut-preview-scrub').fill('3');
  await expect
    .poll(
      () =>
        canvas.evaluate(element => {
          const context = (element as HTMLCanvasElement).getContext('2d')!;
          const data = context.getImageData(200, 200, 80, 80).data;
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
          return sum / (data.length / 4) / 3;
        }),
      { timeout: 10_000 }
    )
    .toBeGreaterThan(20);
  await preview.getByTestId('cut-preview-play').click();
  await expect(preview.getByTestId('cut-preview-time')).toContainText('0:04', { timeout: 10_000 });
  await preview.getByTestId('cut-preview-play').click();
  // The timeline has a block per shot and the playhead.
  await expect(page.getByTestId('cut-timeline-playhead')).toBeVisible();
  await expect(page.locator('[data-testid^="cut-timeline-shot-"]')).toHaveCount(3);
});

test('a clip that will not load plays as its still and the preview carries on', async ({ page }) => {
  const castId = 'e2e-missing-clip';
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  const clipStill = (slotId: string, clipUrl: string) => ({
    slotId,
    status: 'completed',
    imageUrl: thumb,
    promptId: `mc-${slotId}`,
    clipStatus: 'completed',
    clipUrl,
    clipPromptId: `mc-${slotId}-clip`,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Lio', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
        ],
        stills: [
          clipStill('morning', '/e2e-media/talk-2s.mp4'),
          // Its clip is gone: the file and the playable copy both answer 404.
          clipStill('afternoon', '/e2e-media/gone.mp4'),
          clipStill('evening', '/e2e-media/talk-2s.mp4?evening'),
        ],
      },
    },
  });
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4*', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  await page.route('**/e2e-media/gone.mp4', route => route.fulfill({ status: 404, body: '' }));
  await page.route('**/api/cut/playable?url=*gone.mp4*', route =>
    route.fulfill({ status: 404, json: { error: 'gone' } })
  );
  await gotoStable(page, '/cut?from=day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-shots')).toBeVisible({ timeout: 30_000 });
  const preview = page.getByTestId('cut-preview');
  // The preview builds with all three shots; the missing clip holds its planned 4 s.
  await expect(preview.getByTestId('cut-preview-notes')).toContainText('3 shots', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cut-preview-clip-notice')).toHaveText(
    "Shot 2 couldn't load its clip, so its still shows instead. Re-render the clip or keep the still."
  );
  // Inside the missing clip's slot the canvas shows its still, not black.
  const canvas = preview.getByTestId('cut-preview-canvas');
  await preview.getByTestId('cut-preview-scrub').fill('3.5');
  await expect
    .poll(
      () =>
        canvas.evaluate(element => {
          const context = (element as HTMLCanvasElement).getContext('2d')!;
          const { width, height } = element as HTMLCanvasElement;
          const data = context.getImageData(width / 2 - 40, height / 2 - 40, 80, 80).data;
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
          return sum / (data.length / 4) / 3;
        }),
      { timeout: 10_000 }
    )
    .toBeGreaterThan(20);
  await expect(page.locator('[data-testid^="cut-timeline-shot-"]')).toHaveCount(3);
});

test('a still that will not load holds black for its length and the preview carries on', async ({
  page,
}) => {
  const castId = 'e2e-missing-still';
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Ove', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'ms-m' },
          // Its still is gone: the file answers 404.
          {
            slotId: 'afternoon',
            status: 'completed',
            imageUrl: '/e2e-media/gone-still.png',
            promptId: 'ms-a',
          },
          { slotId: 'evening', status: 'completed', imageUrl: thumb, promptId: 'ms-e' },
        ],
      },
    },
  });
  await page.route('**/e2e-media/gone-still.png', route => route.fulfill({ status: 404, body: '' }));
  await gotoStable(page, '/cut?from=day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-shots')).toBeVisible({ timeout: 30_000 });
  const preview = page.getByTestId('cut-preview');
  await expect(preview.getByTestId('cut-preview-notes')).toContainText('3 shots', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cut-preview-clip-notice')).toHaveText(
    "Shot 2 couldn't load its still, so its slot shows black instead. Relink the shot or re-render the still."
  );
  const canvas = preview.getByTestId('cut-preview-canvas');
  const brightness = () =>
    canvas.evaluate(element => {
      const context = (element as HTMLCanvasElement).getContext('2d')!;
      const { width, height } = element as HTMLCanvasElement;
      const data = context.getImageData(width / 2 - 40, height / 2 - 40, 80, 80).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
      return sum / (data.length / 4) / 3;
    });
  // The first still shows; inside the missing one's slot the canvas is black; the third shows.
  await preview.getByTestId('cut-preview-scrub').fill('1');
  await expect.poll(brightness, { timeout: 10_000 }).toBeGreaterThan(20);
  await preview.getByTestId('cut-preview-scrub').fill('3.75');
  await expect.poll(brightness, { timeout: 10_000 }).toBeLessThan(5);
  await preview.getByTestId('cut-preview-scrub').fill('6.25');
  await expect.poll(brightness, { timeout: 10_000 }).toBeGreaterThan(20);
});

test('Cut film with a missing clip: Use the still renders its planned length from the still', async ({
  page,
}) => {
  const castId = 'e2e-use-still';
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  const clipStill = (slotId: string, clipUrl: string) => ({
    slotId,
    status: 'completed',
    imageUrl: thumb,
    promptId: `us-${slotId}`,
    clipStatus: 'completed',
    clipUrl,
    clipPromptId: `us-${slotId}-clip`,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Ida', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          // The missing clip had its own line: it isn't said or subtitled (#504 review).
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves', line: 'Hi!' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
        ],
        stills: [
          clipStill('morning', '/e2e-media/talk-2s.mp4'),
          clipStill('afternoon', '/e2e-media/gone.mp4'),
          clipStill('evening', '/e2e-media/talk-2s.mp4?evening'),
        ],
      },
      // Tight lines on: the film's own step must not ask where the missing clip's line is.
      cut: { options: { tightLines: true } },
    },
  });
  const spanAsks: string[] = [];
  let cutting = false;
  await page.route('**/api/film/speech-spans', async route => {
    const { shots } = route.request().postDataJSON() as { shots: Array<{ url: string }> };
    if (cutting) spanAsks.push(...shots.map(shot => shot.url));
    await route.fulfill({ json: { spans: {} } });
  });
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4*', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  await page.route('**/e2e-media/gone.mp4', route => route.fulfill({ status: 404, body: '' }));
  await page.route('**/api/cut/playable?url=*gone.mp4*', route =>
    route.fulfill({ status: 404, json: { error: 'gone' } })
  );
  // The file check: the afternoon clip is gone.
  await page.route('**/api/film/check', async route => {
    const { shots } = route.request().postDataJSON() as { shots: Array<{ key: string }> };
    await route.fulfill({
      json: {
        ok: true,
        ffmpeg: true,
        results: shots.map(shot =>
          shot.key === 'day:afternoon' ? { key: shot.key, missing: 'not found' } : { key: shot.key }
        ),
      },
    });
  });
  // The film's render request — kept, then answered with an error so nothing encodes.
  let body: {
    shots?: Array<{ kind?: string; url?: string; holdSec?: number; key?: string; spoken?: string }>;
  } | null = null;
  await page.route('**/api/film/assemble', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { ok: true, available: true, encoder: 'ffmpeg' } });
      return;
    }
    body = route.request().postDataJSON() as typeof body;
    await route.fulfill({ status: 503, json: { error: 'e2e: no encode' } });
  });
  await gotoStable(page, '/cut?from=day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-shots')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('cut-film').first().click();
  const dialog = page.getByTestId('cut-problems');
  const blocked = page.getByTestId('cut-blocked-dialog');
  await expect(dialog.or(blocked)).toBeVisible({ timeout: 20_000 });
  if (await blocked.isVisible()) await page.getByTestId('confirm-dialog-confirm').click();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByTestId('cut-problem-day:afternoon')).toContainText(
    'the file is missing (not found)'
  );
  // A missing file: Use the still (first), Leave it out, Cancel — no Retry or Cut anyway.
  const buttons = dialog.locator(
    'button[data-testid^="cut-problems-"]:not([data-testid="cut-problems-close"])'
  );
  await expect(buttons).toHaveText(['Use the still', 'Leave it out', 'Cancel']);
  cutting = true;
  await dialog.getByTestId('cut-problems-use-still').click();
  await expect.poll(() => body?.shots?.length ?? 0, { timeout: 60_000 }).toBe(3);
  const middle = body!.shots![1]!;
  expect(middle.kind).toBe('still');
  expect(middle.url).toContain('outfit-cropped-sage-slip-dress');
  expect(middle.holdSec).toBe(4);
  expect(middle.spoken).toBeUndefined();
  // Tight lines asked about the clips that are there, never the missing one.
  expect(spanAsks.some(url => url.includes('gone.mp4'))).toBe(false);
  expect(body!.shots![0]!.kind).toBe('clip');
  expect(body!.shots![2]!.kind).toBe('clip');
});

test('Cut film with only a still missing: Cut anyway, not Use the still', async ({ page }) => {
  const castId = 'e2e-still-missing';
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Ida', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'sm-m' },
          { slotId: 'afternoon', status: 'completed', imageUrl: thumb, promptId: 'sm-a' },
        ],
      },
    },
  });
  // The file check: the afternoon still is gone.
  await page.route('**/api/film/check', async route => {
    const { shots } = route.request().postDataJSON() as { shots: Array<{ key: string }> };
    await route.fulfill({
      json: {
        ok: true,
        ffmpeg: true,
        results: shots.map(shot =>
          shot.key === 'day:afternoon' ? { key: shot.key, missing: 'not found' } : { key: shot.key }
        ),
      },
    });
  });
  let body: { shots?: Array<{ kind?: string; url?: string; holdSec?: number }> } | null = null;
  await page.route('**/api/film/assemble', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { ok: true, available: true, encoder: 'ffmpeg' } });
      return;
    }
    body = route.request().postDataJSON() as typeof body;
    await route.fulfill({ status: 503, json: { error: 'e2e: no encode' } });
  });
  await gotoStable(page, '/cut?from=day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-shots')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('cut-film').first().click();
  const dialog = page.getByTestId('cut-problems');
  const blocked = page.getByTestId('cut-blocked-dialog');
  await expect(dialog.or(blocked)).toBeVisible({ timeout: 20_000 });
  if (await blocked.isVisible()) await page.getByTestId('confirm-dialog-confirm').click();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  // Only a still is missing: nothing to "use" — Cut anyway (black for its length), Leave it out, Cancel.
  const buttons = dialog.locator(
    'button[data-testid^="cut-problems-"]:not([data-testid="cut-problems-close"])'
  );
  await expect(buttons).toHaveText(['Cut anyway', 'Leave it out', 'Cancel']);
  await dialog.getByTestId('cut-problems-cut-anyway').click();
  await expect.poll(() => body?.shots?.length ?? 0, { timeout: 60_000 }).toBe(2);
  const gone = body!.shots![1]!;
  expect(gone.kind).toBe('still');
  expect(gone.url).toMatch(/^data:image\/png;base64,/);
});

test('Animate opens a sheet with the engine and an editable direction', async ({ page }) => {
  const castId = 'e2e-animate';
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: castId },
    characters: {
      version: 1,
      characters: [{ id: castId, name: 'Ana', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: castId,
        dayMood: 'everyday',
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee by the window' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reads' },
          { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'laughs' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'sleeps' },
        ],
        stills: [{ slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'an-m' }],
      },
    },
  });
  await gotoStable(page, `/day?character=${castId}`);
  await dismissBlockingOverlays(page);
  // The slot sheet's Animate (the card's ⋯ Animate waits for a plate; this Cast has none).
  await openDaySlotSheet(page, 'morning');
  await page.getByTestId('day-animate-active').click();
  const sheet = page.getByTestId('day-animate-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('day-animate-engine')).toContainText('Runs on');
  const direction = sheet.getByTestId('day-animate-direction');
  await expect(direction).toHaveValue('pours coffee by the window');
  await sheet.locator('summary').click();
  await expect(sheet.getByTestId('day-animate-prompt')).toContainText('pours coffee by the window');
  await direction.fill('turns to the window and laughs');
  await expect(sheet.getByTestId('day-animate-prompt')).toContainText('turns to the window and laughs');
  await expect(sheet.getByTestId('day-animate-prompt')).not.toContainText('pours coffee');
  // Back to the beat drops the typed direction, so it asks first (the delete rule).
  await sheet.getByTestId('day-animate-reset').click();
  const resetQuestion = page.getByTestId('day-animate-reset-confirm');
  await expect(resetQuestion).toContainText('the direction you typed');
  await resetQuestion.getByTestId('confirm-dialog-confirm').click();
  await expect(direction).toHaveValue('pours coffee by the window');
  // Length: the default is picked; a longer pick shows the render-time note.
  await expect(sheet.getByTestId('day-animate-length-0')).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('day-animate-length-0')).toContainText('(default)');
  await sheet.getByTestId('day-animate-length-4').click();
  await expect(sheet.getByTestId('day-animate-length-4')).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('day-animate-length')).toContainText('take longer to render');
  await expect(sheet.getByTestId('day-animate-prompt')).toContainText('8s clip');
  // Camera (2026-11-05): picked by sight on the still; the move takes the locked camera's place.
  await expect(sheet.getByTestId('day-animate-camera-still')).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('day-animate-prompt')).toContainText('locked-off');
  await sheet.getByTestId('day-animate-camera-orbit').click();
  await expect(sheet.getByTestId('day-animate-camera-orbit')).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('day-animate-prompt')).toContainText('circles slowly sideways around');
  await expect(sheet.getByTestId('day-animate-prompt')).not.toContainText('locked-off');
  await sheet.getByTestId('day-animate-cancel').click();
  await expect(sheet).toHaveCount(0);
});
