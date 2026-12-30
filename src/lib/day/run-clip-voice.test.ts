/**
 * A server run's talking clip is recorded with the clip its voice was taken from: queued by the
 * run's own animate step (run-animate-server.ts), and landed as the run lands it.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';

import {
  COMFY,
  comfyFiles,
  graphs,
  leavesBy,
  letGo,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  type Who,
  withholdTake,
} from '../adult/copies-of-held-harness';
import { H3_GUIDE_NODE, H3_REF_FILES, H3_REF_NODE } from '../engine/h3-renderer';
import type { CharacterRecord } from '../character/os';
import type { RunBundle } from './run-bundle';
import type { RunTakeState, ServerTakeDeps } from './run-take-server';
import { createScene, type SceneToolCache } from './scenes';

setUpExits();

const EVERY_WAY = 7;
type Clip = {
  file: { filename: string; subfolder: string; type: string };
  promptId: string;
  url: string;
};

/** The nodes of H3's graphs. */
const H3_NODES = [
  ...'BasicGuider BasicScheduler CLIPLoader CLIPTextEncode ComfyMathExpression CreateVideo'.split(' '),
  ...'GetImageSize GetVideoComponents KSamplerSelect LoadAudio LoadImage LoadVideo'.split(' '),
  ...'LoraLoaderModelOnly MiniMaxH3ImageToVideo RandomNoise SamplerCustomAdvanced'.split(' '),
  ...'SaveVideo UNETLoader VAEDecode VAEDecodeAudio VAELoader'.split(' '),
  H3_REF_NODE,
  H3_GUIDE_NODE,
];

/** The stand-in ComfyUI has H3's reference model, which speaks in a voice clip. */
beforeEach(() => {
  const standIn = globalThis.fetch;
  const has = (name: string, field: string, value: string) =>
    Response.json({ [name]: { input: { required: { [field]: [[value]] } } } });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString());
    if (pathname.endsWith('/object_info')) {
      const known = Object.fromEntries(
        H3_NODES.map(name => [name, { input: { required: {} } } as object])
      );
      return Response.json({
        ...known,
        UNETLoader: { input: { required: { unet_name: [[H3_REF_FILES.transformer]] } } },
        LoraLoaderModelOnly: { input: { required: { lora_name: [[H3_REF_FILES.turboLora]] } } },
      });
    }
    if (pathname.endsWith('/UNETLoader')) {
      return has('UNETLoader', 'unet_name', H3_REF_FILES.transformer);
    }
    if (pathname.endsWith('/LoraLoaderModelOnly')) {
      return has('LoraLoaderModelOnly', 'lora_name', H3_REF_FILES.turboLora);
    }
    return standIn(input, init);
  }) as typeof fetch;
});
async function own(who: Who, filename: string, type: 'input' | 'output'): Promise<void> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner(
    { filename, subfolder: '', type },
    who.userId ?? '',
    type === 'input' ? 'upload' : 'output',
    type === 'output' ? { promptId: `job-of-${filename}` } : undefined
  );
}

/** A voice clip cut from the take, kept as Cast → Voice keeps one. */
async function voiceOfTake(who: Who): Promise<string> {
  const bytes = picture('a voice clip');
  const name = `castcut-voice-anchor-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.mp4`;
  comfyFiles.set(name, bytes);
  await own(who, name, 'input');
  const { linkToolOutput } = await import('../adult/tool-output-server');
  linkToolOutput(who.userId, { url: view(TAKE), bytes: comfyFiles.get(TAKE)!, readFrom: null }, [
    { filename: name, subfolder: '', type: 'input' },
  ]);
  return name;
}

