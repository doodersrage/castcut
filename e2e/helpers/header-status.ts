import { expect, type Locator, type Page, type Route } from '@playwright/test';

/**
 * The app's status line in e2e (header-status*.spec.ts): stand-in /api/health and /api/jobs for
 * each state the line must hold, and the check that what is never cut shows whole.
 */

export const now = Date.now();
export const busy = {
  jobs: [
    {
      key: '00000000000000a1',
      kind: 'writer',
      state: 'running',
      progress: 0.4,
      startedAt: now - 60_000,
      label: 'Writing the episode',
    },
    {
      key: '00000000000000a2',
      kind: 'cut-render',
      state: 'queued',
      progress: null,
      startedAt: null,
      label: 'Film render',
    },
    {
      key: '00000000000000a3',
      kind: 'film',
      state: 'queued',
      progress: null,
      startedAt: null,
      label: 'Film encode',
    },
  ],
};

/** This browser's own render, timed against two that finished (an ETA the line may show). */
export function renderEtaGallery(t: number) {
  const entry = (id: string, prompt: string, extra: object) => ({
    id,
    promptId: id,
    prompt,
    model: 'qwen-image-2512',
    tool: 'day',
    comfyUrl: 'http://127.0.0.1:27942',
    images: [],
    ...extra,
  });
  const done = (i: number) =>
    entry(`hs-done-${i}`, `Beat: Shot ${i} — she pours the coffee`, {
      status: 'completed',
      queuedAt: t - 600_000 + i,
      completedAt: t - 500_000 + i,
      renderDurationMs: 150_000,
    });
  return [
    entry('hs-run', 'Beat: Shot 3 — she pours the coffee', {
      status: 'running',
      queuedAt: t - 30_000,
      progressValue: 5,
      progressMax: 20,
    }),
    entry('hs-next', 'Beat: Shot 4 — she reads by the window', {
      status: 'pending',
      queuedAt: t - 20_000,
      queuePosition: 1,
    }),
    done(1),
    done(2),
  ];
}

export const needsYouJobs = {
  jobs: [
    {
      key: '00000000000000b1',
      kind: 'autopilot',
      state: 'waiting',
      progress: null,
      startedAt: now - 60_000,
      label: 'Episode autopilot',
    },
  ],
};

/** A ComfyUI job of another session's waiting, beside a person-waiting autopilot. */
export const needsYouAndWaitingJobs = {
  jobs: [...needsYouJobs.jobs, ...busy.jobs.filter(job => job.state === 'queued')],
};

/**
 * Every state of the line, with all its words (the line's data-full-text: what the widest
 * header shows), what may never drop (`never`: the desk's words; `phoneNever`: what must show of
 * the Film header's compact form at phone width, beside Continue and More), and the compact
 * form's words (`compact`: all of them; `compactNever`: what must show on the phone view, /m).
 * A problem is named in words on the phone, never the dot alone (owner, #286). `opens`: what a
 * press on the compact form does: the jobs panel while the tray has something to show, else the
 * Queue (the panel would show nothing).
 */
