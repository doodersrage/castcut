import type { ChildProcess } from 'node:child_process';
import { requestAbortSignal, requestGone } from './request-abort';

/**
 * Child processes (ffmpeg) a route runs while its page waits, stopped when that page goes away
 * (issue #142, part 3). Inside `stopsWithPage` (request-abort-server.ts) the route's request
 * signal is in reach; `endsWithPage(child)` kills the child the moment it aborts, so the caller's
 * own `finally` removes its temp files at once instead of after a whole ffmpeg run for nobody.
 *
 * Outside `stopsWithPage` — a server job, a route not wrapped, or work started with
 * `detachedFromPage` — there is no page signal and the child is left alone.
 *
 * Never use it on a run whose result is cached for later requests (resolveFfmpegBinary's
 * `-version`, the nudity check's reads, the Cut's playable-clip cache): a run cut short by one
 * page would be remembered for every page.
 */
export function endsWithPage<C extends ChildProcess>(child: C): C {
  const signal = requestAbortSignal();
  if (!signal) return child;
  const kill = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  if (signal.aborted) {
    kill();
    return child;
  }
  signal.addEventListener('abort', kill, { once: true });
  const done = () => signal.removeEventListener('abort', kill);
  child.once('exit', done);
  child.once('error', done);
  return child;
}

/**
 * Throws an AbortError when the page this route answers has gone: for a loop over shots, so it
 * stops instead of fetching and writing the next one for nobody. `stopsWithPage` answers it with
 * its empty 499.
 */
export function stopIfPageGone(): void {
  if (requestGone()) throw new DOMException('The page went away.', 'AbortError');
}
