/**
 * What an encode was asked to lay over the film and couldn't is told by the encode itself: which
 * shots' overlays, and the logo. A long film adds up its pieces'. Inline pictures only.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
    assert.deepEqual(film.leftOut, { overlays: [2, 33], logo: 'long film' });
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
      filmLeftOutNote({ overlays: [1, 2], logo: 'long film' }),
      'left out 2 overlays (couldn’t be read) and the logo (a film this long is made without it)'
    );
  });
});
