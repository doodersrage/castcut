/**
 * The rendered-piece cache (film-piece-cache.ts): its key and its size limit; then, with ffmpeg,
 * a long film recut from the cache is byte-for-byte the film rendered from nothing — its
 * dissolves, its hard cuts' 100 ms sound crossfades and the joins between pieces included.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import {
  filmEncodeCacheKey,
  filmPieceCacheLimitBytes,
  filmPieceCacheStats,
  trimFilmPieceCache,
} from './film-piece-cache';

mock.module('server-only', { defaultExport: {}, namedExports: {} });



const root = mkdtempSync(path.join(tmpdir(), 'castcut-piece-cache-'));
after(() => rmSync(root, { recursive: true, force: true }));

function workFolder(name: string, files: Record<string, string>): string {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
  return dir;
}

const keyOf = (dir: string, filter = 'scale=1280:720') =>
  filmEncodeCacheKey({
    args: [
      '-i', path.join(dir, 'shot-0.mp4'),
      '-filter_complex', `[0:v]${filter},drawtext=textfile='${path.join(dir, 'speech-0.txt')}'[v]`,
      '-map', '[v]', path.join(dir, 'out.mp4'),
    ],
    workDir: dir,
    outputPath: path.join(dir, 'out.mp4'),
    ffmpegVersion: 'ffmpeg version test',
  });

describe('the piece cache key', () => {
  it('names files by their bytes, not the (random) work folder', async () => {
    const a = workFolder('a', { 'shot-0.mp4': 'clip', 'speech-0.txt': 'Hello.' });
    const b = workFolder('b', { 'shot-0.mp4': 'clip', 'speech-0.txt': 'Hello.' });
    assert.equal(await keyOf(a), await keyOf(b));
  });
  it('changes with a file’s bytes, the filters, or the ffmpeg build', async () => {
    const a = workFolder('c', { 'shot-0.mp4': 'clip', 'speech-0.txt': 'Hello.' });
    const b = workFolder('d', { 'shot-0.mp4': 'clip', 'speech-0.txt': 'Goodbye.' });
    const c = workFolder('e', { 'shot-0.mp4': 'another clip', 'speech-0.txt': 'Hello.' });
    const base = await keyOf(a);
    assert.notEqual(base, await keyOf(b));
    assert.notEqual(base, await keyOf(c));
    assert.notEqual(base, await keyOf(a, 'scale=1920:1080'));
    const other = await filmEncodeCacheKey({
      args: ['-i', path.join(a, 'shot-0.mp4'), path.join(a, 'out.mp4')],
      workDir: a,
      outputPath: path.join(a, 'out.mp4'),
      ffmpegVersion: 'ffmpeg version other',
    });
    const same = await filmEncodeCacheKey({
      args: ['-i', path.join(a, 'shot-0.mp4'), path.join(a, 'out.mp4')],
      workDir: a,
      outputPath: path.join(a, 'out.mp4'),
      ffmpegVersion: 'ffmpeg version test',
    });
    assert.notEqual(other, same);
  });
  it('a file it names that is missing: no key, nothing cached', async () => {
    const a = workFolder('f', { 'shot-0.mp4': 'clip' });
    assert.equal(await keyOf(a), null);
  });
});

describe('the piece cache’s size', () => {
  it('is 4 GB unless set; 0 turns it off', () => {
    assert.equal(filmPieceCacheLimitBytes({}), 4 * 1024 ** 3);
    assert.equal(filmPieceCacheLimitBytes({ CASTCUT_FILM_CACHE_GB: '0.5' }), 0.5 * 1024 ** 3);
    assert.equal(filmPieceCacheLimitBytes({ CASTCUT_FILM_CACHE_GB: '0' }), 0);
    assert.equal(filmPieceCacheLimitBytes({ CASTCUT_FILM_CACHE_GB: 'lots' }), 0);
  });
  it('past its limit, the least recently used pieces go first', async () => {
    const dir = workFolder('cache', {});
    const names = ['a', 'b', 'c'].map(letter => `${letter.repeat(64)}.mp4`);
    names.forEach((name, i) => {
      writeFileSync(path.join(dir, name), Buffer.alloc(100));
      utimesSync(path.join(dir, name), 1000 + i, 1000 + i);
    });
    writeFileSync(path.join(dir, 'notes.txt'), 'not a piece');
    assert.equal(await trimFilmPieceCache(dir, 250), 1);
    const left = (await import('node:fs')).readdirSync(dir).sort();
    assert.deepEqual(left, [names[1], names[2], 'notes.txt']);
  });
});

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

describe('a long film recut from the cache', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const saved = { data: process.env.PROMPT_DATA_DIR, gb: process.env.CASTCUT_FILM_CACHE_GB };
  before(() => {
    process.env.PROMPT_DATA_DIR = path.join(root, 'data');
  });
  after(() => {
    for (const [key, value] of [
      ['PROMPT_DATA_DIR', saved.data],
      ['CASTCUT_FILM_CACHE_GB', saved.gb],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  /** A one-second talking clip: a test picture and a tone, as a data URL. */
  const clip = (index: number): string => {
    const file = path.join(root, `clip-${index}.mp4`);
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=24:duration=1,hue=h=${index * 40}`,
      '-f', 'lavfi', '-i', `sine=frequency=${220 + index * 55}:duration=1`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', file,
    ]);
    return `data:video/mp4;base64,${readFileSync(file).toString('base64')}`;
  };

  it('is byte for byte the film rendered from nothing: dissolves, sound crossfades, joins', async () => {
    const { encodeFilmLongFormServer } = await import('./server-encode');
    const clips = Array.from({ length: 4 }, (_, i) => clip(i));
    // 34 shots: two pieces (30 + 4). Every third comes in on a dissolve; the other joins are hard
    // cuts between clips with sound, which crossfade it over 100 ms.
    const shots = (changedShot: number | null) =>
      Array.from({ length: 34 }, (_, i) => ({
        url: clips[i % 4]!,
        title: `Shot ${i + 1}`,
        kind: 'clip' as const,
        // The recut changes a shot's line (its subtitle), not its picture: with shots matched,
        // a picture change can move the whole film's colour reference (a median over every shot)
        // and so, rightly, every piece's grade. Whether a given trim of these test clips does
        // depends on the ffmpeg that made them (it did under 9.1, not under 9.0.2).
        spoken: i === changedShot ? 'Not now.' : i % 2 ? 'Where were you?' : 'Out.',
        ...(i % 3 === 1 ? { transitionIn: { kind: 'fade' as const, sec: 0.5 } } : {}),
      }));
    const options = {
      resolution: '720p' as const,
      crossfadeSec: 0,
      look: 'filmic',
      lookStrength: 0.8,
      matchShots: true,
      subtitles: true,
      loudness: { lufs: -16, peakDbtp: -1.5 },
    };
    const render = async (changedShot: number | null, cacheGb: string) => {
      process.env.CASTCUT_FILM_CACHE_GB = cacheGb;
      const before = { ...filmPieceCacheStats };
      const result = await encodeFilmLongFormServer(shots(changedShot), options);
      return {
        bytes: result.buffer,
        hits: filmPieceCacheStats.hits - before.hits,
        misses: filmPieceCacheStats.misses - before.misses,
      };
    };

    const first = await render(null, '1');
    assert.equal(first.hits, 0);
    assert.equal(first.misses, 2, 'both pieces rendered and kept');
    // A shot in the second piece changes: the first piece comes from the cache.
    const recut = await render(32, '1');
    assert.equal(recut.hits, 1);
    assert.equal(recut.misses, 1);
    assert.notDeepEqual(recut.bytes, first.bytes, 'the new line is in the film');
    const fresh = await render(32, '0');
    assert.equal(fresh.hits + fresh.misses, 0, 'rendered without the cache');
    assert.ok(Buffer.compare(recut.bytes, fresh.bytes) === 0, 'the recut is the film rendered from nothing');
  });
});
