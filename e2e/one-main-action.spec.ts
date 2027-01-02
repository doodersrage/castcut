import { expect, test, type Page } from '@playwright/test';
import { NORA, SETTINGS, sample } from './helpers/demo-install';
import { openFilmNumbers } from './helpers/film-numbers';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { routeFetchRead } from './helpers/read-retry';
import { isolateServerStorage } from './helpers/storage';

/**
 * One main action per screen (owner's item 4, 2026-12-11): on Short, Shot, Story, Outfit, Cut and
 * Film, desk and phone, exactly one button is solid (`.ui-btn-primary`, visible and not disabled)
 * and it is the one the page's helper picks for its state (short-main-action.ts,
 * shot-main-action.ts, story-main-action.ts, outfit-main-action.ts, cut-main-action.ts,
 * film-main-action.ts). While a render or run is
 * going, none is (none of these pages has a button that opens a render's progress; Short's way
 * to a run's progress is a text link). On the demo install (e2e/helpers/demo-install.ts),
 * read-only: every write to the API is answered here, as scripts/screenshots.mts does.
 *
 * States that need an action are driven here, the request behind it held so the state stays:
 * a Story roll (POST /api/roleplay), Continue shot (POST /api/clip/frame), a film being cut
 * (POST /api/film/assemble). Short's first cut is its own autocut (?autocut=1, as
 * guide-me.spec.ts reaches it), encoded by a stand-in MediaRecorder.
 *
 * Not reachable in a browser: Story's first-cut card. Nothing on Story starts its film cut any
 * more (Story cuts on Cut; `onCutFilm` is passed down but no button calls it), so the card's
 * state is covered by story-main-action.test.ts only.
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

type Size = 'desk' | 'narrow' | 'phone';
type State = {
  name: string;
  settings: () => Settings;
  solid: { desk: Solid; phone: Solid };
  /** Added to the page's address (e.g. `autocut=1`). */
  query?: string;
  /** A first visit: no first film cut yet (Short's first-cut card needs one). */
  fresh?: boolean;
  /** Routes and init scripts, after the read-only route (so they win over it). */
  before?: (page: Page) => Promise<void>;
  /** What to wait for before the check, instead of the page's own marker. */
  ready?: string;
  /** Drives the page into its state once it is ready. */
  act?: (page: Page, size: Size) => Promise<void>;
  /** Shown (not solid) in a state with none solid: the page has drawn its buttons. */
  shows?: string;
  /** The film in progress (play-campaign-v1): null for none; default mid-film, at Short. */
  campaign?: Record<string, unknown> | null;
  /** No Cast picked: no `character=` in the address (and none in the seeded settings). */
  noCast?: boolean;
};

/** Holds a request unanswered (the state it starts stays) until the test ends. */
const hold = (page: Page, url: string, method = 'POST') =>
  page.route(url, async route => {
    if (route.request().method() !== method) return route.fallback();
    await new Promise(resolve => setTimeout(resolve, 600_000));
    await route.abort().catch(() => undefined);
  });

/** A stand-in MediaRecorder: Short's browser encode finishes at once (as guide-me.spec.ts). */
const fakeRecorder = (page: Page) =>
  page.addInitScript(() => {
    class FakeMediaRecorder {
      state = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      static isTypeSupported() {
        return true;
      }
      start() {
        this.state = 'recording';
        queueMicrotask(() =>
          this.ondataavailable?.({
            data: new Blob([new Uint8Array([0, 0, 0, 1])], { type: 'video/webm' }),
          })
        );
      }
      stop() {
        this.state = 'inactive';
        queueMicrotask(() => this.onstop?.());
      }
      requestData() {}
    }
    // @ts-expect-error test shim
    window.MediaRecorder = FakeMediaRecorder;
    HTMLCanvasElement.prototype.captureStream = function captureStream() {
      return {
        getTracks: () => [{ stop() {}, kind: 'video', enabled: true }],
      } as unknown as MediaStream;
    };
  });

