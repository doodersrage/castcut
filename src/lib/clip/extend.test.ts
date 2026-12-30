import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bestPartTry,
  betterKeyframeDraft,
  extendKeyframeChecks,
  extendKeyframeUncheckedNote,
  keyframeDraftClean,
  keyframeDraftWorthRedrawing,
  keyframeUncheckedLine,
  normalizeKeyframeUnchecked,
  scoreKeyframeDraft,
  buildExtendBeatsMessages,
  colorMatchFilter,
  colorMatchGains,
  extendSegmentCount,
  extendStitchFilter,
  fallbackExtendBeats,
  laplacianVariance,
  parseExtendBeats,
  pickStartSharpenIndex,
  patchWanReplayGraph,
  castReferencesForExtend,
  h3LookWithoutStartFrame,
  groupH3Blocks,
  loudestWindow,
  voiceAnchorWindow,
  saysMoreThanLine,
  saysLine,
  lineHeardWrong,
  wordlessSpeaks,
  screenExtendBeat,
  safeExtendBeat,
  parseShotInventory,
  renumberH3Pictures,
  extendFacesNote,
  pickAnchorFrame,
  withPartAction,
  median,
  spokeInOtherVoice,
  voicedPitches,
  pairDuoLines,
} from './extend';
import { buildLtx25ExtendGraph, extendSegmentPrompt, LTX25_EXTEND_SAVE_NODE } from '../video/ltx25-renderer';
import { h3PartPrompt } from '../engine/h3-renderer';

