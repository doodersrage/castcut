/**
 * Server: how a talking clip's still is framed, as talking-clip-framing-client.ts does it on the
 * page — the face found in ComfyUI (locateFaceInComfy, through the run's face-plate steps), the
 * framing read from its share of the height, the chest-up crop cut with sharp and put in
 * ComfyUI's input folder, and the still's pose read in ComfyUI. The rules are the shared ones
 * (talking-clip-framing.ts).
 */
import { madeFrom } from '@/lib/media/file-source';
import sharp from 'sharp';
import { detectPoseInComfyStill } from '../pose/detect-server';
import type { PictureIo } from '../media/picture-io';
import type { FaceLocateResult } from '../face/locate';
import {
  stillFootSupported,
  stillLimbHolds,
  stillPostureFromBody,
  talkingClipCropRect,
  talkingFramingFromShare,
  type StillLimbHolds,
  type TalkingFraming,
} from './talking-clip-framing';

export type TalkingFramingSteps = {
  io: Pick<PictureIo, 'loadBlob' | 'upload'>;
  /** The face in a picture (ComfyUI's detector). */
  locate: (blob: Blob) => Promise<FaceLocateResult | null>;
  comfyUrl: string;
};

export type TalkingBody = { posture: 'seated' | 'upright' | null; limbs: StillLimbHolds };

export type TalkingFramingCheck =
  { checked: true; framing: TalkingFraming } | { checked: false; framing: 'mid'; reason: string };

export type TalkingBodyCheck =
  { checked: true; body: TalkingBody | null } | { checked: false; body: null; reason: string };

function errorReason(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return fallback;
}

async function readStillAndFace(steps: TalkingFramingSteps, imageUrl: string) {
  const blob = await steps.io.loadBlob([imageUrl]);
  const located = await steps.locate(blob);
  if (!located) {
    return {
      ok: false as const,
      checked: false as const,
      reason: 'Face detector returned no answer.',
    };
  }
  if (!located.available) {
    return {
      ok: false as const,
      checked: false as const,
      reason: located.reason || 'Face detector unavailable.',
    };
  }
  if (!located.face) {
    return { ok: false as const, checked: true as const };
  }
  const bytes = Buffer.from(await blob.arrayBuffer());
  const meta = await sharp(bytes).rotate().metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const width = (swap ? meta.height : meta.width) ?? 0;
  const height = (swap ? meta.width : meta.height) ?? 0;
  if (!width || !height) {
    return {
      ok: false as const,
      checked: false as const,
      reason: 'Still image dimensions could not be read.',
    };
  }
  return { ok: true as const, blob, bytes, face: located.face, width, height };
}

/**
 * Wide, mid or close, telling a failed read apart from a still with no face.
 * A failed read returns `{ checked: false, framing: 'mid', reason }`.
 */
export async function talkingStillFramingCheckOnServer(
  steps: TalkingFramingSteps,
  imageUrl: string
): Promise<TalkingFramingCheck> {
  try {
    const read = await readStillAndFace(steps, imageUrl);
    if (!read.ok) {
      return read.checked
        ? { checked: true, framing: 'mid' }
        : { checked: false, framing: 'mid', reason: read.reason };
    }
    return {
      checked: true,
      framing: talkingFramingFromShare(read.face.height / Math.max(1, read.height)),
    };
  } catch (error) {
    return {
      checked: false,
      framing: 'mid',
      reason: errorReason(error, 'Face framing check failed.'),
    };
  }
}

/** Wide, mid or close (a faceless or unreadable still counts as mid). */
export async function talkingStillFramingOnServer(
  steps: TalkingFramingSteps,
  imageUrl: string
): Promise<TalkingFraming> {
  return (await talkingStillFramingCheckOnServer(steps, imageUrl)).framing;
}

/**
 * The chest-up crop a talking clip starts from when the face is small, put in ComfyUI's input
 * folder: its file name there. Null: use the still as it is (never throws).
 */
export async function framedTalkingStillOnServer(
  steps: TalkingFramingSteps,
  imageUrl: string
): Promise<string | null> {
  try {
    const read = await readStillAndFace(steps, imageUrl);
    if (!read.ok) return null;
    const rect = talkingClipCropRect(read.width, read.height, read.face);
    if (!rect) return null;
    const png = await sharp(read.bytes)
      .rotate()
      .extract({
        left: Math.round(rect.x),
        top: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      })
      .png()
      .toBuffer();
    const uploaded = await steps.io.upload(
      madeFrom(
        new File([new Uint8Array(png)], `talking-still-${Date.now()}.png`, { type: 'image/png' }),
        read.blob
      )
    );
    return uploaded?.filename ?? null;
  } catch {
    return null;
  }
}

/**
 * Seated or not, and the limbs the still caught mid-action, telling a failed pose read apart
 * from a still with no pose. A failed read returns `{ checked: false, body: null, reason }`.
 */
export async function talkingStillBodyCheckOnServer(
  steps: Pick<TalkingFramingSteps, 'comfyUrl'>,
  imageUrl: string,
  stillPrompt?: string | null
): Promise<TalkingBodyCheck> {
  try {
    const result = await detectPoseInComfyStill({ imageUrl, comfyUrl: steps.comfyUrl });
    if (!result.available) {
      return {
        checked: false,
        body: null,
        reason: result.reason || 'Pose detector unavailable.',
      };
    }
    const body = result.pose.people[0];
    if (!body) return { checked: true, body: null };
    const { width, height } = result.pose.canvas;
    const limbs = stillLimbHolds(body, width > 0 && height > 0 ? width / height : undefined);
    return {
      checked: true,
      body: {
        posture: stillPostureFromBody(body),
        limbs:
          limbs.footOff && stillFootSupported(stillPrompt) ? { ...limbs, footOff: false } : limbs,
      },
    };
  } catch (error) {
    return {
      checked: false,
      body: null,
      reason: errorReason(error, 'Pose check failed.'),
    };
  }
}

/** Seated or not, and the limbs the still caught mid-action; null when no pose is read. */
export async function talkingStillBodyOnServer(
  steps: Pick<TalkingFramingSteps, 'comfyUrl'>,
  imageUrl: string,
  stillPrompt?: string | null
): Promise<TalkingBody | null> {
  return (await talkingStillBodyCheckOnServer(steps, imageUrl, stillPrompt)).body;
}
