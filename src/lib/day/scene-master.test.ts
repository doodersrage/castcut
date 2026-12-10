import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createScene } from './scenes';
import {
  buildMasterCutDetailGraph,
  masterCutFor,
  masterCutsInOrder,
  masterCutOfTakeId,
  masterCutWhoOf,
  pngSize,
  sceneMasters,
} from './scene-master';

const scene = (name: string, extra: Record<string, unknown> = {}, slot: Record<string, unknown> = {}) => {
  const base = createScene({ castId: 'oriel', name, id: name, now: 1 });
  return {
    ...base,
    slot: { ...base.slot, ...slot },
    fromScript: { scriptId: 'sk', sceneId: 'stairwell', shotId: `stairwell~${name}` },
    ...extra,
  } as never;
};

// The flagship's stairwell (2026-11-17): every shot from one master.
describe('a scene shot from its master', () => {
  it('the master is the scene’s wide of the two of them, with a kept take', () => {
    const master = scene('7A STAIRWELL · Establishing', { allowCompanions: true, keptTakeId: 't' });
    const masters = sceneMasters([scene('7B STAIRWELL · Dialogue', { allowCompanions: true, keptTakeId: 'u' }), master]);
    assert.equal(masters.get('sk|stairwell'), master);
    assert.equal(sceneMasters([scene('7A STAIRWELL · Establishing', { keptTakeId: 't' })]).size, 0, 'her alone is no master');
  });

  it('each shot’s cut: a two-shot both, a close reaction the one who reacts, her alone her', () => {
    assert.deepEqual(masterCutFor(scene('7B · Dialogue', { allowCompanions: true }, { poseCamera: { shot: 'waist' } }), 'Oriel'), { who: 'both', shot: 'waist' });
    assert.deepEqual(
      masterCutFor(scene('7D · Reaction', { allowCompanions: true }, { poseCamera: { shot: 'head' }, sceneHints: 'In the stairwell. Jason reacts.' }), 'Oriel'),
      { who: 'partner', shot: 'head' }
    );
    assert.deepEqual(
      masterCutFor(scene('1G · Reaction', { allowCompanions: false }, { poseCamera: { shot: 'head' }, sceneHints: 'Oriel reacts.' }), 'Oriel'),
      { who: 'lead', shot: 'head' }
    );
    assert.equal(masterCutFor(scene('7A · Establishing', { allowCompanions: true }), 'Oriel'), null);
    assert.equal(masterCutFor(scene('2A · Action', {}, { poseCamera: { shot: 'full' } }), 'Oriel'), null);
  });

  it('the detail pass: the cut as the picture to keep and the start, the master’s faces after it', () => {
    const master = {
      '900': { class_type: 'LoadImage', inputs: { image: 'her.png' } },
      '903': { class_type: 'LoadImage', inputs: { image: 'him.png' } },
      '904': { class_type: 'LoadImage', inputs: { image: 'pose.png' } },
      '917': { class_type: 'VAELoader', inputs: {} },
      '919': {
        class_type: 'TextEncodeQwenImage21',
        inputs: { prompt: 'x', 'images.image_1': ['900', 0], 'images.image_2': ['903', 0], 'images.image_3': ['904', 0] },
      },
      '920': { class_type: 'EmptyLatentImage', inputs: {} },
      '921': { class_type: 'RandomNoise', inputs: { noise_seed: 1 } },
      '924': { class_type: 'ManualSigmas', inputs: { sigmas: '1.000000, 0.954180, 0.845148, 0.704534, 0.414568, 0.000000' } },
      '8': { class_type: 'SamplerCustomAdvanced', inputs: { latent_image: ['920', 0] } },
      '10': { class_type: 'SaveImage', inputs: { filename_prefix: 'Castcut' } },
    };
    const g = buildMasterCutDetailGraph(master, 'cut.png', 7)!;
    const enc = g['919']!.inputs;
    assert.deepEqual([enc['images.image_1'], enc['images.image_2'], enc['images.image_3']], [['mastercut', 0], ['900', 0], ['903', 0]]);
    assert.deepEqual(g['8']!.inputs.latent_image, ['mastercutlatent', 0]);
    assert.equal(g['924']!.inputs.sigmas, '0.845148, 0.704534, 0.414568, 0.000000');
    assert.equal(g['920'], undefined);
    assert.equal(g['921']!.inputs.noise_seed, 7);
  });

  it('no two shots in a row the same: a repeated two-shot goes in on her line, or on him listening', () => {
    const shot = (name: string, line?: string, framing = 'waist') =>
      scene(name, { allowCompanions: true }, { poseCamera: { shot: framing }, ...(line ? { line } : {}) });
    // The park (5B–5E, 2026-11-17): two two-shots back to back were the same picture.
    const cuts = masterCutsInOrder(
      [shot('5C CITY PARK · Dialogue'), shot('5B CITY PARK · Dialogue', 'What if we fight about the dishes?'), shot('5D CITY PARK · Dialogue', "That's the right answer.", 'head')],
      'Oriel'
    );
    assert.deepEqual(cuts.get('5B CITY PARK · Dialogue'), { who: 'both', shot: 'waist' });
    assert.deepEqual(cuts.get('5C CITY PARK · Dialogue'), { who: 'partner', shot: 'head' }, 'no line: him listening');
    const withLine = masterCutsInOrder([shot('7B · Dialogue'), shot('7C · Dialogue', 'Careful.')], 'Oriel');
    assert.deepEqual(withLine.get('7C · Dialogue'), { who: 'lead', shot: 'head' }, 'her line: on her');
  });

  it('the partner’s line framed close is their close-up, not the two-shot (issue #112)', () => {
    const partnerLine = (framing: string, extra: Record<string, unknown> = {}, name = '7C · Dialogue') =>
      scene(name, { allowCompanions: true }, { poseCamera: { shot: framing }, partnerLine: 'Not yet.', ...extra });
    assert.deepEqual(masterCutFor(partnerLine('head'), 'Oriel'), { who: 'partner', shot: 'head' });
    assert.deepEqual(masterCutFor(partnerLine('waist'), 'Oriel'), { who: 'both', shot: 'waist' }, 'framed wider: the two of them');
    assert.deepEqual(
      masterCutFor(partnerLine('head', { line: 'Then when?' }), 'Oriel'),
      { who: 'both', shot: 'waist' },
      'her line on it: not the partner’s shot'
    );
    // Two of the partner’s close lines in a row: the second goes wider on them, never the same cut twice.
    const cuts = masterCutsInOrder([partnerLine('head'), partnerLine('head', {}, '7D · Dialogue')], 'Oriel');
    assert.deepEqual(cuts.get('7C · Dialogue'), { who: 'partner', shot: 'head' });
    assert.deepEqual(cuts.get('7D · Dialogue'), { who: 'partner', shot: 'waist' });
  });

  it('a kept cut that holds stays, and the shot after it is planned from it (#112)', () => {
    // 7B: the partner's close line, cut as the two-shot before the rule and kept ("only new cuts").
    // 7C: her line waist up, not cut yet. Planned from the rule alone, 7C is the two-shot — the same
    // cut as the kept 7B beside it, a jump cut. Planned from the kept cut, it goes in on her.
    const b = scene('7B · Dialogue', { allowCompanions: true }, { poseCamera: { shot: 'head' }, partnerLine: 'Not yet.' });
    const c = scene('7C · Dialogue', { allowCompanions: true }, { poseCamera: { shot: 'waist' }, line: 'Then when?' });
    const fromRule = masterCutsInOrder([b, c], 'Oriel');
    assert.deepEqual(fromRule.get('7C · Dialogue'), { who: 'both', shot: 'waist' });
    const held = masterCutsInOrder([b, c], 'Oriel', shot =>
      shot === b ? masterCutOfTakeId('master-both-waist-m1x2') : null
    );
    assert.deepEqual(held.get('7B · Dialogue'), { who: 'both', shot: 'waist' }, 'kept as it is');
    assert.deepEqual(held.get('7C · Dialogue'), { who: 'lead', shot: 'head' }, 'never the same cut twice');
  });

  it('who a cut shows, from its take id', () => {
    assert.equal(masterCutWhoOf('master-partner-head-m1x2'), 'partner');
    assert.equal(masterCutWhoOf('master-both-waist-m1x2-0'), 'both');
    assert.equal(masterCutWhoOf('master-lead-head-m1x2'), 'lead');
    assert.equal(masterCutWhoOf('still-job'), null);
    assert.equal(masterCutWhoOf('master-partner-wide-1'), null);
    assert.equal(masterCutWhoOf(undefined), null);
    assert.deepEqual(masterCutOfTakeId('master-both-waist-m1x2-0'), { who: 'both', shot: 'waist' });
    assert.equal(masterCutOfTakeId('wide-1'), null);
  });

  it('a master’s size from the picture when its graph doesn’t say (a face finish)', () => {
    const header = new Uint8Array(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(header.buffer);
    view.setUint32(16, 1664);
    view.setUint32(20, 928);
    assert.deepEqual(pngSize(header), { width: 1664, height: 928 });
    assert.equal(pngSize(new Uint8Array([1, 2, 3])), null);
  });
});

describe('a face-finished master traced back to its Qwen-Image 2.1 still', () => {
  it('lists the pictures its graph loaded, the finished still first', async () => {
    const { masterGraphSources } = await import('./scene-master');
    const finish = {
      '2': { class_type: 'LoadImage', inputs: { image: 'day-partner-vl-3fe5.png' } },
      '1': { class_type: 'LoadImage', inputs: { image: 'partner-finish-2861.png' } },
      '10': { class_type: 'LoadImage', inputs: { image: ['5', 0] } },
      '3': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_edit_2511.safetensors' } },
    };
    assert.deepEqual(masterGraphSources(finish), ['partner-finish-2861.png', 'day-partner-vl-3fe5.png']);
    assert.deepEqual(masterGraphSources(null), []);
  });
});
