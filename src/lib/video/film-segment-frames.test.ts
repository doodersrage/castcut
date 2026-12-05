/**
 * Every kind of shot renders to exactly its planned number of frames (the v4.7.0 review,
 * 2026-12-05: a moving still came out a frame short, and everything after it ran ahead of its
 * sound). Each kind is cut into a short film twice — once mid-film, once as the last shot, where
 * the graph's closing fps filter could drop a frame — with a plain still between.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { FilmPlaylistShot } from '../media/kind';
import { FILM_FPS } from './film-fps';
import { creditsDurationSec, TITLE_CARD_SEC } from './polish';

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

const root = mkdtempSync(path.join(tmpdir(), 'castcut-segment-frames-'));
after(() => rmSync(root, { recursive: true, force: true }));

const run = (args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { stdio: 'pipe' });
const dataUrl = (file: string, mime: string) =>
  `data:${mime};base64,${readFileSync(file).toString('base64')}`;

function frameCount(bytes: Buffer, name: string): number {
  const file = path.join(root, `${name}.mp4`);
  writeFileSync(file, bytes);
  return Number(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file],
      { encoding: 'utf8' }
    ).trim()
  );
}

describe('each kind of shot', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  it('renders to exactly its planned number of frames', async () => {
    const { encodeFilmPlaylistServer, ffmpegHasDrawtext, resolveFilmFontFile } = await import(
      './server-encode'
    );
    const stillFile = path.join(root, 'still.png');
    run(['-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=1:duration=1', '-frames:v', '1', stillFile]);
    const clipFile = path.join(root, 'clip.mp4');
    // Two seconds, picture and sound.
    run([
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', clipFile,
    ]);
    const still = dataUrl(stillFile, 'image/png');
    const clip = dataUrl(clipFile, 'video/mp4');
    // A read line: 2.2 s of a voice-like tone.
    const lineFile = path.join(root, 'line.wav');
    run(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=2.2', '-ac', '2', lineFile]);
    const line = dataUrl(lineFile, 'audio/wav');
    const plain: FilmPlaylistShot = { url: still, title: 'Plain', kind: 'still', holdSec: 1.5, motion: 'none' };
    const fontOk = (await ffmpegHasDrawtext('ffmpeg')) && Boolean(await resolveFilmFontFile());

    // [the kind's shot, its planned frames, the film's options]
    const kinds: Array<[string, FilmPlaylistShot, number, Record<string, unknown>?]> = [
      ['a still without a move', { ...plain, title: 'Still' }, 36],
      ['a still with a slow zoom', { url: still, title: 'Zoom', kind: 'still', holdSec: 1.5 }, 36, { stillMotion: true }],
      [
        'a still with a hand-set move',
        {
          url: still, title: 'Move', kind: 'still', holdSec: 1.5, motion: 'custom',
          moveFrom: 'whole', moveTo: 'centre',
        },
        36,
      ],
      // A freeze frame is a still of the clip's frame, held 2 s without a move (useCutRoom).
      ['a freeze frame', { url: still, title: 'Freeze', kind: 'still', holdSec: 2, motion: 'none' }, 48, { stillMotion: true }],
      ['a clip as it was made', { url: clip, title: 'Clip', kind: 'clip' }, 48],
      ['a clip held past its end', { url: clip, title: 'Held', kind: 'clip', holdSec: 3 }, 72],
      ['a trimmed clip', { url: clip, title: 'Trim', kind: 'clip', trimStartSec: 0.5, trimEndSec: 1.5 }, 24],
      ['a sped-up clip', { url: clip, title: 'Fast', kind: 'clip', speed: 2 }, 24],
      ['a slowed clip', { url: clip, title: 'Slow', kind: 'clip', speed: 0.5, trimStartSec: 0.5, trimEndSec: 1.5 }, 48],
      ['a reversed clip', { url: clip, title: 'Back', kind: 'clip', reverse: true }, 48],
      ['a clip with a punch-in', { url: clip, title: 'Punch', kind: 'clip', clipMove: 'in' }, 48],
      ['a still with a picture in the corner', { ...plain, title: 'PiP', pipUrl: still, pipCorner: 'tr' }, 36],
      [
        'a still with a cutaway',
        { ...plain, title: 'Cutaway', pipUrl: still, pipKind: 'still', pipFull: true, pipFromSec: 0.5, pipToSec: 1 },
        36,
      ],
      // Holds that are not whole frames: each comes out at its nearest whole frame, and the
      // sound and subtitles are laid to the same (1.37 s is kept as 1.4 s, 33.6 frames: 34).
      ['a still held 1.37 s', { ...plain, title: 'Odd', holdSec: 1.37 }, 34],
      ['a moving still held 1.37 s', { url: still, title: 'Odd zoom', kind: 'still', holdSec: 1.37 }, 34, { stillMotion: true }],
      [
        'a talking still with a read line',
        {
          url: still, title: 'Talking', kind: 'still', holdSec: 2.37, motion: 'none',
          narrationUrl: line, narrationText: 'Where were you?', spoken: 'Where were you?',
        },
        58,
        { subtitles: true },
      ],
      ['a clip trimmed off a frame', { url: clip, title: 'Odd trim', kind: 'clip', trimStartSec: 0.31, trimEndSec: 1.18 }, 21],
    ];
    const failures: string[] = [];
    for (const [name, shot, frames, options] of kinds) {
      const shots = [shot, plain, { ...shot, title: `${shot.title} again` }];
      const result = await encodeFilmPlaylistServer(shots, {
        resolution: '720p',
        crossfadeSec: 0,
        ...options,
      });
      const got = frameCount(result.buffer, name.replace(/\W+/g, '-'));
      const want = 2 * frames + 36;
      if (got !== want) failures.push(`${name}: ${got} frames, planned ${want}`);
    }

    // The film's logo, over every shot to the end.
    const logoed = await encodeFilmPlaylistServer([plain, plain], {
      resolution: '720p',
      crossfadeSec: 0,
      logo: { url: still, corner: 'br' },
    });
    const logoGot = frameCount(logoed.buffer, 'logo');
    if (logoGot !== 72) failures.push(`a film with a logo: ${logoGot} frames, planned 72`);

    // A "Previously on" recap: shots before the title card, the same frames as any others.
    const recap = await encodeFilmPlaylistServer(
      [{ ...plain, title: 'Previously' }, plain],
      { resolution: '720p', crossfadeSec: 0, stillMotion: true, leadShots: 1 }
    );
    const recapGot = frameCount(recap.buffer, 'recap');
    if (recapGot !== 72) failures.push(`a "Previously on" recap: ${recapGot} frames, planned 72`);

    if (fontOk) {
      const titled = await encodeFilmPlaylistServer([plain], {
        resolution: '720p',
        crossfadeSec: 0,
        titleCard: { title: 'The title' },
      });
      const titleWant = Math.round(TITLE_CARD_SEC * FILM_FPS) + 36;
      const titleGot = frameCount(titled.buffer, 'title');
      if (titleGot !== titleWant) failures.push(`a title card: ${titleGot} frames, planned ${titleWant}`);

      const lines = ['Written by', 'Someone', '', 'Shot by', 'Someone else'];
      const credited = await encodeFilmPlaylistServer([plain], {
        resolution: '720p',
        crossfadeSec: 0,
        credits: lines,
      });
      const creditsWant = 36 + Math.ceil(creditsDurationSec(lines) * FILM_FPS - 1e-9);
      const creditsGot = frameCount(credited.buffer, 'credits');
      if (creditsGot !== creditsWant) failures.push(`end credits: ${creditsGot} frames, planned ${creditsWant}`);
    }
    assert.deepEqual(failures, []);
  });

  it('keeps a continuous take’s join frame-exact: the shot before ends on the frame the next starts from', async () => {
    const { encodeFilmPlaylistServer } = await import('./server-encode');
    // Two seconds whose every frame is its own grey (frame n: 4n + 20), with sound.
    const greyFile = path.join(root, 'grey.mp4');
    run([
      '-f', 'lavfi', '-i', "nullsrc=size=320x180:rate=24:duration=2,geq=lum='4*N+20':cb=128:cr=128",
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', greyFile,
    ]);
    const grey = dataUrl(greyFile, 'video/mp4');
    const nextFile = path.join(root, 'next.mp4');
    run([
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', nextFile,
    ]);
    const next = dataUrl(nextFile, 'video/mp4');
    // The next shot starts on frame 40 (at 40/24 s): the shot before is cut just after it, as
    // day/continuous-take.ts chainCutSec does (to the millisecond).
    const cut = Math.round((40 / 24 + 1 / 24) * 1000) / 1000;
    const result = await encodeFilmPlaylistServer(
      [
        { url: grey, title: 'Before', kind: 'clip', trimEndSec: cut, chainOut: true },
        { url: next, title: 'After', kind: 'clip', chainIn: true },
      ],
      { resolution: '720p', crossfadeSec: 0 }
    );
    const film = path.join(root, 'chain.mp4');
    writeFileSync(film, result.buffer);
    // Each frame's average grey, decoded the same way from the film and from the clip.
    const greysOf = (file: string) => [
      ...execFileSync('ffmpeg', [
        '-v', 'error', '-i', file, '-fps_mode', 'passthrough', '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', '-',
      ]),
    ];
    const source = greysOf(greyFile);
    const shown = greysOf(film);
    // The shot before plays its frames 0–40 in order, ending on frame 40; frame 41 is the next shot.
    const off = [20, 39, 40].filter(n => Math.abs(shown[n]! - source[n]!) > 2);
    assert.deepEqual(off, [], `film frames ${off.join(', ')} are not the clip's (${off.map(n => `${shown[n]} vs ${source[n]}`).join('; ')})`);
    assert.ok(Math.abs(shown[41]! - source[41]!) > 2, 'the shot before runs past frame 40');
    assert.equal(frameCount(result.buffer, 'chain-count'), 41 + 48);
  });
});
