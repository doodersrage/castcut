#!/usr/bin/env node
/**
 * Every browser-storage key is listed with its class (`npm run lint:storage-keys`, part of
 * `npm run lint` in CI).
 *
 * The list is src/lib/storage/browser-keys.json. Each entry names one key (`key`) or a key family
 * (`prefix`), the store it lives in, its class, how it syncs (`syncs`), the file that owns it and
 * a one-line why. A key that holds user data must be `synced`; anything else must say why a user
 * would not miss it on another device.
 *
 *   store:  kv      the app's browser store (readBrowserValue / writeBrowserValue), also copied to
 *                   localStorage
 *           idb     the app's browser store, IndexedDB only (IDB_ONLY_KEYS in browser-storage.ts)
 *           local   raw localStorage
 *           session sessionStorage
 *           cookie  document.cookie
 *   class:  synced  reaches the server (`syncs` names the sync namespace or the server store)
 *           view    a view preference for this device
 *           cache   rebuilt when missing
 *           device  this browser's own state (job ids, dismissals, sync status)
 *           tab     this tab only (sessionStorage)
 *           legacy  an old name, only read once and moved; a new write to one fails
 *
 * What fails, over every src/ .ts/.tsx/.js/.mjs file except tests:
 *   1. A key passed to readBrowserValue / writeBrowserValue / readBrowserString /
 *      writeBrowserString / removeBrowserKey, localStorage.* / sessionStorage.* (getItem, setItem,
 *      removeItem) or set in document.cookie that is not on the list. Keys are resolved from
 *      string and template literals, constants in the same file (including `cond ? A : B`) and
 *      constants imported from other src/ files (following re-exports). A template with a dynamic
 *      tail (`${PREFIX}${id}`) must match a `prefix` entry, or a listed key followed by ':' (the
 *      per-user copy `${KEY}:user:${id}`). Calls to key-building helpers in src/ are followed.
 *      A call that names a listed key through another store fails too, unless it is on
 *      STORE_BASELINE with a reason.
 *   2. A call whose key can't be resolved (a parameter such as `key` in a helper), unless its file
 *      is on BASELINE with a reason. A BASELINE entry with no unresolved call left also fails, so
 *      the list only shrinks. Keys that only reach storage through such a helper are covered by
 *      check 3 and by browser-keys.test.ts, not by this scan.
 *   3. A list entry whose key (or prefix) no longer appears in its owner file: stale.
 *   4. A write (write* / setItem / a cookie set) to a key classed `legacy`.
 *   5. `new Dexie`, `extends Dexie`, `indexedDB.open` or `caches.open` outside the files in
 *      DATABASE_FILES.
 *   6. A malformed list: a missing or unknown store / class, a `syncs` that doesn't fit the class
 *      (a synced key names its namespace or server store; every other class says "no: …"), a
 *      missing `why` or owner, a duplicate key, or a known sync gap that isn't a `synced` entry.
 *
 * browser-keys.test.ts checks what a text scan can't: the store lists in browser-storage.ts match
 * the list, and a value written to every `synced` key shows up in what the app pushes to the
 * server (known sync gaps excepted, each with a reason).
 *
 * The pure parts are exported for that test.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { resolveSpec } from './check-client-server-imports.mjs';

export const KEY_LIST_PATH = 'src/lib/storage/browser-keys.json';

export const STORES = ['kv', 'idb', 'local', 'session', 'cookie'];
export const CLASSES = ['synced', 'view', 'cache', 'device', 'tab', 'legacy'];

/**
 * Files that call storage with a key the scan can't resolve (a helper's `key` parameter), each
 * with a reason. Only shrink this list.
 */
export const BASELINE = [
  {
    file: 'src/lib/storage/browser-storage.ts',
    reason: 'the browser store itself: reads, writes and moves any key it is given',
  },
  {
    file: 'src/components/pose/pose-joint-editor-model.ts',
    reason: 'readShown / rememberShown take the key; callers pass the listed pose-editor keys',
  },
  {
    file: 'src/lib/gallery/media-cleanup-client.ts',
    reason: 'scans every localStorage and sessionStorage value for picture addresses',
  },
  {
    file: 'src/lib/comfyui/comfy-input-references-client.ts',
    reason: 'scans every localStorage and sessionStorage value for ComfyUI input names',
  },
  {
    file: 'src/lib/settings/read-again.ts',
    reason: 'looks at the save times of its KEYS, the listed settings rows, in one go',
  },
];

