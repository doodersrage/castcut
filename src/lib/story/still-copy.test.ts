import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  formatRoleplayContinuityCue,
  storyStillCopiesPrevious,
  type RoleplayStoryBeat,
} from './roleplay';

const previous =
  'Replace the scene with breezy Bandit leans sideways against a rusted mailbox in the alley-turned-workshop, duct-tape square clutched between her thumb and forefinger as three kids press their palms toward it—wearing yellow vests like badges of mischief; she grins ear to ear, eyes crinkled with caffeine-fueled mischief, her moss-green cropped hoodie riding up…';
const story = [
  { id: 'a', title: 'Kids Ask for the Map', blurb: '', stillBrief: previous },
] as unknown as RoleplayStoryBeat[];
const current = { id: 'b', title: 'Duct Tape Slips' };

describe('Story still writer copying the previous still (live 2026-12-17)', () => {
  it('a reply that hands back the previous still is a copy', () => {
    const copied =
      'Replace the scene with breezy Bandit leans sideways against a rusted mailbox in the alley-turned-workshop, duct-tape square clutched between her thumb and forefinger as three kids press their palms toward it—wearing yellow vests like badges of mischief; she grins ear to ear, eyes crinkled with caffeine-fueled mischief, her outfit riding up.';
    assert.equal(storyStillCopiesPrevious(copied, story, current), true);
  });

  it("the beat's own action in the same place is not", () => {
    const own =
      'Replace the scene with breezy Bandit kneels beside the toppled mailbox as a sudden breeze rips her duct-tape map from the box—she gasps, arms flailing to catch it as it flutters into a thorny bush.';
    assert.equal(storyStillCopiesPrevious(own, story, current), false);
  });

  it('no previous still, the same beat again, or too few words: never a copy', () => {
    assert.equal(storyStillCopiesPrevious(previous, [], current), false);
    assert.equal(storyStillCopiesPrevious(previous, story, { id: 'a' }), false);
    assert.equal(storyStillCopiesPrevious('She waves.', story, current), false);
  });

  it('the retry keeps what continues and drops only the previous text', () => {
    const outfitStill =
      'Replace the scene with she stands by the mailbox in her moss-green cropped hoodie and denim skirt.';
    const withOutfit = [
      { id: 'o', title: 'Earlier', blurb: '', stillBrief: outfitStill },
      ...story,
    ] as unknown as RoleplayStoryBeat[];
    const cue = formatRoleplayContinuityCue(withOutfit, current, { withoutPreviousText: true });
    assert.doesNotMatch(cue, /Previous still/);
    assert.doesNotMatch(cue, /three kids press their palms/);
    assert.doesNotMatch(cue, /Outfit so far|moss-green/);
    assert.match(cue, /Keep the same outfit, hairstyle, location and lighting/);
    assert.match(formatRoleplayContinuityCue(withOutfit, current), /^Previous still \(continuity\)/);
  });
});
