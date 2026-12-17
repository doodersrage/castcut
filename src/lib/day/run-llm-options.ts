/**
 * The LLM a run's steps ask: its Settings as the run's bundle kept them (run-bundle.ts). Read by
 * the run's server steps (run-animate-server.ts, the deliveries) and by the read-ahead of its cut
 * (film/cut-ready-server.ts). Pure.
 */
import { normalizeSessionLlmProvider } from '@/lib/llm/providers';
import { parseLlmRequestOptions, serverOwnLlmOptions } from '@/lib/llm/request-options';
import type { RunBundle } from './run-bundle';

type RunQueueShared = NonNullable<RunBundle['queue']>['shared'];

export function runLlmOptions(bundle: { queue?: { shared: RunQueueShared } }) {
  const shared = bundle.queue?.shared;
  const options = parseLlmRequestOptions({
    llmTemperature: shared?.sessionLlmTemperature,
    allowTemplateFallback: shared?.sessionAllowTemplateFallback,
    llmModel: shared?.sessionLlmModel,
    llmVisionModel: shared?.sessionLlmVisionModel,
    llmEnabled: shared?.sessionLlmEnabled,
  });
  // These steps ask the server's LLM. With a hosted provider picked (audit B7), Settings → LLM's
  // model names are that provider's (one field each, for whichever provider is picked): the
  // server's own models, then, never a hosted model id sent to it.
  return normalizeSessionLlmProvider(shared?.sessionLlmProvider) === 'server'
    ? options
    : serverOwnLlmOptions(options);
}
