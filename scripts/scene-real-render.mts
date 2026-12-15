/**
 * Scene against a REAL ComfyUI — not CI (renders take minutes and need the models).
 *
 *   SCENE_BASE=http://127.0.0.1:47923 SCENE_OUT=/tmp/scene-real \
 *     npx tsx scripts/scene-real-render.mts <phase> [<phase>…]
 *
 * The browser profile lives in SCENE_OUT/profile, so phases run one after another on the same
 * install (its settings, its Cast). Point it at a dev server with its own empty PROMPT_DATA_DIR.
 * Phases: setup (import the Cast files in SCENE_CASTS), scenes, takes, move, links, cut,
 * transfer, queue, phone. Screenshots go to SCENE_OUT.
 *
 * A half-hour episode (Part 19): setup episode epshots eprun epcut (EPISODE_* settings below).
 *
 * Script to film (M6 V2), in order on one install: setup engine script shots run keep cut2
 * package. `script` imports a short three-scene script for SCENE_CAST (default cast-mara);
 * `shots` drafts each scene's shots and makes one a Scene; `run` prepares a run over them,
 * starts it, reloads mid-run and resumes; `keep` waits for you to keep a take in each Scene
 * (SCENE_KEEP=first keeps each Scene's first take for you); `cut2` cuts a review copy and
 * measures it; `package` packs the cut with its media and imports it in a fresh browser.
 * Each phase's time and problems go to SCENE_OUT/report.json.
 *
 * The release test film (docs/releasing.md): `testfilm` on a fresh server and data folder, once
 * with sign-in off and once with it on (TESTFILM_SIGNIN=off|on, as the server's
 * PROMPT_AUTH_ENABLED). It imports the made-up Cast and the fixed script in scripts/testfilm,
 * drafts the shots by the rules and checks them against the fixture, then renders the stills, the
 * five clips and the cut, and writes SCENE_OUT/testfilm.json. `login` alone signs this profile in
 * (SCENE_USERNAME / SCENE_PASSWORD, else PROMPT_ADMIN_USERNAME / PROMPT_ADMIN_PASSWORD).
 * `tfreport` then measures the pass and compares it with the accepted run: report.html.
 *
 * Consistency set (M6 V3, docs/consistency-report.md), on one install: setup v3script, then v3run
 * once per engine (SCENE_V3_ENGINE; SCENE_V3_PAIRS=1 on the first), v3cut, v3sheet (a local review
 * page in SCENE_OUT/review), v3report (the tables, from the review's saved labels). M7 T5 re-runs
 * it with SCENE_AUTO_REVIEW=1 (each run with Auto-review on) and Casts of two different faces;
 * v3faces (before v3report) scores every take's face against both Casts' plates.
 */
import { chromium, type BrowserContext, type Locator, type Page } from '@playwright/test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { putAppKv } from '../e2e/helpers/idb';
import {
  CONTINUITY_RULE_LABELS,
  checkQuality,
  labelledFindings,
  ruleMisses,
  type WrongReason,
} from '../src/lib/checks/check-quality';
import type { FindingDecision } from '../src/lib/checks/finding-decisions';
import { findingsForGalleryEntry } from '../src/lib/checks/findings';
import type { ComfyGalleryEntry } from '../src/lib/gallery/comfyui-gallery-entry';
import {
  clipsMade,
  continuousTakeProblems,
  shotsWithNewClip,
  parseTestFilmShotList,
  shotListDifferences,
  signInMismatch,
  testFilmClipShots,
  testFilmCredentials,
  testFilmPass,
  type TestFilmPass,
  type TestFilmShotList,
} from '../src/lib/film/test-film';
import {
  acceptedFolderName,
  compareTestFilm,
  isTestFilmRunFolder,
  testFilmAnswers,
  testFilmReportHtml,
  type TestFilmMeasures,
  checkTrustLines,
  POSE_TRUST_NOTE,
  type TrustSet,
} from '../src/lib/film/test-film-report';
import {
  measureReviewedSet,
  type ReviewedLabels,
  type ReviewedTake,
} from '../src/lib/checks/reviewed-sets';
import {
  measureColour,
  measureLoudness,
  measureSeconds,
} from '../src/lib/film/test-film-measure-server';

const BASE = process.env.SCENE_BASE ?? 'http://127.0.0.1:47923';
const OUT = process.env.SCENE_OUT ?? '/tmp/scene-real';
/** The release test film's fixtures (script, shot list, made-up Cast): scripts/testfilm. */
const TESTFILM_DIR = join(import.meta.dirname, 'testfilm');
const TESTFILM = process.argv.slice(2).includes('testfilm');
/** The test film's Cast files: TESTFILM_CASTS (an accepted run's, plates and all), else the fixtures. */
const TESTFILM_CASTS = process.env.TESTFILM_CASTS ?? join(TESTFILM_DIR, 'cast');
/** The test film's clips: MiniMax-H3, the Short's default engine. */
const TESTFILM_CLIP_ENGINE = 'h3';
/** The browser profile was there before this run (a used SCENE_OUT): testfilm refuses it. */
const PROFILE_EXISTED = existsSync(join(OUT, 'profile'));
const CASTS = process.env.SCENE_CASTS ?? (TESTFILM ? TESTFILM_CASTS : join(OUT, 'in'));
mkdirSync(OUT, { recursive: true });
/** Screenshots: SCENE_SHOTS (default SCENE_OUT/shots), each phase run prefixed by its name. */
const SHOTS = process.env.SCENE_SHOTS ?? join(OUT, 'shots');
mkdirSync(SHOTS, { recursive: true });
let runName = 'run';

let step = 0;
async function shot(page: Page, name: string, fullPage = true) {
  step += 1;
  const file = join(SHOTS, `${runName}-${String(step).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage }).catch(() => undefined);
  console.log(`  📸 ${file}`);
}

function log(...args: unknown[]) {
  console.log(new Date().toISOString().slice(11, 19), ...args);
}

async function dismiss(page: Page) {
  for (const name of [/Decide later/i, /Skip — (?:use Play|start a film)/i, /Skip for now/i]) {
    const button = page.getByRole('button', { name });
    if (await button.isVisible({ timeout: 500 }).catch(() => false)) await button.click();
  }
}

/** Wait for `locator`; on a dev server's first load (a stale chunk) reload once and wait again. */
async function ready(page: Page, locator: Locator, timeout = 60_000) {
  try {
    await locator.waitFor({ timeout });
  } catch {
    log('not ready — reloading once');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await locator.waitFor({ timeout: 120_000 });
  }
}

async function go(page: Page, path: string) {
  // A navigation the page started itself (an import opening its Cast) can abort ours, and a dev
  // server busy with a run's checks can take longer than 30 s to answer (M7 T5): once more.
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' }).catch(async error => {
    if (!/ERR_ABORTED|Timeout/.test(String(error))) throw error;
    log('navigation', /Timeout/.test(String(error)) ? 'timed out' : 'aborted', '— once more');
    await page.waitForTimeout(2000);
    await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  });
  await dismiss(page);
}

/**
 * The phone view's Story tab (`mobile-tab-story`), wherever this width puts it: on the bar from
 * 640 px, under More (`mobile-tab-more` opens `mobile-more-menu`) on a phone. Opens More when
 * Story is in it. Null when no Story tab shows within the time (Story waits for the first film).
 */
async function phoneStoryTab(page: Page, timeout = 30_000): Promise<Locator | null> {
  const onBar = page.locator(
    '[data-testid="mobile-studio-dock"] ul [data-testid="mobile-tab-story"]'
  );
  const menu = page.getByTestId('mobile-more-menu');
  const inMenu = menu.getByTestId('mobile-tab-story');
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await onBar.isVisible()) return onBar;
    // The menu's items are in the page while it is closed: open it to reach Story.
    if ((await inMenu.count()) > 0) {
      if (!(await menu.isVisible())) await page.getByTestId('mobile-tab-more').click();
      await inMenu.waitFor({ state: 'visible', timeout: 5_000 });
      return inMenu;
    }
    await page.waitForTimeout(500);
  }
  return null;
}

/** The tools settings as the app holds them (IndexedDB). */
export async function toolSettings(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown>>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve({});
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            db.close();
            resolve((get.result?.value?.tools ?? {}) as Record<string, unknown>);
          };
          get.onerror = () => resolve({});
        };
      })
  );
}

async function expectValue(locator: Locator, value: string, timeout = 30_000) {
  const until = Date.now() + timeout;
  let last = '';
  while (Date.now() < until) {
    last = await locator.inputValue().catch(() => '');
    if (last === value) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`expected "${value}", saw "${last}"`);
}

/** The Scene page on a Cast (the link's ?character= makes them the active Cast). */
async function openScene(page: Page, castId: string, path = '/scene') {
  await go(page, `${path}?character=${castId}`);
  const ready = page.locator('[data-testid="scene-shot"], [data-testid="scene-empty"]').first();
  try {
    await ready.waitFor({ timeout: 60_000 });
  } catch {
    await shot(page, 'scene-not-ready');
    log('scene page not ready — reloading once');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready.waitFor({ timeout: 120_000 });
  }
  await page.waitForTimeout(1500);
  // The page keeps the active Cast over `?character=` once one is chosen: switch in Setup.
  const chip = page.getByTestId('day-setup-chip');
  // Wait for it: checked at once, a chip not drawn yet skipped the switch, and the 2026-11-06
  // episode was written for Rob (the last Cast imported) instead of Lena.
  await chip.waitFor({ timeout: 60_000 });
  // Ids like cast-mara name the Cast; an imported one (char-…) is named by SCENE_CAST_NAME.
  const name = (
    castId === process.env.SCENE_CAST ? (process.env.SCENE_CAST_NAME ?? castId) : castId
  )
    .replace(/^cast-/, '')
    .toLowerCase();
  if (
    (await chip.isVisible().catch(() => false)) &&
    !(await chip.textContent())?.toLowerCase().includes(name)
  ) {
    await chip.click();
    const tile = page.getByTestId(`cast-picker-character-${castId}`);
    await tile.click();
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1500);
    const now = (await chip.textContent())?.trim() ?? '';
    log('Cast switched to', now);
    if (!now.toLowerCase().includes(name)) throw new Error(`Cast still ${now}`);
  }
}

/** Pick the page's engine by its label (the model select in the Engine chip's column). */
async function setEngine(page: Page, label: string) {
  const chip = page.getByTestId('tool-engine-chip');
  // Already on it: the chip names the engine ("Qwen-Image 2.1 Turbo · Good"). The sheet's model
  // picker is blank while a take renders, and looking for the label there timed out a resume.
  const short = label.replace(/\s*\([^)]*\)\s*$/, '');
  if ((await chip.textContent({ timeout: 30_000 }))?.includes(short)) {
    log('engine already', short);
    return;
  }
  if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.click();
  const sheet = page.getByRole('dialog').filter({ hasText: 'Model, quality, and LoRAs' }).first();
  await sheet.waitFor({ timeout: 30_000 });
  if (
    !(await sheet
      .getByText(label, { exact: true })
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await sheet.getByRole('button', { name: 'Change', exact: true }).first().click();
    await page.waitForTimeout(1000);
    await shot(page, 'engine-picker', false);
    await page.getByText(label, { exact: true }).last().click();
    await page.waitForTimeout(1000);
  }
  log('engine →', (await chip.textContent())?.trim());
  await shot(page, 'engine', false);
  const done = sheet.getByRole('button', { name: 'Done', exact: true });
  if (await done.isVisible().catch(() => false)) await done.click();
}

/** One step of a phase: logged, and a failure noted (with a screenshot) without stopping it. */
const problems: string[] = [];
/** Shot checks Cut listed that the runner pressed "Cut anyway" past (cut2): one line each. */
const cutPastChecks: string[] = [];
async function attempt(page: Page, what: string, work: () => Promise<unknown>) {
  try {
    await work();
    log('✓', what);
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
    problems.push(`${what}: ${message}`);
    log('✗', what, message);
    await shot(page, `fail-${what.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}`);
  }
}

type SceneStill = {
  slotId?: string;
  promptId?: string;
  status?: string;
  imageUrl?: string;
  error?: string;
  clipStatus?: string;
  clipUrl?: string;
  clipPromptId?: string;
  poseCheck?: unknown;
};

async function sceneStill(page: Page): Promise<SceneStill | undefined> {
  const tools = await toolSettings(page);
  const scene = tools.scene as { stills?: SceneStill[]; slots?: Array<{ id: string }> } | undefined;
  // Day-shaped: a still entry per time of day; the scene's is its one slot's.
  const slotId = scene?.slots?.[0]?.id;
  return (
    scene?.stills?.find(still => still.slotId === slotId && still.promptId) ??
    scene?.stills?.find(still => still.slotId === slotId)
  );
}

/** Wait for the take on the card to finish (a new prompt id than `before`), logging its status. */
async function waitForTake(page: Page, before: string | undefined, label: string, minutes = 20) {
  const until = Date.now() + minutes * 60_000;
  let last = '';
  let shotTaken = false;
  while (Date.now() < until) {
    const still = await sceneStill(page).catch(() => undefined);
    const now = `${still?.promptId ?? '-'} ${still?.status ?? '-'}`;
    if (now !== last) {
      log(label, now, still?.error ?? '');
      last = now;
    }
    if (!shotTaken && still?.status === 'running') {
      await page.waitForTimeout(4000);
      await shot(page, `${label}-rendering`);
      shotTaken = true;
    }
    if (still?.promptId && still.promptId !== before) {
      if (still.status === 'completed' || still.status === 'error') return still;
    }
    await page.waitForTimeout(3000);
  }
  throw new Error(`${label}: no take within ${minutes} min (${last})`);
}

/** Wait for the card's clip to land (Animate / Copy moves / the Director). */
async function waitForClip(page: Page, label: string, before?: string, minutes = 40) {
  const until = Date.now() + minutes * 60_000;
  let last = '';
  while (Date.now() < until) {
    const still = await sceneStill(page).catch(() => undefined);
    const now = `${still?.clipPromptId ?? '-'} ${still?.clipStatus ?? '-'}`;
    if (now !== last) {
      log(label, now);
      last = now;
    }
    const fresh = still?.clipPromptId && still.clipPromptId !== before;
    if (fresh && (still?.clipStatus === 'completed' || still?.clipStatus === 'error')) return still;
    // Refused at queue: an error and no job of its own — nothing more will come.
    if (!fresh && still?.clipStatus === 'error' && Date.now() - (until - minutes * 60_000) > 10_000)
      return still;
    await page.waitForTimeout(5000);
  }
  throw new Error(`${label}: no clip within ${minutes} min (${last})`);
}

/** Reload: the open scene, its takes and the kept one come back as they were. */
async function reloadCheck(page: Page) {
  const read = async () => ({
    name: await page
      .getByTestId('scene-name')
      .inputValue()
      .catch(() => ''),
    takes: await page
      .getByTestId('scene-take')
      .evaluateAll(list =>
        list
          .map(
            el =>
              `${(el as HTMLElement).dataset.take}${(el as HTMLElement).dataset.kept === 'true' ? '★' : ''}`
          )
          .join(',')
      ),
    place: await page
      .getByTestId('day-slot-location')
      .inputValue()
      .catch(() => ''),
  });
  const before = await read();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('scene-shot').waitFor({ timeout: 120_000 });
  await page.waitForTimeout(2500);
  const after = await read();
  const same = JSON.stringify(before) === JSON.stringify(after);
  if (!same)
    problems.push(`reload changed the page: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  log(same ? '✓ reload kept' : '✗ reload changed', JSON.stringify(after));
}

/** Horizontal overflow (px) and the widest offenders. */
async function overflowOf(page: Page) {
  return page.evaluate(() => {
    const over = document.documentElement.scrollWidth - window.innerWidth;
    const wide = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter(el => {
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.right <= window.innerWidth + 1) return false;
        // Inside a horizontal scroller (a strip) is fine.
        for (let p = el.parentElement; p; p = p.parentElement) {
          const style = getComputedStyle(p);
          if (
            /(auto|scroll|hidden)/.test(style.overflowX) &&
            p.getBoundingClientRect().right <= window.innerWidth + 1
          )
            return false;
        }
        return true;
      })
      .slice(0, 6)
      .map(
        el =>
          `${el.tagName.toLowerCase()}[${el.dataset.testid ?? ''}] ${String(el.className).slice(0, 60)} →${Math.round(el.getBoundingClientRect().right)}`
      );
    return { over, wide };
  });
}

/** Visible tap targets under 44 px (in `root`, default the page's main content). */
async function smallTargets(page: Page, root = 'main') {
  return page.evaluate(selector => {
    const scope = document.querySelector(selector) ?? document.body;
    const items = [
      ...scope.querySelectorAll<HTMLElement>(
        'button, a[href], select, input:not([type=hidden]):not(.sr-only), textarea, summary, [role=radio], label:has(> input.sr-only)'
      ),
    ];
    return (
      items
        // A checkbox is tapped through its label.
        .map(el => (el.matches('input') && el.closest('label')) || el)
        .filter(el => {
          const box = el.getBoundingClientRect();
          if (!box.width || !box.height) return false;
          if (getComputedStyle(el).visibility === 'hidden') return false;
          if (el.closest('[aria-hidden=true]')) return false;
          return box.height < 44 || box.width < 44;
        })
        .map(el => {
          const box = el.getBoundingClientRect();
          const name = (
            el.getAttribute('aria-label') ||
            el.textContent ||
            el.getAttribute('placeholder') ||
            ''
          )
            .trim()
            .slice(0, 28);
          return `${el.tagName.toLowerCase()}[${el.dataset.testid ?? ''}] "${name}" ${Math.round(box.width)}×${Math.round(box.height)}`;
        })
    );
  }, root);
}

async function phoneCheck(page: Page, tag: string, label: string, root = 'main') {
  const { over, wide } = await overflowOf(page);
  const small = await smallTargets(page, root);
  log(`[${tag}] ${label}: overflow ${over}px, small targets ${small.length}`);
  if (over > 1) {
    problems.push(`[${tag}] ${label}: horizontal overflow ${over}px — ${wide.join(' | ')}`);
  }
  for (const entry of small.slice(0, 40)) console.log('    small:', entry);
  await shot(page, `${tag}-${label}`, label === 'page');
  return small;
}

/** Open a sheet, check it fits and screenshot it, then close it. */
async function phoneSheet(
  page: Page,
  tag: string,
  label: string,
  open: () => Promise<unknown>,
  root: string
) {
  await attempt(page, `[${tag}] ${label}`, async () => {
    await open();
    await page.locator(root).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1200);
    const box = await page.locator(root).first().boundingBox();
    const view = page.viewportSize()!;
    if (box && (box.x < -1 || box.x + box.width > view.width + 1)) {
      problems.push(
        `[${tag}] ${label}: sheet ${Math.round(box.x)}..${Math.round(box.x + box.width)} wider than ${view.width}`
      );
    }
    await phoneCheck(page, tag, label, root);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
  });
}

async function phoneStates(page: Page, tag: string) {
  await go(page, '/m/scene?character=cast-mara');
  await page.locator('[data-testid="scene-phone"]').waitFor({ timeout: 120_000 });
  // The Cast and scenes arrive with the server's settings sync.
  await page
    .locator('[data-testid="scene-shot"], [data-testid="scene-empty"]')
    .first()
    .waitFor({ timeout: 60_000 });
  await page.waitForTimeout(3000);
  const names = await page
    .locator('[data-testid^="scene-list-item-"][role=radio]')
    .allTextContents();
  log(`[${tag}] scenes from the server:`, names.map(t => t.trim()).join(' / '));
  await phoneCheck(page, tag, 'page');
  await shot(page, `${tag}-viewport`, false);
  // The action bar stays in reach while scrolling.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
  await page.waitForTimeout(500);
  const bar = await page
    .getByTestId('scene-action-bar')
    .boundingBox()
    .catch(() => null);
  const view = page.viewportSize()!;
  if (!bar || bar.y + bar.height > view.height + 1 || bar.y < 0) {
    problems.push(`[${tag}] action bar not in view mid-scroll (${JSON.stringify(bar)})`);
  } else {
    log(
      `[${tag}] action bar at ${Math.round(bar.y)}..${Math.round(bar.y + bar.height)} of ${view.height}`
    );
  }
  await shot(page, `${tag}-scrolled`, false);
  await page.evaluate(() => window.scrollTo(0, 0));
  // The take strip swipes.
  await attempt(page, `[${tag}] take strip`, async () => {
    const strip = page.getByTestId('scene-take-list');
    const info = await strip.evaluate(el => ({
      sw: el.scrollWidth,
      cw: el.clientWidth,
      ox: getComputedStyle(el).overflowX,
    }));
    log(`[${tag}] take strip`, JSON.stringify(info));
  });
  const sheetRoot = '[role="dialog"]';
  await phoneSheet(
    page,
    tag,
    'sheet-shot',
    () => page.getByTestId('scene-edit-shot').tap(),
    sheetRoot
  );
  await phoneSheet(
    page,
    tag,
    'sheet-mood',
    () => page.getByTestId('scene-edit-mood').tap(),
    sheetRoot
  );
  await phoneSheet(
    page,
    tag,
    'sheet-engine',
    () => page.getByTestId('scene-edit-engine').tap(),
    sheetRoot
  );
  await phoneSheet(
    page,
    tag,
    'sheet-send',
    () => page.getByTestId('scene-send-day').tap(),
    sheetRoot
  );
  await phoneSheet(
    page,
    tag,
    'sheet-setup',
    () => page.getByTestId('day-setup-chip').first().tap(),
    sheetRoot
  );
  await phoneSheet(
    page,
    tag,
    'sheet-animate',
    () => page.getByTestId('scene-animate').tap(),
    sheetRoot
  );
  await phoneSheet(
    page,
    tag,
    'sheet-moves',
    () => page.getByTestId('scene-copy-moves').tap(),
    sheetRoot
  );
  if (process.env.SCENE_PHONE_DEEP !== '0' && tag.startsWith('390')) {
    // The clothing sheet over the shot sheet; the 3D pose editor by touch; the Director.
    await attempt(page, `[${tag}] clothing over shot`, async () => {
      await page.getByTestId('scene-edit-shot').tap();
      await page.getByTestId('day-slot-clothing').getByRole('button').first().tap();
      await page.getByTestId('day-clothing').waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1000);
      await phoneCheck(page, tag, 'sheet-clothing', '[role="dialog"]:last-of-type');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
    });
    await attempt(page, `[${tag}] pose editor 3D by touch`, async () => {
      if (
        !(await page
          .getByTestId('scene-editor')
          .isVisible()
          .catch(() => false))
      ) {
        await page.getByTestId('scene-edit-shot').tap();
      }
      await page.getByTestId('day-slot-pose-preview-edit').tap();
      await page.getByTestId('day-slot-pose-preview-editor').waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      const mode3d = page.getByTestId('day-slot-pose-preview-mode-3d');
      if (await mode3d.isVisible().catch(() => false)) await mode3d.tap();
      await page.waitForTimeout(2500);
      await phoneCheck(page, tag, 'pose-editor', '[role="dialog"]');
      const canvas = page.locator('[data-testid="day-slot-pose-preview-editor"] canvas').first();
      const box = await canvas.boundingBox();
      if (box) {
        // One finger drags (orbit / a handle); the editor must take it (touch-action none).
        const touchAction = await canvas.evaluate(el => getComputedStyle(el).touchAction);
        log(
          `[${tag}] 3D canvas ${Math.round(box.width)}×${Math.round(box.height)} touch-action ${touchAction}`
        );
        const cdp = await page.context().newCDPSession(page);
        const x = box.x + box.width * 0.3;
        const y = box.y + box.height * 0.5;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let i = 1; i <= 8; i += 1) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: x + i * 12, y }],
          });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        // Two-finger pinch.
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [
            { x: cx - 30, y: cy, id: 1 },
            { x: cx + 30, y: cy, id: 2 },
          ],
        });
        for (let i = 1; i <= 6; i += 1) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [
              { x: cx - 30 - i * 8, y: cy, id: 1 },
              { x: cx + 30 + i * 8, y: cy, id: 2 },
            ],
          });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(800);
        await shot(page, `${tag}-pose-editor-after-touch`, false);
      }
      const discard = page.getByTestId('day-slot-pose-preview-discard');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      if (await discard.isVisible().catch(() => false)) await discard.tap();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
    });
    await attempt(page, `[${tag}] director by touch`, async () => {
      await page.getByTestId('scene-director').tap();
      const sheet = page.getByTestId('scene-director-sheet');
      await sheet.waitFor({ timeout: 60_000 });
      await page.waitForTimeout(4000);
      await phoneCheck(page, tag, 'director', '[data-testid="scene-director-sheet"]');
      const canvas = sheet.locator('canvas').first();
      const box = await canvas.boundingBox();
      if (box) {
        const touchAction = await canvas.evaluate(el => getComputedStyle(el).touchAction);
        log(
          `[${tag}] director canvas ${Math.round(box.width)}×${Math.round(box.height)} touch-action ${touchAction}`
        );
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      }
      await page.getByTestId('scene-director-sheet-cancel').tap();
    });
  }
}

/** Import one Cast file (the Cast page's Import) and wait for it to open. */
async function importCast(page: Page, name: string) {
  await go(page, '/characters');
  await page.getByTestId('cast-import-input').waitFor({ state: 'attached', timeout: 120_000 });
  // Hydrated first: the input is in the server HTML before React listens to it.
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(3000);
  await page.getByTestId('cast-import-input').setInputFiles(join(CASTS, name));
  const castName = name.split('.')[0]!;
  // Imported → the Cast's page opens; a picture problem leaves a note on this one.
  for (let i = 0; i < 90; i += 1) {
    if (!new URL(page.url()).pathname.endsWith('/characters')) break;
    const said = await page
      .locator('[data-testid="cast-import-note"], [role="alert"]')
      .allTextContents()
      .catch(() => []);
    if (said.join('').trim()) {
      log(name, 'said:', said.join(' | '));
      break;
    }
    await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(4000);
  log(name, '→', page.url());
  await shot(page, `import-${castName}`);
}

// M6 V2: the script-to-film run's Cast and script.
// The test film's lead (scripts/testfilm/shots.json) when the testfilm phase runs.
const V2_CAST = process.env.SCENE_CAST ?? (TESTFILM ? 'cast-testfilm-juno' : 'cast-mara');
const V2_SCRIPT = [
  "Title: Mara's Day",
  '',
  'INT. KITCHEN - MORNING',
  '',
  'Mara pours coffee by the window, still half asleep.',
  '',
  'MARA',
  'Coffee first.',
  '',
  'INT. OFFICE - DAY',
  '',
  'Mara works at her desk, sleeves rolled up.',
  '',
  'EXT. ROOFTOP - NIGHT',
  '',
  'Mara looks out over the city lights.',
  '',
].join('\n');
const V2_SCENES = ['int-kitchen-morning', 'int-office-day', 'ext-rooftop-night'];

type V2Shot = { id: string; sceneId: string; purpose: string; madeSceneId?: string };
type V2Scene = { id: string; castId: string; name: string; takes: unknown[]; keptTakeId?: string };
type V2Run = {
  state?: string;
  stopReason?: string;
  current?: unknown;
  outcomes?: Record<string, string>;
  attempts?: Record<string, number>;
  flagged?: Record<string, string>;
  log?: Array<{ at: number; event: string; sceneId?: string; promptId?: string; note?: string }>;
};

type StoredScript = { id: string; castId: string; name: string; shots?: V2Shot[] };

/**
 * The scripts as stored: their own browser key since M6 V6 (day/scene-script-store.ts), or the
 * Scene settings on an install from before it.
 */
async function storedScripts(page: Page): Promise<StoredScript[]> {
  const own = await page.evaluate(
    () =>
      new Promise<unknown>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve(null);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('castcut-scene-scripts-v1');
          get.onsuccess = () => {
            db.close();
            resolve((get.result as { value?: unknown } | undefined)?.value ?? null);
          };
          get.onerror = () => resolve(null);
        };
      })
  );
  const scripts = (own as { scripts?: StoredScript[] } | null)?.scripts;
  if (scripts?.length) return scripts;
  const scene = (await toolSettings(page)).scene as { scripts?: StoredScript[] } | undefined;
  return scene?.scripts ?? [];
}

// Part 19: the episode (EPISODE_* overrides).
const EP_PARTNER = process.env.EPISODE_PARTNER ?? '';
const EP_LEAD_NAME = process.env.EPISODE_LEAD_NAME ?? 'Lena';
const EP_PARTNER_NAME = process.env.EPISODE_PARTNER_NAME ?? 'Rob';
const EP_MINUTES = Number(process.env.EPISODE_MINUTES ?? 30);
const EP_TONE = process.env.EPISODE_TONE ?? 'warm comedy-drama';
const EP_REDO = Number(process.env.EPISODE_REDO ?? 1);
const EP_HOURS = Number(process.env.EPISODE_HOURS ?? 16);
const EP_PREMISE =
  process.env.EPISODE_PREMISE ??
  'Lena inherits her late aunt’s run-down seaside café and has one summer to make it pay. Rob, the fisherman who supplies the kitchen and never says more than he must, turns out to know more about her aunt than he lets on.';

/** The Scene page's More section (the scripts and the run live in it), opened. */
/** Scripts and Locations have their own page (/script, 2026-11-08): on Scene, go there. */
async function openMore(page: Page) {
  const url = new URL(page.url());
  if (url.pathname !== '/scene') return;
  url.pathname = '/script';
  await go(page, `${url.pathname}${url.search}`);
}

/**
 * The run's panel after Prepare a run: on Script itself now; on an older build, behind a link to
 * Scene (script-open-run).
 */
async function toRunOnScene(page: Page) {
  const panel = page.getByTestId('scene-run');
  const link = page.getByTestId('script-open-run');
  await Promise.race([panel.waitFor({ timeout: 60_000 }), link.waitFor({ timeout: 60_000 })]).catch(
    () => undefined
  );
  if (await panel.isVisible().catch(() => false)) return;
  await link.click({ timeout: 60_000 });
  await page.waitForURL(/\/scene\?/, { timeout: 60_000 });
  await panel.waitFor({ timeout: 60_000 });
}

/** What Animate renders on (Video → dayClips: h3, wan or ltx), then the Scene page open again. */
async function setClipEngine(page: Page, clipEngine: string | undefined) {
  if (clipEngine) {
    // Video → dayClips, the setting the Animate sheet's engine picker writes — written with no
    // app page open (it would write its own copy back), then the Scene opened again.
    await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
    const set = await page.evaluate(
      engine =>
        new Promise<string>((resolve, reject) => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const store = db.transaction('kv', 'readwrite').objectStore('kv');
            const get = store.get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              const record = get.result as {
                value: { tools: Record<string, Record<string, unknown>>; updatedAt?: number };
              };
              record.value.tools.video = {
                ...(record.value.tools.video ?? {}),
                dayClips: engine,
              };
              record.value.updatedAt = Date.now();
              const put = store.put(record);
              put.onsuccess = () => {
                db.close();
                resolve(String(record.value.tools.video.dayClips));
              };
              put.onerror = () => reject(put.error);
            };
          };
        }),
      clipEngine
    );
    log('clips on:', set);
    await openScene(page, V2_CAST);
  }
}

async function v2Script(page: Page) {
  return (await storedScripts(page)).find(entry => entry.castId === V2_CAST);
}

async function v2Scenes(page: Page): Promise<V2Scene[]> {
  const scene = (await toolSettings(page)).scene as { scenes?: V2Scene[] } | undefined;
  return (scene?.scenes ?? []).filter(entry => entry.castId === V2_CAST);
}

/** Wait until the stored run matches `done`, logging its state as it changes. */
async function waitForRun(page: Page, done: (run: V2Run) => boolean, minutes: number) {
  const until = Date.now() + minutes * 60_000;
  let last = '';
  while (Date.now() < until) {
    const run =
      ((await toolSettings(page).catch(() => ({}))) as { scene?: { run?: V2Run } }).scene?.run ??
      {};
    const now = `${run.state} ${JSON.stringify(run.outcomes ?? {})}`;
    if (now !== last) {
      log('run:', now);
      last = now;
    }
    if (done(run)) return run;
    await page.waitForTimeout(3000);
  }
  throw new Error(`run: not there within ${minutes} min (${last})`);
}

// M6 V3: the consistency set. Per Cast, one script: five scenes rendered once on each Day still
// engine (same outfit throughout, so the engine is what changes), then pairs of scenes at the
// same place and time — rendered once — with the outfit changed or not, for Cut's rules.
const V3_CASTS = (process.env.SCENE_V3_CASTS ?? 'cast-mara,cast-lena').split(',');
const V3_ENGINES = ['qwen-image-2.1', 'rapid-aio', 'qwen-edit-2511'] as const;
type V3Engine = (typeof V3_ENGINES)[number];
const V3_OUTFIT = 'outfit-wide-leg-mint-shirt-dress';
const V3_CHANGED = 'outfit-tailored-ink-mechanic-coveralls';
const V3_SCENES = [
  ['INT. KITCHEN - MORNING', 'pours coffee by the window.'],
  ['INT. OFFICE - DAY', 'types at a desk, a laptop open.'],
  ['EXT. PARK - AFTERNOON', 'walks along a tree-lined path.'],
  ['INT. BAR - EVENING', 'sits at the counter with a drink.'],
  ['EXT. ROOFTOP - NIGHT', 'looks out over the city lights.'],
] as const;
/** Pairs: two scenes at one place and time; `changed` dresses the second differently. */
const V3_PAIRS: Record<
  string,
  Array<{ heading: string; actions: [string, string]; changed: boolean }>