export const LINE_STATES = [
  {
    mode: 'idle',
    opens: 'queue',
    tone: 'ready',
    text: 'ComfyUI ready · nothing rendering',
    never: [],
    phoneNever: [],
    compact: '',
    compactNever: [],
  },
  {
    mode: 'offline',
    opens: 'queue',
    tone: 'offline',
    text: 'ComfyUI offline',
    never: ['ComfyUI offline'],
    phoneNever: ['ComfyUI offline'],
    compact: 'ComfyUI offline',
    compactNever: ['ComfyUI offline'],
  },
  {
    mode: 'offline-diffusers',
    opens: 'queue',
    tone: 'warn',
    text: 'ComfyUI offline · Diffusers ready',
    never: ['ComfyUI offline'],
    phoneNever: ['ComfyUI offline'],
    compact: 'ComfyUI offline',
    compactNever: ['ComfyUI offline'],
  },
  {
    mode: 'offline-waiting',
    opens: 'jobs',
    tone: 'offline',
    text: 'ComfyUI offline · 2 waiting',
    never: ['ComfyUI offline'],
    phoneNever: ['ComfyUI offline'],
    compact: 'ComfyUI offline · 2 waiting',
    compactNever: ['ComfyUI offline'],
  },
  {
    mode: 'rendering',
    opens: 'jobs',
    tone: 'busy',
    text: 'ComfyUI ready · Writing the episode · 2 waiting',
    never: [],
    phoneNever: [],
    compact: '2 waiting · 1 running',
    compactNever: [],
    // Owner, #286: never one word and "…"; what is being done stays, bare.
    at1024: ['Writing', '2 waiting'],
  },
  {
    mode: 'needs-you',
    opens: 'jobs',
    tone: 'busy',
    text: 'ComfyUI ready · 1 needs you',
    never: ['1 needs you'],
    phoneNever: ['1 needs you'],
    compact: '1 needs you',
    compactNever: ['1 needs you'],
  },
  {
    mode: 'needs-you-waiting',
    opens: 'jobs',
    tone: 'busy',
    text: 'ComfyUI ready · 2 waiting · 1 needs you',
    never: ['1 needs you'],
    phoneNever: ['1 needs you'],
    compact: '1 needs you · 2 waiting',
    compactNever: ['1 needs you'],
  },
  {
    mode: 'llm-offline',
    opens: 'queue',
    tone: 'warn',
    text: 'ComfyUI ready · nothing rendering · LLM offline',
    never: ['LLM offline'],
    phoneNever: ['LLM offline'],
    compact: 'LLM offline',
    compactNever: ['LLM offline'],
  },
  {
    mode: 'no-answer',
    opens: 'queue',
    tone: 'warn',
    text: 'Castcut’s server isn’t answering',
    never: ['Castcut’s server isn’t answering'],
    phoneNever: ['Server not answering'],
    compact: 'Server not answering',
    compactNever: ['Server not answering'],
  },
  {
    mode: 'needs-you-llm',
    opens: 'jobs',
    tone: 'warn',
    text: 'ComfyUI ready · 1 needs you · LLM offline',
    never: ['1 needs you', 'LLM offline'],
    // Both, on two rows: the Film header's compact form has no ▾ at phone width (owner, C).
    phoneNever: ['1 needs you', 'LLM offline'],
    compact: '1 needs you · LLM offline',
    compactNever: ['1 needs you', 'LLM offline'],
  },
  // Last: this browser's render, once seeded, is kept by the app past the next load.
  {
    mode: 'render-eta',
    opens: 'jobs',
    tone: 'busy',
    text: 'Rendering Shot 3 · 1 waiting · ~4 min left',
    never: [],
    phoneNever: [],
    compact: '1 waiting · 1 running',
    compactNever: [],
    at1024: ['Rendering', '1 waiting'],
    ownRender: true,
  },
  {
    mode: 'no-answer-render',
    opens: 'jobs',
    tone: 'warn',
    text: 'Castcut’s server isn’t answering · Rendering Shot 3 · 1 waiting · ~4 min left',
    never: ['Castcut’s server isn’t answering'],
    phoneNever: ['Server not answering'],
    compact: 'Server not answering · 1 waiting · 1 running',
    compactNever: ['Server not answering'],
    ownRender: true,
    // At 1024, beside the ▾, "Castcut’s server isn’t answering" is wider than one row and
    // never drops: it takes a second row rather than be cut.
    twoRowsBelow: 1280,
  },
] as const;
export type LineMode = (typeof LINE_STATES)[number]['mode'];

/** States with this browser's own render seeded (sessionStorage `hs-render-eta` '1'). */
export const ownRender = (state: (typeof LINE_STATES)[number]) => 'ownRender' in state;

/**
 * /api/health and /api/jobs answer as `mode()` says; this browser's render (render-eta) is
 * seeded on load when sessionStorage's `hs-render-eta` is '1'.
 */
export async function standInLineState(page: Page, mode: () => LineMode) {
  await page.route('**/api/health**', (route: Route) => {
    const m = mode();
    if (m === 'no-answer' || m === 'no-answer-render') return route.abort('connectionrefused');
    return route.fulfill({
      json: {
        llm: { ok: m !== 'llm-offline' && m !== 'needs-you-llm' },
        comfyui: {
          ok: !m.startsWith('offline'),
          queuePending: m === 'render-eta' ? 1 : 0,
          queueRunning: m === 'render-eta' ? 1 : 0,
        },
        diffusers: { ok: m === 'offline-diffusers' },
      },
    });
  });
  await page.route(/\/api\/jobs(?:\?.*)?$/, (route: Route) => {
    const m = mode();
    const queued = { jobs: busy.jobs.filter(job => job.state === 'queued') };
    return route.fulfill({
      json:
        m === 'rendering'
          ? busy
          : m === 'needs-you' || m === 'needs-you-llm'
            ? needsYouJobs
            : m === 'needs-you-waiting'
              ? needsYouAndWaitingJobs
              : m === 'offline-waiting'
                ? queued
                : { jobs: [] },
    });
  });
  await page.addInitScript(
    gallery => {
      window.localStorage.setItem(
        'comfyui-gallery-v1',
        window.sessionStorage.getItem('hs-render-eta') === '1' ? gallery : '[]'
      );
    },
    JSON.stringify(renderEtaGallery(Date.now()))
  );
}

