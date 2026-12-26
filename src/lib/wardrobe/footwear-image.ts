/**
 * Footwear as an image. The edit models take three images (plate, clothing, pose map), so the
 * shoes share Image 2 with the clothing: the clothing packshot on top, the shoes underneath, on
 * one white canvas. Live on Edit 2511 (2026-10-01, running stills, two seeds): the right shoes
 * 3/4 from the image alone and 4/4 with the image and the words; the dress was unaffected.
 *
 * Browser only (canvas + upload).
 */

import { madeFrom } from '@/lib/media/file-source';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import { collectIsolateSourceUrls } from '@/lib/edit/isolate-subject';
import { IDENTITY_MEDIA_URL } from '@/lib/gallery/media-client';
import { poseProfileForModel } from '@/lib/pose/pose-model-profile';
import { drawingCanvas } from '@/lib/media/off-page-canvas';
import { PAGE_PICTURE_IO, type PictureIo } from '@/lib/media/picture-io';

export type FootwearImageRef = { imageUrl?: string | null; imageFilename?: string | null };

export type GarmentImageRef = { imageUrl?: string; imageFilename?: string };

/** Canvas the combined reference is drawn on (3:4, like the clothing packshots). */
export const FOOTWEAR_COMBO_CANVAS = { width: 864, height: 1152 } as const;

/** Share of the canvas height the clothing gets; the shoes take the rest. */
export const FOOTWEAR_COMBO_GARMENT_SHARE = 0.7;

/**
 * Engines that take the shoes as a picture. Live A/B (2026-10-01, 16 stills per arm): the right
 * shoes came from words alone 16/16 on both engines; adding the picture kept 16/16, but on Rapid
 * AIO the smaller clothing image let the dress drift in about 5 of 16 (a cardigan added, leggings
 * instead of the dress). Edit 2511 kept the dress every time, so only it gets the picture; every
 * other engine wears the shoes from their words until it is tested.
 */
export function footwearImageSuitsModel(model: string | null | undefined): boolean {
  // Qwen-Image 2.1 too: its dress plate with the combined clothing + shoes picture kept the dress
  // and put the pictured sneakers on 3/3 (Turbo, 2026-10-17).
  const family = poseProfileForModel(model).family;
  return family === 'qwen-edit-2511' || family === 'qwen-image-2.1';
}

export function hasFootwearImage(footwear: FootwearImageRef | null | undefined): boolean {
  return Boolean(footwear?.imageUrl?.trim() || footwear?.imageFilename?.trim());
}

/** Where each image sits on the combined canvas (contain-fit, centred). Pure, for tests. */
export function footwearComboLayout(
  garment: { width: number; height: number },
  shoes: { width: number; height: number }
): {
  garment: { x: number; y: number; width: number; height: number };
  shoes: { x: number; y: number; width: number; height: number };
} {
  const { width: W, height: H } = FOOTWEAR_COMBO_CANVAS;
  const fit = (
    size: { width: number; height: number },
    boxWidth: number,
    boxHeight: number
  ): { width: number; height: number } => {
    const scale = Math.min(
      boxWidth / Math.max(1, size.width),
      boxHeight / Math.max(1, size.height)
    );
    return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
  };
  const garmentBox = fit(garment, W, Math.round(H * FOOTWEAR_COMBO_GARMENT_SHARE));
  const shoesTop = Math.round(H * FOOTWEAR_COMBO_GARMENT_SHARE) + 8;
  // Shoes stay clearly smaller than the clothes: at full width they read as the subject.
  const shoesBox = fit(shoes, Math.round(W * 0.5), H - shoesTop - 4);
  return {
    garment: { x: Math.round((W - garmentBox.width) / 2), y: 0, ...garmentBox },
    shoes: {
      x: Math.round((W - shoesBox.width) / 2),
      y: H - shoesBox.height - 4,
      ...shoesBox,
    },
  };
}

function sourceUrls(ref: FootwearImageRef | GarmentImageRef, givenComfyUrl?: string): string[] {
  const comfyUrl = givenComfyUrl?.trim() || loadComfyUiSettings().apiUrl?.trim() || undefined;
  return collectIsolateSourceUrls({
    imageUrl: ref.imageUrl?.trim() || undefined,
    filename: ref.imageFilename?.trim() || undefined,
    comfyUrl,
  }).filter(url => url !== IDENTITY_MEDIA_URL);
}

