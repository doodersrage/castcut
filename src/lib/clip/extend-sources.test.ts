/**
 * Make longer: each file it puts in ComfyUI, each part it renders and the longer clip are recorded
 * as made from the first clip, the pictures its parts were given and the voice clips they spoke in
 * (extend-server.ts), and so are its written sound's copies (dub-server.ts).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

import {
  COMFY,
  comfyFiles,
  graphs,
  leavesBy,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  type Who,
} from '../adult/copies-of-held-harness';
import { setComfyUtilityPollMsForTest } from '../comfyui/comfy-utility-graph-server';
import { afterEachAnswer, FOLLOWS, placed, storedPicture } from '../adult/turned-source-harness';
import {
  injectPromptsWithFallbacks,
  resolvePlaceholderTokens,
  resolveQueueParams,
} from '../comfyui/config';
import { H3_GUIDE_NODE, H3_REF_FILES, H3_REF_NODE } from '../engine/h3-renderer';
import { buildWorkflowScaffoldForModel } from '../workflow/scaffold';
import type { ClipExtendInput } from './extend-server';
import { CLIP_FINISH_MODELS } from './finish';

setUpExits();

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

const FIRST_JOB = 'first-clip-job';
const FIRST = 'made_first.mp4';
const FACE = 'made_face.png';
const VOICE = 'castcut-voice-anchor-0123456789abcdef.mp4';
const SAMPLE = 'castcut-voice-0123456789abcdef.wav';

/** The first clip, and what a part looks like: softer, so its last frame is worth restoring. */
let sharpClip = Buffer.alloc(0);
let softClip = Buffer.alloc(0);
/** `bytes` with `text` in them: another text, another content. */
function named(bytes: Buffer, text: string): Buffer {
  const box = Buffer.from(`\0\0\0\0free${text}`, 'latin1');
  box.writeUInt32BE(box.length, 0);
  return Buffer.concat([bytes, box]);
}
before(() => {
  setComfyUtilityPollMsForTest(1);
  if (!hasFfmpeg) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-extend-sources-'));
  const make = (filter: string) => {
    const out = path.join(dir, 'clip.mp4');
    const film = ['-f', 'lavfi', '-i', `testsrc=size=192x256:rate=24:duration=5.2${filter}`];
    const sound = ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=5.2'];
    const how = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac'];
    execFileSync('ffmpeg', ['-y', '-v', 'error', ...film, ...sound, ...how, '-shortest', out]);
    return fs.readFileSync(out);
  };
  sharpClip = make('');
  softClip = make(',gblur=sigma=6');
  fs.rmSync(dir, { recursive: true, force: true });
});

after(() => {
  setComfyUtilityPollMsForTest(undefined);
});

/** The first clip's graph, as the queue builds it on H3. */
const h3Graph = () =>
  injectPromptsWithFallbacks(
    JSON.parse(buildWorkflowScaffoldForModel('minimax-h3').json) as Record<string, unknown>,
    {
      positive: 'One continuous shot. She waits. The place is the one in the first frame (a park).',
      negative: '',
      params: resolveQueueParams(undefined, {
        seed: '7',
        width: '768',
        height: '1024',
        videoFrames: 80,
        videoFps: 16,
        inputImageFilename: 'still.png',
        videoSpeech: 'on',
      }),
    },
    resolvePlaceholderTokens(),
    { model: 'minimax-h3', videoRenderer: 'minimax-h3' }
  ).workflow;

/** How many faces the stand-in finds, and the files it was asked for. */
let faces = 0;
/** The given voice's next read stops halfway, as when the time limit runs out while it is read. */
let voiceCutOff = false;
let reads: { name: string; limited: boolean }[] = [];

/** A finished job's outputs: a clip or a picture where one is saved, else what a check reads. */
function outputsOf(id: string): Record<string, unknown> {
  const graph = graphs.get(id) as Record<string, { class_type?: string }>;
  const list = (...each: number[]) => ({ text: [JSON.stringify(each.slice(0, faces))] });
  const told: Record<string, unknown> = {
    fx: list(20, 110),
    fy: list(40, 40),
    fw: list(50, 50),
    fh: list(60, 60),
    hear3: { castcut_text: ['Sit down.'] },
  };
  const saved = (name: string, bytes: Buffer) => {
    if (!comfyFiles.has(name)) comfyFiles.set(name, bytes);
    return { images: [{ filename: name, subfolder: '', type: 'output' }] };
  };
  return Object.fromEntries(
    Object.entries(graph).flatMap(([node, { class_type: kind = '' }]) => {
      if (told[node]) return [[node, told[node]]];
      if (kind === 'SaveVideo') return [[node, saved(`part-${id}.mp4`, named(softClip, id))]];
      if (kind === 'SaveImage' || kind === 'PreviewImage')
        return [[node, saved(`drawn-${id}-${node}.png`, picture(`${id} ${node}`))]];
      return [];
    })
  );
}

