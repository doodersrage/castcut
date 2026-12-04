import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bakeGradeCube,
  inputColourOf,
  probedColourFromFfmpegReport,
  toRec709Filter,
  toWorkFilter,
} from './film-colour';
import { isIdentityMatrix } from './cut-look';
import { parseCubeLut } from './cut-lut';

const banner = (video: string) => `Input #0, x\n  Stream #0:0[0x1](und): Video: ${video}\n`;

describe('film colour: reading each input as it was made', () => {
  it('reads the colour from ffmpeg’s report, as the engines’ files have it', () => {
    const cases: Array<[string, ReturnType<typeof inputColourOf>]> = [
      // A still (ComfyUI SaveImage)
      ['png, rgb24(pc, gbr/unknown/unknown), 1280x720', { matrix: 'rgb', range: 'pc' }],
      // H3 / LTX talking (ComfyUI SaveVideo): Rec. 709, tagged
      [
        'h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709/bt709/iec61966-2-1, progressive), 1280x720',
        { matrix: 'bt709', range: 'tv' },
      ],
      // An animated WebP (WAN, LTX silent): libwebp has made it RGB
      ['webp_anim, argb, 768x448, 24.42 fps', { matrix: 'rgb', range: 'pc' }],
      // A single-frame WebP: WebP's own Rec. 601
      ['webp, yuv420p(tv, bt470bg/unknown/unknown), 1280x720', { matrix: 'bt601', range: 'tv' }],
      // Castcut's own untagged clip encodes: ffmpeg's default, Rec. 601 limited
      ['h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1280x720', { matrix: 'bt601', range: 'tv' }],
      // A JPEG
      ['mjpeg (Baseline), yuvj444p(pc, bt470bg/unknown/unknown), 1280x720', { matrix: 'bt601', range: 'pc' }],
      ['mjpeg (Baseline), yuvj420p(progressive), 1280x720', { matrix: 'bt601', range: 'pc' }],
      // Fully tagged with one name
      ['h264 (High), yuv420p(tv, bt709, progressive), 1920x1080', { matrix: 'bt709', range: 'tv' }],
    ];
    for (const [video, expected] of cases) {
      assert.deepEqual(inputColourOf(probedColourFromFfmpegReport(banner(video))), expected, video);
    }
  });

  it('no report: treated as a picture (no matrix)', () => {
    assert.equal(probedColourFromFfmpegReport('nothing here'), null);
    assert.deepEqual(inputColourOf(null), { matrix: 'rgb', range: 'pc' });
  });

  it('states the matrix and range on the way in and out', () => {
    assert.equal(toWorkFilter({ matrix: 'rgb', range: 'pc' }), 'format=gbrp16le');
    const into = toWorkFilter({ matrix: 'bt601', range: 'tv' });
    assert.match(into, /in_color_matrix=bt601:in_range=tv:out_range=pc/);
    assert.match(into, /format=gbrp16le$/);
    const out = toRec709Filter('yuv422p10le');
    assert.match(out, /out_color_matrix=bt709:out_range=tv/);
    assert.match(out, /format=yuv422p10le/);
    assert.match(out, /setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv/);
  });
});

describe('film colour: the grade as one 3D LUT', () => {
  const read = (text: string) => {
    const lut = parseCubeLut(text);
    assert.ok(!('error' in lut));
    return lut;
  };

  it('nothing to do: no cube', () => {
    assert.equal(bakeGradeCube(null, null, isIdentityMatrix), null);
    assert.equal(
      bakeGradeCube([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], null, isIdentityMatrix),
      null
    );
  });

  it('a film LUT alone is written back unchanged', () => {
    const lines = ['LUT_3D_SIZE 2'];
    for (let b = 0; b < 2; b += 1)
      for (let g = 0; g < 2; g += 1)
        for (let r = 0; r < 2; r += 1) lines.push(`${r * 0.9} ${g * 0.8 + 0.1} ${b}`);
    const lut = read(lines.join('\n'));
    const baked = read(bakeGradeCube(null, lut, isIdentityMatrix)!);
    assert.equal(baked.size, 2);
    for (let i = 0; i < lut.data.length; i += 1) assert.ok(Math.abs(baked.data[i]! - lut.data[i]!) < 1e-6);
  });

  it('a matrix with an offset is applied, then clipped once — as the monitor clips', () => {
    // Saturation up with a lift: a saturated red goes below 0 in green before the lift.
    const m = [1.3, -0.15, -0.15, 0.02, -0.15, 1.3, -0.15, 0.02, -0.15, -0.15, 1.3, 0.02];
    const baked = read(bakeGradeCube(m, null, isIdentityMatrix)!);
    const n = baked.size - 1;
    const at = (r: number, g: number, b: number) => {
      const i = ((b * baked.size + g) * baked.size + r) * 3;
      return [baked.data[i]!, baked.data[i + 1]!, baked.data[i + 2]!];
    };
    // Pure red: green = -0.15 + 0.02 → clipped to 0 once (a mixer then an offset gave 0.02).
    const red = at(n, 0, 0);
    assert.ok(Math.abs(red[0]! - 1) < 1e-6);
    assert.ok(red[1]! < 1e-6, `green ${red[1]}`);
    // Black: lifted by the offset, as the monitor shows it.
    assert.ok(Math.abs(at(0, 0, 0)[0]! - 0.02) < 1e-6);
  });
});
