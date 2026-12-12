import { expect, test, type Page } from '@playwright/test';
import { NORA, SETTINGS, sample } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * One main action per screen (owner's item 4, 2026-12-11): on Shot, Story, Outfit and Cut, desk
 * and phone, exactly one button is solid (`.ui-btn-primary`, visible and not disabled) and it is
 * the one the page's helper picks for its state (shot-main-action.ts, story-main-action.ts,
 * outfit-main-action.ts, cut-main-action.ts). While a render is going, none is (none of these
 * pages has a button that opens a render's progress). On the demo install
 * (e2e/helpers/demo-install.ts), read-only: every write to the API is answered here, as
 * scripts/screenshots.mts does.
 *
 * States the demo install can't hold (a clip rendering, Continue shot, a Story scene being
 * rolled, the first-cut card, an outfit kept with Short next, a film being cut, Cut with no
 * kept shot) are covered by the helpers' unit tests.
 */

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

type Settings = typeof SETTINGS;
// The demo install's tools, loosely typed: a state edits a copy of them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const demo = (edit: (tools: Loose) => void = () => undefined): Settings => {
  const settings = JSON.parse(JSON.stringify(SETTINGS)) as Settings;
  edit(settings.tools);
  return settings;
};
const CLIP = '/samples/day-sample-reel.mp4';
/** A second, later shot of Nora's (no takes yet): the rooftop shot's next shot. */
const withNextShot = (tools: Loose) => {
  const rooftop = tools.scene.scenes[0];
  tools.scene.scenes.push({
    ...JSON.parse(JSON.stringify(rooftop)),
    id: 'demo-scene-bookshop',
    name: 'Bookshop at night',
    keptTakeId: undefined,
    takes: [],
    createdAt: rooftop.createdAt + 1000,
  });
};

/** What should be solid: a test id, or (Upload plate has none) the button's words. */
type Solid = { testId: string } | { text: string } | null;

type State = { name: string; settings: () => Settings; solid: { desk: Solid; phone: Solid } };

const SHOT: State[] = [
  {
    name: 'no shot yet: New shot',
    settings: () =>
      demo(tools => {
        tools.scene.scenes = [];
        delete tools.scene.activeSceneId;
      }),
    solid: { desk: { testId: 'scene-new' }, phone: { testId: 'scene-new' } },
  },
  {
    name: 'no kept take: the render button',
    settings: () => demo(tools => delete tools.scene.scenes[0].keptTakeId),
    solid: { desk: { testId: 'scene-queue-take' }, phone: { testId: 'scene-queue-take' } },
  },
  {
    name: 'a kept take, no clip: Animate',
    settings: () => demo(),
    solid: { desk: { testId: 'scene-animate' }, phone: { testId: 'scene-animate' } },
  },
  {
    name: 'a kept take with its clip: Next shot',
    settings: () =>
      demo(tools => {
        tools.scene.scenes[0].takes[0].clipUrl = CLIP;
        withNextShot(tools);
      }),
    solid: { desk: { testId: 'scene-next-shot' }, phone: { testId: 'scene-next-shot' } },
  },
  {
    name: 'a kept take with its clip on the last shot: Cut',
    settings: () => demo(tools => (tools.scene.scenes[0].takes[0].clipUrl = CLIP)),
    solid: { desk: { testId: 'scene-bar-cut' }, phone: { testId: 'scene-open-cut' } },
  },
  {
    name: 'a kept take on a place-only shot (no clip needed): Next shot',
    settings: () =>
      demo(tools => {
        tools.scene.scenes[0].slot = { ...tools.scene.scenes[0].slot, placeOnly: true };
        withNextShot(tools);
      }),
    solid: { desk: { testId: 'scene-next-shot' }, phone: { testId: 'scene-next-shot' } },
  },
  {
    name: 'a take rendering: none',
    settings: () =>
      demo(tools => {
        tools.scene.stills[0] = {
          slotId: tools.scene.stills[0].slotId,
          promptId: 'demo-running',
          status: 'running',
        };
      }),
    solid: { desk: null, phone: null },
  },
];

const STORY: State[] = [
  {
    name: 'the story growing: Roll four scenes',
    settings: () => demo(),
    solid: { desk: { testId: 'story-roll-scenes' }, phone: { testId: 'story-roll-scenes' } },
  },
  {
    name: 'the ending picked: Open Cut',
    settings: () =>
      demo(tools => {
        tools.roleplay.story.push({
          id: 'demo-beat-end',
          at: Date.now() - 1000,
          kind: 'ending',
          title: 'The rooftop',
          blurb: 'She closes the notebook on the roof as the city lights come on.',
          stillStatus: 'completed',
          imageUrl: sample('night'),
        });
      }),
    solid: { desk: { testId: 'story-open-cut' }, phone: { testId: 'mobile-play-cut' } },
  },
  {
    name: 'a still rendering: none',
    settings: () =>
      demo(tools => {
        const last = tools.roleplay.story[2];
        tools.roleplay.story[2] = { ...last, stillStatus: 'running', imageUrl: undefined, promptId: 'demo-run' };
      }),
    solid: { desk: null, phone: null },
  },
];

