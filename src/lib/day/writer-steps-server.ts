/** Server: the episode writer's steps as the server's jobs ask them (no job state here). */
import { scriptEpisodeStep } from './script-episode-server';

/**
 * The route's own steps, as the page's fetch gets them: the body, or the step's error thrown.
 * CASTCUT_WRITER_STEPS_URL (tests only: e2e/helpers/fake-writer.ts) asks a stand-in instead.
 */
export async function serverWriterPost<T>(body: Record<string, unknown>): Promise<T> {
  const standIn = process.env.CASTCUT_WRITER_STEPS_URL?.trim().replace(/\/+$/, '');
  const response = standIn
    ? await fetch(`${standIn}/api/script-episode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    : await scriptEpisodeStep(body);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? 'The LLM could not write that.');
  return data;
}