/** No MediaRecorder: a film cut goes to the server encode only (held here, so it stays cutting). */
const serverEncodeOnly = async (page: Page) => {
  await page.addInitScript(() => {
    // @ts-expect-error test shim
    delete window.MediaRecorder;
  });
  await page.route('**/api/film/assemble**', route =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { ok: true, available: true, encoder: 'ffmpeg' } })
      : route.fallback()
  );
  await hold(page, '**/api/film/assemble**');
};

const DAY_IDS = ['morning', 'afternoon', 'evening', 'night'];
/** Short with only the first `count` stills done (the rest not queued). */
const dayStills = (tools: Loose, count: number) =>
  (tools.day.stills = tools.day.stills.slice(0, count));
/** Each Short still (or the first `count`) with its clip. */
const dayClips = (tools: Loose, count = DAY_IDS.length) =>
  tools.day.stills.slice(0, count).forEach((still: Loose, index: number) => {
    still.clipStatus = 'completed';
    still.clipUrl = CLIP;
    still.clipPromptId = `demo-clip-${index}`;
  });

const SHORT: State[] = [
  {
    name: 'no still yet: Quick stills',
    settings: () => demo(tools => dayStills(tools, 0)),
    solid: { desk: { testId: 'day-queue-all' }, phone: { testId: 'day-queue-all' } },
  },
  {
    // Stills first (owner, 2026-12-13): Quick stills for the rest until every shot has its
    // still; Animate all is shown, outlined.
    name: 'some stills, not every shot: Quick stills for the rest',
    settings: () => demo(tools => dayStills(tools, 2)),
    shows: 'day-animate-all',
    solid: { desk: { testId: 'day-queue-all' }, phone: { testId: 'day-queue-all' } },
  },
  {
    name: 'every still, no clips: Animate all',
    settings: () => demo(),
    solid: { desk: { testId: 'day-animate-all' }, phone: { testId: 'day-animate-all' } },
  },
  {
    name: 'some stills, each with its clip: Quick stills for the rest',
    settings: () =>
      demo(tools => {
        dayStills(tools, 2);
        dayClips(tools);
      }),
    solid: { desk: { testId: 'day-queue-all' }, phone: { testId: 'day-queue-all' } },
  },
  {
    name: 'ready (every still and clip): Open Cut',
    settings: () => demo(tools => dayClips(tools)),
    solid: { desk: { testId: 'day-cut-coach-cut' }, phone: { testId: 'day-cut-coach-cut' } },
  },
  {
    name: 'a still rendering: none',
    settings: () =>
      demo(tools => {
        tools.day.stills[3] = { slotId: 'night', promptId: 'demo-running', status: 'running' };
      }),
    shows: 'day-queue-all',
    solid: { desk: null, phone: null },
  },
  {
    name: 'a clip rendering: none',
    settings: () =>
      demo(tools => {
        dayClips(tools, 3);
        Object.assign(tools.day.stills[3], {
          clipStatus: 'running',
          clipPromptId: 'demo-clip-running',
        });
      }),
    shows: 'day-queue-all',
    solid: { desk: null, phone: null },
  },
  {
    name: 'the film being cut: none',
    settings: () => demo(tools => dayClips(tools)),
    query: 'autocut=1',
    before: serverEncodeOnly,
    act: async page => {
      // The autocut has started (Short's Cut readiness bar makes way while it cuts).
      await expect(page.getByTestId('day-cut-coach')).toHaveCount(0, { timeout: 30_000 });
    },
    shows: 'day-queue-all',
    solid: { desk: null, phone: null },
  },
  {
    name: 'the first-cut card: its own button (Save film to Cast)',
    settings: () => demo(tools => dayClips(tools)),
    query: 'autocut=1',
    fresh: true,
    before: async page => {
      await fakeRecorder(page);
      page.on('download', download => void download.cancel().catch(() => undefined));
    },
    act: async page => {
      await expect(page.getByTestId('day-first-cut-celebrate')).toBeVisible({ timeout: 60_000 });
    },
    // Read-only: the film isn't kept on the Cast, so the card offers Save film to Cast.
    solid: { desk: { testId: 'day-save-film-cast' }, phone: { testId: 'day-save-film-cast' } },
  },
];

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
  {
    name: 'a clip rendering: none',
    settings: () =>
      demo(tools => {
        Object.assign(tools.scene.stills[0], {
          clipStatus: 'running',
          clipPromptId: 'demo-clip-running',
        });
      }),
    shows: 'scene-queue-take',
    solid: { desk: null, phone: null },
  },
  {
    name: 'Continue shot reading its last frame: none',
    settings: () =>
      demo(tools => {
        tools.scene.scenes[0].takes[0].clipUrl = CLIP;
        withNextShot(tools);
      }),
    before: page => hold(page, '**/api/clip/frame**'),
    act: async page => {
      const go = page.getByTestId('scene-continue').first();
      await go.scrollIntoViewIfNeeded();
      await expect(go).toBeEnabled({ timeout: 30_000 });
      await go.click();
      await expect(go).toHaveAttribute('aria-busy', 'true', { timeout: 10_000 });
    },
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
    name: 'scenes rolling: none',
    settings: () => demo(),
    before: page => hold(page, '**/api/roleplay**'),
    act: async page => {
      const roll = page.getByTestId('story-roll-scenes').first();
      await roll.scrollIntoViewIfNeeded();
      await expect(roll).toBeEnabled({ timeout: 30_000 });
      await roll.click();
      await expect(roll).toHaveAttribute('aria-busy', 'true', { timeout: 10_000 });
    },
    solid: { desk: null, phone: null },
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
  {
    name: 'an outfit kept, Short next: Continue to Short',
    settings: () => {
      const settings = demo(tools => {
        tools.fitting = {
          ...tools.fitting,
          referenceIsolated: true,
          compareTryOns: [
            {
              promptId: 'demo-try-on-done',
              galleryEntryId: 'demo-try-on-entry',
              wardrobeId: 'outfit-cropped-sage-slip-dress',
              wardrobeLabel: 'Sage slip dress',
              imageUrl: sample('afternoon'),
            },
          ],
        };
        // No countdown to Short: Continue to Short waits for the click.
        tools.filmGuide = { guideMe: false };
      });
      (settings.shared as Loose).lockedWardrobeId = 'outfit-cropped-sage-slip-dress';
      return settings;
    },
    act: async page => {
      const keep = page.getByTestId('fitting-keep').first();
      await keep.scrollIntoViewIfNeeded();
      await keep.click();
      // Keep offers Short in a banner first; Stay here puts Continue to Short on the page.
      const stay = page.getByTestId('play-soft-advance-cancel');
      await expect(stay).toBeVisible({ timeout: 15_000 });
      await stay.click();
      await expect(page.getByTestId('fitting-continue-day').first()).toBeVisible({
        timeout: 15_000,
      });
    },
    solid: { desk: { testId: 'fitting-continue-day' }, phone: { testId: 'fitting-continue-day' } },
  },
];

