#!/usr/bin/env node
/**
 * The clickable rule's drift check (`npm run check:clickables`, part of `npm run lint` in CI).
 * The rule and its looks: docs/ui-clickables.md, src/components/ui/clickables/.
 *
 * In every src/**\/*.tsx file (not *.test.*, not src/components/ui/**, not the baseline's
 * `exempt` list) it counts, per file:
 *
 *   raw          <button>, <a> or <Link> with a className: a hand-made look. Use a look component.
 *                (Not a menu entry: role="menuitem…" or a *_MENU_ITEM_CLASS class.)
 *   fake         role="button" on a non-button, or onClick on a div / span / li / img / label /
 *                section / p / td / tr: a clickable with no keyboard or focus. Use a look component.
 *   retired      <Button> / <ButtonLink> with a retired variant (quiet, underline, outline, tint,
 *                info, accent-outline, pill). In a strict file: any <Button> / <ButtonLink> but
 *                plain / row / filled and a sheet's own Cancel, Close or Done.
 *   look         a look component (MainButton, StepButton, CardAction, DangerAction, ToggleChip,
 *                NavLink, JumpLink, JumpRow, Tabs, TabLinks, Choice) given colour, border,
 *                background, padding, height, text, weight, rounded, shadow, underline or opacity
 *                classes. Their className is for layout only.
 *   design-class a className string naming ui-segmented, ui-chip, ui-text-link or ui-btn-*: the
 *                look written by hand.
 *   segmented    <SegmentedControl>: becomes Tabs (what is shown) or Choice (a value).
 *   no-reason    disabled={…} on a <button> / <Button> / <ButtonLink> / <PrimaryButton> that isn't
 *                a busy flag (busy, loading, saving, pending…), outside a menu: say why with disabledReason.
 *
 * A ratchet against main: the same counts are taken from the version this change starts from, so no
 * list of counts is kept by hand (it conflicted in every second pull request).
 *   - a count above main's, or an offender in a new file, fails; a renamed file keeps its count;
 *   - a fix lowers main's count as soon as it is merged, so it can't quietly be undone later;
 *   - a file or folder listed in `strict` must have every count at 0 (Short after its pilot).
 * scripts/clickables-baseline.json only holds the `exempt` and `strict` lists.
 *
 * Main's version: where this branch left origin/main, or the commit in CLICKABLES_BASE (CI: the
 * commit the change is merged into).
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const RULES = [
  'raw',
  'fake',
  'retired',
  'look',
  'design-class',
  'segmented',
  'no-reason',
] as const;
export type Rule = (typeof RULES)[number];
export type Counts = Partial<Record<Rule, number>>;
export type Finding = { file: string; line: number; rule: Rule; text: string };
export type Baseline = {
  /** Files or folders (ending in "/") the check skips: menus, the app's nav bars. */
  exempt: string[];
  /** Files or folders (ending in "/") that must be at 0 on every rule. */
  strict: string[];
};

/** Button variants outside the rule (picture tiles, list rows, a player's Play): fine in a strict file. */
const OUTSIDE_VARIANTS = new Set(['plain', 'row', 'filled']);

/** A sheet or dialog's own Cancel / Close / Done (outside the rule): its words are just that. */
function closesASheet(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement): boolean {
  if (!ts.isJsxOpeningElement(node) || !ts.isJsxElement(node.parent)) return false;
  const text = node.parent.children
    .map(child => (ts.isJsxText(child) ? child.getText() : '\u0000'))
    .join('')
    .trim();
  return /^(Cancel|Close|Done)$/.test(text);
}