/**
 * Calls that name a listed key through the wrong store, each with a reason. Only shrink this list.
 */
export const STORE_BASELINE = [
  {
    file: 'src/lib/wardrobe/your-kits.ts',
    key: 'wardrobe-kit-recent-ids',
    reason:
      'scans its KEYS list through readBrowserValue, but this one is a raw localStorage key (read ' +
      'raw on the next line too); the app-store read falls back to localStorage, so it is harmless',
  },
];

/** The only files that may open a browser database or a Cache Storage cache. */
export const DATABASE_FILES = ['src/lib/app/db.ts', 'src/lib/service-worker.js'];

const WRAPPER_READS = new Set(['readBrowserValue', 'readBrowserString']);
const WRAPPER_WRITES = new Set(['writeBrowserValue', 'writeBrowserString', 'removeBrowserKey']);
const STORAGE_METHODS = new Set(['getItem', 'setItem', 'removeItem']);
const STORAGE_GLOBALS = { localStorage: 'local', sessionStorage: 'session' };

/** Marks the unknown part of a key: `${PREFIX}${id}` resolves to PREFIX + HOLE. */
const HOLE = '\u0000';

// ---------------------------------------------------------------------------------------------
// Files

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx?|jsx?|mjs)$/.test(name) && !/\.test\.(tsx?|jsx?|mjs)$/.test(name))
      out.push(full);
  }
  return out;
}

const toRel = (root, file) => relative(root, file).split(sep).join('/');

function parse(file, source) {
  return ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
}

function visit(node, fn) {
  fn(node);
  ts.forEachChild(node, child => visit(child, fn));
}

function unwrap(node) {
  while (
    node &&
    (ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isSatisfiesExpression?.(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node))
  )
    node = node.expression;
  return node;
}

// ---------------------------------------------------------------------------------------------
// Constant resolution

const isFunctionLike = node =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);

/**
 * Per-file facts: top-level declarations (name → initialiser or function node), imports
 * (local → { spec, imported }), exported names (exported → local), re-exports and `export *`.
 */
function fileFacts(sf) {
  const decls = new Map();
  const imports = new Map();
  const exported = new Map();
  const reexports = new Map();
  const starExports = [];
  const isExported = stmt => stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
        decls.set(decl.name.text, decl.initializer);
        if (isExported(stmt)) exported.set(decl.name.text, decl.name.text);
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      decls.set(stmt.name.text, stmt);
      if (isExported(stmt)) exported.set(stmt.name.text, stmt.name.text);
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      const named = stmt.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          imports.set(el.name.text, { spec, imported: (el.propertyName ?? el.name).text });
        }
      }
    } else if (ts.isExportDeclaration(stmt)) {
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
      if (!stmt.exportClause) {
        if (spec) starExports.push(spec);
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const local = (el.propertyName ?? el.name).text;
          if (spec) reexports.set(el.name.text, { spec, imported: local });
          else exported.set(el.name.text, local);
        }
      }
    }
  }
  return { decls, imports, exported, reexports, starExports };
}

