import { createHash } from 'node:crypto';
import sharp, { type Metadata } from 'sharp';

/**
 * A picture arriving for an engine (ComfyUI's input, a cloud engine's upload), made ready once
 * (approved 2026-12-04):
 *
 * - **Upright:** its orientation tag applied (a phone stores a portrait photo sideways with a tag;
 *   ComfyUI turns it, background removal and cloud engines did not).
 * - **sRGB:** converted from its embedded colour profile when that profile is wider than sRGB
 *   (Display P3, Adobe RGB). Engines read a picture's numbers as sRGB: a P3 plate reached
 *   ComfyUI up to 51 levels off on saturated colours. A profile that is sRGB in effect (the many
 *   compact or vendor sRGB profiles) changes nothing, so the picture is left as it is.
 * - **For a cloud engine:** location and other personal metadata (EXIF, XMP, IPTC, PNG text)
 *   removed — the pixels are not touched when nothing else changes.
 * - **Never silently:** a profile that can't be converted leaves the picture exactly as it came,
 *   and the report says so. A picture with nothing to do passes through byte-identical.
 *
 * The original is never touched: the caller stores it beside the working copy.
 */

export type ArrivalReport = {
  /** Its orientation tag (2–8), applied. */
  turnedUpright?: number;
  /** The profile it was converted from (its own description). */
  colourFrom?: string;
  /** A profile that could not be converted: the picture passed through as it came. */
  unconvertedProfile?: string;
  /** Personal metadata removed (cloud engines). */
  metadataRemoved?: boolean;
  /** Re-saved in another format engines read (a HEIF photo as JPEG). */
  formatFrom?: 'HEIF';
};

export type ArrivedPicture = {
  bytes: Buffer;
  /** Set when the working copy's format differs from what came (a HEIF photo as JPEG). */
  mimeType?: string;
  /** Anything done or not done; empty when nothing was to do. */
  report: ArrivalReport;
  changed: boolean;
};

type Kind = 'jpeg' | 'png' | 'webp' | 'heif';

/** What kind of still picture these bytes are, by their signature; null for anything else. */
export function stillPictureKind(bytes: Uint8Array): Kind | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP')
    return 'webp';
  if (
    b.toString('latin1', 4, 8) === 'ftyp' &&
    /^(heic|heix|mif1|msf1|avif|heim|heis)$/.test(b.toString('latin1', 8, 12))
  )
    return 'heif';
  return null;
}

/**
 * A profile's name for people: the common wide ones by their usual name (their own descriptions
 * are often short codes — "uP3", "sP3C"), anything else by its own description.
 */
export function profileName(icc: Buffer): string {
  const own = iccDescription(icc);
  if (/display\s*p3|^display$|^u?p3$|^sp3c$|\bp3\b/i.test(own)) return 'Display P3';
  if (/adobe\s*rgb/i.test(own)) return 'Adobe RGB (1998)';
  if (/prophoto|romm/i.test(own)) return 'ProPhoto RGB';
  if (/2020/.test(own)) return 'Rec. 2020';
  return own;
}

/** An ICC profile's own description ("Display P3", "Adobe RGB (1998)", "c2ci", …). */
export function iccDescription(icc: Buffer): string {
  try {
    const count = icc.readUInt32BE(128);
    for (let i = 0; i < count; i += 1) {
      const at = 132 + i * 12;
      if (icc.toString('latin1', at, at + 4) !== 'desc') continue;
      const offset = icc.readUInt32BE(at + 4);
      const type = icc.toString('latin1', offset, offset + 4);
      if (type === 'desc') {
        const length = icc.readUInt32BE(offset + 8);
        return icc
          .toString('latin1', offset + 12, offset + 12 + length)
          .replace(/\0/g, '')
          .trim();
      }
      if (type === 'mluc') {
        const length = icc.readUInt32BE(offset + 20);
        const start = offset + icc.readUInt32BE(offset + 24);
        const text = icc.subarray(start, start + length);
        let out = '';
        for (let k = 0; k + 1 < text.length; k += 2)
          out += String.fromCharCode(text.readUInt16BE(k));
        return out.replace(/\0/g, '').trim();
      }
    }
  } catch {
    /* fall through */
  }
  return 'an unnamed profile';
}

/**
 * Whether a profile can be used to convert at all: its signature, its size, a sane tag table
 * with every tag inside it, and what an RGB profile needs (matrix and curves, or a lookup
 * table). A damaged profile is otherwise ignored quietly by the image library (treated as sRGB),
 * which would pass the picture on unconverted without a word.
 */
