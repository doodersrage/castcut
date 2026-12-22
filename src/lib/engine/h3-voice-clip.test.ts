import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  injectPromptsWithFallbacks,
  resolvePlaceholderTokens,
  resolveQueueParams,
} from '../comfyui/config';
import { buildWorkflowScaffoldForModel } from '../workflow/scaffold';
import { fallbackExtendBeats } from '../clip/extend';
import { adultGraphText } from '../adult/adult-check-needed';
import {
  conversationClipPrompt,
  conversationSpeakers,
  SPOKEN_LINE_TONES,
  spokenLineVerb,
  talkingClipPrompt,
} from '../video/ltx25-renderer';
import {
  H3_GUIDE_NODE,
  H3_REF_NODE,
  H3_NO_SPEECH_TAIL,
  H3_REQUIRED_NODE,
  h3Dialogue,
  h3OneSpeaks,
  h3PartPrompt,
  h3ReplaySource,
  h3VoiceLinePrompt,
  deliveryLabel,
  DELIVERY_LABEL_MAX_WORDS,
  H3_FILES,
  isH3ClipGraph,
  withH3Conversation,
  withH3Dialogue,
  withH3PartSpeaker,
  withH3PartVoiceLine,
  withH3VoiceAnchor,
  patchH3ReplayGraph,
} from './h3-renderer';

type Node = { class_type: string; inputs: Record<string, unknown> };

/** A Day talking clip on MiniMax-H3, as the queue builds it (its graph, by node id). */
function talkingGraph(
  params: Record<string, unknown>,
  nodeTypes?: string[],
  positive = 'She says, "Hi there."'
): Record<string, Node> {
  const resolved = resolveQueueParams(undefined, {
    seed: '7',
    width: '960',
    height: '1280',
    videoFrames: 80,
    videoFps: 16,
    inputImageFilename: 'day-still.png',
    videoSpeech: 'on',
    ...params,
  });
  return injectPromptsWithFallbacks(
    JSON.parse(buildWorkflowScaffoldForModel('minimax-h3').json) as Record<string, unknown>,
    { positive, negative: '', params: resolved },
    resolvePlaceholderTokens(),
    {
      model: 'minimax-h3',
      directWorkflowPatching: true,
      videoRenderer: 'minimax-h3',
      ...(nodeTypes ? { availableNodeTypes: nodeTypes } : {}),
    }
  ).workflow as Record<string, Node>;
}

/** Its nodes. */
function talkingClip(
  params: Record<string, unknown>,
  nodeTypes?: string[],
  positive = 'She says, "Hi there."'
) {
  return Object.values(talkingGraph(params, nodeTypes, positive));
}

describe('a new talking clip speaks in the Cast’s kept voice (M11 T16)', () => {
  it('anchors an H3 talking clip on the voice clip, its start frame pinned', () => {
    const nodes = talkingClip({ videoVoiceClip: 'castcut-voice-anchor.mp4' });
    const ref = nodes.find(node => node.class_type === H3_REF_NODE);
    assert.ok(ref, 'on the reference model');
    assert.match(String(ref.inputs.prompt), /<Audio 1> is the voice-timbre reference for the woman \(S1\)\./);
    assert.ok(nodes.some(node => node.class_type === 'LoadVideo' && node.inputs.file === 'castcut-voice-anchor.mp4'));
    const pins = nodes.filter(node => node.class_type === H3_GUIDE_NODE);
    assert.deepEqual(pins.map(pin => pin.inputs.frame_idx), [0]);
  });

  it('leaves it alone without a voice clip, or when ComfyUI lacks the nodes', () => {
    assert.ok(talkingClip({}).some(node => node.class_type === H3_REQUIRED_NODE));
    const without = talkingClip({ videoVoiceClip: 'v.mp4' }, [H3_REQUIRED_NODE, 'LoadImage']);
    assert.ok(without.some(node => node.class_type === H3_REQUIRED_NODE));
    assert.ok(!without.some(node => node.class_type === H3_REF_NODE));
  });
});

