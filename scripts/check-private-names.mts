/**
 * Fails when a real Cast name appears in the repo, in the commit messages about to be pushed, or
 * in a pull request's title or body (src/lib/app/private-names.ts). The names are never in the
 * repo or on GitHub: they are kept in .private-names (git-ignored, one per line) on the
 * maintainer's machine, or given as CASTCUT_PRIVATE_NAMES. The pre-push hook runs this; CI has no
 * list, so there it says it skipped.
 *
 * Commit messages: those not yet on the upstream branch (or origin/main). Pull request text: the
 * PR_TITLE and PR_BODY variables, to check a description before it is posted.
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
    "check-private-names: SKIPPED — no list of real Cast names here (.private-names or CASTCUT_PRIVATE_NAMES). Only the maintainer's machine has one; its pre-push hook runs this check."
  );
  process.exit(0);
}

const TEXT =
  /\.(ts|tsx|mts|mjs|js|cjs|json|md|txt|yml|yaml|css|html|sh|py|fountain|srt|edl|fcpxml)$/i;
const files = execFileSync('git', ['ls-files', '-z'], {
  encoding: 'utf8',
  // The list passed 1 MB, Node's limit unless it's given, on 2027-01-01.
  maxBuffer: 64 * 1024 * 1024,
})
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
/** The commit messages a push would send: not yet on the upstream branch, else origin/main. */
function unpushedMessages(): string {
  for (const base of ['@{upstream}', 'origin/main']) {
    try {
      return execFileSync('git', ['log', '--format=%B%n', `${base}..HEAD`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      /* no such ref: try the next */
    }
  }
  return '';
}

for (const [label, value] of [
  ['commit messages not yet pushed', unpushedMessages()],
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
  `check-private-names: ${files.length} files, unpushed commit messages${process.env.PR_BODY ? ' and the pull request' : ''} clean (${names.length} names).`
);