/**
 * The owner's rule for a narrow line (#286 1B/2B/3B; app-status.ts fitAppStatusParts), on what
 * actually shows in `text` (an app-status-text or app-status-short):
 * - every shown piece is whole (no CSS "…") and inside the line;
 * - a piece that ends in "…" ends there at a word of its full words (never "Renderi…", "~4 …");
 * - what never drops (who needs you, an offline service, "isn't answering") shows.
 * Soft: every state's misses are listed, not only the first.
 */
/** The words a name may be left at alone (app-status.ts APP_STATUS_ACTIVITY_WORDS). */
const ACTIVITY_WORDS = ['Rendering', 'Writing', 'Reading'];

export async function expectLineRules(
  line: Locator,
  text: Locator,
  never: readonly string[],
  at: string
) {
  const facts = await text.evaluate(
    (node, link) => {
      const edge = (link as HTMLElement).getBoundingClientRect();
      return [...node.querySelectorAll<HTMLElement>('[data-role]')].map(piece => {
        const range = document.createRange();
        range.selectNodeContents(piece);
        const words = range.getBoundingClientRect();
        const own = piece.getBoundingClientRect();
        return {
          role: piece.dataset.role ?? '',
          shown: piece.dataset.shown ?? '',
          full: piece.dataset.full ?? '',
          whole: words.width <= own.width + 0.5 && piece.scrollWidth <= piece.clientWidth + 1,
          inside: own.right <= edge.right + 0.5 && own.left >= edge.left - 0.5,
          // Up and down too, and inside whatever clips it (a row hidden by overflow fails).
          upright: own.top >= edge.top - 0.5 && own.bottom <= edge.bottom + 0.5,
          unclipped: (() => {
            for (let up = piece.parentElement; up && up !== link; up = up.parentElement) {
              if (getComputedStyle(up).overflow === 'visible') continue;
              const clip = up.getBoundingClientRect();
              if (
                own.top < clip.top - 0.5 ||
                own.bottom > clip.bottom + 0.5 ||
                own.left < clip.left - 0.5 ||
                own.right > clip.right + 0.5
              ) {
                return false;
              }
            }
            return true;
          })(),
        };
      });
    },
    await line.elementHandle()
  );
  for (const piece of facts) {
    expect.soft(piece.whole, `${at}: "${piece.shown}" whole`).toBe(true);
    expect.soft(piece.inside, `${at}: "${piece.shown}" inside the line`).toBe(true);
    expect.soft(piece.upright, `${at}: "${piece.shown}" inside the line, up and down`).toBe(true);
    expect.soft(piece.unclipped, `${at}: "${piece.shown}" not clipped`).toBe(true);
    if (piece.shown.endsWith('…') && piece.shown !== piece.full) {
      const kept = piece.shown.slice(0, -1);
      expect
        .soft(
          piece.full.startsWith(`${kept} `) && /[\p{L}\p{N}]$/u.test(kept),
          `${at}: "${piece.shown}" ends at a word of "${piece.full}"`
        )
        .toBe(true);
      // Never down to one word of the name and "…" (owner, #286: "Rendering · 2 waiting"); a
      // leading "Rendering" isn't a word of the name ("Rendering Shot…" fails).
      const own = kept.split(' ').slice(ACTIVITY_WORDS.includes(kept.split(' ')[0]!) ? 1 : 0);
      expect
        .soft(own.length, `${at}: "${piece.shown}" keeps two words of the name or more`)
        .toBeGreaterThanOrEqual(2);
    } else if (piece.role === 'name' && piece.shown !== piece.full) {
      // A name left at one word: what is being done, bare.
      expect
        .soft(
          ACTIVITY_WORDS.includes(piece.shown) && piece.full.startsWith(`${piece.shown} `),
          `${at}: "${piece.shown}" is the activity word of "${piece.full}"`
        )
        .toBe(true);
    }
    expect.soft(piece.shown, `${at}: a piece that is only "…"`).not.toMatch(/^[.…\s~\d]*…$/);
  }
  const shown = facts.map(piece => piece.shown);
  for (const words of never) {
    expect.soft(shown, `${at}: "${words}" never drops`).toContain(words);
  }
}