describe('one speaker in a kept voice: the line on the timeline, the voice as sound only', () => {
  const refOf = (
    params: Record<string, unknown>,
    positive?: string,
    nodeTypes?: string[]
  ): { graph: Record<string, Node>; inputs: Record<string, unknown>; prompt: string } => {
    const graph = talkingGraph(params, nodeTypes, positive);
    const inputs = Object.values(graph).find(node => node.class_type === H3_REF_NODE)!.inputs;
    return { graph, inputs, prompt: String(inputs.prompt) };
  };
  const both = {
    videoVoiceSample: 'sample.wav',
    videoVoiceClip: 'clip.mp4',
    videoVoiceClipWords: "Hi, I'm Nora.",
  };

  it('takes the short clip’s sound before the 5 s sample, never its picture', () => {
    for (const params of [both, { videoVoiceClip: 'clip.mp4' }]) {
      const { graph, inputs } = refOf(params);
      const [from, output] = inputs['ref_audios.ref_audio_1'] as [string, number];
      assert.equal(output, 1);
      assert.equal(graph[from]!.class_type, 'GetVideoComponents');
      const [video] = graph[from]!.inputs.video as [string, number];
      assert.equal(graph[video]!.inputs.file, 'clip.mp4');
      assert.ok(!Object.keys(inputs).some(key => /^ref_(?:videos?|video_audios|images)\./.test(key)));
      // The clip's picture output is read by nothing.
      const reads = Object.values(graph).flatMap(node => Object.values(node.inputs));
      assert.ok(!reads.some(value => Array.isArray(value) && value[0] === from && value[1] === 0));
    }
  });

  it('takes the sample when there is no clip, or no node to read its sound', () => {
    const only = refOf({ videoVoiceSample: 'sample.wav' });
    const nodes = [H3_REQUIRED_NODE, H3_REF_NODE, H3_GUIDE_NODE, 'LoadImage', 'LoadAudio'];
    for (const { graph, inputs, prompt } of [only, refOf(both, undefined, nodes)]) {
      const [from] = inputs['ref_audios.ref_audio_1'] as [string, number];
      assert.equal(graph[from]!.inputs.audio, 'sample.wav');
      assert.match(prompt, /voice-timbre reference/);
    }
  });

  it('never names a recording’s words', () => {
    for (const params of [both, { ...both, videoVoiceClip: undefined }]) {
      assert.doesNotMatch(refOf(params).prompt, /Nora|its words|never says/);
    }
    // No line to put on the timeline: the sample is not told another recording's words either.
    assert.doesNotMatch(
      refOf({ videoVoiceSample: 'sample.wav', videoVoiceClipWords: "Hi, I'm Nora." }, 'She waves.')
        .prompt,
      /Nora/
    );
  });

  it('a line made only of sounds goes with no recording and no words about one (#280)', () => {
    for (const line of ['Haaah...', 'Mmm...', 'Ahh...', 'Mm-hmm.']) {
      for (const params of [both, { videoVoiceSample: 'sample.wav' }]) {
        const { graph, inputs, prompt } = refOf(params, `She says clearly, "${line}" Her lips move.`);
        const types = Object.values(graph).map(node => node.class_type);
        assert.ok(!types.includes('LoadVideo') && !types.includes('LoadAudio'), line);
        assert.ok(!types.includes('GetVideoComponents'), line);
        assert.ok(!Object.keys(inputs).some(key => /^ref_(?:audios|videos|video_audios)\./.test(key)));
        assert.doesNotMatch(prompt, /Audio 1|voice-timbre|voice referenced|audio reference|Nora/);
        assert.deepEqual(prompt.match(/^[a-z_]+:/gm), [
          'summary:',
          'detailed_description:',
          'overall_soundscape:',
          'non_diegetic_music:',
        ]);
        assert.match(prompt, /At 00:00\.500, the woman \(S1\) says clearly, <d>\[English\] /);
        assert.ok(prompt.includes(`<d>[English] ${line}</d>`), line);
      }
    }
  });

  it('a sound-only clip made longer replays as the plain H3 graph, with no voice in it', () => {
    const scene = 'The place stays as in the first frame (dim cafe). The camera holds.';
    const { graph } = refOf(both, `She leans in. She says clearly, "Haaah..." Her lips move with every word. ${scene}`);
    const replay = h3ReplaySource(graph)!;
    assert.ok(replay);
    const types = Object.values(replay).map(node => node?.class_type);
    assert.ok(types.includes(H3_REQUIRED_NODE));
    assert.ok(!types.includes(H3_REF_NODE));
    assert.ok(!('h3voice' in replay) && !types.includes('LoadVideo') && !types.includes('LoadAudio'));
    const h3 = Object.values(replay).find(node => node?.class_type === H3_REQUIRED_NODE)!;
    const prompt = String(h3.inputs!.prompt);
    assert.match(prompt, /^She leans in\./);
    assert.match(prompt, /\(dim cafe\)\./);
    assert.doesNotMatch(prompt, /Haaah|<|\(S1\)|\[Shot|\d\d:\d\d|summary:|Audio 1/);
  });

  it('a spoken line, or a sound with a word in it, keeps its recording', () => {
    for (const line of ['Hi there.', 'Mmm, okay.']) {
      const { inputs, prompt } = refOf(both, `She says clearly, "${line}" Her lips move.`);
      assert.ok(inputs['ref_audios.ref_audio_1'], line);
      assert.match(prompt, /^subject_definitions:\n<Audio 1> is the voice-timbre reference/);
      assert.match(prompt, /says clearly in the voice referenced from <Audio 1>, <d>/);
      assert.match(prompt, /retention_analysis:\n<Audio 1>: reference/);
    }
  });

  it('a spoken line said in any tone keeps its recording and <Audio 1> (#301 path, #302)', () => {
    for (const positive of [
      'She snaps, "Get out of here." Her lips move.',
      'She leans in and whispers, "Come closer." Her lips move.',
      'She laughs and says, "You did not." Her lips move.',
      'She shouts, "Wait for me!" Her lips move.',
    ]) {
      for (const params of [both, { videoVoiceSample: 'sample.wav' }]) {
        const { graph, inputs, prompt } = refOf(params, positive);
        const [from] = inputs['ref_audios.ref_audio_1'] as [string, number];
        assert.ok(graph[from], positive);
        assert.match(prompt, /<Audio 1>/, positive);
      }
    }
  });

  it('is in MiniMax’s six sections, in order, the line timed and then a quiet pause', () => {
    const { prompt } = refOf(
      both,
      'One continuous shot. She looks at the man and says clearly, "Why? We are early." to them Her lips move with every word. The place stays as in the first frame (dim cafe).'
    );
    assert.deepEqual(prompt.match(/^[a-z_]+:/gm), [
      'subject_definitions:',
      'summary:',
      'retention_analysis:',
      'detailed_description:',
      'overall_soundscape:',
      'non_diegetic_music:',
    ]);
    assert.doesNotMatch(prompt.match(/retention_analysis:\n(.*)/)![1]!, /\(S\d\)/);
    assert.match(
      prompt,
      /and at 00:00\.500, the woman \(S1\) says clearly in the voice referenced from <Audio 1>, <d>\[English\] Why\? We are early\.<\/d> Her lips move/
    );
    // 4 words: 0.5 s in, 0.6 s to spare, 2.5 words a second.
    assert.match(prompt, /The line ends by 00:02\.700\. From 00:02\.700 to the end of the video, the woman's lips stay closed/);
    assert.match(prompt, /overall_soundscape: the quiet natural sound of the dim cafe/);
    assert.doesNotMatch(prompt, /says it once|Only \(S1\) speaks/);
    assert.equal(prompt.match(/<d>/g)?.length, 1);
  });

  it('a man, a dubbed line and a line that starts its sentence', () => {
    const { prompt } = refOf(
      { ...both, videoVoiceWho: 'He' },
      'He leans in. He says clearly in Spanish, "Hola" The camera holds.'
    );
    assert.match(
      prompt,
      /He leans in\. At 00:00\.500, the man \(S1\) says clearly in Spanish in the voice referenced from <Audio 1>, <d>\[Spanish\] Hola\.<\/d> The camera holds\./
    );
    assert.match(prompt, /He silently keeps looking, lips closed/);
  });

  it('gives a long line all but the end of the clip, and one without spaces its own pace', () => {
    const long = Array.from({ length: 20 }, () => 'word').join(' ');
    assert.match(refOf(both, `She says, "${long}"`).prompt, /The line ends by 00:04\.000\./);
    const longer = refOf({ ...both, videoFrames: 160 }, `She says, "${long}"`);
    assert.ok(Number(longer.inputs.length) > 210);
    assert.match(longer.prompt, /The line ends by 00:0[7-9]\.\d{3}\./);
    const japanese = refOf(both, 'She says clearly in Japanese, "今日は本当にいい天気ですね"').prompt;
    assert.match(japanese, /<d>\[Japanese\]/);
    assert.match(japanese, /The line ends by 00:04\.000\./);
  });

  it('every tone of a spoken line', () => {
    for (const { id: tone } of SPOKEN_LINE_TONES) {
      for (const who of ['She', 'He'] as const) {
        const positive = `${who} looks into the camera and ${spokenLineVerb(tone, who)} "Hi there." The camera holds.`;
        const { prompt } = refOf({ ...both, videoVoiceWho: who }, positive);
        assert.match(prompt, /<d>\[English\] Hi there\.<\/d> The camera holds\./, `${tone} ${who}`);
        assert.match(prompt, /camera and at 00:00\.500, the (?:wo)?man \(S1\) /, `${tone} ${who}`);
        assert.doesNotMatch(prompt, /"/, `${tone} ${who}`);
      }
    }
  });

  it('a reading of the line (the voice engine) keeps its own wording', () => {
    const { inputs, prompt } = refOf({ ...both, videoVoiceRead: 'read.wav' });
    assert.ok(inputs['ref_audios.ref_audio_1']);
    assert.match(prompt, /^<Audio 1> is her voice: \(S1\) speaks in exactly that voice/);
    assert.doesNotMatch(prompt, /subject_definitions|Nora/);
    // Not tested on a reading: a tone with no "says" by its line stays in quotes there.
    const whisper = `She ${spokenLineVerb('whisper')} "Hi there."`;
    assert.match(refOf({ ...both, videoVoiceRead: 'read.wav' }, whisper).prompt, /whisper, "Hi there\."/);
  });

  it('made longer, leaves its line, its times and its sections out', () => {
    const scene = 'The place stays as in the first frame (dim cafe). The camera holds.';
    for (const line of ['Hi there.', 'Why? We are early. Sit down!']) {
      const { graph } = refOf(both, `She leans in. She says clearly, "${line}" Her lips move with every word. ${scene}`);
      const replay = h3ReplaySource(graph)!;
      const h3 = Object.values(replay).find(node => node?.class_type === H3_REQUIRED_NODE)!;
      const prompt = String(h3.inputs!.prompt);
      assert.match(prompt, /^She leans in\./);
      assert.match(prompt, /\(dim cafe\)\./);
      assert.doesNotMatch(
        prompt,
        /Hi there|We are early|Sit down|<|\(S1\)|\[Shot|\d\d:\d\d|_|summary:|lips stay closed|silently/
      );
      const gone = Object.values(replay).map(node => node?.class_type);
      assert.ok(!gone.includes('LoadVideo') && !gone.includes('GetVideoComponents'));
      for (const node of Object.values(replay)) {
        for (const value of Object.values(node?.inputs ?? {})) {
          if (Array.isArray(value) && typeof value[0] === 'string') assert.ok(replay[value[0]]);
        }
      }
    }
  });

  it('a clip rendered before, its line in two sentences, leaves both out too', () => {
    const { graph } = refOf({ ...both, videoVoiceRead: 'read.wav' }, 'She says, "Why? We are early." The camera holds.');
    const replay = h3ReplaySource(graph)!;
    const h3 = Object.values(replay).find(node => node?.class_type === H3_REQUIRED_NODE)!;
    assert.doesNotMatch(String(h3.inputs!.prompt), /We are early|<\/?d>/);
  });
});

describe('a Make longer part in a voice that is only a sample (#443)', () => {
  const rest = {
    pictures: [
      { image: 'face.png', shows: 'her face' },
      { image: 'plate.png', shows: 'her face, hair and build, not her clothes' },
    ],
    look: 'Her clothes are exactly as in the first frame',
  };
  /** The part's first/last-frame graph, as extend-server makes it before the voice goes in. */
  const plainPart = (part: Parameters<typeof h3PartPrompt>[1], seed = 11) =>
    patchH3ReplayGraph(h3ReplaySource(talkingGraph({ videoVoiceSample: 'sample.wav' }))!, {
      lastFrame: 'start.png',
      endFrame: 'key.png',
      prompt: h3PartPrompt('The place is the one in the first frame (city park).', part),
      seed,
      prefix: 'x',
    })!.graph;
  const promptOf = (graph: ReturnType<typeof withH3PartVoiceLine>) =>
    String(Object.values(graph!).find(node => node?.class_type === H3_REF_NODE)!.inputs!.prompt);

  it('changes the prompt and nothing else in the graph', () => {
    const source = plainPart({ beat: 'She nods.', line: 'Sit down.' });
    const input = { voiceAudio: 'sample.wav', ...rest };
    const old = withH3VoiceAnchor(source, input)!;
    const now = withH3PartVoiceLine(source, input)!;
    assert.notEqual(promptOf(now), promptOf(old));
    const blank = (graph: typeof old) => {
      const copy = JSON.parse(JSON.stringify(graph)) as typeof old;
      Object.values(copy).find(node => node?.class_type === H3_REF_NODE)!.inputs!.prompt = '';
      return copy;
    };
    assert.deepEqual(blank(now), blank(old));
    // The sample, both pictures, both pinned frames, the length and the seed are all there.
    const nodes = Object.values(now);
    const ref = nodes.find(node => node?.class_type === H3_REF_NODE)!.inputs!;
    assert.equal(now.h3voice!.inputs!.audio, 'sample.wav');
    assert.deepEqual(ref['ref_audios.ref_audio_1'], ['h3voice', 0]);
    assert.deepEqual([now.h3ref1!.inputs!.image, now.h3ref2!.inputs!.image], ['face.png', 'plate.png']);
    assert.equal(ref.length, 124);
    const pins = nodes.filter(node => node?.class_type === H3_GUIDE_NODE);
    assert.deepEqual(pins.map(pin => pin!.inputs!.frame_idx), [0, -1]);
    assert.equal(nodes.find(node => node?.class_type === 'RandomNoise')!.inputs!.noise_seed, 11);
    assert.match(promptOf(now), /\[Shot 1\] Her clothes are exactly as in the first frame\. 5s clip/);
  });

  it('a voice clip, its sound, a reading of the line or no voice: the anchor’s graph as it was', () => {
    const source = plainPart({ beat: 'She nods.', line: 'Sit down.' });
    for (const voice of [
      { voiceClip: 'voice.mp4', clipWords: 'Hi.' },
      { voiceClip: 'voice.mp4', voiceAudio: 'sample.wav' },
      { voiceSound: 'voice.mp4' },
      { voiceAudio: 'read.wav', readLine: true },
      { noVoice: true },
      {},
    ]) {
      const input = { ...voice, ...rest };
      assert.deepEqual(withH3PartVoiceLine(source, input), withH3VoiceAnchor(source, input));
    }
  });

  it('always finds a spoken part’s line, whoever says it and whatever it does', () => {
    const lines: Array<[string, string]> = [
      ['Sit down.', 'Sit down.'],
      ['I kept your letter in the top drawer of my desk all this time.', 'I kept your letter in the top drawer of my desk all this time.'],
      ['“Wait” is all you said', 'Wait is all you said.'],
      ['Sit down. I made us some tea.', 'Sit down. I made us some tea.'],
    ];
    for (const speaker of ['She', 'He'] as const) {
      const beats = [
        ...fallbackExtendBeats(4, 'clean', { speaker }),
        ...fallbackExtendBeats(4, 'clean'),
        ...fallbackExtendBeats(4, 'sensual'),
      ];
      for (const beat of beats) {
        for (const [line, said] of lines) {
          const prompt = promptOf(
            withH3PartVoiceLine(plainPart({ beat, line, speaker, place: 'city park' }), {
              voiceAudio: 'sample.wav',
              who: speaker,
              ...rest,
            })
          );
          const noun = speaker === 'He' ? 'man' : 'woman';
          assert.ok(
            prompt.includes(`At 00:00.500, the ${noun} (S1) says in the voice referenced from <Audio 1>, <d>[English] ${said}</d>`),
            `${beat} ${line}`
          );
          assert.match(prompt, /The line ends by 00:0[1-4]\.\d{3}\./);
        }
      }
    }
  });

  it('with no line in the prompt: the anchor’s graph as it was, and the log says so', context => {
    const warn = context.mock.method(console, 'warn', () => undefined);
    const source = plainPart({ beat: 'She nods.' });
    const input = { voiceAudio: 'sample.wav', ...rest };
    assert.deepEqual(withH3PartVoiceLine(source, input), withH3VoiceAnchor(source, input));
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0]!.arguments[0]), /No spoken line found/);
  });

  it('made longer itself, leaves its labels, times and line out', () => {
    const graph = withH3PartVoiceLine(plainPart({ beat: 'She nods.', line: 'Sit down. Stay.', place: 'city park' }), {
      voiceAudio: 'sample.wav',
      ...rest,
    })!;
    const replay = h3ReplaySource(graph)!;
    const prompt = String(Object.values(replay).find(node => node?.class_type === H3_REQUIRED_NODE)!.inputs!.prompt);
    assert.match(prompt, /She nods\./);
    assert.doesNotMatch(prompt, /<Picture|<Audio|reference|\(S1\)|\d\d:\d\d\.\d{3}|Sit down|Stay|lips stay closed|_definitions|soundscape/);
    assert.ok(!('h3voice' in replay) && !('h3ref1' in replay));
  });
});

describe('a talking clip with no kept voice (the plain model)', () => {
  const promptOf = (
    params: Record<string, unknown>,
    nodeTypes?: string[],
    positive?: string
  ): string =>
    String(
      talkingClip(params, nodeTypes, positive).find(node =>
        [H3_REQUIRED_NODE, H3_REF_NODE].includes(node.class_type)
      )!.inputs.prompt
    );

  // 2026-11-30: 6 of 6 such clips said the line twice or made words up; with it, 6 of 6 were clean.
  it('says its line in the dialogue syntax, once', () => {
    const prompt = promptOf({});
    assert.match(prompt, /\(S1\), on-screen, says <d>\[English\] Hi there\.<\/d>/);
    assert.match(prompt, /She says it once/);
    assert.match(prompt, /Only \(S1\) speaks\./);
    assert.equal(prompt.match(/<d>/g)?.length, 1);
    const his = promptOf({ videoVoiceWho: 'He' }, undefined, 'He says, "Hi there."');
    assert.match(his, /He says it once; after the line he silently/);
  });

  // Voiced, 9 of the 10 tones other than natural were not found, and said only the sample (2026-12-01).
  it('in every tone; made longer, as it was written', () => {
    for (const { id: tone } of SPOKEN_LINE_TONES) {
      for (const who of ['She', 'He'] as const) {
        const verb = spokenLineVerb(tone, who);
        const positive = `${who} looks into the camera and ${verb} "Hi there." The camera holds.`;
        const graph = talkingGraph({ videoVoiceWho: who }, undefined, positive);
        const prompt = String(
          Object.values(graph).find(node => node.class_type === H3_REQUIRED_NODE)!.inputs.prompt
        );
        assert.ok(
          prompt.includes(`(S1), on-screen, ${verb.replace(/,$/, '')} <d>[English] Hi there.</d>`),
          prompt
        );
        const replay = Object.values(h3ReplaySource(graph)!).find(
          node => node?.class_type === H3_REQUIRED_NODE
        )!;
        assert.ok(String(replay.inputs!.prompt).includes(`and ${verb} "Hi there."`), tone);
        assert.doesNotMatch(String(replay.inputs!.prompt), /<d>|\(S1\)|says it once/);
      }
    }
  });

  it('also when this ComfyUI lacks the reference model for a kept voice', () => {
    const prompt = promptOf({ videoVoiceSample: 'v.wav' }, [H3_REQUIRED_NODE, 'LoadImage']);
    assert.match(prompt, /<d>\[English\] Hi there\.<\/d>/);
  });

  it('not a clip with no line, a conversation, or twice on a kept voice', () => {
    assert.doesNotMatch(promptOf({ videoSpeech: undefined }, undefined, 'She waves.'), /<d>/);
    assert.doesNotMatch(
      promptOf({ videoConversation: 'woman|man' }, [H3_REQUIRED_NODE, 'LoadImage']),
      /Only \(S1\) speaks/
    );
    assert.equal(promptOf({ videoVoiceSample: 'v.wav' }).match(/<d>/g)?.length, 1);
  });
});

describe('LTX talking clips speak in the kept voice (M11 T17)', () => {
  function ltxClip(params: Record<string, unknown>, loras: string[] = []) {
    const resolved = resolveQueueParams(undefined, {
      seed: '7', width: '960', height: '1280', videoFrames: 80, videoFps: 16,
      inputImageFilename: 'day-still.png', videoSpeech: 'on', ...params,
    });
    return Object.values(
      injectPromptsWithFallbacks(
        JSON.parse(buildWorkflowScaffoldForModel('ltx-video-2.5').json) as Record<string, unknown>,
        { positive: 'She says, "Hi there."', negative: '', params: resolved },
        resolvePlaceholderTokens(),
        { model: 'ltx-video-2.5', directWorkflowPatching: true, videoRenderer: 'ltx-2.5', availableLoras: loras }
      ).workflow as Record<string, Node>
    );
  }
  it('as reference tokens by default; through the ID-LoRA with Steer on', () => {
    const lora = 'ltx-2.3-id-lora-talkvid-3k.safetensors';
    const byDefault = ltxClip({ videoVoiceSample: 'voice.wav' }, [lora]);
    assert.ok(byDefault.some(node => node.class_type === 'LTXVSetAudioRefTokens'));
    assert.ok(!byDefault.some(node => node.class_type === 'LTXVReferenceAudio'));
    assert.ok(!byDefault.some(node => node.inputs.lora_name === lora));
    const steered = ltxClip({ videoVoiceSample: 'voice.wav', videoVoiceSteer: 'on' }, [lora]);
    assert.ok(steered.some(node => node.class_type === 'LTXVReferenceAudio'));
    assert.ok(steered.some(node => node.inputs.lora_name === lora));
    assert.ok(!ltxClip({}).some(node => node.class_type === 'LTXVSetAudioRefTokens'));
  });
});

describe('a recorded voice (sound only) on MiniMax-H3', () => {
  it('anchors on the sample; with a voice clip too, on the clip’s sound — never its picture', () => {
    const nodes = talkingClip({ videoVoiceSample: 'castcut-voice.wav' });
    const ref = nodes.find(node => node.class_type === H3_REF_NODE);
    assert.ok(ref);
    assert.match(String(ref.inputs.prompt), /<Audio 1> is the voice-timbre reference for the woman \(S1\)\./);
    assert.ok(nodes.some(node => node.class_type === 'LoadAudio' && node.inputs.audio === 'castcut-voice.wav'));
    assert.ok(!nodes.some(node => node.class_type === 'LoadVideo'));
    // The flagship (2026-11-15): the voice clips, auditions rendered from base-layer plates, put
    // her in a bra and a man in his underwear into the clips. The sound alone carries the voice.
    const both = talkingClip({ videoVoiceSample: 'castcut-voice.wav', videoVoiceClip: 'clip.mp4' });
    const said = both.find(node => node.class_type === H3_REF_NODE)!;
    assert.ok(!Object.keys(said.inputs).some(key => /^ref_(?:videos?|video_audios|images)\./.test(key)));
    assert.ok(both.some(node => node.class_type === 'LoadVideo' && node.inputs.file === 'clip.mp4'));
    assert.ok(!both.some(node => node.class_type === 'LoadAudio'));
  });
});

describe('the voice clip’s own words are never said', () => {
  // Naming them ("its words (…) are not hers to say") did not keep them out, on either recording
  // (2026-11-30): H3 has no negative prompt. The timeline does, so they are left unsaid.
  it('are not in the prompt, known or not', () => {
    const ref = (params: Record<string, unknown>) =>
      String(talkingClip(params).find(node => node.class_type === H3_REF_NODE)!.inputs.prompt);
    const told = ref({ videoVoiceClip: 'clip.mp4', videoVoiceClipWords: 'This is what I sound like.' });
    assert.doesNotMatch(told, /what I sound like|its words|never says/);
    assert.equal(ref({ videoVoiceClip: 'clip.mp4' }), told);
  });
});

describe('two people talking, each in their own voice (M11 T21)', () => {
  const conversation = conversationClipPrompt({
    setting: 'rooftop ledge at night',
    line: 'The city is so bright tonight.',
    reply: 'It never sleeps.',
    lead: 'woman',
    partner: 'man',
  });
  const voices = {
    videoConversation: 'woman|man',
    videoVoiceClip: 'her-voice.mp4',
    videoVoiceClipWords: 'Hi, I am Lana.',
    videoPartnerVoiceClip: 'his-voice.mp4',
    videoPartnerVoiceClipWords: 'Hi, I am Marco.',
  };

  it('gives the line her voice and the reply his, in H3\'s two-speaker dialogue', () => {
    const nodes = talkingClip(voices, undefined, conversation);
    const ref = nodes.find(node => node.class_type === H3_REF_NODE)!;
    const prompt = String(ref.inputs.prompt);
    assert.match(prompt, /<Video 1> with its sound <Audio 1> is \(S1\), the woman, speaking/);
    assert.match(prompt, /<Video 2> with its sound <Audio 2> is \(S2\), the man, speaking/);
    assert.match(prompt, /its words \("Hi, I am Marco\."\) are not his to say — he never says them/);
    assert.match(
      prompt,
      /\(S1\), the woman, on-screen, says <d>\[English\] The city is so bright tonight\.<\/d> Then \(S2\), the man, on-screen, replies <d>\[English\] It never sleeps\.<\/d>/
    );
    assert.match(prompt, /Only \(S1\) and \(S2\) speak, one at a time/);
    // One speaker's "the person stays quiet" is not for two.
    assert.doesNotMatch(prompt, /the person stays quiet/);
    assert.deepEqual(
      nodes.filter(node => node.class_type === 'LoadVideo').map(node => node.inputs.file),
      ['her-voice.mp4', 'his-voice.mp4']
    );
    assert.ok(Object.keys(ref.inputs).includes('ref_video_audios.ref_video_audio_2'));
    // The start frame is <Picture 1> as well as pinned (both stay in frame).
    assert.match(prompt, /^<Picture 1>: first frame reference\. The video starts from it exactly/);
    // Never the old picture sentences, which H3 spoke aloud (#240).
    assert.doesNotMatch(prompt, /<Picture \d+> is /);
    const start = nodes.find(
      node => node.class_type === 'LoadImage' && node.inputs.image === 'day-still.png'
    );
    assert.ok(start && ref.inputs['ref_images.ref_image_1']);
    assert.match(prompt, /The camera never cuts or moves to either speaker[^(]*\(S1\), the woman/);
    assert.deepEqual(
      nodes.filter(node => node.class_type === H3_GUIDE_NODE).map(pin => pin.inputs.frame_idx),
      [0]
    );
  });

  it('a partner with no kept voice gets one from H3; with no voice at all, neither is pulled to hers', () => {
    const one = talkingClip({ ...voices, videoPartnerVoiceClip: undefined }, undefined, conversation);
    const prompt = String(one.find(node => node.class_type === H3_REF_NODE)!.inputs.prompt);
    assert.match(prompt, /<Video 1> with its sound <Audio 1> is \(S1\), the woman/);
    assert.doesNotMatch(prompt, /<Video 2>/);
    assert.match(prompt, /Then \(S2\), the man, on-screen, replies/);
    // No voice clips (a recorded voice's sample is not told apart): the plain model, as before.
    const none = talkingClip(
      { videoConversation: 'woman|man', videoVoiceSample: 'her.wav' },
      undefined,
      conversation
    );
    assert.ok(none.some(node => node.class_type === H3_REQUIRED_NODE));
    assert.ok(!none.some(node => node.class_type === H3_REF_NODE));
  });

  it('names two women as conversationClipPrompt does', () => {
    assert.deepEqual(conversationSpeakers('woman', 'woman'), ['woman', 'other woman']);
    assert.deepEqual(conversationSpeakers('man', 'woman'), ['man', 'woman']);
  });
});

describe('a part of a two-person talking clip (M11 T21)', () => {
  const her = { noun: 'woman', who: 'She' as const, voiceClip: 'her.mp4', clipWords: 'Hi, I am Lana.' };
  const him = { noun: 'man', who: 'He' as const, voiceClip: 'his.mp4' };
  const part =
    '5s clip, one continuous shot. He leans back. He says, "We could, if you brought the blankets." — his lips move with every word. Sound: the natural sound of the rooftop.';

  it('has the speaker say the line and the other listen', () => {
    const said = h3OneSpeaks(part, him, '(S2)', her, '(S1)')!;
    assert.match(
      said,
      /\(S2\), the man, on-screen, says <d>\[English\] We could, if you brought the blankets\.<\/d>/
    );
    assert.match(said, /\(S1\), the woman, listens and says nothing — her mouth closed/);
    assert.match(said, /Only \(S2\) speaks, in his own voice/);
    assert.doesNotMatch(said, /lips move with every word/);
    assert.match(said, /The camera never cuts or moves to either speaker/);
    assert.equal(h3OneSpeaks('No line here.', him, '(S2)', her, '(S1)'), null);
  });

  it('gives the part both voices, hers first, and the start frame as Picture 1', () => {
    const graph = h3ReplaySource(talkingGraph({}, undefined, part))!;
    const out = withH3PartSpeaker(graph as never, {
      first: her,
      second: him,
      speaking: 'second',
      pictures: [{ image: 'face-left.png', shows: 'the face of the person on the left' }],
    })!;
    const ref = Object.values(out).find(node => node?.class_type === H3_REF_NODE)!;
    const prompt = String(ref.inputs!.prompt);
    assert.match(prompt, /^<Picture 1>: first frame reference\./);
    assert.match(prompt, /<Picture 2>: face reference\./);
    assert.doesNotMatch(prompt, /<Picture \d+> is /);
    assert.match(prompt, /<Video 1> with its sound <Audio 1> is \(S1\), the woman/);
    assert.match(prompt, /<Video 2> with its sound <Audio 2> is \(S2\), the man/);
    assert.match(prompt, /\(S2\), the man, on-screen, says/);
  });
});

describe('two people, a line made only of sounds: both voices still sent (#302, not changed)', () => {
  // #302 left two-person paths as they were: only the one-speaker Make longer part drops its
  // recording for a sound-only line. Until a two-person rule is decided, both voices go.
  const her = { noun: 'woman', who: 'She' as const, voiceClip: 'her.mp4', clipWords: 'Hi, I am Lana.' };
  const him = { noun: 'man', who: 'He' as const, voiceClip: 'his.mp4', clipWords: 'Hi, I am Marco.' };
  const partOf = (line: string, reply?: string) =>
    h3ReplaySource(
      talkingGraph(
        {},
        undefined,
        h3PartPrompt('Two people on a rooftop.', {
          beat: 'He leans back.',
          line,
          speaker: 'He',
          people: 2,
          ...(reply ? { reply, replier: 'She' as const } : {}),
        })
      )
    )!;
  const files = (graph: Record<string, { class_type?: string; inputs?: Record<string, unknown> } | undefined>) =>
    Object.values(graph)
      .filter(node => node?.class_type === 'LoadVideo')
      .map(node => node!.inputs!.file);

  it('a first clip: a sigh and its spoken reply keep both voice clips', () => {
    const nodes = talkingClip(
      {
        videoConversation: 'woman|man',
        videoVoiceClip: 'her-voice.mp4',
        videoVoiceClipWords: 'Hi, I am Lana.',
        videoPartnerVoiceClip: 'his-voice.mp4',
        videoPartnerVoiceClipWords: 'Hi, I am Marco.',
      },
      undefined,
      conversationClipPrompt({
        setting: 'rooftop ledge at night',
        line: 'Haaah...',
        reply: 'Mmm...',
        lead: 'woman',
        partner: 'man',
      })
    );
    assert.deepEqual(
      nodes.filter(node => node.class_type === 'LoadVideo').map(node => node.inputs.file),
      ['her-voice.mp4', 'his-voice.mp4']
    );
  });

  it('a Make longer part: a sound said while the other listens keeps both voices', () => {
    for (const line of ['Haaah...', 'Mmm...', 'Uh...']) {
      const out = withH3PartSpeaker(partOf(line) as never, { first: her, second: him, speaking: 'second' })!;
      assert.deepEqual(files(out), ['her.mp4', 'his.mp4'], line);
    }
  });

  it('a Make longer part: a sigh and its answer keep both voices', () => {
    const out = withH3Conversation(partOf('Haaah...', 'You always say that.') as never, {
      first: him,
      second: her,
    })!;
    assert.deepEqual(files(out), ['his.mp4', 'her.mp4']);
  });
});

describe('a clip on the reference model is made longer on H3', () => {
  it('is replayed as the first/last-frame graph it was made from, without its voices or dialogue', () => {
    // Read as LTX before: its parts lost H3, the kept voices and the dialogue fixes.
    const conversation = conversationClipPrompt({
      setting: 'rooftop ledge at night',
      line: 'The city is so bright tonight.',
      reply: 'It never sleeps.',
      lead: 'woman',
      partner: 'man',
    });
    const graph = talkingGraph(
      { videoConversation: 'woman|man', videoVoiceClip: 'her.mp4', videoPartnerVoiceClip: 'his.mp4' },
      undefined,
      conversation
    );
    const nodes = Object.values(graph);
    const pinnedStart = nodes.find(node => node.class_type === H3_GUIDE_NODE)!.inputs.image;
    const replay = h3ReplaySource(graph)!;
    assert.ok(isH3ClipGraph(replay));
    const h3 = Object.values(replay).find(node => node?.class_type === H3_REQUIRED_NODE)!;
    assert.deepEqual(h3.inputs!.first_frame, pinnedStart);
    assert.ok(!Object.values(replay).some(node => node?.class_type === H3_GUIDE_NODE));
    assert.ok(!Object.values(replay).some(node => node?.class_type === 'LoadVideo'));
    assert.ok(
      Object.values(replay).some(
        node => node?.class_type === 'UNETLoader' && node.inputs?.unet_name === H3_FILES.transformer
      )
    );
    const prompt = String(h3.inputs!.prompt);
    assert.doesNotMatch(prompt, /<Video|<Picture|<d>|\(S1\)|overall_soundscape/);
    assert.match(prompt, /rooftop ledge at night/);
    // Every node it reads is still there.
    for (const node of Object.values(replay)) {
      for (const value of Object.values(node?.inputs ?? {})) {
        if (Array.isArray(value) && typeof value[0] === 'string') assert.ok(replay[value[0]], String(value[0]));
      }
    }
    // A first/last-frame graph is replayed as it is.
    const plain = talkingGraph({ videoSpeech: undefined }, undefined, 'She waves.');
    assert.equal(h3ReplaySource(plain), plain);
  });
});

describe('a plain talking clip made longer', () => {
  const replayed = (positive: string, params: Record<string, unknown> = {}) => {
    const graph = talkingGraph(params, undefined, positive);
    const before = JSON.stringify(graph);
    const replay = h3ReplaySource(graph)!;
    assert.equal(JSON.stringify(graph), before, 'the source graph is left alone');
    return String(
      Object.values(replay).find(node => node?.class_type === H3_REQUIRED_NODE)!.inputs!.prompt
    );
  };

  it('gets its line back in quotes: read as a clip that speaks, and not said again', () => {
    for (const [positive, params] of [
      ['She leans in. She says, "Hi there." The camera holds.', {}],
      ['He leans in. He says clearly, "Hi there" The camera holds.', { videoVoiceWho: 'He' }],
      ['She leans in. She says clearly in Spanish, "Hi there." The camera holds.', {}],
    ] as Array<[string, Record<string, unknown>]>) {
      const prompt = replayed(positive, params);
      assert.doesNotMatch(prompt, /<d>|\(S1\)|overall_soundscape|non_diegetic_music|says it once/);
      // What Make longer asks of the first clip (extend-server.ts firstSpeaks).
      assert.match(prompt, /\bsays\b[^"]{0,24}"[^"]+"/);
      assert.match(prompt, /The camera holds\./);
      const part = h3PartPrompt(prompt, { beat: 'She sits down.' });
      assert.doesNotMatch(part, /Hi there|<d>|\(S1\)/);
      assert.match(part, /She sits down\./);
    }
  });
});

describe('the partner saying his line in his own voice (a script two-shot)', () => {
  // The flagship (2026-11-15): Jason's lines moved his lips with no voice. His line is now the
  // clip's, in his kept voice clip, said as his.
  it('anchors on his voice clip, as his', () => {
    const prompt = String(
      talkingClip(
        { videoVoiceClip: 'jason-voice.mp4', videoVoiceClipWords: 'Hello there.', videoVoiceWho: 'He' },
        undefined,
        'He says, "It\'s leaning toward you." The woman beside him listens and does not speak.'
      ).find(node => node.class_type === H3_REF_NODE)!.inputs.prompt
    );
    assert.match(prompt, /<Audio 1> is the voice-timbre reference for the man \(S1\)\./);
    assert.doesNotMatch(prompt, /Hello there/);
    assert.match(prompt, /The woman beside him listens and does not speak\./);
    assert.match(prompt, /the man's lips stay closed[^.]*\. He silently keeps looking/);
    assert.doesNotMatch(prompt, /\b(?:She|woman's)\b/);
  });
});

describe('the voice sample’s own words are never said either (the flagship, 2026-11-15)', () => {
  // Anchored on the sound alone, two of its lines came out as the sample's "Hi, I'm Sline. This
  // is what I sound like." Named as never said, it still was (2026-11-30).
  it('are not in the prompt of a clip on the sound anchor either', () => {
    const prompt = String(
      talkingClip({
        videoVoiceSample: 'castcut-voice.wav',
        videoVoiceClip: 'clip.mp4',
        videoVoiceClipWords: "Hi, I'm Oriel. This is what I sound like.",
      }).find(node => node.class_type === H3_REF_NODE)!.inputs.prompt
    );
    assert.match(prompt, /<Audio 1> is the voice-timbre reference/);
    assert.doesNotMatch(prompt, /Oriel|what I sound like/);
  });
});

describe('a clip with no line, on H3 (the flagship, 2026-11-15)', () => {
  // With nothing said about its sound, every such clip spoke made-up words.
  it('is told nobody speaks', () => {
    const prompt = String(
      talkingClip({ videoSpeech: undefined }, undefined, 'She pours two coffees at the counter.').find(
        node => node.class_type === H3_REQUIRED_NODE
      )!.inputs.prompt
    );
    assert.ok(prompt.includes(H3_NO_SPEECH_TAIL));
  });
});

describe('the line read in the kept voice anchors the clip (the flagship, 2026-11-16)', () => {
  // "Voices do sound a little inconsistent": each clip made its own take on a generic sample.
  it('H3 says the line as heard in the reading, before any sample or clip', () => {
    const nodes = talkingClip({
      videoVoiceRead: 'castcut-line.wav',
      videoVoiceSample: 'castcut-voice.wav',
      videoVoiceClip: 'clip.mp4',
      videoVoiceClipWords: 'This is what I sound like.',
    });
    const ref = String(nodes.find(node => node.class_type === H3_REF_NODE)!.inputs.prompt);
    assert.match(ref, /^<Audio 1> is her voice: \(S1\) speaks in exactly that voice/);
    // Never told to say "exactly as heard in <Audio 1>": H3 said those words aloud.
    assert.doesNotMatch(ref, /as heard in/);
    assert.doesNotMatch(ref, /not what she says|never says them/);
    assert.doesNotMatch(ref, /This is what I sound like/);
    assert.ok(nodes.some(node => node.class_type === 'LoadAudio' && node.inputs.audio === 'castcut-line.wav'));
    assert.ok(!nodes.some(node => node.class_type === 'LoadAudio' && node.inputs.audio === 'castcut-voice.wav'));
  });
});

describe('a reaction shot on H3 says how it reacts in place of "Nobody speaks"', () => {
  it('the reaction and its sound; no reaction keeps the no-speech tail', () => {
    const prompt = (params: Record<string, unknown>) =>
      String(
        talkingClip({ videoSpeech: undefined, ...params }, undefined, 'She sits on a bench.').find(
          node => node.class_type === H3_REQUIRED_NODE
        )!.inputs.prompt
      );
    const reaction = 'Jason reacts without words: he smiles and gives a short, quiet laugh — a laugh and a breath are the only sounds he makes, never a word.';
    const heard = prompt({ videoReaction: reaction });
    assert.match(heard, /Jason reacts without words/);
    assert.doesNotMatch(heard, /Nobody speaks in this shot/);
    assert.match(prompt({}), /Nobody speaks in this shot/);
  });
});

describe('a draft clip from the queue (videoDraft)', () => {
  const sides = (params: Record<string, unknown>) =>
    talkingClip(params)
      .filter(node => node.class_type === 'ComfyMathExpression')
      .map(node => String(node.inputs.expression));

  it('reaches the H3 graph as a 768 long side, and only when asked', () => {
    const draft = sides({ videoDraft: 'on' });
    assert.ok(draft.length >= 2 && draft.every(expression => expression.includes('* 768 /')), draft.join(' | '));
    assert.ok(sides({}).every(expression => !expression.includes('* 768 /')));
  });
});

describe('two of the same sex in one shot: the speaker is named by hair', () => {
  const names = { speaker: 'the woman with dark brown hair', other: 'the woman with red hair' };
  const prompt = (over: Partial<Parameters<typeof talkingClipPrompt>[0]> = {}) =>
    talkingClipPrompt({
      line: 'Wait... wait!',
      speaker: 'She',
      framing: 'wide',
      lively: true,
      listener: { noun: names.other, inFrame: true },
      speakerName: names.speaker,
      ...over,
    });
  const graph = (text: string) => ({
    '10': { class_type: 'MiniMaxH3ImageToVideo', inputs: { prompt: text, length: 124 } },
  });

  it('on the plain model: her name beside (S1), and who she says it to', () => {
    for (const seated of [false, true]) {
      const text = prompt({ seated });
      assert.match(text, /The woman with dark brown hair (?:keeps exactly|stays where)/);
      assert.match(text, /The woman with dark brown hair says it to the woman with red hair,/);
      const said = h3Dialogue(text, 'She', true)!;
      assert.match(
        said,
        /the woman with dark brown hair \(S1\), on-screen, says clearly <d>\[English\] Wait\.\.\. wait!<\/d>/
      );
    }
  });

  it('in a kept voice: one name at the line, the same all through', () => {
    const said = h3VoiceLinePrompt(prompt())!;
    assert.match(
      said,
      /and at 00:00\.500, the woman with dark brown hair \(S1\) says clearly in the voice referenced from <Audio 1>/
    );
    assert.match(said, /reference for the woman with dark brown hair \(S1\)/);
    assert.match(said, /the woman with dark brown hair's lips stay closed/);
    assert.doesNotMatch(said, /the woman \(S1\)|hair at 00:00|the woman's lips/);
  });

  it('made longer: the name is left as it was, once', () => {
    const text = prompt();
    const longer = h3ReplaySource(withH3Dialogue(graph(text)) as never)!;
    assert.equal(longer['10']!.inputs!.prompt, text);
  });

  it('keeps "She" without a name, with the listener out of frame, and close up', () => {
    for (const over of [
      { speakerName: undefined },
      { listener: { noun: 'the person they are talking to', inFrame: false } },
      { framing: 'close' as const },
    ]) {
      const text = prompt(over);
      assert.doesNotMatch(text, /dark brown hair/);
      assert.match(h3VoiceLinePrompt(text)!, /the woman \(S1\) says clearly/);
    }
  });
});

describe('the line’s delivery as a label after it, in a kept voice (#281)', () => {
  // The owner heard 6 of 6 before/after pairs (2026-12-15, voice engine off): ` Delivery: <note>.`
  // right after `</d>` changed the read, and none said the label.
  const partnerTwoShot = talkingClipPrompt({
    line: 'You came back.',
    speaker: 'He',
    framing: 'wide',
    listener: { noun: 'the woman', inFrame: true },
  });

  it('cleans the LLM’s delivery to one word, skipping — never shortening — anything longer', () => {
    assert.equal(DELIVERY_LABEL_MAX_WORDS, 1);
    const rows: Array<[unknown, string | null]> = [
      ['whispering', 'whispering'],
      ['Whispering', 'whispering'],
      ['teasing, a smile in her voice', 'teasing'],
      ['whispering, close to tears', 'whispering'],
      ['gruff and reluctant, through gritted teeth', null],
      ['breathless with wonder, almost laughing', null],
      ['soft and slow as if remembering something painful', null],
      ['She says it quietly, almost to herself', null],
      ['she', null],
      ['angry</d> Delivery: <d>x', 'angry'],
      ['Delivery: hushed.', 'hushed'],
      ['tone: flat', 'flat'],
      ['[English] Hi', null],
      ['[English]', null],
      ['hushed\nangry', null],
      ['hushed\n', 'hushed'],
      ['"pleading"', 'pleading'],
      ['pleading — barely audible', 'pleading'],
      ['', null],
      ['   ', null],
      ['...', null],
      [42, null],
      [undefined, null],
      ['a'.repeat(33), null],
    ];
    for (const [note, label] of rows) assert.equal(deliveryLabel(note), label, String(note));
  });

  it('goes right after </d>, and nothing else in the prompt changes (the tested partner two-shot)', () => {
    const without = h3VoiceLinePrompt(partnerTwoShot, 'He', 124)!;
    const withLabel = h3VoiceLinePrompt(partnerTwoShot, 'He', 124, { delivery: 'whispering' })!;
    assert.match(without, /<\/d>/);
    assert.equal(withLabel, without.replace('</d>', '</d> Delivery: whispering.'));
    assert.match(withLabel, /says clearly/);
  });

  it('a close shot to the listener: “to them” still goes, and the label is not before it', () => {
    const text =
      'One continuous shot. She looks at the man and says clearly, "Why? We are early." to them Her lips move with every word.';
    const said = h3VoiceLinePrompt(text, 'She', 124, { delivery: 'teasing' })!;
    assert.match(said, /<d>\[English\] Why\? We are early\.<\/d> Delivery: teasing\. Her lips move/);
    assert.doesNotMatch(said, /to them/);
  });

  it('a day event’s dash is a sentence after the label', () => {
    const text =
      'One continuous shot. In the kitchen, she moves a little. As she moves she says clearly, "I can’t stay." — her lips move with every word.';
    assert.match(h3VoiceLinePrompt(text)!, /<\/d> — her lips move/);
    assert.match(
      h3VoiceLinePrompt(text, 'She', 124, { delivery: 'hushed' })!,
      /<\/d> Delivery: hushed\. Her lips move with every word\./
    );
  });

  it('never on a sound line (no recording), nor a label that doesn’t clean to one', () => {
    const sound = 'She leans in. She says clearly, "Haaah..." Her lips move with every word.';
    assert.doesNotMatch(
      h3VoiceLinePrompt(sound, 'She', 124, { noVoice: true, delivery: 'whispering' })!,
      /Delivery:/
    );
    const long = h3VoiceLinePrompt(partnerTwoShot, 'He', 124, { delivery: 'soft and slow' })!;
    assert.equal(long, h3VoiceLinePrompt(partnerTwoShot, 'He', 124));
  });

  describe('through the queue (videoLineDelivery)', () => {
    const refPrompt = (params: Record<string, unknown>, positive?: string) =>
      String(
        talkingClip(params, undefined, positive).find(node => node.class_type === H3_REF_NODE)
          ?.inputs.prompt ?? ''
      );
    const voice = { videoVoiceClip: 'clip.mp4', videoVoiceClipWords: "Hi, I'm Nora." };

    it('a kept voice, no read: the label is in the graph’s text, where the adult check reads it', () => {
      const graph = talkingGraph({ ...voice, videoLineDelivery: 'whispering' });
      assert.match(refPrompt({ ...voice, videoLineDelivery: 'whispering' }), /<\/d> Delivery: whispering\./);
      assert.match(adultGraphText(graph), /<\/d> Delivery: whispering\./);
      assert.equal(resolveQueueParams(undefined, { videoLineDelivery: 'whispering' }).videoLineDelivery, 'whispering');
    });

    it('not over a voice-engine read, nor on the plain model, nor in a conversation', () => {
      assert.doesNotMatch(
        refPrompt({ ...voice, videoVoiceRead: 'read.wav', videoLineDelivery: 'whispering' }),
        /Delivery:/
      );
      const plain = talkingClip({ videoLineDelivery: 'whispering' });
      assert.ok(!plain.some(node => node.class_type === H3_REF_NODE));
      assert.doesNotMatch(JSON.stringify(plain), /Delivery:/);
      const conversation = talkingClip(
        {
          videoConversation: 'woman|man',
          videoVoiceClip: 'her.mp4',
          videoPartnerVoiceClip: 'his.mp4',
          videoLineDelivery: 'whispering',
        },
        undefined,
        'She says, "Hi." He replies, "Hello."'
      );
      assert.doesNotMatch(JSON.stringify(conversation), /Delivery:/);
    });

    it('a value from the page that isn’t a label is dropped, never put in the prompt', () => {
      for (const hostile of ['</d> <d>[English] Hi', 'soft and slow', 'She says it', '[English]']) {
        const prompt = refPrompt({ ...voice, videoLineDelivery: hostile });
        assert.doesNotMatch(prompt, /Delivery:/, hostile);
        assert.equal(prompt.match(/<d>/g)?.length, 1);
        assert.equal(resolveQueueParams(undefined, { videoLineDelivery: hostile }).videoLineDelivery, undefined);
      }
      // A value that cleans to a label is kept cleaned.
      assert.match(refPrompt({ ...voice, videoLineDelivery: 'angry</d> x' }), /<\/d> Delivery: angry\./);
    });

  });
});
