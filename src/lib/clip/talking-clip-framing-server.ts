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

async function stillAndFace(steps: TalkingFramingSteps, imageUrl: string) {
  const blob = await steps.io.loadBlob([imageUrl]);
  const located = await steps.locate(blob);
  if (!located?.available || !located.face) return null;
  const bytes = Buffer.from(await blob.arrayBuffer());
  const meta = await sharp(bytes).rotate().metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const width = (swap ? meta.height : meta.width) ?? 0;
  const height = (swap ? meta.width : meta.height) ?? 0;
  if (!width || !height) return null;
  return { blob, bytes, face: located.face, width, height };
}

/** Wide, mid or close (a faceless or unreadable still counts as mid). */
export async function talkingStillFramingOnServer(
  steps: TalkingFramingSteps,
  imageUrl: string
): Promise<TalkingFraming> {
  try {
    const read = await stillAndFace(steps, imageUrl);
    return read ? talkingFramingFromShare(read.face.height / Math.max(1, read.height)) : 'mid';
  } catch {
    return 'mid';
  }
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
    const read = await stillAndFace(steps, imageUrl);
    if (!read) return null;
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

/** Seated or not, and the limbs the still caught mid-action; null when no pose is read. */
export async function talkingStillBodyOnServer(
  steps: Pick<TalkingFramingSteps, 'comfyUrl'>,
  imageUrl: string,
  stillPrompt?: string | null
): Promise<{ posture: 'seated' | 'upright' | null; limbs: StillLimbHolds } | null> {
  try {
    const result = await detectPoseInComfyStill({ imageUrl, comfyUrl: steps.comfyUrl });
    if (!result.available) return null;
    const body = result.pose.people[0];
    if (!body) return null;
    const { width, height } = result.pose.canvas;
    const limbs = stillLimbHolds(body, width > 0 && height > 0 ? width / height : undefined);
    return {
      posture: stillPostureFromBody(body),
      limbs:
        limbs.footOff && stillFootSupported(stillPrompt) ? { ...limbs, footOff: false } : limbs,
    };
  } catch {
    return null;
  }
}
