/**
 * Appearance as a sentence: what each kind of Cast opens with. Clicks, the keyboard and focus are
 * in e2e/cast-appearance.spec.ts.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CharacterTraits } from '@/lib/character/appearance';
import type { CharacterRecord } from '@/lib/character/os';
import type { TraitKey } from '@/lib/cast/appearance-sentence';
import AppearanceTraitPicker from './AppearanceTraitPicker';
import CharacterAppearanceSection from './CharacterAppearanceSection';

const PICTURE = { ipAdapter: { imageFilename: 'made-up.png', imageUrl: '/icon.svg' } };
const cast = (extra: Partial<CharacterRecord>): CharacterRecord => ({
  id: 'made-up-wren',
  name: 'Wren',
  version: 1,
  updatedAt: 1,
  ...extra,
});
const section = (extra: Partial<CharacterRecord>) =>
  renderToStaticMarkup(<CharacterAppearanceSection character={cast(extra)} />);
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'");
/** The opening tag (and what follows) of the element with this test id. */
const at = (html: string, testId: string) => {
  const index = html.indexOf(`data-testid="${testId}"`);
  assert.ok(index >= 0, `${testId} is on the page`);
  return html.slice(html.lastIndexOf('<', index));
};
const inside = (html: string, testId: string, close: string) => {
  const from = at(html, testId);
  return text(from.slice(0, from.indexOf(close)));
};

const TRAITS: CharacterTraits = { sex: 'woman', ageBand: '30s', eyeColor: 'green', hairColor: 'auburn' };
const WORDS = 'a woman in her thirties with green eyes and auburn hair';

