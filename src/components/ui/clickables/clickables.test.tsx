import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CardAction, StepButton, ToggleChip, MainButton } from './buttons';
import { Choice } from './Choice';
import { JumpRow } from './JumpRow';
import { Tabs } from './Tabs';
import { isInert, nextTabIndex, swallowInertClick, swallowInertKey } from './inert';

const noop = () => undefined;
const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

function fakeEvent(key = '') {
  const calls = { prevented: 0, stopped: 0 };
  return {
    key,
    calls,
    preventDefault: () => (calls.prevented += 1),
    stopPropagation: () => (calls.stopped += 1),
  };
}

describe('clickables: line 9, an inert control does nothing', () => {
  it('swallows a click, Enter and Space only when a reason is set', () => {
    const click = fakeEvent();
    assert.equal(swallowInertClick(click, true), true);
    assert.deepEqual(click.calls, { prevented: 1, stopped: 1 });
    assert.equal(swallowInertClick(fakeEvent(), false), false);
    assert.equal(swallowInertKey(fakeEvent('Enter'), true), true);
    assert.equal(swallowInertKey(fakeEvent(' '), true), true);
    assert.equal(swallowInertKey(fakeEvent('Tab'), true), false, 'Tab still moves on');
    assert.equal(swallowInertKey(fakeEvent('Enter'), false), false);
  });

  it('treats an empty or blank reason as no reason', () => {
    assert.equal(isInert('  '), false);
    assert.equal(isInert(null), false);
    assert.equal(isInert('ComfyUI is offline.'), true);
  });

  it('renders aria-disabled (still focusable), the reason as a tooltip linked by aria-describedby, and no disabled attribute', () => {
    const out = html(
      <StepButton onClick={noop} disabledReason="ComfyUI is offline. Quick stills waits until it's back.">
        Quick stills
      </StepButton>
    );
    assert.match(out, /aria-disabled="true"/);
    assert.doesNotMatch(out, / disabled=""/);
    const describedBy = out.match(/aria-describedby="([^"]+)"/)?.[1];
    assert.ok(describedBy);
    assert.match(out, new RegExp(`id="${describedBy}" role="tooltip"[^>]*>ComfyUI is offline`));
    assert.match(out, /class="ui-btn-secondary[^"]*ui-clickable ui-focus ui-hit/);
  });

  it('keeps a real disabled only while busy (loading)', () => {
    assert.match(html(<MainButton onClick={noop} loading>Go</MainButton>), / disabled=""/);
  });
});

describe('clickables: one look per line', () => {
  it('MainButton keeps .ui-btn-primary; StepButton is .ui-btn-secondary', () => {
    assert.match(html(<MainButton onClick={noop}>Go</MainButton>), /class="ui-btn-primary /);
    assert.match(html(<StepButton onClick={noop}>Go</StepButton>), /class="ui-btn-secondary /);
  });

  it('CardAction: small ghost on a card, overlay on a picture, icon-only named by its label', () => {
    assert.match(html(<CardAction label="Cover this moment" onClick={noop} />), /ui-btn-ghost ui-btn-sm/);
    assert.match(html(<CardAction label="Keep" on="picture" onClick={noop} />), /ui-btn-overlay/);
    const icon = html(<CardAction label="Move up" icon="↑" onClick={noop} />);
    assert.match(icon, /ui-btn-icon/);
    assert.match(icon, /aria-label="Move up"/);
  });

  it('ToggleChip says whether it is on', () => {
    assert.match(html(<ToggleChip selected onChange={noop}>Rain</ToggleChip>), /aria-pressed="true"/);
  });

  it('JumpRow: a labelled nav of "↓" links to ids on the page', () => {
    const out = html(<JumpRow items={[{ id: 'marks', label: 'Marks' }]} />);
    assert.match(out, /<nav aria-label="Jump to"/);
    assert.match(out, /href="#marks" data-clickable="jump" class="ui-jump-link/);
  });
});

describe('clickables: line 8, tabs', () => {
  const options = [
    { value: 'cards', label: 'Cards' },
    { value: 'list', label: 'Shot list' },
    { value: 'later', label: 'Later', disabledReason: 'Write the short first.' },
  ] as const;

  it('is a tablist with one Tab stop, the picked tab selected', () => {
    const out = html(<Tabs aria-label="Board view" value="list" onChange={noop} options={options} panelId="p" />);
    assert.match(out, /role="tablist" aria-label="Board view"/);
    assert.equal(count(out, /role="tab"/g), 3);
    assert.equal(count(out, /tabindex="0"/g), 1);
    assert.match(out, /aria-selected="true" aria-controls="p"[^>]*tabindex="0"[^>]*>Shot list/);
    assert.match(out, /aria-disabled="true"/);
  });

  it('←/→ wrap, Home/End go to the ends', () => {
    assert.equal(nextTabIndex('ArrowRight', 2, 3), 0);
    assert.equal(nextTabIndex('ArrowLeft', 0, 3), 2);
    assert.equal(nextTabIndex('Home', 1, 3), 0);
    assert.equal(nextTabIndex('End', 0, 3), 2);
    assert.equal(nextTabIndex('a', 0, 3), null);
    assert.equal(nextTabIndex('ArrowRight', 0, 3, i => i === 1), 2, 'skips the unavailable');
  });
});

describe('clickables: Choice, a value picker', () => {
  const options = [
    { value: 'general', label: 'General' },
    { value: 'mature', label: 'Mature' },
  ] as const;

  it('is a radiogroup with one Tab stop on the picked value', () => {
    const out = html(<Choice aria-label="Rating" value="mature" onChange={noop} options={options} />);
    assert.match(out, /role="radiogroup" aria-label="Rating"/);
    assert.equal(count(out, /role="radio"/g), 2);
    assert.equal(count(out, /tabindex="0"/g), 1);
    assert.match(out, /aria-checked="true"[^>]*tabindex="0"[^>]*>Mature/);
    assert.match(out, /class="ui-pick-item ui-clickable ui-focus ui-hit"/);
    assert.doesNotMatch(out, /ui-segmented/);
  });

  it('puts the Tab stop on the first value when none is picked', () => {
    const out = html(<Choice aria-label="Rating" value={'none' as 'general'} onChange={noop} options={options} />);
    assert.match(out, /aria-checked="false"[^>]*tabindex="0"[^>]*>General/);
  });
});
