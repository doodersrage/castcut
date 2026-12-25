/**
 * #588: the writer of a Story clip's prompt was told the Video tool's model (WAN by default) while
 * the clip rendered on Story's own choice. The hook is run here with a stand-in queue: an H3 or
 * LTX-2.5 clip's writer is told that engine; a WAN clip's keeps the guide it had. Every way in — auto
 * clips, Animate, Continue and the clip redo, on the desk and the phone — is `queueBeatMotion`.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it, mock } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { RAPID_DUO_RECIPE_MARK } from '../../lib/prompt/recipe-mark';
import type { RoleplayStoryBeat } from '../../lib/story/roleplay';

let settings: typeof import('../../lib/settings/cache');
let useRoleplayBeatQueuePart2: typeof import('./useRoleplayBeatQueuePart2').useRoleplayBeatQueuePart2;
/** The Video tool's settings this test has (the rest are the defaults). */
let video: Record<string, unknown> = {};

before(async () => {
  settings = { ...(await import('../../lib/settings/cache')) };
  const { default: _default, ...named } = settings as typeof settings & { default?: unknown };
  mock.module('../../lib/settings/cache', {
    namedExports: {
      ...named,
      loadToolSettings: (tool: 'video', defaults: object) => ({ ...defaults, ...video }),
    },
  });
  ({ useRoleplayBeatQueuePart2 } = await import('./useRoleplayBeatQueuePart2'));
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  video = {};
});

const beat = (over: Partial<RoleplayStoryBeat> = {}) =>
  ({
    id: 'b1',
    at: 1,
    title: 'On the balcony',
    blurb: 'She waters the plants and looks over the street.',
    prompt: 'A woman in a green coat waters plants on a balcony.',
    imageUrl: '/api/comfyui/view?filename=still.png&type=output',
    stillStatus: 'completed',
    ...over,
  }) as RoleplayStoryBeat;

/** What the last clip's writer was asked to move, and the clip's own prompt. */
let last = { motion: '', prompt: '' };

/** Queue `scene`'s clip; the model the writer was told, and the one the clip was queued on. */
async function clip(
  scene: RoleplayStoryBeat,
  options?: { retry?: boolean },
  {
    content = 'pg13',
    written = 'She tips the can and turns her head.',
    expectWriter = true,
  } = {}
) {
  const asked: Array<{ model?: string; fromStill?: boolean; motion?: string }> = [];
  const prompts: string[] = [];
  const queued: Array<{ queueModel?: string; clipMode?: string }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), '/api/video-prompt');
    asked.push(JSON.parse(String(init?.body)));
    return Response.json({ prompt: written });
  }) as typeof fetch;
  let run: ReturnType<typeof useRoleplayBeatQueuePart2>['queueBeatMotion'] | undefined;
  const props = {
    storyRef: { current: [scene] },
    toolSettings: { story: [scene], content },
    updateToolSettings: () => undefined,
    shared: settings.DEFAULT_SHARED_SETTINGS,
    actions: {
      sendComfyUi: async (p: string, _n: unknown, _s: unknown, sent: (typeof queued)[number]) => {
        prompts.push(p);
        queued.push(sent);
        return 'job-1';
      },
    },
    playAs: 'cast',
    referenceImageUrl: '',
    beatOutput: 'still',
    autoQueue: false,
    setError: () => undefined,
  };
  const core = {
    roleplayCharacterQueueFields: () => ({}),
    castRef: { current: {} },
  };
  function Probe() {
    run = useRoleplayBeatQueuePart2(props as never, core as never).queueBeatMotion;
    return null;
  }
  renderToStaticMarkup(<Probe />);
  await run!(scene, options);
  assert.equal(asked.length, expectWriter ? 1 : 0);
  assert.equal(queued.length, 1);
  last = { motion: asked[0]?.motion ?? '', prompt: prompts[0]! };
  return { told: asked[0]?.model, rendered: queued[0]!.queueModel, mode: queued[0]!.clipMode };
}

