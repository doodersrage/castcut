#!/usr/bin/env node
/**
 * Client/server import boundary checks (`npm run lint:boundaries`, part of `npm run lint` in CI).
 *
 * 1. Client files must not import Node/server-only libraries. A 'use client' module that imports
 *    node:fs, node:path, node:sqlite, server-only or one of the server clients in FORBIDDEN fails.
 *    Prevents webpack UnhandledSchemeError (node:crypto / node:fs) regressions.
 *
 * 2. Server code must not value-import a 'use client' module. In the server bundle Next replaces
 *    every export of a 'use client' file with a client reference (next-flight-loader): calling one
 *    throws "Attempted to call X() from the server", and a constant read is a reference object,
 *    not the value. On 2026-12-08 this silently broke server-run talking clips
 *    (run-animate-server.ts called a URL helper from voice-read-client.ts).
 *
 *    The rule as implemented:
 *    - A 'use client' file is one whose first statement (after comments and other directives) is
 *      the 'use client' directive — what Next itself looks at.
 *    - Server roots (never *.test.* files, never 'use client' files):
 *        * files named *-server.ts(x) or *.server.ts(x) anywhere under src/;
 *        * route handlers: src/app/** /route.ts(x);
 *        * files that import 'server-only' or a node: builtin;
 *        * src/instrumentation.ts, src/instrumentation-node.ts and src/proxy.ts;
 *        * React Server Component entries in src/app (page, layout, template, default, loading,
 *          not-found, forbidden, unauthorized, global-error, error, and the metadata image /
 *          sitemap / robots / manifest files) that are not 'use client' themselves.
 *    - Server modules = the roots plus everything they reach through value imports (static
 *      import, `export … from`, dynamic import(), require()), stopping at 'use client' files.
 *      Type-only imports (`import type`, `import { type A, type B }`, `import('x').T`) are not
 *      edges: TypeScript erases them.
 *    - Every value edge from a server module into a 'use client' file is a violation, with one
 *      exception: when every imported binding is only used as a JSX tag (`<Name …>`), it is a
 *      legitimate client boundary — a Server Component rendering a Client Component, which is
 *      how pages and layouts are meant to use client components. `dynamic(() => import('./X'))`
 *      (next/dynamic) counts as that too. Anything else (a call, a constant, passing the binding
 *      around, a re-export) fails. Pages and layouts are walked with that exception rather than
 *      left out, so a helper they call (or a shared module they reach) is still checked.
 *    - BASELINE lists known pre-existing edges (importer + imported file), each with a reason.
 *      A violation not on it fails; a baseline entry that no longer matches also fails, so the
 *      list only shrinks.
 *
 * The CLI exits 1 on any violation. The pure parts are exported for
 * src/lib/architecture-client-server-imports.test.ts.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FORBIDDEN = [
  /from\s+['"]node:sqlite['"]/,
  /from\s+['"]node:fs['"]/,
  /from\s+['"]node:path['"]/,
  /from\s+['"]server-only['"]/,
  /from\s+['"]@\/lib\/fal-client['"]/,
  /from\s+['"]\.\.?\/.*fal-client['"]/,
  /from\s+['"]@\/lib\/replicate-client['"]/,
  /from\s+['"]\.\.?\/.*replicate-client['"]/,
  /from\s+['"]@\/lib\/llm-image-client['"]/,
  /from\s+['"]\.\.?\/.*llm-image-client['"]/,
  /from\s+['"]@\/lib\/llm-image-cache['"]/,
  /from\s+['"]\.\.?\/.*llm-image-cache['"]/,
  /from\s+['"]@\/lib\/llm-image-routes['"]/,
  /from\s+['"]\.\.?\/.*llm-image-routes['"]/,
  /from\s+['"]@\/lib\/comfyui-server-workflows['"]/,
  /from\s+['"]\.\.?\/.*comfyui-server-workflows['"]/,
  /from\s+['"]@\/lib\/export-encryption['"]/,
  /from\s+['"]@\/lib\/auth\/password['"]/,
  /from\s+['"]@\/lib\/auth\/session['"]/,
  /from\s+['"]@\/lib\/auth\/store['"]/,
  /from\s+['"](?:@\/lib\/|\.\.?\/)compose-transfer-scan['"]/,
];

/** Value imports of history-workflow (type-only is OK). */
const HISTORY_VALUE_IMPORT =
  /import\s+(?!type\s)\{[^}]*\}\s+from\s+['"][^'"]*comfyui-history-workflow['"]|import\s+(?!type\s)[A-Za-z_$][\w$]*\s+from\s+['"][^'"]*comfyui-history-workflow['"]/;

