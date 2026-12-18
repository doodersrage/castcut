import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isServerFilmEncodeAvailable,
  normalizeFilmCrossfadeSec,
  normalizeFilmResolution,
  resolveFfmpegBinary,
} from './server-encode';

describe('video-server-encode', () => {
  it('normalizes resolution presets', () => {
    assert.equal(normalizeFilmResolution('1080p'), '1080p');
    assert.equal(normalizeFilmResolution('720'), '720p');
    assert.equal(normalizeFilmResolution(''), '720p');
  });

  it('clamps crossfade seconds', () => {
    assert.equal(normalizeFilmCrossfadeSec(-1), 0);
    assert.equal(normalizeFilmCrossfadeSec(0.5), 0.5);
    assert.equal(normalizeFilmCrossfadeSec(9), 2);
  });

  it('detects system ffmpeg when installed', async () => {
    const bin = await resolveFfmpegBinary();
    const available = await isServerFilmEncodeAvailable();
    assert.equal(Boolean(bin), available);
  });
});

describe('narration in the cut', async () => {
  const { buildFilterComplex } = await import('./server-encode');
  it('delays each narration to its shot and mixes it with the lines, ducking the music', () => {
    const out = buildFilterComplex({
      shotCount: 3,
      kinds: ['still', 'still', 'still'],
      holdSecs: [3, 4, 3],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: true,
      speech: [false, false, false],
      narration: [{ input: 4, shot: 1 }],
    });
    assert.match(out.filter, /\[4:a\][^;]*adelay=3000:all=1\[n1\]/);
    assert.match(out.filter, /\[n1\]anull,aresample=async=1:first_pts=0,asetpts=N\/SR\/TB,apad=whole_dur=10\[speech\]/);
    assert.match(out.filter, /sidechaincompress/);
    assert.equal(out.audioLabel, 'aout');
  });
  it('makes a soundtrack from narration alone when there is no music', () => {
    const out = buildFilterComplex({
      shotCount: 2,
      kinds: ['still', 'still'],
      holdSecs: [3, 3],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      narration: [{ input: 2, shot: 0 }],
    });
    assert.equal(out.audioLabel, 'aout');
    assert.match(out.filter, /\[2:a\][^;]*adelay=0:all=1\[n0\]/);
  });
});

describe('clip speed, reverse and grade in the graph', () => {
  it('reads hold × speed of the file, slows with interpolated frames and paces the sound', async () => {
    const { buildFilterComplex } = await import('./server-encode');
    const graph = buildFilterComplex({
      shotCount: 2,
      kinds: ['clip', 'clip'],
      holdSecs: [4, 2],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      speech: [true, true],
      trimStarts: [0, 1],
      speeds: [0.5, 2],
      reverses: [true, false],
      grades: ["lut3d=file='/w/grade.cube':interp=tetrahedral", ''],
    });
    assert.match(graph.filter, /\[0:v\]trim=start=0\.000000:end=2\.000,setpts=PTS-STARTPTS,reverse,/);
    assert.match(graph.filter, /setpts=PTS\/0\.5,minterpolate=/);
    assert.match(graph.filter, /\[1:v\]trim=start=1\.000000:end=5\.000,/);
    // Paced in the clip's own coding, then read into the working RGB (film-colour.ts).
    assert.match(graph.filter, /setpts=PTS\/2,format=gbrp16le,scale=/);
    assert.match(graph.filter, /atrim=0:2,asetpts=PTS-STARTPTS,areverse,atempo=0\.5,/);
    assert.match(graph.filter, /atrim=1:5,asetpts=PTS-STARTPTS,atempo=2,/);
    assert.match(graph.filter, /lut3d=file='\/w\/grade\.cube'/);
  });
});

describe('music shaping, ambience and J / L cuts in the graph', () => {
  it('starts the music in, fades it, loops the ambience and widens a J / L clip window', async () => {
    const { buildFilterComplex } = await import('./server-encode');
    const graph = buildFilterComplex({
      shotCount: 2,
      kinds: ['clip', 'clip'],
      holdSecs: [3, 3],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: true,
      speech: [true, true],
      trimStarts: [0, 1.5],
      soundLeads: [0, 1],
      soundTails: [0.5, 0],
      sound: { musicStartSec: 2, musicFadeInSec: 2, musicFadeOutSec: 0 },
      ambienceInput: 3,
    });
    // Shot 2's sound starts 1 s early (from 0.5 s of its file), shot 1's runs 0.5 s on.
    assert.match(graph.filter, /\[1:a\][^;]*atrim=0\.5:4\.5,[^;]*adelay=2000:/);
    assert.match(graph.filter, /\[0:a\][^;]*atrim=0:3\.5,/);
    assert.match(graph.filter, /\[2:a\][^;]*atrim=2:8,[^;]*afade=t=in:st=0:d=2/);
    assert.match(graph.filter, /\[3:a\][^;]*volume=0\.35/);
    assert.equal(graph.audioLabel, 'amix');
    assert.doesNotMatch(graph.filter, /afade=t=out:st=[\d.]+:d=(?!0\.008)/);
  });
});

