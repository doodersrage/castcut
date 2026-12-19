/**
 * A talking clip whose kept voice was dropped because ComfyUI lacks MiniMax-H3's reference nodes
 * (issue #393): the clip went on the plain model and H3 made up the voice. Its take now says so
 * (queueNotes, on the Gallery entry). Before, nothing did.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

// A queued graph's untraced inputs start their picture check (comfyui/graph-job-sources-server.ts):
// a stand-in answers it, so no real model is asked.
before(async () => {
  const untraced = await import('../adult/untraced-file-check-server');
  untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ reply: 'FAIL', ok: false }) as never,
    askClip: async () => null,
    passes: () => false,
    log: () => undefined,
  });
});
after(async () => {
  const untraced = await import('../adult/untraced-file-check-server');
  await untraced.untracedChecksIdle();
  untraced.setUntracedCheckDepsForTests(null);
});

const COMFY = 'http://127.0.0.1:18188';
const ONE_SPEAKER = 'She says clearly, "I can’t stay." Her lips move with every word.';
const CONVERSATION = 'She says clearly, "Stay." He replies, "I can’t." Their lips move.';
const ENV_KEYS = ['PROMPT_DATA_DIR', 'COMFYUI_API_URL', 'COMFYUI_POOL'] as const;
const H3_PLAIN = ['MiniMaxH3ImageToVideo'];
/** Every node an H3 talking clip can use (the queue's preflight checks them), as built with none
 * known: the reference model's graphs too. */
async function allH3Types(): Promise<Set<string>> {
  return (await allH3Nodes()).types;
}

/** And every model file they load (the preflight checks those too). */
async function allH3Nodes(): Promise<{ types: Set<string>; files: string[]; clipTypes: string[] }> {
  const { injectPromptsWithFallbacks, resolvePlaceholderTokens, resolveQueueParams } =
    await import('./config');
  const { buildWorkflowScaffoldForModel } = await import('../workflow/scaffold');
  const types = new Set<string>();
  const files = new Set<string>();
  const clipTypes = new Set<string>();
  for (const [positive, params] of [
    [ONE_SPEAKER, { videoVoiceClip: 'clip.mp4' }],
    [ONE_SPEAKER, { videoVoiceRead: 'read.wav' }],
    [ONE_SPEAKER, { videoVoiceSample: 'sample.wav' }],
    [CONVERSATION, { videoConversation: 'woman|man', videoVoiceClip: 'a.mp4', videoPartnerVoiceClip: 'b.mp4' }],
    [ONE_SPEAKER, {}],
  ] as const) {
    const graph = injectPromptsWithFallbacks(
      JSON.parse(buildWorkflowScaffoldForModel('minimax-h3').json) as Record<string, unknown>,
      {
        positive,
        negative: '',
        params: resolveQueueParams(undefined, {
          seed: '7',
          videoFrames: 80,
          videoFps: 16,
          inputImageFilename: 'day-still.png',
          videoSpeech: 'on',
          ...params,
        }),
      },
      resolvePlaceholderTokens(),
      { model: 'minimax-h3', directWorkflowPatching: true, videoRenderer: 'minimax-h3' }
    ).workflow as Record<string, { class_type: string }>;
    for (const node of Object.values(graph)) {
      types.add(node.class_type);
      for (const [key, value] of Object.entries((node as { inputs?: Record<string, unknown> }).inputs ?? {})) {
        if (typeof value !== 'string') continue;
        if (/\.(?:safetensors|gguf|ckpt|pt|pth|bin)$/i.test(value)) files.add(value);
        if (key === 'type') clipTypes.add(value);
      }
    }
  }
  return { types, files: [...files], clipTypes: [...clipTypes] };
}
const without = (types: Set<string>, ...gone: string[]) =>
  new Set([...types].filter(type => !gone.includes(type)));
const REF = 'MiniMaxH3ReferenceToVideo';
const GUIDE = 'MiniMaxH3AddGuide';

