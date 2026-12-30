import { spawn } from 'node:child_process';

/**
 * An ffmpeg run that can be stopped for sure, and that is ended when it stops getting anywhere
 * (issue #756). A hung ffmpeg 9.1 ignores a normal stop, so a stop here is SIGTERM, then SIGKILL.
 *
 * Whether it gets anywhere is read from ffmpeg's own `-progress` report, never from how long it
 * has run. In a hang the reports keep coming: `fps` and `speed` change (they are worked out from
 * the clock) while `frame`, `out_time` and `total_size` stay still. Only those three count.
 *
 * For runs that write files, or nothing (`-f null -`): the report goes to stdout, so never use it
 * for a run whose output is read from there.
 */

/** Changed only by tests. */
export const ENCODE_LIMITS = {
  /**
   * How long a run may go without moving. Healthy runs stand still too: while ffmpeg reads up to a
   * shot that starts late in a long file, reads a whole shot to reverse it, or moves the index to
   * the front of a finished file (no reports at all then). The longest measured was 26 s, on a
   * tenth of one processor core; these grow with the file, hence the wide margin.
   */
  quietMs: 20 * 60_000,
  /** From the normal stop to SIGKILL. */
  killAfterMs: 5_000,
  /** How often a run is looked at. */
  checkMs: 5_000,
};

export const ENCODE_STUCK_MESSAGE =
  'ffmpeg stopped making progress, so it was ended and nothing was saved. You can try again. If it keeps happening, see “never finishes” in Castcut’s troubleshooting page.';

/** The run was ended here: cancelled, or it had stopped moving. What it wrote is not finished. */
export class EncodeEndedError extends Error {
  override name = 'EncodeEndedError';
}

/**
 * For a caller that goes on without an answer when a read fails: null, unless the run was ended
 * here. That fails the job, so nothing is quietly left out (a clip's sound, say).
 */
export function nullUnlessEnded(error: unknown): null {
  if (error instanceof EncodeEndedError) throw error;
  return null;
}

const MOVING_FIELDS = new Set(['frame', 'out_time', 'total_size']);

/**
 * Runs ffmpeg and gives its exit code and stderr. Rejects with {@link EncodeEndedError} when it was
 * ended here, once it has really gone, whatever its exit code (a stopped ffmpeg can leave a short
 * file that plays); with the spawn error when it couldn't start.
 */
export function runEncode(
  bin: string,
  args: readonly string[],
  signal?: AbortSignal
): Promise<{ code: number | null; stderr: string }> {
  const { quietMs, killAfterMs, checkMs } = ENCODE_LIMITS;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new EncodeEndedError('Cancelled.'));
    const child = spawn(bin, ['-progress', 'pipe:1', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let ended: EncodeEndedError | null = null;
    let killTimer: NodeJS.Timeout | undefined;
    const running = () => child.exitCode === null && child.signalCode === null;
    const stop = (message: string) => {
      if (ended || !running()) return;
      ended = new EncodeEndedError(message);
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (running()) child.kill('SIGKILL');
      }, killAfterMs);
    };
    const cancel = () => stop('Cancelled.');
    signal?.addEventListener('abort', cancel, { once: true });

    // Quiet time is added up check by check, each counted as two at most: a computer that slept,
    // or a server too busy to look, doesn't make a healthy run look stuck.
    let quiet = 0;
    let checkedAt = performance.now();
    const check = setInterval(() => {
      const now = performance.now();
      quiet += Math.min(now - checkedAt, 2 * checkMs);
      checkedAt = now;
      if (quiet < quietMs || ended || !running()) return;
      console.error('[encode] ffmpeg stopped making progress:', stderr.trim().slice(-2000));
      stop(ENCODE_STUCK_MESSAGE);
    }, checkMs);

    const last = new Map<string, string>();
    let partial = '';
    child.stdout.on('data', chunk => {
      const lines = (partial + String(chunk)).split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) {
        const at = line.indexOf('=');
        const field = line.slice(0, at);
        const value = line.slice(at + 1).trim();
        if (!MOVING_FIELDS.has(field) || last.get(field) === value) continue;
        last.set(field, value);
        quiet = 0;
      }
    });
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });

    const cleanUp = () => {
      clearInterval(check);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', cancel);
    };
    child.once('exit', cleanUp);
    child.once('error', error => {
      cleanUp();
      reject(error);
    });
    child.once('close', code => {
      if (ended) reject(ended);
      else resolve({ code, stderr });
    });
  });
}

/** {@link runEncode} for the film encode's `runCapture`: the same answer, and the same error. */
export async function captureEncode(
  bin: string,
  args: readonly string[]
): Promise<{ stdout: string; stderr: string }> {
  const { code, stderr } = await runEncode(bin, args);
  if (code === 0) return { stdout: '', stderr };
  throw new Error(stderr.trim() || `Command failed (${code}): ${bin} ${args.join(' ')}`);
}