/** Return expressions of a function (not of functions nested in it). */
function returnExpressions(fn) {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const out = [];
  const walkBody = node => {
    if (node !== fn.body && isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
    ts.forEachChild(node, walkBody);
  };
  walkBody(fn.body);
  return out;
}

export function createResolver(root) {
  const cache = new Map();
  const load = file => {
    let entry = cache.get(file);
    if (!entry) {
      const source = readFileSync(file, 'utf8');
      const sf = parse(file, source);
      entry = { source, sf, facts: fileFacts(sf) };
      cache.set(file, entry);
    }
    return entry;
  };

  /** The declaration node of an exported name, following re-exports: { file, node } or null. */
  function exportedDecl(file, name, depth = 0) {
    if (depth > 8) return null;
    const { facts } = load(file);
    const local = facts.exported.get(name);
    if (local !== undefined) {
      if (facts.decls.has(local)) return { file, node: facts.decls.get(local) };
      const imp = facts.imports.get(local);
      return imp ? importedDecl(file, imp, depth + 1) : null;
    }
    const re = facts.reexports.get(name);
    if (re) return importedDecl(file, re, depth + 1);
    for (const spec of facts.starExports) {
      const target = resolveSpec(root, file, spec);
      const found = target && exportedDecl(target, name, depth + 1);
      if (found) return found;
    }
    return null;
  }

  function importedDecl(file, { spec, imported }, depth) {
    const target = resolveSpec(root, file, spec);
    return target ? exportedDecl(target, imported, depth) : null;
  }

  /**
   * What an identifier refers to where it is used: { file, node } for a const initialiser or a
   * function, { file, array } for a for-of variable, { param } for a parameter, or null.
   */
  function lookup(file, ident) {
    const name = ident.text;
    for (let at = ident.parent; at; at = at.parent) {
      if (
        ts.isForOfStatement(at) &&
        ts.isVariableDeclarationList(at.initializer) &&
        at.initializer.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === name) &&
        ident.pos >= at.statement.pos
      )
        return { file, array: at.expression };
      if (isFunctionLike(at)) {
        const param = at.parameters.find(p => ts.isIdentifier(p.name) && p.name.text === name);
        if (param) return { param };
      }
      const statements =
        ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at) ? at.statements : null;
      if (!statements) continue;
      for (const stmt of statements) {
        if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer)
              return (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0
                ? { file, node: decl.initializer }
                : null;
          }
        } else if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) {
          return { file, node: stmt };
        }
      }
      if (ts.isSourceFile(at)) {
        const imp = load(file).facts.imports.get(name);
        return imp ? importedDecl(file, imp, 0) : null;
      }
    }
    return null;
  }

  /** Values of the elements of an array expression (for-of over a list of keys). */
  function arrayValues(file, node, env, depth) {
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const found = lookup(file, node);
      return found?.node ? arrayValues(found.file, found.node, env, depth + 1) : [HOLE];
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.flatMap(el =>
        ts.isSpreadElement(el)
          ? arrayValues(file, el.expression, env, depth + 1)
          : values(file, el, env, depth + 1)
      );
    }
    return [HOLE];
  }

  /**
   * The possible values of a key expression, as strings in which HOLE marks an unknown part.
   * `env` binds parameter declarations to values while a call is followed into its function.
   */
  function values(file, node, env = new Map(), depth = 0) {
    node = unwrap(node);
    if (!node || depth > 16) return [HOLE];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isTemplateExpression(node)) {
      let outs = [node.head.text];
      for (const span of node.templateSpans) {
        const parts = values(file, span.expression, env, depth + 1);
        const next = [];
        for (const prefix of outs)
          for (const part of parts) next.push(prefix + part + span.literal.text);
        outs = next.slice(0, 32);
      }
      return outs;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = values(file, node.left, env, depth + 1);
      const right = values(file, node.right, env, depth + 1);
      return left.flatMap(l => right.map(r => l + r)).slice(0, 32);
    }
    if (ts.isConditionalExpression(node)) {
      return [
        ...values(file, node.whenTrue, env, depth + 1),
        ...values(file, node.whenFalse, env, depth + 1),
      ];
    }
    if (ts.isIdentifier(node)) {
      const found = lookup(file, node);
      if (!found) return [HOLE];
      if (found.param) return env.get(found.param) ?? [HOLE];
      if (found.array) return arrayValues(found.file, found.array, env, depth + 1);
      if (isFunctionLike(found.node)) return [HOLE];
      return values(found.file, found.node, env, depth + 1);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(unwrap(node.expression))) {
      // A key-building helper: follow it with its parameters bound to the arguments.
      const found = lookup(file, unwrap(node.expression));
      const fn = found?.node && unwrap(found.node);
      if (!fn || !isFunctionLike(fn)) return [HOLE];
      const inner = new Map(env);
      fn.parameters.forEach((param, i) => {
        const arg = node.arguments[i];
        inner.set(param, arg ? values(file, arg, env, depth + 1) : [HOLE]);
      });
      const outs = returnExpressions(fn).flatMap(expr =>
        values(found.file, expr, inner, depth + 1)
      );
      return outs.length ? outs.slice(0, 32) : [HOLE];
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      // OBJ.KEY on a const object literal.
      const found = lookup(file, node.expression);
      const obj = found?.node && unwrap(found.node);
      if (obj && ts.isObjectLiteralExpression(obj)) {
        for (const prop of obj.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
            prop.name.text === node.name.text
          )
            return values(found.file, prop.initializer, env, depth + 1);
        }
      }
      return [HOLE];
    }
    return [HOLE];
  }

  return { load, values: (file, node) => values(file, node), lookup };
}