/** The H3 talking clip as the queue sends it, with this ComfyUI's node list: its notes and graph. */
async function queueClip(input: {
  params: Record<string, unknown>;
  nodeTypes: Set<string> | null;
  prompt?: string;
}) {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-h3-note-'));
  process.env.PROMPT_DATA_DIR = dataDir;
  process.env.COMFYUI_API_URL = COMFY;
  delete process.env.COMFYUI_POOL;
  let sent: Record<string, { class_type?: string }> | null = null;
  globalThis.fetch = (async (request: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof request === 'string' ? request : request.toString());
    if (url.origin === COMFY && url.pathname === '/prompt' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      sent = body.prompt;
      // ComfyUI runs the job under the id sent.
      return Response.json({ prompt_id: body.prompt_id ?? 'p-clip', number: 1, node_errors: {} });
    }
    return Response.json({});
  }) as typeof fetch;
  try {
    const { queuePromptToComfyUi } = await import('./client');
    const { buildWorkflowScaffoldForModel } = await import('../workflow/scaffold');
    const { parseComfyObjectInfoModelLists } = await import('./object-info');
    const { files, clipTypes } = await allH3Nodes();
    // This ComfyUI has every model file the clip loads; only the node list differs.
    const models = {
      ...parseComfyObjectInfoModelLists({}),
      checkpoints: files,
      unets: files,
      vaes: files,
      clips: files,
      loras: files,
      clipLoaderTypes: clipTypes,
      dualClipTypes: clipTypes,
    };
    const result = await queuePromptToComfyUi(
      {
        prompt: input.prompt ?? ONE_SPEAKER,
        model: 'minimax-h3',
        params: {
          seed: '7',
          width: '960',
          height: '1280',
          videoFrames: 80,
          videoFps: 16,
          inputImageFilename: 'day-still.png',
          videoSpeech: 'on',
          ...input.params,
        },
      },
      {
        apiUrl: COMFY,
        workflowJson: buildWorkflowScaffoldForModel('minimax-h3').json,
        directWorkflowPatching: true,
        videoRenderer: 'minimax-h3',
      },
      {
        objectInfo: input.nodeTypes
          ? {
              models,
              nodeTypes: input.nodeTypes,
              supportsNeuralUpscaleTileSize: false,
              webpSaveAdapters: [],
            }
          : undefined,
        preflight: input.nodeTypes !== null,
      } as never
    );
    const graph = sent as Record<string, { class_type?: string }> | null;
    return {
      result,
      types: Object.values(graph ?? {}).map(node => node.class_type),
    };
  } finally {
    globalThis.fetch = realFetch;
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

describe('a kept voice dropped for want of H3’s reference nodes is said on the take (#393)', () => {
  it('one speaker in a kept voice: the clip goes on the plain model, and its notes say why', async () => {
    const { result, types } = await queueClip({
      params: { videoVoiceClip: 'clip.mp4', videoVoiceSample: 'sample.wav' },
      nodeTypes: without(await allH3Types(), REF, GUIDE),
    });
    assert.equal(result.ok, true, JSON.stringify(result).slice(0, 600));
    assert.ok(types.includes('MiniMaxH3ImageToVideo'));
    assert.ok(!types.includes('MiniMaxH3ReferenceToVideo'));
    assert.deepEqual(result.queueNotes, [
      'The voice is one MiniMax-H3 made up, not the kept voice: this ComfyUI doesn’t have MiniMax-H3’s voice-reference nodes (MiniMaxH3ReferenceToVideo, MiniMaxH3AddGuide). Update ComfyUI, then make the clip again.',
    ]);
  });

  it('a line read in the kept voice: the note says the read went unused too', async () => {
    const { result } = await queueClip({
      params: { videoVoiceRead: 'read.wav', videoVoiceSample: 'sample.wav' },
      nodeTypes: without(await allH3Types(), GUIDE),
    });
    assert.deepEqual(result.queueNotes, [
      'The voice is one MiniMax-H3 made up, not the kept voice, and the line read in the kept voice went unused: this ComfyUI doesn’t have MiniMax-H3’s voice-reference node (MiniMaxH3AddGuide). Update ComfyUI, then make the clip again.',
    ]);
  });

  it('a conversation in two kept voices: both made up, said once', async () => {
    const { result } = await queueClip({
      prompt: CONVERSATION,
      params: {
        videoConversation: 'woman|man',
        videoVoiceClip: 'her.mp4',
        videoPartnerVoiceClip: 'his.mp4',
      },
      nodeTypes: without(await allH3Types(), REF, GUIDE),
    });
    assert.deepEqual(result.queueNotes, [
      'Both voices are ones MiniMax-H3 made up, not their kept voices: this ComfyUI doesn’t have MiniMax-H3’s voice-reference nodes (MiniMaxH3ReferenceToVideo, MiniMaxH3AddGuide). Update ComfyUI, then make the clip again.',
    ]);
  });

  it('nothing to say: the reference nodes there, no kept voice, no line, or the node list unread', async () => {
    const ready = await queueClip({
      params: { videoVoiceClip: 'clip.mp4' },
      nodeTypes: await allH3Types(),
    });
    assert.ok(ready.types.includes('MiniMaxH3ReferenceToVideo'));
    assert.equal(ready.result.queueNotes, undefined);
    const noVoice = await queueClip({ params: {}, nodeTypes: without(await allH3Types(), REF, GUIDE) });
    assert.equal(noVoice.result.queueNotes, undefined);
    const noLine = await queueClip({
      prompt: 'She pours two coffees at the counter.',
      params: { videoSpeech: undefined, videoVoiceClip: 'clip.mp4' },
      nodeTypes: without(await allH3Types(), REF, GUIDE),
    });
    assert.equal(noLine.result.queueNotes, undefined);
  });

  it('a line made only of sounds: no recording is sent even with the nodes (#280), so nothing to say', async () => {
    const { result, types } = await queueClip({
      prompt: 'She leans in. She says clearly, "Haaah..." Her lips move with every word.',
      params: { videoVoiceClip: 'clip.mp4', videoVoiceSample: 'sample.wav' },
      nodeTypes: without(await allH3Types(), REF, GUIDE),
    });
    assert.equal(result.ok, true, JSON.stringify(result).slice(0, 600));
    assert.ok(!types.includes('MiniMaxH3ReferenceToVideo'));
    assert.equal(result.queueNotes, undefined);
  });
});

describe('h3VoiceFallbackNote', () => {
  it('only for an H3 graph off the reference model, a line, a voice sent, and nodes known missing', async () => {
    const { h3VoiceFallbackNote } = await import('../engine/h3-renderer');
    const plain = { '1': { class_type: 'MiniMaxH3ImageToVideo' } };
    const ref = { ...plain, '2': { class_type: 'MiniMaxH3ReferenceToVideo' } };
    const voice = { videoSpeech: 'on', videoVoiceSample: 'sample.wav' };
    assert.match(h3VoiceFallbackNote(plain, voice, new Set(H3_PLAIN)) ?? '', /^The voice is one MiniMax-H3 made up, not the kept voice:/);
    assert.equal(h3VoiceFallbackNote(ref, voice, new Set(H3_PLAIN)), null);
    assert.equal(h3VoiceFallbackNote(plain, voice, null), null);
    assert.equal(
      h3VoiceFallbackNote(plain, voice, new Set([...H3_PLAIN, 'MiniMaxH3ReferenceToVideo', 'MiniMaxH3AddGuide'])),
      null
    );
    assert.equal(h3VoiceFallbackNote({ '1': { class_type: 'KSampler' } }, voice, new Set()), null);
    assert.equal(h3VoiceFallbackNote(plain, { ...voice, videoSpeech: undefined }, new Set()), null);
    assert.equal(h3VoiceFallbackNote(plain, { videoSpeech: 'on' }, new Set()), null);
    assert.equal(
      h3VoiceFallbackNote(plain, { videoSpeech: 'on', videoConversation: 'woman|man' }, new Set()),
      null,
      'a conversation with no kept voices: nothing dropped'
    );
    // Parsed as config.ts parses it: "woman|" is two names (one empty), a conversation all the same.
    assert.match(
      h3VoiceFallbackNote(
        plain,
        { videoSpeech: 'on', videoConversation: 'woman|', videoVoiceClip: 'her.mp4' },
        new Set()
      ) ?? '',
      /^Both voices/
    );
    // Three names isn't a conversation config.ts makes, nor a one-speaker clip: no note.
    assert.equal(
      h3VoiceFallbackNote(
        plain,
        { videoSpeech: 'on', videoConversation: 'a|b|c', videoVoiceClip: 'her.mp4' },
        new Set()
      ),
      null
    );
    // A sound line in the plain model's dialogue syntax: no recording would have gone either.
    const sound = { '1': { class_type: 'MiniMaxH3ImageToVideo', inputs: { prompt: 'At 00:00.500 she, on-screen, says clearly <d>[English] Mmm...</d>' } } };
    assert.equal(h3VoiceFallbackNote(sound, voice, new Set()), null);
  });
});
