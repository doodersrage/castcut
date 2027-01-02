import 'server-only';

/**
 * The server's steps for a run's clip and its still (run-clip-adult.ts): the adult register
 * (sqlite/adult-held.ts), the picture check (nudity-classifier-server.ts — ffmpeg frames of the
 * file, never a LoadVideo in ComfyUI), and the full gate on a flagged clip's frames
 * (clip-frame-gate-server.ts, the run's own LLM).
 */

import { askAboutClipFrames, frameReplyPasses } from '../adult/clip-frame-gate-server';
import type { AdultGateVisionResult } from '../adult/adult-appearance-gate-server';
import {
  classifyPictureBytes,
  nudityClassifierEnabled,
  sha256Hex,
} from '../adult/nudity-classifier-server';
import { ADULT_REGISTER_UNREADABLE } from '../gallery/adult-check';
import { adultHeldIndexFor } from '../gallery/adult-held-server';
import {
  adultHeldIndexForUser,
  adultJobSources,
  isAdultRegisterUnreadable,
  recordAdultHeldClip,
  recordAdultHeldDerived,
  reportAdultRegisterUnreadable,
} from '../sqlite/adult-held';
import { inStudioWrite } from '../sqlite/studio-db';
import {
  keepServerRunVerdict,
  contentsThatStay,
  refusedContents,
  refusedItself,
} from '@/lib/adult/server-verdict-server';
import { comfyRefFromViewUrl } from '../storage/media-backup-refs';
import {
  REFUSED_BEFORE_WHY,
  serverClipAdultCheck,
  type ServerClipAdultVerdict,
} from './run-clip-adult';

/**
 * The register's mark on a still: null when it may leave (row missing = nothing held). A
 * register that can't be read holds it ('pending', `unreadable` — What it did says why); logged.
 * Never throws.
 */
export function serverStillHold(
  owner: string | null,
  still: { promptId?: string; url?: string }
): { state: string; unreadable?: true } | null {
  try {
    const state = adultHeldIndexForUser(owner).state(still);
    return state ? { state } : null;
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a run animating a still');
    return { state: 'pending', unreadable: true };
  }
}

/**
 * A run waits for this still's check: it is put to the server's own release step, as a way out that
 * meets it does (adult-held-server.ts). Reading the hold alone (serverStillHold) asks nothing, so a
 * still could wait for a check nobody had asked for. Lets nothing go itself: the run reads the hold
 * again before it animates. Never throws.
 */
export function askServerStillCheck(
  owner: string | null,
  still: { promptId?: string; url?: string }
): void {
  try {
    adultHeldIndexFor(owner).marks?.(still);
  } catch (error) {
    console.error('[run-clip-adult] a still was not put to its check:', error);
  }
}

/**
 * A run's take held while the run checks it (run-loop-server.ts holdTake) — 'pending'
 * from landing, 'withheld' by its gate, let go (null: serverTakePassed) once it passed — under its file, as a run's
 * clip is held (the Gallery's own verdict takes over once it files the take). Throws when the
 * file can't be named or the hold can't be written: the run then never shows the take.
 */
export function serverTakeHold(
  owner: string | null,
  take: { promptId: string; imageUrl: string },
  state: 'pending' | 'withheld' | null
): void {
  const file = comfyRefFromViewUrl(take.imageUrl);
  if (!file) throw new Error('the take’s file could not be named');
  recordAdultHeldClip(owner, { file, promptId: take.promptId }, state);
}

/**
 * A take its run passed: its hold comes off, unless a check refused the content of one of its
 * files: then it stays, as withheld ('withheld'). With one whose answers differ
 * (GATE_AGE_UNSETTLED_WHY) it stays too, waiting. Every file is read before any is let go, and all
 * are, or none. Throws when one or the answers can't be read, or a hold can't be written: all
 * stand.
 */
export async function serverTakePassed(
  owner: string | null,
  take: { promptId: string; imageUrls: readonly string[] },
  load: (url: string) => Promise<Uint8Array>
): Promise<'withheld' | undefined> {
  const { promptId } = take;
  const imageUrls = [...new Set(take.imageUrls)];
  const contents: string[] = [];
  for (const imageUrl of imageUrls) contents.push(sha256Hex(await load(imageUrl)));
  return inStudioWrite(() => {
    const refused = contents.some(refusedItself);
    // (Refused as another version of the picture only: it waits for as long as that stands.)
    const waits = contents.some(sha256 => contentsThatStay().has(sha256)) ? 'pending' : null;
    for (const imageUrl of imageUrls) {
      serverTakeHold(owner, { promptId, imageUrl }, refused ? 'withheld' : waits);
    }
    return refused ? 'withheld' : undefined;
  });
}

