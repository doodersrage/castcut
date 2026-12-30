import 'server-only';

import { GALLERY_THUMB_WIDTH } from '../comfyui/outputs';

/** The small copy (webp) the app keeps beside a still's original. Throws on what isn't a picture. */
export async function encodeThumbWebp(buffer: Buffer): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  return sharp(buffer)
    .rotate()
    .resize({
      width: GALLERY_THUMB_WIDTH,
      height: GALLERY_THUMB_WIDTH,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 72 })
    .toBuffer();
}