/** The run's animate step on a Shot with a line, spoken in that voice clip. */
async function talkingClip(who: Who, voice: string): Promise<Clip> {
  comfyFiles.set('still.png', picture('still.png'));
  await own(who, 'still.png', 'output');
  const scene = {
    ...createScene({
      castId: 'juno',
      name: 'Garden path',
      id: 'scene-1',
      slot: { id: 'evening', label: 'Evening', location: 'garden path', line: 'You came back.' },
      now: 10,
    }),
    takes: [{ id: 'take-1', promptId: 'job-of-still.png', imageUrl: view('still.png'), at: 20 }],
    keptTakeId: 'take-1',
  };
  const juno = {
    id: 'juno',
    name: 'Juno',
    traits: { sex: 'woman' },
    voice: { sample: 'juno-sample.wav', clip: voice, clipWords: 'Hi.' },
  } as unknown as CharacterRecord;
  const { DEFAULT_SHARED_SETTINGS } = await import('../settings/cache');
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('../queue/params-settings');
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  const { runServerAnimate } = await import('./run-animate-server');
  const sent = new Set(graphs.keys());
  const result = await runAsComfyOwner(who.userId ?? '', () =>
    runServerAnimate(
      {
        castId: 'juno',
        cast: [juno],
        video: { model: 'minimax-h3', dayClips: 'h3' },
        queue: {
          shared: { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: 'juno', model: 'minimax-h3' },
          comfyUi: loadComfyUiSettings(),
          workflowFiles: [],
          queueParams: loadQueueParamsSettings(),
          samplerMemory: {},
        },
      } as unknown as RunBundle,
      { sceneTool: { scenes: [scene] } as SceneToolCache, patches: [] } as RunTakeState,
      scene.id,
      {
        comfyUrl: COMFY,
        userId: who.userId,
        inventory: null,
        catalog: [],
        dressPlateStore: { all: () => [], find: () => null, save: () => undefined },
      } as unknown as ServerTakeDeps,
      () => 'A woman on a garden path.',
      undefined,
      {}
    )
  );
  const promptId = result.promptId?.trim() ?? '';
  assert.ok(promptId && !sent.has(promptId), `queued: ${result.error}`);
  const graph = JSON.stringify(graphs.get(promptId));
  assert.ok(graph.includes(voice), 'its job loads the voice clip');
  const filename = `made_${promptId}.png`;
  return {
    file: { filename, subfolder: '', type: 'output' },
    promptId,
    url: view(filename),
  };
}

/** As the run hands it over; its own picture check reads it clean. */
async function lands(who: Who, clip: Clip): Promise<void> {
  const { serverClipLanded } = await import('./run-clip-adult-server');
  const { setNudityClassifierForTests } = await import('../adult/nudity-classifier-server');
  setNudityClassifierForTests({
    scorer: async () => async () => 0.01,
    openSource: async () => ({
      kind: 'clip',
      durationSec: 1,
      samples: [{ at: 0, rgb: async () => ({ data: new Uint8Array(3), width: 1, height: 1 }) }],
    }),
  });
  const verdict = await serverClipLanded(
    who.userId,
    { still: { promptId: 'job-of-still.png', url: view('still.png') }, clip },
    { load: async () => new Uint8Array(comfyFiles.get(clip.file.filename)!) }
  );
  setNudityClassifierForTests(null);
  assert.equal(verdict.read?.flag, 'clean');
  await pictureCheckAnswers();
}

/** Asked twice: the first time the page asks about a file, its check is only started. */
async function waysOf(who: Who, clip: Clip): Promise<number> {
  await leavesBy(who, clip.url);
  return (await leavesBy(who, clip.url)).length;
}

for (const mode of MODES) {
  describe(`a run’s talking clip and the clip its voice came from (${mode})`, () => {
    for (const state of ['pending', 'withheld'] as const) {
      for (const when of ['before it is queued', 'while it renders', 'after it landed'] as const) {
        it(`${state} ${when}, then passed`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const voice = await voiceOfTake(who);
          const hold = () => withholdTake(who, true, [TAKE], state);
          if (when === 'before it is queued') hold();
          const clip = await talkingClip(who, voice);
          if (when === 'while it renders') hold();
          await lands(who, clip);
          if (when === 'after it landed') {
            assert.equal(await waysOf(who, clip), EVERY_WAY, 'before that');
            hold();
          }
          assert.equal(await waysOf(who, clip), 0);
          letGo(who);
          assert.equal(await waysOf(who, clip), EVERY_WAY);
        });
      }
    }
  });
}
