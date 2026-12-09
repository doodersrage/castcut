/**
 * Pose bench (POSE_PLAN phase 2): the pose check with its vision step, on the gold set.
 *
 *   node --import tsx scripts/pose-bench/judge-vision.mts <gold-dir> --stills <ComfyUI output> \
 *     [--ask] [--side tune|final]
 *
 * Plans each still's questions as checkStillPoseVision does (the posture question, the beat's
 * gesture questions; nothing for a still that already missed). `--ask` puts them to the vision
 * model through the app's own server code (askGestureVision: LLM_API_BASE_URL, LLM_VISION_MODEL)
 * and keeps every answer in <gold-dir>/vision-answers.jsonl, so a stopped run goes on. Without it,
 * only what is already answered is scored. Set PROMPT_DATA_DIR to a scratch folder: the app logs
 * its LLM usage there — with `--ask` it refuses (exit 3) a PROMPT_DATA_DIR that is unset, the app's
 * default data folder or one an .env.local names. Writes <gold-dir>/vision.json.
 *
 * `--side` scores one side of <gold-dir>/split.json only (whole poses, fixed before any tuning):
 * tune on `tune`; `final` is for the last test. Each signal is also scored against the misses it
 * is there to find (a still's `reasons`, the reviewer's): what it flags for another reason, or on
 * a right still, is a false alarm.
 *
 * The same limits as judge-baseline.mts: in the first tables "wrong" is any miss, and unsure stills, stills whose
 * target isn't the one they were queued with, and ones Day doesn't judge are left out. A still
 * with questions and no answer passes, as in the app; they are counted.
 */
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkScratchDataDir } from '../lib/data-dir-guard.mjs';
import {
  applyGestureVerdict,
  decideGesture,
  planGestureCheck,
  type GestureAnswer,
  type GestureQuestion,
} from '../../src/lib/pose/gesture';
import { askGestureVision } from '../../src/lib/pose/gesture-vision-server';
import { applyPostureAnswer, postureQuestion } from '../../src/lib/pose/posture-question';
import type { PostureClass } from '../../src/lib/pose/posture';
import {
  DEFAULT_MIN_POSE_MATCH,
  guidePostureContradictsWords,
  poseAllowsEitherSeat,
  scorePoseMatch,
  type DetectedPose,
} from '../../src/lib/pose/score';

