import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { stripStillPromptForClip } from './prompt-from-still';
import {
  POSE_GUIDE_OPENPOSE_EDIT_PROMPT_LINE,
  POSE_GUIDE_OPENPOSE_SOLO_LOCK,
} from '../pose/guide-prompt';
import { buildVideoPrompt } from '../video/prompt';

/** The Motion text a queued clip carried live (2026-10-03): the still's whole edit prompt. */
const STILL_PROMPT = [
  'OUTFIT (mandatory): she wears exactly the outfit and the shoes she has on in Image 1 — unchanged, fully dressed.',
  'new environment not from the reference photo, replace the reference clothing with the beat outfit, a woman in her forties with straight black hair, Nora changes clothes after a door appears — new silhouette.',
  POSE_GUIDE_OPENPOSE_EDIT_PROMPT_LINE,
  'Final still must be a photorealistic live-action photograph — not a redraw of the Image 3 mannequin or a pose-diagram overlay.',
  POSE_GUIDE_OPENPOSE_SOLO_LOCK,
].join('\n');

describe('clip prompt from a still prompt', () => {
  it('drops the pose map and image-number lines, keeps the scene', () => {
    const stripped = stripStillPromptForClip(STILL_PROMPT);
    assert.doesNotMatch(stripped, /Image\s*\d|OpenPose|skeleton|keypoint|reference/i);
    assert.equal(
      stripped,
      'a woman in her forties with straight black hair, Nora changes clothes after a door appears — new silhouette. Exactly one person in the shot.'
    );
  });

  it('drops the pose-map wording and the scene-edit lead (Story H3, 2026-12-17)', () => {
    const beat = [
      'POSE FIRST: she is standing, her left arm (on the right of the picture) raised overhead.',
      'OUTFIT (mandatory): she wears exactly the outfit and the shoes she has on in Image 1 — unchanged, fully dressed.',
      'Replace the scene with Ida Quill leans over the railing, watering can tipped low as she soaks a row of tomato seedlings.',
      'POSE DETAIL (as Image 2 shows): kneeling upright on both knees.',
      'The requested change is required — do not return an unchanged photo.',
    ].join('\n');
    assert.equal(
      stripStillPromptForClip(beat),
      'Ida Quill leans over the railing, watering can tipped low as she soaks a row of tomato seedlings.'
    );
  });

  it("keeps the beat in Day's pose line and drops only the pose instruction (review 2026-12-18)", () => {
    // The planner's own shape (day/planner.ts): the beat follows the SETTING note on one line.
    const day = [
      'Edit instruction for a Day still — morning:',
      'POSE FIRST: SEATED = hips ON a chair/stool with knees bent — never standing square-on beside the seat Beat (SETTING is backdrop/lighting only — do not invent a different stance from the scene): sitting on a stool at the counter scrolling a phone, ankles crossed',
      'camera: eye-level documentary framing with natural depth',
    ].join('\n');
    const stripped = stripStillPromptForClip(day);
    assert.match(stripped, /sitting on a stool at the counter scrolling a phone, ankles crossed/);
    assert.doesNotMatch(stripped, /POSE FIRST|SEATED = |SETTING is/);
    const sport =
      'POSE FIRST: mandatory athletic body pose and sport action from the beat only (SETTING is venue/lighting only — do not invent café walks, grocery bags, soft pin-ups, or polite fashion-portrait stances from the scene): exploding out of starting blocks with forward drive';
    assert.equal(stripStillPromptForClip(sport), 'exploding out of starting blocks with forward drive');
    // A directive with a full stop of its own: the beat still stays.
    assert.equal(
      stripStillPromptForClip(
        'POSE FIRST: VACATION = relaxed. Weight on one hip Beat (SETTING is venue/lighting only — do not invent office): leaning on the ferry rail'
      ),
      'leaning on the ferry rail'
    );
    // Story's pose lines have no beat in them: still dropped whole.
    assert.equal(stripStillPromptForClip('POSE DETAIL (as Image 2 shows): kneeling upright on both knees.'), '');
  });

  it('keeps plain motion text as is', () => {
    const motion = 'She stretches by the window, then sips her coffee. Camera holds.';
    assert.equal(stripStillPromptForClip(motion), motion);
    assert.equal(stripStillPromptForClip(undefined), '');
  });

  it('the template clip prompt never carries the still’s pose map', () => {
    const prompt = buildVideoPrompt({
      subject: 'Wardrobe change',
      motion: STILL_PROMPT,
      model: 'wan-video',
      durationSec: 4,
    });
    assert.doesNotMatch(prompt, /Image 3|OpenPose|skeleton/i);
    assert.match(prompt, /Motion: a woman in her forties/);
  });

  it("Story's lead lines never reach the clip writer (2026-12-17)", () => {
    assert.equal(
      stripStillPromptForClip(
        'TWO PEOPLE in this photo: she (in her outfit from Image 1, unchanged) and the man from the scene — a man in his thirties, in his own different clothes — are both fully in frame, together.\nOUTFIT (mandatory): she wears the outfit in Image 1, unchanged, fully dressed.\nReplace the scene with the place: outside, by a fence where the frisbee came down — she kneels beside a wooden crate.'
      ),
      'outside, by a fence where the frisbee came down — she kneels beside a wooden crate.'
    );
  });
});
