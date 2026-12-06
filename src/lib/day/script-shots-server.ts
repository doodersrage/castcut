import { chatCompletion } from '../llm/client';
import { LLM_STEP_SLOT_WAIT_MS } from '../llm/backpressure';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  resolveRequestLlmModel,
  type LlmRequestOptions,
} from '../llm/request-options';
import type { ScriptElement, ScriptElementKind, ScriptScene } from '../script/parse';
import { buildShotDraftMessages, parseShotDraft } from './script-shots-llm';
import type { PlannedShot } from './script-shots';

/** One LLM call: the scene's shot list. Throws when the LLM is off or says nothing usable. */
export async function writeShotDraft(
  scene: ScriptScene,
  llm?: LlmRequestOptions,
  options: { adult?: boolean } = {}
): Promise<PlannedShot[]> {
  if (!resolveRequestLlmEnabled(llm)) {
    throw new Error('Draft with the LLM needs the LLM. Turn it on under Settings → LLM.');
  }
  const reply = await chatCompletion({
    messages: buildShotDraftMessages(scene, options),
    maxTokens: 1800,
    temperature: 0.5,
    model: resolveRequestLlmModel(llm),
    endpoint: resolveRequestLlmEndpoint(llm),
    usageContext: { route: 'script-shots' },
    // Wait for a free slot rather than fall back as busy at once.
    waitForSlotMs: LLM_STEP_SLOT_WAIT_MS,
  });
  const shots = parseShotDraft(reply, scene);
  if (!shots) throw new Error('The LLM did not write a usable shot list. Try again.');
  return shots;
}

const KINDS: readonly ScriptElementKind[] = ['action', 'dialogue'];
const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.slice(0, max) : '';

/**
 * The scene as the draft reads it (its action and dialogue, bounded): what the route takes from a
 * request, and what the autopilot's server job sends — so both draft the same scene.
 */
export function sceneForShotDraft(value: unknown): ScriptScene | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 120).trim();
  if (!id) return null;
  const elements: ScriptElement[] = (Array.isArray(raw.elements) ? raw.elements : [])
    .slice(0, 400)
    .flatMap(entry => {
      if (!entry || typeof entry !== 'object') return [];
      const element = entry as Record<string, unknown>;
      const kind = element.kind as ScriptElementKind;
      if (!KINDS.includes(kind)) return [];
      const speaker = text(element.speaker, 80).trim();
      return [
        {
          kind,
          text: text(element.text, 1200),
          from: 0,
          to: 0,
          ...(kind === 'dialogue' && speaker ? { speaker } : {}),
        },
      ];
    });
  return {
    id,
    heading: text(raw.heading, 200),
    place: text(raw.place, 120),
    elements,
    speakers: (Array.isArray(raw.speakers) ? raw.speakers : [])
      .filter((name): name is string => typeof name === 'string')
      .map(name => name.slice(0, 80))
      .slice(0, 20),
    from: 0,
    to: 0,
  };
}
