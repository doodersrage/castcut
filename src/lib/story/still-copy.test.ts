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
  'Replace the scene with Ida Quill leans sideways against a dented lamppost on the pier-turned-market, a folded paper boat pinched between her thumb and forefinger as two toddlers stretch their hands toward it—wearing red rain boots like tiny trophies; she laughs openly, eyes bright with salt-breeze delight, her mustard knit cardigan slipping off one shoulder…';
const story = [
  { id: 'a', title: 'Paper Boat Race', blurb: '', stillBrief: previous },
] as unknown as RoleplayStoryBeat[];
const current = { id: 'b', title: 'Gust Off the Pier' };

describe('Story still writer copying the previous still (made-up story)', () => {
  it('a reply that hands back the previous still is a copy', () => {
    const copied =
      'Replace the scene with Ida Quill leans sideways against a dented lamppost on the pier-turned-market, a folded paper boat pinched between her thumb and forefinger as two toddlers stretch their hands toward it—wearing red rain boots like tiny trophies; she laughs openly, eyes bright with salt-breeze delight, her outfit slipping off one shoulder.';
    assert.equal(storyStillCopiesPrevious(copied, story, current), true);
  });

  it("the beat's own action in the same place is not", () => {
    const own =
      'Replace the scene with Ida Quill crouches beside the dented lamppost as a sudden gust lifts her paper boat off the rail—she gasps, arms reaching to catch it as it skims toward the water.';
    assert.equal(storyStillCopiesPrevious(own, story, current), false);
  });

  it('no previous still, the same beat again, or too few words: never a copy', () => {
    assert.equal(storyStillCopiesPrevious(previous, [], current), false);
    assert.equal(storyStillCopiesPrevious(previous, story, { id: 'a' }), false);
    assert.equal(storyStillCopiesPrevious('She waves.', story, current), false);
  });

  it('the retry keeps what continues and drops only the previous text', () => {
    const outfitStill =
      'Replace the scene with she stands by the lamppost in her mustard knit cardigan and corduroy trousers.';
    const withOutfit = [
      { id: 'o', title: 'Earlier', blurb: '', stillBrief: outfitStill },
      ...story,
    ] as unknown as RoleplayStoryBeat[];
    const cue = formatRoleplayContinuityCue(withOutfit, current, { withoutPreviousText: true });
    assert.doesNotMatch(cue, /Previous still/);
    assert.doesNotMatch(cue, /two toddlers stretch their hands/);
    assert.doesNotMatch(cue, /Outfit so far|mustard/);
    assert.match(cue, /Keep the same outfit, hairstyle, location and lighting/);
    assert.match(formatRoleplayContinuityCue(withOutfit, current), /^Previous still \(continuity\)/);
  });

  // The lines a clean or PG-13 queue adds (two-people.ts and place-lead.ts, #542), as those
  // functions write them for a made-up story: the same partner look on every beat of one story.
  const TWO_PEOPLE =
    'TWO PEOPLE in this photo: she (in her outfit from Image 1, unchanged) and the man from the scene — a man in his thirties with short brown hair and a trimmed beard, in his own different clothes — are both fully in frame, together.';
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
