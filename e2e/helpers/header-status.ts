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

/** Every state of the line the header must hold, with the words it shows (textContent). */
export const LINE_STATES = [
  { mode: 'idle', tone: 'ready', text: 'ComfyUI ready · nothing rendering' },
  { mode: 'offline', tone: 'offline', text: 'ComfyUI offline' },
  { mode: 'offline-diffusers', tone: 'warn', text: 'ComfyUI offline · Diffusers ready' },
  { mode: 'rendering', tone: 'busy', text: 'ComfyUI ready · Writing the episode · 2 waiting' },
  { mode: 'render-eta', tone: 'busy', text: /^Rendering .+\s·\s1 waiting\s·\s.+ left$/ },
  { mode: 'needs-you', tone: 'busy', text: 'ComfyUI ready · 1 needs you' },
  { mode: 'llm-offline', tone: 'warn', text: 'ComfyUI ready · nothing rendering · LLM offline' },
  { mode: 'no-answer', tone: 'warn', text: 'Castcut’s server isn’t answering' },
  { mode: 'needs-you-llm', tone: 'warn', text: 'ComfyUI ready · 1 needs you · LLM offline' },
] as const;
export type LineMode = (typeof LINE_STATES)[number]['mode'];

/**
 * /api/health and /api/jobs answer as `mode()` says; this browser's render (render-eta) is
 * seeded on load when sessionStorage's `hs-render-eta` is '1'.
 */
export async function standInLineState(page: Page, mode: () => LineMode) {
  await page.route('**/api/health**', (route: Route) => {
    const m = mode();
    if (m === 'no-answer') return route.abort('connectionrefused');
    return route.fulfill({
      json: {
        llm: { ok: m !== 'llm-offline' && m !== 'needs-you-llm' },
        comfyui: {
          ok: m !== 'offline' && m !== 'offline-diffusers',
          queuePending: m === 'render-eta' ? 1 : 0,
          queueRunning: m === 'render-eta' ? 1 : 0,
        },
        diffusers: { ok: m === 'offline-diffusers' },
      },
    });
  });
  await page.route(/\/api\/jobs(?:\?.*)?$/, (route: Route) => {
    const m = mode();
    return route.fulfill({
      json:
        m === 'rendering'
          ? busy
          : m === 'needs-you' || m === 'needs-you-llm'
            ? needsYouJobs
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
 * Every part that is never cut (ComfyUI's state, a count, a problem) shows whole and inside the
 * line, and the line's words don't spill past it.
 */
export async function expectKeepPartsWhole(line: Locator, at: string) {
  const facts = await line.evaluate(link => {
    const box = link.getBoundingClientRect();
    const parts = [...link.querySelectorAll<HTMLElement>('[data-give]')].filter(
      n => n.getClientRects().length > 0
    );
    return {
      spill: link.scrollWidth - link.clientWidth,
      keep: parts
        .filter(n => n.dataset.give === 'keep')
        .map(n => {
          const range = document.createRange();
          range.selectNodeContents(n);
          const words = range.getBoundingClientRect();
          const own = n.getBoundingClientRect();
          return {
            text: n.textContent ?? '',
            whole: words.width <= own.width + 0.5,
            inside: own.right <= box.right + 0.5 && own.left >= box.left - 0.5,
          };
        }),
    };
  });
  expect(facts.spill, `${at}: the words spill past the line`).toBeLessThanOrEqual(1);
  for (const part of facts.keep) {
    expect(part.whole, `${at}: "${part.text}" whole`).toBe(true);
    expect(part.inside, `${at}: "${part.text}" inside the line`).toBe(true);
  }
}