describe('Make it 30 s', () => {
  it('counts the segments to about 30 s', () => {
    // A 5 s LTX clip, 5 s segments overlapping 17 frames: 6 more.
    assert.equal(extendSegmentCount({ currentSec: 5, segmentSec: 121 / 24, overlapSec: 17 / 24 }), 6);
    assert.equal(extendSegmentCount({ currentSec: 29.5, segmentSec: 5, overlapSec: 0.7 }), 0);
    assert.equal(extendSegmentCount({ currentSec: 1, segmentSec: 2, overlapSec: 1.9 }), 8);
  });

  // M11: written beats keep to what is in the shot — "picking something up" brought props.
  it('asks for beats with nothing new in the shot', () => {
    const [system] = buildExtendBeatsMessages({ scene: 'relaxing on the towel', count: 3 });
    assert.match(system!.content, /no new objects/);
    assert.doesNotMatch(system!.content, /picking something up/);
  });

  // M11 T21: two people in the shot — beats for both, counted by the shot inventory.
  it('writes beats for two people when the shot has two', () => {
    const [system] = buildExtendBeatsMessages({ scene: 'a couple on a bench', count: 3, people: 2 });
    assert.match(system!.content, /Two people are in the shot and both stay in it/);
    assert.match(system!.content, /both faces in view/);
    const [talk] = buildExtendBeatsMessages({ scene: 'a couple', count: 3, people: 2, talking: true });
    assert.match(talk!.content, /Two people are talking together/);
    assert.doesNotMatch(talk!.content, /One person is talking/);
    const [one] = buildExtendBeatsMessages({ scene: 'a woman', count: 3 });
    assert.doesNotMatch(one!.content, /Two people/);
    assert.deepEqual(parseShotInventory('{"shows":"a couple on a bench","people":2,"held":[]}'), {
      held: [],
      shows: 'a couple on a bench',
      people: 2,
    });
    assert.equal(parseShotInventory('{"shows":"a woman","people":1,"held":[]}').people, undefined);
    assert.equal(parseShotInventory('{"shows":"a crowd","people":9,"held":[]}').people, 4);
  });

  // Live (2026-10-31): sunglasses put on and taken off; an arm raised and held for a whole part.
  it('keeps what they wear, and ends each beat settled', () => {
    const [system] = buildExtendBeatsMessages({ scene: 'relaxing on a pool lounger', count: 3 });
    assert.match(system!.content, /nothing is put on, taken off or brought in — no sunglasses/);
    assert.match(system!.content, /ends settled and relaxed/);
    assert.match(system!.content, /never end on an arm raised/);
  });

  // M11 T4: the next part starts from the frame whose face is most the Cast's.
  it('picks the best face frame, the latest when near it, the last frame when none has a face', () => {
    assert.deepEqual(
      pickAnchorFrame(
        [
          { index: 123, similarity: 0.31 },
          { index: 119, similarity: 0.58 },
          { index: 115, similarity: 0.6 },
          { index: 111, similarity: null },
        ],
        123
      ),
      { index: 119, similarity: 0.58 }
    );
    assert.deepEqual(pickAnchorFrame([{ index: 123, similarity: null }], 123), {
      index: 123,
      similarity: null,
    });
  });

  // M11: the Cast's face and plate for H3's reference model, as tested.
  it('sends the face lock and the plate, her clothes left to the start frame', () => {
    assert.deepEqual(castReferencesForExtend({}), {});
    assert.deepEqual(
      castReferencesForExtend({ face: '/face.png', body: '/plate.png', look: 'Long blonde hair.' }),
      {
        references: [
          { url: '/face.png', shows: 'her face' },
          { url: '/plate.png', shows: 'her face, hair and build, not her clothes' },
        ],
        look: 'Long blonde hair. Her clothes are exactly as in <Picture 1>.',
      }
    );
    assert.equal(castReferencesForExtend({ body: '/plate.png' }).references?.length, 1);
    assert.deepEqual(castReferencesForExtend({ body: '/plate.png' }, 'man'), {
      references: [{ url: '/plate.png', shows: 'his face, hair and build, not his clothes' }],
      look: 'His clothes are exactly as in <Picture 1>.',
    });
    // The take's dressed plate shows the clothes too, in the look plate's place.
    assert.deepEqual(
      castReferencesForExtend({ face: '/face.png', body: '/plate.png', outfit: '/dressed.png' }),
      {
        references: [
          { url: '/face.png', shows: 'her face' },
          { url: '/dressed.png', shows: 'her face, hair, build and the clothes she is wearing' },
        ],
        look: 'Her clothes are exactly as in <Picture 3>: the same garment, colour and shoes.',
      }
    );
    assert.equal(
      castReferencesForExtend({ outfit: '/dressed.png' }).look,
      'Her clothes are exactly as in <Picture 2>: the same garment, colour and shoes.'
    );
  });

  it('renumbers the look when a reference is missing', () => {
    const look = 'Her clothes are exactly as in <Picture 3>.';
    assert.equal(renumberH3Pictures(look, [0, 1]), look);
    assert.equal(renumberH3Pictures(look, [1]), 'Her clothes are exactly as in <Picture 2>.');
    assert.equal(renumberH3Pictures(look, [0]), 'Her clothes are exactly as in <Picture 1>.');
    assert.equal(renumberH3Pictures(undefined, []), undefined);
  });

  // A talking part pins its start frame (withH3VoiceAnchor): her pictures are <Picture 1>, <2>.
  it('points a talking part’s clothes line at the picture sent, or at the first frame', () => {
    const cases: Array<[Parameters<typeof castReferencesForExtend>[0], string]> = [
      [
        { face: '/face.png', body: '/plate.png', outfit: '/dressed.png' },
        'Her clothes are exactly as in <Picture 2>: the same garment, colour and shoes.',
      ],
      [
        { outfit: '/dressed.png' },
        'Her clothes are exactly as in <Picture 1>: the same garment, colour and shoes.',
      ],
      [{ face: '/face.png', body: '/plate.png' }, 'Her clothes are exactly as in the first frame.'],
      [{ body: '/plate.png' }, 'Her clothes are exactly as in the first frame.'],
    ];
    for (const [cast, said] of cases) {
      const { references, look } = castReferencesForExtend(cast);
      const talking = h3LookWithoutStartFrame(look);
      assert.equal(talking, said);
      // Every tag names a picture the part is sent, and the one named shows her clothes.
      for (const [, n] of talking!.matchAll(/<Picture (\d+)>/g)) {
        assert.match(references![Number(n) - 1]!.shows, /the clothes she is wearing/);
      }
    }
    // A dressed plate that could not be had: the tag pointed at the start frame — the first frame.
    assert.equal(
      h3LookWithoutStartFrame(renumberH3Pictures('As in <Picture 3>.', [0])),
      'As in the first frame.'
    );
    assert.equal(h3LookWithoutStartFrame(undefined), undefined);
  });

  it('says which parts may not look like her', () => {
    assert.equal(extendFacesNote([0.62, null, 0.55]), '');
    assert.equal(extendFacesNote(undefined), '');
    assert.match(extendFacesNote([0.62, 0.31]), /^Part 2 of the longer clip/);
    assert.match(extendFacesNote([0.2, 0.62, 0.31]), /^Parts 1 and 3 /);
  });

  it('reads numbered beats and falls back to gentle ones', () => {
    assert.deepEqual(
      parseExtendBeats('Here you go:\n1. She sets the mug down on the counter.\n2) *smiles* She picks up her phone.\nok'),
      ['She sets the mug down on the counter.', 'She picks up her phone.']
    );
    assert.equal(fallbackExtendBeats(5).length, 5);
    assert.match(fallbackExtendBeats(1, 'explicit')[0]!, /keep going/);
  });

  it('guides an LTX segment with the tail on both passes and crops the guides', () => {
    const g = buildLtx25ExtendGraph({ lastFrame: 'f.png', tailVideo: 't.mp4', prompt: 'p', seed: 1, prefix: 'x' });
    assert.equal(g['60']!.inputs!.file, 't.mp4');
    assert.deepEqual(g['14']!.inputs!.video_latent, ['64', 2]);
    assert.deepEqual(g['24']!.inputs!.video_latent, ['66', 2]);
    assert.deepEqual(g['27']!.inputs!.guider, ['67', 0]);
    assert.deepEqual(g['29']!.inputs!.samples, ['68', 2]);
    assert.equal(g[LTX25_EXTEND_SAVE_NODE]!.class_type, 'SaveVideo');
  });

  it('replays a WAN graph from the last frame with the beat, a new seed and no end pose', () => {
    const wan = {
      '1': { class_type: 'LoadImage', inputs: { image: 'still.png' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: 'locked camera, pose held' } },
      '3': { class_type: 'LoraLoader', inputs: { conditioning: ['2', 0] } },
      '4': { class_type: 'WanFirstLastFrameToVideo', inputs: { start_image: ['1', 0], end_image: ['9', 0], positive: ['2', 0] } },
      '5': { class_type: 'KSampler', inputs: { seed: 5 } },
      '6': { class_type: 'SaveAnimatedWEBP', inputs: { filename_prefix: 'Castcut' } },
    };
    const out = patchWanReplayGraph(wan, { lastFrame: 'last.png', beat: 'They keep going.', seed: 42, prefix: 'Castcut-extend' })!;
    assert.equal(out.saveNode, '6');
    assert.equal(out.graph['1']!.inputs!.image, 'last.png');
    assert.equal(out.graph['2']!.inputs!.text, 'They keep going. locked camera, pose held');
    assert.equal(out.graph['4']!.inputs!.end_image, undefined);
    assert.equal(out.graph['5']!.inputs!.seed, 42);
    assert.equal(wan['1'].inputs.image, 'still.png');
  });

  // M11 T1: a part does its own beat; the first clip's action stays in the first clip, and every
  // other line of its prompt is kept word for word.
  it('a part swaps in its own action and keeps the rest of the clip’s prompt', () => {
    const first =
      '4s clip, one continuous shot that starts on the first frame. Action: She stands up from the couch. Motion: she continues this moment. The place, light and clothes stay exactly as in the first frame. hyperrealistic photography.';
    const part = withPartAction(first, 'She walks to the window and looks out.')!;
    assert.doesNotMatch(part, /stands up/);
    assert.match(part, /Action: She walks to the window and looks out\. Motion:/);
    assert.match(part, /clothes stay exactly as in the first frame\. hyperrealistic photography\.$/);
    const intimate = 'Scene: on the couch at golden hour. Both are adults. Motion: slow.';
    assert.equal(
      withPartAction(intimate, 'they slow down'),
      'Scene: they slow down. Both are adults. Motion: slow.'
    );
    assert.equal(withPartAction('A plain prompt.', 'x'), null);
    // An action of several sentences goes whole (2026-11-20: "AN OLDER MAN approaches, holding
    // two full glasses" stayed in every part, and a new man in a suit walked in each time).
    const entrance =
      '4s clip, one continuous shot that starts on the first frame. Action: Sunny Dara and Older Man, the two of them together. AN OLDER MAN approaches, holding two full glasses. He hands one to Dara. Older Man says: “You’re Dara, aren’t you?”. Motion: both people continue this moment. The place, light and clothes stay exactly as in the first frame.';
    const next = withPartAction(entrance, 'They clink glasses and laugh.')!;
    assert.doesNotMatch(next, /approaches|hands one|says:/);
    assert.match(next, /Action: They clink glasses and laugh\. Motion: both people/);
    assert.equal(
      withPartAction('Scene: on the couch. She leans in. Both are adults in their thirties. Motion: slow.', 'they slow down'),
      'Scene: they slow down. Both are adults in their thirties. Motion: slow.'
    );
    // H3: the swapped prompt is what the part says, its framing held, no prop nouns.
    const h3 = h3PartPrompt(
      `${part} Camera: one fixed wide shot on a tripod for the whole clip. studio-grade lighting.`,
      { beat: 'She walks to the window and looks out.', place: 'living room' }
    );
    assert.doesNotMatch(h3, /stands up/);
    assert.match(h3, /hyperrealistic photography/);
    assert.match(h3, /The framing stays as in the first frame from start to end/);
    assert.doesNotMatch(h3, /tripod|studio-grade/);
    // WAN: the swap in the graph's text; a prompt without an action gets the beat in front.
    const wan = (text: string) => ({
      '1': { class_type: 'LoadImage', inputs: { image: 'still.png' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text } },
      '4': { class_type: 'WanImageToVideo', inputs: { start_image: ['1', 0], positive: ['2', 0] } },
      '6': { class_type: 'SaveAnimatedWEBP', inputs: { filename_prefix: 'x' } },
    });
    const swapped = patchWanReplayGraph(wan(first), { lastFrame: 'l.png', beat: 'She sits down.', seed: 1, prefix: 'p' })!;
    assert.match(String(swapped.graph['2']!.inputs!.text), /^4s clip.*Action: She sits down\. Motion:/);
    const front = patchWanReplayGraph(wan('locked camera'), { lastFrame: 'l.png', beat: 'She sits down.', seed: 1, prefix: 'p' })!;
    assert.equal(front.graph['2']!.inputs!.text, 'She sits down. locked camera');
  });

  it('joins a seam with no overlap by a hard cut, the sound end to end', () => {
    const f = extendStitchFilter([120, 121], [0]);
    assert.match(f, /\[0:v\]\[1:v\]concat=n=2:v=1:a=0\[v1\]/);
    assert.match(f, /\[0:a\]afade=t=out:st=4\.9920:d=0\.008\[ao1\]/);
    assert.match(f, /\[ao1\]\[ai1\]concat=n=2:v=0:a=1\[a1\]/);
    assert.doesNotMatch(f, /xfade|acrossfade/);
  });

  it('crossfades video and sound across the seams', () => {
    const f = extendStitchFilter([120, 121, 121], [17, 17]);
    assert.match(f, /\[0:v\]\[1:v\]xfade=transition=fade:duration=0\.7083:offset=4\.2917\[v1\]/);
    assert.match(f, /\[v1\]\[2:v\]xfade=.*offset=8\.6250\[v2\]/);
    assert.match(f, /\[a1\]\[2:a\]acrossfade=d=0\.7083\[a2\]/);
  });

  it('pulls a tinted frame back to the first frame’s colours, within limits', () => {
    const ref = { mean: [120, 110, 100], std: [50, 50, 50] };
    const pink = { mean: [160, 105, 110], std: [50, 50, 50] };
    const match = colorMatchGains(ref, pink);
    assert.deepEqual(match.gain, [1, 1, 1]);
    assert.deepEqual(match.offset, [-40, 5, -10]);
    assert.equal(colorMatchGains(ref, { mean: [0, 0, 0], std: [5, 5, 5] }).gain[0], 1.25);
    assert.match(colorMatchFilter(match), /^lutrgb=r='clip\(val\*1\+-40,0,255\)':g=/);
  });

  it('steers the beats toward the player’s direction', () => {
    const [system, user] = buildExtendBeatsMessages({
      scene: 'at the counter with coffee',
      count: 5,
      direction: 'she grabs her keys and leaves',
    });
    assert.match(system!.content, /follow that, spread over the beats/);
    assert.match(user!.content, /Where it should go: she grabs her keys and leaves/);
    assert.doesNotMatch(buildExtendBeatsMessages({ scene: 'x', count: 2 })[0]!.content, /follow that/);
  });

  it('splits the whole clip the player wrote over the beats, in order', () => {
    const whole = 'She wakes and stretches. She sits up and smiles. She reaches for the lamp.';
    const [system, user] = buildExtendBeatsMessages({ scene: 'in bed at dawn', count: 4, whole });
    assert.match(system!.content, /^Plan a short video shot from its first second/);
    assert.match(system!.content, /Split all of it over the 4 beats in the order it is written/);
    assert.match(user!.content, /The shot so far: in bed at dawn/);
    assert.match(user!.content, new RegExp(`The whole clip, start to end: ${whole}`));
    const [plain] = buildExtendBeatsMessages({ scene: 'x', count: 2 });
    assert.match(plain!.content, /^Continue a short video shot/);
    assert.doesNotMatch(plain!.content, /whole clip/);
  });

  it('a talking clip’s beats keep the speaker in place, never moving toward the camera', () => {
    const [system] = buildExtendBeatsMessages({ scene: 'x', count: 3, heat: 'sensual', talking: true });
    assert.match(system!.content, /never stepping, leaning or moving toward it/);
    assert.doesNotMatch(system!.content, /moving a little|kisses/);
    const beats = fallbackExtendBeats(4, 'explicit', { speaker: 'He' });
    assert.equal(beats.length, 4);
    for (const beat of beats) assert.match(beat, /^He /);
    assert.doesNotMatch(beats.join(' '), /toward the camera|closer|They /);
    const part = extendSegmentPrompt('She nods.', 'kitchen', { line: 'Then we go.' });
    assert.match(part, /stays exactly where she is, the same distance from the camera/);
    assert.doesNotMatch(extendSegmentPrompt('She nods.', 'kitchen'), /same distance/);
  });

  it('a part with a line says it while doing its beat; without one it stays wordless', () => {
    const talking = extendSegmentPrompt('She picks up her keys.', 'kitchen', { line: 'Wait — where are my keys?' });
    assert.match(talking, /As she does, she says clearly, "Wait — where are my keys\?" — her lips move/);
    assert.doesNotMatch(talking, /natural sound of/);
    assert.match(extendSegmentPrompt('He waves.', undefined, { line: 'See you tonight.', speaker: 'He' }), /As he does, he says clearly/);
    assert.match(
      extendSegmentPrompt('She waves.', 'a bright kitchen'),
      /Sound: the natural sound of the bright kitchen — soft room tone/
    );
    assert.doesNotMatch(extendSegmentPrompt('She waves.'), /nobody speaks/);
    const speaks = buildLtx25ExtendGraph({ lastFrame: 'f', tailVideo: 't', prompt: 'p', seed: 1, prefix: 'x', speaks: true });
    assert.doesNotMatch(String(speaks['3']!.inputs!.text), /speech/);
  });
});


