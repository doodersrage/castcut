import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import { type AppFeatureId } from '../auth/features';
import { isRouteAllowedForFeatures } from './last-tool-route';
import { settingsTabHref } from '../settings/nav';
import {
  COMFY_CONNECTION_HREF,
  COMFY_CONNECTION_LINK_TEXT,
  HEAL_READY_HREF,
  HEAL_READY_STEP,
} from './setup-copy';
import { APP_HAS_PLAY, appHasRoute } from './profile';

export type OnboardingStep = {
  id: string;
  label: string;
  done: boolean;
  /** In-app deep link when the step is actionable. */
  href?: string;
};

const KEY = 'comfy-onboarding-v2';
const LEGACY_KEY = 'comfy-onboarding-v1';

const ALL_ONBOARDING_STEPS: Omit<OnboardingStep, 'done'>[] = [
  {
    id: 'comfy-health',
    label: `Connect ComfyUI (${COMFY_CONNECTION_LINK_TEXT})`,
    href: COMFY_CONNECTION_HREF,
  },
  {
    // The id predates Heal & ready, which turns system workflows on with the rest.
    id: 'system-workflows',
    label: HEAL_READY_STEP,
    href: HEAL_READY_HREF,
  },
  {
    id: 'first-generate',
    label: 'Generate your first prompt',
    // Keep in sync with FIRST_RUN_GENERATE_HREF in empty-cta.ts (avoid import cycle).
    href: '/?source=random',
  },
  {
    id: 'first-queue',
    label: 'Queue a prompt',
    href: '/queue',
  },
  {
    id: 'first-queue-success',
    label: 'Land your first completed render',
    href: '/gallery',
  },
  {
    id: 'review-gallery',
    label: 'Rate an output in Gallery review mode',
    href: '/gallery?review=1',
  },
  {
    id: 'first-play-campaign',
    label: 'Start a film on Film (Look → Outfit → Short)',
    href: '/play',
  },
  {
    id: 'first-film-cut',
    label: 'Cut your first film on Short',
    href: '/day',
  },
  {
    id: 'watch-first-film',
    label: 'Watch your film on Cast (or cut another short)',
    href: '/characters',
  },
  {
    id: 'llm-health',
    label: 'Confirm LLM connection in Settings (optional for first image)',
    href: settingsTabHref('llm'),
  },
  {
    id: 'discover-palette',
    label: 'Open the command palette (⌘/Ctrl+K)',
  },
  {
    id: 'pin-tool',
    label: APP_HAS_PLAY
      ? 'Pin a favorite tool in the More menu (☆)'
      : 'Pin a favorite tool in the sidebar (☆)',
  },
];

/** The steps this app can take (the classic app has no Film / Day / Cast pages). */
export const ONBOARDING_STEPS = ALL_ONBOARDING_STEPS.filter(
  step => !step.href || appHasRoute(step.href)
);

const CORE_STEP_IDS = new Set([
  'comfy-health',
  'system-workflows',
  'first-generate',
  'first-queue',
  'first-queue-success',
  'review-gallery',
  'first-play-campaign',
  'first-film-cut',
  'watch-first-film',
  'llm-health',
]);

const CHROME_STEP_IDS = new Set(['discover-palette', 'pin-tool']);

export function isOnboardingCoreStep(id: string): boolean {
  return CORE_STEP_IDS.has(id);
}

export function isOnboardingChromeStep(id: string): boolean {
  return CHROME_STEP_IDS.has(id);
}

export function isOnboardingStepAccessible(
  step: Pick<OnboardingStep, 'href'>,
  allowedFeatures: AppFeatureId[] | 'all'
): boolean {
  if (!step.href) {
    return true;
  }
  return isRouteAllowedForFeatures(step.href, allowedFeatures);
}

function migrateLegacyDoneMap(): Record<string, boolean> {
  const legacy = readBrowserValue<Record<string, boolean>>(LEGACY_KEY);
  if (!legacy || typeof legacy !== 'object') {
    return {};
  }
  const migrated: Record<string, boolean> = {};
  for (const step of ONBOARDING_STEPS) {
    if (legacy[step.id]) {
      migrated[step.id] = true;
    }
  }
  // Old "import a workflow" maps to enabling system workflows for the MVP path.
  if (legacy['import-workflow']) {
    migrated['system-workflows'] = true;
  }
  const legacyComplete = [
    'llm-health',
    'comfy-health',
    'import-workflow',
    'first-generate',
    'first-queue',
    'review-gallery',
    'discover-palette',
    'pin-tool',
    'set-density',
    'set-workspace',
  ].every(id => Boolean(legacy[id]));
  if (legacyComplete) {
    for (const step of ONBOARDING_STEPS) {
      migrated[step.id] = true;
    }
  }
  return migrated;
}

export function loadOnboardingState(): OnboardingStep[] {
  if (typeof window === 'undefined') {
    return ONBOARDING_STEPS.map(step => ({ ...step, done: false }));
  }
  let saved = readBrowserValue<Record<string, boolean>>(KEY);
  if (!saved || typeof saved !== 'object') {
    saved = migrateLegacyDoneMap();
    if (Object.keys(saved).length > 0) {
      writeBrowserValue(KEY, saved);
    }
  }
  return ONBOARDING_STEPS.map(step => ({
    ...step,
    done: Boolean(saved?.[step.id]),
  }));
}

export const ONBOARDING_UPDATED_EVENT = 'onboarding-updated';

export function markOnboardingStepDone(stepId: string): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const saved = readBrowserValue<Record<string, boolean>>(KEY) ?? {};
  if (saved[stepId] === true) {
    return false;
  }
  saved[stepId] = true;
  writeBrowserValue(KEY, saved);
  window.dispatchEvent(new Event(ONBOARDING_UPDATED_EVENT));
  return true;
}

export function onboardingComplete(): boolean {
  return loadOnboardingState().every(step => step.done);
}

export function dismissOnboarding(): void {
  if (typeof window === 'undefined') {
    return;
  }
  const saved: Record<string, boolean> = {};
  for (const step of ONBOARDING_STEPS) {
    saved[step.id] = true;
  }
  writeBrowserValue(KEY, saved);
  window.dispatchEvent(new Event(ONBOARDING_UPDATED_EVENT));
}

/** The checklist steps that are first-run setup (one dismiss hides them on every surface). */
export const ONBOARDING_SETUP_STEP_IDS: ReadonlySet<string> = new Set([
  'comfy-health',
  'system-workflows',
]);

export function isOnboardingSetupStep(id: string): boolean {
  return ONBOARDING_SETUP_STEP_IDS.has(id);
}
