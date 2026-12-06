/**
 * What POST /api/film/narration takes, read from a request body: the same fields, checked the
 * same way, for the route and for Cut's line-read job (line-read-job-server.ts). Pure.
 */
import type { renderNarration } from './narration-server';

export type NarrationInput = Parameters<typeof renderNarration>[0];

export function narrationInputFrom(body: Record<string, unknown>): NarrationInput {
  return {
    line: typeof body.line === 'string' ? body.line : '',
    speaker: body.speaker === 'man' ? 'man' : 'woman',
    ...(typeof body.voiceSample === 'string' && /^[\w.-]+\.(wav|flac|mp3)$/i.test(body.voiceSample)
      ? { voiceSample: body.voiceSample }
      : {}),
    ...(body.voiceBase === true ? { voiceBase: true } : {}),
    ...(body.inScene === true ? { inScene: true } : {}),
    ...(body.engineOnly === true ? { engineOnly: true } : {}),
    ...(body.acted === true ? { acted: true } : {}),
    ...(typeof body.delivery === 'string' && body.delivery.trim()
      ? { delivery: body.delivery.trim().slice(0, 100) }
      : {}),
    ...(Number.isInteger(body.seed) && (body.seed as number) >= 0
      ? { seed: Math.min(body.seed as number, 2 ** 31 - 1) }
      : {}),
    ...(typeof body.comfyUrl === 'string' ? { comfyUrl: body.comfyUrl } : {}),
  };
}
