/**
 * A talking clip's line not read in the speaker's kept voice (issue #281): the voice engine off,
 * failing, or no kept voice. The clip still goes ahead, and the result says so (voiceReadNote) —
 * the page's notice and a run's What it did — with the delivery written for the read, which never
 * reached the clip. Before, the read's error was swallowed and the delivery dropped silently. And
 * no delivery is written for a speaker with no kept voice: it is only for that read.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runDayAnimate, type DayAnimateSteps } from '@/hooks/day-planner/day-animate-run';
import type { CharacterRecord } from '@/lib/character/os';
import type { DaySlot, DaySlotStill } from './planner';
import type { DayToolCache } from '@/lib/play/settings';
import type { SharedToolSettings } from '@/lib/settings/cache';

const CAST: Record<string, CharacterRecord> = {
  'cast-lead': {
    id: 'cast-lead',
    name: 'Oriel',
    traits: { sex: 'woman' },
    voice: { sample: 'lead-sample.wav', clip: 'lead-clip.mp4', clipWords: 'Hi.' },
  } as unknown as CharacterRecord,
  'cast-quiet': {
    id: 'cast-quiet',
    name: 'Wren',
    traits: { sex: 'woman' },
  } as unknown as CharacterRecord,
};

async function animate(input: {
  slot?: Partial<DaySlot>;
  lead?: string;
  engine?: string;
  read: DayAnimateSteps['readLine'];
}) {
  const lead = input.lead ?? 'cast-lead';
  const asked: string[] = [];
  const reads: Array<{ delivery?: string }> = [];
  let queued: Record<string, unknown> | undefined;
  const steps: DayAnimateSteps = {
    galleryEntry: () => ({ id: 'still-entry', prompt: 'A woman in a kitchen.' }),
    clipEngine: () => input.engine ?? 'minimax-h3',
    videoTool: () => ({}),
    nodeTypes: async () => null,
    uploadInput: async () => undefined,
    framing: async () => 'close',
    framedStill: async () => null,
    stillBody: async () => null,
    lineDeliveries: async lines => {
      asked.push(...lines.map(line => line.text));
      return { line: 'whispering, close to tears' };
    },
    readLine: async read => {
      reads.push(read);
      return input.read(read);
    },
    ensureVoiceClip: async () => null,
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
  const result = await runDayAnimate({
    slot: {
      id: 'night',
      label: '2G',
      location: 'kitchen',
      sceneHints: 'At the sink.',
      line: 'I can’t stay.',
      ...input.slot,
    } as DaySlot,
    still,
    imageUrl: '/still.png',
    stills: [still],
    slots: [],
    toolSettings: { dayMood: 'everyday' } as DayToolCache,
    shared: { activeCharacterId: lead, model: 'minimax-h3' } as SharedToolSettings,
    character: CAST[lead],
    lookup: id => (id ? CAST[id] : undefined),
    steps,
  });
  return { result, asked, reads, queued: queued ?? {} };
}

describe('a talking clip whose line wasn’t read in the kept voice says so (#281)', () => {
  it('the voice engine not running: the clip goes ahead, and the note names the unused delivery', async () => {
    const { result, reads, queued } = await animate({
      read: async () => ({ notRead: 'the voice engine is not running' }),
    });
    assert.equal(result.promptId, 'clip-job');
    assert.equal(reads[0]?.delivery, 'whispering, close to tears');
    assert.equal(queued.videoVoiceRead, undefined);
    assert.equal(
      result.voiceReadNote,
      'line not read in Oriel’s kept voice — the voice engine is not running; its delivery (“whispering, close to tears”) wasn’t used'
    );
  });

  it('read: no note, the read goes to the clip', async () => {
    const { result, queued } = await animate({ read: async () => 'audio/oriel-line.wav' });
    assert.equal(result.voiceReadNote, undefined);
    assert.equal(queued.videoVoiceRead, 'audio/oriel-line.wav');
  });

  it('a reader that answers nothing (an older one): said, as the engine giving back nothing', async () => {
    const { result } = await animate({ read: async () => undefined });
    assert.match(result.voiceReadNote ?? '', /— the voice engine gave back nothing;/);
  });

  it('a tone set by hand: the note has no delivery to name (the tone reaches the prompt)', async () => {
    const { result, asked } = await animate({
      slot: { lineTone: 'angry' } as Partial<DaySlot>,
      read: async () => ({ notRead: 'voice engine failed (500)' }),
    });
    assert.deepEqual(asked, []);
    assert.equal(
      result.voiceReadNote,
      'line not read in Oriel’s kept voice — voice engine failed (500)'
    );
  });

  it('no kept voice: no delivery is written for it, and the note says why', async () => {
    const { result, asked } = await animate({
      lead: 'cast-quiet',
      read: async () => ({ notRead: 'no voice kept' }),
    });
    assert.deepEqual(asked, [], 'the LLM is not asked for a delivery nobody reads');
    assert.equal(result.voiceReadNote, 'line not read in Wren’s kept voice — no voice kept');
  });

  it('not MiniMax-H3: no read is tried, so nothing to say', async () => {
    const { result, reads, asked } = await animate({
      engine: 'ltx-video-2.5',
      read: async () => ({ notRead: 'the voice engine is not running' }),
    });
    assert.equal(reads.length, 0);
    assert.deepEqual(asked, []);
    assert.equal(result.voiceReadNote, undefined);
  });
});
