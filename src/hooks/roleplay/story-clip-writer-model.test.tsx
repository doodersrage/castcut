/**
 * #588: the writer of a Story clip's prompt was told the Video tool's model (WAN by default) while
 * the clip rendered on Story's own choice. The hook is run here with a stand-in queue: what
 * /api/video-prompt is asked with must name the engine the clip is queued on. Every way in — auto
 * clips, Animate, Continue and the clip redo, on the desk and the phone — is `queueBeatMotion`.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it, mock } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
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

/** Queue `scene`'s clip; the model the writer was told, and the one the clip was queued on. */
async function clip(scene: RoleplayStoryBeat, options?: { retry?: boolean }) {
  const asked: Array<{ model?: string; fromStill?: boolean }> = [];
  const queued: Array<{ queueModel?: string; clipMode?: string }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), '/api/video-prompt');
    asked.push(JSON.parse(String(init?.body)));
    return Response.json({ prompt: 'She tips the can and turns her head.' });
  }) as typeof fetch;
  let run: ReturnType<typeof useRoleplayBeatQueuePart2>['queueBeatMotion'] | undefined;
  const props = {
    storyRef: { current: [scene] },
    toolSettings: { story: [scene], content: 'pg13' },
    updateToolSettings: () => undefined,
    shared: settings.DEFAULT_SHARED_SETTINGS,
    actions: {
      sendComfyUi: async (_p: string, _n: unknown, _s: unknown, sent: (typeof queued)[number]) => {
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
  assert.equal(asked.length, 1);
  assert.equal(queued.length, 1);
  return { told: asked[0]!.model, rendered: queued[0]!.queueModel, mode: queued[0]!.clipMode };
}

describe('the Story clip writer is told the engine the clip renders on (#588)', () => {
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

  it('WAN picked, and a scene with no still: told the WAN engine that renders it', async () => {
    video = { storyClips: 'wan' };
    const wan = await clip(beat());
    assert.deepEqual([wan.told, wan.rendered], ['wan-video-rapid-aio', 'wan-video-rapid-aio']);
    video = { storyClips: 'h3' };
    const none = await clip(beat({ imageUrl: undefined, stillStatus: undefined }));
    assert.deepEqual(none, {
      told: 'wan-video-rapid-aio',
      rendered: 'wan-video-rapid-aio',
      mode: 't2v',
    });
  });
});
