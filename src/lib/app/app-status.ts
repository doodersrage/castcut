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
 * What a piece of the line is, for the one rule of how the line gives way when it is narrow
 * (fitAppStatusParts).
 *
 * - 'eta': the time left.
 * - 'nothing': "nothing rendering".
 * - 'ready': "ComfyUI ready" (also "Checking ComfyUI…" and "Diffusers ready").
 * - 'name': the job's name ("Rendering Shot 3", "Writing the episode").
 * - 'count': how many wait or run.
 * - 'never': who needs you, an offline service, Castcut's server not answering.
 */
export type AppStatusRole = 'eta' | 'nothing' | 'ready' | 'name' | 'count' | 'never';

export type AppStatusPart = {
  text: string;
  role: AppStatusRole;
  /**
   * A name's own words, without its "(+1 more)": what it shortens from. Unset: the text.
   */
  words?: string;
  /**
   * Only for what never drops, and only where even two rows can't hold all of it (a phone's
   * header): the lowest gives way first. Unset: it never gives way.
   */
  yields?: number;
};

export type AppStatus = {
  /** The desk's line. */
  text: string;
  /** The desk's line in parts, in reading order (fitAppStatusParts decides what shows). */
  deskParts: AppStatusPart[];
  /** The phone's (fits beside the logo and the header's buttons at 390 px). */
  short: string;
  /** The phone's line in parts, the most telling first (the same rule decides what shows). */
  shortParts: AppStatusPart[];
  /**
   * The phone view's compact form beside the dot: the phone's line without "ComfyUI ready" or
   * "Checking…" (the dot says those). A problem is always named in words, never the dot alone;
   * as many pieces show as fit (compactParts, by the same rule). '' when all is well and nothing
   * is going.
   */
  compact: string;
  compactParts: AppStatusPart[];
  /** Read out: the whole line and where it goes. */
  ariaLabel: string;
  tone: AppStatusTone;
  /** ComfyUI, for tests and styles. */
  engine: 'checking' | 'ready' | 'offline' | 'no-answer';
};

/**
 * A label longer than this is shortened at a word with "…" (the full one stays in the
 * read-out label).
 */
export const APP_STATUS_LABEL_MAX = 40;

/** Never mid-word: the words that fit in `max` characters, then "…" (one long word: whole). */
function cut(label: string): string {
  const clean = label.replace(/\s+/g, ' ').trim();
  if (clean.length <= APP_STATUS_LABEL_MAX) return clean;
  const words = clean.split(' ');
  let kept = words[0]!;
  for (const word of words.slice(1)) {
    if (`${kept} ${word}`.length > APP_STATUS_LABEL_MAX - 1) break;
    kept = `${kept} ${word}`;
  }
  return `${kept}…`;
}

/**
 * How the line gives way when it is narrow (owner, #286 1B/2B/3B and the answers after), at
 * every width and in every place it shows (the Film header, the Studio, the phone): whole pieces
 * drop out in a fixed order and nothing is ever shown cut mid-word. First to go first:
 *
 * 1. the time left;
 * 2. "nothing rendering";
 * 3. "ComfyUI ready" (only when something else shows);
 * 4. the job's name, shortened at a word with "…" ("Rendering Shot 3…", never "Renderi…"), a
 *    word at a time, never down to one word of the name and "…" (appStatusNameShortenings; a
 *    leading "Rendering", "Writing" or "Reading" is not counted, so never "Rendering Shot…").
 *    Then, where the name starts with what is being done, that word alone, with no "…":
 *    "Rendering · 2 waiting", "Writing · 1 waiting". Then the name drops out whole.
 *
 * "Needs you", an offline service and "isn't answering" never drop. Not in the owner's order, so
 * last of all (a header too narrow for everything else): how many wait or run, the last first.
 * What never drops still shows whole when it doesn't fit: the line then takes a second row
 * rather than cut it.
 *
 * The phone's pieces, in order: who needs you, the problem in words ("Server not answering", or
 * "ComfyUI offline" then "LLM offline"; never the dot alone), "ComfyUI ready" / "Checking…" when
 * all is well (the Studio's narrow header only: the compact form, on the phone view and the Film
 * header at phone width, leaves those to the dot), how many wait, how many run.
 *
 * Only where even two rows can't hold what never drops (`fitsTwoRows`: a phone's header), it
 * gives way by its `yields`, lowest first: "1 needs you", then "LLM offline", then "ComfyUI
 * offline"; "Server not answering" never yields (it is alone then). On the phone "1 needs you"
 * gives way before a problem (owner: "if there's room for only one thing, the problem shows and
 * the count gives way"); the jobs panel, one tap on the status, still lists who needs you. The
 * compact form has no ▾ beside it, so "1 needs you" and a problem fit on two rows on a 390 px
 * phone (owner, #286 C). Something always shows: the last piece stays, even when it can't fit.
 *
 * `fits` says whether the pieces' words, in a row, fit the room there is.
 */