beforeEach(() => {
  process.env.CASTCUT_EXTEND_KEYFRAMES = 'off';
  process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
  faces = 0;
  reads = [];
  voiceCutOff = false;
  const standIn = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.origin !== new URL(COMFY).origin) return standIn(input, init);
    const last = url.pathname.split('/').pop()!;
    const choices = (field: string, ...values: string[]) =>
      Response.json({ [last]: { input: { required: { [field]: [values] } } } });
    if (last === 'UNETLoader')
      return choices('unet_name', H3_REF_FILES.transformer, CLIP_FINISH_MODELS.seedvr);
    if (last === 'LoraLoaderModelOnly') return choices('lora_name', H3_REF_FILES.turboLora);
    if (url.pathname === '/models/checkpoints')
      return Response.json(['Qwen-Rapid-AIO-NSFW-v23.safetensors']);
    if (url.pathname.startsWith('/object_info/')) {
      const known = [H3_REF_NODE, H3_GUIDE_NODE, 'FaceAnalysisModels', 'FaceBoundingBox'];
      const has = [...known, 'PreviewAny', 'CastcutTranscribe'].includes(last);
      return Response.json(has ? { [last]: { input: { required: {} } } } : {});
    }
    if (url.pathname === `/history/${FIRST_JOB}`)
      return Response.json({ [last]: { prompt: [0, last, h3Graph()], outputs: {} } });
    if (url.pathname.startsWith('/history/') && graphs.has(last))
      return Response.json({
        [last]: {
          status: { completed: true, status_str: 'success', messages: [] },
          outputs: outputsOf(last),
        },
      });
    const name = url.pathname === '/view' ? (url.searchParams.get('filename') ?? '') : '';
    if (name) reads.push({ name, limited: Boolean(init?.signal) });
    if (name === VOICE && voiceCutOff) {
      voiceCutOff = false;
      return new Response(
        new ReadableStream({
          start: body => body.error(new DOMException('made up: time out', 'TimeoutError')),
        })
      );
    }
    if (name.endsWith('.mp4') && comfyFiles.has(name) && init?.method !== 'HEAD')
      return new Response(new Uint8Array(comfyFiles.get(name)!), {
        headers: { 'content-type': 'video/mp4' },
      });
    return standIn(input, init);
  }) as typeof fetch;
});

async function account(mode: (typeof MODES)[number]): Promise<Who> {
  const who = userOf(mode);
  await pictureCheckAnswers();
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  const mine = (filename: string, type: 'input' | 'output', bytes: Buffer) => {
    comfyFiles.set(filename, bytes);
    const how = type === 'input' ? 'upload' : 'output';
    recordComfyFileOwner({ filename, subfolder: '', type }, who.userId ?? '', how);
  };
  mine(FIRST, 'output', named(sharpClip, 'the first clip'));
  mine(FACE, 'output', picture('her face'));
  mine(VOICE, 'input', named(sharpClip, 'a voice'));
  mine(SAMPLE, 'input', Buffer.from('made up: a sample'));
  mine('still.png', 'input', picture('the still'));
  return who;
}

const inputOf = (who: Who, input: Partial<ClipExtendInput>) =>
  ({
    clipUrl: view(FIRST),
    scene: 'She waits in a park.',
    setting: 'a park, outdoors',
    heat: 'clean',
    targetSec: 14,
    beats: ['She tilts her head a little.', 'She smiles.'],
    lead: 'woman',
    comfyUrl: COMFY,
    userId: who.userId,
    ...input,
  }) as ClipExtendInput;

type Run = (who: Who, input: Partial<ClipExtendInput>) => Promise<void>;
const longer: Run = async (who, input) => {
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  const { extendClip } = await import('./extend-server');
  await runAsComfyOwner(who.userId ?? '', () => extendClip(inputOf(who, input)));
};
/** The job as the page starts it, with no one said around it and no request to ask. */
const asJob: Run = async (who, input) => {
  const { getClipExtendJob, startClipExtendJob } = await import('./extend-server');
  const { id } = startClipExtendJob(inputOf(who, input));
  while (getClipExtendJob(id)?.status === 'running')
    await new Promise(resolve => setTimeout(resolve, 20));
  const job = getClipExtendJob(id);
  assert.equal(job?.status, 'completed', job?.error);
};