const CUT: State[] = [
  {
    name: 'kept shots to cut: Cut film (Play is filled, not the accent)',
    settings: () => demo(),
    solid: { desk: { testId: 'cut-film' }, phone: { testId: 'cut-film' } },
  },
  {
    name: 'no kept shot: none',
    // Nothing kept anywhere Cut gathers from: Short, Story, and the shots of scripts.
    settings: () =>
      demo(tools => {
        dayStills(tools, 0);
        tools.roleplay.story = [];
        delete tools.scene.scenes[0].keptTakeId;
      }),
    // No Cut film then: each source offers its page instead.
    shows: 'cut-source-day',
    ready: 'cut-sources',
    solid: { desk: null, phone: null },
  },
  {
    name: 'the film being cut: none',
    settings: () => demo(),
    before: serverEncodeOnly,
    act: async page => {
      const cut = page.getByTestId('cut-film').first();
      await expect(cut).toBeEnabled({ timeout: 30_000 });
      await cut.click();
      await expect(cut).toBeDisabled({ timeout: 15_000 });
    },
    solid: { desk: null, phone: null },
  },
];

/** No Cast picked yet: the demo install's settings without an active Cast. */
const noActiveCast = () => {
  const settings = demo();
  delete (settings.shared as Loose).activeCharacterId;
  return settings;
};