const RETIRED = new Set([
  'quiet',
  'underline',
  'outline',
  'tint',
  'info',
  'accent-outline',
  'pill',
]);
const RAW_TAGS = new Set(['button', 'a', 'Link']);
const FAKE_TAGS = new Set(['div', 'span', 'li', 'img', 'label', 'section', 'p', 'td', 'tr']);
const DISABLED_TAGS = new Set(['button', 'Button', 'ButtonLink', 'PrimaryButton']);
export const LOOK_COMPONENTS = new Set([
  'MainButton',
  'StepButton',
  'CardAction',
  'DangerAction',
  'ToggleChip',
  'NavLink',
  'JumpLink',
  'JumpRow',
  'Tabs',
  'TabLinks',
  'Choice',
]);
const DESIGN_CLASS = /(?:^|[\s"'`])(ui-segmented[\w-]*|ui-chip[\w-]*|ui-text-link|ui-btn-[\w-]+)/;
/** Look classes a look component's className may not carry (it is for layout only). */
const LOOK_CLASS =
  /^(?:[\w-]+:)*!?-?(?:text-(?!left$|right$|center$|start$|end$|wrap$|nowrap$|balance$|ellipsis$|clip$)|bg-|border|rounded|shadow|font-|opacity-|underline$|no-underline$|decoration-|ring|outline|p[xytblrse]?-\S|min-h-|h-|max-h-|leading-|tracking-|uppercase$|lowercase$|ui-|type-)/;
const BUSY =
  /^(?:!?)(?:is|was)?(?:busy|loading|saving|pending|running|working|submitting|sending|generating|uploading|writing|fetching|inflight|in[-_]?flight|starting|stopping|importing|exporting|deleting|removing|rendering|queueing|queuing|checking|preparing|applying|refreshing|reading|restoring|testing)\w*$/i;

function tagName(node: ts.JsxOpeningLikeElement): string {
  return node.tagName.getText();
}

function attr(node: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  for (const prop of node.attributes.properties) {
    if (ts.isJsxAttribute(prop) && prop.name.getText() === name) return prop;
  }
  return undefined;
}

/** Every literal string piece of an attribute's value (strings, template parts, in ternaries…). */
function literalTexts(value: ts.Node | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  const walk = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.push(node.text);
    else if (ts.isTemplateExpression(node)) {
      out.push(node.head.text);
      for (const span of node.templateSpans) {
        out.push(span.literal.text);
        walk(span.expression);
      }
      return;
    }
    ts.forEachChild(node, walk);
  };
  walk(value);
  return out;
}

/** True when a disabled={…} expression is only busy flags (`busy`, `saving || loading`, `job.pending`). */
function isBusyExpression(expr: ts.Expression): boolean {
  const names: string[] = [];
  let other = false;
  const walk = (node: ts.Node): void => {
    if (ts.isParenthesizedExpression(node)) return walk(node.expression);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      // `!ready` says what is missing, not that something is working.
      other = true;
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        walk(node.left);
        walk(node.right);
        return;
      }
      other = true;
      return;
    }
    if (ts.isIdentifier(node)) {
      names.push(node.text);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      names.push(node.name.text);
      return;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Boolean'
    ) {
      node.arguments.forEach(walk);
      return;
    }
    other = true;
  };
  walk(expr);
  return !other && names.length > 0 && names.every(name => BUSY.test(name));
}

export function matches(path: string, list: readonly string[]): boolean {
  return list.some(entry => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));
}

