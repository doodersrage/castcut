/**
 * Which engine a Story clip renders on, from the Video tool's choices and the still's own words
 * (day/clip-engine.ts is a moment's). Pure. Asked once, before the clip's prompt is written: the
 * writer is told the same engine the clip is queued on (#588 — it was told the Video tool's model,
 * WAN by default, whatever the clip rendered on).
 */
import { isAdultContentPrompt } from '../adult/adult-age-safeguard';
import { resolvePreferredVideoModel } from '../queue/tool-model';
import { stillPromptPeople } from '../still/clip-prompt';
import { clipEngineForShot, dayClipVideoModel, storyClipChoice } from '../video/ltx25-renderer';

/** The Video tool's settings a Story clip reads. */
export type StoryClipVideoSettings = {
  storyClips?: string;
  model?: string;
  ltxClothedSolo?: boolean;
  ltxAdultDuo?: boolean;
};

export function storyClipEngineFor(input: {
  clipMode: 'i2v' | 't2v' | 'extend';
  /** A two-person adult scene. */
  adultDuo: boolean;
  /** The scene has a line the clip speaks. */
  speaking: boolean;
  /** The scene's own prompt and its still's, as the Gallery has it. */
  stillPrompts: readonly (string | undefined)[];
  sharedModel?: string;
  video: StoryClipVideoSettings;
}): string {
  const { video, adultDuo, speaking } = input;
  const videoModel = resolvePreferredVideoModel({
    toolModel: video.model,
    sharedModel: input.sharedModel,
  });
  // LTX-2.5 converts image-to-video clips only, and H3 starts from a frame here:
  // text-to-video and extend stay on the Video model (WAN when that is LTX-2.5).
  if (input.clipMode !== 'i2v') return clipEngineForShot(videoModel, { adultDuo: true });
  // The same choices as Day — LTX-2.5 (default), WAN or MiniMax-H3 (Video `storyClips`).
  return clipEngineForShot(dayClipVideoModel(storyClipChoice(video.storyClips), videoModel), {
    adultDuo,
    speaking,
    clothedSolo: input.stillPrompts.every(
      text => stillPromptPeople(text) === 1 && !isAdultContentPrompt(text)
    ),
    keepLtxForClothedSolo: video.ltxClothedSolo !== false,
    keepLtxForAdultDuo: video.ltxAdultDuo === true,
  });
}
