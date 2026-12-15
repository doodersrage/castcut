import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { buildComfyPromptPostBody } from './client';
import {
  RENDER_SEED_PATHS,
  TEST_OUTPUT_FOLDER,
  TEST_SEED_ENV,
  renderSeed,
  resetTestSeedDraws,
  testSeedRandom,
  testSeedSetting,
  withTestOutputFolder,
  type RenderSeedPath,
} from './test-seed';
import { fixAreaSeeds } from '../edit/fix-area';

/**
 * Each render path, the file that rolls its seed, and the expression it used before the hook
 * (the unset roll must be that expression). `explicit`: the caller's own seed wins (`input.seed ??`).
 */
const PATHS: Record<
  RenderSeedPath,
  { file: string; before: (random: () => number) => number; explicit?: boolean; roll?: boolean }
> = {
  'queue-still': { file: 'queue/params-settings.ts', before: r => Math.floor(r() * 2 ** 32) },
  'queue-config': { file: 'comfyui/config.ts', before: r => Math.floor(r() * 2 ** 32) },
  'scheduled-batch': {
    file: 'batch/server-scheduled-batch.ts',
    before: r => Math.floor(r() * 2 ** 32),
  },
  'place-shot': { file: 'day/take-helpers.ts', before: r => Math.floor(r() * 2 ** 31) },
  'empty-place': { file: 'location/picture-client.ts', before: r => Math.floor(r() * 2 ** 31) },
  upscale: { file: 'still/upscale-server.ts', before: r => Math.floor(r() * 1e6), explicit: true },
  relight: { file: 'edit/relight-server.ts', before: r => Math.floor(r() * 1e6), explicit: true },
  sketch: { file: 'edit/sketch-server.ts', before: r => Math.floor(r() * 1e6), explicit: true },
  narration: {
    file: 'film/narration-server.ts',
    before: r => Math.floor(r() * 1e9),
    explicit: true,
  },
  score: { file: 'film/score-server.ts', before: r => Math.floor(r() * 1e9) },
  dub: { file: 'clip/dub-server.ts', before: r => Math.floor(r() * 1e6), explicit: true },
  'motion-brush': {
    file: 'clip/motion-brush-server.ts',
    before: r => Math.floor(r() * 1e6),
    explicit: true,
  },
  'sound-effect': {
    file: 'clip/sound-effect-server.ts',
    before: r => Math.floor(r() * 1e6),
    explicit: true,
  },
  realism: { file: 'clip/realism-server.ts', before: r => Math.floor(r() * 1e6), explicit: true },
  'lip-sync': {
    file: 'audio/lip-sync-server.ts',
    before: r => Math.floor(r() * 1e6),
    explicit: true,
  },
  'motion-seat': {
    file: 'video/motion-seat-server.ts',
    before: r => Math.floor(r() * 1e6),
    explicit: true,
  },
  'motion-transfer': {
    file: 'video/motion-transfer-server.ts',
    before: r => Math.floor(r() * 1e6),
    explicit: true,
  },
  finish: { file: 'clip/finish-server.ts', before: r => Math.floor(r() * 1e6), explicit: true },
  extend: { file: 'clip/extend-server.ts', before: r => Math.floor(r() * 1e9) },
  'music-dance': {
    file: 'audio/music-dance-server.ts',
    before: r => Math.floor(r() * 1e6),
    explicit: true,
  },
  // These two rolled with node:crypto randomInt; they pass it as `roll`, so unset it is still
  // randomInt (checked below with a stand-in roll).
  'scene-master': { file: 'day/scene-master-server.ts', before: () => NaN, roll: true },
  phantom: { file: 'video/phantom-server.ts', before: () => NaN, roll: true },
  'fix-area': { file: 'edit/fix-area-server.ts', before: r => Math.floor(r() * 2 ** 32) },
  // #190's take draws on the server: unset, no generator at all (the take keeps Math.random).
  'take-draw': { file: 'day/run-take-server.ts', before: r => Math.floor(r() * 2 ** 32) },
};

const LIB = join(process.cwd(), 'src', 'lib');
const savedEnv = process.env[TEST_SEED_ENV];
const realRandom = Math.random;

function sequence(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length]!;
}

beforeEach(() => {
  delete process.env[TEST_SEED_ENV];
  resetTestSeedDraws();
});

