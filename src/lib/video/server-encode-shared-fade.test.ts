/**
 * A film whose middle shot has a windowed, limited sound-only raise (a sigh sharing its clip with
 * a spoken reply, #307) keeps its closing fade (#328's listening check, 2026-12-15: 4 of 4 builds
 * ended at full level). The cause: adelay stamps the silence it pads with from its first input
 * frame, and the raise's limiter holds that frame back — the shot's sound went out with no
 * timestamps, then huge negative ones, and the film's closing afade never found its place.
 *
 * The real film build on three made-up clips: the delivered file's last 0.4 s must be faded, and
 * the shared shot's sound, as the film's graph builds it, must start at pts 0.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-shared-fade-'));
after(() => rmSync(root, { recursive: true, force: true }));
// The film build's work folder goes here too, not the checkout's data.
process.env.PROMPT_DATA_DIR = path.join(root, 'data');

/** A 4 s clip: a test picture over `sound` (an aevalsrc expression in t). */
function clip(name: string, sound: string): string {
  const file = path.join(root, `${name}.mp4`);
  execFileSync('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=4',
    '-f', 'lavfi', '-i', `aevalsrc=exprs='${sound}':s=48000:d=4`,
    '-map', '0:v', '-map', '1:a', '-ac', '2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-b:a', '192k', '-shortest', file,
  ]);
  return file;
}

const room = '0.0005*(random(0)-0.5)';
const tone = (amp: number, hz: number, from: number, to: number) =>
  `${amp}*sin(2*PI*${hz}*t)*between(t,${from},${to})`;
/** A sigh: a soft tone with sharp peaks, so its raise takes the peaks over the limiter's ceiling. */
const sigh = (from: number, to: number) =>
  `(0.03*sin(2*PI*180*t)+0.45*sin(2*PI*900*t)*lt(mod(t,0.1),0.004))*between(t,${from},${to})`;

/** The RMS level (dBFS) of a file's sound over [from, to) seconds, mono at 48 kHz. */
function levelDb(file: string, from: number, to: number): number {
  const pcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
  const a = Math.max(0, Math.round(from * 48000));
  const b = Math.min(samples.length, Math.round(to * 48000));
  let sum = 0;
  for (let i = a; i < b; i += 1) sum += samples[i]! * samples[i]!;
  return 10 * Math.log10(sum / Math.max(1, b - a) + 1e-12);
}

function durationSec(file: string): number {
  return Number(
    execFileSync('ffprobe', [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration',
      '-of', 'default=nw=1:nk=1', file,
    ])
      .toString()
      .trim()
  );
}

/** The closing fade (1 s): the last 0.4 s at least 6 dB under the same sound before the fade. */
function assertClosingFade(film: string): void {
  const end = durationSec(film);
  const held = levelDb(film, end - 2, end - 1.2);
  const tail = levelDb(film, end - 0.4, end);
  assert.ok(
    tail <= held - 6,
    `the film's last 0.4 s at ${tail.toFixed(1)} dB against ${held.toFixed(1)} dB before the fade`
  );
}

describe('a film with a windowed, limited raise on a middle shot', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const files = [
    clip('spoken', `${tone(0.5, 220, 0.3, 3.7)}+${room}`),
    // "Haaah... — Yes, I did.": the sigh 0.4–1.4 s, the reply 2.2–3.7 s.
    clip('shared', `${sigh(0.4, 1.4)}+${tone(0.5, 220, 2.2, 3.7)}+${room}`),
    // Sound to the very end, so a lost fade is plain in the last 0.4 s.
    clip('last', `${tone(0.5, 220, 0.1, 4)}+${room}`),
  ];
  const shots = [
    { title: 'One', kind: 'clip' as const, spoken: 'You came.' },
    { title: 'Two', kind: 'clip' as const, spoken: 'Haaah... — Yes, I did.' },
    { title: 'Three', kind: 'clip' as const, spoken: 'I knew you would.' },
  ].map((shot, i) => ({
    ...shot,
    url: `data:video/mp4;base64,${readFileSync(files[i]!).toString('base64')}`,
  }));

  it('keeps the closing fade, and the shared shot’s sound starts at pts 0', async () => {
    const { filmSoundLineRaises } = await import('../clip/sound-line-raise-server');
    const planned = await filmSoundLineRaises({
      ffmpeg: 'ffmpeg',
      shots,
      clipSound: true,
      fileOf: async i => files[i] ?? null,
    });
    const raise = planned.raises[1];
    assert.ok(
      raise?.raised && raise.window && raise.limitDbtp !== null,
      `the middle shot has a windowed, limited raise (${JSON.stringify(raise)})`
    );

    const { buildFilterComplex, encodeFilmPlaylistServer } = await import('./server-encode');
    const result = await encodeFilmPlaylistServer(shots, { resolution: '720p', crossfadeSec: 0 });
    const film = path.join(root, 'film.mp4');
    writeFileSync(film, result.buffer);
    assertClosingFade(film);

    // The film's graph for the same shots: the shared shot's sound, as it goes into the mix.
    const graph = buildFilterComplex({
      shotCount: 3,
      kinds: ['clip', 'clip', 'clip'],
      holdSecs: [4, 4, 4],
      width: 320,
      height: 180,
      crossfadeSec: 0,
      hasAudioBed: false,
      speech: [true, true, true],
      soundLineRaises: planned.raises,
    });
    const at = graph.filter.indexOf('[s1];');
    assert.ok(at > 0, 'the shared shot’s sound is labelled [s1]');
    const probed = `${graph.filter.slice(0, at)},ashowinfo${graph.filter.slice(at)}`;
    const run = spawnSync(
      'ffmpeg',
      [
        '-hide_banner', '-v', 'info',
        ...files.flatMap(file => ['-i', file]),
        '-filter_complex', `${probed};[${graph.videoLabel}]nullsink`,
        '-map', `[${graph.audioLabel}]`, '-f', 'null', '-',
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    const first = /Parsed_ashowinfo_\d+ @ [^\]]+\] n:0 pts:(\S+)/.exec(run.stderr)?.[1];
    assert.equal(run.status, 0, run.stderr.slice(-2000));
    assert.equal(first, '0', `the shared shot's first frame is at pts ${first}`);
  });
});

/**
 * One film in many lost its closing fade with no raise at all (#375): the lines' mix could lose its
 * timestamps when its first input ended, depending on which shot's sound arrived first. So several
 * builds, each with the first shot's sound ending at another point.
 */
describe('a film with no raise', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const last = clip('plain-last', `${tone(0.5, 220, 0.1, 4)}+${room}`);
  const middle = clip('plain-middle', `${tone(0.5, 220, 0.3, 3.7)}+${room}`);
  const url = (file: string) =>
    `data:video/mp4;base64,${readFileSync(file).toString('base64')}`;

  for (const [build, endSec] of [4, 3.1, 2.3, 1.7].entries()) {
    it(`keeps the closing fade (first shot ${endSec} s)`, async () => {
      const { encodeFilmPlaylistServer } = await import('./server-encode');
      const shots = [
        { title: 'One', kind: 'clip' as const, spoken: 'You came.', url: url(middle), trimEndSec: endSec },
        { title: 'Two', kind: 'clip' as const, spoken: 'I did.', url: url(middle) },
        { title: 'Three', kind: 'clip' as const, spoken: 'I knew you would.', url: url(last) },
      ];
      const result = await encodeFilmPlaylistServer(shots, { resolution: '720p', crossfadeSec: 0 });
      const film = path.join(root, `plain-${build}.mp4`);
      writeFileSync(film, result.buffer);
      assertClosingFade(film);
    });
  }
});
