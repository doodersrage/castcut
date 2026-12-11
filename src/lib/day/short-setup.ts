import type { DayPart } from './parts';
import { DAY_QUALITY_PRESET_OPTIONS, type DayQualityPresetChoice } from './quality-preset';
import { DAY_THEME_OPTIONS, dayThemeOf } from './themes';
import { DAY_WEATHER_OPTIONS } from './weather';
import {
  DAY_MOOD_OPTIONS,
  dayPickerMood,
  isDayAdultMood,
  normalizeDayMood,
  type DayIntimateMix,
  type DayMoodSetting,
  type DaySlot,
  type DaySlotStill,
} from './planner';

/**
 * Short's setup line (owner brief 2026-12-11, "the moments come first"): once a short has
 * moments, the idea box, the plan bar, the "Held across the short" chips and the Look & clothing
 * row fold into one line above the cards. These say when there are moments and what that line
 * reads. Nothing here is stored.
 */

/**
 * The short has moments: a card with a place, a beat or a line written, a still on any card, or
 * a script behind it. A new short's untouched cards (labels only) are not moments yet, so its
 * setup stays open.
 */
export function shortHasMoments(input: {
  slots: readonly Pick<DaySlot, 'location' | 'sceneHints' | 'line'>[];
  stills?: readonly Pick<DaySlotStill, 'imageUrl' | 'promptId' | 'status'>[];
  scriptMoments?: number;
}): boolean {
  if ((input.scriptMoments ?? 0) > 0) return true;
  const written = (text: unknown) => typeof text === 'string' && text.trim().length > 0;
  if (
    input.slots.some(
      slot => written(slot.location) || written(slot.sceneHints) || written(slot.line)
    )
  ) {
    return true;
  }
  return (input.stills ?? []).some(
    still => written(still.imageUrl) || written(still.promptId) || Boolean(still.status)
  );
}

const PEOPLE_LABELS: Record<DayIntimateMix, string> = {
  solo: 'Solo',
  mixed: 'Mixed people',
  duo: 'Duo',
};

/**
 * "Idea · 4 moments · Mixed time · General · Everyday · Solo · Balanced · Face plate + face finish
 * · Default kit": what the folded setup holds, in the order it shows when opened.
 */
export function shortSetupSummary(input: {
  /** The idea box is in it (Short on a desk; the phone keeps it under the cards). */
  withIdea?: boolean;
  moments: number;
  time?: DayPart | null;
  dayMood: DayMoodSetting;
  people: DayIntimateMix;
  fromScript?: boolean;
  weather?: string;
  quality: DayQualityPresetChoice;
  hasPlate: boolean;
  faceFinish: boolean;
  clothing?: string;
}): string[] {
  const parts: string[] = [];
  if (input.withIdea) parts.push('Idea');
  parts.push(`${input.moments} moment${input.moments === 1 ? '' : 's'}`);
  if (input.time !== undefined) {
    parts.push(input.time ? input.time[0]!.toUpperCase() + input.time.slice(1) : 'Mixed time');
  }
  // As DayPlanBar reads it: Intimate · Playful is Intimate, and both are Adult.
  const mood = dayPickerMood(normalizeDayMood(input.dayMood)).mood;
  const adult = isDayAdultMood(mood);
  const rating = adult ? 'Adult' : mood === 'suggestive' ? 'Suggestive' : 'General';
  parts.push(rating);
  if (rating === 'General') {
    const wardrobe =
      dayThemeOf(input.dayMood)?.label ??
      [...DAY_MOOD_OPTIONS, ...DAY_THEME_OPTIONS].find(option => option.id === mood)?.label;
    if (wardrobe) parts.push(wardrobe);
  }
  parts.push(
    input.fromScript && !adult ? 'People from the script' : (PEOPLE_LABELS[input.people] ?? 'Solo')
  );
  const weather = input.weather?.trim()
    ? DAY_WEATHER_OPTIONS.find(option => option.id === input.weather?.trim())?.label
    : '';
  if (weather) parts.push(weather);
  parts.push(
    input.quality === 'custom'
      ? 'Custom quality'
      : (DAY_QUALITY_PRESET_OPTIONS.find(option => option.id === input.quality)?.label ??
          'Custom quality')
  );
  parts.push(
    input.hasPlate
      ? input.faceFinish
        ? 'Face plate + face finish'
        : 'Face plate'
      : 'No face plate'
  );
  const clothing = input.clothing?.trim();
  if (clothing) parts.push(clothing);
  return parts;
}