export function iccLooksUsable(icc: Buffer): boolean {
  if (icc.length < 132 || icc.toString('latin1', 36, 40) !== 'acsp') return false;
  if (icc.readUInt32BE(0) > icc.length) return false;
  const count = icc.readUInt32BE(128);
  if (count === 0 || count > 256 || 132 + count * 12 > icc.length) return false;
  const tags = new Set<string>();
  for (let i = 0; i < count; i += 1) {
    const at = 132 + i * 12;
    const offset = icc.readUInt32BE(at + 4);
    const size = icc.readUInt32BE(at + 8);
    if (offset < 128 || offset + size > icc.length) return false;
    tags.add(icc.toString('latin1', at, at + 4));
  }
  if (icc.toString('latin1', 16, 20) !== 'RGB ') return true;
  const matrix = ['rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC'].every(tag => tags.has(tag));
  return matrix || tags.has('A2B0') || tags.has('A2B1');
}

/**
 * Whether converting from this picture's profile would change it: its stored numbers against
 * the same picture converted to sRGB, at a small size. A profile that is sRGB in effect gives
 * the same numbers (within rounding). Throws when the profile can't be used to convert.
 */
async function profileChangesPicture(bytes: Buffer): Promise<boolean> {
  const small = () => sharp(bytes, { animated: false }).resize(48, 48, { fit: 'fill' });
  const stored = await small().keepIccProfile().removeAlpha().raw().toBuffer();
  const shown = await small().toColourspace('srgb').removeAlpha().raw().toBuffer();
  let worst = 0;
  for (let i = 0; i < Math.min(stored.length, shown.length); i += 1) {
    worst = Math.max(worst, Math.abs(stored[i]! - shown[i]!));
  }
  return worst > 2;
}

// --- Personal metadata out, losslessly (no pixel touched) ---------------------------------

/** A JPEG without its EXIF / XMP (APP1), IPTC (APP13) and comments; its profile (APP2) kept. */
function jpegWithoutPersonalMetadata(bytes: Buffer): Buffer {
  const parts: Buffer[] = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda) break; // start of scan: the rest is image data
    const length = bytes.readUInt16BE(at + 2);
    const segment = bytes.subarray(at, at + 2 + length);
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (!drop) parts.push(segment);
    at += 2 + length;
  }
  parts.push(bytes.subarray(at));
  return Buffer.concat(parts);
}

const PNG_PERSONAL = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

/** A PNG without EXIF, text chunks or a timestamp; everything else kept. */
function pngWithoutPersonalMetadata(bytes: Buffer): Buffer {
  const parts: Buffer[] = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const chunk = bytes.subarray(at, at + 12 + length);
    if (!PNG_PERSONAL.has(type)) parts.push(chunk);
    at += 12 + length;
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}

/** A WebP without its EXIF and XMP chunks (and their flags). */
function webpWithoutPersonalMetadata(bytes: Buffer): Buffer {
  const chunks: Buffer[] = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const type = bytes.toString('latin1', at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    const chunk = Buffer.from(bytes.subarray(at, at + 8 + length + (length % 2)));
    if (type === 'VP8X') chunk[8] = chunk[8]! & ~0x0c; // EXIF (0x08) and XMP (0x04) flags off
    if (type !== 'EXIF' && type !== 'XMP ') chunks.push(chunk);
    at += 8 + length + (length % 2);
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body]);
}

function hasPersonalMetadata(kind: Kind, meta: Metadata, bytes: Buffer): boolean {
  if (meta.exif || meta.xmp || meta.iptc) return true;
  if (kind === 'png') {
    let at = 8;
    while (at + 12 <= bytes.length) {
      const type = bytes.toString('latin1', at + 4, at + 8);
      if (PNG_PERSONAL.has(type)) return true;
      if (type === 'IDAT' || type === 'IEND') break;
      at += 12 + bytes.readUInt32BE(at);
    }
  }
  if (kind === 'jpeg') {
    // A comment (COM) can carry anything.
    return jpegWithoutPersonalMetadata(bytes).length !== bytes.length;
  }
  return false;
}

function withoutPersonalMetadata(kind: Kind, bytes: Buffer): Buffer {
  if (kind === 'jpeg') return jpegWithoutPersonalMetadata(bytes);
  if (kind === 'png') return pngWithoutPersonalMetadata(bytes);
  if (kind === 'webp') return webpWithoutPersonalMetadata(bytes);
  return bytes;
}

