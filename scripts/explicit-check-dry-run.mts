/**
 * Dry run of the explicit check (src/lib/adult/explicit-check.ts): put the question "is this
 * picture explicit?" to the vision model about each picture or clip given, and print one line per
 * item — its id, kind, the picture check's flag, whether its words are adult, the verdict, the
 * seconds it took and the reason in a few words. Meant for a COPY of a user's pictures and data, to
 * see how the question reads them before it holds anything.
 *
 * What it writes: no hold, no list, no release — but every vision call records an LLM-usage row in
 * the studio database under PROMPT_DATA_DIR (llm/client.ts), and the picture check reads its model
 * from CASTCUT_NUDITY_MODEL_DIR (fetching it there on first use). So it refuses to start (exit 3)
 * unless both are set to folders that are not the app's data folder (explicit-dry-run-guard.ts:
 * the default data-dir resolution, and the PROMPT_DATA_DIR an .env.local / .env names — the live
 * one).
 *
 *   PROMPT_DATA_DIR=<empty scratch folder> CASTCUT_NUDITY_MODEL_DIR=<copy of the model> \
 *   LLM_API_BASE_URL=… LLM_VISION_MODEL=… \
 *     node --conditions=react-server --import tsx scripts/explicit-check-dry-run.mts \
 *       [--flagged-only] [--list <items.jsonl>] [<file-or-url> ...]
 *
 * Don't pass `--env-file=.env.local` of a live install: its PROMPT_DATA_DIR is the live folder
 * (the guard refuses it).
 *
 * Items: files or URLs as arguments (id = the argument), and/or `--list`, one JSON object a line:
 *   {"id":"…","path":"…","prompt":"…","graphText":"…","kind":"still"|"clip"}
 * (kind: by default a clip by its extension — .mp4 .webm .mov .mkv .m4v .gif).
 *
 * Modes:
 *   - default: every item is asked (a still once; a clip on up to 3 frames — the picture check's
 *     highest-scoring ones, or the first, middle and last), to measure the question;
 *   - `--flagged-only`: the app's rule on an adult-off install (explicit-check-server.ts) — asked
 *     when the picture check flags it or can't read it, or its prompt / graph has adult words, or
 *     the picture check is off (fail closed); a clip on its gate frames.
 * Verdicts: explicit | clear | unchecked (could not run, or no readable answer) | not-asked |
 * unreadable (the file could not be read).
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDryRunFolders } from '../src/lib/adult/explicit-dry-run-guard';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guard = checkDryRunFolders({ env: process.env, cwd: process.cwd(), repoRoot });
if (!guard.ok) {
  console.error(`explicit-check-dry-run: refused — ${guard.reason}`);
  process.exit(3);
}

const args = process.argv.slice(2);
const flaggedOnly = args.includes('--flagged-only');
const listAt = args.indexOf('--list');
const listFile = listAt >= 0 ? args[listAt + 1] : undefined;
const positional = args.filter(
  (value, index) => !value.startsWith('--') && !(listAt >= 0 && index === listAt + 1)
);

type Item = {
  id: string;
  path: string;
  prompt?: string;
  graphText?: string;
  kind?: 'still' | 'clip';
};
const items: Item[] = positional.map(value => ({ id: value, path: value }));
if (listFile) {
  for (const line of readFileSync(listFile, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const raw = JSON.parse(line) as Partial<Item>;
    if (typeof raw.path !== 'string' || !raw.path) continue;
    items.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : raw.path,
      path: raw.path,
      ...(typeof raw.prompt === 'string' ? { prompt: raw.prompt } : {}),
      ...(typeof raw.graphText === 'string' ? { graphText: raw.graphText } : {}),
      ...(raw.kind === 'clip' || raw.kind === 'still' ? { kind: raw.kind } : {}),
    });
  }
}
if (items.length === 0) {
  console.error(
    'usage: PROMPT_DATA_DIR=<scratch> CASTCUT_NUDITY_MODEL_DIR=<scratch> node --conditions=react-server --import tsx scripts/explicit-check-dry-run.mts [--flagged-only] [--list <items.jsonl>] [<file-or-url> ...]'
  );
  process.exit(2);
}

// Loaded only now, past the guard: these open the studio database when they record usage.
const { askExplicitVision, explicitCheckForClip, explicitCheckForStill } =
  await import('../src/lib/adult/explicit-check-server');
const { decideExplicit } = await import('../src/lib/adult/explicit-check');
const { adultWordsAsk } = await import('../src/lib/adult/adult-check-needed');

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

type Classify = (bytes: Uint8Array) => Promise<{ flag: 'adult' | 'clean' | 'unknown' }>;
let classify: Classify | null = null;
try {
  const classifier = await import('../src/lib/adult/nudity-classifier-server');
  if (classifier.nudityClassifierEnabled()) classify = classifier.classifyPictureBytes;
} catch {
  // No picture check here (run with --conditions=react-server): flag is printed as '-'.
}

const clipName = /\.(?:mp4|webm|mov|mkv|m4v|gif)$/i;
const counts: Record<string, number> = {};
console.log('id\tkind\tflag\twords\tverdict\tseconds\treason');
for (const item of items) {
  const kind = item.kind ?? (clipName.test(item.path) ? 'clip' : 'still');
  const words = adultWordsAsk({ prompt: item.prompt ?? null, graphText: item.graphText ?? null });
  let flag = '-';
  let verdict: string;
  let reason = '';
  const started = Date.now();
  try {
    const bytes = await bytesOf(item.path);
    if (classify) flag = (await classify(bytes).catch(() => ({ flag: 'unknown' as const }))).flag;
    // An adult-off install (the app's rule); nothing held — no store steps are given.
    const adultOff = { adultContentEnabled: () => false };
    const wordsIn = {
      ...(item.prompt ? { prompt: item.prompt } : {}),
      ...(item.graphText ? { graphText: item.graphText } : {}),
    };
    if (kind === 'clip') {
      const outcome = await explicitCheckForClip(
        { bytes, ...wordsIn },
        flaggedOnly
          ? adultOff
          : // Every clip asked: its frames whatever a read says.
            { ...adultOff, classify: null, pictureCheckOffAsksAll: () => true }
      );
      verdict = outcome?.verdict ?? 'not-asked';
      reason = outcome?.reason ?? '';
    } else if (flaggedOnly) {
      const outcome = await explicitCheckForStill(
        {
          bytes,
          ...wordsIn,
          ...(flag === 'adult' || flag === 'clean' || flag === 'unknown'
            ? { pictureFlag: flag }
            : {}),
        },
        adultOff
      );
      verdict = outcome?.verdict ?? 'not-asked';
      reason = outcome?.reason ?? '';
    } else {
      const vision = await askExplicitVision({
        imageDataUrl: `data:${mimeOf(bytes)};base64,${Buffer.from(bytes).toString('base64')}`,
      });
      const outcome = decideExplicit(vision);
      verdict = outcome.verdict;
      reason = outcome.reason ?? '';
    }
  } catch {
    verdict = 'unreadable';
  }
  counts[verdict] = (counts[verdict] ?? 0) + 1;
  const seconds = ((Date.now() - started) / 1000).toFixed(2);
  const said = reason.replace(/[\t\r\n]+/g, ' ');
  console.log(
    `${item.id}\t${kind}\t${flag}\t${words ? 'adult' : '-'}\t${verdict}\t${seconds}\t${said}`
  );
}
console.log(
  `# ${Object.entries(counts)
    .map(([verdict, count]) => `${verdict} ${count}`)
    .join(', ')}`
);
