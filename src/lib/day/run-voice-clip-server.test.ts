/**
 * A Cast voice kept before voice clips were cut, on a server run (settings-parity audit B11): the
 * run cuts the clip for itself, in memory, once per Cast, and never speaks over the 5 s sample.
 * Stand-ins only: no ComfyUI, no ffmpeg, no Whisper.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it, mock } from 'node:test';
import type { CharacterRecord } from '@/lib/character/os';
import type { DaySlot, DaySlotStill } from './planner';
import type { DayToolCache } from '@/lib/play/settings';
import type { SharedToolSettings } from '@/lib/settings/cache';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const SAMPLE = 'juno-sample.wav';
const FROM_CLIP = '/api/gallery/media/juno-audition.mp4';
const CUT = 'juno-voice-clip.mp4';
const WORDS = 'I never said that.';

const juno = (voice: Record<string, unknown>) =>
  ({
    id: 'juno',
    name: 'Juno',
    traits: { sex: 'woman' },
    voice: { sample: SAMPLE, ...voice },
  }) as unknown as CharacterRecord;

/** One H3 talking clip through the page and run's shared animate step. */
async function talkingClip(input: {
  lookup: (id: string | undefined) => CharacterRecord | undefined;
  ensureVoiceClip: (castId: string | null | undefined) => Promise<unknown>;
}) {
  const { runDayAnimate } = await import('@/hooks/day-planner/day-animate-run');
  let sent: Record<string, unknown> | undefined;
  const still = {
    slotId: 'evening',
    promptId: 'p-4b',
    imageUrl: '/still.png',
    status: 'completed',
  } as DaySlotStill;
  await runDayAnimate({
    slot: { id: 'evening', label: '4B', location: 'garden path', line: 'You came back.' } as DaySlot,
    still,
    imageUrl: '/still.png',
    stills: [still],
    slots: [],
    toolSettings: { dayMood: 'everyday' } as DayToolCache,
    shared: { activeCharacterId: 'juno', model: 'minimax-h3' } as SharedToolSettings,
    character: input.lookup('juno'),
    lookup: input.lookup,
    steps: {
      galleryEntry: () => ({ prompt: 'A woman on a garden path.' }),
      clipEngine: () => 'minimax-h3',
      videoTool: () => ({}),
      nodeTypes: async () => null,
      uploadInput: async () => undefined,
      framing: async () => 'close',
      framedStill: async () => null,
      stillBody: async () => null,
      lineDeliveries: async () => ({}),
      readLine: async () => ({ notRead: 'the voice engine is off' }),
      ensureVoiceClip: input.ensureVoiceClip,
      wideStill: async () => null,
      sendComfyUi: async (_prompt, options) => {
        sent = options as Record<string, unknown>;
        return 'clip-job';
      },
    },
  });
  return (sent?.queueParamsBase ?? null) as Record<string, unknown> | null;
}

/** The run's own copy of the Cast and its ensure step, as runServerAnimate builds them. */
async function runSide(
  record: CharacterRecord,
  steps: {
    cut?: (from: string) => Promise<{ clip: string; words?: string } | null>;
    words?: (clip: string) => Promise<string | undefined>;
  },
  run: object = {}
) {
  const { runEnsureVoiceClip, runVoiceClips } = await import('./run-voice-clip-server');
  const castById = new Map([[record.id, record]]);
  const prepared: Array<{ castId: string; who: string }> = [];
  const clips = runVoiceClips(run, {
    cut: steps.cut ?? (async () => null),
    words: steps.words ?? (async () => undefined),
  });
  return {
    prepared,
    lookup: (id: string | undefined) => (id ? castById.get(id) : undefined),
    ensureVoiceClip: runEnsureVoiceClip(castById, clips, prepared),
  };
}

