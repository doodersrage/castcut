/**
 * A colour chart through every path a picture takes to a finished film (film-colour.ts): stills,
 * animated WebP clips, H3 / LTX clips (Rec. 709, tagged as ComfyUI's SaveVideo writes them),
 * Castcut's own untagged clips, a film mixing all of them, a look, a LUT, the ProRes master and
 * both editor exports. Each output must say Rec. 709 limited in the file, and read as Rec. 709
 * (what browsers and editors assume for HD) it must come back within the stated tolerance.
 *
 * Errors are in 0–255 levels: the largest channel difference per patch, averaged over the 24
 * patches ("mean") and the worst patch ("worst").
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { lookMatrix } from './cut-look';
import { parseCubeLut, storeLut } from './cut-lut';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}

const W = 1280;
const H = 720;
/** ColorChecker patches, sRGB 8-bit. */
const PATCHES: Array<[string, [number, number, number]]> = [
  ['dark skin', [115, 82, 68]], ['light skin', [194, 150, 130]], ['blue sky', [98, 122, 157]],
  ['foliage', [87, 108, 67]], ['blue flower', [133, 128, 177]], ['bluish green', [103, 189, 170]],
  ['orange', [214, 126, 44]], ['purplish blue', [80, 91, 166]], ['moderate red', [193, 90, 99]],
  ['purple', [94, 60, 108]], ['yellow green', [157, 188, 64]], ['orange yellow', [224, 163, 46]],
  ['blue', [56, 61, 150]], ['green', [70, 148, 73]], ['red', [175, 54, 60]],
  ['yellow', [231, 199, 31]], ['magenta', [187, 86, 149]], ['cyan', [8, 133, 161]],
  ['white', [243, 243, 242]], ['neutral 8', [200, 200, 200]], ['neutral 6.5', [160, 160, 160]],
  ['neutral 5', [122, 122, 121]], ['neutral 3.5', [85, 85, 85]], ['black 2', [52, 52, 52]],
];
/** Black, the limited-range ends and white (bottom right). */
const EXTREMES = [0, 16, 235, 255];

function chartPixels(): Buffer {
  const raw = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let rgb: readonly number[];
      if (y < 600) rgb = PATCHES[Math.floor(y / 150) * 6 + Math.min(5, Math.floor(x / 213))]![1];
      else if (x < 640) rgb = Array(3).fill(Math.round((x / 639) * 255));
      else rgb = Array(3).fill(EXTREMES[Math.min(3, Math.floor((x - 640) / 160))]!);
      raw.set(rgb, (y * W + x) * 3);
    }
  }
  return raw;
}

type Read = { mean: number; worst: number; extremes: number[] };

/** Patch errors of an RGB frame against what was expected of each source colour. */
function score(frame: Buffer, expect: (rgb: readonly number[]) => readonly number[]): Read {
  const at = (cx: number, cy: number) => {
    const sum = [0, 0, 0];
    for (let y = cy - 10; y < cy + 10; y += 1)
      for (let x = cx - 10; x < cx + 10; x += 1)
        for (let c = 0; c < 3; c += 1) sum[c]! += frame[(y * W + x) * 3 + c]!;
    return sum.map(v => v / 400);
  };
  const errors = PATCHES.map(([, rgb], i) => {
    const got = at((i % 6) * 213 + 106, Math.floor(i / 6) * 150 + 75);
    const want = expect(rgb);
    return Math.max(...[0, 1, 2].map(c => Math.abs(got[c]! - want[c]!)));
  });
  const extremes = EXTREMES.map((v, k) => {
    const got = at(640 + k * 160 + 80, 660);
    const want = expect([v, v, v]);
    return Math.max(...[0, 1, 2].map(c => Math.abs(got[c]! - want[c]!)));
  });
  return {
    mean: errors.reduce((a, b) => a + b, 0) / errors.length,
    worst: Math.max(...errors),
    extremes,
  };
}

