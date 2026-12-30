/**
 * A talking clip's line not read in the speaker's kept voice (issue #281): the voice engine off,
 * failing, or no kept voice. The clip still goes ahead, and the result says so (voiceReadNote) —
 * the page's notice and a run's What it did — with the delivery written for the read, which never
 * reached the clip. Before, the read's error was swallowed and the delivery dropped silently. And
 * no delivery is written for a speaker with no kept voice: it is only for that read.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  runDayAnimate,
  voiceReadNote,
  type DayAnimateSteps,
} from '@/hooks/day-planner/day-animate-run';
import { VOICE_READ_FAILED, VOICE_READ_NO_VOICE } from '@/lib/cast/voice-read-url';
import { H3_GUIDE_NODE, H3_REF_NODE, H3_REQUIRED_NODE } from '@/lib/engine/h3-renderer';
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
  /** The LLM's delivery for the line. */
  delivery?: string;
  /** ComfyUI's node types (null: not known). */
  nodeTypes?: Set<string> | null;
  /** The still's prompt (two people: a reply makes it a conversation). */
  stillPrompt?: string;
  read: DayAnimateSteps['readLine'];
}) {
  const lead = input.lead ?? 'cast-lead';
  const asked: string[] = [];
  const reads: Array<{ delivery?: string }> = [];
  let queued: Record<string, unknown> | undefined;
  const steps: DayAnimateSteps = {
    galleryEntry: () => ({ id: 'still-entry', prompt: input.stillPrompt ?? 'A woman in a kitchen.' }),
    clipEngine: () => input.engine ?? 'minimax-h3',
    videoTool: () => ({}),
    nodeTypes: async () => input.nodeTypes ?? null,
    uploadInput: async () => undefined,
    framing: async () => 'close',
    framedStill: async () => null,
    stillBody: async () => null,
    lineDeliveries: async lines => {
      asked.push(...lines.map(line => line.text));
      return { line: input.delivery ?? 'whispering, close to tears' };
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
  it('the voice engine not running: the clip goes ahead with the delivery as its label, and says the voice wasn’t used', async () => {
    const { result, reads, queued } = await animate({
      read: async () => ({ notRead: 'the voice engine failed' }),
    });
    assert.equal(result.promptId, 'clip-job');
    assert.equal(reads[0]?.delivery, 'whispering, close to tears');
    assert.equal(queued.videoVoiceRead, undefined);
    assert.equal(queued.videoLineDelivery, 'whispering');
    // The delivery reached the clip: it didn't go unused.
    assert.equal(
      result.voiceReadNote,
      'Oriel’s kept voice wasn’t used for this line — the voice engine failed'
    );
  });

  it('ComfyUI without H3’s reference model: no label (the plain model never puts it in), and the note says the delivery went unused', async () => {
    const { result, queued } = await animate({
      nodeTypes: new Set([H3_REQUIRED_NODE, H3_GUIDE_NODE, 'LoadImage']),
      read: async () => ({ notRead: 'the voice engine failed' }),
    });
    assert.equal(queued.videoLineDelivery, undefined);
    assert.match(result.voiceReadNote ?? '', /the written delivery \(“whispering, close to tears”\) went unused$/);
    // With the node list it has both: the label goes.
    const ready = await animate({
      nodeTypes: new Set([H3_REQUIRED_NODE, H3_REF_NODE, H3_GUIDE_NODE]),
      read: async () => ({ notRead: 'the voice engine failed' }),
    });
    assert.equal(ready.queued.videoLineDelivery, 'whispering');
  });

  it('a delivery too long for a label: not sent, and the note still says it went unused', async () => {
    const { result, queued } = await animate({
      delivery: 'soft and slow as if remembering something painful',
      read: async () => ({ notRead: 'the voice engine failed' }),
    });
    assert.equal(queued.videoLineDelivery, undefined);
    assert.equal(
      result.voiceReadNote,
      'Oriel’s kept voice wasn’t used for this line — the voice engine failed; the written delivery (“soft and slow as if remembering something painful”) went unused'
    );
  });

  it('no label when the read worked, a tone is set, the line is a sound or dubbed, or no kept voice', async () => {
    const failed: DayAnimateSteps['readLine'] = async () => ({ notRead: 'the voice engine failed' });
    const cases: Array<[string, Parameters<typeof animate>[0]]> = [
      ['read', { read: async () => 'audio/oriel-line.wav' }],
      ['tone', { slot: { lineTone: 'angry' } as Partial<DaySlot>, read: failed }],
      ['sound line', { slot: { line: 'Haaah...' } as Partial<DaySlot>, read: failed }],
      ['dubbed', { slot: { lineLanguage: 'French' } as Partial<DaySlot>, read: failed }],
      ['no kept voice', { lead: 'cast-quiet', read: async () => ({ notRead: VOICE_READ_NO_VOICE }) }],
      ['LTX', { engine: 'ltx-video-2.5', read: failed }],
      [
        'conversation',
        {
          slot: { replyLine: 'Then go.' } as Partial<DaySlot>,
          stillPrompt: 'Two people in a kitchen: a woman and a man.',
          read: failed,
        },
      ],
    ];
    for (const [name, input] of cases) {
      const { queued, reads } = await animate(input);
      assert.equal(queued.videoLineDelivery, undefined, name);
      // Really a conversation: nothing is read for it.
      if (name === 'conversation') assert.equal(reads.length, 0);
    }
  });

  it('read: no note, the read goes to the clip', async () => {
    const { result, queued } = await animate({ read: async () => 'audio/oriel-line.wav' });
    assert.equal(result.voiceReadNote, undefined);
    assert.equal(queued.videoVoiceRead, 'audio/oriel-line.wav');
  });

  it('a reader that answers nothing (an older one): said, as the engine giving back nothing', async () => {
    const { result } = await animate({
      delivery: 'soft and slow',
      read: async () => undefined,
    });
    assert.match(result.voiceReadNote ?? '', /— the voice engine gave back nothing; the written delivery/);
  });

  it('a tone set by hand: the note has no delivery to name (the tone reaches the prompt)', async () => {
    const { result, asked } = await animate({
      slot: { lineTone: 'angry' } as Partial<DaySlot>,
      read: async () => ({ notRead: 'this account can’t use the voice sample' }),
    });
    assert.deepEqual(asked, []);
    assert.equal(
      result.voiceReadNote,
      'Oriel’s kept voice wasn’t used for this line — this account can’t use the voice sample'
    );
  });

  it('no kept voice: no delivery is written for it, and the note says why', async () => {
    const { result, asked } = await animate({
      lead: 'cast-quiet',
      read: async () => ({ notRead: VOICE_READ_NO_VOICE }),
    });
    assert.deepEqual(asked, [], 'the LLM is not asked for a delivery nobody reads');
    assert.equal(
      result.voiceReadNote,
      'Wren has no kept voice, so the line used the clip’s own voice'
    );
  });

  it('no Cast name known: the note says “The speaker”', () => {
    assert.equal(
      voiceReadNote({ who: ' ', why: VOICE_READ_FAILED, delivery: 'softly' }),
      'The speaker’s kept voice wasn’t used for this line — the voice engine failed; the written delivery (“softly”) went unused'
    );
    assert.equal(
      voiceReadNote({ why: VOICE_READ_NO_VOICE }),
      'The speaker has no kept voice, so the line used the clip’s own voice'
    );
  });

  it('not MiniMax-H3: no read is tried, so nothing to say', async () => {
    const { result, reads, asked } = await animate({
      engine: 'ltx-video-2.5',
      read: async () => ({ notRead: VOICE_READ_FAILED }),
    });
    assert.equal(reads.length, 0);
    assert.deepEqual(asked, []);
    assert.equal(result.voiceReadNote, undefined);
  });

  it('carries stillCheckNote through animateKeptWithChecks on the page (#993)', async () => {
    const { animateKeptWithChecks, withVoiceNote } = await import('./animate-kept');
    const logs: Array<{ kind: string; detail: string }> = [];
    const note = 'Framing could not be checked (detector offline).';
    await animateKeptWithChecks({
      name: 'Kitchen',
      line: '',
      steps: {
        animateOnce: async () => withVoiceNote(true, undefined, note),
        kept: () => ({ clipUrl: '/clip.mp4', clipPromptId: 'clip-1' }),
        hear: async () => ({ wrong: false }),
        drift: async () => ({ drifted: false, reasons: [] }),
        recordChecks: () => {},
        log: (kind, detail) => logs.push({ kind, detail }),
      },
    });
    assert.ok(
      logs.some(entry => entry.kind === 'animated' && entry.detail === `Kitchen: ${note}`),
      `expected stillCheckNote in logs, got: ${JSON.stringify(logs)}`
    );
  });
});

describe('a talking clip that can’t take a delivery says what it is (#281)', () => {
  const failed: DayAnimateSteps['readLine'] = async () => ({ notRead: 'the voice engine failed' });
  it('LTX-2.5, two people talking: marked; one speaker on MiniMax-H3, a tone, a sound line: not', async () => {
    const ltx = await animate({ engine: 'ltx-video-2.5', read: failed });
    assert.equal(ltx.result.deliveryUnfit, 'ltx');
    const conversation = await animate({
      slot: { replyLine: 'Then go.' } as Partial<DaySlot>,
      stillPrompt: 'Two people in a kitchen: a woman and a man.',
      read: failed,
    });
    assert.equal(conversation.result.deliveryUnfit, 'conversation');
    for (const [name, input] of [
      ['one speaker on H3', { read: failed }],
      ['tone', { engine: 'ltx-video-2.5', slot: { lineTone: 'angry' } as Partial<DaySlot>, read: failed }],
      ['sound line', { engine: 'ltx-video-2.5', slot: { line: 'Haaah...' } as Partial<DaySlot>, read: failed }],
    ] as Array<[string, Parameters<typeof animate>[0]]>) {
      const { result } = await animate(input);
      assert.equal(result.deliveryUnfit, undefined, name);
    }
  });
});
