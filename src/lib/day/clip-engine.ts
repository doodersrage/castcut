/**
 * Which engine a moment's clip renders on (LTX-2.5, WAN or MiniMax-H3), from the Video tool's
 * choices and the still's own prompt. Pure: the page reads the Video settings and the Gallery
 * (useDayEndPose.ts resolveDayClipEngine), a server run its bundle's copy (run-bundle.ts).
 */
import { isAdultContentPrompt } from '../adult/adult-age-safeguard';
import { RAPID_DUO_RECIPE_MARK } from '../prompt/recipe-mark';
import { resolvePreferredVideoModel } from '../queue/tool-model';
import { stillPromptPeople } from '../still/clip-prompt';
import { clipEngineForShot, dayClipVideoModel } from '../video/ltx25-renderer';
import { isDayAdultMood } from './planner';

/** The Video tool's settings a moment's clip reads (a run's bundle keeps them). */
export type DayClipVideoSettings = {
  dayClips?: 'ltx' | 'wan' | 'h3';
  model?: string;
  ltxClothedSolo?: boolean;
  ltxAdultDuo?: boolean;
  ltxRefine?: boolean;
  talkAmbience?: boolean;
};

/** A bundle's copy from untrusted JSON (unknown fields dropped). */
export function normalizeDayClipVideoSettings(raw: unknown): DayClipVideoSettings {
  if (!raw || typeof raw !== 'object') return {};
  const value = raw as Record<string, unknown>;
  const flag = (key: keyof DayClipVideoSettings) =>
    typeof value[key] === 'boolean' ? { [key]: value[key] as boolean } : {};
  return {
    ...(value.dayClips === 'ltx' || value.dayClips === 'wan' || value.dayClips === 'h3'
      ? { dayClips: value.dayClips }
      : {}),
    ...(typeof value.model === 'string' && value.model.trim() ? { model: value.model.trim() } : {}),
    ...flag('ltxClothedSolo'),
    ...flag('ltxAdultDuo'),
    ...flag('ltxRefine'),
    ...flag('talkAmbience'),
  };
}

export function dayClipEngineFor(input: {
  stillPrompt?: string;
  dayMood?: string | null;
  sharedModel?: string;
  /** The moment has a spoken line — a talking clip. */
  speaking?: boolean;
  video: DayClipVideoSettings;
}): string {
  const { video } = input;
  // Day clips: LTX-2.5 unless the player chose WAN or MiniMax-H3 (Video `dayClips`).
  const picked = dayClipVideoModel(
    video.dayClips,
    resolvePreferredVideoModel({ toolModel: video.model, sharedModel: input.sharedModel })
  );
  const stillPrompt = input.stillPrompt ?? '';
  return clipEngineForShot(picked, {
    adultDuo: isDayAdultMood(input.dayMood) && stillPrompt.includes(RAPID_DUO_RECIPE_MARK),
    clothedSolo:
      !isDayAdultMood(input.dayMood) &&
      stillPromptPeople(stillPrompt) === 1 &&
      !isAdultContentPrompt(stillPrompt),
    keepLtxForClothedSolo: video.ltxClothedSolo !== false,
    keepLtxForAdultDuo: video.ltxAdultDuo === true,
    speaking: input.speaking === true,
  });
}
