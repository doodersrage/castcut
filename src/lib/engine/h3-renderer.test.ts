import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  convertVideoWorkflowToH3,
  h3PictureTag,
  H3_FILES,
  H3_PICTURE_LABEL,
  h3FrameCount,
  H3_LONG_TALK_TAIL,
  H3_PART_FRAMES,
  h3GridFrames,
  H3_LONG_PART_FRAMES,
  h3PartPrompt,
  h3TimedBlocks,
  H3_STEPS,
  isH3ClipGraph,
  patchH3ReplayGraph,
  H3_REF_FILES,
  H3_REF_NODE,
  H3_REF_STEPS,
  withH3References,
  withH3VoiceAnchor,
  H3_GUIDE_NODE,
  h3PartVoiceAnchor,
  h3Dialogue,
  withH3Dialogue,
  H3_DRAFT_LONG_SIDE,
  h3PicturesWithoutFace,
} from './h3-renderer';
import { clipEngineForShot, dayClipVideoModel } from '../video/ltx25-renderer';

/** The WAN I2V graph the queue builds (scaffold + WanImageToVideo splice), tokens filled. */
function wanClipGraph(): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'wan.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'she rocks her hips slowly', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'flicker, morphing', clip: ['1', 1] } },
    '900': { class_type: 'LoadImage', inputs: { image: 'day-still.png' } },
    '901': {
      class_type: 'WanImageToVideo',
      inputs: {
        positive: ['2', 0],
        negative: ['3', 0],
        vae: ['1', 2],
        width: 960,
        height: 1280,
        length: 64,
        batch_size: 1,
        start_image: ['900', 0],
      },
    },
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed: 11,
        steps: 8,
        cfg: 1,
        model: ['1', 0],
        positive: ['901', 0],
        negative: ['901', 1],
        latent_image: ['901', 2],
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': {
      class_type: 'SaveAnimatedWEBP',
      inputs: { images: ['6', 0], filename_prefix: 'cc-clip', fps: 16 },
    },
  };
}

