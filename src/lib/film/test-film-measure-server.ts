/**
 * The test film's measures from its files (scripts/scene-real-render.mts `tfreport`): mean colour
 * of a still, the length of a clip or film, and a film's loudness. ffmpeg writes its filters'
 * output (signalstats, ebur128) to stderr, also when it succeeds, so that is what is read.
 * A measure that can't be taken says why: the report lists it, never leaves it blank.
 */
import { spawnSync } from 'node:child_process';
import { parseEbur128, parseSignalStats, type TestFilmColour } from './test-film-report';

export type MeasureRun = (
  command: string,
  args: string[]
) => { status: number | null; stdout: string; stderr: string; error?: Error };

export const spawnMeasure: MeasureRun = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error ? { error: result.error } : {}),
  };
};

export type Measured<T> = { value: T } | { missing: string };

function failed(command: string, result: ReturnType<MeasureRun>): string | null {
  if (result.error) {
    return (result.error as NodeJS.ErrnoException).code === 'ENOENT'
      ? `${command} is not installed`
      : `${command}: ${result.error.message}`;
  }
  if (result.status !== 0) {
    const last = result.stderr.trim().split('\n').at(-1) ?? '';
    return `${command} exited ${result.status}${last ? `: ${last.slice(0, 160)}` : ''}`;
  }
  return null;
}

/** ffmpeg on a file with a filter, its output discarded: the filter's log (stderr). */
function ffmpegFilter(run: MeasureRun, args: string[]) {
  return run('ffmpeg', ['-hide_banner', '-nostats', ...args, '-f', 'null', '-']);
}

export function measureColour(
  file: string,
  run: MeasureRun = spawnMeasure
): Measured<TestFilmColour> {
  const result = ffmpegFilter(run, [
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    'signalstats,metadata=print',
  ]);
  const why = failed('ffmpeg', result);
  if (why) return { missing: `colour: ${why}` };
  const colour = parseSignalStats(result.stderr);
  return colour ? { value: colour } : { missing: 'colour: ffmpeg gave no signalstats' };
}

export function measureLoudness(
  file: string,
  run: MeasureRun = spawnMeasure
): Measured<{ lufs: number; truePeak: number }> {
  const result = ffmpegFilter(run, ['-i', file, '-vn', '-af', 'ebur128=peak=true']);
  const why = failed('ffmpeg', result);
  if (why) return { missing: `loudness: ${why}` };
  const read = parseEbur128(result.stderr);
  return read.lufs !== undefined && read.truePeak !== undefined
    ? { value: { lufs: read.lufs, truePeak: read.truePeak } }
    : { missing: 'loudness: no sound to measure' };
}

export function measureSeconds(file: string, run: MeasureRun = spawnMeasure): Measured<number> {
  const result = run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    file,
  ]);
  const why = failed('ffprobe', result);
  if (why) return { missing: `length: ${why}` };
  const seconds = Number(result.stdout.trim());
  return result.stdout.trim() && Number.isFinite(seconds)
    ? { value: seconds }
    : { missing: 'length: ffprobe gave no duration' };
}