describe('WAN start-frame sharpening', () => {
  it('laplacianVariance is zero on a flat frame and rises with edges', () => {
    const flat = new Uint8Array(16 * 16).fill(128);
    assert.equal(laplacianVariance(flat, 16, 16), 0);
    const checker = Uint8Array.from({ length: 16 * 16 }, (_, i) =>
      ((i % 16) + Math.floor(i / 16)) % 2 ? 255 : 0
    );
    assert.ok(laplacianVariance(checker, 16, 16) > 1000);
  });

  it('pickStartSharpenIndex takes the strongest step that does not pass the clip', () => {
    assert.equal(pickStartSharpenIndex(100, [60, 80, 95, 120]), 2);
    assert.equal(pickStartSharpenIndex(100, [130]), -1);
    assert.equal(pickStartSharpenIndex(500, [60, 80, 95, 120, 160]), 4);
  });
});

describe('long H3 parts (M11 T13)', () => {
  it('groups wordless blocks into parts of up to 15 s', () => {
    const groups = groupH3Blocks(['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(
      groups.map(group => group.blocks.map(block => block.beat)),
      [['a', 'b', 'c'], ['d', 'e']]
    );
    assert.deepEqual(groups.map(group => group.seconds), [15, 10]);
    // A block asked shorter keeps its length (at most a block's).
    const short = groupH3Blocks(['a', 'b', 'c', 'd'], [3, 0, 2, 9]);
    assert.deepEqual(short.map(group => group.seconds), [15]);
    assert.deepEqual(short[0]!.blocks.map(block => block.seconds), [3, 5, 2, 5]);
  });
});

describe('what the shot holds stays in hand (live: a phone came and went)', () => {
  it('reads what the vision model says is held', () => {
    assert.deepEqual(
      parseShotInventory('<think>hmm</think>```json\n{"held":["a phone in her left hand."]}\n```'),
      { held: ['a phone in her left hand'] }
    );
    assert.deepEqual(parseShotInventory('{"shows":"a woman on a balcony.","held":[]}'), {
      held: [],
      shows: 'a woman on a balcony.',
    });
    assert.deepEqual(parseShotInventory('{"held":["nothing"]}'), { held: [] });
    assert.deepEqual(parseShotInventory('no idea'), { held: [] });
  });

  it('tells the beats to keep it, add nothing, and never says "steps"', () => {
    const [system] = buildExtendBeatsMessages({
      scene: 'She stands on a balcony at night.',
      count: 5,
      held: ['a phone in her left hand'],
    });
    assert.match(system!.content, /they hold a phone in her left hand: it stays in that hand in every beat/);
    // Live (two people): one shared glass became a glass each.
    assert.match(system!.content, /the same number of each thing \(one shared glass stays one shared glass\)/);
    assert.match(system!.content, /no smoke, breath, mist/);
    assert.doesNotMatch(system!.content, /\bsteps\b/i);
    const [, user] = buildExtendBeatsMessages({
      scene: 'climbing the stairs',
      count: 2,
      shows: 'A woman on a flat balcony.',
    });
    assert.match(user!.content, /actually shows: A woman on a flat balcony\. Where .* follow the picture/);
    const [bare] = buildExtendBeatsMessages({ scene: 'x', count: 2 });
    assert.doesNotMatch(bare!.content, /they hold/);
  });
});

describe('the voice a talking clip is anchored on (M11 T16)', () => {
  it('finds where the clip speaks most', () => {
    const rate = 1000;
    const samples = new Int16Array(5 * rate);
    for (let i = 2 * rate; i < 3.6 * rate; i += 1) samples[i] = i % 2 ? 8000 : -8000;
    const found = loudestWindow(samples, rate, 1.6);
    assert.ok(Math.abs(found.start - 2) < 0.15, `start ${found.start}`);
    assert.ok(found.db > -15 && found.db < -11, `db ${found.db}`);
    assert.equal(loudestWindow(new Int16Array(rate), rate, 1.6).db < -100, true);
  });

  it('starts and ends between words, never on one', () => {
    // Words at 1.2–1.75, 1.9–2.6, 3.05–4.2 (a talking clip): the loudest 1.6 s starts mid-word.
    const rate = 1000;
    const samples = new Int16Array(5 * rate);
    const word = (from: number, to: number, level: number) => {
      for (let i = Math.round(from * rate); i < to * rate; i += 1) samples[i] = i % 2 ? level : -level;
    };
    word(1.2, 1.75, 6000);
    word(1.9, 2.6, 9000);
    word(3.05, 4.2, 9000);
    const found = voiceAnchorWindow(samples, rate, 1.6);
    const quiet = (at: number) => samples[Math.round(at * rate)] === 0;
    assert.ok(quiet(found.start) && quiet(found.start + 0.05), `start ${found.start}`);
    assert.ok(quiet(found.start + 1.55) && quiet(found.start + 1.6 - 0.001), `end ${found.start + 1.6}`);
    assert.ok(found.db > -20, `db ${found.db}`);
    // Speech with no gap anywhere: the loudest window, as before.
    const steady = new Int16Array(5 * rate).map((_, i) => (i % 2 ? 8000 : -8000));
    assert.equal(voiceAnchorWindow(steady, rate, 1.6).start, loudestWindow(steady, rate, 1.6).start);
  });
});

describe('a part that says more than its line (M11 T19)', () => {
  const line = 'The water is still warm, you should come in.';
  it('catches words after the line, and the line said twice', () => {
    assert.equal(saysMoreThanLine('The water is still warm, you should come in. I will just sit on to cause you grow was that.', line), true);
    assert.equal(saysMoreThanLine('The water is still warm, you should come in. The water is still warm, you should come in.', line), true);
    assert.equal(saysMoreThanLine('We could stay until the sun goes down. So, like what’s it?', 'We could stay until the sun goes down.'), true);
  });
  it('lets a clean line through, and a word misheard in it', () => {
    assert.equal(saysMoreThanLine('The water is still warm, you should come in.', line), false);
    assert.equal(saysMoreThanLine('The water is still warm, you could come in.', line), false);
    assert.equal(saysMoreThanLine('Okay, one more swim, and then we eat.', 'Okay, one more swim and then we eat.'), false);
    assert.equal(saysMoreThanLine('', line), false);
  });
});

// #240: a one-person talking Make it 30 s rendered every part three times, each render heard as
// the wrong line. One suspect is the voice sample's own words coming back (#17). These pin what
// the check decides for the transcripts that would give.
describe('a part heard with the voice sample in it (#240)', () => {
  const line = 'I need you to stay right here.';
  const sample = 'This is what I sound like.';
  it('is heard wrong when the sample sentence comes before or after the line, as it should be', () => {
    assert.equal(lineHeardWrong(`${line} ${sample}`, line), true);
    assert.equal(lineHeardWrong(`${sample} ${line}`, line), true);
    assert.equal(lineHeardWrong(`Hi, I'm Sam. ${sample} ${line}`, line), true);
    // A partner's line is no more lenient here: the sample is not a lead-in.
    assert.equal(lineHeardWrong(`${line} ${sample}`, line, { partner: true }), true);
    assert.equal(lineHeardWrong(`Is that a challenge? ${sample}`, 'Is that a challenge?'), true);
  });
  it('is heard right when only the line is said, or the line and a hesitation sound', () => {
    assert.equal(lineHeardWrong(line, line), false);
    assert.equal(lineHeardWrong(`${line} Mm.`, line), false);
    assert.equal(lineHeardWrong('Is that a challenge?', 'Is that a challenge?'), false);
  });
  it('is heard wrong when the clip talks on after the line, or says it twice', () => {
    assert.equal(lineHeardWrong(`${line} Okay, so just talk and play your work.`, line), true);
    assert.equal(lineHeardWrong(`${line} ${line}`, line), true);
  });
});

describe('which try of a part is kept (#443)', () => {
  const line = ['We could stay until the sun goes down.'];
  const wrong = (words: string) => ({ cut: false, wrong: true, otherVoice: false, words });
  const cut = { cut: true, wrong: false, otherVoice: false };
  const unheard = {
    cut: false,
    wrong: false,
    otherVoice: false,
    unheard: 'Whisper gave nothing usable back',
  };
  const whole = 'We could stay until the sun goes down.';

  it('no cut, then the whole line, then the fewest extra words', () => {
    assert.equal(bestPartTry([cut, wrong('Brought out yet.'), cut], line), 1);
    assert.equal(bestPartTry([wrong('Brought out.'), wrong(`${whole} This is what I sound like today.`)], line), 1);
    assert.equal(
      bestPartTry([wrong(`${whole} This is what I sound like.`), wrong(`${whole} This is it.`), wrong(`I said so. ${whole} Yes.`)], line),
      1
    );
  });
  it('a tie keeps the earlier try', () => {
    assert.equal(bestPartTry([wrong(`${whole} This is it.`), wrong(`That was all. ${whole}`)], line), 0);
    assert.equal(bestPartTry([cut, cut, cut], line), 0);
    assert.equal(bestPartTry([wrong(''), wrong(''), wrong('')], line), 0);
  });
  it('a try heard right wins, whatever the words count to', () => {
    // Two of the voice clip's words over the line are wrong (#275); two others are let through.
    const right = { cut: false, wrong: false, otherVoice: false, words: `${whole} Yes please.` };
    assert.equal(bestPartTry([wrong(`I honestly. ${whole}`), right], line), 1);
    assert.equal(bestPartTry([unheard, right], line), 1);
  });
  it('a try that couldn’t be heard never beats one that was, only one that cuts', () => {
    assert.equal(bestPartTry([wrong('Brought out yet, and I will come.'), unheard], line), 0);
    assert.equal(bestPartTry([unheard, wrong(`${whole} This is what I sound like.`)], line), 1);
    assert.equal(bestPartTry([cut, unheard], line), 1);
  });
  it('the right voice with words over the line beats the line exactly in the other voice', () => {
    const otherVoice = { cut: false, wrong: true, otherVoice: true, words: whole };
    assert.equal(bestPartTry([otherVoice, wrong(`${whole} This is what I sound like.`)], line), 1);
    // The line itself still comes first: said in the other voice beats not said at all.
    assert.equal(bestPartTry([wrong('Brought out yet.'), otherVoice], line), 1);
    assert.equal(bestPartTry([otherVoice, { ...otherVoice, words: `${whole} Yes.` }], line), 0);
  });
  it('a line and its answer: both said; a wordless part: the fewest words', () => {
    const both = ['Are you coming with me?', 'Yes.'];
    assert.equal(bestPartTry([wrong('Are you coming with me?'), wrong('Are you coming with me? Yes. I am on my way.')], both), 1);
    assert.equal(bestPartTry([wrong('The river runs past the mill.'), wrong('The river runs.')], []), 1);
  });
});

describe('a part that did not say its line (no voice to keep)', () => {
  const line = 'I really need to get back to reading my book.';
  it('is heard wrong when garbled or silent, right when said', () => {
    const garbled = "Brought out yet, and I'll come. I'd snore at the area in Van Mengse. Come on.";
    assert.equal(saysLine(garbled, line), false);
    assert.equal(lineHeardWrong(garbled, line), true);
    assert.equal(lineHeardWrong('', line), true);
    assert.equal(lineHeardWrong('I really need to get back to reading my book.', line), false);
    assert.equal(lineHeardWrong('I really need to get back to reading the book.', line), false);
    assert.equal(
      lineHeardWrong('I really need to get back to reading my book. Okay, okay, okay then.', line),
      true
    );
  });
});

describe('a wordless part that speaks anyway', () => {
  it('is caught when loud with real words, not for Whisper stock phrases or loops', () => {
    assert.equal(
      wordlessSpeaks("Brought out yet, and I'll come. I'd snore at the area in Van Mengse. Come on.", -2),
      true
    );
    assert.equal(wordlessSpeaks('between the two sides and the other side.', -3), true);
    for (const stock of [
      'Thank you for watching.',
      'Thank you very much.',
      'Music',
      'music playing',
      "I'll see you in the next video. Bye bye.",
      'Thank you for watching. Don\'t forget to like, share and subscribe.',
      'Thank you so much for watching.',
      'you',
      'No, no, no, no, no, no, no, no',
      '',
    ]) {
      assert.equal(wordlessSpeaks(stock, -2), false, stock);
    }
    // Quiet: Whisper making things up on a room, not a voice.
    assert.equal(wordlessSpeaks("I'm sorry, I'm sorry, I'm sorry, I really am here", -22), false);
  });
});

describe('written beats that would make a prop pop in or out', () => {
  const shows = 'a woman in a white swimsuit lounging on a poolside chair, a glass of juice on the side table';
  it('swaps a beat that puts on something the picture never showed', () => {
    const beat = 'She slides on a pair of sunglasses and tilts her head back.';
    assert.equal(screenExtendBeat(beat, { shows }), safeExtendBeat(0));
    // Already there: kept.
    assert.equal(screenExtendBeat(beat, { shows: `${shows}, sunglasses on her head` }), beat);
  });
  it('swaps picking up or sipping with empty hands, unless the player asks for it', () => {
    const sip = 'She reaches over and takes a sip of her juice, then relaxes.';
    assert.equal(screenExtendBeat(sip, { shows }, 1), safeExtendBeat(1));
    assert.equal(screenExtendBeat(sip, { shows, direction: 'she finishes her drink' }), sip);
    assert.equal(screenExtendBeat(sip, { shows, held: ['a glass of juice in her right hand'] }), sip);
    assert.equal(screenExtendBeat('She puts the glass down on the table.', { shows }), safeExtendBeat(0));
  });
  it('keeps ordinary beats, and swaps for two people with a beat for both', () => {
    const plain = 'She stretches her arms and smiles toward the pool.';
    assert.equal(screenExtendBeat(plain, { shows }), plain);
    assert.match(screenExtendBeat('They grab their bags.', { shows, people: 2 }), /^They /);
  });
});

describe('whose voice a two-person part spoke in (M11 T21)', () => {
  const tone = (hz: number, seconds: number, rate = 16000) =>
    Int16Array.from({ length: Math.round(seconds * rate) }, (_, i) =>
      Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / rate))
    );

  it('reads a voice\'s pitch', () => {
    assert.ok(Math.abs(median(voicedPitches(tone(220, 1), 16000)) - 220) < 6);
    assert.ok(Math.abs(median(voicedPitches(tone(130, 1), 16000)) - 130) < 4);
    // Silence: nothing voiced.
    assert.deepEqual(voicedPitches(new Int16Array(16000), 16000), []);
  });

  it('flags a part with enough of it in the other voice\'s band', () => {
    const his = Array.from({ length: 40 }, (_, i) => 120 + (i % 10));
    // His line alone: right. Opened with her voice for a while: wrong.
    assert.equal(spokeInOtherVoice(his, 143, 246), false);
    const mixed = [...his, ...Array.from({ length: 16 }, (_, i) => 230 + i)];
    assert.equal(spokeInOtherVoice(mixed, 143, 246), true);
    // Her voice rendered lower than her clip (~200 against 246): still hers.
    const hers = Array.from({ length: 40 }, (_, i) => 180 + i * 1.5);
    assert.equal(spokeInOtherVoice(hers, 246, 143), false);
    // Voices too close to tell, or too little heard: never flagged.
    assert.equal(spokeInOtherVoice(mixed, 200, 215), false);
    assert.equal(spokeInOtherVoice([240, 241], 143, 246), false);
  });
});

