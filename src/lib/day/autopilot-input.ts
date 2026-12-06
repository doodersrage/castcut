/**
 * What the autopilot needs past the script, as a request sends it: its settings, the mood, the
 * Cast as the page has it, the scripts in use, and whether it writes for adults. Shared by the
 * autopilot's own route and the writer's (one chosen at writing start hands on when it's written).
 * Pure: the caller checks the adult setting.
 */
import { normalizeEpisodeAutopilot, type EpisodeAutopilot } from './episode-autopilot';
import type { ScriptCastMember } from './script-cast';

export type AutopilotHandOn = {
  pilot: EpisodeAutopilot;
  mood?: string;
  cast: ScriptCastMember[];
  inUse: string[];
  adult: boolean;
};

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

export function autopilotHandOnFrom(value: unknown): AutopilotHandOn {
  const body = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const cast = (Array.isArray(body.cast) ? body.cast : []).slice(0, 500).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const { id, name, sex } = entry as Record<string, unknown>;
    const at = text(id, 200);
    const called = text(name, 120);
    if (!at || !called) return [];
    return [
      { id: at, name: called, ...(sex === 'man' || sex === 'woman' ? { sex } : {}) },
    ] as ScriptCastMember[];
  });
  const mood = text(body.mood, 40);
  return {
    pilot: normalizeEpisodeAutopilot(body.pilot),
    ...(mood ? { mood } : {}),
    cast,
    inUse: (Array.isArray(body.inUse) ? body.inUse : [])
      .slice(0, 2000)
      .filter((id): id is string => typeof id === 'string')
      .map(id => id.slice(0, 200)),
    adult: body.adult === true,
  };
}
