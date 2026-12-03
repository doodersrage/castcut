'use client';

/**
 * The run's end said on any page (Script brief item 6, addition 5): "done" or "stopped, and why",
 * with a link to the run on Script — by the runner where one is mounted (Script, Shot, Short), and
 * by the app's watcher (useRunEndWatcher) everywhere else. Each end is said once per browser.
 */
import { notifyDesktop } from '@/lib/app/desktop-notify';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { runScriptHref } from './run-links';
import type { SceneRun } from './scene-run';

const SAID_KEY = (runId: string) => `castcut-run-end-said:${runId}`;

/** The end this is: a run that is done again later (Resume, then done) is a new one. */
function endKey(run: Pick<SceneRun, 'state' | 'log'>): string {
  return `${run.state}:${run.log.length}:${run.log.at(-1)?.at ?? 0}`;
}

/** Say a run's end — once: false when this end was said already (here or in another tab). */
export function announceRunEnd(
  run: SceneRun,
  notice: { text: string; done: boolean },
  castId?: string | null
): boolean {
  const key = endKey(run);
  try {
    if (window.localStorage.getItem(SAID_KEY(run.id)) === key) return false;
    window.localStorage.setItem(SAID_KEY(run.id), key);
  } catch {
    // no storage: say it anyway
  }
  const href = runScriptHref(run, castId);
  pushSystemTrayMessage({
    text: notice.text,
    tone: notice.done ? 'success' : 'warning',
    href,
    actionLabel: 'The run on Script',
    ttlMs: 0,
  });
  notifyDesktop({ title: notice.done ? 'Run done' : 'Run stopped', body: notice.text, href });
  return true;
}