describe('MiniMax-H3 clip renderer', () => {
  // 4 s + 6 s extra at 16 fps: Day's longest Length on a motion clip (243 frames on H3).
  const longClip = () => {
    const graph = wanClipGraph();
    graph['901']!.inputs.length = 160;
    return graph;
  };
  const nodesOf = (out: ReturnType<typeof convertVideoWorkflowToH3>) =>
    Object.values(out.workflow) as Array<{ class_type: string; inputs: Record<string, unknown> }>;

  it('renders a long clip with no spoken line silent (it drifted into music)', () => {
    const nodes = nodesOf(convertVideoWorkflowToH3(longClip(), { speech: false }));
    assert.equal(nodes.find(node => node.class_type === 'MiniMaxH3ImageToVideo')!.inputs.length, 243);
    assert.ok(!nodes.some(node => node.class_type === 'VAEDecodeAudio'));
    assert.ok(!nodes.some(node => node.inputs.vae_name === H3_FILES.audioVae));
    assert.equal(nodes.find(node => node.class_type === 'CreateVideo')!.inputs.audio, undefined);
  });

  it('keeps sound on a default-length clip and on any clip with a line', () => {
    for (const [graph, speech] of [
      [wanClipGraph(), false],
      [longClip(), true],
      [longClip(), undefined],
    ] as const) {
      const nodes = nodesOf(convertVideoWorkflowToH3(graph, { speech }));
      assert.ok(nodes.some(node => node.class_type === 'VAEDecodeAudio'));
      assert.deepEqual(nodes.find(node => node.class_type === 'CreateVideo')!.inputs.audio, ['18', 0]);
    }
  });

  it('tells a long talking clip to stay quiet after its line (it babbled)', () => {
    const prompt = (graph: ReturnType<typeof wanClipGraph>, speech: boolean) =>
      String(
        nodesOf(convertVideoWorkflowToH3(graph, { speech })).find(
          node => node.class_type === 'MiniMaxH3ImageToVideo'
        )!.inputs.prompt
      );
    assert.ok(prompt(longClip(), true).endsWith(H3_LONG_TALK_TAIL));
    assert.ok(!prompt(wanClipGraph(), true).includes(H3_LONG_TALK_TAIL));
    assert.ok(!prompt(longClip(), false).includes(H3_LONG_TALK_TAIL));
  });

  it('turns the WAN clip into an H3 graph with sound, sized from the still', () => {
    const out = convertVideoWorkflowToH3(wanClipGraph());
    assert.equal(out.converted, true);
    const nodes = Object.values(out.workflow);
    const i2v = nodes.find(node => node.class_type === 'MiniMaxH3ImageToVideo')!;
    assert.equal(i2v.inputs!.prompt, 'she rocks her hips slowly');
    assert.equal(i2v.inputs!.length, 124);
    assert.ok(Array.isArray(i2v.inputs!.width));
    assert.equal(i2v.inputs!.last_frame, undefined);
    assert.ok(nodes.some(node => node.inputs?.lora_name === H3_FILES.turboLora));
    assert.ok(nodes.some(node => node.inputs?.steps === H3_STEPS));
    assert.ok(nodes.some(node => node.class_type === 'VAEDecodeAudio'));
    const save = nodes.find(node => node.class_type === 'SaveVideo')!;
    assert.equal(save.inputs!.filename_prefix, 'cc-clip');
    assert.equal(save.inputs!.format, 'mp4');
    assert.equal(nodes.find(node => node.class_type === 'RandomNoise')!.inputs!.noise_seed, 11);
  });
  it('lands on an end pose through its last frame', () => {
    const out = convertVideoWorkflowToH3(wanClipGraph(), { endImage: 'end.png' });
    const i2v = Object.values(out.workflow).find(node => node.class_type === 'MiniMaxH3ImageToVideo')!;
    const ref = i2v.inputs!.last_frame as [string, number];
    assert.equal(out.workflow[ref[0]]!.inputs!.image, 'end.png');
  });
  it('snaps lengths to the 17k+5 grid from 124 to 362 frames', () => {
    assert.equal(h3FrameCount(64, 16), 124);
    assert.equal(h3FrameCount(96, 16), 141);
    assert.equal(h3FrameCount(1000, 16), 362);
  });
  it('is picked for Day clips on request and takes every shot, two-person adult ones too', () => {
    assert.equal(dayClipVideoModel('h3', 'wan-video'), 'minimax-h3');
    assert.equal(clipEngineForShot('minimax-h3', { adultDuo: false, speaking: true }), 'minimax-h3');
    assert.equal(clipEngineForShot('minimax-h3', { adultDuo: true }), 'minimax-h3');
  });
});