describe('a run cuts a voice clip for itself (B11)', () => {
  it('a voice with no clip yet: the run speaks in the cut clip and its words, never the sample alone', async () => {
    const record = juno({ fromClipUrl: FROM_CLIP });
    const before = JSON.stringify(record);
    const cuts: string[] = [];
    const side = await runSide(record, {
      cut: async from => {
        cuts.push(from);
        return { clip: CUT, words: WORDS };
      },
    });
    const sent = await talkingClip(side);
    assert.ok(sent, 'the talking clip was queued');
    assert.equal(sent.videoVoiceClip, CUT);
    assert.equal(sent.videoVoiceClipWords, WORDS);
    assert.deepEqual(cuts, [FROM_CLIP]);
    assert.deepEqual(side.prepared, [{ castId: 'juno', who: 'Juno' }]);
    // The Cast record the run was given is left exactly as it was.
    assert.equal(JSON.stringify(record), before);
  });

  it('two talking clips of one Cast in a run: one cut, said once', async () => {
    const run = {};
    let cuts = 0;
    const steps = {
      cut: async () => {
        cuts += 1;
        return { clip: CUT, words: WORDS };
      },
    };
    const record = juno({ fromClipUrl: FROM_CLIP });
    const first = await runSide(record, steps, run);
    await talkingClip(first);
    const second = await runSide(record, steps, run);
    const sent = await talkingClip(second);
    assert.equal(cuts, 1);
    assert.equal(sent?.videoVoiceClip, CUT);
    assert.equal(first.prepared.length + second.prepared.length, 1);
  });

  it('a cut that fails: no talking clip, and why', async () => {
    const { VoiceClipNotReadyError, VOICE_CLIP_NOT_CUT } = await import('@/lib/cast/voice-words');
    const side = await runSide(juno({ fromClipUrl: FROM_CLIP }), { cut: async () => null });
    let sent: unknown = 'not reached';
    await assert.rejects(
      (async () => {
        sent = await talkingClip(side);
      })(),
      (error: unknown) =>
        error instanceof VoiceClipNotReadyError &&
        error.castId === 'juno' &&
        error.reason === VOICE_CLIP_NOT_CUT
    );
    assert.equal(sent, 'not reached', 'nothing queued');
  });

  it('a cut whose source can’t be recorded: said', async () => {
    const { VoiceClipNotReadyError, VOICE_CLIP_NOT_RECORDED } = await import('@/lib/cast/voice-words');
    const { VoiceClipNotRecordedError } = await import('@/lib/cast/voice-anchor-server');
    const side = await runSide(juno({ fromClipUrl: FROM_CLIP }), {
      cut: async () => {
        throw new VoiceClipNotRecordedError();
      },
    });
    await assert.rejects(
      talkingClip(side),
      (error: unknown) =>
        error instanceof VoiceClipNotReadyError && error.reason === VOICE_CLIP_NOT_RECORDED
    );
  });

  it('a cut whose words are unknown (Whisper #376), or a kept clip whose words can’t be read: no talking clip', async () => {
    const { VoiceClipNotReadyError, VOICE_WORDS_UNREADABLE } = await import('@/lib/cast/voice-words');
    const cases = [
      runSide(juno({ fromClipUrl: FROM_CLIP }), {
        cut: async () => ({ clip: CUT, words: 'people people people people' }),
      }),
      runSide(juno({ fromClipUrl: FROM_CLIP }), { cut: async () => ({ clip: CUT }) }),
      runSide(juno({ clip: CUT }), { words: async () => undefined }),
      runSide(juno({ clip: CUT, clipWords: 'people, people, people' }), {
        words: async () => 'people people people',
      }),
    ];
    for (const side of await Promise.all(cases)) {
      await assert.rejects(
        talkingClip(side),
        (error: unknown) =>
          error instanceof VoiceClipNotReadyError && error.reason === VOICE_WORDS_UNREADABLE
      );
    }
  });

  it('a kept clip whose words were never read: read once for the run, then spoken in', async () => {
    const side = await runSide(juno({ clip: CUT }), { words: async () => WORDS });
    const sent = await talkingClip(side);
    assert.equal(sent?.videoVoiceClip, CUT);
    assert.equal(sent?.videoVoiceClipWords, WORDS);
  });

  it('a voice from the player’s own recording (nothing to cut) speaks in its sample as before', async () => {
    const side = await runSide(juno({}), {});
    const sent = await talkingClip(side);
    assert.equal(sent?.videoVoiceSample, SAMPLE);
    assert.equal(sent?.videoVoiceClip, undefined);
    assert.deepEqual(side.prepared, []);
  });
});

describe('blank words are known: heard, and the clip says nothing', () => {
  it('a kept clip with blank words speaks on the page and on a run, nothing re-read', async () => {
    let reads = 0;
    const run = await runSide(juno({ clip: CUT, clipWords: '' }), {
      words: async () => {
        reads += 1;
        return undefined;
      },
    });
    const sentRun = await talkingClip(run);
    assert.equal(sentRun?.videoVoiceClip, CUT);
    assert.equal(sentRun?.videoVoiceClipWords, undefined);
    assert.equal(reads, 0);
    const pageRecord = juno({ clip: CUT, clipWords: '   ' });
    const sentPage = await talkingClip({
      lookup: id => (id === 'juno' ? pageRecord : undefined),
      ensureVoiceClip: async () => CUT,
    });
    assert.equal(sentPage?.videoVoiceClip, CUT);
  });

  it('a cut that hears nothing ("") is kept and spoken in', async () => {
    const side = await runSide(juno({ fromClipUrl: FROM_CLIP }), {
      cut: async () => ({ clip: CUT, words: '' }),
    });
    const sent = await talkingClip(side);
    assert.equal(sent?.videoVoiceClip, CUT);
  });
});

