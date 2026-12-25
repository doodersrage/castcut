/**
 * Which engine a Story clip renders on, from the Video tool's choices and the still's own words
 * (day/clip-engine.ts is a moment's), and which model the prompt's writer is told (#588). Pure.
 * Both are asked once, before the clip's prompt is written.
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

const isWan = (model: string) => model.startsWith('wan-');

/**
 * The model the clip's writer is told. It was the Video tool's, whatever the clip rendered on: an
 * H3 or LTX-2.5 clip was written for WAN (#588). Now it is the clip's own engine, except on WAN,
 * where the writer keeps the guide it had: the Rapid AIO one asks for "one subject, one continuous
 * motion" in 55 words, against FROM_STILL_WRITER_RULES (most words on movement) and two-person
 * scenes — a change to how clips move, to be judged on renders first.
 */
export function storyClipWriterModel(input: {
  /** What the clip is queued on (storyClipEngineFor). */
  clipModel: string;
  sharedModel?: string;
  video: StoryClipVideoSettings;
}): string {
  if (!isWan(input.clipModel)) return input.clipModel;
  const videoModel = resolvePreferredVideoModel({
    toolModel: input.video.model,
    sharedModel: input.sharedModel,
  });
  return isWan(videoModel) ? videoModel : 'wan-video';
}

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
