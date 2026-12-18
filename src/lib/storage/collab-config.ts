/** Collab is a server setting, off by default (2026-12-10): COLLAB_ENABLED=1 / true / yes / on. */
const ON_VALUES = new Set(['1', 'true', 'yes', 'on']);

export function isCollabEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ON_VALUES.has(env.COLLAB_ENABLED?.trim().toLowerCase() ?? '');
}