/** One frame as RGB, read as Rec. 709 limited (what browsers and editors assume for HD). */
function frameAs709(file: string, atSec: number): Buffer {
  return execFileSync('ffmpeg', [
    '-v', 'error', '-ss', atSec.toFixed(2), '-i', file, '-frames:v', '1',
    '-vf', 'scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int,format=rgb24',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { maxBuffer: 64 * 1024 * 1024 });
}

/** One frame as RGB, read as the file's own tags say. */
function frameAsTagged(file: string, atSec: number): Buffer {
  return execFileSync('ffmpeg', [
    '-v', 'error', '-ss', atSec.toFixed(2), '-i', file, '-frames:v', '1',
    '-vf', 'scale=flags=accurate_rnd+full_chroma_int,format=rgb24',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { maxBuffer: 64 * 1024 * 1024 });
}

function tags(file: string): Record<string, string> {
  const out = execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=pix_fmt,color_space,color_primaries,color_transfer,color_range',
    '-of', 'json', file,
  ]).toString();
  return (JSON.parse(out) as { streams: Array<Record<string, string>> }).streams[0]!;
}

const REC709 = {
  color_space: 'bt709',
  color_primaries: 'bt709',
  color_transfer: 'bt709',
  color_range: 'tv',
};

function assertRec709(file: string, pixFmt = 'yuv420p') {
  const t = tags(file);
  assert.equal(t.pix_fmt, pixFmt, `${path.basename(file)} pixel format`);
  for (const [key, value] of Object.entries(REC709)) {
    assert.equal(t[key], value, `${path.basename(file)} ${key}`);
  }
}

/** Within tolerance, with the numbers in the message. */
function assertWithin(label: string, read: Read, tolerance: { mean: number; worst: number; ends: number }) {
  const said = `${label}: mean ${read.mean.toFixed(2)}, worst ${read.worst.toFixed(1)}, ends ${read.extremes.map(v => v.toFixed(1)).join('/')}`;
  assert.ok(read.mean <= tolerance.mean, said);
  assert.ok(read.worst <= tolerance.worst, said);
  assert.ok(Math.max(...read.extremes) <= tolerance.ends, said);
}

/** The straight paths: one 8-bit 4:2:0 H.264 encode of an exact source. */
const STRAIGHT = { mean: 1.5, worst: 3, ends: 1.5 };
const same = (rgb: readonly number[]) => rgb;

