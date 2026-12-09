/**
 * Dev scripts that load the app's server code write into PROMPT_DATA_DIR (LLM-usage rows, the
 * studio database) — unset, into the app's default data folder; set from an .env.local, often
 * into the owner's live one. checkScratchDataDir lets such a script run only on a scratch folder:
 * set, and not — nor inside, nor containing — a protected folder:
 *   - the app's default data-dir resolution (`.prompt-studio-data` under the working folder and
 *     under the checkout — src/lib/prompt/data-paths.ts defaultPromptStudioDataDir);
 *   - the PROMPT_DATA_DIR an `.env.local` / `.env` names, in the working folder, the checkout, and
 *     — from a git worktree — the main checkout.
 *
 * Plain JavaScript so .mjs and .mts scripts can both import it.
 */

import fs from 'node:fs';
import path from 'node:path';

export function defaultDataDirFor(root) {
  return path.join(root, '.prompt-studio-data');
}

/** PROMPT_DATA_DIR as an env file sets it (the last assignment wins), or null. */
export function envFileDataDir(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let found = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?PROMPT_DATA_DIR\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[1].trim();
    const quoted = /^(['"])(.*?)\1/.exec(value);
    value = quoted ? quoted[2] : value.replace(/\s+#.*$/, '').trim();
    if (value) found = path.resolve(path.dirname(file), value);
  }
  return found;
}

/** The main checkout of a git worktree (`.git` is a file naming `<main>/.git/worktrees/<name>`). */
export function mainCheckoutOf(root) {
  try {
    const dotGit = path.join(root, '.git');
    if (!fs.statSync(dotGit).isFile()) return null;
    const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    if (!match) return null;
    const gitdir = path.resolve(root, match[1].trim());
    const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
    const at = gitdir.lastIndexOf(marker);
    return at > 0 ? gitdir.slice(0, at) : null;
  } catch {
    return null;
  }
}

/** @param {{ cwd: string, repoRoot: string }} input @returns {string[]} */
export function protectedDataDirs({ cwd, repoRoot }) {
  const roots = [cwd, repoRoot];
  const main = mainCheckoutOf(repoRoot);
  if (main) roots.push(main);
  const dirs = new Set();
  for (const root of roots) {
    dirs.add(path.resolve(defaultDataDirFor(root)));
    for (const name of ['.env.local', '.env']) {
      const named = envFileDataDir(path.join(root, name));
      if (named) dirs.add(named);
    }
  }
  return [...dirs];
}

function real(dir) {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function overlaps(a, b) {
  const x = real(a);
  const y = real(b);
  const inside = (child, parent) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  return inside(x, y) || inside(y, x);
}

/** `{ ok: true }` or `{ ok: false, reason }` for PROMPT_DATA_DIR (and any `extra` named folders). */
/**
 * @param {{ env: Record<string, string | undefined>, cwd: string, repoRoot: string, extra?: string[] }} input
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkScratchDataDir({ env, cwd, repoRoot, extra = [] }) {
  const named = [['PROMPT_DATA_DIR', env.PROMPT_DATA_DIR], ...extra.map(key => [key, env[key]])];
  const missing = named.filter(([, value]) => !value?.trim()).map(([key]) => key);
  if (missing.length) {
    return {
      ok: false,
      reason: `${missing.join(' and ')} must be set to a scratch folder (never the app's data folder): this script writes there`,
    };
  }
  const guarded = protectedDataDirs({ cwd, repoRoot });
  for (const [key, value] of named) {
    const hit = guarded.find(folder => overlaps(value.trim(), folder));
    if (hit) {
      return {
        ok: false,
        reason: `${key} (${path.resolve(value.trim())}) is, or overlaps, the app's data folder ${hit}: point it at a scratch copy`,
      };
    }
  }
  return { ok: true };
}
