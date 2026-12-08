import 'server-only';

/**
 * The server's steps for a run's clip and its still (run-clip-adult.ts): the adult register
 * (sqlite/adult-held.ts), the picture check (nudity-classifier-server.ts — ffmpeg frames of the
 * file, never a LoadVideo in ComfyUI), and the full gate on a flagged clip's frames
 * (clip-frame-gate-server.ts, the run's own LLM).
 */

import { askAboutClipFrames, frameReplyPasses } from '../adult/clip-frame-gate-server';
import type { AdultGateVisionResult } from '../adult/adult-appearance-gate-server';
import { classifyPictureBytes, nudityClassifierEnabled } from '../adult/nudity-classifier-server';
import {
  adultHeldIndexForUser,
  recordAdultHeldClip,
  recordAdultHeldDerived,
} from '../sqlite/adult-held';
import { serverClipAdultCheck, type ServerClipAdultVerdict } from './run-clip-adult';
import {
  explicitCheckForClip,
  explicitStoreSteps,
  type ExplicitVisionResult,
} from '../adult/explicit-check-server';
import { isNsfwGeneratorEnabledServer } from '../adult/nsfw-generator-env';
import { adultWordsAsk } from '../adult/adult-check-needed';
import { pictureCheckOffAsksAll } from '../adult/explicit-check';

/** The register's mark on a still (null: it may leave, or no store). Never throws. */
export function serverStillHeld(
  owner: string | null,
  still: { promptId?: string; url?: string }
): string | null {
  try {
    return adultHeldIndexForUser(owner).state(still);
  } catch {
    return null;
  }
}

export async function serverClipLanded(
  owner: string | null,
  input: {
    still: { promptId?: string; url?: string; prompt?: string };
    clip: {
      file: { filename: string; subfolder: string; type: string };
      promptId: string;
      url: string;
    };
  },
  io: {
    /** The clip's bytes (the run's picture io). */
    load: (url: string) => Promise<Uint8Array>;
    /** One frame (a PNG data URL) put to the vision model; unset: no gate here. */
    ask?: (imageDataUrl: string) => Promise<AdultGateVisionResult>;
    /**
     * Adult content off: one frame put to the explicit question (explicit-check-server.ts
     * askExplicitVision with the run's LLM). Unset: no explicit check (adult content on).
     */
    askExplicit?: (imageDataUrl: string) => Promise<ExplicitVisionResult>;
  }
): Promise<ServerClipAdultVerdict> {
  let bytes: Promise<Uint8Array> | null = null;
  const clipBytes = () => (bytes ??= io.load(input.clip.url));
  return serverClipAdultCheck({
    linkToStill: () => {
      if (!input.still.promptId && !input.still.url) return;
      try {
        recordAdultHeldDerived(owner, input.still, [input.clip.file]);
      } catch {
        // No store (sign-in and storage off): the page's own gate is all there is.
      }
    },
    hold: (state, sha256) => {
      try {
        recordAdultHeldClip(
          owner,
          { file: input.clip.file, promptId: input.clip.promptId, sha256: sha256 ?? null },
          state
        );
      } catch {
        // As above.
      }
    },
    ...(nudityClassifierEnabled()
      ? { classify: async () => classifyPictureBytes(await clipBytes()) }
      : {}),
    ...(io.ask
      ? {
          gate: async (frames: readonly number[]) =>
            askAboutClipFrames(Buffer.from(await clipBytes()), [...frames], io.ask!),
        }
      : {}),
    passes: frameReplyPasses,
    // Adult content off: adult words in its still's prompt ask the explicit question whatever the
    // picture check reads; with the check switched off, every clip goes to the gate (fail closed).
    ...(!isNsfwGeneratorEnabledServer() && adultWordsAsk({ prompt: input.still.prompt })
      ? { adultWords: true }
      : {}),
    ...(!nudityClassifierEnabled() &&
    pictureCheckOffAsksAll({
      adultContentEnabled: isNsfwGeneratorEnabledServer(),
      classifierEnabled: false,
    })
      ? { checkOffGates: true }
      : {}),
    // Adult content off on this server: the explicit check on the clip's frames.
    ...(!isNsfwGeneratorEnabledServer() && io.askExplicit
      ? {
          explicit: async (frames: readonly number[]) =>
            explicitCheckForClip(
              {
                bytes: await clipBytes(),
                frames: [...frames],
                ...(input.still.prompt ? { prompt: input.still.prompt } : {}),
              },
              {
                ask: io.askExplicit!,
                ...(await explicitStoreSteps({
                  owner,
                  ref: input.clip.url.startsWith('/api/comfyui/view?') ? input.clip.url : null,
                  promptId: input.clip.promptId,
                  age: 'passed',
                })),
              }
            ),
        }
      : {}),
  });
}
