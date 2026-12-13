/**
 * The app frame's one status line (owner's UI brief item 5; the app-wide brief's "one status in
 * the app frame"): is ComfyUI connected, what is rendering, how many are waiting, and an ETA only
 * when one is already known. Pure: the header (AppStatusLine) reads the shared health poll and the
 * shared jobs poll and hands the facts here; this only words them.
 *
 * Shared code: it names no feature. Nothing here makes up a number. A count that isn't known
 * (the server's jobs before their first answer, or after a refused ask) is left out, never shown
 * as zero, so "nothing rendering" is said only when every source has answered.
 */

import { serverJobRowsForTray } from './server-jobs-view';
import type { ServerJobsSnapshot } from './server-jobs-poll';

/** What /api/health said, as the status needs it (null: not answered yet). */
export type AppStatusHealth = {
  /**
   * Castcut's own server gave no health answer (the request failed, or the answer wasn't one):
   * nothing is known of ComfyUI then, so it is not called offline.
   */
  noAnswer?: true;
  comfyOk: boolean;
  /** The optional Diffusers engine (renders some pictures when ComfyUI is down). */
  diffusersOk: boolean;
  llmOk: boolean;
  /** The LLM is switched off on this install on purpose: not a problem to flag. */
  llmOff: boolean;
};

export type AppStatusInput = {
  health: AppStatusHealth | null;
  /**
   * The job running now, by its short name ("Shot 3 clip", "Writing the episode"); null when
   * nothing runs. `render`: it renders on ComfyUI ("Rendering …"); else it is the server's own
   * work, named as it is. `ownRender`: one of this browser's own ComfyUI renders, the only kind
   * the ETA is for.
   */
  running: { label: string; render: boolean; ownRender?: boolean } | null;
  /** More running at once than the one named (a ComfyUI pool, a server job beside a render). */
  alsoRunning: number;
  /** Queued, not started yet. */
  waiting: number;
  /** Waiting for a person (an autopilot's review point). */
  needsYou: number;
  /** Every job source has answered (false: some count is unknown, so "nothing" isn't said). */
  jobsKnown: boolean;
  /**
   * "~6 min": this browser's own renders, timed from finished ones; '' otherwise. Shown only
   * beside one of those renders, never beside a server job or another session's.
   */
  eta: string;
};

/** How the line looks: the dot's colour. */
export type AppStatusTone = 'checking' | 'ready' | 'busy' | 'warn' | 'offline';

/**
 * A part of the desk's line, and how it gives way when the header is tight (1024 and 1280 px,
 * or a long name): 'keep' never shrinks (ComfyUI's state, a count, a problem); 'first' is cut
 * first (a job's name, the time left); 'drop' is left out whole where the header is tightest
 * (1024–1279 px: "nothing rendering", which the dot already says) and else cut first.
 */
export type AppStatusPart = { text: string; give: 'keep' | 'first' | 'drop' };

export type AppStatus = {
  /** The desk's line. */
  text: string;
  /** The desk's line in parts, in reading order, each with how it gives way. */
  deskParts: AppStatusPart[];
  /** The phone's (fits beside the logo and the header's buttons at 390 px). */
  short: string;
  /** The phone's line in parts, most important first: a tight header drops whole parts. */
  shortParts: string[];
  /**
   * The phone view's compact form beside the dot: one count, the most telling ("2 waiting");
   * with nothing going, only a problem ("Offline"); '' when all is well (the dot says it).
   */
  compact: string;
  /** Read out: the whole line and where it goes. */
  ariaLabel: string;
  tone: AppStatusTone;
  /** ComfyUI, for tests and styles. */
  engine: 'checking' | 'ready' | 'offline' | 'no-answer';
};

/** A label longer than this is cut with "…" (the full one stays in the read-out label). */
export const APP_STATUS_LABEL_MAX = 40;

function cut(label: string): string {
  const clean = label.replace(/\s+/g, ' ').trim();
  return clean.length > APP_STATUS_LABEL_MAX
    ? `${clean.slice(0, APP_STATUS_LABEL_MAX - 1).trimEnd()}…`
    : clean;
}

const count = (n: number) => Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));

