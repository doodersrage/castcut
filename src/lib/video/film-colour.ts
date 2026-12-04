/**
 * The film's colour standard and every conversion into and out of it (measured 2026-12-03,
 * stage1/4-colour-*.md).
 *
 * - Every finished film is Rec. 709, limited range, and says so in the file: the matrix, the
 *   primaries, the transfer and the range are tagged, whatever shots it holds. Before this, the
 *   standard came from ffmpeg's defaults and from whichever inputs the film had: stills and WebP
 *   clips made untagged Rec. 601 films that browsers showed as Rec. 709 (up to 13 levels off).
 * - Each input is read as it was made: a picture as sRGB; an MP4 as its tags say (H3 and LTX
 *   clips are Rec. 709, tagged); an untagged video as Rec. 601 limited — ffmpeg's default, which
 *   is how Castcut's own clip tools and every animated WebP (WebP's standard) were written.
 * - Between the two, each shot is worked on in 16-bit RGB (gbrp16le): framing, the grade (look,
 *   shot match, hand grade and the film's LUT as one 3D LUT, see {@link bakeGradeCube}),
 *   titles and joins. One conversion to Rec. 709 at the end.
 */
import { sampleLut, type CubeLut } from './cut-lut';
import type { ColourMatrix } from './cut-look';

/** What each shot is worked on in: 16-bit planar RGB (scale, pad, crop, lut3d, drawtext, xfade). */
export const FILM_WORK_FORMAT = 'gbrp16le';

/** What a picture with a still move is worked on in (zoompan takes 8-bit RGB; a still is 8-bit). */
export const FILM_STILL_MOVE_FORMAT = 'gbrp';

/** How an input's pixels are coded. `rgb`: a picture (no matrix). */
export type InputColour = { matrix: 'rgb' | 'bt709' | 'bt601' | 'bt2020'; range: 'tv' | 'pc' };

/** What ffprobe says about an input's first video stream. */
export type ProbedColour = {
  pix_fmt?: string;
  color_space?: string;
  color_range?: string;
};

/**
 * The first video stream's pixel format and colour from ffmpeg's own report (`ffmpeg -i`), so no
 * ffprobe is needed: "Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709/bt709/bt709,
 * progressive), …". A real animated WebP reads as "webp_anim, argb": libwebp has already turned
 * it into RGB (applying WebP's Rec. 601).
 */
export function probedColourFromFfmpegReport(report: string): ProbedColour | null {
  const line = report.split('\n').find(text => /Stream #\d+:\d+.*: Video: /.test(text));
  if (!line) return null;
  const after = line.slice(line.indexOf('Video: ') + 7);
  const match = /^(?:[^,(]|\([^)]*\))+,\s*([0-9a-z_]+)(?:\(([^)]*)\))?/i.exec(after);
  if (!match) return null;
  const probe: ProbedColour = { pix_fmt: match[1]!.toLowerCase() };
  for (const token of (match[2] ?? '').split(',').map(part => part.trim().toLowerCase())) {
    if (token === 'tv' || token === 'pc') probe.color_range = token;
    else if (
      /^[a-z0-9-]+(\/[a-z0-9-]+){0,2}$/.test(token) &&
      !/^(progressive|top|bottom|tt|bb|tb|bt)$/.test(token)
    ) {
      const space = token.split('/')[0]!;
      if (space !== 'unknown' && space !== 'gbr') probe.color_space = space;
    }
  }
  return probe;
}

const RGB_FORMATS =
  /^(rgb|bgr|argb|abgr|rgba|bgra|gbr|pal8|gray|ya8|ya16|monob|monow|0rgb|0bgr|rgb0|bgr0|x2rgb|x2bgr)/;

/**
 * How to read an input, as measured: pictures are RGB; a video's matrix and range are its tags
 * when it has them, else Rec. 601 limited (or full for a JPEG-style `yuvj` format).
 */
export function inputColourOf(probe: ProbedColour | null | undefined): InputColour {
  const pixFmt = String(probe?.pix_fmt ?? '').toLowerCase();
  if (!pixFmt || RGB_FORMATS.test(pixFmt)) return { matrix: 'rgb', range: 'pc' };
  const space = String(probe?.color_space ?? '').toLowerCase();
  const matrix: InputColour['matrix'] =
    space === 'bt709'
      ? 'bt709'
      : space.startsWith('bt2020')
        ? 'bt2020'
        : // bt470bg, smpte170m, unknown or unset: Rec. 601.
          'bt601';
  const tagged = String(probe?.color_range ?? '').toLowerCase();
  const range: InputColour['range'] =
    tagged === 'pc' || tagged === 'jpeg' || (!tagged && pixFmt.startsWith('yuvj')) ? 'pc' : 'tv';
  return { matrix, range };
}

const SWS_FLAGS = 'accurate_rnd+full_chroma_int+full_chroma_inp';

/**
 * The input's pixels into the working RGB format, its matrix and range stated (never left to the
 * frame's tags or ffmpeg's defaults). Same size: framing comes after.
 */
export function toWorkFilter(colour: InputColour, format: string = FILM_WORK_FORMAT): string {
  if (colour.matrix === 'rgb') return `format=${format}`;
  return (
    `scale=in_color_matrix=${colour.matrix}:in_range=${colour.range}:out_range=pc:flags=${SWS_FLAGS},` +
    `format=${format}`
  );
}

