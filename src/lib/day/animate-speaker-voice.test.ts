import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runDayAnimate, type DayAnimateSteps } from '@/hooks/day-planner/day-animate-run';
import type { CharacterRecord } from '@/lib/character/os';
import type { DaySlot, DaySlotStill } from './planner';
import type { DayToolCache } from '@/lib/play/settings';
import type { SharedToolSettings } from '@/lib/settings/cache';

/**
 * A talking clip on MiniMax-H3 speaks in its speaker's kept voice clip, cut on the spot for a voice
 * kept before clips were (ensureVoiceClip). A partner's line is the partner's voice: the lead's clip
 * was cut instead, and the partner's clip stayed missing, so the partner spoke over the 5 s sample —
 * the recording whose own words ("This is what I sound like") leaked into clips (issue #114).
 */
function cast(): Record<string, CharacterRecord> {
  return {
    'cast-lead': {
      id: 'cast-lead',
      name: 'Oriel',
      traits: { sex: 'woman' },
      voice: { sample: 'lead-sample.wav', clip: 'lead-clip.mp4', clipWords: 'Hi, I’m Oriel.' },
    } as unknown as CharacterRecord,
    'cast-partner': {
      id: 'cast-partner',
      name: 'Jason',
      traits: { sex: 'man' },
      // Kept before voice clips were cut: a sample, the clip it came from, no clip yet.
      voice: { sample: 'partner-sample.wav', fromClipUrl: '/partner-audition.mp4' },
    } as unknown as CharacterRecord,
  };
}

async function animate(slot: Partial<DaySlot>) {
  const records = cast();
  const ensured: Array<string | null | undefined> = [];
  let queued: Record<string, unknown> | undefined;
  const steps: DayAnimateSteps = {
    galleryEntry: () => ({ id: 'still-entry', prompt: 'A woman and a man, the two of them together.' }),
    clipEngine: () => 'minimax-h3',
    videoTool: () => ({}),
    nodeTypes: async () => null,
    uploadInput: async () => undefined,
    framing: async () => 'wide',
    framedStill: async () => null,
    stillBody: async () => null,
    lineDeliveries: async () => ({}),
    readLine: async () => undefined,
    ensureVoiceClip: async castId => {
      ensured.push(castId);
      // The page cuts the clip and writes it on the Cast record.
      const record = castId ? records[castId] : undefined;
      if (record?.voice && !record.voice.clip) {
        record.voice = { ...record.voice, clip: `${castId}-clip.mp4`, clipWords: 'Hey, it’s me.' };
      }
      return null;
    },
    wideStill: async () => null,
    sendComfyUi: async (_prompt, options) => {
      queued = options.queueParamsBase as Record<string, unknown>;
      return 'clip-job';
    },
  };
  const still = {
    slotId: 'night',
    promptId: 'still-job',
    imageUrl: '/still.png',
    status: 'completed',
  } as DaySlotStill;
  await runDayAnimate({
    slot: {
      id: 'night',
      label: '2G',
      location: 'kitchen',
      sceneHints: 'Oriel and Jason, the two of them together.',
      poseCamera: { shot: 'waist' },
      ...slot,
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
  return { ensured, queued: queued ?? {} };
}

describe('a talking clip gets its speaker’s voice clip (issue #114)', () => {
  it('the partner’s line: the partner’s clip is cut and sent, not the lead’s', async () => {
    const { ensured, queued } = await animate({ partnerLine: 'Not yet.' });
    assert.deepEqual(ensured, ['cast-partner']);
    assert.equal(queued.videoVoiceWho, 'He');
    assert.equal(queued.videoVoiceSample, 'partner-sample.wav');
    assert.equal(queued.videoVoiceClip, 'cast-partner-clip.mp4');
  });

  it('her own line: hers, as before', async () => {
    const { ensured, queued } = await animate({ line: 'Morning.', partnerLine: 'Not yet.' });
    assert.deepEqual(ensured, ['cast-lead']);
    assert.equal(queued.videoVoiceClip, 'lead-clip.mp4');
    assert.equal(queued.videoVoiceWho, undefined);
  });
});
