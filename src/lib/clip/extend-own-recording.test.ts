import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import { promisify } from 'node:util';
import {
  injectPromptsWithFallbacks,
  resolvePlaceholderTokens,
  resolveQueueParams,
} from '../comfyui/config';
import {
  H3_GUIDE_NODE,
  H3_REF_FILES,
  H3_REF_NODE,
  H3_REQUIRED_NODE,
} from '../engine/h3-renderer';
import { buildWorkflowScaffoldForModel } from '../workflow/scaffold';
import type { ClipExtendInput } from './extend-server';

// extend-server.ts reaches a module marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Node = { class_type: string; inputs: Record<string, unknown> };
type Graph = Record<string, Node>;

/** The prompts main queued for these same requests before #443 (33c03253). */
const BEFORE = JSON.parse(
  readFileSync(new URL('./extend-own-recording.fixture.json', import.meta.url), 'utf8')
) as { parts: Record<string, string>; firstClips: Record<string, string> };

const FIRST = 'first-clip-job';
/** One grey pixel. */
const PICTURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==';

/**
 * Make longer's whole server path (extendClip) against a stand-in ComfyUI on loopback, so what is
 * asserted is the graph the job really queues (#443).
 */
// This test makes its clip with ffmpeg. Like the other clip tests, it skips without it, except where
// CI says ffmpeg must be there (CASTCUT_REQUIRE_FFMPEG=1). The release job has no ffmpeg.
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}

