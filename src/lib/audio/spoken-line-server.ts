import { chatCompletion } from '../llm/client';
import { LLM_STEP_SLOT_WAIT_MS } from '../llm/backpressure';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  resolveRequestLlmModel,
  type LlmRequestOptions,
} from '../llm/request-options';
import { buildSpokenLineMessages, pickSpokenLine, type SpokenLineRequest } from './spoken-line';

/** One LLM call (two tries) for a talking clip's line. Throws when the LLM is off or says nothing usable. */
export async function suggestSpokenLine(
  input: SpokenLineRequest,
  llm?: LlmRequestOptions
): Promise<string> {
  if (!input.scene.trim()) throw new Error('Write the scene first.');
  if (!resolveRequestLlmEnabled(llm)) {
    throw new Error(
      `Suggesting ${input.kind === 'narration' ? 'narration' : 'a line'} needs the LLM. Turn it on under Settings → LLM.`
    );
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reply = await chatCompletion({
      messages: buildSpokenLineMessages(input),
      // Four numbered candidates (pickSpokenLine).
      maxTokens: input.kind === 'narration' ? 260 : 200,
      temperature: 0.9,
      model: resolveRequestLlmModel(llm),
      endpoint: resolveRequestLlmEndpoint(llm),
      usageContext: { route: 'spoken-line' },
      // Wait for a free slot rather than fall back as busy at once.
      waitForSlotMs: LLM_STEP_SLOT_WAIT_MS,
    });
    // A next line never says one already said.
    const line = pickSpokenLine(reply, {
      ...input,
      avoid: [...(input.avoid ?? []), ...(input.continues ?? [])],
    });
    if (line) return line;
  }
  throw new Error(
    input.kind === 'narration'
      ? 'The LLM did not write usable narration. Try again.'
      : 'The LLM did not write a usable line. Try again.'
  );
}
