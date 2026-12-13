#!/usr/bin/env node
/**
 * Public env reads must be literal (`npm run lint:public-env`, part of `npm run lint` in CI).
 *
 * Next builds a `NEXT_PUBLIC_…` variable into the page only where the code says
 * `process.env.NEXT_PUBLIC_X` literally. Other forms — `process.env[name]`, a template key,
 * `const env = process.env; env.NEXT_PUBLIC_X`, `const { NEXT_PUBLIC_X } = process.env` — are
 * run-time reads of an empty `process.env` in the browser, so the value is silently missing.
 * That hid the Adult flag (#296) and the desktop flag (#297) from every page.
 *
 * The rule, over every src/ .ts/.tsx file except *.test.* files:
 *   1. `process.env[KEY]` fails when KEY is, or resolves to, a string starting `NEXT_PUBLIC_`:
 *      a string or template literal, a `const` in the same file, or an exported `const` anywhere
 *      in src/ (for an imported name).
 *   2. `process.env[KEY]` with a KEY it cannot resolve (a parameter, a loop variable) fails when
 *      the same file has any string or template text containing `NEXT_PUBLIC_`: the key may be
 *      one of them. Read the public name literally and pass the value in instead.
 *   3. `process.env` assigned to a name (`const env = process.env`, or a parameter defaulting to
 *      it, `function f(env = process.env)`) or destructured: a `NEXT_PUBLIC_` name destructured
 *      from it, or read from the alias (`alias.NEXT_PUBLIC_X`, or `alias[KEY]` by rules 1–2),
 *      fails. Aliases are tracked by name across the whole file.
 * Server-only names (no `NEXT_PUBLIC_` prefix) may be read by key; the browser never has them.
 *
 * Not caught (keep these out by hand): a key list defined in another file and read through a
 * loop variable here, and `process.env` passed as an argument to, or returned from, a helper
 * (`processEnv()`) and read there.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const PUBLIC_PREFIX = 'NEXT_PUBLIC_';

function isProcessEnv(node) {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'env' &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'process'
  );
}

function stringValue(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  return null;
}

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, child => walk(child, visit));
}

/** Exported `const NAME = 'NEXT_PUBLIC_…'` across the given sources: name → value. */
export function collectPublicConstants(sources) {
  const out = new Map();
  const re =
    /export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*['"`](NEXT_PUBLIC_[^'"`]*)['"`]/g;
  for (const source of sources) {
    for (const m of source.matchAll(re)) out.set(m[1], m[2]);
  }
  return out;
}

/**
 * Findings for one file: `{ line, text, reason }[]`. `publicConstants` maps imported names to
 * their string values (collectPublicConstants over src/).
 */
export function findComputedPublicEnvReads(fileName, source, publicConstants = new Map()) {
  if (!source.includes('process.env')) return [];
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const localConstants = new Map();
  const aliases = new Set();
  let namesPublic = false;
  walk(sf, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const value = stringValue(node.initializer);
      if (value != null) localConstants.set(node.name.text, value);
      if (node.initializer && isProcessEnv(node.initializer)) aliases.add(node.name.text);
    }
    if (
      ts.isParameter(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isProcessEnv(node.initializer)
    ) {
      aliases.add(node.name.text);
    }
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      node.text.includes(PUBLIC_PREFIX)
    ) {
      namesPublic = true;
    }
  });

  const findings = [];
  const report = (node, reason) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    findings.push({ line: line + 1, text: node.getText(sf), reason });
  };
  const isEnv = node => isProcessEnv(node) || (ts.isIdentifier(node) && aliases.has(node.text));

  const checkKey = (node, key) => {
    let value = stringValue(key);
    if (value == null && ts.isIdentifier(key)) {
      value = localConstants.get(key.text) ?? publicConstants.get(key.text) ?? null;
    }
    if (value != null) {
      if (value.startsWith(PUBLIC_PREFIX)) report(node, `computed read of ${value}`);
    } else if (namesPublic) {
      report(node, 'computed read in a file that names NEXT_PUBLIC_ variables');
    }
  };

  walk(sf, node => {
    if (ts.isElementAccessExpression(node) && isEnv(node.expression)) {
      checkKey(node, node.argumentExpression);
    } else if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      aliases.has(node.expression.text) &&
      node.name.text.startsWith(PUBLIC_PREFIX)
    ) {
      report(node, `${node.name.text} read through an alias of process.env`);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isProcessEnv(node.initializer)
    ) {
      for (const el of node.name.elements) {
        const name = el.propertyName ?? el.name;
        const text = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
        if (text?.startsWith(PUBLIC_PREFIX)) report(node, `${text} destructured from process.env`);
      }
    }
  });
  return findings;
}

function listSourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') out.push(...listSourceFiles(path));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

/** Findings over `root`/src: `{ file, line, text, reason }[]`, file relative to root. */
export function findPublicEnvViolations(root) {
  const files = listSourceFiles(join(root, 'src')).map(path => ({
    path,
    source: readFileSync(path, 'utf8'),
  }));
  const publicConstants = collectPublicConstants(
    files.filter(f => f.source.includes(PUBLIC_PREFIX)).map(f => f.source)
  );
  const out = [];
  for (const { path, source } of files) {
    const rel = relative(root, path).split('\\').join('/');
    for (const f of findComputedPublicEnvReads(rel, source, publicConstants)) {
      out.push({ file: rel, ...f });
    }
  }
  return out;
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const violations = findPublicEnvViolations(root);
  if (violations.length) {
    console.error('NEXT_PUBLIC_ variables read in a form Next does not build into the page:\n');
    for (const v of violations) console.error(`  - ${v.file}:${v.line} ${v.text} (${v.reason})`);
    console.error(
      '\nRead each one as the literal process.env.NEXT_PUBLIC_X and pass the value in (#297).\n'
    );
    process.exit(1);
  }
  console.log('check-public-env-reads: ok');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
