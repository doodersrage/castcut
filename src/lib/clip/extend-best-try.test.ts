import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import {
  injectPromptsWithFallbacks,
  resolvePlaceholderTokens,
  resolveQueueParams,
} from '../comfyui/config';
import { H3_REF_FILES, H3_REF_NODE, H3_REQUIRED_NODE } from '../engine/h3-renderer';
import { buildWorkflowScaffoldForModel } from '../workflow/scaffold';
import { extendClipGalleryChecks, extendLinesHeardWrongNote } from './extend-references';
import type { ClipExtendInput } from './extend-server';

// extend-server.ts reaches a module marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Node = { class_type: string; inputs: Record<string, unknown> };
type Graph = Record<string, Node>;

const FIRST = 'first-clip-job';
const TRANSCRIBE_NODE = 'CastcutTranscribe';
/** One grey pixel. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==',
  'base64'
);
/** A try's picture: a white bar on the left, in the middle or on the right; 'cut' jumps mid-clip. */
const LOOKS = ['left', 'middle', 'right'] as const;
type Look = (typeof LOOKS)[number] | 'cut';
/** One render of a part: what it looks like and what Whisper hears in it; null gives no file. */
type Try = { look: Look; heard?: string } | null;

/**
 * Make longer's whole server path (extendClip) against a stand-in ComfyUI on loopback: which try
 * of a part is kept, whose last frames the next part starts from, and what the player is told.
 */