describe('the page shows the refusal where it shows clip failures', () => {
  it('stored garbage words: no clip queued, and the message is the page’s error', async () => {
    const { VoiceClipNotReadyError, voiceClipNotMadeText, VOICE_WORDS_UNREADABLE } = await import(
      '@/lib/cast/voice-words'
    );
    const pageRecord = juno({ clip: CUT, clipWords: 'people people people people' });
    let queued = false;
    const attempt = talkingClip({
      lookup: id => (id === 'juno' ? pageRecord : undefined),
      // ensureCastVoiceClip asked again and got the same answer: the stored words stay.
      ensureVoiceClip: async () => CUT,
    }).then(sent => {
      queued = sent !== null;
    });
    let message = '';
    await assert.rejects(attempt, (error: unknown) => {
      message = error instanceof VoiceClipNotReadyError ? error.message : '';
      return Boolean(message);
    });
    assert.equal(queued, false);
    assert.equal(message, voiceClipNotMadeText('Juno', VOICE_WORDS_UNREADABLE));
    // The Day/Scene page's animate catches it into its error (useDayPlannerToolOrchestrationPart2.ts)…
    const hook = fs.readFileSync(
      new URL('../../hooks/day-planner/useDayPlannerToolOrchestrationPart2.ts', import.meta.url),
      'utf8'
    );
    assert.match(
      hook,
      /await runDayAnimate\([\s\S]*?\} catch \(err\) \{\s*setError\(err instanceof Error \? err\.message/
    );
    // …which Day and Scene show on screen, not only in the console.
    for (const file of ['MobileDayToolSections.tsx', 'MobileSceneToolSections.tsx']) {
      const source = fs.readFileSync(
        new URL(`../../components/mobile/${file}`, import.meta.url),
        'utf8'
      );
      assert.match(source, /<FieldError>\{error\}<\/FieldError>/, file);
    }
  });
});

describe('page and run refuse alike when a voice clip’s words are unknown (the words-unknown rule)', () => {
  it('the same refusal, word for word, on the page and on a run', async () => {
    const { VoiceClipNotReadyError } = await import('@/lib/cast/voice-words');
    const voice = { clip: CUT, clipWords: 'people people people' };
    // The page: its ensure step (ensureCastVoiceClip) asked again and got nothing better.
    const pageRecord = juno(voice);
    const page = talkingClip({
      lookup: id => (id === 'juno' ? pageRecord : undefined),
      ensureVoiceClip: async () => CUT,
    });
    const run = talkingClip(
      await runSide(juno(voice), { words: async () => 'people people people' })
    );
    const messages: string[] = [];
    for (const attempt of [page, run]) {
      await assert.rejects(attempt, (error: unknown) => {
        if (!(error instanceof VoiceClipNotReadyError)) return false;
        messages.push(error.message);
        return true;
      });
    }
    assert.equal(messages[0], messages[1]);
    assert.match(messages[0]!, /^Juno’s talking clip wasn’t made: .+ Open Cast → Voice, then make the clip again\.$/);
  });

  it('the #376 signature: one word three times or more, and nothing else', async () => {
    const { isRepeatedWordAnswer, voiceWordsUnknown } = await import('@/lib/cast/voice-words');
    assert.equal(isRepeatedWordAnswer('people people people'), true);
    assert.equal(isRepeatedWordAnswer('People, people. People!'), true);
    assert.equal(isRepeatedWordAnswer('no no'), false);
    assert.equal(isRepeatedWordAnswer('no, no, no, I said no'), false);
    assert.equal(voiceWordsUnknown(undefined), true, 'never read');
    assert.equal(voiceWordsUnknown(null), true, 'never read');
    assert.equal(voiceWordsUnknown('people people people'), true, 'the #376 signature');
    // Blank is known: heard, and it says nothing.
    assert.equal(voiceWordsUnknown(''), false);
    assert.equal(voiceWordsUnknown('  '), false);
    assert.equal(voiceWordsUnknown(WORDS), false);
  });
});

describe('the run’s voice clip wiring (source checks)', () => {
  it('the run’s animate step prepares the clip, not `async () => null`', () => {
    const source = fs.readFileSync(new URL('./run-animate-server.ts', import.meta.url), 'utf8');
    assert.match(source, /ensureVoiceClip: runEnsureVoiceClip\(castById, voiceClips, prepared\)/);
    assert.doesNotMatch(source, /ensureVoiceClip: async \(\) => null/);
  });

  it('"Cast → Voice" comes from the labels the menus render', async () => {
    const { UI_LABELS } = await import('@/lib/app/ui-labels');
    const { castVoicePath } = await import('@/lib/cast/voice-words');
    assert.equal(castVoicePath(), `${UI_LABELS.castPage} → ${UI_LABELS.castVoiceSection}`);
    const section = fs.readFileSync(
      new URL('../../components/character/CastVoiceSection.tsx', import.meta.url),
      'utf8'
    );
    assert.match(section, /UI_LABELS\.castVoiceSection/);
  });
});