const H3: Partial<ClipExtendInput> = {
  clipPromptId: FIRST_JOB,
  references: [{ url: view(FACE), shows: 'her face' }],
};
const TALKING: Partial<ClipExtendInput> = {
  ...H3,
  voiceClip: VOICE,
  voiceClipWords: 'Hi.',
  lines: ['Sit down.', 'Sit down.'],
};
type Kind = {
  input: Partial<ClipExtendInput>;
  faces?: number;
  keyframes?: boolean;
  /** The starts of the files it puts in ComfyUI. */
  puts: string[];
};
const KINDS: Record<string, Kind> = {
  'on LTX-2.5': { input: {}, puts: ['extend-face', 'extend-anchor', 'extend-tail'] },
  'on H3 without a line, its sound written': {
    input: { ...H3, targetSec: 34, beats: Array(6).fill('She smiles.') },
    puts: ['extend-reference', 'extend-face', 'extend-anchor', 'extend-restore', 'dub', 'voiced'],
  },
  'on H3 with a line in a voice clip': {
    input: TALKING,
    puts: ['extend-reference', 'extend-face', 'extend-restore', 'extend-hear'],
  },
  'on H3 with a line in a plain voice sample': {
    input: { ...TALKING, voiceClip: undefined, voiceClipWords: undefined, voiceSample: SAMPLE },
    puts: ['extend-reference', 'extend-face', 'extend-restore', 'extend-hear'],
  },
  'on H3, two people': {
    input: { ...TALKING, references: undefined, speakers: ['partner', 'lead'], lines: ['Sit down.', ''] },
    faces: 2,
    puts: ['extend-faces', 'extend-face', 'extend-ref', 'extend-hear'],
  },
  'on H3 with keyframes': {
    input: H3,
    keyframes: true,
    puts: ['extend-reference', 'extend-face', 'extend-keyframe-from', 'extend-keyframe'],
  },
};
const kindOf = (name: string) =>
  name.replace(/^castcut-/, '').replace(/-[0-9a-f]{16}\.\w+$/, '').replace(/^(part|drawn)-.*(\.\w+)$/, '$1$2');

/** Runs it; the files it left in ComfyUI, in the order they came. */
async function filesOf(
  who: Who,
  { input, faces: found = 0, keyframes, puts }: Kind,
  run: Run = longer
) {
  faces = found;
  if (keyframes) process.env.CASTCUT_EXTEND_KEYFRAMES = 'on';
  const had = new Set(comfyFiles.keys());
  await run(who, input);
  const left = [...comfyFiles.keys()].filter(
    name => !had.has(name) && !name.startsWith('made_') && !name.endsWith('.wav')
  );
  const kinds = new Set(left.map(kindOf));
  for (const kind of [...puts, 'extend-frame', 'part.mp4', 'extended'])
    assert.ok(kinds.has(kind), `${kind} in ${[...kinds].join(', ')}`);
  return left;
}

async function hold(who: Who, filename: string, state: 'pending' | 'withheld' | null) {
  const { recordAdultHeldFile } = await import('../sqlite/adult-held');
  const file = { filename, subfolder: '', type: [VOICE, SAMPLE].includes(filename) ? 'input' : 'output' };
  recordAdultHeldFile(who.userId, `entry-${filename}`, { file }, state);
}

/** By how many ways each file leaves, once its own check has answered. */
async function waysOf(who: Who, files: readonly string[]): Promise<Map<string, number>> {
  const ways = new Map<string, number>();
  for (const name of files) {
    const type = /^(part|drawn)-/.test(name) ? 'output' : 'input';
    const url = `/api/comfyui/view?${new URLSearchParams({ filename: name, subfolder: '', type })}`;
    await leavesBy(who, url);
    await pictureCheckAnswers();
    ways.set(name, (await leavesBy(who, url)).length);
  }
  return ways;
}
const leaving = async (who: Who, files: readonly string[]) =>
  [...(await waysOf(who, files))].flatMap(([name, ways]) => (ways > 0 ? [name] : []));

