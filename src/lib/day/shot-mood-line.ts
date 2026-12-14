/**
 * A Shot's mood and people in a few words, as the Shot page's plan bar shows them for it
 * (settings-parity audit A4, 2026-12-14): a run renders each Shot with its own mood, so the run
 * list says each one's — "Everyday · Solo", "Adult · Playful · Duo · Rain". The same words the bar
 * uses (Rating, Wardrobe, People, Weather). An adult Shot where Adult is off is not rendered at all
 * (a run refuses it: dayAdultQueueBlocked, still-prompt.ts), so its row says that instead
 * ({@link SHOT_ADULT_OFF_LINE}). Pure.
 */
import {
  DAY_INTIMATE_PLAYFUL_LABEL,
  DAY_MOOD_OPTIONS,
  isDayAdultMood,
  normalizeDayIntimateMix,
  normalizeDayMood,
  type DayIntimateMix,
} from './planner';
import { dayMoodFlavor } from './mood-flavor';
import { dayThemeOf } from './themes';
import { DAY_WEATHER_OPTIONS, normalizeDayWeather } from './weather';
import type { SavedScene } from './scenes';

export type ShotMoodFields = Pick<
  SavedScene,
  'dayMood' | 'intimatePlayful' | 'intimateMix' | 'allowCompanions' | 'dayWeather'
>;

/** An adult Shot where Adult is off on this install: a run won't render it. */
export const SHOT_ADULT_OFF_LINE = 'Won’t render: Adult is off';

const PEOPLE_LABEL: Record<DayIntimateMix, string> = { solo: 'Solo', mixed: 'Mixed', duo: 'Duo' };

/**
 * The People choice for these fields — the plan bar's own (useDayPlannerToolOrchestrationCore
 * reads it) and the run list's: an adult mood's Solo / Mixed / Duo mix, else Solo without
 * companions, Mixed or Duo with them.
 */
export function shotPeople(fields: ShotMoodFields, intimateEnabled: boolean): DayIntimateMix {
  const mix = normalizeDayIntimateMix(fields.intimateMix);
  if (isDayAdultMood(fields.dayMood) && intimateEnabled) return mix;
  if (fields.allowCompanions !== true) return 'solo';
  return mix === 'solo' ? 'mixed' : mix;
}

/**
 * "Everyday · Solo", "Suggestive · Mixed · Rain", "Adult · Playful · Duo" — or, for an adult Shot
 * with Adult off, {@link SHOT_ADULT_OFF_LINE}.
 */
export function shotMoodLine(fields: ShotMoodFields, intimateEnabled: boolean): string {
  const flavor = normalizeDayMood(dayMoodFlavor(fields));
  if (isDayAdultMood(flavor) && !intimateEnabled) return SHOT_ADULT_OFF_LINE;
  const theme = dayThemeOf(fields.dayMood);
  const mood = isDayAdultMood(flavor)
    ? `Adult${flavor === 'raunchy' ? ` · ${DAY_INTIMATE_PLAYFUL_LABEL}` : ''}`
    : (theme?.label ?? DAY_MOOD_OPTIONS.find(option => option.id === flavor)?.label ?? 'Everyday');
  const weather = normalizeDayWeather(fields.dayWeather);
  const weatherLabel = weather
    ? DAY_WEATHER_OPTIONS.find(option => option.id === weather)?.label
    : undefined;
  return [mood, PEOPLE_LABEL[shotPeople(fields, intimateEnabled)], weatherLabel]
    .filter(Boolean)
    .join(' · ');
}