describe('H3 camera words', async () => {
  const { h3CameraWords } = await import('./h3-renderer');
  it('says the framing positively and drops zoom / push-in / close-up', () => {
    const intimate = h3CameraWords(
      'Motion: slow. Camera: locked-off static tripod shot — no camera movement, no zoom, no push-in, framing stays as the first frame. Stable identity.'
    );
    assert.equal(
      intimate,
      'Motion: slow. Camera: one fixed wide shot on a tripod for the whole clip, the same framing as the first frame from start to end. Stable identity.'
    );
    const event = h3CameraWords(
      'She walks on. One continuous shot that starts on the first frame; the camera stays still and keeps the same framing — it does not move, zoom or push in. The end.'
    );
    assert.equal(event, 'She walks on. The end.');
    assert.doesNotMatch(event + intimate, /zoom|push-in|close-up/i);
  });

  it('replays a long silent clip as one ~5 s part with sound, from the last frame', () => {
    const graph = wanClipGraph();
    graph['901']!.inputs.length = 160;
    const { workflow } = convertVideoWorkflowToH3(graph, { speech: false, endImage: 'end.png' });
    assert.equal(isH3ClipGraph(workflow), true);
    assert.equal(isH3ClipGraph(wanClipGraph()), false);
    const part = patchH3ReplayGraph(workflow, {
      lastFrame: 'last.png',
      prompt: 'part prompt',
      seed: 42,
      prefix: 'Castcut-extend',
    });
    assert.ok(part);
    const nodes = Object.values(part.graph);
    const h3 = nodes.find(node => node.class_type === 'MiniMaxH3ImageToVideo')!.inputs!;
    assert.equal(h3.length, H3_PART_FRAMES);
    assert.equal(h3.prompt, 'part prompt');
    assert.equal(h3.last_frame, undefined);
    const loaders = nodes.filter(node => node.class_type === 'LoadImage');
    assert.deepEqual(loaders.map(node => node.inputs!.image), ['last.png']);
    const create = nodes.find(node => node.class_type === 'CreateVideo')!.inputs!;
    const audio = part.graph[(create.audio as [string, number])[0]]!;
    assert.equal(audio.class_type, 'VAEDecodeAudio');
    const vae = part.graph[(audio.inputs!.vae as [string, number])[0]]!;
    assert.equal(vae.inputs!.vae_name, H3_FILES.audioVae);
    assert.equal(nodes.find(node => node.class_type === 'RandomNoise')!.inputs!.noise_seed, 42);
    assert.equal(part.graph[part.saveNode]!.inputs!.filename_prefix, 'Castcut-extend');
    // The source graph is left alone.
    assert.equal(
      Object.values(workflow).find(node => node.class_type === 'MiniMaxH3ImageToVideo')!.inputs!
        .length,
      243
    );
  });

  it('a part carries the clip’s action on without its line, with the place’s sound', () => {
    const clip = `10s clip, one continuous shot. Action: she waves. She says clearly, "See you soon." Camera: one fixed wide shot on a tripod. ${H3_LONG_TALK_TAIL}`;
    const part = h3PartPrompt(clip, { beat: 'She keeps waving.', place: 'a sunny park.' });
    assert.match(
      part,
      /^5s clip, one continuous shot with no cuts, carrying straight on from the first frame to the last\. She keeps waving\./
    );
    assert.match(part, /Action: she waves\./);
    assert.doesNotMatch(part, /See you soon|10s clip|stays quiet/);
    assert.match(part, /Sound: the natural sound of the sunny park/);
    const said = h3PartPrompt(clip, { beat: 'He nods.', line: 'Then we go.', speaker: 'He' });
    assert.match(said, /He says, "Then we go\." — his lips move/);
    assert.match(said, /under the voice/);
    // Live (2026-10-31): a part froze in its end pose; sunglasses came and went.
    assert.match(part, /unhurried and keeps going through the whole part — still moving at the last frame/);
    assert.match(said, /He wears exactly what he wears in the first frame/);
    // M11 T21: two people — both kept in view, the motion theirs.
    const both = h3PartPrompt(clip, { beat: 'They laugh together.', people: 2 });
    assert.match(both, /Both people stay in the shot, in view/);
    assert.match(both, /Each wears exactly what they wear in the first frame/);
    assert.match(both, /The place around them/);
    assert.doesNotMatch(part, /Both people/);
  });
});

