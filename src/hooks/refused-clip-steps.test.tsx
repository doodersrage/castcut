/**
 * A clip the server won't send to Fal, because of its check: the Video and Story steps stop and say
 * why. They don't continue from its last frame, and nothing is queued. A clip that only couldn't be
 * uploaded still continues from its last frame. Stand-ins: the server's answer, the frame, the queue.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SHARED_SETTINGS } from '../lib/settings/cache';

const CLIP = '/api/comfyui/view?filename=a-clip.mp4&subfolder=&type=output';
const WHY = 'Words the server chose for this refusal.';
let status = 409;
let framesRead = 0;
let queued = 0;
let said: string[] = [];
const actions = { sendComfyUi: async () => ((queued += 1), 'job-1') };
const setError = (error: string | null) => void (error && said.push(error));

/** The hook's answer to this input, as its first render gives it. */
function hookOf<I extends unknown[], T>(useStep: (...input: I) => T, ...input: I): T {
  let answer: T | undefined;
  function Probe() {
    answer = useStep(...input);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return answer!;
}
const settle = () => new Promise(done => setTimeout(done, 60));

const realFetch = globalThis.fetch;
before(async () => {
  mock.module('../lib/video/last-frame', {
    namedExports: {
      extractVideoLastFrame: async () => {
        framesRead += 1;
        return new Blob(['a frame'], { type: 'image/jpeg' });
      },
    },
  });
  // Story renders on ComfyUI only; its step for another engine is asked here all the same.
  const tools = { ...(await import('../lib/engine/play-tools')) } as Record<string, unknown>;
  delete tools.default;
  mock.module('../lib/engine/play-tools', {
    namedExports: { ...tools, engineIdForTool: () => 'fal' },
  });
  globalThis.fetch = (async (input: string | URL | Request) =>
    String(input) === '/api/fal/media'
      ? Response.json({ error: WHY }, { status })
      : Response.json({ prompt: 'She turns her head.' })) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

const STEPS: Record<string, () => Promise<unknown>> = {
  async Video() {
    const { useVideoPromptQueue } = await import('./useVideoPromptQueue');
    const { queueVideo } = hookOf(useVideoPromptQueue, {
        subject: 'a pier',
        motion: '',
        camera: '',
        style: '',
        durationSec: 4,
        frames: undefined,
        fps: undefined,
        initImageUrl: '',
        parentVideoUrl: CLIP,
        parentGalleryEntryId: undefined,
        file: null,
        previewUrl: null,
        hasInitImage: false,
        clipMode: 'extend',
        shared: { ...DEFAULT_SHARED_SETTINGS, inferenceEngine: 'fal' },
        actions: actions as never,
        setError,
        setOutput: () => undefined,
      });
    queueVideo('She turns her head.');
    await settle();
    return null;
  },
  async Story() {
    const { useRoleplayBeatQueuePart2 } = await import('./roleplay/useRoleplayBeatQueuePart2');
    const beat = {
      id: 'b1',
      at: 1,
      title: 'A pier',
      blurb: 'she waits',
      prompt: 'A woman in a green coat waits on a pier.',
      stillStatus: 'completed',
    };
    const storyRef = { current: [beat] as Record<string, unknown>[] };
    const { queueBeatMotion } = hookOf(useRoleplayBeatQueuePart2,
        {
          storyRef,
          toolSettings: { story: [beat], content: 'pg13' },
          updateToolSettings: (patch: { story: Record<string, unknown>[] }) =>
            void (storyRef.current = patch.story),
          shared: DEFAULT_SHARED_SETTINGS,
          actions,
          playAs: 'cast',
          referenceImageUrl: '',
          beatOutput: 'still',
          autoQueue: false,
          setError,
        } as never,
        {
          roleplayCharacterQueueFields: () => ({}),
          castRef: { current: {} },
          isElsewhere: () => false,
          // Its story is open: the result goes on its scene.
          landResult: (_began: unknown, patch: Record<string, unknown>) => {
            storyRef.current = [{ ...storyRef.current[0], ...patch }];
            return true;
          },
        } as never
      );
    await queueBeatMotion(beat as never, { source: { imageUrl: CLIP, fromClip: true } });
    return storyRef.current[0]!.clipStatus ?? null;
  },
};

for (const [step, run] of Object.entries(STEPS)) {
  describe(`${step}: a clip to be continued on Fal`, () => {
    const start = (answer: number) => {
      status = answer;
      [framesRead, queued, said] = [0, 0, []];
    };
    it('control, it only could not be uploaded: continued from its last frame, and said', async () => {
      start(502);
      await run();
      assert.deepEqual([framesRead, queued], [1, 1]);
      assert.equal(said.join(' ').includes('Continuing from the last frame'), true, said.join(' | '));
    });
    it('refused: it stops and says why, and no frame of it is used', async () => {
      start(409);
      const state = await run();
      assert.deepEqual([framesRead, queued], [0, 0]);
      assert.deepEqual(said, [WHY]);
      assert.notEqual(state, 'writing', 'the scene is not left waiting');
    });
  });
}
