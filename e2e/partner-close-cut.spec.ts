import { test, expect } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * The partner's reverse (issue #112, the owner's choice 2026-12-10: "A, close lines, replace"):
 * a line the partner speaks, framed close, is cut from the scene's wide as the partner's
 * close-up — not the two-shot. Before, the first line after the wide was always the two-shot (a
 * partner close-up came only as a repeat's way out). Seeded: a script scene's wide (kept), the
 * partner's close line, then her line waist up, and a paused run of them; on Script, Shoot from the
 * masters (in the run's panel) asks for each cut, and the stand-in answers "not cut", so no
 * picture is made.
 */

const CAST = 'e2e-reverse';
const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Oriel Vance',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties with short dark hair',
      traits: { sex: 'woman' },
      ipAdapter: { imageFilename: 'e2e-reverse.png', imageUrl: '/icon.svg' },
    },
  ],
  removedIds: [],
};

const source = 'INT. STAIRWELL - NIGHT\n\nJASON\nNot yet.\n\nORIEL\nThen when?\n';
const fromScript = (shot: string) => ({ scriptId: 'e2e-script', sceneId: 'stairwell', shotId: `stairwell~${shot}` });
const slot = (extra: Record<string, unknown>) => ({
  id: 'evening',
  label: 'Stairwell',
  location: 'a narrow stairwell',
  sceneHints: 'Oriel and Jason, the two of them together.',
  ...extra,
});
const shotScene = (id: string, name: string, extra: Record<string, unknown>) => ({
  id,
  castId: CAST,
  name,
  slot: slot(extra),
  dayMood: 'everyday',
  allowCompanions: true,
  fromScript: fromScript(id),
  takes: [],
  createdAt: 1,
  updatedAt: 1,
});
const wide = {
  ...shotScene('e2e-7a', '7A STAIRWELL · Establishing', { poseCamera: { shot: 'full' } }),
  takes: [{ id: 'wide-1', promptId: 'wide-1', imageUrl: '/icon.svg', at: 10 }],
  keptTakeId: 'wide-1',
};
const closeLine = shotScene('e2e-7b', '7B STAIRWELL · Dialogue', {
  poseCamera: { shot: 'head' },
  poseLead: 'left',
  partnerLine: 'Not yet.',
});
const waistLine = shotScene('e2e-7c', '7C STAIRWELL · Dialogue', {
  poseCamera: { shot: 'waist' },
  poseLead: 'left',
  line: 'Then when?',
});

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('the partner’s line framed close is cut as their close-up; her line after it, the two of them', async ({ page }) => {
  test.setTimeout(120_000);
  const asked: Array<{ who?: string; shot?: string }> = [];
  await page.route('**/api/scene-master', async route => {
    asked.push(route.request().postDataJSON() as { who?: string; shot?: string });
    await route.fulfill({ json: { available: false, reason: 'stand-in: not cut' } });
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          isolateSubject: false,
          // The open shot's own working fields, as opening it sets them (its two people in frame).
          allowCompanions: true,
          scenes: [wide, closeLine, waistLine],
          activeSceneId: closeLine.id,
          slots: [closeLine.slot],
          scripts: [{ id: 'e2e-script', castId: CAST, name: 'The Stairwell', source, createdAt: 1, updatedAt: 1 }],
          run: {
            id: 'run-reverse',
            castId: CAST,
            scriptId: 'e2e-script',
            label: 'The Stairwell',
            items: [wide, closeLine, waistLine].map(scene => ({ sceneId: scene.id, include: true })),
            maxTakes: 6,
            maxMinutes: 60,
            skipKept: false,
            onServer: true,
            state: 'paused',
            position: 0,
            outcomes: {},
            log: [],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}&script=e2e-script#run`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('script-run-panel')).toBeVisible({ timeout: 60_000 });
  const button = page.getByTestId('scene-shoot-from-masters');
  await expect(button).toHaveText('Shoot from the masters (2)', { timeout: 60_000 });
  // Clicked until the page has hydrated (an early click is lost).
  await expect(async () => {
    await button.click();
    expect(asked.length).toBeGreaterThan(0);
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('scene-shoot-from-masters-done')).toContainText('couldn’t be', {
    timeout: 30_000,
  });
  // Each cut is asked up to three times (a cut can fail for a moment): two different cuts. Before
  // #112 these were "both waist" then "lead head".
  const cuts = [...new Set(asked.map(body => `${body.who} ${body.shot}`))].sort();
  expect(cuts).toEqual(['both waist', 'partner head']);
});