/** Every offender in one file's source. `strict` makes any Button / ButtonLink an offender. */
export function scanSource(file: string, source: string, strict = false): Finding[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const findings: Finding[] = [];
  const add = (node: ts.Node, rule: Rule) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    findings.push({ file, line, rule, text: node.getText(sf).split('\n')[0].slice(0, 100) });
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = tagName(node);
      const className = attr(node, 'className');
      const classTexts = literalTexts(className?.initializer);
      // A menu entry (role="menuitem…", or a *_MENU_ITEM_CLASS class) is outside the rule.
      const menuRole = /^menuitem/.test(literalTexts(attr(node, 'role')?.initializer).join(''));
      const menuItem =
        menuRole || /\b[A-Z_]*MENU_ITEM_CLASS\b/.test(className?.initializer?.getText(sf) ?? '');
      if (RAW_TAGS.has(tag) && className && !menuItem) add(node, 'raw');
      const role = attr(node, 'role');
      const roleText = literalTexts(role?.initializer).join(' ');
      if (
        (roleText === 'button' && tag !== 'button') ||
        (FAKE_TAGS.has(tag) && attr(node, 'onClick'))
      ) {
        add(node, 'fake');
      }
      if (tag === 'Button' || tag === 'ButtonLink') {
        const variant = literalTexts(attr(node, 'variant')?.initializer);
        const outside =
          variant.length > 0 && variant.every(v => OUTSIDE_VARIANTS.has(v))
            ? true
            : closesASheet(node);
        if (variant.some(v => RETIRED.has(v)) || (strict && !outside)) add(node, 'retired');
      }
      if (LOOK_COMPONENTS.has(tag)) {
        const classes = classTexts.join(' ').split(/\s+/).filter(Boolean);
        if (classes.some(cls => LOOK_CLASS.test(cls))) add(node, 'look');
      }
      if (classTexts.some(text => DESIGN_CLASS.test(` ${text}`))) add(node, 'design-class');
      if (tag === 'SegmentedControl') add(node, 'segmented');
      if (DISABLED_TAGS.has(tag) && !menuItem) {
        const disabled = attr(node, 'disabled');
        if (disabled) {
          const init = disabled.initializer;
          const expr = init && ts.isJsxExpression(init) ? init.expression : undefined;
          const literalFalse = expr && expr.kind === ts.SyntaxKind.FalseKeyword;
          if (!literalFalse && !(expr && isBusyExpression(expr))) add(node, 'no-reason');
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

export function countFindings(findings: readonly Finding[]): Record<string, Counts> {
  const out: Record<string, Counts> = {};
  for (const finding of findings) {
    const counts = (out[finding.file] ??= {});
    counts[finding.rule] = (counts[finding.rule] ?? 0) + 1;
  }
  return out;
}

export type Raised = { file: string; rule: Rule; now: number; was: number; strict: boolean };

/** Every count above main's, and every one above 0 in a strict file. */
export function compare(
  baseline: Baseline,
  was: Record<string, Counts>,
  now: Record<string, Counts>
): Raised[] {
  const up: Raised[] = [];
  for (const file of Object.keys(now).sort()) {
    const strict = matches(file, baseline.strict);
    for (const rule of RULES) {
      const count = now[file]?.[rule] ?? 0;
      const before = strict ? 0 : (was[file]?.[rule] ?? 0);
      if (count > before) up.push({ file, rule, now: count, was: before, strict });
    }
  }
  return up;
}

const ADVICE: Record<Rule, string> = {
  raw: 'a look component from @/components/ui/clickables (NavLink, StepButton, CardAction…)',
  fake: 'a <button> look component (CardAction, StepButton), not a clickable div/span',
  retired: 'the look component for its kind (docs/ui-clickables.md); this variant is retired',
  look: 'layout classes only (margin, width, flex, grid, position) on a look component',
  'design-class': 'the look component, not the class written by hand',
  segmented: 'Tabs (switches what is shown) or Choice (picks a kept value)',
  'no-reason':
    'disabledReason="what is missing, and when it will work" (disabled is for busy only)',
};

export function report(raised: readonly Raised[], findings: readonly Finding[]): string[] {
  const lines: string[] = [];
  for (const item of raised) {
    lines.push(
      `${item.file}: ${item.rule} ${item.now} (${item.strict ? 'strict file: 0 allowed' : `main has ${item.was}`}). Use ${ADVICE[item.rule]}.`
    );
    for (const finding of findings) {
      if (finding.file === item.file && finding.rule === item.rule) {
        lines.push(`    ${finding.file}:${finding.line}  ${finding.text}`);
      }
    }
  }
  return lines;
}

/** The files the check counts: pages and components, not tests, the look components or `exempt`. */
function isCounted(file: string, baseline: Baseline): boolean {
  return (
    file.startsWith('src/') &&
    file.endsWith('.tsx') &&
    !/\.(test|unit)\./.test(file.slice(file.lastIndexOf('/') + 1)) &&
    !file.startsWith('src/components/ui/') &&
    !matches(file, baseline.exempt)
  );
}

function walkTsx(dir: string, root: string, out: string[]) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTsx(full, root, out);
    else if (entry.name.endsWith('.tsx')) out.push(relative(root, full).split(sep).join('/'));
  }
}

export function scanRepo(root: string, baseline: Baseline): Finding[] {
  const files: string[] = [];
  walkTsx(join(root, 'src'), root, files);
  const findings: Finding[] = [];
  for (const file of files.sort()) {
    if (!isCounted(file, baseline)) continue;
    findings.push(
      ...scanSource(file, readFileSync(join(root, file), 'utf8'), matches(file, baseline.strict))
    );
  }
  return findings;
}

const git = (root: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** The commit to compare with. Throws when there is none: no base must not read as "nothing new". */
export function baseCommit(root: string, asked = process.env.CLICKABLES_BASE?.trim()): string {
  try {
    return asked
      ? git(root, 'rev-parse', '--verify', `${asked}^{commit}`).trim()
      : git(root, 'merge-base', 'HEAD', 'origin/main').trim();
  } catch {
    throw new Error(
      asked
        ? `CLICKABLES_BASE=${asked} is not a commit here (a checkout without its history?).`
        : "can't find where this branch left origin/main. Run `git fetch origin main` first."
    );
  }
}

/**
 * Main's counts for the files counted `now`: an unchanged file has the same, a new one none, and so
 * has one moved here from where the check doesn't count (a test, an exempt file).
 */
export function countsAtBase(
  root: string,
  base: string,
  now: Record<string, Counts>,
  baseline: Baseline
): Record<string, Counts> {
  /** Changed files, with their path in `base` (null: not there). */
  const changed = new Map<string, string | null>();
  const parts = git(root, 'diff', '--name-status', '-M', '-z', base, '--', 'src').split('\0');
  for (let at = 0; parts[at];) {
    const status = parts[at++];
    const from = parts[at++];
    if (status.startsWith('R')) changed.set(parts[at++], from);
    else changed.set(from, status === 'A' ? null : from);
  }
  for (const file of git(root, 'ls-files', '--others', '-z', '--', 'src').split('\0')) {
    if (file && !changed.has(file)) changed.set(file, null);
  }
  const was: Record<string, Counts> = {};
  for (const file of Object.keys(now)) {
    const from = changed.get(file);
    if (from === undefined) was[file] = now[file];
    else if (from && (from === file || isCounted(from, baseline))) {
      const source = git(root, 'show', `${base}:${from}`);
      was[file] = countFindings(scanSource(file, source))[file] ?? {};
    }
  }
  return was;
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const baselinePath = join(root, 'scripts', 'clickables-baseline.json');
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
  const findings = scanRepo(root, baseline);
  const now = countFindings(findings);
  let raised: Raised[];
  try {
    raised = compare(baseline, countsAtBase(root, baseCommit(root), now, baseline), now);
  } catch (error) {
    console.error(`check:clickables: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  if (raised.length) {
    console.error('check:clickables failed (docs/ui-clickables.md):');
    for (const line of report(raised, findings)) console.error(line);
    process.exit(1);
  }
  console.log(
    `check:clickables: ok (${findings.length} known offenders in ${Object.keys(now).length} files, none new).`
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