type Row = {
  id: string;
  engine: string;
  key: string;
  mood: string;
  layout: string;
  file: string;
  label: 'right' | 'wrong' | 'unsure';
  /** A wrong still's misses: posture, legs, arms, prop, facing, people, framing, broken. */
  reasons?: string[];
  detected: DetectedPose;
};
type Target = {
  poseKey: string;
  people: DetectedPose['people'];
  aspect: number;
  beat: string;
  plannedPosture?: PostureClass | null;
  check: 'same' | 'different' | null;
  /** False when Day sends it without its guide: the app has nothing to check it against. */
  judged?: boolean;
};
const arg = (flag: string) => {
  const at = process.argv.indexOf(flag);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const dir = process.argv[2];
const stillsDir = arg('--stills');
const asking = process.argv.includes('--ask');
if (!dir || !stillsDir)
  throw new Error('usage: judge-vision.mts <gold-dir> --stills <ComfyUI output> [--ask]');
// --ask logs LLM usage into PROMPT_DATA_DIR: only ever a scratch folder (scripts/lib/data-dir-guard.mjs).
if (asking) {
  const guard = checkScratchDataDir({
    env: process.env,
    cwd: process.cwd(),
    repoRoot: fileURLToPath(new URL('../..', import.meta.url)),
  });
  if (!guard.ok) {
    console.error(`judge-vision: refused — ${guard.reason}`);
    process.exit(3);
  }
}

const lines = <T,>(file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as T);
const side = arg('--side');
if (side !== undefined && side !== 'tune' && side !== 'final')
  throw new Error('--side is tune or final');
const tuned = side
  ? new Set(
      (JSON.parse(readFileSync(join(dir, 'split.json'), 'utf8')) as { tuneLayouts: string[] })
        .tuneLayouts
    )
  : null;
const gold = lines<Row>(join(dir, 'gold.jsonl')).filter(
  row => !tuned || tuned.has(row.layout) === (side === 'tune')
);
const targets = JSON.parse(readFileSync(join(dir, 'targets.json'), 'utf8')) as Record<
  string,
  Target
>;
type Saved = { id: string; questions: GestureQuestion[]; answers: GestureAnswer[] | null };
const answersFile = join(dir, 'vision-answers.jsonl');
const saved = new Map(
  (existsSync(answersFile) ? lines<Saved>(answersFile) : []).map(entry => [entry.id, entry])
);

const plans = gold.flatMap(row => {
  const target = targets[`${row.engine}|${row.key}`]!;
  if (target.check === 'different' || target.judged === false || row.label === 'unsure') return [];
  const match = scorePoseMatch({
    guide: target.people,
    guideAspect: target.aspect,
    detected: row.detected,
    plannedPosture: target.plannedPosture,
    eitherSeat: poseAllowsEitherSeat(target.poseKey, target.beat),
  });
  if (guidePostureContradictsWords(match, target.beat)) return [];
  const missed = match.score < DEFAULT_MIN_POSE_MATCH;
  const posture = missed
    ? null
    : postureQuestion(match, 'woman', {
        body: target.people[0],
        aspect: target.aspect,
        poseKey: target.poseKey,
      });
  const gesture = missed
    ? { questions: [], hands: [] }
    : planGestureCheck({
        beat: target.beat,
        poseKey: target.poseKey,
        lead: 'woman',
        guide: target.people,
        guideAspect: target.aspect,
        detected: row.detected,
        match,
      });
  const questions = [...(posture ? [posture] : []), ...gesture.questions];
  return [{ row, match, missed, posture, gesture, questions }];
});
const toAsk = plans.filter(plan => plan.questions.length > 0);
console.log(
  `${plans.length} stills judged: ${plans.filter(p => p.missed).length} already missed, ${toAsk.length} with questions (${toAsk.filter(p => p.posture).length} posture, ${toAsk.filter(p => p.gesture.questions.length).length} gesture), ${plans.length - toAsk.length - plans.filter(p => p.missed).length} with none`
);

// Answers are for these questions: one whose questions changed is asked again.
const answered = (plan: (typeof plans)[number]) => {
  const entry = saved.get(plan.row.id);
  return entry && JSON.stringify(entry.questions) === JSON.stringify(plan.questions) ? entry : null;
};
if (asking) {
  let done = 0;
  const left = toAsk.filter(plan => !answered(plan)?.answers);
  console.log(`asking about ${left.length} (${toAsk.length - left.length} already answered)`);
  for (const plan of left) {
    const file = join(stillsDir, plan.row.file);
    // The page recompresses a still over 6 MB before it is sent; none here should need it.
    if (statSync(file).size > 6_000_000) throw new Error(`${plan.row.file}: over 6 MB`);
    const { answers } = await askGestureVision({
      imageDataUrl: `data:image/png;base64,${readFileSync(file).toString('base64')}`,
      questions: plan.questions,
    });
    const entry = { id: plan.row.id, questions: plan.questions, answers };
    saved.set(entry.id, entry);
    appendFileSync(answersFile, `${JSON.stringify(entry)}\n`);
    done += 1;
    if (done % 50 === 0) console.log(`  ${done}/${left.length}`);
  }
}

const stills = plans.map(plan => {
  const answers = answered(plan)?.answers ?? null;
  const postured = applyPostureAnswer(plan.match, plan.posture, answers);
  const ids = new Set(plan.gesture.questions.map(question => question.id));
  const verdict =
    plan.gesture.questions.length > 0
      ? decideGesture({
          questions: plan.gesture.questions,
          answers: answers?.filter(answer => ids.has(answer.id)) ?? null,
          hands: plan.gesture.hands,
        })
      : null;
  const final = applyGestureVerdict(postured, verdict);
  return {
    id: plan.row.id,
    engine: plan.row.engine,
    key: plan.row.key,
    mood: plan.row.mood,
    label: plan.row.label,
    reasons: plan.row.reasons ?? [],
    extraPeople: plan.match.extraPeople > 0,
    targetChecked: targets[`${plan.row.engine}|${plan.row.key}`]!.check === 'same',
    questions: plan.questions.length,
    unanswered: plan.questions.length > 0 && !answers,
    skeleton: plan.missed,
    posture: !plan.missed && postured.postureMiss && !plan.match.postureMiss,
    gesture: verdict?.miss === true,
    missed: verdict?.miss ? verdict.missed : null,
    flagged: final.score < DEFAULT_MIN_POSE_MATCH,
    answers,
  };
});
type Still = (typeof stills)[number];
const pct = (part: number, whole: number) =>
  whole ? `${part}/${whole} (${Math.round((100 * part) / whole)}%)` : '—';
function report(name: string, all: Still[], flag: (s: Still) => boolean = s => s.flagged) {
  const wrong = all.filter(s => s.label === 'wrong');
  const flagged = all.filter(flag);
  const hits = flagged.filter(s => s.label === 'wrong').length;
  console.log(
    `${name.padEnd(32)} stills ${String(all.length).padStart(3)}  precision ${pct(hits, flagged.length).padEnd(14)} recall ${pct(hits, wrong.length).padEnd(14)} right ones flagged ${pct(flagged.length - hits, all.length - wrong.length)}`
  );
}
const open = stills.filter(s => s.unanswered).length;
if (open) console.log(`${open} stills have no answer: they pass, as in the app`);
if (!toAsk.some(plan => answered(plan)?.answers)) process.exit(0);
report('whole check', stills);
report('  skeleton', stills, s => s.skeleton);
report('  posture question', stills, s => s.posture);
report('  gesture questions', stills, s => s.gesture);
report(
  'stills with questions',
  stills.filter(s => s.questions > 0)
);
report(
  'stills with none',
  stills.filter(s => s.questions === 0)
);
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

// Each signal against the misses it is there to find.
const TARGETS: Array<[string, string[], (s: Still) => boolean]> = [
  ['skeleton → posture', ['posture'], s => s.skeleton],
  ['posture question → posture', ['posture'], s => s.posture],
  ['skeleton or question → posture', ['posture'], s => s.skeleton || s.posture],
  ['gesture → arms or prop', ['arms', 'prop'], s => s.gesture],
  ['extra person → people', ['people'], s => s.extraPeople],
];
console.log('each signal against its own misses:');
for (const [name, reasons, flag] of TARGETS) {
  const flagged = stills.filter(flag);
  const due = stills.filter(s => s.reasons.some(reason => reasons.includes(reason)));
  const hits = flagged.filter(s => due.includes(s)).length;
  console.log(
    `  ${name.padEnd(32)} precision ${pct(hits, flagged.length).padEnd(14)} recall ${pct(hits, due.length)}`
  );
}
console.log('wrong stills the whole check flags, by what is wrong (for any reason it gives):');
for (const reason of ['posture', 'legs', 'arms', 'prop', 'facing', 'people', 'framing', 'broken']) {
  const due = stills.filter(s => s.reasons.includes(reason));
  const asked = due.filter(s => s.questions > 0).length;
  console.log(
    `  ${reason.padEnd(8)} flagged ${pct(due.filter(s => s.flagged).length, due.length).padEnd(13)} asked anything ${pct(asked, due.length)}`
  );
}

const cells = new Map<string, Still[]>();
for (const s of stills) {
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
  `cells: agrees with the eye on ${pct(agree, counted)}; weak cells found ${pct(weakFound, weak)}; calling every cell fine would agree on ${pct(counted - weak, counted)}`
);
writeFileSync(
  join(dir, side ? `vision-${side}.json` : 'vision.json'),
  JSON.stringify({ stills }, null, 1)
);