> = {
  'cast-mara': [
    {
      heading: 'INT. CAFE - DAY',
      actions: ['reads a book at a corner table.', 'sips a latte by the window.'],
      changed: true,
    },
    {
      heading: 'INT. GYM - MORNING',
      actions: ['stretches on a mat.', 'drinks from a water bottle.'],
      changed: false,
    },
    {
      heading: 'INT. LIBRARY - EVENING',
      actions: ['browses a shelf of books.', 'writes in a notebook at a long table.'],
      changed: true,
    },
  ],
  'cast-lena': [
    {
      heading: 'INT. CAFE - DAY',
      actions: ['reads a book at a corner table.', 'sips a latte by the window.'],
      changed: true,
    },
    {
      heading: 'EXT. BEACH - EVENING',
      actions: ['walks along the shoreline.', 'sits on the sand watching the waves.'],
      changed: false,
    },
  ],
};

function v3Name(castId: string) {
  // An imported Cast (char-…) is named by SCENE_CAST_NAME: its id read as "Char-rp-cast-…".
  if (!castId.startsWith('cast-') && process.env.SCENE_CAST_NAME)
    return process.env.SCENE_CAST_NAME;
  const name = castId.replace(/^cast-/, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * A Scene's "Engine for this shot", picked in its own editor as a player would ('' = the
 * short's). Writing it into IndexedDB under the page lost it to the app's synced settings:
 * castcut-s12 pinned 2511 and rendered 2.1, 25 of 25.
 */
async function pinSceneEngine(page: Page, castId: string, sceneId: string, engine: string) {
  await go(page, `/scene?character=${castId}&scene=${sceneId}`);
  const select = page.getByTestId('day-slot-engine').locator('select');
  await select.waitFor({ timeout: 60_000 });
  await attempt(page, `${sceneId}: engine ${engine || "the short's"}`, async () => {
    await select.selectOption(engine);
    await page.waitForTimeout(1500);
    if ((await select.inputValue()) !== engine) throw new Error(await select.inputValue());
  });
}

/**
 * The episode kept as a script, its lead's and partner's parts said to be the Cast, and the
 * recurring parts made Cast members (Make … Cast) — after `episode` writes or imports it.
 */
async function episodeKeepAndCast(page: Page) {
  await page.getByTestId('script-keep').click();
  await page.getByTestId('script-reading').waitFor({ timeout: 60_000 });
  // Who's who: the lead's and the partner's parts; everyone else stays a stranger.
  const parts = await page
    .locator('[data-testid^="script-speaker-"][data-status]')
    .evaluateAll(list =>
      list.map(el => (el as HTMLElement).dataset.testid!.replace('script-speaker-', ''))
    );
  log('speaking parts:', parts.join(', '));
  for (const [castId, name] of [
    [V2_CAST, EP_LEAD_NAME],
    [EP_PARTNER, EP_PARTNER_NAME],
  ] as const) {
    const part = parts.find(entry => entry.toUpperCase() === name.toUpperCase());
    // No Cast member for them yet (EPISODE_PARTNER unset): Make … Cast below makes them.
    if (!castId) continue;
    if (!part) {
      log('no speaking part named', name);
      continue;
    }
    await attempt(page, `${part} is the Cast`, async () => {
      const row = page.getByTestId(`script-speaker-${part}`);
      const confirm = page.getByTestId(`script-speaker-confirm-${part}`);
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
      else await row.getByRole('combobox').selectOption(castId);
      await page.waitForTimeout(800);
    });
  }
  // The recurring minor parts as Cast members, plates and all (script-new-cast.ts), so their
  // shots show them — EPISODE_NEW_CAST=0 leaves them strangers.
  const make = page.getByTestId('script-make-cast');
  if (process.env.EPISODE_NEW_CAST !== '0' && (await make.isEnabled().catch(() => false))) {
    await attempt(page, 'recurring parts made Cast', async () => {
      log('making Cast:', (await page.getByTestId('script-recurring').textContent())?.trim());
      const started = Date.now();
      await make.click();
      // One plate at a time; each waits for its render.
      await page
        .getByTestId('script-prepare-note')
        .filter({ hasText: /Cast now|Not cast/ })
        .waitFor({ timeout: 90 * 60_000 });
      log(
        (await page.getByTestId('script-prepare-note').textContent())?.trim(),
        'in',
        Math.round((Date.now() - started) / 60_000),
        'min'
      );
    });
  }
  await shot(page, 'episode-kept');
}

function v3ScriptText(castId: string) {
  const name = v3Name(castId);
  const lines = [`Title: ${name} consistency set`, ''];
  for (const [heading, action] of V3_SCENES) lines.push(heading, '', `${name} ${action}`, '');
  for (const pair of V3_PAIRS[castId] ?? [])
    for (const action of pair.actions) lines.push(pair.heading, '', `${name} ${action}`, '');
  return lines.join('\n');
}

async function v3Script(page: Page, castId: string) {
  const mine = (await storedScripts(page)).filter(
    entry => entry.castId === castId && /consistency/.test(entry.name)
  );
  return mine.find(entry => entry.shots?.length) ?? mine[0];
}

/** Extra copies of the Cast's consistency script with no shots (a repeated import): deleted. */
async function v3DropDuplicates(page: Page, castId: string) {
  const keep = await v3Script(page, castId);
  const extra = (await storedScripts(page)).filter(
    entry => entry.castId === castId && /consistency/.test(entry.name) && entry.id !== keep?.id
  );
  for (const script of extra) {
    await page.getByTestId(`script-open-${script.id}`).click({ timeout: 60_000 });
    await page.waitForTimeout(1000);
    // Only the copy with no shots: its Prepare is off (the real one's is on).
    if (await page.getByTestId('script-prepare-run').isEnabled()) {
      throw new Error(`the open script has shots — not deleting ${script.id}`);
    }
    await page.getByTestId('script-delete').click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    if (await dialog.isVisible({ timeout: 3000 }).catch(() => false)) {
      await dialog
        .getByRole('button', { name: /delete/i })
        .last()
        .click();
    }
    await page.waitForTimeout(1500);
    log(castId, 'deleted duplicate script', script.id);
  }
}

/**
 * The Cast's script Scenes in script order, each with its role: one of the five (`eval`), or the
 * first or second of a pair (and whether the pair changes outfit).
 */
async function v3Scenes(page: Page, castId: string) {
  const script = await v3Script(page, castId);
  if (!script) throw new Error(`no consistency script for ${castId} — run v3script first`);
  const scenes =
    (
      (await toolSettings(page)).scene as {
        scenes?: Array<
          V2Scene & {
            fromScript?: { scriptId: string; sceneId: string };
            slot: Record<string, unknown>;
          }
        >;
      }
    )?.scenes ?? [];
  const pairs = V3_PAIRS[castId] ?? [];
  const order = (script.shots ?? []).map(shot => shot.madeSceneId).filter(Boolean) as string[];
  return order.flatMap((id, index) => {
    const scene = scenes.find(entry => entry.id === id);
    if (!scene) return [];
    const pairIndex = index - V3_SCENES.length;
    const pair = pairIndex >= 0 ? pairs[Math.floor(pairIndex / 2)] : undefined;
    return [
      {
        scene,
        role: pair ? (pairIndex % 2 ? 'pair-second' : 'pair-first') : 'eval',
        changed: pair?.changed ?? false,
      } as const,
    ];
  });
}

/**
 * Merge `slots[sceneId]` into those stored Scenes' slots, off the app's pages (a same-origin page
 * that isn't the app), so no open page writes its own copy back over them. Their times move on,
 * so they win any merge.
 */
async function patchSceneSlots(page: Page, slots: Record<string, Record<string, unknown>>) {
  await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
  return page.evaluate(
    patch =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const store = db.transaction('kv', 'readwrite').objectStore('kv');
          const get = store.get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            const record = get.result as {
              value: {
                tools: {
                  scene?: {
                    scenes?: Array<{ id: string; slot: object }>;
                    activeSceneId?: string;
                    slots?: object[];
                  };
                };
                updatedAt?: number;
              };
            };
            const scene = record.value.tools.scene;
            if (!scene?.scenes) return reject(new Error('no stored Scenes'));
            const now = Date.now();
            let changed = 0;
            scene.scenes = scene.scenes.map((entry, index) => {
              const slot = patch[entry.id];
              if (!slot) return entry;
              changed += 1;
              return { ...entry, slot: { ...entry.slot, ...slot }, updatedAt: now + index };
            });
            // The open Scene's slot is also the page's working slot, which would win back.
            const open = scene.activeSceneId ? patch[scene.activeSceneId] : undefined;
            if (open && scene.slots?.[0]) scene.slots[0] = { ...scene.slots[0], ...open };
            if (typeof record.value.updatedAt === 'number') record.value.updatedAt = now;
            const put = store.put(record);
            put.onsuccess = () => {
              db.close();
              resolve(changed);
            };
            put.onerror = () => reject(put.error);
          };
        };
      }),
    slots
  );
}

type V3Take = {
  castId: string;
  sceneId: string;
  scene: string;
  role: string;
  /** M8 T7: how its place was given — none (words), a location's words, or its words and photo. */
  variant?: string;
  changed?: boolean;
  engine: string;
  outfit?: string;
  takeId: string;
  promptId: string;
  at: string;
};

/** The set's takes (v3-takes.json) with their Gallery entries, the Scenes and the Cast plates. */
/** PROMPT_API_TOKEN, from the environment or .env.local. */
function apiToken() {
  if (process.env.PROMPT_API_TOKEN) return process.env.PROMPT_API_TOKEN;
  const file = join(import.meta.dirname, '..', '.env.local');
  if (!existsSync(file)) return '';
  return (
    readFileSync(file, 'utf8')
      .match(/^PROMPT_API_TOKEN=(.*)$/m)?.[1]
      ?.trim() ?? ''
  );
}

/**
 * The app's API token as a Bearer header, when there is one. With PROMPT_API_TOKEN set, the proxy
 * turns away a request that is neither same-origin nor carries the token: `page.request` and Node's
 * fetch send no Sec-Fetch-Site, so each call to the app from here sends this (with the profile's
 * sign-in cookie, which `page.request` shares, for the user).
 */
function appAuth(): Record<string, string> {
  const token = apiToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function v3Stored(page: Page) {
  const takes = JSON.parse(readFileSync(join(OUT, 'v3-takes.json'), 'utf8')) as V3Take[];
  await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
  const stored = await page.evaluate(
    () =>
      new Promise<{ entries: unknown[]; tools: unknown; characters: unknown }>(
        (resolve, reject) => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction(['galleryEntries', 'kv'], 'readonly');
            const all = tx.objectStore('galleryEntries').getAll();
            const tools = tx.objectStore('kv').get('comfy-prompt-tool-settings-tools-v1');
            const cast = tx.objectStore('kv').get('comfy-prompt-characters-v1');
            tx.oncomplete = () => {
              db.close();
              resolve({
                entries: all.result as unknown[],
                tools: (tools.result as { value?: { tools?: unknown } } | undefined)?.value?.tools,
                characters: (cast.result as { value?: unknown } | undefined)?.value,
              });
            };
          };
        }
      )
  );
  const byPrompt = new Map(
    (stored.entries as ComfyGalleryEntry[]).map(entry => [entry.promptId, entry])
  );
  type Stored = V2Scene & {
    slot: { wardrobeId?: string };
    takes: Array<{ id: string; promptId?: string; imageUrl: string }>;
  };
  const all = ((stored.tools as { scene?: { scenes?: Stored[] } })?.scene?.scenes ??
    []) as Stored[];
  const scenes = V3_CASTS.flatMap(castId => {
    const ids = new Set(takes.filter(take => take.castId === castId).map(take => take.sceneId));
    return all.filter(
      scene => scene.castId === castId && (ids.has(scene.id) || scene.takes.length)
    );
  });
  // Each Cast's plate (its active look's), for comparing faces.
  const plates: Record<string, string> = {};
  const characters =
    (stored.characters as { characters?: Array<{ id: string }> } | undefined)?.characters ?? [];
  for (const character of characters) {
    const url = JSON.stringify(character).match(/\/api\/gallery\/media\/cast-plate-[^"?\\]+/)?.[0];
    if (url && V3_CASTS.includes(character.id)) plates[character.id] = url;
  }
  return { takes, byPrompt, scenes, plates };
}

/**
 * M8 T7: the pairs' places as location records — one fixed look each. Mara's are words only; Lena's
 * also get a picture of the empty place (`photo`), rendered here on Qwen-Image 2.1.
 */
const V3_PLACE_LOOKS: Record<string, { name: string; look: string; photo: boolean }> = {
  'cast-mara:CAFE': {
    name: 'Corner café',
    look: 'green subway-tiled counter, a brass espresso machine, a chalkboard menu on a red-brick wall, round white marble tables, bentwood chairs, a big front window with gold lettering',
    photo: false,
  },
  'cast-mara:GYM': {
    name: 'Boutique gym',
    look: 'black rubber floor, one mirrored wall, a rack of chrome dumbbells, white-painted brick, a row of wooden plyo boxes',
    photo: false,
  },
  'cast-mara:LIBRARY': {
    name: 'Old library',
    look: "tall dark-oak bookshelves, a long oak reading table with green banker's lamps, a tall arched window, a worn red runner on a parquet floor",
    photo: false,
  },
  'cast-lena:CAFE': {
    name: 'Harbour café',
    look: 'pale blue wooden counter, a copper espresso machine, open shelves of white cups, small square oak tables, rattan chairs, a window onto boats in a harbour',
    photo: true,
  },
  'cast-lena:BEACH': {
    name: 'Rocky cove beach',
    look: 'pale sand, a weathered blue wooden lifeguard tower, dark rocks on the left, a long wooden pier in the distance',
    photo: true,
  },
};

/** A picture of an empty place on Qwen-Image 2.1 (ComfyUI direct): its uploaded input name. */
async function renderEmptyPlace(page: Page, name: string, look: string, outdoors: boolean) {
  const comfy = process.env.SCENE_COMFY ?? 'http://127.0.0.1:8188';
  const prompt = `A wide photograph of ${name}, ${outdoors ? 'outdoors' : 'indoors'}: ${look}. Empty — no people anywhere. Eye-level, natural light, sharp, realistic.`;
  const graph = {
    '1': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
        weight_dtype: 'default',
      },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: 'qwen3vl_8b_int8_convrot.safetensors',
        type: 'qwen_image',
        device: 'default',
      },
    },
    '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
    '4': {
      class_type: 'QwenImage21Cache',
      inputs: { model: ['1', 0], device: 'auto', dtype: 'default' },
    },
    '5': {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['2', 0],
        vae: ['3', 0],
        prompt,
        negative_prompt: 'people, person, woman, man, crowd',
        resolution: 1280,
      },
    },
    '6': { class_type: 'EmptyLatentImage', inputs: { width: 1472, height: 1104, batch_size: 1 } },
    '7': { class_type: 'RandomNoise', inputs: { noise_seed: 424242 } },
    '8': { class_type: 'BasicGuider', inputs: { model: ['4', 0], conditioning: ['5', 0] } },
    '9': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'er_sde' } },
    '10': {
      class_type: 'ManualSigmas',
      inputs: {
        sigmas:
          '1.000000, 0.978453, 0.954180, 0.926626, 0.895080, 0.845148, 0.704534, 0.414568, 0.000000',
      },
    },
    '11': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['7', 0],
        guider: ['8', 0],
        sampler: ['9', 0],
        sigmas: ['10', 0],
        latent_image: ['6', 0],
      },
    },
    '12': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['3', 0] } },
    '13': {
      class_type: 'SaveImage',
      inputs: { images: ['12', 0], filename_prefix: 'CastcutT7/place' },
    },
  };
  const queued = (await (
    await page.request.post(`${comfy}/prompt`, { data: { prompt: graph } })
  ).json()) as {
    prompt_id?: string;
  };
  if (!queued.prompt_id) throw new Error(`ComfyUI refused the place render (${name})`);
  for (let tries = 0; tries < 180; tries += 1) {
    const history = (await (
      await page.request.get(`${comfy}/history/${queued.prompt_id}`)
    ).json()) as Record<
      string,
      {
        status?: { completed?: boolean };
        outputs?: Record<string, { images?: Array<{ filename: string; subfolder: string }> }>;
      }
    >;
    const entry = history[queued.prompt_id];
    const image = entry?.status?.completed
      ? Object.values(entry.outputs ?? {}).flatMap(output => output.images ?? [])[0]
      : undefined;
    if (image) {
      const picture = await page.request.get(
        `${comfy}/view?${new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: 'output' })}`
      );
      const upload = `t7-place-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
      const uploaded = await page.request.post(`${comfy}/upload/image`, {
        multipart: {
          image: { name: upload, mimeType: 'image/png', buffer: await picture.body() },
          overwrite: 'true',
        },
      });
      if (!uploaded.ok()) throw new Error(`upload failed (${name})`);
      return ((await uploaded.json()) as { name: string }).name;
    }
    await page.waitForTimeout(2000);
  }
  throw new Error(`the place render did not finish (${name})`);
}

/** M7 T5: Auto-review on for the open Scene page, as a person turns it on (Advanced). */
async function autoReviewOn(page: Page) {
  const toggle = page.getByTestId('day-auto-review');
  if (!(await toggle.isVisible().catch(() => false))) {
    await page.getByTestId('day-quality-advanced').click();
  }
  await toggle.waitFor({ timeout: 30_000 });
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await attempt(page, 'Auto-review is on', async () => {
    await page.waitForTimeout(800);
    if ((await toggle.getAttribute('aria-checked')) !== 'true') throw new Error('still off');
  });
}

/** Which of Auto-review's checks ran on a still: a pass is stored as an empty verdict. */
function autoReviewed(checks: ComfyGalleryEntry['playChecks']) {
  return ['outfitMiss', 'placeMiss', 'gestureMiss'].filter(key => checks && key in checks);
}

/**
 * Sign this profile in when the server asks for it (the sign-in-on pass), with the run's own
 * credentials, never logged. With a pass named, a server that does the other thing is an error.
 */
async function signIn(page: Page, pass?: TestFilmPass) {
  await go(page, '/queue');
  const asks = async () =>
    new URL(page.url()).pathname.startsWith('/login') ||
    (await page
      .getByRole('heading', { name: 'Sign in', exact: true })
      .isVisible({ timeout: 3000 })
      .catch(() => false));
  const asked = await asks();
  const mismatch = pass ? signInMismatch(pass, asked) : null;
  if (mismatch) throw new Error(mismatch);
  if (!asked) {
    log('sign-in: not asked (sign-in is off)');
    return;
  }
  const credentials = testFilmCredentials(process.env);
  if (!credentials)
    throw new Error('sign-in asked, and no SCENE_PASSWORD or PROMPT_ADMIN_PASSWORD');
  const token = apiToken();
  const response = await page.request.post(`${BASE}/api/auth/login`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    data: credentials,
  });
  // The status only: the body may echo what was sent.
  if (!response.ok()) throw new Error(`sign-in refused (${response.status()})`);
  await go(page, '/queue');
  if (await asks()) throw new Error('signed in, and the page still asks for a sign-in');
  log('sign-in: signed in as', credentials.username);
}

/** The run's plan lists only these Scenes (the rest left out): logs any it does not list. */
async function includeOnlyScenes(page: Page, sceneIds: readonly string[]) {
  const rows = page.locator('[data-testid^="scene-run-item-"]');
  await rows.first().waitFor({ timeout: 60_000 });
  const listed: string[] = [];
  for (let i = 0; i < (await rows.count()); i += 1) {
    const row = rows.nth(i);
    const id = ((await row.getAttribute('data-testid')) ?? '').replace('scene-run-item-', '');
    listed.push(id);
    const box = row.locator('input[type="checkbox"]');
    const want = sceneIds.includes(id);
    if ((await box.isChecked()) !== want) await box.setChecked(want);
  }
  const missing = sceneIds.filter(id => !listed.includes(id));
  if (missing.length) problems.push(`the run does not list ${missing.join(', ')}`);
  log('run: only', sceneIds.length, 'of', listed.length, 'Shots');
}

/** A Cast member's plate: rendered from their description when they have none yet. */
async function ensurePlate(page: Page, castId: string) {
  await go(page, `/characters/${castId}`);
  const plate = page.getByTestId('cast-look-plate-preview');
  const empty = page.getByTestId('cast-look-plate-empty');
  await Promise.race([
    plate.waitFor({ timeout: 120_000 }),
    empty.waitFor({ timeout: 120_000 }),
  ]).catch(() => undefined);
  if (await plate.isVisible().catch(() => false)) {
    log(castId, 'has a plate');
    return;
  }
  if (!(await empty.isVisible().catch(() => false))) throw new Error(`${castId}: no plate section`);
  const started = Date.now();
  await empty.locator('button[data-testid="cast-look-generate"]').click({ timeout: 60_000 });
  // A plate that could not be queued says so at once: fail then, not after 20 minutes.
  const refused = page.getByText(/Could not queue a plate/).first();
  await Promise.race([
    plate.waitFor({ timeout: 20 * 60_000 }),
    refused.waitFor({ timeout: 20 * 60_000 }),
  ]);
  if (!(await plate.isVisible().catch(() => false))) {
    throw new Error(`${castId}: ${(await refused.textContent())?.trim() ?? 'no plate'}`);
  }
  log(castId, 'plate rendered in', Math.round((Date.now() - started) / 1000), 's');
  await shot(page, `plate-${castId}`);
}

/**
 * The idle rule: the test film starts only on an idle ComfyUI (nothing running or waiting), so
 * it never queues behind, or ahead of, someone else's work. Checked once, before the first render.
 * A timed-out read (ComfyUI slow for a moment, e.g. during its asset scans) is tried again after
 * 30 s, up to 3 times, and each retry is a problem in the report. A read that never answers
 * still fails the step: "couldn't read" is never taken as idle.
 */
const IDLE_READ_RETRIES = 3;
const IDLE_READ_WAIT_MS = 30_000;
async function comfyIdle(page: Page) {
  let response: Awaited<ReturnType<Page['request']['get']>> | undefined;
  for (let attempt = 0; ; attempt++) {
    let failure: string;
    let timedOut: boolean;
    try {
      response = await page.request.get(`${BASE}/api/comfyui/engine-state`, {
        headers: appAuth(),
      });
      if (response.ok()) break;
      const body = await response.text().catch(() => '');
      timedOut = response.status() === 502 && /timeout|timed out/i.test(body);
      failure = `${response.status()}${body ? ` ${body.slice(0, 120)}` : ''}`;
    } catch (cause) {
      // The request itself didn't come back in time (Playwright's own timeout). A dropped or reset
      // connection to the app is not retried: it fails the step at once.
      failure = cause instanceof Error ? (cause.message.split('\n')[0] ?? '') : String(cause);
      timedOut = /timeout|timed out/i.test(failure);
    }
    if (!timedOut || attempt >= IDLE_READ_RETRIES) {
      throw new Error(
        `ComfyUI's queue could not be read (${failure})${attempt ? ` after ${attempt} retr${attempt === 1 ? 'y' : 'ies'}` : ''}`
      );
    }
    problems.push(
      `comfyui idle: reading ComfyUI's queue timed out (${failure}); retry ${attempt + 1} of ${IDLE_READ_RETRIES} in ${IDLE_READ_WAIT_MS / 1000} s`
    );
    log('ComfyUI queue read timed out:', failure, `— retry ${attempt + 1} in 30 s`);
    await page.waitForTimeout(IDLE_READ_WAIT_MS);
  }
  const state = (await response.json()) as { running?: unknown[]; pending?: unknown[] };
  const running = state.running?.length ?? 0;
  const waiting = state.pending?.length ?? 0;
  if (running || waiting) {
    throw new Error(
      `ComfyUI is busy (${running} running, ${waiting} waiting): run the test film when it is idle`
    );
  }
  log('ComfyUI idle');
}

/**
 * How far to trust each check, from the reviewed sets in docs/consistency (App-wide 5, PR 4):
 * measured as the reviewed-sets test does. A set that can't be read is left out and said.
 */
function reviewedTrust() {
  const dir = join(import.meta.dirname, '..', 'docs', 'consistency');
  const sets: TrustSet[] = [];
  const unreadable: string[] = [];
  // The pose set judges every take; t5 and v3 label the findings and the rejected takes only.
  for (const name of ['t5', 'v3', 'pose']) {
    try {
      const takes = JSON.parse(
        readFileSync(join(dir, `${name}-set.json`), 'utf8')
      ) as ReviewedTake[];
      const labels = JSON.parse(
        readFileSync(join(dir, `${name}-labels.json`), 'utf8')
      ) as ReviewedLabels;
      sets.push({
        name,
        measure: measureReviewedSet(takes, labels),
        ...(name === 'pose' ? { everyTakeJudged: true } : {}),
      });
    } catch (cause) {
      unreadable.push(name);
      problems.push(`tfreport: reviewed set ${name} not read (${String(cause).slice(0, 80)})`);
    }
  }
  return checkTrustLines(sets, { pose: POSE_TRUST_NOTE }, unreadable);
}

/**
 * The server run's takes, polled by the page (#216): it registers each in its Gallery and asks
 * ComfyUI for its picture. Leaving the page aborts those polls, and a test build
 * (NEXT_PUBLIC_PLAYWRIGHT=1) doesn't resume them on the next load, so the takes would stay
 * "Queueing…" for good. Wait here until every take of the run's Scenes is in the page's Gallery
 * and done (completed or error): 3 minutes at most, then a problem that says which case it was.
 */
async function galleryPolled(page: Page, sceneIds: readonly string[]) {
  if (!sceneIds.length) {
    problems.push("testfilm: no Shots from the run to check in the page's Gallery");
    return;
  }
  type Read = { expected: number; done: number; pending: number } | null;
  const read = (): Promise<Read> =>
    Promise.race([
      page
        .evaluate(
          ids =>
            new Promise<Read>(resolve => {
              try {
                const request = indexedDB.open('comfy-prompt-studio-v1');
                request.onerror = () => resolve(null);
                request.onsuccess = () => {
                  try {
                    const tx = request.result.transaction(['galleryEntries', 'kv'], 'readonly');
                    const all = tx.objectStore('galleryEntries').getAll();
                    const tools = tx.objectStore('kv').get('comfy-prompt-tool-settings-tools-v1');
                    tx.onerror = () => resolve(null);
                    tx.oncomplete = () => {
                      request.result.close();
                      type Tools = { value?: { tools?: { scene?: { scenes?: unknown[] } } } };
                      const scenes = ((tools.result as Tools | undefined)?.value?.tools?.scene
                        ?.scenes ?? []) as Array<{
                        id: string;
                        takes?: Array<{ promptId?: string }>;
                      }>;
                      const wanted = scenes
                        .filter(scene => ids.includes(scene.id))
                        .flatMap(scene => (scene.takes ?? []).map(take => take.promptId))
                        .filter((id): id is string => Boolean(id));
                      const status = new Map(
                        (all.result as Array<{ promptId?: string; status?: string }>).map(e => [
                          e.promptId,
                          e.status,
                        ])
                      );
                      const done = wanted.filter(id =>
                        ['completed', 'error'].includes(status.get(id) ?? '')
                      ).length;
                      resolve({ expected: wanted.length, done, pending: wanted.length - done });
                    };
                  } catch {
                    resolve(null);
                  }
                };
              } catch {
                resolve(null);
              }
            }),
          [...sceneIds]
        )
        .catch(() => null),
      new Promise<Read>(resolve => setTimeout(() => resolve(null), 10_000)),
    ]);
  const started = Date.now();
  let last: Read = null;
  while (Date.now() - started < 180_000) {
    last = await read();
    if (last && last.expected >= sceneIds.length && last.pending === 0) {
      const seconds = Math.round((Date.now() - started) / 1000);
      log(`the page polled the run's ${last.done} takes in`, seconds, 's');
      return;
    }
    await page.waitForTimeout(3000);
  }
  problems.push(
    last
      ? `testfilm: ${last.pending} of the run's ${last.expected} takes still not done in the page's Gallery after 3 min (expected at least ${sceneIds.length})`
      : "testfilm: could not read the page's Gallery to see the run's takes"
  );
}

/** The fixed script imported on the lead's Script page, kept, each speaking part its Cast. */
async function importTestFilmScript(page: Page, list: TestFilmShotList) {
  await go(page, `/script?character=${V2_CAST}`);
  await page.getByTestId('script-import').first().click({ timeout: 60_000 });
  await page
    .getByTestId('script-import-text')
    .fill(readFileSync(join(TESTFILM_DIR, 'script.fountain'), 'utf8'));
  await page.getByTestId('script-keep').click();
  await page.getByTestId('script-reading').waitFor({ timeout: 60_000 });
  const parts = await page
    .locator('[data-testid^="script-speaker-"][data-status]')
    .evaluateAll(rows =>
      rows.map(el => (el as HTMLElement).dataset.testid!.replace('script-speaker-', ''))
    );
  log('speaking parts:', parts.join(', '));
  for (const [cue, castId] of Object.entries(list.cast)) {
    const part = parts.find(entry => entry.toUpperCase() === cue);
    if (!part) throw new Error(`no speaking part ${cue}`);
    const confirm = page.getByTestId(`script-speaker-confirm-${part}`);
    const choice = page.getByTestId(`script-speaker-${part}`).getByRole('combobox');
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    else await choice.selectOption(castId);
    await page.waitForTimeout(800);
    // Confirm takes whoever the app suggested: it must be the fixture's Cast member.
    if ((await choice.inputValue().catch(() => '')) !== castId) {
      await choice.selectOption(castId).catch(() => undefined);
      await page.waitForTimeout(800);
      const now = await choice.inputValue().catch(() => '');
      if (now !== castId) throw new Error(`${cue} is cast as ${now || 'nobody'}, not ${castId}`);
    }
  }
  await shot(page, 'testfilm-script');
}

/** Each script scene's shots drafted by the rules (Draft shots, never the LLM): fixed. */
async function draftTestFilmShots(page: Page, scriptId: string) {
  await go(page, `/script?character=${V2_CAST}&script=${scriptId}`);
  await page.getByTestId('script-reading').waitFor({ timeout: 120_000 });
  // The scenes' <details> only: each scene also holds a script-scene-edit-<id> button.
  const ids = await page
    .locator('details[data-testid^="script-scene-"]')
    .evaluateAll(rows =>
      rows
        .map(el => (el as HTMLElement).dataset.testid!.replace('script-scene-', ''))
        .filter(id => !id.includes('-shot'))
    );
  for (const sceneId of ids) {
    const scene = page.getByTestId(`script-scene-${sceneId}`);
    if ((await scene.getAttribute('open')) === null) await scene.locator('summary').click();
    if (await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).count()) continue;
    await page.getByTestId(`script-shots-draft-${sceneId}`).click({ timeout: 30_000 });
    await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).first().waitFor();
  }
  await shot(page, 'testfilm-shots');
}

/** TESTFILM_STOP_AFTER reached: the pass ends there, as asked (not a failure). */
class StopAfter extends Error {
  constructor(readonly step: string) {
    super(`stopped after ${step}`);
  }
}

/** What the test film wrote down: its steps, the shot list check, and each shot's take. */
type TestFilmSummary = {
  pass: TestFilmPass;
  base: string;
  /** CASTCUT_TEST_SEED as this script saw it (the server's own must match: set both). */
  seed: string | null;
  startedAt: string;
  finishedAt?: string;
  /** What the clips rendered on (the clips step sets it). */
  clipEngine?: string;
  /** TESTFILM_STOP_AFTER: the step the pass stopped after (a dry run). */
  stoppedAfter?: string;
  steps: Array<{
    name: string;
    seconds: number;
    error?: string;
    skipped?: boolean;
    /** Problems noted during the step without stopping it. */
    problems?: string[];
  }>;
  shotDifferences: string[];
  /** Shots whose take the stills' run flagged (why), kept anyway by the keep step. */
  flagged: Record<string, string>;
  /** Shot checks Cut listed that the runner cut anyway past (one line each). */
  cutPast?: string[];
  shots: Array<{
    shotId: string;
    render: string;
    sceneId?: string;
    takeId?: string;
    imageUrl?: string;
    clipUrl?: string;
    chained?: boolean;
  }>;
};

type Phase = (ctx: BrowserContext, page: Page) => Promise<void>;

const STANDALONE = new Set(['phone', 'tablet', 'dock', 'sync']);