describe('Appearance as a sentence', () => {
  it('opens with the set traits as words to click and the rest as chips, no dropdowns', () => {
    const html = section({ ...PICTURE, traits: TRAITS, descriptor: WORDS });
    assert.equal(
      inside(html, 'cast-appearance-sentence', '</p>'),
      'A woman in her 30s with green eyes and auburn hair.'
    );
    assert.doesNotMatch(html, /<select/);
    assert.match(at(html, 'cast-trait-eyeColor'), /^<button[^>]*aria-expanded="false"/);
    assert.match(at(html, 'cast-trait-eyeColor'), /^<button[^>]*aria-label="Eye colour: green eyes"/);
    assert.equal(inside(html, 'cast-trait-height', '</button>'), '+ Height');
    assert.doesNotMatch(at(html, 'cast-trait-height').slice(0, 400), /^<button[^>]*aria-pressed/);
    // Closing a picker finds the word or the chip by this.
    assert.match(at(html, 'cast-trait-eyeColor'), /^<button[^>]*data-trait-opener="eyeColor"/);
    assert.match(at(html, 'cast-trait-height'), /^<button[^>]*data-trait-opener="height"/);
    assert.doesNotMatch(html, /cast-appearance-picker/);
    // Opening it changes nothing.
    assert.doesNotMatch(html, /cast-appearance-after-save/);
    assert.match(at(html, 'cast-appearance-save'), /^<button[^>]*aria-disabled="true"/);
  });

  it('shows what the first plate set as plain words, and no chip for it', () => {
    const html = section({
      ...PICTURE,
      traits: TRAITS,
      plateTraits: TRAITS,
      descriptor: WORDS,
    });
    assert.match(at(html, 'cast-trait-eyeColor'), /^<span[^>]*>green eyes</);
    assert.match(at(html, 'cast-trait-hairColor'), /^<button/);
    assert.doesNotMatch(html, /cast-trait-height"/);
    assert.match(html, /cast-trait-makeup"/);
    assert.match(html, /cast-appearance-identity-locked/);
    assert.match(html, /Start over from scratch/);
  });

  it('shows the plate beside them, and no gap where there is none', () => {
    assert.match(at(section(PICTURE), 'cast-appearance-plate'), /alt="Wren&#x27;s plate"/);
    assert.doesNotMatch(section({}), /cast-appearance-plate/);
    // The shared face-lock file can hold another Cast's face.
    const shared = { imageFilename: 'f.png', imageUrl: '/api/gallery/media/identity' };
    const held = section({ ipAdapter: shared });
    assert.doesNotMatch(held, /gallery\/media\/identity/);
    assert.match(at(held, 'cast-appearance-plate'), /The picture can&#x27;t be shown here\./);
    // Only a filename: there is a picture, but nothing to show.
    assert.match(section({ ipAdapter: { imageFilename: 'f.png' } }), /can&#x27;t be shown here/);
  });

  it('keeps a hair colour a shaved head leaves unused in reach', () => {
    const html = section({ ...PICTURE, traits: { hairLength: 'bald', hairColor: 'red' } });
    assert.equal(
      inside(html, 'cast-appearance-sentence', '</p>'),
      'A person with a shaved head.'
    );
    assert.match(at(html, 'cast-trait-hairColor'), /^<button/);
    assert.equal(inside(html, 'cast-trait-hairColor', '</button>'), 'Hair colour: Red (not used)');
  });

  it('shows a set trait that cannot apply as a chip with the reason, also once locked', () => {
    const traits: CharacterTraits = { sex: 'man', bust: 'full' };
    for (const plateTraits of [undefined, traits]) {
      const html = section({ ...PICTURE, traits, plateTraits });
      assert.equal(inside(html, 'cast-trait-bust', '</button>'), 'Bust: Full (not used)');
      assert.match(at(html, 'cast-trait-bust'), /^<button[^>]*aria-disabled="true"/);
      assert.doesNotMatch(at(html, 'cast-trait-bust'), /^<button[^>]*aria-expanded/);
      assert.match(html, /role="tooltip"[^>]*>Not for a man\. Saving removes it\.</);
    }
  });

  it('claims nothing for Outfit: a try-on leaves the description out', () => {
    for (const extra of [{}, PICTURE, { ...PICTURE, traits: TRAITS, descriptor: WORDS }]) {
      const outfit = text(section(extra)).match(/[^.]*Outfit[^.]*\./g);
      assert.deepEqual(outfit, [' An Outfit try-on goes by the plate.']);
    }
  });

  it('says the stored words, not words worked out again from the traits', () => {
    const html = section({ ...PICTURE, traits: TRAITS, descriptor: 'an older wording' });
    assert.equal(
      inside(html, 'cast-appearance-description', '</p>'),
      'What Short stills and new plates are told: an older wording'
    );
    assert.match(section(PICTURE), /No description — the picture alone shows this person/);
    assert.match(section({}), /No description yet/);
  });

  it('tells what a save would change apart from what is in use, and never shows a roll', () => {
    // An old rolled description, no traits: saving clears it.
    const rolled = 'a woman in her forties with straight black hair, and a body that is short';
    const madeUp = section({ ...PICTURE, descriptor: rolled });
    assert.match(madeUp, /cast-appearance-made-up/);
    assert.equal(
      inside(madeUp, 'cast-appearance-after-save', '</p>'),
      'After you save (not in use yet): no description — the picture alone shows this person.'
    );
    // No picture: a save rolls what isn't set.
    const lone = section({ descriptor: 'a red coat' });
    assert.match(
      inside(lone, 'cast-appearance-after-save', '</p>'),
      /whatever is not set is picked once at random when you save\.$/
    );
    assert.doesNotMatch(at(lone, 'cast-appearance-save'), /^<button[^>]*aria-disabled="true"/);
  });
});

describe('the open picker', () => {
  const picker = (trait: TraitKey, draft: CharacterTraits, hasPicture = true) =>
    renderToStaticMarkup(
      <AppearanceTraitPicker
        id="picker"
        trait={trait}
        draft={draft}
        hasPicture={hasPicture}
        onPick={() => undefined}
        onCustomHairColour={() => undefined}
        onClose={() => undefined}
      />
    );

  it('is named by its trait and marks what is picked', () => {
    const html = picker('ageBand', { ageBand: '40s' });
    const heading = html.match(/role="group" aria-labelledby="([^"]+)"/)?.[1];
    assert.ok(heading && html.includes(`<p id="${heading}" class="type-heading">Age</p>`));
    assert.match(html, /role="radiogroup" aria-label="Age choices"/);
    assert.match(at(html, 'cast-trait-ageBand-40s'), /^<button[^>]*aria-checked="true"/);
  });

  it('always offers Not set; only a Cast with a picture is told the picture decides', () => {
    const html = picker('ethnicity', {});
    assert.match(at(html, 'cast-trait-ethnicity-unset'), /^<button[^>]*aria-pressed="true"/);
    assert.equal(inside(html, 'cast-trait-ethnicity-unset', '</button>'), 'Not set — the picture decides');
    assert.equal(inside(picker('ethnicity', {}, false), 'cast-trait-ethnicity-unset', '</button>'), 'Not set');
    assert.doesNotMatch(html, /Random/);
  });

  it('a scale is a row of steps in order, with Not set off the scale', () => {
    const html = picker('height', {});
    assert.match(at(html, 'cast-trait-height-unset'), /^<button[^>]*aria-pressed="true"/);
    assert.match(html, /role="radiogroup"[^>]*data-steps="true"/);
    assert.deepEqual(
      [...html.matchAll(/role="radio"[^>]*data-testid="cast-trait-height-([^"]+)"/g)].map(m => m[1]),
      ['little-person', 'short', 'average', 'tall', 'very-tall']
    );
    assert.doesNotMatch(picker('ethnicity', {}), /data-steps/);
  });

  it('says when a shaved head leaves the colour unused', () => {
    const shaved: CharacterTraits = { hairLength: 'bald', hairColor: 'red' };
    assert.match(picker('hairColor', shaved), /Not used with a shaved head/);
    assert.doesNotMatch(picker('hairColor', { hairColor: 'red' }), /Not used/);
  });

  it('names every swatch, and keeps Bald and Custom… out of the arrow-key row', () => {
    const html = picker('hairColor', { hairColor: 'custom', hairColorCustom: 'rose gold' });
    assert.match(at(html, 'cast-trait-hairColor-teal'), /^<button[^>]*role="radio"/);
    assert.equal(inside(html, 'cast-trait-hairColor-teal', '</button>'), 'Teal (dyed)');
    assert.match(at(html, 'cast-trait-hairColor-bald'), /^<button[^>]*aria-pressed="false"/);
    assert.match(at(html, 'cast-trait-hairColor-custom'), /^<button[^>]*aria-pressed="true"/);
    assert.match(at(html, 'cast-trait-hairColorCustom'), /^<input[^>]*value="rose gold"/);
    assert.doesNotMatch(picker('hairColor', { hairColor: 'red' }), /cast-trait-hairColorCustom/);
  });
});
