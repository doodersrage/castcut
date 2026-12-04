/**
 * Fails when a real Cast name appears in the repo or in a pull request's title or body
 * (src/lib/app/private-names.ts). The names are never in the repo:
 *
 * - CI: the CASTCUT_PRIVATE_NAMES secret (one per line, or comma-separated). Unset: skipped.
 * - A checkout: .private-names (git-ignored), or the same variable.
 *
 * A match is reported by file and line with the name masked, so the log doesn't repeat it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { findPrivateNames, maskedName, parsePrivateNames } from '../src/lib/app/private-names';

const fromFile = existsSync('.private-names') ? readFileSync('.private-names', 'utf8') : '';
const names = parsePrivateNames(`${process.env.CASTCUT_PRIVATE_NAMES ?? ''}\n${fromFile}`);
if (!names.length) {
  console.log(
    'check-private-names: no names configured (CASTCUT_PRIVATE_NAMES or .private-names) — skipped.'
  );
  process.exit(0);
}

const TEXT =
  /\.(ts|tsx|mts|mjs|js|cjs|json|md|txt|yml|yaml|css|html|sh|py|fountain|srt|edl|fcpxml)$/i;
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(file => file && TEXT.test(file) && !file.startsWith('node_modules/'));

const hits: string[] = [];
for (const file of files) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const hit of findPrivateNames(text, names))
    hits.push(`${file}:${hit.line} ${maskedName(hit.name)}`);
}
for (const [label, value] of [
  ['pull request title', process.env.PR_TITLE],
  ['pull request body', process.env.PR_BODY],
] as const) {
  for (const hit of findPrivateNames(value ?? '', names))
    hits.push(`${label}, line ${hit.line} ${maskedName(hit.name)}`);
}

if (hits.length) {
  console.error(`check-private-names: ${hits.length} real Cast name(s) found — take them out:`);
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log(
  `check-private-names: ${files.length} files${process.env.PR_BODY ? ' and the pull request' : ''} clean (${names.length} names).`
);