const phases: Record<string, Phase> = {
  /** Look at a page (SCENE_PATH): a screenshot and its test ids. */
  async look(_ctx, page) {
    await go(page, process.env.SCENE_PATH ?? '/');
    await page.waitForTimeout(Number(process.env.SCENE_WAIT ?? 8000));
    await shot(page, 'look');
    const ids = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid]')].map(el => el.getAttribute('data-testid'))
    );
    console.log([...new Set(ids)].join(' '));
  },
  /** Print what the Scene page has saved (the open scene, its takes, the card's still). */
  async dump(_ctx, page) {
    await openScene(page, process.env.SCENE_CAST ?? 'cast-mara');
    await page.waitForTimeout(4000);
    const tools = await toolSettings(page);
    const scene = (tools.scene ?? {}) as Record<string, unknown>;
    console.log('scene keys', Object.keys(scene).join(','));
    console.log('activeSceneId', scene.activeSceneId, 'stillsCharacterId', scene.stillsCharacterId);
    console.log('slots', JSON.stringify(scene.slots));
    for (const entry of (scene.scenes ?? []) as Array<Record<string, unknown>>) {
      console.log('saved slot', entry.name, JSON.stringify(entry.slot));
    }
    console.log('stills', JSON.stringify(scene.stills, null, 1)?.slice(0, 2500));
    for (const entry of (scene.scenes ?? []) as Array<Record<string, unknown>>) {
      console.log(
        'scene',
        entry.id,
        entry.castId,
        entry.name,
        'kept',
        entry.keptTakeId,
        'takes',
        JSON.stringify(entry.takes)?.slice(0, 600)
      );
    }
    const day = (tools.day ?? {}) as Record<string, unknown>;
    console.log('day stills', JSON.stringify(day.stills)?.slice(0, 800));
    await shot(page, 'dump');
  },

  /** The page's engine (the Engine chip's column): SCENE_MODEL, by its label. */
  async engine(_ctx, page) {
    await openScene(page, process.env.SCENE_CAST ?? 'cast-mara');
    await setEngine(page, process.env.SCENE_MODEL ?? 'Qwen-Image 2.1 Turbo (8-step)');
    await shot(page, 'engine');
  },

  /**
   * Scene 1's shot: evening, Everyday solo, setting + beat, a library pose, a close camera, an
   * outfit, Qwen-Image 2.1 Turbo.
   */
  async shot(_ctx, page) {
    await openScene(page, 'cast-mara');
    await page
      .locator('[data-testid^="scene-list-item-"]')
      .filter({ hasText: 'Shot 1' })
      .first()
      .click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 1');
    await setEngine(page, 'Qwen-Image 2.1 Turbo (8-step)');
    await attempt(page, 'time evening', async () => {
      await page.getByTestId('scene-time-evening').click();
      if ((await page.getByTestId('scene-time-evening').getAttribute('aria-checked')) !== 'true')
        throw new Error('not checked');
    });
    await attempt(page, 'mood everyday', () =>
      page.getByTestId('day-mood').selectOption('everyday')
    );
    await attempt(page, 'people solo', () => page.getByTestId('day-intimate-mix-solo').click());
    await attempt(page, 'setting + beat', async () => {
      await page.getByTestId('day-slot-location').fill('small kitchen with warm pendant lights');
      await page
        .getByTestId('day-slot-beat')
        .fill('stirring a pot of risotto at the stove, smiling over her shoulder');
      await page.getByTestId('day-slot-beat').blur();
    });
    await attempt(page, 'library pose', async () => {
      const select = page.getByTestId('day-slot-pose-preview-select');
      const options = await select
        .locator('option')
        .evaluateAll(list =>
          list.map(o => [(o as HTMLOptionElement).value, o.textContent?.trim() ?? ''])
        );
      log(
        'poses',
        options
          .slice(0, 40)
          .map(([v, t]) => `${v}=${t}`)
          .join(', ')
      );
      // A layout (a picked posture alone keeps the beat's layout — "Cooking" here).
      const pick = options.find(([v]) => v === 'cook') ?? options[1]!;
      await select.selectOption(pick[0]!);
      log('picked pose', pick);
    });
    await attempt(page, 'camera close', async () => {
      // A close shot: the still is reframed to it after it lands (shot-reframe).
      await page.getByTestId('day-slot-pose-preview-camera-shot').selectOption('head');
      await page.getByTestId('day-slot-pose-preview-camera-height').selectOption('eye');
    });
    await attempt(page, 'outfit', async () => {
      await page.getByTestId('day-slot-clothing').getByRole('button').first().click();
      const picker = page.getByTestId('day-clothing');
      await picker.waitFor({ timeout: 30_000 });
      await picker
        .getByTestId('day-footwear-auto')
        .click()
        .catch(() => undefined);
      await picker.getByPlaceholder(/Search kits/i).fill('sundress');
      await page.waitForTimeout(1500);
      await shot(page, 'clothing-search', false);
      const tiles = picker.locator('button:has(img)');
      log('kit tiles', await tiles.count());
      await tiles.first().click();
      await page.waitForTimeout(1000);
      await shot(page, 'clothing-picked', false);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      log('clothing:', (await page.getByTestId('day-slot-clothing').textContent())?.trim());
    });
    await page.waitForTimeout(1500);
    await shot(page, 'shot-set');
  },

  /** Takes: queue, wait, another; keep one, drop one, switch the shown one. */
  async takes(_ctx, page) {
    await openScene(page, 'cast-mara');
    const count = Number(process.env.SCENE_TAKES ?? 2);
    for (let i = 0; i < count; i += 1) {
      const before = (await sceneStill(page))?.promptId;
      const button = page.getByTestId('scene-queue-take');
      log(
        'queue button:',
        (await button.textContent())?.trim(),
        'disabled:',
        await button.isDisabled()
      );
      await button.click();
      const still = await waitForTake(page, before, `take${i + 1}`);
      await page.waitForTimeout(4000);
      log('landed', still.status, still.imageUrl);
      await shot(page, `take${i + 1}-landed`);
    }
    const takes = page.getByTestId('scene-take');
    log('takes listed:', await takes.count());
  },

  /** Show takes on the card, keep one, drop one; "Looks wrong · redo" from the card's ⋯. */
  async pick(_ctx, page) {
    await openScene(page, 'cast-mara');
    const takes = page.getByTestId('scene-take');
    const state = async () =>
      (
        await takes.evaluateAll(list =>
          list.map(
            el =>
              `${(el as HTMLElement).dataset.take?.slice(0, 6)}${(el as HTMLElement).dataset.kept === 'true' ? '★' : ''}${(el as HTMLElement).dataset.onCard === 'true' ? '▣' : ''}`
          )
        )
      ).join(' ');
    log('takes', await state());
    await attempt(page, 'show take 1', async () => {
      await page.getByTestId('scene-take-show-0').click();
      await page.waitForTimeout(800);
      if ((await takes.nth(0).getAttribute('data-on-card')) !== 'true')
        throw new Error(await state());
    });
    await attempt(page, 'keep take 2', async () => {
      await page.getByTestId('scene-take-keep-1').click();
      await page.waitForTimeout(800);
      if ((await takes.nth(1).getAttribute('data-kept')) !== 'true') throw new Error(await state());
      if ((await takes.nth(1).getAttribute('data-on-card')) !== 'true')
        throw new Error(`kept not on card: ${await state()}`);
    });
    const count = await takes.count();
    await attempt(page, 'drop the last take', async () => {
      await page.getByTestId(`scene-take-remove-${count - 1}`).click();
      await page.waitForTimeout(800);
      if ((await takes.count()) !== count - 1) throw new Error(await state());
    });
    log('takes', await state());
    await shot(page, 'picked');
    if (process.env.SCENE_REDO !== '0') {
      await attempt(page, 'looks wrong redo', async () => {
        const before = (await sceneStill(page))?.promptId;
        await page.getByTestId('day-progress-menu-evening').click();
        await page.waitForTimeout(800);
        await shot(page, 'card-menu', false);
        await page.getByTestId('day-progress-looks-wrong-evening').click();
        const still = await waitForTake(page, before, 'redo');
        log('redo landed', still.status, still.error ?? '');
        await page.waitForTimeout(4000);
        log('takes', await state());
        await shot(page, 'redo-landed');
      });
    }
    await reloadCheck(page);
  },

  /** Make it move from the kept take: Animate (real), Copy moves opens, the Director (real). */
  async move(_ctx, page) {
    await openScene(page, 'cast-mara');
    // Scene 1 has the kept take.
    await page
      .locator('[data-testid^="scene-list-item-"][role=radio]')
      .filter({ hasText: 'Shot 1' })
      .first()
      .click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 1');
    const which = (process.env.SCENE_MOVES ?? 'animate,moves,director').split(',');
    if (which.includes('animate')) {
      await attempt(page, 'animate', async () => {
        const before = (await sceneStill(page))?.clipPromptId;
        await page.getByTestId('scene-animate').click();
        await page.getByTestId('day-animate-sheet').waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        await shot(page, 'animate-sheet', false);
        await page.getByTestId('day-animate-submit').click();
        const still = await waitForClip(page, 'animate', before);
        log('clip', still.clipStatus, still.clipUrl);
        await page.waitForTimeout(3000);
        await shot(page, 'animate-landed');
        const kept = page.getByTestId('scene-kept-clip');
        log('kept clip shown:', await kept.count(), await kept.getAttribute('src').catch(() => ''));
      });
    }
    if (which.includes('moves')) {
      await attempt(page, 'copy moves sheet', async () => {
        await page.getByTestId('scene-copy-moves').click();
        await page.getByTestId('slot-media-sheet').waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        await shot(page, 'moves-sheet', false);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(500);
      });
    }
    if (which.includes('director')) {
      await attempt(page, 'director', async () => {
        const before = (await sceneStill(page))?.clipPromptId;
        await page.getByTestId('scene-director').click();
        const sheet = page.getByTestId('scene-director-sheet');
        await sheet.waitFor({ timeout: 60_000 });
        await page.waitForTimeout(5000);
        // A ready-made move after the start pose (the start alone is not a move).
        const wave = sheet.getByRole('button', { name: 'Wave', exact: true });
        // Enabled once the still is read and the 3D body has loaded.
        for (let i = 0; i < 90 && !(await wave.isEnabled().catch(() => false)); i += 1) {
          await page.waitForTimeout(2000);
        }
        log('director ready:', await wave.isEnabled());
        await wave.click({ timeout: 10_000 });
        await page.waitForTimeout(3000);
        await shot(page, 'director-sheet', false);
        await page.getByTestId('scene-director-sheet-render').click();
        // The driving video is filmed in the browser first, then the job goes to ComfyUI.
        await sheet.waitFor({ state: 'detached', timeout: 15 * 60_000 });
        log('director: driving video sent');
        page.on('console', message => {
          if (message.type() === 'error' || message.type() === 'warning')
            log('console', message.text().slice(0, 300));
        });
        for (let i = 0; i < 6; i += 1) {
          await page.waitForTimeout(5000);
          log(
            'move note:',
            await page
              .getByTestId('scene-move-note')
              .textContent()
              .catch(() => '(none)')
          );
        }
        const still = await waitForClip(page, 'director', before, 60);
        log('director clip', still.clipStatus, still.clipUrl);
        await page.waitForTimeout(3000);
        await shot(page, 'director-landed');
      });
    }
  },

  /**
   * A close-shot take keeps its cut when it goes back on the card: a new take, kept, another
   * shown, the kept one back — the card still shows the cut and Animate starts from it.
   */
  async framecheck(_ctx, page) {
    await openScene(page, 'cast-mara');
    // The cut reads a Qwen-Image 2.1 still's graph: keep the take on the page's engine (Balanced
    // hands a pose its engine keeps missing to another one).
    await page.getByTestId('day-quality-advanced').click();
    const best = page.getByTestId('day-best-engine-per-pose');
    await best.waitFor({ timeout: 30_000 });
    if ((await best.getAttribute('aria-checked')) === 'true') await best.click();
    log('best engine per pose:', await best.getAttribute('aria-checked'));
    await page.getByTestId('day-quality-advanced').click();
    const before = (await sceneStill(page))?.promptId;
    await page.getByTestId('scene-queue-take').click();
    const landed = await waitForTake(page, before, 'take');
    // The cut lands after the take (shot-reframe).
    for (let i = 0; i < 40; i += 1) {
      const still = (await sceneStill(page)) as SceneStill & { framedUrl?: string };
      if (still?.framedUrl && (still as { finishedFor?: string }).finishedFor === landed.promptId)
        break;
      await page.waitForTimeout(3000);
    }
    const framed = ((await sceneStill(page)) as SceneStill & { framedUrl?: string })?.framedUrl;
    log('landed', landed.promptId, 'framed', framed);
    const takes = page.getByTestId('scene-take');
    const last = (await takes.count()) - 1;
    await page.getByTestId(`scene-take-keep-${last}`).click();
    await page.waitForTimeout(800);
    await page.getByTestId('scene-take-show-0').click();
    await page.waitForTimeout(2500);
    await page.getByTestId(`scene-take-show-${last}`).click();
    // Long enough for the gallery sync and the reframe to have run if they would.
    await page.waitForTimeout(12_000);
    const back = (await sceneStill(page)) as SceneStill & { framedUrl?: string };
    log('back on card:', back?.imageUrl, 'framedUrl', back?.framedUrl);
    if (!framed || back?.imageUrl !== framed) {
      problems.push(`kept close-shot take came back as ${back?.imageUrl} (cut ${framed})`);
    }
    await shot(page, 'kept-back-on-card');
    if (process.env.SCENE_ANIMATE !== '0') {
      const clipBefore = back?.clipPromptId;
      await page.getByTestId('scene-animate').click();
      await page.getByTestId('day-animate-sheet').waitFor({ timeout: 30_000 });
      await page.getByTestId('day-animate-submit').click();
      const clip = await waitForClip(page, 'animate', clipBefore);
      log('clip', clip.clipStatus, clip.clipPromptId, clip.clipUrl);
      await page.waitForTimeout(3000);
      await shot(page, 'animate-landed');
    }
  },

  /**
   * The phone page at 360 / 390 / 430 px (and 844×390 landscape) in a fresh mobile browser (touch,
   * isMobile): it gets the Cast and scenes from the server's settings sync. Every state and sheet
   * screenshotted; horizontal overflow and tap targets measured.
   */
  async phone() {
    const sizes = (process.env.SCENE_SIZES ?? '360x780,390x844,430x932,844x390')
      .split(',')
      .map(entry => entry.split('x').map(Number) as [number, number]);
    // A copy of the desk profile (its Cast, scenes and real takes): this server runs with
    // NEXT_PUBLIC_PLAYWRIGHT, which turns the startup pull from the server off.
    const profile = join(OUT, 'profile-phone');
    rmSync(profile, { recursive: true, force: true });
    cpSync(join(OUT, 'profile'), profile, { recursive: true });
    for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
      rmSync(join(profile, name), { force: true });
    }
    for (const [width, height] of sizes) {
      const ctx = await chromium.launchPersistentContext(profile, {
        viewport: { width, height },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        baseURL: BASE,
      });
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      page.on('pageerror', error => log('pageerror', error.message));
      page.on('console', message => {
        if (message.type() === 'error') log('console error', message.text().slice(0, 400));
      });
      try {
        await phoneStates(page, `${width}x${height}`);
      } finally {
        await ctx.close();
      }
    }
  },

  /**
   * The app's normal server sync, on a server WITHOUT NEXT_PUBLIC_PLAYWRIGHT (SCENE_SYNC_BASE):
   * browser A imports the Cast and makes a scene; browser B, fresh, gets both from the server.
   */
  async sync() {
    const base = process.env.SCENE_SYNC_BASE ?? 'http://127.0.0.1:47924';
    const browser = await chromium.launch();
    const fresh = async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        baseURL: base,
      });
      await ctx.addCookies([{ name: 'comfy-workspace-mode-v1', value: 'studio', url: base }]);
      await ctx.addInitScript(() => {
        try {
          localStorage.setItem('comfy-workspace-mode-v1', 'studio');
          localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
        } catch {
          // private mode
        }
      });
      const page = await ctx.newPage();
      page.on('pageerror', error => log('pageerror', error.message));
      return { ctx, page };
    };
    const serverScenes = async () => {
      const response = await fetch(`${base}/api/storage?namespace=settings-cache`, {
        method: 'PUT',
        headers: appAuth(),
      });
      const body = (await response.json()) as {
        data?: {
          tools?: {
            scene?: {
              scenes?: Array<{ name: string; castId: string; slot?: { location?: string } }>;
            };
          };
        };
      };
      return (body.data?.tools?.scene?.scenes ?? []).map(
        s => `${s.castId}:${s.name}@${s.slot?.location ?? ''}`
      );
    };
    try {
      const a = await fresh();
      await a.page.goto(`${base}/characters`, { waitUntil: 'domcontentloaded' });
      await dismiss(a.page);
      await a.page
        .getByTestId('cast-import-input')
        .waitFor({ state: 'attached', timeout: 180_000 });
      await a.page.waitForLoadState('networkidle').catch(() => undefined);
      await a.page.waitForTimeout(6000);
      await dismiss(a.page);
      await shot(a.page, 'sync-A-before-import');
      await a.page.getByTestId('cast-import-input').setInputFiles(join(CASTS, 'mara.castcut.json'));
      for (let i = 0; i < 90; i += 1) {
        if (!new URL(a.page.url()).pathname.endsWith('/characters')) break;
        const said = await a.page
          .locator('[data-testid="cast-import-note"], [role="alert"]')
          .allTextContents()
          .catch(() => []);
        if (said.join('').trim()) log('A import said:', said.join(' | '));
        await a.page.waitForTimeout(2000);
      }
      log('A imported Mara →', a.page.url());
      await shot(a.page, 'sync-A-imported');
      await a.page.goto(`${base}/scene?character=cast-mara`, { waitUntil: 'domcontentloaded' });
      await a.page.getByTestId('scene-new').waitFor({ timeout: 180_000 });
      await a.page.waitForTimeout(2000);
      await a.page.getByTestId('scene-new').click();
      await a.page.getByTestId('scene-name').fill('Synced balcony');
      await a.page.getByTestId('scene-name').press('Enter');
      await a.page.getByTestId('day-slot-location').fill('balcony over the harbour');
      await a.page.getByTestId('day-slot-location').blur();
      let seen: string[] = [];
      for (let i = 0; i < 40; i += 1) {
        await a.page.waitForTimeout(3000);
        seen = await serverScenes();
        if (seen.some(entry => entry.includes('Synced balcony@balcony over the harbour'))) break;
      }
      log('server has scenes:', seen.join(' | ') || '(none)');
      if (!seen.some(entry => entry.includes('Synced balcony@balcony')))
        problems.push('sync: the scene never reached the server');
      await shot(a.page, 'sync-A');
      await a.ctx.close();

      const b = await fresh();
      await b.page.goto(`${base}/scene?character=cast-mara`, { waitUntil: 'domcontentloaded' });
      let name = '';
      for (let i = 0; i < 40; i += 1) {
        await b.page.waitForTimeout(3000);
        await dismiss(b.page);
        name = await b.page
          .getByTestId('scene-name')
          .inputValue()
          .catch(() => '');
        if (name) break;
      }
      const place = await b.page
        .getByTestId('day-slot-location')
        .inputValue()
        .catch(() => '');
      log('B (fresh browser) sees:', name, '@', place);
      if (name !== 'Synced balcony' || place !== 'balcony over the harbour') {
        problems.push(`sync: a fresh browser saw "${name}" @ "${place}"`);
      }
      await shot(b.page, 'sync-B');
      await b.ctx.close();
    } finally {
      await browser.close();
    }
  },

  /** Cast export → import round trip: the scenes' shots come along under the imported Cast. */
  async transfer(_ctx, page) {
    await go(page, '/characters/cast-mara');
    await ready(page, page.locator('summary', { hasText: 'More' }).first());
    await page.waitForTimeout(3000);
    // In the page's More fold.
    await page.locator('summary', { hasText: 'More' }).first().click();
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByTestId('cast-export').click();
    const file = await download;
    const path = join(OUT, 'mara-export.castcut.json');
    await file.saveAs(path);
    const json = JSON.parse(readFileSync(path, 'utf8')) as {
      scenes?: Array<{ name: string; slot?: { location?: string; poseCamera?: unknown } }>;
    };
    log(
      'exported scenes:',
      (json.scenes ?? [])
        .map(
          s =>
            `${s.name}@${s.slot?.location ?? ''} cam ${JSON.stringify(s.slot?.poseCamera ?? null)}`
        )
        .join(' | ')
    );
    if (!json.scenes?.length) problems.push('transfer: the Cast file has no scenes');
    await go(page, '/characters');
    await page.getByTestId('cast-import-input').waitFor({ state: 'attached', timeout: 120_000 });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(3000);
    await page.getByTestId('cast-import-input').setInputFiles(path);
    await page.waitForURL(url => !url.pathname.endsWith('/characters'), { timeout: 180_000 });
    const castId = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
    log('imported as', castId);
    await openScene(page, castId);
    const names = (
      await page.locator('[data-testid^="scene-list-item-"][role=radio]').allTextContents()
    ).map(t => t.trim());
    log(
      'imported Cast scenes:',
      names.join(' / '),
      'open:',
      await page
        .getByTestId('scene-name')
        .inputValue()
        .catch(() => '')
    );
    if (names.length !== (json.scenes ?? []).length)
      problems.push(
        `transfer: ${names.length} scenes after import, file had ${json.scenes?.length}`
      );
    await shot(page, 'transfer-imported');
  },

  /**
   * Day ↔ Scene: Open as Scene from a Day slot; Send to Day slot on Mara's live Day, then on her
   * parked Day (Day switched to Lena).
   */
  async links(_ctx, page) {
    const day = async () =>
      ((await toolSettings(page)).day ?? {}) as {
        slots?: Array<{ id: string; location?: string; sceneHints?: string }>;
        stills?: Array<{
          slotId: string;
          promptId?: string;
          imageUrl?: string;
          previousTake?: unknown;
        }>;
        stillsCharacterId?: string;
        parkedDays?: Record<
          string,
          {
            slots?: Array<{ id: string; location?: string }>;
            stills?: Array<{ slotId: string; promptId?: string }>;
          }
        >;
      };
    // Mara's Day: a plan with an evening slot.
    await go(page, '/day?character=cast-mara');
    await ready(page, page.getByTestId('day-progress-edit-evening').first());
    await page.waitForTimeout(3000);
    await attempt(page, 'open as scene', async () => {
      await page.getByTestId('day-progress-edit-evening').first().click();
      const sheet = page.getByTestId('day-slot-sheet');
      await sheet.waitFor({ timeout: 30_000 });
      await sheet.getByTestId('day-slot-location').fill('rooftop bar at dusk');
      await sheet.getByTestId('day-slot-beat').fill('laughing at the rail with a cocktail');
      await sheet.getByTestId('day-slot-beat').blur();
      await page.waitForTimeout(800);
      await shot(page, 'day-slot-sheet', false);
      await page.getByTestId('day-slot-open-as-scene').click();
      await page.waitForURL(/\/scene/, { timeout: 120_000 });
      await page.getByTestId('scene-shot').waitFor({ timeout: 120_000 });
      await page.waitForTimeout(2000);
      const place = await page.getByTestId('day-slot-location').inputValue();
      const beat = await page.getByTestId('day-slot-beat').inputValue();
      const name = await page.getByTestId('scene-name').inputValue();
      log(
        'opened as scene:',
        name,
        '|',
        place,
        '|',
        beat,
        'evening:',
        await page.getByTestId('scene-time-evening').getAttribute('aria-checked')
      );
      if (place !== 'rooftop bar at dusk') throw new Error(`place ${place}`);
      await shot(page, 'opened-as-scene');
    });
    // Back to Scene 1 (kept take) and send it to the live Day's morning slot.
    await openScene(page, 'cast-mara');
    await page
      .locator('[data-testid^="scene-list-item-"][role=radio]')
      .filter({ hasText: 'Shot 1' })
      .first()
      .click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 1');
    const kept = await page
      .locator('[data-testid="scene-take"][data-kept="true"]')
      .getAttribute('data-take');
    await attempt(page, 'send to live day', async () => {
      await page.getByTestId('scene-send-day-slot').focus();
      await page.waitForTimeout(500);
      await page.getByTestId('scene-send-day-slot').selectOption('morning');
      await page.getByTestId('scene-send-day-go').click();
      await page.waitForTimeout(2000);
      const d = await day();
      const slot = d.slots?.find(entry => entry.id === 'morning');
      const still = d.stills?.find(entry => entry.slotId === 'morning');
      log('live Day morning:', slot?.location, '| still', still?.promptId, 'kept', kept);
      if (slot?.location !== 'small kitchen with warm pendant lights')
        throw new Error(`slot ${JSON.stringify(slot)}`);
      if (still?.promptId !== kept) throw new Error(`still ${still?.promptId} ≠ kept ${kept}`);
      await go(page, '/day?character=cast-mara');
      await ready(page, page.getByTestId('day-progress-edit-morning').first());
      await page.waitForTimeout(3000);
      await shot(page, 'day-after-send');
    });
    await attempt(page, 'day follows the Cast', async () => {
      // Day on Lena parks Mara's Day; Scene on Mara makes her the active Cast again, so her Day
      // comes back live (Day swaps with the Cast) — a send goes to it, never to Lena's.
      await go(page, '/day?character=cast-lena');
      await ready(page, page.getByTestId('day-progress-edit-evening').first());
      await page.waitForTimeout(3000);
      const onLena = await day();
      log(
        'Day on Lena: owner',
        onLena.stillsCharacterId,
        'parked:',
        Object.keys(onLena.parkedDays ?? {}).join(',')
      );
      await openScene(page, 'cast-mara');
      await page
        .locator('[data-testid^="scene-list-item-"][role=radio]')
        .filter({ hasText: 'Shot 1' })
        .first()
        .click();
      const back = await day();
      log(
        'Scene on Mara: Day owner',
        back.stillsCharacterId,
        'parked:',
        Object.keys(back.parkedDays ?? {}).join(',')
      );
      await page.getByTestId('scene-send-day-slot').focus();
      await page.waitForTimeout(500);
      await page.getByTestId('scene-send-day-slot').selectOption('afternoon');
      await page.getByTestId('scene-send-day-go').click();
      await page.waitForTimeout(2000);
      const d = await day();
      const slot = d.slots?.find(entry => entry.id === 'afternoon');
      const still = d.stills?.find(entry => entry.slotId === 'afternoon');
      log("Mara's Day afternoon:", d.stillsCharacterId, slot?.location, '| still', still?.promptId);
      if (d.stillsCharacterId !== 'cast-mara' || still?.promptId !== kept) {
        throw new Error(`day ${JSON.stringify({ owner: d.stillsCharacterId, slot, still })}`);
      }
      await shot(page, 'sent-after-cast-switch');
    });
  },

  /** Cut's Scenes source: the kept takes (their clips), and the cut plays. */
  async cut(_ctx, page) {
    await go(page, '/cut?from=scenes&character=cast-mara');
    const source = page.getByTestId('cut-source-scenes');
    await source.waitFor({ timeout: 180_000 });
    await page.waitForTimeout(4000);
    log(
      'source:',
      (await source.textContent())?.trim(),
      'checked',
      await source.getAttribute('aria-checked')
    );
    await shot(page, 'cut-scenes');
    await attempt(page, 'cut plays', async () => {
      await page.getByTestId('cut-preview-play').click();
      await page.waitForTimeout(4000);
      const time = (await page.getByTestId('cut-preview-time').textContent())?.trim();
      const lit = await page.getByTestId('cut-preview-canvas').evaluate(el => {
        const canvas = el as HTMLCanvasElement;
        const ctx = canvas.getContext('2d');
        if (!ctx) return -1;
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4 * 97) sum += data[i]! + data[i + 1]! + data[i + 2]!;
        return sum;
      });
      log('cut playing at', time, 'canvas brightness', lit);
      await shot(page, 'cut-playing', false);
      if (!lit) throw new Error('blank canvas');
    });
  },

  /** Animate the kept take, reload while it renders: the clip still lands on the kept take. */
  async reloadclip(_ctx, page) {
    await openScene(page, 'cast-mara');
    const before = (await sceneStill(page))?.clipPromptId;
    await page.getByTestId('scene-animate').click();
    await page.getByTestId('day-animate-sheet').waitFor({ timeout: 30_000 });
    await page.getByTestId('day-animate-submit').click();
    for (let i = 0; i < 60; i += 1) {
      const still = await sceneStill(page);
      if (still?.clipPromptId && still.clipPromptId !== before) break;
      await page.waitForTimeout(2000);
    }
    log('queued', (await sceneStill(page))?.clipPromptId);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('scene-shot').waitFor({ timeout: 120_000 });
    log('reloaded; card clip', JSON.stringify(await sceneStill(page)).slice(0, 300));
    const still = await waitForClip(page, 'clip-after-reload', before);
    log('clip after reload', still.clipStatus, still.clipUrl);
    await page.waitForTimeout(3000);
    const keptClip = await page
      .getByTestId('scene-kept-clip')
      .getAttribute('src')
      .catch(() => null);
    log('kept take shows clip:', keptClip);
    if (!keptClip) problems.push('reloadclip: the kept take shows no clip');
    await shot(page, 'reload-clip');
  },

  /**
   * Rooftop: Intimate (Playful shows only there) · Duo with Lena as the partner · Noct-Q · a
   * real take. Then the page's engine goes back to Qwen-Image 2.1 Turbo.
   */
  async adult(_ctx, page) {
    await openScene(page, 'cast-mara');
    await page
      .locator('[data-testid^="scene-list-item-"][role=radio]')
      .filter({ hasText: 'Rooftop' })
      .first()
      .click();
    await expectValue(page.getByTestId('scene-name'), 'Rooftop');
    // The NSFW flag is read from the server after the page loads.
    await page
      .getByTestId('day-mood')
      .locator('option[value="intimate"]')
      .waitFor({ state: 'attached', timeout: 15_000 })
      .catch(() => undefined);
    const moods = await page.getByTestId('day-mood').locator('option').allTextContents();
    log('moods offered:', moods.join(' / '));
    if (!moods.some(m => /Intimate/.test(m)))
      problems.push('adult: no Intimate with the NSFW flag on');
    const playfulBefore = await page.getByTestId('day-intimate-playful').count();
    await page.getByTestId('day-mood').selectOption('intimate');
    await page.waitForTimeout(800);
    const playfulAfter = await page.getByTestId('day-intimate-playful').count();
    log('Playful toggle: everyday', playfulBefore, '→ intimate', playfulAfter);
    if (playfulBefore !== 0 || playfulAfter !== 1) problems.push('adult: Playful gating wrong');
    await page.getByTestId('day-intimate-playful').click();
    await page.getByTestId('day-intimate-mix-duo').click();
    await page.waitForTimeout(800);
    await attempt(page, 'partner Lena', async () => {
      await page.getByTestId('day-partner-option-cast-lena').click();
      await page.waitForTimeout(800);
      const checked = await page
        .getByTestId('day-partner-option-cast-lena')
        .getAttribute('aria-checked');
      if (checked !== 'true') throw new Error(`checked ${checked}`);
    });
    await page.getByTestId('scene-time-night').click();
    await page.getByTestId('day-slot-location').fill('rooftop terrace with string lights');
    await page.getByTestId('day-slot-beat').fill('');
    await page.getByTestId('day-slot-beat').blur();
    await page.waitForTimeout(800);
    await shot(page, 'adult-set');
    await setEngine(
      page,
      process.env.SCENE_ADULT_MODEL ?? 'Qwen-Image 2.1 Noct-Q Fast (12-step, uncensored)'
    );
    const before = (await sceneStill(page))?.promptId;
    await page.getByTestId('scene-queue-take').click();
    const still = await waitForTake(page, before, 'noctq', 25);
    log('noctq take', still.status, still.error ?? '');
    // The scene is still one shot on its own slot (Day's mood fit once made it a whole Day).
    const scene = ((await toolSettings(page)).scene ?? {}) as {
      slots?: Array<{ id: string; location?: string; sceneHints?: string }>;
    };
    log('scene slots after the take:', JSON.stringify(scene.slots));
    if ((scene.slots ?? []).length !== 1 || scene.slots?.[0]?.id !== 'night') {
      problems.push(`adult: scene slots became ${JSON.stringify(scene.slots)}`);
    }
    await page.waitForTimeout(6000);
    await shot(page, 'adult-landed');
    await setEngine(page, 'Qwen-Image 2.1 Turbo (8-step)');
  },

  /**
   * The Film bars with Scene in them: the phone dock (/m, five tabs + More) at 360/390/430, and
   * the Play kiosk's dock (phones, 768) and header tab row (1024, 1280). Story is shown (first
   * film done), the widest case.
   */
  async dock() {
    const browser = await chromium.launch();
    const measure = async (page: Page, selector: string) =>
      page.evaluate(sel => {
        const bar = document.querySelector<HTMLElement>(sel);
        if (!bar) return null;
        // The bar's own tabs (not the More menu's links, laid out in its closed panel).
        const items = [
          ...bar.querySelectorAll<HTMLElement>(
            ':scope ul > li > a, :scope ul > li > button, :scope summary, :scope > a, :scope > button'
          ),
        ].filter(el => el.getBoundingClientRect().width > 0);
        const tops = new Set(items.map(el => Math.round(el.getBoundingClientRect().top)));
        return {
          barOverflow: bar.scrollWidth - bar.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          rows: tops.size,
          items: items.map(el => {
            const box = el.getBoundingClientRect();
            const label = el.querySelector('span') ?? el;
            return {
              text: (el.textContent ?? '').trim(),
              w: Math.round(box.width),
              h: Math.round(box.height),
              clipped: label.scrollWidth > label.clientWidth + 1,
            };
          }),
        };
      }, selector);
    const report = (tag: string, result: Awaited<ReturnType<typeof measure>>) => {
      if (!result) {
        problems.push(`${tag}: bar not found`);
        return;
      }
      const small = result.items.filter(item => item.h < 44 || item.w < 44);
      const clipped = result.items.filter(item => item.clipped);
      log(
        tag,
        result.items.map(item => `${item.text} ${item.w}×${item.h}`).join(' | '),
        `rows ${result.rows} overflow ${result.barOverflow}/${result.pageOverflow}`
      );
      if (small.length)
        problems.push(`${tag}: small ${small.map(i => `${i.text} ${i.w}×${i.h}`).join(', ')}`);
      if (clipped.length) problems.push(`${tag}: clipped ${clipped.map(i => i.text).join(', ')}`);
      if (result.rows > 1) problems.push(`${tag}: wraps to ${result.rows} rows`);
      if (result.barOverflow > 1 || result.pageOverflow > 1)
        problems.push(`${tag}: overflow ${result.barOverflow}/${result.pageOverflow}`);
    };
    const seed = (mode: 'studio' | 'play') => () => {
      try {
        localStorage.setItem('comfy-workspace-mode-v1', mode);
        localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
        localStorage.setItem(
          'comfy-play-metrics-v1',
          JSON.stringify({
            version: 1,
            firstPlayCampaignAt: Date.now() - 86_400_000,
            firstFilmCutAt: Date.now(),
            firstFullDayAt: Date.now(),
          })
        );
      } catch {
        // private mode
      }
    };
    try {
      for (const width of [360, 390, 430]) {
        const ctx = await browser.newContext({
          viewport: { width, height: 800 },
          isMobile: true,
          hasTouch: true,
          baseURL: BASE,
        });
        await ctx.addInitScript(seed('studio'));
        const page = await ctx.newPage();
        // First film done (Story's tab shows): the metrics live in IndexedDB.
        await page.goto(`${BASE}/manifest.json`);
        await putAppKv(page, {
          'comfy-play-metrics-v1': {
            version: 1,
            firstFilmCutAt: Date.now(),
            firstFullDayAt: Date.now(),
          },
        });
        await go(page, '/m/scene');
        await page.locator('nav[aria-label="Film"]').waitFor({ timeout: 120_000 });
        // On a phone Story is under More (five tabs + More since #266): reached through the menu,
        // which is closed again before the bar is measured.
        const story = await phoneStoryTab(page);
        if (!story) log('no Story tab');
        else log(`[phone Story ${width}]`, (await story.isVisible()) ? 'reached' : 'not visible');
        if (await page.getByTestId('mobile-more-menu').isVisible()) {
          await page.getByTestId('mobile-tab-more').tap();
        }
        await page.waitForTimeout(1500);
        report(`[phone dock ${width}]`, await measure(page, 'nav[aria-label="Film"]'));
        await page.screenshot({ path: join(SHOTS, `dock-phone-${width}.png`) });
        await page.getByTestId('mobile-tab-more').tap();
        await page.waitForTimeout(600);
        const menuItems = await page
          .locator('[data-testid="mobile-more-menu"] a')
          .evaluateAll(list =>
            list.map(
              el =>
                `${el.textContent?.trim()} ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`
            )
          );
        log(`[phone More menu ${width}]`, menuItems.join(' | '));
        await page.screenshot({ path: join(SHOTS, `dock-phone-${width}-more.png`) });
        await ctx.close();
      }
      for (const [width, height] of [
        [360, 780],
        [390, 844],
        [430, 932],
        [768, 1024],
        [1024, 768],
        [1280, 800],
      ] as const) {
        const phone = width < 640;
        const ctx = await browser.newContext({
          viewport: { width, height },
          isMobile: phone,
          hasTouch: phone,
          baseURL: BASE,
        });
        await ctx.addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: BASE }]);
        await ctx.addInitScript(seed('play'));
        const page = await ctx.newPage();
        await page.goto(`${BASE}/manifest.json`);
        await putAppKv(page, {
          'comfy-play-metrics-v1': {
            version: 1,
            firstFilmCutAt: Date.now(),
            firstFullDayAt: Date.now(),
          },
        });
        await go(page, '/scene');
        await page.waitForTimeout(6000);
        const bar =
          width >= 1024
            ? 'nav[aria-label="Film sections"]'
            : 'nav.fixed.bottom-0, nav[class*="bottom-0"]';
        report(`[kiosk ${width}]`, await measure(page, bar));
        await page.screenshot({ path: join(SHOTS, `dock-kiosk-${width}.png`) });
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
  },

  /** Desk /scene at tablet widths (768, 1024): fits, nothing cut off. */
  async tablet() {
    const profile = join(OUT, 'profile-tablet');
    rmSync(profile, { recursive: true, force: true });
    cpSync(join(OUT, 'profile'), profile, { recursive: true });
    for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
      rmSync(join(profile, name), { force: true });
    }
    for (const [width, height] of [
      [768, 1024],
      [1024, 768],
    ] as const) {
      const ctx = await chromium.launchPersistentContext(profile, {
        viewport: { width, height },
        baseURL: BASE,
      });
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      try {
        await openScene(page, 'cast-mara');
        await page.waitForTimeout(3000);
        const { over, wide } = await overflowOf(page);
        log(`[desk ${width}] overflow ${over}`, wide.join(' | '));
        if (over > 1) problems.push(`[desk ${width}] overflow ${over}: ${wide.join(' | ')}`);
        await shot(page, `desk-${width}`);
      } finally {
        await ctx.close();
      }
    }
  },

  /**
   * A clip that finished while no page polled it (NEXT_PUBLIC_PLAYWRIGHT turns the background
   * poller off): the Queue page resumes the polls, and Scene attaches the clip when it opens.
   */
  async resume(_ctx, page) {
    await go(page, '/queue');
    await page.waitForTimeout(15_000);
    await openScene(page, 'cast-mara');
    const still = await waitForClip(page, 'resumed', undefined, 3);
    log('clip on the card', still.clipStatus, still.clipPromptId, still.clipUrl);
    await page.waitForTimeout(3000);
    const keptClip = await page
      .getByTestId('scene-kept-clip')
      .getAttribute('src')
      .catch(() => null);
    log('kept take shows clip:', keptClip);
    if (!keptClip) problems.push('resume: the kept take shows no clip');
    await shot(page, 'resumed-clip');
  },

  /** The browser gallery's entry for SCENE_PROMPT (status, tool, its media). */
  async entry(_ctx, page) {
    await go(page, '/queue');
    await page.waitForTimeout(4000);
    const id = process.env.SCENE_PROMPT ?? '';
    const found = await page.evaluate(
      promptId =>
        new Promise<unknown>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onsuccess = () => {
            const db = request.result;
            const all = db
              .transaction('galleryEntries', 'readonly')
              .objectStore('galleryEntries')
              .getAll();
            all.onsuccess = () => {
              const rows = (all.result as Array<Record<string, unknown>>).filter(
                row => row.promptId === promptId
              );
              resolve(
                rows.map(row => ({
                  id: row.id,
                  status: row.status,
                  tool: row.tool,
                  derivedKind: row.derivedKind,
                  images: row.images,
                  statusMessage: row.statusMessage,
                  adultCheck: row.adultCheck,
                }))
              );
            };
          };
        }),
      id
    );
    console.log(JSON.stringify(found, null, 1));
  },

  /** A real take with a real clip: the card and the kept take open the clip in the lightbox. */
  async clipbox(_ctx, page) {
    await openScene(page, process.env.SCENE_CAST ?? 'cast-mara');
    const takeId = process.env.SCENE_CLIP_TAKE ?? '347ee8c6-3f5a-4c70-a8b7-9c13e4ebcc18';
    const takes = page.getByTestId('scene-take');
    const ids = await takes.evaluateAll(list => list.map(el => (el as HTMLElement).dataset.take));
    const index = ids.indexOf(takeId);
    if (index < 0) throw new Error(`no take ${takeId}`);
    if ((await takes.nth(index).getAttribute('data-kept')) !== 'true') {
      await page.getByTestId(`scene-take-keep-${index}`).click();
    }
    await page.getByTestId(`scene-take-show-${index}`).click();
    await page.waitForTimeout(1500);
    const lightbox = page.getByTestId('image-lightbox');
    const shown = lightbox.getByRole('link', { name: 'Open original' });
    await page.getByTestId('day-slot-select-evening').click();
    await lightbox.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2000);
    const fromCard = await shown.getAttribute('href');
    await shot(page, 'clip-lightbox-card', false);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    await page.getByTestId('scene-kept-open').click();
    await lightbox.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const fromKept = await shown.getAttribute('href');
    await shot(page, 'clip-lightbox-kept', false);
    await page.keyboard.press('Escape');
    log('card opens', fromCard, '| kept opens', fromKept);
    for (const href of [fromCard, fromKept]) {
      if (!/webp|mp4|gallery\/media/.test(href ?? '') || /reframe|\.png/.test(href ?? '')) {
        problems.push(`clipbox: opened ${href}, not the clip`);
      }
    }
  },

  /** Open the scene named SCENE_NAME on Mara (and say why not, when it does not open). */
  async switchto(_ctx, page) {
    page.on('response', async response => {
      if (response.url().includes('/api/adult-check')) {
        log(
          'adult-check',
          response.status(),
          (await response.text().catch(() => '')).slice(0, 300)
        );
      }
    });
    await openScene(page, 'cast-mara');
    await page.waitForTimeout(Number(process.env.SCENE_WAIT ?? 0));
    log(
      'card:',
      (
        await page
          .getByTestId('day-slot-progress-night')
          .textContent()
          .catch(() => '')
      ).slice(0, 200)
    );
    const name = process.env.SCENE_NAME ?? 'Shot 1';
    const tile = page
      .locator('[data-testid^="scene-list-item-"][role=radio]')
      .filter({ hasText: name })
      .first();
    log(
      'tile',
      await tile.getAttribute('data-testid'),
      'checked',
      await tile.getAttribute('aria-checked'),
      'disabled',
      await tile.isDisabled()
    );
    await tile.click();
    await page.waitForTimeout(2000);
    log(
      'open now:',
      await page.getByTestId('scene-name').inputValue(),
      '| note:',
      await page
        .getByTestId('scene-note')
        .textContent()
        .catch(() => '(none)')
    );
    await shot(page, 'switchto');
  },

  /** The Queue page names the Scene page's jobs "Shot" (not "Day"). */
  async queue(_ctx, page) {
    await go(page, '/queue');
    await page.waitForTimeout(8000);
    const text = await page.locator('body').innerText();
    const lines = text.split('\n').filter(line => /^(Shot|Day|Image → Prompt)\b/.test(line.trim()));
    log('queue labels:', [...new Set(lines.map(line => line.trim()))].slice(0, 12).join(' | '));
    if (!lines.some(line => line.trim().startsWith('Shot')))
      problems.push('queue: no job labelled Shot');
    if (lines.some(line => /^Day\b/.test(line.trim())))
      problems.push('queue: a job still labelled Day');
    await shot(page, 'queue');
  },

  /** New / rename / switch / delete, and each Cast's own list. */
  async scenes(_ctx, page) {
    await openScene(page, 'cast-mara');
    const names = async () =>
      (await page.locator('[data-testid^="scene-list-item-"]').allTextContents()).map(t =>
        t.trim()
      );
    // Start clean: delete what an earlier run left (Delete scene, confirmed).
    while ((await page.getByTestId('scene-delete').count()) > 0) {
      await page.getByTestId('scene-delete').click();
      await page.getByTestId('scene-delete-yes').click();
      await page.waitForTimeout(600);
    }
    log('emptied:', await page.getByTestId('scene-empty').count());
    await page.getByTestId('scene-new').click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 1');
    await page.getByTestId('scene-new').click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 2');
    await page.getByTestId('scene-name').fill('Rooftop');
    await page.getByTestId('scene-name').press('Enter');
    await page.waitForTimeout(500);
    // The next free number: "Shot 2" again (Rooftop was Shot 2).
    await page.getByTestId('scene-new').click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 2');
    log('list', await names());
    await shot(page, 'scenes-three');
    await page.getByTestId('scene-delete').click();
    await page.getByTestId('scene-delete-yes').click();
    await page.waitForTimeout(500);
    log('after delete', await names(), 'open:', await page.getByTestId('scene-name').inputValue());
    await page
      .locator('[data-testid^="scene-list-item-"]')
      .filter({ hasText: 'Shot 1' })
      .first()
      .click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 1');
    // Another Cast: their own list (empty), then back.
    await openScene(page, 'cast-lena');
    log('lena list', await names(), 'empty:', await page.getByTestId('scene-empty').count());
    while ((await page.getByTestId('scene-delete').count()) > 0) {
      await page.getByTestId('scene-delete').click();
      await page.getByTestId('scene-delete-yes').click();
      await page.waitForTimeout(600);
    }
    await page.getByTestId('scene-new').click();
    await expectValue(page.getByTestId('scene-name'), 'Shot 1');
    await page.getByTestId('scene-name').fill('Lena kitchen');
    await page.getByTestId('scene-name').press('Enter');
    await shot(page, 'scenes-lena');
    await openScene(page, 'cast-mara');
    log(
      'mara list again',
      await names(),
      'open:',
      await page.getByTestId('scene-name').inputValue()
    );
    await shot(page, 'scenes-mara-again');
  },

  /** M6 V2: a short three-scene script imported for the Cast, who's who confirmed. */
  async script(_ctx, page) {
    await openScene(page, V2_CAST);
    await page.getByTestId('scene-scripts').waitFor({ timeout: 60_000 });
    await page.getByTestId('script-import').click();
    await page.getByTestId('script-import-text').fill(V2_SCRIPT);
    await attempt(page, 'script reads as 3 scenes', async () => {
      const summary = (await page.getByTestId('script-summary').textContent())?.trim() ?? '';
      log('summary:', summary);
      if (!summary.startsWith('3 scenes')) throw new Error(summary);
    });
    await shot(page, 'script-read');
    await page.getByTestId('script-keep').click();
    await page.getByTestId('script-reading').waitFor({ timeout: 30_000 });
    await attempt(page, 'who is who: MARA is the Cast', async () => {
      const part = page.getByTestId('script-speaker-MARA');
      const confirm = page.getByTestId('script-speaker-confirm-MARA');
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
      else await part.getByRole('combobox').selectOption(V2_CAST);
      await page.waitForTimeout(800);
      const status = await part.getAttribute('data-status');
      if (status !== 'confirmed') throw new Error(`status ${status}`);
    });
    for (const place of ['KITCHEN', 'OFFICE', 'ROOFTOP']) {
      const choice = await page
        .getByTestId(`script-place-${place}`)
        .getAttribute('data-choice')
        .catch(() => null);
      log('place', place, '→', choice);
    }
    await shot(page, 'script-kept');
  },

  /** M6 V2: draft every scene's shots; make the kitchen's line a Scene by hand. */
  async shots(_ctx, page) {
    await openScene(page, V2_CAST);
    const script = await v2Script(page);
    if (!script) throw new Error('no script — run the script phase first');
    await go(page, `/script?character=${V2_CAST}&script=${script.id}`);
    await page.getByTestId('script-reading').waitFor({ timeout: 60_000 });
    for (const sceneId of V2_SCENES) {
      await attempt(page, `draft ${sceneId}`, async () => {
        const scene = page.getByTestId(`script-scene-${sceneId}`);
        if ((await scene.getAttribute('open')) === null) await scene.locator('summary').click();
        await page.getByTestId(`script-shots-draft-${sceneId}`).click();
        await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).first().waitFor();
      });
    }
    const drafted = (await v2Script(page))?.shots ?? [];
    log('drafted', drafted.length, 'shots:', drafted.map(entry => entry.id).join(', '));
    await shot(page, 'shots-drafted');
    const line = drafted.find(
      entry => entry.sceneId === V2_SCENES[0] && entry.purpose === 'dialogue'
    );
    await attempt(page, 'make the kitchen line a Scene', async () => {
      if (!line) throw new Error('no dialogue shot drafted in the kitchen');
      await page.getByTestId(`script-shot-make-${line.id}`).click();
      // Made a Scene, it stays listed on Script; the shot records it, and Open goes to it.
      await page.waitForTimeout(2000);
      const made = (await v2Script(page))?.shots?.find(entry => entry.id === line.id) as
        { madeSceneId?: string } | undefined;
      await page.getByTestId(`script-shot-open-${line.id}`).click({ timeout: 30_000 });
      await page.waitForURL(/\/scene\?/, { timeout: 60_000 });
      await page.getByTestId('scene-name').waitFor({ timeout: 60_000 });
      log(
        'made:',
        await page.getByTestId('scene-name').inputValue(),
        'shot made',
        Boolean(made?.madeSceneId)
      );
      if (!made?.madeSceneId) throw new Error('the shot did not record its Scene');
    });
    await shot(page, 'shot-made');
  },

  /**
   * M6 V2: prepare a run over the script, start it, reload once a take has landed (the run
   * shows paused), resume, and wait for it to finish. No take is queued twice.
   */
  async run(_ctx, page) {
    await openScene(page, V2_CAST);
    const script = await v2Script(page);
    if (!script) throw new Error('no script — run the script phase first');
    await go(page, `/script?character=${V2_CAST}&script=${script.id}`);
    await page.getByTestId('script-prepare-run').click({ timeout: 60_000 });
    log('prepare:', (await page.getByTestId('script-prepare-note').textContent())?.trim());
    await toRunOnScene(page);
    const limit = process.env.SCENE_RUN_TAKES;
    if (limit) await page.getByTestId('scene-run-max-takes').fill(limit);
    log('plan:', (await page.getByTestId('scene-run-summary').textContent())?.trim());
    await shot(page, 'run-prepared');
    const started = Date.now();
    await page.getByTestId('scene-run-start').click();
    await attempt(page, 'first take lands, then reload mid-run', async () => {
      await waitForRun(
        page,
        run => Object.keys(run.outcomes ?? {}).length >= 1 && Boolean(run.current),
        30
      );
      await shot(page, 'run-midway');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await dismiss(page);
      const state = page.getByTestId('scene-run-state');
      await state.waitFor({ timeout: 120_000 });
      await page.waitForTimeout(2000);
      log(
        'after reload:',
        await state.getAttribute('data-state'),
        '·',
        (
          await page
            .getByTestId('scene-run-stop-reason')
            .textContent()
            .catch(() => '')
        )?.trim()
      );
      if ((await state.getAttribute('data-state')) !== 'paused') throw new Error('not paused');
      await shot(page, 'run-paused');
      await page.getByTestId('scene-run-start').click();
    });
    const run = await waitForRun(
      page,
      entry => ['done', 'stopped', 'cancelled'].includes(entry.state ?? ''),
      60
    );
    const queued = (run.log ?? []).filter(entry => entry.event === 'queued');
    const ids = queued.map(entry => entry.promptId ?? entry.sceneId);
    log(
      'run',
      run.state,
      'in',
      Math.round((Date.now() - started) / 1000),
      's ·',
      queued.length,
      'queued'
    );
    for (const entry of run.log ?? [])
      log(
        '  log',
        new Date(entry.at).toISOString().slice(11, 19),
        entry.event,
        entry.sceneId ?? '',
        entry.note ?? ''
      );
    await attempt(page, 'run done', async () => {
      if (run.state !== 'done') throw new Error(`${run.state}: ${run.stopReason ?? ''}`);
    });
    await attempt(page, 'no take queued twice', async () => {
      const scenes = queued.map(entry => entry.sceneId);
      if (new Set(scenes).size !== scenes.length) throw new Error(ids.join(', '));
    });
    await attempt(page, 'nothing kept by the run', async () => {
      const kept = (await v2Scenes(page)).filter(scene => scene.keptTakeId);
      if (kept.length) throw new Error(kept.map(scene => scene.name).join(', '));
    });
    await shot(page, 'run-done');
    await go(page, '/production');
    await page
      .getByTestId('director-next')
      .waitFor({ timeout: 120_000 })
      .catch(() => undefined);
    await page.waitForTimeout(2000);
    await shot(page, 'director');
  },

  /** M6 V2: the human keeps one take per Scene (SCENE_KEEP=first: the first, for you). */
  async keep(_ctx, page) {
    await openScene(page, V2_CAST);
    const pending = async () =>
      (await v2Scenes(page)).filter(scene => scene.takes.length && !scene.keptTakeId);
    if (process.env.SCENE_KEEP === 'first') {
      for (const scene of await pending()) {
        await attempt(page, `keep ${scene.name}`, async () => {
          await go(page, `/scene?character=${V2_CAST}&scene=${scene.id}`);
          await expectValue(page.getByTestId('scene-name'), scene.name, 60_000);
          await page.getByTestId('scene-take-keep-0').click();
          await page.waitForTimeout(1000);
        });
      }
    } else {
      log('Keep one take in each of these Scenes (the script waits, up to 60 min):');
      for (const scene of await pending()) log('  ', scene.name);
      const until = Date.now() + 60 * 60_000;
      while ((await pending()).length && Date.now() < until) await page.waitForTimeout(10_000);
    }
    // Nothing rendered (no Scene has a take): the phase fails, not passes on none (test film
    // run 1, 2026-12-11: "every rendered Scene has a kept take" passed with 0 Scenes).
    if (!(await v2Scenes(page)).some(scene => scene.takes.length)) {
      throw new Error('no Scene has a take: nothing rendered');
    }
    const left = await pending();
    await attempt(page, 'every rendered Scene has a kept take', async () => {
      if (left.length) throw new Error(left.map(scene => scene.name).join(', '));
    });
    await shot(page, 'kept');
  },

  /** M6 V2: Cut — review copy, Before cutting, cut, The film as cut, Measure loudness. */
  async cut2(_ctx, page) {
    await go(page, `/cut?from=scenes&character=${V2_CAST}`);
    const button = page.getByTestId('cut-film').first();
    await button.waitFor({ timeout: 180_000 });
    await page.waitForTimeout(4000);
    log('cut:', (await button.textContent())?.trim());
    // The export profile sits under Cut's Options tab now (it was always shown before).
    const review = page.getByTestId('cut-profile-review');
    if (!(await review.isVisible().catch(() => false))) {
      await page.getByTestId('cut-tab-options').click({ timeout: 30_000 });
    }
    await review.click();
    await page.waitForTimeout(1500);
    const checks = async (prefix: string) =>
      page
        .locator(`[data-testid^="${prefix}-"][data-status]`)
        .evaluateAll(list =>
          list.map(
            el =>
              `${(el as HTMLElement).dataset.testid?.split('-').pop()}=${(el as HTMLElement).dataset.status}: ${el.textContent?.trim()}`
          )
        );
    for (const line of await checks('cut-preflight')) log('  before:', line);
    await shot(page, 'cut-before');
    const started = Date.now();
    const filmsBefore = await page.getByTestId('cut-film-entry').count();
    await button.click();
    // The ask on a ✗ (M6 D1), then the shot checks: both go on, and are logged.
    for (let i = 0; i < 20; i += 1) {
      await page.waitForTimeout(1500);
      if (
        await page
          .getByTestId('cut-blocked-dialog')
          .isVisible()
          .catch(() => false)
      ) {
        log('asked:', (await page.getByTestId('cut-blocked-ask').textContent())?.trim());
        await page.getByTestId('confirm-dialog-confirm').click();
      }
      if (
        await page
          .getByTestId('cut-problems-cut-anyway')
          .isVisible()
          .catch(() => false)
      ) {
        log(
          'shot checks:',
          (await page.getByTestId('cut-problems').textContent())?.trim().slice(0, 300)
        );
        // Cut past them so the film is still measured, but never silently: each one is a problem
        // and goes in the test film's report (film.cutPast).
        const lines = (
          await page
            .locator('[data-testid^="cut-problem-"]')
            .evaluateAll(list => list.map(el => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''))
        ).filter(Boolean);
        for (const line of lines.length ? lines : ['a shot check (its text could not be read)']) {
          cutPastChecks.push(line);
          problems.push(`cut: cut anyway past a shot check — ${line}`);
        }
        await page.getByTestId('cut-problems-cut-anyway').click();
      }
      if (
        await page
          .getByText('Cutting…')
          .first()
          .isVisible()
          .catch(() => false)
      )
        break;
    }
    await attempt(page, 'the film is cut', async () => {
      const until = Date.now() + 20 * 60_000;
      while (Date.now() < until) {
        if ((await page.getByTestId('cut-film-entry').count()) > filmsBefore) break;
        await page.waitForTimeout(3000);
      }
      if ((await page.getByTestId('cut-film-entry').count()) <= filmsBefore) {
        throw new Error((await page.getByTestId('cut-status').textContent())?.trim() ?? 'no film');
      }
      log('cut in', Math.round((Date.now() - started) / 1000), 's');
    });
    await page.waitForTimeout(3000);
    log(
      'status:',
      (
        await page
          .getByTestId('cut-status')
          .textContent()
          .catch(() => '')
      )?.trim()
    );
    await attempt(page, 'the film as cut is read back', async () => {
      const lines = await checks('cut-output');
      for (const line of lines) log('  output:', line);
      if (!lines.length) throw new Error('no output checks');
      if (lines.some(line => line.includes('=fail'))) throw new Error('an output check failed');
    });
    await shot(page, 'cut-done');
    await attempt(page, 'loudness measured', async () => {
      await page.getByTestId('film-loudness-measure').first().click();
      // A result — or, for a silent cut, the error saying there is no sound to measure.
      const said = page
        .locator('[data-testid="film-loudness-result"], [data-testid="film-loudness-error"]')
        .first();
      await said.waitFor({ timeout: 300_000 });
      const text = (await said.textContent())?.trim() ?? '';
      log('loudness:', text);
      const silent = (
        await page
          .getByTestId('cut-output-sound')
          .textContent()
          .catch(() => '')
      )?.includes('Silent');
      if (
        (await said.getAttribute('data-testid')) === 'film-loudness-error' &&
        !(silent && /no sound/i.test(text))
      ) {
        throw new Error(text);
      }
    });
    await shot(page, 'cut-loudness');
  },

  /**
   * M6 V2: pack the cut with its media, then import it in a fresh browser whose server sync is
   * cut off (a second machine's browser; the server and its Gallery are still this one).
   */
  async package(ctx, page) {
    const only = process.env.EPISODE_CUT_SCRIPT?.trim();
    await go(
      page,
      `/cut?from=scenes&character=${V2_CAST}${only ? `&script=${encodeURIComponent(only)}` : ''}`
    );
    // The package is behind its own tab now (Films · Versions · Package).
    await page.getByTestId('cut-tab-package').first().click({ timeout: 180_000 });
    await page.getByTestId('cut-package-full').waitFor({ timeout: 180_000 });
    await page.waitForTimeout(3000);
    const download = page.waitForEvent('download', { timeout: 300_000 });
    const started = Date.now();
    await page.getByTestId('cut-package-full').click();
    const zip = join(OUT, 'v2-package.castcut.zip');
    await (await download).saveAs(zip);
    log(
      'packed in',
      Math.round((Date.now() - started) / 1000),
      's ·',
      (await page.getByTestId('cut-status').textContent())?.trim()
    );
    const launched = ctx.browser() ? null : await chromium.launch();
    const browser = ctx.browser() ?? launched!;
    const other = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      baseURL: BASE,
    });
    await desk(other);
    try {
      const elsewhere = await other.newPage();
      await elsewhere.route(/\/api\/storage(?:\?.*)?$/, route =>
        route.request().method() === 'POST'
          ? route.fulfill({ json: { ok: true } })
          : route.fulfill({ json: { data: null } })
      );
      await importCast(
        elsewhere,
        (readdirSync(CASTS).find(name => name.startsWith(V2_CAST.replace(/^cast-/, ''))) ??
          readdirSync(CASTS).find(name => name.endsWith('.castcut.json')))!
      );
      await go(elsewhere, `/cut?from=scenes&character=${V2_CAST}`);
      await elsewhere.getByTestId('cut-tab-package').first().click({ timeout: 180_000 });
      await elsewhere
        .getByTestId('cut-package-import')
        .waitFor({ state: 'attached', timeout: 180_000 });
      await elsewhere.waitForTimeout(3000);
      await elsewhere.getByTestId('cut-package-import').setInputFiles(zip);
      await attempt(elsewhere, 'the package imports', async () => {
        const status = elsewhere.getByTestId('cut-status');
        await status.filter({ hasText: 'Imported' }).waitFor({ timeout: 300_000 });
        log('import:', (await status.textContent())?.trim());
      });
      await attempt(elsewhere, 'the imported cut plays with nothing missing', async () => {
        await elsewhere.getByTestId('cut-tab-versions').first().click();
        await elsewhere.locator('[data-testid^="cut-version-open-Imported"]').first().click();
        await elsewhere.waitForTimeout(4000);
        const blocking = await elsewhere
          .locator('[data-testid^="cut-missing-"][data-blocks="true"]')
          .count();
        log('blocking missing media:', blocking);
        if (blocking) throw new Error(`${blocking} shot(s) can't play`);
      });
      await shot(elsewhere, 'package-imported');
    } finally {
      await other.close();
      await launched?.close();
    }
  },

  /**
   * M6 V3: each Cast's consistency script — imported, every scene's shots drafted, made into
   * Scenes by Prepare — and the outfits set: the same on every Scene but a changed pair's second.
   */
  async v3script(_ctx, page) {
    for (const castId of V3_CASTS) {
      const scenes = V3_SCENES.length + 2 * (V3_PAIRS[castId] ?? []).length;
      await openScene(page, castId);
      await v3DropDuplicates(page, castId);
      if (!(await v3Script(page, castId))) {
        // Scripts live on Script now (Scene links there), as the shortscene phase goes.
        await go(page, `/script?character=${castId}`);
        await page.getByTestId('script-import').first().click({ timeout: 60_000 });
        await page.getByTestId('script-import-text').fill(v3ScriptText(castId));
        await attempt(page, `${castId}: script reads as ${scenes} scenes`, async () => {
          const summary = (await page.getByTestId('script-summary').textContent())?.trim() ?? '';
          log('summary:', summary);
          if (!summary.startsWith(`${scenes} scenes`)) throw new Error(summary);
        });
        await page.getByTestId('script-keep').click();
        await page.getByTestId('script-reading').waitFor({ timeout: 30_000 });
      }
      // Kept to IndexedDB on a short debounce: wait for it.
      let script = await v3Script(page, castId);
      for (let tries = 0; !script && tries < 20; tries += 1) {
        await page.waitForTimeout(500);
        script = await v3Script(page, castId);
      }
      if (!script) throw new Error(`${castId}: the script was not kept`);
      await go(page, `/script?character=${castId}&script=${script.id}`);
      await page.getByTestId('script-reading').waitFor({ timeout: 60_000 });
      const ids = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid^="script-scene-"]')]
          .map(el => el.getAttribute('data-testid')!.slice('script-scene-'.length))
          .filter(id => !id.includes('-make') && !id.includes('~'))
      );
      for (const sceneId of ids) {
        const drafted = (await v3Script(page, castId))?.shots ?? [];
        if (drafted.some(shot => shot.sceneId === sceneId)) continue;
        await attempt(page, `${castId}: draft ${sceneId}`, async () => {
          const scene = page.getByTestId(`script-scene-${sceneId}`);
          if ((await scene.getAttribute('open')) === null) await scene.locator('summary').click();
          await page.getByTestId(`script-shots-draft-${sceneId}`).click();
          await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).first().waitFor();
        });
      }
      const shots = (await v3Script(page, castId))?.shots ?? [];
      log(
        castId,
        shots.length,
        'shots:',
        shots.map(shot => `${shot.sceneId}/${shot.purpose}`).join(', ')
      );
      await page.getByTestId('script-prepare-run').click({ timeout: 60_000 });
      log('prepare:', (await page.getByTestId('script-prepare-note').textContent())?.trim());
      await shot(page, `v3-${castId}-prepared`);
      const made = await v3Scenes(page, castId);
      const slots = Object.fromEntries(
        made.map(({ scene, role, changed }) => [
          scene.id,
          {
            wardrobeId: role === 'pair-second' && changed ? V3_CHANGED : V3_OUTFIT,
            wardrobeAuto: false,
          },
        ])
      );
      log(castId, 'outfits set on', await patchSceneSlots(page, slots), 'Scenes');
      for (const { scene, role, changed } of made)
        log('  ', scene.name, role, changed ? 'changed' : '', slots[scene.id]!.wardrobeId);
    }
  },

  /**
   * M6 V3: one run per Cast with every one of its five Scenes on SCENE_V3_ENGINE (and the pairs
   * too when SCENE_V3_PAIRS=1). Each new take, with its engine and role, goes to v3-takes.json.
   */
  async v3run(_ctx, page) {
    // 'default': no engine pinned — each Scene renders on the install's own engine (a Short's
    // Qwen-Image-2512 edits on Edit 2511), as a player's would.
    const engine = process.env.SCENE_V3_ENGINE as V3Engine | 'default';
    if (engine !== 'default' && !V3_ENGINES.includes(engine))
      throw new Error(`SCENE_V3_ENGINE: default or one of ${V3_ENGINES.join(', ')}`);
    const pairs = process.env.SCENE_V3_PAIRS === '1';
    const file = join(OUT, 'v3-takes.json');
    for (const castId of V3_CASTS) {
      await openScene(page, castId);
      if (process.env.SCENE_AUTO_REVIEW === '1') await autoReviewOn(page);
      const made = await v3Scenes(page, castId);
      // M8 T7: SCENE_V3_ONLY_PAIRS=1 renders the pairs alone (their places are locations now).
      const onlyPairs = process.env.SCENE_V3_ONLY_PAIRS === '1';
      const included = made.filter(entry =>
        onlyPairs ? entry.role !== 'eval' : entry.role === 'eval' || pairs
      );
      for (const { scene } of included)
        await pinSceneEngine(page, castId, scene.id, engine === 'default' ? '' : engine);
      const script = (await v3Script(page, castId))!;
      await go(page, `/script?character=${castId}&script=${script.id}`);
      await page.getByTestId('script-prepare-run').click({ timeout: 60_000 });
      await toRunOnScene(page);
      for (const { scene } of made.filter(entry => !included.includes(entry))) {
        const box = page
          .getByTestId(`scene-run-item-${scene.id}`)
          .locator('input[type="checkbox"]');
        if (await box.isChecked()) await box.uncheck();
      }
      // The pairs were kept for Cut (v3cut): a pairs-only run renders them again all the same — a
      // prepared run leaves kept Scenes out, so each is put back in.
      if (onlyPairs) {
        const skipKept = page.getByTestId('scene-run-skip-kept');
        if (await skipKept.isChecked()) await skipKept.uncheck();
        for (const { scene } of included) {
          const box = page
            .getByTestId(`scene-run-item-${scene.id}`)
            .locator('input[type="checkbox"]');
          if (!(await box.isChecked())) await box.check();
        }
      }
      await page.getByTestId('scene-run-max-takes').fill('60');
      await page.getByTestId('scene-run-max-minutes').fill('600');
      await page.waitForTimeout(800);
      const items = await page
        .locator('[data-testid^="scene-run-item-"][data-queued="true"]')
        .allTextContents();
      log(castId, 'plan:', (await page.getByTestId('scene-run-summary').textContent())?.trim());
      for (const item of items) log('  ', item);
      await attempt(page, `${castId}: every queued Scene on ${engine}`, async () => {
        if (items.length !== included.length)
          throw new Error(`${items.length} queued, ${included.length} wanted`);
        if (engine !== 'default' && items.some(item => !item.includes(engine)))
          throw new Error(items.join(' | '));
      });
      await shot(page, `v3-${castId}-${engine}-planned`);
      const before = new Map(
        made.map(({ scene }) => [
          scene.id,
          new Set(scene.takes.map(take => (take as { id: string }).id)),
        ])
      );
      const started = Date.now();
      await page.getByTestId('scene-run-start').click();
      // A paused run waits for a person: stop watching it (its reason is logged below).
      const run = await waitForRun(
        page,
        entry => ['done', 'stopped', 'cancelled', 'paused'].includes(entry.state ?? ''),
        8 * 60
      );
      log(castId, engine, 'run', run.state, 'in', Math.round((Date.now() - started) / 1000), 's');
      await attempt(page, `${castId} ${engine}: run done`, async () => {
        if (run.state !== 'done') throw new Error(`${run.state}: ${run.stopReason ?? ''}`);
      });
      const after = await v3Scenes(page, castId);
      const all = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown[]) : [];
      const added = after.flatMap(({ scene, role, changed }) =>
        (scene.takes as Array<{ id: string; promptId?: string; at: number }>)
          .filter(take => !before.get(scene.id)?.has(take.id))
          .map(take => ({
            castId,
            sceneId: scene.id,
            scene: scene.name,
            role,
            ...(role === 'eval' ? {} : { changed }),
            ...(process.env.SCENE_V3_VARIANT ? { variant: process.env.SCENE_V3_VARIANT } : {}),
            engine,
            outfit: (scene.slot as { wardrobeId?: string }).wardrobeId,
            takeId: take.id,
            promptId: take.promptId ?? take.id,
            at: new Date(take.at).toISOString(),
          }))
      );
      for (const take of added) log('  take', take.scene, take.promptId);
      await attempt(page, `${castId} ${engine}: a take in every queued Scene`, async () => {
        const got = new Set(added.map(take => take.sceneId));
        const missing = included.filter(({ scene }) => !got.has(scene.id));
        if (missing.length) throw new Error(missing.map(({ scene }) => scene.name).join(', '));
      });
      writeFileSync(file, `${JSON.stringify([...all, ...added], null, 2)}\n`);
      await shot(page, `v3-${castId}-${engine}-done`);
    }
  },

  /**
   * M6 V3: Cut over each Cast's pairs — each pair Scene's one take kept (no choice to make), then
   * Cut from Scenes, logging its continuity findings next to what each pair should give.
   */
  async v3cut(_ctx, page) {
    for (const castId of V3_CASTS) {
      await openScene(page, castId);
      const made = await v3Scenes(page, castId);
      for (const { scene, role } of made) {
        if (role === 'eval' || scene.keptTakeId || !scene.takes.length) continue;
        await attempt(page, `${castId}: keep ${scene.name}`, async () => {
          await go(page, `/scene?character=${castId}&scene=${scene.id}`);
          await expectValue(page.getByTestId('scene-name'), scene.name, 60_000);
          await page.getByTestId('scene-take-keep-0').click();
          await page.waitForTimeout(1000);
        });
      }
      await go(page, `/cut?from=scenes&character=${castId}`);
      await page.getByTestId('cut-continuity-section').waitFor({ timeout: 180_000 });
      await page.waitForTimeout(5000);
      const findings = await page
        .locator(
          '[data-testid^="cut-finding-"]:not([data-testid*="-undo-"]):not([data-testid*="-dismiss-"]):not([data-testid*="-accept-"])'
        )
        .evaluateAll(list =>
          list.map(
            el =>
              `${el.getAttribute('data-testid')!.slice('cut-finding-'.length)} · ${el.textContent?.replace(/\s+/g, ' ').trim().slice(0, 160)}`
          )
        );
      log(castId, findings.length, 'Cut findings');
      for (const line of findings) log('  ', line);
      for (const pair of V3_PAIRS[castId] ?? [])
        log('   expected:', pair.heading, pair.changed ? 'outfit jump on the second' : 'nothing');
      await shot(page, `v3-${castId}-cut`);
    }
  },

  /**
   * M6 V3: a local review sheet (OUT/review/index.html) — every take of the set with its picture
   * as the Scene shows it, its findings (It's fine / It's real) and Looks wrong, and Cut's
   * outfit-jump findings with both pictures. Its Save writes v3-review.json for v3report; nothing
   * is written to the app.
   */
  async v3sheet(_ctx, page) {
    const { takes, byPrompt, scenes, plates } = await v3Stored(page);
    const dir = join(OUT, 'review');
    mkdirSync(join(dir, 'img'), { recursive: true });
    const fetchTo = async (url: string, name: string) => {
      // The media routes want the API token even with sign-in off (the app's pages send it).
      const response = await page.request.get(new URL(url, BASE).toString(), {
        headers: { 'x-prompt-api-token': apiToken() },
      });
      if (!response.ok()) return undefined;
      const type = response.headers()['content-type'] ?? '';
      const file = `img/${name}.${type.includes('jpeg') ? 'jpg' : type.includes('webp') ? 'webp' : 'png'}`;
      writeFileSync(join(dir, file), await response.body());
      return file;
    };
    const castPlates: Record<string, string> = {};
    for (const [castId, url] of Object.entries(plates)) {
      const file = await fetchTo(url, `plate-${castId}`);
      if (file) castPlates[castId] = file;
    }
    const rows = [];
    for (const take of takes) {
      const entry = byPrompt.get(take.promptId);
      const shown = scenes
        .flatMap(scene => scene.takes)
        .find(entry => entry.id === take.takeId || entry.promptId === take.promptId);
      const url = shown?.imageUrl;
      const picture = url ? await fetchTo(url, take.promptId.slice(0, 8)) : undefined;
      rows.push({
        ...take,
        picture,
        checked: Boolean(entry?.playChecks && Object.keys(entry.playChecks).length),
        findings: entry
          ? findingsForGalleryEntry(entry).map(finding => ({
              id: finding.id,
              rule: finding.rule,
              label: CONTINUITY_RULE_LABELS[finding.rule],
              evidence: finding.evidence,
            }))
          : [],
      });
      log(
        '  ',
        take.castId,
        take.engine,
        take.scene,
        picture ?? `no picture (${url ?? 'no take'})`
      );
    }
    // M8 T7: each pair's two shots side by side, per way its place was given — the same room?
    const placePairs: Array<Record<string, unknown>> = [];
    for (const first of rows.filter(row => row.role === 'pair-first' && row.picture)) {
      const number = Number.parseInt(first.scene, 10);
      const variant = first.variant ?? 'none';
      const id = `${first.castId}:${number}:${variant}`;
      if (placePairs.some(pair => pair.id === id)) continue;
      const second = rows.find(
        row =>
          row.castId === first.castId &&
          row.role === 'pair-second' &&
          Number.parseInt(row.scene, 10) === number + 1 &&
          (row.variant ?? 'none') === variant &&
          row.picture
      );
      if (!second) continue;
      placePairs.push({
        id,
        castId: first.castId,
        variant,
        first: first.scene,
        second: second.scene,
        firstPicture: first.picture,
        secondPicture: second.picture,
      });
    }
    // Cut's cross-shot findings: each pair's second Scene against its first.
    const pairs = [];
    for (const castId of V3_CASTS) {
      const made = scenes.filter(scene => scene.castId === castId);
      // Cut opens on the active Cast whatever `?character=` says: make it this one first.
      await openScene(page, castId);
      await go(page, `/cut?from=scenes&character=${castId}`);
      await page.getByTestId('cut-continuity-section').waitFor({ timeout: 180_000 });
      await page.waitForTimeout(5000);
      const ids = await page
        .locator('[data-testid^="cut-finding-"]')
        .evaluateAll(list =>
          list
            .map(el => el.getAttribute('data-testid')!.slice('cut-finding-'.length))
            .filter(id => id.startsWith('scenes:') && id.endsWith(':outfit-jump'))
        );
      for (const id of ids) {
        const sceneId = id.split(':')[1];
        const second = made.find(scene => scene.id === sceneId);
        // Its pair's first Scene is the shot before it: "7A" follows "6A".
        const number = Number.parseInt(second?.name ?? '', 10);
        const first = made.find(scene => scene.name.startsWith(`${number - 1}A `));
        // The kept take's picture from the rows above (else any of the Scene's takes).
        const pictureOf = (scene?: (typeof made)[number]) =>
          (
            rows.find(row => scene?.keptTakeId && row.takeId === scene.keptTakeId) ??
            rows.find(row => row.sceneId === scene?.id && row.picture)
          )?.picture;
        pairs.push({
          id,
          castId,
          rule: 'outfit-jump',
          label: CONTINUITY_RULE_LABELS['outfit-jump'],
          first: first?.name,
          second: second?.name,
          firstPicture: pictureOf(first),
          secondPicture: pictureOf(second),
          evidence: `${first?.slot.wardrobeId ?? '?'} → ${second?.slot.wardrobeId ?? '?'}`,
        });
      }
    }
    writeFileSync(
      join(dir, 'index.html'),
      readFileSync(join(import.meta.dirname, 'v3-review-sheet.html'), 'utf8').replace(
        /\/\*DATA\*\/\s*null/,
        // Answers are kept per set (pages opened from disk can share one storage).
        JSON.stringify({
          rows,
          pairs,
          placePairs,
          plates: castPlates,
          key: `castcut-review:${OUT}`,
        })
      )
    );
    log(
      'sheet:',
      join(dir, 'index.html'),
      '·',
      rows.length,
      'takes ·',
      pairs.length,
      'Cut findings'
    );
  },

  /**
   * M8 T7: each pair's place as a location record (V3_PLACE_LOOKS; Lena's with a rendered picture),
   * and the pair Scenes set there. Then `SCENE_V3_ONLY_PAIRS=1 SCENE_V3_VARIANT=location v3run`.
   */
  async v3places(_ctx, page) {
    const locations: Array<Record<string, unknown>> = [];
    const set: Record<string, Record<string, unknown>> = {};
    for (const castId of V3_CASTS) {
      await openScene(page, castId);
      const made = await v3Scenes(page, castId);
      for (const { scene, role } of made) {
        if (role === 'eval') continue;
        const place = scene.name.match(/^\d+A (\S+)/)?.[1] ?? '';
        const spec = V3_PLACE_LOOKS[`${castId}:${place}`];
        if (!spec) continue;
        const id = `loc-t7-${castId.replace(/^cast-/, '')}-${place.toLowerCase()}`;
        if (!locations.some(entry => entry.id === id)) {
          const outdoors = /beach/i.test(place);
          const photo = spec.photo
            ? await renderEmptyPlace(page, spec.name, spec.look, outdoors)
            : undefined;
          locations.push({
            id,
            name: spec.name,
            setting: outdoors ? 'EXT' : 'INT',
            look: spec.look,
            aliases: [],
            ...(photo ? { photo } : {}),
            createdAt: Date.now(),
          });
          log('  location', spec.name, photo ? `with picture ${photo}` : 'words only');
        }
        set[scene.id] = { locationId: id };
      }
    }
    await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
    await putAppKv(page, { 'castcut-locations-v1': locations });
    const changed = await patchSceneSlots(page, set);
    log('pair Scenes set in their locations:', changed);
  },

  /**
   * M7 T5: face match across the Casts — every take against its own Cast's plate and the other's,
   * through the app's face-match route (the check's own measure): v3-faces.json, for v3report.
   */
  async v3faces(_ctx, page) {
    const { takes, byPrompt, plates } = await v3Stored(page);
    // The face-match route reads ComfyUI images only: each Cast's plate goes to ComfyUI's input
    // folder (as the app uploads it at queue time), each take is its ComfyUI output.
    const comfy = process.env.SCENE_COMFY ?? 'http://127.0.0.1:8188';
    const view = (filename: string, subfolder: string, type: string) =>
      `/api/comfyui/view?${new URLSearchParams({ filename, subfolder, type }).toString()}`;
    const references: Record<string, string> = {};
    for (const [castId, url] of Object.entries(plates)) {
      const picture = await page.request.get(new URL(url, BASE).toString(), {
        headers: { 'x-prompt-api-token': apiToken() },
      });
      if (!picture.ok()) continue;
      const name = `t5-plate-${castId}.png`;
      const uploaded = await page.request.post(`${comfy}/upload/image`, {
        multipart: {
          image: { name, mimeType: 'image/png', buffer: await picture.body() },
          overwrite: 'true',
        },
      });
      if (uploaded.ok()) references[castId] = view(name, '', 'input');
    }
    const score = async (referenceUrl: string | undefined, imageUrl: string) => {
      if (!referenceUrl) return null;
      for (let tries = 0; tries < 5; tries += 1) {
        const response = await page.request.post(new URL('/api/face-match', BASE).toString(), {
          headers: { 'x-prompt-api-token': apiToken() },
          data: { referenceUrl, imageUrl },
          timeout: 180_000,
        });
        // The API's rate limit (120 a minute): wait as asked, then again.
        if (response.status() === 429) {
          await page.waitForTimeout(Number(response.headers()['retry-after'] ?? '30') * 1000);
          continue;
        }
        const result = (await response.json().catch(() => ({}))) as {
          available?: boolean;
          similarity?: number;
          reason?: string;
          error?: string;
        };
        if (result.available && typeof result.similarity === 'number')
          return Math.round(result.similarity * 1000) / 1000;
        log('   no face match:', response.status(), result.reason ?? result.error ?? '');
        return null;
      }
      return null;
    };
    const rows = [];
    for (const take of takes) {
      const image = byPrompt.get(take.promptId)?.images?.[0];
      if (!image?.filename) continue;
      const url = view(image.filename, image.subfolder ?? '', image.type || 'output');
      const other = V3_CASTS.find(castId => castId !== take.castId);
      const own = await score(references[take.castId], url);
      const cross = other ? await score(references[other], url) : null;
      rows.push({ promptId: take.promptId, cast: take.castId, engine: take.engine, own, cross });
      log('  ', take.castId, take.engine, take.scene, 'own', own, 'other', cross);
    }
    writeFileSync(join(OUT, 'v3-faces.json'), `${JSON.stringify(rows, null, 2)}\n`);
  },

  /**
   * M6 V3: the set's checks against your labels (v3-review.json from the sheet; SCENE_V3_LABELS
   * for another path), by C5's checkQuality and labelledFindings — per rule, and per engine:
   * v3-table.md and v3-labels.json (ids and labels only). Takes that were never checked are left
   * out, so a Looks wrong on one is not counted as a miss.
   */
  async v3report(_ctx, page) {
    const { takes, byPrompt } = await v3Stored(page);
    const review = JSON.parse(
      readFileSync(process.env.SCENE_V3_LABELS ?? join(OUT, 'v3-review.json'), 'utf8')
    ) as {
      decisions: Record<string, 'dismissed' | 'accepted'>;
      /** The takes rejected (Looks wrong). */
      looksWrong: string[];
      /** M7 T5's sheet: the takes marked Good, and why each rejected one is wrong. */
      approved?: string[];
      wrongBecause?: Record<string, WrongReason[]>;
      /** M8 T7: each pair (cast:number:variant) — the same room, or not. */
      places?: Record<string, 'same' | 'different'>;
    };
    const looksWrong = new Set(review.looksWrong);
    const wrongBecause = review.wrongBecause ?? {};
    const setEntries = takes.flatMap(take => {
      const entry = byPrompt.get(take.promptId);
      if (!entry?.playChecks || !Object.keys(entry.playChecks).length) return [];
      return [
        {
          ...entry,
          playerVerdict: looksWrong.has(take.promptId)
            ? { verdict: 'looks-wrong' as const, at: 0 }
            : undefined,
        } as ComfyGalleryEntry,
      ];
    });
    const decisions: FindingDecision[] = Object.entries(review.decisions).map(([id, decision]) => ({
      id,
      decision,
      at: 0,
    }));
    const quality = checkQuality(setEntries, decisions);
    const lines = [
      '| Rule | Found | Confirmed (check right) | False positives (check wrong) | Not decided |',
      '| --- | --- | --- | --- | --- |',
      // Your own Rejects are labels, not a check.
      ...quality.rows
        .filter(row => row.rule !== 'looks-wrong')
        .map(
          row =>
            `| ${row.label}${row.decidedOnly ? ' ¹' : ''} | ${row.found} | ${row.accepted} | ${row.dismissed} | ${row.found - row.accepted - row.dismissed} |`
        ),
      '',
      `Misses (marked Looks wrong, no check flagged it): ${quality.missed}`,
      '',
      '| Still rule | Rejected for its reason | Flagged by it | Missed |',
      '| --- | --- | --- | --- |',
      ...ruleMisses(setEntries, wrongBecause).map(
        row => `| ${row.label} | ${row.wrong} | ${row.wrong - row.missed} | ${row.missed} |`
      ),
      '',
      `Takes judged: ${review.approved?.length ?? 0} good, ${looksWrong.size} rejected (${
        [...looksWrong].filter(id => !(wrongBecause[id] ?? []).length).length
      } with no reason); Auto-review ran on ${
        setEntries.filter(entry => autoReviewed(entry.playChecks).length).length
      } of ${setEntries.length} checked takes.`,
      '',
      '| Engine | Takes checked | Face match: found / real | Pose match: found / real | Outfit check: found / real | Place check: found / real | Rejected |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const engine of V3_ENGINES) {
      const mine = setEntries.filter(
        entry => takes.find(take => take.promptId === entry.promptId)?.engine === engine
      );
      const tally = (rule: string) => {
        const ids = mine.flatMap(entry =>
          findingsForGalleryEntry(entry)
            .filter(finding => finding.rule === rule)
            .map(finding => finding.id)
        );
        return `${ids.length} / ${ids.filter(id => review.decisions[id] === 'accepted').length}`;
      };
      lines.push(
        `| ${engine} | ${mine.length} | ${tally('face-miss')} | ${tally('pose-miss')} | ${tally('outfit-miss')} | ${tally('place-miss')} | ${mine.filter(entry => looksWrong.has(entry.promptId)).length} |`
      );
    }
    // M8 T7: is a pair's place the same room, by how it was given?
    if (review.places && Object.keys(review.places).length) {
      const byVariant = new Map<string, { same: number; judged: number }>();
      for (const [id, verdict] of Object.entries(review.places)) {
        const variant = id.split(':').at(-1) ?? 'none';
        const entry = byVariant.get(variant) ?? { same: 0, judged: 0 };
        entry.judged += 1;
        if (verdict === 'same') entry.same += 1;
        byVariant.set(variant, entry);
      }
      lines.push(
        '',
        "| The pair's place given as | Pairs judged | Same room |",
        '| --- | --- | --- |',
        ...[...byVariant].map(
          ([variant, entry]) => `| ${variant} | ${entry.judged} | ${entry.same} |`
        )
      );
    }
    // M7 T5: does the face check tell the two Casts apart? (v3faces; the still bar is 0.4.)
    const facesFile = join(OUT, 'v3-faces.json');
    if (existsSync(facesFile)) {
      const faces = JSON.parse(readFileSync(facesFile, 'utf8')) as Array<{
        own: number | null;
        cross: number | null;
      }>;
      const spread = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return sorted.length
          ? `${sorted[0]!.toFixed(2)}–${sorted.at(-1)!.toFixed(2)} (median ${sorted[Math.floor(sorted.length / 2)]!.toFixed(2)})`
          : '—';
      };
      const own = faces.flatMap(row => (row.own === null ? [] : [row.own]));
      const cross = faces.flatMap(row => (row.cross === null ? [] : [row.cross]));
      lines.push(
        '',
        '| Face match, against | Takes | Similarity | Under the still bar (0.4) |',
        '| --- | --- | --- | --- |',
        `| Its own Cast’s plate | ${own.length} | ${spread(own)} | ${own.filter(value => value < 0.4).length} (would be flagged: false alarms) |`,
        `| The other Cast’s plate | ${cross.length} | ${spread(cross)} | ${cross.filter(value => value < 0.4).length} (would be flagged: caught) |`
      );
    }
    writeFileSync(join(OUT, 'v3-table.md'), `${lines.join('\n')}\n`);
    writeFileSync(
      join(OUT, 'v3-labels.json'),
      `${JSON.stringify(
        {
          findings: labelledFindings(setEntries, decisions).map(({ id, rule, label }) => ({
            id,
            rule,
            label,
          })),
          looksWrong: [...looksWrong].sort(),
          ...(review.approved ? { approved: [...review.approved].sort() } : {}),
          ...(review.wrongBecause
            ? {
                wrongBecause: Object.fromEntries(
                  Object.entries(wrongBecause)
                    .filter(([id, reasons]) => looksWrong.has(id) && reasons.length)
                    .sort(([a], [b]) => a.localeCompare(b))
                ),
              }
            : {}),
        },
        null,
        2
      )}\n`
    );
    // The set itself (ids, engines, scenes and each take's check values; no pictures).
    writeFileSync(
      join(OUT, 'v3-set.json'),
      `${JSON.stringify(
        takes.map(take => {
          const checks = byPrompt.get(take.promptId)?.playChecks;
          const reviewed = autoReviewed(checks);
          return {
            promptId: take.promptId,
            cast: take.castId,
            scene: take.scene,
            role: take.role,
            ...(take.changed !== undefined ? { changed: take.changed } : {}),
            engine: take.engine,
            outfit: take.outfit,
            checked: Boolean(checks && Object.keys(checks).length),
            ...(typeof checks?.pose === 'number'
              ? { pose: checks.pose, poseMiss: checks.poseMiss === true }
              : {}),
            ...(typeof checks?.face === 'number'
              ? { face: checks.face, faceMiss: checks.faceMiss === true }
              : {}),
            ...(reviewed.length
              ? {
                  autoReview: Object.fromEntries(
                    reviewed.map(key => [key, checks?.[key as 'outfitMiss'] ?? ''])
                  ),
                }
              : {}),
          };
        }),
        null,
        2
      )}\n`
    );
    console.log(lines.join('\n'));
  },

  /** Import the Cast files (the Cast page's Import), each with its plate. */
  /**
   * Part 19, a half-hour episode, on one install: setup episode epshots eprun epcut. The lead is
   * SCENE_CAST, the second person EPISODE_PARTNER (a Cast id); the premise EPISODE_PREMISE.
   * `episode` writes it (Write an episode…: outline, every scene), keeps it and says who's who.
   */
  async episode(_ctx, page) {
    await openScene(page, V2_CAST);
    // EPISODE_SCRIPT_FILE: a screenplay of your own (Fountain) imported instead of written by the
    // LLM — then Who's who and Make … Cast as below.
    const own = process.env.EPISODE_SCRIPT_FILE?.trim();
    if (own) {
      // Scripts live on Script (Scene links there).
      await go(page, `/script?character=${V2_CAST}`);
      await page.getByTestId('script-import').first().click({ timeout: 60_000 });
      await page.getByTestId('script-import-text').fill(readFileSync(own, 'utf8'));
      log(
        'summary:',
        (
          await page
            .getByTestId('script-summary')
            .textContent()
            .catch(() => '')
        )?.trim()
      );
      return await episodeKeepAndCast(page);
    }
    await openMore(page);
    await page.getByTestId('script-write-episode').click({ timeout: 120_000 });
    const sheet = page.getByTestId('episode-writer');
    // Written for the lead: the sheet names whom (the script belongs to the page's Cast).
    const forWhom = (await sheet.textContent({ timeout: 30_000 })) ?? '';
    if (!forWhom.includes(`For ${EP_LEAD_NAME}:`)) {
      throw new Error(
        `the writer is for someone else (${forWhom.match(/For [^:]+:/)?.[0] ?? '?'})`
      );
    }
    await sheet.getByTestId('episode-premise').fill(EP_PREMISE);
    await sheet.getByTestId('episode-minutes').fill(String(EP_MINUTES));
    await sheet.getByTestId('episode-tone').fill(EP_TONE);
    const started = Date.now();
    // The model sometimes writes no usable outline: ask again (twice more) before giving up.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await sheet.getByTestId('episode-write-outline').click();
      const ready = await sheet
        .getByTestId('episode-outline')
        .waitFor({ timeout: 600_000 })
        .then(() => true)
        .catch(() => false);
      if (ready) break;
      log('no outline — asking again');
      if (attempt === 2) throw new Error('the LLM wrote no outline three times');
    }
    const scenes = await sheet.locator('[data-testid^="episode-scene-"]').count();
    log(
      'outline:',
      (await sheet.getByTestId('episode-outline').locator('p').first().textContent())?.trim(),
      '·',
      scenes,
      'scenes in',
      Math.round((Date.now() - started) / 1000),
      's'
    );
    await shot(page, 'episode-outline');
    // Every scene written: Carry on after a scene the model failed twice (up to 5 times).
    for (let pass = 0; pass < 6; pass += 1) {
      const write = sheet.getByTestId('episode-write-scenes');
      if (!(await write.isVisible().catch(() => false))) break;
      await write.click();
      const until = Date.now() + 90 * 60_000;
      while (Date.now() < until) {
        await page.waitForTimeout(5000);
        if (
          !(await sheet
            .getByTestId('episode-busy')
            .isVisible()
            .catch(() => false))
        )
          break;
      }
      const written = await sheet.locator('[data-written="true"]').count();
      log(
        'written',
        written,
        'of',
        scenes,
        'after',
        Math.round((Date.now() - started) / 60_000),
        'min'
      );
    }
    await sheet.getByTestId('episode-use').click();
    const text = await page.getByTestId('script-import-text').inputValue();
    writeFileSync(join(OUT, 'episode.fountain'), text);
    log('screenplay', text.length, 'characters → episode.fountain');
    log(
      'summary:',
      (
        await page
          .getByTestId('script-summary')
          .textContent()
          .catch(() => '')
      )?.trim()
    );
    await episodeKeepAndCast(page);
  },

  /**
   * Part 19: start the episode's stills again on another engine (EPISODE_ENGINE, a label) — every
   * take the episode's Scenes hold is marked rejected (kept on the Scene, restorable, never picked),
   * the kept take let go, the run discarded. The next `eprun` renders all of them again.
   */
  async epreset(_ctx, page) {
    await openScene(page, V2_CAST);
    if (process.env.EPISODE_ENGINE !== '-') {
      await setEngine(page, process.env.EPISODE_ENGINE ?? 'Qwen-Image 2.1 Turbo (8-step)');
    }
    // EPISODE_RESET_SCENES="1G,2A": only those shots (their labels) let go, to render again.
    const only = (process.env.EPISODE_RESET_SCENES ?? '')
      .split(',')
      .map(label => label.trim())
      .filter(Boolean);
    // EPISODE_RESET_EDITS='{"9E":{"slot":{"sceneHints":"…"},"allowCompanions":true}}': what each
    // of those shots says changed as it is let go (a Scene drafted before a fix to its words).
    const edits = JSON.parse(process.env.EPISODE_RESET_EDITS || '{}') as Record<
      string,
      { slot?: Record<string, unknown>; [field: string]: unknown }
    >;
    await page.waitForTimeout(3000);
    // Written with no app page open (it would write its own copy back).
    await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
    const reset = () =>
      page.evaluate(
        ({ castId, labels, edits, clipsOnly, marksOnly }) =>
          new Promise<{ scenes: number; takes: number }>((resolve, reject) => {
            const request = indexedDB.open('comfy-prompt-studio-v1');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const db = request.result;
              const store = db.transaction('kv', 'readwrite').objectStore('kv');
              const get = store.get('comfy-prompt-tool-settings-tools-v1');
              get.onsuccess = () => {
                const record = get.result as {
                  value: {
                    tools: {
                      scene?: {
                        scenes?: Array<{
                          castId: string;
                          fromScript?: unknown;
                          keptTakeId?: string;
                          takes: Array<{ review?: string }>;
                          updatedAt: number;
                        }>;
                        run?: unknown;
                      };
                    };
                    updatedAt?: number;
                  };
                };
                const scene = record.value.tools.scene;
                if (!scene?.scenes) return reject(new Error('no stored Scenes'));
                const now = Date.now();
                let scenes = 0;
                let takes = 0;
                scene.scenes = scene.scenes.map((entry, index) => {
                  if (entry.castId !== castId || !entry.fromScript) return entry;
                  const label = (entry as { name?: string }).name?.split(' ')[0] ?? '';
                  // EPISODE_RESET_MARKS=1: those shots' edits only (a continuous take marked):
                  // their takes, clips and the run stay.
                  if (marksOnly) {
                    if (!labels.includes(label)) return entry;
                    scenes += 1;
                    return { ...entry, ...(edits[label] ?? {}), updatedAt: now + index };
                  }
                  // EPISODE_RESET_CLIPS=lines: the clips of the shots with a line let go (their
                  // stills kept) — animated again by epanimate.
                  if (clipsOnly) {
                    const slot = (
                      entry as unknown as { slot: { line?: string; partnerLine?: string } }
                    ).slot;
                    // With EPISODE_RESET_SCENES, those shots' clips (a line or not); else every line's.
                    if (
                      labels.length
                        ? !labels.includes(label)
                        : !slot.line?.trim() && !slot.partnerLine?.trim()
                    )
                      return entry;
                    scenes += 1;
                    return {
                      ...entry,
                      takes: entry.takes.map(take => {
                        const {
                          clipUrl: _clip,
                          clipPromptId: _clipId,
                          ...still
                        } = take as Record<string, unknown>;
                        if (_clip) takes += 1;
                        return still as typeof take;
                      }),
                      updatedAt: now + index,
                    };
                  }
                  if (labels.length && !labels.includes(label)) return entry;
                  scenes += 1;
                  takes += entry.takes.length;
                  const { keptTakeId: _kept, ...rest } = entry;
                  const edit = edits[label];
                  return {
                    ...rest,
                    ...(edit ?? {}),
                    ...(edit?.slot
                      ? {
                          slot: {
                            ...(entry as unknown as { slot: Record<string, unknown> }).slot,
                            ...edit.slot,
                          },
                        }
                      : {}),
                    takes: entry.takes.map(take => ({ ...take, review: 'rejected' })),
                    updatedAt: now + index,
                  };
                });
                if (!clipsOnly && !marksOnly) delete scene.run;
                // The page opens on its active Scene and gives that one its clip back as it loads
                // (11D, 11E, then 5E were never animated again): open on one not let go of.
                // (No named helpers in here: tsx's __name helper doesn't exist in the page.)
                if (clipsOnly && labels.length) {
                  const withActive = scene as { activeSceneId?: string };
                  const named = scene.scenes as unknown as Array<{
                    id?: string;
                    name?: string;
                    castId: string;
                  }>;
                  const active = named.find(entry => entry.id === withActive.activeSceneId);
                  if (active && labels.includes(active.name?.split(' ')[0] ?? '')) {
                    const other = named.find(
                      entry =>
                        entry.castId === castId && !labels.includes(entry.name?.split(' ')[0] ?? '')
                    );
                    if (other?.id) withActive.activeSceneId = other.id;
                  }
                }
                if (typeof record.value.updatedAt === 'number') record.value.updatedAt = now;
                const put = store.put(record);
                put.onsuccess = () => {
                  db.close();
                  resolve({ scenes, takes });
                };
                put.onerror = () => reject(put.error);
              };
            };
          }),
        {
          castId: V2_CAST,
          labels: only,
          edits,
          clipsOnly: process.env.EPISODE_RESET_CLIPS === 'lines',
          marksOnly: process.env.EPISODE_RESET_MARKS === '1',
        }
      );
    const counts = await reset();
    log('reset', counts.scenes, 'Scenes ·', counts.takes, 'takes marked rejected · run discarded');
    // The run's panel is on Scene.
    await openScene(page, V2_CAST);
    await page.waitForTimeout(5000);
    // The Scene the page had open last (the last one animated) got its clip back from the page as
    // it loaded — 11D, then 11E, were never animated again (2026-11-16): let go of once more.
    if (process.env.EPISODE_RESET_CLIPS === 'lines') {
      await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
      const again = await reset();
      if (again.takes) log('clips back after the page opened, let go again:', again.takes);
      await openScene(page, V2_CAST);
      await page.waitForTimeout(5000);
    }
    // A copy synced back from the server can bring the old run back: discard it here too (not
    // when only clips were let go: Animate the kept takes needs that run).
    if (
      process.env.EPISODE_RESET_CLIPS !== 'lines' &&
      process.env.EPISODE_RESET_MARKS !== '1' &&
      (await page
        .getByTestId('scene-run')
        .isVisible()
        .catch(() => false))
    ) {
      await page.getByTestId('scene-run-discard').click();
      await page.getByTestId('confirm-dialog-confirm').click();
      log('an old run came back from the server copy — discarded');
    }
    log('engine now:', (await page.getByTestId('tool-engine-chip').textContent())?.trim());
  },

  /**
   * Shoot from the masters (scene-master.ts): every script scene's shots cut from its kept wide
   * master and kept — run after the masters are kept (srvrun), before epanimate.
   */
  async epmasters(_ctx, page) {
    await openScene(page, V2_CAST);
    const shoot = page.getByTestId('scene-shoot-from-masters');
    // A run left "running" by a closed browser (its lease still fresh) hides the button: cancel it.
    if (!(await shoot.isVisible({ timeout: 20_000 }).catch(() => false))) {
      const cancel = page.getByTestId('scene-run-cancel').first();
      if (await cancel.isVisible().catch(() => false)) {
        log('cancelling a run left running');
        await cancel.click();
      }
    }
    await shoot.waitFor({ timeout: 120_000 });
    log('offered:', (await shoot.textContent())?.trim());
    const started = Date.now();
    await shoot.click();
    let said = '';
    const until = Date.now() + 180 * 60_000;
    while (Date.now() < until) {
      const done = page.getByTestId('scene-shoot-from-masters-done');
      if (await done.isVisible().catch(() => false)) {
        log('✓', (await done.textContent())?.trim());
        break;
      }
      const now = ((await shoot.textContent().catch(() => '')) ?? '').trim();
      if (now && now !== said) {
        said = now;
        log('  ', now.slice(0, 120));
      }
      await page.waitForTimeout(15_000);
    }
    log('shot from the masters in', Math.round((Date.now() - started) / 60_000), 'min');
    await page.waitForTimeout(5000);
  },

  /** Part 19: every scene's shots drafted (the LLM, else the rules). */
  async epshots(_ctx, page) {
    await openScene(page, V2_CAST);
    const script = await v2Script(page);
    if (!script) throw new Error('no script — run the episode phase first');
    await go(page, `/script?character=${V2_CAST}&script=${script.id}`);
    await openMore(page);
    await page.getByTestId('script-reading').waitFor({ timeout: 120_000 });
    const ids = await page
      .locator('details[data-testid^="script-scene-"]')
      .evaluateAll(list =>
        list
          .map(el => (el as HTMLElement).dataset.testid!.replace('script-scene-', ''))
          .filter(id => !id.includes('-shot'))
      );
    log(ids.length, 'scenes');
    for (const sceneId of ids) {
      await attempt(page, `draft ${sceneId}`, async () => {
        const scene = page.getByTestId(`script-scene-${sceneId}`);
        if ((await scene.getAttribute('open')) === null) await scene.locator('summary').click();
        const before = await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).count();
        if (before) return;
        const llm = page.getByTestId(`script-shots-draft-llm-${sceneId}`);
        // Wait for the button: the scene was just opened, and an instant isVisible() missed it
        // for 37 of 40 scenes (2026-11-20) — the LLM was never asked, and the rules drafted them.
        const asked = await llm
          .waitFor({ state: 'visible', timeout: 15_000 })
          .then(() => true)
          .catch(() => false);
        let why = asked ? '' : 'no Draft with the LLM button (is the LLM on?)';
        if (asked) {
          await llm.click();
          const error = page.getByTestId(`script-shots-draft-error-${sceneId}`);
          await Promise.race([
            page
              .locator(`[data-testid^="script-shot-${sceneId}~"]`)
              .first()
              .waitFor({ timeout: 180_000 }),
            error.waitFor({ timeout: 180_000 }),
          ]).catch(() => undefined);
          if (await error.isVisible().catch(() => false)) why = (await error.innerText()).trim();
          else if (!(await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).count()))
            why = 'timed out after 180 s';
        }
        if (!(await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).count())) {
          log(sceneId, `LLM draft gave nothing (${why}) — the rules draft it`);
          await page.getByTestId(`script-shots-draft-${sceneId}`).click();
          await page.locator(`[data-testid^="script-shot-${sceneId}~"]`).first().waitFor();
        }
      });
    }
    const drafted = (await v2Script(page))?.shots ?? [];
    log('drafted', drafted.length, 'shots');
    await shot(page, 'episode-shots');
  },

  /** Part 19: an episode run — keep the best take, one redo, no animating — to the end. */
  async eprun(_ctx, page) {
    await openScene(page, V2_CAST);
    // The clips' engine when it animates (EPISODE_CLIP_ENGINE, as epanimate).
    if (process.env.EPISODE_ANIMATE)
      await setClipEngine(page, process.env.EPISODE_CLIP_ENGINE?.trim());
    // The stills' engine, set before the run (EPISODE_ENGINE, a label; '-' leaves the page's).
    if (process.env.EPISODE_ENGINE !== '-') {
      await setEngine(page, process.env.EPISODE_ENGINE ?? 'Qwen-Image 2.1 Turbo (8-step)');
    }
    const script = await v2Script(page);
    if (!script) throw new Error('no script');
    await go(page, `/script?character=${V2_CAST}&script=${script.id}`);
    // A run already there (a resume): Script links to it on Scene; else prepare one.
    const runThere = await page
      .getByTestId('script-open-run')
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    if (runThere) await toRunOnScene(page);
    else {
      await page.getByTestId('script-prepare-run').click({ timeout: 120_000 });
      log('prepare:', (await page.getByTestId('script-prepare-note').textContent())?.trim());
      await toRunOnScene(page);
      await page.getByTestId('scene-run-auto-keep').check();
      await page.getByTestId('scene-run-auto-redo').selectOption(String(EP_REDO));
      // EPISODE_ANIMATE=all animates every kept take, =lines only the shots where someone speaks.
      const animate = process.env.EPISODE_ANIMATE;
      if (animate === 'all' || animate === 'lines') {
        await page.getByTestId('scene-run-auto-animate').check();
        await page.getByTestId('scene-run-auto-animate-only').selectOption(animate);
      }
      log('plan:', (await page.getByTestId('scene-run-summary').textContent())?.trim());
      await shot(page, 'episode-run-prepared');
    }
    // The run judges takes by their checks: Auto-review adds outfit, place and action to face and pose.
    if (process.env.EPISODE_AUTO_REVIEW !== '0') await autoReviewOn(page);
    const started = Date.now();
    await page.getByTestId('scene-run-start').click({ timeout: 60_000 });
    let last = 0;
    const run = await waitForRun(
      page,
      entry => {
        const done = Object.keys(entry.outcomes ?? {}).length;
        if (Date.now() - last > 10 * 60_000) {
          last = Date.now();
          log(
            new Date().toISOString().slice(11, 16),
            entry.state,
            done,
            'done',
            entry.stopReason ? `· ${entry.stopReason}` : ''
          );
        }
        // A pause (a take that wasn't queued, a Scene that didn't open) is resumed, once a minute.
        if (entry.state === 'paused')
          void page
            .getByTestId('scene-run-start')
            .click()
            .catch(() => undefined);
        return ['done', 'cancelled'].includes(entry.state ?? '');
      },
      EP_HOURS * 60
    );
    // From the run's own records: its log keeps only the latest entries.
    const flaggedCount = Object.keys(run.flagged ?? {}).length;
    const redos = Object.values(run.attempts ?? {}).reduce((sum, n) => sum + Math.max(0, n - 1), 0);
    log(
      'episode run',
      run.state,
      'in',
      Math.round((Date.now() - started) / 60_000),
      'min ·',
      Object.keys(run.outcomes ?? {}).length,
      'Scenes ·',
      Object.keys(run.outcomes ?? {}).length - flaggedCount,
      'kept clean ·',
      flaggedCount,
      'flagged ·',
      redos,
      'redos'
    );
    writeFileSync(join(OUT, 'episode-run.json'), JSON.stringify(run, null, 1));
    await shot(page, 'episode-run-done');
  },

  /**
   * FINISHING_PLAN Phase 3's gate, small: a run of SRV_TAKES Scenes from the Cast's script,
   * rendered by the server (the run panel's "Render on the server"), the page closed. After the
   * first take is kept, ComfyUI is restarted (POST /v2/manager/reboot; SRV_REBOOT=0 skips it).
   * Then the run must finish by itself with one take a Scene (redo off) — no duplicates — and the
   * page, opened again, show it done. Writes SCENE_OUT/server-run.json.
   * SRV_TIER=preview|final runs it at that tier (Phase 5; server-run-<tier>.json; SRV_FINAL_ENGINE=fibo
   * picks the fast Final); SRV_ONE_ROOM=1
   * ticks One room a scene.
   */
  async srvrun(_ctx, page) {
    const takes = Number(process.env.SRV_TAKES ?? 6);
    const comfy = process.env.SRV_COMFY ?? 'http://127.0.0.1:8188';
    await openScene(page, V2_CAST);
    if (process.env.EPISODE_ENGINE !== '-') {
      await setEngine(page, process.env.EPISODE_ENGINE ?? 'Qwen-Image 2.1 Turbo (8-step)');
    }
    // The script: SRV_SCRIPT_ID, else the Short on the board (shortscene's), else the Cast's first.
    const shortLink = (
      (await toolSettings(page)) as { day?: { shortLink?: { scriptId?: string } } }
    ).day?.shortLink?.scriptId;
    const scriptId = process.env.SRV_SCRIPT_ID || shortLink || (await v2Script(page))?.id;
    if (!scriptId) throw new Error('no script');
    log('script', scriptId);
    await go(page, `/script?character=${V2_CAST}&script=${scriptId}`);
    await page.getByTestId('script-prepare-run').click({ timeout: 120_000 });
    await toRunOnScene(page);
    await page.getByTestId('scene-run-auto-keep').check();
    await page.getByTestId('scene-run-auto-redo').selectOption(process.env.SRV_REDO ?? '0');
    // SRV_SKIP_KEPT=1: only the Scenes with no kept take (a few shots rendered again).
    if (process.env.SRV_SKIP_KEPT === '1') await page.getByTestId('scene-run-skip-kept').check();
    else await page.getByTestId('scene-run-skip-kept').uncheck();
    await page.getByTestId('scene-run-max-takes').fill(String(takes));
    // Scenes with a kept take were left out when the run was prepared: the first ones put back.
    const items = page.locator('[data-testid^="scene-run-item-"] input[type="checkbox"]');
    const count = await items.count();
    for (let i = 0; i < Math.min(count, takes); i += 1) await items.nth(i).check();
    // SRV_TIER=preview|final (Phase 5): the run's tier — it sets keep, redo and the server itself.
    const tier = process.env.SRV_TIER;
    if (tier === 'preview' || tier === 'final') {
      await page.getByTestId(`scene-run-tier-${tier}`).click();
      // SRV_FINAL_ENGINE=fibo: the fast Final (Fibo 2.0), picked in the panel as you would.
      if (tier === 'final' && process.env.SRV_FINAL_ENGINE === 'fibo') {
        const fibo = page.getByTestId('scene-run-final-engine-fibo');
        if (
          !(await fibo
            .waitFor({ timeout: 90_000 })
            .then(() => true)
            .catch(() => false))
        ) {
          // Not offered: what the page itself gets from ComfyUI's inventory.
          const seen = await page.evaluate(async () => {
            const response = await fetch('/api/comfyui/object-info');
            const data = (await response.json().catch(() => ({}))) as {
              models?: {
                clipLoaderTypes?: string[];
                unets?: string[];
                clips?: string[];
                vaes?: string[];
              };
            };
            return {
              status: response.status,
              fibo2ClipType: data.models?.clipLoaderTypes?.includes('fibo2'),
              fiboUnets: data.models?.unets?.filter(name => /fibo/i.test(name)),
            };
          });
          log('fast Final not offered; the page sees', JSON.stringify(seen));
          await shot(page, 'final-engine-missing');
        }
        await fibo.click({ timeout: 5_000 });
        log(
          'final on:',
          (await page.getByTestId('scene-run-final-engine-note').textContent())?.trim()
        );
      }
      if (tier === 'final' && process.env.SRV_REDO) {
        // The tier locks the episode settings: its own redo (one) stands.
        log('final tier: one redo (SRV_REDO ignored)');
      }
    } else {
      // Every run renders on the server now; an older build had a box for it.
      const onServer = page.getByTestId('scene-run-on-server');
      if (await onServer.count()) await onServer.check();
    }
    // SRV_ONE_ROOM=1: one room a scene (each script scene's empty room rendered once).
    if (process.env.SRV_ONE_ROOM === '1') await page.getByTestId('scene-run-one-room').check();
    log('plan:', (await page.getByTestId('scene-run-summary').textContent())?.trim());
    await shot(page, 'server-run-prepared');
    // SRV_PREPARE_ONLY=1: stop at the prepared run (nothing rendered).
    if (process.env.SRV_PREPARE_ONLY === '1') return;
    const started = Date.now();
    // Why an earlier Start didn't go, if one didn't: only a new reason counts below.
    const reasonBefore =
      ((await toolSettings(page).catch(() => ({}))) as { scene?: { run?: V2Run } }).scene?.run
        ?.stopReason ?? '';
    await page.getByTestId('scene-run-start').click({ timeout: 60_000 });
    // Start sends the run once the plate's cut-out is ready (2 min at most): never leave the page
    // before then, or nothing is sent (a run sent before it failed every shot, 2026-12-11).
    if (
      await page
        .getByTestId('scene-run-waiting-cutout')
        .waitFor({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false)
    ) {
      log("Start is waiting for the plate's cut-out");
    }
    const run = await waitForRun(
      page,
      entry =>
        entry.state === 'running' ||
        (entry.stopReason !== reasonBefore &&
          /cut-out (isn.t ready|didn.t finish)/.test(entry.stopReason ?? '')),
      5
    );
    if (run.state !== 'running') throw new Error(`the run didn't start: ${run.stopReason}`);
    const runId = (run as { id?: string }).id ?? '';
    if (!runId) throw new Error('no run id');
    log('server run', runId, 'started — leaving the page');
    await page.goto(`${BASE}/manifest.json`, { waitUntil: 'domcontentloaded' });

    type Patch = {
      seq: number;
      patch: {
        run?: V2Run & { log?: Array<{ event: string; sceneId?: string; detail?: string }> };
      };
    };
    const patches = async (): Promise<Patch[]> => {
      const response = await page.request.get(`${BASE}/api/scene-runs/server?runId=${runId}`, {
        headers: appAuth(),
      });
      if (!response.ok()) {
        // Said, not taken as "no news": a run the runner can't read would otherwise sit until
        // SRV_MINUTES (a 401 here once hid a finished run for its whole wait).
        const said = `run state not read (HTTP ${response.status()})`;
        if (said !== unread) log(said);
        unread = said;
        return [];
      }
      unread = '';
      return ((await response.json()) as { patches?: Patch[] }).patches ?? [];
    };
    let unread = '';
    let rebooted = process.env.SRV_REBOOT === '0';
    const seenQueued = new Map<string, string>();
    let last = '';
    let latest: V2Run | undefined;
    const until = Date.now() + Number(process.env.SRV_MINUTES ?? 90) * 60_000;
    for (;;) {
      if (Date.now() > until) throw new Error(`server run not done in time (${unread || last})`);
      const rows = await patches();
      latest = rows.at(-1)?.patch.run ?? latest;
      // Every queued event seen (the run's own log keeps only the latest entries).
      for (const row of rows)
        for (const entry of row.patch.run?.log ?? [])
          if (entry.event === 'queued' && entry.sceneId)
            seenQueued.set(`${(entry as { at?: number }).at}|${entry.detail}`, entry.sceneId);
      const done = Object.keys(latest?.outcomes ?? {}).length;
      const now = `${latest?.state} ${done} done`;
      if (now !== last) {
        log(new Date().toISOString().slice(11, 19), 'server run:', now);
        last = now;
      }
      if (
        !rebooted &&
        done >= Number(process.env.SRV_REBOOT_AFTER ?? 1) &&
        latest?.state === 'running'
      ) {
        // A take in flight now? The reboot lands on it; else on the next one queued.
        const response = await fetch(`${comfy}/v2/manager/reboot`, { method: 'POST' }).catch(
          () => null
        );
        log('ComfyUI restart asked:', response?.status ?? 'no answer');
        rebooted = true;
      }
      if (latest && ['done', 'cancelled', 'paused'].includes(latest.state ?? '')) break;
      await page.waitForTimeout(10_000);
    }
    const queuedPerScene: Record<string, number> = {};
    for (const sceneId of seenQueued.values()) {
      queuedPerScene[sceneId] = (queuedPerScene[sceneId] ?? 0) + 1;
    }
    // More jobs than the run's own tries (a redo is a try): a duplicate.
    const duplicates = Object.entries(queuedPerScene).filter(
      ([sceneId, n]) => n > Math.max(1, latest?.attempts?.[sceneId] ?? 1)
    );
    log(
      'server run',
      latest?.state,
      'in',
      Math.round((Date.now() - started) / 60_000),
      'min ·',
      Object.keys(latest?.outcomes ?? {}).length,
      'Scenes ·',
      Object.keys(latest?.flagged ?? {}).length,
      'flagged ·',
      duplicates.length ? `DUPLICATES ${JSON.stringify(duplicates)}` : 'one take a Scene',
      latest?.stopReason ? `· ${latest.stopReason}` : ''
    );
    writeFileSync(
      join(OUT, tier ? `server-run-${tier}.json` : 'server-run.json'),
      JSON.stringify(
        { run: latest, queuedPerScene, rebooted, minutes: (Date.now() - started) / 60_000 },
        null,
        1
      )
    );
    // The page, opened again, catches up.
    await openScene(page, V2_CAST);
    await waitForRun(
      page,
      entry => (entry as { id?: string }).id === runId && entry.state === latest?.state,
      3
    );
    await shot(page, 'server-run-done');
  },

  /**
   * The partner in the picture (2026-11-06): the episode's shots of Rob rendered Lena alone. Give
   * a few of his Scenes what a script Scene now gets when its shot shows the partner — "Duo ·
   * companions" on and "the two of them together" in the beat — and render each once.
   */
  async eppair(_ctx, page) {
    const lead = process.env.EPISODE_LEAD_NAME ?? 'Lena';
    const partner = process.env.EPISODE_PARTNER_NAME ?? 'Rob';
    // A static file of the app's origin: its storage, and no app page to write its copy back.
    await page.goto(`${BASE}/manifest.json`, { waitUntil: 'domcontentloaded' });
    const scenes = (await v2Scenes(page)) as Array<
      V2Scene & { slot: { sceneHints?: string }; partnerCharacterId?: string }
    >;
    const withPartner = scenes.filter(scene => scene.partnerCharacterId);
    const lines = withPartner
      .filter(scene => scene.slot.sceneHints?.includes(`${partner} says`))
      .slice(0, Number(process.env.PAIR_LINES ?? 3));
    const wide = withPartner
      .filter(scene => /Establishing/.test(scene.name) && !/CAVE/.test(scene.name))
      .slice(0, 1);
    const picked = [...lines, ...wide];
    log('pair test on', picked.map(scene => scene.name).join(' | '));
    await page.evaluate(
      ({ ids, prefix }) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const store = db.transaction('kv', 'readwrite').objectStore('kv');
            const get = store.get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              const record = get.result;
              const scene = record.value.tools.scene;
              const now = Date.now();
              scene.scenes = scene.scenes.map(
                (entry: { id: string; slot: { sceneHints?: string } }, index: number) => {
                  if (!ids.includes(entry.id)) return entry;
                  const hints = `${prefix} ${(entry.slot.sceneHints ?? '').replace(prefix, '').trim()}`;
                  return {
                    ...entry,
                    allowCompanions: true,
                    slot: { ...entry.slot, sceneHints: hints, sceneHintsTyped: hints },
                    updatedAt: now + index,
                  };
                }
              );
              record.value.updatedAt = now;
              const put = store.put(record);
              put.onsuccess = () => {
                db.close();
                resolve();
              };
              put.onerror = () => reject(put.error);
            };
          };
        }),
      {
        ids: picked.map(scene => scene.id),
        prefix: `${lead} and ${partner}, the two of them together.`,
      }
    );
    const results: Array<{ name: string; promptId?: string; imageUrl?: string; status?: string }> =
      [];
    for (const scene of picked) {
      await attempt(page, `pair ${scene.name}`, async () => {
        await go(page, `/scene?character=${V2_CAST}&scene=${scene.id}`);
        await page.getByTestId('scene-queue-take').waitFor({ timeout: 60_000 });
        await page.waitForTimeout(2000);
        const before = (await sceneStill(page))?.promptId;
        await page.getByTestId('scene-queue-take').click();
        const still = await waitForTake(page, before, scene.name.slice(0, 24), 15);
        results.push({
          name: scene.name,
          promptId: still.promptId,
          imageUrl: still.imageUrl,
          status: still.status,
        });
        if (still.imageUrl) {
          const bytes = await page.request.get(new URL(still.imageUrl, BASE).href, {
            headers: appAuth(),
          });
          if (!bytes.ok()) log(`pair still not read (HTTP ${bytes.status()})`);
          else writeFileSync(join(OUT, `pair-${results.length}.png`), await bytes.body());
        }
        await shot(page, `pair-${results.length}`);
      });
    }
    writeFileSync(join(OUT, 'pair.json'), JSON.stringify(results, null, 1));
  },

  /**
   * Part 19: the episode cut — music by scene, lines read, the long film. EPISODE_CUT_SCRIPT=<id>
   * cuts that script's Scenes alone (Cut's ?script=; the Cast's other Scenes left out). The Scene
   * page is opened first: a server run's takes reach this browser there (its patches).
   */
  /**
   * After a Final rendered on the server: the run's "Animate the kept takes", started on the page
   * and waited for (EPISODE_HOURS at most) — each kept take made a clip.
   */
  /**
   * Calibration (the anatomy check, 2026-11-22): every Scene of the Cast set to an adult mood —
   * ADULT_MOOD (default intimate) with ADULT_MIX (default duo) — in the page's own store, as
   * setClipEngine writes it, then the Scene opened again. Needs a server with the adult setting on.
   */
  async adultmood(_ctx, page) {
    const mood = process.env.ADULT_MOOD?.trim() || 'intimate';
    const mix = process.env.ADULT_MIX?.trim() || 'duo';
    await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
    const changed = await page.evaluate(
      ({ mood, mix, cast }) =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const store = db.transaction('kv', 'readwrite').objectStore('kv');
            const get = store.get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              const record = get.result as {
                value: { tools: Record<string, Record<string, unknown>>; updatedAt?: number };
              };
              const tools = record.value.tools;
              tools.day = { ...(tools.day ?? {}), dayMood: mood, intimateMix: mix };
              const scene = (tools.scene ?? {}) as { scenes?: Array<Record<string, unknown>> };
              let n = 0;
              for (const entry of scene.scenes ?? []) {
                if (entry.castId !== cast) continue;
                entry.dayMood = mood;
                entry.intimateMix = mix;
                n += 1;
              }
              record.value.updatedAt = Date.now();
              const put = store.put(record);
              put.onsuccess = () => {
                db.close();
                resolve(n);
              };
              put.onerror = () => reject(put.error);
            };
          };
        }),
      { mood, mix, cast: V2_CAST }
    );
    log('adult mood', mood, mix, 'on', changed, 'Scenes');
    if (!changed) problems.push('adultmood: no Scenes to set');
    await openScene(page, V2_CAST);
  },

  async epanimate(_ctx, page) {
    await openScene(page, V2_CAST);
    await setClipEngine(page, process.env.EPISODE_CLIP_ENGINE?.trim());
    const button = page.getByTestId('scene-run-animate-kept');
    // The run's panel is on Script now (an older build showed it on Scene).
    if (
      !(await button.waitFor({ timeout: 20_000 }).then(
        () => true,
        () => false
      ))
    ) {
      const script = await v2Script(page);
      if (!script) throw new Error('no script to animate');
      await go(page, `/script?character=${V2_CAST}&script=${script.id}`);
    }
    await button.waitFor({ timeout: 180_000 });
    log('offered:', (await button.textContent())?.trim());
    await button.click();
    // ANIMATE_SCENES: only these Scenes (comma-separated ids) — the test film's clip shots. The
    // kept takes' animate chains a continuous take and hears a spoken line (run-loop-server.ts).
    const only = (process.env.ANIMATE_SCENES ?? '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean);
    if (only.length) await includeOnlyScenes(page, only);
    log('plan:', (await page.getByTestId('scene-run-summary').textContent())?.trim());
    await shot(page, 'animate-kept-prepared');
    // The Shots before it starts: the clips it made are counted from them, not from its log.
    const before = (await v2Scenes(page)) as unknown as Parameters<typeof clipsMade>[0];
    await page.getByTestId('scene-run-start').click({ timeout: 60_000 });
    // Started: running, before waiting for it to end (a run already done must not count).
    await waitForRun(page, run => run.state === 'running', 5);
    const started = Date.now();
    await waitForRun(
      page,
      run => run.state === 'done' || run.state === 'cancelled' || run.state === 'paused',
      Number(process.env.EPISODE_HOURS ?? EP_HOURS) * 60
    );
    const run = ((await toolSettings(page)).scene as { run?: V2Run } | undefined)?.run;
    const runIds = (
      (run as { items?: Array<{ sceneId: string; include?: boolean }> } | undefined)?.items ?? []
    )
      .filter(item => item.include !== false)
      .map(item => item.sceneId);
    const after = (await v2Scenes(page)) as unknown as Parameters<typeof clipsMade>[0];
    const animated = clipsMade(before, after, runIds);
    log(
      'animate run',
      run?.state,
      '·',
      animated,
      'clips made in',
      Math.round((Date.now() - started) / 60_000),
      'min',
      run?.stopReason ? `· ${run.stopReason}` : ''
    );
    if (run?.state !== 'done') problems.push(`epanimate: the run ended ${run?.state}`);
    if (animated < runIds.length) {
      // Each Shot that came up short, by id: its outcome in the run, and whether the run recorded
      // its clip as failed (run.clipFailed). Ids only, no names.
      const made = new Set(shotsWithNewClip(before, after, runIds));
      const outcomes = (run?.outcomes ?? {}) as Record<string, string>;
      const failed = new Set(
        Object.keys(
          ((run as { clipFailed?: Record<string, unknown> } | undefined)?.clipFailed ??
            {}) as object
        )
      );
      const short = runIds
        .filter(id => !made.has(id))
        .map(
          id => `${id} ${outcomes[id] ?? 'no outcome'}${failed.has(id) ? ' (clip failed)' : ''}`
        );
      problems.push(
        `epanimate: ${animated} clips made for the run's ${runIds.length} Shots — ${short.join(', ')}`
      );
    }
    await shot(page, 'animated');
  },

  /**
   * After a Preview run (srvrun with SRV_TIER=preview): the run's "Animate the previews at
   * Draft", started on the page and waited for — each preview made a Draft clip (MiniMax-H3 at
   * 768 with ANIMPREV_ENGINE=h3, the default). Writes SCENE_OUT/animate-previews.json: the run's
   * log, and each preview's clip.
   */
  async animprev(_ctx, page) {
    await openScene(page, V2_CAST);
    await setClipEngine(page, process.env.ANIMPREV_ENGINE?.trim() || 'h3');
    const button = page.getByTestId('scene-run-animate-previews');
    await button.waitFor({ timeout: 180_000 });
    log('offered:', (await button.textContent())?.trim());
    await button.click();
    log('plan:', (await page.getByTestId('scene-run-summary').textContent())?.trim());
    await shot(page, 'animate-previews-prepared');
    await page.getByTestId('scene-run-start').click({ timeout: 60_000 });
    const started = Date.now();
    await waitForRun(
      page,
      run => run.state === 'done' || run.state === 'cancelled' || run.state === 'paused',
      Number(process.env.ANIMPREV_MINUTES ?? 120)
    );
    const run = ((await toolSettings(page)).scene as { run?: V2Run } | undefined)?.run;
    type Take = { id: string; tier?: string; clipUrl?: string; clipPromptId?: string };
    const scenes = (await v2Scenes(page)) as Array<V2Scene & { takes: Take[] }>;
    const clips = scenes.flatMap(scene =>
      scene.takes
        .filter(take => take.tier === 'preview' && take.clipUrl)
        .map(take => ({
          scene: scene.name,
          take: take.id,
          clipUrl: take.clipUrl,
          clipPromptId: take.clipPromptId,
        }))
    );
    const outcomes = Object.values(run?.outcomes ?? {});
    log(
      'animate previews',
      run?.state,
      'in',
      Math.round((Date.now() - started) / 60_000),
      'min ·',
      outcomes.filter(value => value === 'landed').length,
      'landed ·',
      outcomes.filter(value => value === 'failed').length,
      'failed ·',
      clips.length,
      'preview takes with a clip',
      run?.stopReason ? `· ${run.stopReason}` : ''
    );
    writeFileSync(
      join(OUT, 'animate-previews.json'),
      JSON.stringify({ run, clips, minutes: (Date.now() - started) / 60_000 }, null, 1)
    );
    if (run?.state !== 'done') problems.push(`animprev: the run ended ${run?.state}`);
    await shot(page, 'animate-previews-done');
  },

  /**
   * After animprev: the script's animatic in Cut (/cut?from=script) — each planned shot as its
   * Scene's kept take or newest preview. Counts the shots that play as clips (marked ▶ on the
   * timeline) against the previews animprev animated, then plays the cut and checks the picture
   * moves (two canvas samples a second apart differ). Writes SCENE_OUT/animatic-cut.json.
   */
  async animcut(_ctx, page) {
    await openScene(page, V2_CAST);
    const script = await v2Script(page);
    if (!script) throw new Error('no script');
    const expected = existsSync(join(OUT, 'animate-previews.json'))
      ? (
          JSON.parse(readFileSync(join(OUT, 'animate-previews.json'), 'utf8')) as {
            clips: unknown[];
          }
        ).clips.length
      : undefined;
    await go(page, `/cut?from=script&character=${V2_CAST}&script=${encodeURIComponent(script.id)}`);
    await page.getByTestId('cut-animatic').waitFor({ timeout: 180_000 });
    const blocks = page.locator('[data-testid^="cut-timeline-shot-"]');
    await blocks.first().waitFor({ timeout: 120_000 });
    await page.waitForTimeout(4000);
    const shots = await blocks.evaluateAll(list =>
      list.map(el => ({
        key: (el as HTMLElement).dataset.testid!.replace('cut-timeline-shot-', ''),
        title: (el as HTMLElement).title,
        // A clip's block shows the still it starts from; its label starts "▶ " (CutTimeline).
        clip: (el.textContent ?? '').includes('▶'),
        filmstrip: Boolean(el.querySelector('[data-testid="cut-timeline-filmstrip"]')),
      }))
    );
    const clips = shots.filter(entry => entry.clip).length;
    log('animatic:', shots.length, 'shots ·', clips, 'clips · animprev made', expected ?? '?');
    for (const entry of shots)
      log('  ', entry.clip ? 'clip ' : 'still', entry.title, entry.filmstrip ? '(filmstrip)' : '');
    await shot(page, 'animatic-cut');
    const sample = () =>
      page.getByTestId('cut-preview-canvas').evaluate(el => {
        const canvas = el as HTMLCanvasElement;
        const ctx = canvas.getContext('2d');
        if (!ctx) return [] as number[];
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const out: number[] = [];
        for (let i = 0; i < data.length; i += 4 * 211)
          out.push(data[i]! + data[i + 1]! + data[i + 2]!);
        return out;
      });
    await page.getByTestId('cut-preview-play').click();
    await page.waitForTimeout(1500);
    const a = await sample();
    const timeA = (await page.getByTestId('cut-preview-time').textContent())?.trim();
    await page.waitForTimeout(1000);
    const b = await sample();
    const timeB = (await page.getByTestId('cut-preview-time').textContent())?.trim();
    const lit = a.reduce((sum, value) => sum + value, 0);
    const changed = a.length
      ? a.filter((value, i) => Math.abs(value - (b[i] ?? 0)) > 12).length / a.length
      : 0;
    log(
      'playing',
      timeA,
      '→',
      timeB,
      '· brightness',
      lit,
      '· pixels changed',
      `${Math.round(changed * 100)}%`
    );
    await shot(page, 'animatic-playing', false);
    writeFileSync(
      join(OUT, 'animatic-cut.json'),
      JSON.stringify({ shots, clips, expected, timeA, timeB, lit, changed }, null, 1)
    );
    if (expected !== undefined && clips < expected)
      problems.push(`animcut: ${clips} clips in the animatic, ${expected} previews animated`);
    if (!lit) problems.push('animcut: blank canvas');
    if (changed < 0.01) problems.push('animcut: the picture did not move while playing');
  },

  /**
   * A kept voice for the lead and each Cast member of the script (EPISODE_VOICE_NAMES, default
   * the lead's and EPISODE_PARTNER_NAME): Cast → Voice → Audition, the first kept (pick again on
   * the Cast page by ear). Talking clips on MiniMax-H3 then speak in it.
   */
  async voices(_ctx, page) {
    const names = (process.env.EPISODE_VOICE_NAMES ?? `${EP_LEAD_NAME},${EP_PARTNER_NAME}`)
      .split(',')
      .map(name => name.trim())
      .filter(Boolean);
    await go(page, `/characters/${V2_CAST}`);
    const people = await page.evaluate(
      () =>
        new Promise<Array<{ id: string; name: string; voice: boolean }>>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onsuccess = () => {
            const get = request.result
              .transaction('kv', 'readonly')
              .objectStore('kv')
              .get('comfy-prompt-characters-v1');
            get.onsuccess = () => {
              request.result.close();
              const list = (get.result?.value?.characters ?? []) as Array<Record<string, unknown>>;
              resolve(
                list.map(entry => ({
                  id: String(entry.id),
                  name: String(entry.name ?? ''),
                  voice: Boolean((entry.voice as { clip?: string } | undefined)?.clip),
                }))
              );
            };
          };
        })
    );
    for (const name of names) {
      const person = people.find(entry => entry.name.toLowerCase() === name.toLowerCase());
      if (!person) {
        problems.push(`voices: no Cast member named ${name}`);
        continue;
      }
      if (person.voice && process.env.EPISODE_VOICE_AGAIN !== '1') {
        log(name, 'has a kept voice already');
        continue;
      }
      await attempt(page, `${name}'s voice`, async () => {
        await go(page, `/characters/${person.id}`);
        // The voice is under the Bible tab: the header's "Add a voice" opens it there.
        await page
          .getByTestId('cast-profile-voice')
          .getByRole('button')
          .first()
          .click({ timeout: 120_000 });
        await page.getByTestId('cast-voice-audition').click({ timeout: 120_000 });
        await page.getByTestId('cast-voice-keep-0').waitFor({ timeout: 20 * 60_000 });
        await page.getByTestId('cast-voice-keep-0').click();
        await page.getByTestId('cast-voice-current').waitFor({ timeout: 10 * 60_000 });
        log(name, 'voice:', (await page.getByTestId('cast-voice-current').textContent())?.trim());
      });
      await shot(page, `voice-${name}`);
    }
  },

  async epcut(_ctx, page) {
    await openScene(page, V2_CAST);
    await page.waitForTimeout(30_000);
    const only = process.env.EPISODE_CUT_SCRIPT?.trim();
    await go(
      page,
      `/cut?from=scenes&character=${V2_CAST}${only ? `&script=${encodeURIComponent(only)}` : ''}`
    );
    const button = page.getByTestId('cut-film').first();
    await button.waitFor({ timeout: 300_000 });
    await page.waitForTimeout(5000);
    // EPISODE_CUT_TAKE_NEW=1: every shot whose Scene kept a new take since it was cut (a shot
    // rendered again) uses it — the pinned one was let go.
    if (process.env.EPISODE_CUT_TAKE_NEW === '1') {
      // The offers are on the Shots tab — Cut reopens the tab it was left on (Options, after the
      // last epcut), and none were found ("new takes used: 0", 2026-11-16).
      await page.getByTestId('cut-tab-shots').click();
      await page.waitForTimeout(1500);
      let taken = 0;
      for (let i = 0; i < 80; i += 1) {
        const use = page.locator('[data-testid^="cut-pin-"][data-testid$="-use"]').first();
        if (!(await use.isVisible().catch(() => false))) break;
        await use.click();
        taken += 1;
        await page.waitForTimeout(1500);
      }
      log('new takes used:', taken);
    }
    await page.getByTestId('cut-tab-options').click();
    // EPISODE_CUT_CROSSFADE=0.3: shots fade into each other; EPISODE_CUT_SCENE_BREAKS=1: a dip to
    // black where the script's scene changes.
    const crossfade = process.env.EPISODE_CUT_CROSSFADE?.trim();
    const breaks = process.env.EPISODE_CUT_SCENE_BREAKS === '1';
    if (crossfade || breaks) {
      const timing = page.getByTestId('cut-options-timing');
      await timing.waitFor({ timeout: 60_000 });
      if ((await timing.getAttribute('open')) === null) {
        await timing.locator('summary').first().click();
      }
      if (crossfade) await page.getByTestId(`cut-crossfade-${crossfade}`).click();
      if (breaks) {
        const toggle = page.getByTestId('cut-scene-breaks');
        if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
      }
      log('timing:', (await timing.locator('summary').first().textContent())?.trim());
    }
    // The Sound group remembers being closed (its switches then can't be clicked: the kept-voices
    // cut timed out on 2026-11-16): opened first.
    const soundGroup = page.getByTestId('cut-options-sound');
    await soundGroup.waitFor({ state: 'attached', timeout: 60_000 });
    if ((await soundGroup.getAttribute('open')) === null) {
      await soundGroup.locator('summary').first().click();
      await page.waitForTimeout(500);
    }
    const read = page.getByTestId('cut-read-lines');
    await read.waitFor({ timeout: 60_000 });
    if ((await read.getAttribute('aria-checked')) !== 'true') await read.click();
    // EPISODE_CUT_TITLE=1: an opening title card (no captions on the shots); EPISODE_CUT_CREDITS:
    // end credits, lines split on "|". Both in Text & logo, opened first.
    const titleCard = process.env.EPISODE_CUT_TITLE === '1';
    const credits = process.env.EPISODE_CUT_CREDITS?.trim();
    if (titleCard || credits) {
      const textGroup = page.getByTestId('cut-options-text');
      await textGroup.waitFor({ state: 'attached', timeout: 60_000 });
      if ((await textGroup.getAttribute('open')) === null) {
        await textGroup.locator('summary').first().click();
        await page.waitForTimeout(500);
      }
      if (titleCard) {
        const toggle = page.getByTestId('cut-opening-title');
        if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
        log('opening title card: on');
      }
      if (credits) {
        await page.getByTestId('cut-credits').fill(credits.split('|').join('\n'));
        log('credits:', credits.split('|').length, 'lines');
      }
    }
    // EPISODE_CUT_TIGHT=1 / 0: talking clips from just before their line to just after (or not).
    const tight = process.env.EPISODE_CUT_TIGHT;
    if (tight === '1' || tight === '0') {
      const toggle = page.getByTestId('cut-tight-lines');
      if ((await toggle.getAttribute('aria-checked')) !== String(tight === '1'))
        await toggle.click();
      log('tighten talking shots:', tight === '1' ? 'on' : 'off');
    }
    // EPISODE_CUT_CLIP_VOICES=1 / 0: talking clips play their line in the kept voice (or not).
    const clipVoices = process.env.EPISODE_CUT_CLIP_VOICES;
    if (clipVoices === '1' || clipVoices === '0') {
      const toggle = page.getByTestId('cut-clip-voices');
      if ((await toggle.getAttribute('aria-checked')) !== String(clipVoices === '1')) {
        await toggle.click();
      }
      log('kept voices on clips:', clipVoices === '1' ? 'on' : 'off');
    }
    // Portrait stills filled out to 16:9 (no black sides); EPISODE_WIDEN=0 leaves them boxed.
    if (process.env.EPISODE_WIDEN !== '0') {
      const widen = page.getByTestId('cut-widen');
      if (await widen.isVisible().catch(() => false)) {
        if ((await widen.getAttribute('aria-checked')) !== 'true') await widen.click();
      } else {
        problems.push('epcut: no Widen stills switch (is the cut wide?)');
      }
    }
    // Music by scene shows once the monitor has loaded the whole cut (every picture: minutes for
    // a long one). Not offered is a problem, not a note: the first episode went out silent.
    const music = page.getByTestId('cut-temp-music-make');
    await music.waitFor({ timeout: 15 * 60_000 }).catch(() => undefined);
    if (await music.isVisible().catch(() => false)) {
      const started = Date.now();
      await music.click();
      const until = Date.now() + 120 * 60_000;
      while (Date.now() < until) {
        await page.waitForTimeout(10_000);
        if ((await music.textContent())?.includes('Make the cues')) break;
      }
      log('music cues made in', Math.round((Date.now() - started) / 60_000), 'min');
    } else {
      problems.push('epcut: Music by scene was never offered — the film has no music');
      log('✗ no Music by scene offered');
      // What the page showed instead (the monitor still loading, an error…).
      await shot(page, 'epcut-no-music');
      log(
        '  monitor:',
        (
          (await page
            .locator('[data-testid^="cut-preview"]')
            .first()
            .textContent()
            .catch(() => '')) ?? ''
        )
          .trim()
          .slice(0, 200)
      );
    }
    // EPISODE_CUT_ROOM_TONE=1: each script scene's own sound looped under it (room-tone.ts).
    if (process.env.EPISODE_CUT_ROOM_TONE === '1') {
      const tones = page.getByTestId('cut-room-tone-make');
      if (await tones.isVisible().catch(() => false)) {
        const started = Date.now();
        await tones.click();
        const done = await page
          .getByTestId('cut-room-tone-done')
          .waitFor({ timeout: 60 * 60_000 })
          .then(() => true)
          .catch(() => false);
        log(
          done ? 'room tones made in' : '✗ room tones not made after',
          Math.round((Date.now() - started) / 60_000),
          'min'
        );
        if (!done) problems.push('epcut: Room tone by scene did not finish');
      } else {
        problems.push('epcut: Room tone by scene was never offered');
      }
    }
    await shot(page, 'episode-cut-ready');
    const filmsBefore = await page.getByTestId('cut-film-entry').count();
    const started = Date.now();
    await button.click();
    for (let i = 0; i < 20; i += 1) {
      await page.waitForTimeout(1500);
      if (
        await page
          .getByTestId('cut-blocked-dialog')
          .isVisible()
          .catch(() => false)
      ) {
        log('asked:', (await page.getByTestId('cut-blocked-ask').textContent())?.trim());
        await page.getByTestId('confirm-dialog-confirm').click();
      }
      if (
        await page
          .getByTestId('cut-problems-cut-anyway')
          .isVisible()
          .catch(() => false)
      ) {
        await page.getByTestId('cut-problems-cut-anyway').click();
      }
    }
    const until = Date.now() + 720 * 60_000;
    let said = '';
    let saidAt = Date.now();
    while (Date.now() < until) {
      if ((await page.getByTestId('cut-film-entry').count()) > filmsBefore) break;
      const now =
        (
          await page
            .getByTestId('cut-status')
            .textContent()
            .catch(() => '')
        )?.trim() ?? '';
      if (now && now !== said) {
        said = now;
        saidAt = Date.now();
        log('  ', now.slice(0, 160));
      }
      // The render failed (ffmpeg's error in the status), or nothing has moved in half an hour:
      // stop, said — a failed straight-cut render was waited on all night (2026-11-17).
      if (/\[Parsed_|\bError\b|failed|could not/i.test(said) || Date.now() - saidAt > 30 * 60_000) {
        problems.push(`epcut: the cut stopped — ${said.slice(0, 160) || 'no word for 30 min'}`);
        break;
      }
      await page.waitForTimeout(15_000);
    }
    log('episode cut in', Math.round((Date.now() - started) / 60_000), 'min');
    await attempt(page, 'the episode is cut', async () => {
      if ((await page.getByTestId('cut-film-entry').count()) <= filmsBefore)
        throw new Error(said || 'no film');
    });
    await shot(page, 'episode-cut-done');
  },

  /**
   * Short (the Day page) for real: nine moments written from an idea, then Make the short — a run
   * on Scene over them (checks, the best take kept, a redo) that cuts itself — reloaded once
   * mid-run (it resumes), and the kept takes back on the board. SHORT_IDEA, SHORT_MOMENTS (9).
   */
  async shortmake(_ctx, page) {
    const want = Number(process.env.SHORT_MOMENTS ?? 9);
    await go(page, `/day?character=${V2_CAST}`);
    const dayOf = async () =>
      (
        (await toolSettings(page).catch(() => ({}))) as {
          day?: {
            slots?: Array<{ id: string; sceneHints?: string }>;
            stills?: Array<{ slotId: string; status?: string }>;
            shortLink?: { scriptId: string };
          };
        }
      ).day ?? {};
    // The board's length: + / − until it has the moments asked for.
    for (let i = 0; i < 16; i += 1) {
      const n = (await dayOf()).slots?.length ?? 0;
      if (n === want) break;
      await page
        .getByTestId(n < want ? 'day-length-more' : 'day-length-less')
        .first()
        .click();
      await page.waitForTimeout(600);
    }
    log('moments on the board:', (await dayOf()).slots?.length);
    // Write the day from an idea (the LLM fills each moment). Typing before hydration is wiped.
    const idea =
      process.env.SHORT_IDEA ??
      'A slow Sunday by the sea: coffee at the café, the fish market, a swim, dinner on the pier';
    const before = JSON.stringify((await dayOf()).slots?.map(slot => slot.sceneHints ?? ''));
    const started = Date.now();
    // Typed before hydration, the idea is wiped and the click lost: type, check it stayed, click,
    // and give it a minute to change the board — again if it didn't.
    const slotsNow = async () =>
      JSON.stringify((await dayOf()).slots?.map(slot => slot.sceneHints ?? ''));
    let written = 0;
    for (let tries = 0; tries < 6; tries += 1) {
      const input = page.getByTestId('day-idea-input').first();
      await input.fill(idea);
      await page.waitForTimeout(1500);
      if ((await input.inputValue()) !== idea) continue;
      await page.getByTestId('day-idea-write').first().click();
      for (let waited = 0; waited < 60; waited += 3) {
        await page.waitForTimeout(3000);
        if ((await slotsNow()) !== before) break;
      }
      if ((await slotsNow()) !== before) break;
      log('Write the day changed nothing — again');
    }
    // The LLM's beats land together; a retry for missing ones a little later.
    for (let waited = 0; waited < 60; waited += 3) {
      written = ((await dayOf()).slots ?? []).filter(slot => slot.sceneHints?.trim()).length;
      if (written >= want) break;
      await page.waitForTimeout(3000);
    }
    const rewritten =
      JSON.stringify((await dayOf()).slots?.map(slot => slot.sceneHints ?? '')) !== before;
    log('day written in', Math.round((Date.now() - started) / 1000), 's:', written, 'moments');
    // A click lost to a page still compiling leaves the board as it was: nothing to test.
    if (!rewritten) throw new Error('Write the day did not change the board (the click was lost?)');
    for (const slot of (await dayOf()).slots ?? [])
      log('  ', slot.id, '·', (slot.sceneHints ?? '').slice(0, 90));
    if (written < want)
      problems.push(`shortmake: the day was written with ${written} of ${want} moments`);
    await shot(page, 'short-written');

    await page.getByTestId('day-make-short-animate').first().selectOption('none');
    for (let tries = 0; tries < 6 && !/\/scene\?/.test(page.url()); tries += 1) {
      await page.getByTestId('day-make-short').first().click();
      await page.waitForTimeout(2500);
    }
    if (!/\/scene\?/.test(page.url())) throw new Error('Make the short did not open Scene');
    const runStarted = Date.now();
    // Halfway, a reload: the run resumes by itself (resumeOnReload). A run done with nothing
    // rendered (every moment already kept) has nothing to show.
    const early = await waitForRun(
      page,
      run => Object.keys(run.outcomes ?? {}).length >= 2 || run.state === 'done',
      60
    );
    if (early.state === 'done' && Object.keys(early.outcomes ?? {}).length < 2)
      throw new Error('the run finished with nothing rendered (every moment kept?)');
    log('reloading mid-run…');
    await page.reload();
    const resumed = await waitForRun(
      page,
      run => run.state === 'running' || run.state === 'done',
      3
    ).catch(() => null);
    if (!resumed) problems.push('shortmake: the run did not resume after a reload');
    else log('resumed after the reload:', resumed.state);
    const run = await waitForRun(
      page,
      entry => entry.state === 'done' || entry.state === 'cancelled',
      120
    );
    const flagged = Object.keys(run.flagged ?? {}).length;
    const redos = Object.values(run.attempts ?? {}).reduce((sum, n) => sum + Math.max(0, n - 1), 0);
    log(
      'short run',
      run.state,
      'in',
      Math.round((Date.now() - runStarted) / 60_000),
      'min ·',
      Object.keys(run.outcomes ?? {}).length,
      'Scenes ·',
      flagged,
      'flagged ·',
      redos,
      'redos'
    );
    for (const [id, why] of Object.entries(run.flagged ?? {})) log('   flagged', id, why);
    // The run cuts it: Cut opens with autocut and cuts the short's Scenes.
    const cutUntil = Date.now() + 40 * 60_000;
    let said = '';
    while (Date.now() < cutUntil) {
      if (/\/cut/.test(page.url())) {
        said =
          (await page
            .getByTestId('cut-autopilot')
            .textContent()
            .catch(() => '')) ?? '';
        if (/the episode is cut|the cut stopped/.test(said)) break;
      }
      await page.waitForTimeout(10_000);
    }
    log('cut:', said.trim() || '(no autopilot note)', '· at', page.url());
    if (!/the episode is cut/.test(said))
      problems.push(`shortmake: the short was not cut (${said.trim()})`);
    await shot(page, 'short-cut');
    // Back on Short: the kept takes are the board's stills, and it says how the run went.
    await go(page, `/day?character=${V2_CAST}`);
    await page.waitForTimeout(5000);
    const day = await dayOf();
    const stills = (day.stills ?? []).filter(still => still.status === 'completed').length;
    log(
      'on Short:',
      stills,
      'stills of',
      day.slots?.length,
      '·',
      (
        await page
          .getByTestId('day-short-run')
          .first()
          .textContent()
          .catch(() => '')
      )?.trim(),
      '·',
      (
        await page
          .getByTestId('day-short-sync')
          .first()
          .textContent()
          .catch(() => '')
      )?.trim()
    );
    if (stills < (day.slots?.length ?? 0) - flagged)
      problems.push(`shortmake: only ${stills} kept takes came back to the board`);
    await shot(page, 'short-back-on-board');
  },

  /**
   * Step 5 (a moment is a scene), live: a Short written with dialogue (each moment a whole scene,
   * the people in it speaking), its shots planned, rendered with every shot animated, back on its
   * cards — then one of its scenes added to an episode's cut. SHORT_MOMENTS (3), SHORT_IDEA,
   * SHORT_ANIMATE (all | lines | none), SHORT_RUN_MIN (240), SHORT_ONE_ROOM (1: one room a scene).
   */
  async shortscene(_ctx, page) {
    type ShortScripts = Array<
      StoredScript & {
        source?: string;
        shots?: Array<{ sceneId: string; speaker?: string; purpose?: string }>;
      }
    >;
    const want = Number(process.env.SHORT_MOMENTS ?? 3);
    const lead = (process.env.SCENE_CAST_NAME ?? V2_CAST.replace(/^cast-/, '')).trim();
    await go(page, `/day?character=${V2_CAST}`);
    // SHORT_RESUME=1: the short is written and its run started — wait for the run, then on.
    const resume = process.env.SHORT_RESUME === '1';
    type Board = {
      slots?: Array<{ id: string; sceneHints?: string; line?: string }>;
      stills?: Array<{ slotId: string; status?: string }>;
      shortLink?: { scriptId: string };
    };
    const dayOf = async () =>
      (((await toolSettings(page).catch(() => ({}))) as { day?: Board }).day ?? {}) as Board;
    let blocks: string[] = [];
    let link = (await dayOf()).shortLink;
    if (!resume) {
      // SHORT_RATING=suggestive|adult|general: the Short's Rating before it is written.
      const rating = process.env.SHORT_RATING?.trim();
      if (rating) {
        const chip = page.getByTestId(`day-rating-${rating}`).first();
        for (let i = 0; i < 10 && (await chip.getAttribute('aria-pressed')) !== 'true'; i += 1) {
          await chip.click().catch(() => undefined);
          await page.waitForTimeout(1000);
        }
        log(
          'rating:',
          rating,
          (await chip.getAttribute('aria-pressed')) === 'true' ? 'on' : 'NOT ON'
        );
        if ((await chip.getAttribute('aria-pressed')) !== 'true')
          problems.push(`shortscene: the ${rating} rating did not take`);
      }
      for (let i = 0; i < 40; i += 1) {
        const n = (await dayOf()).slots?.length ?? 0;
        if (n === want) break;
        await page
          .getByTestId(n < want ? 'day-length-more' : 'day-length-less')
          .first()
          .click();
        await page.waitForTimeout(600);
      }
      log('moments on the board:', (await dayOf()).slots?.length);
      const dialogue = page.getByTestId('day-idea-dialogue').first();
      if (await dialogue.isVisible().catch(() => false)) {
        if (!(await dialogue.isChecked())) await dialogue.check();
      } else problems.push('shortscene: no "With dialogue" switch');
      const idea =
        process.env.SHORT_IDEA ??
        `${lead} spends a rainy Saturday with her partner: breakfast arguing over plans, a bookshop where they get separated, and making up over dinner`;
      // The idea box takes 240 characters (DAY_PREMISE_MAX_LENGTH): a longer one never fills.
      if (idea.length > 240)
        throw new Error(`SHORT_IDEA is ${idea.length} characters (240 at most)`);
      const before = JSON.stringify((await dayOf()).slots?.map(slot => slot.sceneHints ?? ''));
      const slotsNow = async () =>
        JSON.stringify((await dayOf()).slots?.map(slot => slot.sceneHints ?? ''));
      const started = Date.now();
      let written = false;
      for (let tries = 0; tries < 6; tries += 1) {
        const input = page.getByTestId('day-idea-input').first();
        await input.fill(idea);
        await page.waitForTimeout(1500);
        if ((await input.inputValue()) !== idea) continue;
        await page.getByTestId('day-idea-write').first().click();
        // Written: the board's beats changed, or its dialogue is being written (the page shows
        // that before its stored board catches up — s18 took that lag for "nothing", and wrote
        // the short six times over).
        const progressLine = page.getByTestId('day-idea-dialogue-progress').first();
        for (let waited = 0; waited < 90; waited += 3) {
          await page.waitForTimeout(3000);
          if (
            (await slotsNow()) !== before ||
            (await progressLine.isVisible().catch(() => false))
          ) {
            written = true;
            break;
          }
        }
        if (written) break;
        log('Write it changed nothing — again');
      }
      if (!written) throw new Error('Write it did not change the board');
      log('beats in', Math.round((Date.now() - started) / 1000), 's');
      // Then each moment's scene is written: the progress line shows until the last lands.
      const progress = page.getByTestId('day-idea-dialogue-progress').first();
      await progress.waitFor({ timeout: 120_000 }).catch(() => undefined);
      const until = Date.now() + 30 * 60_000;
      let lastSaid = '';
      while (Date.now() < until && (await progress.isVisible().catch(() => false))) {
        const said = ((await progress.textContent().catch(() => '')) ?? '').trim();
        if (said !== lastSaid) log('  ', said);
        lastSaid = said;
        await page.waitForTimeout(5000);
      }
      log('dialogue written in', Math.round((Date.now() - started) / 1000), 's');
      link = (await dayOf()).shortLink;
      if (!link) throw new Error('the board has no short');
      await page.waitForTimeout(4000);
      const scripts = (await storedScripts(page)) as ShortScripts;
      const scriptId = link.scriptId;
      const short = scripts.find(entry => entry.id === scriptId);
      if (!short?.source) throw new Error('the short is not stored');
      blocks = short.source.split(/\n(?=(?:INT|EXT|INT\.\/EXT)\.?\s)/);
      let twoVoices = 0;
      for (const block of blocks.slice(1)) {
        const heading = block.split('\n')[0]!.trim();
        const cues = [...block.matchAll(/^([A-Z][A-Z0-9 '\-.]{1,40})(?: \([^)]*\))?$/gm)]
          .map(match => match[1]!.trim())
          .filter(cue => !/^(INT|EXT)\b/.test(cue));
        const speakers = [...new Set(cues)];
        if (speakers.length >= 2) twoVoices += 1;
        log(
          '  scene',
          heading,
          '·',
          cues.length,
          'lines ·',
          speakers.join(', ') || 'no one speaks'
        );
      }
      log('short:', blocks.length - 1, 'scenes,', twoVoices, 'with two voices or more');
      if (!twoVoices) problems.push('shortscene: no scene has two speakers');
      await shot(page, 'scene-written');
      for (const block of blocks.slice(1, 3))
        log(block.trim().slice(0, 900).replace(/\n+/g, ' | '));
    }
    if (!link) throw new Error('the board has no short');
    // SHORT_WRITE_ONLY=1: written, not rendered here (srvrun renders it on the server).
    if (process.env.SHORT_WRITE_ONLY === '1') {
      log('written only — the short is', link.scriptId);
      return;
    }
    // Render: every shot planned and animated (the default), on Short.
    const animate = process.env.SHORT_ANIMATE ?? 'all';
    if (!resume) await page.getByTestId('day-make-short-animate').first().selectOption(animate);
    // SHORT_ONE_ROOM=1: one room a scene (each scene's empty room rendered once, every shot in it).
    if (!resume && process.env.SHORT_ONE_ROOM === '1') {
      await page.getByTestId('day-make-short-options-trigger').first().click();
      await page.getByTestId('day-make-short-one-room').first().check();
      log('one room a scene: on');
    }
    log('button:', ((await page.getByTestId('day-make-short').first().textContent()) ?? '').trim());
    const runBefore = (((await toolSettings(page)) as { scene?: { run?: V2Run } }).scene?.run ??
      {}) as {
      id?: string;
    };
    for (let tries = 0; tries < 6 && !resume; tries += 1) {
      await page.getByTestId('day-make-short').first().click();
      await page.waitForTimeout(4000);
      const run = (((await toolSettings(page)) as { scene?: { run?: V2Run & { id?: string } } })
        .scene?.run ?? {}) as { id?: string };
      if (run.id && run.id !== runBefore.id) break;
    }
    const runStarted = Date.now();
    let pauses = 0;
    let resumedAt = 0;
    const run = await waitForRun(
      page,
      entry => {
        // A pause (a Scene that didn't open, a take not queued) is resumed once a minute, as a
        // person would with Resume; counted, so the review says it happened.
        if (entry.state === 'paused' && Date.now() - resumedAt > 60_000) {
          resumedAt = Date.now();
          pauses += 1;
          log('run paused:', entry.stopReason ?? '', '— resuming');
          // Short's run panel ("Resume"), as the run renders on Short.
          void page
            .getByTestId('scene-run-start')
            .first()
            .click({ timeout: 5_000 })
            .catch(() => undefined);
        }
        return entry.state === 'done' || entry.state === 'cancelled';
      },
      Number(process.env.SHORT_RUN_MIN ?? 240)
    );
    if (pauses) problems.push(`the run paused ${pauses} time${pauses === 1 ? '' : 's'} (resumed)`);
    log(
      'run',
      run.state,
      'in',
      Math.round((Date.now() - runStarted) / 60_000),
      'min ·',
      Object.keys(run.outcomes ?? {}).length,
      'Scenes ·',
      Object.keys(run.flagged ?? {}).length,
      'flagged'
    );
    for (const [id, why] of Object.entries(run.flagged ?? {})) log('   flagged', id, why);
    const planned = ((await storedScripts(page)) as ShortScripts).find(
      entry => entry.id === link.scriptId
    );
    const scenes = (await v2Scenes(page)) as Array<
      V2Scene & {
        fromScript?: { scriptId: string };
        takes: Array<{ id: string; clipUrl?: string; video?: unknown }>;
      }
    >;
    const mine = scenes.filter(scene => scene.fromScript?.scriptId === link.scriptId);
    const kept = mine.filter(scene => scene.keptTakeId);
    const clips = mine.filter(scene =>
      (scene.takes as Array<{ id: string; clipUrl?: string }>).some(
        take => take.id === scene.keptTakeId && Boolean(take.clipUrl)
      )
    );
    log(
      'shots planned:',
      planned?.shots?.length ?? 0,
      '· Scenes:',
      mine.length,
      '· kept:',
      kept.length,
      '· kept with a clip:',
      clips.length
    );
    if ((planned?.shots?.length ?? 0) <= blocks.length - 1)
      problems.push('shortscene: no scene has more than one shot');
    await go(page, `/day?character=${V2_CAST}`);
    await page.waitForTimeout(6000);
    const strips = await page.locator('[data-testid^="short-moment-scene-"]').count();
    log(
      'cards with a scene strip:',
      strips,
      '·',
      (
        (await page
          .getByTestId('day-short-run')
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      ).trim()
    );
    await shot(page, 'scene-rendered');

    // Into an episode's cut: an episode written on Script, the short's first scene after its first.
    await openScene(page, V2_CAST);
    await go(page, `/script?character=${V2_CAST}`);
    await page.getByTestId('script-import').first().click({ timeout: 60_000 });
    const upper = lead.toUpperCase();
    await page
      .getByTestId('script-import-text')
      .fill(
        `Title: The Week\n\nINT. OFFICE - DAY\n\n${lead} works at her desk.\n\n${upper}\nMonday again.\n\nEXT. PARK - EVENING\n\n${lead} walks home through the park.\n`
      );
    await page.getByTestId('script-keep').first().click();
    await page.getByTestId('script-reading').first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(3000);
    const episode = ((await storedScripts(page)) as ShortScripts).find(
      entry => entry.castId === V2_CAST && entry.name === 'The Week'
    );
    if (!episode) throw new Error('the episode script was not kept');
    await go(
      page,
      `/cut?character=${V2_CAST}&from=scenes&script=${episode.id}&add=${link.scriptId}`
    );
    const box = page.getByTestId('cut-add-scenes');
    await box.waitFor({ timeout: 90_000 });
    await page.waitForTimeout(3000);
    await page.getByTestId('cut-add-scenes-add').click();
    const added = page.getByTestId('cut-added-scene').first();
    await added.waitFor({ timeout: 30_000 }).catch(() => undefined);
    const addedText = ((await added.textContent().catch(() => '')) ?? '').trim();
    log('added to the cut:', addedText || '(nothing)');
    if (!addedText) problems.push('shortscene: the scene was not added to the episode cut');
    await shot(page, 'scene-in-cut');
  },

  /** Short → its short: a moment's beat edited on the board reaches its Scene a moment later. */
  async shortsync(_ctx, page) {
    await go(page, `/day?character=${V2_CAST}`);
    const tools = (await toolSettings(page)) as {
      day?: {
        slots?: Array<{ id: string; sceneHints?: string }>;
        shortLink?: { scriptId: string };
      };
    };
    const link = tools.day?.shortLink;
    if (!link) throw new Error('no short on this Day — run shortmake first');
    // A moment of the short (it has a Scene): its sheet, from the board's edit button.
    const slotId = tools.day?.slots?.find(slot => slot.sceneHints?.trim())?.id ?? 'morning';
    await page.getByTestId(`day-progress-edit-${slotId}`).first().click({ timeout: 30_000 });
    const sheet = page.getByTestId('day-slot-sheet');
    await sheet.waitFor({ timeout: 30_000 });
    const edited = `standing at a stall buying a paper cone of salted almonds (${Date.now() % 10000})`;
    await sheet.getByTestId('day-slot-beat').fill(edited);
    await page.keyboard.press('Escape');
    let reached = false;
    for (let i = 0; i < 10 && !reached; i += 1) {
      await page.waitForTimeout(2000);
      const scenes = (((await toolSettings(page)) as { scene?: { scenes?: V2Scene[] } }).scene
        ?.scenes ?? []) as Array<{
        fromScript?: { scriptId: string };
        slot?: { sceneHints?: string };
      }>;
      reached = scenes.some(
        scene =>
          scene.fromScript?.scriptId === link.scriptId &&
          Boolean(scene.slot?.sceneHints?.includes(edited.slice(0, 40)))
      );
    }
    log('the edit', reached ? 'reached its Scene' : 'did NOT reach its Scene');
    if (!reached) problems.push('shortsync: a board edit did not reach the short');
    await shot(page, 'short-sync');
  },

  /**
   * An adult short through the writer (the server's adult setting on): written from a short's
   * link with the Intimate mood, the adult box ticked, its shots planned by the LLM on the adult
   * route. Not rendered. SHORT_ADULT_IDEA.
   */
  async shortadult(_ctx, page) {
    const premise =
      process.env.SHORT_ADULT_IDEA ??
      'Lena and her husband, both in their thirties, finally have the cottage to themselves for a rainy weekend';
    const params = new URLSearchParams({
      character: V2_CAST,
      write: 'short',
      premise,
      scenes: '3',
      mood: 'intimate',
    });
    await go(page, `/scene?${params.toString()}`);
    const writer = page.getByTestId('episode-writer');
    await writer.waitFor({ timeout: 60_000 });
    const adult = writer.getByTestId('episode-adult');
    const offered = await adult.isVisible().catch(() => false);
    const ticked = offered && (await adult.isChecked().catch(() => false));
    log('adult writing offered:', offered, '· ticked from the mood:', ticked);
    if (!offered) throw new Error('adult writing not offered (is the server setting on?)');
    if (!ticked) await adult.check();
    const started = Date.now();
    await writer.getByTestId('episode-write-outline').click();
    await writer.getByTestId('episode-outline').waitFor({ timeout: 5 * 60_000 });
    log('outline in', Math.round((Date.now() - started) / 1000), 's:');
    log(
      '  ',
      ((await writer.getByTestId('episode-outline').textContent()) ?? '').trim().slice(0, 600)
    );
    await writer.getByTestId('episode-write-scenes').click();
    const use = writer.getByTestId('episode-use');
    await use.waitFor({ timeout: 15 * 60_000 });
    for (let waited = 0; waited < 15 * 60 && !(await use.isEnabled()); waited += 5) {
      await page.waitForTimeout(5000);
    }
    log('scenes written in', Math.round((Date.now() - started) / 1000), 's');
    await shot(page, 'adult-written');
    await writer.getByTestId('episode-use').click();
    // The written script lands in the Script box: kept with Keep this script.
    await page.getByTestId('script-keep').first().click({ timeout: 60_000 });
    await page
      .getByTestId('script-reading')
      .first()
      .waitFor({ timeout: 60_000 })
      .catch(() => undefined);
    await page.waitForTimeout(3000);
    const script = await v2Script(page);
    log('script:', script.name, '· mood', (script as { mood?: string }).mood ?? '(none)');
    const source = ((script as { source?: string }).source ?? '').slice(0, 3000);
    log('  opening:', source.slice(0, 700).replace(/\n+/g, ' | '));
    if ((script as { mood?: string }).mood !== 'intimate')
      problems.push('shortadult: the script lost its Intimate mood');
    // Its shots, planned by the LLM on the adult route (the run is prepared, not started).
    await page.getByTestId('script-prepare-run').first().click({ timeout: 60_000 });
    await page
      .getByTestId('script-prepare-note')
      .first()
      .waitFor({ timeout: 10 * 60_000 });
    log('prepare:', (await page.getByTestId('script-prepare-note').first().textContent())?.trim());
    const after = await v2Script(page);
    const shots = (after.shots ?? []) as Array<{
      purpose?: string;
      action?: string;
      line?: string;
    }>;
    log('shots planned:', shots.length);
    for (const planned of shots.slice(0, 8))
      log('   ', planned.purpose, '·', (planned.action ?? planned.line ?? '').slice(0, 110));
    if (!shots.length) problems.push('shortadult: no shots were planned');
    await shot(page, 'adult-planned');
  },

  /**
   * How long a clip takes (whole-episode animation): three of the episode's Scenes animated one
   * at a time — an action, a line (a talking clip) and a two-shot — each timed queue to clip.
   */
  async cliptime(_ctx, page) {
    await go(page, `/scene?character=${V2_CAST}`);
    const scenes = (await v2Scenes(page)) as Array<
      V2Scene & { slot?: { sceneHints?: string; line?: string }; fromScript?: { scriptId: string } }
    >;
    const kept = scenes.filter(scene => scene.keptTakeId && scene.fromScript);
    const picks = [
      kept.find(scene => /Action/.test(scene.name) && !scene.slot?.line),
      kept.find(scene => scene.slot?.line?.trim()),
      kept.find(scene => scene.slot?.sceneHints?.includes('the two of them together')),
    ].filter((scene): scene is (typeof kept)[number] => Boolean(scene));
    for (const scene of picks) {
      await go(page, `/scene?character=${V2_CAST}&scene=${scene.id}`);
      await page.getByTestId('scene-animate').waitFor({ timeout: 60_000 });
      const before = (await sceneStill(page))?.clipPromptId;
      const started = Date.now();
      await page.getByTestId('scene-animate').click();
      await page.getByTestId('day-animate-sheet').waitFor({ timeout: 30_000 });
      await page.getByTestId('day-animate-submit').click();
      const still = await waitForClip(page, scene.name, before, 30);
      log(
        'clip',
        scene.name,
        scene.slot?.line ? '(a line)' : '',
        '·',
        still.clipStatus,
        'in',
        Math.round((Date.now() - started) / 1000),
        's'
      );
    }
  },

  /**
   * Make … Cast, live: the episode script's recurring parts not in the Cast, cast by the LLM and
   * made Cast members with a plate each. SCENE_SCRIPT_ID picks the script (else the Cast's
   * longest).
   */
  async makecast(_ctx, page) {
    await go(page, `/scene?character=${V2_CAST}`);
    const scripts = (await storedScripts(page)).filter(entry => entry.castId === V2_CAST) as Array<
      StoredScript & { shots?: unknown[] }
    >;
    const script =
      scripts.find(entry => entry.id === process.env.SCENE_SCRIPT_ID) ??
      [...scripts].sort((a, b) => (b.shots?.length ?? 0) - (a.shots?.length ?? 0))[0];
    if (!script) throw new Error('no script for the Cast');
    await go(page, `/script?character=${V2_CAST}&script=${script.id}`);
    await openMore(page);
    const recurring = page.getByTestId('script-recurring');
    await recurring.waitFor({ timeout: 60_000 });
    log('who comes back:', ((await recurring.textContent()) ?? '').trim().slice(0, 300));
    const people = async () =>
      page.evaluate(
        () =>
          new Promise<Array<{ id: string; name: string; plate?: string }>>(resolve => {
            const request = indexedDB.open('comfy-prompt-studio-v1');
            request.onsuccess = () => {
              const get = request.result
                .transaction('kv', 'readonly')
                .objectStore('kv')
                .get('comfy-prompt-characters-v1');
              get.onsuccess = () => {
                request.result.close();
                const list = (get.result?.value?.characters ?? []) as Array<
                  Record<string, unknown>
                >;
                resolve(
                  list.map(entry => ({
                    id: String(entry.id),
                    name: String(entry.name ?? ''),
                    // The plate: the Cast's reference picture (or its active look's).
                    plate: JSON.stringify(
                      entry.reference ??
                        (entry.looks as Array<{ reference?: unknown }> | undefined)?.[0]
                          ?.reference ??
                        ''
                    ).replace(/^""$/, ''),
                  }))
                );
              };
            };
          })
      );
    const before = new Set((await people()).map(entry => entry.id));
    const button = page.getByTestId('script-make-cast');
    const started = Date.now();
    await button.click();
    // The button says what it is doing while it casts; it is itself again when done.
    for (let waited = 0; waited < 40 * 60; waited += 10) {
      await page.waitForTimeout(10_000);
      const label = ((await button.textContent().catch(() => '')) ?? '').trim();
      if (waited % 60 === 0) log('  ', label.slice(0, 120));
      if (/^Make /.test(label) || !(await button.isVisible().catch(() => false))) break;
    }
    const made = (await people()).filter(entry => !before.has(entry.id));
    log('made', made.length, 'Cast members in', Math.round((Date.now() - started) / 1000), 's');
    for (const entry of made) log('   ', entry.name, '· plate', entry.plate ? 'yes' : 'NO');
    if (!made.length) problems.push('makecast: no Cast member was made');
    if (made.some(entry => !entry.plate)) problems.push('makecast: a Cast member has no plate');
    await shot(page, 'make-cast');
  },

  /**
   * 16:9 stills, live: Scene's "16:9 stills" switched on, then a take of WIDE_SOLO (6) Scenes of
   * the lead alone and WIDE_DUO (4) two-shots from the Cast's episode; each take's size logged
   * and its picture saved to SCENE_OUT/wide for a contact sheet (doubles, framing).
   */
  async widestills(_ctx, page) {
    await go(page, `/scene?character=${V2_CAST}`);
    const scenes = (await v2Scenes(page)) as Array<
      V2Scene & { slot?: { sceneHints?: string }; fromScript?: { scriptId: string } }
    >;
    const episode = scenes.filter(scene => scene.keptTakeId && scene.fromScript);
    const duo = (scene: (typeof episode)[number]) =>
      Boolean(scene.slot?.sceneHints?.includes('the two of them together'));
    const spread = <T,>(list: T[], n: number) =>
      list.filter((_, index) => index % Math.max(1, Math.floor(list.length / n)) === 0).slice(0, n);
    const picks = [
      ...spread(
        episode.filter(scene => !duo(scene)),
        Number(process.env.WIDE_SOLO ?? 6)
      ),
      ...spread(episode.filter(duo), Number(process.env.WIDE_DUO ?? 4)),
    ];
    const dir = join(OUT, 'wide');
    mkdirSync(dir, { recursive: true });
    let switched = false;
    for (const [index, scene] of picks.entries()) {
      await go(page, `/scene?character=${V2_CAST}&scene=${scene.id}`);
      await page.getByTestId('scene-queue-take').waitFor({ timeout: 60_000 });
      if (!switched) {
        const wide = page.getByTestId('day-wide-stills').first();
        if (!(await wide.isVisible().catch(() => false))) {
          await page
            .getByTestId('day-quality-advanced')
            .first()
            .click()
            .catch(() => undefined);
        }
        await wide.waitFor({ timeout: 30_000 });
        if ((await wide.getAttribute('aria-checked')) !== 'true') await wide.click();
        log('16:9 stills:', await wide.getAttribute('aria-checked'));
        switched = true;
      }
      const before = (await sceneStill(page))?.promptId;
      const started = Date.now();
      await page.getByTestId('scene-queue-take').click();
      const still = await waitForTake(page, before, `wide${index + 1}`);
      const size = await page.evaluate(
        url =>
          new Promise<string>(resolve => {
            const image = new Image();
            image.onload = () => resolve(`${image.naturalWidth}x${image.naturalHeight}`);
            image.onerror = () => resolve('?');
            image.src = url;
          }),
        still.imageUrl ?? ''
      );
      const bytes = await page.request
        .get(new URL(still.imageUrl ?? '', BASE).toString())
        .then(r => r.body());
      writeFileSync(
        join(dir, `${String(index + 1).padStart(2, '0')}-${duo(scene) ? 'duo' : 'solo'}.png`),
        bytes
      );
      log(
        'wide take',
        scene.name,
        duo(scene) ? '(two)' : '(alone)',
        '·',
        still.status,
        size,
        'in',
        Math.round((Date.now() - started) / 1000),
        's'
      );
    }
  },

  /** Sign in when the server asks (TESTFILM_SIGNIN=on|off, when set, must match the server). */
  async login(_ctx, page) {
    const said = process.env.TESTFILM_SIGNIN;
    await signIn(page, said ? testFilmPass(said) : undefined);
  },

  /**
   * The release test film, one pass (docs/releasing.md): sign-in as TESTFILM_SIGNIN says, the
   * made-up Cast imported (plates rendered when the files have none), the fixed script, its shots
   * drafted by the rules and checked against scripts/testfilm/shots.json, a kept voice for the
   * talking clip, the stills (a server run, preview tier, one take a Shot), the continuous take
   * marked, the five clips, and the cut with its loudness. SCENE_OUT/testfilm.json says what each
   * step took and each shot's take; a step that fails stops the pass there.
   */
  async testfilm(ctx, page) {
    const pass = testFilmPass(process.env.TESTFILM_SIGNIN);
    // Its own output prefix: SCENE_OUT is testfilm-<date>-<pass>, never another run's folder.
    if (!isTestFilmRunFolder(basename(OUT)) || !basename(OUT).includes(pass)) {
      throw new Error(
        `SCENE_OUT must be a folder named testfilm-<YYYY-MM-DD>-${pass} (it is ${basename(OUT)})`
      );
    }
    // A fresh install for every pass: its own folder and browser profile, never the owner's app.
    if (new URL(BASE).port === '47832') throw new Error('SCENE_BASE is :47832, the owner’s app');
    if (PROFILE_EXISTED || existsSync(join(OUT, 'testfilm.json'))) {
      throw new Error(`${OUT} has a run in it already: each pass needs a new SCENE_OUT`);
    }
    const list = parseTestFilmShotList(
      JSON.parse(readFileSync(join(TESTFILM_DIR, 'shots.json'), 'utf8'))
    );
    const chain = continuousTakeProblems(list);
    if (chain.length) throw new Error(chain.join('; '));
    const lead = list.cast[list.lead]!;
    if (V2_CAST !== lead)
      throw new Error(`SCENE_CAST is ${V2_CAST}; the test film's lead is ${lead}`);
    const seed = process.env.CASTCUT_TEST_SEED?.trim() || null;
    if (!seed) problems.push('testfilm: CASTCUT_TEST_SEED unset — seeds vary between runs');
    const summary: TestFilmSummary = {
      pass,
      base: BASE,
      seed,
      startedAt: new Date().toISOString(),
      steps: [],
      shotDifferences: [],
      flagged: {},
      shots: [],
    };
    const save = () =>
      writeFileSync(join(OUT, 'testfilm.json'), `${JSON.stringify(summary, null, 2)}\n`);
    // TESTFILM_SKIP=voice,…: a dry run on stand-ins leaves out steps they can't do (a voice needs
    // the voice engine). Said in testfilm.json; a real pass skips nothing.
    const skip = new Set(
      (process.env.TESTFILM_SKIP ?? '')
        .split(',')
        .map(name => name.trim())
        .filter(Boolean)
    );
    if (skip.size) problems.push(`testfilm: skipped ${[...skip].join(', ')} (TESTFILM_SKIP)`);
    const stage = async (name: string, work: () => Promise<unknown>) => {
      if (skip.has(name)) {
        log(`testfilm · ${name} skipped (TESTFILM_SKIP)`);
        summary.steps.push({ name, seconds: 0, skipped: true });
        save();
        return;
      }
      log(`testfilm · ${name}`);
      const started = Date.now();
      const before = problems.length;
      // Problems a step notes without failing (a reused phase's attempt()), kept on the step.
      const noted = () => {
        const list = problems.slice(before);
        return list.length ? { problems: list } : {};
      };
      const seconds = () => Math.round((Date.now() - started) / 1000);
      try {
        await work();
      } catch (cause) {
        const error = cause instanceof Error ? cause.message.split('\n')[0]! : String(cause);
        summary.steps.push({ name, seconds: seconds(), error, ...noted() });
        save();
        throw new Error(`${name}: ${error}`);
      }
      summary.steps.push({ name, seconds: seconds(), ...noted() });
      save();
      // TESTFILM_STOP_AFTER=<step>: a dry run on stand-ins stops there (no voice engine, no clips).
      if (process.env.TESTFILM_STOP_AFTER?.trim() === name) throw new StopAfter(name);
    };
    const castIds = Object.values(list.cast);
    const scriptId = async () => {
      const script = await v2Script(page);
      if (!script) throw new Error('no script on the lead');
      return script;
    };
    /** Each shot of the fixture → the Scene made from it (once the stills' run is prepared). */
    const sceneOf = async () => {
      const shots = (await scriptId()).shots ?? [];
      return new Map(shots.map(entry => [entry.id, entry.madeSceneId]));
    };

    try {
      await testFilmSteps();
    } catch (cause) {
      if (!(cause instanceof StopAfter)) throw cause;
      log('testfilm: stopped after', cause.step, '(TESTFILM_STOP_AFTER)');
      summary.stoppedAfter = cause.step;
      save();
      return;
    }
    summary.finishedAt = new Date().toISOString();
    save();
    log(
      'testfilm',
      pass,
      summary.shots.filter(entry => entry.takeId).length,
      'stills ·',
      summary.shots.filter(entry => entry.clipUrl).length,
      'clips ·',
      summary.steps.map(entry => `${entry.name} ${entry.seconds}s`).join(', ')
    );

    async function testFilmSteps() {
      await stage('sign-in', () => signIn(page, pass));
      await stage('cast', async () => {
        const files = readdirSync(CASTS).filter(name => /\.castcut(?:-cast)?\.json$/.test(name));
        if (files.length !== castIds.length) {
          throw new Error(`${files.length} Cast files in ${CASTS}, the film has ${castIds.length}`);
        }
        for (const name of files) await importCast(page, name);
        // openScene finds the lead on the page by name (SCENE_CAST_NAME), as the chip shows it.
        for (const name of files) {
          const file = JSON.parse(readFileSync(join(CASTS, name), 'utf8')) as {
            character?: { id?: string; name?: string };
          };
          if (file.character?.id === V2_CAST && file.character.name) {
            Object.assign(process.env, {
              SCENE_CAST: V2_CAST,
              SCENE_CAST_NAME: file.character.name,
            });
          }
        }
        if (process.env.SCENE_CAST !== V2_CAST)
          throw new Error(`no Cast file for the lead ${V2_CAST}`);
      });
      await stage('comfyui idle', () => comfyIdle(page));
      await stage('plates', async () => {
        for (const castId of castIds) await ensurePlate(page, castId);
      });
      // One Cast member's file, from its page's Export (in the action row's More, a closed
      // <details>): whether it carries the plate, and the page's note when it doesn't.
      /** Gallery entries the adult check hasn't answered yet (pending, or held as unchecked). */
      async function heldForAdultCheck(): Promise<number | null> {
        return (
          page
            .evaluate(
              () =>
                new Promise<number>((resolve, reject) => {
                  const request = indexedDB.open('comfy-prompt-studio-v1');
                  request.onerror = () => reject(request.error);
                  request.onsuccess = () => {
                    const all = request.result
                      .transaction('galleryEntries', 'readonly')
                      .objectStore('galleryEntries')
                      .getAll();
                    all.onerror = () => reject(all.error);
                    all.onsuccess = () => {
                      request.result.close();
                      const rows = all.result as Array<{
                        adultCheck?: { state?: string; cause?: string };
                      }>;
                      resolve(
                        rows.filter(
                          row =>
                            row.adultCheck?.state === 'pending' ||
                            row.adultCheck?.state === 'unchecked' ||
                            (row.adultCheck?.state === 'withheld' &&
                              row.adultCheck.cause === 'unchecked')
                        ).length
                      );
                    };
                  };
                })
            )
            // Unreadable is said as such, never counted as "still waiting".
            .catch(() => null)
        );
      }
      async function exportCast(castId: string, reload = true) {
        if (reload) await go(page, `/characters/${castId}`);
        const more = page.locator('details', { has: page.getByTestId('cast-export') }).first();
        await more.waitFor({ state: 'attached', timeout: 120_000 });
        if ((await more.getAttribute('open')) === null)
          await more.locator('summary').first().click();
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 120_000 }),
          page.getByTestId('cast-export').first().click({ timeout: 60_000 }),
        ]);
        mkdirSync(join(OUT, 'cast'), { recursive: true });
        const file = join(OUT, 'cast', download.suggestedFilename());
        await download.saveAs(file);
        const saved = JSON.parse(readFileSync(file, 'utf8')) as {
          picture?: { dataUrl?: string };
        };
        if (saved.picture?.dataUrl?.startsWith('data:image/')) return { withPlate: true, note: '' };
        const note = (
          await page
            .getByText(/^Exported/)
            .first()
            .textContent()
            .catch(() => '')
        )?.trim();
        return { withPlate: false, note: note ?? '' };
      }
      // The Cast as this pass made them, plates and all: TESTFILM_CASTS for the next pass and runs.
      await stage('export cast', async () => {
        for (const castId of castIds) {
          // The export leaves out a picture it can't read, or one the adult check holds, and only
          // says so in a note: without its plate the next pass would render a new face. A plate
          // just rendered is held until the check passes it. Wait for the check itself, on this
          // page: reloading it (every 15 s, until 2026-12-12) kept the app's own re-check of held
          // pictures from ever running, and run 3 gave up 32 s before the plate passed.
          const first = await exportCast(castId);
          if (first.withPlate) continue;
          if (!/adult check/i.test(first.note)) {
            problems.push(
              `testfilm: ${castId} exported without its plate (${first.note || 'no note'})`
            );
            continue;
          }
          // The wait relies on the app's own re-check of held pictures (GalleryAdultRecheck)
          // running in this open page; a Playwright build (NEXT_PUBLIC_PLAYWRIGHT=1) doesn't mount
          // it, so there the wait runs out and says so.
          const asked = Number(process.env.TESTFILM_ADULT_WAIT_MIN);
          const waitMinutes = Number.isFinite(asked) && asked > 0 ? asked : 20;
          log(
            castId,
            `plate held for the adult check: waiting for it (at most ${waitMinutes} min)`
          );
          const started = Date.now();
          const until = started + waitMinutes * 60_000;
          let held = await heldForAdultCheck();
          let lastTry = Date.now();
          let again = first;
          while (Date.now() < until) {
            await page.waitForTimeout(10_000);
            const now = await heldForAdultCheck();
            // Export again on this page when fewer pictures wait, and at least once a minute:
            // never only when the whole Gallery's count reaches 0.
            const fewer = now !== null && (held === null || now < held);
            held = now;
            if (!fewer && Date.now() - lastTry < 60_000) continue;
            lastTry = Date.now();
            again = await exportCast(castId, false);
            if (again.withPlate) break;
          }
          // The check answered but this page still says held: once more on a fresh page.
          if (!again.withPlate && held === 0) again = await exportCast(castId);
          const waited = Math.round((Date.now() - started) / 1000);
          if (again.withPlate) {
            log(castId, `adult check done after ${waited} s: exported with its plate`);
            continue;
          }
          const note = again.note || 'no note';
          problems.push(
            held === null
              ? `testfilm: ${castId} exported without its plate: gave up after ${waited} s; could not read the Gallery's adult checks (${note})`
              : held > 0
                ? `testfilm: ${castId} exported without its plate: gave up after ${waited} s waiting for the adult check (${held} picture(s) in the Gallery still waiting) (${note})`
                : `testfilm: ${castId} exported without its plate: the adult check answered and still holds it (${note})`
          );
        }
        log('Cast files with plates →', join(OUT, 'cast'));
      });
      await stage('script', () => importTestFilmScript(page, list));
      await stage('shots', async () => {
        await draftTestFilmShots(page, (await scriptId()).id);
        summary.shotDifferences = shotListDifferences(
          list.shots,
          ((await scriptId()).shots ?? []) as unknown as Parameters<typeof shotListDifferences>[1]
        );
        for (const line of summary.shotDifferences) problems.push(`testfilm shots: ${line}`);
        log(summary.shotDifferences.length ? summary.shotDifferences : 'shots as the fixture');
      });
      await stage('voice', async () => {
        const speakers = new Set(
          list.shots.filter(entry => entry.render === 'talking').map(entry => entry.speaker!)
        );
        const names = await page.evaluate(
          ids =>
            new Promise<string[]>(resolve => {
              const request = indexedDB.open('comfy-prompt-studio-v1');
              request.onsuccess = () => {
                const get = request.result
                  .transaction('kv', 'readonly')
                  .objectStore('kv')
                  .get('comfy-prompt-characters-v1');
                get.onsuccess = () => {
                  request.result.close();
                  const people = (get.result?.value?.characters ?? []) as Array<{
                    id: string;
                    name: string;
                  }>;
                  resolve(people.filter(entry => ids.includes(entry.id)).map(entry => entry.name));
                };
              };
            }),
          [...speakers].map(cue => list.cast[cue]!)
        );
        process.env.EPISODE_VOICE_NAMES = names.join(',');
        await phases.voices!(ctx, page);
      });
      await stage('stills', async () => {
        Object.assign(process.env, {
          SRV_SCRIPT_ID: (await scriptId()).id,
          SRV_TAKES: String(list.shots.length),
          SRV_REBOOT: '0',
          SRV_REDO: '0',
          SRV_SKIP_KEPT: '0',
        });
        // A run on the server that keeps each Shot's take after its checks (not the preview tier:
        // a preview is never kept, and only a kept take's animate chains and speaks).
        delete process.env.SRV_TIER;
        await phases.srvrun!(ctx, page);
        await galleryPolled(
          page,
          [...(await sceneOf()).values()].filter((id): id is string => Boolean(id))
        );
      });
      // What the run flagged (it keeps no take it isn't sure of), written down; then the first take
      // of any Shot left without one kept, as you would on review, so every shot has a clip to make.
      await stage('keep', async () => {
        const flagged =
          (
            JSON.parse(readFileSync(join(OUT, 'server-run.json'), 'utf8')) as {
              run?: { flagged?: Record<string, string> };
            }
          ).run?.flagged ?? {};
        const scenes = await sceneOf();
        for (const entry of list.shots) {
          const sceneId = scenes.get(entry.id);
          if (sceneId && flagged[sceneId]) summary.flagged[entry.id] = flagged[sceneId];
        }
        process.env.SCENE_KEEP = 'first';
        await phases.keep!(ctx, page);
      });
      await stage('continuous take', async () => {
        const scenes = await sceneOf();
        for (const entry of list.shots.filter(item => item.render === 'continuous')) {
          const sceneId = scenes.get(entry.id);
          if (!sceneId) throw new Error(`${entry.id}: no Scene`);
          await go(page, `/scene?character=${V2_CAST}&scene=${encodeURIComponent(sceneId)}`);
          const toggle = page.getByTestId('scene-continuous-take-toggle');
          await toggle.waitFor({ timeout: 120_000 });
          // Disabled while the Shot renders (its checks, a finish): wait for it.
          for (let waited = 0; !(await toggle.isEnabled()) && waited < 600; waited += 5) {
            await page.waitForTimeout(5000);
          }
          if (!(await toggle.isChecked())) await toggle.check();
          await page.waitForTimeout(1500);
          if (!(await toggle.isChecked())) throw new Error(`${entry.id}: not marked`);
        }
      });
      await stage('clips', async () => {
        const scenes = await sceneOf();
        const ids = testFilmClipShots(list).map(entry => scenes.get(entry.id));
        if (ids.some(id => !id)) throw new Error('a clip shot has no Scene');
        // MiniMax-H3, and a limit that fits five clips: a stuck run ends the pass, not the night.
        Object.assign(process.env, {
          ANIMATE_SCENES: ids.join(','),
          EPISODE_CLIP_ENGINE: TESTFILM_CLIP_ENGINE,
          EPISODE_HOURS: process.env.EPISODE_HOURS ?? '2',
        });
        summary.clipEngine = TESTFILM_CLIP_ENGINE;
        await phases.epanimate!(ctx, page);
      });
      try {
        await stage('cut', () => phases.cut2!(ctx, page));
      } finally {
        // Kept even when the cut step fails or the pass stops after it.
        if (cutPastChecks.length) {
          summary.cutPast = [...cutPastChecks];
          save();
        }
      }

      const scenes = await sceneOf();
      type Take = { id: string; imageUrl?: string; clipUrl?: string; chainFrom?: unknown };
      const saved = (await v2Scenes(page)) as unknown as Array<
        Omit<V2Scene, 'takes'> & { takes: Take[] }
      >;
      summary.shots = list.shots.map(entry => {
        const sceneId = scenes.get(entry.id);
        const scene = saved.find(item => item.id === sceneId);
        const take = scene?.takes.find(item => item.id === scene.keptTakeId) ?? scene?.takes.at(-1);
        return {
          shotId: entry.id,
          render: entry.render,
          ...(sceneId ? { sceneId } : {}),
          ...(take
            ? {
                takeId: take.id,
                imageUrl: take.imageUrl,
                ...(take.clipUrl ? { clipUrl: take.clipUrl } : {}),
                ...(take.chainFrom ? { chained: true } : {}),
              }
            : {}),
        };
      });
      for (const entry of summary.shots) {
        if (!entry.takeId) problems.push(`testfilm: ${entry.shotId} has no take`);
        else if (entry.render !== 'still' && !entry.clipUrl)
          problems.push(`testfilm: ${entry.shotId} has no clip`);
        else if (entry.render === 'continuous' && !entry.chained)
          problems.push(`testfilm: ${entry.shotId}'s clip did not start on the shot before's`);
      }
    }
  },

  /**
   * After testfilm, on the same install: each shot's still and clip and the cut film saved into
   * SCENE_OUT (stills/, clips/, film.mp4) and measured — Auto-review's face score, outfit and
   * room answers from the take's Gallery entry; mean colour (ffmpeg signalstats); clip and film
   * length (ffprobe); the film's loudness and true peak (ffmpeg ebur128) — into measures.json.
   * Then compared with the accepted run of the same pass (TESTFILM_ACCEPTED, default
   * testfilm-accepted-<pass> beside SCENE_OUT): comparison.json and report.html. A report, never a
   * pass or fail. scripts/testfilm-accept.mts makes a run the accepted one, only when the owner
   * says so.
   */
  async tfreport(_ctx, page) {
    const run = JSON.parse(readFileSync(join(OUT, 'testfilm.json'), 'utf8')) as TestFilmSummary;
    const fetchTo = async (url: string, file: string) => {
      const response = await page.request.get(new URL(url, BASE).toString(), {
        headers: appAuth(),
        timeout: 300_000,
      });
      if (!response.ok()) throw new Error(`${response.status()} for ${url.slice(0, 120)}`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, await response.body());
      return file;
    };
    // The takes' Gallery entries (Auto-review's answers live on them).
    await page.goto(`${BASE}/api/catalog`, { waitUntil: 'domcontentloaded' });
    const entries = (await page.evaluate(
      () =>
        new Promise<unknown[]>((resolve, reject) => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const all = request.result
              .transaction('galleryEntries', 'readonly')
              .objectStore('galleryEntries')
              .getAll();
            all.onsuccess = () => {
              request.result.close();
              resolve(all.result as unknown[]);
            };
          };
        })
    )) as ComfyGalleryEntry[];
    const entryOf = (takeId: string) =>
      entries.find(entry => entry.promptId === takeId || entry.id === takeId);
    const measures: TestFilmMeasures = {
      version: 1,
      pass: run.pass,
      measuredAt: new Date().toISOString(),
      seed: run.seed,
      film: run.cutPast?.length ? { cutPast: run.cutPast } : {},
      shots: [],
    };
    for (const shot of run.shots) {
      const entry = shot.takeId ? entryOf(shot.takeId) : undefined;
      const answers = testFilmAnswers(entry?.playChecks as Record<string, unknown> | undefined);
      const missing: string[] = [];
      if (!shot.takeId) missing.push('no take');
      else if (!entry) missing.push(`no Gallery entry for take ${shot.takeId}: no checks read`);
      const row: TestFilmMeasures['shots'][number] = {
        shotId: shot.shotId,
        render: shot.render as TestFilmMeasures['shots'][number]['render'],
        ...answers,
        ...(run.flagged?.[shot.shotId] ? { flagged: run.flagged[shot.shotId] } : {}),
      };
      // Each measure that can't be taken is listed on the shot, never left blank.
      const take = <T,>(measured: { value: T } | { missing: string }, set: (value: T) => void) => {
        if ('value' in measured) set(measured.value);
        else missing.push(measured.missing);
      };
      if (shot.imageUrl) {
        const file = await fetchTo(shot.imageUrl, join(OUT, 'stills', `${shot.shotId}.png`)).catch(
          (cause: unknown) => {
            missing.push(`still: ${cause instanceof Error ? cause.message : String(cause)}`);
            return null;
          }
        );
        if (file) {
          row.still = relative(OUT, file);
          take(measureColour(file), colour => (row.colour = colour));
        }
        // The pose read the app runs on every take (DWPose on the CPU, #121), timed end to end.
        const started = performance.now();
        await page.request
          .post(new URL('/api/pose-detect', BASE).toString(), {
            headers: appAuth(),
            data: { imageUrl: shot.imageUrl },
            timeout: 120_000,
          })
          .then(async response => {
            const ms = Math.round(performance.now() - started);
            const body = (await response.json().catch(() => null)) as {
              available?: boolean;
              reason?: string;
            } | null;
            if (!response.ok()) missing.push(`pose read: ${response.status()}`);
            else if (body?.available !== true)
              missing.push(`pose read: ${body?.reason ?? 'not available'}`);
            else row.poseReadMs = ms;
          })
          .catch((cause: unknown) =>
            missing.push(`pose read: ${cause instanceof Error ? cause.message : String(cause)}`)
          );
      } else if (shot.takeId) missing.push('still: the take has no picture');
      if (shot.clipUrl) {
        const file = await fetchTo(shot.clipUrl, join(OUT, 'clips', `${shot.shotId}.mp4`)).catch(
          (cause: unknown) => {
            missing.push(`clip: ${cause instanceof Error ? cause.message : String(cause)}`);
            return null;
          }
        );
        if (file) take(measureSeconds(file), value => (row.clipSeconds = value));
      } else if (shot.render !== 'still') missing.push('clip: the shot has no clip');
      if (missing.length) row.missing = missing;
      measures.shots.push(row);
    }
    const filmMissing: string[] = [];
    await attempt(page, 'the film measured', async () => {
      await go(page, `/cut?from=scenes&character=${V2_CAST}`);
      const films = page.locator('[data-testid="cut-film-entry"]');
      await films
        .first()
        .waitFor({ state: 'attached', timeout: 180_000 })
        .catch(() => undefined);
      const count = await films.count();
      if (!count) {
        filmMissing.push('no film was cut');
        return;
      }
      // A fresh install has one film: more means the newest (listed first) may not be this one.
      if (count > 1) problems.push(`tfreport: ${count} films on Cut, measured the newest`);
      const src = await films.first().locator('video').getAttribute('src');
      if (!src) {
        filmMissing.push('the film has no video to measure');
        return;
      }
      const file = await fetchTo(src, join(OUT, 'film.mp4')).catch((cause: unknown) => {
        filmMissing.push(`film: ${cause instanceof Error ? cause.message : String(cause)}`);
        return null;
      });
      if (!file) return;
      const seconds = measureSeconds(file);
      if ('value' in seconds) measures.film.seconds = seconds.value;
      else filmMissing.push(seconds.missing);
      const loudness = measureLoudness(file);
      if ('value' in loudness) Object.assign(measures.film, loudness.value);
      else filmMissing.push(loudness.missing);
    });
    if (filmMissing.length) measures.film.missing = filmMissing;
    writeFileSync(join(OUT, 'measures.json'), `${JSON.stringify(measures, null, 2)}\n`);
    const acceptedDir =
      process.env.TESTFILM_ACCEPTED ?? join(dirname(OUT), acceptedFolderName(run.pass));
    const acceptedFile = join(acceptedDir, 'measures.json');
    const accepted = existsSync(acceptedFile)
      ? (JSON.parse(readFileSync(acceptedFile, 'utf8')) as TestFilmMeasures)
      : null;
    const comparison = compareTestFilm(measures, accepted);
    writeFileSync(join(OUT, 'comparison.json'), `${JSON.stringify(comparison, null, 2)}\n`);
    writeFileSync(
      join(OUT, 'report.html'),
      testFilmReportHtml(comparison, relative(OUT, acceptedDir) || '.', reviewedTrust())
    );
    log(
      'test film report:',
      join(OUT, 'report.html'),
      '·',
      comparison.looks,
      'to look at ·',
      accepted ? `against ${basename(acceptedDir)}` : 'no accepted run yet'
    );
  },

  async setup(_ctx, page) {
    const files = readdirSync(CASTS).filter(name => /\.castcut(?:-cast)?\.json$/.test(name));
    for (const name of files) await importCast(page, name);
  },
};

