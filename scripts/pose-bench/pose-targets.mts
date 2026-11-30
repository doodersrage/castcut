/**
 * Pose bench (POSE_PLAN phase 2): the target pose Day checks each gold still against, rebuilt with
 * the app's own plan and guide builder (planDaySlotPose, buildDayPoseGuide on the server canvas).
 *
 *   node --import tsx scripts/pose-bench/pose-targets.mts <gold-dir> --input <ComfyUI input>
 *
 * Reads <gold-dir>/gold.jsonl, writes <gold-dir>/targets.json (engine|key → pose key, people,
 * aspect). A row may carry its own `setting`, `camera` (the Camera row's pick) and `companions`;
 * without a `setting` it is a report card cell (card-entry.ts), alone. `judged: false` marks a cell
 * Day sends without its guide and so never pose-checks (planTakePoseGuide). Each rebuilt guide is compared with the guide its stills were queued with, by file tag
 * and pixel by pixel. Engines whose graphs drop the guide (Qwen-Image 2.1, Fibo 2.0) have none to
 * compare: they go through the same code, marked `checked: false`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { buildDayPoseGuide } from '../../src/lib/day/pose-guide-server';
import { DAY_WIDE_CANVAS } from '../../src/lib/day/still-plan';
import type { DaySlotId } from '../../src/lib/day/planner';
import { planDaySlotPose, plannedSlotPosture } from '../../src/lib/day/slot-pose';
import { DEFAULT_POSE_GUIDE_STYLE, poseGuideStyleForModel } from '../../src/lib/pose/guide-prompt';
import { planTakePoseGuide } from '../../src/lib/day/take-plan';
import type { PoseCameraChoice } from '../../src/lib/pose/camera-shot';
import { cardEntry } from './card-entry';

type Gold = {
  engine: string;
  key: string;
  mood: string;
  layout: string;
  /** The Day slot it was queued in: the guide's small variations follow it. */
  slotId: DaySlotId;
  cardBeat: string;
  guide: string | null;
  setting?: string;
  camera?: PoseCameraChoice | null;
  companions?: boolean;
};
const dir = process.argv[2];
const at = process.argv.indexOf('--input');
const input = at > 0 ? process.argv[at + 1] : undefined;
if (!dir || !input) throw new Error('usage: pose-targets.mts <gold-dir> --input <ComfyUI input>');
const gold = readFileSync(join(dir, 'gold.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line) as Gold);

const cells = new Map<string, Gold>();
for (const row of gold) {
  const id = `${row.engine}|${row.key}`;
  const seen = cells.get(id);
  if (seen && seen.guide !== row.guide) throw new Error(`${id}: two guides`);
  cells.set(id, row);
}

const raw = async (bytes: Buffer | string) =>
  sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const targets: Record<string, unknown> = {};
const bad: string[] = [];
let same = 0;
let tagOnly = 0;
let unchecked = 0;
for (const [id, cell] of cells) {
  const { beat, setting } = cell.setting
    ? { beat: cell.cardBeat, setting: cell.setting }
    : cardEntry(cell.layout);
  if (beat !== cell.cardBeat) throw new Error(`${id}: the beat changed since its capture`);
  const slot = {
    id: cell.slotId,
    poseLayout: cell.layout,
    sceneHints: beat,
    location: setting,
    ...(cell.camera ? { poseCamera: cell.camera } : {}),
  } as never;
  const plan = planDaySlotPose({
    slot,
    dayMood: cell.mood,
    intimateMix: 'solo',
    allowCompanions: cell.companions === true,
    model: cell.engine,
  });
  const built = await buildDayPoseGuide(cell.slotId, plan.sceneText, cell.engine, {
    ...plan.options,
    stylePreference: poseGuideStyleForModel(DEFAULT_POSE_GUIDE_STYLE, cell.engine),
    aspect: { ...DAY_WIDE_CANVAS },
    library: [],
  });
  const tag = built.file.name.replace(/-\d+\.png$/, '');
  let check: string | null = null;
  if (cell.guide) {
    const tagOk = cell.guide.replace(/-[0-9a-f]{16}\.png$/, '') === tag;
    const path = join(input, cell.guide);
    let diff = -1;
    if (existsSync(path)) {
      const mine = await raw(Buffer.from(await built.file.arrayBuffer()));
      const theirs = await raw(readFileSync(path));
      if (mine.info.width === theirs.info.width && mine.info.height === theirs.info.height) {
        let off = 0;
        for (let p = 0; p < mine.data.length; p += 3) {
          const delta = Math.max(
            Math.abs(mine.data[p]! - theirs.data[p]!),
            Math.abs(mine.data[p + 1]! - theirs.data[p + 1]!),
            Math.abs(mine.data[p + 2]! - theirs.data[p + 2]!)
          );
          // Past a smoothed edge: the browser's canvas and the server's blend edges differently.
          if (delta > 96) off += 1;
        }
        diff = off / (mine.info.width * mine.info.height);
      }
    }
    if (tagOk && diff >= 0 && diff < 0.002) {
      same += 1;
      check = 'same';
    } else {
      if (tagOk) tagOnly += 1;
      check = 'different';
      bad.push(`${id}: ${tagOk ? 'same tag' : `${tag} ≠ ${cell.guide}`}, pixels off ${diff}`);
    }
  } else unchecked += 1;
  // The bench's people: a woman, and with companions her boyfriend.
  const unguided = planTakePoseGuide({
    slot,
    stillModel: cell.engine,
    dayMood: cell.mood as never,
    intimateEnabled: false,
    intimateMix: 'solo',
    allowCompanions: cell.companions === true,
    skippedForIdentity: false,
    wordsOnlyRedo: false,
    partnerNoun: plan.headcount > 1 ? 'man' : null,
    leadNoun: 'woman',
  }).skip;
  targets[id] = {
    poseKey: built.poseKey,
    tag,
    aspect: built.canvas.width / built.canvas.height,
    people: built.keypoints,
    beat,
    plannedPosture: plannedSlotPosture({
      slot: { poseLayout: cell.layout, sceneHints: beat },
      dayMood: cell.mood,
      headcount: built.figureCount,
    }),
    checked: check === 'same',
    ...(unguided ? { judged: false } : {}),
    check,
  };
}
writeFileSync(join(dir, 'targets.json'), JSON.stringify(targets, null, 1));
console.log(
  `${cells.size} cells: ${same} match their saved guide, ${bad.length} don't (${tagOnly} with the same tag), ${unchecked} have none to compare`
);
for (const line of bad.slice(0, 30)) console.log('  ', line);