/**
 * Known server → 'use client' edges (repo-relative importer, repo-relative imported file).
 * Only harmless or not-yet-fixed edges belong here, each with a one-line reason.
 */
export const BASELINE = [
  {
    from: 'src/components/ui/ToolPageShell.tsx',
    to: 'src/components/ui/CollapsibleSection.tsx',
    reason: 'harmless: re-exported component; its server users only render it as <JSX>',
  },
  {
    from: 'src/components/ui/ToolPageShell.tsx',
    to: 'src/components/ui/ToolLayout.tsx',
    reason: 'harmless: re-exported component; its server users only render it as <JSX>',
  },
  {
    from: 'src/lib/comfyui/queue-request.ts',
    to: 'src/lib/engine/render-backend-status.ts',
    reason:
      'reached from server code only through queue/oom-retry.ts, whose import() of requeue is used by ' +
      'attemptOomAutoRetry / attemptDeadHostAutoRetry (no server callers; comfyui/client.ts uses its ' +
      'pure helpers). /api/recipes/run used to reach it through prompt/recipes.ts; it now runs ' +
      'prompt/recipes-server.ts, which never imports the page recipe code: ' +
      'https://github.com/doodersrage/castcut/issues/134',
  },
];

// ---------------------------------------------------------------------------------------------
// Source scanning

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(tsx?|jsx?|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

/** Loose test used by check 1 (unchanged): a 'use client' line anywhere at a line start. */
function isClientFileLoose(source) {
  return /^\s*['"]use client['"]\s*;?/m.test(source);
}

/**
 * Blank out comments (keeping newlines, so offsets and line numbers stay put). Strings, template
 * literals and regex literals are skipped so a `//` or `/*` inside them is left alone.
 */
export function stripComments(source) {
  const out = source.split('');
  const n = source.length;
  let i = 0;
  // Last significant (non-space, non-comment) character, to tell a regex literal from division.
  let prev = '';
  const templateDepth = [];
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < n && source[i] !== c && source[i] !== '\n') i += source[i] === '\\' ? 2 : 1;
      i++;
      prev = c;
      continue;
    }
    if (c === '`' || (c === '}' && templateDepth.length && templateDepth.at(-1) === 0)) {
      if (c === '}') templateDepth.pop();
      i++;
      while (i < n && source[i] !== '`') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          templateDepth.push(0);
          i += 2;
          break;
        }
        i++;
      }
      if (source[i] === '`') {
        i++;
        prev = '`';
      } else prev = '{';
      continue;
    }
    if (c === '{' && templateDepth.length) templateDepth[templateDepth.length - 1]++;
    if (c === '}' && templateDepth.length) templateDepth[templateDepth.length - 1]--;
    if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev))) {
      // Regex literal.
      i++;
      let inClass = false;
      while (i < n && source[i] !== '\n') {
        const r = source[i];
        if (r === '\\') {
          i += 2;
          continue;
        }
        if (r === '[') inClass = true;
        else if (r === ']') inClass = false;
        else if (r === '/' && !inClass) break;
        i++;
      }
      i++;
      prev = '/';
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out.join('');
}

