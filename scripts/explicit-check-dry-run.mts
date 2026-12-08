/**
 * Dry run of the explicit check (src/lib/adult/explicit-check.ts): put the question "is this
 * picture explicit?" to the vision model about each picture given, and print one line per picture —
 * its id (the path or URL as given), the picture check's flag and the verdict. Nothing is written:
 * no hold, no list, no release. Meant for a COPY of a user's pictures, to see how the question
 * reads them before it holds anything.
 *
 *   node --env-file=.env.local --conditions=react-server --import tsx \
 *     scripts/explicit-check-dry-run.mts [--flagged-only] <file-or-url> [...]
 *
 * The LLM is the app's server setting (LLM_API_BASE_URL, LLM_VISION_MODEL or the model found on
 * the LLM server — from the environment / .env.local). The picture check runs too when it can
 * (its model in CASTCUT_NUDITY_MODEL_DIR or the data folder); `--flagged-only` asks only about
 * pictures it flags or can't read, as the app does — by default every picture is asked, to measure the question.
 * Verdicts: explicit | clear | unchecked (the question could not run or gave no readable answer).
 */

import { readFileSync } from 'node:fs';
import { askExplicitVision } from '../src/lib/adult/explicit-check-server';
import { decideExplicit } from '../src/lib/adult/explicit-check';

const args = process.argv.slice(2);
const flaggedOnly = args.includes('--flagged-only');
const inputs = args.filter(value => !value.startsWith('--'));
if (inputs.length === 0) {
  console.error(
    'usage: node --env-file=.env.local --conditions=react-server --import tsx scripts/explicit-check-dry-run.mts [--flagged-only] <file-or-url> [...]'
  );
  process.exit(2);
}

async function bytesOf(input: string): Promise<Uint8Array> {
  if (/^https?:\/\//i.test(input)) {
    const response = await fetch(input, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
  return new Uint8Array(readFileSync(input));
}

function mimeOf(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8')) return 'image/jpeg';
  if (head.slice(8, 12) === 'WEBP') return 'image/webp';
  return 'image/png';
}

type Classify = (bytes: Uint8Array) => Promise<{ flag: string }>;
let classify: Classify | null = null;
try {
  const classifier = await import('../src/lib/adult/nudity-classifier-server');
  if (classifier.nudityClassifierEnabled()) classify = classifier.classifyPictureBytes;
} catch {
  // No picture check here (run with --conditions=react-server): flag is printed as '-'.
}

const counts: Record<string, number> = {};
console.log('id\tflag\tverdict');
for (const input of inputs) {
  let flag = '-';
  let verdict: string;
  try {
    const bytes = await bytesOf(input);
    if (classify) flag = (await classify(bytes).catch(() => ({ flag: 'unknown' }))).flag;
    if (flaggedOnly && flag !== 'adult' && flag !== 'unknown') {
      verdict = 'not-asked';
    } else {
      const vision = await askExplicitVision({
        imageDataUrl: `data:${mimeOf(bytes)};base64,${Buffer.from(bytes).toString('base64')}`,
      });
      verdict = decideExplicit(vision).verdict;
    }
  } catch {
    verdict = 'unreadable';
  }
  counts[verdict] = (counts[verdict] ?? 0) + 1;
  console.log(`${input}\t${flag}\t${verdict}`);
}
console.log(
  `# ${Object.entries(counts)
    .map(([verdict, count]) => `${verdict} ${count}`)
    .join(', ')}`
);
