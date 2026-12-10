import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runDayAnimate, type DayAnimateSteps } from '@/hooks/day-planner/day-animate-run';
import type { CharacterRecord } from '@/lib/character/os';
import type { DaySlot, DaySlotStill } from './planner';
import type { DayToolCache } from '@/lib/play/settings';
import type { SharedToolSettings } from '@/lib/settings/cache';

/**
 * The partner's line framed close is cut from the scene's wide as the partner's close-up
 * (scene-master.ts, issue #112). Its talking clip is the partner alone: said to the lead just off
 * frame, framed as the still is — not the two-shot's "the other one listens" with a wide hold.
 */
const records: Record<string, CharacterRecord> = {
  'cast-lead': { id: 'cast-lead', name: 'Oriel', traits: { sex: 'woman' } } as unknown as CharacterRecord,
  'cast-partner': { id: 'cast-partner', name: 'Jason', traits: { sex: 'man' } } as unknown as CharacterRecord,
};

async function animate(stillPromptId: string) {
  let text = '';
  const framingAsked: string[] = [];
  const steps: DayAnimateSteps = {
    // A cut has no Gallery entry of its own; a rendered two-shot has one.
    galleryEntry: promptId =>
      promptId.startsWith('master-')
        ? undefined
        : { id: 'still-entry', prompt: 'A woman and a man, the two of them together.' },
    clipEngine: () => 'minimax-h3',
    videoTool: () => ({}),
    nodeTypes: async () => null,
    uploadInput: async () => undefined,
    framing: async url => {
      framingAsked.push(url);
      return 'close';
    },
    framedStill: async () => null,
    stillBody: async () => null,
    lineDeliveries: async () => ({}),
    readLine: async () => undefined,
    ensureVoiceClip: async () => null,
    wideStill: async () => null,
    sendComfyUi: async prompt => {
      text = prompt;
      return 'clip-job';
    },
  };
  const still = {
    slotId: 'night',
    promptId: stillPromptId,
    imageUrl: '/still.png',
    status: 'completed',
  } as DaySlotStill;
  await runDayAnimate({
    slot: {
      id: 'night',
      label: '7C',
      location: 'stairwell',
      sceneHints: 'Oriel and Jason, the two of them together. Jason says: “Not yet.”',
      poseCamera: { shot: 'head' },
      partnerLine: 'Not yet.',
    } as DaySlot,
    still,
    imageUrl: '/still.png',
    stills: [still],
    slots: [],
    toolSettings: { partnerCharacterId: 'cast-partner', dayMood: 'everyday' } as DayToolCache,
    shared: { activeCharacterId: 'cast-lead', model: 'minimax-h3' } as SharedToolSettings,
    character: records['cast-lead'],
    lookup: id => (id ? records[id] : undefined),
    steps,
  });
  return { text, framingAsked };
}

describe('the partner’s close-up talks to the lead off frame (issue #112)', () => {
  it('a cut on the partner: one person, said just off camera, framed as the still is', async () => {
    const { text, framingAsked } = await animate('master-partner-head-m1x2');
    assert.match(text, /He stops where he is/);
    assert.match(text, /just off camera beside the lens/);
    assert.doesNotMatch(text, /listens and reacts/);
    assert.doesNotMatch(text, /Wide shot, full body/);
    assert.deepEqual(framingAsked, ['/still.png'], 'its framing read from the still, as hers is');
  });

  it('the two-shot, as before: the lead in frame, listening', async () => {
    const { text, framingAsked } = await animate('still-job');
    assert.match(text, /listens and reacts/);
    assert.match(text, /Wide shot, full body/);
    assert.deepEqual(framingAsked, []);
  });
});
