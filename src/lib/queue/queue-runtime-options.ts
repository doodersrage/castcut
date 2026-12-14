import type { SendComfyUiOptions } from '@/hooks/prompt-result/comfy-ui-types';
import type { ResolveRuntimeOptions } from '@/lib/comfyui/runtime-for-model';

/**
 * What a take's send options ask of its queue runtime (resolveRuntimeForQueue) — the same on the
 * page (usePromptResultComfyUiQueueSingle) and in a server run (buildServerQueueRequest), so the
 * two build the same job for the same take (#321).
 */
export function queueRuntimeOptionsFor(
  options: SendComfyUiOptions | undefined
): Pick<
  ResolveRuntimeOptions,
  | 'sessionActiveLoraIds'
  | 'sessionLoraStrengthOverrides'
  | 'skipFaceChangingLoras'
  | 'kleinColorAnchorMax'
  | 'keepPickedEngine'
> {
  return {
    ...(options?.sessionActiveLoraIds
      ? { sessionActiveLoraIds: options.sessionActiveLoraIds }
      : {}),
    ...(options?.sessionLoraStrengthOverrides
      ? { sessionLoraStrengthOverrides: options.sessionLoraStrengthOverrides }
      : {}),
    // Cast-locked (Day, Story): LoRAs that Check on Cast flagged would pull the face away.
    ...(options?.identityLock ? { skipFaceChangingLoras: true } : {}),
    ...(typeof options?.kleinColorAnchorMax === 'number'
      ? { kleinColorAnchorMax: options.kleinColorAnchorMax }
      : {}),
    // The take's own "Pick the best engine per pose" (its tool's), not the Day tool's flag.
    ...(typeof options?.keepPickedEngine === 'boolean'
      ? { keepPickedEngine: options.keepPickedEngine }
      : {}),
  };
}