for (const mode of MODES) {
  describe(
    `what Make longer is made from (${mode})`,
    { skip: hasFfmpeg ? false : 'ffmpeg is not on the PATH' },
    () => {
      for (const [name, kind] of Object.entries(KINDS)) {
        it(`${name}: every file is recorded with what it was made from`, async () => {
          const who = await account(mode);
          const files = await filesOf(who, kind);
          assert.deepEqual(await leaving(who, files), files, 'before that');
          for (const state of ['pending', 'withheld'] as const) {
            await hold(who, FIRST, state);
            // The given picture's own copy follows that picture alone.
            const copies = files.filter(each => kindOf(each) === 'extend-reference');
            assert.deepEqual(await leaving(who, files), copies, `the first clip ${state}`);
            await hold(who, FIRST, null);
            if (kind.input.references) {
              await hold(who, FACE, state);
              assert.deepEqual(await leaving(who, files), [], `the picture ${state}`);
              await hold(who, FACE, null);
            }
            const voice = kind.input.voiceClip ?? kind.input.voiceSample;
            if (voice) {
              await hold(who, voice, state);
              // What it sent before the first part spoke isn't made from the voice.
              const first = files.findIndex(each => kindOf(each) === 'part.mp4');
              assert.deepEqual(await leaving(who, files), files.slice(0, first), `the voice ${state}`);
              await hold(who, voice, null);
            }
          }
          assert.deepEqual(await leaving(who, files), files, 'after that');
        });
      }

      // The picture it is given is stored lying on its side, and gone afterwards.
      for (const source of [
        'a still, deleted',
        'the face picture, removed',
        'the face picture, replaced',
      ] as const)
        for (const how of ['upright', 'on its side'] as const)
          it(`given ${source}, ${how}: what it makes follows what is known of that picture`, async () => {
            const who = await account(mode);
            const stored = await storedPicture(how);
            const name = 'made_turned.png';
            const at = await placed({ who, name, stored, files: comfyFiles, source });
            try {
              const references = [{ url: at.url, shows: 'her face' }];
              const files = await filesOf(who, {
                input: { ...H3, references },
                puts: ['extend-reference', 'extend-face'],
              });
              await at.goes();
              for (const kind of ['extend-reference', 'extended']) {
                const file = files.find(each => kindOf(each) === kind);
                assert.ok(file, kind);
                const said = await afterEachAnswer(
                  { who, name, stored },
                  view(file, 'input'),
                  pictureCheckAnswers
                );
                assert.deepEqual(said, FOLLOWS, kind);
              }
            } finally {
              const { setPinnedTransportForTests } = await import('../server/url-safety-server');
              setPinnedTransportForTests(null);
            }
          });

      it('what a file is made from can’t be recorded', async () => {
        const who = await account(mode);
        const { getStudioDb } = await import('../sqlite/studio-db');
        const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
        for (const change of ['INSERT', 'UPDATE'])
          getStudioDb().exec(`CREATE TEMP TRIGGER no_links_${change} BEFORE ${change} ON kv
            WHEN new.key = '${ADULT_LINKS_KEY}' BEGIN SELECT RAISE(ABORT, 'made up'); END`);
        const had = comfyFiles.size;
        await assert.rejects(longer(who, {}));
        assert.equal(comfyFiles.size, had);
        assert.equal(graphs.size, 0);
      });

      for (const name of [
        'on H3 without a line, its sound written',
        'on H3 with a line in a voice clip',
        'on H3, two people',
      ]) {
        it(`${name}, started as a job: every file is recorded with the first clip`, async () => {
          const who = await account(mode);
          const files = await filesOf(who, KINDS[name]!, asJob);
          assert.deepEqual(await leaving(who, files), files, 'before that');
          for (const state of ['pending', 'withheld'] as const) {
            await hold(who, FIRST, state);
            const copies = files.filter(each => kindOf(each) === 'extend-reference');
            assert.deepEqual(await leaving(who, files), copies, `the first clip ${state}`);
            await hold(who, FIRST, null);
          }
          if (KINDS[name]!.input.references) {
            await hold(who, FACE, 'withheld');
            assert.deepEqual(await leaving(who, files), [], 'the picture withheld');
          }
        });
      }

      it('started as a job: what it sends is its account’s, and recorded in its own list', async () => {
        const who = await account(mode);
        const files = await filesOf(who, KINDS['on H3 without a line, its sound written']!, asJob);
        const { getStudioDb } = await import('../sqlite/studio-db');
        const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
        const { decodeJson } = await import('../sqlite/studio-db');
        const { adultFileKey } = await import('../gallery/adult-check');
        const { comfyFileOwners } = await import('../sqlite/comfy-file-owners');
        const listed = (scope: string) => {
          const row = getStudioDb()
            .prepare('SELECT json FROM kv WHERE scope = ? AND key = ?')
            .get(scope, ADULT_LINKS_KEY) as { json: string } | undefined;
          const list = row ? decodeJson<{ links: object }>(row.json) : { links: {} };
          return (filename: string) =>
            Object.hasOwn(list.links, `file:${adultFileKey({ filename, subfolder: '', type: 'input' })}`);
        };
        const sent = files.filter(each => each.startsWith('castcut-'));
        const own = listed(who.userId ? `user:${who.userId}` : 'global');
        assert.deepEqual(
          sent.filter(each => !own(each)),
          [],
          'not in its own list'
        );
        if (who.userId) {
          const shared = listed('global');
          assert.deepEqual(
            sent.filter(each => shared(each)),
            [],
            'in the shared list'
          );
        }
        const theirs = (filename: string) =>
          comfyFileOwners({ filename, subfolder: '', type: 'input' }).some(
            row => row.owner === (who.userId ?? '')
          );
        assert.deepEqual(
          sent.filter(each => !theirs(each)),
          [],
          'not recorded as theirs'
        );
      });

      it('a plain sample that is gone: no part is sent it, and the job goes on', async () => {
        const who = await account(mode);
        comfyFiles.delete(SAMPLE);
        await longer(who, { ...H3, voiceSample: SAMPLE, lines: ['Mmm...', ''] });
        assert.ok([...comfyFiles.keys()].some(each => each.startsWith('castcut-extended-')));
        assert.equal(JSON.stringify([...graphs.values()]).includes(SAMPLE), false);
      });

      it('a plain sample that is gone: a part about to be sent it stops the job, and it says so', async () => {
        const who = await account(mode);
        comfyFiles.delete(SAMPLE);
        await assert.rejects(
          longer(who, { ...H3, voiceSample: SAMPLE, lines: ['Sit down.', 'Sit down.'] }),
          /That voice is gone from ComfyUI/
        );
        assert.equal(JSON.stringify([...graphs.values()]).includes(SAMPLE), false);
      });

      it('its given voice clip stops halfway: the app’s own copy is used, else it says so', async () => {
        const who = await account(mode);
        voiceCutOff = true;
        await assert.rejects(longer(who, TALKING), /That voice is gone from ComfyUI/);
        assert.equal(graphs.size, 0);
        const { keepComfyInputCopy } = await import('../comfyui/input-store-server');
        const store = process.env.CASTCUT_INPUT_STORE_DIR;
        process.env.CASTCUT_INPUT_STORE_DIR = path.join(process.env.PROMPT_DATA_DIR!, 'inputs');
        try {
          keepComfyInputCopy(
            { filename: VOICE, subfolder: '', type: 'input' },
            new Uint8Array(comfyFiles.get(VOICE)!)
          );
          voiceCutOff = true;
          await longer(who, TALKING);
          assert.equal(voiceCutOff, false);
        } finally {
          if (store === undefined) delete process.env.CASTCUT_INPUT_STORE_DIR;
          else process.env.CASTCUT_INPUT_STORE_DIR = store;
        }
        assert.ok([...comfyFiles.keys()].some(each => each.startsWith('castcut-extended-')));
      });

      it('a voice clip it is given is read with a time limit', async () => {
        const who = await account(mode);
        await longer(who, TALKING);
        assert.equal(reads.find(each => each.name === VOICE)?.limited, true);
      });
    }
  );
}

