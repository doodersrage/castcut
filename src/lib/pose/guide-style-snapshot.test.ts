/**
 * Snapshots of what a pose-guided still sends, per engine and guide style (issue #121): the Day
 * and Story positive prompts, the final positive and negative after queue steering, and the drawn
 * Image 3 guide (every canvas call, recorded and hashed). Retiring the legacy drawing must leave all of these
 * unchanged, and so must later changes that don't mean to touch them.
 *
 * Also a prompt saved with the old legacy guide wording, queued again: it keeps its treatment
 * (the Rapid AIO gray-outline rewrite, the legacy negative).
 *
 * Update after an intended change: POSE_SNAPSHOT_UPDATE=1 and run this file, then review the diff.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setOffPageCanvas } from '@/lib/media/off-page-canvas';
import { buildDayPoseGuide } from '@/lib/day/pose-guide';
import { buildDaySlotPrompt, DEFAULT_DAY_SLOTS } from '@/lib/day/planner';
import { applyQueuePromptSteering } from '@/lib/queue/prompt-prep';
import { withRoleplayPoseGuidePrompt } from '@/lib/story/roleplay';
import { poseGuidePromptBlock, type PoseGuideStylePreference } from './guide-prompt';

const SNAPSHOT_PATH = fileURLToPath(new URL('./guide-style-snapshot.json', import.meta.url));
const UPDATE = process.env.POSE_SNAPSHOT_UPDATE === '1';

const MODELS = [
  'flux-2-klein-9b-distilled',
  'qwen-rapid-aio-edit',
  'qwen-image-edit-2511',
  'qwen-image-edit-2511-lightning-8',
] as const;
const STYLES: PoseGuideStylePreference[] = ['openpose', 'openpose-hands'];
const BEATS = [
  { id: 'solo', slot: 1, text: 'She sits on a park bench reading a book', headcount: 1 },
  {
    id: 'duo',
    slot: 0,
    text: 'Mara and Theo, the two of them together, dancing close in the living room',
    headcount: 2,
  },
] as const;
const NEGATIVE = 'blurry, lowres';

const round = (value: unknown): unknown =>
  typeof value === 'number' ? Math.round(value * 1000) / 1000 : value;

/** A canvas that records every property set and call, so the drawn guide can be compared. */
function recordingCanvas(log: string[]) {
  return (width: number, height: number) => {
    log.length = 0;
    log.push(`canvas ${width}x${height}`);
    const state: Record<string, unknown> = {};
    const ctx = new Proxy(state, {
      get(target, key) {
        if (typeof key !== 'string') return undefined;
        if (key in target) return target[key];
        return (...args: unknown[]) => {
          log.push(`${key}(${args.map(arg => JSON.stringify(round(arg))).join(',')})`);
          return undefined;
        };
      },
      set(target, key, value) {
        if (typeof key === 'string') {
          target[key] = value;
          log.push(`${key}=${JSON.stringify(round(value))}`);
        }
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, toPng: async () => new Uint8Array() };
  };
}

type Snapshot = Record<string, unknown>;

async function capture(): Promise<Snapshot> {
  const out: Snapshot = {};
  const log: string[] = [];
  setOffPageCanvas({
    decode: async () => {
      throw new Error('not used');
    },
    canvas: recordingCanvas(log),
  });
  for (const model of MODELS) {
    for (const style of STYLES) {
      for (const beat of BEATS) {
        const guide = await buildDayPoseGuide(
          DEFAULT_DAY_SLOTS[beat.slot]!.id,
          beat.text,
          model,
          {
            stylePreference: style,
            aspect: { width: 1024, height: 1536 },
            headcount: beat.headcount,
            references: [],
            library: [],
          } as never
        );
        const slot = { ...DEFAULT_DAY_SLOTS[beat.slot]!, sceneHints: beat.text };
        const dayPositive = buildDaySlotPrompt({
          slot,
          hasPlate: true,
          plateSource: 'keeper',
          poseGuide: true,
          poseGuideStyle: guide.stylePreference,
          poseLeadPosition: guide.leadPosition,
          poseCamera: guide.camera,
          model,
          realismMode: 'realistic',
          allowCompanions: beat.headcount > 1,
        });
        const final = applyQueuePromptSteering({
          positive: dayPositive,
          negative: NEGATIVE,
          model,
          realismMode: 'realistic',
          anatomyMode: 'standard',
          tool: 'day',
        });
        const storyPositive = withRoleplayPoseGuidePrompt(
          `${beat.text}.`,
          true,
          'realistic',
          model,
          {
            style: guide.stylePreference,
            headcount: guide.figureCount,
            leadPosition: null,
          }
        );
        out[`${model} | ${style} | ${beat.id}`] = {
          guide: {
            style: guide.style,
            stylePreference: guide.stylePreference,
            figureCount: guide.figureCount,
            leadPosition: guide.leadPosition,
            camera: guide.camera,
            label: guide.label,
            poseKey: guide.poseKey,
            canvas: guide.canvas,
            // Every canvas call, hashed (the full log is ~1,000 lines a guide).
            drawn: {
              calls: log.length,
              sha256: createHash('sha256').update(log.join('\n')).digest('hex'),
            },
          },
          dayPositive,
          finalPositive: final.positive,
          finalNegative: final.negative ?? null,
          storyPositive,
        };
      }
    }
  }
  // A prompt saved with the legacy guide wording (before v2.3.3), queued again.
  const legacyPrompt = `She walks along the pier at golden hour.\n${poseGuidePromptBlock('realistic', {
    headcount: 1,
    imageAttached: true,
    style: 'legacy',
  })}`;
  for (const model of MODELS) {
    const final = applyQueuePromptSteering({
      positive: legacyPrompt,
      negative: NEGATIVE,
      model,
      realismMode: 'realistic',
      anatomyMode: 'standard',
      tool: 'day',
    });
    out[`${model} | re-queued legacy-cue prompt`] = {
      input: legacyPrompt,
      finalPositive: final.positive,
      finalNegative: final.negative ?? null,
    };
  }
  return out;
}

describe('pose guide prompts and drawings per engine (snapshot)', () => {
  let actual: Snapshot = {};
  before(async () => {
    actual = await capture();
    if (UPDATE) writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(actual, null, 2)}\n`);
  });
  after(() => setOffPageCanvas(null));

  const expected = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as Snapshot;
  it('covers the same cases', () => {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  });
  for (const key of Object.keys(expected)) {
    it(key, () => {
      assert.deepEqual(actual[key], expected[key]);
    });
  }
});
