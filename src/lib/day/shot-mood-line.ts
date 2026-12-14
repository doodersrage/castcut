/**
 * A Shot's mood and people in a few words, as the Shot page's plan bar shows them for it
 * (settings-parity audit A4, 2026-12-14): a run renders each Shot with its own mood, so the run
 * list says each one's — "Everyday · Solo", "Adult · Playful · Duo · Rain". The same words the bar
 * uses (Rating, Wardrobe, People, Weather); an adult mood where Adult is off reads as the page
 * shows it then (General), which is also what a run may render. Pure.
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

const PEOPLE_LABEL: Record<DayIntimateMix, string> = { solo: 'Solo', mixed: 'Mixed', duo: 'Duo' };

/** The People choice the bar shows for these fields (useDayPlannerToolOrchestrationCore's rule). */
export function shotPeople(fields: ShotMoodFields, intimateEnabled: boolean): DayIntimateMix {
  const mix = normalizeDayIntimateMix(fields.intimateMix);
  if (isDayAdultMood(fields.dayMood) && intimateEnabled) return mix;
  if (fields.allowCompanions !== true) return 'solo';
  return mix === 'solo' ? 'mixed' : mix;
}

/** "Everyday · Solo", "Suggestive · Mixed · Rain", "Adult · Playful · Duo". */
export function shotMoodLine(fields: ShotMoodFields, intimateEnabled: boolean): string {
  const flavor = normalizeDayMood(dayMoodFlavor(fields));
  const adult = isDayAdultMood(flavor) && intimateEnabled;
  const theme = dayThemeOf(fields.dayMood);
  const shown = adult ? flavor : isDayAdultMood(flavor) ? 'everyday' : flavor;
  const mood = adult
    ? `Adult${flavor === 'raunchy' ? ` · ${DAY_INTIMATE_PLAYFUL_LABEL}` : ''}`
    : (theme?.label ?? DAY_MOOD_OPTIONS.find(option => option.id === shown)?.label ?? 'Everyday');
  const weather = normalizeDayWeather(fields.dayWeather);
  const weatherLabel = weather
    ? DAY_WEATHER_OPTIONS.find(option => option.id === weather)?.label
    : undefined;
  return [mood, PEOPLE_LABEL[shotPeople(fields, intimateEnabled)], weatherLabel]
    .filter(Boolean)
    .join(' · ');
}
