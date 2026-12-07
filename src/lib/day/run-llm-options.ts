/**
 * The LLM a run's steps ask: its Settings as the run's bundle kept them (run-bundle.ts). Read by
 * the run's server steps (run-animate-server.ts, the deliveries) and by the read-ahead of its cut
 * (film/cut-ready-server.ts). Pure.
 */
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import type { RunBundle } from './run-bundle';

type RunQueueShared = NonNullable<RunBundle['queue']>['shared'];

export function runLlmOptions(bundle: { queue?: { shared: RunQueueShared } }) {
  const shared = bundle.queue?.shared;
  return parseLlmRequestOptions({
    llmTemperature: shared?.sessionLlmTemperature,
    allowTemplateFallback: shared?.sessionAllowTemplateFallback,
    llmModel: shared?.sessionLlmModel,
    llmVisionModel: shared?.sessionLlmVisionModel,
    llmEnabled: shared?.sessionLlmEnabled,
  });
}