// ---------------------------------------------------------------------------------------------
// Finding storage calls

/** 'local' | 'session' | 'both' | null for an expression that is a Web Storage object. */
function storageKindOf(node, aliases) {
  node = unwrap(node);
  if (!node) return null;
  if (ts.isConditionalExpression(node)) {
    const kinds = new Set(
      [storageKindOf(node.whenTrue, aliases), storageKindOf(node.whenFalse, aliases)].filter(
        Boolean
      )
    );
    return kinds.size === 0 ? null : kinds.size === 1 ? [...kinds][0] : 'both';
  }
  if (ts.isIdentifier(node)) {
    if (STORAGE_GLOBALS[node.text]) return STORAGE_GLOBALS[node.text];
    return aliases.get(node.text) ?? null;
  }
  // `storage()`: a helper that returns window.localStorage.
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
    return aliases.get(`${node.expression.text}()`) ?? null;
  if (
    ts.isPropertyAccessExpression(node) &&
    STORAGE_GLOBALS[node.name.text] &&
    ts.isIdentifier(node.expression) &&
    ['window', 'globalThis', 'self'].includes(node.expression.text)
  )
    return STORAGE_GLOBALS[node.name.text];
  return null;
}

/**
 * Names bound to a Storage object in this file: `const store = window.localStorage`,
 * `for (const store of [localStorage, sessionStorage])`, and helpers that return one
 * (`function storage() { return window.localStorage }`, kept as `storage()`).
 */
function storageAliases(sf) {
  const aliases = new Map();
  const merge = (name, kinds) => {
    const set = new Set([...kinds].filter(Boolean));
    if (aliases.has(name)) set.add(aliases.get(name));
    if (set.size) aliases.set(name, set.size === 1 ? [...set][0] : 'both');
  };
  visit(sf, node => {
    const fn =
      ts.isFunctionDeclaration(node) && node.name
        ? { name: node.name.text, fn: node }
        : ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer &&
            (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
          ? { name: node.name.text, fn: node.initializer }
          : null;
    if (fn)
      merge(
        `${fn.name}()`,
        returnExpressions(fn.fn).map(e => storageKindOf(e, aliases))
      );
  });
  visit(sf, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      merge(node.name.text, [storageKindOf(node.initializer, aliases)]);
    }
    if (
      ts.isForOfStatement(node) &&
      ts.isVariableDeclarationList(node.initializer) &&
      node.initializer.declarations.length === 1 &&
      ts.isIdentifier(node.initializer.declarations[0].name)
    ) {
      const list = unwrap(node.expression);
      if (ts.isArrayLiteralExpression(list))
        merge(
          node.initializer.declarations[0].name.text,
          list.elements.map(el => storageKindOf(el, aliases))
        );
    }
  });
  return aliases;
}

/**
 * Every storage use in one file: { line, stores, op: 'read' | 'write', values, text }.
 * stores lists the stores the call may touch; values are from the resolver (HOLE = unknown).
 */
