import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compare,
  countFindings,
  report,
  scanSource,
  UPDATE_COMMAND,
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

describe('check-clickables: the baseline ratchet', () => {
  const baseline: Baseline = {
    exempt: [],
    strict: ['src/short/'],
    files: { 'src/a.tsx': { raw: 2 }, 'src/short/b.tsx': { raw: 1 } },
  };
  const findingsIn = (file: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ file, line: i + 1, rule: 'raw' as const, text: '<button className>' }));

  it('fails a count above the baseline, and a new file with an offender', () => {
    const now = countFindings([...findingsIn('src/a.tsx', 3), ...findingsIn('src/new.tsx', 1)]);
    const { up } = compare({ ...baseline, strict: [] }, now);
    assert.deepEqual(
      up.map(item => `${item.file} ${item.now}/${item.was}`),
      ['src/a.tsx 3/2', 'src/new.tsx 1/0']
    );
  });

  it('fails a count below the baseline too, and prints the exact update command', () => {
    const now = countFindings(findingsIn('src/a.tsx', 1));
    const comparison = compare({ ...baseline, strict: [], files: { 'src/a.tsx': { raw: 2 } } }, now);
    assert.equal(comparison.up.length, 0);
    assert.equal(comparison.down.length, 1);
    const text = report(comparison, []).join('\n');
    assert.match(text, new RegExp(UPDATE_COMMAND.replace(/[-]/g, '\\-')));
    assert.equal(UPDATE_COMMAND, 'npm run check:clickables -- --update');
  });

  it('holds a strict folder at 0 whatever its baseline says', () => {
    const now = countFindings([...findingsIn('src/a.tsx', 2), ...findingsIn('src/short/b.tsx', 1)]);
    const { up } = compare(baseline, now);
    assert.deepEqual(up.map(item => [item.file, item.strict]), [['src/short/b.tsx', true]]);
  });

  it('passes when nothing changed', () => {
    const now = countFindings(findingsIn('src/a.tsx', 2));
    assert.deepEqual(compare({ ...baseline, strict: [], files: { 'src/a.tsx': { raw: 2 } } }, now), { up: [], down: [] });
  });
});