export function buildAppStatus(input: AppStatusInput): AppStatus {
  const { health } = input;
  const waiting = count(input.waiting);
  const needsYou = count(input.needsYou);
  const alsoRunning = count(input.alsoRunning);
  const running = input.running && input.running.label.trim() ? input.running : null;

  const engine: AppStatus['engine'] =
    health == null
      ? 'checking'
      : health.noAnswer
        ? 'no-answer'
        : health.comfyOk
          ? 'ready'
          : 'offline';
  const llmDown = engine !== 'no-answer' && health != null && !health.llmOk && !health.llmOff;

  // ComfyUI's state: left out while a render runs on it (it plainly answers then).
  const engineWords =
    engine === 'checking'
      ? 'Checking ComfyUI…'
      : engine === 'no-answer'
        ? 'Castcut’s server isn’t answering'
        : engine === 'offline'
          ? health?.diffusersOk
            ? 'ComfyUI offline · Diffusers ready'
            : 'ComfyUI offline'
          : running?.render
            ? ''
            : 'ComfyUI ready';

  const runningWords = running
    ? `${running.render ? 'Rendering ' : ''}${cut(running.label)}${alsoRunning > 0 ? ` (+${alsoRunning} more)` : ''}`
    : '';
  const jobs = [
    runningWords,
    waiting > 0 ? `${waiting} waiting` : '',
    needsYou > 0 ? `${needsYou} needs you` : '',
    running?.ownRender && input.eta ? `${input.eta} left` : '',
  ].filter(Boolean);
  // "Nothing rendering" only when it is known (and ComfyUI answers: offline says enough).
  if (jobs.length === 0 && input.jobsKnown && engine === 'ready') jobs.push('nothing rendering');

  const parts = [engineWords, ...jobs, llmDown ? 'LLM offline' : ''].filter(Boolean);
  const text = parts.join(' · ');

  // The same words in parts: a count or a problem stays whole; a name gives way first.
  const etaWords = running?.ownRender && input.eta ? `${input.eta} left` : '';
  const giveOf = (part: string): AppStatusPart['give'] => {
    if (part === 'nothing rendering') return 'drop';
    if (part === runningWords || part === etaWords || part === 'Diffusers ready') return 'first';
    // ComfyUI's state ("ComfyUI ready" too: owner, 4C), a count, a problem: never cut.
    return 'keep';
  };
  const deskParts = parts
    .flatMap(part => (part === 'ComfyUI offline · Diffusers ready' ? part.split(' · ') : [part]))
    .map(part => ({ text: part, give: giveOf(part) }));

  // The phone: counts, not names (the name is a tap away, on the Queue page). Most telling
  // first, as a tight header keeps only the first: the pulsing dot already says something runs,
  // so how many wait (or need you) comes before how many run.
  const runningCount = running ? 1 + alsoRunning : 0;
  const phoneJobs = [
    waiting > 0 ? `${waiting} waiting` : '',
    needsYou > 0 ? `${needsYou} needs you` : '',
    runningCount > 0 ? `${runningCount} running` : '',
  ].filter(Boolean);
  const phoneEngine =
    engine === 'checking'
      ? 'Checking…'
      : engine === 'no-answer'
        ? 'Server offline'
        : engine === 'offline'
          ? phoneJobs.length > 0
            ? 'Offline'
            : 'ComfyUI offline'
          : phoneJobs.length > 0
            ? ''
            : 'ComfyUI ready';
  const shortParts = [phoneEngine, ...phoneJobs.slice(0, 2)].filter(Boolean);
  const compact = phoneJobs[0] ?? (engine === 'offline' || engine === 'no-answer' ? 'Offline' : '');
  const short = shortParts.join(' · ');

  const tone: AppStatusTone =
    engine === 'checking'
      ? 'checking'
      : engine === 'no-answer'
        ? 'warn'
        : engine === 'offline'
          ? health?.diffusersOk
            ? 'warn'
            : 'offline'
          : llmDown
            ? 'warn'
            : running || waiting > 0 || needsYou > 0
              ? 'busy'
              : 'ready';

  const fullRunning = running
    ? `${running.render ? 'Rendering ' : ''}${running.label.replace(/\s+/g, ' ').trim()}${alsoRunning > 0 ? ` (+${alsoRunning} more)` : ''}`
    : '';
  const spoken = parts.map(part => (part === runningWords && fullRunning ? fullRunning : part));
  return {
    text,
    deskParts,
    short,
    shortParts,
    compact,
    ariaLabel: `${spoken.join(', ')}. Open the Queue`,
    tone,
    engine,
  };
}

