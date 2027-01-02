/**
 * What an encode was asked to lay over the film and couldn't is told by the encode itself: which
 * shots' overlays, and the logo. A long film adds up its pieces'. Inline pictures only.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import sharp from 'sharp';
import { filmLeftOutNote } from './cut-overlay';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const GONE = `data:image/png;base64,${Buffer.from('no picture').toString('base64')}`;

describe('what an encode left out', { skip: !ffmpeg && 'no ffmpeg' }, () => {
  const pictures = async () => {
    const url = `data:image/png;base64,${(
      await sharp({ create: { width: 64, height: 36, channels: 3, background: '#345' } })
        .png()
        .toBuffer()
    ).toString('base64')}`;
    const shot = (pipUrl?: string) => ({
      url,
      kind: 'still' as const,
      title: 'a street',
      durationSec: 0.5,
      ...(pipUrl ? { pipUrl } : {}),
    });
    return { url, shot };
  };

  it('is each overlay and logo it could not read, and nothing it laid down', async () => {
    const { encodeFilmPlaylistServer } = await import('./server-encode');
    const { url, shot } = await pictures();
    const shots = [shot(url), shot(GONE), shot(), shot(url)];
    const some = await encodeFilmPlaylistServer(shots, { logo: { url } });
    assert.deepEqual(some.leftOut, { overlays: [1] });
    const logo = await encodeFilmPlaylistServer([shot(url)], { logo: { url: GONE } });
    assert.deepEqual(logo.leftOut, { overlays: [], logo: 'unread' });
    const none = await encodeFilmPlaylistServer([shot(url)], { logo: { url } });
    assert.equal(none.leftOut, undefined);
  });

  it('in a long film, is every piece’s by its place in the film, and the logo', async () => {
    const { encodeFilmLongFormServer } = await import('./server-encode');
    const { url, shot } = await pictures();
    const shots = Array.from({ length: 34 }, (_, at) =>
      shot(at === 2 || at === 33 ? GONE : at === 3 || at === 32 ? url : undefined)
    );
    const film = await encodeFilmLongFormServer(shots, { logo: { url } });
    assert.deepEqual(film.leftOut, { overlays: [2, 33] });
    const gone = await encodeFilmLongFormServer(shots, { logo: { url: GONE } });
    assert.deepEqual(gone.leftOut, { overlays: [2, 33], logo: 'unread' });
  });

  it('a long film has its logo from the first piece to the last (#772)', async () => {
    const { encodeFilmLongFormServer } = await import('./server-encode');
    const { shot } = await pictures();
    const red = `data:image/png;base64,${(
      await sharp({ create: { width: 64, height: 64, channels: 3, background: '#f00' } })
        .png()
        .toBuffer()
    ).toString('base64')}`;
    const shots = Array.from({ length: 34 }, () => shot());
    const film = await encodeFilmLongFormServer(shots, { logo: { url: red, corner: 'tl' } });
    assert.equal(film.leftOut, undefined);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'castcut-long-logo-'));
    try {
      const file = path.join(dir, `film.${film.extension}`);
      await fs.writeFile(file, film.buffer);
      const x = Math.round(film.width * 0.07);
      const y = Math.round(film.height * 0.04 + film.width * 0.06);
      for (const at of ['0.2', '16.5']) {
        const got = spawnSync(
          'ffmpeg',
          // prettier-ignore
          ['-v', 'error', '-ss', at, '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${x}:${y}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
          { maxBuffer: 1024 * 1024 }
        ).stdout;
        assert.ok(got.length >= 3, `no frame at ${at}`);
        assert.ok(got[0]! > 150 && got[1]! < 90, `no logo at ${at} s: ${[...got.subarray(0, 3)]}`);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('music that can’t be read stops a short and a long film alike, by name (#775)', async () => {
    const { encodeFilmPlaylistServer, encodeFilmLongFormServer } = await import('./server-encode');
    const { shot } = await pictures();
    const music = 'data:audio/wav;base64';
    const labels: string[] = [];
    const options = {
      audioBedUrl: music,
      onProgress: (_ratio: number, label: string) => void labels.push(label),
    };
    await assert.rejects(encodeFilmPlaylistServer([shot()], options), /music couldn’t be read/);
    labels.length = 0;
    const long = Array.from({ length: 34 }, () => shot());
    await assert.rejects(encodeFilmLongFormServer(long, options), /music couldn’t be read/);
    assert.equal(labels.some(label => /Encoding/.test(label)), false, 'before any piece is made');
  });

  it('sounds and narration that can’t be read are counted, short and long (#773)', async () => {
    const { encodeFilmPlaylistServer, encodeFilmLongFormServer } = await import('./server-encode');
    const { shot } = await pictures();
    const bad = 'data:audio/wav;base64';
    const sound = {
      ambienceUrl: bad,
      effects: [{ id: 'a', url: bad, atSec: 0.1, name: 'door', level: 1 }],
    };
    const film = (length: number, at: number) =>
      Array.from({ length }, (_, i) => ({ ...shot(), ...(i === at ? { narrationUrl: bad } : {}) }));
    const short = await encodeFilmPlaylistServer(film(2, 1), { sound });
    assert.deepEqual(short.leftOut, { overlays: [], sounds: 2, lines: 1 });
    const long = await encodeFilmLongFormServer(film(34, 33), { sound });
    assert.deepEqual(long.leftOut, { overlays: [], sounds: 2, lines: 1 });
  });

  it('is said in words', () => {
    assert.equal(filmLeftOutNote(undefined), undefined);
    assert.equal(filmLeftOutNote({ overlays: [] }), undefined);
    assert.equal(filmLeftOutNote({ overlays: [4] }), 'left out an overlay (couldn’t be read)');
    assert.equal(
      filmLeftOutNote({ overlays: [1, 2], logo: 'unread' }),
      'left out 2 overlays and the logo (couldn’t be read)'
    );
    assert.equal(
      filmLeftOutNote({ overlays: [1], logo: 'unread', sounds: 2, lines: 1 }),
      'left out an overlay, the logo, 2 sounds and a narration line (couldn’t be read)'
    );
    assert.equal(
      filmLeftOutNote({ overlays: [], sounds: 1, titles: true }),
      'left out a sound (couldn’t be read) and the titles and captions (this server has no font to draw them)'
    );
  });
});