const FILM: State[] = [
  {
    name: 'mid-film, the numbers open: still only Continue',
    settings: () => demo(),
    act: async page => {
      await openFilmNumbers(page);
    },
    shows: 'play-film-metrics',
    solid: {
      desk: { testId: 'play-campaign-continue' },
      phone: { testId: 'play-campaign-continue' },
    },
  },
  {
    name: "mid-film: the Continue card's next step (Watch outlined)",
    settings: () => demo(),
    solid: {
      desk: { testId: 'play-campaign-continue' },
      phone: { testId: 'play-campaign-continue' },
    },
  },
  {
    name: 'a Cast with no film in progress: the actions row (Open Cut, the Short has its stills)',
    settings: () => demo(),
    campaign: null,
    solid: {
      desk: { testId: 'play-campaign-start-day' },
      phone: { testId: 'play-campaign-start-day' },
    },
  },
  {
    name: 'film complete: Watch film on Cast',
    settings: () => demo(),
    campaign: { stepIndex: 3, completedAt: Date.now() },
    shows: 'play-campaign-cut-another',
    solid: {
      desk: { testId: 'play-campaign-open-cast-film' },
      phone: { testId: 'play-campaign-open-cast-film' },
    },
  },
  {
    name: 'no Cast yet: Make a starter film',
    settings: noActiveCast,
    campaign: null,
    noCast: true,
    shows: 'play-campaign-create-continue',
    solid: { desk: { testId: 'play-campaign-starter' }, phone: { testId: 'play-campaign-starter' } },
  },
  {
    name: 'New character (?new=1): Create',
    settings: noActiveCast,
    campaign: null,
    noCast: true,
    query: 'new=1',
    shows: 'play-campaign-starter',
    solid: {
      desk: { testId: 'play-campaign-create-continue' },
      phone: { testId: 'play-campaign-create-continue' },
    },
  },
  {
    // Create a Cast with no photo: its first plate is queued on Film. While it is queueing or
    // rendering (the ComfyUI requests held here), Plan the short is outlined and nothing is solid.
    name: 'the first plate rendering: none',
    settings: noActiveCast,
    campaign: null,
    noCast: true,
    query: 'new=1',
    before: async page => {
      await page.route('**/api/comfyui/**', async route => {
        await new Promise(resolve => setTimeout(resolve, 600_000));
        await route.abort().catch(() => undefined);
      });
    },
    act: async page => {
      const name = page.getByTestId('play-campaign-create-name');
      await expect(async () => {
        await name.fill('Test lead');
        await expect(name).toHaveValue('Test lead');
        await page.getByTestId('play-campaign-create-continue').click();
        await expect(page.getByTestId('play-campaign-first-plate')).toBeVisible({
          timeout: 5_000,
        });
      }).toPass({ timeout: 45_000 });
    },
    shows: 'play-campaign-first-plate-day',
    solid: { desk: null, phone: null },
  },
  {
    name: 'a Short still rendering: none',
    settings: () =>
      demo(tools => {
        tools.day.stills[3] = { slotId: 'night', promptId: 'demo-running', status: 'running' };
      }),
    shows: 'play-campaign-continue',
    solid: { desk: null, phone: null },
  },
  {
    name: 'a Short clip rendering: none',
    settings: () =>
      demo(tools => {
        dayClips(tools, 3);
        Object.assign(tools.day.stills[3], {
          clipStatus: 'running',
          clipPromptId: 'demo-clip-running',
        });
      }),
    shows: 'play-campaign-continue',
    solid: { desk: null, phone: null },
  },
];