async function loadPicture(
  ref: FootwearImageRef | GarmentImageRef,
  io: PictureIo = PAGE_PICTURE_IO,
  comfyUrl?: string
): Promise<Blob> {
  return io.loadBlob(sourceUrls(ref, comfyUrl));
}

/**
 * The footwear reference drawn: the clothing and the shoes on one white canvas (the clothing on
 * top, FOOTWEAR_COMBO_CANVAS), else the shoes alone at their size. On the page's canvas, or the
 * server's (off-page-canvas.ts) — the take's image work runs on either.
 */
export async function composeFootwearReference(input: {
  shoes: Blob;
  clothes?: Blob | null;
}): Promise<{ png: Uint8Array; combined: boolean }> {
  const images = drawingCanvas('draw the footwear reference');
  const shoes = await images.decode(input.shoes);
  const clothes = input.clothes ? await images.decode(input.clothes) : null;
  try {
    const { width, height } = clothes
      ? FOOTWEAR_COMBO_CANVAS
      : { width: Math.max(64, shoes.width), height: Math.max(64, shoes.height) };
    const { ctx: context, toPng } = images.canvas(width, height);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    // Said, not left to each canvas's default: the page and the server resample alike.
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    if (clothes) {
      const layout = footwearComboLayout(clothes, shoes);
      context.drawImage(
        clothes.source,
        layout.garment.x,
        layout.garment.y,
        layout.garment.width,
        layout.garment.height
      );
      context.drawImage(
        shoes.source,
        layout.shoes.x,
        layout.shoes.y,
        layout.shoes.width,
        layout.shoes.height
      );
    } else {
      context.drawImage(shoes.source, 0, 0, width, height);
    }
    return { png: await toPng(), combined: Boolean(clothes) };
  } finally {
    clothes?.close();
    shoes.close();
  }
}

/**
 * Uploaded combined images by "clothing|shoes" — one upload per pairing per session, and per the
 * picture steps that made it: on the server those are one run's, for its account and ComfyUI.
 */
const comboCaches = new WeakMap<PictureIo, Map<string, string>>();

const refKey = (ref: FootwearImageRef | GarmentImageRef | null | undefined) =>
  `${ref?.imageFilename?.trim() ?? ''}#${ref?.imageUrl?.trim() ?? ''}`;

/**
 * Image 2 with the shoes in it: the clothing and the shoes on one canvas when there is a clothing
 * image, else the shoes alone. Returns the uploaded ComfyUI input filename, or null when there is
 * no footwear image (callers keep their own clothing reference).
 */
export async function buildFootwearReferenceImage(input: {
  garment?: GarmentImageRef | null;
  footwear: FootwearImageRef;
  model: string;
  /** The server's picture steps (picture-io-server.ts) and ComfyUI; the page's by default. */
  io?: PictureIo;
  comfyUrl?: string;
}): Promise<{ filename: string; combined: boolean } | null> {
  if (!hasFootwearImage(input.footwear)) return null;
  const garment =
    input.garment?.imageUrl?.trim() || input.garment?.imageFilename?.trim() ? input.garment : null;
  const key = `${refKey(garment)}|${refKey(input.footwear)}`;
  const io = input.io ?? PAGE_PICTURE_IO;
  const comboCache = comboCaches.get(io) ?? new Map<string, string>();
  comboCaches.set(io, comboCache);
  const cached = comboCache.get(key);
  if (cached) return { filename: cached, combined: Boolean(garment) };

  const shoes = await loadPicture(input.footwear, io, input.comfyUrl);
  const clothes = garment ? await loadPicture(garment, io, input.comfyUrl) : null;
  const drawn = await composeFootwearReference({ shoes, clothes });
  const name = `${drawn.combined ? 'outfit-footwear' : 'footwear'}-${Date.now()}.png`;
  const uploaded = await io.upload(
    madeFrom(
      new File([drawn.png as BlobPart], name, { type: 'image/png', lastModified: Date.now() }),
      shoes,
      clothes
    ),
    input.model
  );
  const filename = uploaded?.filename?.trim();
  if (!filename) throw new Error('Footwear reference upload did not return a filename.');
  comboCache.set(key, filename);
  return { filename, combined: drawn.combined };
}
