/**
 * The upgrade check (#49, 2026-12-04): a cut saved under v4.4.0 opens with the same shots, in
 * the same order, with the same pins and the same shots in or out of the film — for the Cast it
 * was made for and for another Cast sharing Cut's settings. Its fixture has the three shapes a
 * real install showed (fixtures/cut-upgrade.ts); cut-upgrade-v440.json is what v4.4.0 showed.
 *
 * CUT_UPGRADE_RECORD=1 writes that file from the server under test (run once against v4.4.0).
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import {
  CAST_A,
  CAST_B,
  upgradeCharacters,
  upgradeCut,
  upgradeScenes,
  upgradeScripts,
  type CutSnapshot,
} from './fixtures/cut-upgrade';

const EXPECTED = join(__dirname, 'fixtures', 'cut-upgrade-v440.json');
const record = process.env.CUT_UPGRADE_RECORD === '1';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

async function snapshot(page: Page): Promise<CutSnapshot> {
  const film = await page.getByTestId('cut-film').first().innerText();
  const shots = await page.locator('[data-testid^="cut-pin-"][data-pin]').evaluateAll(els =>
    els.map(el => {
      const key = el.getAttribute('data-testid')!.slice('cut-pin-'.length);
      const include = document.querySelector<HTMLInputElement>(
        `[data-testid="cut-shot-include-${CSS.escape(key)}"]`
      );
      return `${key} ${el.getAttribute('data-pin')} ${include?.checked === false ? 'out' : 'in'}`;
    })
  );
  return { film: film.match(/\d+ shots?/)?.[0] ?? film.trim().slice(0, 40), shots };
}

for (const cast of [CAST_A, CAST_B]) {
  test(`a cut from v4.4.0 opens unchanged for ${cast === CAST_A ? 'the Cast it was made for' : 'another Cast sharing its settings'}`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: cast },
      characters: upgradeCharacters,
      tools: {
        scene: { scenes: upgradeScenes, scripts: upgradeScripts },
        cut: upgradeCut,
      },
    });
    await gotoStable(page, '/cut');
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('cut-film').first()).toContainText(/\d+ shots?/, {
      timeout: 60_000,
    });
    const expected = record
      ? null
      : (JSON.parse(readFileSync(EXPECTED, 'utf8')) as Record<string, CutSnapshot>)[cast]!;
    // Recording: let everything land (the scripts' store, the shots) before reading it once.
    if (record) await page.waitForTimeout(10_000);
    // The scripts arrive from their own store after the page: wait until the cut settles.
    let got: CutSnapshot = { film: '', shots: [] };
    await expect(async () => {
      got = await snapshot(page);
      // Each shot once (a shot listed twice left stale rows on the page).
      const keys = got.shots.map(line => line.split(' ')[0]);
      expect(new Set(keys).size).toBe(keys.length);
      if (expected) expect(got).toEqual(expected);
      else expect(got.shots.length).toBeGreaterThan(0);
    }).toPass({ timeout: 60_000 });
    if (record) {
      const all = (() => {
        try {
          return JSON.parse(readFileSync(EXPECTED, 'utf8')) as Record<string, CutSnapshot>;
        } catch {
          return {};
        }
      })();
      writeFileSync(EXPECTED, `${JSON.stringify({ ...all, [cast]: got }, null, 2)}\n`);
    }
  });
}