/** What the page knows of its jobs, as the tray's state holds it (useSystemTrayState). */
export type AppStatusJobsInput = {
  /** This browser's ComfyUI jobs, by their short name ('' when it may not be shown). */
  gallery: ReadonlyArray<{ status: string; label: string }>;
  /** Clip tools this browser follows, running. */
  clipsRunning: ReadonlyArray<{ label: string }>;
  /** Best jobs held back until the machine is free. */
  held: number;
  /** ComfyUI's own queue (every session's), from /api/health; null before it answers. */
  comfyQueue: { running: number; pending: number } | null;
  /** The server's own jobs (the shared jobs poll). */
  server: ServerJobsSnapshot;
};

/**
 * The running job, how many wait and how many need a person, from the page's job sources. Each
 * job counted once: a clip job this browser follows is also on the server's list (left out
 * there, as the tray does), and this browser's queued renders are also in ComfyUI's queue.
 */
export function appStatusJobs(
  input: AppStatusJobsInput
): Pick<AppStatusInput, 'running' | 'alsoRunning' | 'waiting' | 'needsYou' | 'jobsKnown'> {
  const galleryRunning = input.gallery.filter(job => job.status === 'running');
  const galleryPending = input.gallery.filter(job => job.status === 'pending').length;
  const server = input.server;
  const rows =
    server.state === 'known' && server.jobs
      ? serverJobRowsForTray(server.jobs, { runningClipJobs: input.clipsRunning.length })
      : [];
  const serverRunning = rows.filter(row => row.state === 'running');
  const serverQueued = rows.filter(row => row.state === 'queued').length;
  const serverNeedsYou =
    server.state !== 'known'
      ? 0
      : server.jobs
        ? rows.filter(row => row.state === 'waiting').length
        : server.counts.waiting;
  // Counted, not listed (a source that only counts): going, without names.
  const serverCountedOnly =
    server.state === 'known' && !server.jobs ? Math.max(0, server.counts.active) : 0;

  const named: Array<{ label: string; render: boolean; ownRender?: boolean }> = [
    ...galleryRunning.map(job => ({
      label: job.label.trim() || 'a picture',
      render: true,
      ownRender: true,
    })),
    ...input.clipsRunning.map(job => ({ label: job.label.trim() || 'a clip', render: true })),
    ...serverRunning.map(row => ({ label: row.label, render: false })),
  ];
  const comfyRunning = input.comfyQueue?.running ?? 0;
  // Only ComfyUI's queue knows of it (another session's, or another tab's).
  if (named.length === 0 && comfyRunning > 0) named.push({ label: 'a ComfyUI job', render: true });
  // ComfyUI's own count already holds this browser's renders (and a server job's): the larger.
  const total = Math.max(named.length + serverCountedOnly, comfyRunning);
  const first = named[0] ?? (serverCountedOnly > 0 ? { label: 'Server job', render: false } : null);

  return {
    running: first,
    alsoRunning: first ? Math.max(0, total - 1) : 0,
    waiting:
      Math.max(galleryPending, input.comfyQueue?.pending ?? 0) +
      Math.max(0, input.held) +
      serverQueued,
    needsYou: serverNeedsYou,
    jobsKnown: server.state === 'known' && input.comfyQueue != null,
  };
}

/**
 * /api/health's answer, as the status reads it. The shared poll passes null when the request
 * itself failed or its answer wasn't JSON: Castcut's own server didn't answer, which says nothing
 * of ComfyUI (it used to read as "ComfyUI offline"). An answer without a `comfyui` part is the same.
 */
export function appStatusHealth(raw: unknown): AppStatusHealth {
  if (raw == null || typeof raw !== 'object' || !('comfyui' in raw)) {
    return { noAnswer: true, comfyOk: false, diffusersOk: false, llmOk: false, llmOff: false };
  }
  const typed = raw as {
    llm?: { ok?: boolean };
    comfyui?: { ok?: boolean };
    diffusers?: { ok?: boolean };
    config?: { llmEnabled?: boolean };
  } | null;
  return {
    comfyOk: Boolean(typed?.comfyui?.ok),
    diffusersOk: Boolean(typed?.diffusers?.ok),
    llmOk: Boolean(typed?.llm?.ok),
    llmOff: typed?.config?.llmEnabled === false,
  };
}
