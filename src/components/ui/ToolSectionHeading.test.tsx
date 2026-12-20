import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { CollapsibleSection } from './CollapsibleSection';
import { ToolSection } from './ToolPageShell';

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

describe('ToolSection inside a CollapsibleSection: each heading once', () => {
  it('leaves out its own title when the collapsible has the same title, keeping the description', () => {
    const out = renderToStaticMarkup(
      <CollapsibleSection title="Marks" summary="None yet">
        <ToolSection title="Marks" description="Scars, tattoos and birthmarks.">
          body
        </ToolSection>
      </CollapsibleSection>
    );
    assert.equal(count(out, />Marks</g), 1);
    assert.doesNotMatch(out, /<h2/);
    assert.match(out, /Scars, tattoos and birthmarks\./);
  });

  it('leaves out the whole heading block when there is no description', () => {
    const out = renderToStaticMarkup(
      <CollapsibleSection title="Part">
        <ToolSection title="Part">body</ToolSection>
      </CollapsibleSection>
    );
    assert.equal(count(out, />Part</g), 1);
    assert.doesNotMatch(out, /ui-section-heading/);
  });

  it('keeps a different title, and keeps the title outside a collapsible', () => {
    const inside = renderToStaticMarkup(
      <CollapsibleSection title="Voice">
        <ToolSection title="Accent">body</ToolSection>
      </CollapsibleSection>
    );
    assert.match(inside, /<h2 class="type-title">Accent<\/h2>/);
    const alone = renderToStaticMarkup(<ToolSection title="Marks">body</ToolSection>);
    assert.match(alone, /<h2 class="type-title">Marks<\/h2>/);
  });
});