// --- The gate ------------------------------------------------------------------------------

export async function arrivePicture(
  input: Uint8Array,
  options: { forCloud?: boolean } = {}
): Promise<ArrivedPicture> {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const unchanged = (report: ArrivalReport = {}): ArrivedPicture => ({
    bytes,
    report,
    changed: false,
  });
  const kind = stillPictureKind(bytes);
  if (!kind) return unchanged();
  const meta = await sharp(bytes, { animated: false })
    .metadata()
    .catch(() => null);
  // Not a picture sharp reads, or an animation (a WebP or GIF clip): as it came.
  if (!meta || (meta.pages ?? 1) > 1) {
    if (meta && options.forCloud && hasPersonalMetadata(kind, meta, bytes)) {
      return {
        bytes: withoutPersonalMetadata(kind, bytes),
        report: { metadataRemoved: true },
        changed: true,
      };
    }
    return unchanged();
  }

  const orientation =
    meta.orientation && meta.orientation >= 2 && meta.orientation <= 8 ? meta.orientation : 0;
  let colourFrom: string | undefined;
  if (meta.icc?.length) {
    try {
      if (!iccLooksUsable(meta.icc)) throw new Error('unusable profile');
      if (await profileChangesPicture(bytes)) colourFrom = profileName(meta.icc);
    } catch {
      // Exactly as it came, and said (personal metadata still removed for a cloud engine).
      const report: ArrivalReport = { unconvertedProfile: profileName(meta.icc) };
      if (options.forCloud && hasPersonalMetadata(kind, meta, bytes)) {
        return {
          bytes: withoutPersonalMetadata(kind, bytes),
          report: { ...report, metadataRemoved: true },
          changed: true,
        };
      }
      return unchanged(report);
    }
  }

  if (orientation || colourFrom || kind === 'heif') {
    // Turned upright and converted to sRGB from its profile; the copy carries no metadata.
    let pipeline = sharp(bytes, { animated: false }).rotate();
    if (colourFrom) pipeline = pipeline.toColourspace('srgb');
    const out =
      kind === 'png'
        ? { bytes: await pipeline.png().toBuffer() }
        : kind === 'webp'
          ? { bytes: await pipeline.webp({ quality: 95 }).toBuffer() }
          : {
              bytes: await pipeline.jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer(),
              ...(kind === 'heif' ? { mimeType: 'image/jpeg' } : {}),
            };
    return {
      bytes: out.bytes,
      ...(out.mimeType ? { mimeType: out.mimeType } : {}),
      report: {
        ...(orientation ? { turnedUpright: orientation } : {}),
        ...(colourFrom ? { colourFrom } : {}),
        ...(kind === 'heif' ? { formatFrom: 'HEIF' as const } : {}),
        ...(options.forCloud && hasPersonalMetadata(kind, meta, bytes)
          ? { metadataRemoved: true }
          : {}),
      },
      changed: true,
    };
  }

  if (options.forCloud && hasPersonalMetadata(kind, meta, bytes)) {
    return {
      bytes: withoutPersonalMetadata(kind, bytes),
      report: { metadataRemoved: true },
      changed: true,
    };
  }
  return unchanged();
}

/**
 * A still picture stored sideways with an orientation tag, turned upright — its colour profile
 * and everything else left for the arrival gate (only the turn). Anything else as it came. For
 * the server's shared readers (shot-fetch.ts, picture-io-server.ts), so no step that reads a
 * picture by its address — a crop, a size, a check — sees it sideways.
 */
export async function uprightStill(bytes: Buffer): Promise<Buffer> {
  const kind = stillPictureKind(bytes);
  if (!kind || kind === 'heif') return bytes;
  const meta = await sharp(bytes, { animated: false })
    .metadata()
    .catch(() => null);
  if (!meta || (meta.pages ?? 1) > 1 || !meta.orientation || meta.orientation < 2) return bytes;
  const turned = sharp(bytes, { animated: false }).rotate().keepIccProfile();
  return kind === 'png'
    ? turned.png().toBuffer()
    : kind === 'webp'
      ? turned.webp({ quality: 95 }).toBuffer()
      : turned.jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer();
}

/** A picture's key: its bytes' hash (the original's and the working copy's are both kept). */
export function pictureKey(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
