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
import { H3_GUIDE_NODE, H3_REF_FILES, H3_REF_NODE, H3_REQUIRED_NODE } from '../engine/h3-renderer';
import { buildWorkflowScaffoldForModel } from '../workflow/scaffold';
import { setComfyUtilityPollMsForTest } from '../comfyui/comfy-utility-graph-server';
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
/** The two voices' pitches: the lead's voice clip, the partner's. */
const LEAD_HZ = 220;
const PARTNER_HZ = 150;
/**
 * One render of a part: what it looks like, what Whisper hears in it and the pitch it is said in
 * (the lead's by default); null gives no file.
 */
type Try = { look: Look; heard?: string; hz?: number } | null;

/**
 * Make longer's whole server path (extendClip) against a stand-in ComfyUI on loopback: which try
 * of a part is kept, whose last frames the next part starts from, and what the player is told.
 */
// These tests make their clips with ffmpeg. Like the film tests, they skip without it, except where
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

describe('Make longer keeps a part’s best try (#443)', { skip: hasFfmpeg ? false : 'ffmpeg is not on the PATH' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-best-try-'));
  // ffmpeg, except that turning a part down fails while `duckFails` is there (#391).
  const duckFails = path.join(root, 'duck-fails');
  const ffmpegStandIn = path.join(root, 'ffmpeg');
  writeFileSync(
    ffmpegStandIn,
    `#!/bin/sh\ncase "$*" in *volume=-24dB*) [ -f '${duckFails}' ] && exit 1;; esac\nexec ffmpeg "$@"\n`,
    { mode: 0o755 }
  );
  const env = {
    FFMPEG_PATH: ffmpegStandIn,
    PROMPT_DATA_DIR: root,
    CASTCUT_EXTEND_KEYFRAMES: 'off',
    LLM_API_BASE_URL: 'http://127.0.0.1:1/v1',
    CASTCUT_TEST_SEED: '443',
    COMFYUI_API_URL: '',
  };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const clips: Record<string, Buffer> = {};
  let server: Server;
  let base = '';
  let queued: Graph[] = [];
  let tries: Try[] = [];
  let heard: string[] = [];
  let viewed: string[] = [];
  /** Faces found in the last frame: two for a two-person part. */
  let faces = 0;
  /** Whether this ComfyUI has the hearing node. */
  let canHear = true;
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
    if (name === TRANSCRIBE_NODE && !canHear) return {};
    const choices = (field: string, value: string) => ({
      [name]: { input: { required: { [field]: [[value]] } } },
    });
    if (name === 'UNETLoader') return choices('unet_name', H3_REF_FILES.transformer);
    if (name === 'LoraLoaderModelOnly') return choices('lora_name', H3_REF_FILES.turboLora);
    return [H3_REF_NODE, H3_GUIDE_NODE, TRANSCRIBE_NODE].includes(name) ||
      /^(FaceAnalysisModels|FaceBoundingBox|PreviewAny)$/.test(name)
      ? { [name]: { input: { required: {} } } }
      : {};
  };

  /** What job `index` left behind: a transcript, or a try's clip and its 30 last frames. */
  const outputs = (index: number): Record<string, unknown> => {
    const graph = queued[index]!;
    if ('fx' in graph) {
      // Where the faces are (two people): side by side.
      const list = (one: number, two: number) => ({ text: [JSON.stringify([one, two].slice(0, faces))] });
      return { fx: list(20, 110), fy: list(40, 40), fw: list(50, 50), fh: list(60, 60) };
    }
    if (graph.hear3) {
      const at = queued.slice(0, index).filter(entry => entry.hear3).length;
      return { hear3: { castcut_text: [heard[at] ?? ''] } };
    }
    const at = queued.slice(0, index).filter(isPart).length;
    const render = tries[at];
    if (!render) return {};
    return {
      '20': {
        images: [{ filename: `${render.look}-${render.hz ?? LEAD_HZ}.mp4`, subfolder: '', type: 'output' }],
      },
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
    setComfyUtilityPollMsForTest(1);
    Object.assign(process.env, env);
    // The files a part's graph loads are read for the picture check before it is sent
    // (graph-job-sources-server): a check that answers without a model.
    const { setUntracedCheckDepsForTests } = await import('../adult/untraced-file-check-server');
    setUntracedCheckDepsForTests({
      classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
      ask: async () => ({ reply: 'FAIL', ok: false }) as never,
      askClip: async () => null,
      passes: () => true,
      log: () => undefined,
    });
    const make = (name: string, video: string[], hz = LEAD_HZ) => {
      const file = path.join(root, `${name}.mp4`);
      execFileSync('ffmpeg', [
        '-v', 'error', ...video, '-f', 'lavfi', '-i', `sine=frequency=${hz},volume=12dB`,
        '-frames:v', '124', '-t', '5.1667', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
      ]); // prettier-ignore
      clips[name] = readFileSync(file);
    };
    const bar = (x: number) => `color=black:s=192x256:r=24,drawbox=x=${x}:y=0:w=64:h=256:c=white:t=fill`;
    make('first', ['-f', 'lavfi', '-i', 'testsrc=size=192x256:rate=24']);
    for (const hz of [LEAD_HZ, PARTNER_HZ]) {
      LOOKS.forEach((look, i) => make(`${look}-${hz}`, ['-f', 'lavfi', '-i', bar(i * 64)], hz));
    }
    // The two people's voice clips.
    make('voice', ['-f', 'lavfi', '-i', bar(0)], LEAD_HZ);
    make('partner', ['-f', 'lavfi', '-i', bar(0)], PARTNER_HZ);
    make(`cut-${LEAD_HZ}`, [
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
          const clip = clips[file.replace(/\.mp4$/, '')];
          if (file === 'sample.wav') {
            res.writeHead(200, { 'content-type': 'audio/wav' });
            return res.end('made up: a sample');
          }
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
    setComfyUtilityPollMsForTest(undefined);
    const { setUntracedCheckDepsForTests, untracedChecksIdle } =
      await import('../adult/untraced-file-check-server');
    await untracedChecksIdle();
    setUntracedCheckDepsForTests(null);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  /** Two parts added: the first rendered as `first`, the second right at once. */
  async function longer(first: Try[], input: Partial<ClipExtendInput> = {}, people = 0) {
    const { extendClip } = await import('./extend-server');
    faces = people;
    queued = [];
    viewed = [];
    // Part 2 is right at once, in its speaker's voice.
    tries = [...first, { look: 'left', heard: 'Look at me.', hz: people ? PARTNER_HZ : LEAD_HZ }];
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

  // Two people, the partner speaking both parts (a line and the other's answer would share a
  // part, with no voice check): the partner's voice clip is lower than the lead's.
  const duo: Partial<ClipExtendInput> = {
    voiceSample: undefined,
    voiceClip: 'voice.mp4',
    partnerVoiceClip: 'partner.mp4',
    speakers: ['partner', 'partner'],
  };

  it('the right voice with words over the line beats the line exactly in the other voice', async () => {
    const { job, look, tails } = await longer(
      [
        { look: 'left', heard: 'Sit down.', hz: LEAD_HZ },
        { look: 'middle', heard: 'Sit down. My name is Robin.', hz: PARTNER_HZ },
        { look: 'right', heard: 'Sit down.', hz: LEAD_HZ },
      ],
      duo,
      2
    );
    assert.equal(look, 'middle');
    assert.deepEqual(tails, ['2']);
    assert.deepEqual(job.linesHeardWrong, ['part 1: “Sit down. My name is Robin.”']);
  });

  it('kept in the other person’s voice: said as that, not by its own words', async () => {
    const { job, look } = await longer(
      [
        { look: 'middle', heard: 'Sit down.', hz: LEAD_HZ },
        { look: 'left', heard: 'Sit down.', hz: LEAD_HZ },
        { look: 'right', heard: 'Sit down.', hz: LEAD_HZ },
      ],
      duo,
      2
    );
    assert.equal(look, 'middle');
    assert.deepEqual(job.linesHeardWrong, ['part 1: in the other person’s voice']);
    const note = extendLinesHeardWrongNote(job.linesHeardWrong, job.linesUnheard);
    assert.equal(note, 'Part 1 may be in the other person’s voice. Check it before you use the clip.');
    assert.equal(extendClipGalleryChecks(job)?.clipSpeechMiss, 'part 1 may be in the other person’s voice');
  });

  // The Cast's face and look pictures (#443): a redo after other words than the line goes without
  // the face picture; a cut, or a part with no face picture, keeps what it had.
  const PICTURE = `data:image/png;base64,${PIXEL.toString('base64')}`;
  const pictures: Partial<ClipExtendInput> = {
    references: [
      { url: PICTURE, shows: 'her face' },
      { url: PICTURE, shows: 'her hair and build, not her clothes' },
    ],
  };
  /** For each render of a part, in order: whether it was sent the face picture. */
  const withFace = () =>
    queued.filter(isPart).map(graph => JSON.stringify(graph).includes('face reference'));

  it('a redo after other words goes without the face picture, and is said', async () => {
    const { job, look } = await longer(
      [
        { look: 'left', heard: 'This is what I sound like. Sit down.' },
        { look: 'middle', heard: 'Sit down.' },
      ],
      pictures
    );
    assert.equal(look, 'middle');
    assert.deepEqual(withFace(), [true, false, true], 'only the redo, not part 2');
    assert.equal(job.linesHeardWrong, undefined);
    assert.equal(
      job.faceDropped,
      'Part 1 was made again without the face picture, so it says only its line. Check that the face still looks right.'
    );
    const { extendJobNotice, storedExtendJob } = await import('./extend-server');
    const notice = extendJobNotice({ id: 'j', status: 'completed', done: 2, total: 2, ...job });
    assert.match(notice.body ?? '', /Part 1 was made again without the face picture/);
    assert.equal('faceDropped' in storedExtendJob({ id: 'j', status: 'completed', done: 2, total: 2, ...job }), false);
    const { extendGalleryQueueNotes } = await import('./extend-references');
    assert.deepEqual(extendGalleryQueueNotes(job), [job.faceDropped]);
  });

  it('a redo after a cut keeps the face picture; the one after other words does not', async () => {
    const { job, look } = await longer(
      [{ look: 'cut' }, { look: 'left', heard: 'Hello there, sit down.' }, { look: 'right', heard: 'Sit down.' }],
      pictures
    );
    assert.equal(look, 'right');
    assert.deepEqual(withFace(), [true, true, false, true]);
    assert.match(job.faceDropped ?? '', /^Part 1 was made again without the face picture, so it says only its line/);
  });

  it('the first try kept: nothing said of the face picture', async () => {
    const { job, look } = await longer(
      [
        { look: 'middle', heard: 'Sit down. My name is Robin.' },
        { look: 'left', heard: 'The river runs past the old mill.' },
        { look: 'right', heard: 'Nothing like that was ever said here.' },
      ],
      pictures
    );
    assert.equal(look, 'middle');
    assert.deepEqual(withFace(), [true, false, false, true]);
    assert.equal(job.faceDropped, undefined);
    assert.deepEqual(job.linesHeardWrong, ['part 1: “Sit down. My name is Robin.”']);
  });

  it('kept without the face picture and still wrong: said, without “only its line”', async () => {
    const { job, look } = await longer(
      [
        { look: 'left', heard: 'The river runs past the old mill.' },
        { look: 'middle', heard: 'Sit down. My name is Robin.' },
        { look: 'right', heard: 'Nothing like that was ever said here.' },
      ],
      pictures
    );
    assert.equal(look, 'middle');
    assert.equal(
      job.faceDropped,
      'Part 1 was made again without the face picture. Check that the face still looks right.'
    );
    assert.deepEqual(job.linesHeardWrong, ['part 1: “Sit down. My name is Robin.”']);
  });

  it('only a face picture given: the redo keeps it, and nothing is said', async () => {
    const { job } = await longer(
      [
        { look: 'left', heard: 'This is what I sound like. Sit down.' },
        { look: 'middle', heard: 'Sit down.' },
      ],
      { references: [{ url: PICTURE, shows: 'her face' }] }
    );
    assert.deepEqual(withFace(), [true, true, true]);
    assert.equal(job.faceDropped, undefined);
  });

  it('no face picture given: the redo is as before', async () => {
    const { job } = await longer(
      [
        { look: 'left', heard: 'This is what I sound like. Sit down.' },
        { look: 'middle', heard: 'Sit down.' },
      ],
      { references: [{ url: PICTURE, shows: 'her hair and build, not her clothes' }] }
    );
    const looks = queued.filter(isPart).map(graph => JSON.stringify(graph).includes('look reference'));
    assert.deepEqual(looks, [true, true, true]);
    assert.equal(job.faceDropped, undefined);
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

  // A part with no line (#391): one that speaks, or that couldn't be listened to, is said.
  const noLine: Partial<ClipExtendInput> = { lines: ['', 'Look at me.'] };
  const BABBLE = 'Please remember to visit the harbour tomorrow morning.';
  const babbles: Try[] = LOOKS.map(look => ({ look, heard: BABBLE }));
  const told = async (job: Awaited<ReturnType<typeof longer>>['job']) => {
    const { extendJobNotice, storedExtendJob } = await import('./extend-server');
    const done = { id: 'j', status: 'completed' as const, done: 2, total: 2, ...job };
    assert.equal('wordlessParts' in storedExtendJob(done), false);
    const notice = extendJobNotice(done);
    return { ...notice, miss: extendClipGalleryChecks(job)?.clipSpeechMiss };
  };

  it('a part with no line that spoke on every try: turned down, and said', async () => {
    const { job, loudest } = await longer(babbles, noLine);
    assert.ok(loudest < 0.1, `turned down as before (${loudest})`);
    assert.deepEqual(job.wordlessParts, [{ part: 1, state: 'lowered', heard: BABBLE }]);
    const { title, tone, body, miss } = await told(job);
    assert.equal(title, 'Your longer clip is ready — check what it says');
    assert.equal(tone, 'danger');
    assert.match(
      body ?? '',
      /^Part 1 has no line, but speech was heard in it \(“Please .*”\), so its sound was turned down\. Listen before you use the clip\. If you hear speech there, make the clip again\./
    );
    assert.equal(
      miss,
      `speaks in part 1, which has no line (“${BABBLE}”); that part was turned down`
    );
  });

  it('turning it down failed: said, with the sound as it was', async () => {
    writeFileSync(duckFails, '');
    try {
      const { job, loudest } = await longer(babbles, noLine);
      assert.ok(loudest > 0.1, `still loud (${loudest})`);
      assert.deepEqual(job.wordlessParts, [{ part: 1, state: 'loud', heard: BABBLE }]);
      const { body, miss } = await told(job);
      assert.match(body ?? '', /Turning it down failed, so you can hear it\./);
      assert.match(miss ?? '', /turning that part down failed$/);
    } finally {
      rmSync(duckFails);
    }
  });

  it('no hearing: the part with no line is said as not checked, its sound as it was', async () => {
    const { checkComfyNode } = await import('../comfyui/comfy-utility-graph-server');
    const askAgain = () => checkComfyNode(base, [TRANSCRIBE_NODE], { fresh: true });
    canHear = false;
    try {
      await askAgain();
      const log = mock.method(console, 'info', () => undefined);
      const { job, loudest } = await longer([{ look: 'left' }], noLine).finally(() =>
        log.mock.restore()
      );
      const logged = log.mock.calls.map(call => String(call.arguments[0]));
      assert.ok(logged.some(line => /^\[extend\] part 1\/2, render 1\/3: couldn’t be heard \(/.test(line)));
      assert.ok(loudest > 0.1, `not turned down (${loudest})`);
      const [note] = job.wordlessParts ?? [];
      assert.equal(job.wordlessParts?.length, 1);
      assert.equal(note?.part, 1);
      assert.equal(note?.state, 'unchecked');
      assert.ok(note?.why);
      assert.deepEqual(job.linesUnheard?.map(line => line.slice(0, 7)), ['part 2:'], 'said once each');
      const { tone, body, miss } = await told(job);
      assert.equal(tone, 'danger');
      assert.match(body ?? '', /Part 1 has no line and wasn’t checked for speech: .+\. It may speak\./);
      assert.match(miss ?? '', /may speak in part 1, which has no line and wasn’t checked \(/);
    } finally {
      canHear = true;
      await askAgain();
    }
  });

  it('a part with no line that kept its hard cut was never listened to: said', async () => {
    const { job } = await longer([{ look: 'cut' }, { look: 'cut' }, { look: 'cut' }], noLine);
    assert.deepEqual(job.wordlessParts, [
      { part: 1, state: 'unchecked', why: 'it still has a hard cut' },
    ]);
  });

  it('a part with no line heard saying nothing: nothing is said', async () => {
    const { job } = await longer([{ look: 'left', heard: 'Mm.' }], noLine);
    assert.equal(job.wordlessParts, undefined);
    assert.equal(extendClipGalleryChecks(job)?.clipSpeechMiss, undefined);
  });

  it('no sound track holds no voice; sound that can’t be read wasn’t checked', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const silent = path.join(root, 'no-sound.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=64x64:r=24:d=1', silent]);
    const hear = async () => assert.fail('nothing to hear');
    assert.deepEqual(await partHeardWrong('ffmpeg', base, silent, '', undefined, hear), { wrong: false });
    assert.deepEqual(
      await partHeardWrong('ffmpeg', base, path.join(root, 'missing.mp4'), '', undefined, hear),
      { wrong: false, unheard: 'its sound couldn’t be read' }
    );
  });
});