describe('Make longer keeps a part’s best try (#443)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-best-try-'));
  const env = {
    PROMPT_DATA_DIR: root,
    CASTCUT_EXTEND_KEYFRAMES: 'off',
    LLM_API_BASE_URL: 'http://127.0.0.1:1/v1',
    CASTCUT_TEST_SEED: '443',
    COMFYUI_API_URL: '',
  };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const clips = {} as Record<Look | 'first', Buffer>;
  let server: Server;
  let base = '';
  let queued: Graph[] = [];
  let tries: Try[] = [];
  let heard: string[] = [];
  let viewed: string[] = [];
  /** Longer clips sent back to ComfyUI, by name (one already there isn't sent again). */
  const uploads = new Map<string, Buffer>();

  const isPart = (graph: Graph) =>
    Object.values(graph).some(node => [H3_REF_NODE, H3_REQUIRED_NODE].includes(node.class_type));

  const firstGraph = (): Graph =>
    injectPromptsWithFallbacks(
      JSON.parse(buildWorkflowScaffoldForModel('minimax-h3').json) as Record<string, unknown>,
      {
        positive:
          'One continuous shot. She looks into the camera and says clearly, "Come here." The place is the one in the first frame (city park).',
        negative: '',
        params: resolveQueueParams(undefined, {
          seed: '7',
          width: '768',
          height: '1024',
          videoFrames: 80,
          videoFps: 16,
          inputImageFilename: 'still.png',
          videoSpeech: 'on',
          videoVoiceSample: 'sample.wav',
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
    return [H3_REF_NODE, TRANSCRIBE_NODE].includes(name)
      ? { [name]: { input: { required: {} } } }
      : {};
  };

  /** What job `index` left behind: a transcript, or a try's clip and its 30 last frames. */
  const outputs = (index: number): Record<string, unknown> => {
    const graph = queued[index]!;
    if (graph.hear3) {
      const at = queued.slice(0, index).filter(entry => entry.hear3).length;
      return { hear3: { castcut_text: [heard[at] ?? ''] } };
    }
    const at = queued.slice(0, index).filter(isPart).length;
    const render = tries[at];
    if (!render) return {};
    return {
      '20': { images: [{ filename: `${render.look}.mp4`, subfolder: '', type: 'output' }] },
      castcut_tail_preview: {
        images: Array.from({ length: 30 }, (_, i) => ({
          filename: `tail-of-render-${at + 1}-${i}.png`,
          subfolder: '',
          type: 'temp',
        })),
      },
    };
  };

  before(async () => {
    Object.assign(process.env, env);
    const make = (name: Look | 'first', video: string[]) => {
      const file = path.join(root, `${name}.mp4`);
      execFileSync('ffmpeg', [
        '-v', 'error', ...video, '-f', 'lavfi', '-i', 'sine=frequency=220,volume=12dB',
        '-frames:v', '124', '-t', '5.1667', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
      ]); // prettier-ignore
      clips[name] = readFileSync(file);
    };
    const bar = (x: number) => `color=black:s=192x256:r=24,drawbox=x=${x}:y=0:w=64:h=256:c=white:t=fill`;
    make('first', ['-f', 'lavfi', '-i', 'testsrc=size=192x256:rate=24']);
    LOOKS.forEach((look, i) => make(look, ['-f', 'lavfi', '-i', bar(i * 64)]));
    make('cut', [
      '-f', 'lavfi', '-i',
      `color=black:s=192x256:r=24,drawbox=c=white:t=fill:enable='gte(n,60)'`,
    ]); // prettier-ignore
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
          const status = { status_str: 'success', completed: true };
          return json({ [`job-${job}`]: { status, outputs: outputs(Number(job)) } });
        }
        if (url.pathname === '/upload/image') {
          const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'x.png';
          if (name.startsWith('castcut-extended')) {
            const from = body.indexOf('\r\n\r\n', body.indexOf('filename="')) + 4;
            uploads.set(name, body.subarray(from, body.indexOf('\r\n--', from)));
          }
          return json({ name, subfolder: '', type: 'input' });
        }
        const file = url.searchParams.get('filename') ?? '';
        if (url.pathname === '/view' && req.method === 'GET') {
          viewed.push(file);
          const clip = clips[file.replace(/\.mp4$/, '') as Look];
          if (clip || file.endsWith('.png')) {
            res.writeHead(200, { 'content-type': clip ? 'video/mp4' : 'image/png' });
            return res.end(clip ?? PIXEL);
          }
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

  /** Two parts added: the first rendered as `first`, the second right at once. */
  async function longer(first: Try[], input: Partial<ClipExtendInput> = {}) {
    const { extendClip } = await import('./extend-server');
    queued = [];
    viewed = [];
    tries = [...first, { look: 'left', heard: 'Look at me.' }];
    heard = tries.flatMap(render => (render?.heard === undefined ? [] : [render.heard]));
    const job = await extendClip({
      clipUrl: `data:video/mp4;base64,${clips.first.toString('base64')}`,
      clipPromptId: FIRST,
      scene: 'She waits for someone in a city park.',
      setting: 'city park, outdoors',
      heat: 'clean',
      targetSec: 15,
      beats: ['She tilts her head a little.', 'She smiles.'],
      lines: ['Sit down.', 'Look at me.'],
      lead: 'woman',
      voiceSample: 'sample.wav',
      comfyUrl: base,
      ...input,
    });
    assert.equal(queued.filter(isPart).length, tries.length, 'every try was rendered');
    const file = path.join(root, 'kept.mp4');
    const name = new URL(job.url, base).searchParams.get('filename') ?? '';
    const kept = uploads.get(name);
    assert.ok(kept, `the longer clip (${name}) was sent to ComfyUI`);
    writeFileSync(file, kept);
    // The added part's middle, as three columns: the white one says whose picture it is.
    const columns = execFileSync('ffmpeg', [
      '-v', 'error', '-ss', '7.5', '-i', file, '-frames:v', '1', '-vf', 'scale=3:1:flags=area,format=gray', '-f', 'rawvideo', '-',
    ]); // prettier-ignore
    const sound = execFileSync('ffmpeg', [
      '-v', 'error', '-ss', '6.5', '-t', '2', '-i', file, '-ac', '1', '-f', 's16le', '-',
    ]); // prettier-ignore
    let loudest = 0;
    for (let i = 0; i + 1 < sound.length; i += 2) loudest = Math.max(loudest, Math.abs(sound.readInt16LE(i)));
    return {
      job,
      look: LOOKS[columns.indexOf(Math.max(...columns))],
      /** The renders whose last frames were fetched for a next part's start. */
      tails: [...new Set(viewed.flatMap(name => name.match(/^tail-of-render-(\d+)-/)?.[1] ?? []))],
      loudest: loudest / 32768,
    };
  }

  it('the best of three is kept, with its own last frames and its own words', async () => {
    const { job, look, tails } = await longer([
      { look: 'left', heard: 'The river runs past the old mill.' },
      { look: 'middle', heard: 'Sit down. My name is Robin.' },
      { look: 'right', heard: 'Nothing like that was ever said here.' },
    ]);
    assert.equal(look, 'middle');
    assert.deepEqual(tails, ['2'], 'the next part starts from the kept try');
    assert.deepEqual(job.linesHeardWrong, ['part 1: “Sit down. My name is Robin.”']);
    assert.equal(job.linesUnheard, undefined);
    // What the notice and the Gallery say is the kept try's too.
    assert.match(extendLinesHeardWrongNote(job.linesHeardWrong, job.linesUnheard), /My name is Robin/);
    assert.match(extendClipGalleryChecks(job)?.clipSpeechMiss ?? '', /My name is Robin/);
  });

  it('a try that cuts to a new shot loses to one that only says too much', async () => {
    const { job, look, tails } = await longer([
      { look: 'middle', heard: 'Sit down. My name is Robin.' },
      { look: 'cut' },
      { look: 'cut' },
    ]);
    assert.equal(look, 'middle');
    assert.deepEqual(tails, ['1']);
    assert.deepEqual(job.linesHeardWrong, ['part 1: “Sit down. My name is Robin.”']);
  });

  it('a redo that gives no file: the wrong part kept is listed, with its own last frames', async () => {
    const { job, look, tails } = await longer([
      { look: 'middle', heard: 'Sit down. My name is Robin.' },
      null,
    ]);
    assert.equal(look, 'middle');
    assert.deepEqual(job.linesHeardWrong, ['part 1: “Sit down. My name is Robin.”']);
    assert.deepEqual(tails, ['1']);
  });

  it('a wordless part still talking when its redo gives no file is turned down', async () => {
    const { job, loudest } = await longer(
      [{ look: 'middle', heard: 'The river runs past the old mill.' }, null],
      { lines: ['', 'Look at me.'] }
    );
    assert.ok(loudest < 0.1, `its sound is turned down (${loudest})`);
    assert.equal(job.linesHeardWrong, undefined);
  });

  it('judged wrong with nothing heard: listed', async () => {
    const { job, look } = await longer([
      { look: 'middle', heard: '' },
      { look: 'left', heard: '' },
      { look: 'right', heard: '' },
    ]);
    assert.deepEqual(job.linesUnheard, ['part 1: couldn’t be heard — Whisper gave nothing usable back']);
    assert.equal(job.linesHeardWrong, undefined);
    assert.equal(look, 'middle', 'a tie keeps the earlier try');
  });

  it('a try heard right is kept, and nothing is listed', async () => {
    const { job, look, tails } = await longer([
      { look: 'left', heard: 'Sit down. My name is Robin.' },
      { look: 'right', heard: 'Sit down.' },
    ]);
    assert.equal(look, 'right');
    assert.deepEqual(tails, ['2']);
    assert.equal(job.linesHeardWrong, undefined);
    assert.equal(job.linesUnheard, undefined);
  });
});
