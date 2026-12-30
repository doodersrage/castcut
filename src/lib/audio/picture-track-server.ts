/**
 * Server: has a file a picture track? A recording comes in the same containers as a clip. ffmpeg's
 * own reading of the file when there is one, else what its bytes say. A file that can't be read
 * counts as having pictures.
 */

import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const READ_TIMEOUT_MS = 30_000;

/** WebM / Matroska picture codecs, whole: a shorter mark turns up in sound data by chance. */
const WEBM_PICTURES = [
  ...['V_VP8', 'V_VP9', 'V_AV1', 'V_THEORA', 'V_MJPEG', 'V_PRORES', 'V_FFV1'],
  ...['V_MPEG1', 'V_MPEG2', 'V_MPEG4/', 'V_MPEGH/', 'V_MPEGI/', 'V_MS/VFW/FOURCC'],
  ...['V_REAL/', 'V_QUICKTIME', 'V_UNCOMPRESSED', 'V_DIRAC', 'V_AVS2', 'V_AVS3'],
];

/** By its bytes alone: a sound file or container this knows, with no picture track, is false. */
export function pictureTrackInBytes(bytes: Uint8Array): boolean {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.byteLength < 12) return true;
  const start = data.toString('latin1', 0, 4);
  const form = data.toString('latin1', 8, 12);
  if (data.readUInt32BE(0) === 0x1a45dfa3) return WEBM_PICTURES.some(name => data.includes(name));
  if (data.toString('latin1', 4, 8) === 'ftyp') {
    let tracks = 0;
    for (let at = data.indexOf('hdlr'); at >= 0; at = data.indexOf('hdlr', at + 4)) {
      const kind = data.toString('latin1', at + 12, at + 16);
      if (kind === 'vide') return true;
      if (kind === 'soun') tracks += 1;
    }
    return tracks === 0;
  }
  if (start === 'OggS') return data.includes('\x80theora', 0, 'latin1');
  if (start === 'RIFF' && form === 'WAVE') return false;
  if (start === 'FORM' && /^AIF[FC]$/.test(form)) return false;
  // MP3 (tagged or not) and AAC.
  const frames = data[0] === 0xff && (data[1]! & 0xe0) === 0xe0;
  return !(start === 'fLaC' || start.startsWith('ID3') || frames);
}

/** The streams ffmpeg lists for the file; null when it can't read it. */
async function pictureTrackByFfmpeg(ffmpeg: string, bytes: Uint8Array): Promise<boolean | null> {
  const dir = await fs.mkdtemp(path.join(/* turbopackIgnore: true */ tmpdir(), 'castcut-track-'));
  try {
    const file = path.join(/* turbopackIgnore: true */ dir, 'read');
    await fs.writeFile(file, bytes);
    const said = await new Promise<string>(resolve => {
      const child = spawn(
        ffmpeg,
        ['-hide_banner', '-nostdin', '-protocol_whitelist', 'file', '-i', file],
        { stdio: ['ignore', 'ignore', 'pipe'] }
      );
      let text = '';
      const timer = setTimeout(() => {
        text = '';
        child.kill('SIGKILL');
      }, READ_TIMEOUT_MS);
      child.stderr.on('data', chunk => {
        if (text.length < 200_000) text += String(chunk);
      });
      child.on('error', () => resolve(''));
      child.on('close', (_code, signal) => {
        clearTimeout(timer);
        resolve(signal ? '' : text);
      });
    });
    const streams = said.split('\n').filter(line => /^\s*Stream #\d/.test(line));
    if (streams.length === 0) return null;
    return streams.some(line => /: Video: /.test(line) && !line.includes('(attached pic)'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function hasPictureTrack(bytes: Uint8Array): Promise<boolean> {
  const { resolveFfmpegBinary } = await import('../video/server-encode');
  const ffmpeg = await resolveFfmpegBinary();
  if (!ffmpeg) return pictureTrackInBytes(bytes);
  try {
    return (await pictureTrackByFfmpeg(ffmpeg, bytes)) ?? true;
  } catch {
    return true;
  }
}