describe('a back-and-forth shares parts (M11 T21)', () => {
  it('pairs a line with the other person\'s answer straight after it', () => {
    const parts = pairDuoLines({
      beats: ['She turns to him.', 'He leans back.', 'She nudges him.', 'He laughs.', 'She looks out.'],
      lines: ['Stay up here?', 'If you bring blankets.', 'Deal.', 'You are on.', 'My favourite place.'],
      speakers: ['lead', 'partner', 'lead', 'partner', 'lead'],
      tones: ['playful', '', '', '', ''],
    });
    assert.deepEqual(
      parts.map(part => [part.line, part.reply ?? '', part.speaker]),
      [
        ['Stay up here?', 'If you bring blankets.', 'lead'],
        ['Deal.', 'You are on.', 'lead'],
        ['My favourite place.', '', 'lead'],
      ]
    );
    assert.equal(parts[0]!.beat, 'She turns to him. Then He leans back.');
    assert.equal(parts[0]!.tone, 'playful');
  });

  it('leaves the same speaker twice, and wordless parts, on their own', () => {
    const parts = pairDuoLines({
      beats: ['a', 'b', 'c', 'd'],
      lines: ['One.', 'Two.', '', 'Four.'],
      speakers: ['partner', 'partner', 'lead', 'lead'],
    });
    assert.equal(parts.length, 4);
    assert.ok(parts.every(part => !part.reply));
  });
});

