/**
 * Pose bench (POSE_PLAN phase 2): today's pose check on the gold set, against the eye labels.
 *
 *   node --import tsx scripts/pose-bench/judge-baseline.mts <gold-dir>
 *
 * Reads gold.jsonl and targets.json (pose-targets.mts), scores each still's saved detection with
 * scorePoseMatch as Day does, and writes baseline.json. Skeleton only: the vision step Day adds
 * for a passing still (checkStillPoseVision) is not run, so its gesture misses are not here.
 *
 * Precision: of the stills flagged, how many are wrong by eye. Recall: of the wrong stills, how
 * many are flagged. "Wrong" is any miss (posture, gesture, prop, headcount): the labels don't say
 * which, so this is not the posture verdict's own precision or recall. Unsure stills are left out.
 * Report card cells: wrong by eye when right at most half the time (two judged stills or more),
 * as the card reads them; wrong by the check when it flags at least half.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PostureClass } from '../../src/lib/pose/posture';
import {
  DEFAULT_MIN_POSE_MATCH,
  guidePostureContradictsWords,
  scorePoseMatch,
  type DetectedPose,
} from '../../src/lib/pose/score';

type Row = {
  id: string;
  engine: string;
  key: string;
  mood: string;
  label: 'right' | 'wrong' | 'unsure';
  detected: DetectedPose;
};
type Target = {
  people: DetectedPose['people'];
  aspect: number;
  beat: string;
  plannedPosture?: PostureClass | null;
  check: 'same' | 'different' | null;
};
const dir = process.argv[2];
if (!dir) throw new Error('usage: judge-baseline.mts <gold-dir>');
const gold = readFileSync(join(dir, 'gold.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line) as Row);
const targets = JSON.parse(readFileSync(join(dir, 'targets.json'), 'utf8')) as Record<
  string,
  Target
>;

const stills = gold.flatMap(row => {
  const target = targets[`${row.engine}|${row.key}`]!;
  // A rebuilt target that isn't the one its still was queued with says nothing about the check.
  if (target.check === 'different') return [];
  const match = scorePoseMatch({
    guide: target.people,
    guideAspect: target.aspect,
    detected: row.detected,
    plannedPosture: target.plannedPosture,
  });
  return [
    {
      id: row.id,
      engine: row.engine,
      key: row.key,
      mood: row.mood,
      label: row.label,
      targetChecked: target.check === 'same',
      // Day doesn't judge a still whose drawing disagrees with its words.
      unjudged: guidePostureContradictsWords(match, target.beat),
      flagged: match.score < DEFAULT_MIN_POSE_MATCH,
      score: match.score,
      limbScore: match.limbScore,
      postureMiss: match.postureMiss,
      postureUnsure: match.postureUnsure,
      extraPeople: match.extraPeople,
      posture: match.posture.map(
        pair =>
          `${pair.guide.posture}${pair.guide.confident ? '' : '?'}→${pair.still?.posture ?? '-'}${pair.still?.confident ? '' : '?'}`
      ),
      offLimbs: match.offLimbs,
    },
  ];
});
type Still = (typeof stills)[number];

const pct = (part: number, whole: number) =>
  whole ? `${part}/${whole} (${Math.round((100 * part) / whole)}%)` : '—';
function report(name: string, all: Still[], flag: (s: Still) => boolean = s => s.flagged) {
  const judged = all.filter(s => s.label !== 'unsure' && !s.unjudged);
  const wrong = judged.filter(s => s.label === 'wrong');
  const flagged = judged.filter(flag);
  const hits = flagged.filter(s => s.label === 'wrong').length;
  console.log(
    `${name.padEnd(30)} stills ${String(judged.length).padStart(3)}  precision ${pct(hits, flagged.length).padEnd(13)} recall ${pct(hits, wrong.length).padEnd(13)} right ones flagged ${pct(flagged.length - hits, judged.length - wrong.length)}`
  );
}

console.log(
  `${gold.length} gold stills, ${gold.length - stills.length} left out (target differs), ${stills.filter(s => s.unjudged).length} not judged (the drawing disagrees with the words)`
);
report('all', stills);
report(
  'target matches its guide',
  stills.filter(s => s.targetChecked)
);
report(
  'target rebuilt, no guide kept',
  stills.filter(s => !s.targetChecked)
);
for (const engine of new Set(stills.map(s => s.engine)))
  report(
    `  ${engine}`,
    stills.filter(s => s.engine === engine)
  );
for (const mood of ['everyday', 'sport', 'suggestive', 'vacation'])
  report(
    `  ${mood}`,
    stills.filter(s => s.mood === mood)
  );
console.log('Other signals (none of these alone decides the check today):');
report('  extra person in frame', stills, s => s.extraPeople > 0);
report('  posture unsure', stills, s => s.postureUnsure);
for (const bar of [0.5, 0.6, 0.7]) report(`  limb score < ${bar}`, stills, s => s.limbScore < bar);

const cells = new Map<string, Still[]>();
for (const s of stills) {
  if (s.label === 'unsure' || s.unjudged) continue;
  const id = `${s.engine}|${s.key}`;
  cells.set(id, [...(cells.get(id) ?? []), s]);
}
let agree = 0;
let counted = 0;
let weak = 0;
let weakFound = 0;
for (const list of cells.values()) {
  if (list.length < 2) continue;
  counted += 1;
  const eye = list.filter(s => s.label === 'right').length / list.length <= 0.5;
  const check = list.filter(s => s.flagged).length / list.length >= 0.5;
  if (eye === check) agree += 1;
  if (eye) weak += 1;
  if (eye && check) weakFound += 1;
}
console.log(
  `cells: the check agrees with the eye on ${pct(agree, counted)}; weak cells it finds ${pct(weakFound, weak)}; calling every cell fine would agree on ${pct(counted - weak, counted)}`
);
writeFileSync(join(dir, 'baseline.json'), JSON.stringify({ stills }, null, 1));