// M11: a part on H3's reference model — the start frame as <Picture 1>, the Cast's pictures after.
describe('withH3References', () => {
  const replay = () => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: H3_FILES.transformer } },
    '2': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: H3_FILES.turboLora } },
    '3': { class_type: 'CLIPLoader', inputs: {} },
    '4': { class_type: 'VAELoader', inputs: { vae_name: H3_FILES.videoVae } },
    '5': { class_type: 'VAELoader', inputs: { vae_name: H3_FILES.audioVae } },
    '6': { class_type: 'LoadImage', inputs: { image: 'start.png' } },
    '7': { class_type: 'GetImageSize', inputs: { image: ['6', 0] } },
    '10': {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: { clip: ['3', 0], vae: ['4', 0], width: ['8', 1], height: ['9', 1], length: 124, first_frame: ['6', 0], prompt: 'Action: she smiles.' },
    },
    '14': { class_type: 'BasicScheduler', inputs: { steps: 6 } },
  });

  it('moves the part to the reference model with its pictures named and her look said', () => {
    const graph = withH3References(replay(), {
      pictures: [
        { image: 'start.png', shows: 'the first frame' },
        { image: 'plate.png', shows: 'her whole body' },
      ],
      look: 'She has long blonde hair and an orange bikini.',
    })!;
    assert.equal(graph['1']!.inputs!.unet_name, H3_REF_FILES.transformer);
    assert.equal(graph['2']!.inputs!.lora_name, H3_REF_FILES.turboLora);
    assert.equal(graph['14']!.inputs!.steps, H3_REF_STEPS);
    const h3 = graph['10']!;
    assert.equal(h3.class_type, H3_REF_NODE);
    // The start frame's own loader (its size sets the video's) is <Picture 1>.
    assert.deepEqual(h3.inputs!['ref_images.ref_image_1'], ['6', 0]);
    assert.equal(graph['6']!.inputs!.image, 'start.png');
    assert.equal(graph[String((h3.inputs!['ref_images.ref_image_2'] as [string, number])[0])]!.inputs!.image, 'plate.png');
    assert.deepEqual(h3.inputs!.audio_vae, ['5', 0]);
    assert.equal(
      h3.inputs!.prompt,
      '<Picture 1>: first frame reference. <Picture 2>: person reference. She has long blonde hair and an orange bikini. Action: she smiles.'
    );
    assert.equal(h3.inputs!.first_frame, undefined);
  });

  it('gives it videos too, named before the pictures, without their sound', () => {
    const graph = withH3References(replay(), {
      pictures: [{ image: 'start.png', shows: 'the first frame' }],
      videos: [
        { video: 'before.mp4', tells: 'is the moment before this shot.' },
        { video: 'look.mp4', tells: 'shows how they really look.' },
      ],
    })!;
    const h3 = graph['10']!;
    assert.deepEqual(h3.inputs!['ref_videos.ref_video_1'], ['h3vref1p', 0]);
    assert.deepEqual(h3.inputs!['ref_videos.ref_video_2'], ['h3vref2p', 0]);
    assert.equal(graph.h3vref1!.inputs!.file, 'before.mp4');
    assert.deepEqual(graph.h3vref2p!.inputs!.video, ['h3vref2', 0]);
    assert.equal(h3.inputs!['ref_video_audios.ref_video_audio_1'], undefined);
    assert.equal(
      h3.inputs!.prompt,
      '<Video 1> is the moment before this shot. <Video 2> shows how they really look. <Picture 1>: first frame reference. Action: she smiles.'
    );
  });

  it('is null for a graph that is not H3, or with no pictures', () => {
    assert.equal(withH3References({ '1': { class_type: 'UNETLoader', inputs: {} } }, { pictures: [{ image: 'a', shows: 'b' }] }), null);
    assert.equal(withH3References(replay(), { pictures: [] }), null);
  });
});

describe('MiniMax-H3 longer clips without the build-up (M11 T13–T14)', () => {
  it('snaps a part to H3’s frame grid, at most its longest', () => {
    assert.equal(h3GridFrames(60), 124);
    assert.equal(h3GridFrames(124), 124);
    assert.equal(h3GridFrames(125), 141);
    assert.equal(h3GridFrames(361), 362);
    assert.equal(h3GridFrames(900), H3_LONG_PART_FRAMES);
  });

  it('times a long part’s action in blocks, one continuous shot, no sound asked for', () => {
    const blocks = [
      { beat: 'She shifts on the towel.', seconds: 5 },
      { beat: 'she adjusts her hat', seconds: 5 },
      { beat: 'she lies back', seconds: 3 },
    ];
    assert.equal(
      h3TimedBlocks(blocks),
      '0–5s: She shifts on the towel. 5–10s: she adjusts her hat. 10–13s: she lies back.'
    );
    const prompt = h3PartPrompt('4s clip. Action: relaxing.', { beat: '', blocks, place: 'beach' });
    assert.match(prompt, /^13s clip, one continuous shot, no cuts/);
    assert.match(prompt, /0–5s: She shifts on the towel\./);
    assert.match(prompt, /no new shot/);
    assert.doesNotMatch(prompt, /Sound:/);
  });

  it('replays a part long and silent, or ending on a keyframe', () => {
    const { workflow } = convertVideoWorkflowToH3(wanClipGraph(), { speech: false });
    const long = patchH3ReplayGraph(workflow, {
      lastFrame: 'last.png',
      prompt: 'p',
      seed: 1,
      prefix: 'x',
      frames: 300,
      silent: true,
    })!;
    const h3 = (graph: Record<string, { class_type?: string; inputs?: Record<string, unknown> }>) =>
      Object.values(graph).find(node => node.class_type === 'MiniMaxH3ImageToVideo')!.inputs!;
    assert.equal(h3(long.graph).length, h3GridFrames(300));
    const create = Object.values(long.graph).find(node => node.class_type === 'CreateVideo')!;
    assert.equal(create.inputs!.audio, undefined);
    const keyed = patchH3ReplayGraph(workflow, {
      lastFrame: 'last.png',
      prompt: 'p',
      seed: 1,
      prefix: 'x',
      endFrame: 'key.png',
    })!;
    const end = h3(keyed.graph).last_frame as [string, number];
    assert.equal(keyed.graph[end[0]]!.inputs!.image, 'key.png');
    assert.equal(h3(keyed.graph).length, H3_PART_FRAMES);
  });
});

