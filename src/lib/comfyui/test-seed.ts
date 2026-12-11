/**
 * The test film's fixed seeds (app-wide item 5): one server setting, `CASTCUT_TEST_SEED`, that
 * every render path which would roll a random seed reads instead. Test only — a normal install
 * never sets it, and with it unset each path rolls exactly as it did before (the same expression,
 * the same range, called once).
 *
 * Read only from the server's environment: never from a request, a setting saved in the app, or
 * the page (in the browser this always reads as unset). A seed the caller gives explicitly still
 * wins — each call site keeps its `input.seed ?? …` — so this only replaces the random roll.
 *
 * It extends #190 (the golden take test's seed for a take's own draws): the same seeded generator
 * (createDeterministicRandom, prompt/wildcard-expand.ts), and on the server a run's take draws
 * from it too ('take-draw', below) unless the caller passes its own `drawRandom`. #190's page
 * seed, window.__castcutTakeDrawSeed, is set by the e2e test in the page and can't reach the
 * server; this is the server's counterpart.
 *
 * With it set, a path's seed is a hash of (the setting, the path's name, its optional parts, and
 * how many seeds that path and those parts have drawn since the server started). The same script
 * run on a fresh server in the same order therefore gets the same seeds, and a reroll of the same
 * shot still gets a new one.
 */

import { createDeterministicRandom } from '../prompt/wildcard-expand';

export const TEST_SEED_ENV = 'CASTCUT_TEST_SEED';

/**
 * Every render path that rolls a seed, with the range it rolls in: `[min, max)`. The unset roll
 * is `min + Math.floor(Math.random() * (max - min))`, which for `min` 0 is the expression each
 * path used before. Paths that rolled with `node:crypto` pass their own `roll`.
 */
export const RENDER_SEED_PATHS = {
  /** Every still and clip queued on the server with no pinned or given seed (params-settings). */
  'queue-still': { max: 2 ** 32 },
  /** resolveQueueParams in comfyui/config.ts: no seed in the params or the model's defaults. */
  'queue-config': { max: 2 ** 32 },
  /** The server scheduled batch's base seed (the index is added after, as before). */
  'scheduled-batch': { max: 2 ** 32 },
  /** A script scene's empty room (take-helpers placeShotJob). */
  'place-shot': { max: 2 ** 31 },
  /** "Make its picture" / a script's room rendered on the server (location/picture-client). */
  'empty-place': { max: 2 ** 31 },
  upscale: { max: 1_000_000 },
  relight: { max: 1_000_000 },
  sketch: { max: 1_000_000 },
  narration: { max: 1_000_000_000 },
  score: { max: 1_000_000_000 },
  dub: { max: 1_000_000 },
  'motion-brush': { max: 1_000_000 },
  'sound-effect': { max: 1_000_000 },
  realism: { max: 1_000_000 },
  'lip-sync': { max: 1_000_000 },
  'motion-seat': { max: 1_000_000 },
  'motion-transfer': { max: 1_000_000 },
  finish: { max: 1_000_000 },
  extend: { max: 1_000_000_000 },
  'music-dance': { max: 1_000_000 },
  /** crypto randomInt(1, 2 ** 31 - 1) before. */
  'scene-master': { min: 1, max: 2 ** 31 - 1 },
  /** crypto randomInt(1, 2 ** 31) before. */
  phantom: { min: 1, max: 2 ** 31 },
  /** Fix area's candidates: each draw is one 32-bit seed (fixAreaSeeds). */
  'fix-area': { max: 2 ** 32 },
  /** A server run's take: the seed of its own draws (#190's drawRandom), fresh per take. */
  'take-draw': { max: 2 ** 32 },
} as const satisfies Record<string, { min?: number; max: number }>;

export type RenderSeedPath = keyof typeof RENDER_SEED_PATHS;

/** The setting, on the server only; null when unset, blank or read in a browser. */
export function testSeedSetting(): string | null {
  if (typeof window !== 'undefined') return null;
  if (typeof process === 'undefined' || !process.env) return null;
  const value = process.env[TEST_SEED_ENV]?.trim();
  return value ? value : null;
}

const draws = new Map<string, number>();
let warned = false;

/** Forget how many seeds each path has drawn, as a fresh server would (tests). */
export function resetTestSeedDraws(): void {
  draws.clear();
  warned = false;
}

/**
 * A render path's seed when the caller gave none. Unset: `roll()` if given, else the path's own
 * random roll — unchanged behaviour. Set: the fixed seed for (setting, path, parts, draw number).
 */
export function renderSeed(
  path: RenderSeedPath,
  options?: { parts?: readonly unknown[]; roll?: () => number }
): number {
  const spec: { min?: number; max: number } = RENDER_SEED_PATHS[path];
  const min = spec.min ?? 0;
  const setting = testSeedSetting();
  if (setting == null) {
    return options?.roll ? options.roll() : min + Math.floor(Math.random() * (spec.max - min));
  }
  if (!warned) {
    warned = true;
    console.warn(
      `${TEST_SEED_ENV} is set: render seeds are fixed for testing. Never set it on a real install.`
    );
  }
  const key = `${path}\u0000${JSON.stringify(options?.parts ?? [])}`;
  const draw = draws.get(key) ?? 0;
  draws.set(key, draw + 1);
  // #190's seeded generator, seeded by the string: its first number picks the seed.
  const random = createDeterministicRandom(`${setting}\u0000${key}\u0000${draw}`);
  return min + Math.floor(random() * (spec.max - min));
}

/**
 * A seeded generator for draws other than a seed (#190's take draws), or undefined when the
 * setting is unset — the caller then keeps its own default (Math.random), unchanged.
 */
export function testSeedRandom(
  path: RenderSeedPath,
  parts?: readonly unknown[]
): (() => number) | undefined {
  if (testSeedSetting() == null) return undefined;
  return createDeterministicRandom(renderSeed(path, parts ? { parts } : undefined));
}

/** The folder in ComfyUI's output that test renders go to while the setting is set. */
export const TEST_OUTPUT_FOLDER = 'castcut-testfilm';

/**
 * A graph about to be queued, its outputs sent to their own folder while the test seed is set
 * (the release test film, docs/releasing.md): every `filename_prefix` gets `castcut-testfilm/` in
 * front, so test renders never mix with the owner's files in ComfyUI's output folder and can be
 * cleared in one go. Unset: the same graph, untouched (the same object).
 *
 * Applied where the queue's POST /prompt body is built (comfyui/client.ts
 * buildComfyPromptPostBody): every still and clip queued through the app's queue and the run
 * watcher's requeues. Fix area, the utility graphs, warm-up and Phantom post their own bodies and
 * are not covered yet.
 */
export function withTestOutputFolder<T extends Record<string, unknown>>(prompt: T): T {
  if (!testSeedSetting()) return prompt;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [id, node] of Object.entries(prompt)) {
    const inputs = (node as { inputs?: Record<string, unknown> } | null)?.inputs;
    const prefix = inputs?.filename_prefix;
    if (typeof prefix === 'string' && !prefix.startsWith(`${TEST_OUTPUT_FOLDER}/`)) {
      next[id] = {
        ...(node as Record<string, unknown>),
        inputs: { ...inputs, filename_prefix: `${TEST_OUTPUT_FOLDER}/${prefix}` },
      };
      changed = true;
    } else next[id] = node;
  }
  return changed ? (next as T) : prompt;
}
