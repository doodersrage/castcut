import { appHasRoute } from '../app/profile';
import type { PluginManifest } from '../plugin/manifest';
import {
  isNsfwGeneratorEnabledClient,
  isNsfwGeneratorEnabledServer,
  NSFW_GENERATOR_ENV_CLIENT,
  NSFW_GENERATOR_ENV_SERVER,
} from './nsfw-generator-env';

export const NSFW_GENERATOR_PLUGIN_ID = 'nsfw-generator';
export const NSFW_GENERATOR_ROUTE = '/plugins/nsfw-generator';

/**
 * Whether this app has the Adult generator: Prompt Studio does, Castcut doesn't. What only the tool
 * needs (its page's links, its route, a batch set to it) asks this. The adult setting
 * (nsfw-generator-env.ts) and the adult check never do: marks the tool left still count.
 */
export function appHasNsfwGenerator(): boolean {
  return appHasRoute(NSFW_GENERATOR_ROUTE);
}

/** A link this app can't open: the Adult generator's page, where the app doesn't have it. */
export function isMissingNsfwGeneratorHref(href: string | undefined): boolean {
  return href?.split(/[?#]/)[0] === NSFW_GENERATOR_ROUTE && !appHasNsfwGenerator();
}

export const NSFW_GENERATOR_MANIFEST: PluginManifest = {
  id: NSFW_GENERATOR_PLUGIN_ID,
  label: 'Adult generator',
  version: '1.0.0',
  enabled: true,
  nav: [
    {
      href: NSFW_GENERATOR_ROUTE,
      label: 'Adult generator',
      description: 'NSFW scene prompts with presets (env-gated)',
    },
  ],
  tools: [
    {
      id: 'generator',
      title: 'Adult generator',
      route: NSFW_GENERATOR_ROUTE,
    },
  ],
};

export function isNsfwGeneratorPlugin(manifest: PluginManifest): boolean {
  return manifest.id.trim().toLowerCase() === NSFW_GENERATOR_PLUGIN_ID;
}

/**
 * Hide nav/install surface when the app doesn't have the tool or the deploy flag is off. Prefer
 * runtime health check in UI.
 */
export function shouldExposeNsfwGeneratorPlugin(): boolean {
  return (
    appHasNsfwGenerator() && (isNsfwGeneratorEnabledClient() || isNsfwGeneratorEnabledServer())
  );
}

export function nsfwGeneratorPluginEnvLabels(): { server: string; client: string } {
  return {
    server: NSFW_GENERATOR_ENV_SERVER,
    client: NSFW_GENERATOR_ENV_CLIENT,
  };
}
