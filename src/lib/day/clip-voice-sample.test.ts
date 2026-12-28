/**
 * An ordinary talking clip spoken in a plain voice sample is recorded with that sample
 * (comfyui/graph-job-sources-server.ts): queued from the page, and by a server run's own animate
 * step. One spoken in your own recording is not.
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
import { forgetVoiceEngineHealth } from '../audio/voice-engine-server';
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
let engineUp = false;
beforeEach(() => {
  engineUp = false;
  forgetVoiceEngineHealth();
  const standIn = globalThis.fetch;
  const has = (name: string, field: string, value: string) =>
    Response.json({ [name]: { input: { required: { [field]: [[value]] } } } });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString());
    if (engineUp && pathname === '/health') return Response.json({ ok: true });
    if (engineUp && pathname === '/speak') {
      return new Response(Buffer.from('made up: a line'), { headers: { 'x-voice-seconds': '2' } });
    }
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

/** A plain voice sample, kept as Cast → Voice keeps one (cast-voice/route.ts). */
async function voiceSample(who: Who, tied: 'cut' | 'deeper' | 'own recording'): Promise<string> {
  const bytes = Buffer.from(`made up: a sample, ${tied}`);
  const name = `castcut-voice-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.wav`;
  comfyFiles.set(name, bytes);
  await own(who, name, 'input');
  if (tied === 'own recording') return name;
  const { linkToolOutput } = await import('../adult/tool-output-server');
  const from =
    tied === 'cut' ? view(TAKE) : view(await voiceSample(who, 'cut'), 'input');
  const source = comfyFiles.get(new URL(from, COMFY).searchParams.get('filename')!)!;
  linkToolOutput(who.userId, { url: from, bytes: source, readFrom: null }, [
    { filename: name, subfolder: '', type: 'input' },
  ]);
  return name;
}

