/**
 * The explicit-check dry run's guard (scripts/explicit-check-dry-run.mts): it may only run on a
 * COPY of an install's data. Its vision calls write LLM-usage rows into the studio database under
 * PROMPT_DATA_DIR, and its picture check reads (and on first use fetches) its model from
 * CASTCUT_NUDITY_MODEL_DIR — by default `models/` in the data folder. Unset, either would land in
 * the app's own data folder: the live one.
 *
 * So both must be set, and neither may be — or sit inside, or contain — a protected data folder:
 *   - the app's default data-dir resolution with PROMPT_DATA_DIR unset (data-paths.ts
 *     defaultPromptStudioDataDir: `.prompt-studio-data` under the working folder), for the
 *     working folder and the checkout the script is in;
 *   - the PROMPT_DATA_DIR an env file the app reads names (`.env.local`, `.env`) in the working
 *     folder, the checkout, and — from a git worktree — the main checkout (where the live
 *     install's setting usually is).
 *
 * Node only (no app imports): the script checks this before it loads anything that could open the
 * database.
 */

import fs from 'node:fs';
import path from 'node:path';

export type DryRunGuardResult = { ok: true } | { ok: false; reason: string };

/** The data folder the app uses with PROMPT_DATA_DIR unset (data-paths.ts). */
export function defaultDataDirFor(cwd: string): string {
  return path.join(cwd, '.prompt-studio-data');
}

/** PROMPT_DATA_DIR as an env file sets it (the last assignment wins), or null. */
export function envFileDataDir(file: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let found: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?PROMPT_DATA_DIR\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[1]!.trim();
    const quoted = /^(['"])(.*?)\1/.exec(value);
    value = quoted ? quoted[2]! : value.replace(/\s+#.*$/, '').trim();
    if (value) found = path.resolve(path.dirname(file), value);
  }
  return found;
}

/** The main checkout of a git worktree (`.git` is a file naming `<main>/.git/worktrees/<name>`). */
export function mainCheckoutOf(root: string): string | null {
  try {
    const dotGit = path.join(root, '.git');
    if (!fs.statSync(dotGit).isFile()) return null;
    const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    if (!match) return null;
    const gitdir = path.resolve(root, match[1]!.trim());
    const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
    const at = gitdir.lastIndexOf(marker);
    return at > 0 ? gitdir.slice(0, at) : null;
  } catch {
    return null;
  }
}

/** The folders the dry run must never write to or read its model from. */
export function protectedDataDirs(input: { cwd: string; repoRoot: string }): string[] {
  const roots = [input.cwd, input.repoRoot];
  const main = mainCheckoutOf(input.repoRoot);
  if (main) roots.push(main);
  const dirs = new Set<string>();
  for (const root of roots) {
    dirs.add(path.resolve(defaultDataDirFor(root)));
    for (const name of ['.env.local', '.env']) {
      const named = envFileDataDir(path.join(root, name));
      if (named) dirs.add(named);
    }
  }
  return [...dirs];
}

function real(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** Is one of the two folders the other, or inside it? */
function overlaps(a: string, b: string): boolean {
  const x = real(a);
  const y = real(b);
  const inside = (child: string, parent: string) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  return inside(x, y) || inside(y, x);
}

export function checkDryRunFolders(input: {
  env: Record<string, string | undefined>;
  cwd: string;
  repoRoot: string;
}): DryRunGuardResult {
  const dataDir = input.env.PROMPT_DATA_DIR?.trim();
  const modelDir = input.env.CASTCUT_NUDITY_MODEL_DIR?.trim();
  if (!dataDir || !modelDir) {
    const missing = [!dataDir && 'PROMPT_DATA_DIR', !modelDir && 'CASTCUT_NUDITY_MODEL_DIR']
      .filter(Boolean)
      .join(' and ');
    return {
      ok: false,
      reason: `${missing} must be set to scratch folders (a copy, never the app's data folder): the run writes LLM-usage rows into PROMPT_DATA_DIR and reads its picture-check model from CASTCUT_NUDITY_MODEL_DIR`,
    };
  }
  const guarded = protectedDataDirs({ cwd: input.cwd, repoRoot: input.repoRoot });
  for (const [name, dir] of [
    ['PROMPT_DATA_DIR', dataDir],
    ['CASTCUT_NUDITY_MODEL_DIR', modelDir],
  ] as const) {
    const hit = guarded.find(folder => overlaps(dir, folder));
    if (hit) {
      return {
        ok: false,
        reason: `${name} (${path.resolve(dir)}) is, or overlaps, the app's data folder ${hit}: point it at a scratch copy`,
      };
    }
  }
  return { ok: true };
}
