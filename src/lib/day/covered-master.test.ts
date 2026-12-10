import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coveredMasterCuts, buildMasterCutDetailGraph, MASTER_CUT_KEEP_PROMPT_SOLO, MASTER_CUT_KEEP_PROMPT } from './scene-master';
import { MASTER_CUT_SECONDS_GUESS, normalizeSceneRun, runMasterCuts, runQueue, type SceneRun } from './scene-run';
import { withKeptNewTake, type SavedScene } from './scenes';
import { masterCutMadeFrom } from './take-made-from';
import type { PlannedShot } from './script-shots';

/** Covered moments shot from one master (item 5 of the Short brief, 2026-12-03). */
const scene = (id: string, name: string, extra: Partial<SavedScene['slot']> = {}, rest: Partial<SavedScene> = {}): SavedScene =>
  ({
    id,
    castId: 'mara',
    name,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee', ...extra },
    takes: [],
    fromScript: { scriptId: 'sc', sceneId: 'int-kitchen-morning', shotId: id },
    createdAt: 1,
    updatedAt: 1,
    ...rest,
  }) as SavedScene;

const shot = (id: string, framing: PlannedShot['framing'], madeSceneId: string, extra: Partial<PlannedShot> = {}): PlannedShot => ({
  id,
  sceneId: 'int-kitchen-morning',
  purpose: framing === 'full' ? 'establishing' : 'action',
  framing,
  who: ['MARA'],
  seconds: 3,
  madeSceneId,
  ...extra,
});

describe('a covered moment shot from its wide', () => {
  it("its close is cut from its wide — her alone too; the card's Scene never; an uncovered scene never", () => {
    const scenes = [
      scene('wide', '1A · Establishing', { poseCamera: { shot: 'full' } }),
      scene('close', '1B · Close', { poseCamera: { shot: 'head' } }),
      scene('card', 'Morning', {}, { fromDaySlot: 'morning' }),
      scene('other', '2A · Night', { poseCamera: { shot: 'waist' } }),
    ];
    const script = {
      shots: [
        shot('w', 'full', 'wide'),
        shot('c', 'head', 'close', { cover: true }),
        shot('k', 'waist', 'card'),
        { ...shot('o', 'waist', 'other'), sceneId: 'int-bedroom-night' },
      ],
    };
    assert.deepEqual(coveredMasterCuts(script, scenes, 'Mara'), {
      close: { master: 'wide', who: 'lead', shot: 'head' },
    });
    // Not covered: nothing cut (Scene's own masters are the Shoot from the masters button's).
    assert.deepEqual(coveredMasterCuts({ shots: script.shots.map(({ cover: _c, ...rest }) => rest) }, scenes), {});
  });

  it('a Preview cuts nothing; the run estimate counts a detail pass for each cut', () => {
    const run = {
      id: 'r',
      castId: 'mara',
      label: 'Short',
      items: [
        { sceneId: 'wide', include: true },
        { sceneId: 'close', include: true },
      ],
      maxTakes: 10,
      maxMinutes: 60,
      skipKept: false,
      state: 'prepared',
      position: 0,
      log: [],
      createdAt: 1,
      updatedAt: 1,
      masterCuts: { close: { master: 'wide', who: 'lead', shot: 'head' } },
    } as SceneRun;
    const scenes = [scene('wide', '1A · Establishing'), scene('close', '1B · Close')];
    const queue = runQueue(run, scenes, 200);
    assert.deepEqual(
      queue.queued.map(entry => [entry.sceneId, entry.estimateSec, entry.engine]),
      [
        ['wide', 200, 'Short’s engine'],
        ['close', MASTER_CUT_SECONDS_GUESS, 'cut from its wide + detail pass'],
      ]
    );
    assert.equal(queue.totalSec, 200 + MASTER_CUT_SECONDS_GUESS);
    assert.deepEqual(runMasterCuts({ ...run, tier: 'preview' }), {});
    assert.deepEqual(runMasterCuts({ ...run, tier: 'final' }), run.masterCuts);
    // Stored and read back; a broken entry dropped, an old run (none) reads as before.
    const read = normalizeSceneRun({ ...run, masterCuts: { ...run.masterCuts, bad: { master: '', who: 'x' } } })!;
    assert.deepEqual(read.masterCuts, run.masterCuts);
    const { masterCuts: _none, ...old } = run;
    assert.equal(normalizeSceneRun(old)!.masterCuts, undefined);
  });

  it("a solo wide's detail pass names only her face; a two-shot's names both", () => {
    const graph = (withPartner: boolean) => ({
      '1': { class_type: 'VAELoader', inputs: {} },
      '2': {
        class_type: 'TextEncodeQwenImage21',
        inputs: { prompt: 'x', 'images.image_1': ['9', 0], ...(withPartner ? { 'images.image_2': ['10', 0] } : {}) },
      },
      '3': { class_type: 'SamplerCustomAdvanced', inputs: {} },
      '4': { class_type: 'ManualSigmas', inputs: { sigmas: '1, 0.85, 0.5, 0' } },
    });
    const solo = buildMasterCutDetailGraph(graph(false), 'cut.png', 1)!;
    const both = buildMasterCutDetailGraph(graph(true), 'cut.png', 1)!;
    assert.equal(solo['2']!.inputs.prompt, MASTER_CUT_KEEP_PROMPT_SOLO);
    assert.equal(both['2']!.inputs.prompt, MASTER_CUT_KEEP_PROMPT);
  });
});