export function fitAppStatusParts(
  parts: readonly AppStatusPart[],
  fits: (texts: readonly string[]) => boolean,
  fitsTwoRows?: (texts: readonly string[]) => boolean
): AppStatusPart[] {
  let shown = [...parts];
  const ok = (next: readonly AppStatusPart[]) => fits(next.map(part => part.text));
  if (ok(shown)) return shown;
  for (const role of ['eta', 'nothing'] as const) {
    shown = shown.filter(part => part.role !== role);
    if (ok(shown)) return shown;
  }
  if (shown.some(part => part.role !== 'ready')) {
    shown = shown.filter(part => part.role !== 'ready');
    if (ok(shown)) return shown;
  }
  const at = shown.findIndex(part => part.role === 'name');
  if (at >= 0) {
    const name = shown[at]!;
    for (const text of appStatusNameShortenings(name)) {
      const next = shown.map((part, index) => (index === at ? { ...part, text } : part));
      if (ok(next)) return next;
    }
    shown = shown.filter((_, index) => index !== at);
    if (ok(shown)) return shown;
  }
  for (let index = shown.length - 1; index >= 0; index -= 1) {
    if (shown[index]!.role !== 'count') continue;
    shown = shown.filter((_, i) => i !== index);
    if (ok(shown)) return shown;
  }
  if (!fitsTwoRows) return shown;
  const inRows = (next: readonly AppStatusPart[]) => fitsTwoRows(next.map(part => part.text));
  const yielding = shown.filter(part => part.yields != null).sort((a, b) => a.yields! - b.yields!);
  for (const part of yielding) {
    if (inRows(shown)) return shown;
    // Never the last piece: something always shows.
    if (shown.length <= 1) return shown;
    shown = shown.filter(other => other !== part);
  }
  return shown;
}

/**
 * Where the pieces wrap onto rows (the Studio sidebar) none needs to drop: only a name wider
 * than a whole row is shortened, by the same words-and-"…" rule (or left out when no word fits).
 */
export function fitAppStatusPartsWrapped(
  parts: readonly AppStatusPart[],
  fits: (text: string) => boolean
): AppStatusPart[] {
  return parts.flatMap(part => {
    if (part.role !== 'name' || fits(part.text)) return [part];
    const text = appStatusNameShortenings(part).find(fits);
    return text ? [{ ...part, text }] : [];
  });
}

/**
 * The words a name may be left at, alone and with no "…" (owner, #286: "Rendering · 2 waiting",
 * "Writing · 1 waiting"): what is being done. Every other one-word stub drops the name whole.
 */
export const APP_STATUS_ACTIVITY_WORDS: readonly string[] = ['Rendering', 'Writing', 'Reading'];

/** A shortened name never ends on one of these ("Writing the…", "Rendering a…"). */
const SMALL_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'by', 'in', 'on', 'for', 'with']);

/**
 * A name's shorter forms, longest first: its words, one fewer at a time, then "…", never down
 * to a single word of the name and "…" (a leading activity word isn't counted), nor ending on a
 * dash or a small word; last, its activity word alone (APP_STATUS_ACTIVITY_WORDS) when it starts
 * with one.
 */