/** The studio workspace, chosen (no first-visit chooser). */
async function desk(ctx: BrowserContext) {
  await ctx.addCookies([{ name: 'comfy-workspace-mode-v1', value: 'studio', url: BASE }]);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('comfy-workspace-mode-v1', 'studio');
      localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
    } catch {
      // private mode
    }
  });
}

/** Each phase's outcome, appended to SCENE_OUT/report.json. */
function record(entry: Record<string, unknown>) {
  const file = join(OUT, 'report.json');
  const all = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown[]) : [];
  writeFileSync(file, `${JSON.stringify([...all, entry], null, 2)}\n`);
}

async function main() {
  const wanted = process.argv.slice(2);
  if (!wanted.length || wanted.some(name => !phases[name])) {
    console.error(`phases: ${Object.keys(phases).join(', ')}`);
    process.exit(2);
  }
  // Phases with their own browser (a fresh phone) do not need the desk profile.
  if (wanted.every(name => STANDALONE.has(name))) {
    for (const name of wanted) {
      log(`— ${name}`);
      runName = name;
      step = 0;
      await (phases[name] as () => Promise<void>)();
    }
    console.log(problems.length ? `\nPROBLEMS:\n- ${problems.join('\n- ')}` : '\nno problems');
    return;
  }
  const ctx = await chromium.launchPersistentContext(join(OUT, 'profile'), {
    viewport: { width: 1440, height: 1000 },
    baseURL: BASE,
    // A profile a newer browser made can't be opened by an older one (its storage is refused).
    ...(process.env.SCENE_CHROME ? { executablePath: process.env.SCENE_CHROME } : {}),
  });
  await desk(ctx);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on('pageerror', error =>
    log('pageerror', error.message, (error.stack ?? '').split('\n').slice(0, 4).join(' | '))
  );
  page.on('console', message => {
    if (message.type() === 'error' && /hydrat/i.test(message.text())) {
      log('console error', message.text().slice(0, 300));
    }
  });
  page.on('response', response => {
    if (response.status() >= 400 && /_next|\/api\//.test(response.url()))
      log('http', response.status(), response.url().slice(0, 160));
  });
  try {
    for (const name of wanted) {
      log(`— ${name}`);
      runName = name;
      step = 0;
      const started = Date.now();
      const before = problems.length;
      let error: string | undefined;
      try {
        await phases[name]!(ctx, page);
      } catch (cause) {
        error = cause instanceof Error ? cause.message.split('\n')[0] : String(cause);
        problems.push(`${name}: ${error}`);
        log('✗ phase', name, error);
        await shot(page, `phase-failed`);
        // A failed phase exits non-zero, so a wrapper (or CI) sees it without reading the log.
        process.exitCode = 1;
      }
      record({
        phase: name,
        startedAt: new Date(started).toISOString(),
        seconds: Math.round((Date.now() - started) / 1000),
        problems: problems.slice(before),
        ...(error ? { error } : {}),
      });
      if (error) break;
    }
  } finally {
    await ctx.close();
    console.log(problems.length ? `\nPROBLEMS:\n- ${problems.join('\n- ')}` : '\nno problems');
  }
}

void main();
