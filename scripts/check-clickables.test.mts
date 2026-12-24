import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  baseCommit,
  compare,
  countFindings,
  countsAtBase,
  report,
  scanRepo,
  scanSource,
  type Baseline,
} from './check-clickables.mjs';

const rules = (source: string, strict = false) =>
  scanSource('src/x.tsx', source, strict).map(finding => finding.rule);

describe('check-clickables: what it counts', () => {
  it('catches every hand-styled <button> the removed ESLint warn rule caught', () => {
    // The old rule: a raw <button> whose className string or template has no ui- design class.
    assert.deepEqual(rules('const a = <button className="px-2 text-sm" onClick={go}>Go</button>;'), ['raw']);
    assert.deepEqual(rules('const a = <button className={`px-2 ${x}`}>Go</button>;'), ['raw']);
  });

  it('also catches <a> / <Link> with a className, and hand-written design classes', () => {
    assert.deepEqual(rules('const a = <Link href="/x" className="underline">X</Link>;'), ['raw']);
    assert.deepEqual(rules('const a = <a href="/x" className="ui-text-link">X</a>;'), ['raw', 'design-class']);
    assert.deepEqual(rules('const a = <div className={on ? "ui-chip" : "x"} />;'), ['design-class']);
  });

  it('leaves menu entries alone', () => {
    assert.deepEqual(rules('const a = <button type="button" className={ACTION_MENU_ITEM_CLASS}>Share</button>;'), []);
    assert.deepEqual(rules('const a = <a role="menuitem" className={ITEM} href="/cut">Cut →</a>;'), []);
    assert.deepEqual(
      rules('const a = <button type="button" className={SHOT_CARD_MENU_ITEM_CLASS} disabled={!ok}>Retry</button>;'),
      []
    );
  });

  it('does not count a <button> or <Link> with no className, or a look component with layout classes', () => {
    assert.deepEqual(rules('const a = <button type="button" onClick={go}>Go</button>;'), []);
    assert.deepEqual(rules('const a = <StepButton className="mt-2 w-full sm:w-auto" onClick={go}>Go</StepButton>;'), []);
    assert.deepEqual(rules('const a = <NavLink href="/cut" className="shrink-0">Open Cut</NavLink>;'), []);
  });

  it('counts look classes on a look component', () => {
    assert.deepEqual(rules('const a = <StepButton className="text-xs" onClick={go}>Go</StepButton>;'), ['look']);
    assert.deepEqual(rules('const a = <CardAction label="x" className="px-1 rounded-full" />;'), ['look']);
    assert.deepEqual(rules('const a = <Tabs aria-label="v" className="border-b" value="a" onChange={f} options={[]} />;'), ['look']);
  });

  it('counts clickable divs and role=button spans', () => {
    assert.deepEqual(rules('const a = <div onClick={go}>x</div>;'), ['fake']);
    assert.deepEqual(rules('const a = <span role="button" tabIndex={0}>x</span>;'), ['fake']);
  });

  it('counts retired variants, and any other Button in a strict file', () => {
    assert.deepEqual(rules('const a = <Button variant="quiet">x</Button>;'), ['retired']);
    assert.deepEqual(rules('const a = <Button variant={on ? "underline" : "ghost"}>x</Button>;'), ['retired']);
    assert.deepEqual(rules('const a = <Button variant="secondary">x</Button>;'), []);
    assert.deepEqual(rules('const a = <Button variant="secondary">x</Button>;', true), ['retired']);
  });

  it('a strict file keeps tiles, rows and a sheet’s own Cancel / Close / Done', () => {
    assert.deepEqual(rules('const a = <Button variant="plain">x</Button>;', true), []);
    assert.deepEqual(rules('const a = <ButtonLink variant="plain" href="/s">x</ButtonLink>;', true), []);
    assert.deepEqual(rules('const a = <Button variant="ghost" onClick={close}>Cancel</Button>;', true), []);
    assert.deepEqual(rules('const a = <Button variant="ghost" onClick={go}>Cancel run</Button>;', true), ['retired']);
  });

  it('counts SegmentedControl', () => {
    assert.deepEqual(rules('const a = <SegmentedControl value="a" onChange={f} options={[]} />;'), ['segmented']);
  });

  it('counts disabled without a reason, but not a busy flag', () => {
    assert.deepEqual(rules('const a = <Button disabled={!ready}>x</Button>;'), ['no-reason']);
    assert.deepEqual(rules('const a = <button disabled={items.length === 0}>x</button>;'), ['no-reason']);
    assert.deepEqual(rules('const a = <button disabled>x</button>;'), ['no-reason']);
    assert.deepEqual(rules('const a = <Button disabled={busy}>x</Button>;'), []);
    assert.deepEqual(rules('const a = <Button disabled={saving || job.loading}>x</Button>;'), []);
    assert.deepEqual(rules('const a = <Button disabled={false}>x</Button>;'), []);
  });

  it('gives each finding its line', () => {
    const found = scanSource('src/x.tsx', 'const a = 1;\nconst b = <div onClick={go} />;\n');
    assert.equal(found[0]?.line, 2);
  });
});