const OUTFIT: State[] = [
  {
    name: 'no plate: Upload plate',
    settings: () => demo(tools => (tools.fitting = {})),
    solid: { desk: { text: 'Upload plate' }, phone: { text: 'Upload plate' } },
  },
  {
    name: 'a plate: Try it on',
    // The demo plate, cut out (else Try it on waits for the cut-out), and a kit picked.
    settings: () => {
      const settings = demo(tools => (tools.fitting = { ...tools.fitting, referenceIsolated: true }));
      (settings.shared as Loose).lockedWardrobeId = 'outfit-cropped-sage-slip-dress';
      return settings;
    },
    solid: { desk: { testId: 'fitting-queue-try-on' }, phone: { testId: 'fitting-queue-try-on' } },
  },
  {
    name: 'a try-on rendering: none',
    settings: () =>
      demo(tools => {
        tools.fitting = {
          referenceImageUrl: sample('afternoon'),
          pendingTryOn: { promptId: 'demo-try-on', wardrobeId: 'demo-kit', wardrobeLabel: 'Demo kit' },
        };
      }),
    solid: { desk: null, phone: null },
  },
];

const CUT: State[] = [
  {
    name: 'kept shots to cut: Cut film (Play is filled, not the accent)',
    settings: () => demo(),
    solid: { desk: { testId: 'cut-film' }, phone: { testId: 'cut-film' } },
  },
];

const PAGES = [
  { page: 'Shot', desk: '/scene', phone: '/m/scene', ready: 'scene-list', states: SHOT },
  { page: 'Story', desk: '/story', phone: '/m/story', ready: 'story-reel', states: STORY },
  { page: 'Outfit', desk: '/fitting', phone: '/m/fitting', ready: 'fitting-queue-try-on', states: OUTFIT },
  { page: 'Cut', desk: '/cut?from=day', phone: '/m/cut?from=day', ready: 'cut-shot-list', states: CUT },
] as const;

async function openDemo(page: Page, path: string, settings: Settings): Promise<void> {
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:47832';
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(characterId => {
    try {
      localStorage.setItem('comfy-workspace-mode-v1', 'play');
      localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
      localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
      );
      sessionStorage.setItem(
        'play-campaign-v1',
        JSON.stringify({ version: 1, characterId, stepIndex: 3, updatedAt: Date.now() })
      );
    } catch {
      /* storage unavailable */
    }
  }, NORA);
  // Read-only: a state is what the test seeded, never what a write made of it.
  await page.route('**/api/**', route =>
    route.request().method() === 'GET'
      ? route.fallback()
      : route.fulfill({ status: 503, json: { error: 'Read-only in this spec.' } })
  );
  await isolateServerStorage(page);
  // A ready install: no ComfyUI behind the test server would grey the render buttons.
  await page.route('**/api/health', async route => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, Record<string, unknown> | undefined>;
    for (const key of ['comfyui', 'llm'] as const) {
      if (body[key]) body[key] = { ...body[key], ok: true, error: undefined };
    }
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/version', route =>
    route.fulfill({ json: { updateAvailable: false, currentVersion: '0.0.0' } })
  );
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(page, settings);
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}character=${NORA}`, {
    waitUntil: 'domcontentloaded',
  });
  await dismissBlockingOverlays(page);
}

/** The solid buttons a person can press: visible and not disabled. */
async function solidButtons(page: Page): Promise<{ testId: string | null; text: string }[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('.ui-btn-primary')]
      .filter(el => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const disabled =
          (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          !el.closest('details:not([open])') &&
          !disabled
        );
      })
      .map(el => ({
        testId: el.getAttribute('data-testid'),
        text: (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
      }))
  );
}

for (const target of PAGES) {
  test.describe(`${target.page}: one solid button`, () => {
    for (const state of target.states) {
      // The desk page at 1440 and at 390 (the same page, narrow), and the phone page (/m).
      for (const size of ['desk', 'narrow', 'phone'] as const) {
        test(`${state.name} (${size})`, async ({ page }) => {
          test.setTimeout(120_000);
          await page.setViewportSize(size === 'desk' ? DESK : PHONE);
          await openDemo(page, size === 'phone' ? target.phone : target.desk, state.settings());
          await page.getByTestId(target.ready).first().waitFor({ state: 'attached', timeout: 60_000 });
          await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
          await dismissBlockingOverlays(page);
          const want = state.solid[size === 'phone' ? 'phone' : 'desk'];
          // Settles once the page has read its state (hydration, the health read).
          await expect
            .poll(
              async () => {
                const solid = await solidButtons(page);
                if (!want) return solid.length === 0 ? 'none' : JSON.stringify(solid);
                if (solid.length !== 1) return JSON.stringify(solid);
                const [only] = solid;
                return 'testId' in want
                  ? only!.testId === want.testId
                    ? 'ok'
                    : JSON.stringify(solid)
                  : only!.text.includes(want.text)
                    ? 'ok'
                    : JSON.stringify(solid);
              },
              { timeout: 30_000 }
            )
            .toBe(want ? 'ok' : 'none');
          // And it holds (not a page still reading its state).
          await page.waitForTimeout(1500);
          const after = await solidButtons(page);
          expect(after.length, JSON.stringify(after)).toBe(want ? 1 : 0);
          if (target.page === 'Cut') {
            // The monitor's Play: a filled player control, not the accent.
            await expect(page.getByTestId('cut-preview-play')).toHaveClass(/ui-btn-filled/);
          }
        });
      }
    }
  });
}