/** Whether the file's first statement is the 'use client' directive. */
export function isClientModule(source) {
  const code = stripComments(source);
  const directives = /^(?:\s*(['"])([^'"\n]*)\1\s*;?)*/.exec(code)?.[0] ?? '';
  return /(['"])use client\1/.test(directives);
}

const STATIC_RE =
  /^[ \t]*(import|export)\s+(type\s+)?((?:[\w$]+\s*,\s*)?(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?|[\w$]+))\s*from\s*(['"])([^'"\n]+)\4/gm;
const SIDE_EFFECT_RE = /^[ \t]*import\s*(['"])([^'"\n]+)\1/gm;
const DYNAMIC_RE = /\b(import|require)\(\s*(['"])([^'"\n]+)\2\s*\)/g;

function lineAt(code, index) {
  let line = 1;
  for (let k = 0; k < index; k++) if (code.charCodeAt(k) === 10) line++;
  return line;
}

/** Bindings named by an import / export clause, value ones only. */
function clauseBindings(kind, clause) {
  const bindings = [];
  let rest = clause.trim();
  const leading = /^([\w$]+)\s*(?:,\s*|$)/.exec(rest);
  if (leading && !rest.startsWith('{') && !rest.startsWith('*')) {
    bindings.push({ imported: 'default', local: leading[1] });
    rest = rest.slice(leading[0].length).trim();
  }
  if (rest.startsWith('*')) {
    const ns = /^\*\s+as\s+([\w$]+)/.exec(rest);
    bindings.push({ imported: '*', local: ns ? ns[1] : null });
  } else if (rest.startsWith('{')) {
    for (const raw of rest.slice(1, -1).split(',')) {
      const spec = raw.trim();
      if (!spec || spec.startsWith('type ')) continue;
      const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(spec);
      if (!m) continue;
      bindings.push({ imported: m[1], local: kind === 'export' ? null : (m[2] ?? m[1]) });
    }
  }
  return bindings;
}

/**
 * The imports of one source file: { spec, line, typeOnly, kind, bindings, start, end }.
 * kind is 'import' | 'export' (re-export) | 'side-effect' | 'dynamic'. bindings lists the value
 * bindings: { imported, local } (local null for re-exports and unknown dynamic uses).
 */
export function parseImports(source) {
  const code = stripComments(source);
  const out = [];
  for (const m of code.matchAll(STATIC_RE)) {
    const [, kind, typeKw, clause, , spec] = m;
    const bindings = typeKw ? [] : clauseBindings(kind, clause);
    out.push({
      spec,
      line: lineAt(code, m.index),
      typeOnly: Boolean(typeKw) || bindings.length === 0,
      kind,
      bindings,
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  for (const m of code.matchAll(SIDE_EFFECT_RE)) {
    out.push({
      spec: m[2],
      line: lineAt(code, m.index),
      typeOnly: false,
      kind: 'side-effect',
      bindings: [{ imported: '(side effects)', local: null }],
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  for (const m of code.matchAll(DYNAMIC_RE)) {
    const after = code.slice(m.index + m[0].length, m.index + m[0].length + 2);
    const before = code.slice(Math.max(0, m.index - 300), m.index);
    // `import('./x').SomeType` and `typeof import('./x')` are types.
    if (m[1] === 'import' && (/^\.[A-Z]/.test(after) || /typeof\s+$/.test(before))) continue;
    const destructure = /(?:const|let|var)\s+\{([^}]*)\}\s*=\s*(?:await\s+)?$/.exec(before);
    // `dynamic(() => import('./Tool'))` (next/dynamic): a component loaded for rendering.
    const component = /\bdynamic\(\s*(?:async\s*)?\(\s*\)\s*=>\s*$/.test(before);
    const bindings = component
      ? [{ imported: '(next/dynamic component)', local: null, component: true }]
      : destructure
        ? destructure[1]
            .split(',')
            .map(part => part.trim())
            .filter(Boolean)
            .map(part => {
              const pm = /^([\w$]+)(?:\s*:\s*([\w$]+))?/.exec(part);
              return { imported: pm ? pm[1] : part, local: pm ? (pm[2] ?? pm[1]) : null };
            })
        : [{ imported: '*', local: null }];
    out.push({
      spec: m[3],
      line: lineAt(code, m.index),
      typeOnly: false,
      kind: 'dynamic',
      bindings,
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Whether every use of `local` outside the import statement is a JSX tag (`<Name` / `</Name`,
 * or `<Name.Member` for a namespace) — a Server Component rendering a Client Component.
 */
export function usedOnlyAsJsxTag(source, local, importStart, importEnd) {
  const code = stripComments(source);
  const re = new RegExp(`(?<![\\w$.])${local.replace(/\$/g, '\\$')}(?![\\w$])`, 'g');
  let uses = 0;
  for (const m of code.matchAll(re)) {
    if (m.index >= importStart && m.index < importEnd) continue;
    uses++;
    const before = code.slice(Math.max(0, m.index - 3), m.index);
    if (!/<\/?\s*$/.test(before)) return false;
  }
  return uses > 0;
}

const IMPORT_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs'];

/** Resolve '@/…' (→ src/) and relative specifiers to a file, or null (packages, assets). */
export function resolveSpec(root, fromFile, spec) {
  let base;
  if (spec.startsWith('@/')) base = join(root, 'src', spec.slice(2));
  else if (spec.startsWith('./') || spec.startsWith('../'))
    base = normalize(join(dirname(fromFile), spec));
  else return null;
  const candidates = [base];
  // `./x.js` in TypeScript means ./x.ts.
  const jsExt = /\.(m?js|jsx)$/.exec(base);
  if (jsExt) candidates.push(base.slice(0, -jsExt[0].length));
  for (const candidate of candidates) {
    for (const ext of ['', ...IMPORT_EXTENSIONS, ...IMPORT_EXTENSIONS.map(e => `/index${e}`)]) {
      const path = candidate + ext;
      if (existsSync(path) && statSync(path).isFile() && /\.(tsx?|jsx?|mjs)$/.test(path))
        return path;
    }
  }
  return null;
}

const RSC_ENTRY_RE =
  /^src\/app\/(?:.*\/)?(?:page|layout|template|default|loading|not-found|forbidden|unauthorized|global-error|error|icon|apple-icon|opengraph-image|twitter-image|sitemap|robots|manifest)\.(?:tsx?|jsx?)$/;
const FIXED_ROOTS = new Set([
  'src/instrumentation.ts',
  'src/instrumentation-node.ts',
  'src/proxy.ts',
]);

const isTestFile = rel => /\.test\.(?:tsx?|jsx?|mjs)$/.test(rel) || /(?:^|\/)__tests__\//.test(rel);

/** Why a file is a server root, or null. `rel` is repo-relative with forward slashes. */
export function serverRootReason(rel, source) {
  if (isTestFile(rel) || isClientModule(source)) return null;
  const name = rel.split('/').at(-1);
  if (/[-.]server\.(?:tsx?|jsx?|mjs)$/.test(name)) return 'server file name';
  if (/^src\/app\/(?:.*\/)?route\.(?:tsx?|jsx?)$/.test(rel)) return 'route handler';
  if (FIXED_ROOTS.has(rel)) return 'server entry';
  if (RSC_ENTRY_RE.test(rel)) return 'server component entry';
  const imports = parseImports(source);
  if (imports.some(i => !i.typeOnly && (i.spec === 'server-only' || i.spec.startsWith('node:'))))
    return 'imports server-only / node:';
  return null;
}

const toRel = (root, file) => relative(root, file).split(sep).join('/');

/**
 * Walk the server import graph of the files under `<root>/src` and return every value edge into a
 * 'use client' file that is not a JSX-only component use:
 * { from, line, to, names, chain } — chain is one path from a server root to `from`.
 */
export function findServerToClientImports(root) {
  const cache = new Map();
  const info = file => {
    let entry = cache.get(file);
    if (!entry) {
      const source = readFileSync(file, 'utf8');
      entry = { source, client: isClientModule(source), imports: null };
      cache.set(file, entry);
    }
    if (!entry.imports) entry.imports = parseImports(entry.source);
    return entry;
  };

  const parent = new Map();
  const queue = [];
  for (const file of walk(join(root, 'src'))) {
    const source = readFileSync(file, 'utf8');
    if (serverRootReason(toRel(root, file), source)) {
      parent.set(file, null);
      queue.push(file);
    }
  }

  const violations = [];
  for (let q = 0; q < queue.length; q++) {
    const file = queue[q];
    const rel = toRel(root, file);
    if (isTestFile(rel)) continue;
    const entry = info(file);
    for (const imp of entry.imports) {
      if (imp.typeOnly) continue;
      const target = resolveSpec(root, file, imp.spec);
      if (!target) continue;
      const targetInfo = info(target);
      if (targetInfo.client) {
        const bad = imp.bindings.filter(
          b =>
            !b.component &&
            !(
              imp.kind === 'import' &&
              b.local &&
              usedOnlyAsJsxTag(entry.source, b.local, imp.start, imp.end)
            )
        );
        if (bad.length === 0) continue;
        const chain = [];
        for (let at = file; at; at = parent.get(at)) chain.unshift(toRel(root, at));
        violations.push({
          from: rel,
          line: imp.line,
          to: toRel(root, target),
          names: bad.map(b => (imp.kind === 'export' ? `re-export ${b.imported}` : b.imported)),
          chain,
        });
        continue;
      }
      if (!parent.has(target)) {
        parent.set(target, file);
        queue.push(target);
      }
    }
  }
  return violations.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line);
}

/** Split violations by the baseline; also report stale baseline entries. */
export function applyBaseline(violations, baseline = BASELINE) {
  const key = v => `${v.from} -> ${v.to}`;
  const allowed = new Set(baseline.map(key));
  const seen = new Set(violations.map(key));
  return {
    fresh: violations.filter(v => !allowed.has(key(v))),
    baselined: violations.filter(v => allowed.has(key(v))),
    stale: baseline.filter(b => !seen.has(key(b))),
  };
}

/** Check 1: 'use client' files importing Node/server-only modules. */
export function findClientImportsOfServerCode(root) {
  const violations = [];
  for (const file of walk(join(root, 'src'))) {
    const source = readFileSync(file, 'utf8');
    if (!isClientFileLoose(source)) continue;
    const rel = toRel(root, file);
    for (const pattern of FORBIDDEN) {
      if (pattern.test(source)) violations.push(`${rel}: matches ${pattern}`);
    }
    if (HISTORY_VALUE_IMPORT.test(source)) {
      violations.push(`${rel}: value-import of comfyui-history-workflow (use /api/… instead)`);
    }
  }
  return violations;
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  let failed = false;

  const clientViolations = findClientImportsOfServerCode(root);
  if (clientViolations.length) {
    failed = true;
    console.error('Client/server import boundary violations:\n');
    for (const line of clientViolations) console.error(`  - ${line}`);
    console.error('\nMove Node/server work behind an API route or a non-client module.\n');
  }

  const { fresh, baselined, stale } = applyBaseline(findServerToClientImports(root));
  if (fresh.length) {
    failed = true;
    console.error(
      "Server code value-imports a 'use client' module (a client reference on the server):\n"
    );
    for (const v of fresh) {
      console.error(`  - ${v.from}:${v.line} imports ${v.names.join(', ')} from ${v.to}`);
      if (v.chain.length > 1) console.error(`      reached from ${v.chain.join(' -> ')}`);
    }
    console.error(
      "\nMove the helper or constant into a module without 'use client' (re-export it from the old" +
        ' file for client callers) and import that on the server.\n'
    );
  }
  if (stale.length) {
    failed = true;
    console.error('Baseline entries that no longer match (remove them from BASELINE):\n');
    for (const b of stale) console.error(`  - ${b.from} -> ${b.to}`);
  }
  if (failed) process.exit(1);

  console.log(
    `check-client-server-imports: ok (${baselined.length} baselined server -> client edge(s))`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