afterEach(() => {
  Math.random = realRandom;
  if (savedEnv === undefined) delete process.env[TEST_SEED_ENV];
  else process.env[TEST_SEED_ENV] = savedEnv;
  resetTestSeedDraws();
});

describe('CASTCUT_TEST_SEED unset: every path rolls exactly as before', () => {
  for (const [path, spec] of Object.entries(PATHS) as Array<[RenderSeedPath, (typeof PATHS)[RenderSeedPath]]>) {
    it(path, () => {
      const values = [0, 0.123456789, 0.5, 0.999999999];
      if (spec.roll) {
        let calls = 0;
        Math.random = () => {
          throw new Error('a crypto path must not fall back to Math.random');
        };
        const seeds = values.map(v => renderSeed(path, { roll: () => (calls++, v * 1000 + 1) }));
        assert.deepEqual(
          seeds,
          values.map(v => v * 1000 + 1)
        );
        assert.equal(calls, values.length, 'its own roll, once per seed');
        return;
      }
      Math.random = sequence(values);
      const after = values.map(() => renderSeed(path));
      const random = sequence(values);
      const before = values.map(() => spec.before(random));
      assert.deepEqual(after, before);
    });
  }

  it('fix area: the same candidate seeds as its own Math.random default', () => {
    const values = [0.1, 0.1, 0.7, 0.33];
    Math.random = sequence(values);
    const withHook = fixAreaSeeds(4, () => renderSeed('fix-area') / 2 ** 32);
    Math.random = sequence(values);
    assert.deepEqual(withHook, fixAreaSeeds(4));
  });

  it('a blank setting counts as unset', () => {
    process.env[TEST_SEED_ENV] = '   ';
    assert.equal(testSeedSetting(), null);
    Math.random = () => 0.25;
    assert.equal(renderSeed('upscale'), 250_000);
  });
});

describe('CASTCUT_TEST_SEED set', () => {
  it('same inputs give the same seed, on every path', () => {
    process.env[TEST_SEED_ENV] = '20261210';
    Math.random = () => {
      throw new Error('a fixed seed must not read Math.random');
    };
    for (const path of Object.keys(RENDER_SEED_PATHS) as RenderSeedPath[]) {
      resetTestSeedDraws();
      const first = [renderSeed(path), renderSeed(path), renderSeed(path, { parts: ['shot-1'] })];
      resetTestSeedDraws();
      const second = [renderSeed(path), renderSeed(path), renderSeed(path, { parts: ['shot-1'] })];
      assert.deepEqual(second, first, path);
      assert.notEqual(first[0], first[1], `${path}: a reroll still gets a new seed`);
      const { min = 0, max } = RENDER_SEED_PATHS[path] as { min?: number; max: number };
      for (const seed of first) {
        assert.ok(Number.isInteger(seed) && seed >= min && seed < max, `${path}: ${seed} in range`);
      }
    }
  });

  it('the crypto paths use the fixed seed, not their own roll', () => {
    process.env[TEST_SEED_ENV] = '7';
    const seed = renderSeed('phantom', {
      roll: () => {
        throw new Error('not rolled');
      },
    });
    assert.ok(seed >= 1 && seed < 2 ** 31);
  });

  it('another setting gives other seeds', () => {
    process.env[TEST_SEED_ENV] = '1';
    const a = renderSeed('lip-sync');
    resetTestSeedDraws();
    process.env[TEST_SEED_ENV] = '2';
    assert.notEqual(renderSeed('lip-sync'), a);
  });

  it('never read in a browser', () => {
    process.env[TEST_SEED_ENV] = '1';
    const g = globalThis as { window?: unknown };
    g.window = {};
    try {
      assert.equal(testSeedSetting(), null);
      Math.random = () => 0.5;
      assert.equal(renderSeed('queue-still'), 2 ** 31);
    } finally {
      delete g.window;
    }
  });
});

describe("a server run's take draws (#190's drawRandom)", () => {
  it('unset: no generator, so the take keeps Math.random', () => {
    Math.random = () => {
      throw new Error('unset must not draw');
    };
    assert.equal(testSeedRandom('take-draw'), undefined);
  });

  it('set: the same draws for the same take, fresh per take', () => {
    process.env[TEST_SEED_ENV] = '190';
    const run = () => {
      resetTestSeedDraws();
      const first = testSeedRandom('take-draw')!;
      const second = testSeedRandom('take-draw')!;
      return [first(), first(), second()];
    };
    const a = run();
    assert.deepEqual(run(), a);
    assert.notEqual(a[0], a[2], 'the next take draws another sequence');
  });

  it("a caller's drawRandom wins (the golden server test passes #190's seed)", () => {
    const source = readFileSync(join(LIB, 'day/run-take-server.ts'), 'utf8');
    assert.match(source, /options\?\.drawRandom \? undefined : testSeedRandom\('take-draw'\)/);
  });
});