const PAGES = [
  { page: 'Short', desk: '/day', phone: '/m/day', ready: 'day-slot-board', states: SHORT },
  { page: 'Shot', desk: '/scene', phone: '/m/scene', ready: 'scene-list', states: SHOT },
  { page: 'Story', desk: '/story', phone: '/m/story', ready: 'story-reel', states: STORY },
  { page: 'Outfit', desk: '/fitting', phone: '/m/fitting', ready: 'fitting-queue-try-on', states: OUTFIT },
  { page: 'Cut', desk: '/cut?from=day', phone: '/m/cut?from=day', ready: 'cut-shot-list', states: CUT },
  { page: 'Film', desk: '/play', phone: '/m/film', ready: 'play-campaign-steps', states: FILM },
] as const;

async function openDemo(
  page: Page,
  path: string,
  settings: Settings,
  state: Pick<State, 'query' | 'fresh' | 'before' | 'campaign' | 'noCast'> = {}
): Promise<void> {
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:47832';
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(
    ({ characterId, fresh, campaign }) => {
    try {
      localStorage.setItem('comfy-workspace-mode-v1', 'play');
      localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
      if (!fresh)
        localStorage.setItem(
          'comfy-play-metrics-v1',
          JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
        );
      if (campaign)
        sessionStorage.setItem(
          'play-campaign-v1',
          JSON.stringify({ version: 1, characterId, updatedAt: Date.now(), ...campaign })
        );
    } catch {
      /* storage unavailable */
    }
    },
    {
      characterId: NORA,
      fresh: state.fresh === true,
      campaign: state.campaign === undefined ? { stepIndex: 3 } : state.campaign,
    }
  );
  // Read-only: a state is what the test seeded, never what a write made of it. The held ask is a
  // question, not a write: a film recorded in the page asks it about each shot first, and with no
  // answer records nothing (page-export-held.ts).
  await page.route('**/api/**', route =>
    route.request().method() === 'GET' || new URL(route.request().url()).pathname === '/api/adult-check/held'
      ? route.fallback()
      : route.fulfill({ status: 503, json: { error: 'Read-only in this spec.' } })
  );
  await isolateServerStorage(page);
  // A ready install: no ComfyUI behind the test server would grey the render buttons.
  await page.route('**/api/health', async route => {
    const response = await routeFetchRead(route);
    const body = (await response.json()) as Record<string, Record<string, unknown> | undefined>;
    for (const key of ['comfyui', 'llm'] as const) {
      if (body[key]) body[key] = { ...body[key], ok: true, error: undefined };
    }
    await route.fulfill({ response, json: body });
  });
  // Nor the files check: with no ComfyUI folder (CI) it lists Animate's clip files as missing,
  // and Short then (rightly) stops offering Animate all. Unanswered, the check shows nothing.
  await page.route('**/api/comfyui/assets**', route =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 503, json: { error: 'Not checked in this spec.' } })
      : route.fallback()
  );
  await page.route('**/api/version', route =>
    route.fulfill({ json: { updateAvailable: false, currentVersion: '0.0.0' } })
  );
  await state.before?.(page);
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(page, settings);
  const query = [state.noCast ? '' : `character=${NORA}`, state.query].filter(Boolean).join('&');
  await page.goto(`${path}${query ? (path.includes('?') ? '&' : '?') + query : ''}`, {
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
          await openDemo(page, size === 'phone' ? target.phone : target.desk, state.settings(), state);
          await page
            .getByTestId(state.ready ?? target.ready)
            .first()
            .waitFor({ state: 'attached', timeout: 60_000 });
          await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
          await dismissBlockingOverlays(page);
          await state.act?.(page, size);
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
          if (state.shows) {
            // Not none because the page hasn't drawn its buttons yet.
            await expect(page.getByTestId(state.shows).first()).toBeVisible();
          }
          // And it holds (not a page still reading its state).
          await page.waitForTimeout(1500);
          const after = await solidButtons(page);
          expect(after.length, JSON.stringify(after)).toBe(want ? 1 : 0);
          if (target.page === 'Cut' && state.ready === undefined) {
            // The monitor's Play: a filled player control, not the accent.
            await expect(page.getByTestId('cut-preview-play')).toHaveClass(/ui-btn-filled/);
          }
          // Let go of the requests a state held.
          await page.unrouteAll({ behavior: 'ignoreErrors' });
        });
      }
    }
  });
}