it(
  'whose list a link goes in: a job started with the server’s own token',
  { skip: hasFfmpeg ? false : 'ffmpeg is not on the PATH' },
  async () => {
    await account('sign-in on');
    const { getClipExtendJob, startClipExtendJob } = await import('./extend-server');
    const { COMFY_OWNER_ADMIN } = await import('../sqlite/comfy-file-owners');
    const { adultHeldIndexForUser, recordAdultHeldFile, resetAdultHeldRegisterCache } =
      await import('../sqlite/adult-held');
    const had = new Set(comfyFiles.keys());
    const { id } = startClipExtendJob(
      inputOf({ userId: null }, KINDS['on H3 without a line, its sound written']!.input),
      COMFY_OWNER_ADMIN
    );
    while (getClipExtendJob(id)?.status === 'running')
      await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(getClipExtendJob(id)?.status, 'completed', getClipExtendJob(id)?.error);
    const files = [...comfyFiles.keys()].filter(
      name => !had.has(name) && !name.startsWith('made_') && kindOf(name) !== 'extend-reference'
    );
    assert.ok(files.length > 8, files.join(', '));
    const free = (reader: string | null) =>
      files.filter(name => {
        const type = /^(part|drawn)-/.test(name) ? 'output' : 'input';
        return !adultHeldIndexForUser(reader).held({ url: view(name, type) });
      });
    for (const reader of [null, 'alice']) assert.deepEqual(free(reader), files);
    const file = { filename: FIRST, subfolder: '', type: 'output' };
    recordAdultHeldFile(null, 'entry-first', { file }, 'withheld');
    resetAdultHeldRegisterCache();
    for (const reader of [null, 'alice']) assert.deepEqual(free(reader), [], String(reader));
  }
);