describe('MiniMax-H3 parts keep what she holds', () => {
  it('says it is held the whole time', () => {
    const prompt = h3PartPrompt('5s clip. Action: waits.', {
      beat: 'She looks out at the city.',
      held: ['a phone in her left hand'],
    });
    assert.match(prompt, /She keeps holding a phone in her left hand the whole time\./);
    assert.doesNotMatch(h3PartPrompt('x', { beat: 'She waits.' }), /keeps holding/);
    assert.match(
      h3PartPrompt('x', { beat: 'They laugh.', held: ['one glass shared by both women'], people: 2 }),
      /They keep holding exactly what they hold — one glass shared by both women — the whole time, the same number of each/
    );
  });
});

describe('a talking part keeps her voice (M11 T16)', () => {
  it('runs on the reference model with her speaking clip, its first and last frames pinned', () => {
    const { workflow } = convertVideoWorkflowToH3(wanClipGraph(), { speech: true });
    const part = patchH3ReplayGraph(workflow, {
      lastFrame: 'start.png',
      prompt: 'She says, "Hi."',
      seed: 1,
      prefix: 'x',
      endFrame: 'key.png',
    })!;
    const graph = withH3VoiceAnchor(part.graph, {
      voiceClip: 'voice.mp4',
      pictures: [{ image: 'face.png', shows: 'her face' }],
      look: 'Short red hair.',
    })!;
    const nodes = Object.values(graph);
    const ref = nodes.find(node => node.class_type === H3_REF_NODE)!.inputs!;
    assert.match(
      String(ref.prompt),
      /^<Picture 1>: face reference\. <Video 1> with its sound <Audio 1> is \(S1\), speaking: \(S1\) speaks in exactly that voice/
    );
    assert.match(String(ref.prompt), /Short red hair\. .*\(S1\), on-screen, says <d>\[English\] Hi\.<\/d>/);
    assert.deepEqual(ref['ref_videos.ref_video_1'], ['h3voiceparts', 0]);
    assert.deepEqual(ref['ref_video_audios.ref_video_audio_1'], ['h3voiceparts', 1]);
    assert.equal(graph.h3voice!.inputs!.file, 'voice.mp4');
    assert.equal(graph[(ref['ref_images.ref_image_1'] as [string, number])[0]]!.inputs!.image, 'face.png');
    // Pinned: the start frame at 0, the keyframe last; the guider reads the pinned conditioning.
    const pins = nodes.filter(node => node.class_type === H3_GUIDE_NODE);
    assert.deepEqual(pins.map(pin => pin.inputs!.frame_idx), [0, -1]);
    const image = (pin: (typeof pins)[number]) =>
      graph[(pin.inputs!.image as [string, number])[0]]!.inputs!.image;
    assert.deepEqual(pins.map(image), ['start.png', 'key.png']);
    const guider = nodes.find(node => node.class_type === 'BasicGuider' || node.class_type === 'CFGGuider')!;
    assert.deepEqual(guider.inputs!.conditioning ?? guider.inputs!.positive, ['h3pin2', 0]);
    assert.equal(nodes.find(node => node.class_type === 'UNETLoader')!.inputs!.unet_name, H3_REF_FILES.transformer);
    // Not an H3 first/last-frame graph: nothing to anchor.
    assert.equal(withH3VoiceAnchor(wanClipGraph(), { voiceClip: 'v.mp4' }), null);
  });

  /** A Make longer talking part saying `line`, anchored as extend-server anchors one. */
  const anchoredPart = (line: string, voice: { voiceClip?: string; voiceAudio?: string }) => {
    const { workflow } = convertVideoWorkflowToH3(wanClipGraph(), { speech: true });
    const part = patchH3ReplayGraph(workflow, {
      lastFrame: 'start.png',
      prompt: h3PartPrompt('She sits at the bar.', { beat: 'She looks away.', line, place: 'dim bar' }),
      seed: 1,
      prefix: 'x',
    })!;
    // As extend-server builds a one-speaker part's anchor.
    const graph = withH3VoiceAnchor(
      part.graph,
      h3PartVoiceAnchor(line, { ...voice, clipWords: 'Hi, I am the voice sample.' }, {
        pictures: [{ image: 'face.png', shows: 'her face' }],
        look: 'Short red hair.',
        who: 'She',
      })
    )!;
    const ref = Object.values(graph).find(node => node.class_type === H3_REF_NODE)!.inputs!;
    return { graph, ref, prompt: String(ref.prompt) };
  };

  it('a part whose line is only sounds goes with no voice clip or sample (#302)', () => {
    for (const line of ['Haaah...', 'Mmm...', 'Uh...', '(laughs)', 'Mm-hmm.']) {
      for (const voice of [{ voiceClip: 'voice.mp4' }, { voiceAudio: 'sample.wav' }]) {
        const { graph, ref, prompt } = anchoredPart(line, voice);
        const types = Object.values(graph).map(node => node.class_type);
        assert.ok(!types.includes('LoadVideo') && !types.includes('LoadAudio'), line);
        assert.ok(!('h3voice' in graph), line);
        assert.ok(!Object.keys(ref).some(key => /^ref_(?:audios|videos|video_audios)\./.test(key)), line);
        assert.doesNotMatch(prompt, /Audio 1|Video 1|voice sample|in exactly that voice/, line);
        // Still the reference model, her picture and look sent, the sound on the timeline.
        assert.equal(ref['ref_images.ref_image_1'] !== undefined, true, line);
        assert.match(prompt, /^<Picture 1>: face reference\. Short red hair\./, line);
        assert.match(prompt, /\(S1\), on-screen, says <d>\[English\] /, line);
        assert.ok(types.includes(H3_GUIDE_NODE), line);
      }
    }
  });

  it('a spoken part, or a sound with a word in it, keeps its voice as before', () => {
    for (const line of ['Hi there.', 'Mmm, okay.']) {
      const clip = anchoredPart(line, { voiceClip: 'voice.mp4' });
      assert.deepEqual(clip.ref['ref_videos.ref_video_1'], ['h3voiceparts', 0], line);
      assert.match(clip.prompt, /<Video 1> with its sound <Audio 1> is \(S1\), speaking/, line);
      const sample = anchoredPart(line, { voiceAudio: 'sample.wav' });
      assert.deepEqual(sample.ref['ref_audios.ref_audio_1'], ['h3voice', 0], line);
      assert.equal(sample.graph.h3voice!.inputs!.audio, 'sample.wav', line);
    }
  });

  it('builds the part’s anchor from its own line: sounds only, no voice (#302)', () => {
    const rest = { pictures: [{ image: 'face.png', shows: 'her face' }], look: 'Short red hair.', who: 'He' as const };
    const voice = { voiceClip: 'voice.mp4', clipWords: 'Hi.' };
    assert.deepEqual(h3PartVoiceAnchor('Haaah...', voice, rest), { noVoice: true, ...rest });
    assert.deepEqual(h3PartVoiceAnchor(' (laughs) ', { voiceAudio: 'sample.wav' }, rest), { noVoice: true, ...rest });
    assert.deepEqual(h3PartVoiceAnchor('Hi there.', voice, rest), { ...voice, ...rest });
    assert.deepEqual(h3PartVoiceAnchor(undefined, voice, rest), { ...voice, ...rest });
  });

  it('the shared anchor itself is unchanged: a sound-only prompt still gets the voice it is given', () => {
    const { workflow } = convertVideoWorkflowToH3(wanClipGraph(), { speech: true });
    const part = patchH3ReplayGraph(workflow, {
      lastFrame: 'start.png',
      prompt: 'She says, "Haaah..."',
      seed: 1,
      prefix: 'x',
    })!;
    // A reading of the line (config.ts) and a voice clip both still go: only the part's caller decides.
    assert.equal(withH3VoiceAnchor(part.graph, { voiceAudio: 'read.wav', readLine: true })!.h3voice!.inputs!.audio, 'read.wav');
    assert.equal(withH3VoiceAnchor(part.graph, { voiceClip: 'voice.mp4' })!.h3voice!.inputs!.file, 'voice.mp4');
    // And with no voice at all, nothing to anchor, as before.
    assert.equal(withH3VoiceAnchor(part.graph, {}), null);
  });
});