/** The run's animate step on a Shot with a line, spoken in that voice clip. */
async function runClip(who: Who, voice: string): Promise<Clip> {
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
    voice: { sample: voice },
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
  assert.ok(graph.includes(engineUp ? 'castcut-line-' : voice), `its job loads the voice: ${graph}`);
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


/** The page's own queue (comfyui/client.ts), and its result read. */
async function pageClip(
  who: Who,
  params: Record<string, string>,
  whenSent?: () => void
): Promise<Clip> {
  comfyFiles.set('still.png', picture('still.png'));
  await own(who, 'still.png', 'input');
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  const { queuePromptToComfyUi } = await import('../comfyui/client');
  const { buildWorkflowScaffoldForModel } = await import('../workflow/scaffold');
  const { getComfyUiPromptStatus } = await import('../comfyui/status');
  const queued = await runAsComfyOwner(who.userId ?? '', () =>
    queuePromptToComfyUi(
      {
        prompt: 'She says clearly, "You came back." Her lips move with every word.',
        model: 'minimax-h3',
        params: { seed: '7', videoFrames: 80, videoFps: 16, inputImageFilename: 'still.png', videoSpeech: 'on', ...params },
      } as never,
      { apiUrl: COMFY, workflowJson: buildWorkflowScaffoldForModel('minimax-h3').json, directWorkflowPatching: true, videoRenderer: 'minimax-h3' } as never,
      { preflight: false }
    )
  );
  assert.ok(queued.ok && queued.promptId, queued.error);
  const graph = JSON.stringify(graphs.get(queued.promptId));
  for (const sound of Object.values(params)) assert.ok(graph.includes(sound), graph);
  whenSent?.();
  await runAsComfyOwner(who.userId ?? '', () =>
    getComfyUiPromptStatus(queued.promptId!, { apiUrl: COMFY })
  );
  const filename = `made_${queued.promptId}.png`;
  return { file: { filename, subfolder: '', type: 'output' }, promptId: queued.promptId, url: view(filename) };
}

/** The line read in that voice first, as the page and a run have it read when the engine is up. */
async function readIn(who: Who, voice: string): Promise<string> {
  engineUp = true;
  const { readLineWithVoiceEngine } = await import('../audio/voice-engine-server');
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  const { url } = await runAsComfyOwner(who.userId ?? '', () =>
    readLineWithVoiceEngine({ line: 'You came back.', voiceSample: voice, baseUrl: COMFY })
  );
  return new URL(url, COMFY).searchParams.get('filename')!;
}

const MADE: Record<string, (who: Who, sample: string, whenSent?: () => void) => Promise<Clip>> = {
  'from the page': (who, sample, whenSent) =>
    pageClip(who, { videoVoiceSample: sample }, whenSent),
  'by a run, as it lands': async (who, sample, whenSent) => {
    const clip = await runClip(who, sample);
    whenSent?.();
    await lands(who, clip);
    return clip;
  },
  'by a run, its raw output': async (who, sample, whenSent) => {
    const clip = await runClip(who, sample);
    whenSent?.();
    const { getComfyUiPromptStatus } = await import('../comfyui/status');
    await getComfyUiPromptStatus(clip.promptId, { apiUrl: COMFY });
    return clip;
  },
  'from the page, in a read line': async (who, sample, whenSent) =>
    pageClip(who, { videoVoiceRead: await readIn(who, sample) }, whenSent),
  'by a run, in a read line': async (who, sample, whenSent) => {
    engineUp = true;
    const clip = await runClip(who, sample);
    whenSent?.();
    await lands(who, clip);
    return clip;
  },
};

/** A run's clip ComfyUI lost: queued again from its graph (server/run-watcher-server.ts). */
async function queuedAgain(who: Who, sample: string): Promise<Clip> {
  const lost = await runClip(who, sample);
  const { requeueLostJob } = await import('../server/run-watcher-server');
  const { markJobSeen } = await import('../sqlite/run-watch-jobs');
  markJobSeen(lost.promptId, { comfyUrl: COMFY });
  const next = await requeueLostJob(lost.promptId, {
    runId: 'a-run',
    sceneId: 'a-scene',
    scope: who.userId ? `user:${who.userId}` : 'global',
  });
  assert.ok(next && next !== lost.promptId, 'queued again');
  const { getComfyUiPromptStatus } = await import('../comfyui/status');
  await getComfyUiPromptStatus(next, { apiUrl: COMFY });
  const filename = `made_${next}.png`;
  return { file: { filename, subfolder: '', type: 'output' }, promptId: next, url: view(filename) };
}
for (const mode of MODES) {
  it(`a run’s clip queued again is recorded with its sample too (${mode})`, async () => {
    const who = userOf(mode);
    await pictureCheckAnswers();
    const clip = await queuedAgain(who, await voiceSample(who, 'cut'));
    assert.equal(await waysOf(who, clip), EVERY_WAY, 'before that');
    withholdTake(who, true, [TAKE], 'withheld');
    assert.equal(await waysOf(who, clip), 0);
    letGo(who);
    assert.equal(await waysOf(who, clip), EVERY_WAY);
  });
}

for (const mode of MODES) {
  for (const [name, make] of Object.entries(MADE)) {
    describe(`a talking clip in a plain voice sample, ${name} (${mode})`, () => {
      for (const kind of ['cut', 'deeper'] as const) {
        for (const state of ['pending', 'withheld'] as const) {
          for (const when of ['before', 'while', 'after'] as const) {
            it(`${kind}, its clip ${state} ${when} it renders, then passed`, async () => {
              const who = userOf(mode);
              await pictureCheckAnswers();
              const sample = await voiceSample(who, kind);
              const hold = () => withholdTake(who, true, [TAKE], state);
              if (when === 'before') hold();
              const clip = await make(who, sample, when === 'while' ? hold : undefined);
              if (when === 'after') {
                assert.equal(await waysOf(who, clip), EVERY_WAY, 'before that');
                hold();
              }
              assert.equal(await waysOf(who, clip), 0);
              letGo(who);
              assert.equal(await waysOf(who, clip), EVERY_WAY);
            });
          }
        }
      }

      it('guard: your own recording', async () => {
        const who = userOf(mode);
        const checked: Buffer[] = [];
        await pictureCheckAnswers(bytes => {
          checked.push(Buffer.from(bytes));
          return false;
        });
        const sample = await voiceSample(who, 'own recording');
        const clip = await make(who, sample);
        withholdTake(who, true, [TAKE], 'withheld');
        assert.equal(await waysOf(who, clip), EVERY_WAY);
        const { adultJobSources } = await import('../sqlite/adult-held');
        assert.equal(JSON.stringify(adultJobSources(clip.promptId)).includes('.wav'), false);
        assert.equal(
          checked.some(bytes => bytes.equals(comfyFiles.get(sample)!)),
          false
        );
      });
    });
  }
}