describe('film colour: a chart through every path', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-colour-'));
  const saved = { data: process.env.PROMPT_DATA_DIR, gb: process.env.CASTCUT_FILM_CACHE_GB };
  const file = (name: string) => path.join(root, name);
  const dataUrl = (name: string, mime: string) =>
    `data:${mime};base64,${readFileSync(file(name)).toString('base64')}`;
  let still: { title: string; kind: 'still'; url: string; holdSec: number; motion: 'none' };
  const clipOf = (name: string, mime: string, title: string) => ({
    title,
    kind: 'clip' as const,
    url: dataUrl(name, mime),
    holdSec: 1,
  });
  const base = { resolution: '720p' as const, crossfadeSec: 0, clipSound: false };

  before(async () => {
    process.env.PROMPT_DATA_DIR = path.join(root, 'data');
    process.env.CASTCUT_FILM_CACHE_GB = '0';
    const raw = chartPixels();
    const png = await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
    writeFileSync(file('chart.png'), png);
    still = { title: 'chart', kind: 'still', url: dataUrl('chart.png', 'image/png'), holdSec: 1, motion: 'none' };
    // An animated WebP as WAN / LTX save it (lossy, q90): two frames, so it is animated.
    const second = Buffer.from(raw);
    second.fill(255, 0, 30);
    const strip = Buffer.concat([raw, second, raw, second]);
    writeFileSync(
      file('clip.webp'),
      await sharp(strip, { raw: { width: W, height: H * 4, channels: 3, pageHeight: H } as never })
        .webp({ quality: 90, loop: 0, delay: [250, 250, 250, 250] } as never)
        .toBuffer()
    );
    // A one-frame WebP clip: ffmpeg reads it as YUV, Rec. 601 (the case squeezed in mixed films).
    writeFileSync(file('still-clip.webp'), await sharp(png).webp({ quality: 90 }).toBuffer());
    // An H3 / LTX talking clip as ComfyUI's SaveVideo writes it: Rec. 709, tagged.
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-loop', '1', '-r', '24', '-t', '1', '-i', file('chart.png'),
      '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
      '-c:v', 'libx264', '-crf', '12', '-colorspace', 'bt709', '-color_primaries', 'bt709',
      '-color_trc', 'iec61966-2-1', '-color_range', 'tv', file('h3.mp4'),
    ]);
    // One of Castcut's own clip encodes: ffmpeg's defaults — Rec. 601, untagged.
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-loop', '1', '-r', '24', '-t', '1', '-i', file('chart.png'),
      '-vf', 'scale=out_color_matrix=bt601:out_range=tv,format=yuv420p',
      '-c:v', 'libx264', '-crf', '12', file('untagged.mp4'),
    ]);
  });
  after(() => {
    for (const [key, value] of [
      ['PROMPT_DATA_DIR', saved.data],
      ['CASTCUT_FILM_CACHE_GB', saved.gb],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  const encode = async (name: string, shots: unknown[], options: Record<string, unknown> = {}) => {
    const { encodeFilmPlaylistServer } = await import('./server-encode');
    const result = await encodeFilmPlaylistServer(shots as never, { ...base, ...options } as never);
    writeFileSync(file(name), result.buffer);
    return file(name);
  };

  it('stills, WebP clips, H3 clips and untagged clips each make the same Rec. 709 film', async () => {
    const films = {
      stills: await encode('stills.mp4', [still]),
      webp: await encode('webp.mp4', [clipOf('clip.webp', 'image/webp', 'webp')]),
      webpStill: await encode('webp-still.mp4', [clipOf('still-clip.webp', 'image/webp', 'w1')]),
      h3: await encode('h3-film.mp4', [clipOf('h3.mp4', 'video/mp4', 'h3')]),
      untagged: await encode('untagged-film.mp4', [clipOf('untagged.mp4', 'video/mp4', 'u')]),
    };
    for (const [name, film] of Object.entries(films)) {
      assertRec709(film);
      // A WebP clip passes through WebP's own lossy coding first.
      const tolerance = name.startsWith('webp') ? { mean: 2, worst: 4, ends: 2 } : STRAIGHT;
      assertWithin(name, score(frameAs709(film, 0.5), same), tolerance);
    }
  });

  it('a Display P3 photo (JPEG or PNG) comes out as it looks: its profile applied, not ignored', async () => {
    // A phone photo: the chart saved with a Display P3 profile, so its stored numbers are P3's.
    const raw = chartPixels();
    const asP3 = sharp(raw, { raw: { width: W, height: H, channels: 3 } }).withIccProfile('p3');
    writeFileSync(file('p3.jpg'), await asP3.clone().jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer());
    writeFileSync(file('p3.png'), await asP3.clone().png().toBuffer());
    // What a reader that ignores the profile would show: the stored P3 numbers as if sRGB.
    const stored = await sharp(readFileSync(file('p3.png'))).keepIccProfile().raw().toBuffer();
    const storedAt = (i: number) => {
      const x = (i % 6) * 213 + 106;
      const y = Math.floor(i / 6) * 150 + 75;
      return [0, 1, 2].map(c => stored[(y * W + x) * 3 + c]!);
    };
    for (const [name, mime] of [
      ['p3.jpg', 'image/jpeg'],
      ['p3.png', 'image/png'],
    ] as const) {
      const film = await encode(`${name}.mp4`, [{ ...still, title: name, url: dataUrl(name, mime) }]);
      assertRec709(film);
      const frame = frameAs709(film, 0.5);
      // What a colour-managed viewer shows for this very file (its profile applied, as sharp /
      // lcms does): the JPEG's own coding has already moved a patch or two (cyan by 6 in P3), so
      // the film is held to the file, not to the chart it was made from.
      const viewed = await sharp(readFileSync(file(name))).toColourspace('srgb').raw().toBuffer();
      const viewedAt = new Map(
        PATCHES.map(([, rgb], i) => {
          const at = (Math.floor(i / 6) * 150 + 75) * W + (i % 6) * 213 + 106;
          return [rgb.join(','), [0, 1, 2].map(c => viewed[at * 3 + c]!)] as const;
        })
      );
      assertWithin(name, score(frame, rgb => viewedAt.get(rgb.join(',')) ?? rgb), STRAIGHT);
      // And not the stored numbers: read as sRGB, the saturated patches are well off.
      let worstIgnored = 0;
      PATCHES.forEach((_, i) => {
        const x = (i % 6) * 213 + 106;
        const y = Math.floor(i / 6) * 150 + 75;
        const got = [0, 1, 2].map(c => frame[(y * W + x) * 3 + c]!);
        worstIgnored = Math.max(worstIgnored, ...[0, 1, 2].map(c => Math.abs(got[c]! - storedAt(i)[c]!)));
      });
      assert.ok(worstIgnored > 8, `${name}: the film shows the P3 numbers as sRGB (worst ${worstIgnored})`);
    }
  });

  it('a film mixing them: every shot in the same standard, none squeezed', async () => {
    const mixed = await encode('mixed.mp4', [
      still,
      clipOf('h3.mp4', 'video/mp4', 'h3'),
      clipOf('clip.webp', 'image/webp', 'webp'),
      clipOf('still-clip.webp', 'image/webp', 'w1'),
      clipOf('untagged.mp4', 'video/mp4', 'u'),
    ]);
    assertRec709(mixed);
    const alone = score(frameAs709(file('stills.mp4'), 0.5), same);
    for (const [k, label] of ['still', 'h3', 'webp', 'webp one frame', 'untagged'].entries()) {
      const read = score(frameAs709(mixed, k + 0.5), same);
      const tolerance = label.startsWith('webp') ? { mean: 2, worst: 4, ends: 2 } : STRAIGHT;
      assertWithin(`mixed: ${label}`, read, tolerance);
    }
    // The still reads the same in a mixed film as in a film of stills.
    assert.ok(Math.abs(score(frameAs709(mixed, 0.5), same).mean - alone.mean) <= 0.5);
  });

  it('a look matches the monitor: no black lifted or white clipped beyond what it shows', async () => {
    const film = await encode('warm.mp4', [still], { look: 'warm', lookStrength: 1 });
    assertRec709(film);
    const m = lookMatrix('warm', 1);
    // The monitor: the matrix on the sRGB values, clipped once (SVG feColorMatrix).
    const monitor = (rgb: readonly number[]) =>
      [0, 1, 2].map(row =>
        Math.min(
          255,
          Math.max(
            0,
            (m[row * 4]! * rgb[0]! + m[row * 4 + 1]! * rgb[1]! + m[row * 4 + 2]! * rgb[2]!) +
              m[row * 4 + 3]! * 255
          )
        )
      );
    assertWithin('warm look vs the monitor', score(frameAs709(film, 0.5), monitor), STRAIGHT);
  });

  it('a LUT that changes nothing comes back within 1 level; a LUT is applied as written', async () => {
    const cube = (fn: (r: number, g: number, b: number) => number[]) => {
      const lines = ['LUT_3D_SIZE 17'];
      for (let b = 0; b < 17; b += 1)
        for (let g = 0; g < 17; g += 1)
          for (let r = 0; r < 17; r += 1) lines.push(fn(r / 16, g / 16, b / 16).join(' '));
      const lut = parseCubeLut(lines.join('\n'));
      assert.ok(!('error' in lut));
      return lut;
    };
    const identity = await encode('lut-identity.mp4', [still], {
      lut: storeLut('identity.cube', cube((r, g, b) => [r, g, b])),
    });
    assertRec709(identity);
    // Against the same film without a LUT: what the LUT path itself costs.
    const plain = frameAs709(file('stills.mp4'), 0.5);
    const withLut = frameAs709(identity, 0.5);
    assertWithin(
      'identity LUT vs no LUT',
      score(withLut, rgb => {
        // Each patch as the plain film shows it.
        const i = PATCHES.findIndex(([, p]) => p === rgb);
        const at = (cx: number, cy: number) => {
          const sum = [0, 0, 0];
          for (let y = cy - 10; y < cy + 10; y += 1)
            for (let x = cx - 10; x < cx + 10; x += 1)
              for (let c = 0; c < 3; c += 1) sum[c]! += plain[(y * W + x) * 3 + c]!;
          return sum.map(v => v / 400);
        };
        if (i >= 0) return at((i % 6) * 213 + 106, Math.floor(i / 6) * 150 + 75);
        const k = EXTREMES.indexOf(rgb[0]!);
        return at(640 + k * 160 + 80, 660);
      }),
      { mean: 1, worst: 1, ends: 1 }
    );
    // A darkening LUT: every value × 0.8.
    const darker = await encode('lut-darker.mp4', [still], {
      lut: storeLut('darker.cube', cube((r, g, b) => [r * 0.8, g * 0.8, b * 0.8])),
    });
    assertWithin('×0.8 LUT', score(frameAs709(darker, 0.5), rgb => rgb.map(v => v * 0.8)), STRAIGHT);
  });

  it('the ProRes master is 10-bit 4:2:2 Rec. 709 throughout', async () => {
    const master = await encode('master.mov', [still], { master: true });
    assertRec709(master, 'yuv422p10le');
    assertWithin('master', score(frameAs709(master, 0.5), same), { mean: 0.75, worst: 1.5, ends: 1 });
    // The grey ramp keeps every one of its 256 levels (an 8-bit picture inside kept about 220).
    const grey = execFileSync('ffmpeg', [
      '-v', 'error', '-ss', '0.5', '-i', master, '-frames:v', '1',
      '-f', 'rawvideo', '-pix_fmt', 'gray16le', '-',
    ], { maxBuffer: 64 * 1024 * 1024 });
    const levels = new Set<number>();
    for (let x = 0; x < 640; x += 1) levels.add(grey.readUInt16LE((660 * W + x) * 2));
    assert.ok(levels.size >= 256, `ramp levels ${levels.size}`);
  });

  it('export for an editor (Re-cut): clips in Rec. 709, tagged; the FCPXML says so', async () => {
    const { buildFilmNleExport } = await import('../film/nle-export-server');
    const result = await buildFilmNleExport({
      recipe: {
        version: 1,
        resolution: '720p',
        shots: [still, clipOf('clip.webp', 'image/webp', 'webp'), clipOf('untagged.mp4', 'video/mp4', 'u'), clipOf('h3.mp4', 'video/mp4', 'h3')],
      } as never,
      name: 'chart',
    });
    const out = file('nle');
    execFileSync('unzip', ['-o', '-q', result.zipPath, '-d', out]);
    const media = (name: string) => {
      const dir = readdirSync(out, { recursive: true }) as string[];
      return path.join(out, dir.find(entry => entry.endsWith(name))!);
    };
    for (const name of ['02-webp.mp4', '03-u.mp4', '04-h3.mp4']) {
      assertRec709(media(name));
      assertWithin(`Re-cut export ${name}`, score(frameAs709(media(name), 0.1), same), name.includes('webp') ? { mean: 2, worst: 4, ends: 2 } : STRAIGHT);
    }
    const xml = readFileSync(media('timeline.fcpxml'), 'utf8');
    assert.match(xml, /colorSpace="1-1-1 \(Rec\. 709\)"/);
  });

  it('export for an editor (Cut): WebP clips Rec. 709; untagged clips say what they are', async () => {
    const { packCutProject } = await import('./cut-project-export-server');
    const project = await packCutProject({
      name: 'chart',
      width: W,
      height: H,
      shots: [
        { ...still, fromSec: 0, durSec: 1 },
        { ...clipOf('clip.webp', 'image/webp', 'webp'), fromSec: 0, durSec: 1 },
        { ...clipOf('untagged.mp4', 'video/mp4', 'u'), fromSec: 0, durSec: 1 },
        { ...clipOf('h3.mp4', 'video/mp4', 'h3'), fromSec: 0, durSec: 1 },
      ],
    });
    const out = file('project');
    execFileSync('unzip', ['-o', '-q', project.zipPath, '-d', out]);
    await project.cleanup();
    const media = (needle: string) => {
      const dir = readdirSync(path.join(out, 'media'));
      return path.join(out, 'media', dir.find(entry => entry.includes(needle))!);
    };
    // The WebP clip, made an MP4: Rec. 709, tagged.
    assertRec709(media('webp'));
    assertWithin('Cut export webp', score(frameAs709(media('webp'), 0.1), same), { mean: 2, worst: 4, ends: 2 });
    // The untagged clip, handed over as it is with its tags written in: read as tagged.
    const u = tags(media('-u.'));
    // Rec. 601: ffprobe names the matrix bt470bg or smpte170m (the same coefficients).
    assert.ok(['smpte170m', 'bt470bg'].includes(u.color_space!), u.color_space);
    assert.equal(u.color_range, 'tv');
    assertWithin('Cut export untagged, as tagged', score(frameAsTagged(media('-u.'), 0.1), same), STRAIGHT);
    // The H3 clip, as it came.
    assert.equal(tags(media('-h3.')).color_space, 'bt709');
    const xml = readFileSync(path.join(out, 'timeline.fcpxml'), 'utf8');
    assert.match(xml, /colorSpace="1-1-1 \(Rec\. 709\)"/);
  });
});