/** serverStillHold's state alone: 'pending' when the register can't be read. Never throws. */
export function serverStillHeld(
  owner: string | null,
  still: { promptId?: string; url?: string }
): string | null {
  return serverStillHold(owner, still)?.state ?? null;
}

export async function serverClipLanded(
  owner: string | null,
  input: {
    still: { promptId?: string; url?: string };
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
  }
): Promise<ServerClipAdultVerdict> {
  let bytes: Promise<Uint8Array> | null = null;
  const clipBytes = () => (bytes ??= io.load(input.clip.url));
  let sha256: string | null = null;
  // Refused before: that stands.
  let refused = false;
  // A link or hold that could not be recorded: the clip is never 'clear' (it is held, said why).
  let notRecorded: string | null = null;
  const recorded = (record: () => void, where: string) => {
    try {
      record();
    } catch (error) {
      // The register's own failure is logged where it is read (sqlite/adult-held.ts).
      if (!isAdultRegisterUnreadable(error)) {
        console.error(`[run-clip-adult] ${where} not recorded:`, error);
      }
      notRecorded ??= isAdultRegisterUnreadable(error)
        ? ADULT_REGISTER_UNREADABLE
        : 'the adult check record could not be written';
    }
  };
  const verdict = await serverClipAdultCheck({
    linkToStill: () => {
      if (!input.still.promptId && !input.still.url) return;
      recorded(() => {
        // Every picture its job loaded, as recorded when it was queued, and the still.
        const sources = [...adultJobSources(input.clip.promptId), input.still];
        const addresses = sources.flatMap(each => (each.url ? [each.url] : []));
        recordAdultHeldDerived(owner, sources, [input.clip.file], addresses);
      }, "a run's clip linked to what it was made from");
    },
    hold: (state, readSha256) =>
      recorded(() => {
        if (state === null) {
          if (!sha256) throw new Error('its bytes were not read');
          refused = refusedContents().has(sha256);
          // Not recorded with what it was made from: it waits.
          if (!refused && notRecorded) return;
        }
        recordAdultHeldClip(
          owner,
          {
            file: input.clip.file,
            promptId: input.clip.promptId,
            sha256: readSha256 ?? (refused ? sha256 : null),
          },
          refused ? 'withheld' : state
        );
      }, "a run's clip held"),
    // The model switched off reads 'unknown' (held); only the e2e words-only switch skips it.
    ...(nudityClassifierEnabled()
      ? {
          classify: async () => {
            const read = await clipBytes();
            sha256 = sha256Hex(read);
            return classifyPictureBytes(read);
          },
        }
      : { wordsOnly: true }),
    ...(io.ask
      ? {
          gate: async (frames: readonly number[]) =>
            askAboutClipFrames(Buffer.from(await clipBytes()), [...frames], io.ask!),
        }
      : {}),
    passes: frameReplyPasses,
  });
  // The answer on record is the one kept: this pass isn't written beside it.
  if (refused) return { ...verdict, state: 'withheld', reason: REFUSED_BEFORE_WHY };
  // The server's own verdict on the clip's bytes (P3): its gate's pass on frames it picked from
  // its own read, a plain fail, or a clean read.
  if (verdict.state !== 'pending' && verdict.read) {
    const gated = verdict.read.flag !== 'clean';
    try {
      keepServerRunVerdict({
        file: input.clip.file,
        bytes: await clipBytes(),
        kind: gated ? 'gate' : 'picture',
        state: verdict.state,
        asked: ['frames'],
        why: verdict.reason,
      });
    } catch {
      // its bytes can't be had now: asked again when it is used
    }
  }
  if (!notRecorded) return verdict;
  return {
    ...verdict,
    state: verdict.state === 'withheld' ? 'withheld' : 'pending',
    reason: `${verdict.reason}; ${notRecorded}`,
  };
}