describe('the detail pass from a master rendered through Castcut’s Qwen-Image 2.1 node', () => {
  it('is built from it (its pictures image_N): the cut first, then her face', () => {
    const graph = {
      '1': { class_type: 'VAELoader', inputs: {} },
      '2': { class_type: 'CastcutEncodeQwenImage21', inputs: { prompt: 'x', image_1: ['9', 0], resolution: 1248 } },
      '3': { class_type: 'SamplerCustomAdvanced', inputs: {} },
      '4': { class_type: 'ManualSigmas', inputs: { sigmas: '1, 0.85, 0.5, 0' } },
      '9': { class_type: 'LoadImage', inputs: { image: 'face.png' } },
    };
    const detail = buildMasterCutDetailGraph(graph, 'cut.png', 1)!;
    assert.ok(detail, 'built');
    assert.deepEqual(detail['2']!.inputs.image_1, ['mastercut', 0]);
    assert.deepEqual(detail['2']!.inputs.image_2, ['9', 0]);
    assert.equal(detail['2']!.inputs['images.image_1'], undefined);
    assert.equal(detail['2']!.inputs.prompt, MASTER_CUT_KEEP_PROMPT_SOLO);
  });

  // #112 (the owner's answer 2026-12-10, "only new cuts"): a Short run plans a covered moment's
  // new cuts around the ones already kept, as Shoot from the masters does — a run-kept two-shot
  // on the partner's close line stays, and her uncut line after it goes in on her, not a second
  // two-shot beside it (a jump cut).
  it('plans around a cut already kept: no second two-shot beside it', () => {
    const two = { allowCompanions: true };
    const wide = scene('wide', '1A · Establishing', { poseCamera: { shot: 'full' } }, {
      ...two,
      takes: [{ id: 'wide-1', promptId: 'wide-1', imageUrl: '/wide.png', at: 1 }],
      keptTakeId: 'wide-1',
    });
    const partnerClose = scene('pc', '1B · Dialogue', { poseCamera: { shot: 'head' }, partnerLine: 'Not yet.' }, two);
    const keptBefore = withKeptNewTake(
      partnerClose,
      { id: 'master-both-waist-1', imageUrl: '/cut.png', ...masterCutMadeFrom(partnerClose, wide) },
      2,
      'run'
    );
    const herLine = scene('hl', '1C · Dialogue', { poseCamera: { shot: 'waist' }, line: 'Then when?' }, two);
    const script = {
      shots: [shot('w', 'full', 'wide'), shot('b', 'head', 'pc', { cover: true }), shot('c', 'waist', 'hl', { cover: true })],
    };
    assert.deepEqual(coveredMasterCuts(script, [wide, keptBefore, herLine], 'Mara'), {
      pc: { master: 'wide', who: 'both', shot: 'waist' },
      hl: { master: 'wide', who: 'lead', shot: 'head' },
    });
    // Not cut yet: the new rule for both.
    assert.deepEqual(coveredMasterCuts(script, [wide, partnerClose, herLine], 'Mara'), {
      pc: { master: 'wide', who: 'partner', shot: 'head' },
      hl: { master: 'wide', who: 'both', shot: 'waist' },
    });
  });
});
