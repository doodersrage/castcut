import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  formatRoleplayContinuityCue,
  roleplayStillBrief,
  storyStillCopiesPrevious,
  storyStillCopyRetries,
  type RoleplayStoryBeat,
} from './roleplay';

const previous =
  'Replace the scene with Marlow Finch leans sideways against a rusted mailbox in the alley-turned-workshop, duct-tape square clutched between her thumb and forefinger as three kids press their palms toward it—wearing yellow vests like badges of mischief; she grins ear to ear, eyes crinkled with caffeine-fueled mischief, her moss-green cropped hoodie riding up…';
const story = [
  { id: 'a', title: 'The Kids Ask Twice', blurb: '', stillBrief: previous },
] as unknown as RoleplayStoryBeat[];
const current = { id: 'b', title: 'Kite String Snaps' };

describe('Story still writer copying the previous still (live 2026-12-17)', () => {
  it('a reply that hands back the previous still is a copy', () => {
    const copied =
      'Replace the scene with Marlow Finch leans sideways against a rusted mailbox in the alley-turned-workshop, duct-tape square clutched between her thumb and forefinger as three kids press their palms toward it—wearing yellow vests like badges of mischief; she grins ear to ear, eyes crinkled with caffeine-fueled mischief, her outfit riding up.';
    assert.equal(storyStillCopiesPrevious(copied, story, current), true);
  });

  it("the beat's own action in the same place is not", () => {
    const own =
      'Replace the scene with Marlow Finch kneels beside the toppled mailbox as a sudden breeze rips her duct-tape map from the box—she gasps, arms flailing to catch it as it flutters into a thorny bush.';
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

  // The lines a clean or PG-13 queue adds (two-people.ts and place-lead.ts, #542), as those
  // functions write them for a made-up story: the same partner look on every beat of one story.
  const TWO_PEOPLE =
    'TWO PEOPLE in this photo: she (in her outfit from Image 1, unchanged) and the man from the scene — a Middle Eastern man in his early twenties with asymmetric brows and a soft rounded jaw, close-cropped black hair, in his own different clothes — are both fully in frame, together.';
  const PLACE = 'outside, by a harbour wall with fishing nets';
  const queued = (scene: string) =>
    [
      TWO_PEOPLE,
      'POSE FIRST: she is standing, her right arm extended.',
      'OUTFIT (mandatory): she wears exactly the outfit and the shoes she has on in Image 1 — unchanged, fully dressed.',
      `Replace the scene with the place: ${PLACE} — ${scene}`,
    ].join('\n');
  const duoA = 'Juno hands him a sealed parcel, both standing by a stack of crates, her free hand on her hip.';
  const duoB = 'Juno turns away from him, tugging her scarf tighter as gulls wheel overhead.';

  it("the brief carries neither the two-people line nor the place lead (#542's lines in place)", () => {
    for (const prompt of [
      `${TWO_PEOPLE}\nReplace the scene with the place: ${PLACE} — ${duoA}`,
      `The place: ${PLACE}.\n${duoA}`,
    ]) {
      const brief = roleplayStillBrief(prompt);
      assert.doesNotMatch(brief, /TWO PEOPLE|the place:|harbour wall/i, prompt);
    }
    assert.equal(
      roleplayStillBrief(`${TWO_PEOPLE}\nReplace the scene with the place: ${PLACE} — ${duoA}`),
      `Replace the scene with ${duoA}`
    );
    assert.equal(roleplayStillBrief(`The place: ${PLACE}.\n${duoA}`), duoA);
    // The whole queued prompt stops at its first label: nothing of it is kept.
    assert.equal(roleplayStillBrief(queued(duoA)), '');
  });

  it('two different duo beats of one story are not copies, whatever lines they carry', () => {
    const beats = (brief: string) =>
      [{ id: 'a', title: 'The Parcel', blurb: '', stillBrief: brief }] as unknown as RoleplayStoryBeat[];
    const next = { id: 'b', title: 'Gulls Overhead' };
    for (const [before, after] of [
      [`${TWO_PEOPLE}\nReplace the scene with the place: ${PLACE} — ${duoA}`, `${TWO_PEOPLE}\nReplace the scene with the place: ${PLACE} — ${duoB}`],
      [`Replace the scene with ${duoA}`, `${TWO_PEOPLE}\nReplace the scene with the place: ${PLACE} — ${duoB}`],
    ]) {
      assert.equal(storyStillCopiesPrevious(after, beats(roleplayStillBrief(before)), next), false);
      // Even a brief saved before this fix, with the lines in it.
      assert.equal(storyStillCopiesPrevious(after, beats(before), next), false);
    }
    // A real copy still is one, with or without the lines.
    const copy = `${TWO_PEOPLE}\nReplace the scene with the place: ${PLACE} — ${duoA}`;
    assert.equal(
      storyStillCopiesPrevious(copy, beats(roleplayStillBrief(`Replace the scene with ${duoA} The light is low and grey.`)), next),
      true
    );
  });

  it('only clean and PG-13 write a copied still again', () => {
    const ratings = ['clean', 'pg13', 'suggestive', 'sultry', 'explicit', 'raunchy'] as const;
    assert.deepEqual(
      ratings.filter(rating => storyStillCopyRetries(rating)),
      ['clean', 'pg13']
    );
    assert.equal(storyStillCopyRetries(undefined), false);
  });
});