describe('keyframe drafts: unchecked is not clean (2026-12-06)', () => {
  const yes = { answer: true };
  const no = { answer: false };
  const base = { held: [], adds: no, personChanged: no, faceOff: 0, handsOver: 0, moved: 0.1 };

  it('a draft every check answered with no misses is clean', () => {
    const score = scoreKeyframeDraft({ ...base, held: [yes] });
    assert.deepEqual(score, { extra: 0, misses: [], unchecked: [], uncheckedReasons: [] });
    assert.equal(keyframeDraftClean(score), true);
    assert.equal(keyframeDraftWorthRedrawing(score), false);
  });

  it('a miss is said and weighed as before', () => {
    const score = scoreKeyframeDraft({ ...base, held: [no], adds: yes, moved: 0.6 });
    assert.equal(score.extra, 5 + 4 + 10);
    assert.deepEqual(score.misses, [
      'dropped what was held',
      'something new in the place',
      'the place changed',
    ]);
    assert.equal(keyframeDraftClean(score), false);
  });

  it('a check that could not answer leaves the draft unchecked, with why — not clean', () => {
    const score = scoreKeyframeDraft({
      ...base,
      held: [yes, { answer: null, reason: 'busy' }],
      adds: { answer: null, reason: 'timeout' },
    });
    assert.equal(score.extra, 0);
    assert.deepEqual(score.misses, []);
    assert.deepEqual(score.unchecked, [
      'what was held not checked (the LLM was busy with other requests)',
      'new things in the place not checked (the LLM timed out)',
    ]);
    assert.deepEqual(score.uncheckedReasons, ['busy', 'timeout']);
    assert.equal(keyframeDraftClean(score), false);
    // Busy or timed out: another draft may get an answer.
    assert.equal(keyframeDraftWorthRedrawing(score), true);
    assert.equal(
      keyframeUncheckedLine(3, score.unchecked),
      'part 3: what was held not checked (the LLM was busy with other requests), new things in the place not checked (the LLM timed out)'
    );
  });

  it('no redraw when no draft could be checked (the LLM off, no vision model)', () => {
    const score = scoreKeyframeDraft({
      ...base,
      adds: { answer: null, reason: 'novision' },
      personChanged: { answer: null, reason: 'off' },
    });
    assert.equal(keyframeDraftClean(score), false);
    assert.equal(keyframeDraftWorthRedrawing(score), false);
    // An unanswered check with no reason reads as the LLM failing.
    assert.deepEqual(scoreKeyframeDraft({ ...base, adds: { answer: null } }).unchecked, [
      'new things in the place not checked (the LLM failed)',
    ]);
  });

  it('prefers fewer misses, then a checked draft over an unchecked one', () => {
    const clean = scoreKeyframeDraft(base);
    const unchecked = scoreKeyframeDraft({ ...base, adds: { answer: null, reason: 'timeout' } });
    const missed = scoreKeyframeDraft({ ...base, handsOver: 1 });
    assert.equal(betterKeyframeDraft(unchecked, null), true);
    assert.equal(betterKeyframeDraft(clean, unchecked), true);
    assert.equal(betterKeyframeDraft(unchecked, clean), false);
    assert.equal(betterKeyframeDraft(unchecked, missed), true);
    assert.equal(betterKeyframeDraft(missed, unchecked), false);
  });

  it('a failed face/hand count marks the draft unchecked without adding redraws (#993)', () => {
    const score = scoreKeyframeDraft({ ...base, facesUnchecked: true } as never);
    assert.equal(score.extra, 0);
    assert.equal(keyframeDraftClean(score), false);
    assert.equal(keyframeDraftWorthRedrawing(score), false);
    assert.deepEqual(score.unchecked, ['faces and hands not checked (the detector did not answer)']);
    assert.equal(betterKeyframeDraft(scoreKeyframeDraft(base), score), true);
  });

  it('passes the real detector reason and marks partial face-only or hand-only counts unchecked (#993)', () => {
    const missing = scoreKeyframeDraft({
      ...base,
      countUnchecked: 'faces and hands not checked (detector not installed)',
    } as never);
    assert.deepEqual(missing.unchecked, [
      'faces and hands not checked (detector not installed)',
    ]);
    assert.equal(keyframeDraftWorthRedrawing(missing), false);

    const noFaces = scoreKeyframeDraft({
      ...base,
      countUnchecked: 'faces not checked (the detector did not answer)',
    } as never);
    assert.deepEqual(noFaces.unchecked, ['faces not checked (the detector did not answer)']);

    const noHands = scoreKeyframeDraft({
      ...base,
      countUnchecked: 'hands not checked (the detector did not answer)',
    } as never);
    assert.deepEqual(noHands.unchecked, ['hands not checked (the detector did not answer)']);
  });

  it('extendKeyframeChecks reports detector reason alone, both with LLM failure, and preserves old jobs (#993)', () => {
    const detectorOnly = extendKeyframeChecks({
      keyframeUnchecked: ['part 2: faces and hands not checked (detector not installed)'],
    });
    assert.match(
      detectorOnly?.unchecked?.[0]?.detail ?? '',
      /part 2 — faces and hands not checked \(detector not installed\)/
    );
    assert.doesNotMatch(detectorOnly?.unchecked?.[0]?.detail ?? '', /the LLM failed/i);

    const both = extendKeyframeChecks({
      keyframeUnchecked: [
        'part 2: new things in the place not checked (the LLM timed out)',
        'part 2: hands not checked (the detector did not answer)',
      ],
      keyframeUncheckedReason: 'timeout',
    });
    assert.match(both?.unchecked?.[0]?.detail ?? '', /the LLM timed out/);
    assert.match(both?.unchecked?.[0]?.detail ?? '', /hands not checked \(the detector did not answer\)/);

    const oldJob = extendKeyframeChecks({
      keyframeUnchecked: ['part 3: new things in the place not checked (the LLM timed out)'],
    });
    assert.equal(oldJob?.unchecked?.[0]?.detail, 'part 3 — the LLM failed');
  });

  it('the job records an unchecked keyframe entry and says so', () => {
    const job = {
      keyframeUnchecked: ['part 3: new things in the place not checked (the LLM timed out)'],
      keyframeUncheckedReason: 'timeout' as const,
    };
    assert.deepEqual(extendKeyframeChecks(job, 5), {
      unchecked: [{ check: 'keyframe', reason: 'timeout', detail: 'part 3 — the LLM timed out', at: 5 }],
    });
    assert.equal(
      extendKeyframeUncheckedNote(job.keyframeUnchecked),
      'Part 3’s keyframe couldn’t be checked — look at it.'
    );
    assert.equal(
      extendKeyframeUncheckedNote(['part 3: x not checked (y)', 'part 5: x not checked (y)']),
      'Parts 3 and 5’s keyframes couldn’t be checked — look at them.'
    );
    // With a miss beside it, both.
    assert.deepEqual(extendKeyframeChecks({ ...job, keyframeMisses: ['part 2: an extra hand'] }, 5), {
      keyframeMiss: 'part 2: an extra hand',
      unchecked: [{ check: 'keyframe', reason: 'timeout', detail: 'part 3 — the LLM timed out', at: 5 }],
    });
  });

  it('jobs recorded before it (or malformed) read as nothing unchecked', () => {
    assert.equal(extendKeyframeChecks({}), undefined);
    assert.equal(extendKeyframeUncheckedNote(undefined), '');
    assert.deepEqual(normalizeKeyframeUnchecked([3, '', 'part 2: a']), ['part 2: a']);
    // An unknown reason reads as 'other'.
    const checks = extendKeyframeChecks(
      { keyframeUnchecked: ['part 2: a'], keyframeUncheckedReason: 'zzz' as never },
      1
    );
    assert.equal(checks?.unchecked?.[0]?.reason, 'other');
  });
});

describe('a longer clip’s notes number each part one way (#392)', () => {
  it('the first new part is part 1 in the keyframe, face and hearing notes alike', async () => {
    const { extendPartNumber, keyframeNoteLines, extendKeyframeUncheckedNote } = await import(
      './extend'
    );
    const { extendLinesHeardWrongNote } = await import('./extend-references');
    // The second new part (index 1): part 2 everywhere, as the sheet and "Rendering part 2 of 5".
    assert.equal(extendPartNumber(1), 2);
    const keyframe = keyframeNoteLines(1, { misses: ['a new lamp'], unchecked: ['new things'] });
    assert.deepEqual(keyframe, { miss: 'part 2: a new lamp', unchecked: 'part 2: new things' });
    assert.equal(
      extendKeyframeUncheckedNote([keyframe.unchecked]),
      'Part 2’s keyframe couldn’t be checked — look at it.'
    );
    assert.equal(extendFacesNote([0.62, 0.31]).split(' of ')[0], 'Part 2');
    assert.equal(
      extendLinesHeardWrongNote([`part ${extendPartNumber(1)}: “hello”`]).split(' still')[0],
      'Part 2'
    );
    assert.deepEqual(keyframeNoteLines(0, { misses: [], unchecked: [] }), {});
  });
});