export function findStorageUses(resolver, file) {
  const { sf } = resolver.load(file);
  const aliases = storageAliases(sf);
  const uses = [];
  const lineOf = node => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  visit(sf, node => {
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const callee = unwrap(node.expression);
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      if (!name) return;
      if (WRAPPER_READS.has(name) || WRAPPER_WRITES.has(name)) {
        // `obj.readBrowserValue` only counts on an import namespace / module, not on a method.
        uses.push({
          line: lineOf(node),
          stores: ['kv', 'idb'],
          op: WRAPPER_WRITES.has(name) && name !== 'removeBrowserKey' ? 'write' : 'read',
          values: resolver.values(file, node.arguments[0]),
          text: `${name}(${node.arguments[0].getText(sf)})`,
        });
        return;
      }
      if (STORAGE_METHODS.has(name) && ts.isPropertyAccessExpression(callee)) {
        const kind = storageKindOf(callee.expression, aliases);
        if (!kind) return;
        uses.push({
          line: lineOf(node),
          stores: kind === 'both' ? ['local', 'session'] : [kind],
          op: name === 'setItem' ? 'write' : 'read',
          values: resolver.values(file, node.arguments[0]),
          text: `${callee.expression.getText(sf)}.${name}(${node.arguments[0].getText(sf)})`,
        });
      }
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'cookie' &&
      ts.isIdentifier(node.left.expression) &&
      node.left.expression.text === 'document'
    ) {
      const values = resolver.values(file, node.right).map(value => {
        const eq = value.indexOf('=');
        return eq === -1 ? HOLE : value.slice(0, eq);
      });
      uses.push({
        line: lineOf(node),
        stores: ['cookie'],
        op: 'write',
        values,
        text: 'document.cookie = …',
      });
    }
  });
  return uses;
}

// ---------------------------------------------------------------------------------------------
// Matching against the list

/** The list entry a resolved value names, or null. A value with a HOLE matches by prefix. */
export function matchEntry(entries, value, stores, file = null) {
  const hole = value.indexOf(HOLE);
  // A raw localStorage call may also be the owner writing the localStorage copy of its own
  // app-store key (the settings sidecars in settings/cache.ts).
  const candidates = entries.filter(
    e =>
      stores.includes(e.store) ||
      (stores.includes('local') && (e.store === 'kv' || e.store === 'idb') && e.owner === file)
  );
  if (hole === -1) {
    return (
      candidates.find(e => e.key === value) ??
      candidates.find(e => e.prefix && value.startsWith(e.prefix)) ??
      null
    );
  }
  const known = value.slice(0, hole);
  if (!known) return null;
  return (
    candidates.find(e => e.prefix && known.startsWith(e.prefix)) ??
    // `${KEY}:user:${id}`: a per-user copy of a listed key.
    candidates.find(e => e.key && known.startsWith(`${e.key}:`)) ??
    null
  );
}

export function validateList(list) {
  const problems = [];
  const entries = list.keys ?? [];
  const seen = new Set();
  for (const [i, e] of entries.entries()) {
    const id = e.key ?? e.prefix ?? `entry ${i}`;
    if (Boolean(e.key) === Boolean(e.prefix))
      problems.push(`${id}: needs exactly one of "key" or "prefix"`);
    if (!STORES.includes(e.store))
      problems.push(`${id}: store must be one of ${STORES.join(', ')}`);
    if (!CLASSES.includes(e.class))
      problems.push(`${id}: class must be one of ${CLASSES.join(', ')}`);
    if (typeof e.syncs !== 'string' || !e.syncs.trim())
      problems.push(`${id}: needs "syncs" (how it reaches the server, or "no: …")`);
    else if (e.class === 'synced' && /^no\b/.test(e.syncs))
      problems.push(`${id}: a synced key names its namespace or server store in "syncs"`);
    else if (e.class !== 'synced' && !/^no\b/.test(e.syncs))
      problems.push(`${id}: only a synced key reaches the server; "syncs" starts "no: …"`);
    if (typeof e.owner !== 'string' || !e.owner.startsWith('src/'))
      problems.push(`${id}: "owner" must be a src/ file`);
    if (typeof e.why !== 'string' || !e.why.trim()) problems.push(`${id}: needs a one-line "why"`);
    const dupKey = `${e.store} ${id}`;
    if (seen.has(dupKey)) problems.push(`${id}: listed twice for store ${e.store}`);
    seen.add(dupKey);
  }
  for (const gap of list.knownSyncGaps ?? []) {
    const entry = entries.find(e => e.key === gap.key);
    if (!entry || entry.class !== 'synced')
      problems.push(`known sync gap ${gap.key}: must name a synced entry on the list`);
    if (!gap.reason) problems.push(`known sync gap ${gap.key}: needs a reason`);
  }
  return problems;
}

