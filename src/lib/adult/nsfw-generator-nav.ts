import type { AppNavLink } from '../app/nav-catalog';
import type { ServerEnvSummary } from '../server/server-env-summary';
import {
  isNsfwGeneratorEnabledClient,
  isNsfwGeneratorEnabledServer,
  NSFW_GENERATOR_ENV_SERVER,
} from './nsfw-generator-env';
import { appHasNsfwGenerator, NSFW_GENERATOR_ROUTE } from './nsfw-generator-plugin';

export const NSFW_GENERATOR_NAV_LINK: AppNavLink = {
  href: NSFW_GENERATOR_ROUTE,
  label: 'Adult generator',
  description: 'NSFW scene prompts with presets',
};

/** The tool's link for the sidebar and the palette: none in an app without the tool. */
export function nsfwGeneratorNavLinks(enabled: boolean): AppNavLink[] {
  return enabled && appHasNsfwGenerator() ? [NSFW_GENERATOR_NAV_LINK] : [];
}

export function readNsfwGeneratorEnabledFromServerEnv(
  serverEnv: ServerEnvSummary | undefined
): boolean {
  if (!serverEnv?.groups?.length) {
    return false;
  }
  for (const group of serverEnv.groups) {
    for (const field of group.fields) {
      if (field.key === NSFW_GENERATOR_ENV_SERVER) {
        return field.value.trim().toLowerCase() === 'true';
      }
    }
  }
  return false;
}

/** True when either build-time client flag or server env gate is on. */
export function isNsfwGeneratorEnabledAnywhere(serverEnv?: ServerEnvSummary): boolean {
  return (
    isNsfwGeneratorEnabledClient() ||
    isNsfwGeneratorEnabledServer() ||
    readNsfwGeneratorEnabledFromServerEnv(serverEnv)
  );
}

/**
 * Adult (PROMPT_NSFW_GENERATOR_ENABLED) as this install's server says it. `checked` is false when
 * the answer could not be read: health failed or answered without its env summary (the
 * signed-out answer). Then `enabled` is false but means "not known", never "off".
 */
export type NsfwGeneratorCheck = { enabled: boolean; checked: boolean };

export async function fetchNsfwGeneratorStatus(
  fetchHealth: (url: string, init: RequestInit) => Promise<Response> = (url, init) =>
    fetch(url, init)
): Promise<NsfwGeneratorCheck> {
  if (isNsfwGeneratorEnabledClient() || isNsfwGeneratorEnabledServer()) {
    return { enabled: true, checked: true };
  }
  try {
    const response = await fetchHealth('/api/health', { cache: 'no-store' });
    if (!response.ok) {
      return { enabled: false, checked: false };
    }
    const data = (await response.json()) as { serverEnv?: ServerEnvSummary };
    if (!Array.isArray(data?.serverEnv?.groups)) {
      return { enabled: false, checked: false };
    }
    return { enabled: readNsfwGeneratorEnabledFromServerEnv(data.serverEnv), checked: true };
  } catch {
    return { enabled: false, checked: false };
  }
}

export async function fetchNsfwGeneratorEnabled(): Promise<boolean> {
  return (await fetchNsfwGeneratorStatus()).enabled;
}