describe('check-clickables: no more than main has', () => {
  const lists: Baseline = { exempt: [], strict: ['src/short/'] };

  it('fails a count above main, an offender in a new file, and any in a strict folder', () => {
    const was = { 'src/a.tsx': { raw: 2 }, 'src/short/b.tsx': { raw: 1 } };
    const now = { 'src/a.tsx': { raw: 3 }, 'src/new.tsx': { raw: 1 }, 'src/short/b.tsx': { raw: 1 } };
    assert.deepEqual(
      compare(lists, was, now).map(item => `${item.file} ${item.now}/${item.was} ${item.strict}`),
      ['src/a.tsx 3/2 false', 'src/new.tsx 1/0 false', 'src/short/b.tsx 1/0 true']
    );
  });

  it('passes the same and fewer, but not one kind traded for another', () => {
    const was = { 'src/a.tsx': { raw: 2 } };
    assert.deepEqual(compare(lists, was, { 'src/a.tsx': { raw: 2 } }), []);
    assert.deepEqual(compare(lists, was, { 'src/a.tsx': { raw: 1 } }), []);
    assert.equal(compare(lists, was, { 'src/a.tsx': { raw: 1, fake: 1 } }).length, 1);
  });

  it('says what main has, and where the offenders are', () => {
    const findings = scanSource('src/a.tsx', 'const a = <div onClick={go} />;');
    const text = report(compare(lists, {}, countFindings(findings)), findings).join('\n');
    assert.match(text, /src\/a\.tsx: fake 1 \(main has 0\)/);
    assert.match(text, /src\/a\.tsx:1 {2}<div onClick/);
  });
});

describe('check-clickables: main read from git', () => {
  const RAW = 'export const A = () => <button className="px-2">Go</button>;\n';
  const root = mkdtempSync(join(tmpdir(), 'clickables-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
      encoding: 'utf8',
      // A git hook's own repository must not be the one these commands write to.
      env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
    }).trim();
  const write = (file: string, text: string) => writeFileSync(join(root, 'src', file), text);
  const raised = (base: string, lists: Baseline = { exempt: [], strict: [] }) => {
    const now = countFindings(scanRepo(root, lists));
    return compare(lists, countsAtBase(root, base, now, lists), now).map(
      item => `${item.file} ${item.now}/${item.was}`
    );
  };

  it('compares changed, renamed, new and not yet added files with main', () => {
    git('init', '-q', '-b', 'main');
    mkdirSync(join(root, 'src'));
    for (const file of ['same.tsx', 'more.tsx', 'old name.tsx', 'fixed.tsx']) {
      write(file, `// ${file}\n${RAW}`);
    }
    git('add', '.');
    git('commit', '-qm', 'main');
    const main = git('rev-parse', 'HEAD');
    assert.deepEqual(raised(main), []);

    git('checkout', '-qb', 'work');
    git('mv', 'src/old name.tsx', 'src/new name.tsx');
    write('more.tsx', `// more.tsx\n${RAW}${RAW.replace('A', 'B')}`);
    write('fixed.tsx', '// fixed.tsx\n');
    git('commit', '-qam', 'work');
    write('not-added.tsx', RAW);
    assert.deepEqual(raised(main), ['src/more.tsx 2/1', 'src/not-added.tsx 1/0']);

    // Once the fix is on main, the offender can't come back.
    const fixed = git('rev-parse', 'HEAD');
    write('fixed.tsx', `// fixed.tsx\n${RAW}`);
    assert.ok(raised(fixed).includes('src/fixed.tsx 1/0'));
  });

  it('counts a file moved here from where the check does not look as new', () => {
    git('checkout', '-qf', 'main');
    git('clean', '-qfd');
    mkdirSync(join(root, 'src', 'components', 'ui'), { recursive: true });
    const from = ['components/ui/Look.tsx', 'Nav.tsx', 'tried.test.tsx'];
    for (const file of from) write(file, `// ${file}\n${RAW}`);
    git('add', '.');
    git('commit', '-qm', 'uncounted');
    const lists: Baseline = { exempt: ['src/Nav.tsx'], strict: [] };
    assert.deepEqual(raised('HEAD', lists), []);
    from.forEach((file, at) => git('mv', `src/${file}`, `src/moved${at}.tsx`));
    assert.deepEqual(raised('HEAD', lists), [
      'src/moved0.tsx 1/0',
      'src/moved1.tsx 1/0',
      'src/moved2.tsx 1/0',
    ]);
    git('reset', '-q', '--hard');
  });

  it('fails without a version to compare with, instead of passing', () => {
    assert.throws(() => baseCommit(root, ''), /git fetch origin main/);
    assert.throws(() => baseCommit(root, 'HEAD^9'), /not a commit here/);
    git('update-ref', 'refs/remotes/origin/main', 'main');
    assert.equal(baseCommit(root, ''), git('rev-parse', 'main'));
  });
});