describe(
  'Make longer in a voice from the player’s own recording (#443)',
  { skip: hasFfmpeg ? false : 'ffmpeg is not on the PATH' },
  () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-own-recording-'));
  const env = {
    PROMPT_DATA_DIR: root,
    CASTCUT_EXTEND_KEYFRAMES: 'off',
    LLM_API_BASE_URL: 'http://127.0.0.1:1/v1',
    CASTCUT_TEST_SEED: '443',
    COMFYUI_API_URL: '',
    // An empty shipped copy: the picture check can't run and holds (no model download, #175).
    CASTCUT_NUDITY_BUNDLED_MODEL_DIR: mkdtempSync(path.join(tmpdir(), 'castcut-no-model-')),
  };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  let server: Server;
  let base = '';
  let clip = Buffer.alloc(0);
  let faces = 0;
  let queued: Graph[] = [];

  /** The first talking clip as the queue builds it, spoken in the sample. */
  const firstGraph = (params: Record<string, unknown> = { videoVoiceSample: 'sample.wav' }, line = 'Come here.'): Graph =>
    injectPromptsWithFallbacks(
      JSON.parse(buildWorkflowScaffoldForModel('minimax-h3').json) as Record<string, unknown>,
      {
        positive:
          'One continuous shot. She looks into the camera and says clearly, "' +
          line +
          '" The place is the one in the first frame (city park).',
        negative: '',
        params: resolveQueueParams(undefined, {
          seed: '7',
          width: '768',
          height: '1024',
          videoFrames: 80,
          videoFps: 16,
          inputImageFilename: 'still.png',
          videoSpeech: 'on',
          ...params,
        }),
      },
      resolvePlaceholderTokens(),
      { model: 'minimax-h3', videoRenderer: 'minimax-h3' }
    ).workflow as Graph;

  const nodeInfo = (name: string): Record<string, unknown> => {
    const choices = (field: string, value: string) => ({
      [name]: { input: { required: { [field]: [[value]] } } },
    });
    if (name === 'UNETLoader') return choices('unet_name', H3_REF_FILES.transformer);
    if (name === 'LoraLoaderModelOnly') return choices('lora_name', H3_REF_FILES.turboLora);
    // The guide node too: main's voice-anchored and two-person parts need it (#426 review).
    if (name === H3_REF_NODE || name === H3_GUIDE_NODE || /^(FaceAnalysisModels|FaceBoundingBox|PreviewAny)$/.test(name)) {
      return { [name]: { input: { required: {} } } };
    }
    return {};
  };

  before(async () => {
    Object.assign(process.env, env);
    const file = path.join(root, 'clip.mp4');
    await promisify(execFile)('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=192x256:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=220',
      '-frames:v', '124', '-t', '5.1667', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
    ]); // prettier-ignore
    clip = readFileSync(file);
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://x');
        const body = Buffer.concat(chunks);
        const json = (value: unknown, status = 200) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        if (url.pathname.startsWith('/object_info/')) {
          return json(nodeInfo(url.pathname.slice('/object_info/'.length)));
        }
        if (url.pathname === '/prompt') {
          queued.push((JSON.parse(body.toString()) as { prompt: Graph }).prompt);
          return json({ prompt_id: `job-${queued.length - 1}` });
        }
        if (url.pathname === `/history/${FIRST}`) {
          return json({ [FIRST]: { prompt: [0, FIRST, firstGraph()], outputs: {} } });
        }
        const job = url.pathname.match(/^\/history\/job-(\d+)$/)?.[1];
        if (job) {
          const located = 'fx' in queued[Number(job)]!;
          const list = (one: number, two: number) => ({ text: [JSON.stringify([one, two].slice(0, faces))] });
          return json({
            [`job-${job}`]: {
              status: { status_str: 'success', completed: true },
              outputs: located
                ? { fx: list(20, 110), fy: list(40, 40), fw: list(50, 50), fh: list(60, 60) }
                : { '20': { images: [{ filename: 'part.mp4', subfolder: '', type: 'output' }] } },
            },
          });
        }
        if (url.pathname === '/upload/image') {
          const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'x.png';
          return json({ name, subfolder: '', type: 'input' });
        }
        if (url.pathname === '/view' && req.method === 'GET' && /\.mp4$/.test(url.searchParams.get('filename') ?? '')) {
          res.writeHead(200, { 'content-type': 'video/mp4' });
          return res.end(clip);
        }
        return json({}, 404);
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.COMFYUI_API_URL = base;
  });

  after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  /** One added part, and the H3 graph queued for it. */
  async function part(input: Partial<ClipExtendInput>, people = 0): Promise<{ graph: Graph; prompt: string }> {
    const { extendClip } = await import('./extend-server');
    faces = people;
    queued = [];
    await extendClip({
      clipUrl: `data:video/mp4;base64,${clip.toString('base64')}`,
      clipPromptId: FIRST,
      scene: 'She waits for someone in a city park.',
      setting: 'city park, outdoors',
      heat: 'clean',
      targetSec: 10,
      beats: ['She tilts her head a little, staying exactly where she is.'],
      lines: ['Sit down.'],
      lead: 'woman',
      comfyUrl: base,
      ...input,
    });
    const parts = queued.filter(graph =>
      Object.values(graph).some(node => [H3_REF_NODE, H3_REQUIRED_NODE].includes(node.class_type))
    );
    assert.equal(parts.length, 1, 'one part rendered once');
    const graph = parts[0]!;
    const node = Object.values(graph).find(entry => [H3_REF_NODE, H3_REQUIRED_NODE].includes(entry.class_type))!;
    return { graph, prompt: String(node.inputs.prompt) };
  }

  const isTimed = (prompt: string) => {
    assert.match(prompt, /^subject_definitions:\n/);
    assert.match(prompt, /At 00:00\.500, the woman \(S1\) says in the voice referenced from <Audio 1>, <d>\[English\] Sit down\.<\/d>/);
    assert.match(prompt, /The line ends by 00:01\.900\. From 00:01\.900 to the end of the video, the woman's lips stay closed/);
    assert.doesNotMatch(prompt, /in exactly that voice/);
  };

  it('a sample with no voice clip: the first clip’s form, her pictures and look in it', async () => {
    const { graph, prompt } = await part({
      voiceSample: 'sample.wav',
      references: [
        { url: PICTURE, shows: 'her face' },
        { url: PICTURE, shows: 'her face, hair and build, not her clothes' },
      ],
      look: 'Her clothes are exactly as in <Picture 1>.',
    });
    isTimed(prompt);
    const sections = [...prompt.matchAll(/(?:^|\n\n)([a-z_]+):/g)].map(match => match[1]);
    assert.deepEqual(sections, [
      'subject_definitions',
      'summary',
      'retention_analysis',
      'detailed_description',
      'overall_soundscape',
      'non_diegetic_music',
    ]);
    assert.ok(
      prompt.startsWith(
        'subject_definitions:\n<Picture 1>: face reference.\n<Picture 2>: look reference.\n<Audio 1> is the voice-timbre reference for the woman (S1).\n\n'
      )
    );
    // <Picture 1> in her look is the start frame, pinned here, so it is called the first frame.
    assert.match(prompt, /\[Shot 1\] Her clothes are exactly as in the first frame\. 5s clip, /);
    assert.equal(graph.h3voice!.class_type, 'LoadAudio');
    assert.equal(graph.h3voice!.inputs.audio, 'sample.wav');
  });

  it('two people whose faces aren’t both found go one-person, and get the form too', async () => {
    const { prompt } = await part({ voiceSample: 'sample.wav', speakers: ['partner'] }, 1);
    isTimed(prompt);
  });

  it('a voice clip, two people, a sound and no voice at all: the prompts queued before', async () => {
    const asked: Record<string, [Partial<ClipExtendInput>, number?]> = {
      voiceClip: [{ voiceClip: 'voice.mp4', voiceClipWords: 'Hi, I am the clip.' }],
      voiceClipAndSample: [{ voiceClip: 'voice.mp4', voiceSample: 'sample.wav' }],
      soundOnly: [{ voiceSample: 'sample.wav', lines: ['Mmm...'] }],
      wordless: [{ voiceSample: 'sample.wav', lines: ['', 'Never reached.'] }],
      twoPeople: [
        {
          voiceClip: 'voice.mp4',
          partnerVoiceClip: 'partner.mp4',
          partnerVoiceClipWords: 'Hi, I am the partner.',
          speakers: ['partner'],
        },
        2,
      ],
      twoPeopleSample: [{ voiceSample: 'sample.wav', partnerVoiceClip: 'partner.mp4', speakers: ['partner'] }, 2],
    };
    const got: Record<string, string> = {};
    for (const [name, [input, people]] of Object.entries(asked)) got[name] = (await part(input, people)).prompt;
    assert.deepEqual(got, BEFORE.parts);
  });

  it('first clips: the prompts queued before', () => {
    const asked: Record<string, [Record<string, unknown>, string?]> = {
      sample: [{ videoVoiceSample: 'sample.wav' }],
      voiceClip: [{ videoVoiceSample: 'sample.wav', videoVoiceClip: 'voice.mp4', videoVoiceClipWords: 'Hi.' }],
      man: [{ videoVoiceSample: 'sample.wav', videoVoiceWho: 'He' }],
      delivery: [{ videoVoiceSample: 'sample.wav', videoLineDelivery: 'whispering' }],
      soundOnly: [{ videoVoiceSample: 'sample.wav' }, 'Mmm...'],
      reading: [{ videoVoiceSample: 'sample.wav', videoVoiceRead: 'read.wav' }],
    };
    const got = Object.fromEntries(
      Object.entries(asked).map(([name, [params, line]]) => [
        name,
        String(Object.values(firstGraph(params, line)).find(node => node.class_type === H3_REF_NODE)!.inputs.prompt),
      ])
    );
    assert.deepEqual(got, BEFORE.firstClips);
  });
});