describe('what the Story clip writer is told (#588)', () => {
  it('MiniMax-H3 picked: told H3', async () => {
    video = { storyClips: 'h3' };
    assert.deepEqual(await clip(beat()), {
      told: 'minimax-h3',
      rendered: 'minimax-h3',
      mode: 'i2v',
    });
  });

  it('nothing picked: told LTX-2.5, the default', async () => {
    assert.deepEqual(await clip(beat()), {
      told: 'ltx-video-2.5',
      rendered: 'ltx-video-2.5',
      mode: 'i2v',
    });
  });

  it('a redo of the clip, too', async () => {
    video = { storyClips: 'h3' };
    const scene = beat({ clipPromptId: 'old', clipUrl: '/old.mp4', clipStatus: 'completed' });
    assert.deepEqual(await clip(scene, { retry: true }), {
      told: 'minimax-h3',
      rendered: 'minimax-h3',
      mode: 'i2v',
    });
  });

  it('a clip on WAN keeps the guide it had, whatever WAN the Video tool is on', async () => {
    const { buildVideoLlmSystemPrompt } = await import('../../lib/video/prompt');
    const noStill = { imageUrl: undefined, stillStatus: undefined };
    const duo = { prompt: `${RAPID_DUO_RECIPE_MARK} two people at a table.` };
    const cases = [
      { name: 'WAN picked', scene: beat(), storyClips: 'wan', fromStill: true },
      { name: 'no still', scene: beat(noStill), storyClips: 'h3', fromStill: false },
      { name: 'a two-person adult scene', scene: beat(duo), storyClips: 'ltx', fromStill: true },
    ];
    for (const model of ['wan-video', 'wan-video-rapid-aio', 'wan-video-lightning-4']) {
      for (const { name, scene, storyClips, fromStill } of cases) {
        video = { storyClips, model };
        const { told, rendered } = await clip(scene);
        const why = `${name}, Video tool on ${model}`;
        assert.match(rendered ?? '', /^wan-/, why);
        assert.equal(
          buildVideoLlmSystemPrompt(told, fromStill),
          buildVideoLlmSystemPrompt(model, fromStill),
          why
        );
      }
    }
  });

  it('a WAN clip with the Video tool on another engine: the general guide, named for WAN', async () => {
    for (const model of ['ltx-video-2.5', 'minimax-h3', 'hunyuan-video']) {
      video = { model };
      const duo = await clip(beat({ prompt: `${RAPID_DUO_RECIPE_MARK} two people at a table.` }));
      assert.deepEqual([duo.told, duo.rendered], ['wan-video', 'wan-video-rapid-aio'], model);
    }
  });

  it('the Video tool on Rapid AIO, the clip on H3: the general guide, not Rapid AIO’s', async () => {
    const { buildVideoLlmSystemPrompt } = await import('../../lib/video/prompt');
    video = { storyClips: 'h3', model: 'wan-video-rapid-aio' };
    const { told, rendered } = await clip(beat());
    assert.deepEqual([told, rendered], ['minimax-h3', 'minimax-h3']);
    assert.equal(
      buildVideoLlmSystemPrompt(told, true).replace('MiniMax-H3', 'WAN Video'),
      buildVideoLlmSystemPrompt('wan-video', true)
    );
  });
});

describe('a Story clip follows its story’s rating', () => {
  const written = 'She smooths her red dress, then looks over the street.';
  const scene = (still: string) =>
    beat({ blurb: 'She stands by the window in a red dress, and looks out.', prompt: still });
  const still = 'A woman by a window, fully nude, in a red dress.';

  it('a Suggestive or PG-13 clip keeps its clothes, whatever the still’s words', async () => {
    for (const content of ['suggestive', 'pg13']) {
      await clip(scene(still), undefined, { content, written });
      assert.match(last.motion, /red dress/, content);
      assert.match(last.prompt, /red dress/, content);
      assert.doesNotMatch(last.prompt, /\bnude\b/i, content);
    }
  });

  it('an adult one follows its still', async () => {
    await clip(scene(still), undefined, { content: 'sultry', written });
    assert.doesNotMatch(last.prompt, /red dress/);
    assert.match(last.prompt, /Stays completely nude as in the first frame\./);
  });

  it('an adult one whose still says "not completely nude" keeps its clothes', async () => {
    const clothed = 'A woman by a window in a red dress, not completely nude.';
    await clip(scene(clothed), undefined, { content: 'sultry', written });
    assert.match(last.prompt, /red dress/);
    assert.doesNotMatch(last.prompt, /Stays completely nude/);
  });

  it('an adult clip after an accessory-only still passes keepOnly on both routes', async () => {
    // 1) buildIntimateClipPrompt route
    const accDuo = beat({
      blurb: 'Oral sex on the bed, wearing only heels, whispering, ‘Stay close.’',
      prompt: `${RAPID_DUO_RECIPE_MARK} ... She keeps only heels; he is nude.`,
    });
    await clip(accDuo, undefined, { content: 'explicit', written, expectWriter: false });
    assert.match(last.prompt, /She keeps only heels; he is nude, as in the first frame\./);
    assert.doesNotMatch(last.prompt, /Stay close/);

    // 2) written-clip (/api/video-prompt) fallback route
    const accFallback = beat({
      blurb: 'She leans against the pillar smiling softly.',
      prompt: 'She leans against the pillar. She keeps only heels; he is nude.',
    });
    await clip(accFallback, undefined, {
      content: 'explicit',
      written: 'She leans against the pillar smiling softly.',
    });
    assert.match(last.prompt, /She keeps only heels; he is nude, as in the first frame\./);
  });

  it('an adult clip for two women uses her girlfriend instead of he is nude', async () => {
    const twoWomen = beat({
      blurb: 'Oral sex on the bed with her girlfriend, wearing only heels.',
      prompt: `${RAPID_DUO_RECIPE_MARK} ... She keeps only heels; her girlfriend is nude.`,
    });
    await clip(twoWomen, undefined, { content: 'explicit', written, expectWriter: false });
    assert.match(
      last.prompt,
      /She keeps only heels; her girlfriend is nude, as in the first frame\./
    );
    assert.doesNotMatch(last.prompt, /\bhe is nude\b/i);
  });
});
