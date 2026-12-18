/**
 * The review-set harness (#111): a measured Scene run's records into a reviewed set, a blind
 * sheet for its reviewers, and their answers into labels. See src/lib/checks/review-set.ts.
 *
 * The run: an isolated Castcut server started with
 *   CASTCUT_REVIEW_LOG=<abs path>/review-log.jsonl   (one line per take, review-log-server.ts)
 *   COMFYUI_QUEUE_EXPORT_DIR=<abs path>/queue        (each queued graph: the take's seed)
 *
 *   npx tsx scripts/review-set.mts build --log <review-log.jsonl> --queue <queue dir> \
 *     --set <name> --out <dir> [--strict]
 *       writes <dir>/<name>-set.json (the takes, every check's state, the outfit description,
 *       engine and seed; no pictures, no image URLs) and <dir>/<name>-sheet/index.html (the
 *       sheet: takes the adult check passed and the checks looked at, pictures read from
 *       <dir>/<name>-sheet/images/<promptId>.png). Prints the state counts and what each take's
 *       records are missing; --strict exits 1 when any is (the pilot's gate before the full run).
 *       The pictures are put in images/ by whoever runs the set (they are never fetched here).
 *
 *   npx tsx scripts/review-set.mts labels --set-file <name-set.json> --answers <done-line.txt> \
 *     --out <name-labels.json>
 *       a reviewer's Done line as the set's labels (reviewed-sets.ts ReviewedLabels).
 *
 *   npx tsx scripts/review-set.mts agree --a <done-line.txt> --b <done-line.txt>
 *       Cohen's kappa on Good/Reject and how often both reviewers' reasons overlap.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  buildReviewSet,
  labelsFromSheet,
  parseReviewLog,
  parseSheetAnswers,
  reviewerAgreement,
  reviewSetFindings,
  reviewSetGaps,
  reviewSetStateCounts,
  seedFromGraph,
  type ReviewSetTake,
} from '../src/lib/checks/review-set';
import { reviewSheetHtml } from '../src/lib/checks/review-sheet';
import { CONTINUITY_RULE_LABELS } from '../src/lib/checks/check-quality';
import type { ContinuityRule } from '../src/lib/checks/findings';

function arg(name: string, args: string[]): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}
function need(name: string, args: string[]): string {
  const value = arg(name, args);
  if (!value) throw new Error(`--${name} is needed`);
  return value;
}

function seedReader(queueDir: string | undefined) {
  return (promptId: string): number | null => {
    if (!queueDir) return null;
    const safe = promptId.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^\.+/, '');
    const file = join(queueDir, `queue-${safe}`, 'workflow.json');
    if (!existsSync(file)) return null;
    try {
      return seedFromGraph(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      return null;
    }
  };
}

function build(args: string[]) {
  const set = need('set', args);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(set))
    throw new Error('--set: lower-case letters, digits, dashes');
  const out = resolve(need('out', args));
  const lines = parseReviewLog(readFileSync(need('log', args), 'utf8'));
  const takes = buildReviewSet(lines, seedReader(arg('queue', args)));
  mkdirSync(out, { recursive: true });
  // The set file goes in the repository: no image URLs (file names) in it.
  const forFile = takes.map(({ imageUrl: _url, ...take }) => take);
  writeFileSync(join(out, `${set}-set.json`), `${JSON.stringify(forFile, null, 2)}\n`);
  const sheetDir = join(out, `${set}-sheet`);
  mkdirSync(join(sheetDir, 'images'), { recursive: true });
  const onSheet = takes.filter(take => take.sheet);
  writeFileSync(
    join(sheetDir, 'index.html'),
    reviewSheetHtml({
      set,
      takes: onSheet.map(take => ({
        promptId: take.promptId,
        image: `images/${take.promptId}.png`,
        findings: reviewSetFindings(take).map(finding => ({
          id: finding.id,
          label: `${CONTINUITY_RULE_LABELS[finding.rule]}: ${finding.evidence}`,
        })),
      })),
    })
  );
  const gaps = reviewSetGaps(takes);
  console.log(
    JSON.stringify(
      {
        takes: takes.length,
        onSheet: onSheet.length,
        offSheet: takes.length - onSheet.length,
        // Off the sheet: the adult check's state (withheld, pending, unchecked) or never checked.
        offSheetWhy: countBy(
          takes.filter(take => !take.sheet),
          take =>
            take.checked
              ? `adult ${lines.find(l => l.promptId === take.promptId)?.adult}`
              : 'not checked'
        ),
        engines: countBy(takes, take => take.engine ?? 'unknown'),
        states: reviewSetStateCounts(takes),
        gaps: gaps.length,
      },
      null,
      2
    )
  );
  for (const gap of gaps) console.log(`missing: ${gap}`);
  if (args.includes('--strict') && gaps.length) process.exitCode = 1;
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

function readAnswers(file: string) {
  const answers = parseSheetAnswers(readFileSync(file, 'utf8'));
  if (!answers) throw new Error(`${file}: not a sheet's Done line`);
  return answers;
}

function labels(args: string[]) {
  const takes = JSON.parse(readFileSync(need('set-file', args), 'utf8')) as ReviewSetTake[];
  const rules = new Map<string, ContinuityRule>(
    takes.flatMap(take =>
      reviewSetFindings(take).map(finding => [finding.id, finding.rule] as const)
    )
  );
  const answers = readAnswers(need('answers', args));
  const out = need('out', args);
  writeFileSync(out, `${JSON.stringify(labelsFromSheet(answers, rules), null, 2)}\n`);
  console.log(`${out}: ${Object.keys(answers.takes).length} takes from ${answers.reviewer}`);
}

function agree(args: string[]) {
  const result = reviewerAgreement(readAnswers(need('a', args)), readAnswers(need('b', args)));
  console.log(JSON.stringify(result, null, 2));
  if (result.kappa !== null && result.kappa < 0.6) {
    console.log('kappa under 0.6: give the rates as one reviewer’s (review-108-111, #111).');
  }
}

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, (args: string[]) => void> = { build, labels, agree };
const run = command ? commands[command] : undefined;
if (!run) {
  console.error('usage: review-set.mts build | labels | agree (see the header)');
  process.exit(2);
}
run(rest);