/** Entries whose key (or prefix) no longer appears, quoted, in their owner file. */
export function findStaleEntries(root, entries) {
  const stale = [];
  for (const e of entries) {
    const path = join(root, e.owner);
    const name = e.key ?? e.prefix;
    if (!existsSync(path)) {
      stale.push({ entry: e, why: `owner file ${e.owner} is gone` });
      continue;
    }
    const text = readFileSync(path, 'utf8');
    if (!["'", '"', '`'].some(q => text.includes(`${q}${name}`)))
      stale.push({ entry: e, why: `${e.owner} no longer names ${name}` });
  }
  return stale;
}

const DATABASE_RE =
  /\bnew\s+Dexie\s*\(|\bextends\s+Dexie\b|\bindexedDB\.open\s*\(|\bcaches\.open\s*\(/;

/** Run every check: { problems: string[], counts, uses }. */
export function checkBrowserStorageKeys(
  root,
  list,
  baseline = BASELINE,
  storeBaseline = STORE_BASELINE
) {
  const storeBaselineHits = new Set();
  const problems = validateList(list).map(p => `list: ${p}`);
  const entries = list.keys ?? [];
  const resolver = createResolver(root);
  const unresolvedByFile = new Map();
  const files = walk(join(root, 'src'));
  for (const file of files) {
    const rel = toRel(root, file);
    const source = readFileSync(file, 'utf8');
    if (DATABASE_RE.test(source) && !DATABASE_FILES.includes(rel))
      problems.push(
        `${rel}: opens a browser database or cache; only ${DATABASE_FILES.join(', ')} may`
      );
    if (
      !/BrowserValue|BrowserString|removeBrowserKey|localStorage|sessionStorage|document\.cookie/.test(
        source
      )
    )
      continue;
    for (const use of findStorageUses(resolver, file)) {
      const known = use.values.filter(v => v.indexOf(HOLE) !== 0);
      if (known.length < use.values.length || known.length === 0) {
        const list = unresolvedByFile.get(rel) ?? [];
        list.push(use);
        unresolvedByFile.set(rel, list);
      }
      for (const value of known) {
        const entry = matchEntry(entries, value, use.stores, rel);
        const shown = value.replaceAll(HOLE, '…');
        const excused = storeBaseline.find(b => b.file === rel && b.key === value);
        if (!entry && excused) {
          storeBaselineHits.add(excused);
          continue;
        }
        if (!entry) {
          problems.push(
            `${rel}:${use.line}: ${use.stores.join('/')} key "${shown}" is not in ${KEY_LIST_PATH} (${use.text})`
          );
          continue;
        }
        if (entry.class === 'legacy' && use.op === 'write')
          problems.push(
            `${rel}:${use.line}: writes legacy key "${shown}"; write its newer key instead`
          );
      }
    }
  }
  const baselined = new Set(baseline.map(b => b.file));
  for (const [rel, uses] of unresolvedByFile) {
    if (baselined.has(rel)) continue;
    for (const use of uses)
      problems.push(
        `${rel}:${use.line}: can't tell which key ${use.text} uses; pass a listed constant, or add the file to BASELINE with a reason`
      );
  }
  for (const b of baseline) {
    if (!unresolvedByFile.has(b.file))
      problems.push(`BASELINE: ${b.file} has no unresolved storage call any more; remove it`);
  }
  for (const b of storeBaseline) {
    if (!storeBaselineHits.has(b))
      problems.push(`STORE_BASELINE: ${b.file} no longer uses ${b.key} that way; remove it`);
  }
  for (const { why } of findStaleEntries(root, entries)) problems.push(`stale list entry: ${why}`);

  const counts = {};
  for (const e of entries) counts[e.class] = (counts[e.class] ?? 0) + 1;
  return { problems, counts, total: entries.length };
}

export function loadKeyList(root) {
  return JSON.parse(readFileSync(join(root, KEY_LIST_PATH), 'utf8'));
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const { problems, counts, total } = checkBrowserStorageKeys(root, loadKeyList(root));
  if (problems.length) {
    console.error(`Browser-storage keys (${KEY_LIST_PATH}):\n`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error(
      '\nList each key with its store, class, owner and why (see the saved-data-changes skill).\n'
    );
    process.exit(1);
  }
  const byClass = CLASSES.filter(c => counts[c])
    .map(c => `${counts[c]} ${c}`)
    .join(', ');
  console.log(`check-browser-storage-keys: ok (${total} keys: ${byClass})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
