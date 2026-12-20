/**
 * The pose gold set as a reviewed set (App-wide item 5, PR 4): docs/consistency/pose-set.json and
 * pose-labels.json, which src/lib/checks/reviewed-sets.ts measures with the unit tests.
 *
 *   node --import tsx scripts/pose-bench/judge-baseline.mts <copy of the gold dir>
 *   node --import tsx scripts/pose-gold-to-set.mts <that dir> <date the bench ran> <commit it ran on>
 *
 * The gold set (castcut-pose-gold, outside the repo: 990 one-person Short stills judged by eye,
 * 2026-11-23/29) is used to MEASURE ONLY. Its held-out stills were used up by the pose judge's
 * final test (2026-11-30, failed): never tune or change a pose check against this set.
 *
 * It writes ids, engine, layout, mood and the pose check's score only — no pictures, no file
 * names, no beats or skeletons, no Cast names. Left out: stills judged unsure, stills the check
 * didn't judge, and stills whose rebuilt target differs from their guide (not in baseline.json).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WrongReason } from '../src/lib/checks/check-quality';
import type { ReviewedLabels, ReviewedTake } from '../src/lib/checks/reviewed-sets';
import { DEFAULT_MIN_POSE_MATCH } from '../src/lib/pose/score';

type GoldRow = {
  id: string;
  engine: string;
  layout: string;
  mood: string;
  label: 'right' | 'wrong' | 'unsure';
  reasons?: string[];
};
type BaselineRow = { id: string; score: number; flagged: boolean; unjudged: boolean };

/** The gold set's miss reasons that are the pose's own (arms, legs…); the rest are "other". */
const POSE_REASONS = new Set(['arms', 'legs', 'posture', 'facing', 'prop']);

export function poseSetFromGold(
  gold: readonly GoldRow[],
  baseline: readonly BaselineRow[]
): {
  takes: Array<ReviewedTake & Pick<GoldRow, 'engine' | 'layout' | 'mood'>>;
  labels: ReviewedLabels;
} {
  const scored = new Map(baseline.map(row => [row.id, row]));
  const takes: Array<ReviewedTake & Pick<GoldRow, 'engine' | 'layout' | 'mood'>> = [];
  const labels: ReviewedLabels = { findings: [], looksWrong: [], wrongBecause: {} };
  for (const row of gold) {
    const check = scored.get(row.id);
    if (!check || check.unjudged || row.label === 'unsure') continue;
    takes.push({
      promptId: row.id,
      checked: true,
      pose: Math.round(check.score * 1000) / 1000,
      engine: row.engine,
      layout: row.layout,
      mood: row.mood,
    });
    if (check.score < DEFAULT_MIN_POSE_MATCH) {
      labels.findings.push({
        id: `${row.id}:pose-miss`,
        label: row.label === 'wrong' ? 'confirmed' : 'false-positive',
      });
    }
    if (row.label === 'wrong') {
      labels.looksWrong!.push(row.id);
      const because = new Set<WrongReason>(
        (row.reasons ?? []).map(reason => (POSE_REASONS.has(reason) ? 'pose' : 'other'))
      );
      labels.wrongBecause![row.id] = because.size ? [...because] : ['pose'];
    }
  }
  return { takes, labels };
}

if (import.meta.main) {
  const dir = process.argv[2];
  const date = process.argv[3];
  const commit = process.argv[4];
  if (!dir || !date || !commit) {
    console.error(
      'usage: pose-gold-to-set.mts <gold dir with gold.jsonl and baseline.json> <date> <commit>'
    );
    process.exit(2);
  }
  const gold = readFileSync(join(dir, 'gold.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as GoldRow);
  const baseline = (
    JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8')) as {
      stills: BaselineRow[];
    }
  ).stills;
  const { takes, labels } = poseSetFromGold(gold, baseline);
  const out = join(import.meta.dirname, '..', 'docs', 'consistency');
  writeFileSync(join(out, 'pose-set.json'), `${JSON.stringify(takes, null, 1)}\n`);
  writeFileSync(
    join(out, 'pose-labels.json'),
    `${JSON.stringify(
      {
        note: `The pose gold set (castcut-pose-gold, judged by eye 2026-11-23/29), scored by the pose skeleton check as it is on ${date} (main ${commit}; no vision questions). MEASURE ONLY: its held-out stills were used up by the pose judge's final test (2026-11-30, failed); never tune or change a pose check against this set. Unsure, unjudged and target-differs stills left out.`,
        ...labels,
      },
      null,
      1
    )}\n`
  );
  console.log(
    `${takes.length} stills, ${labels.findings.length} pose-miss findings, ${labels.looksWrong!.length} wrong`
  );
}