describe('face-following reframe in the graph', () => {
  it('puts a reframed shot through its own crop instead of the centre crop', async () => {
    const { buildFilterComplex } = await import('./server-encode');
    const graph = buildFilterComplex({
      shotCount: 2,
      kinds: ['clip', 'clip'],
      holdSecs: [3, 3],
      width: 720,
      height: 1280,
      crossfadeSec: 0,
      hasAudioBed: false,
      reframes: ["scale=-2:1280,crop=720:1280:'min(iw-ow,max(0,iw*0.3))':0,setsar=1,fps=24,format=yuv420p", null],
    });
    assert.match(graph.filter, /\[0:v\]format=gbrp16le,scale=-2:1280,crop=720:1280:'min\(iw-ow,max\(0,iw\*0\.3\)\)'/);
    assert.match(graph.filter, /\[1:v\]format=gbrp16le,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280/);
  });
});

// M6 D17: each clip's sound was read from the same input as its picture. The sound is mixed in
// parallel (adelay + amix), so every clip was read from the start and its decoded picture held
// until its turn — a 10-minute cut of 60 clips took 26 GB. Its own sound-only input fixes it.
describe('clip sound from its own input (M6 D17)', () => {
  it('reads a clip’s sound from the input given for it, its picture from its own', async () => {
    const { buildFilterComplex } = await import('./server-encode');
    const graph = buildFilterComplex({
      shotCount: 2,
      kinds: ['clip', 'clip'],
      holdSecs: [4, 4],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      speech: [true, true],
      clipAudioInputs: [2, 3],
    });
    assert.match(graph.filter, /\[2:a\][^;]*\[s0\]/);
    assert.match(graph.filter, /\[3:a\][^;]*\[s1\]/);
    assert.doesNotMatch(graph.filter, /\[[01]:a\]/);
    assert.match(graph.filter, /\[0:v\]/);
    // Without it, as before: the clip's own input.
    const before = buildFilterComplex({
      shotCount: 1,
      kinds: ['clip'],
      holdSecs: [4],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      speech: [true],
    });
    assert.match(before.filter, /\[0:a\][^;]*\[s0\]/);
  });
});

describe('a clip’s sound eases across a soft join (the flagship, 2026-11-16)', () => {
  it('fades over the crossfade into and out of it; a hard cut keeps its few milliseconds', async () => {
    const { buildFilterComplex } = await import('./server-encode');
    const graph = (crossfadeSec: number) =>
      buildFilterComplex({
        shotCount: 3,
        kinds: ['clip', 'clip', 'clip'],
        holdSecs: [4, 4, 4],
        width: 1280,
        height: 720,
        crossfadeSec,
        hasAudioBed: false,
        speech: [true, true, true],
      }).filter;
    const soft = graph(0.3);
    // The middle clip: in over the join before it, out over the one after.
    assert.match(soft, /\[1:a\][^;]*afade=t=in:st=0:d=0\.3,afade=t=out:st=3\.700:d=0\.3,/);
    assert.match(soft, /\[0:a\][^;]*afade=t=in:st=0:d=0\.008,afade=t=out:st=3\.700:d=0\.3,/);
    assert.match(graph(0), /\[1:a\][^;]*afade=t=in:st=0:d=0\.008,afade=t=out:st=3\.992:d=0\.008,/);
  });
});

describe('hard cuts among dips (2026-11-17)', () => {
  it('a hard cut before a dip comes back on the frame rate the dip’s xfade needs', async () => {
    const { buildFilterComplex } = await import('./server-encode');
    const { filter } = buildFilterComplex({
      shotCount: 3,
      kinds: ['clip', 'clip', 'clip'],
      holdSecs: [3, 3, 3],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      transitions: [undefined, undefined, { kind: 'black', sec: 1 }],
      hasAudioBed: false,
    });
    assert.match(filter, /concat=n=2:v=1:a=0,fps=24\[xf1\]/);
    assert.match(filter, /\[xf1\]\[v2\]xfade=transition=fadeblack/);
  });
});

describe('the lines start from 0, silence before the first (2026-11-17)', () => {
  it('a film opening on shots with nothing said: the speech mix is filled from the start', async () => {
    const { buildFilterComplex } = await import('./server-encode');
    const { filter } = buildFilterComplex({
      shotCount: 3,
      kinds: ['title', 'clip', 'clip'],
      holdSecs: [2.4, 5, 3],
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      speech: [false, false, true],
      text: [{ titleFile: null, subtitleFile: null }],
    } as never);
    // Without it the mix began at the first line (7.4 s) and a long film's join dropped the
    // offset: every line played seconds early.
    assert.match(filter, /aresample=async=1:first_pts=0,[^;]*\[speech\]/);
  });
});

describe('the film temp folder', () => {
  it('is made when it is not there, for a file written straight into it (fresh container)', async () => {
    const os = await import('node:os');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const { filmTempOsDir, readyFilmTempOsDir } = await import('./server-encode');
    const before = process.env.TMPDIR;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'castcut-temp-'));
    process.env.TMPDIR = tmp;
    try {
      const dir = filmTempOsDir();
      assert.equal(dir, path.join(tmp, 'prompt-studio-film'));
      await assert.rejects(fs.writeFile(path.join(dir, 'a.mp4'), 'x'), { code: 'ENOENT' });
      assert.equal(await readyFilmTempOsDir(), dir);
      await fs.writeFile(path.join(dir, 'a.mp4'), 'x');
      assert.equal(await readyFilmTempOsDir(), dir, 'and again when it is');
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