/** The finished picture's pixel format: 8-bit 4:2:0 for H.264, 10-bit 4:2:2 for the ProRes master. */
export function filmOutputPixFmt(master: boolean): 'yuv420p' | 'yuv422p10le' {
  return master ? 'yuv422p10le' : 'yuv420p';
}

/** The one conversion out of the working RGB: Rec. 709, limited range, tagged on the frames. */
export function toRec709Filter(pixFmt: string): string {
  return (
    `scale=out_color_matrix=bt709:out_range=tv:flags=${SWS_FLAGS},format=${pixFmt},` +
    'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv'
  );
}

/** Encoder arguments that write Rec. 709 limited into the file (H.264 VUI, the MOV colr atom). */
export const REC709_OUTPUT_ARGS = [
  '-colorspace',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
  '-color_range',
  'tv',
] as const;

/**
 * An RGB picture with alpha (a logo) laid over the finished Rec. 709 picture: converted the same
 * way, so its colours aren't read through ffmpeg's default matrix.
 */
export function overlayToRec709Filter(master: boolean): string {
  return `scale=out_color_matrix=bt709:out_range=tv:flags=${SWS_FLAGS},format=${master ? 'yuva422p10le' : 'yuva420p'}`;
}

/** The overlay filter's `format` for the finished picture. */
export function overlayFormatFor(master: boolean): string {
  return master ? 'yuv422p10' : 'yuv420';
}

/** The cube's size when a grade is baked (exact for a matrix away from clipping). */
export const BAKED_CUBE_SIZE = 33;

function applyMatrix(m: ColourMatrix, rgb: readonly number[]): [number, number, number] {
  const out = [0, 1, 2].map(row =>
    Math.min(
      1,
      Math.max(
        0,
        m[row * 4]! * rgb[0]! +
          m[row * 4 + 1]! * rgb[1]! +
          m[row * 4 + 2]! * rgb[2]! +
          m[row * 4 + 3]!
      )
    )
  );
  return out as [number, number, number];
}

/**
 * A shot's whole grade as one .cube: its matrix (look, shot match and hand grade; cut-look.ts),
 * clipped once at the end as the monitor's SVG filter clips, then the film's LUT. The 3D LUT is
 * applied in 16 bits (ffmpeg lut3d, tetrahedral), so the grade is one step at high precision —
 * not a colour mixer clipping between its parts and an offset added after. Null: nothing to do.
 */
export function bakeGradeCube(
  matrix: ColourMatrix | null,
  lut: CubeLut | null,
  isIdentity: (m: ColourMatrix) => boolean
): string | null {
  const hasMatrix = Boolean(matrix && !isIdentity(matrix));
  if (!hasMatrix && !lut) return null;
  // The film's LUT alone: its own points, unchanged.
  const size = !hasMatrix && lut ? lut.size : BAKED_CUBE_SIZE;
  const lines = ['# Castcut shot grade', `LUT_3D_SIZE ${size}`];
  const n = size - 1;
  const f = (v: number) => (Math.round(v * 1e6) / 1e6).toFixed(6);
  for (let b = 0; b <= n; b += 1) {
    for (let g = 0; g <= n; g += 1) {
      for (let r = 0; r <= n; r += 1) {
        let rgb: number[] = [r / n, g / n, b / n];
        if (!hasMatrix && lut) {
          const at = ((b * lut.size + g) * lut.size + r) * 3;
          rgb = [lut.data[at]!, lut.data[at + 1]!, lut.data[at + 2]!];
        } else {
          if (hasMatrix) rgb = applyMatrix(matrix!, rgb);
          if (lut) rgb = sampleLut(lut, rgb as [number, number, number]);
        }
        lines.push(rgb.map(v => f(Math.min(1, Math.max(0, v)))).join(' '));
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * A clip for an editor or a monitor (one conversion, read as it was made): sized, Rec. 709 limited,
 * tagged on the frames. Pair with {@link REC709_OUTPUT_ARGS} on the encoder.
 */
export function clipToRec709Filter(
  colour: InputColour,
  size = 'trunc(iw/2)*2:trunc(ih/2)*2'
): string {
  const from =
    colour.matrix === 'rgb' ? '' : `:in_color_matrix=${colour.matrix}:in_range=${colour.range}`;
  return (
    `scale=${size}${from}:out_color_matrix=bt709:out_range=tv:flags=${SWS_FLAGS},format=yuv420p,` +
    'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv'
  );
}

/**
 * An untagged H.264 clip handed to an editor as it is: its tags written in without re-encoding
 * (h264_metadata), so an editor reads it as it was made — Rec. 601 matrix, limited range — instead
 * of assuming Rec. 709 for HD. Null when the clip already says what it is.
 */
export function tagUntaggedH264Args(probe: ProbedColour | null): string[] | null {
  if (!probe || probe.color_space) return null;
  const pixFmt = String(probe.pix_fmt ?? '');
  if (!/^yuv/.test(pixFmt)) return null;
  const full = pixFmt.startsWith('yuvj') || probe.color_range === 'pc';
  return [
    '-bsf:v',
    // 6 = SMPTE 170M (Rec. 601) matrix; primaries and transfer 1 = Rec. 709 / sRGB pictures.
    `h264_metadata=matrix_coefficients=6:colour_primaries=1:transfer_characteristics=1:video_full_range_flag=${full ? 1 : 0}`,
  ];
}

/** FCPXML's name for the timeline's colour space. */
export const FCPXML_COLOR_SPACE = '1-1-1 (Rec. 709)';
