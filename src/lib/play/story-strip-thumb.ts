/**
 * What Story's earlier-scenes strip draws for a scene. The strip treated every .webp or .gif as
 * motion (isMotionViewUrl: animated webp/gif count as motion for the cut) and skipped the still,
 * so ComfyUI's .webp stills showed "…" (2026-12-11). An <img> draws a still or an animated
 * webp/gif alike; only a real video file (mp4, webm…) needs a <video>. Pure.
 */
import { isHtmlVideoViewUrl } from '../comfyui/outputs';

export type StoryStripThumb = { kind: 'image' | 'video'; url: string } | null;

export function storyStripThumb(
  stillUrl: string | null | undefined,
  clipUrl: string | null | undefined
): StoryStripThumb {
  const still = stillUrl?.trim();
  if (still) return { kind: isHtmlVideoViewUrl(still) ? 'video' : 'image', url: still };
  const clip = clipUrl?.trim();
  if (clip) return { kind: isHtmlVideoViewUrl(clip) ? 'video' : 'image', url: clip };
  return null;
}
