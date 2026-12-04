import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import type { InputColour } from './film-colour';

/**
 * A film's inputs, read once (film-colour.ts reads each by `ffmpeg -i`, one process a file — on a
 * 60-still film most of the colour work's added time, measured 2026-12-04):
 *
 * - A PNG with no colour profile or colour chunks — every still the app rendered (ComfyUI's
 *   SaveImage writes none) — is sRGB by definition: no read.
 * - A picture with an embedded colour profile (a phone or camera photo: Display P3, Adobe RGB …)
 *   is converted to sRGB from its profile first. Read as sRGB it came out too dull (P3) — the
 *   film never looked at profiles before.
 * - Anything else (a JPEG or WebP with no profile, every video) is read as before.
 *
 * And each file's answer is kept by its bytes, so the Match-shots pass and a long film's pieces
 * reuse the first read.
 */

const SRGB: InputColour = { matrix: 'rgb', range: 'pc' };
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** PNG chunks that say a picture is in some colour space other than plain sRGB. */
const PNG_COLOUR_CHUNKS = new Set(['iCCP', 'cHRM', 'gAMA', 'cICP']);

/**
 * A PNG's chunks before its pixels: whether it is a PNG, and which colour chunks it has. Pure;
 * null for anything not a PNG.
 */
export function pngColourChunks(bytes: Buffer): Set<string> | null {
  if (bytes.length < 16 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const found = new Set<string>();
  let at = 8;
  while (at + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT' || type === 'IEND') break;
    if (PNG_COLOUR_CHUNKS.has(type)) found.add(type);
    at += 12 + length;
  }
  return found;
}

/** A PNG the film can take as sRGB without reading it: no profile, no colour chunks. */
export function isPlainSrgbPng(bytes: Buffer): boolean {
  const chunks = pngColourChunks(bytes);
  return chunks !== null && chunks.size === 0;
}

const reads = new Map<string, InputColour>();
const MAX_READS = 4000;

function contentKey(bytes: Buffer): string {
  return createHash('sha1').update(bytes).digest('hex');
}

/** What was read for these bytes before (this render or an earlier one), if anything. */
export function rememberedColour(key: string): InputColour | undefined {
  return reads.get(key);
}

export function rememberColour(key: string, colour: InputColour): void {
  if (reads.size >= MAX_READS) reads.delete(reads.keys().next().value!);
  reads.set(key, colour);
}

export type PreparedInput = {
  /** The file to use: the one given, or its sRGB copy when it carried a profile. */
  file: string;
  /** How it is coded, when known without `ffmpeg -i`; null: read it. */
  colour: InputColour | null;
  /** Its bytes' key, to keep what a read finds. */
  key: string;
};

/**
 * One input, before the film reads it: a still's profile applied, and anything already known
 * about these bytes returned without a read.
 */
export async function prepareInput(input: {
  file: string;
  bytes: Buffer;
  kind: 'still' | 'clip';
  workDir: string;
}): Promise<PreparedInput> {
  const key = contentKey(input.bytes);
  if (input.kind === 'still') {
    if (isPlainSrgbPng(input.bytes)) return { file: input.file, colour: SRGB, key };
    const meta = await sharp(input.bytes, { animated: false })
      .metadata()
      .catch(() => null);
    if (meta?.icc?.length) {
      // From its own profile to 16-bit sRGB (no profile left in the copy): nothing lost to
      // 8-bit rounding before the film's own 16-bit work.
      const out = path.join(
        /* turbopackIgnore: true */ input.workDir,
        `${path.basename(input.file).replace(/\.[^.]+$/, '')}-srgb.png`
      );
      const converted = await sharp(input.bytes, { animated: false })
        .rotate()
        .toColourspace('rgb16')
        .png({ compressionLevel: 1 })
        .toBuffer()
        .catch(() => null);
      if (converted) {
        await fs.writeFile(/* turbopackIgnore: true */ out, converted);
        return { file: out, colour: SRGB, key };
      }
    }
  }
  return { file: input.file, colour: rememberedColour(key) ?? null, key };
}