describe('every render path is wired to the hook', () => {
  for (const [path, spec] of Object.entries(PATHS) as Array<[RenderSeedPath, (typeof PATHS)[RenderSeedPath]]>) {
    it(`${path} (${spec.file})`, () => {
      const source = readFileSync(join(LIB, spec.file), 'utf8');
      assert.ok(
        source.includes(`renderSeed('${path}'`) || source.includes(`testSeedRandom('${path}'`),
        'calls the hook with its own path'
      );
      if (spec.explicit) {
        assert.ok(
          source.includes(`input.seed ?? renderSeed('${path}')`),
          "the caller's seed still wins"
        );
      }
      // No seed rolled outside the hook is left in the file.
      assert.doesNotMatch(source, /seed[^\n]*Math\.random\(\)/i);
      assert.doesNotMatch(source, /seed = randomInt\(|seed: randomInt\(/);
    });
  }
});

describe('the queued still (the run takes and the page share this)', () => {
  it('fixed when set; a given or pinned seed still wins', async () => {
    const { resolveQueueParams, rollQueueSeed } = await import('../queue/params-settings');
    process.env[TEST_SEED_ENV] = 'film';
    const first = [rollQueueSeed(), resolveQueueParams({ forceNewSeed: true }).seed];
    resetTestSeedDraws();
    const second = [rollQueueSeed(), resolveQueueParams({ forceNewSeed: true }).seed];
    assert.deepEqual(second, first);
    assert.notEqual(first[0], first[1]);
    // queue-single-params passes the caller's seed as base with forceNewSeed off.
    assert.equal(resolveQueueParams({ base: { seed: '4242' } }).seed, '4242');
    assert.equal(
      resolveQueueParams({ forceNewSeed: true, settings: { queueParams: { seed: '99' } } as never })
        .seed,
      '99'
    );
  });

  it('unset: random as before', async () => {
    const { rollQueueSeed } = await import('../queue/params-settings');
    Math.random = () => 0.5;
    assert.equal(rollQueueSeed(), String(2 ** 31));
  });
});

describe('the test output folder (filename_prefix)', () => {
  const graph = {
    '1': { class_type: 'KSampler', inputs: { seed: 1 } },
    '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'Castcut' } },
    '12': { class_type: 'VHS_VideoCombine', inputs: { filename_prefix: 'Castcut/clips' } },
  };
  let before: string | undefined;
  beforeEach(() => {
    before = process.env[TEST_SEED_ENV];
  });
  afterEach(() => {
    if (before === undefined) delete process.env[TEST_SEED_ENV];
    else process.env[TEST_SEED_ENV] = before;
  });

  it('unset or blank: the same graph, the same object, and the same POST body', () => {
    delete process.env[TEST_SEED_ENV];
    assert.equal(withTestOutputFolder(graph), graph);
    const body = buildComfyPromptPostBody({ prompt: graph, clientId: 'c' });
    assert.equal(body.prompt, graph);
    process.env[TEST_SEED_ENV] = '  ';
    assert.equal(withTestOutputFolder(graph), graph);
  });

  it('set: every save goes to castcut-testfilm/, in the body ComfyUI gets and its replay copy', () => {
    process.env[TEST_SEED_ENV] = 'release';
    const body = buildComfyPromptPostBody({ prompt: graph, clientId: 'c' });
    const prompt = body.prompt as typeof graph;
    assert.equal(prompt['9'].inputs.filename_prefix, `${TEST_OUTPUT_FOLDER}/Castcut`);
    assert.equal(prompt['12'].inputs.filename_prefix, `${TEST_OUTPUT_FOLDER}/Castcut/clips`);
    assert.deepEqual(prompt['1'], graph['1']);
    assert.equal(body.extra_data.extra_pnginfo.workflow, body.prompt);
    // The caller's graph is not changed, and a second pass adds nothing.
    assert.equal(graph['9'].inputs.filename_prefix, 'Castcut');
    assert.equal(withTestOutputFolder(prompt), prompt);
  });
});