describe('a talking part says its line once, in H3\'s dialogue syntax', () => {
  it('tags the speaker and the words, and fills the rest with the place, not silence', () => {
    const said = h3Dialogue(
      'She stays put and says clearly, "Want to sit by the window while I pour?" Her lips move. The place stays as in the first frame (corner café counter).'
    )!;
    assert.match(said, /\(S1\), on-screen, says clearly <d>\[English\] Want to sit by the window while I pour\?<\/d> Her lips move/);
    assert.doesNotMatch(said, /"Want to sit/);
    assert.match(said, /Only \(S1\) speaks\. No other voices, no voiceover, no singing\./);
    assert.match(said, /overall_soundscape: the quiet natural sound of the corner café counter — soft room tone/);
    assert.match(said, /non_diegetic_music: N\/A$/);
    assert.doesNotMatch(said, /silence from/);
  });

  it('ends the words with a stop, keeps a dubbed line\'s language, and says he for him', () => {
    assert.match(h3Dialogue('She says, "We should go"')!, /<d>\[English\] We should go\.<\/d>/);
    assert.match(h3Dialogue('She says clearly in Spanish, "Vamos."')!, /says clearly in Spanish <d>\[Spanish\] Vamos\.<\/d>/);
    assert.match(h3Dialogue('He says "Hi."', 'He')!, /He says it once; after the line he silently keeps looking, lips closed/);
    assert.match(h3Dialogue('He says "Hi."', 'He')!, /quiet natural sound of the place/);
    assert.equal(h3Dialogue('She waves.'), null);
  });
});

describe('a wordless part of a talking clip stays wordless', () => {
  it('says outright that nobody speaks', () => {
    assert.match(h3PartPrompt('x', { beat: 'She looks out.', wordless: true }), /Nobody speaks in this part/);
    assert.doesNotMatch(h3PartPrompt('x', { beat: 'She looks out.' }), /Nobody speaks/);
    assert.doesNotMatch(h3PartPrompt('x', { beat: 'b', line: 'Hi.', wordless: true }), /Nobody speaks/);
  });
});

describe('a talking H3 part with no voice to keep says its line in the dialogue syntax', () => {
  it('rewrites the plain model\'s prompt once, and leaves a wordless part alone', () => {
    const graph = {
      '1': {
        class_type: 'MiniMaxH3ImageToVideo',
        inputs: { prompt: 'She says, "I really need to get back to reading my book."', length: 124 },
      },
    };
    const said = withH3Dialogue(graph);
    assert.match(String(said['1']!.inputs.prompt), /<d>\[English\] I really need to get back/);
    assert.equal(graph['1'].inputs.prompt.includes('<d>'), false);
    assert.equal(withH3Dialogue(said), said);
    const wordless = { '1': { class_type: 'MiniMaxH3ImageToVideo', inputs: { prompt: 'She reads.', length: 124 } } };
    assert.equal(withH3Dialogue(wordless), wordless);
  });
});

describe('a part where one speaks and the other answers (M11 T21)', () => {
  it('says the line and the answer, each by its speaker', () => {
    const prompt = h3PartPrompt('5s clip. On a rooftop.', {
      beat: 'She turns to him.',
      line: 'Stay up here?',
      speaker: 'She',
      reply: 'If you bring "blankets".',
      replier: 'He',
      people: 2,
    });
    assert.match(prompt, /She says, "Stay up here\?" Then he answers, "If you bring blankets\."/);
  });
});

describe('a draft clip (the Animate sheet\'s Draft size)', () => {
  const sizes = (out: ReturnType<typeof convertVideoWorkflowToH3>) =>
    (Object.values(out.workflow) as Array<{ class_type: string; inputs: Record<string, unknown> }>)
      .filter(node => node.class_type === 'ComfyMathExpression')
      .map(node => String(node.inputs.expression));

  it('sizes the long side at 768, and at 1024 without it', () => {
    const draft = sizes(convertVideoWorkflowToH3(wanClipGraph(), { longSide: H3_DRAFT_LONG_SIDE }));
    assert.equal(draft.length, 2);
    assert.ok(draft.every(expression => expression.includes('* 768 /')), draft.join(' | '));
    const full = sizes(convertVideoWorkflowToH3(wanClipGraph(), {}));
    assert.ok(full.every(expression => expression.includes('* 1024 /')), full.join(' | '));
  });
});

describe("Cast pictures in H3's prompt (#240, owner's choice B)", () => {
  const plate = { shows: 'her face, hair and build, not her clothes' };
  // The old wording, kept only as a fixture: H3 spoke it aloud before the line.
  const OLD_SENTENCE = '<Picture 2> is her face, hair and build, not her clothes.';
  it('labels each picture by its role, never with the old sentence', () => {
    assert.equal(h3PictureTag(plate, 2), '<Picture 2>: look reference.');
    assert.notEqual(h3PictureTag(plate, 2), OLD_SENTENCE);
    assert.equal(H3_PICTURE_LABEL(4, 'face'), '<Picture 4>: face reference.');
    assert.equal(h3PictureTag({ shows: 'her face' }, 3), '<Picture 3>: face reference.');
    assert.equal(
      h3PictureTag({ shows: 'the first frame: the shot as it is now' }, 1),
      '<Picture 1>: first frame reference.'
    );
    assert.equal(
      h3PictureTag({ shows: 'her face, hair, build and the clothes she is wearing' }, 2),
      '<Picture 2>: outfit reference.'
    );
  });
  it('a part on the reference model labels its pictures and still sends them; no old sentence', () => {
    const saved = process.env.CASTCUT_H3_PICTURE_TAGS;
    // The removed switch does nothing now.
    process.env.CASTCUT_H3_PICTURE_TAGS = 'sentences';
    try {
      const graph = withH3References(
        {
          '1': { class_type: 'UNETLoader', inputs: { unet_name: 'x' } },
          '6': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
          '10': {
            class_type: 'MiniMaxH3ImageToVideo',
            inputs: { prompt: 'Action: she smiles.', first_frame: ['6', 0], width: 1, height: 1, length: 25 },
          },
        },
        {
          pictures: [
            { image: 'start.png', shows: 'the first frame' },
            { image: 'plate.png', shows: plate.shows },
          ],
        }
      )!;
      const prompt = String(graph['10']!.inputs!.prompt);
      assert.equal(
        prompt,
        '<Picture 1>: first frame reference. <Picture 2>: look reference. Action: she smiles.'
      );
      assert.ok(!prompt.includes(OLD_SENTENCE));
      assert.doesNotMatch(prompt, /<Picture \d+> is /);
      assert.ok(Object.keys(graph['10']!.inputs!).includes('ref_images.ref_image_2'));
    } finally {
      if (saved === undefined) delete process.env.CASTCUT_H3_PICTURE_TAGS;
      else process.env.CASTCUT_H3_PICTURE_TAGS = saved;
    }
  });
});

describe('h3PicturesWithoutFace (#443)', () => {
  it('leaves out the face picture only; null when there is none or nothing would be left', () => {
    const face = { image: 'f.png', shows: 'her face' };
    const look = { image: 'l.png', shows: 'her hair and build, not her clothes' };
    const outfit = { image: 'o.png', shows: 'her outfit, hair and build' };
    assert.deepEqual(h3PicturesWithoutFace([face, look, outfit]), [look, outfit]);
    assert.equal(h3PicturesWithoutFace([face]), null, 'a face-only Cast keeps its redo');
    assert.equal(h3PicturesWithoutFace([look, outfit]), null);
    assert.equal(h3PicturesWithoutFace([]), null);
  });
});