export function appStatusNameShortenings(part: AppStatusPart): string[] {
  const own = (part.words ?? part.text).replace(/…$/, '').trim();
  const words = own.split(/\s+/).filter(Boolean);
  // A name with "(+1 more)" first drops that, keeping all its words.
  const longest = part.words && part.words !== part.text ? words.length : words.length - 1;
  const forms: string[] = [];
  // At least two words of the name itself: a leading activity word isn't one ("Rendering
  // Shot…" is one word of "Shot 3" and "…").
  const lead = APP_STATUS_ACTIVITY_WORDS.includes(words[0]!) ? 1 : 0;
  for (let n = longest; n >= 2 + lead; n -= 1) {
    const last = words[n - 1]!;
    // Never end on a dash or a lone mark ("Shot 3 —…"), nor on "the": only on a word.
    if (!/[\p{L}\p{N}]/u.test(last) || SMALL_WORDS.has(last.toLowerCase())) continue;
    forms.push(`${words.slice(0, n).join(' ')}…`);
  }
  if (words.length > 1 && APP_STATUS_ACTIVITY_WORDS.includes(words[0]!)) forms.push(words[0]!);
  return forms;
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

  const ownName = running ? `${running.render ? 'Rendering ' : ''}${cut(running.label)}` : '';
  const runningWords = running
    ? `${ownName}${alsoRunning > 0 ? ` (+${alsoRunning} more)` : ''}`
    : '';
  const etaWords = running?.ownRender && input.eta ? `${input.eta} left` : '';
  // ComfyUI's state: left out while a render runs on it (it plainly answers then).
  const engineParts: AppStatusPart[] =
    engine === 'checking'
      ? [{ text: 'Checking ComfyUI…', role: 'ready' }]
      : engine === 'no-answer'
        ? [{ text: 'Castcut’s server isn’t answering', role: 'never' }]
        : engine === 'offline'
          ? [
              { text: 'ComfyUI offline', role: 'never' },
              ...(health?.diffusersOk ? [{ text: 'Diffusers ready', role: 'ready' } as const] : []),
            ]
          : running?.render
            ? []
            : [{ text: 'ComfyUI ready', role: 'ready' }];
  const jobParts: AppStatusPart[] = [
    ...(runningWords ? [{ text: runningWords, role: 'name' as const, words: ownName }] : []),
    ...(waiting > 0 ? [{ text: `${waiting} waiting`, role: 'count' as const }] : []),
    ...(needsYou > 0 ? [{ text: `${needsYou} needs you`, role: 'never' as const }] : []),
    ...(etaWords ? [{ text: etaWords, role: 'eta' as const }] : []),
  ];
  // "Nothing rendering" only when it is known (and ComfyUI answers: offline says enough).
  if (jobParts.length === 0 && input.jobsKnown && engine === 'ready') {
    jobParts.push({ text: 'nothing rendering', role: 'nothing' });
  }
  const deskParts: AppStatusPart[] = [
    ...engineParts,
    ...jobParts,
    ...(llmDown ? [{ text: 'LLM offline', role: 'never' as const }] : []),
  ];
  const parts = deskParts.map(part => part.text);
  const text = parts.join(' · ');

  // The phone: counts, not names (the name is a tap away, on the Queue page), the most telling
  // first: who needs you, then any problem, named in words (owner, #286: never the dot alone),
  // then ComfyUI's state when all is well, then how many wait, then how many run.
  const runningCount = running ? 1 + alsoRunning : 0;
  const phoneJobs = [
    waiting > 0 ? `${waiting} waiting` : '',
    runningCount > 0 ? `${runningCount} running` : '',
  ].filter(Boolean);
  const needsYouWords = needsYou > 0 ? `${needsYou} needs you` : '';
  const anyJobs = phoneJobs.length > 0 || needsYouWords !== '';
  // Where even two rows can't hold them all: who needs you gives way first, then the LLM, then
  // ComfyUI (a problem shows; the count gives way). "Server not answering" is alone, never yields.
  const phoneProblems: AppStatusPart[] =
    engine === 'no-answer'
      ? [{ text: 'Server not answering', role: 'never' }]
      : [
          ...(engine === 'offline'
            ? [{ text: 'ComfyUI offline', role: 'never' as const, yields: 3 }]
            : []),
          ...(llmDown ? [{ text: 'LLM offline', role: 'never' as const, yields: 2 }] : []),
        ];
  const phoneReady: AppStatusPart[] =
    engine === 'checking'
      ? [{ text: 'Checking…', role: 'ready' }]
      : engine === 'ready' && !anyJobs
        ? [{ text: 'ComfyUI ready', role: 'ready' }]
        : [];
  const shortParts: AppStatusPart[] = [
    ...(needsYouWords ? [{ text: needsYouWords, role: 'never' as const, yields: 1 }] : []),
    ...phoneProblems,
    ...phoneReady,
    ...phoneJobs.map(text => ({ text, role: 'count' as const })),
  ];
  const compactParts = shortParts.filter(part => part.role !== 'ready');
  const compact = compactParts.map(part => part.text).join(' · ');
  const short = shortParts.map(part => part.text).join(' · ');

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
    compactParts,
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
